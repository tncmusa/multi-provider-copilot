/**
 * OpenCode provider model-list fetcher (Go tier + Zen/Console tier).
 *
 * OpenCode publishes its own per-model capability list at
 * `GET {providerBaseUrl}/models` — a public endpoint (no auth required) that
 * returns the OpenAI list format with a rich per-model extension block:
 *
 *   capabilities.reasoning: { supported, effort?: string[] (may include "none"),
 *                             toggle?: true, budget?: { min?, max? } }
 *   capabilities.temperature / top_p / top_k, tools.supported, structured_output
 *   limit: { context, output }, cost, modalities, name, type
 *
 * This list is the PRIMARY source of model capabilities for the OpenCode Go
 * and Zen free vendors (see catalogModels.applyProviderApiEntry). The
 * models.dev catalog remains the fallback when this list is unreachable, and
 * the source of fields the list does not express (apiMode, deprecation
 * status, interleaved reasoning field).
 *
 * This module replaces the former apiModelList.ts, which fetched the same
 * endpoint but kept only the model IDs for availability filtering. The
 * compatibility wrappers (getApiModelIds / isApiFetchSuccessful /
 * clearApiModelCache) preserve that public API surface.
 */

import { logger } from "./logger";
import { ensureModelsDevLoaded, getCatalogProviderBaseUrl } from "./modelsDev";

/** Provider IDs whose own model lists are fetched here. */
export type OpencodeListProviderId = "opencode-go" | "opencode";

/** Fallback base URLs when the models.dev catalog is unavailable. */
const FALLBACK_BASE_URLS: Record<OpencodeListProviderId, string> = {
    "opencode-go": "https://opencode.ai/zen/go/v1/",
    "opencode": "https://opencode.ai/zen/v1/",
};

/** Cache TTL (1 minute — dedupes concurrent startup activations). */
const CACHE_TTL_MS = 60 * 1000;
/** Fetch timeout. */
const FETCH_TIMEOUT_MS = 15 * 1000;

// ── Types for the OpenCode /models response ──

/** Per-model reasoning capabilities published by OpenCode. */
export interface OpencodeReasoningCapabilities {
    /** Whether the model reasons at all. */
    supported: boolean;
    /** Reasoning effort levels (may include "none" for disabling thinking). */
    effort?: string[];
    /** Whether thinking can be toggled via the `thinking` body param. */
    toggle?: boolean;
    /** Thinking budget range in tokens. */
    budget?: { min?: number; max?: number };
}

/** A single model entry from the OpenCode /models endpoint. */
export interface OpencodeApiModelEntry {
    id: string;
    object?: string;
    created?: number;
    owned_by?: string;
    /** Display name (e.g. "DeepSeek V4.1 Flash 1017"). */
    name?: string;
    /** Fully qualified catalog ID (e.g. "deepseek/deepseek-v4.1-flash-1017"). */
    canonical_id?: string;
    /** Entry type: "chat" | "decision" | "embedding" | ... */
    type?: string;
    description?: string;
    family?: string;
    modalities?: {
        input?: string[];
        output?: string[];
    };
    capabilities?: {
        tools?: { supported?: boolean };
        reasoning?: OpencodeReasoningCapabilities;
        structured_output?: boolean;
        temperature?: boolean;
        top_p?: boolean;
        top_k?: boolean;
    };
    limit?: {
        context?: number;
        output?: number;
    };
    cost?: {
        text?: {
            input?: { price?: number; cache?: { read?: number } };
            output?: { price?: number };
        };
    };
    // Additional fields may be present (go, api, recommended_api, ...)
    [key: string]: unknown;
}

/** Top-level /models response (OpenAI list format). */
interface OpencodeModelsResponse {
    object?: string;
    data?: OpencodeApiModelEntry[];
}

// ── Module-level cache (one per provider) ──

interface ProviderListCache {
    /** Model ID → entry. Null when never fetched successfully. */
    entries: Map<string, OpencodeApiModelEntry> | null;
    /** Timestamp of the last fetch attempt (success or failure). */
    timestamp: number;
    /** Whether the most recent fetch succeeded. */
    fetchSuccess: boolean;
}

const caches: Record<OpencodeListProviderId, ProviderListCache> = {
    "opencode-go": { entries: null, timestamp: 0, fetchSuccess: false },
    "opencode": { entries: null, timestamp: 0, fetchSuccess: false },
};

/**
 * Resolve the provider's models base URL from the models.dev catalog,
 * with a hardcoded fallback.
 */
async function resolveBaseUrl(providerId: OpencodeListProviderId): Promise<string> {
    try {
        await ensureModelsDevLoaded();
        return getCatalogProviderBaseUrl(providerId, FALLBACK_BASE_URLS[providerId]);
    } catch {
        return FALLBACK_BASE_URLS[providerId];
    }
}

/**
 * Fetch the model list from the provider's /models endpoint.
 * The endpoint is public; the API key is optional and only sent when present.
 */
async function fetchOpencodeModelList(
    providerId: OpencodeListProviderId,
    apiKey?: string
): Promise<OpencodeApiModelEntry[]> {
    const baseUrl = await resolveBaseUrl(providerId);
    const url = `${baseUrl.replace(/\/+$/, "")}/models`;
    const headers: Record<string, string> = {};
    if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
    }
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) {
        throw new Error(`OpenCode model list error: [${response.status}] ${response.statusText}`);
    }
    const body = (await response.json()) as OpencodeModelsResponse;
    return (body.data ?? []).filter((m) => typeof m?.id === "string");
}

/**
 * Ensure the provider's own model list is loaded and cached (1-minute TTL).
 * Silent degradation: on failure the stale cache is kept and the next call
 * retries after the TTL.
 */
export async function ensureOpencodeApiModelsLoaded(
    providerId: OpencodeListProviderId,
    apiKey?: string
): Promise<void> {
    const cache = caches[providerId];
    const now = Date.now();
    if (cache.entries !== null && now - cache.timestamp < CACHE_TTL_MS) {
        return;
    }

    try {
        const entries = await fetchOpencodeModelList(providerId, apiKey);
        cache.entries = new Map(entries.map((e) => [e.id, e]));
        cache.timestamp = now;
        cache.fetchSuccess = true;
        logger.info("opencodeModels.fetch", { provider: providerId, count: entries.length });
    } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
            logger.warn("opencodeModels.fetch.timeout", { provider: providerId });
        } else {
            logger.warn("opencodeModels.fetch.failed", {
                provider: providerId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
        // Keep stale entries (if any); retry after the TTL.
        cache.timestamp = now;
        cache.fetchSuccess = false;
    }
}

/**
 * Look up a model entry in the provider's own list (sync; call
 * ensureOpencodeApiModelsLoaded first). Returns undefined when the list has
 * not been loaded or the model is absent.
 */
export function getOpencodeApiModelEntry(
    providerId: OpencodeListProviderId,
    modelId: string
): OpencodeApiModelEntry | undefined {
    return caches[providerId].entries?.get(modelId);
}

/**
 * Get the list of model IDs available via the OpenCode Go API.
 * Compatibility wrapper over the provider list cache (formerly apiModelList).
 * Returns an empty set when the list has never been fetched successfully.
 */
export async function getApiModelIds(apiKey?: string): Promise<Set<string>> {
    await ensureOpencodeApiModelsLoaded("opencode-go", apiKey);
    return new Set(caches["opencode-go"].entries?.keys() ?? []);
}

/**
 * Returns true if the most recent OpenCode Go model list fetch was successful.
 * Compatibility wrapper (formerly apiModelList).
 */
export function isApiFetchSuccessful(): boolean {
    return caches["opencode-go"].fetchSuccess;
}

/**
 * Clear the cached provider model lists (for testing / manual refresh).
 * Compatibility wrapper (formerly apiModelList).
 */
export function clearApiModelCache(): void {
    clearOpencodeApiModelsCache();
}

/**
 * Clear both providers' model list caches (Go + Zen/Console).
 * Called by resetAutoDiscoveryState on forced refresh.
 */
export function clearOpencodeApiModelsCache(): void {
    for (const cache of Object.values(caches)) {
        cache.entries = null;
        cache.timestamp = 0;
        cache.fetchSuccess = false;
    }
}

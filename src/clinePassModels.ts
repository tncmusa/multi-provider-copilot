/**
 * Cline Pass model discovery and configuration.
 *
 * Cline Pass exposes its models via a single OpenAI-compatible Chat
 * Completions endpoint at https://api.cline.bot/api/v1. The model list is
 * fetched dynamically from `GET /v1/models` — a public endpoint (an API key
 * is optional and only widens/narrows the list server-side) — with 1-minute
 * caching.
 *
 * The endpoint publishes model IDs only (`owner/model` slugs, e.g.
 * `deepseek/deepseek-v4.1-flash-1017`) — no capabilities. Per the
 * extension-wide source policy, the provider's list is the source of
 * availability, and per-model capabilities (reasoning options, context
 * limits, vision, tool calling) are resolved from the models.dev GLOBAL
 * catalog entries (resolveGlobalModelMeta) with conservative defaults for
 * models the catalog does not know.
 *
 * Model IDs use a `cline-pass/` prefix in the VS Code model picker
 * (e.g. `cline-pass/deepseek/deepseek-v4.1-flash-1017`); the prefix is
 * stripped before sending the provider's own slug to the API.
 *
 * List filtering rules (observed on the live endpoint):
 * - `:batch` variants are dropped (batch-API duplicates of interactive models)
 * - `~`-prefixed entries are dropped (internal "latest" routing aliases)
 * - non-text models (e.g. `openai/gpt-audio`) are dropped
 * - `:free` variants are kept (real free-tier chat models)
 */

import type { LanguageModelChatInformation } from "vscode";
import type { BaseModelItem } from "./baseProvider";
import { buildGlobalModelInfo, resolveGlobalModelMeta } from "./catalogModels";
import { ensureModelsDevLoaded } from "./modelsDev";
import { logger } from "./logger";

/** Cline Pass API base URL. */
export const CLINE_PASS_BASE_URL = "https://api.cline.bot/api/v1";

/** Prefix used for all Cline Pass model IDs in the VS Code model picker. */
const CLINE_PASS_PREFIX = "cline-pass/";

/** Cache TTL for the model list (1 minute). */
const CACHE_TTL_MS = 60 * 1000;

// ── Types for the Cline /models response ──

/** A single model entry from the Cline /models endpoint (OpenAI list item). */
interface ClineModelEntry {
    id: string;
    object?: string;
    created?: number;
    owned_by?: string;
}

/** Top-level /models response. */
interface ClineModelsResponse {
    object?: string;
    data?: ClineModelEntry[];
}

// ── Module-level cache ──
let cachedEntries: ClineModelEntry[] | null = null;
let cacheTimestamp = 0;

// ── Model ID helpers ──

/**
 * Strip the `cline-pass/` prefix to get the API-level model ID
 * (the provider's own `owner/model` slug).
 */
export function stripClinePassPrefix(modelId: string): string {
    return modelId.startsWith(CLINE_PASS_PREFIX) ? modelId.slice(CLINE_PASS_PREFIX.length) : modelId;
}

/**
 * Add the `cline-pass/` prefix to an API-level model ID.
 */
function addClinePassPrefix(apiModelId: string): string {
    return CLINE_PASS_PREFIX + apiModelId;
}

/**
 * Check whether a model ID belongs to the Cline Pass provider.
 */
export function isClinePassModel(modelId: string): boolean {
    return modelId.startsWith(CLINE_PASS_PREFIX);
}

// ── Model list fetching ──

/**
 * Whether a Cline list entry should appear in the picker.
 * Drops `:batch` variants, `~`-prefixed internal aliases, and non-text models.
 */
function isSelectableClineChatModel(entry: ClineModelEntry): boolean {
    const id = entry.id;
    if (!id || typeof id !== "string") {
        return false;
    }
    if (id.endsWith(":batch")) {
        return false;
    }
    if (id.startsWith("~")) {
        return false;
    }
    // Audio/media generation models are not chat models
    if (/gpt-audio/i.test(id)) {
        return false;
    }
    return true;
}

/**
 * Fetch the model list from the Cline API. Anonymous requests receive the
 * public catalog; an API key may widen/narrow the list server-side.
 * Returns an empty array on failure (silent degradation).
 */
async function fetchClinePassModels(apiKey?: string): Promise<ClineModelEntry[]> {
    const url = `${CLINE_PASS_BASE_URL.replace(/\/+$/, "")}/models`;
    try {
        const headers: Record<string, string> = {};
        if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
        }
        const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
        if (!response.ok) {
            throw new Error(`Cline model list error: [${response.status}] ${response.statusText}`);
        }
        const body = (await response.json()) as ClineModelsResponse;
        const entries = (body.data ?? []).filter(isSelectableClineChatModel);
        logger.info("clinepass.models.fetch", {
            url,
            authenticated: !!apiKey,
            totalCount: body.data?.length ?? 0,
            filteredCount: entries.length,
        });
        return entries;
    } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
            logger.warn("clinepass.models.fetch.timeout", { url });
        } else {
            logger.warn("clinepass.models.fetch.failed", {
                url,
                error: err instanceof Error ? err.message : String(err),
            });
        }
        return [];
    }
}

/**
 * Get the Cline model list with 1-minute caching.
 * Keeps the stale cache when a refresh fails.
 */
async function getClinePassModels(apiKey?: string): Promise<ClineModelEntry[]> {
    const now = Date.now();
    if (cachedEntries !== null && now - cacheTimestamp < CACHE_TTL_MS) {
        return cachedEntries;
    }

    const entries = await fetchClinePassModels(apiKey);
    if (entries.length > 0) {
        cachedEntries = entries;
        cacheTimestamp = now;
    }
    return entries.length > 0 ? entries : (cachedEntries ?? []);
}

/**
 * Clear the cached model list (for forced refresh).
 */
export function clearClinePassModelCache(): void {
    cachedEntries = null;
    cacheTimestamp = 0;
}

// ── Model info / config builders ──

/**
 * Build a LanguageModelChatInformation entry from a Cline model entry.
 * Capabilities come from the models.dev global catalog entry for the
 * provider's `owner/model` ID (conservative defaults when unknown).
 */
function buildClinePassModelInfo(entry: ClineModelEntry): LanguageModelChatInformation {
    const meta = resolveGlobalModelMeta(entry.id);
    return buildGlobalModelInfo(addClinePassPrefix(entry.id), meta, {
        family: "ClinePass",
        detail: "Cline Pass",
        tooltip: "Cline Pass",
    });
}

/**
 * Build the BaseModelItem request config from a Cline model entry.
 *
 * Capabilities are resolved from the models.dev global catalog, but:
 * - `apiMode` is always "openai" (Cline Pass is OpenAI-compatible only)
 * - `baseUrl` is always the Cline Pass endpoint
 * - `id` is the provider's own `owner/model` slug (prefix stripped)
 * - No `extra` parameters and no `thinking` body param (the Cline endpoint
 *   accepts the standard OpenAI shape only)
 */
function buildClinePassModelConfig(entry: ClineModelEntry): BaseModelItem {
    const meta = resolveGlobalModelMeta(entry.id);

    const config: BaseModelItem = {
        id: entry.id, // API-level ID (without cline-pass/ prefix)
        displayName: meta.displayName,
        baseUrl: CLINE_PASS_BASE_URL,
        apiMode: "openai",
        context_length: meta.contextLength,
        max_completion_tokens: meta.maxOutputTokens,
        vision: meta.vision,
        enable_thinking: true,
        include_reasoning_in_request: true,
        supportsTemperature: meta.supportsTemperature,
        thinkingMode: meta.thinkingMode,
    };

    // Only send an explicit effort when it is a real effort value
    // ("enabled"/"adaptive" are handled via the thinking flags instead).
    if (meta.defaultReasoningEffort && meta.defaultReasoningEffort !== "enabled" && meta.defaultReasoningEffort !== "adaptive") {
        config.reasoning_effort = meta.defaultReasoningEffort;
    }
    if (meta.thinkingBudget?.max !== undefined) {
        config.thinking_budget = meta.thinkingBudget.max;
    }

    return config;
}

/**
 * Build the BaseModelItem request config for a Cline Pass model by its
 * VS Code model ID. The optional API key widens the cached list with
 * account-granted models.
 */
export async function getClinePassModelConfig(modelId: string, apiKey?: string): Promise<BaseModelItem | undefined> {
    if (!isClinePassModel(modelId)) {
        return undefined;
    }

    const apiModelId = stripClinePassPrefix(modelId);
    // Ensure the catalog is loaded so resolveGlobalModelMeta returns real
    // metadata rather than conservative defaults.
    await ensureModelsDevLoaded();
    const entries = await getClinePassModels(apiKey);
    const entry = entries.find((e) => e.id === apiModelId);
    if (!entry) {
        logger.warn("clinepass.model.not-found", { modelId, apiModelId });
        return undefined;
    }

    return buildClinePassModelConfig(entry);
}

/**
 * Get all Cline Pass model entries for the model picker.
 * Fetches the live model list from the Cline API with 1-minute caching.
 */
export async function buildClinePassModelInfos(apiKey?: string): Promise<LanguageModelChatInformation[]> {
    // Ensure the catalog is loaded so capability resolution has real data.
    await ensureModelsDevLoaded();
    const entries = await getClinePassModels(apiKey);
    if (entries.length === 0) {
        logger.warn("clinepass.models.empty", {});
        return [];
    }

    const infos = entries.map(buildClinePassModelInfo);
    logger.info("clinepass.models.discovery", {
        action: "loaded",
        count: infos.length,
        authenticated: !!apiKey,
    });
    return infos;
}

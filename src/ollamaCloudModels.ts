/**
 * Ollama Cloud model discovery and configuration.
 *
 * Ollama Cloud exposes open-weight models via an Ollama-native Chat endpoint
 * at https://ollama.com/api. The model list is fetched dynamically from the
 * provider's own `GET /api/tags` endpoint (public) with 1-minute caching.
 * Each entry carries the provider's capability flags:
 *
 *   capabilities: ["completion", "thinking", "tools", "vision"]
 *
 * Per the extension-wide source policy, those flags are the PRIMARY source
 * for thinking toggle / tool calling / vision. Fields the provider does not
 * publish (context limits, effort levels) fall back to the models.dev
 * GLOBAL catalog entries, resolved by normalized model name
 * (e.g. `deepseek-v4.1-flash:1017` → `deepseek-v4.1-flash-1017`), with
 * conservative defaults when the catalog does not know the model.
 *
 * Model IDs use an `ollama-cloud/` prefix in the VS Code model picker
 * (e.g. `ollama-cloud/gpt-oss:120b`); the prefix is stripped before sending
 * the model name to the API.
 *
 * Key differences from OpenCode Go:
 * - Base URL: https://ollama.com/api (vs opencode.ai/zen/go/v1/)
 * - API mode: always "openai" (message conversion; the request body itself
 *   is Ollama-native with `options`/`think` — see ollamaCloudProvider)
 * - Model ID sent to API: stripped of `ollama-cloud/` prefix
 * - No `extra` request body parameters
 */

import type { LanguageModelChatInformation } from "vscode";
import type { BaseModelItem } from "./baseProvider";
import { resolveGlobalModelMeta, type ModelMeta } from "./catalogModels";
import { ensureModelsDevLoaded, lookupModelDevEntry } from "./modelsDev";
import { l10n } from "./localize";
import { logger } from "./logger";

/** Ollama Cloud API base URL. */
export const OLLAMA_CLOUD_BASE_URL = "https://ollama.com/api";

/** Prefix used for all Ollama Cloud model IDs in the VS Code model picker. */
const OLLAMA_CLOUD_PREFIX = "ollama-cloud/";

/** Cache TTL for the model list (1 minute). */
const CACHE_TTL_MS = 60 * 1000;

/** Effort levels the Ollama `think` parameter accepts as strings. */
const OLLAMA_THINK_LEVELS = new Set(["low", "medium", "high", "max"]);

// ── Types for the Ollama /api/tags response ──

/** A single model entry from the Ollama Cloud /api/tags endpoint. */
interface OllamaTagsEntry {
    /** Model name as sent to the API (e.g. "deepseek-v4.1-flash:1017"). */
    name: string;
    model?: string;
    modified_at?: string;
    size?: number;
    digest?: string;
    details?: Record<string, unknown>;
    /** Provider-published capability flags: "completion" | "thinking" | "tools" | "vision" | ... */
    capabilities?: string[];
}

/** Top-level /api/tags response. */
interface OllamaTagsResponse {
    models?: OllamaTagsEntry[];
}

// ── Module-level cache ──
let cachedEntries: OllamaTagsEntry[] | null = null;
let cacheTimestamp = 0;

// ── Model ID helpers ──

/**
 * Strip the `ollama-cloud/` prefix to get the API model ID sent to Ollama Cloud.
 */
export function ollamaCloudApiModelId(modelId: string): string {
    return modelId.startsWith(OLLAMA_CLOUD_PREFIX) ? modelId.slice(OLLAMA_CLOUD_PREFIX.length) : modelId;
}

/**
 * Add the `ollama-cloud/` prefix to an API-level model name.
 */
function addOllamaCloudPrefix(apiModelId: string): string {
    return OLLAMA_CLOUD_PREFIX + apiModelId;
}

/**
 * Check whether a model ID belongs to the Ollama Cloud provider.
 */
export function isOllamaCloudModel(modelId: string): boolean {
    return modelId.startsWith(OLLAMA_CLOUD_PREFIX);
}

// ── Model list fetching ──

/**
 * Whether an /api/tags entry is an interactive chat model.
 * Entries without the "completion" capability (e.g. decision models) are
 * excluded from the picker.
 */
function isSelectableOllamaChatModel(entry: OllamaTagsEntry): boolean {
    if (!entry.name || typeof entry.name !== "string") {
        return false;
    }
    const caps = entry.capabilities;
    if (Array.isArray(caps)) {
        return caps.includes("completion");
    }
    // No capability flags published — assume a chat model.
    return true;
}

/**
 * Fetch the model list from the Ollama Cloud /api/tags endpoint.
 * Returns an empty array on failure (silent degradation).
 */
async function fetchOllamaCloudModels(): Promise<OllamaTagsEntry[]> {
    const url = `${OLLAMA_CLOUD_BASE_URL.replace(/\/+$/, "")}/tags`;
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!response.ok) {
            throw new Error(`Ollama Cloud model list error: [${response.status}] ${response.statusText}`);
        }
        const body = (await response.json()) as OllamaTagsResponse;
        const entries = (body.models ?? []).filter(isSelectableOllamaChatModel);
        logger.info("ollamacloud.models.fetch", {
            url,
            totalCount: body.models?.length ?? 0,
            filteredCount: entries.length,
        });
        return entries;
    } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
            logger.warn("ollamacloud.models.fetch.timeout", { url });
        } else {
            logger.warn("ollamacloud.models.fetch.failed", {
                url,
                error: err instanceof Error ? err.message : String(err),
            });
        }
        return [];
    }
}

/**
 * Get the Ollama Cloud model list with 1-minute caching.
 * Keeps the stale cache when a refresh fails.
 */
async function getOllamaCloudModels(): Promise<OllamaTagsEntry[]> {
    const now = Date.now();
    if (cachedEntries !== null && now - cacheTimestamp < CACHE_TTL_MS) {
        return cachedEntries;
    }

    const entries = await fetchOllamaCloudModels();
    if (entries.length > 0) {
        cachedEntries = entries;
        cacheTimestamp = now;
    }
    return entries.length > 0 ? entries : (cachedEntries ?? []);
}

/**
 * Clear the cached model list (for forced refresh).
 */
export function clearOllamaCloudModelCache(): void {
    cachedEntries = null;
    cacheTimestamp = 0;
}

// ── Capability resolution ──

/**
 * Resolve the models.dev global catalog metadata for an Ollama model name.
 * Tries the raw name, the `:`→`-` normalized form (tag suffixes become dashes,
 * e.g. "deepseek-v4.1-flash:1017" → "deepseek-v4.1-flash-1017"), and the
 * name without its tag. Falls back to conservative defaults.
 */
function resolveOllamaGlobalMeta(name: string): ModelMeta {
    const candidates = [
        name,
        name.replace(/:/g, "-"),
        name.replace(/:[^:]+$/, ""),
    ];
    for (const candidate of candidates) {
        if (lookupModelDevEntry(candidate)) {
            return resolveGlobalModelMeta(candidate);
        }
    }
    return resolveGlobalModelMeta(name);
}

/**
 * Build the reasoning effort enum for an Ollama model from the provider's
 * capability flags, with effort levels from the models.dev global entry.
 *
 * Rules:
 * - No "thinking" capability → "none" only (thinking cannot be enabled).
 * - "thinking" capability → "none" (think: false) + "enabled" (server
 *   default) + the effort levels the global catalog entry declares, filtered
 *   to the values the Ollama `think` parameter accepts.
 *
 * The disable value is "none" (not "disabled") because the Copilot harness
 * filters advertised efforts through its canonical tier list, which contains
 * "none".
 */
function buildOllamaReasoningEnum(thinking: boolean, globalMeta: ModelMeta): {
    enumValues: string[];
    enumItemLabels: string[];
    enumDescriptions: string[];
    defaultEffort: string;
} {
    if (!thinking) {
        return {
            enumValues: ["none"],
            enumItemLabels: [l10n("Disabled")],
            enumDescriptions: [l10n("Do not enable thinking")],
            defaultEffort: "none",
        };
    }

    const efforts = globalMeta.supportedReasoningEfforts.filter((e) => OLLAMA_THINK_LEVELS.has(e));
    const enumValues = ["none", "enabled", ...efforts];

    const getLabel = (e: string): string => {
        switch (e) {
            case "none":
            case "disabled": return l10n("Disabled");
            case "enabled": return l10n("Thinking");
            case "low": return l10n("Low");
            case "medium": return l10n("Medium");
            case "high": return l10n("High");
            case "max": return l10n("Maximum");
            default: return e.charAt(0).toUpperCase() + e.slice(1);
        }
    };
    const getDesc = (e: string): string => {
        switch (e) {
            case "none":
            case "disabled": return l10n("Do not enable thinking");
            case "enabled": return l10n("Enable thinking");
            case "low": return l10n("Reduce thinking, faster response");
            case "medium": return l10n("Balance thinking and speed");
            case "high": return l10n("Deeper thinking, slower response");
            case "max": return l10n("Maximum thinking depth, slowest response");
            default: return e;
        }
    };

    return {
        enumValues,
        enumItemLabels: enumValues.map(getLabel),
        enumDescriptions: enumValues.map(getDesc),
        // "enabled" keeps the server default (no `think` param) — matching the
        // historical behavior where no explicit level was sent by default.
        defaultEffort: "enabled",
    };
}

// ── Model info / config builders ──

/**
 * Build a LanguageModelChatInformation entry from an Ollama Cloud model entry.
 * Capability flags come from the provider; limits and effort levels fall back
 * to the models.dev global catalog entry.
 */
function buildOllamaCloudModelInfo(entry: OllamaTagsEntry): LanguageModelChatInformation {
    const caps = entry.capabilities ?? [];
    const thinking = caps.includes("thinking");
    const globalMeta = resolveOllamaGlobalMeta(entry.name);
    const reasoningEnum = buildOllamaReasoningEnum(thinking, globalMeta);

    return {
        id: addOllamaCloudPrefix(entry.name),
        name: entry.name,
        family: "OllamaCloud",
        version: "1.0",
        detail: "Ollama Cloud",
        tooltip: "Ollama Cloud",
        maxInputTokens: globalMeta.contextLength,
        maxOutputTokens: globalMeta.maxOutputTokens,
        isUserSelectable: true,
        capabilities: {
            toolCalling: caps.includes("tools"),
            // Always declare imageInput=true so VS Code passes image data through.
            // Non-vision models handle images via the ask_image tool proxy internally.
            imageInput: true,
        },
        configurationSchema: {
            properties: {
                reasoningEffort: {
                    type: "string",
                    title: l10n("Reasoning Effort"),
                    enum: reasoningEnum.enumValues,
                    enumItemLabels: reasoningEnum.enumItemLabels,
                    enumDescriptions: reasoningEnum.enumDescriptions,
                    default: reasoningEnum.defaultEffort,
                    group: "navigation",
                },
            },
        },
    } satisfies LanguageModelChatInformation;
}

/**
 * Build the BaseModelItem request config from an Ollama Cloud model entry.
 *
 * Capability flags come from the provider (`thinking`/`tools`/`vision`);
 * context limits fall back to the models.dev global catalog. The request
 * body itself is Ollama-native (`options`/`think`) — see ollamaCloudProvider.
 */
function buildOllamaCloudModelConfig(entry: OllamaTagsEntry): BaseModelItem {
    const caps = entry.capabilities ?? [];
    const thinking = caps.includes("thinking");
    const globalMeta = resolveOllamaGlobalMeta(entry.name);

    const config: BaseModelItem = {
        id: entry.name, // API-level ID (without ollama-cloud/ prefix)
        displayName: entry.name,
        baseUrl: OLLAMA_CLOUD_BASE_URL,
        apiMode: "openai",
        context_length: globalMeta.contextLength,
        max_completion_tokens: globalMeta.maxOutputTokens,
        vision: caps.includes("vision"),
        enable_thinking: true,
        include_reasoning_in_request: true,
        supportsTemperature: globalMeta.supportsTemperature,
        // "always" keeps the shared options-applier from sending a disabled
        // setting for models whose provider flags say they cannot think.
        thinkingMode: thinking ? "switchable" : "always",
    };

    return config;
}

/**
 * Build the BaseModelItem request config for an Ollama Cloud model by its
 * VS Code model ID.
 */
export async function getOllamaCloudModelConfig(modelId: string): Promise<BaseModelItem | undefined> {
    if (!isOllamaCloudModel(modelId)) {
        return undefined;
    }

    const apiModelId = ollamaCloudApiModelId(modelId);
    // Ensure the catalog is loaded so capability fallbacks have real data.
    await ensureModelsDevLoaded();
    const entries = await getOllamaCloudModels();
    const entry = entries.find((e) => e.name === apiModelId);
    if (!entry) {
        logger.warn("ollamacloud.model.not-found", { modelId, apiModelId });
        return undefined;
    }

    return buildOllamaCloudModelConfig(entry);
}

/**
 * Get all Ollama Cloud model entries for the model picker.
 * Fetches the live model list from the provider's /api/tags endpoint with
 * 1-minute caching.
 */
export async function buildOllamaCloudModelInfos(): Promise<LanguageModelChatInformation[]> {
    // Ensure the catalog is loaded so capability fallbacks have real data.
    await ensureModelsDevLoaded();
    const entries = await getOllamaCloudModels();
    if (entries.length === 0) {
        logger.warn("ollamacloud.models.empty", {});
        return [];
    }

    const infos = entries.map(buildOllamaCloudModelInfo);
    logger.info("ollamacloud.models.discovery", {
        action: "loaded",
        count: infos.length,
    });
    return infos;
}

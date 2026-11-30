/**
 * Neuralwatt model discovery and configuration.
 *
 * Neuralwatt Cloud is an OpenAI-compatible inference API at
 * https://api.neuralwatt.com/v1. The model list is fetched dynamically from
 * `GET /v1/models` with 1-minute caching. Each entry carries the standard
 * OpenAI fields plus a Neuralwatt `metadata` block (display name, provider,
 * capabilities, reasoning contract, limits), so ALL model metadata comes from
 * Neuralwatt's own API — no models.dev catalog fallback.
 *
 * Model IDs use a `neuralwatt/` prefix (e.g.
 * `neuralwatt/zai-org/GLM-5.1-FP8`); the prefix is stripped before sending the
 * model ID to the API.
 *
 * Key differences from OpenCode Go:
 * - Base URL: https://api.neuralwatt.com/v1 (vs opencode.ai/zen/go/v1/)
 * - API mode: always "openai" (Neuralwatt is OpenAI-compatible only)
 * - Model ID sent to API: stripped of the `neuralwatt/` prefix
 * - Model list + capabilities: fetched from the Neuralwatt API directly
 * - Anonymous `GET /v1/models` returns the public catalog with HTTP 200
 *   (not 401); an API key only widens the list with account-granted models
 * - No `extra` request body parameters
 */

import * as vscode from "vscode";
import type { LanguageModelChatInformation } from "vscode";
import type { BaseModelItem } from "./baseProvider";
import { logger } from "./logger";

/** Neuralwatt API base URL. */
export const NEURALWATT_BASE_URL = "https://api.neuralwatt.com/v1";

/** Prefix used for all Neuralwatt model IDs in the VS Code model picker. */
const NEURALWATT_PREFIX = "neuralwatt/";

/** Cache TTL for the model list (1 minute). */
const CACHE_TTL_MS = 60 * 1000;

/** Conservative defaults when the API omits a limit. */
const DEFAULT_CONTEXT_LENGTH = 128000;
const DEFAULT_MAX_TOKENS = 4096;

// ── Types for the Neuralwatt /v1/models response ──

/** Capability flags from the Neuralwatt `metadata` block. */
interface NeuralwattCapabilities {
    tools?: boolean;
    json_mode?: boolean;
    vision?: boolean;
    audio_input?: boolean;
    reasoning?: boolean;
    reasoning_effort?: boolean;
    streaming?: boolean;
    system_role?: boolean;
    developer_role?: boolean;
    hosted_tools?: boolean;
}

/**
 * The model's `reasoning_effort` contract (`metadata.reasoning`).
 * Null when the model publishes no levels.
 */
interface NeuralwattReasoning {
    /** True when reasoning cannot be turned off. */
    mandatory?: boolean;
    /** True when the model reasons even with no `reasoning_effort` sent. */
    default_enabled?: boolean;
    /** The distinct levels this model actually has, deepest first. */
    supported_efforts?: string[];
    /** What you get when you send no `reasoning_effort`. */
    default_effort?: string;
    /** Every value you can send, deepest first (includes aliases). */
    accepted_efforts?: string[];
    /** Maps an accepted value to the level it is served as. */
    effort_aliases?: Record<string, string>;
}

/** Limits from the Neuralwatt `metadata` block. */
interface NeuralwattLimits {
    max_context_length?: number;
    max_output_tokens?: number | null;
    max_images?: number | null;
    max_images_total?: number | null;
    max_audio_seconds?: number | null;
    max_audio_clips?: number | null;
    max_audio_bytes?: number | null;
}

/** Neuralwatt extension to the OpenAI model object. */
interface NeuralwattMetadata {
    display_name?: string;
    description?: string | null;
    provider?: string;
    huggingface_id?: string | null;
    capabilities?: NeuralwattCapabilities;
    reasoning?: NeuralwattReasoning | null;
    limits?: NeuralwattLimits;
    deprecated?: boolean;
    deprecated_message?: string | null;
}

/** What the model reads and returns. */
interface NeuralwattArchitecture {
    modality?: string;
    input_modalities?: string[];
    output_modalities?: string[];
}

/** A single model entry from the Neuralwatt /v1/models response. */
interface NeuralwattModelEntry {
    id: string;
    object?: string;
    created?: number;
    owned_by?: string;
    /** Effective context window; matches `metadata.limits.max_context_length`. */
    max_model_len?: number;
    architecture?: NeuralwattArchitecture;
    metadata?: NeuralwattMetadata;
}

/** Top-level response from `GET /v1/models`. */
interface NeuralwattModelsResponse {
    object?: string;
    scope?: string;
    data: NeuralwattModelEntry[];
}

// ── Module-level cache ──
let cachedEntries: NeuralwattModelEntry[] | null = null;
let cacheTimestamp = 0;
/** Whether the cached list was fetched with an API key (widened catalog). */
let cacheAuthenticated = false;

// ── Model ID helpers ──

/**
 * Strip the `neuralwatt/` prefix from a model ID to get the API-level model ID.
 */
export function stripNeuralwattPrefix(modelId: string): string {
    if (modelId.startsWith(NEURALWATT_PREFIX)) {
        return modelId.slice(NEURALWATT_PREFIX.length);
    }
    return modelId;
}

/**
 * Add the `neuralwatt/` prefix to an API-level model ID.
 */
function addNeuralwattPrefix(apiModelId: string): string {
    return NEURALWATT_PREFIX + apiModelId;
}

/**
 * Check whether a model ID belongs to the Neuralwatt provider.
 */
export function isNeuralwattModel(modelId: string): boolean {
    return modelId.startsWith(NEURALWATT_PREFIX);
}

// ── Model list fetching ──

/**
 * Fetch the model list from the Neuralwatt API.
 * Anonymous requests receive the public catalog (HTTP 200); an API key adds
 * models granted to the account. Returns an empty array on failure.
 */
async function fetchNeuralwattModels(apiKey?: string): Promise<NeuralwattModelEntry[]> {
    const url = `${NEURALWATT_BASE_URL}/models`;
    try {
        const headers: Record<string, string> = {};
        if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
        }
        const response = await fetch(url, { signal: AbortSignal.timeout(15000), headers });
        if (!response.ok) {
            throw new Error(`Neuralwatt model list error: [${response.status}] ${response.statusText}`);
        }
        const body = (await response.json()) as NeuralwattModelsResponse;
        const entries = (body.data ?? []).filter((m) => {
            if (!m.id) {
                return false;
            }
            // Keep chat models only: entries without modalities are assumed
            // text-output; embeddings/decision models are excluded.
            const outputs = m.architecture?.output_modalities;
            return !outputs || outputs.includes("text");
        });
        logger.info("neuralwatt.models.fetch", {
            url,
            authenticated: !!apiKey,
            scope: body.scope,
            totalCount: body.data?.length ?? 0,
            filteredCount: entries.length,
        });
        return entries;
    } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
            logger.warn("neuralwatt.models.fetch.timeout", { url });
        } else {
            logger.warn("neuralwatt.models.fetch.failed", {
                url,
                error: err instanceof Error ? err.message : String(err),
            });
        }
        return [];
    }
}

/**
 * Get the Neuralwatt model list with 1-minute caching.
 *
 * When an API key becomes available after an anonymous fetch, the cache is
 * refreshed early so account-granted private models appear without waiting
 * for the TTL to expire.
 */
async function getNeuralwattModels(apiKey?: string): Promise<NeuralwattModelEntry[]> {
    const now = Date.now();
    const isFresh = cachedEntries !== null && now - cacheTimestamp < CACHE_TTL_MS;
    const needsAuthUpgrade = isFresh && !!apiKey && !cacheAuthenticated;
    if (isFresh && !needsAuthUpgrade) {
        return cachedEntries as NeuralwattModelEntry[];
    }

    const entries = await fetchNeuralwattModels(apiKey);
    if (entries.length > 0) {
        cachedEntries = entries;
        cacheTimestamp = now;
        cacheAuthenticated = !!apiKey;
    }
    return entries.length > 0 ? entries : (cachedEntries ?? []);
}

/**
 * Clear the cached model list (for forced refresh).
 */
export function clearNeuralwattModelCache(): void {
    cachedEntries = null;
    cacheTimestamp = 0;
    cacheAuthenticated = false;
}

// ── Reasoning effort helpers ──

/** Map reasoning effort values to display labels. */
function reasoningEffortLabel(effort: string): string {
    switch (effort) {
        case "none":
        case "disabled":
            return "Disabled";
        case "minimal":
            return "Minimal";
        case "low":
            return "Low";
        case "medium":
            return "Medium";
        case "high":
            return "High";
        case "xhigh":
            return "Extra High";
        case "max":
            return "Maximum";
        default:
            return effort.charAt(0).toUpperCase() + effort.slice(1);
    }
}

/** Map reasoning effort values to descriptions. */
function reasoningEffortDescription(effort: string): string {
    switch (effort) {
        case "none":
        case "disabled":
            return "Do not enable thinking";
        case "minimal":
            return "Minimal reasoning depth";
        case "low":
            return "Reduce thinking, faster response";
        case "medium":
            return "Balance thinking and speed";
        case "high":
            return "Deeper thinking, slower response";
        case "xhigh":
            return "Very deep thinking, slower response";
        case "max":
            return "Maximum thinking depth, slowest response";
        default:
            return effort;
    }
}

/**
 * Whether the model reasons at all.
 */
function hasReasoning(entry: NeuralwattModelEntry): boolean {
    return entry.metadata?.reasoning != null || entry.metadata?.capabilities?.reasoning === true;
}

/**
 * The picker effort levels for a model.
 *
 * Uses `supported_efforts` (the model's real levels) and falls back to
 * `accepted_efforts` when the former is absent. "none"/"disabled" are
 * represented by the picker's "none" option and therefore filtered out.
 */
function pickerEfforts(entry: NeuralwattModelEntry): string[] {
    const reasoning = entry.metadata?.reasoning;
    const raw = reasoning?.supported_efforts?.length
        ? reasoning.supported_efforts
        : (reasoning?.accepted_efforts ?? []);
    return raw.filter((e) => e !== "none" && e !== "disabled");
}

/**
 * Whether the model accepts `reasoning_effort: "none"` to disable thinking.
 */
function acceptsNoneEffort(entry: NeuralwattModelEntry): boolean {
    const reasoning = entry.metadata?.reasoning;
    if (!reasoning || reasoning.mandatory === true) {
        return false;
    }
    const accepted = [...(reasoning.accepted_efforts ?? []), ...(reasoning.supported_efforts ?? [])];
    return accepted.includes("none");
}

/**
 * Build the reasoning effort enum for a model from its Neuralwatt metadata.
 *
 * Rules:
 * - `mandatory: true` → reasoning cannot be turned off; no "none" option.
 * - Explicit efforts → "none" (when allowed) followed by the real levels.
 * - Reasoning without explicit efforts → none/enabled toggle.
 * - No reasoning at all → "none" only.
 *
 * The disable value is "none" (not "disabled") because the Copilot harness
 * filters advertised efforts through its canonical tier list, which contains
 * "none".
 */
function buildReasoningEnum(entry: NeuralwattModelEntry): {
    enumValues: string[];
    enumItemLabels: string[];
    enumDescriptions: string[];
    defaultEffort: string;
} {
    const reasoning = entry.metadata?.reasoning ?? null;
    const reasons = hasReasoning(entry);
    const canDisable = reasons && reasoning?.mandatory !== true;
    const efforts = pickerEfforts(entry);
    const declaredLevels = (reasoning?.supported_efforts?.length ?? 0) > 0;

    let enumValues: string[];
    if (efforts.length > 0) {
        enumValues = canDisable ? ["none", ...efforts] : [...efforts];
    } else if (reasons && declaredLevels) {
        // The model publishes levels but none are pickable (e.g. only "none"),
        // so reasoning cannot actually be enabled.
        enumValues = canDisable ? ["none"] : ["enabled"];
    } else if (reasons) {
        enumValues = canDisable ? ["none", "enabled"] : ["enabled"];
    } else {
        enumValues = ["none"];
    }

    // Prefer the model's documented default when it is selectable.
    const documentedDefault = reasoning?.default_effort;
    let defaultEffort: string;
    if (documentedDefault && enumValues.includes(documentedDefault)) {
        defaultEffort = documentedDefault;
    } else if (documentedDefault === "none" || documentedDefault === "disabled") {
        defaultEffort = canDisable ? "none" : enumValues[enumValues.length - 1];
    } else if (canDisable && reasoning?.default_enabled !== true) {
        // The model does not reason unless asked — default the picker to off.
        defaultEffort = "none";
    } else {
        defaultEffort = enumValues[enumValues.length - 1];
    }

    return {
        enumValues,
        enumItemLabels: enumValues.map(reasoningEffortLabel),
        enumDescriptions: enumValues.map(reasoningEffortDescription),
        defaultEffort,
    };
}

// ── Capability helpers ──

/** Effective context window for a model. */
function contextLength(entry: NeuralwattModelEntry): number {
    return entry.max_model_len ?? entry.metadata?.limits?.max_context_length ?? DEFAULT_CONTEXT_LENGTH;
}

/** Effective max output tokens (always > 0 so VS Code shows the token indicator). */
function maxOutputTokens(entry: NeuralwattModelEntry): number {
    const output = entry.metadata?.limits?.max_output_tokens;
    return output !== null && output !== undefined && output > 0 ? output : DEFAULT_MAX_TOKENS;
}

/** Whether the model accepts image input. */
function supportsVision(entry: NeuralwattModelEntry): boolean {
    if (entry.metadata?.capabilities?.vision === true) {
        return true;
    }
    return entry.architecture?.input_modalities?.includes("image") === true;
}

// ── Model info / config builders ──

/**
 * Build a LanguageModelChatInformation entry from a Neuralwatt model entry.
 */
function buildNeuralwattModelInfo(entry: NeuralwattModelEntry): LanguageModelChatInformation {
    const meta = entry.metadata ?? {};
    const reasoningEnum = buildReasoningEnum(entry);
    const displayName = meta.display_name || entry.id;
    const deprecated = meta.deprecated === true;

    return {
        id: addNeuralwattPrefix(entry.id),
        name: `${deprecated ? "[Depr] " : ""}${displayName}`,
        family: "Neuralwatt",
        version: "1.0",
        detail: "Neuralwatt",
        tooltip: meta.provider ? `Neuralwatt · ${meta.provider}` : "Neuralwatt Cloud",
        maxInputTokens: contextLength(entry),
        maxOutputTokens: maxOutputTokens(entry),
        isUserSelectable: true,
        capabilities: {
            toolCalling: meta.capabilities?.tools === true,
            // Always declare imageInput=true so VS Code passes image data through.
            // Non-vision models handle images via the ask_image tool proxy internally.
            imageInput: true,
        },
        configurationSchema: {
            properties: {
                reasoningEffort: {
                    type: "string",
                    title: "Reasoning Effort",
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
 * Build the BaseModelItem request config from a Neuralwatt model entry.
 */
function buildNeuralwattModelConfig(entry: NeuralwattModelEntry): BaseModelItem {
    const meta = entry.metadata ?? {};
    const reasoning = meta.reasoning ?? null;
    const reasons = hasReasoning(entry);
    const mandatory = reasoning?.mandatory === true;
    const noneEffort = acceptsNoneEffort(entry);
    const reasoningEnum = buildReasoningEnum(entry);

    const config: BaseModelItem = {
        id: entry.id, // API-level ID (without neuralwatt/ prefix)
        displayName: meta.display_name || entry.id,
        baseUrl: NEURALWATT_BASE_URL,
        apiMode: "openai",
        context_length: contextLength(entry),
        vision: supportsVision(entry),
        // Neuralwatt only accepts the standard `reasoning_effort` field; the
        // `thinking` body param is never sent (strict OpenAI-compatible shape).
        sendThinkingParam: false,
        supportsNoneEffort: noneEffort,
        supportsTemperature: true,
        thinkingMode: mandatory ? "always" : "switchable",
    };

    // Only send an output cap when the API publishes a positive one. A null
    // limit means "unspecified" — leave the request uncapped so the model's
    // own default applies instead of a fabricated 4096-token cap.
    const apiMaxOutput = meta.limits?.max_output_tokens;
    if (apiMaxOutput !== null && apiMaxOutput !== undefined && apiMaxOutput > 0) {
        config.max_completion_tokens = apiMaxOutput;
    }

    if (!reasons) {
        config.enable_thinking = false;
        config.include_reasoning_in_request = false;
    } else if (mandatory) {
        config.enable_thinking = true;
        config.include_reasoning_in_request = true;
        if (reasoningEnum.defaultEffort !== "none" && reasoningEnum.defaultEffort !== "disabled") {
            config.reasoning_effort = reasoningEnum.defaultEffort;
        }
    } else if (reasoningEnum.defaultEffort === "none" || reasoningEnum.defaultEffort === "disabled") {
        // Keep enable_thinking=true when the API accepts "none" so
        // prepareRequestBody forwards reasoning_effort: "none".
        config.enable_thinking = noneEffort;
        config.reasoning_effort = noneEffort ? "none" : undefined;
        config.include_reasoning_in_request = false;
    } else {
        config.enable_thinking = true;
        config.include_reasoning_in_request = true;
        config.reasoning_effort = reasoningEnum.defaultEffort;
    }

    return config;
}

/**
 * Build the BaseModelItem request config for a Neuralwatt model by its
 * VS Code model ID. The optional API key widens the cached list with
 * account-granted models.
 */
export async function getNeuralwattModelConfig(modelId: string, apiKey?: string): Promise<BaseModelItem | undefined> {
    if (!isNeuralwattModel(modelId)) {
        return undefined;
    }

    const apiModelId = stripNeuralwattPrefix(modelId);
    const entries = await getNeuralwattModels(apiKey);
    const entry = entries.find((e) => e.id === apiModelId);
    if (!entry) {
        logger.warn("neuralwatt.model.not-found", { modelId, apiModelId });
        return undefined;
    }

    return buildNeuralwattModelConfig(entry);
}

/**
 * Get all Neuralwatt model entries for the model picker.
 * Deprecated models are hidden unless `opencodego.showDeprecatedModels` is on.
 */
export async function buildNeuralwattModelInfos(apiKey?: string): Promise<LanguageModelChatInformation[]> {
    const entries = await getNeuralwattModels(apiKey);
    if (entries.length === 0) {
        logger.warn("neuralwatt.models.empty", {});
        return [];
    }

    const showDeprecated = vscode.workspace.getConfiguration().get<boolean>("opencodego.showDeprecatedModels", false);
    const infos = entries
        .filter((entry) => showDeprecated || entry.metadata?.deprecated !== true)
        .map(buildNeuralwattModelInfo);

    logger.info("neuralwatt.models.discovery", {
        action: "loaded",
        count: infos.length,
        authenticated: !!apiKey,
    });

    return infos;
}

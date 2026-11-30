/**
 * Unified model resolution layer.
 *
 * Every model — OpenCode Go and OpenCode Zen — flows through the same
 * two-layer merge chain:
 *
 *   1. resolveFromCatalog() — models.dev catalog
 *      (provider entry → global entry → conservative defaults, per field)
 *   2. applyOverride()      — MODEL_OVERRIDES[modelId] wins per field when present
 *
 * Zen and Go only differ in the provider ID and model filtering (-free suffix);
 * all resolution and build logic is shared.
 */

import type { LanguageModelChatInformation } from "vscode";
import type { OpenCodeGoModelItem } from "./types";
import { l10n } from "./localize";
import { MODEL_OVERRIDES, type ModelMetaOverride } from "./modelOverrides";
import { getOpencodeApiModelEntry, type OpencodeApiModelEntry } from "./opencodeApiModels";
import {
    deduceApiModeFromFamily,
    ensureModelsDevLoaded,
    getCatalogProviderBaseUrl,
    getCatalogProviderModelEntry,
    getCatalogProviderModelIds,
    inferDefaultReasoningEffort,
    inferReasoningEfforts,
    inferThinkingBudget,
    inferThinkingMode,
    inferThinkingToggle,
    inferVision,
    lookupModelDevEntry,
    type ModelsDevEntry,
} from "./modelsDev";

/** Supported provider IDs. */
export type ProviderId = "opencode-go" | "opencode";

/** Fallback base URLs used when the catalog is not loaded. */
const FALLBACK_BASE_URLS: Record<ProviderId, string> = {
    "opencode-go": "https://opencode.ai/zen/go/v1/",
    "opencode": "https://opencode.ai/zen/v1/",
};

/** Per-provider display metadata (family grouping, name suffix). */
const PROVIDER_LABELS: Record<ProviderId, { family: string; detail: string; nameSuffix: string }> = {
    "opencode-go": { family: "OpenCodeGo", detail: "OpenCode Go", nameSuffix: "" },
    "opencode": { family: "OpenCode Zen", detail: "OpenCode Zen", nameSuffix: " Free" },
};

const DEFAULT_CONTEXT_LENGTH = 128000;
const DEFAULT_MAX_TOKENS = 4096;

/**
 * Resolved model metadata. Every field that the catalog can supply has a
 * conservative default, so the object is always complete.
 */
export interface ModelMeta {
    displayName: string;
    vision: boolean;
    thinkingMode: "switchable" | "always" | "adaptive";
    supportedReasoningEfforts: string[];
    defaultReasoningEffort: string;
    contextLength: number;
    maxOutputTokens: number;
    apiMode: "openai" | "anthropic" | "responses";
    supportsTemperature: boolean;
    toolCalling: boolean;
    baseUrl: string;
    /** Whether the OpenAI "thinking" body param should be sent for this model (opt-in; strict upstreams reject unknown "thinking") */
    sendThinkingParam: boolean;
    /** Whether the catalog exposes a "none" reasoning effort for disabling thinking via reasoning_effort */
    supportsNoneEffort: boolean;
    /** Whether the catalog declares a thinking on/off toggle (`toggle` reasoning option) */
    thinkingToggle: boolean;
    thinkingBudget?: { min?: number; max?: number };
    status?: string;
    cost: { cache_read: number; input: number; output: number };
}

/**
 * Resolve the provider for a model ID.
 * Zen free models follow the "-free" suffix convention; everything else is Go.
 */
export function resolveProviderForModelId(modelId: string): ProviderId {
    return modelId.endsWith("-free") ? "opencode" : "opencode-go";
}

/**
 * Resolve model metadata from the catalog with conservative defaults.
 * Per field: provider-specific entry → global entry → default.
 */
function resolveFromCatalog(providerId: ProviderId, modelId: string): ModelMeta {
    const providerEntry = getCatalogProviderModelEntry(providerId, modelId);
    const globalEntry = lookupModelDevEntry(modelId);
    const entry: ModelsDevEntry | undefined = providerEntry ?? globalEntry;

    const thinkingMode = entry ? inferThinkingMode(entry) : "switchable";
    const rawEfforts = entry ? inferReasoningEfforts(entry) : undefined;
    // Normalize: "none"/"disabled" effort values are represented by the "disabled" picker option
    const supportedReasoningEfforts = (rawEfforts ?? []).filter((e) => e !== "none" && e !== "disabled");

    return {
        displayName: entry?.name ?? modelId,
        vision: entry ? inferVision(entry) : false,
        thinkingMode,
        supportedReasoningEfforts,
        defaultReasoningEffort: entry ? inferDefaultReasoningEffort(entry) : "enabled",
        contextLength: entry?.limit?.context ?? DEFAULT_CONTEXT_LENGTH,
        maxOutputTokens: entry?.limit?.output ?? DEFAULT_MAX_TOKENS,
        apiMode: entry ? deduceApiModeFromFamily(modelId, entry) : "openai",
        supportsTemperature: entry?.temperature ?? true,
        toolCalling: entry?.tool_call ?? true,
        baseUrl: getCatalogProviderBaseUrl(providerId, FALLBACK_BASE_URLS[providerId]),
        sendThinkingParam: entry ? inferThinkingToggle(entry) : false,
        supportsNoneEffort: rawEfforts?.includes("none") ?? false,
        thinkingToggle: entry ? inferThinkingToggle(entry) : false,
        thinkingBudget: entry ? inferThinkingBudget(entry) : undefined,
        status: entry?.status,
        cost: entry?.cost ?? { cache_read: 0, input: 0, output: 0 },
    };
}

/**
 * Apply per-model overrides. Override wins per field when present.
 */
function applyOverride(meta: ModelMeta, override?: ModelMetaOverride): ModelMeta {
    if (!override) return meta;
    return {
        displayName: override.displayName ?? meta.displayName,
        vision: override.vision ?? meta.vision,
        thinkingMode: override.thinkingMode ?? meta.thinkingMode,
        supportedReasoningEfforts: override.supportedReasoningEfforts ?? meta.supportedReasoningEfforts,
        defaultReasoningEffort: override.defaultReasoningEffort ?? meta.defaultReasoningEffort,
        contextLength: override.contextLength ?? meta.contextLength,
        maxOutputTokens: override.maxOutputTokens ?? meta.maxOutputTokens,
        apiMode: override.apiMode ?? meta.apiMode,
        supportsTemperature: override.supportsTemperature ?? meta.supportsTemperature,
        toolCalling: override.toolCalling ?? meta.toolCalling,
        baseUrl: override.baseUrl ?? meta.baseUrl,
        sendThinkingParam: override.sendThinkingParam ?? meta.sendThinkingParam,
        supportsNoneEffort: override.supportsNoneEffort ?? meta.supportsNoneEffort,
        thinkingToggle: meta.thinkingToggle,
        thinkingBudget: override.thinkingBudget ?? meta.thinkingBudget,
        status: override.status ?? meta.status,
        cost: override.cost ?? meta.cost,
    };
}

/**
 * Resolve the final metadata for a model through the merge chain.
 */
export function resolveModelMeta(providerId: ProviderId, modelId: string): ModelMeta {
    return applyOverride(resolveFromCatalog(providerId, modelId), MODEL_OVERRIDES[modelId]);
}

/**
 * Overlay the provider's own model-list entry (OpenCode /models endpoint)
 * onto catalog-resolved metadata. The provider list is the primary source
 * for the fields it publishes; the catalog keeps supplying the fields it
 * does not (apiMode, deprecation status, interleaved reasoning field).
 *
 * Callers must run ensureOpencodeApiModelsLoaded first; a missing entry
 * (list unreachable, or model absent from it) leaves the catalog values.
 */
function applyProviderApiEntry(meta: ModelMeta, entry: OpencodeApiModelEntry | undefined): ModelMeta {
    if (!entry) return meta;

    const reasoning = entry.capabilities?.reasoning;
    const rawEfforts = reasoning?.effort;
    const efforts = (rawEfforts ?? []).filter((e) => e !== "none" && e !== "disabled");
    const hasNone = (rawEfforts ?? []).includes("none");
    const toggle = reasoning?.toggle === true;
    const budget = reasoning?.budget;

    const input = entry.modalities?.input;
    const vision = input
        ? input.some((m) => m === "image" || m === "video" || m.startsWith("image/"))
        : meta.vision;

    const costText = entry.cost?.text;
    const cost = costText
        ? {
              cache_read: costText.input?.cache?.read ?? 0,
              input: costText.input?.price ?? 0,
              output: costText.output?.price ?? 0,
          }
        : meta.cost;

    // Thinking mode from the provider list:
    // - supported=false → no reasoning (existing "always" semantics)
    // - supported=true with effort levels or a toggle → switchable
    // - supported=true with neither (e.g. mimo-v2.6-pro) → always-on, no control
    let thinkingMode = meta.thinkingMode;
    if (reasoning) {
        if (!reasoning.supported) {
            thinkingMode = "always";
        } else if (efforts.length > 0 || toggle) {
            thinkingMode = "switchable";
        } else {
            thinkingMode = "always";
        }
    }

    // Default effort follows the provider's effort list (highest = last item);
    // MODEL_OVERRIDES still wins when it writes defaultReasoningEffort.
    const defaultReasoningEffort = efforts.length > 0 ? efforts[efforts.length - 1] : meta.defaultReasoningEffort;

    return {
        ...meta,
        displayName: entry.name ?? meta.displayName,
        vision,
        thinkingMode,
        supportedReasoningEfforts: rawEfforts !== undefined ? efforts : meta.supportedReasoningEfforts,
        defaultReasoningEffort,
        contextLength: entry.limit?.context ?? meta.contextLength,
        maxOutputTokens: entry.limit?.output ?? meta.maxOutputTokens,
        supportsTemperature: entry.capabilities?.temperature ?? meta.supportsTemperature,
        toolCalling: entry.capabilities?.tools?.supported ?? meta.toolCalling,
        sendThinkingParam: toggle ? true : rawEfforts !== undefined ? false : meta.sendThinkingParam,
        supportsNoneEffort: rawEfforts !== undefined ? hasNone : meta.supportsNoneEffort,
        thinkingToggle: reasoning ? toggle : meta.thinkingToggle,
        thinkingBudget: budget?.max !== undefined ? budget : meta.thinkingBudget,
        cost,
    };
}

/**
 * Resolve model metadata for the OpenCode Go / Zen vendors through the
 * provider-list merge chain:
 *
 *   MODEL_OVERRIDES > OpenCode /models entry > models.dev catalog > defaults
 *
 * Callers must await ensureOpencodeApiModelsLoaded(providerId) (and
 * ensureModelsDevLoaded) before calling for fresh provider-list data.
 */
export function resolveOpencodeModelMeta(providerId: ProviderId, modelId: string): ModelMeta {
    const meta = applyProviderApiEntry(
        resolveFromCatalog(providerId, modelId),
        getOpencodeApiModelEntry(providerId, modelId)
    );
    return applyOverride(meta, MODEL_OVERRIDES[modelId]);
}

/**
 * Resolve model metadata from the models.dev GLOBAL catalog entry by any ID
 * form (fully qualified "owner/model", short ID, or suffix). Used by vendors
 * whose own API publishes a model list without capabilities (Cline Pass) or
 * with partial capabilities (Ollama Cloud) — the global entry fills the gaps
 * with conservative defaults. No provider overlay and no MODEL_OVERRIDES
 * (those are OpenCode-vendor-scoped).
 */
export function resolveGlobalModelMeta(modelId: string): ModelMeta {
    const entry = lookupModelDevEntry(modelId);
    const thinkingMode = entry ? inferThinkingMode(entry) : "switchable";
    const rawEfforts = entry ? inferReasoningEfforts(entry) : undefined;
    const supportedReasoningEfforts = (rawEfforts ?? []).filter((e) => e !== "none" && e !== "disabled");

    return {
        displayName: entry?.name ?? modelId,
        vision: entry ? inferVision(entry) : false,
        thinkingMode,
        supportedReasoningEfforts,
        defaultReasoningEffort: entry ? inferDefaultReasoningEffort(entry) : "enabled",
        contextLength: entry?.limit?.context ?? DEFAULT_CONTEXT_LENGTH,
        maxOutputTokens: entry?.limit?.output ?? DEFAULT_MAX_TOKENS,
        apiMode: entry ? deduceApiModeFromFamily(modelId, entry) : "openai",
        supportsTemperature: entry?.temperature ?? true,
        toolCalling: entry?.tool_call ?? true,
        baseUrl: "",
        sendThinkingParam: entry ? inferThinkingToggle(entry) : false,
        supportsNoneEffort: rawEfforts?.includes("none") ?? false,
        thinkingToggle: entry ? inferThinkingToggle(entry) : false,
        thinkingBudget: entry ? inferThinkingBudget(entry) : undefined,
        status: entry?.status,
        cost: entry?.cost ?? { cache_read: 0, input: 0, output: 0 },
    };
}

/**
 * Build the reasoning effort enum (values/labels/descriptions/default) for a model.
 *
 * The "none" (no thinking) option is only offered when the model can
 * actually turn thinking off:
 * - the catalog effort list contains "none" (sent as reasoning_effort: "none"), or
 * - the catalog declares a thinking toggle (sent as the thinking body param).
 * Effort-only models (e.g. glm-5.3-flash, deepseek-v4-pro, kimi-k2.7-code)
 * always reason and get the effort levels only.
 *
 * The value is "none" (not "disabled") because the Copilot harness filters
 * advertised efforts through its canonical tier list, which contains "none".
 */
function buildReasoningEnum(meta: ModelMeta): {
    enumValues: string[];
    enumItemLabels: string[];
    enumDescriptions: string[];
    defaultEffort: string;
} {
    const canDisable = (meta.thinkingToggle || meta.supportsNoneEffort) && meta.thinkingMode !== "always";
    const hasEfforts = meta.supportedReasoningEfforts.length > 0;
    let enumValues: string[];
    if (hasEfforts) {
        enumValues = canDisable ? ["none", ...meta.supportedReasoningEfforts] : [...meta.supportedReasoningEfforts];
    } else {
        if (meta.thinkingMode === "switchable") {
            enumValues = canDisable ? ["none", "enabled"] : ["enabled"];
        } else if (meta.thinkingMode === "adaptive") {
            enumValues = ["none", "adaptive"];
        } else {
            enumValues = ["enabled"];
        }
    }

    // "none" is the canonical agent-host value for "no reasoning" (the Copilot
    // harness filters the enum through its canonical tier list, which contains
    // "none" but not the legacy "disabled" spelling). Legacy saved selections
    // of "disabled" are still accepted by the providers' option appliers.
    const requestedDefault = meta.defaultReasoningEffort === "disabled" ? "none" : meta.defaultReasoningEffort;
    // Fall back to the last enum value when the requested default is not selectable
    // (e.g. "enabled" for an adaptive model).
    const defaultEffort = enumValues.includes(requestedDefault)
        ? requestedDefault
        : enumValues[enumValues.length - 1];

    const getLabel = (e: string): string => {
        switch (e) {
            case 'none':
            case 'disabled': return l10n("Disabled");
            case 'adaptive': return l10n("Adaptive");
            case 'enabled': return l10n("Thinking");
            case 'low': return l10n("Low");
            case 'medium': return l10n("Medium");
            case 'high': return l10n("High");
            case 'xhigh': return l10n("Extra High");
            case 'max': return l10n("Maximum");
            default: return e.charAt(0).toUpperCase() + e.slice(1);
        }
    };
    const getDesc = (e: string): string => {
        switch (e) {
            case 'none':
            case 'disabled': return l10n("Do not enable thinking");
            case 'adaptive': return l10n("Automatically decide when to think");
            case 'enabled': return l10n("Enable thinking");
            case 'low': return l10n("Reduce thinking, faster response");
            case 'medium': return l10n("Balance thinking and speed");
            case 'high': return l10n("Deeper thinking, slower response");
            case 'xhigh': return l10n("Very deep thinking, slower response");
            case 'max': return l10n("Maximum thinking depth, slowest response");
            default: return e;
        }
    };

    return {
        enumValues,
        enumItemLabels: enumValues.map(getLabel),
        enumDescriptions: enumValues.map(getDesc),
        defaultEffort,
    };
}

/**
 * Special vision proxy model ID that resolves to the newest qwen*-plus model.
 */
export const VISION_PROXY_LATEST_ALIAS = "qwen-plus-latest";

/**
 * Compare two model versions numerically (e.g. "3.10" > "3.9").
 */
function compareVersions(a: string, b: string): number {
    const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
    const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const va = pa[i] ?? 0;
        const vb = pb[i] ?? 0;
        if (va !== vb) return va - vb;
    }
    return 0;
}

/**
 * Resolve the vision proxy model ID.
 *
 * The special value "qwen-plus-latest" (the default) resolves to the newest
 * qwen*-plus model served by the opencode-go provider in the catalog
 * (e.g. qwen3.8-plus over qwen3.7-plus). Any other value is returned unchanged.
 * Falls back to the alias itself when the catalog has no qwen*-plus model.
 */
export async function resolveVisionProxyModelId(configuredId: string): Promise<string> {
    if (configuredId !== VISION_PROXY_LATEST_ALIAS) {
        return configuredId;
    }
    try {
        await ensureModelsDevLoaded();
        const ids = getCatalogProviderModelIds("opencode-go");
        const plusModels = ids
            .filter((id) => /^qwen[\d.]*-plus$/.test(id))
            .filter((id) => !isModelDeprecated("opencode-go", id))
            .sort((a, b) => {
                const va = (a.match(/^qwen([\d.]+)-plus$/) ?? [])[1] ?? "";
                const vb = (b.match(/^qwen([\d.]+)-plus$/) ?? [])[1] ?? "";
                return compareVersions(vb, va);
            });
        return plusModels[0] ?? VISION_PROXY_LATEST_ALIAS;
    } catch {
        return VISION_PROXY_LATEST_ALIAS;
    }
}

/**
 * Check whether a model is marked as deprecated in the catalog.
 * Deprecated models are hidden from the model picker unless the user opts in.
 */
export function isModelDeprecated(providerId: ProviderId, modelId: string): boolean {
    return resolveModelMeta(providerId, modelId).status === "deprecated";
}

/**
 * Build a LanguageModelChatInformation entry (model picker) from resolved
 * metadata. Shared by the catalog-only and provider-list variants.
 */
function buildModelInfoFromMeta(providerId: ProviderId, modelId: string, meta: ModelMeta): LanguageModelChatInformation {
    const label = PROVIDER_LABELS[providerId];
    // Deprecated models keep a visible marker when shown (opt-in setting)
    const deprecatedPrefix = meta.status === "deprecated" ? l10n("[Depr] ") : "";
    // Zen free models: append " Free" only when the catalog name doesn't already carry it
    const nameSuffix = label.nameSuffix && !/\bfree\b/i.test(meta.displayName) ? label.nameSuffix : "";
    const name = `${deprecatedPrefix}${meta.displayName}${nameSuffix}`;
    const { enumValues, enumItemLabels, enumDescriptions, defaultEffort } = buildReasoningEnum(meta);

    return {
        id: modelId,
        name,
        detail: label.detail,
        tooltip: label.detail,
        family: label.family,
        version: "1.0.0",
        maxInputTokens: meta.contextLength,
        maxOutputTokens: meta.maxOutputTokens,
        isUserSelectable: true,
        capabilities: {
            toolCalling: meta.toolCalling,
            // Always declare imageInput=true so VS Code passes image data through.
            // Non-vision models handle images via the ask_image tool proxy internally.
            imageInput: true,
        },
        configurationSchema: {
            properties: {
                reasoningEffort: {
                    type: "string",
                    title: l10n("Reasoning Effort"),
                    enum: enumValues,
                    enumItemLabels: enumItemLabels,
                    enumDescriptions: enumDescriptions,
                    default: defaultEffort,
                    group: "navigation",
                },
            },
        },
    } satisfies LanguageModelChatInformation;
}

/**
 * Build a LanguageModelChatInformation entry (model picker) for an OpenCode
 * Go / Zen model through the provider-list merge chain. Callers must await
 * ensureOpencodeApiModelsLoaded(providerId) first.
 */
export function buildOpencodeModelInfo(providerId: ProviderId, modelId: string): LanguageModelChatInformation {
    return buildModelInfoFromMeta(providerId, modelId, resolveOpencodeModelMeta(providerId, modelId));
}

/**
 * Build the base picker entry for a model resolved from the models.dev
 * GLOBAL catalog (resolveGlobalModelMeta). Used by vendors whose own API
 * publishes a model list without capabilities (Cline Pass) or with partial
 * capabilities (Ollama Cloud). Display fields are provided by the caller.
 */
export function buildGlobalModelInfo(
    modelId: string,
    meta: ModelMeta,
    display: { family: string; detail: string; tooltip: string }
): LanguageModelChatInformation {
    const { enumValues, enumItemLabels, enumDescriptions, defaultEffort } = buildReasoningEnum(meta);
    return {
        id: modelId,
        name: meta.displayName,
        family: display.family,
        version: "1.0.0",
        detail: display.detail,
        tooltip: display.tooltip,
        maxInputTokens: meta.contextLength,
        maxOutputTokens: meta.maxOutputTokens,
        isUserSelectable: true,
        capabilities: {
            toolCalling: meta.toolCalling,
            // Always declare imageInput=true so VS Code passes image data through.
            // Non-vision models handle images via the ask_image tool proxy internally.
            imageInput: true,
        },
        configurationSchema: {
            properties: {
                reasoningEffort: {
                    type: "string",
                    title: l10n("Reasoning Effort"),
                    enum: enumValues,
                    enumItemLabels: enumItemLabels,
                    enumDescriptions: enumDescriptions,
                    default: defaultEffort,
                    group: "navigation",
                },
            },
        },
    } satisfies LanguageModelChatInformation;
}

/**
 * Build the OpenCodeGoModelItem request config from resolved metadata.
 * Shared by the catalog-only and provider-list variants.
 */
function buildModelConfig(modelId: string, meta: ModelMeta, override?: ModelMetaOverride): OpenCodeGoModelItem {
    const config: OpenCodeGoModelItem = {
        id: modelId,
        owned_by: "opencode",
        displayName: meta.displayName,
        baseUrl: meta.baseUrl,
        vision: meta.vision,
        supportsTemperature: meta.supportsTemperature,
        context_length: meta.contextLength,
        max_completion_tokens: meta.maxOutputTokens,
        apiMode: meta.apiMode,
        enable_thinking: true,
        include_reasoning_in_request: override?.includeReasoningInRequest ?? true,
        thinkingMode: meta.thinkingMode,
        sendThinkingParam: meta.sendThinkingParam,
        supportsNoneEffort: meta.supportsNoneEffort,
        cost: meta.cost,
    };

    // Only send an explicit effort when it is a real effort value
    // ("enabled"/"adaptive" are handled via the thinking flags instead).
    if (meta.defaultReasoningEffort && meta.defaultReasoningEffort !== "enabled" && meta.defaultReasoningEffort !== "adaptive") {
        config.reasoning_effort = meta.defaultReasoningEffort;
    }
    if (meta.thinkingBudget?.max !== undefined) {
        config.thinking_budget = meta.thinkingBudget.max;
    }
    if (override?.extra) {
        config.extra = { ...override.extra };
    }

    return config;
}

/**
 * Build the OpenCodeGoModelItem request config for an OpenCode Go / Zen model
 * through the provider-list merge chain. Callers must await
 * ensureOpencodeApiModelsLoaded(providerId) (and ensureModelsDevLoaded) first.
 */
export function getOpencodeModelConfig(modelId: string): OpenCodeGoModelItem {
    const providerId = resolveProviderForModelId(modelId);
    return buildModelConfig(modelId, resolveOpencodeModelMeta(providerId, modelId), MODEL_OVERRIDES[modelId]);
}

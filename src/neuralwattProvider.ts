/**
 * Neuralwatt Chat Model Provider.
 *
 * Integrates Neuralwatt Cloud models into GitHub Copilot Chat via the VS Code
 * Language Model API. Neuralwatt is an OpenAI-compatible inference API at
 * https://api.neuralwatt.com/v1 with Bearer token auth; its model catalog is
 * served by `GET /v1/models` (standard OpenAI fields plus a `metadata` block
 * with capabilities, reasoning contract, and limits).
 *
 * This provider extends BaseChatModelProvider which owns the shared request
 * lifecycle (timeout, cancellation, retry, base URL validation, headers,
 * delay, generic error handling, and the ask_image vision proxy loop).
 * Neuralwatt-specific behavior: dynamic model discovery from the Neuralwatt
 * API, authentication (separate secret key), and the OpenAI Chat Completions
 * dispatch (always apiMode "openai", no Anthropic/Responses endpoints).
 */

import * as vscode from "vscode";
import {
    CancellationToken,
    LanguageModelChatInformation,
    LanguageModelResponsePart,
    PrepareLanguageModelChatModelOptions,
    ProvideLanguageModelChatResponseOptions,
    Progress,
} from "vscode";

import type { ModelPreset } from "./types";
import { executeWithRetry } from "./utils";
import type { BaseModelItem } from "./baseProvider";
import {
    BaseChatModelProvider,
    reportNativeUsage,
    getRequestedReasoningEffort,
    type DispatchChatRequestParams,
} from "./baseProvider";
import { OpenaiApi } from "./openai/openaiApi";
import type { StreamUsage } from "./commonApi";
import { textTokenLength } from "./provideToken";
import { updateContextStatusBar, recordUsage, updateCumulativeTooltip, updateStatusBarWithApiPrompt } from "./statusBar";
import { logger } from "./logger";
import { l10n } from "./localize";
import {
    buildNeuralwattModelInfos,
    getNeuralwattModelConfig,
    NEURALWATT_BASE_URL,
} from "./neuralwattModels";

/**
 * VS Code Chat provider backed by the Neuralwatt Cloud API.
 *
 * Neuralwatt is an energy-transparent, OpenAI-compatible inference service.
 * Every response carries a top-level `energy` object; the provider ignores
 * that extension and consumes the standard OpenAI streaming shape.
 */
export class NeuralwattChatModelProvider extends BaseChatModelProvider<BaseModelItem> {
    /**
     * Create a Neuralwatt provider using the given secret storage for the API key.
     */
    constructor(secrets: vscode.SecretStorage, statusBarItem: vscode.StatusBarItem) {
        super(secrets, statusBarItem, {
            secretKey: "neuralwatt.apiKey",
            title: "Neuralwatt Provider API Key",
            prompt: "Enter your Neuralwatt API key",
            missingMessage: "Neuralwatt API key not found",
        });
    }

    /**
     * Get the list of available Neuralwatt language models.
     * Models are fetched dynamically from the Neuralwatt API with 1-minute caching.
     * The API key is optional: anonymous requests receive the public catalog.
     */
    async provideLanguageModelChatInformation(
        _options: PrepareLanguageModelChatModelOptions,
        _token: CancellationToken
    ): Promise<LanguageModelChatInformation[]> {
        const apiKey = (await this.secrets.get("neuralwatt.apiKey")) ?? undefined;
        return buildNeuralwattModelInfos(apiKey);
    }

    /**
     * Resolve the Neuralwatt model configuration from the VS Code model object.
     */
    protected async resolveModelConfig(model: LanguageModelChatInformation): Promise<BaseModelItem> {
        const apiKey = (await this.secrets.get("neuralwatt.apiKey")) ?? undefined;
        const config = await getNeuralwattModelConfig(model.id, apiKey);
        if (!config) {
            throw new Error(`Unknown Neuralwatt model: ${model.id}`);
        }
        return config;
    }

    /**
     * Apply reasoning effort and temperature/top_p from model preset or custom settings.
     * Returns a shallow copy to avoid mutating the shared config.
     */
    protected applyRequestOptions(baseConfig: BaseModelItem, options: ProvideLanguageModelChatResponseOptions): BaseModelItem {
        const um: BaseModelItem = { ...baseConfig };

        // Apply reasoning effort from model configuration to determine thinking mode
        const effort = getRequestedReasoningEffort(options);
        if (effort) {
            if (effort === "disabled" || effort === "none") {
                if (um.thinkingMode !== "always") {
                    um.include_reasoning_in_request = false;
                    if (um.supportsNoneEffort === true) {
                        // Neuralwatt accepts reasoning_effort: "none" to disable
                        // thinking. Keep enable_thinking=true so the field is sent.
                        um.enable_thinking = true;
                        um.reasoning_effort = "none";
                    } else {
                        // No explicit "none" level — omit the field and accept
                        // whatever the model does by default.
                        um.enable_thinking = false;
                        um.reasoning_effort = undefined;
                    }
                } else {
                    // The model cannot stop reasoning; never send a disabled setting.
                    um.enable_thinking = true;
                    um.include_reasoning_in_request = true;
                }
            } else {
                um.enable_thinking = true;
                um.include_reasoning_in_request = true;
                if (effort !== "enabled") {
                    um.reasoning_effort = effort;
                }
            }
        }

        // Inject temperature & top_p from model preset or custom settings
        // (reuses the opencodego.* settings namespace — extension-wide)
        if (um.supportsTemperature !== false) {
            const vscodeConfig = vscode.workspace.getConfiguration();
            const tempPreset = vscodeConfig.get<string>("opencodego.modelPreset", "custom");
            if (tempPreset !== "custom") {
                const presets = vscodeConfig.get<ModelPreset[]>("opencodego.modelPresets", []);
                const matchedPreset = presets.find((p) => p.id === tempPreset);
                if (matchedPreset) {
                    um.temperature = matchedPreset.temperature;
                }
            } else {
                const userTemperature = vscodeConfig.get<number | null>("opencodego.temperature", null);
                if (userTemperature !== null) {
                    um.temperature = userTemperature;
                }
                const userTopP = vscodeConfig.get<number | null>("opencodego.top_p", null);
                if (userTopP !== null) {
                    um.top_p = userTopP;
                } else {
                    um.top_p = undefined;
                }
            }
        } else {
            um.temperature = undefined;
            um.top_p = undefined;
        }

        return um;
    }

    /**
     * Dispatch the chat request to the Neuralwatt backend.
     * Neuralwatt is always OpenAI Chat Completions (no Anthropic/Responses endpoints).
     * The base class has already set up timeouts, retries, cancellation,
     * base URL validation, headers, and API key retrieval.
     */
    protected async dispatchChatRequest(params: DispatchChatRequestParams<BaseModelItem>): Promise<void> {
        const { model, config: um, messages, options, progress, token, abortController, retryConfig, dispatchFetch, requestHeaders } = params;
        const vscodeConfig = vscode.workspace.getConfiguration();

        const modelConfig = {
            includeReasoningInRequest: um.include_reasoning_in_request ?? true,
            vision: um.vision ?? false,
        };

        // Read Advanced Token indicator setting
        const enableThirdPartyIndicator = vscodeConfig.get<boolean>("opencodego.enableThirdPartyTokenIndicator", true);

        let usageReportedDuringStream = false;
        const collectedOutputText: string[] = [];
        const trackingProgress: Progress<LanguageModelResponsePart> = {
            report: (part) => {
                try {
                    if (part instanceof vscode.LanguageModelTextPart) {
                        collectedOutputText.push(part.value);
                    }
                    progress.report(part);
                } catch (e) {
                    console.error("[Neuralwatt] Progress.report failed", {
                        modelId: model.id,
                        error: e instanceof Error ? { name: e.name, message: e.message } : String(e),
                    });
                }
            },
        };

        // Calculate client-side token estimate for fallback (also updates Advanced Token indicator if enabled)
        const estimatedInputTokens = await updateContextStatusBar(messages, options.tools, model, this.statusBarItem!, modelConfig);

        // OpenAI Chat Completions API mode (Neuralwatt is always OpenAI-compatible)
        const openaiApi = new OpenaiApi(model.id);
        openaiApi.onUsage = (usage) => {
            usageReportedDuringStream = true;
            // Always report to native Copilot indicator (use original progress, not trackingProgress wrapper)
            reportNativeUsage(usage, progress);
            // Conditionally update Advanced Token indicator
            if (enableThirdPartyIndicator) {
                recordUsage(usage);
                updateCumulativeTooltip(this.statusBarItem!);
                updateStatusBarWithApiPrompt(usage.promptTokens, model.maxInputTokens || 128000, this.statusBarItem!);
            }
        };
        const openaiMessages = await openaiApi.convertMessages(messages, modelConfig);

        // requestBody
        let requestBody: Record<string, unknown> = {
            model: um.id ?? model.id,
            messages: openaiMessages,
            stream: true,
            stream_options: { include_usage: true },
        };

        requestBody = openaiApi.prepareRequestBody(requestBody, um, options);

        // Send chat request with retry
        const BASE_URL = um.baseUrl || NEURALWATT_BASE_URL;
        const url = `${BASE_URL.replace(/\/+$/, "")}/chat/completions`;
        logger.debug("request.body", { url, requestBody });
        const response = await executeWithRetry(async () => {
            const res = await dispatchFetch(url, {
                method: "POST",
                headers: requestHeaders,
                body: JSON.stringify(requestBody),
                signal: abortController.signal,
            });

            if (!res.ok) {
                const errorText = await res.text();
                console.error("[Neuralwatt] API error response", errorText);
                // Detect content moderation rejection for images — skip retries, this won't recover
                if (errorText.includes("image is sensitive")) {
                    throw new Error(`IMAGE_SENSITIVE: ${errorText}`);
                }
                throw new Error(
                    `API error: [${res.status}] ${res.statusText}${errorText ? `\n${errorText}` : ""}\nURL: ${url}`
                );
            }

            return res;
        }, retryConfig);

        if (!response.body) {
            throw new Error("No response body from Neuralwatt API");
        }

        await openaiApi.processStreamingResponse(response.body, trackingProgress, token);

        // --- Second round: handle ask_image tool call interception ---
        // (vision proxy for non-vision models — shared logic in base class)
        await this._handleInterceptedToolCall({
            api: openaiApi,
            apiMode: "openai",
            model: model,
            um: um,
            baseUrl: BASE_URL,
            dispatchFetch: dispatchFetch,
            requestHeaders: requestHeaders,
            retryConfig: retryConfig,
            abortController: abortController,
            trackingProgress: trackingProgress,
            token: token,
            options: options,
        });

        // Fallback: if API did not return usage data, use client-side calculation for native indicator
        if (!usageReportedDuringStream) {
            const outputText = collectedOutputText.join("");
            const estimatedOutputTokens = outputText ? await textTokenLength(outputText) : 0;
            const fallbackUsage: StreamUsage = {
                promptTokens: estimatedInputTokens,
                completionTokens: estimatedOutputTokens,
            };
            reportNativeUsage(fallbackUsage, progress);
            if (enableThirdPartyIndicator) {
                recordUsage(fallbackUsage);
                updateCumulativeTooltip(this.statusBarItem!);
            }
        }
    }

    /**
     * Neuralwatt only accepts the standard OpenAI request shape; the `thinking`
     * body param is never sent, including in the vision-proxy follow-up round.
     * Thinking is controlled exclusively through `reasoning_effort`.
     */
    protected _sendThinkingParamInVisionRound(um: BaseModelItem): boolean {
        return um.sendThinkingParam === true;
    }

    /**
     * Provider-specific error messages for Neuralwatt.
     * Handles authentication failures and image content moderation rejection.
     */
    protected _getProviderSpecificErrorMessage(err: unknown, modelId: string): string | undefined {
        const errMessage = err instanceof Error ? err.message : String(err);

        // Neuralwatt returns 401 for a missing/invalid/expired key and 403 for
        // keys without access to the requested model or with no remaining credit.
        if (errMessage.includes("[401]") || errMessage.includes("[403]")) {
            logger.error("request.error", {
                modelId,
                error: "neuralwatt_auth_failed",
                errorMessage: errMessage,
            });
            return l10n("Neuralwatt authentication failed. Check your API key and account credit, then try again.");
        }

        // Detect image content moderation rejection from the API
        if (errMessage.includes("IMAGE_SENSITIVE:")) {
            logger.error("request.error", {
                modelId,
                error: "image_sensitive",
                errorMessage: errMessage,
            });
            return l10n("The image you sent was flagged as sensitive by the content moderation system. Please try a different image.");
        }

        return undefined;
    }
}

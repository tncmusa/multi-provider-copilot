#!/usr/bin/env node
/**
 * Provider reasoning-contract verification.
 *
 * Checks the extension's ACTUAL compiled model-picker logic (out/) against
 * the live provider model lists — the "pull exactly from the provider's
 * list" contract:
 *
 *   OpenCode Go:   GET {go base}/models        (capabilities.reasoning)
 *   OpenCode Zen:  GET {console base}/models   (capabilities.reasoning, -free)
 *   Cline Pass:    GET https://api.cline.bot/api/v1/models (IDs; caps from models.dev global)
 *   Ollama Cloud:  GET https://ollama.com/api/tags (capability flags)
 *   NanoGPT:       GET https://nano-gpt.com/api/v1/models?detailed=true (reasoning_efforts)
 *   Neuralwatt:    GET https://api.neuralwatt.com/v1/models (metadata.reasoning)
 *
 * For every model it verifies:
 *   1. The "none" (disable thinking) picker option appears exactly when
 *      the provider's own data allows disabling thinking.
 *   2. The picker's effort levels match the provider's published list.
 * Plus hardcoded spot checks for the models that motivated this contract
 * (e.g. deepseek-v4.1-flash has NO disable option on the Go tier because
 * OpenCode publishes no toggle/none for it there).
 *
 * Usage:
 *   npm run compile
 *   node scripts/check-provider-reasoning.mjs
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";

// ── VS Code runtime shim (same pattern as test-vision-history.mjs) ──
const require = createRequire(import.meta.url);
const Module = require("node:module");
const originalLoad = Module._load;
const vscodeShim = {
    env: { language: "en" },
    window: {
        createOutputChannel: () => ({
            debug() { },
            info() { },
            warn() { },
            error() { },
            dispose() { },
        }),
    },
    workspace: {
        getConfiguration: () => ({ get: (_key, fallback) => fallback }),
    },
};
Module._load = function (request, parent, isMain) {
    if (request === "vscode") {
        return vscodeShim;
    }
    return originalLoad(request, parent, isMain);
};

const { logger } = await import("../out/logger.js");
logger.init();

const { ensureModelsDevLoaded, getCatalogProviderModelIds } = await import("../out/modelsDev.js");
const {
    ensureOpencodeApiModelsLoaded,
    getApiModelIds,
    getOpencodeApiModelEntry,
} = await import("../out/opencodeApiModels.js");
const { buildOpencodeModelInfo } = await import("../out/catalogModels.js");
const { MODEL_OVERRIDES } = await import("../out/modelOverrides.js");
const { buildNeuralwattModelInfos } = await import("../out/neuralwattModels.js");
const { buildNanoGptModelInfos } = await import("../out/nanoGptModels.js");
const { buildClinePassModelInfos } = await import("../out/clinePassModels.js");
const { buildOllamaCloudModelInfos } = await import("../out/ollamaCloudModels.js");

// ── Helpers ──

/** The reasoning effort enum of a picker entry. */
function reasoningEnumOf(info) {
    return info.configurationSchema?.properties?.reasoningEffort?.enum ?? [];
}

/** The default effort of a picker entry. */
function defaultEffortOf(info) {
    return info.configurationSchema?.properties?.reasoningEffort?.default;
}

/** Find a picker entry by exact ID. */
function findById(infos, id) {
    const info = infos.find((i) => i.id === id);
    assert.ok(info, `model ${id} missing from the picker list`);
    return info;
}

/** Fetch JSON with a timeout. */
async function fetchJson(url, timeoutMs = 30000) {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
        throw new Error(`[${response.status}] ${response.statusText} for ${url}`);
    }
    return response.json();
}

/** Effort levels of an OpenCode provider-list reasoning block (none/disabled removed). */
function providerEfforts(reasoning) {
    return (reasoning?.effort ?? []).filter((e) => e !== "none" && e !== "disabled");
}

/** Whether the provider-list reasoning block allows disabling thinking. */
function providerCanDisable(reasoning) {
    if (!reasoning?.supported) return false;
    return reasoning.toggle === true || (reasoning.effort ?? []).includes("none");
}

let checkedModels = 0;
let violations = 0;

/**
 * Verify one OpenCode (Go/Zen) picker entry against its provider-list entry.
 * Models with a thinkingMode MODEL_OVERRIDE are skipped (manual escape hatch).
 */
function checkOpencodeModel(providerId, info) {
    if (MODEL_OVERRIDES[info.id]?.thinkingMode) {
        return;
    }
    const entry = getOpencodeApiModelEntry(providerId, info.id);
    if (!entry?.capabilities?.reasoning) {
        return;
    }
    checkedModels++;
    const reasoning = entry.capabilities.reasoning;
    const enumValues = reasoningEnumOf(info);
    const expectedDisabled = providerCanDisable(reasoning);
    assert.equal(
        enumValues.includes("none"),
        expectedDisabled,
        `${info.id}: "none" option should ${expectedDisabled ? "" : "NOT "}exist (provider: toggle=${reasoning.toggle}, effort=${JSON.stringify(reasoning.effort)})`
    );
    const enumEfforts = enumValues.filter((v) => v !== "none" && v !== "disabled" && v !== "enabled" && v !== "adaptive");
    assert.deepEqual(
        enumEfforts,
        providerEfforts(reasoning),
        `${info.id}: picker efforts must match the provider list`
    );
}

// ── OpenCode Go ──

console.log("── OpenCode Go (provider list: /models) ──");
await ensureModelsDevLoaded();
await ensureOpencodeApiModelsLoaded("opencode-go");
const apiIds = await getApiModelIds();
const goIds = getCatalogProviderModelIds("opencode-go").filter((id) => apiIds.size === 0 || apiIds.has(id));
const goInfos = goIds.map((id) => buildOpencodeModelInfo("opencode-go", id));
console.log(`  models in picker: ${goInfos.length}`);

// Spot checks — the contracts that motivated this verification
assert.deepEqual(
    reasoningEnumOf(findById(goInfos, "deepseek-v4.1-flash")),
    ["low", "high", "max"],
    "deepseek-v4.1-flash: the Go tier publishes effort [low,high,max] with NO toggle/none → no disable option"
);
assert.deepEqual(reasoningEnumOf(findById(goInfos, "gpt-5.6-luna")), ["none", "low", "medium", "high", "xhigh", "max"]);
assert.deepEqual(reasoningEnumOf(findById(goInfos, "minimax-m3")), ["none", "adaptive"]);
assert.deepEqual(reasoningEnumOf(findById(goInfos, "qwen3.7-plus")), ["none", "enabled"]);
assert.deepEqual(reasoningEnumOf(findById(goInfos, "kimi-k3")), ["max"]);
assert.deepEqual(reasoningEnumOf(findById(goInfos, "mimo-v2.6-pro")), ["enabled"]);
assert.equal(defaultEffortOf(findById(goInfos, "deepseek-v4.1-flash")), "max");

for (const info of goInfos) {
    checkOpencodeModel("opencode-go", info);
}
console.log(`  contract checks passed for ${goInfos.length} models`);

// ── OpenCode Zen free (console list) ──

console.log("── OpenCode Zen free (console list: /models) ──");
await ensureOpencodeApiModelsLoaded("opencode");
const zenIds = getCatalogProviderModelIds("opencode").filter((id) => id.endsWith("-free"));
const zenInfos = zenIds.map((id) => buildOpencodeModelInfo("opencode", id));
console.log(`  models in picker: ${zenInfos.length}`);

assert.deepEqual(
    reasoningEnumOf(findById(zenInfos, "deepseek-v4.1-flash-free")),
    ["none", "low", "high", "max"],
    "deepseek-v4.1-flash-free: the console tier publishes a toggle → disable option exists"
);
for (const info of zenInfos) {
    checkOpencodeModel("opencode", info);
}
console.log(`  contract checks passed for ${zenInfos.length} models`);

// ── Neuralwatt ──

console.log("── Neuralwatt (metadata.reasoning contract) ──");
const nwInfos = await buildNeuralwattModelInfos();
console.log(`  models in picker: ${nwInfos.length}`);

assert.deepEqual(
    reasoningEnumOf(findById(nwInfos, "neuralwatt/deepseek-v4.1-flash")),
    ["none", "max", "xhigh", "high", "low"],
    "Neuralwatt deepseek-v4.1-flash: supported_efforts includes none → disable option"
);
assert.deepEqual(reasoningEnumOf(findById(nwInfos, "neuralwatt/glm-5.3")), ["max", "high", "low"], "mandatory → no disable option");
assert.deepEqual(reasoningEnumOf(findById(nwInfos, "neuralwatt/qwen3.6-35b-fast")), ["none"]);
assert.deepEqual(reasoningEnumOf(findById(nwInfos, "neuralwatt/gemma-4-31b")), ["none", "max"]);

// Generic invariant against the raw provider metadata
const nwRaw = await fetchJson("https://api.neuralwatt.com/v1/models");
const nwById = new Map((nwRaw.data ?? []).map((m) => [m.id, m]));
for (const info of nwInfos) {
    const entry = nwById.get(info.id.replace(/^neuralwatt\//, ""));
    if (!entry?.metadata?.reasoning) continue;
    checkedModels++;
    const reasoning = entry.metadata.reasoning;
    const expectedDisabled = reasoning.mandatory !== true;
    assert.equal(
        reasoningEnumOf(info).includes("none"),
        expectedDisabled,
        `${info.id}: "none" should ${expectedDisabled ? "" : "NOT "}exist (mandatory=${reasoning.mandatory})`
    );
}
console.log(`  contract checks passed for ${nwInfos.length} models`);

// ── NanoGPT ──

console.log("── NanoGPT (reasoning_efforts contract) ──");
const ngInfos = await buildNanoGptModelInfos();
console.log(`  models in picker: ${ngInfos.length}`);

assert.deepEqual(
    reasoningEnumOf(findById(ngInfos, "nanogpt/z-ai/glm-5.3-flash")),
    ["low", "high", "max"],
    "NanoGPT glm-5.3-flash: reasoning_efforts [low,high,max] has NO none → no disable option"
);
// Full-catalog model that is NOT included in the subscription must still be listed.
assert.deepEqual(
    reasoningEnumOf(findById(ngInfos, "nanogpt/z-ai/glm-5.3-uncensored")),
    ["low", "high", "max"],
    "NanoGPT glm-5.3-uncensored: full-catalog (pay-as-you-go) model must be listed"
);
assert.deepEqual(reasoningEnumOf(findById(ngInfos, "nanogpt/tencent/hy4-flash")), ["none", "high"]);
assert.deepEqual(reasoningEnumOf(findById(ngInfos, "nanogpt/inception/mercury-2.5-preview")), ["none", "low", "medium", "high"]);

// Generic invariant against the raw provider metadata (full catalog, paused entries excluded)
const ngRaw = await fetchJson("https://nano-gpt.com/api/v1/models?detailed=true");
const ngById = new Map(
    (ngRaw.data ?? []).filter((m) => m.available !== false).map((m) => [m.id, m])
);
for (const info of ngInfos) {
    const entry = ngById.get(info.id.replace(/^nanogpt\//, ""));
    if (!entry) continue;
    checkedModels++;
    const efforts = entry.reasoning_efforts ?? [];
    const hasReasoning = entry.capabilities?.reasoning === true;
    const expectedDisabled = !hasReasoning || efforts.includes("none");
    assert.equal(
        reasoningEnumOf(info).includes("none"),
        expectedDisabled,
        `${info.id}: "none" should ${expectedDisabled ? "" : "NOT "}exist (reasoning_efforts=${JSON.stringify(efforts)})`
    );
}
console.log(`  contract checks passed for ${ngInfos.length} models`);

// ── Cline Pass ──

console.log("── Cline Pass (live /models list; caps from models.dev global) ──");
const cpInfos = await buildClinePassModelInfos();
console.log(`  models in picker: ${cpInfos.length}`);

// Filtering rules
assert.ok(cpInfos.length > 0, "Cline list should not be empty");
assert.ok(cpInfos.every((i) => !i.id.endsWith(":batch")), "no :batch variants");
assert.ok(cpInfos.every((i) => !i.id.includes("/~")), "no ~-prefixed internal aliases");
assert.ok(cpInfos.every((i) => !i.id.includes("gpt-audio")), "no audio models");
// Capabilities via the models.dev global entry (deepseek-v4.1-flash-1017:
// reasoning=true, no reasoning_options → "enabled" only)
assert.deepEqual(
    reasoningEnumOf(findById(cpInfos, "cline-pass/deepseek/deepseek-v4.1-flash-1017")),
    ["enabled"]
);
console.log(`  contract checks passed for ${cpInfos.length} models`);

// ── Ollama Cloud ──

console.log("── Ollama Cloud (live /api/tags capability flags) ──");
const ocInfos = await buildOllamaCloudModelInfos();
console.log(`  models in picker: ${ocInfos.length}`);

assert.ok(!ocInfos.some((i) => i.id === "ollama-cloud/clef:27b"), "decision models (no completion capability) are excluded");
assert.deepEqual(
    reasoningEnumOf(findById(ocInfos, "ollama-cloud/deepseek-v4.1-flash")),
    ["none", "enabled"],
    "thinking-capable model → none + enabled toggle"
);
assert.deepEqual(reasoningEnumOf(findById(ocInfos, "ollama-cloud/gpt-oss:120b")), ["none", "enabled"]);

// Generic invariant against the raw provider list
const ocRaw = await fetchJson("https://ollama.com/api/tags");
const ocById = new Map((ocRaw.models ?? []).map((m) => [m.name, m]));
for (const info of ocInfos) {
    const entry = ocById.get(info.id.replace(/^ollama-cloud\//, ""));
    if (!entry) continue;
    checkedModels++;
    const caps = entry.capabilities ?? [];
    const thinking = caps.includes("thinking");
    const enumValues = reasoningEnumOf(info);
    if (!thinking) {
        assert.deepEqual(enumValues, ["none"], `${info.id}: non-thinking model → none only`);
    } else {
        assert.ok(enumValues[0] === "none" && enumValues[1] === "enabled", `${info.id}: thinking model → none + enabled`);
    }
    assert.equal(info.capabilities?.toolCalling, caps.includes("tools"), `${info.id}: toolCalling from provider flags`);
    assert.equal(info.capabilities?.imageInput, true, `${info.id}: imageInput always declared`);
}
console.log(`  contract checks passed for ${ocInfos.length} models`);

// ── Summary ──

console.log("");
console.log(`✔ All provider reasoning contracts verified (${checkedModels} generic checks).`);

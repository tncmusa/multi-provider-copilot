# OpenCode Go Copilot Provider — AGENTS.md

> **所有更改必须通过 `npm run compile` / `npx tsc --noEmit` 编译检查无错误通过。**  
> **每次更改后，必须同步更新本文档 (`AGENTS.md`) 以反映代码变更。**

---

## 目录

1. [项目详细介绍](#1-项目详细介绍)
2. [详细逻辑架构](#2-详细逻辑架构)
3. [程序文件索引](#3-程序文件索引)
4. [函数定义大全](#4-函数定义大全)
5. [编译与构建](#5-编译与构建)
6. [开发规范](#6-开发规范)

---

## 1. 项目详细介绍

### 1.1 概述

**OpenCode Go Copilot Provider** 是一个 VS Code 扩展，它将 OpenCode Go 平台的 AI 语言模型集成到 GitHub Copilot Chat 中。用户可以在 VS Code 的 Copilot Chat 界面中选择并使用 OpenCode Go 提供的各种模型（如 DeepSeek、GLM、Qwen、MiMo、MiniMax、Kimi 等系列），享受智能代码补全、聊天对话、Git 提交消息生成等功能。

扩展同时支持 **Cline Pass** 作为第二个独立提供商。Cline Pass 是 Cline 平台的月度订阅服务，通过 OpenAI 兼容的 Chat Completions 端点（`https://api.cline.bot/api/v1`）提供开源模型；模型列表从提供商自己的 `GET /v1/models` 端点动态发现（公开端点，无需 Key），能力元数据由 models.dev 全局目录条目回退解析。两个提供商共享请求生命周期基础设施（`BaseChatModelProvider`），各自独立注册为 VS Code 语言模型提供商。

扩展还注册了 **Ollama Cloud**（`ollamacloud`，`https://ollama.com/api`，Ollama 原生 NDJSON 流式格式，从 `GET /api/tags` 动态发现模型与 `capabilities` 能力标志）、**NanoGPT Subscription**（`nanogpt`，`https://nano-gpt.com/api/subscription/v1`，从 `GET /api/v1/models?detailed=true` **全量目录**动态发现模型与能力，含未包含在订阅内的按量计费模型）和 **Neuralwatt**（`neuralwatt`，`https://api.neuralwatt.com/v1`，OpenAI 兼容，从 `GET /v1/models` 的 `metadata` 块动态发现模型、能力与限制）三个额外提供商。当前共注册 **5 个** VS Code 语言模型提供商，全部共享 `BaseChatModelProvider` 请求生命周期。

> **统一数据源策略（2026-12 起）：** 全部提供商的模型列表与能力元数据优先取自**提供商自己的 API**（OpenCode Go/Zen 的 `/models`、Cline 的 `/models`、Ollama 的 `/api/tags`、NanoGPT 的 `/api/v1/models?detailed=true` 全量目录、Neuralwatt 的 `/v1/models` metadata），models.dev 目录仅作回退（提供商列表不可达时）及提供商未发布字段（apiMode、deprecation 状态、interleaved）的来源。合并链：`MODEL_OVERRIDES > 提供商列表 > models.dev 目录 > 保守默认值`。

### 1.2 核心能力

| 能力                         | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chat 模型提供商**          | 实现 `LanguageModelChatProvider` 接口，向 VS Code 注册为 `opencodego` 厂商                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **多提供商注册**             | 除 OpenCode Go 外，还注册 Cline Pass（`clinepass`）、Ollama Cloud（`ollamacloud`）、NanoGPT（`nanogpt`）、Neuralwatt（`neuralwatt`）。每个厂商在 `package.json` 的 `contributes.languageModelChatProviders` 声明（`vendor` + `displayName` + `managementCommand`），并经 `vscode.lm.registerLanguageModelChatProvider(vendor, instance)` 注册；两者 vendor 必须一致                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **多模型支持**               | 模型列表与能力以**提供商自有 `/models` 列表为主源**（OpenCode Go/Zen、Cline、Ollama、NanoGPT、Neuralwatt 全部动态发现），models.dev 目录为回退，覆盖 GLM、Kimi、DeepSeek、MiMo、MiniMax、Qwen 等全系列模型（含 gpt-5.6-luna、grok-4.5、hy3、qwen3.8-max 等新模型），统一通过推理强度选择器切换思考模式。可选开启 OpenCode Zen 免费模型（`opencode` 服务商，`-free` 后缀过滤）。元数据（上下文长度、视觉、思考模式、温度支持、API 端点等）全部自动获取，无需硬编码模型列表                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **自动模型发现**             | 模型列表与能力以**提供商自有 `/models` 列表为主源**（公开端点，1 分钟 TTL 缓存，兼作启动并发激活去重），models.dev 目录为回退。通过 `opencodego.enableAutoModelDiscovery` 配置（默认开启）控制是否按提供商 `/models` 列表过滤模型选择器（不可用模型隐藏；端点公开，无需 API Key 也能过滤）。服务商 URL、模型列表、参数（含 `capabilities.reasoning` 思考强度/toggle/budget、temperature/top_p/top_k、limit、cost、modalities、tools）均自动获取；提供商列表不可达时回退 models.dev 目录，再不可达降级为空列表，待下次拉取恢复                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **目录容灾回退**             | 目录获取采用三级回退链：官方 `models.dev`（10 秒超时）→ 镜像（`opencodego.modelsDevMirrorUrl`，默认 `https://modelsdev-mirror.onesoft.top/catalog.json`，30 秒超时，请求头携带 `platform: opencode-go-copilot` 及可选 `x-mirror-token`）→ 硬编码兜底目录快照。镜像/兜底命中时按 1 分钟间隔持续重试官方源，官方恢复后自动切回                                                                                                                                                                                                                                                                                                                                                                                                   |
| **OpenCode Zen 免费模型**    | 通过设置开关启用，从 `models.dev` 目录的 `opencode` 服务商获取模型列表并过滤出 `-free` 后缀的免费模型，以 `OpenCode Zen` 标识追加到模型选择器。元数据合并链与 Go 模型完全统一：`MODEL_OVERRIDES` > 目录条目 > 保守默认值。支持内存缓存（1 分钟 TTL）                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **多 API 模式**              | 支持 **OpenAI 兼容格式** (`/chat/completions`)、**Anthropic 格式** (`/v1/messages`) 和 **OpenAI Responses 格式** (`/responses`，当前用于 `grok-4.5`)；Grok 4.5 强制启用 thinking，不提供禁用选项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **流式推理**                 | 支持 SSE (Server-Sent Events) 流式响应，实时输出文本和工具调用                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Thinking/推理**            | 支持模型的推理过程展示 ("thinking" 状态)，包括 XML think 块解析                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **工具调用 (Tool Calling)**  | 支持 VS Code 的 LanguageModelToolCallPart 机制                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **图片代理 (Tool-based)**    | 为不支持视觉的模型注入 `ask_image` 工具，模型可自主选择调用视觉模型（默认 Qwen3.6-Plus）回答关于图片的具体问题，支持多轮 API 请求完成"调用工具→提问→获取答案→继续回答"的完整流程。与旧版 `describe_image` 不同，`ask_image` 允许模型针对图片提出具体问题（如"按钮是什么颜色？"），视觉模型会针对性回答。每次内部视觉调用完成后还会输出专用 MIME 的 `LanguageModelDataPart`，下一轮从该记录重建标准 tool call + tool result，保持跨轮上下文。视觉模型 ID、查询提示词和思考模式均可通过设置配置；视觉代理会在同一个 thinking 块中显示“正在根据图片提问：[问题]”并实时追加视觉模型流式输出                                                                                                                                                                        |
| **MCP 工具图片支持**        | 完整支持 MCP 工具（如 Chrome DevTools `take_screenshot`、photoshop-mcp 等）返回的图片：`type: image`/带 blob 的 `resource` 直接以图片 data part 接收；`resource`/`resource_link`（无 blob）则以 `application/vnd.code.resource-link` data part 接收，扩展会解析其中的 URI 并通过 `vscode.workspace.fs.readFile` 读取实际图片字节（VS Code 为 `vscode-chat-response-resource://` 注册了文件系统提供者）。视觉模型收到图片（image block 直发；OpenAI 模式下工具结果内图片移入后续 `user` 消息，`tool.content` 恒为字符串），非视觉模型存入 `_localImages` 供 `ask_image` 代理使用；解析失败时以文本形式提示 URI                                                                                                                                                                                                                                                                                                                                                                                             |
| **Token 计数**               | 使用 `o200k_base` tiktoken 分词器精确统计 token 用量                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **状态栏**                   | 实时显示当前会话 token 使用量、累计用量、缓存命中率                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **原生 Token 指示器**        | 始终启用，向 Copilot Chat 原生 Token 指示器报告 token 用量。通过发送 MIME 类型为 `usage` 的 `LanguageModelDataPart`（TextEncoder 编码 JSON）实现，无需自建状态栏。依赖 VS Code/Copilot Chat 1.116+ 对外部模型 `usage` data part 的识别                                                                                                                                                                                                                                                                                                                                                  |
| **高级 Token 指示器**        | 可通过 `opencodego.enableThirdPartyTokenIndicator` 配置（默认开启）控制 VS Code 状态栏中的高级Token计数器。关闭后仅显示原生指示器                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Git 提交消息生成**         | 一键生成 Conventional Commit 格式的 Git 提交消息，支持 `auto` 语言模式自动从历史提交检测语言                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **多仓库支持**               | 支持多根工作区 (multi-root) 中多个 Git 仓库的提交消息生成                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **模型预设**                 | 支持通过命令面板快速切换 temperature/top_p 预设（🎯 Precise/⚖️ Balanced/🔥 Creative），也支持手动自定义输入                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **国际化**                   | 内置简体中文 (zh-cn) 中英文双语界面                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **重试机制**                 | 可配置的指数退避重试策略，应对网络抖动和限流 (429)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **请求延迟**                 | 可配置的请求间隔延迟，避免触发 API 限流                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **超时控制**                 | 可配置的请求超时时间（默认 10 分钟）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **HTTP 安全检查**            | 始终强制校验 Base URL：拒绝非 HTTP 协议；针对 `http:` 协议仅允许 localhost、127.0.0.1、::1、192.168.\*、10.\*、0.0.0.0 等本地/私有网络地址，远程端点强制使用 HTTPS                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **会话 Header**              | OpenCode Go 推理请求自动携带 `x-opencode-session` header（服务端 2026-09-05 起强制要求，用于路由和 prompt-cache 优化）。**仅 `opencode-go` 服务商模型发送**；OpenCode Zen（`-free`）、Cline Pass、Ollama Cloud、NanoGPT 端点一律不发送。会话 ID 由 `SHA-256(模型 ID + 首条用户消息文本)` 确定性推导为 UUID 格式，无文本锚点（如纯图片会话）时回退随机 UUID（`src/opencodeSession.ts`）                                                                                                                                                                                            |
| **立即取消**                 | 取消请求时通过 `reader.cancel()` 立即中断流式读取，停止后台接收                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **视觉代理配置**             | 支持通过设置 `opencodego.visionProxyModel`、`opencodego.visionProxyThinking` 配置图片代理所使用的视觉模型和思考模式。`opencodego.visionProxyThinking` 默认关闭，关闭时内部请求通过 `modelOptions.thinking={ type: false }` / `reasoning_effort="disabled"` 禁用视觉模型思考；OpenAI 兼容请求体默认不再发送 `thinking` 字段（按模型 opt-in），禁用通过 `reasoning_effort: "none"`（支持 none 档的模型）或不发送思考参数实现                                                                                                                                                                                                                                                     |
| **安装欢迎页 (Walkthrough)** | 首次安装且未配置 API Key 时自动打开引导向导，指引用户设置 API Key 和打开语言模型管理器。包含 3 个步骤：设置 API Key、显示模型、高级设置。通过 `onStartupFinished` 激活事件确保在 VS Code 启动后立即检测                                                                                                                                                                                                                                                                                                                                                                                 |

### 1.3 模型清单

> **模型列表与能力以提供商自有 `/models` 列表为主源**（1 分钟缓存，公开端点），models.dev 目录（`catalog.json`）为回退。模型 ID、显示名、上下文长度、输出上限、视觉能力、思考模式、思考强度（`capabilities.reasoning.effort/toggle/budget`）、温度支持等从提供商列表自动获取；apiMode、deprecation 状态等提供商未发布的字段由目录回退解析，无内置硬编码模型列表。`src/modelOverrides.ts` 仅维护两者均无法表达的少量覆盖项（如 Anthropic 格式的 apiMode、`reasoning_split` 参数），合并链中优先级最高。

#### 模型来源

| 服务商 (Provider) | 来源 | 过滤规则 | 分组 (family) |
| ----------------- | ---- | -------- | ------------- |
| `opencode-go`（OpenCode Go） | **提供商自有 `GET {baseUrl}/models`**（公开端点，含 `capabilities.reasoning.{supported,effort[],toggle,budget}`、temperature/top_p/top_k、limit、cost、modalities、tools）为主源；models.dev 目录为回退 | 可选按 API `/models` 列表过滤可用性（公开端点，无需 Key） | `OpenCodeGo` |
| `opencode`（OpenCode Zen） | **提供商自有 `GET {consoleBaseUrl}/models`**（console 层列表）为主源；models.dev 目录为回退 | 仅保留 `-free` 后缀 | `OpenCode Zen` |
| `cline-pass/*`（Cline Pass） | 提供商自有 `GET https://api.cline.bot/api/v1/models`（公开；Key 可选）动态列表，过滤 `:batch`/`~` 别名/非文本模型 | 能力由 models.dev **全局目录条目**回退解析（提供商不发布能力元数据） | `ClinePass` |
| `ollama-cloud/*`（Ollama Cloud） | 提供商自有 `GET https://ollama.com/api/tags`（公开）动态列表，过滤无 `completion` 能力的模型 | 能力标志（thinking/tools/vision）取自提供商；limit/effort 由 models.dev 全局条目回退 | `OllamaCloud` |
| `nanogpt/*`（NanoGPT） | `GET https://nano-gpt.com/api/v1/models?detailed=true`（**全量目录**，1 分钟缓存；订阅端点仅返回订阅内模型，会漏掉按量计费模型） | 排除 `auto-model*`/`nano-gpt-help` 及 `available: false` 暂停条目；未包含在订阅内的模型在选择器中标记 `Pay-as-you-go` | `NanoGPT` |
| `neuralwatt/*`（Neuralwatt） | `GET https://api.neuralwatt.com/v1/models`（1 分钟缓存；匿名请求返回公共目录，API Key 仅扩展私有模型） | 仅保留文本输出模型；默认隐藏 deprecated（`opencodego.showDeprecatedModels` 可显示） | `Neuralwatt` |

> Go 服务商当前收录模型包括但不限于：`glm-5/5.1/5.2`、`kimi-k3/k2.5/k2.6/k2.7-code`、`deepseek-v4-pro/flash`、`mimo-v2-pro/omni/v2.5-pro/v2.5`、`minimax-m3/m2.7/m2.5`、`qwen3.5/3.6/3.7-plus`、`qwen3.7-max`、`qwen3.8-max`、`gpt-5.6-luna`、`grok-4.5`、`hy3` 等。实际显示取决于目录收录与 API 可用性。
> Zen 免费模型（`-free` 后缀）包括但不限于：`big-pickle`、`deepseek-v4-flash-free`、`minimax-m3-free`、`minimax-m2.5-free`、`ring-2.6-1t-free`、`nemotron-3-super-free` 等。
> 兜底快照：`src/hardcodedModelList.ts` 内置 2026-08-04 的官方目录快照，含 opencode-go（24 个）与 opencode（85 个，其中 22 个 `-free` 免费模型）的**完整模型元数据**（limit、cost、reasoning_options、attachment、modalities 等），仅作官方目录与镜像均不可达时的最后防线。发布构建（`.github/workflows/release.yml`）会先运行 `scripts/update-hardcoded-catalog.mjs` 自动刷新该快照（拉取官方目录 → 提取两个服务商 → 重写文件），失败时保留旧快照不阻断构建；数据有变化时随版本号变更在同一 commit 推送。

#### 思考强度自动推导（`capabilities.reasoning` / `reasoning_options`）

提供商自有 `/models` 列表通过 `capabilities.reasoning` 字段（`{supported, effort[], toggle?, budget?}`）提供每个模型的思考能力（models.dev 目录回退时使用等价的 `reasoning_options`），映射规则：

| 目录数据 | 推导结果 | 示例 |
| -------- | -------- | ---- |
| `{"type":"effort","values":["high","max"]}`（无 `toggle`，无 `none`） | `switchable`，仅强度档 `高/极高`，**无 `禁用思考` 选项**（模型无法关闭思考） | glm-5.3-flash、glm-5.2、deepseek-v4-*、kimi-k3 (`["max"]`) |
| `{"type":"effort","values":[...,"none",...]}` | `switchable`，`none` 映射为 `禁用思考` 档（发送 `reasoning_effort: "none"`） | gpt-5.6-luna（6 档）、hy3 |
| `{"type":"toggle"}` | `switchable`，`禁用思考/思考`；`sendThinkingParam=true`（发送 `thinking` 请求体字段） | qwen3.x、minimax-m3、Zen 免费模型 |
| `reasoning=true` 且 `reasoning_options=[]` | `always`（思考常开，无开关） | glm-5/5.1、kimi-k2.x、kimi-k2.7-code、mimo 系列 |
| `{"type":"budget_tokens","max":N}` | `thinking_budget`（`thinking` 请求体内 `budget_tokens`） | qwen3.5/3.6 (81920)、qwen3.7/3.8 (262144) |

> **"禁用思考" 选项可见性规则（2026-09 起）：** 模型选择器仅在模型**确实能关闭思考**时提供 `禁用思考` 档——即目录 effort 列表含 `none`，或 `reasoning_options` 含 `toggle`。仅有 effort 档而无 `none`/`toggle` 的模型（如 glm-5.3-flash、glm-5.2、deepseek-v4-pro、kimi-k2.7-code）只显示强度档；`thinkingMode: "always"` 的模型（含 `MODEL_OVERRIDES` 强制，如 grok-4.5）永不显示 `禁用思考`。

> **枚举值必须用 `"none"`（2026-12 起）：** 关闭思考的枚举值统一为 `"none"`（本地标签仍为 `Disabled`/`禁用思考`），**不能**用 `"disabled"`。原因：Copilot harness（Agent Host）会把 `configurationSchema.properties.reasoningEffort.enum` 原样作为 `supportedReasoningEfforts` 转发，并用 `isCopilotReasoningEffort` 过滤——其规范列表为 `['none','minimal','low','medium','high','xhigh','max','ultra']`，`"disabled"` 不在其中会被静默丢弃，导致 Copilot 模式下"禁用思考"选项消失。各 provider 的 `applyRequestOptions` 同时接受 `"none"` 与旧版保存的 `"disabled"`。

> **OpenAI 模式请求体映射（2026-09 起）：** `thinking` 请求体字段为**按模型 opt-in**——`sendThinkingParam` 默认由目录推导：`reasoning_options` 含 `toggle` 的模型为 `true`（这类上游接受 `thinking` 字段），其余模型默认不发送。OpenCode Go 上游（Console Go）对部分模型使用严格 JSON 解码，未知字段 `thinking` 会被 400 拒绝（`json: unknown field "thinking"`），需要时可用 `MODEL_OVERRIDES` 的 `sendThinkingParam: false` 显式关闭。思考强度通过 `reasoning_effort` 传达：选择"禁用思考"时，目录 effort 列表含 `none` 的模型发送 `reasoning_effort: "none"`，toggle 模型发送 `thinking: { type: "disabled" }`，其余模型不发送任何思考参数（保持模型默认）；开启思考的 toggle 模型发送 `thinking: { type: "enabled" / "adaptive" }`（含 `budget_tokens` 时一并携带）。

> **关于图像输入：** 所有模型（包括非视觉模型）的 `imageInput` 能力均声明为 `true`，以确保 VS Code 始终传递图片数据。非视觉模型通过内部的 `ask_image` 工具代理机制处理图片，不直接支持视觉输入。视觉模型可直接接收工具结果（如内置 `view_image`）返回的图片 data part，以及 MCP 工具返回的 resource-link 图片（解析后发送）。

#### Neuralwatt 模型元数据（2026-11 起）

Neuralwatt 模型元数据完全来自 `GET /v1/models` 的 `metadata` 块，不使用 models.dev 目录：

| API 字段 | 映射 |
| -------- | ---- |
| `metadata.display_name` | 模型显示名（`name`） |
| `max_model_len` / `metadata.limits.max_context_length` | `maxInputTokens` |
| `metadata.limits.max_output_tokens`（≤0 时回退 4096） | `maxOutputTokens` |
| `metadata.capabilities.tools` | `capabilities.toolCalling` |
| `metadata.capabilities.vision` / `architecture.input_modalities` 含 `image` | `vision`（请求路径） |
| `metadata.reasoning.mandatory: true` | `thinkingMode: "always"`，不提供"禁用思考" |
| `metadata.reasoning.supported_efforts`（过滤 `none`/`disabled`） | 推理强度枚举档位 |
| `metadata.reasoning.default_effort` | 默认强度（不可选时回退到最后一档） |
| `metadata.reasoning.accepted_efforts` 含 `none` | `supportsNoneEffort: true`，禁用思考发送 `reasoning_effort: "none"` |
| `metadata.deprecated` | 默认隐藏，显示时前缀 `[Depr] ` |

> Neuralwatt 请求体**从不发送** `thinking` 字段（`sendThinkingParam: false`），思考通过 `reasoning_effort` 传达；模型不支持温度限制字段，`supportsTemperature` 固定为 `true`。

---

## 2. 详细逻辑架构

### 2.1 总体数据流

```
┌─────────────────────────────────────────────────────────────────────┐
│                        VS Code Copilot Chat                         │
│  ┌───────────────────────────────────────────────────────────────┐  │
│  │  用户发送消息 → LanguageModelChatProvider                     │  │
│  │                    ↓                                          │  │
│  │  OpenCodeGoChatModelProvider (provider.ts)                    │  │
│  │   1. 获取模型配置 (getOpencodeModelConfig)                  │  │
│  │   2. 获取 API Key (SecretStorage)                             │  │
│  │   3. 计算 Token 用量 (provideToken → statusBar)               │  │
│  │   3b. 可选: 向 Copilot Chat 原生 Token 指示器报告用量          │  │
│  │       (LanguageModelDataPart, MIME type "usage", VS Code 1.116+)│  │
│  │   4. 应用请求延迟 (delay)                                     │  │
│  │   5. 构建请求 → API 路由选择                                  │  │
│  │      ├─ apiMode="openai"    → OpenaiApi                       │  │
│  │      └─ apiMode="anthropic" → AnthropicApi                    │  │
│  │   6. 发送 HTTP 请求 (fetch with undici + 超时控制)             │  │
│  │   7. 流式解析响应 → Progress<LanguageModelResponsePart2>      │  │
│  │      ├─ LanguageModelTextPart     (文本)                      │  │
│  │      ├─ LanguageModelThinkingPart (推理过程)                  │  │
│  │      └─ LanguageModelToolCallPart (工具调用)                  │  │
│  └───────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│                        Git 提交消息生成                              │
│  SCM 标题栏按钮 → generateCommitMsg()                              │
│    → 获取 Git Diff (gitUtils.ts)                                   │
│    → 获取最近提交风格参考                                          │
│    → 构建 prompt → 调用 API (OpenaiApi/AnthropicApi)               │
│    → 流式输出到 SCM InputBox                                       │
└─────────────────────────────────────────────────────────────────────┘
```

### 2.2 扩展激活流程

```
activate(context)
  ├── logger.init()                         ← 创建 LogOutputChannel
  ├── TokenizerManager.initialize()         ← 加载 o200k_base.tiktoken
  ├── initStatusBar()                       ← 创建状态栏条目
  ├── new OpenCodeGoChatModelProvider()      ← 创建 OpenCode Go Provider 实例
  ├── vscode.lm.registerLanguageModelChatProvider("opencodego", provider)
  ├── new ClinePassChatModelProvider()       ← 创建 Cline Pass Provider 实例
  ├── vscode.lm.registerLanguageModelChatProvider("clinepass", clinePassProvider)
  ├── new OllamaCloudChatModelProvider()      ← 创建 Ollama Cloud Provider 实例
  ├── vscode.lm.registerLanguageModelChatProvider("ollamacloud", ollamaCloudProvider)
  ├── new NanoGptChatModelProvider()          ← 创建 NanoGPT Provider 实例
  ├── vscode.lm.registerLanguageModelChatProvider("nanogpt", nanoGptProvider)
  ├── new NeuralwattChatModelProvider()       ← 创建 Neuralwatt Provider 实例
  ├── vscode.lm.registerLanguageModelChatProvider("neuralwatt", neuralwattProvider)
  ├── 预热模型发现 (非阻塞 fire-and-forget)  ← 每次激活刷新模型列表（先 models.dev 目录后提供商自有 /models 列表，1 分钟 TTL 去重并发激活）
  ├── 注册命令:
  │   ├── opencodego.setApiKey                ← 设置 OpenCode Go API Key
  │   ├── opencodego.getApiKey                ← 打开 OpenCode AI 官网获取 Key
  │   ├── opencodego.openSettings             ← 打开扩展设置页
  │   ├── opencodego.generateGitCommitMessage ← 生成提交消息
  │   ├── opencodego.abortGitCommitMessage    ← 中止生成
  │   ├── opencodego.setModelPreset           ← 设置模型预设
  │   ├── opencodego.updateModelList          ← 强制刷新模型列表（同时清空提供商列表/Neuralwatt/Cline/Ollama 模型缓存）
  │   ├── clinepass.setApiKey / getApiKey     ← Cline Pass API Key
  │   ├── ollamacloud.setApiKey / getApiKey   ← Ollama Cloud API Key
  │   ├── nanogpt.setApiKey / getApiKey       ← NanoGPT API Key
  │   └── neuralwatt.setApiKey / getApiKey    ← Neuralwatt API Key
  ├── showWelcomeIfNeeded()                 ← 首次安装时显示欢迎向导
  └── 注册 dispose 清理
```

### 2.3 聊天请求处理流程

```
provideLanguageModelChatResponse(model, messages, options, progress, token)
  │
  ├── 1. 解析模型 ID → getOpencodeModelConfig(model.id)
  │       （先 await ensureOpencodeApiModelsLoaded + ensureModelsDevLoaded）
  │       格式: "baseId"（无 :: 后缀）
  │       统一入口：`-free` 后缀 → opencode (Zen) 服务商，否则 → opencode-go (Go) 服务商
  │       元数据合并链: MODEL_OVERRIDES > 提供商 /models 列表条目 > models.dev 目录 > 保守默认值
  │
  ├── 2. 应用用户配置的 reasoningEffort
  │       ├── "none" → 关闭思考（always 模型除外；仅当提供商列表/目录声明 toggle 或含 none 档时可选；OpenAI 模式下 toggle 模型发送 thinking: { type: "disabled" }，含 none 档的模型发送 reasoning_effort: "none"，其余不发送思考参数；旧版保存的 "disabled" 选择仍被接受）
  │       ├── "adaptive" → 开启思考，自动模式（发送 thinking: { type: "adaptive" }）
  │       ├── "enabled" → 开启思考，使用默认推理力度
  │       ├── "high"/"max" → 开启思考，指定推理力度
  │
  ├── 2b. 注入 temperature/top_p（模型预设或自定义设置）
  │       ├── preset 模式 → 注入预设的 temperature（不传入 top_p，由模型使用默认值）
  │       └── custom 模式 → 注入用户自定义的 temperature 和 top_p（如有设置）
  │
  ├── 2c. 注入 vision 配置
  │       └── modelConfig.vision = um?.vision ?? false
  │
  ├── 3. 确定 API 模式 (apiMode: "openai" | "anthropic")
  │
  ├── 4. 记录请求开始日志
  │
  ├── 5. 更新状态栏 Token 用量
  │
  ├── 6. 应用请求延迟 (delay)
  │
  ├── 7. 确保 API Key 存在
  │
  ├── 8. 创建请求超时 AbortController
  │      └── 连接 VS Code 取消令牌 → abort()
  │
  ├── 9. 创建 undici fetch (自定义 bodyTimeout)
  │
  ├── 9b. 获取 Response body reader 后，注册取消回调
  │      └── `token.onCancellationRequested` / `signal.addEventListener("abort")`
  │      └── 调用 `reader.cancel()` 立即中断流，使 `reader.read()` 返回 `{ done: true }`
  │
  ├── 9c. 注入 x-opencode-session header（openCodeGoProvider.dispatchChatRequest 内，apiMode 路由前）
  │      └── 仅 `resolveProviderForModelId === "opencode-go"` 时发送；Zen（`-free`）及其它服务商端点不发送
  │      └── 会话 ID = SHA-256(模型 ID + 首条用户消息文本) → UUID 格式，无文本锚点时随机 UUID（src/opencodeSession.ts）
  │      └── requestHeaders 按引用共享，视觉代理各轮请求自动携带同一 header
  │
  │
  ├── 10. 根据 apiMode 路由:
  │
  │     ├── OpenAI 模式:
  │     │   ├── OpenaiApi.convertMessages()    ← 消息格式转换
  │     │   ├── OpenaiApi.prepareRequestBody()  ← 构建请求体
  │     │   ├── POST /chat/completions          ← 发送请求
  │     │   ├── executeWithRetry()              ← 可重试
  │     │   └── OpenaiApi.processStreamingResponse()
  │     │       ├── SSE 行解析 ("data: ...")
  │     │       ├── processDelta() → 处理每个 delta
  │     │       │   ├── 推理内容 (thinking/reasoning/reasoning_content)
  │     │       │   ├── XML think 块解析 (꽁...꽁)
  │     │       │   ├── 文本内容 → LanguageModelTextPart
  │     │       │   └── 工具调用 → LanguageModelToolCallPart
  │     │       └── 用量统计 (usage chunk)
  │     │
  │     └── Anthropic 模式:
  │         ├── AnthropicApi.convertMessages()   ← 消息格式转换
  │         ├── AnthropicApi.prepareRequestBody() ← 构建请求体
  │         ├── POST /v1/messages               ← 发送请求
  │         ├── executeWithRetry()               ← 可重试
  │         └── AnthropicApi.processStreamingResponse()
  │             ├── SSE 行解析 ("data: ...")
  │             └── processAnthropicChunk()
  │                 ├── content_block_start → 块开始
  │                 ├── content_block_delta → 增量内容
  │                 │   ├── text_delta      → 文本
  │                 │   ├── thinking_delta  → 推理
  │                 │   └── input_json_delta → 工具参数
  │                 └── content_block_stop/message_stop → 结束
  │
  ├── 11. 图片代理拦截处理:
  │       └── _handleInterceptedToolCall()
  │           ├── 检查 interceptedToolCall（循环，最多 visionMaxRounds 次）
  │           ├── 发出同一 thinking 块: "正在根据图片提问：[问题]" + 视觉模型流式输出
  │           ├── 调用 callVisionModel() 获取描述（可选实时转发文本到 thinking 块）
  │           ├── 关闭 thinking 块
  │           ├── 用户取消则跳过本轮
  │           ├── 创建独立 AbortController 用于本轮请求
  │           │   ├── 保留 temperature/reasoning_effort 等原始参数
  │           │   ├── Anthropic 模式额外恢复 system 和 thinking 配置
  │           │   └── DeepSeek 兼容注入 reasoning_content
  │           ├── 注入工具: 本轮注入 VS Code 原生工具 + ask_image（+ ask_with_multi_image 当 >=2 张图时）
  │           ├── 将完成的调用/结果写入 vision history DataPart
  │           └── 循环: 若模型再次调用 ask_image 则继续下一轮，无限追问
  │
  ├── 12. 错误处理:
  │        ├── 用户取消（token.isCancellationRequested）→ 直接重新抛出
  │        ├── 超时（abortController.signal.aborted）→ 友好超时提示
  │        ├── 连接被终止 → 友好终止提示
  │        └── 其他错误 → 原样抛出
  │
  └── 12. finally: 清理定时器, 记录请求结束日志
```

### 2.4 Thinking/推理内容处理

```
推理内容来源 (OpenAI 模式):
  ├── choice.thinking (对象/字符串)
  ├── delta.reasoning_content (字符串)
  ├── delta.reasoning (对象)
  ├── delta.thinking (对象)
  └── reasoning_details[] (OpenRouter 格式)
      ├── reasoning.summary → summary 字段
      ├── reasoning.text    → text 字段
      └── reasoning.encrypted → "[REDACTED]"

处理机制:
  1. bufferThinkingContent(text) → 积累到 _thinkingBuffer
  2. 每 100ms 定时刷新 → LanguageModelThinkingPart
  3. XML think 块 (꽁...꽁) → processXmlThinkBlocks()
  4. 文本内容出现时 → reportEndThinking()
```

### 2.5 工具调用处理

```
工具调用流 (OpenAI 模式):
  delta.tool_calls[]
    ├── index: 工具调用索引
    ├── id: 调用 ID
    ├── function.name: 函数名
    └── function.arguments: JSON 参数 (可能分片)

处理机制:
  1. _toolCallBuffers Map<index, {id, name, args}>
  2. stream 分片拼接 args
  3. tryEmitBufferedToolCall() → 参数可解析 JSON 时立即发射
  4. flushToolCallBuffers() → finish_reason 时强制发射剩余
  5. adjustReadFileParameters() → 自动扩增 read_file 行数
  ask_image 拦截: 不在 tryEmit/flush 中发出，改为设置 interceptedToolCall；视觉结果完成后由 provider 写入持久化 history DataPart
```

### 2.6 图片代理（ask_image Tool）流程

```
非视觉模型收到含图片的消息:
  │
  ├── 1. convertMessages()
  │      模型 vision=false，有 image → 替换为 "[The user sent an image (imageIndex=N)... I MUST call the ask_image tool...]"
  │      原图数据存入实例的 _localImages 数组
  │      同时递归扫描 tool result 内嵌的图片一并存入
  │      记录 _hasImages = true，保存 _originalApiMessages
  │
  ├── 2. prepareRequestBody()
  │      有 _localImages → 注入 ask_image 工具定义到 tools 列表
  │      设置 tool_choice = "auto"（DeepSeek 等模型拒绝强制 tool_choice）
  │
  ├── 3. 第一次 API 请求（含 ask_image + VS Code 原生工具）
  │      └── 模型自主决定是否调用 ask_image
  │
  ├── 4. processDelta() / processAnthropicChunk() 拦截
  │      ask_image 和 ask_with_multi_image 被缓存到 interceptedToolCall（不在 progress 中发出）
  │      tryEmitBufferedToolCall() 和 flushToolCallBuffers() 同时跳过 ask_image/ask_with_multi_image
  │
  └── 5. _handleInterceptedToolCall() 循环（多轮追问）
         for round = 1 to visionMaxRounds:
           ├── 读取 interceptedToolCall
           ├── 发出 LanguageModelThinkingPart("正在根据图片提问：[问题]\n...")
           ├── 使用模型的具体 query 调用 callVisionModel()，并将视觉模型文本流实时追加到同一 thinking 块
           │   └── 发送图片 + 查询到视觉模型，收集流式回答
           ├── 关闭 thinking
           ├── 通过 `application/vnd.opencodego.vision-tool-history+json` DataPart 持久化本轮 tool call + result
           ├── 构建本轮消息: 追加 assistant(tool_call) + tool(result)
           ├── 注入工具: VS Code 原生工具 + ask_image（两者共存）
           ├── 发送 API 请求并流式处理
           ├── 若模型再次调用 ask_image → 继续循环
           └── 若模型未调 ask_image → 结束
```

#### 多轮请求特点

- **支持无限追问**: 模型拿到图片描述后可以继续调用 ask_image 追问细节（最多 `visionMaxRounds` 次，默认 5）
- **工具共存**: 每轮同时注入 VS Code 原生工具（read_file 等）+ ask_image，模型可混合使用
- **图片数据生命周期**: 图片存于 API 实例的 `_localImages` 数组，请求结束后随实例 GC 自动回收；历史记录只持久化调用参数、结果和必要的 reasoning_content，不复制原始图片字节
- **跨轮工具历史**: `historyCodec.ts` 负责序列化/校验及 OpenAI/Anthropic 标准消息重建，`historyPart.ts` 负责 VS Code DataPart 的创建与解析；旧 history DataPart 在新请求中被消费，不会再次输出造成重复
- **OpenAI 模式**: 使用 `tool_calls` + `tool` role 消息格式构建每轮
- **Anthropic 模式**: 使用 `tool_use` + `tool_result` content block 格式构建每轮
- **参数保留**: 每轮保留 temperature、top_p、thinking 模式等原始参数
- **DeepSeek 兼容**: 对 DeepSeek 模型的 assistant tool_call 消息注入 reasoning_content 字段

### 2.6 Git 提交消息生成流程

```
generateCommitMsg(secrets, scm?)
  ├── 检测 Git 扩展和仓库
  ├── 获取 Git Diff (gitUtils.getGitDiff)
  │   ├── 优先 staged diff (git diff --cached)
  │   └── 回退 unstaged diff (git diff)
  ├── 多仓库处理:
  │   ├── 0 个有变化的仓库 → 提示用户
  │   ├── 1 个 → 直接生成
  │   └── 多个 → QuickPick 选择
  ├── 构建 Prompt:
  │   ├── 系统提示词 (可自定义，强调直接输出不包含解释)
  │   ├── 最近提交风格参考
  │   │   ├── 默认: 仅提交标题 (git log --format=%s)
  │   │   └── 可选: 同时包含每次提交的 diff (opencodego.commitIncludeCommitDiff)
  │   ├── 语言检测: auto 模式时告知模型匹配历史 commit 语言风格
  │   ├── 用户当前输入 (SCM InputBox)
  │   └── Git Diff 内容
  ├── 注入会话 Header: 仅 opencode-go 模型携带 `x-opencode-session`（deriveOpencodeSessionIdFromText）
  ├── 调用 API:
  │   ├── OpenaiApi.createMessage() / AnthropicApi.createMessage()
  │   └── 流式输出到 SCM InputBox
  └── 清理: 移除 ``` 标记和 <think> 标签
```

---

## 3. 程序文件索引

### 3.1 目录结构

```
src/
├── opencodeApiModels.ts                  # OpenCode 提供商自有模型列表获取（Go + Zen/Console，含能力元数据）
├── baseProvider.ts                       # 共享聊天提供商基类 (BaseChatModelProvider)
├── commonApi.ts                          # API 抽象基类
├── clinePassModels.ts                    # Cline Pass 模型发现与配置（动态 /models 列表 + models.dev 全局能力回退）
├── clinePassProvider.ts                  # Cline Pass 聊天模型提供商
├── nanoGptModels.ts                      # NanoGPT 模型发现与配置（全量目录 API 动态，1 分钟缓存）
├── nanoGptProvider.ts                    # NanoGPT Subscription 聊天模型提供商
├── neuralwattModels.ts                   # Neuralwatt 模型发现与配置（/v1/models metadata 动态）
├── neuralwattProvider.ts                 # Neuralwatt 聊天模型提供商
├── ollamaCloudModels.ts                  # Ollama Cloud 模型发现与配置（动态 /api/tags + 提供商能力标志）
├── ollamaCloudProvider.ts                # Ollama Cloud 聊天模型提供商（原生 NDJSON 流式）
├── extension.ts                          # 扩展入口 (activate/deactivate)
├── localize.ts                           # 国际化/本地化
├── logger.ts                             # 日志系统
├── modelOverrides.ts                     # 模型覆盖表（models.dev 无法表达的内容）
├── opencodeSession.ts                    # x-opencode-session 会话 ID 推导（SHA-256 → UUID，OpenCode Go 专用）
├── catalogModels.ts                      # 统一模型解析/构建层 (Go + Zen)
├── hardcodedModelList.ts                 # 硬编码兜底目录快照（官方目录与镜像均不可达时的最后防线）
├── modelsDev.ts                          # models.dev 目录拉取与查询
├── openCodeGoModels.ts                   # 模型信息提供函数（目录驱动）
├── openCodeGoProvider.ts                  # OpenCode Go 聊天模型提供商 (核心主文件)
├── provideToken.ts                       # Token 计数函数
├── statusBar.ts                          # 状态栏管理
├── types.ts                              # TypeScript 类型定义
├── utils.ts                              # 通用工具函数
├── versionManager.ts                     # 版本信息管理
├── openai/
│   ├── openaiApi.ts                      # OpenAI 兼容 API 实现
│   └── openaiTypes.ts                    # OpenAI 类型定义
├── anthropic/
│   ├── anthropicApi.ts                   # Anthropic API 实现
│   └── anthropicTypes.ts                 # Anthropic 类型定义
├── responses/
│   ├── responsesApi.ts                    # OpenAI Responses API 实现
│   └── responsesTypes.ts                  # Responses API 类型定义
├── gitCommit/
│   ├── commitMessageGenerator.ts         # Git 提交消息生成
│   └── gitUtils.ts                       # Git 工具函数
├── tokenizer/
│   ├── tokenizerManager.ts               # Tokenizer 管理 (o200k_base)
│   └── imageUtils.ts                     # 图片尺寸解析
├── vision/
│   ├── types.ts                          # Vision proxy 类型定义
│   ├── historyCodec.ts                   # 视觉工具历史序列化、校验和标准 API 消息重建
│   ├── historyPart.ts                    # VS Code vision history DataPart 创建与解析
│   └── imageProxy.ts                     # 图片代理核心 (ask_image)
└── resources/
    └── walkthrough/                      # 安装欢迎页 (Walkthrough) 文档
        ├── set-api-key.md                # 步骤 1：设置 API Key
        ├── set-api-key.nls.zh-cn.md      # 步骤 1 中文版
        ├── show-models.md                # 步骤 2：显示模型
        ├── show-models.nls.zh-cn.md      # 步骤 2 中文版
        ├── advanced-settings.md          # 步骤 3：高级设置
        └── advanced-settings.nls.zh-cn.md# 步骤 3 中文版

scripts/
├── check-new-models.mjs                # 检查 API 新模型（GitHub Action 消费）
├── check-provider-reasoning.mjs        # 对照 6 个提供商自有列表验证编译产物的 reasoning 契约
├── extract-model-features.mjs          # 从 models.dev 提取指定模型的特性报告（含推理规则）
├── test-vision-history.mjs             # 视觉工具历史编解码闭环测试
└── update-hardcoded-catalog.mjs        # 刷新硬编码兜底目录快照
```

### 3.2 文件详细说明

| 文件                                  | 行数 | 职责                                                                                                                                                                                                   |
| ------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `extension.ts`                        | ~413 | 扩展激活/停用，注册 5 个 Provider（OpenCode Go、Cline Pass、Ollama Cloud、NanoGPT、Neuralwatt）和 15 条命令，首次安装欢迎页引导                                                                                                           |
| `nanoGptProvider.ts`                  | ~330 | `NanoGptChatModelProvider extends BaseChatModelProvider<BaseModelItem>`：NanoGPT 模型发现、推理/温度选项应用（`supportsNoneEffort` 时禁用思考映射为 `reasoning_effort: "none"`，否则省略思考参数）、OpenAI Chat Completions 分发、IMAGE_SENSITIVE 错误处理 |
| `nanoGptModels.ts`                    | ~400 | NanoGPT 模型发现与配置：`GET /api/v1/models?detailed=true` **全量目录**动态列表（1 分钟缓存，排除 `available: false` 暂停条目）、`nanogpt/` 前缀、能力完全来自 API（`capabilities`/`context_length`/`max_output_tokens`/`reasoning_efforts`；"none" 选项仅在 `reasoning_efforts` 含 `none` 时提供）、非订阅模型标记 `Pay-as-you-go`、`clearNanoGptModelCache()` |
| `ollamaCloudProvider.ts`              | ~600 | `OllamaCloudChatModelProvider`：OpenAI 消息转换 + Ollama 原生请求体（`options`/`think`）+ NDJSON 流式解析（`_processOllamaStream`/`_processOllamaLine`）；`_handleInterceptedToolCall` 为占位实现（视觉代理未启用） |
| `ollamaCloudModels.ts`                | ~330 | Ollama Cloud 模型发现与配置：`GET /api/tags` 动态列表（1 分钟缓存，过滤无 `completion` 能力的模型）、`ollama-cloud/` 前缀、能力标志（thinking/tools/vision）取自提供商、limit/effort 由 models.dev 全局条目回退（名称 `:`→`-` 归一化匹配）、`clearOllamaCloudModelCache()` |
| `neuralwattProvider.ts`               | ~323 | `NeuralwattChatModelProvider extends BaseChatModelProvider<BaseModelItem>`：Neuralwatt 模型发现、推理/温度选项应用（`supportsNoneEffort` → `reasoning_effort: "none"`）、OpenAI Chat Completions 分发、401/403 认证与 IMAGE_SENSITIVE 错误处理 |
| `neuralwattModels.ts`                 | ~546 | Neuralwatt 模型发现与配置：`GET /v1/models` 动态列表（1 分钟缓存，匿名返回公共目录）、`neuralwatt/` 前缀、能力/推理契约/限制完全来自 `metadata` 块、`clearNeuralwattModelCache()` |
| `baseProvider.ts`                     | ~470 | 共享聊天提供商基类 `BaseChatModelProvider<TModelItem>`：请求生命周期（超时、取消、重试、Base URL 校验、延迟、API Key 管理、通用错误处理）、`reportNativeUsage`、`getRequestedReasoningEffort`、`_handleInterceptedToolCall`（ask_image 视觉代理多轮循环） |
| `openCodeGoProvider.ts`                | ~580 | `OpenCodeGoChatModelProvider extends BaseChatModelProvider<OpenCodeGoModelItem>`：模型发现委托、推理/温度选项应用、三路 apiMode 分发（OpenAI/Anthropic/Responses）、状态栏集成、Zen 401/IMAGE_SENSITIVE 错误处理 |
| `clinePassProvider.ts`                | ~230 | `ClinePassChatModelProvider extends BaseChatModelProvider<BaseModelItem>`：Cline Pass 动态模型发现（Key 可选传入）、推理/温度选项应用、OpenAI Chat Completions 分发、IMAGE_SENSITIVE 错误处理                               |
| `clinePassModels.ts`                  | ~290 | Cline Pass 模型发现与配置：`GET /v1/models` 动态列表（1 分钟缓存，过滤 `:batch`/`~` 别名/非文本模型）、`cline-pass/` 前缀（API ID 剥离前缀）、能力由 models.dev 全局条目回退解析、`apiMode` 强制为 `"openai"`，`baseUrl` 为 `https://api.cline.bot/api/v1`，`clearClinePassModelCache()` |
| `catalogModels.ts`                    | ~430 | 统一模型解析/构建层：`ModelMeta` 合并链（`MODEL_OVERRIDES` > 提供商 /models 条目 `applyProviderApiEntry` > 目录条目 > 默认值）、`resolveOpencodeModelMeta`/`buildOpencodeModelInfo`/`getOpencodeModelConfig`（OpenCode vendor 专用）、`resolveGlobalModelMeta`/`buildGlobalModelInfo`（Cline/Ollama 全局目录回退）、`resolveProviderForModelId()`（`-free` 后缀分流 Zen/Go）           |
| `hardcodedModelList.ts`               | ~4880 | 硬编码兜底目录快照：opencode-go（24 个）与 opencode（85 个）模型的完整元数据（2026-08-04），官方目录与镜像均不可达时作为最后防线，与运行时 JSON 相同方式断言为 `HardcodedCatalogData`                             |
| `modelOverrides.ts`                   | ~50  | 每模型覆盖表 `MODEL_OVERRIDES`（全部可选字段）+ `ModelMetaOverride` 类型；仅维护 models.dev 无法表达的内容（Anthropic apiMode、adaptive、`reasoning_split` 等）                                             |
| `opencodeSession.ts`                  | ~70  | `x-opencode-session` 会话 ID 推导：`deriveOpencodeSessionId(modelId, messages)`（首条用户消息文本锚点 → SHA-256 → UUID，无锚点回退随机 UUID）与 `deriveOpencodeSessionIdFromText(modelId, text)`（纯文本变体，用于提交消息生成）；仅 OpenCode Go 服务商模型使用 |
| `types.ts`                            | ~95  | `OpenCodeGoModelItem extends BaseModelItem`, `ModelPreset`, `ModelsResponse`, `RetryConfig` 等类型                                                                                                                           |
| `opencodeApiModels.ts`               | ~230 | OpenCode 提供商自有模型列表获取（Go + Zen/Console 两个 `/models` 端点，公开无需 Key）：完整条目缓存（`capabilities.reasoning`/temperature/limit/cost/modalities/tools）、`ensureOpencodeApiModelsLoaded`、`getOpencodeApiModelEntry`，兼容包装 `getApiModelIds`/`isApiFetchSuccessful`/`clearApiModelCache`（原 apiModelList.ts 公共 API） |
| `modelsDev.ts`                        | ~440 | models.dev 目录拉取与查询：三级回退链（官方 → 镜像 → 硬编码列表），从 `catalog.json` 下载并索引全局模型与服务商，支持短 ID 匹配、provider 查询、`reasoning_options`/思考模式/视觉/预算推断，1 分钟缓存（现为提供商列表的回退源）                                                                                                |
| `commonApi.ts`                        | ~467 | `CommonApi<TMessage,TRequestBody>` 抽象基类（图片存储、工具调用拦截、User-Agent 配置读取）                                                                                                             |
| `openCodeGoModels.ts`                 | ~180 | 模型信息提供函数：先加载 models.dev 目录与提供商自有 /models 列表，以 `buildOpencodeModelInfo` 构建列表（可选按提供商列表过滤可用性，公开端点无需 Key），Zen 免费模型经 console 列表同链构建；1 分钟间隔缓存与并发去重                                                                      |
| `provideToken.ts`                     | ~100 | Token 用量计算                                                                                                                                                                                         |
| `utils.ts`                            | ~285 | 工具函数 (重试、角色映射、工具转换等)                                                                                                                                                                  |
| `statusBar.ts`                        | ~140 | 状态栏创建、更新、累计计数器                                                                                                                                                                           |
| `logger.ts`                           | ~55  | 日志输出 (LogOutputChannel)                                                                                                                                                                            |
| `localize.ts`                         | ~120 | 中英文国际化（含 `low/medium/high/xhigh/max` 思考强度标签、Cline Pass API Key 提示）                                                                                                                   |
| `versionManager.ts`                   | ~35  | 扩展版本信息（使用正确扩展 ID `tncmusa.multi-provider-copilot`）                                                                                                                              |
| `openai/openaiApi.ts`                 | ~613 | OpenAI 格式 API 实现 (消息转换/请求构建/流式处理/图片代理)                                                                                                                                             |
| `openai/openaiTypes.ts`               | ~75  | OpenAI 类型定义                                                                                                                                                                                        |
| `anthropic/anthropicApi.ts`           | ~535 | Anthropic 格式 API 实现 (消息转换/请求构建/流式处理/图片代理)                                                                                                                                          |
| `anthropic/anthropicTypes.ts`         | ~130 | Anthropic 类型定义                                                                                                                                                                                     |
| `responses/responsesApi.ts`           |       | Responses API `input`/`instructions` 转换、`/responses` 请求和非流式 JSON 响应处理                                                                                                                          |
| `responses/responsesTypes.ts`         |       | Responses API 请求、输入项和响应类型                                                                                                            |
| `gitCommit/commitMessageGenerator.ts` | ~295 | Git 提交消息生成逻辑                                                                                                                                                                                   |
| `gitCommit/gitUtils.ts`               | ~260 | Git 命令封装                                                                                                                                                                                           |
| `tokenizer/tokenizerManager.ts`       | ~115 | o200k_base 分词器管理 (含 LRU 缓存)                                                                                                                                                                    |
| `tokenizer/imageUtils.ts`             | ~130 | 图片尺寸解析 (PNG/GIF/JPEG/WebP)                                                                                                                                                                       |
| `vision/types.ts`                     | ~53  | Vision proxy 类型定义（`StoredImage`, `InterceptedToolCall`, `ASK_IMAGE_TOOL_DEF`, `ASK_IMAGE_TOOL_NAME`, `ASK_WITH_MULTI_IMAGE_TOOL_DEF`, `ASK_WITH_MULTI_IMAGE_TOOL_NAME`, `DEFAULT_VISION_PROMPT`） |
| `vision/historyCodec.ts`              | ~150 | 视觉工具历史 DataPart 的 MIME、数据校验/编解码，以及 OpenAI/Anthropic 标准 tool call + tool result 消息重建；由 `scripts/test-vision-history.mjs` 做编解码和双 API 转换器顺序闭环测试                  |
| `vision/historyPart.ts`               | ~28  | 创建和解析 `application/vnd.opencodego.vision-tool-history+json` DataPart；测试脚本使用 VS Code 最小运行时桩验证下一轮消息转换                                                                         |
| `vision/imageProxy.ts`                | ~95  | 图片代理核心：调用视觉模型描述图片（`callVisionModel`/`callVisionModelMulti`），支持 thinking 模式配置和文本流式转发                                                                                   |

---

## 4. 函数定义大全

### 4.1 `src/extension.ts`

#### `activate(context: vscode.ExtensionContext): void`
扩展激活入口。初始化日志、分词器、状态栏；注册 5 个 `LanguageModelChatProvider`（OpenCode Go、Cline Pass、Ollama Cloud、NanoGPT、Neuralwatt）；注册 15 条命令（5 个提供商的 setApiKey/getApiKey、打开设置页、生成/中止 Git 提交消息、设置模型预设、强制刷新模型列表——同时清空提供商列表/Neuralwatt/Cline/Ollama 模型缓存）；激活时非阻塞预热模型发现（fire-and-forget 调用 `prepareLanguageModelChatInformation()`，每次激活刷新模型列表，先拉取 models.dev 目录再拉取提供商自有 /models 列表，失败仅记录日志）；首次安装时调用 `showWelcomeIfNeeded()` 显示欢迎页引导。

#### `showWelcomeIfNeeded(context: vscode.ExtensionContext): Promise<void>`
检查是否已显示过欢迎页（通过 `globalState` 的 `WELCOME_SHOWN_KEY` 标记）。如果已标记或已有 API Key，直接返回；否则通过 `workbench.action.openWalkthrough` 命令打开 Walkthrough 页面并标记为已显示。静默处理异常，不阻塞扩展激活。

#### `deactivate(): void`
扩展停用。清理资源（日志 dispose）。

---

### 4.2 `src/baseProvider.ts`

#### `interface BaseModelItem`
共享模型配置接口，包含所有 API 实现所需的通用字段：`id`、`displayName`、`baseUrl`、`apiMode`、`context_length`、`max_tokens`/`max_completion_tokens`、`vision`、`reasoning_effort`、`enable_thinking`、`thinking_budget`、`sendThinkingParam`（OpenAI 模式 `thinking` 请求体字段 opt-in 开关，默认 = 目录声明 `toggle`）、`supportsNoneEffort`（"禁用思考" 映射为 `reasoning_effort: "none"`）、`thinkingMode`、`temperature`/`top_p`、`supportsTemperature`、`include_reasoning_in_request`、`headers`、`extra`、`delay` 等。`OpenCodeGoModelItem extends BaseModelItem` 添加 OpenCode Go 专有字段。

#### `function reportNativeUsage(usage, progress): void`
向 Copilot Chat 原生 Token 指示器报告 token 用量。发送 MIME 类型为 `'usage'` 的 `LanguageModelDataPart`（TextEncoder 编码 JSON）。

#### `function getRequestedReasoningEffort(options): string | undefined`
从 VS Code 选项中提取推理力度。检查 `options.modelConfiguration?.reasoningEffort`，然后 `modelOptions.thinking.type === false` → `"disabled"`，最后 `modelOptions.reasoning_effort`。

#### `interface DispatchChatRequestParams<TModelItem>`
传递给 `dispatchChatRequest` 的参数：`model`、`config`、`messages`、`options`、`progress`、`token`、`abortController`、`retryConfig`、`dispatchFetch`、`requestHeaders`。

#### `abstract class BaseChatModelProvider<TModelItem extends BaseModelItem> implements LanguageModelChatProvider`
共享聊天提供商基类。拥有通用请求生命周期：token 计数、超时、取消、重试设置、Base URL 校验、延迟、API Key 管理、通用错误处理、ask_image 视觉代理多轮循环。

| 属性               | 类型             | 说明                           |
| ------------------ | ---------------- | ------------------------------ |
| `_lastRequestTime` | `number \| null` | 上次请求完成时间，用于延迟计算 |

#### `constructor(secrets, statusBarItem, apiKeyConfig)`
构造函数。`apiKeyConfig` 包含 `secretKey`、`title`、`prompt`、`missingMessage`，用于 API Key 存储和提示。

#### `abstract provideLanguageModelChatInformation(options, token): Promise<LanguageModelChatInformation[]>`
获取可用语言模型列表。由具体子类实现。

#### `provideTokenCount(_model, text, _token): Promise<number>`
计算文本或消息的 Token 数量。委托给 `countMessageTokens()`。

#### `abstract protected resolveModelConfig(model): TModelItem | Promise<TModelItem>`
从 VS Code 模型对象解析提供商特定的模型配置。由具体子类实现。

#### `abstract protected applyRequestOptions(config, options): TModelItem`
应用推理力度和 temperature/top_p。返回浅拷贝。由具体子类实现。

#### `abstract protected dispatchChatRequest(params): Promise<void>`
将聊天请求分发给提供商后端。基类已设置超时、重试、取消、Base URL 校验、headers 和 API Key。由具体子类实现。

#### `provideLanguageModelChatResponse(model, messages, options, progress, token): Promise<void>`
核心方法：处理聊天请求的共享生命周期。调用 `resolveModelConfig` → `applyRequestOptions` → `ensureApiKey` → `_validateBaseUrl` → `createRetryConfig` → 超时/取消设置 → `_createFetchWithTimeout` → `_prepareHeaders` → `dispatchChatRequest`。错误由 `_handleRequestError` 统一处理。

#### `protected async ensureApiKey(): Promise<string | undefined>`
确保 API Key 存在于 SecretStorage 中，缺失时弹出输入框提示用户输入。

#### `protected _prepareHeaders(apiKey, apiMode, customHeaders?): Record<string, string>`
准备 HTTP 请求头。委托给 `CommonApi.prepareHeaders`。

#### `protected _createFetchWithTimeout(requestTimeoutMs): typeof fetch`
创建 undici fetch 实例，设置自定义 `bodyTimeout` 防止流式响应中 TCP 空闲连接被提前关闭。回退到全局 `fetch`。

#### `protected _validateBaseUrl(baseUrl): void`
校验 Base URL：拒绝非 HTTP 协议；`http:` 仅允许 localhost/127.0.0.1/::1/192.168.*/10.*/0.0.0.0/172.16-31.*。

#### `protected _getProviderSpecificErrorMessage(err, modelId): string | undefined`
钩子方法，子类可覆盖以返回提供商特定的错误消息。默认返回 `undefined`。

#### `protected _handleRequestError(err, token, abortController, requestTimeoutMs, requestStartTime, modelId, messageCount): never`
分类请求错误并抛出友好的错误消息。区分用户取消（重新抛出原始错误）、超时（友好超时提示）、连接被终止（友好终止提示），然后调用 `_getProviderSpecificErrorMessage` 检查提供商特定错误。

#### `protected async _handleInterceptedToolCall(params): Promise<void>`
处理图片代理拦截。循环处理最多 `opencodego.visionMaxRounds` 轮（默认 5）。每轮检测 API 实例的 `interceptedToolCall`，发出 thinking 块显示"正在根据图片提问：[问题]"，关闭 thinking 块后视觉模型输出以普通文本流式显示，并立即输出一个 `application/vnd.opencodego.vision-tool-history+json` DataPart 保存调用 ID、参数、视觉结果和 OpenAI 模式所需的 `reasoning_content`。单图调用 `callVisionModel()`，多图调用 `callVisionModelMulti()`，构建本轮 API 请求（追加 assistant tool_call + tool result），注入 VS Code 原生工具 + ask_image（+ ask_with_multi_image 当 >=2 图时）供模型继续使用，保留 temperature/reasoning_effort 等原始参数，DeepSeek 兼容注入 `reasoning_content`。模型不再调用 ask_image/ask_with_multi_image 时退出循环。

- 视觉模型调用期间用户取消则跳过本轮。
- 每轮创建独立 AbortController，带独立超时。
- 每轮注入 VS Code 原生工具 + ask_image + ask_with_multi_image，确保模型可以混合使用。
- Anthropic 模式额外恢复 `system` 内容（`_systemContent`）和 `thinking` 参数。
- 第二轮及后续轮次请求体中显式设置 `tool_choice` 为 `"auto"`（OpenAI）或 `{ type: "auto" }`（Anthropic），确保模型可继续调用工具。
- 使用 `_resetStreamState()` 重置流状态，避免 `_completedToolCallIndices` 等状态在轮次间残留导致工具调用被跳过。
- `thinking` 字段值统一使用字符串（`"enabled"` / `"disabled"`），与 `prepareRequestBody` 保持一致。
- OpenAI 模式第二轮是否发送 `thinking` 字段由 `_sendThinkingParamInVisionRound(um)` 决定：默认返回 `true`（保持既有提供商行为）；Neuralwatt 覆盖为仅当 `sendThinkingParam === true` 时发送，避免严格上游拒绝未知字段。

#### `protected _sendThinkingParamInVisionRound(um: BaseModelItem): boolean`

视觉代理后续轮次是否在 OpenAI 请求体中发送 `thinking` 字段。默认 `true`（既有提供商行为不变）；上游仅接受标准 OpenAI 字段的提供商（Neuralwatt）可覆盖，按其 `sendThinkingParam` opt-in 语义处理。

---

### 4.2b `src/opencodeSession.ts`

#### `deriveOpencodeSessionId(modelId, messages): string`
推导 OpenCode Go `x-opencode-session` 会话 ID。VS Code 不向语言模型提供商暴露会话标识符，因此从目标模型 ID + 会话首条用户消息文本确定性推导（聊天客户端每轮重发相同历史，推导出的 ID 跨轮稳定、跨会话不同）：遍历消息，取首个含非空文本的用户消息（仅统计字符串与 `LanguageModelTextPart` 文本部分，图片等二进制部分跳过，保证哈希廉价且不依赖图片字节），`SHA-256(modelId + anchorText)` 前 32 位十六进制格式化为 `8-4-4-4-12` UUID。无文本锚点（如纯图片会话）时回退 `crypto.randomUUID()`。

#### `deriveOpencodeSessionIdFromText(modelId, text): string`
纯文本变体（用于 Git 提交消息生成等一次性单条请求路径）：`SHA-256(modelId + text)` → UUID 格式；`text.trim()` 为空时回退随机 UUID。仅 `opencode-go` 服务商模型使用该 header。

### 4.3 `src/openCodeGoProvider.ts`

#### `class OpenCodeGoChatModelProvider extends BaseChatModelProvider<OpenCodeGoModelItem>`
OpenCode Go 核心 Provider 类。根据模型配置路由到 Chat Completions、Anthropic Messages 或 Responses API；`grok-4.5` 通过 Responses API 使用 `/responses` 端点。

#### `constructor(secrets: vscode.SecretStorage, statusBarItem: vscode.StatusBarItem)`
构造函数，接收密钥存储和状态栏条目。调用 `super(secrets, statusBarItem, { secretKey: "opencodego.apiKey", ... })`。

#### `provideLanguageModelChatInformation(options, _token): Promise<LanguageModelChatInformation[]>`
获取可用的语言模型列表。委托给 `prepareLanguageModelChatInformation()`。

#### `protected async resolveModelConfig(model): Promise<OpenCodeGoModelItem>`
从 VS Code 模型对象解析 OpenCode Go 模型配置。先并行 `await ensureOpencodeApiModelsLoaded(providerId)`（提供商自有列表，主源）与 `ensureModelsDevLoaded()`（目录回退），再委托给 `getOpencodeModelConfig(model.id)`（合并链：`MODEL_OVERRIDES` > 提供商 /models 条目 > models.dev 目录 > 默认值）。

#### `protected applyRequestOptions(baseConfig, options): OpenCodeGoModelItem`
应用推理力度和 temperature/top_p（模型预设或自定义设置）。返回浅拷贝。

#### `protected async dispatchChatRequest(params): Promise<void>`
将聊天请求分发给 OpenCode Go 后端。包括状态栏更新、三路 apiMode 分发（OpenAI/Anthropic/Responses）、流式解析、图片代理拦截处理和 fallback token 用量报告。分发开始时为 `opencode-go` 服务商模型注入 `x-opencode-session` header（`deriveOpencodeSessionId`，Zen `-free` 模型除外）；`requestHeaders` 按引用传递，视觉代理各轮请求自动携带同一 header。

#### `protected _getProviderSpecificErrorMessage(err, modelId): string | undefined`
处理 OpenCode Go 特有错误：Zen 免费模型过期（`[401]` + `resolveProviderForModelId === "opencode"`）和图片内容审核拒绝（`IMAGE_SENSITIVE:`）。

---

### 4.3b `src/clinePassProvider.ts`

#### `class ClinePassChatModelProvider extends BaseChatModelProvider<BaseModelItem>`
Cline Pass Provider 类。通过 OpenAI 兼容的 Chat Completions 端点（`https://api.cline.bot/api/v1`）提供模型；模型列表从提供商自己的 `GET /v1/models` 动态发现（能力由 models.dev 全局条目回退解析）。始终使用 `apiMode: "openai"`（无 Anthropic/Responses 端点）。

#### `constructor(secrets: vscode.SecretStorage, statusBarItem: vscode.StatusBarItem)`
构造函数。调用 `super(secrets, statusBarItem, { secretKey: "clinepass.apiKey", ... })`。

#### `provideLanguageModelChatInformation(_options, _token): Promise<LanguageModelChatInformation[]>`
获取可用的 Cline Pass 语言模型列表。读取 SecretStorage 中的 API Key（可选）后委托给 `buildClinePassModelInfos(apiKey)`（动态列表，1 分钟缓存）。

#### `protected async resolveModelConfig(model): Promise<BaseModelItem>`
从 VS Code 模型对象解析 Cline Pass 模型配置。读取 API Key（可选）后委托给 `getClinePassModelConfig(model.id, apiKey)`。

#### `protected applyRequestOptions(baseConfig, options): BaseModelItem`
应用推理力度和 temperature/top_p（复用 `opencodego.*` 设置命名空间）。返回浅拷贝。

#### `protected async dispatchChatRequest(params): Promise<void>`
将聊天请求分发给 Cline Pass 后端。使用 `OpenaiApi` 进行消息转换、请求体构建和流式解析。报告原生 token 用量。处理 ask_image 图片代理拦截（复用基类 `_handleInterceptedToolCall`）。

#### `protected _getProviderSpecificErrorMessage(err, modelId): string | undefined`
处理 Cline Pass 特有错误：图片内容审核拒绝（`IMAGE_SENSITIVE:`）。

---

### 4.3c `src/clinePassModels.ts`

#### `const CLINE_PASS_BASE_URL` / `CLINE_PASS_PREFIX`
`"https://api.cline.bot/api/v1"` — Cline Pass API 基础 URL；VS Code 模型 ID 前缀 `cline-pass/`（API 调用前剥离，发送提供商自己的 `owner/model` slug，如 `deepseek/deepseek-v4.1-flash-1017`）。

#### `stripClinePassPrefix(modelId)` / `isClinePassModel(modelId)`
前缀剥离与归属判断。

#### `isSelectableClineChatModel(entry): boolean`
列表过滤规则：剔除 `:batch` 变体（批量 API 重复项）、`~` 前缀内部 "latest" 路由别名、非文本模型（如 `openai/gpt-audio`）；保留 `:free` 变体（真实免费档 chat 模型）。

#### `fetchClinePassModels(apiKey?)` / `getClinePassModels(apiKey?)`
拉取 `GET /v1/models`（公开端点，无需 Key；Key 可选携带 Bearer，服务端可能据此增删列表），15 秒超时，1 分钟缓存，失败保留旧缓存。

#### `clearClinePassModelCache(): void`
清空模型列表缓存（`opencodego.updateModelList` 强制刷新时调用）。

#### `buildClinePassModelInfo(entry): LanguageModelChatInformation`
构建选择器条目。能力（推理枚举、视觉、上下文限制、工具调用）由 `resolveGlobalModelMeta(entry.id)` 解析（models.dev 全局目录条目，`owner/model` ID 精确/短 ID/后缀匹配；未知模型回退保守默认值），显示字段（family、detail、tooltip）为 ClinePass。

#### `buildClinePassModelConfig(entry): BaseModelItem`
构建请求配置。能力来自 models.dev 全局条目，但 `apiMode` 强制为 `"openai"`，`baseUrl` 为 Cline Pass 端点，`id` 为提供商自己的 slug（前缀剥离），不发送 `thinking` 请求体字段与 `extra` 参数（如 `reasoning_split` 是 Anthropic 专有）。

#### `async getClinePassModelConfig(modelId, apiKey?): Promise<BaseModelItem | undefined>`
按 VS Code 模型 ID 构建请求配置（前缀剥离后在缓存列表中查找条目）。

#### `async buildClinePassModelInfos(apiKey?): Promise<LanguageModelChatInformation[]>`
获取所有 Cline Pass 模型条目用于模型选择器（先 `ensureModelsDevLoaded` 保证能力回退有真实数据）。

---

### 4.3d `src/nanoGptProvider.ts`

#### `class NanoGptChatModelProvider extends BaseChatModelProvider<BaseModelItem>`
NanoGPT Subscription Provider。端点 `https://nano-gpt.com/api/subscription/v1`，始终 `apiMode: "openai"`。

#### `provideLanguageModelChatInformation(_options, _token)`
委托 `buildNanoGptModelInfos()`（动态 `GET /api/v1/models?detailed=true` 全量目录，1 分钟缓存）。

#### `protected async resolveModelConfig(model)`
委托 `getNanoGptModelConfig(model.id)`；未知模型抛 `Unknown NanoGPT model: ...`。

#### `protected applyRequestOptions(baseConfig, options)`
禁用思考时：`supportsNoneEffort === true`（API 的 `reasoning_efforts` 含 `none`）→ `enable_thinking: true` + `reasoning_effort: "none"`；否则省略思考参数（`enable_thinking: false`），接受模型默认行为。其余逻辑与 Cline/Ollama 相同（`opencodego.*` 温度预设）。

#### `protected async dispatchChatRequest(params)`
OpenAI Chat Completions 分发（`/chat/completions`，SSE），`OpenaiApi` 消息转换/请求构建/流式解析，原生 usage 上报 + 可选状态栏，复用基类 `_handleInterceptedToolCall` 视觉代理。

---

### 4.3e `src/nanoGptModels.ts`

#### `const NANOGPT_BASE_URL` / `NANOGPT_MODELS_URL` / `NANOGPT_PREFIX`
`NANOGPT_BASE_URL = "https://nano-gpt.com/api/subscription/v1"`（聊天请求端点，非订阅模型按余额计费）；`NANOGPT_MODELS_URL = "https://nano-gpt.com/api/v1/models?detailed=true"`（全量模型目录，含未包含在订阅内的模型）；VS Code 模型 ID 前缀 `nanogpt/`（API 调用前剥离）。

#### `stripNanoGptPrefix(modelId)` / `isNanoGptModel(modelId)` / `clearNanoGptModelCache()`
前缀剥离、归属判断、缓存清理。

#### `fetchNanoGptModels()` / `getNanoGptModels()`
拉取 `GET /api/v1/models?detailed=true` 全量目录（15 秒超时，失败静默返回空数组），过滤 `EXCLUDED_MODEL_IDS`（`auto-model*`、`nano-gpt-help`）及 `available: false` 暂停条目，1 分钟缓存。

#### `buildReasoningEnum(entry)`
优先使用 API 的 `reasoning_efforts`（**提供商精确契约**：`none` 即选择器的 `none` 档；列表不含 `none` 的模型（如 `z-ai/glm-5.3-flash` 的 `[low,high,max]`）**不提供** `none` 选项，默认取最高档），其次 `capabilities.reasoning: true` 无显式档位 → 仅 `enabled`（不发送思考参数），无推理能力 → 仅 `none`；`:thinking` 后缀模型默认取首个非 `none` 档。

#### `buildNanoGptModelInfo(entry)` / `buildNanoGptModelConfig(entry)`
由 API 条目构建模型选择器条目与请求配置（`context_length`、`max_output_tokens`、`capabilities.vision`、`tool_calling`、`thinkingMode`）。`subscription.included === false` 的模型在 `detail`/`tooltip` 中标记 `Pay-as-you-go`（请求仍走订阅端点，按账户余额计费）。

---

### 4.3f `src/ollamaCloudProvider.ts`

#### `class OllamaCloudChatModelProvider extends BaseChatModelProvider<BaseModelItem>`
Ollama Cloud Provider。请求体为 Ollama 原生格式：温度/top_p 放入 `options` 对象，思考通过 `think`（`true`/`false`/`"low"|"medium"|"high"|"max"`）传达；响应为换行分隔 JSON（非 SSE）。

#### `protected async dispatchChatRequest(params)`
`OpenaiApi.convertMessages` 仅用于消息转换 → 构建 `{model, messages, stream:true, options, think, tools}` → POST `.../api/chat` → `_processOllamaStream` → 基类视觉代理调用（当前为占位实现）。

#### `private async _processOllamaStream(responseBody, progress, token, api, onUsage)`
逐行解析 NDJSON：`message.thinking` → `LanguageModelThinkingPart`（100ms 缓冲），`message.content` → `LanguageModelTextPart`，`message.tool_calls`（完整调用非增量）→ `LanguageModelToolCallPart` 或 `interceptedToolCall`，`done` + `prompt_eval_count`/`eval_count` → usage。流结束时处理残留 buffer。

#### `protected async _handleInterceptedToolCall(params)`
**占位实现**：仅记录 `ollamacloud.vision.proxy` 日志并返回，Ollama Cloud 的多轮视觉代理尚未实现。

---

### 4.3g `src/ollamaCloudModels.ts`

#### `const OLLAMA_CLOUD_BASE_URL` / `OLLAMA_CLOUD_PREFIX`
`"https://ollama.com/api"`；VS Code 模型 ID 前缀 `ollama-cloud/`（API 调用前剥离）。

#### `ollamaCloudApiModelId(modelId)` / `isOllamaCloudModel(modelId)`
前缀剥离与归属判断。

#### `isSelectableOllamaChatModel(entry): boolean`
列表过滤规则：`capabilities` 不含 `completion` 的模型（如 decision 模型 `clef:27b`）从选择器剔除；未发布能力标志的条目按 chat 模型保留。

#### `fetchOllamaCloudModels()` / `getOllamaCloudModels()`
拉取 `GET /api/tags`（公开端点），15 秒超时，1 分钟缓存，失败保留旧缓存。

#### `clearOllamaCloudModelCache(): void`
清空模型列表缓存（`opencodego.updateModelList` 强制刷新时调用）。

#### `resolveOllamaGlobalMeta(name): ModelMeta`
按名称解析 models.dev 全局条目回退元数据：依次尝试原始名称、`:`→`-` 归一化形式（`deepseek-v4.1-flash:1017` → `deepseek-v4.1-flash-1017` 短 ID 匹配）、去 tag 后缀形式；均未命中时回退保守默认值。

#### `buildOllamaReasoningEnum(thinking, globalMeta)`
由提供商能力标志构建推理枚举：无 `thinking` 能力 → 仅 `none`；有 `thinking` → `none`（`think: false`）+ `enabled`（服务端默认）+ 全局条目中过滤为 Ollama `think` 可接受档位（low/medium/high/max）的 effort 档。

#### `buildOllamaCloudModelInfo(entry)` / `buildOllamaCloudModelConfig(entry)`
由 `/api/tags` 条目构建选择器条目与请求配置：`tools`/`vision`/`thinking` 能力标志取自提供商（主源），context/output limit 与 effort 档由 `resolveOllamaGlobalMeta` 回退；`apiMode: "openai"`、`baseUrl` 固定、不含 `extra`；无 `thinking` 能力的模型 `thinkingMode: "always"`（选项应用器不发送禁用设置）。

#### `async getOllamaCloudModelConfig(modelId)` / `async buildOllamaCloudModelInfos()`
按 VS Code 模型 ID 构建请求配置 / 构建全部选择器条目（先 `ensureModelsDevLoaded` 保证回退有真实数据）。

---

### 4.3h `src/neuralwattProvider.ts`

#### `class NeuralwattChatModelProvider extends BaseChatModelProvider<BaseModelItem>`
Neuralwatt Cloud Provider。端点 `https://api.neuralwatt.com/v1`，始终 `apiMode: "openai"`；API Key 存于 SecretStorage `neuralwatt.apiKey`。

#### `provideLanguageModelChatInformation(_options, _token)`
读取 SecretStorage 中的 API Key 后委托 `buildNeuralwattModelInfos(apiKey)`（Key 可选：匿名请求也能获取公共目录）。

#### `protected async resolveModelConfig(model)`
委托 `getNeuralwattModelConfig(model.id, apiKey)`；未知模型抛 `Unknown Neuralwatt model: ...`。

#### `protected applyRequestOptions(baseConfig, options)`
禁用思考时：`supportsNoneEffort === true` → 发送 `reasoning_effort: "none"`（`enable_thinking` 保持 true）；否则不发送任何思考参数；`thinkingMode: "always"` 的模型永不发送禁用设置。温度/top_p 复用 `opencodego.*` 预设。

#### `protected async dispatchChatRequest(params)`
OpenAI Chat Completions 分发（`/chat/completions`，SSE），`OpenaiApi` 完成转换/构建/解析，原生 usage 上报 + 可选状态栏，复用基类 `_handleInterceptedToolCall` 视觉代理，未返回 usage 时用 tiktoken 估算回退。

#### `protected _getProviderSpecificErrorMessage(err, modelId)`
处理 `[401]`/`[403]` → 认证/额度友好提示；`IMAGE_SENSITIVE:` → 图片内容审核提示。

---

### 4.3i `src/neuralwattModels.ts`

#### `const NEURALWATT_BASE_URL` / `NEURALWATT_PREFIX`
`"https://api.neuralwatt.com/v1"`；VS Code 模型 ID 前缀 `neuralwatt/`（API 调用前剥离，保留上游 `owner/model` 段）。

#### `stripNeuralwattPrefix(modelId)` / `isNeuralwattModel(modelId)` / `clearNeuralwattModelCache()`
前缀剥离、归属判断、缓存清理（强制刷新命令会调用）。

#### `fetchNeuralwattModels(apiKey?)` / `getNeuralwattModels(apiKey?)`
拉取 `GET /v1/models`（15 秒超时；带 `Authorization: Bearer` 时返回含私有模型的更宽列表）；过滤非文本输出模型（`architecture.output_modalities` 不含 `text`）；1 分钟缓存，检测到"匿名缓存 + 现有 Key"时提前刷新。

#### `buildReasoningEnum(entry)`
由 `metadata.reasoning` 生成枚举：`mandatory: true` → 无 `none` 档；否则 `["none", ...supported_efforts]`（过滤 `none`/`disabled`）；无显式档位时回退 none/enabled 开关；无推理能力时仅 `none`。默认档取 `default_effort`（不可选时回退末档；模型默认不推理且可关闭时默认 `none`）。

#### `buildNeuralwattModelInfo(entry)` / `buildNeuralwattModelConfig(entry)`
由 API 条目构建模型选择器条目（`display_name`、`[Depr] ` 前缀、`toolCalling`、`maxInputTokens`、`maxOutputTokens`）与请求配置（`apiMode: "openai"`、`sendThinkingParam: false`、`supportsNoneEffort`、`thinkingMode`、默认 `reasoning_effort`）。

#### `async getNeuralwattModelConfig(modelId, apiKey?)` / `async buildNeuralwattModelInfos(apiKey?)`
按前缀剥离后的 API ID 在缓存列表中查找并构建配置；模型选择器列表默认隐藏 `metadata.deprecated` 模型（`opencodego.showDeprecatedModels` 可显示）。

---

### 4.3 `src/catalogModels.ts`

#### `interface ModelMeta`
解析后的模型元数据。models.dev 可提供的字段全部为**必选**（含保守默认值）：`displayName`、`vision`、`thinkingMode`、`supportedReasoningEfforts`、`defaultReasoningEffort`、`contextLength`、`maxOutputTokens`、`apiMode`、`supportsTemperature`、`toolCalling`、`baseUrl`、`sendThinkingParam`（默认 = 目录声明 `toggle`）、`supportsNoneEffort`（目录 effort values 含 `none`）、`thinkingToggle`（目录 `reasoning_options` 含 `toggle`）、`cost`；可选字段：`thinkingBudget`、`status`。

#### `resolveProviderForModelId(modelId): "opencode-go" | "opencode"`
按模型 ID 分流服务商：`-free` 后缀 → `opencode` (Zen)，否则 → `opencode-go` (Go)。是 Zen/Go 的唯一分流点。

#### `resolveModelMeta(providerId, modelId): ModelMeta`
统一合并链（**目录-only**，无提供商列表层）：`resolveFromCatalog()`（provider 条目 → 全局条目 → 保守默认值，逐字段兜底）后 `applyOverride()`（`MODEL_OVERRIDES[modelId]` 逐字段覆盖，写了的覆盖、没写的沿用）。Cline Pass / Ollama Cloud 经由 `resolveGlobalModelMeta` 使用全局条目，不经过此函数。

#### `applyProviderApiEntry(meta, entry): ModelMeta`（私有）
将提供商自有 `/models` 列表条目叠加到目录解析结果上（逐字段）：`effort[]` → 推理档位（`none`/`disabled` 过滤为 "none" 选项，`supportsNoneEffort`）；`toggle` → `thinkingToggle` + `sendThinkingParam`；`budget.max` → `thinkingBudget`；`temperature` → `supportsTemperature`；`limit` → 上下文/输出上限；`cost`（嵌套 → 扁平）；`modalities.input` 含 image → `vision`；`tools.supported` → `toolCalling`；`name` → `displayName`；默认 effort 取提供商 effort 列表最高档。**不叠加**：`apiMode`、`status`（deprecation）、`interleaved`（目录 + MODEL_OVERRIDES 保留）。条目缺失（列表不可达或模型不在列表中）时原样返回目录值。

#### `resolveOpencodeModelMeta(providerId, modelId): ModelMeta`
OpenCode Go/Zen vendor 专用合并链：`applyOverride(applyProviderApiEntry(resolveFromCatalog(...), 提供商条目), MODEL_OVERRIDES[modelId])`。调用方需先 `await ensureOpencodeApiModelsLoaded(providerId)`。

#### `resolveGlobalModelMeta(modelId): ModelMeta`
按任意 ID 形式（完整 `owner/model`、短 ID、后缀）从 models.dev **全局目录条目**解析元数据（保守默认值兜底）。供自有 API 不发布能力（Cline Pass）或仅发布部分能力（Ollama Cloud）的 vendor 回退使用；无提供商叠加、无 MODEL_OVERRIDES（那些是 OpenCode vendor 专属）。

#### `buildModelInfoFromMeta(providerId, modelId, meta): LanguageModelChatInformation`（私有）
由已解析的 `ModelMeta` 构建选择器条目（目录-only 与提供商列表两个变体共享）。

#### `buildOpencodeModelInfo(providerId, modelId): LanguageModelChatInformation`
经提供商列表合并链（`resolveOpencodeModelMeta`）构建 OpenCode Go/Zen 选择器条目。调用方需先 `await ensureOpencodeApiModelsLoaded(providerId)`。

#### `buildGlobalModelInfo(modelId, meta, display): LanguageModelChatInformation`
由 `resolveGlobalModelMeta` 结果构建选择器条目基础（显示字段由调用方提供；Cline/Ollama 使用）。

#### `buildModelConfig(modelId, meta, override?): OpenCodeGoModelItem`（私有）
由已解析的 `ModelMeta` 构建请求配置（目录-only 与提供商列表两个变体共享）。

#### `getOpencodeModelConfig(modelId): OpenCodeGoModelItem`
经提供商列表合并链（`resolveOpencodeModelMeta`）构建 OpenCode Go/Zen 请求配置。调用方需先 `await ensureOpencodeApiModelsLoaded(providerId)`（与 `ensureModelsDevLoaded`）。

### 4.3b `src/modelOverrides.ts`

#### `interface ModelMetaOverride`
每模型覆盖项，**全部字段可选**（写什么覆盖什么）。在 `ModelMeta` 基础上额外提供 models.dev 无法表达的字段：`extra`（请求体参数，如 `reasoning_split`）、`thinkingBudget`、`includeReasoningInRequest`、`sendThinkingParam`（OpenAI 模式 `thinking` 请求体字段 opt-in 开关，默认由目录 toggle 推导）、`supportsNoneEffort`。

#### `const MODEL_OVERRIDES: Record<string, ModelMetaOverride>`
覆盖表（当前 8 条）：`minimax-m3`（adaptive + anthropic + `reasoning_split`）、`minimax-m2.7`（anthropic + `reasoning_split`）、`minimax-m2.5`（anthropic）、`qwen3.7-max`/`qwen3.7-plus`/`qwen3.6-plus`/`qwen3.5-plus`（anthropic）、`glm-5.2`（默认 effort=high）。Zen 免费模型（`-free` 后缀）共用同一命名空间，需要时可在此追加。

---

### 4.4 `src/types.ts`

#### `interface OpenCodeGoModelItem`
完整模型配置接口。

| 属性                           | 类型                              | 说明                                      |
| ------------------------------ | --------------------------------- | ----------------------------------------- |
| `id`                           | `string`                          | 模型 ID                                   |
| `owned_by`                     | `string`                          | 提供商                                    |
| `configId`                     | `string` (可选)                   | 配置 ID（保留兼容）                       |
| `displayName`                  | `string` (可选)                   | 显示名称                                  |
| `baseUrl`                      | `string` (可选)                   | 自定义 Base URL                           |
| `context_length`               | `number` (可选)                   | 上下文长度                                |
| `vision`                       | `boolean` (可选)                  | 是否支持视觉                              |
| `max_completion_tokens`        | `number` (可选)                   | 最大输出 Token (新标准)                   |
| `reasoning_effort`             | `string` (可选)                   | 推理力度                                  |
| `enable_thinking`              | `boolean` (可选)                  | 是否启用 thinking                         |
| `thinking_budget`              | `number` (可选)                   | Thinking 预算 Token                       |
| `temperature`                  | `number \| null` (可选)           | 温度参数                                  |
| `top_p`                        | `number \| null` (可选)           | Top-p 采样                                |
| `top_k`                        | `number` (可选)                   | Top-k 采样                                |
| `min_p`                        | `number` (可选)                   | Min-p 采样                                |
| `frequency_penalty`            | `number` (可选)                   | 频率惩罚                                  |
| `presence_penalty`             | `number` (可选)                   | 存在惩罚                                  |
| `repetition_penalty`           | `number` (可选)                   | 重复惩罚                                  |
| `reasoning`                    | `object` (可选)                   | OpenRouter 推理配置                       |
| `extra`                        | `Record<string, unknown>` (可选)  | 额外请求体参数                            |
| `family`                       | `string` (可选)                   | 模型系列                                  |
| `include_reasoning_in_request` | `boolean` (可选)                  | 是否在请求中包含推理内容                  |
| `thinkingMode`                 | `"switchable" \| "always"` (可选) | 思考模式类型                              |
| `supportsTemperature`          | `boolean` (可选)                  | 是否支持设置 temperature/top_p，默认 true |
| `useForCommitGeneration`       | `boolean` (可选)                  | 是否用于提交消息生成                      |
| `delay`                        | `number` (可选)                   | 模型专属请求延迟                          |
| `apiMode`                      | `string` (可选)                   | API 模式                                  |
| `headers`                      | `Record<string, string>` (可选)   | 自定义 HTTP 头                            |

#### `interface ModelsResponse`
`{ object: string; data: ModelItem[] }` — 模型列表 API 响应。

#### `interface ModelItem`
`{ id, object?, created?, owned_by? }` — 单个模型条目。

#### `interface ModelPreset`
`{ id, label, temperature, top_p }` — 模型预设配置，用于快速切换温度和 top_p。

#### `interface RetryConfig`
`{ enabled, maxAttempts, intervalMs, backoffFactor, maxIntervalMs, statusCodes }` — 重试配置。

---

### 4.5 `src/commonApi.ts`

#### `interface StreamUsage`
`{ promptTokens, completionTokens, cacheHitTokens?, cacheMissTokens? }` — 流式用量信息。

#### `abstract class CommonApi<TMessage, TRequestBody>`
API 实现的抽象基类。

| 属性                          | 类型                                          | 说明                                    |
| ----------------------------- | --------------------------------------------- | --------------------------------------- |
| `_toolCallBuffers`            | `Map<number, {id?, name?, args}>`             | 工具调用参数缓冲区                      |
| `_completedToolCallIndices`   | `Set<number>`                                 | 已完成发射的工具调用索引                |
| `_hasEmittedAssistantText`    | `boolean`                                     | 是否已发射过助手文本                    |
| `_hasEmittedText`             | `boolean`                                     | 是否已发射过文本                        |
| `_hasEmittedThinking`         | `boolean`                                     | 是否已发射过推理内容                    |
| `_emittedBeginToolCallsHint`  | `boolean`                                     | 是否已发射工具调用前导空格              |
| `_xmlThinkActive`             | `boolean`                                     | XML think 块解析中                      |
| `_xmlThinkDetectionAttempted` | `boolean`                                     | 是否尝试过 XML think 检测               |
| `_currentThinkingId`          | `string \| null`                              | 当前推理内容 ID                         |
| `_thinkingBuffer`             | `string`                                      | 推理内容缓冲区                          |
| `_thinkingFlushTimer`         | `NodeJS.Timeout \| null`                      | 推理刷新定时器                          |
| `_systemContent`              | `string \| undefined`                         | 系统提示内容                            |
| `_modelId`                    | `string`                                      | 模型 ID                                 |
| `_onUsage`                    | `((usage: StreamUsage) => void) \| undefined` | 用量回调                                |
| `interceptedToolCall`         | `InterceptedToolCall \| null`                 | 被拦截的 ask_image 工具调用             |
| `_localImages`                | `StoredImage[]`                               | 实例局部图片数据，请求结束随 GC 回收    |
| `_originalApiMessages`        | `any[] \| null`                               | 转换后的原始 API 消息，用于构建多轮请求 |

#### `abstract convertMessages(messages, modelConfig): Promise<TMessage[]>`
将 VS Code 聊天消息转换为特定 API 格式的消息数组（**异步**，支持 MCP resource-link 图片解析）。modelConfig 新增 `vision` 字段，非视觉模型时自动替换图片为文本引用并存储图片数据。

#### `abstract prepareRequestBody(rb, um, options?): TRequestBody`
构建特定 API 的请求体。非视觉模型且存在图片时自动注入 `ask_image` 工具定义。

#### `abstract processStreamingResponse(responseBody, progress, token): Promise<void>`
处理特定 API 的流式响应。

#### `protected tryEmitBufferedToolCall(index, progress): Promise<void>`
当工具调用的名称和 JSON 参数都可用时，尝试发射缓冲的工具调用。跳过 `ask_image` 和 `ask_with_multi_image` 工具（由 provider 处理）。

#### `protected flushToolCallBuffers(progress, throwOnInvalid): Promise<void>`
清空所有工具调用缓冲区，发射剩余的工具调用。拦截 `ask_image` 和 `ask_with_multi_image` 存入 `interceptedToolCall`。

#### `public getStoredImage(imageIndex): StoredImage | undefined`
从实例的 `_localImages` 数组中按索引获取存储的图片数据。

#### `protected adjustReadFileParameters(toolName, parameters): Record<string, unknown>`
调整 `read_file` 工具的参数，根据配置自动扩增读取行数。

#### `protected _resetStreamState(): void`
重置可变流状态。必须在每次 `processStreamingResponse` 调用开始时调用，防止状态在轮次间残留（例如第一轮 → 视觉代理 → 第二轮）。清理内容包括：工具调用缓冲区、已发射索引、文本/推理发射标记、XML think 解析状态、thinking 缓冲区与定时器、被拦截工具调用。

#### `protected reportEndThinking(progress): void`
结束当前推理序列，向 VS Code 报告推理结束。

#### `protected generateThinkingId(): string`
生成唯一的推理内容 ID。

#### `protected bufferThinkingContent(text, progress): void`
缓冲推理内容，设置定时器每 100ms 刷新。

#### `protected flushThinkingBuffer(progress): void`
立即将缓冲的推理内容刷新到进度报告器。

#### `protected processXmlThinkBlocks(content, progress): { emittedAny: boolean }`
解析 XML think 块 (`꽁...꽁`)，将推理内容与文本内容分离。

#### `protected processTextContent(content, progress): { emittedAny: boolean }`
处理普通文本内容，发射到进度报告器。

#### `static prepareHeaders(apiKey, apiMode, customHeaders?): Record<string, string>`
准备 HTTP 请求头。读取 `OPENCODEGO_USER_AGENT` 环境变量覆盖 User-Agent（回退到 `VersionManager.getUserAgent()`；内部测试/应急用，非用户设置项）。Anthropic 模式使用 `x-api-key`，OpenAI 模式使用 `Bearer` 令牌。

---

### 4.6 `src/opencodeApiModels.ts`（原 apiModelList.ts）

#### `type OpencodeListProviderId`
`"opencode-go" | "opencode"` — 拥有自有 `/models` 列表的两个 OpenCode 服务商（Go tier 与 Zen/Console tier）。

#### `interface OpencodeApiModelEntry`
提供商 `/models` 端点的单模型条目：`id`、`name`、`type`（chat/decision/embedding）、`modalities`、`capabilities.{tools, reasoning{supported, effort[], toggle?, budget?}, structured_output, temperature, top_p, top_k}`、`limit{context, output}`、`cost`（嵌套形状）、`canonical_id` 等。

#### `ensureOpencodeApiModelsLoaded(providerId, apiKey?): Promise<void>`
拉取 `GET {providerBaseUrl}/models`（base URL 取自 models.dev 目录 `providers[id].api`，回退 `https://opencode.ai/zen/go/v1/` 与 `https://opencode.ai/zen/v1/`）。**公开端点，无需 API Key**（Key 可选携带 Bearer）；15 秒超时，1 分钟 TTL 缓存，失败保留旧缓存并在 TTL 后重试。完整条目（含能力元数据）按 ID 缓存为 Map。

#### `getOpencodeApiModelEntry(providerId, modelId): OpencodeApiModelEntry | undefined`
同步查找缓存中的提供商列表条目（调用方需先 ensure 加载）。

#### `getApiModelIds(apiKey?): Promise<Set<string>>`
兼容包装（原 apiModelList 公共 API）：返回 Go 服务商列表的模型 ID Set，供可用性过滤。

#### `isApiFetchSuccessful(): boolean`
兼容包装：返回最近一次 Go 列表拉取是否成功。

#### `clearApiModelCache(): void` / `clearOpencodeApiModelsCache(): void`
清除缓存（后者同时清 Go 与 Console 两个列表）。由 `resetAutoDiscoveryState()` 在强制刷新时调用。

---

### 4.7 `src/modelsDev.ts`

#### `interface ModelsDevEntry`
`{ id, name?, family?, reasoning?, tool_call?, structured_output?, temperature?, attachment?, modalities?, limit? }` — models.dev 数据库中单个模型条目的接口。

#### `ensureModelsDevLoaded(): Promise<void>`
从 `https://models.dev/catalog.json` 下载完整模型目录并构建内存索引（完整 ID → 条目 + 短 ID → 条目 + provider → 条目）。内部 `fetchCatalog()` 采用三级回退链：官方源（10 秒超时）→ 镜像（`opencodego.modelsDevMirrorUrl`，30 秒超时，携带 `platform: opencode-go-copilot` 与可选 `x-mirror-token` 请求头）→ 硬编码兜底目录快照（`HARDCODED_CATALOG`，含完整模型元数据与真实 provider `api`）。1 分钟缓存 TTL（短 TTL 兼作 VS Code 启动时多个并发 `activate()` 调用的去重窗口，同时保证每次激活/刷新均重新拉取目录）。镜像/兜底命中时 `lastLoadFailed=true`，按 1 分钟间隔持续重试官方源，官方恢复后自动切回；兜底命中且内存已有旧目录数据时保留旧数据（比硬编码列表更新），仅更新重试时机。失败时静默保留旧缓存，首次无缓存时初始化为空 Map。

#### `getMirrorConfig(): { url?: string; token?: string }`
读取 `opencodego.modelsDevMirrorUrl` / `opencodego.modelsDevMirrorToken` 设置，规范化镜像 URL（以 `/` 结尾时自动补 `catalog.json`），未配置时返回空对象。

#### `fetchJson(url, timeoutMs, headers?): Promise<{ data: CatalogData; bytes: number }>`
带超时的 JSON 拉取：`AbortSignal.timeout` 超时后记录 `modelsDev.fetch.timeout` 警告并抛出普通 `Error`（非 AbortError）以保留调用方缓存。返回解析后的目录及原始字节数（供日志统计）。

#### `logLoadSummary(source, start, data)`
目录加载汇总日志 `modelsDev.load`：记录最终来源（official/mirror/hardcoded/failed）、整条回退链耗时、providers 数与 Go/Zen 模型数；官方源命中为 info，回退源与失败为 warn 以便在输出面板中一眼定位。

#### `lookupModelDevEntry(apiModelId): ModelsDevEntry | undefined`
按 API 模型 ID 查找 models.dev 全局目录元数据。匹配策略：1) 完整 models.dev ID 精确匹配，2) 短 ID（斜杠后最后一段）匹配，3) 后缀匹配。

#### `getCatalogProvider(providerId): CatalogProvider | undefined`
按服务商 ID 获取目录条目（含 `api` URL、`env`、`npm`、`models`）。

#### `getCatalogProviderBaseUrl(providerId, fallbackUrl): string`
获取服务商 API 基础 URL（来自目录 `api` 字段，规范化去尾部斜杠并补 `/`）。目录未加载或服务商缺失时返回传入的 fallback。

#### `getCatalogProviderModelEntry(providerId, modelId): ModelsDevEntry | undefined`
获取服务商专属的模型条目（provider 条目优先于全局条目，含 `reasoning_options`、`interleaved`、`cost` 等）。

#### `getCatalogProviderModelIds(providerId): string[]`
获取服务商提供的全部模型 ID 列表（未加载时返回空数组）。

#### `inferThinkingMode(entry) / inferReasoningEfforts(entry) / inferDefaultReasoningEffort(entry) / inferThinkingToggle(entry) / inferVision(entry) / inferThinkingBudget(entry)`
从目录条目推断：思考模式（`reasoning_options` 非空 → switchable，空但 `reasoning=true` → always）、思考强度列表（`effort` 类型 values）、默认强度（最高档）、思考开关（`reasoning_options` 含 `toggle` 类型条目）、视觉能力（`attachment`/`modalities`）、思考预算（`budget_tokens` 的 min/max）。

#### `clearModelsDevCache(): void`
清除缓存的 models.dev 目录数据（重置 `metadataMap`、`shortIdMap`、`providersMap`、`cacheTimestamp` 和 `lastLoadFailed`）。由 `resetAutoDiscoveryState()` 在强制刷新时调用，确保下次查询重新拉取最新目录。

#### `deduceApiModeFromFamily(modelId, entry?)`
根据模型 ID 和可选的 models.dev 条目推断 API 格式（`"openai"` 或 `"anthropic"`）。使用 family 启发式判断：Claude/Anthropic 系列、Qwen 3.6/3.7 系列（匹配 `/qwen[\s-]*3\.[67]/i`）、Gemma 系列 → Anthropic；其余 → OpenAI。被 `catalogModels.resolveFromCatalog()` 调用于确定模型的 apiMode 兜底。

---

### 4.10 `src/openCodeGoModels.ts`

#### `prepareLanguageModelChatInformation(options, _token, _secrets): Promise<LanguageModelChatInformation[]>`
获取模型信息列表。模型列表以**提供商自有 `/models` 列表为主源**：`runCatalogPass()` 先加载 models.dev 目录与提供商列表（`ensureOpencodeApiModelsLoaded("opencode-go")`），以 `buildOpencodeModelInfo`（合并链：`MODEL_OVERRIDES` > 提供商条目 > 目录 > 默认值）构建列表，可选按提供商列表过滤可用性（公开端点，无需 Key；列表不可用时显示目录全量），Zen 免费模型由 `fetchZenFreeModelsCached()` 经 console 层列表同链构建并追加。刷新频率由 `opencodego.modelsDevUpdateInterval` 控制（默认 1 分钟）：该值充当限速器，去重 VS Code 启动时多个并发 `activate()` 调用产生的刷新，同时保证每次激活与超过间隔的模型选择器打开都会刷新。目录与提供商列表均不可用（加载失败且无缓存）时返回空列表，待下次拉取恢复。扩展每次激活时由 `extension.ts` 非阻塞调用本函数预热刷新。

#### `runCatalogPass(secrets): Promise<LanguageModelChatInformation[] | null>`
目录加载失败时返回 null（保持旧缓存）；否则先加载 models.dev 目录与提供商自有 `/models` 列表（`ensureOpencodeApiModelsLoaded("opencode-go")`，公开端点无需 Key），按提供商列表过滤可用性（`opencodego.enableAutoModelDiscovery`，默认开启；过滤关闭时仍加载列表供能力叠加），以 `buildOpencodeModelInfo` 构建条目并记录 `models.discovery` 日志。

#### `fetchZenFreeModelsCached(token, updateInterval): Promise<LanguageModelChatInformation[]>`
先加载 console 层提供商列表（`ensureOpencodeApiModelsLoaded("opencode")`），从目录 `opencode` provider 过滤 `-free` 后缀以 `buildOpencodeModelInfo` 构建 Zen 免费模型列表，带 1 分钟间隔缓存，失败时返回旧缓存或空数组。

#### `resetAutoDiscoveryState(): void`
重置所有缓存状态：清除 `cachedDiscoveredInfos`、`cachedZenInfos`、`isUpdatingModelsDev` 等内部状态，并调用 `clearOpencodeApiModelsCache()` 和 `clearModelsDevCache()` 一并清空提供商模型列表（Go + Console）和 models.dev 目录缓存。由 `opencodego.updateModelList` 命令在强制刷新时调用。

---

### 4.7 `src/provideToken.ts`

#### `const BaseTokensPerMessage = 3`
每条消息的基础 Token 数。

#### `const BaseTokensPerName = 1`
每个名称的基础 Token 数。

#### `countMessageTokens(text, modelConfig): Promise<number>`
计算消息的总 Token 数。支持 `LanguageModelTextPart`、`LanguageModelDataPart`（图片/二进制）、`LanguageModelToolCallPart`、`LanguageModelToolResultPart`、`LanguageModelThinkingPart`。

#### `textTokenLength(text): Promise<number>`
使用 tiktoken 分词器计算文本的 Token 数。

#### `countToolTokens(tools): Promise<number>`
计算工具定义的总 Token 数。

#### `calculateImageTokenCost(dataUrl): number`
基于图片尺寸计算 Token 成本。使用 512px 磁贴算法：基础 85 Token + 每磁贴 170 Token。

#### `calculateNonImageBinaryTokens(byteLength): number`
计算非图片二进制数据的 Token 成本（约 0.75 Token/字节）。

---

### 4.8 `src/utils.ts`

#### `interface ParsedModelId`
`{ baseId: string; configId?: string }` — 解析后的模型 ID。

#### `getModelProviderId(model): string`
从模型对象中提取提供商 ID，依次检查 `owned_by`、`provide`、`provider`、`ownedBy`、`owner`、`vendor` 字段。

#### `normalizeUserModels(models): OpenCodeGoModelItem[]`
规范化用户自定义模型列表，为每个模型设置 `owned_by` 字段。

#### `parseModelId(modelId): ParsedModelId`
解析模型 ID，按 `::` 分隔为 `baseId` 和 `configId`。

#### `mapRole(message): "user" | "assistant" | "system"`
将 VS Code 消息角色映射为字符串角色。

#### `convertToolsToOpenAI(options?): { tools?, tool_choice? }`
将 VS Code 工具定义转换为 OpenAI 函数工具定义。

#### `createRetryConfig(): RetryConfig`
从 VS Code 设置中读取重试配置。

#### `executeWithRetry<T>(fn, retryConfig): Promise<T>`
使用指数退避策略执行可重试的异步操作。

#### `isRetryableError(error, retryableStatusCodes): boolean`
判断错误是否可重试（网络错误 + 指定 HTTP 状态码）。

#### `isImageMimeType(mimeType): boolean`
判断 MIME 类型是否为图片。

#### `RESOURCE_LINK_MIME` / `isResourceLinkMimeType(mimeType): boolean`
MCP 工具结果 resource-link 的 MIME 类型常量 `application/vnd.code.resource-link` 及判断函数。MCP 服务器返回 `resource`/`resource_link` 类型（无内联 blob）的图片时，VS Code 以该 MIME 的 `LanguageModelDataPart`（内容为 JSON `{ uri, underlyingMimeType? }`）传入工具结果。

#### `parseResourceLinkData(data): ParsedResourceLink | null`
解析 MCP resource-link data part 的 JSON 载荷，返回 `{ uri, underlyingMimeType? }`，非法载荷返回 null。

#### `guessImageMimeTypeFromUri(uri): string | undefined`
从 resource URI 路径扩展名（`.png`/`.jpg`/`.gif`/`.webp`/`.bmp`）推断图片 MIME 类型。

#### `resolveResourceLinkToImage(data): Promise<{ data, mimeType } | null>`
解析 MCP resource-link data part 并尝试读取实际图片字节（通过 `vscode.workspace.fs.readFile` 读取 `vscode-chat-response-resource://` 等 URI，VS Code 为其注册了文件系统提供者，会话存活期间可读）。非图片或读取失败返回 null。

#### `createDataUrl(part): string`
从 `LanguageModelDataPart` 创建 Base64 Data URL。

#### `arrayBufferToBase64(buffer): string`
将 Uint8Array 转换为 Base64 字符串。

#### `isToolResultPart(part): boolean`
判断是否为 `LanguageModelToolResultPart`。

#### `collectToolResultText(part): string`
收集工具结果中的文本内容。

#### `tryParseJSONObject(text): { ok: true, value } | { ok: false }`
安全尝试解析 JSON 对象字符串。

---

### 4.22 `src/vision/types.ts`

#### `interface StoredImage`
`{ data: Uint8Array; mimeType: string }` — 存储的图片数据，用于 ask_image 工具。

#### `interface InterceptedToolCall`
`{ id: string; name: string; args: { imageIndex?: number; imageIndices?: number[]; query: string } }` — 被拦截的 ask_image 或 ask_with_multi_image 工具调用信息。`query` 是模型对图片的具体提问。`imageIndex` 用于单图，`imageIndices` 用于多图对比。

#### `const ASK_IMAGE_TOOL_DEF`
ask_image 工具定义的 OpenAI 格式（`type: "function"`），包含 `imageIndex` 和 `query` 参数签名。

#### `const ASK_IMAGE_TOOL_NAME`
`"ask_image"` — ask_image 工具名称常量。

#### `const ASK_WITH_MULTI_IMAGE_TOOL_DEF`
`ask_with_multi_image` 工具的 OpenAI 格式工具定义（`type: "function"`），包含 `imageIndices`（number[]）和 `query` 参数签名。支持多张图片的同时传入，模型可用此工具进行对比、差异分析等需要同时看多图的场景。

#### `const ASK_WITH_MULTI_IMAGE_TOOL_NAME`
`"ask_with_multi_image"` — ask_with_multi_image 工具名称常量。仅在 `_localImages.length >= 2` 时注入。

#### `const DEFAULT_VISION_PROMPT`
默认的图片分析提示词（未设置自定义查询时使用）。

---

### 4.23 `src/vision/imageProxy.ts`

#### `callVisionModel(imageData, mimeType, visionModelId, query, token, progress?): Promise<string>`
调用视觉模型回答关于图片的查询。使用 `vscode.lm.selectChatModels()` 查找模型，发送图片+查询文本，收集流式回答返回，并可通过 `progress` 实时转发 `LanguageModelTextPart`。与旧版 `describe_image` 不同，`query` 参数来自模型的 `ask_image` 工具调用，允许针对性提问（如"按钮是什么颜色？"）。支持 thinking 模式配置，通过 `opencodego.visionProxyThinking` 设置控制，开启时发送 `reasoning_effort="high"`，关闭时发送 `reasoning_effort="disabled"`。

#### `callVisionModelMulti(images, visionModelId, query, token, progress?): Promise<string>`
多图版本的视觉模型调用。将多张图片的 `LanguageModelDataPart` 和 query 文本放在同一条消息中发送给视觉模型，使其可以同时看到所有图片进行比较分析。支持流式输出转发。

---

### 4.24 `src/vision/historyCodec.ts`

#### `serializeVisionToolHistory(entry): Uint8Array` / `deserializeVisionToolHistory(data): VisionToolHistoryEntry | null`
将一个已完成的 `ask_image`/`ask_with_multi_image` 调用及视觉结果编码为可持久化 JSON，并在读取时严格校验版本、工具名、参数和结果字段。

#### `toOpenAIVisionToolMessages(entry): OpenAIChatMessage[]`
重建 OpenAI 标准 `assistant.tool_calls` + `tool` 消息，保留 DeepSeek 需要的 `reasoning_content`。

#### `toAnthropicVisionToolMessages(entry): AnthropicMessage[]`
重建 Anthropic 标准 `assistant.tool_use` + `user.tool_result` 消息。

---

### 4.25 `src/vision/historyPart.ts`

#### `createVisionToolHistoryPart(entry): vscode.LanguageModelDataPart`
创建专用 MIME 的响应 DataPart，使 VS Code 能将视觉工具历史带入下一轮上下文。

#### `parseVisionToolHistoryPart(part): VisionToolHistoryEntry | null`
识别并解析视觉工具历史 DataPart，忽略普通图片、usage 等其它 DataPart。

---

### 4.26 `scripts/extract-model-features.mjs`

从 models.dev 目录提取指定模型的特性报告（默认 `glm-5.1 glm-5.2`，可传任意模型 ID，`--json` 输出机器可读格式）。拉取采用官方 `catalog.json` → 镜像两级回退。输出包含：

- **原始目录条目**：`opencode-go` 服务商专属条目（provider 优先）+ 全局目录条目（`zhipuai/glm-5.1` 等，含 weights/benchmarks）
- **解析后特性**：与扩展完全一致的推理规则（镜像 `src/modelsDev.ts` / `src/catalogModels.ts`）——思考模式（`reasoning_options` 空 + `reasoning=true` → always，非空 → switchable）、思考开关（`toggle` 条目）、可关闭思考（`canDisable`：toggle 或 effort 含 `none`，且非 always）、强度选择器枚举（`buildReasoningEnum` 同款：仅可关闭时加入 `none` 档）、`sendThinkingParam`（默认 = toggle 声明）、推理强度（effort values，过滤 `none`/`disabled`）、默认强度（最高档，`MODEL_OVERRIDES` 覆盖）、视觉、思考预算（`budget_tokens`）、apiMode（含 `MODEL_OVERRIDES` 的 `apiMode` 覆盖，如 grok-4.5 → responses）、上下文/输出上限、成本等

用法：`node scripts/extract-model-features.mjs glm-5.1 glm-5.2`。

---

### 4.26b `scripts/check-provider-reasoning.mjs`

对照 **6 个提供商自有列表**验证编译产物（`out/`）的 reasoning 契约（`npm run check:providers`，先编译）。沿用 `test-vision-history.mjs` 的 VS Code 最小运行时桩（`Module._load` 注入 vscode shim + `logger.init()`）在 node 中加载真实编译代码：

- **OpenCode Go / Zen free**：`ensureOpencodeApiModelsLoaded` + `buildOpencodeModelInfo` 构建选择器条目；逐模型断言 "none" 选项存在性 ≡ 提供商 `capabilities.reasoning` 的 `toggle`/`none`，effort 档位 ≡ 提供商 effort 列表（`MODEL_OVERRIDES` thinkingMode 覆盖的模型跳过）；硬编码抽查 `deepseek-v4.1-flash`（Go tier 无 toggle/none → `[low,high,max]` 无禁用档）、`gpt-5.6-luna`（`none` → `none` 档）、`minimax-m3`（toggle + adaptive 覆盖 → `[none,adaptive]`）、`deepseek-v4.1-flash-free`（console 层 toggle → 有禁用档）
- **Neuralwatt**：`buildNeuralwattModelInfos` 对照原始 `metadata.reasoning`（`none` ≡ 非 mandatory；抽查 deepseek `[none,max,xhigh,high,low]`、glm-5.3 mandatory 无禁用档）
- **NanoGPT**：`buildNanoGptModelInfos` 对照原始 `GET /api/v1/models?detailed=true` 全量目录（`available: false` 暂停条目已排除）的 `reasoning_efforts`（`none` ≡ 含 `none` 或无推理；抽查 `z-ai/glm-5.3-flash` `[low,high,max]` 无禁用档、`z-ai/glm-5.3-uncensored` 全量目录按量计费模型必须出现在选择器中）
- **Cline Pass**：`buildClinePassModelInfos` 过滤规则（无 `:batch`/`~`/audio）与全局条目能力回退
- **Ollama Cloud**：`buildOllamaCloudModelInfos` 对照原始 `/api/tags`（thinking → `[none,enabled,...]`，非 thinking → `[none]`；decision 模型剔除；toolCalling ≡ `tools` 标志）

失败时断言抛错并以非零退出码结束；全部通过输出各提供商模型数与总检查数。

---

### 4.9 `src/statusBar.ts`

#### `initStatusBar(context): vscode.StatusBarItem`
创建状态栏条目，重置累计计数器，显示 "Ready"。

#### `formatTokenCount(value): string`
格式化 Token 数为人类可读格式 (K/M/B)。

#### `createProgressBar(usedTokens, maxTokens): string`
创建视觉进度条（使用 Unicode 块字符 ▁▂▃▄▅▆▇█）。

#### `updateContextStatusBar(messages, tools, model, statusBarItem, modelConfig): Promise<void>`
更新状态栏文本：显示当前消息的 Token 用量和进度条。新对话时重置累计计数器。

#### `resetCumulativeCounters(): void`
重置所有累计 Token 计数器（VS Code 启动和新对话时调用）。

#### `recordUsage(usage: StreamUsage): void`
将流式用量累计到全局计数器。

#### `updateCumulativeTooltip(statusBarItem): void`
更新状态栏工具提示，显示累计输入/输出 Token 数和缓存命中率。

---

### 4.10 `src/logger.ts`

#### `class Logger`

| 方法                       | 说明                                           |
| -------------------------- | ---------------------------------------------- |
| `init()`                   | 创建 VS Code `LogOutputChannel("OpenCodeGo")`  |
| `debug(tag, data)`         | 输出 DEBUG 级别日志                            |
| `info(tag, data)`          | 输出 INFO 级别日志                             |
| `warn(tag, data)`          | 输出 WARN 级别日志                             |
| `error(tag, data)`         | 输出 ERROR 级别日志                            |
| `sanitizeHeaders(headers)` | 脱敏敏感 HTTP 头 (Authorization, x-api-key 等) |
| `dispose()`                | 清理输出通道                                   |

#### `export const logger = new Logger()`
单例导出。

---

### 4.11 `src/localize.ts`

#### `l10n(key): string`
获取当前语言的本地化字符串。当前支持简体中文 (`zh-cn`)，回退到英文 key。

#### `l10nFormat(template, ...args): string`
格式化本地化字符串，替换 `{0}`, `{1}` 等占位符。

新增本地化键：
- `"Plain HTTP is only allowed for localhost or private network addresses. Use HTTPS for remote endpoints."` — Base URL 安全验证错误提示

---

### 4.12 `src/versionManager.ts`

#### `class VersionManager`

| 静态方法                                     | 说明                                                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `getVersion(): string`                       | 获取扩展版本号（从 `package.json` 读取，使用正确扩展 ID `tncmusa.multi-provider-copilot` 而非旧值 `my-company.opencode-go-copilot`） |
| `getUserAgent(): string`                     | 构建 User-Agent 字符串（被 `CommonApi.prepareHeaders()` 用作回退 User-Agent）                                                                 |
| `getClientInfo(): { name, version, author }` | 获取客户端信息                                                                                                                                |

---

### 4.13 `src/openai/openaiTypes.ts`

#### `interface OpenAIToolCall`
`{ id, type: "function", function: { name, arguments } }` — OpenAI 工具调用。

#### `interface OpenAIFunctionToolDef`
`{ type: "function", function: { name, description?, parameters? } }` — OpenAI 函数工具定义。

#### `interface OpenAIChatMessage`
`{ role, content?, name?, tool_calls?, tool_call_id?, reasoning_content? }` — OpenAI 聊天消息。

#### `interface ChatMessageContent`
`{ type: "text" | "image_url", text?, image_url? }` — 多模态消息内容。

#### `type OpenAIChatRole`
`"system" | "user" | "assistant" | "tool"` — 聊天角色。

#### `interface ReasoningDetailCommon`
`{ id, format, index? }` — 推理详情公共接口。

#### `interface ReasoningSummaryDetail extends ReasoningDetailCommon`
`{ type: "reasoning.summary", summary }` — 推理摘要。

#### `interface ReasoningEncryptedDetail extends ReasoningDetailCommon`
`{ type: "reasoning.encrypted", data }` — 加密推理内容。

#### `interface ReasoningTextDetail extends ReasoningDetailCommon`
`{ type: "reasoning.text", text, signature? }` — 推理文本。

#### `type ReasoningDetail = ReasoningSummaryDetail | ReasoningEncryptedDetail | ReasoningTextDetail`
推理详情联合类型。

---

### 4.14 `src/openai/openaiApi.ts`

#### `class OpenaiApi extends CommonApi<OpenAIChatMessage, Record<string, unknown>>`

#### `constructor(modelId: string)`
构造函数，传入模型 ID。

#### `async convertMessages(messages, modelConfig): Promise<OpenAIChatMessage[]>`
将 VS Code 消息转换为 OpenAI 格式（**异步**）。支持文本、图片、工具调用、工具结果、推理内容的消息转换。modelConfig 新增 `vision` 字段，非视觉模型时自动替换图片为文本引用并存储图片数据；**`tool` 角色消息的 `content` 恒为纯字符串**——视觉模型时工具结果（`LanguageModelToolResultPart`）内的图片 `LanguageModelDataPart`（如内置 `view_image`、浏览器截图等 MCP 工具返回的图片）被抽取出来，在对应 `tool` 消息之后以一条追加的 `user` 消息（`image_url` content 块）发送，`tool` 消息内仅留下说明文本（"The tool returned N image(s). They are attached in the next user message."），因为 OpenAI 兼容上游（Console Go）要求 `tool.content` 为纯字符串，多模态数组会被 422 拒绝（`tool.content.str - Input should be a valid string`）；**MCP 工具返回的 resource-link（`application/vnd.code.resource-link`）data part 会被解析并通过 `resolveResourceLinkToImage()` 读取为实际图片，视觉模型经上述 user 消息路径发送、非视觉模型存入 `_localImages` 供 `ask_image` 代理使用，解析失败时以文本形式提示 URI**。

#### `prepareRequestBody(rb, um?, options?): Record<string, unknown>`
构建 OpenAI 请求体。设置 temperature、top_p、max_tokens、reasoning_effort（adaptive 模式时跳过；含 `"none"` 档用于禁用思考）、thinking 模式（**按模型 opt-in**：仅在 `um.sendThinkingParam === true` 时发送，支持 `{ type: "enabled" }`、`{ type: "adaptive" }` 和 `{ type: "disabled" }`；Console Go 等严格 JSON 上游会以 `json: unknown field "thinking"` 400 拒绝该字段，因此默认不发送）、stop、tools、tool_choice 以及各种惩罚参数和 extra 参数。非视觉模型且存在图片时自动注入 `ask_image` 工具定义。Extra 参数合并前过滤保留键（`model`, `messages`, `stream`, `temperature`, `top_p`, `max_tokens`, `max_completion_tokens`, `tools`, `tool_choice`, `stop`, `reasoning_effort`, `thinking`, `top_k`, `min_p`, `frequency_penalty`, `presence_penalty`, `repetition_penalty`, `stream_options`, `reasoning` 等），冲突时 `logger.warn()` 记录。

#### `processStreamingResponse(responseBody, progress, token): Promise<void>`
处理 OpenAI SSE 流式响应。逐行解析 `data:` 前缀的 SSE 事件，处理 `[DONE]` 标记，解析 usage 用量信息，委托 `processDelta()`。注册取消回调：`token.onCancellationRequested` 时调用 `reader.cancel()` 立即中断流式读取。在 `finally` 块中 dispose 该回调，防止多次调用 `processStreamingResponse` 时回调累积。

#### `private processDelta(delta, progress): Promise<boolean>`
处理单个 stream delta。按序处理：推理内容 → XML think 块 → 文本内容 → 工具调用。支持 `reasoning_details` 数组（OpenRouter 格式）。

#### `async *createMessage(model, systemPrompt, messages, baseUrl, apiKey, signal?): AsyncGenerator<{ type: "text"; text: string }>`
非流式聊天消息生成器（用于 Git 提交生成）。发送 HTTP 请求后 yield 文本块。注册取消回调：`signal.addEventListener("abort")` 时调用 `reader.cancel()` 立即中断流。

---

### 4.15 `src/anthropic/anthropicTypes.ts`

#### `type AnthropicRole`
`"user" | "assistant"`

#### `interface AnthropicTextBlock`
`{ type: "text", text }` — 文本块。

#### `interface AnthropicImageBlock`
`{ type: "image", source: { type: "base64", media_type, data } }` — 图片块。

#### `interface AnthropicThinkingBlock`
`{ type: "thinking", thinking, signature? }` — 推理块。

#### `interface AnthropicToolUseBlock`
`{ type: "tool_use", id, name, input }` — 工具使用块。

#### `interface AnthropicToolResultBlock`
`{ type: "tool_result", tool_use_id, content, is_error? }` — 工具结果块。`content` 为字符串或 `(AnthropicTextBlock | AnthropicImageBlock)[]` 块数组（支持工具结果内嵌图片）。

#### `type AnthropicContentBlock`
文本 | 图片 | 推理 | 工具使用 | 工具结果的联合类型。

#### `interface AnthropicMessage`
`{ role, content: string | AnthropicContentBlock[] }` — Anthropic 消息。

#### `interface AnthropicRequestBody`
Anthropic 请求体。包含 `model`, `messages`, `max_tokens`, `system`, `stream`, `temperature`, `top_p`, `top_k`, `thinking`, `tools`, `tool_choice` 等字段。

#### `interface AnthropicToolDefinition`
`{ name, description?, input_schema? }` — Anthropic 工具定义。

#### `type AnthropicToolChoice`
`{ type: "auto" } | { type: "any" } | { type: "tool"; name } | { type: "none" }`

#### `interface AnthropicStreamChunk`
流式响应块的完整定义。包含 `type`（8 种事件类型）、`message`、`content_block`、`delta`、`usage`、`error` 等字段。

---

### 4.16 `src/anthropic/anthropicApi.ts`

#### `class AnthropicApi extends CommonApi<AnthropicMessage, AnthropicRequestBody>`

#### `constructor(modelId: string)`
构造函数，传入模型 ID。

#### `async convertMessages(messages, modelConfig): Promise<AnthropicMessage[]>`
将 VS Code 消息转换为 Anthropic 格式（**异步**）。系统消息提取到 `_systemContent`。支持文本、图片、工具使用、工具结果、推理内容。使用 `content` 块数组格式。modelConfig 新增 `vision` 字段，非视觉模型时自动替换图片为文本引用并存储图片数据；**视觉模型时保留工具结果内的图片 `LanguageModelDataPart`，转换为 `image` block（base64 source）与文本合并为 `tool_result` 块数组发送**（如内置 `view_image` 工具返回的图片）；**MCP 工具返回的 resource-link（`application/vnd.code.resource-link`）data part 会被解析并通过 `resolveResourceLinkToImage()` 读取为实际图片，视觉模型直接发送、非视觉模型存入 `_localImages` 供 `ask_image` 代理使用，解析失败时以文本形式提示 URI**。

#### `prepareRequestBody(rb, um?, options?): AnthropicRequestBody`
构建 Anthropic 请求体。设置 max_tokens、system、temperature、top_p、top_k、thinking 模式（支持 `{ type: "enabled" }`、`{ type: "adaptive" }` 和 `{ type: "disabled" }`）、tools（转换为 Anthropic 格式）、tool_choice（auto/any/none）以及 extra 参数。非视觉模型且存在图片时自动注入 `ask_image` 工具定义。Extra 参数合并前过滤保留键（`model`, `messages`, `stream` 等），冲突时 `logger.warn()` 记录。

#### `processStreamingResponse(responseBody, progress, token): Promise<void>`
处理 Anthropic SSE 流式响应。逐行解析 `data:` 前缀的 SSE 事件，委托 `processAnthropicChunk()`。注册取消回调：`token.onCancellationRequested` 时调用 `reader.cancel()` 立即中断流式读取。在 `finally` 块中 dispose 该回调，防止多次调用 `processStreamingResponse` 时回调累积。

#### `private processAnthropicChunk(chunk, progress): Promise<void>`
处理 Anthropic 流式块。支持的事件类型：
- `ping` — 忽略
- `error` — 记录错误
- `message_start` — 消息元数据
- `message_delta` — 停止原因和用量
- `content_block_start` — 块开始（text/thinking/tool_use）
- `content_block_delta` — 增量内容（text_delta/thinking_delta/input_json_delta/signature_delta）
- `content_block_stop` / `message_stop` — 清空缓冲区

#### `async *createMessage(model, systemPrompt, messages, baseUrl, apiKey, signal?): AsyncGenerator<{ type: "text"; text: string }>`
非流式消息生成器（Anthropic 模式，用于 Git 提交生成）。注册取消回调：`signal.addEventListener("abort")` 时调用 `reader.cancel()` 立即中断流。

---

### 4.17 `src/gitCommit/commitMessageGenerator.ts`

#### `let commitGenerationAbortController: AbortController | undefined`
全局中止控制器。

#### `const DEFAULT_PROMPT`
默认提示词模板。包含 `system`（系统提示，强调直接输出 commit 信息、不包含任何前言和解释）、`user`（用户输入模板）、`styleReference`（风格参考模板，含语言匹配指令）。

#### `generateCommitMsg(secrets, scm?): Promise<void>`
入口函数。检测 Git 扩展和仓库，对多仓库场景进行选择，调用 `generateCommitMsgForRepository()`。

#### `orchestrateWorkspaceCommitMsgGeneration(secrets, repos): Promise<void>`
多仓库编排。筛选有变化的仓库，0/1/多仓库分别处理。

#### `filterForReposWithChanges(repos): Promise<any[]>`
筛选出有 Git 变更的仓库。

#### `promptRepoSelection(repos): Promise<any>`
弹出 QuickPick 让用户选择仓库（支持"全部生成"）。

#### `generateCommitMsgForRepository(secrets, repository): Promise<void>`
为单个仓库生成提交消息。显示进度条，支持取消。

#### `ensureApiKey(secrets): Promise<string | undefined>`
确保 API Key 存在。

#### `performCommitMsgGeneration(secrets, gitDiff, inputBox, repoPath?): Promise<void>`
核心生成逻辑。构建 prompt（含自定义提示词、最近提交风格、用户输入、diff 内容），支持 `auto` 语言模式（由模型根据历史 commit 风格自动推断），创建 API 实例，流式输出提交消息到 InputBox。支持通过配置 `opencodego.commitIncludeCommitDiff` 控制风格参考中是否包含历史提交的实际代码变更（默认关闭）。支持通过配置 `opencodego.commitAttachContextFiles`（默认开启）控制是否将仓库根目录的 `AGENTS.md` 和 `README.md` 内容附加到 prompt 中作为额外上下文。先 `await ensureOpencodeApiModelsLoaded` + `ensureModelsDevLoaded`（提供商列表为主源），再以 `getOpencodeModelConfig` 解析模型配置并浅拷贝（`{ ...config }`）修改 `enable_thinking` 和 `max_completion_tokens`，防止对共享的自动发现配置缓存的突变。对 `opencode-go` 服务商模型注入 `x-opencode-session` header（`deriveOpencodeSessionIdFromText`，Zen `-free` 模型不发送）。

#### `abortCommitGeneration(): void`
中止提交消息生成。

#### `extractCommitMessage(str): string`
从生成的文本中提取提交消息（移除代码块标记）。

#### `removeThinkTags(text): string`
移除文本中的 `<think>...</think>` 标签。

---

### 4.18 `src/gitCommit/gitUtils.ts`

#### `interface GitCommit`
`{ hash, shortHash, subject, author, date }` — Git 提交信息。

#### `checkGitRepo(cwd): Promise<boolean>`
检查当前目录是否为 Git 仓库。

#### `checkGitInstalled(): Promise<boolean>`
检查 Git 是否已安装。

#### `checkGitRepoHasCommits(cwd): Promise<boolean>`
检查 Git 仓库是否有提交记录。

#### `searchCommits(query, cwd): Promise<GitCommit[]>`
搜索 Git 提交记录（支持 hash 回退搜索）。

#### `getGitDiff(repoPath): Promise<string | undefined>`
获取 Git Diff。优先 staged diff (`git diff --cached`)，回退 unstaged diff (`git diff`)，使用 `-U1` 减少上下文行数，限制最多 500 行。

#### `interface GetRecentCommitsOptions`
`{ includeDiff?: boolean; maxDiffLinesPerCommit?: number }` — 获取最近提交的选项。

#### `getRecentCommits(repoPath, count, options?): Promise<string>`
获取最近的提交标题作为风格参考。可通过 `options.includeDiff` 启用包含每次提交的实际代码变更（diff），通过 `options.maxDiffLinesPerCommit` 控制每个提交 diff 的最大行数（默认 50）。diff 使用 `-U1` 减少上下文行数，避免两处改动之间夹杂不必要的未变更内容。

#### `limitDiffLines(diff, maxLines): string`
限制 diff 行数，超出时添加截断标记。

---

### 4.19 `src/tokenizer/tokenizerManager.ts`

#### `class TokenCache`
简单 LRU 缓存。

| 属性/方法         | 说明                                     |
| ----------------- | ---------------------------------------- |
| `cache`           | `Map<string, number>` — 缓存存储         |
| `maxSize`         | 最大条目数 (5000)                        |
| `maxSizeBytes`    | 最大字节数 (5MB)                         |
| `currentSize`     | 当前大小                                 |
| `get(key)`        | 获取缓存值，更新最近使用                 |
| `set(key, value)` | 设缓存值，超出限制时驱逐最久未使用的条目 |

#### `class TokenizerManager`

| 静态方法                    | 说明                   |
| --------------------------- | ---------------------- |
| `initialize(extensionPath)` | 设置扩展路径并获取单例 |
| `setExtensionPath(path)`    | 设置扩展路径           |
| `getInstance()`             | 获取单例实例           |

| 实例方法            | 说明                                         |
| ------------------- | -------------------------------------------- |
| `getTokenizer()`    | 获取或创建 tiktoken 分词器实例（o200k_base） |
| `countTokens(text)` | 使用缓存和分词器计算文本 Token 数            |

#### `export const tokenizerManager = TokenizerManager.getInstance()`
导出的单例实例。

---

### 4.20 `src/tokenizer/imageUtils.ts`

#### `getImageDimensions(base64): { width, height }`
从 Base64 图片字符串中获取尺寸。根据 MIME 类型分发到不同解析函数。

#### `getMimeType(base64): string`
通过读取文件头字节判断图片类型（JPEG/GIF/WebP/PNG）。

#### `getPngDimensions(base64): { width, height }`
解析 PNG 图片尺寸（读取 IHDR 块）。

#### `getGifDimensions(base64): { width, height }`
解析 GIF 图片尺寸（读取逻辑屏幕描述符）。

#### `getJpegDimensions(base64): { width, height }`
解析 JPEG 图片尺寸（扫描 SOF0/SOF1/SOF2 标记）。

#### `getWebPDimensions(base64String): { width, height }`
解析 WebP 图片尺寸（支持 VP8/VP8L/VP8X 格式）。

---

---

---

## 5. 编译与构建

### 5.1 编译命令

```bash
# TypeScript 编译
npm run compile
# 等效于: npx tsc -p ./

# ESLint 检查
npm run lint

# 仅类型检查（无输出）
npx tsc --noEmit

# 持续监视模式
npm run watch

# 对照 6 个提供商自有列表验证编译产物的 reasoning 契约
npm run check:providers
# 等效于: npm run compile && node scripts/check-provider-reasoning.mjs

# 手动刷新硬编码目录快照（发布构建自动执行）
node scripts/update-hardcoded-catalog.mjs

# 从 models.dev 提取模型特性报告（如 OpenCode Go GLM 5.1/5.2）
node scripts/extract-model-features.mjs glm-5.1 glm-5.2

# 打包 VSIX
npm run build
# 等效于: npx @vscode/vsce package -o extension.vsix
```

### 5.2 编译配置 (tsconfig.json)

| 选项      | 值                  |
| --------- | ------------------- |
| `module`  | `Node16`            |
| `target`  | `ES2024`            |
| `lib`     | `["ES2024", "dom"]` |
| `strict`  | `true`              |
| `outDir`  | `out`               |
| `rootDir` | `src`               |

### 5.3 依赖

| 依赖                      | 版本     | 用途                           |
| ------------------------- | -------- | ------------------------------ |
| `@microsoft/tiktokenizer` | ^1.0.10  | o200k_base 分词器              |
| `@eslint/js`              | 9.39.4   | ESLint JavaScript 推荐规则     |
| `@types/node`             | ^22      | Node.js 类型定义               |
| `@types/vscode`           | ^1.116.0 | VS Code 类型定义               |
| `eslint`                  | 9.39.4   | 代码检查工具                   |
| `typescript`              | ^5.9.2   | TypeScript 编译器              |
| `typescript-eslint`       | 8.60.1   | TypeScript ESLint 配置与解析器 |

---

## 6. 开发规范

### 6.1 **编译检查铁律**

> **所有代码更改必须通过以下编译检查，确保无错误：**
> ```bash
> npm run compile
> # 或
> npx tsc --noEmit
> ```
> 任何编译错误（包括类型错误）必须在提交前修复。

### 6.2 **AGENTS.md 同步更新铁律**

> **每次代码更改后，必须同步更新 `AGENTS.md`，包括但不限于：**
> - 新增/修改/删除函数、类、接口 → 更新第 4 节（函数定义大全）
> - 新增/删除/重命名文件 → 更新第 3 节（程序文件索引）及第 3.2 节的目录结构和文件说明表
> - 新增/修改/删除模型定义 → 更新第 1.3 节（模型清单）
> - 修改核心逻辑流程 → 更新第 2 节（详细逻辑架构）中的流程图和文字描述
> - 修改编译配置、依赖、构建命令 → 更新第 5 节（编译与构建）
> - 修改开发规范 → 更新第 6 节（开发规范）
> 
> 任何提交中若包含代码变更但未同步更新本文档，视为不合规。

### 6.3 PR 内容规范

> **当用户要求生成 PR (Pull Request) 内容时，必须遵循以下模板风格。**

#### PR Title 格式

使用 Conventional Commit 风格：
```
<type>: <brief description>
```

type 取值：`feat` | `fix` | `refactor` | `docs` | `chore` | `improve` 等。

#### PR Body 模板

```markdown
### Changes

**1. <功能/改动标题>**
- <具体变更点 1>
- <具体变更点 2>
- <...>

**2. <下一个功能/改动标题>**
- <具体变更点>
- <...>

### Files Changed

| File          | Change               |
| ------------- | -------------------- |
| `<file path>` | <一句话说明改了什么> |
| `<file path>` | <一句话说明改了什么> |
```

#### 撰写规范

- Title 首字母小写，用英文撰写
- Body 使用英文，用 **粗体标题** 组织 major change areas
- Changes 部分用项目符号列出每个功能点的具体变更，每点以句号结尾
- Files Changed 表格只列关键文件，说明简洁（不需要行数、路径全称）
- 不包含"如何测试"、"如何回滚"等运维内容，除非用户特别要求
- 语气精炼、直接，聚焦"改了什么"而非"为什么改"
- **从整体上审视**：按功能/模块组织内容，而非按 commit 罗列。将多个 commit 中属于同一功能点的更改合并描述，避免逐条罗列 commit 标题

### 6.4 更新日志内容规范

> **当用户要求生成基于 Git tag 的更新日志（Changelog）时，必须遵循以下格式风格。**

#### 格式模板

```markdown
### <功能/改动类别标题>

- **<具体功能/改动点标题>**：<详细描述，说明改了什么、为什么、影响范围等>
- **<下一个具体功能/改动点标题>**：<详细描述>
- <无标题的简单变更点直接用一句话描述>

### <下一个功能/改动类别标题>

- **<具体功能/改动点标题>**：<详细描述>
- <简单变更点>
```

#### 撰写规范

- 以 `###` 三级标题组织 major change areas，标题用中文，概括该类别下的所有变更
- 每个 change area 下列出具体变更点，用 `-` 项目符号
- 需要强调的变更点使用 `**<标题>**：<描述>` 格式，无需要强调的简单变更直接用一句话
- 描述应说明改了什么、为什么改（如有必要）、对用户的影响，聚焦"改了什么"而非罗列 commit 标题
- 用中文撰写，风格专业、精炼
- 不包含 `Files Changed` 表格或技术实现细节
- **按功能类别而非按 commit 时间组织**：从整体上审视 PR，将多个 commit 中属于同一功能领域的变更合并归类，避免逐条罗列 commit 标题

#### 示例

```markdown
### Git 提交消息生成增强

- **自动语言检测**：`opencodego.commitLanguage` 新增 `auto` 模式（默认）。启用后模型自动从仓库最近 10 条历史提交中推断使用的语言风格，无需手动指定目标语言。
- **历史提交代码变更参考**：新增配置项 `opencodego.commitIncludeCommitDiff`（默认关闭）。开启后模型在生成提交消息时会参考历史提交的实际代码变更，帮助模型更好地学习提交风格。
- **项目背景知识注入**：新增配置项 `opencodego.commitAttachContextFiles`（默认开启）。生成提交消息时自动将 AGENTS.md 和 README.md 内容附加到 prompt 中。

### Diff 生成优化

- **减少上下文行数**：将 diff 上下文从 3 行改为 1 行（`-U1`），避免大量未变更代码混入 prompt 中干扰模型。
```

### 6.5 代码风格

- 使用 TypeScript 严格模式 (`strict: true`)
- 遵循 ES2024 标准
- 使用 ESModule 模块系统 (`import`/`export`)
- 所有新的 API 函数需有 JSDoc 注释
- 导出的函数和类必须显式标注类型
- 使用 `satisfies` 操作符确保类型安全

### 6.6 命名约定

| 类别     | 约定             | 示例                                                |
| -------- | ---------------- | --------------------------------------------------- |
| 类       | PascalCase       | `OpenCodeGoChatModelProvider`                       |
| 接口     | PascalCase       | `BuiltInModelDef`, `OpenCodeGoModelItem`            |
| 类型     | PascalCase       | `OpenAIChatRole`, `ParsedModelId`                   |
| 函数     | camelCase        | `getOpencodeModelConfig`, `countMessageTokens`       |
| 变量     | camelCase        | `requestTimeoutMs`, `apiKey`                        |
| 常量     | UPPER_SNAKE_CASE | `BASE_TOKENS_PER_MESSAGE`, `DEFAULT_CONTEXT_LENGTH` |
| 私有属性 | `_` 前缀         | `_lastRequestTime`, `_toolCallBuffers`              |
| 文件     | camelCase        | `provider.ts`, `commitMessageGenerator.ts`          |

### 6.7 VS Code API 使用约束

- `LanguageModelChatProvider` — 必须实现 `provideLanguageModelChatResponse()` 和 `provideLanguageModelChatInformation()`
- `LanguageModelResponsePart` — 使用 `LanguageModelTextPart`、`LanguageModelThinkingPart`、`LanguageModelToolCallPart`、`LanguageModelDataPart`
- `LanguageModelChatInformation.maxOutputTokens` — 必须填入模型真实输出上限，不能为 0；VS Code 原生 Token/Context Usage 指示器会在 `maxOutputTokens <= 0` 时隐藏
- `SecretStorage` — 用于安全存储 API Key
- `LogOutputChannel` — 用于结构化日志输出
- `Progress<LanguageModelResponsePart>` — 用于流式报告响应块

### 6.8 不依赖 VS Code Proposed API

- 本扩展不使用任何 `enabledApiProposals`，所有使用的 VS Code API 均为稳定版本（VS Code 1.116+）
- `LanguageModelChatProvider`、`LanguageModelDataPart`、`LanguageModelThinkingPart` 等类型均为 VS Code 稳定 API
- `languageModelDataPart.d.ts`、`chatProvider.d.ts`、`languageModelThinkingPart.d.ts` 等类型声明文件仅用于编译期类型补全，不影响运行时行为

### 6.9 错误处理策略

- 网络请求使用 `executeWithRetry()`（默认 3 次重试，指数退避）
- API 认证失败 → 弹出输入框提示用户输入
- 请求超时 → 友好的本地化错误消息
- 流式解析错误 → 记录日志，继续处理（不中断流）
- 所有未捕获错误由 `provider.ts` 的 `catch` 块统一处理

### 6.10 日志规范

所有日志使用 `logger` 单例，标签格式为 `category.subcategory`：
- `request.start/end` — 请求开始/结束
- `request.error/timeout/delay` — 请求错误/超时/延迟
- `extension.activate` — 扩展激活（含版本号）
- `models.loaded` — 模型加载
- `modelsDev.fetch.*` — 目录拉取明细：`fetch.official`/`fetch.mirror`（成功，含 durationMs/bytes）、`fetch.officialFailed`/`fetch.mirrorFailed`/`fetch.timeout`/`fetch.hardcoded`（失败或回退原因）
- `modelsDev.load` — 目录加载汇总（source/durationMs/providers/goModels/zenModels；官方源为 info，镜像/硬编码/失败为 warn）
- `opencodeModels.fetch` / `opencodeModels.fetch.timeout` / `opencodeModels.fetch.failed` — OpenCode 提供商自有 /models 列表拉取（provider/count）
- `clinepass.models.fetch` / `clinepass.models.fetch.timeout` / `clinepass.models.fetch.failed` — Cline 模型列表拉取（authenticated/totalCount/filteredCount）
- `clinepass.models.discovery` / `clinepass.models.empty` / `clinepass.model.not-found` — Cline 模型发现与解析
- `ollamacloud.models.fetch` / `ollamacloud.models.fetch.timeout` / `ollamacloud.models.fetch.failed` — Ollama Cloud /api/tags 拉取（totalCount/filteredCount）
- `ollamacloud.models.discovery` / `ollamacloud.models.empty` / `ollamacloud.model.not-found` — Ollama Cloud 模型发现与解析
- `neuralwatt.models.fetch` / `neuralwatt.models.fetch.timeout` / `neuralwatt.models.fetch.failed` — Neuralwatt 模型列表拉取（含 authenticated/scope/count）
- `neuralwatt.models.discovery` / `neuralwatt.models.empty` / `neuralwatt.model.not-found` — Neuralwatt 模型发现与解析
- `commit.start/end/error` — 提交消息生成
- `openai.stream.*` / `anthropic.stream.*` — 流式处理
- `apiKey.missing` — API Key 缺失

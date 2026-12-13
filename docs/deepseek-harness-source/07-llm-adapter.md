---
title: 模型接入与流式协议
desc: DeepSeek Harness 源码手记第 07 篇：一次模型请求从组装到流式返回要过六道关口，provider 抽象了什么与没抽象什么，七种流式分片怎么折叠，动态工具为何要开 beta 通道，路由重试计量各归谁。
date: 2026-12-16
section: 源码手记
slug: llm-adapter
---

模型接入层最容易写成一串按 provider 分支的 `if`。每家的请求格式、流式事件、错误分类、计费口径、工具声明都不一样，最省事的做法是统统转成 OpenAI 的 JSON。代价是 provider 特有的能力被削平：Anthropic 的 thinking 签名带不过去，DeepSeek 把缓存命中折进 `prompt_tokens` 之后拆不开，会话中途改工具列表这件事干脆没地方放。

它在树里的位置很窄。上游是 agent loop，把会话日志投影成请求信封；下游是工具管线，消费模型吐回来的 `tool-call` 块。`ctx.llm` 夹在中间，只负责把「模型说了什么」和「这次请求要什么」翻成 provider 报文，再把回来的字节翻成中立分片。它不决定调不调工具，也不决定失败后重不重试。

这套设计把两件事拆开：模型能表达什么用中立内容块，模型怎么表达交给适配器。三组矛盾压在这一层——统一词汇与保留私有能力、一次调用与失败重试、发出即定型与流中途可能断。它必须薄，薄到请求发出去之后，上层还能说清发了什么。

全文追一条执行流：从 `LlmRuntime.prepareCall` 进去，路由、投影、连接绑定、序列化、扩展字段、发起 HTTP 六道关口，停在 SSE 分帧；再顺着七种分片回来，看 `BlockAssembler` 怎么把它们折成内容块。七种分片是消费方唯一认的形状；各家的事件名和分片方式不同，不统一的话，agent loop、工具管线和界面都得各写一套按 provider 分支的解析。失败路径也走：非 2xx、带内 `error`、流里 JSON 坏掉、空闲超时，各停在哪个判断点，下一次谁来收拾。

## 一、一次请求从组装到流式返回要过六道关口

六道关口是请求离开进程前的六个判断点，不是六个独立函数。依次是路由与能力解析、投影、连接绑定、序列化、扩展字段、发起 HTTP 与分帧。每一道都能改写内容或拦下请求；判断错时，症状往往出现在后面几层。下面的交互台把六道排成一条线，点一关换出那一关的实现。

<div class="dsh-lab" id="dsh-lab-llm">
<div class="dsh-lab-head"><b>一次模型请求的六道关口</b><span>点节点，左边换成这一步的实现</span></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="route">
<div class="dsh-code-head"><span>1 路由与能力解析</span><em>index.ts:955</em></div>
<pre><code>// packages/llm/llm/src/index.ts:955
async prepareCall(config, signal, configure) {
  const registration = this.registration(config.provider)
  const adapterCall = await registration.adapter.prepareCall(
    config.provider, config.model, signal)
  const modelInfo = this.normalizeModelInfo(
    registration, config.model, adapterCall.model)
  const resolved = this.resolveCallWithInfo(config, modelInfo)
  ...
}</code></pre>
<p class="dsh-code-note">路由先失败，一个网络请求都不会发出去。</p>
</div>
<div class="dsh-code-panel" data-code="project">
<div class="dsh-code-head"><span>2 投影 · 文件、图片与工具变更</span><em>index.ts:1096</em></div>
<pre><code>// packages/llm/llm/src/index.ts:1096
let projectedMessages = resolvedOptions.messages
if (projectedMessages.some(
      m =&gt; contentHasFile(m.content))) {
  projectedMessages = projectFilesToText(
    projectedMessages, ref =&gt; this.fileReadPath(ref))
}
const projectedTools = projectToolUpdates(
  projectedMessages, resolvedOptions.tools,
  modelInfo.toolUpdate, resolvedOptions.toolHistory)</code></pre>
<p class="dsh-code-note">日志里的消息和模型收到的消息从这里开始不是一回事。</p>
</div>
<div class="dsh-code-panel" data-code="prepare">
<div class="dsh-code-head"><span>3 适配器侧准备 · 绑定一次连接</span><em>adapter.ts:50</em></div>
<pre><code>// packages/llm/llm-deepseek/src/adapter.ts:50
override async prepareCall(
  provider, model, signal) {
  const connection = await this.connection(signal)
  this.dependencies.admit?.(connection, model)
  return {
    model: modelInfo(connection, provider, model),
    stream: options =&gt; this.generate(options, connection),
  }
}</code></pre>
<p class="dsh-code-note">配置改不掉在飞请求的端点与凭据。</p>
</div>
<div class="dsh-code-panel" data-code="serialize">
<div class="dsh-code-head"><span>4 序列化 · 协议级合法性检查</span><em>serialize.ts:136</em></div>
<pre><code>// packages/llm/llm-deepseek/src/serialize.ts:136
if (pending.size !== calls.length) {
  throw new LlmError(
    'DeepSeek Messages duplicate tool call id',
    'INVALID_REQUEST')
}
...
if (!pending.delete(result.tool_use_id)) {
  throw new LlmError(
    'DeepSeek Messages tool result has no matching call',
    'INVALID_REQUEST')
}</code></pre>
<p class="dsh-code-note">历史不干净就整次失败，不降级。</p>
</div>
<div class="dsh-code-panel" data-code="beta">
<div class="dsh-code-head"><span>5 beta 通道 · 按需才开</span><em>adapter.ts:145</em></div>
<pre><code>// packages/llm/llm-deepseek/src/adapter.ts:145
const betas = [
  ...fileIds !== undefined &amp;&amp; fileIds.size &gt; 0
    ? [MESSAGES_FILES_BETA] : [],
  ...body.messages.some(m =&gt; m.content.some(
      b =&gt; b.type === 'tool_addition'
        || b.type === 'tool_removal'))
    ? [MESSAGES_TOOL_CHANGES_BETA] : [],
]
// 没有工具变更，这次请求就不带这个 beta</code></pre>
<p class="dsh-code-note">没有工具变更，这次请求就不带这个 beta。</p>
</div>
<div class="dsh-code-panel" data-code="send">
<div class="dsh-code-head"><span>6 发起 HTTP 与分帧</span><em>adapter.ts:151</em></div>
<pre><code>// packages/llm/llm-deepseek/src/adapter.ts:151
const response = await fetch(messagesURL, {
  method: 'POST', signal: live,
  body: extensions.payload, redirect: 'error',
  headers: {
    ...attributionHeaders(),
    'content-type': 'application/json',
    'accept': 'text/event-stream',
    'anthropic-version': '2023-06-01',
    ...betas.length === 0 ? {} :
      { 'anthropic-beta': betas.join(',') },
  },
})
// 非 2xx 走失败事实，2xx 交给 SSE 分帧</code></pre>
<p class="dsh-code-note">重定向一律拒绝，beta 头按需拼。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<svg class="dsh-flow-svg" viewBox="0 0 240 300" role="img" aria-label="一次模型请求的六道关口">
<path class="dsh-route" id="dsh-route-dsh-lab-llm" d="M 22,26 L 22,274"/>
<path class="dsh-route-flow" d="M 22,26 L 22,274"/>
<circle class="dsh-runner" r="4.5"><animateMotion dur="30s" repeatCount="indefinite" rotate="auto"><mpath href="#dsh-route-dsh-lab-llm" xlink:href="#dsh-route-dsh-lab-llm"/></animateMotion></circle>
<g class="dsh-node" data-pick="route" tabindex="0" role="button" aria-label="路由与能力解析"><circle cx="22" cy="26" r="12"/><text class="dsh-num" x="22" y="30">1</text><text class="dsh-node-label" x="42" y="31">路由与能力解析</text></g>
<g class="dsh-node" data-pick="project" tabindex="0" role="button" aria-label="投影"><circle cx="22" cy="72" r="12"/><text class="dsh-num" x="22" y="76">2</text><text class="dsh-node-label" x="42" y="77">投影</text></g>
<g class="dsh-node" data-pick="prepare" tabindex="0" role="button" aria-label="适配器侧准备"><circle cx="22" cy="118" r="12"/><text class="dsh-num" x="22" y="122">3</text><text class="dsh-node-label" x="42" y="123">适配器侧准备</text></g>
<g class="dsh-node" data-pick="serialize" tabindex="0" role="button" aria-label="序列化"><circle cx="22" cy="164" r="12"/><text class="dsh-num" x="22" y="168">4</text><text class="dsh-node-label" x="42" y="169">序列化</text></g>
<g class="dsh-node" data-pick="beta" tabindex="0" role="button" aria-label="beta 通道"><circle cx="22" cy="210" r="12"/><text class="dsh-num" x="22" y="214">5</text><text class="dsh-node-label" x="42" y="215">beta 通道</text></g>
<g class="dsh-node" data-pick="send" tabindex="0" role="button" aria-label="发起 HTTP"><circle cx="22" cy="256" r="12"/><text class="dsh-num" x="22" y="260">6</text><text class="dsh-node-label" x="42" y="261">发起 HTTP</text></g>
</svg>
</div>
</div>
<p class="dsh-lab-note">六道关口都可能在发出请求之前改写内容。点节点换出那一关的实现。</p>
</div>

### 1.1 路由与能力解析：查不到就不发请求

调用方给的是 provider 名和 model 名。`LlmRuntime` 先按名字找注册（`packages/llm/llm/src/index.ts:1015`），找不到就抛 `NO_ADAPTER`，这一步不会产生网络流量。找到之后解析模型元数据：上下文窗口、默认输出上限、推理档位、输入模态、两个更新模式。元数据不合法抛 `INVALID_MODEL_INFO`（`packages/llm/llm/src/index.ts:773`）。请求控制的默认值随后物化与校验（`packages/llm/llm/src/index.ts:907`）：没给 `maxTokens` 就用模型声明的默认值；给了一个模型不支持的推理档位，直接抛 `UNSUPPORTED_REASONING_EFFORT`，不夹取也不认别名。

解析出的配置被 `deepFreeze` 冻结（`packages/llm/llm/src/index.ts:971`），派发前再比一次（`packages/llm/llm/src/index.ts:998`），对不上抛 `INVALID_PREPARED_CALL`。这条复查挡的是「日志里记的配置和真正发出去的配置不是同一份」。

### 1.2 投影：日志里的消息和模型收到的不再是一回事

投影层把会话日志里的消息变成这次请求该带的消息，做三件事。文件不原生发送，每个出现位置换成确定性文本，内容是文件名、字节数、摘要和只读路径（`packages/llm/llm/src/content.ts:188`）。模型输入模态里没有 `image` 时，图片位置换成占位文本（`packages/llm/llm/src/content.ts:281`）。工具变更按线路能力投影（`packages/llm/llm/src/content.ts:366`），这一段最绕，具体规则放到 2.3。

投影完成后请求才成形（`packages/llm/llm/src/index.ts:1096`）。从这里开始，日志和请求是两份东西。排查「模型为什么没看到某样东西」时，第一步要想投影改写了什么，而不是去翻日志原文。

### 1.3 连接绑定：配置改不掉在飞的请求

`LlmRuntime` 把请求交给适配器之前，适配器先做准备。DeepSeek 的 `prepareCall`（`packages/llm/llm-deepseek/src/adapter.ts:50`）取一次连接，拿到凭据、端点、模型目录和超时，并把这份连接绑定到本次调用。配置可以在请求飞行途中被改掉；如果适配器等到发请求那一刻才读配置，解析能力时的配置和发请求时的配置就可能不是同一份。

绑定也有账单：首字节延迟里多了一次 await。连接准备越慢，第一块分片到得越晚。

### 1.4 序列化：历史不干净就整次失败

适配器把中立结构翻成 provider 报文。DeepSeek 走 Anthropic Messages 兼容格式，翻译在 `packages/llm/llm-deepseek/src/serialize.ts:58`。字段改名之外，这一步还做协议级检查：reasoning 块变成 `thinking`，回放元数据里的签名贴回去（`packages/llm/llm-deepseek/src/serialize.ts:32`）；工具结果消息变成 `user` 角色（`packages/llm/llm-deepseek/src/serialize.ts:125`），因为协议里没有 tool 角色；每个 `tool_use` 必须有紧随其后的 `tool_result`，缺一个就抛 `INVALID_REQUEST`（`packages/llm/llm-deepseek/src/serialize.ts:136`）；系统更新的位置从用户输入之前挪到用户回合之后（`packages/llm/llm-deepseek/src/serialize.ts:86`）。历史有一处对不上，整次请求失败。

### 1.5 扩展字段：beta 只在需要时拼上

报文序列化完，插件还能往里加顶层字段。`prepareRequestExtensions`（`packages/llm/llm-deepseek/src/request-extensions.ts:21`）合并扩展并守三条：字段名不能撞基础字段（`packages/llm/llm-deepseek/src/request-extensions.ts:36`）；合并后序列化失败就退回基础请求本身（`packages/llm/llm-deepseek/src/request-extensions.ts:45`）；扩展的「接受」动作只在 HTTP 2xx 之后才提交（`packages/llm/llm-deepseek/src/adapter.ts:177`）。beta 头也在这一关决定，判断逻辑在 2.3。

### 1.6 发起 HTTP：状态码是权威，看门狗只管一块

`fetch` 发出请求（`packages/llm/llm-deepseek/src/adapter.ts:151`），请求头带归属头、协议版本、可能存在的 beta 头、用户 id 和会话 id。响应先看状态码：非 2xx 把响应体解析成失败事实（`packages/llm/llm-deepseek/src/adapter.ts:165`），HTTP 状态是权威，网关不返回 JSON 时尤其重要；2xx 把字节流交给 SSE 分帧（`packages/llm/llm-deepseek/src/sse.ts:13`），JSON 解析失败抛 `MALFORMED_RESPONSE`，带内 `type: 'error'` 事件直接转成失败（`packages/llm/llm-deepseek/src/sse.ts:25`）。

整条链路罩着一个空闲看门狗（`packages/llm/llm-deepseek/src/adapter.ts:73`），默认五分钟内没有任何字节到达就算超时（`packages/llm/llm-deepseek/src/defaults.ts:6`）。看门狗只覆盖「等下一块」的时间，不覆盖整个请求；一个持续吐字但从不空闲的流可以一直挂着。

## 二、凡是 provider 的差异，都留在适配器里

六道关口里真正决定差异在哪一层被消化的，是四个设计点。它们朝同一个方向：中立层不猜 provider 的行为，适配器不替上层做决定。

### 2.1 provider 只抽象一次请求的边界

`LlmAdapter` 是抽象类（`packages/llm/llm/src/index.ts:190`），唯一必须实现的方法是 `stream`（`packages/llm/llm/src/index.ts:284`）。其余都是可选钩子：`providerInfo`、`providerRetryPolicy`、`listModels`、`resolveModel`、`imageRequestPricing`、`imageRequestTarget`、`prepareCall`。一个最小的适配器只做一件事：把 `GenerateOptions` 变成 `AsyncIterable<StreamChunk>`。

请求侧的中立信封是 `GenerateOptions`（`packages/llm/llm/src/types.ts:564`）：provider、model、messages、system、tools、toolHistory、temperature、maxTokens、stop、signal、sessionId、purpose。循环装配它，适配器消费它，差异在最后一刻由适配器消化。内容侧是 `ContentBlockMap`（`packages/llm/llm/src/types.ts:144`）：text、reasoning、image、file、tool-call、tool-addition、tool-removal。它是可合并扩展的，插件可以往 map 里加块类型，消费方在 `switch` 的 default 分支放行未知块。

两个能力模式也是中立词汇。`SystemPromptUpdate`（`packages/llm/llm/src/types.ts:440`）说明模型认不认历史里的系统更新，缺省表示只读第一条系统消息；`ToolUpdate`（`packages/llm/llm/src/types.ts:451`）分 `in-history`、`addition-only` 和缺省三档。这两个字段把「工具集合会变」从适配器的私有实现变成中立层的一条声明：适配器说清线路支持哪种模式，中立层据此决定往请求里放什么。

| 矛盾 | 一头 | 另一头 | 代价落在哪 |
| --- | --- | --- | --- |
| 统一与保真 | 一套中立词汇 | provider 私有能力 | 每加一个特有能力，中立层就要开一个口子 |
| 一次与多次 | 一次调用一次尝试 | 失败后重试 | 重试必须有人负责，且不能被适配器偷偷做掉 |
| 请求与流 | 发出即定型 | 流中途可能断 | 失败有两条通道，形状不一样 |

没被抽象的四样东西，各自留在适配器或中立层的边界上：

| 没抽象的东西 | 留在哪 | 后果 |
| --- | --- | --- |
| HTTP 细节 | 适配器 | URL、请求头、重定向、SSE 分帧都不进中立层 |
| provider 私有回放元数据 | `ReplayEnvelope`（`packages/llm/llm/src/types.ts:474`） | 两半对 harness 不透明，只有切分方式是共享词汇 |
| 错误文案 | 适配器 | 中立层只有 `code`（`packages/llm/llm/src/types.ts:48`） |
| token 计数口径 | 适配器 | `TokenUsage`（`packages/llm/llm/src/types.ts:182`）的计数互不重叠，缓存命中要减出来 |

`ReplayEnvelope` 的 `response` 是响应级私有元数据，`blocks` 是逐块的私有条目。组装丢弃一个块时，同一位置的条目一并丢弃，所以存下来的元数据永远描述存下来的内容。`TokenUsage` 里的 `inputTokens` 只是未缓存输入，缓存输入另算；provider 若把缓存命中折进提示词总数，适配器要把它减出来。消费方按 `code` 路由，不看 provider 的文案。

![抽象边界：中立层、适配器层与 provider 报文](figs/dsh-llm-seams.svg)

代价在这里：中立层每加一个口子，所有适配器都要跟上。`ToolUpdate` 只有三档，每个适配器都要判断自己属于哪一档；判断错了不报错，工具在模型眼里凭空消失。

### 2.2 七种流式事件折叠成一条流

Provider 的流式协议各不相同，harness 把它们折成七种分片（`packages/llm/llm/src/types.ts:496`）：

```ts
export type StreamChunk =
  | { type: 'block-start'; index: number; blockType: ContentBlockType }
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'reasoning-delta'; index: number; text: string }
  | { type: 'tool-call-delta'; index: number; id: ToolCallId; name?: string; argumentsDelta: string }
  | { type: 'block-end'; index: number; block: ContentBlock }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'finish'; reason: FinishReason; replayState?: ReplayEnvelope }
```

七种分片和 Messages 协议的事件一一对得上，翻译在 `packages/llm/llm-deepseek/src/translate.ts:127`：

| Messages 事件 | harness 分片 | 说明 |
| --- | --- | --- |
| `message_start` | 无 | 只用来收首次 usage（`packages/llm/llm-deepseek/src/translate.ts:134`） |
| `content_block_start` | `block-start` | 带上块类型 |
| `delta` + `text_delta` | `text-delta` | 追加到块上 |
| `delta` + `thinking_delta` | `reasoning-delta` | 追加到块上 |
| `delta` + `input_json_delta` | `tool-call-delta` | 原始 JSON 片段 |
| `delta` + `signature_delta` | 无 | 只进回放元数据（`packages/llm/llm-deepseek/src/translate.ts:79`） |
| `content_block_stop` | `block-end` | 携带组装好的整块 |
| `message_delta` | 无 | `stop_reason` 变成结束原因 |
| `message_stop` | `usage` + `finish` | 先 usage 后 finish |

![七种流式词汇与协议事件的对应](figs/dsh-llm-chunks.svg)

这七种分片藏着六条约定，每一条都有代价：

| 约定 | 硬在哪 | 代价 |
| --- | --- | --- |
| `usage` 必须在 `finish` 之前 | 顺序写死，`finish` 之后没有分片 | 适配器不能在流尾再补点什么 |
| 工具参数全程是原始 JSON 字符串 | pi-ai 交回已解析对象，适配器在 `block-end` 重新序列化（`packages/llm/llm-pi-ai/src/stream.ts:318`） | 键顺序被这次序列化固定，回放字节不一定和第一次一致 |
| 失败有两条通道，共用一个失败结构 | 抛异常，或以 `finish` 的 `error` / `aborted` 收尾，`LlmRuntime` 归一成终结分片（`packages/llm/llm/src/index.ts:1183`） | 消费方只需处理一种形状 |
| 一次适配器调用就是一次 provider 尝试 | 适配器禁用 SDK 自带重试（`packages/llm/llm-pi-ai/src/adapter.ts:166` 写死 `maxRetries: 0`） | 重试必须留持久痕迹，库内部重试留不下 |
| 停顿有传输层时限 | 空闲看门狗只覆盖「等下一块」 | 慢慢吐字但从不空闲的流可以一直挂着 |
| 上下文溢出只有一个规范码 | 抛出来的和带内送来的都归到 `CONTEXT_WINDOW_EXCEEDED`（`packages/llm/llm/src/error.ts:144`） | 消费方按码路由，不看文案 |

消费方拿到分片之后不自己拼。`BlockAssembler`（`packages/llm/llm/src/assembler.ts:38`）是唯一的组装实现，把分片折成内容块、用量、结束原因和回放状态。`max-tokens` 结束会丢掉所有工具调用（`packages/llm/llm/src/assembler.ts:137`），被截断的 JSON 参数不能安全执行；同一份「丢不丢」的判断同时作用在内容和回放元数据上（`packages/llm/llm/src/assembler.ts:135`），两者不会对不上。代价是模型在输出上限处被截断时，最后一个动作整个消失，下一轮多半会重新调一遍。

仓库有两个适配器。`llm-deepseek` 直连 `fetch`，发请求、分帧、翻译、分类错误都自己做；`llm-pi-ai` 由库驱动，只做一层事件翻译。分歧集中在四件事：

| 维度 | llm-deepseek | llm-pi-ai |
| --- | --- | --- |
| 错误分类输入 | HTTP 状态码与 `error.type`、`error.code` 直接映射（`packages/llm/llm-deepseek/src/transport.ts:34`） | 错误拍平成一段文本，`classifyPiAiError` 靠正则猜（`packages/llm/llm-pi-ai/src/stream.ts:76`） |
| 错误交付 | HTTP 错误在 `fetch` 返回后抛（`packages/llm/llm-deepseek/src/adapter.ts:175`），流内错误走 SSE `error` 事件（`packages/llm/llm-deepseek/src/sse.ts:25`） | 从不中途抛，一律以 `error` 事件到达，翻译层转成 `finish` 里的错误（`packages/llm/llm-pi-ai/src/stream.ts:333`） |
| 配置快照 | `prepareCall` 绑定连接 | 每次操作前拍一张不可变快照（`packages/llm/llm-pi-ai/src/adapter.ts:316`） |
| 归属头 | 直接铺进请求头（`packages/llm/llm-deepseek/src/adapter.ts:154`） | 走专门的准备函数，最后覆盖（`packages/llm/llm-pi-ai/src/adapter.ts:263`） |

![失败的两条通道与代码归一](figs/dsh-llm-failure.svg)

同一种故障在两条线路上的文案完全不同，写 provider 无关的错误处理只能按 `code` 分支。这一层做不到「一次写好、两处通用」，能通用的只有 `GenerateOptions`、`StreamChunk` 和 `LlmFailure`。

### 2.3 动态工具表有一条 beta 通道

harness 的日志里工具集合会变：新插件装上多一个，某个工具下线少一个，模型下一轮看到的列表和上一轮不同。最直接的做法是每次都发完整声明，代价有两层：每个 schema 都要重发；工具列表在请求前缀里，provider 的 prompt cache 全部失效。另一种做法是把变更写进历史，让模型从上下文里读出来，但这要求 provider 支持插入「工具 X 从这里开始可用」或「工具 Y 到此为止」的记录。

Anthropic Messages 兼容线路默认不认这种块，只认 `tools` 数组。要表达动态变化，必须走一条专门的扩展通道。`dsh` 把它定义成一个 beta 能力（`packages/llm/llm-deepseek/src/messages-api.ts:7`）：

```ts
export const MESSAGES_TOOL_CHANGES_BETA = 'mid-conversation-tool-changes-2026-07-01'
```

报文里对应的块由序列化层产生（`packages/llm/llm-deepseek/src/serialize.ts:96`）：`tool_addition` 与 `tool_removal`，引用写法是 `{ type: 'tool_reference', name: ... }`。块里只有名字，没有 schema。schema 留在最初的声明里，变更块只做引用，历史消息才不会膨胀。

两条硬规则。变更块只能出现在 developer 消息里，出现在别处直接抛 `UNSUPPORTED_CONTENT`（`packages/llm/llm-deepseek/src/serialize.ts:104`）。beta 头按需拼（`packages/llm/llm-deepseek/src/adapter.ts:145`）：

```ts
const betas = [
  ...fileIds !== undefined && fileIds.size > 0 ? [MESSAGES_FILES_BETA] : [],
  ...body.messages.some(message => message.content.some(block =>
    block.type === 'tool_addition' || block.type === 'tool_removal'))
    ? [MESSAGES_TOOL_CHANGES_BETA] : [],
]
```

只有这一次请求里真的出现了工具变更块，才把 `mid-conversation-tool-changes-2026-07-01` 拼进 `anthropic-beta` 头。另一个 beta（`files-api-2025-04-14`，`packages/llm/llm-deepseek/src/messages-api.ts:4`）同理，只有真的解析出了文件 id 才加。

![工具动态增减的三条路径与 beta 通道](figs/dsh-llm-toolbeta.svg)

按需加而不是常开，因为 beta 头是请求级的。provider 看到它就会对整个请求按 beta 语义处理；常开的话每个请求都多一个头，provider 收紧某个 beta 时，用不到工具变更的请求也跟着受影响。代价是判断条件写错了，provider 会静默忽略那些块，工具就是不出现，没有报错。

:::warn
症状是「工具明明装了，模型就是不用」，日志里一切正常，请求头里少了 `anthropic-beta`。验证只有一个办法：把实际发出的请求头打出来看。
:::

中立层还有一条约束。`projectToolUpdates`（`packages/llm/llm/src/content.ts:366`）按线路声明的模式决定发什么：声明 `addition-only` 的线路收不到下线块，因为这类协议没法表达下线；声明 `in-history` 的线路两者都收；声明不出来的线路（`toolUpdate` 缺省）每次都发完整声明，并把 developer 消息从请求里剔掉（`packages/llm/llm/src/content.ts:372`）。pi-ai 那条线路还有一处额外的坑：请求里所有工具都是延迟加载时，pi-ai 会把工具更新悄悄丢掉，适配器的对策是先塞一个占位工具 `DeferredToolPlaceholder`（`packages/llm/llm-pi-ai/src/adapter.ts:75`），判断条件在 `packages/llm/llm-pi-ai/src/adapter.ts:442`。

一个协议特性要同时在三个地方对齐：中立层的能力声明、适配器的报文翻译、provider 侧的 beta 语义。少改一处，症状都是静默的。

### 2.4 路由、重试、计量不归适配器管

这三件事常被混在一起谈，实际分属三个不同的包、三个不同的层。

路由由注册表说了算。`LlmRuntime.registerAdapter`（`packages/llm/llm/src/index.ts:383`）决定谁服务哪个 provider，规则三条。全有或全无：候选路由集先整体校验，一个都不先写（`packages/llm/llm/src/index.ts:419`），任何名字为空或 provider 已经有主，全部候选作废。换路由是一个同步段：释放旧的、写入新的、广播 `llm/adapters-updated`，中间不留空窗（`packages/llm/llm/src/index.ts:450`），观察者看不到「这个 provider 暂时没人服务」。注册句柄带原子替换，已释放的句柄调 replace 抛 `REGISTRATION_DISPOSED`。另有一份目录 `registerConfigurableProviders`（`packages/llm/llm/src/index.ts:477`），登记「配置里写了但可能还没注册」的线路；目录是「可以配」，注册表是「现在能服务」。广播是非否决的，某个监听器抛错不会连带注册失败（`packages/llm/llm/src/index.ts:349`）。

重试策略归 provider，执行归 agent。适配器通过 `providerRetryPolicy` 声明线路策略（`packages/llm/llm/src/index.ts:205`），注册时解析成不可变对象（`packages/llm/llm/src/retry-policy.ts:156`）并跟注册一起存下。默认普通模式：最多五次，退避 500 毫秒起步、上限 10 秒、10% 抖动（`packages/llm/llm/src/retry-policy.ts:15`）；可重试的码固定：空响应、非法工具参数、限流、服务端错误、超时、传输错误（`packages/llm/llm/src/retry-policy.ts:19`）。执行在 agent 层，`dsh-llm-retry` 挂在 `agent/request-error` 事件上（`packages/llm/llm-retry/src/index.ts:241`），先看失败码在不在集合里（`packages/llm/llm-retry/src/index.ts:213`），再看次数有没有超上限（`packages/llm/llm-retry/src/index.ts:221`），然后决定等多久。provider 要求的延迟优先，但太长就放弃——普通模式下 provider 要 60 秒而上限 10 秒，这一路不重试（`packages/llm/llm-retry/src/index.ts:228`）。每次重试先落盘再等待：`llm/retry` 记下失败事实，延迟结束记 `llm/retry-started`（`packages/llm/llm-retry/src/index.ts:185`）。重试是一次新的持久轮次，不是把上一次抹掉。

计量是纯投影。`tokenUsageProjectionDefinition`（`packages/llm/token-meter/src/usage-projection.ts:111`）从会话事件里读 provider 报的用量，累加成未缓存输入、输出、缓存读、缓存写四桶。重试会让同一个 step 报两次，投影靠 `llm/retry-started` 清空上一份再记新的（`packages/llm/token-meter/src/usage-projection.ts:117`），重试后的用量顶掉重试前的，不重复累加。本地估算（`packages/llm/token-meter/src/estimate.ts:13`）用四个字符一个 token 加每块结构开销，只在 provider 报 usage 之前给个量级。`pressureTokens` 是提示词侧占用，输入加缓存流量，不含输出（`packages/llm/token-meter/src/usage-projection.ts:78`），是第 14 篇的地基。

请求扩展是给插件的一条窄缝。插件可以往官方请求里加顶层字段和 `x-deepseek-harness-` 请求头（`packages/llm/deepseek-llm-api-extensions/src/index.ts:83`）。约束三条：字段名不能撞基础字段；请求头名必须是小写连字符的 `x-deepseek-harness-` 前缀（`packages/llm/deepseek-llm-api-extensions/src/index.ts:39`）；不能占用适配器保留的三个头（`packages/llm/deepseek-llm-api-extensions/src/index.ts:40`）。某个字段的提供方抛错时，这个字段在这次请求里被整个省略掉，只记一次警告（`packages/llm/deepseek-llm-api-extensions/src/index.ts:139`），请求照发。代价是字段的缺失是静默的。

![路由、重试与计量的归属](figs/dsh-llm-owners.svg)

## 三、薄层不出错，但它有账单

接入层有几处拿不到保证就停住的选择，也有几处看起来像降级其实不是。它们在设计上都是同一个取向：不替 provider 猜，也不替上层猜。

名字对不上注册表时，异常在发请求之前就抛出来，调用方不会拿到一个空的流。返回 `undefined` 会让调用方写成 `ctx.llm?.stream()`，然后在别处炸掉；抛错则把「provider 名写错了」直接摆到栈顶。

模型元数据读不出来时，校验失败抛 `INVALID_MODEL_INFO`（`packages/llm/llm/src/index.ts:773`）。调用方给了一个这个模型不支持的推理档位，直接抛 `UNSUPPORTED_REASONING_EFFORT`（`packages/llm/llm/src/index.ts:907`），既不夹取也不认别名。夹取会让模型拿到一个它并不支持的档位，而这种错误要等到输出质量下降才看得出来。

请求定型之后就不再改。配置被冻结（`packages/llm/llm/src/index.ts:971`），发送前再核一遍指纹，对不上抛 `INVALID_PREPARED_CALL`（`packages/llm/llm/src/index.ts:998`），拦的是「记下来的和发出去的用了两份配置」。循环装配的请求另有一个标记（`packages/llm/llm/src/call-config.ts:83`），接入层据此分出「循环装配的请求」与「手工拼的一次性请求」：前者不可改，后者由调用方负责改到流结束。这条区分是第 14 篇与第 17 篇的地基。

其余几处属于同一取向。序列化要求每一对工具调用和结果都能对上号，对不上就整次失败（`packages/llm/llm-deepseek/src/serialize.ts:136`），不替模型猜哪一半是多余的。变更块落到别的消息类型，序列化这一步抛 `UNSUPPORTED_CONTENT`（`packages/llm/llm-deepseek/src/serialize.ts:104`）。流里的字节解析不了抛 `MALFORMED_RESPONSE`，带内的 `error` 事件直接转成失败（`packages/llm/llm-deepseek/src/sse.ts:25`）。上下文溢出只有一个码，抛出来的和带内送来的都归到 `CONTEXT_WINDOW_EXCEEDED`（`packages/llm/llm/src/error.ts:144`）。

两处容易被当成「不降级」其实不是。输出在上限处被截断时，工具调用不会进入下一轮（`packages/llm/llm/src/assembler.ts:137`）；这不是降级，是拒绝执行参数不完整的调用。适配器禁掉库自带重试（`packages/llm/llm-pi-ai/src/adapter.ts:166`），重试交给 agent 层，因为重试要留持久痕迹，库内部的重试留不下。请求扩展是唯一允许降级的地方：字段提供方一抛错，那个字段这次不带，只留警告（`packages/llm/deepseek-llm-api-extensions/src/index.ts:139`）；省掉的是可选字段，不是请求本身。

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 中立层每加一个口子，所有适配器都要跟上 | 新模式只有一个适配器实现了 | 第一次加 provider 特有能力 |
| 七种流式词汇是封闭的 | 加一种分片要改所有 `switch` | 第一次想扩展流协议 |
| 投影层看不见 | 线上看到的消息和模型收到的不一样 | 第一次怀疑「模型没看到图片」 |
| beta 通道按需开 | 工具装了却不被调用，日志一切正常 | 第一次动态增删工具 |
| 库重试被禁用 | provider 抖动直接冒到 agent 层 | 第一次遇到 429 |
| 重试延迟落在 agent 层 | provider 看到连续好几次一样的请求 | 第一次查 provider 侧的请求日志 |
| 计量只信 provider | provider 不报 usage 就没数字 | 第一次看 token 面板 |
| 快照即冻结 | 改配置不影响在飞请求 | 第一次以为改配置能改在飞请求 |
| 失败形状两样 | 同一种故障文案完全不同 | 第一次写 provider 无关的错误处理 |

中立层每开一个口子，适配器就多一份判断债。投影层是排查盲区：文件永远变成文本，图片按模态降级，工具变更按能力裁剪，而日志里记的是投影之前的内容。想知道模型到底看见了什么，得看请求，不是看日志。

beta 通道的失败也是静默的。判断条件写错了，provider 收到一个它不认识的块，忽略掉，工具不出现。唯一可靠的验证是把请求头打出来。重试不在接入层：接入层只知道这一次尝试花了多久，整个会话的代价要到 agent 层和计量层才拼得出来，provider 那边会看到一次会话里连着好几次一样的请求。

快照让配置改动晚一拍生效。改完配置，正在飞的请求还按老配置跑完，下一个请求才用新的。这是对的，但对「我改了配置为什么没生效」这种问题，需要先确认那个请求是不是在改之前发出去的。

薄层里不能藏决策。一旦某个适配器开始自己做重试、自己降级、自己补字段，上层就再也说不清一次请求实际发了什么。保持薄层是有代价的——所有麻烦的策略都得放到别处去。

## 四、先用假适配器验收，再核对请求头

这一层的问题大多不报错，验证手段要选「能看见的东西」。

第一件，最小接口只留一个必选方法。适配器只实现 `stream`，输入 `GenerateOptions`，输出 `AsyncIterable<StreamChunk>`；其余能力用可选钩子声明。抄的时候要改的入口是适配器基类与注册表：新增 provider 只写翻译，不改上层。

第二件，把线路支持什么写成中立声明。`ToolUpdate` 与 `SystemPromptUpdate` 不是适配器的私有开关，而是中立层能读到的字段。抄的时候要改的是能力声明与投影函数；声明错了，工具会凭空消失或者重复出现。

第三件，把重试、降级、计量挡在适配器外面。适配器只负责一次尝试；重试留痕、降级取舍、用量投影都在别的层。抄的时候要改的是调用方与事件接线，别让适配器偷偷补字段或重发请求。

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 路由缺失不发网络请求 | 把 provider 名写错 | 抛 `NO_ADAPTER`，没有任何 HTTP 发出 |
| 适配器抛异常不冒到调用方 | 注册一个只会抛的假适配器 | 流里出现 `finish` 的 `error` 分片，调用方拿到流不是异常 |
| 适配器自带重试被禁用 | 让 provider 返回 429 两次 | 只有一次请求发出，失败冒到 agent 层 |
| 空响应是错误不是空消息 | 让 provider 只发 `message_stop` | 抛 `EMPTY_RESPONSE`，不是一条空 assistant 消息 |
| 非法工具参数被拦住 | 让模型吐 `[]` 而不是对象 | 抛 `INVALID_TOOL_ARGUMENTS`，错误里带收到的原文 |
| 上下文溢出只有一个码 | 请求超过模型窗口 | `CONTEXT_WINDOW_EXCEEDED`，抛和带内两条路一样 |
| beta 通道按需开 | 造一条含 `tool_addition` 的历史 | 请求头带 `anthropic-beta: mid-conversation-tool-changes-2026-07-01` |
| beta 缺失是静默的 | 把上一条的 beta 摘掉 | 请求成功，工具不出现，日志无异常 |

接手这一层时先写一个假适配器。它只实现 `stream`，往里塞五个分片：一个 `block-start`、两个 `text-delta`、一个 `block-end`、一个 `finish`。然后用 `BlockAssembler` 收下，断言两件事：`blocks()` 里是一个文本块，`finish` 是 `stop`。它一次验证三件事：分片协议长什么样、组装器怎么折叠、以及「适配器只需要实现一个方法」是不是真的。不需要网络，也不需要 provider 凭据。

其次是把请求头打出来。beta 通道、归属头、会话 id、压缩标记这四样只在请求头里，日志里一个字都没有。要排查「模型为什么没用这个工具」，唯一可靠的办法是看这一行。投影层同理：要知道模型实际收到什么，看请求，不看日志。

## 五、结语：把差异锁在边界里

这一层收束成一条规则：中立层管「模型说了什么」和「这次请求要什么」，适配器管「怎么问」和「怎么听」。provider 的报文、错误文案、计数口径、beta 语义全部留在适配器里；凡是会影响模型行为的东西，在中立层里有名字。

设计哲学落在拒绝猜测上。路由查不到就抛，元数据不对就抛，历史不配对就整次失败，beta 判断错宁可不加也不常开。代价是这一层把复杂度和可观测性都推给了上层：静默失败不报错，重试与计量不在这里，投影改写了什么只能看请求。薄层让一次请求更容易解释，也让排查必须往后走几层。

如果你的项目也在做 provider 抽象，有一个问题值得先回答：你的抽象里最容易被漏掉的是哪一层——是能力声明（`ToolUpdate` 这种「线路支持什么」的字段），是投影（日志与请求之间的改写），还是请求头（beta、归属、会话 id）？三者都不报错，漏掉哪一个，症状都会在别处出现。

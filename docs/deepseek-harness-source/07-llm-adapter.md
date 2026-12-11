---
title: 模型接入与流式协议
desc: DeepSeek Harness 源码手记第 07 篇：请求从组装到流式回来要过几道关口：provider 抽象了什么与没抽象什么，七种流式词汇对应协议哪一段，工具增减为何要开 beta 通道，路由重试计量各归谁管。
date: 2026-12-16
section: 源码手记
slug: llm-adapter
---

> **接哪条线**：第 06 篇把第一辑六篇合成一次请求的完整链路，架构、流程、时序三个视图都画过。那条链路里有一块始终是黑盒——模型接入层。这一篇来打开这块黑盒：第一辑讲的是「运行时有哪些对象」，第二辑从「一次请求怎么走」开始，这一篇走的是最前面那一段，从组装到发出去，再从流式回应收到组装好的内容。
>
> **读完能回答**：provider 抽象到底抽象了什么、没抽象什么，为什么「统一成 OpenAI 格式」会把 provider 特有的能力削平；一次请求从 `GenerateOptions` 到 HTTP 报文要过哪六道关口，每道关口会改写请求的哪一处；provider 各不相同的流式事件怎么被统一成七种分片，失败又是从哪几个口子冒出来的。
>
> **下一篇**：第 08 篇讲沙箱与执行边界。请求送出去之后，模型让工具做的事在哪儿执行、能碰哪些文件。这一篇管「怎么把请求送出去」，下一篇管「送出去之后执行侧的安全边界」。

## 一、这一层解决什么问题：provider 抽象难在哪

模型接入是所有 agent 框架里最容易写成一坨 `if` 的地方。原因很直白：每家 provider 的请求格式不同、流式事件不同、错误分类不同、计费口径不同、工具声明方式也不同。

常见的省事做法是「统一成 OpenAI 格式」。代价是 provider 特有的能力被削平：Anthropic 的 thinking 签名带不过去，DeepSeek 把缓存命中折进 `prompt_tokens` 之后没法拆开，某些 provider 在会话中途改工具列表这件事根本表达不了。

`dsh` 的解法是把两件事分开：**模型能表达什么**用一套 provider 中立的内容块表达，**模型怎么表达**交给适配器翻译。这一层要同时扛住三组矛盾。

| 矛盾 | 一头 | 另一头 | 代价落在哪 |
| --- | --- | --- | --- |
| 统一与保真 | 一套中立词汇 | provider 私有能力 | 每加一个 provider 特有能力，中立层就要开一个口子 |
| 一次与多次 | 一次调用一次尝试 | 失败后重试 | 重试必须有人负责，且不能被适配器偷偷做掉 |
| 请求与流 | 发出即定型 | 流中途可能断 | 失败有两条通道，形状不一样 |

这一层的难处还有一层：**它必须是薄的那一层**。适配器一旦开始做决策（重试、降级、补字段），上层就再也管不住一次请求到底发了什么。

## 二、词汇：接入层的八个说法

接入层要用的词列在下面；完整写法在[术语表](/categories/deepseek-harness/glossary/)里。

| 词 | 一句话 |
| --- | --- |
| 适配器 | 把中立请求翻译成某家 provider 报文的那一层；它唯一必须实现的方法是 `stream` |
| 中立结构 | 模型能表达什么、这次请求要什么；provider 私有的东西一律不进这里 |
| 投影 | 把日志里的消息变成这次请求该带的消息；文件换文本、图片按模态降级都发生在这一步 |
| 分片 | 流式过程中的一次事件，一共七种；`usage` 必须排在 `finish` 前面 |
| 规范码 | provider 无关的错误分类；消费方按它路由，不看文案 |
| 能力声明 | 适配器说清这条线路支持什么，比如工具能不能在会话中途下线 |
| 降级 | 缺少某个可选能力时换一条更弱的路继续；接入层只在非必需的地方允许它 |
| 计量 | 从 provider 报上来的用量做投影；本地估算只是兜底 |

这八个词里，`投影`、`能力声明` 与 `降级` 会在后面的篇章里反复出现。

## 三、它怎么工作：一次请求从组装到流式回来

### 3.1 抽象了什么，没抽象什么

先看抽象的正面。`LlmAdapter` 是一个抽象类（`packages/llm/llm/src/index.ts:190`），**唯一必须实现的方法是 `stream`**（`packages/llm/llm/src/index.ts:284`）。其余全是可选钩子：`providerInfo`、`providerRetryPolicy`、`listModels`、`resolveModel`、`imageRequestPricing`、`imageRequestTarget`、`prepareCall`。

一个最小的适配器只需要把 `GenerateOptions` 变成一个 `AsyncIterable<StreamChunk>`。别的什么都不用管。

请求侧的中立结构是 `GenerateOptions`（`packages/llm/llm/src/types.ts:564`）：provider、model、messages、system、tools、toolHistory、temperature、maxTokens、stop、signal、sessionId、purpose。**它是「一次模型请求的完整信封」**，循环装配它，适配器消费它，中间的差异全部由适配器在最后一刻消化。

内容侧的中立结构是 `ContentBlockMap`（`packages/llm/llm/src/types.ts:144`）：text、reasoning、image、file、tool-call、tool-addition、tool-removal。它是**可合并扩展的**——插件可以往 map 里加新块类型，消费方在 `switch` 的 default 分支放行未知块。

再往上一层，两个「能力模式」也是中立词汇：

- `SystemPromptUpdate`（`packages/llm/llm/src/types.ts:440`）：模型是否接受历史里的系统更新，缺省表示只读第一条系统消息。
- `ToolUpdate`（`packages/llm/llm/src/types.ts:451`）：`in-history` 表示既认新增也认下线，`addition-only` 表示只认新增，缺省表示每次请求都带完整工具声明。

这两个字段是这一层设计里最值钱的部分。它们让「工具集合会变」这件事从适配器的私有实现，变成了**中立层的一条声明**：适配器说清自己这条线路支持哪种模式，中立层据此决定往请求里放什么。

![抽象边界：中立层、适配器层与 provider 报文](figs/dsh-llm-seams.svg)

#### 没被抽象的四样东西

第一，**HTTP 细节**。URL、请求头、重定向策略、SSE 分帧，全在适配器里。中立层只知道「这是一次流式调用」。

第二，**provider 的私有回放元数据**。`ReplayEnvelope`（`packages/llm/llm/src/types.ts:474`）分成两半：`response` 是响应级私有元数据，`blocks` 是逐块的私有条目。两半对 harness 都不透明，**只有「切分方式」是共享词汇**——组装丢弃一个块时，同一位置的条目一并丢弃，所以存下来的元数据永远描述存下来的内容。

第三，**错误文案**。中立层只有 `code`（`packages/llm/llm/src/types.ts:48`）：`AUTH`、`RATE_LIMIT`、`CONTEXT_WINDOW_EXCEEDED`、`EMPTY_RESPONSE` 这些是规范码，其余是 provider 自己挑的字符串。消费方按 `code` 路由。

第四，**token 计数口径**。`TokenUsage`（`packages/llm/llm/src/types.ts:182`）里的计数**互不重叠**：`inputTokens` 只是未缓存输入，缓存输入另算。provider 若把缓存命中折进提示词总数，适配器要把它减出来。

:::key
抽象的边界可以压成一句：**中立层管「模型说了什么」和「这次请求要什么」，适配器管「怎么问」和「怎么听」。** 凡是 provider 独有的细节，都留在适配器里；凡是要影响模型行为的东西，都在中立层里有名字。
:::

代价也有：**中立层每加一个口子，就多一份所有适配器都要实现的东西**。`ToolUpdate` 是个好例子——它只有两个值，但每个适配器都得判断自己的线路属于哪一种，判断错了不会报错，只会让工具在模型眼里凭空消失。

### 3.2 请求侧的六道关口

一次请求从 `GenerateOptions` 到 provider 收到 HTTP 报文，中间有六道关口。每一道都可能改写请求内容。

#### 关口一：路由与能力解析

调用方给的是 provider 名和 model 名。`LlmRuntime` 先按名字找到注册（`packages/llm/llm/src/index.ts:1015`），找不到就抛 `NO_ADAPTER`——**这一步不发任何网络请求**。

找到之后解析这个模型的元数据：上下文窗口、默认输出上限、支持的推理档位、输入模态、两个更新模式。解析结果还要校验一遍（`packages/llm/llm/src/index.ts:773`），非法元数据抛 `INVALID_MODEL_INFO`。接着是请求控制的默认值物化与校验（`packages/llm/llm/src/index.ts:907`）：调用方没给 `maxTokens` 就用模型声明的默认值；给了一个这个模型不支持的推理档位，直接抛 `UNSUPPORTED_REASONING_EFFORT`，**不做夹取也不做别名**。

这一关口还有一条容易被忽略的规则：解析出的配置被 `deepFreeze` 冻结（`packages/llm/llm/src/index.ts:971`），派发前再比一次（`packages/llm/llm/src/index.ts:998`），不一致就抛 `INVALID_PREPARED_CALL`。**这是防止「日志记的是一份配置，发出去的是另一份」。**

代价：能力解析是一次额外的异步调用，模型目录来自适配器，目录一慢每一步都慢。

#### 关口二：投影

投影层把「日志里的消息」变成「这次请求该带的消息」，三件事：

**文件永远不原生发送。** 每个文件出现位置都被换成一段确定性文本（`packages/llm/llm/src/content.ts:188`），内容是文件名、字节数、摘要和只读路径。provider 看到的永远是文本，结构化引用留在日志里。

**文本模型看不到图片。** 如果这个模型声明的输入模态里没有 `image`，图片出现位置被换成占位文本（`packages/llm/llm/src/content.ts:281`）。

**工具变更按线路能力投影。** 这一步在 `packages/llm/llm/src/content.ts:366`，是整层里最绕的一段。

投影完成后请求才真正成形（`packages/llm/llm/src/index.ts:1096`）。此时**日志里的东西和模型收到的东西已经不是一回事了**——这是设计上的选择，代价是排查时必须先想清楚「这一步会改写什么」。

#### 关口三：适配器侧的连接准备

`LlmRuntime` 把请求交给适配器之前，还要过一道适配器自己的准备。DeepSeek 适配器的 `prepareCall`（`packages/llm/llm-deepseek/src/adapter.ts:50`）取一次连接（凭据、端点、模型目录、超时），并把它**绑定到这一次调用**。绑定是为了防住一件事：配置可以在请求飞行途中改掉，如果适配器到发请求那一刻才读配置，「解析能力时的配置」和「发请求时的配置」就可能不是同一份。

代价：连接准备是一次 await，请求的首字节延迟被它挡住。

#### 关口四：序列化

适配器把中立结构翻译成 provider 报文。DeepSeek 这条线路是 Anthropic Messages 兼容格式，翻译在 `packages/llm/llm-deepseek/src/serialize.ts:58`。

这一步不只做字段改名，还做**协议级的合法性检查**：

- 助手消息里的 reasoning 块被翻译成 `thinking`，并把回放元数据里的签名贴回去（`packages/llm/llm-deepseek/src/serialize.ts:32`）。
- 工具结果消息被翻译成 `user` 角色（`packages/llm/llm-deepseek/src/serialize.ts:125`）——协议里没有 tool 角色。
- 工具调用与工具结果必须配对：每个 `tool_use` 都要有紧随其后的 `tool_result`，否则抛 `INVALID_REQUEST`（`packages/llm/llm-deepseek/src/serialize.ts:136`）。
- 系统更新的位置被调整：harness 里它在用户输入之前，Messages 要求它跟在用户回合之后（`packages/llm/llm-deepseek/src/serialize.ts:86`）。

代价：**历史不干净时整个请求失败**，而不是降级。工具结果缺失、调用 id 重复，一个都不放过。

#### 关口五：扩展字段与 beta 通道

报文序列化完之后，插件还能往里加字段。`prepareRequestExtensions`（`packages/llm/llm-deepseek/src/request-extensions.ts:21`）负责合并，并守住三条：扩展字段名不能撞基础字段（`packages/llm/llm-deepseek/src/request-extensions.ts:36`）；合并后序列化失败就回退成基础请求本身（`packages/llm/llm-deepseek/src/request-extensions.ts:45`）；扩展的「接受」动作**只在 HTTP 2xx 之后才提交**（`packages/llm/llm-deepseek/src/adapter.ts:177`）。

beta 通道也在这一关口决定，见第四章。

#### 关口六：发起 HTTP 与分帧

`fetch` 发出请求（`packages/llm/llm-deepseek/src/adapter.ts:151`），请求头里有归属头、协议版本头、可能存在的 beta 头、用户 id、会话 id。

响应回来先看状态码。非 2xx 就把响应体解析成失败事实（`packages/llm/llm-deepseek/src/adapter.ts:165`），其中 HTTP 状态是权威的——网关不返回 JSON 时尤其重要。2xx 就把字节流交给 SSE 分帧器（`packages/llm/llm-deepseek/src/sse.ts:13`）：JSON 解析失败抛 `MALFORMED_RESPONSE`，遇到 `type: 'error'` 的带内事件直接转成失败（`packages/llm/llm-deepseek/src/sse.ts:25`）。

整条链路被一个空闲看门狗罩着（`packages/llm/llm-deepseek/src/adapter.ts:73`）：默认五分钟内没有任何字节到达就算超时（`packages/llm/llm-deepseek/src/defaults.ts:6`）。**看门狗只覆盖「等下一块」的时间，不是整条请求的总时长。**

下面这个交互台把六道关口排成一条线。**点一关，左边换成那一关的实现。**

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

### 3.3 动态增减工具要开一条 beta 通道

这一节单拎出来，因为它是这一层最具体的一个设计决定。

问题从工具集合会变说起。harness 的日志里，工具集合是会变的：新插件装上，工具多一个；某个工具下线，工具少一个。模型下一轮看到的工具列表因此和上一轮不同。

最直接的做法是每次都发完整的工具声明列表。这样做有两个后果：一是浪费——每个工具的 schema 都要重发；二是**provider 的 prompt cache 全部失效**，因为工具列表在请求前缀里。

第二种做法是把工具变更写进历史，让模型从上下文里读出来。这需要 provider 侧支持：在历史消息里插一条「工具 X 从这里开始可用」或者「工具 Y 到此为止」的记录。

Anthropic Messages 兼容线路默认不支持这种块。它认的只有 `tools` 数组。**要表达这种动态变化，必须走一条专门的扩展通道。**

`dsh` 的做法是把它定义成一个 beta 能力（`packages/llm/llm-deepseek/src/messages-api.ts:7`）：

```ts
export const MESSAGES_TOOL_CHANGES_BETA = 'mid-conversation-tool-changes-2026-07-01'
```

报文里对应的块由序列化层产生（`packages/llm/llm-deepseek/src/serialize.ts:96`）：`tool_addition` 与 `tool_removal` 两个块类型，引用写法是 `{ type: 'tool_reference', name: ... }`。

注意块里**只有名字，没有 schema**。schema 留在最初的声明里，变更块只做引用。这样历史消息本身才不会膨胀。

还有两条硬规则。第一，变更块只能出现在 developer 消息里，出现在别处直接抛 `UNSUPPORTED_CONTENT`（`packages/llm/llm-deepseek/src/serialize.ts:104`）。第二，beta 头是**按需拼**的（`packages/llm/llm-deepseek/src/adapter.ts:145`）：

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

**为什么按需加而不是常开。** beta 头是请求级的，provider 看到它就会对整个请求按 beta 语义处理。常开的话，每个请求都多一个头，而且一旦 provider 收紧某个 beta 的行为，所有请求跟着受影响——包括那些根本用不到工具变更的请求。按需加的代价是：判断条件写错了，provider 会**静默忽略**那些块，工具就是不出现，没有任何报错。

:::warn
这条静默失败是最难查的一类。症状是「工具明明装了，模型就是不用」，日志里一切正常，请求头里少了 `anthropic-beta`。验证的办法只有一个：**把实际发出的请求头打出来看**。
:::

中立层还有一条约束。`projectToolUpdates`（`packages/llm/llm/src/content.ts:366`）按线路声明的模式决定发什么：声明 `addition-only` 的线路**收不到**下线块，因为这类协议没法表达下线；声明 `in-history` 的线路两者都收。声明不出来的线路（`toolUpdate` 缺省）走另一条路：每次都发完整声明，并把 developer 消息从请求里剔掉（`packages/llm/llm/src/content.ts:372`）。

pi-ai 那条线路还有一处额外的坑。它走的也是 Anthropic 协议，但当请求里所有工具都是延迟加载的时候，pi-ai 会把工具更新悄悄丢掉。适配器的对策是先塞一个占位工具 `DeferredToolPlaceholder`（`packages/llm/llm-pi-ai/src/adapter.ts:75`），判断条件在 `packages/llm/llm-pi-ai/src/adapter.ts:442`。

代价：**一个协议特性要同时在三个地方对齐**——中立层的能力声明、适配器的报文翻译、provider 侧的 beta 语义。少改一处，症状都是静默的。

### 3.4 七种流式词汇怎么统一

provider 的流式协议各不相同。harness 把它们统一成七种分片（`packages/llm/llm/src/types.ts:496`）：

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

七种分片对应 Messages 协议的那几段，一一对得上。翻译在 `packages/llm/llm-deepseek/src/translate.ts:127`：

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

这七种里藏着六条约定，每一条都有代价：

**第一，`usage` 必须在 `finish` 之前，`finish` 之后没有任何分片。** 顺序是硬的。代价是适配器不能在流尾再补点什么。

**第二，工具参数全程是原始 JSON 字符串。** pi-ai 交回来的是**已解析的对象**，所以适配器在 `block-end` 处重新序列化（`packages/llm/llm-pi-ai/src/stream.ts:318`）。代价是键顺序被这次序列化固定下来，回放时的字节和第一次不一定完全一致。

**第三，失败有两条通道，共用一个失败结构。** 适配器可以抛异常，也可以以 `finish` 里的 `error` / `aborted` 收尾。`LlmRuntime` 把抛出来的异常归一成一个终结分片（`packages/llm/llm/src/index.ts:1183`），消费方只需要处理一种形状。

**第四，一次适配器调用就是一次 provider 尝试。** 适配器禁用 SDK 自带的重试（`packages/llm/llm-pi-ai/src/adapter.ts:166` 写死 `maxRetries: 0`）。理由是重试要留下持久痕迹，而库内部的重试留不下。

**第五，停顿有传输层的时限。** 空闲看门狗只覆盖「等下一块」的时间，不覆盖整个请求。代价是一个慢慢吐字但从不空闲的流可以一直挂着。

**第六，上下文溢出只有一个规范码。** 无论失败是抛出来的还是带内送来的，都归一到 `CONTEXT_WINDOW_EXCEEDED`（`packages/llm/llm/src/error.ts:144`）。消费方按码路由，不看 provider 的文案。

消费方拿到分片之后不自己拼。`BlockAssembler`（`packages/llm/llm/src/assembler.ts:38`）是唯一的组装实现，把分片折叠成内容块、用量、结束原因和回放状态。

组装里有一条规则值得单独说：**`max-tokens` 结束会丢掉所有工具调用**（`packages/llm/llm/src/assembler.ts:137`）。被截断的 JSON 参数不能安全执行。与其执行一个半截的工具调用，不如不给模型看。同一份「丢不丢」的判断同时作用在内容和回放元数据上（`packages/llm/llm/src/assembler.ts:135`），所以两者永远不会对不上。

代价：模型在输出上限处被截断时，它的最后一个动作会整个消失，模型只能看到自己的文本被截断，没看到自己「本来要调的那个工具」。下一轮它多半会重新调一遍。

### 3.5 两种适配器，两种失败形状

仓库里有两个适配器实现，把同一套中立结构接到两个 provider 家族上。`llm-deepseek` 直连 `fetch`：自己发请求、自己分帧、自己翻译、自己分类错误。`llm-pi-ai` 库驱动：把请求交给 pi-ai 的 provider 实现，自己只做一层事件翻译。

分歧集中在四件事上。

**错误分类的输入不同。** DeepSeek 那条线路有 HTTP 状态码和 `error.type`、`error.code`，可以直接映射成规范码（`packages/llm/llm-deepseek/src/transport.ts:34`）。pi-ai 把错误拍平成一段文本，`classifyPiAiError` 只能靠正则去猜（`packages/llm/llm-pi-ai/src/stream.ts:76`）——它要能从「stream ended without a terminal event」里认出传输截断，从「Throttling error:」里认出限流。

代价：**同一种故障在两条线路上的文案完全不同**，写 provider 无关的错误处理只能按 `code` 分支。

**错误交付的风格不同。** DeepSeek 的 HTTP 错误在 `fetch` 返回后抛出（`packages/llm/llm-deepseek/src/adapter.ts:175`），流内的错误靠 SSE 的 `error` 事件转成失败（`packages/llm/llm-deepseek/src/sse.ts:25`）。pi-ai 从不中途抛，一律以 `error` 事件到达，翻译层把它转成 `finish` 里的错误（`packages/llm/llm-pi-ai/src/stream.ts:333`）。

**配置的快照语义不同。** pi-ai 的 provider 集合是惰性求值的：它在你第一次消费流的时候才解析 provider，而那已经在等凭据之后了。所以适配器在每次操作开始前先拍一张不可变快照（`packages/llm/llm-pi-ai/src/adapter.ts:316`），配置一变就建一张新的集合，正在飞的请求继续用老快照。DeepSeek 这边靠 `prepareCall` 绑定连接达到同样效果。

**归属头的位置不同。** DeepSeek 直接把 `attributionHeaders()` 铺进请求头（`packages/llm/llm-deepseek/src/adapter.ts:154`）；pi-ai 走专门的准备函数（`packages/llm/llm-pi-ai/src/adapter.ts:263`），归属头在最后覆盖，插件改不掉。

![失败的两条通道与代码归一](figs/dsh-llm-failure.svg)

代价：**这一层没法「一次写好，两处通用」**。两条线路的失败形状根本不同，能通用的只有 `GenerateOptions`、`StreamChunk` 和 `LlmFailure`。


## 四、哪些地方故意不降级：三处硬停

接入层里有三处「拿不到就停住」的选择。每一处都有它要挡的具体故障——不挡的后果，是给出一个看起来能用、其实语义已经变了的结果。

**路由表里查不到这个名字，就不再往下走。** 按名字找不到注册就抛 `NO_ADAPTER`（`packages/llm/llm/src/index.ts:1015`），一个网络请求都不会发出去。返回 `undefined` 会让调用方写成 `ctx.llm?.stream()`，然后在别处炸掉；抛错则把「你写错了 provider 名」摆到栈顶。

**模型目录里的那一份说明读不出来，就不再往下走。** 这一步的校验失败抛 `INVALID_MODEL_INFO`（`packages/llm/llm/src/index.ts:773`）。调用方给了一个这个模型不支持的推理档位，直接抛 `UNSUPPORTED_REASONING_EFFORT`（`packages/llm/llm/src/index.ts:907`），既不夹取也不认别名。夹取会让模型拿到一个它并不支持的档位，而这种错误要等到输出质量下降才看得出来。

**请求定型之后就不再改。** 这一步的配置被冻结住（`packages/llm/llm/src/index.ts:971`），真要发出去之前再核一遍指纹，对不上就抛 `INVALID_PREPARED_CALL`（`packages/llm/llm/src/index.ts:998`）。要拦的是「记下来的和发出去的用了两份配置」这种情况。循环装配的请求另有一个标记（`packages/llm/llm/src/call-config.ts:83`），接入层据此分得出「循环装配的请求」与「手工拼的一次性请求」：前者不可改，后者由调用方自己负责改到流结束。这条区分是第 14 篇「上下文预算」与第 17 篇「前端网关」的地基。

还有几处属于同一取向。序列化那一步，工具调用与工具结果必须成对出现，配不上抛 `INVALID_REQUEST`（`packages/llm/llm-deepseek/src/serialize.ts:136`）——历史不干净就整次失败，不替模型猜哪一半是多余的。**块的位置也是硬规定。** 变更块落到别的消息类型里，序列化这一步就会抛 `UNSUPPORTED_CONTENT`（`packages/llm/llm-deepseek/src/serialize.ts:104`）。流里的字节解析不了抛 `MALFORMED_RESPONSE`，带内的 `error` 事件直接转成失败（`packages/llm/llm-deepseek/src/sse.ts:13`）。上下文溢出只有一个码，抛出来的和带内送来的都归到 `CONTEXT_WINDOW_EXCEEDED`（`packages/llm/llm/src/error.ts:144`）。

两条容易被当成「不降级」其实不是的对照。**被截断的工具调用整个丢掉**（`packages/llm/llm/src/assembler.ts:137`）——半截的 JSON 参数不能安全执行，与其给模型看一个不完整的调用，不如不给它看。**适配器禁掉库自带的重试**（`packages/llm/llm-pi-ai/src/adapter.ts:166`），重试交给 agent 层执行，因为重试要留下持久痕迹，而库内部的重试留不下。

请求扩展是唯一允许降级的地方：字段的提供方一抛错，那个字段这一次就不带了，只留一条警告（`packages/llm/deepseek-llm-api-extensions/src/index.ts:139`）。被省掉的是一个可选字段，不是请求本身。

## 五、代价：接入层的账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 中立层每加一个口子，所有适配器都要跟上 | 新模式只有一个适配器实现了 | 第一次加 provider 特有能力 |
| 七种流式词汇是封闭的 | 加一种分片要改所有 switch | 第一次想扩展流协议 |
| 投影层看不见 | 线上看到的消息和模型收到的不一样 | 第一次怀疑「模型没看到图片」 |
| beta 通道按需开 | 工具装了却不被调用，日志一切正常 | 第一次动态增删工具 |
| 库重试被禁用 | provider 抖动直接冒到 agent 层 | 第一次遇到 429 |
| 重试延迟落在 agent 层 | provider 看到连续好几次一样的请求 | 第一次查 provider 侧的请求日志 |
| 计量只信 provider | provider 不报 usage 就没数字 | 第一次看 token 面板 |
| 快照即冻结 | 改配置不影响在飞请求 | 第一次以为改配置能改在飞请求 |
| 失败形状两样 | 同一种故障文案完全不同 | 第一次写 provider 无关的错误处理 |

**中立层的每一条新词汇都是一笔预付款。** `ToolUpdate` 只有两个值，但每个适配器都要判断自己属于哪一种，判断错了不报错——工具就是不出现。

**投影层是排查盲区。** 文件永远变成文本，图片按模态降级，工具变更按能力裁剪，而日志里记的是投影**之前**的内容。想知道模型到底看见了什么，得看请求，不是看日志。

**beta 通道的失败也是静默的。** 判断条件写错了，provider 收到一个它不认识的块，忽略掉，工具不出现。唯一可靠的验证是把请求头打出来。

**重试不在接入层。** 接入层只知道这一次尝试花了多久，整个会话的代价要到 agent 层和计量层才拼得出来。

**快照让配置改动晚一拍生效。** 改完配置，正在飞的请求还按老配置跑完，下一个请求才用新的。这是对的，但对「我改了配置为什么没生效」这种问题，需要先确认那个请求是不是在改之前发出去的。

**最后是最贵的一条：这一层是薄层，所以薄层里不能藏决策。** 一旦某个适配器开始自己做重试、自己降级、自己补字段，上层就再也说不清一次请求实际发了什么。**保持薄层是有代价的——所有麻烦的策略都得放到别处去。**

## 六、怎么验证：接入层的性质

这一层的问题大多不报错，所以验证手段要选「能看见的东西」。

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

最值得做的一个实验，是自己写一个假适配器。它只需要实现 `stream`，往里塞五个分片：一个 `block-start`、两个 `text-delta`、一个 `block-end`、一个 `finish`。然后用 `BlockAssembler` 收下，断言两件事：`blocks()` 里是一个文本块，`finish` 是 `stop`。

这个实验能一次验证三件事：分片协议长什么样、组装器怎么折叠、以及「适配器只需要实现一个方法」是不是真的。**它不需要网络，也不需要任何 provider 凭据**，应该是接手这套接入层时跑的第一个测试。

其次是把请求头打出来。beta 通道、归属头、会话 id、压缩标记这四样只在请求头里，日志里一个字都没有。**要排查「模型为什么没用这个工具」，唯一可靠的办法是看这一行。**

## 七、还能接什么：路由、重试与计量各归谁

### 7.1 三件事分属三个不同的包

这三件事常被混在一起谈，但它们**分属三个不同的包，分属三个不同的层**。

#### 路由：注册表说了算

谁服务哪个 provider，由 `LlmRuntime.registerAdapter`（`packages/llm/llm/src/index.ts:383`）决定。规则有三条：

**全有或全无。** 候选路由集先整体校验，一个都不先写（`packages/llm/llm/src/index.ts:419`）。任何一个名字为空、任何一个 provider 已经有主，全部候选作废。

**换路由是一个同步段。** 释放旧的、写入新的、广播 `llm/adapters-updated`，中间不留空窗（`packages/llm/llm/src/index.ts:450`）。**任何观察者都看不到「这个 provider 暂时没人服务」的状态。**

**注册句柄带原子替换。** `handle.replace(providers)` 是给「路由集合由用户配置决定」的插件用的。已释放的句柄调用替换会抛 `REGISTRATION_DISPOSED`。

另外还有一份**目录**：`registerConfigurableProviders`（`packages/llm/llm/src/index.ts:477`）登记那些「配置里写了但可能还没注册」的 provider 路线。目录和注册表是两份数据，前者是「可以配」，后者是「现在能服务」。

广播事件本身是非否决的：某个监听器抛错，不会连带把这次注册搞失败（`packages/llm/llm/src/index.ts:349`）。

#### 重试：策略归 provider，执行归 agent

这是这一层最容易被误解的一处分工。

**策略是 provider 的。** 适配器通过 `providerRetryPolicy` 声明这条线路的重试策略（`packages/llm/llm/src/index.ts:205`），在**注册的时候**解析成不可变对象（`packages/llm/llm/src/retry-policy.ts:156`）并跟注册一起存下来。默认是普通模式：最多五次，退避 500 毫秒起步，上限 10 秒，带 10% 抖动（`packages/llm/llm/src/retry-policy.ts:15`）。可重试的码是固定的一份：空响应、非法工具参数、限流、服务端错误、超时、传输错误（`packages/llm/llm/src/retry-policy.ts:19`）。

**执行是 agent 层的。** `dsh-llm-retry` 挂在 `agent/request-error` 事件上（`packages/llm/llm-retry/src/index.ts:241`）。它先看失败码在不在可重试集合里（`packages/llm/llm-retry/src/index.ts:213`），再看累计次数有没有超上限（`packages/llm/llm-retry/src/index.ts:221`），然后决定等多久。

等待时长有个优先级：provider 明确要求的延迟优先，但**要求得太长就放弃**——普通模式下 provider 要等 60 秒而上限是 10 秒，这一路就不重试（`packages/llm/llm-retry/src/index.ts:228`）。always 模式改用本地退避。

每一次重试都先落盘再等待：`llm/retry` 记下失败事实，延迟结束记 `llm/retry-started`（`packages/llm/llm-retry/src/index.ts:185`）。**重试是一次新的持久轮次，不是把上一次悄悄抹掉。**

代价：重试延迟落在 agent 层，模型接入层完全不知道。**从 provider 的角度看，一次会话里可能连着发好几次一样的请求**，而每次请求都有独立的重试计数。

#### 计量：provider 说了算，启发式只兜底

计量是纯投影。`tokenUsageProjectionDefinition`（`packages/llm/token-meter/src/usage-projection.ts:111`）从会话事件里读出 provider 报上来的用量，累加成分桶的总量：未缓存输入、输出、缓存读、缓存写。

重试会让同一个 step 报两次用量。投影靠 `llm/retry-started` 把上一份清空再记新的（`packages/llm/token-meter/src/usage-projection.ts:117`），所以**重试后的用量顶掉重试前的，不重复累加**。

本地估算（`packages/llm/token-meter/src/estimate.ts:13`）用固定密度——四个字符一个 token——加上每块的结构开销。**它只是兜底**，在 provider 还没报 usage 之前给个量级。

上下文压力另有一份投影：`pressureTokens` 是提示词侧的占用，输入加缓存流量，不含输出（`packages/llm/token-meter/src/usage-projection.ts:78`）。这一份是第 14 篇「上下文预算」的地基。

#### 请求扩展：一条给插件的窄缝

插件可以往官方请求里加顶层字段和 `x-deepseek-harness-` 请求头（`packages/llm/deepseek-llm-api-extensions/src/index.ts:83`）。约束三条：字段名不能撞基础字段；请求头名必须是小写连字符的 `x-deepseek-harness-` 前缀（`packages/llm/deepseek-llm-api-extensions/src/index.ts:39`）；不能占用适配器保留的三个头（`packages/llm/deepseek-llm-api-extensions/src/index.ts:40`）。

有一个行为要留意：**某个字段的提供方抛错，这个字段在这次请求里被整个省略掉，只记一次警告**（`packages/llm/deepseek-llm-api-extensions/src/index.ts:139`），请求照发。代价是**字段的缺失是静默的**。

![路由、重试与计量的归属](figs/dsh-llm-owners.svg)


## 自检清单

- [ ] 你的适配器只实现了 `stream` 吗？如果它开始自己做重试或降级，说明这一层变厚了。
- [ ] 你的适配器声明了 `toolUpdate` 吗？不声明等于每次都发完整工具声明，provider 的缓存全部失效。
- [ ] 你的线路支持动态下线工具吗？只支持新增的线路必须声明 `addition-only`，否则模型会看到已经下线的工具。
- [ ] 你在请求头里带上了需要的 beta 吗？这个通道按需开，漏了不会报错。
- [ ] 你的错误分类是按 `code` 分支的吗？还是在匹配 provider 的错误文案？
- [ ] 你的库适配器把 SDK 自带重试关掉了吗？没关的话重试不落盘，会话账目对不上。
- [ ] 你确认过 provider 报上来的用量和你的本地估算差多少吗？估算只是兜底。
- [ ] 你知道模型实际收到的是什么吗？日志里记的是投影之前的内容。
- [ ] 你的适配器尊重 `options.signal` 吗？中途取消必须真的断掉连接。
- [ ] 空响应、非法工具参数、流中途断开这三种失败，你都测过吗？它们都不会抛到调用方。

## 小结

这一篇做了三件事：**把一次模型请求拆成六道关口，说明每道关口会改写什么**；**把七种流式词汇和 provider 协议的每一段对上，并说清两条失败通道**；**把路由、重试、计量三件事的归属拆开**——注册表决定谁能服务谁，provider 决定重试策略但由 agent 层执行，计量只信 provider 报的数。

最值得学的是**中立层与适配器的分工方式**：中立层只管「模型说了什么、这次请求要什么」，provider 独有的东西全留在适配器里。这样加一个 provider 只需要写一个翻译函数，不用碰上层。`ToolUpdate` 和 `SystemPromptUpdate` 这两个能力声明，是这个分工能成立的关键——**把「这条线路支持什么」变成中立层的一条声明，而不是散落在各处的一个 if**。

最贵的地方在**静默失败**：beta 通道漏了、工具更新模式判错了、投影改写了内容，这三样都不报错。要排查只能看请求头，不能看日志。**薄层的设计把复杂度推给了上层，但同时也把可观测性推给了上层。**

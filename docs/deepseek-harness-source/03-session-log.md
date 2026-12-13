---
title: 会话日志与事件流
desc: DeepSeek Harness 源码手记第 03 篇：从一次 append 出发，追事件三域、结算次序、纯函数投影与不可变代的独占发布，看「模型可见即已记录」怎么落到代码。
date: 2026-12-12
section: 源码手记
slug: session-log
---

把一次模型请求的输入从头重建出来，是 Agent 运行时最少被认真对待的一件事。界面显示一段对话，模型收到一段历史，审计留下另一份记录，三份数据各写各的，最后一定会出现「界面上有、模型没看见」或者反过来。`dsh` 把这件事收成一条不变式：模型可见即已记录（model-visible means logged）。任何一次请求都必须能从持久化状态重建，不多一条，不少一条。

难的不是 append。难的是判断什么算「模型可见」。流式 chunk、进度百分比、临时的界面状态，如果都写进日志，日志体积会跟着交互频率长；如果都留在内存，重放时就看不到。每个插件作者都要做一次这个选择，而且没有通用答案。失败路径更难：进程在模型输出和落盘之间死掉，留下什么、下一次谁来收拾，决定了日志到底能不能当事实源。

会话层不是一个插件，是一份横跨几个包的协议。`packages/core/session` 定义事件名，`packages/core/session-store` 把日志投影成消息，`packages/session/session-projection` 把事件折叠成界面状态，`packages/session/session-persistence-jsonl` 管物理文件、代与发布，`packages/core/agent-loop` 负责在正确的时刻结算一次尝试。读它之前，知道第 01 篇的 `ctx` 作用域与第 04 篇的 turn/step 就够；这一篇只追数据本身。

全文跟一条执行流：一次成功的助手尝试从 `assistant-stream` 进入 `settle()`，先 append 拿到序号，再广播结束；下一次请求从 `deriveMessages()` 和投影 `snapshot()` 两条路读回来；进程重启后，从最新一代文件解码、迁移、重放。沿途会停四次：append 抛错、读到不认识的事件、遇到未来版本、两个进程抢同一个会话。fork 与 resume 放在工程落地里，它们是同一份日志的两种打开方式。

第 04 篇把镜头移到写入者身上：turn 与 step 的边界，重试和取消挂在哪一层。这里先把「写完落在哪、读的时候从哪来」说清楚。

## 一、日志先于视图：会话层在运行时里的坐标

会话日志要回答的第一个问题是「模型当时看见了什么」，不是「发生过什么」。界面、模型历史、审计记录如果各存一份，三者迟早会分叉；分叉之后，没有一份能证明自己是对的。`dsh` 把这件事压成一条不变式：模型可见即已记录。每一条进入模型的消息，都要能在日志里找到同源的记录；反过来，日志里多出来的东西也不能被模型看见。

这条不变式听起来像口号，落到代码上却是一条很长的写入路径。任何想让模型看见的东西，都得先设计成一个会话事件，而不是顺手在内存里加一条。插件作者的第一道门槛不是业务逻辑，是判断「这东西属于落盘的，还是在途的」。判断错了不会立刻报错，只会在某次崩溃恢复或 fork 之后，表现为一段多出来的历史，或者一段消失的上下文。

这一层不重新定义这三个词：日志是源，投影是读法，代是物理组织：日志是源，投影是读法，代是物理组织。三个角色分布在不同的包里，彼此不共享内存状态。

从包的分布能看出它不是一棵子树，而是一份横跨几层的协议。

| 层 | 入口 | 负责 |
| --- | --- | --- |
| 事件定义 | `packages/core/session/src/types.ts:274` | `SessionEventMap` 列出 durable 事件名，插件可用声明合并扩展 |
| 消息投影 | `packages/core/session-store/src/index.ts:558` | `deriveMessages()` 把日志投影成模型消息 |
| 视图投影 | `packages/session/session-projection/src/index.ts:84` | `ProjectionDefinition` 定义纯函数 fold |
| 物理持久化 | `packages/session/session-persistence-jsonl` | JSONL 帧、代、独占发布与迁移 |
| 结算 | `packages/core/agent-loop/src/assistant-stream.ts:79` | `settle()` 先落盘、再广播终止帧 |

写入方是 `agent-loop`，读取方是 `session-store` 与投影，物理层在更下面，不知道模型循环的存在。capability events 连循环都不依赖，所以工具执行管线可以在没有 Agent 的场景里单独装配。durable 事件向外广播走 `session/event`（`packages/core/session/src/index.ts:75`），带作用域过滤：agent 作用域下的监听器只收到从该 agent 上下文进入的会话的事件。

这套分工有一个容易被忽略的后果：日志不是给人看的审计记录。审计、转录、遥测都是它的下游读者，格式由模型的需求倒推，而不是由审计的检索习惯决定。反过来，日志里有的东西一定能被复述；如果某件事不想让它出现在历史里，那它就不该是 durable。

## 二、一次 append 之后：从结算到两条读路径

把镜头放在一次成功的助手回合上。模型流已经结束，`AssistantStreamAttempt` 手里有一份紧凑流；接下来的每一步决定这份输出以什么身份存在。先看整条流向，再按执行顺序走一遍。

<div class="dsh-lab" id="dsh-lab-session">
<div class="dsh-lab-head"><b>一次事件从写入到读取</b><span>点一条消息，左边换成它的发出点</span><button class="dsh-lab-play" type="button" data-paused="0">暂停动画</button></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="m1">
<div class="dsh-code-head"><span>追加事件 · 只追加</span><em>types.ts:274</em></div>
<pre><code>// packages/core/session/src/types.ts:274
export interface SessionEventMap {
  'turn/start': { turn: number }
  'user/message': UserMessage
  'assistant/message': { ... }
  'tool/call': { ... }
  'tool/result': { ... }
}</code></pre>
<p class="dsh-code-note">事件的类型全集在这里；日志里没有别的写法。</p>
</div>
<div class="dsh-code-panel" data-code="m2">
<div class="dsh-code-head"><span>推进投影 · 纯函数 fold</span><em>projection/index.ts:84</em></div>
<pre><code>// session-projection/src/index.ts:84
export interface ProjectionDefinition&lt;K, S&gt; {
  key: K
  stateSchema: ZodType&lt;S&gt;
  init(header, inheritedEventCount): S
  apply(state: S, event: SessionEvent): S
  wire?: { viewSchema: ZodType&lt;...&gt; }
}</code></pre>
<p class="dsh-code-note">apply 对不关心的事件必须返回同一个引用。</p>
</div>
<div class="dsh-code-panel" data-code="m3">
<div class="dsh-code-head"><span>界面快照 · 读侧</span><em>projection/index.ts:520</em></div>
<pre><code>// session-projection/src/index.ts:520
snapshot(session: Session, keys?) {
  const view = session.readonlyView()
  return this.snapshotData(view, keys)
}</code></pre>
<p class="dsh-code-note">界面读的是 fold 出来的快照，不持有运行时状态。</p>
</div>
<div class="dsh-code-panel" data-code="m4">
<div class="dsh-code-head"><span>模型历史 · 另一条读路径</span><em>session-store/index.ts:558</em></div>
<pre><code>// core/session-store/src/index.ts:558
deriveMessages(): Message[] {
  const surface = this.surface
  const generation = surface.contentGeneration
  if (generation !== this.derivedGeneration) {
    this.derived = []
    this.derivedGeneration = generation
  }
  ...
}</code></pre>
<p class="dsh-code-note">内容变了才重算，投影缓存跟着代数失效。</p>
</div>
<div class="dsh-code-panel" data-code="m5">
<div class="dsh-code-head"><span>写入代号 · 不可变代</span><em>format.ts:59</em></div>
<pre><code>// persistence-jsonl/src/format.ts:59
export function generationLogFilename(
  version: number,
  compression: JsonlCompression,
): string {
  const base = sessionFormatLogFilename(
    version)
  const suffix = compressionSuffix(compression)
  return `${base}${suffix}`
}</code></pre>
<p class="dsh-code-note">代号文件名带版本，v0 之后是 session.vN.jsonl。</p>
</div>
<div class="dsh-code-panel" data-code="m6">
<div class="dsh-code-head"><span>独占发布 · 硬链接</span><em>generation.ts:816</em></div>
<pre><code>// persistence-jsonl/src/generation.ts:816
async function publishCurrentExclusive(
  staged: string,
  currentPath: string,
  internals: JsonlGenerationInternals,
): Promise&lt;boolean&gt; {
  ...
}</code></pre>
<p class="dsh-code-note">先写临时文件，再用硬链接原子换名。</p>
</div>
<div class="dsh-code-panel" data-code="m7">
<div class="dsh-code-head"><span>代号就绪 · 落位</span><em>generation.ts:833</em></div>
<pre><code>// persistence-jsonl/src/generation.ts:833
await internals.fs.link(staged, currentPath)
// 链接成功才算这一代发布出去</code></pre>
<p class="dsh-code-note">链接失败会被当作「别人先发布了」，不会覆盖。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<svg class="dsh-seq-svg" viewBox="0 0 240 320" role="img" aria-label="一次事件从写入到读取">
<defs>
<marker id="dsh-arr-dsh-lab-session" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
<path d="M 0 0 L 10 5 L 0 10 z" fill="var(--brand)"/>
</marker>
</defs>
<rect class="dsh-seq-box" x="2" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="24" y="20">循环</text>
<rect class="dsh-seq-box" x="50" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="72" y="20">日志</text>
<rect class="dsh-seq-box" x="98" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="120" y="20">投影</text>
<rect class="dsh-seq-box" x="146" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="168" y="20">存储</text>
<rect class="dsh-seq-box" x="194" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="216" y="20">界面</text>
<line class="dsh-seq-life" x1="24" y1="28" x2="24" y2="300"/>
<line class="dsh-seq-life" x1="72" y1="28" x2="72" y2="300"/>
<line class="dsh-seq-life" x1="120" y1="28" x2="120" y2="300"/>
<line class="dsh-seq-life" x1="168" y1="28" x2="168" y2="300"/>
<line class="dsh-seq-life" x1="216" y1="28" x2="216" y2="300"/>
<g class="dsh-msg-group" data-pick="m1" tabindex="0" role="button" aria-label="追加事件">
<text class="dsh-msg-label" x="48" y="52">追加事件</text>
<line id="dsh-sm-dsh-lab-session-m1" class="dsh-msg dsh-msg-dash" x1="24" y1="58" x2="72" y2="58" marker-end="url(#dsh-arr-dsh-lab-session)"/>
</g>
<g class="dsh-msg-group" data-pick="m2" tabindex="0" role="button" aria-label="推进投影">
<text class="dsh-msg-label" x="96" y="90">推进投影</text>
<line id="dsh-sm-dsh-lab-session-m2" class="dsh-msg dsh-msg-dash" x1="72" y1="96" x2="120" y2="96" marker-end="url(#dsh-arr-dsh-lab-session)"/>
</g>
<g class="dsh-msg-group" data-pick="m3" tabindex="0" role="button" aria-label="界面快照">
<text class="dsh-msg-label" x="168" y="128">界面快照</text>
<line id="dsh-sm-dsh-lab-session-m3" class="dsh-msg dsh-msg-dash" x1="120" y1="134" x2="216" y2="134" marker-end="url(#dsh-arr-dsh-lab-session)"/>
</g>
<g class="dsh-msg-group" data-pick="m4" tabindex="0" role="button" aria-label="模型历史">
<text class="dsh-msg-label" x="72" y="166">模型历史</text>
<line id="dsh-sm-dsh-lab-session-m4" class="dsh-msg dsh-msg-back dsh-msg-dash" x1="120" y1="172" x2="24" y2="172" marker-end="url(#dsh-arr-dsh-lab-session)"/>
</g>
<g class="dsh-msg-group" data-pick="m5" tabindex="0" role="button" aria-label="写入代号">
<text class="dsh-msg-label" x="120" y="204">写入代号</text>
<line id="dsh-sm-dsh-lab-session-m5" class="dsh-msg dsh-msg-dash" x1="72" y1="210" x2="168" y2="210" marker-end="url(#dsh-arr-dsh-lab-session)"/>
</g>
<g class="dsh-msg-group" data-pick="m6" tabindex="0" role="button" aria-label="独占发布">
<text class="dsh-msg-label" x="120" y="242">独占发布</text>
<line id="dsh-sm-dsh-lab-session-m6" class="dsh-msg dsh-msg-dash" x1="72" y1="248" x2="168" y2="248" marker-end="url(#dsh-arr-dsh-lab-session)"/>
</g>
<g class="dsh-msg-group" data-pick="m7" tabindex="0" role="button" aria-label="代号就绪">
<text class="dsh-msg-label" x="120" y="280">代号就绪</text>
<line id="dsh-sm-dsh-lab-session-m7" class="dsh-msg dsh-msg-back dsh-msg-dash" x1="168" y1="286" x2="72" y2="286" marker-end="url(#dsh-arr-dsh-lab-session)"/>
</g>
<circle class="dsh-seq-dot" r="3.4"><animateMotion dur="3.4s" begin="0.6s" repeatCount="indefinite"><mpath href="#dsh-sm-dsh-lab-session-m1" xlink:href="#dsh-sm-dsh-lab-session-m1"/></animateMotion></circle>
<circle class="dsh-seq-dot" r="3.4"><animateMotion dur="3.4s" begin="1.7s" repeatCount="indefinite"><mpath href="#dsh-sm-dsh-lab-session-m2" xlink:href="#dsh-sm-dsh-lab-session-m2"/></animateMotion></circle>
<circle class="dsh-seq-dot" r="3.4"><animateMotion dur="3.4s" begin="2.8s" repeatCount="indefinite"><mpath href="#dsh-sm-dsh-lab-session-m3" xlink:href="#dsh-sm-dsh-lab-session-m3"/></animateMotion></circle>
</svg>
</div>
</div>
<p class="dsh-lab-note">实线是主动发出的，虚线是回给循环的。写与读是两条路：写先进日志，读从投影或模型历史里来。</p>
</div>

1. **先定事件类型。** 有可见内容就走 `assistant/message`；失败、重试、被取消、流中断走 `assistant/attempt`，只留流，不进模型历史。被取消但已经有可见前缀的仍落 `assistant/message`，打上 `interrupted: true`；一块内容都没有，才退化成 `assistant/attempt`。这条分界线把「模型没说什么」和「系统没记下来」分开；混在一起，重放会凭空多出一段模型输出。

![一次模型尝试的四种结局](figs/dsh-session-assistant.svg)

`assistant/message` 里还内嵌产生它的那份紧凑流（`packages/core/session/src/types.ts:274` 的 `stream` 字段）。紧凑流是逐块时间戳记录，内容块和文本增量都在里面，按类型归并过，不是原始 SSE 帧。它让事后能复现「模型当时吐了什么、吐了多久」，而不只是「最后那句话是什么」。把原始流原样存下来会让日志体积失控，只存最终结果又丢掉了过程，紧凑流是两者之间的折中。

2. **结算。** `settle()` 收两个参数：事件类型和一个 `append` 回调。

```ts
settle(
  eventType: 'assistant/message' | 'assistant/attempt',
  append: () => SessionSeq,
): void {
  let seq: SessionSeq
  try {
    seq = append()
  } catch (error: unknown) {
    this.abandon()
    throw error
  }
  this.terminal = true
  this.emit({
    type: 'end', attemptId: this.attemptId,
    outcome: { kind: 'committed', eventType, seq },
  })
}
```

执行顺序是固定的：先调用 `append()` 拿 `SessionSeq`，成功之后才把 `terminal` 置真、广播 `committed` 的结束帧，帧里带着 `eventType` 与 `seq`。`append()` 抛错时走 `this.abandon()`，再把原始错误抛出去，界面收到的是「放弃」，不是「结束」。

这个次序的后果很直接：界面上看到的「这一轮结束」，永远对应一条已经落盘的事实。进程如果死在 `append()` 之前，chunk 全部留在内存，日志里什么也没有；下一次打开会话，不会多出一轮模型从未完成过的输出。不猜，也不补。

流本身分三帧：开始、若干个临时 chunk、结束。chunk 是进程内瞬时的，重放读不到；真正落盘的只有结算事件，或者结算事件里内嵌的那份紧凑流。

3. **广播。** 落盘之后，durable 事件通过 `session/event`（`packages/core/session/src/index.ts:75`）通知监听器，作用域过滤决定谁收得到。跨 Agent 的监听器不会因为订阅了同名事件就收到别人的回合。

4. **读路径一：模型历史。** 下一次请求进来，`deriveMessages()`（`packages/core/session-store/src/index.ts:558`）把日志投影成 `Message[]`。

```ts
deriveMessages(): Message[] {
  const nodes = this.surface.nodes
  const generation = this.surface.contentGeneration
  if (generation !== this.derivedGeneration) {
    this.derived = []
    this.derivedNodes = 0
    this.derivedGeneration = generation
  }
  for (const seq of nodes.slice(this.derivedNodes)) {
    const msg = this.deriveEventMessage(this.log[seq]!)
    if (msg) this.derived.push(msg)
  }
  this.derivedNodes = nodes.length
  return [...this.derived]
}
```

三个细节决定了它的成本。它按「面」的节点增量扩展，不是每次从头重算；`contentGeneration` 一变就整体作废，因为那意味着面被重建过；返回值是副本，调用方改不动缓存。内容为空的 `assistant/message`（比如只带 usage 的 max-tokens 结束）推导出 `null`，不进 transcript，但事件仍留在日志里。

5. **读路径二：界面状态。** 插件注册一个纯函数 fold，客户端通过 `snapshot()`（`packages/session/session-projection/src/index.ts:520`）读它。契约是 `ProjectionDefinition`（`packages/session/session-projection/src/index.ts:84`）：

```ts
export interface ProjectionDefinition<K extends string, S> {
  key: K
  stateSchema: ZodType<S>            // 校验持久化状态
  init(
    header: SessionHeader,
    inheritedEventCount: SessionLogOffset,
  ): NoInfer<S>
  apply(state: NoInfer<S>, event: SessionEvent): NoInfer<S>   // 纯转移
  wire?: {          // 客户端可见视图
    viewSchema: ZodType<...>
    view(state: NoInfer<S>): ...
  }
}
```

`apply` 必须是纯函数，对不关心的事件必须返回同一个引用（`Object.is`）；引用没变就等于零下游工作。`wire` 是可选的，宿主专属的单元没有它，客户端根本看不到。`stateSchema` 校验持久化状态，投影自己的中间结果也要能被校验。

6. **重启重放。** 打开会话时，存储只取同一编码下数值最大的规范代（`packages/session/session-persistence-jsonl/src/index.ts:253`），在内存里解码并跑完整迁移链，不落地后继代。投影注册表按水位增量重放，缺失的单元惰性回填。重放读的是 durable 的结算事件，或者结算事件里内嵌的那份紧凑流。读到表外的事件类型就拒绝解读（`packages/core/session/src/known-event-types.ts:9`），存下来的版本比这份构建新也直接报错（`packages/session/session-format/src/chain.ts:87`）。

这条流在四个位置会停：append 抛错、读日志遇到未知事件、迁移计划遇到未来版本、发布撞上已存在的代。四个停点对应四种坏数据，下面分开看。

## 三、分流、结算、投影与代

四个判断点各自挡住一类故障。单看某一段代码会觉得它们只是风格，拿掉之后才知道故障会漂到哪里。

### 3.1 三域分流：一条数据该落在哪张纸上

事件按用途分三域，这是后面所有机制的前提。durable session events 是要落盘、能重放的事实：`turn/start`、`turn/end`、`step/start`、`step/end`、`user/message`、`developer/message`、`system/message`、`assistant/message`、`assistant/attempt`、`tool/call`、`tool/result`、`request/header`、`request/context`、`session/end-seed`。它们由 `SessionEventMap` 声明（`packages/core/session/src/types.ts:274`），插件可以用 TypeScript 声明合并往里加自己的事件。

![事件分三个域，各有各的用途](figs/dsh-session-domains.svg)

| 域 | 典型事件 | 落盘 | 能重放 | 谁消费 |
| --- | --- | --- | --- | --- |
| durable session events | `user/message`、`assistant/message`、`tool/call`、`tool/result` | 是 | 是 | 界面、模型、审计、遥测 |
| live `agent/*` | `agent/inbox/claimed`、`agent/status`、`agent/request` | 否 | 否 | 在途的界面与插件 |
| capability events | `fs/write-intent`、`tools/pre-execute`、`telemetry/*` | 否 | 否 | 策略插件、守卫、观测 |

live `agent/*` 是在途观测：收件箱、步骤、状态、请求、校验、续跑。它们不落盘，因为这些事件描述的是「现在正在发生什么」，而不是「发生过什么」。capability events（`fs/*`、`tools/*`、`telemetry/*`）是挂在缝上的策略与适配器，不依赖循环；工具执行管线可以在没有模型循环的场景里单独装配，一次性脚本和批处理任务不用把整个 Agent 运行时拉起来。

判断标准可以压成一个问题：这件事需要在重启后还在吗？需要，就进 durable；只是现在正在发生，就进 live；只是给某个能力加策略，就进 capability。代价落在插件作者身上：把 chunk 塞进 durable，日志会按交互频率长；把 durable 塞进 live，重放时看不到。没有通用答案，每个插件都得自己判一次。拿掉三域分流，所有事件会挤进同一条队列，每个消费者都得自己过滤，最后总有一个消费者的需求把整份日志撑大。

### 3.2 先落盘再广播：终止帧为什么要等 append 返回

`settle()` 的次序挡的是一类很常见的假象：界面已经显示「完成」，日志里却没有对应的事实。代码里 `append()` 在 `emit()` 之前，`seq` 从 append 的返回值来，结束帧带着这个序号。序号是界面与日志之间的连接键，没有它，界面上的「完成」只是一个局部状态。

反过来写会怎样：先广播结束，再落盘。进程如果在两步之间死掉，界面看到一轮完整收尾，日志里空空如也；重启后重放，那一轮不存在，界面却已经把它当成发生过。更隐蔽的是 append 失败但结束帧照发，用户以为消息保存了，实际下一次请求根本读不到。`abandon()` 这一支就是为这两种情况准备的。

代价是结束帧要等磁盘。慢盘上，界面收尾会比模型输出晚一截；如果 append 卡住，界面也卡住。这个延迟是有意换来的：宁可晚一点说「结束」，也不说一个日志里没有的「结束」。

### 3.3 纯函数 fold：两条读路径共用一份日志

日志是唯一事实源，但它不直接被读。模型历史与界面状态是两条读路径，裁剪方向相反：模型要尽可能少，上下文有预算，多一条就是多一份 token；界面要尽可能全，当前在等什么、上一次工具返回了什么、哪些行还在跑，都得有。用一份结构同时服务两者，要么模型上下文里塞满界面细节，要么界面漏掉模型看见的东西。

界面这条路由 `ProjectionDefinition` 撑起来。`apply` 对不关心的事件返回同一个引用，这一条是整条投影链不重复劳动的关键；`wire` 把宿主专属单元和客户端可见单元分开；`stateSchema` 让投影的中间结果也能被校验。投影注册表维护水位缓存，缺失的单元惰性回填，所以「某个单元刚注册」不需要从头重算历史。

还有两处边界容易踩。投影的持久化缓存有一个非负整数的失效版本号，改了状态字段或 fold 语义就要 bump，否则旧缓存会被当成新的用；纯增量的可选字段可以不 bump，前提是缺失不影响旧数据含义，且旧检查点的重放结果与全量重放一致。`summaryKeys()` 与客户端视图的键集合是两套：不是每个单元都该出现在会话摘要里，被排除的键有专门标记；运行时知道什么，与客户端能看到什么，不是同一件事。`AgentRegistry` 暴露 turn 与 step 状态，`AgentLoop` 持有模型选型与收件箱状态；它们等投影注册完成再对外提供，保留私有句柄，载体只能通过 `snapshot()` 读。

:::key
投影让「加一个界面单元」从改 Agent 主流程变成写一个纯函数：插件注册一个 fold，界面自己就多一块，模型循环一行不用动。
:::

代价是纪律。`apply` 写成 impure，界面状态会在某个分支上与日志分叉；忘了 bump 失效版本号，旧缓存会盖住新语义；每加一个界面单元，就多一份要维护的纯函数。拿掉纯函数 fold，客户端只能读原始日志自己重放，每次界面更新都变成一次全量扫描，或者客户端自己维护一份状态，等着和模型历史分叉。

### 3.4 不可变代与独占发布：并发写只有一个赢家

日志的物理格式是 JSONL，一行一个事件。文件名带版本：v0 保留原名 `session.jsonl`，之后是 `session.vN.jsonl`，压缩再加 `.zstd`（`packages/session/session-persistence-jsonl/src/format.ts:59`）。选代只取同一编码下数值最大的规范名（`packages/session/session-persistence-jsonl/src/index.ts:253` 的 `latestGeneration`）；临时名、大写、前导零、给 v0 加版本号，都不算已提交的代。

![每一代都是不可变的文件，迁移只前进不回退](figs/dsh-session-generation.svg)

由此得到一条硬规矩：已提交的代路径永不重命名、替换或删除。旧代是源，新代是产物，源必须原封不动。只读打开时，源代在内存里解码并跑完整迁移链，不落地后继代；写打开才会发布新一代。会话枚举是另一条读路径：只读的 `stat` 与 `list` 只读文件头，不解码事件，每个会话目录重扫一遍，选出数值最高的规范代。日志很大时，这条差别就是能不能用的差别。

写打开的流程是：抢占进程内唯一写者，取磁盘 lease，解码源代，需要时先迁移，然后编码、校验、独占发布后继代（`packages/session/session-persistence-jsonl/src/index.ts:501` 的 `open`）。

![写打开的六个步骤](figs/dsh-session-write.svg)

发布这一步是整套协议里最讲究的。写一个临时文件，校验临时文件的字节数与摘要，确认源文件在这期间没被改过，再独占发布。POSIX 上用硬链接（`fs.link`），Windows 走另一条路径（`packages/session/session-persistence-jsonl/src/generation.ts:816` 的 `publishCurrentExclusive`）。撞到 `EEXIST` 说明别的进程赢了；正确的做法不是覆盖，而是校验赢家文件的字节与摘要，确认它就是我们要的内容，然后接受它。

四道校验各自防一件不同的事。临时文件写完后的自校验防磁盘写坏或编码出错；发布前再 stat 一次源文件，身份变了就抛 `JsonlGenerationSourceChangedError`，因为迁移结果是基于一份已经不存在的输入算出来的；撞到 `EEXIST` 时校验对方写的那份，而不是覆盖；硬链接建好之后还要 `syncDirectory`，否则断电时可能只留下文件内容而没有目录里的名字，文件存在，但目录里查不到。四道校验的共同点是都在破坏性操作之前或紧邻破坏性操作，少一道就多一类「平时没事、偶尔坏掉」的故障。

:::warn
如果校验做的是「文件存在就算成功」，一个写了一半的赢家文件会被当成合法的下一代读进来，整个会话从这一代开始就是坏的。发布前后的字节与摘要双保险不是冗余，是唯一能发现「赢家写坏了」的办法。
:::

迁移链是另一条独立的约束。每一个相邻版本迁移是一个独立的包：`session-format-v0-to-v1`、`v1-to-v2`、`v2-to-v3`、`v3-to-v4`。链的唯一性与完整性由 `createSessionFormatChain` 校验（`packages/session/session-format/src/chain.ts`）：一个版本只能有一条对应的迁移，缺一环或多条都在构建期报出，缺环时的报错形如：

```
Session migration v${version}->v${version+1} is missing
```

`plan()` 对未来版本直接拒绝（`packages/session/session-format/src/chain.ts:87`）：

```ts
if (from > this.currentVersion) {
  throw new SessionFormatUnsupportedMigrationError(
    `stored Session uses newer format v${from}; `
    + `this build writes v${this.currentVersion}`,
  )
}
```

旧构建读不了新格式，直接报错，而不是猜。降级场景因此会明确失败，不会重建出一个错乱的会话。迁移是流式阶段的：每一阶段产出目标 header 与继承事件数，大日志迁移不必全量驻留内存。物理层与逻辑层的分工也在这里：JSONL 后端负责帧、压缩、代选取与独占发布；每个迁移包只负责一步 `vN -> vN+1` 的语义。换个存储后端不影响迁移逻辑，加一个迁移版本也不影响物理格式。

代价有三个。多代并存占磁盘，旧代永不删除，清理策略得另外设计；读路径偏保守，新版写的会话旧版打不开；迁移链是硬依赖，缺一个迁移包，所有跨版本会话都打不开。这三条都不是运行时能降级化解的，只能靠构建期检查与发布流程兜住。

## 四、这套保守从哪一刻开始咬人

唯一事实源不是一个免费的设计。它在写入、存储、读取、迁移四个位置各收一次费，正常运行时几乎感觉不到，出事时每一条都会变成一次「打不开」。

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 写路径变长 | 想让模型看见的东西必须先设计成事件 | 第一次写插件 |
| 多代并存占磁盘 | 旧代永不删除 | 迁移过几次之后 |
| 读路径偏保守 | 新版写的会话旧版打不开 | 版本回退时 |
| 迁移链是硬依赖 | 缺一个迁移包，所有跨版本会话都打不开 | 打包漏文件时 |
| 事件种类多 | 判断一个改动该落哪个域 | 写插件时 |

最先出现的是写路径变长。一个团队如果在项目中途才引入事件日志，通常要先补一层适配，把已有的内存状态翻译成事件；翻译层本身会成为新的维护点。更麻烦的是翻译层容易把「界面需要」和「模型需要」混在一起，一旦混了，两条读路径就会在某个字段上开始打架。

磁盘是第二笔账。历史代全部保留，迁移次数越多，占用越大；清理策略得单独设计，不能顺手 rm，因为旧代可能正是某个回滚版本唯一的可读输入。读路径的保守会在版本回退时集中爆发：新版 harness 写的会话，旧版构建打不开，升级必须连着数据格式一起走。迁移链的硬依赖则在打包漏文件时暴露，缺一个包，恰好属于那一环的用户会话就全部打不开。

这套设计有五处宁可停下也不猜。它们各有各的坏数据要挡。

- **表外事件不猜语义。** `KNOWN_SESSION_EVENT_TYPES` 之外的类型直接拒绝读取，除非事件自己标了 `ignorable`（`packages/core/session/src/known-event-types.ts:9`）。静默跳过一个必需事件，会重建出一段错的会话。
- **版本比构建新就不迁移。** `plan()` 抛出 `SessionFormatUnsupportedMigrationError`，不做尽力而为的降级（`packages/session/session-format/src/chain.ts:87`）。猜出来的结果看上去能读，读出来的每一句都可能来自另一种格式。
- **缺迁移包在构建期失败。** 链的完整性由 `createSessionFormatChain` 守着，运行时不补洞（`packages/session/session-format/src/chain.ts`）。等到运行时才发现，坏掉的是恰好属于那一环的用户的会话。
- **追加失败不冒充结束。** 结算抛错走 `abandoned`；界面不会收到一条日志里没有的收尾（`packages/core/agent-loop/src/assistant-stream.ts:79`）。
- **发布撞车先核对赢家。** 硬链接落位失败说明别的进程先发布了，覆盖会把对方可能正确的结果抹掉（`packages/session/session-persistence-jsonl/src/generation.ts:816`）。

这五处的共同判断是：拿不到保证时停下来。猜一个看起来能用的默认值，会把故障从「启动失败」推迟成「结果不对」，后者难查得多。

## 五、要改的入口与要注入的故障

换到自己的项目，至少有三处要改。

1. **写入收成一个入口。** 事件类型表、append、广播三件事放在同一条路径上；append 返回序号，广播带着序号。要改的是事件定义与循环的结算点：所有会让模型看见的状态，都必须经过这里。
2. **读拆成两条。** 模型历史用一个最小投影，界面状态用纯函数 fold；两者都只读日志，都返回副本。要改的是服务接口与客户端载体：领域服务保留私有句柄，客户端只能读快照。
3. **物理发布做成不可变代。** 文件名带代、只追加、独占发布、目录项落盘；迁移按相邻版本拆包，链的完整性在构建期检查。要改的是存储后端与打包流程：缺一个迁移包，构建就该失败。

如果还要支持 fork 与 resume，有两处次序不能反。fork 的实现是「复制一段包含切点的前缀 + 打血缘标记 + 补合成收尾」（`packages/core/session/src/fork.ts:21`）：

```ts
export function buildForkSeed(
  events: readonly SessionEvent[], boundary: SessionSeqType,
): SessionEvent[] {
  const prefix = events.slice(0, boundary + 1)
  prefix.push({
    type: 'session/end-seed', seq: SessionSeq(boundary + 1),
    time: events[boundary]!.time,
    data: { inherited: true },
  })
  return prefix.concat(openTurnClosers(prefix, { kind: 'forked' }))
}
```

前缀包含切点本身，子会话从切点之后开始；`session/end-seed { inherited: true }` 是血缘标记，告诉后续逻辑前面这些事件是从父会话继承来的；`openTurnClosers` 给切点处还开着的 turn 或 step 补上原因记为 `forked` 的结束事件，已经闭合的原样保留。不补的话，子会话会带着一个永远开着的回合，重放时卡住。

![fork 复制前缀、加血缘标记、补上开着的回合](figs/dsh-session-fork.svg)

次序要求：子会话的继承前缀与自有事件在发布前一并落盘，不会出现「先发布空会话、再补前缀」的中间态；共享后端上，父会话的前缀必须先持久化，再创建子会话。顺序反了，子会话可能引用一段还不存在的前缀，读的时候只能靠猜来补。resume 不复制前缀，它在同一个会话上继续：读出当前代、解码、接着往下写。fork 与 resume 的差别只在继承前缀的处理上，其余机制共用。

验证可以按写入、读取、并发三组走。下表里的故障都能在测试环境注入，不需要真的等到线上。

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 失败的尝试不进模型历史 | 让一次请求失败后重放 | 历史里没有那次的内容，只有 `assistant/attempt` |
| 表外事件类型拒绝解读 | 往日志里塞一个未知事件类型 | 读取失败，而不是跳过继续 |
| 已提交代不被改动 | 打开会话写一次之后 | 旧代文件字节与摘要不变 |
| 并发写只有一个赢 | 两个进程同时写同一个会话 | 一方发布成功，另一方校验赢家文件后接受 |
| 发布的是校验过的内容 | 让临时文件在校验前被改 | 发布失败，而不是发布出坏代 |
| fork 后回合是闭合的 | 在 turn 中途 fork | 子会话里那个回合有 `forked` 原因的收尾 |
| 未来格式被拒绝 | 用旧构建打开新版本会话 | 明确报错，而不是重建出错乱会话 |
| 空内容不进历史 | 让模型返回空内容 | 事件在日志里，transcript 里没有 |

最该进自动化的是「失败的尝试不进模型历史」。它破了不会报错，只会悄悄改变模型下一次看到的内容；等用户发现回答变怪，已经很难回溯到是哪一次失败被记进了历史。

顺序上，先验单篇的结算与放弃，再验读取的未知事件与未来版本，最后验两个进程同时写同一个会话。前两类失败通常是自己代码的问题，第三类失败往往是文件系统语义或发布协议的问题，排查路径不同。

## 六、结语：日志不是审计记录，是模型的输入

会话日志这一层只做一件事：让模型看见的东西在重启、fork、迁移之后还能原样重建。为了守住这一条，代码付出了三样东西：成功与失败分开记的两种事件、纯函数 fold 的投影 seam、不可变代加独占发布的持久化协议。

这套做法的取舍很清楚。它把可逆放在省事前面：旧代不改写，回滚只需换配置；把可推导放在缓存前面：视图随时能重建，界面状态可以丢；把拒绝猜测放在尽力而为前面：未知事件、未来版本、缺失迁移都直接失败。代价是日志比普通日志难写，读路径比普通读取保守，迁移链比单个 schema 难维护。

如果你的项目也在做会话日志，可以先回答一个问题：失败的那次模型尝试，你是怎么记的？如果它和成功尝试混在同一条消息里，重放时你靠什么区分「模型没说什么」和「系统没记下来」？这个区分一旦丢了，后面所有的投影与恢复都只能建立在猜测上。

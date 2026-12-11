---
title: 会话日志与事件流
desc: DeepSeek Harness 源码手记第 03 篇：唯一事实源这条不变式怎么落地——事件三域、成功与失败分开记、投影 seam、不可变代与独占发布。
date: 2026-12-12
section: 源码手记
slug: session-log
---

> **接哪条线**：第 02 篇讲完了运行时怎么被装配起来——配置树怎么算出来、补丁怎么结算。这一篇讲状态存哪：模型看见的东西、界面看见的东西、崩溃之后要重建的东西，是不是同一份数据。
>
> **读完能回答**：事件为什么分三个域，判断一件事该落哪个域的标准是什么；一次失败的模型尝试为什么不能进模型历史，界面状态与模型历史为什么是两条读路径；两个进程同时写一个会话时，靠什么保证只有一个赢家。
>
> **下一篇**：第 04 篇讲循环。状态摆好了，接下来是模型请求一次之后，运行时按什么次序做哪几步，每一步失败时退到哪里。

## 一、这一层解决什么问题：模型所见必须能被重建

源码手记系列的第三篇。上一篇讲配置树怎么被算出来；这一篇讲算出来的运行时**把状态存在哪**。

写 Agent 最容易出的错，不是模型答得不好，是**系统自己说不清模型当时看见了什么**。界面显示的对话、模型收到的历史、事后审计的记录，三者各存一份，于是必然出现「界面和实际不一致」。

`dsh` 对这件事的约定只有一句：**模型可见即已记录**（model-visible means logged）。任何一次模型请求，都必须能从持久化状态重建出来——不多，不少。

这条不变式一旦成立，很多看似麻烦的问题会自己消失：崩溃恢复不用另写一套，fork 不用另写一套，转录不用另写一套，遥测不用另写一套。它们都是同一份日志的不同读法。

代价是写入路径变长了。任何想让模型看见的东西，都得先设计成一个**会话事件**，而不是「顺手在内存里加一条」。插件作者的第一道门槛不是写业务，是判断「这东西属于落盘的，还是在途的」。

判断的代价也是真的：**有些东西明显不该进日志**——流式 chunk、进度百分比、临时的 UI 状态。把它们塞进 durable 域，会让日志体积按交互频率增长；塞进 live 域，则重放时看不到。于是每个插件作者都要自己做一次这个取舍，而这正是这套架构把复杂度外推给使用者的地方。

反过来说，**日志里有的东西一定是能被复述的**。一条 durable 事件意味着「这件事发生过了，而且发生过什么样」——如果某件事你不想让它出现在历史记录里，那它就不该是 durable。

## 二、词汇：会话这一层的三个词

这一层有三个词贯穿始终。它们的正式定义写在[术语表](/categories/deepseek-harness/glossary/)里，下面只留各自负责哪一段。

| 词 | 一句话 |
| --- | --- |
| 事件日志 | 模型所见的一切的唯一事实源；不是摘要，是足以重建模型所见的完整记录 |
| 投影 | 从同一份日志长出来的只读视图；界面状态与模型历史是它的两条读路径 |
| 不可变代 | 日志的物理组织单位；一代只追加不改写，迁移只前进不回退 |

第三章按「事件三域 → 结算 → 投影 → 物理格式 → 发布 → 迁移」的顺序走一遍。

## 三、它怎么工作：事件从落盘到重放

### 3.1 事件分三个域

事件按用途分三域，这是理解后面所有机制的前提。

![事件分三个域，各有各的用途](figs/dsh-session-domains.svg)

**durable session events** 是要落盘、能重放的事实：`turn/start`、`turn/end`、`step/start`、`step/end`、`user/message`、`developer/message`、`system/message`、`assistant/message`、`assistant/attempt`、`tool/call`、`tool/result`、`request/header`、`request/context`、`session/end-seed`。它们由 `SessionEventMap` 声明（`packages/core/session/src/types.ts:274`），并且**可以由插件用 TypeScript 声明合并扩展**——插件想加自己的事件，往这个接口里合并一条即可。

**live `agent/*` events** 是在途观测：收件箱、步骤、状态、请求、校验、续跑。它们不落盘，因为它们描述的是「现在正在发生什么」，而不是「发生过什么」。

**capability events**（`fs/*`、`tools/*`、`telemetry/*`）是挂在缝上的策略与适配器，**不依赖循环**——工具执行管线不需要知道模型循环的存在就能装上守卫。

| 域 | 典型事件 | 落盘 | 能重放 | 谁消费 |
| --- | --- | --- | --- | --- |
| durable session events | `user/message`、`assistant/message`、`tool/call`、`tool/result` | 是 | 是 | 界面、模型、审计、遥测 |
| live `agent/*` | `agent/inbox/claimed`、`agent/status`、`agent/request` | 否 | 否 | 在途的界面与插件 |
| capability events | `fs/write-intent`、`tools/pre-execute`、`telemetry/*` | 否 | 否 | 策略插件、守卫、观测 |

第三域最容易被误解：它不依赖循环，所以**工具执行管线可以在没有模型循环的场景里单独装配**——一次性的脚本调用、批处理任务，都不需要把整个 Agent 运行时拉起来。

durable 域向外广播的通道是 `session/event`（`packages/core/session/src/index.ts:75`），它带**作用域过滤**：agent 作用域下的监听器只收到从这个 agent 的上下文进入的会话的事件。这条过滤让「一个会话只通知关心它的监听器」成为默认。

三域的分工可以用一句话检验：**这件事需要在重启后还在吗？** 需要，就进 durable；只是「现在正在发生」，就进 live；只是给某个能力加策略，就进 capability。

### 3.2 成功的产出与失败的产出分开记

模型的一次尝试有三种结局，全部落在日志里，但落在**不同的事件**上。

![一次模型尝试的四种结局](figs/dsh-session-assistant.svg)

**`assistant/message`** 记录模型真正生成的内容，而且**内嵌产生它的那份精确的紧凑流**（`packages/core/session/src/types.ts:274` 里的 `stream` 字段）。连「内容为空」和「撞到 max tokens」的成功请求也照记不误。

**`assistant/attempt`** 记录失败、重试、被取消、流中断的尝试——**只留流，不进模型历史**。

**被取消且已经有可见前缀**的情况特殊：它落 `assistant/message` 并打上 `interrupted: true`；**一块内容都没有**才退化成 `assistant/attempt`。

这条分界线很重要，因为「模型没说什么」和「系统没记下来」是两件事。只有把两者分开，事后重放才不会凭空多出一段模型输出。

落盘的次序也有讲究：**先提交持久化事件拿到序号，再广播「结束」帧**。这个顺序写在 `AssistantStreamAttempt.settle()`（`packages/core/agent-loop/src/assistant-stream.ts:79`）里：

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

**落盘失败时广播的是「放弃」（`abandoned`）而不是「结束」**——界面上看到的「这一轮结束」永远对应一条已经落盘的事实。

流本身分三帧：开始、若干个临时 chunk、结束。chunk 帧是**进程内的、瞬时的**，重放时读不到也不需要读——重放读的是 durable 的结算事件，或者结算事件里内嵌的那份紧凑流。**硬进程丢失发生在结算之前，就什么也不留**——不猜。

「紧凑流」这个说法值得解释一句：它是这次尝试的**逐块时间戳记录**，内容块与文本增量都在里面，但要按类型归并过，不是原始的 SSE 帧。它存在的理由是**事后能精确复现「模型当时吐了什么、吐了多久」**，而不只是「最终那句话是什么」。把原始流原样存下来会让日志体积失控，把最终结果存下来又丢掉了过程——紧凑流是这两者之间的折中。

:::note
会话日志里还有一件容易被忽略的事：**读路径会拒绝解读不认识的事件类型**。`KNOWN_SESSION_EVENT_TYPES` 是这份构建认识的全部事件名（`packages/core/session/src/known-event-types.ts:9`），读日志时遇到表外的类型就拒绝，除非该事件带 `ignorable` 标记。注释里写明了理由：这样的日志多半由更新的 harness 写入，**静默跳过一个必需事件会重建出错误的会话**——那比重启失败糟得多。
:::

### 3.3 投影：同一份日志长出界面状态与模型历史

日志是唯一事实源，但它不直接被读。有两条读路径。

**第一条是模型历史。** `deriveMessages()`（`packages/core/session-store/src/index.ts:558`）把日志投影成 `Message[]`，每次请求时调一次。模型看到的历史因此永远是从日志推出来的，不是内存里的另一份。

它的实现比看起来讲究（`packages/core/session-store/src/index.ts:558`）：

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

三点值得记住：**按「面」的节点增量扩展**，不是每次从头重算；**内容代（`contentGeneration`）变了就整体作废重来**，因为那意味着面被重建过；**返回的是副本**，调用方改不动缓存。

还有一条细节：**内容为空的 `assistant/message`（比如只带 usage 的 max-tokens 结束）推导出 null，不进 transcript**。空内容不进历史，但事件仍在日志里。

#### 两条读路径为什么必须分开

它们服务两类完全不同的读者，诉求也不同。

**模型历史**要的是「尽可能少」：上下文有预算，多一条就是多一份 token。它关心的是语义完整的消息序列——系统段、用户消息、助手消息、工具结果，按角色排列。

**界面状态**要的是「尽可能全」：当前在等什么、上一次工具调用返回了什么、哪些行还在跑。它关心的是结构化的当前状态，而不是一段对话。

如果用一份数据结构同时服务两者，要么模型上下文里塞满界面需要的细节，要么界面漏掉模型看见的东西。分成两条读路径之后，各自的裁剪互不牵连。

#### 纯函数 fold 的三条规矩

**第二条是界面状态。** 插件注册一个**纯函数 fold**，把已提交的事件折叠成自己的状态，客户端通过 `snapshot()` 读它。这条路径由 `packages/session/session-projection` 提供，契约是 `ProjectionDefinition`（`packages/session/session-projection/src/index.ts:84`）：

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

契约里有三个细节值得抄：

**`apply` 必须是纯函数**，而且**对不关心的事件必须返回同一个引用**（`Object.is`）。引用没变就等于零下游工作——这是整条投影链不重复劳动的关键。

**`wire` 是可选的。** 宿主专属的单元和客户端可见的单元分开：前者没有 `wire`，客户端根本看不到它的状态。

**`stateSchema` 校验持久化状态。** 投影的中间结果是可以落盘的，所以它自己也要能被校验。

契约最后还留了一个字段：**持久化缓存的失效版本号**。投影的状态是可以被缓存的，缓存失效靠这个非负整数——**改了状态字段或 fold 语义就要 bump 它**，否则旧缓存会被当成新的用。注释里还给了例外：纯增量的可选字段（缺失不影响旧数据含义，且旧检查点的重放结果与全量重放一致）可以不 bump。

领域服务与载体之间的规矩也很清楚：`AgentRegistry` 暴露 turn 与 step 状态、`AgentLoop` 持有模型选型与收件箱状态，它们**等投影注册完成再对外提供**，保留私有句柄，只暴露业务方法；载体（Web 客户端）只能通过 `snapshot()` 读，不能伸手进服务内部。

投影注册表内部还有两处讲究。**它维护水位缓存**，缺失的单元**惰性回填**（对内存里的日志重放一遍 fold）——所以「某个单元刚注册」不需要从头重算历史。**会话摘要有自己的键集合**（`summaryKeys()`）：不是每个单元都该出现在会话摘要里，被排除的键有专门的标记，运行时键集合跟着标记走，而客户端视图的类型跟着另一套走——**运行时知道什么，与客户端能看到什么，是两件分开的事**。

:::key
投影这条机制真正的价值是：**插件想往界面上加东西，不必碰模型，也不必碰循环**——注册一个 fold 单元，界面自己就多了一块。这让「加一个 UI 元素」从「改 Agent 主流程」变成了「写一个纯函数」，这是插件化真正兑现收益的地方。
:::

写入只有一条路，读取有两条。下面这个交互台把一次事件从写入到读取的流向画出来——**点一条消息，左边换成它的发出点**。两条读路径为什么必须分开，在这张图上一眼能看出来。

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

### 3.4 物理格式：不可变代

日志的物理格式是 JSONL，一行一个事件。文件名带版本：**v0 保留原名 `session.jsonl`，之后是 `session.vN.jsonl`，压缩再加 `.zstd`**（`packages/session/session-persistence-jsonl/src/format.ts:59`）。

选代规则是硬的：只取**同一编码下数值最大的规范名**（`packages/session/session-persistence-jsonl/src/index.ts:253` 的 `latestGeneration`）。非规范名——临时名、大写、前导零、给 v0 加版本号——都不算已提交的代。

![每一代都是不可变的文件，迁移只前进不回退](figs/dsh-session-generation.svg)

由此得到一条硬规矩：**已提交的代路径永不重命名、替换或删除**。这不只是洁癖，它是后面「独占发布」能成立的前提——旧代是源，新代是产物，源必须原封不动。

只读打开时，源代在内存里解码并跑完整迁移链，**不落地后继代**；写打开才会发布新一代。

会话枚举是另一条读路径：**只读的 `stat` 与 `list` 只读文件头，不解码事件**，每个会话目录重扫一遍，选出数值最高的规范代（`packages/session/session-persistence-jsonl/src/index.ts:253`）。这样「列出所有会话」这种高频操作不会把整份日志读进内存——**日志很大时，这条差别就是能不能用的差别**。

而 `open` 才走完整路径：存储的会话打开时选同一代，拒绝未来版本，或者把相邻的静态迁移链解码并组合一次，然后返回校验过的当前逻辑事件。

压缩是另一条独立的维度：编码可以是明文或 zstd，文件名后缀相应是 `.jsonl` 或 `.jsonl.zstd`。选代只在**同一编码**内比较——**明文的第 2 代和压缩的第 1 代不能混为一谈**，它们是两个不同的物理序列。

物理层与逻辑层的分工要分清：**JSONL 后端负责物理框架**——帧的划分、压缩、代的选取、独占发布；**每个迁移包只负责一步 `vN -> vN+1` 的语义**。两者不重叠，所以「换个存储后端」不影响迁移逻辑，「加一个迁移版本」也不影响物理格式。

:::tip
「已提交的代永不改动」这条规矩有一个很实用的副产品：**回滚变得极其简单**。新版本的数据有问题，把配置退回旧版本，旧版本读到的仍然是完整的旧代，而不是一个被新版本改写过的文件。反过来，如果允许原地改写，历史版本就成了不可信的数据，只能靠备份恢复。
:::

### 3.5 独占发布：两个进程抢同一个会话

写打开的流程是：抢占进程内唯一写者 → 取磁盘 lease → 解码源代 → 需要时先迁移 → **编码、校验、独占发布后继代**（`packages/session/session-persistence-jsonl/src/index.ts:501` 的 `open`）。

![写打开的六个步骤](figs/dsh-session-write.svg)

发布这一步是整套持久化协议里最讲究的。流程大致是：写一个临时文件 → 校验临时文件（字节数与摘要都要对上）→ 确认源文件在这期间没被改过 → **独占发布**。POSIX 上独占发布用**硬链接**（`fs.link`），Windows 走另一条路径（`packages/session/session-persistence-jsonl/src/generation.ts:816` 的 `publishCurrentExclusive`）。

撞到 `EEXIST` 说明**别的进程赢了**。这时正确的做法不是覆盖，而是**校验赢家文件的字节与摘要**，确认它就是我们要的内容，然后接受它。

这条规则解决的是一个真实存在的竞态：两个进程同时打开同一个会话写会话，各自算出了下一代。硬链接保证只有一个能成功落位，输的那个去读赢家的文件并校验，而不是把对方的结果覆盖掉。

#### 四道校验，一道都不能省

发布流程里有四次校验，它们各自防一件不同的事：

**一，临时文件写完后的自校验。** 字节数与摘要都要对上写出来的那份——防的是磁盘写坏或编码过程出错。

**二，源文件的身份复核。** 发布前再 stat 一次源文件，身份（大小、时间戳之类）变了就抛 `JsonlGenerationSourceChangedError`，因为源变了意味着迁移结果是基于一份已经不存在的输入算出来的。

**三，赢家文件的校验。** 撞到 `EEXIST` 时校验对方写的那份，而不是覆盖它。

**四，目录项落盘。** 硬链接建好之后还要同步目录项（`syncDirectory`），否则断电时可能只留下文件内容而没有目录里的名字——文件存在，但目录里查不到。

这四道校验的共同点是：**它们都在破坏性操作之前或紧邻破坏性操作**。少一道，就多一类「平时没事、偶尔坏掉」的故障。

:::warn
这里的失败模式很阴险：如果校验做的是「文件存在就算成功」，那么一个**写了一半**的赢家文件会被当成合法的下一代读进来，整个会话从这一代开始就是坏的。所以发布前后的校验是字节与摘要双保险——不是冗余，是唯一能发现「赢家写坏了」的办法。
:::

### 3.6 迁移链：每一步一个包

会话格式会演进，跨版本的迁移因此必须存在。`dsh` 的做法是**每一个相邻版本迁移是一个独立的包**：`session-format-v0-to-v1`、`v1-to-v2`、`v2-to-v3`、`v3-to-v4`。链的完整性由 `createSessionFormatChain` 校验（`packages/session/session-format/src/chain.ts`），**缺一环直接报错**：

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

这条方向性很重要：**旧构建读不了新格式，直接报错，而不是猜**。降级场景（用旧版本打开新会话）因此会明确失败，而不是重建出一个错乱的会话。

迁移是**流式阶段**的：每一阶段产出目标 header 与继承事件数，大日志迁移不必全量驻留内存。

链上还有一层校验：`createSessionFormatChain` 检查唯一性与完整性，一个版本只能有一条对应的迁移，缺一环或有多条都在构建期就报出来。这类校验必须靠构建期做——运行时才发现，就意味着**用户的历史会话恰好属于断掉的那一环时才失败**。


## 四、哪些地方故意不降级：读不出来就停下

会话日志这一层有五处宁可停下也不猜的地方。它们各有各的坏数据要挡。

**表外的事件类型不解读。** 这份构建认识的事件名是一张写死的表，遇到表外的类型就拒绝读，除非它自己标了可以忽略（`packages/core/session/src/known-event-types.ts:9`）。猜着解读会重建出一段错的会话——错会话比读不出来难查得多。

**存下来的版本比这份构建新，直接报错。** 不做「尽力而为」的迁移（`packages/session/session-format/src/chain.ts:87`）。往下兼容猜出来的结果看上去能读，读出来的每一句都可能来自另一种格式。

**迁移链缺一环，在构建期就报出来。** 链的完整性由一个专门的构造函数守着，缺一环或多一环都不放行（`packages/session/session-format/src/chain.ts`）。等到运行时才发现，坏掉的是恰好属于那一环的用户的会话。

**落盘失败时报的是「放弃」，不是「结束」。** 结算的次序是先拿到持久化序号、再广播终止帧，追加抛错就走放弃那一支（`packages/core/agent-loop/src/assistant-stream.ts:79`）。把两者混同，界面上会显示一轮正常收尾，而日志里什么都没有。

**发布时撞上已存在的代，校验赢家而不是覆盖它。** 硬链接落位失败说明别的进程先赢了，这时要读赢家那份并核对字节与摘要（`packages/session/session-persistence-jsonl/src/generation.ts:816`）。覆盖过去会把别人的结果抹掉，而那份结果可能就是对的。

## 五、代价：唯一事实源带来的表面症状

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 写路径变长 | 想让模型看见的东西必须先设计成事件 | 第一次写插件 |
| 多代并存占磁盘 | 旧代永不删除 | 迁移过几次之后 |
| 读路径偏保守 | 新版写的会话旧版打不开 | 版本回退时 |
| 迁移链是硬依赖 | 缺一个迁移包，所有跨版本会话都打不开 | 打包漏文件时 |
| 事件种类多 | 判断一个改动该落哪个域 | 写插件时 |

**写路径变长了。** 想让模型看见的东西，必须先设计成会话事件；插件作者多了一道判断题。

**磁盘上同时存在多代文件。** 旧代永不删除（它是源、是追溯依据），清理策略得另外设计。存储占用因此随迁移次数增长。

**读路径偏保守。** 遇到不认识的事件类型就拒绝解读，这是正确的默认值，但意味着**新版 harness 写的会话，旧版打不开**——升级必须连着数据格式一起走。

**迁移链是硬依赖。** 缺一个迁移包，整条链就断，所有跨版本的会话都打不开。这类依赖没法靠运行时降级化解，只能靠构建期检查兜住。

## 六、怎么验证：会话日志的不变量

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

其中「失败的尝试不进模型历史」最值得自动化验证——它是「模型可见即已记录」这条不变式最容易破的地方，而且破的时候不会报错，只会**悄悄改变模型的行为**。

## 七、还能接什么：fork 与 resume 的血缘

fork 的实现是「复制一段包含切点的前缀 + 打血缘标记 + 补合成收尾」（`packages/core/session/src/fork.ts:21`）：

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

三段各自有讲究：

**前缀包含切点本身**，子会话从切点之后开始。

**`session/end-seed { inherited: true }` 是血缘标记**，告诉后续逻辑「前面这些事件是从父会话继承来的」，不是子会话自己产生的。

**`openTurnClosers` 补合成收尾**：切点处如果还有开着的 turn 或 step，给它们补上原因记为 `forked` 的结束事件；已经闭合的原样保留。不补的话，子会话会带着一个永远开着的回合，重放时卡住。

![fork 复制前缀、加血缘标记、补上开着的回合](figs/dsh-session-fork.svg)

还有一条次序要求：子会话的继承前缀与自有事件**在发布前一并落盘**，不会出现「先发布空会话、再补前缀」的中间态。

在共享后端上还有一条更严的：**父会话的前缀必须先持久化**，再创建子会话。顺序反了，子会话就可能引用一段还不存在的前缀——读的时候只能靠「猜」来补。

resume 是另一条路径，它不复制前缀，而是**在同一个会话上继续**：读出当前代、解码、接着往下写。fork 与 resume 的差别因此是「复制一份」还是「接着写」，而这条差别只体现在继承前缀的处理上，其余机制完全共用。

## 自检清单

- [ ] 模型请求的输入能不能**只从一份持久化日志**重建出来？
- [ ] 界面显示的状态和模型实际看到的内容，是从同一份数据投影出来的吗？
- [ ] 失败的模型尝试有没有和成功的尝试分开记？混在一起就分不清「模型没说什么」和「系统没记下来」。
- [ ] 你的系统读到一个不认识的事件类型时，是拒绝解读还是静默跳过？
- [ ] 日志写入失败时，界面收到的是「结束」还是「放弃」？
- [ ] 进程崩在落盘之前，重放时会不会凭空多出一段内容？
- [ ] 旧版本的数据文件有清理策略吗？还是会一直占着磁盘？
- [ ] 你的格式迁移链完整吗？缺一环的时候会在启动时就报出来吗？
- [ ] 读不了未来版本时，行为是明确报错还是尽力猜一个？
- [ ] fork 出来的子会话里，有没有哪个回合是永远开着的？

## 小结

这一篇的机制可以压成一句：**日志是唯一事实源，所有视图都是它的投影**。为了守住这一句，代码里付出了三样东西——成功与失败分开记的两种事件、纯函数 fold 的投影 seam、以及不可变代加独占发布的持久化协议。

它最值得学的是**把「记录」和「展示」彻底分开**：界面想要什么就去注册一个 fold，模型想要什么就去读 `deriveMessages()`，谁也不欠谁。它最贵的地方是**保守**：表外事件拒绝解读、旧代永不删除、迁移链缺一环就断——这些限制在正常运行时毫无存在感，出问题时每一条都会变成一次「打不开」。

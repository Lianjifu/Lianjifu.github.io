---
title: 智能体循环的回合与步骤
desc: DeepSeek Harness 源码手记第 04 篇：一次模型请求的状态机——turn 与 step 的边界、收件箱是投影不是队列、冻结的历史、重试与取消、失败步骤的补偿。
date: 2026-12-13
section: 源码手记
slug: agent-loop
---

> **接哪条线**：第 03 篇把状态定下来了——模型看见的东西只有一份，日志说了算。这一篇讲跑起来的那台机器：模型请求一次，运行时按什么次序做哪几步，每一步失败时退到哪里。
>
> **读完能回答**：turn 与 step 的边界为什么是「turn 拥有 step、step 拥有请求」；收件箱为什么是日志的投影而不是一个队列，重启之后靠什么把它找回来；请求派发前为什么要把历史和工具表都冻结住，工具执行到一半失败时谁把日志补齐。
>
> **下一篇**：第 05 篇讲工具执行管线。模型说话留在循环里，能改到世界上的那条通道归下一篇。

## 一、这一层解决什么问题：循环难在那个「再」字上

源码手记系列的第四篇。上一篇讲状态存在哪；这一篇讲循环怎么在那些状态上跑。

一个最小 Agent 循环长这样：发请求 → 解析工具调用 → 执行工具 → 把结果塞回上下文 → 再发请求。难点全在这个「再」字上：

**一次请求失败，是重试还是放弃？重试的话，用同一份装配还是重新装配？** 上下文被压缩了，压缩是这一轮之前生效还是下一次？用户在你等待的时候又发了一条消息，这条消息插在哪一步？

`dsh` 的循环实现集中在 `packages/core/agent-loop`，整个 `src` 目录只有六个文件两千余行，核心是 `agent.ts` 里的 `ReactLoopAgent`（`packages/core/agent-loop/src/agent.ts:111`）。

![循环的六个文件各管一件事](figs/dsh-loop-files.svg)

六个文件分工很清楚：`agent.ts` 是驱动器本体（回合、步骤、装配、派发），`inbox.ts` 是收件箱的投影与写入，`assistant-stream.ts` 负责把一次尝试折叠成「一条紧凑流 + 一串临时帧」，`runtime-context.ts` 维护运行时的上下文变量，`constants.ts` 只有几行常量，`index.ts` 负责把驱动器注册成 `ctx.agentLoop`（`packages/core/agent-loop/src/index.ts:284`）。

整个目录这么小，说明它不是靠复杂度堆出来的——**复杂度被推到了别的层**：状态在日志里（源码手记第 03 篇），策略在工具管线里（源码手记第 05 篇），这里只留「次序」。注册那一行还顺带交代了它依赖谁：

```ts
// packages/core/agent-loop/src/index.ts:285
static inject = [
  'agents', 'sessions', 'llm', 'tools',
  'systemPrompt', 'sessionProjections', 'sessionData',
]
```

**驱动器依赖会话日志、模型适配器、工具注册表、系统提示、投影注册表**——它不依赖任何具体实现，只依赖服务名。这就是源码手记第 01 篇说的「替换实现不改调用点」在循环这一层的体现。

## 二、词汇：回合、步骤与收件箱

这一层有五个词反复出现。`turn` 与 `step` 在[术语表](/categories/deepseek-harness/glossary/)里有条目；下面这三个是这一层自己造的说法。

| 词 | 一句话 |
| --- | --- |
| turn | 模型与工具交互的一轮；认领第一条输入之前开启，不欠任何东西之后关闭 |
| step | 一轮里的一次具体动作：一次模型调用，或一次工具执行 |
| 收件箱 | 待处理的输入；它是会话日志的投影，不是一个内存队列 |
| 认领 | 一次取走整个 next-step 批次，并发一条事件告诉界面这批归这轮了 |
| 冻结 | 派发前把历史、工具表与模型选型定死，之后不再变 |

第三章按「层级 → 收件箱 → 装配 → 冻结 → 派发 → 补偿」的顺序走一遍。

## 三、它怎么工作：一次步骤从认领走到落盘

### 3.1 turn 与 step 的边界

两个词必须分清，因为它们的生命周期不同。

**step 是一次模型请求加上它调的工具。** 它有明确的开始（`step/start`）与结束（`step/end`）。

**turn 是零个或多个 step。** 它在认领第一条输入之前开启（`turn/start`），直到「不再欠任何东西」才关闭（`turn/end`）。

回合与步骤的关系可以用一句话概括：**turn 拥有 step，step 拥有请求**。日志里 `turn/start` 的序号小于它包含的所有 `step/start`，`step/end` 又小于 `turn/end`——层级关系直接体现在序号顺序上，重放时不需要额外的结构信息。

回合的收尾原因是一个**可扩展的和类型**（`packages/core/session/src/types.ts:193` 的 `TurnEndReasonMap`），七种：

| 原因 | 含义 |
| --- | --- |
| `completed` | 正常走完 |
| `aborted` | 被取消，带取消原因 |
| `blocked` | 被 `agent/pre-step` 拒绝，没有消耗模型调用 |
| `error` | 失败，带结构化的失败信息 |
| `max-tokens` | 至少一步撞到了输出上限 |
| `interrupted` | **事后补的**：崩溃留下未闭合的回合，恢复时补上 |
| `forked` | **只有 fork 种子才有**：在切点处仍然开着的回合被补上收尾 |

后两种特别值得注意，注释里写得很明确：**循环本身从不主动发这两个标记**。`interrupted` 是恢复流程补的，`forked` 是 fork 种子构造时补的——**「循环不会发」和「日志里会出现」这两件事同时成立**，因为补偿路径和生成路径走的是同一套事件。

这个设计让「回合为什么结束」成为一条可枚举、可查询的事实，而不是一句自然语言。

循环的外壳非常朴素（`packages/core/agent-loop/src/agent.ts:271`）：

```ts
private async kick(): Promise<void> {
  try {
    while (await this.turn()) {}
  } catch (_error) {
    // Reported failures and cancellation stay at the driver boundary.
  } finally {
    if (this.phase.kind === 'running') {
      const { turn, wakeRequested } = this.phase
      this.setPhase({ kind: 'idle', lastTurn: turn })
      if (wakeRequested && this.inbox.hasPending) this.wakeDriver()
    }
  }
}
```

`turn()` 返回布尔，表示「还有没有下一个回合」。于是整个循环是 `while (await this.turn()) {}`——一个回合跑完，如果收件箱里还有东西，就地再开一个回合。

![turn 与 step 的嵌套：回合里可以有多个步骤](figs/dsh-loop-phase.svg)

#### 状态机是显式判别联合

驱动器当前的处境是一个显式的类型（`packages/core/agent-loop/src/agent.ts:52`）：

```ts
type Phase =
  | { kind: 'idle'; lastTurn: number }
  | {
    kind: 'maintenance'
    abort: AbortController; lastTurn: number; wakeRequested: boolean
  }
  | {
    kind: 'running'
    abort: AbortController
    turn: number; step: number; wakeRequested: boolean
  }
```

三态而不是一个布尔量，好处是**「维护中」和「运行中」能分开**。维护态持有自己的 AbortController，但不带 turn 与 step 编号——它在语义上不属于任何一个回合。这个区分在需要临时打断运行（比如插入一次维护操作）时非常值钱：如果状态只是一个布尔，运行中和维护中就分不清，取消信号该发给谁也无从判断。

`abort` 挂在状态里而不是另存一个字段，也带来一条纪律：**每一轮、每一个阶段都用自己那一份取消信号**，不用一个全局信号贯穿始终。

这些相位串起来就是一次 turn。下面的交互台把它们排成一条线——**点一个相位，左边换成这一步的实现**；取消与补偿的落点也在图上。

<div class="dsh-lab" id="dsh-lab-loop">
<div class="dsh-lab-head"><b>一次 turn 的八个相位</b><span>点节点，左边换成这一步的实现</span><button class="dsh-lab-play" type="button" data-paused="0">暂停动画</button></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="idle">
<div class="dsh-code-head"><span>1 待命 · 相位是判别联合</span><em>agent.ts:52</em></div>
<pre><code>// packages/core/agent-loop/src/agent.ts:52
type Phase =
  | { kind: 'idle'; lastTurn: number }
  | { kind: 'maintenance'
      abort: AbortController; lastTurn: number
      wakeRequested: boolean }
  | { kind: 'running'
      abort: AbortController
      turn: number; step: number
      wakeRequested: boolean }</code></pre>
<p class="dsh-code-note">三态而非布尔量：维护中不带回合编号。</p>
</div>
<div class="dsh-code-panel" data-code="run">
<div class="dsh-code-head"><span>2 运行中 · 回合边界先落盘</span><em>agent.ts:324</em></div>
<pre><code>// packages/core/agent-loop/src/agent.ts:324
this.session.append('turn/start', { turn })</code></pre>
<p class="dsh-code-note">回合在认领输入之前就开启。</p>
</div>
<div class="dsh-code-panel" data-code="prep">
<div class="dsh-code-head"><span>3 装配请求 · 三件事定死</span><em>agent.ts:286</em></div>
<pre><code>// packages/core/agent-loop/src/agent.ts:286
const selection = this.model.current()
if (selection === undefined) {
  throw new Error(
    `agent has no provider/model`)
}
const toolStep =
  ToolStep.capture(this.loopCtx.tools, this)</code></pre>
<p class="dsh-code-note">没有模型选型就在派发前失败。</p>
</div>
<div class="dsh-code-panel" data-code="stream">
<div class="dsh-code-head"><span>4 流式返回 · 结算才持久</span><em>assistant-stream.ts:79</em></div>
<pre><code>// core/agent-loop/src/assistant-stream.ts:79
settle(eventType, append) {
  const seq = append()
  this.emit({ type: 'end', outcome: {
    kind: 'committed', eventType, seq } })
}</code></pre>
<p class="dsh-code-note">chunk 帧是瞬时的，重放读不到。</p>
</div>
<div class="dsh-code-panel" data-code="tool">
<div class="dsh-code-head"><span>5 工具批次 · 六个关口</span><em>pipeline.ts:305</em></div>
<pre><code>// packages/core/tools/src/pipeline.ts:305
async prepare(input) {
  const created = this.createExecution(input)
  if (created.kind !== 'ready') return created
  const gate = await this.ctx.waterfall(
    carrier, 'tools/pre-execute', exec, allow)
  ...
}</code></pre>
<p class="dsh-code-note">pre-execute 裁决放行与审批，守卫短路。</p>
</div>
<div class="dsh-code-panel" data-code="settle">
<div class="dsh-code-head"><span>6 结算落盘 · 结果按序提交</span><em>batch.ts:139</em></div>
<pre><code>// packages/core/tools/src/batch.ts:139
const commitReady =
  async (): Promise&lt;void&gt; =&gt; {
    ...
  }</code></pre>
<p class="dsh-code-note">工具体可重叠执行，落盘顺序必须与模型一致。</p>
</div>
<div class="dsh-code-panel" data-code="close">
<div class="dsh-code-head"><span>7 回合收尾 · 七种原因</span><em>types.ts:193</em></div>
<pre><code>// packages/core/session/src/types.ts:193
export interface TurnEndReasonMap {
  completed: { kind: 'completed' }
  aborted: {
    kind: 'aborted'
    reason: TurnEndCancelCause
  }
  blocked: { kind: 'blocked' }
  error: { kind: 'error'; error: LlmFailure }
  'max-tokens': { kind: 'max-tokens' }
  interrupted: { kind: 'interrupted' }
  forked: { kind: 'forked' }
}</code></pre>
<p class="dsh-code-note">收尾原因可枚举，「为什么结束」有确定答案。</p>
</div>
<div class="dsh-code-panel" data-code="back">
<div class="dsh-code-head"><span>8 复位待命 · 取消与补偿</span><em>agent-loop/index.ts:508</em></div>
<pre><code>// packages/core/agent-loop/src/index.ts:508
machine.cancel(
  { kind: 'disposed' },
  { keepInbox: !ready },
)</code></pre>
<p class="dsh-code-note">未完成的回合保留收件箱，已就绪的不留。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<svg class="dsh-flow-svg" viewBox="0 0 240 374" role="img" aria-label="一次 turn 的八个相位">
<path class="dsh-route" id="dsh-route-dsh-lab-loop" d="M 22,26 L 22,348"/>
<path class="dsh-route-flow" d="M 22,26 L 22,348"/>
<circle class="dsh-runner" r="4.5"><animateMotion dur="34s" repeatCount="indefinite" rotate="auto"><mpath href="#dsh-route-dsh-lab-loop" xlink:href="#dsh-route-dsh-lab-loop"/></animateMotion></circle>
<g class="dsh-node" data-pick="idle" tabindex="0" role="button" aria-label="待命"><circle cx="22" cy="26" r="12"/><text class="dsh-num" x="22" y="30">1</text><text class="dsh-node-label" x="42" y="31">待命</text></g>
<g class="dsh-node" data-pick="run" tabindex="0" role="button" aria-label="运行中"><circle cx="22" cy="72" r="12"/><text class="dsh-num" x="22" y="76">2</text><text class="dsh-node-label" x="42" y="77">运行中</text></g>
<g class="dsh-node" data-pick="prep" tabindex="0" role="button" aria-label="装配请求"><circle cx="22" cy="118" r="12"/><text class="dsh-num" x="22" y="122">3</text><text class="dsh-node-label" x="42" y="123">装配请求</text></g>
<g class="dsh-node" data-pick="stream" tabindex="0" role="button" aria-label="流式返回"><circle cx="22" cy="164" r="12"/><text class="dsh-num" x="22" y="168">4</text><text class="dsh-node-label" x="42" y="169">流式返回</text></g>
<g class="dsh-node" data-pick="tool" tabindex="0" role="button" aria-label="工具批次"><circle cx="22" cy="210" r="12"/><text class="dsh-num" x="22" y="214">5</text><text class="dsh-node-label" x="42" y="215">工具批次</text></g>
<g class="dsh-node" data-pick="settle" tabindex="0" role="button" aria-label="结算落盘"><circle cx="22" cy="256" r="12"/><text class="dsh-num" x="22" y="260">6</text><text class="dsh-node-label" x="42" y="261">结算落盘</text></g>
<g class="dsh-node" data-pick="close" tabindex="0" role="button" aria-label="回合收尾"><circle cx="22" cy="302" r="12"/><text class="dsh-num" x="22" y="306">7</text><text class="dsh-node-label" x="42" y="307">回合收尾</text></g>
<g class="dsh-node" data-pick="back" tabindex="0" role="button" aria-label="复位待命"><circle cx="22" cy="348" r="12"/><text class="dsh-num" x="22" y="352">8</text><text class="dsh-node-label" x="42" y="353">复位待命</text></g>
</svg>
</div>
</div>
<p class="dsh-lab-note">八个相位串起一次 turn。点节点换出那一步的实现；取消可以从任何一步切出去。</p>
</div>

### 3.2 收件箱是投影，不是队列

待处理的输入——用户的补充消息、注入的上下文、排队中的提示——放在哪儿？这是循环里最容易出错的地方。

`dsh` 的答案是：**收件箱不是队列，是会话日志的投影**（`packages/core/agent-loop/src/inbox.ts:94` 的 `inboxProjectionDefinition`）。它的折叠规则只有四条：

```ts
apply(state: InboxProjectionState, event): InboxProjectionState {
  switch (event.type) {
    case 'agent/inbox/spliced': return foldInboxSplice(state, event)
    case 'step/start':
      if (state.claim.pending.length === 0) return state
      return { ...state, claim: { ...state.claim, pending: [] } }
    case 'turn/end': { ... }
    case 'session/end-seed': { ... }
    default: return state
  }
}
```

![收件箱的折叠规则：四条事件，四种改写](figs/dsh-inbox-fold.svg)

四条规则的含义：

**`agent/inbox/spliced`** 归一化一次队列变更——插入、删除、替换都归约成这一种事件。

**`step/start` 清空已认领的输入**——这一步的输入已经被消费掉了。

**`turn/end` 把没开启步骤的认领转成中断态**——回合关了但还有没被消费的认领，说明它被中断了。

**`session/end-seed` 只继承父队列，不继承父的认领**——fork 出来的新会话继承父会话排着的消息，但不继承父会话那个回合里已经认领却没开启步骤的东西。继承「已认领未消费」会导致子会话凭空多出一段输入。

#### 认领与归还

认领的语义在 `claim()`（`packages/core/agent-loop/src/inbox.ts:201`）里：**一次取走整个 next-step 批次**，如果目标是回合边界，再追加一条排队的消息；每条认领都发一个 `agent/inbox/claimed` 事件，告诉界面「这条归这一轮了」。

```ts
claim(target: InboxTarget, turn: number): UserMessage[] {
  this.claimDiscarded = false
  const claimed = this.mutate(
    'next-step', 0, this.nextStep.length, [], false)
  if (target === 'next-turn') {
    claimed.push(...this.mutate('next-turn', 0, 1, [], false))
  }
  for (const message of claimed) {
    this.dispatch.emit('agent/inbox/claimed', { message, turn })
  }
  return claimed
}
```

与认领相对的是**归还**：`returnClaims()` 在 `turn/end` 结算之前把没开启步骤的认领还回队首，`restoreInterrupted()` 则把中断态的认领还回去。归还时还会**跳过已经在队列里的同一条消息**——避免重复入队。

被打上 `claimDiscarded` 标记的批次不会回来。取消时收件箱被清空（`clear()` 先清 next-step 再清 next-turn），那些输入就是用户明确放弃的。

写入路径的次序同样讲究（`packages/core/agent-loop/src/inbox.ts:280`）：**先做边界归一化，再落盘事件，最后才广播通知**。落盘在广播之前——先记事实，后广播。反过来做，界面就会先看到一条还没记录的消息。

:::key
「队列是投影」这个选择换来一条很硬的能力：**收件箱的状态永远能由日志重建**。进程重启、fork、换台机器继续跑，收件箱都能从日志恢复出来，而不需要额外的持久化。如果收件箱是一个真正的内存队列，重启就得单独处理「这一批输入丢了没有」。
:::

### 3.3 一次步骤的装配

认领到输入之后，驱动器做四件事，顺序固定（`packages/core/agent-loop/src/agent.ts:286` 的 `preStep`）：

**一，认领输入。** `claim(target, position.turn)` 取走整个 next-step 批次。

**二，读当前模型选择。** 没有选型直接抛错——`has no provider/model: set AgentOptions.provider and AgentOptions.model or record a model selection`。

**三，捕获工具表。** `ToolStep.capture(this.loopCtx.tools, this)` 把这一份注册表当前提供的条目冻结下来。

**四，装配系统提示。** `systemPrompt.assemble(...)` 把系统段落与工具 schema 组装成一份 `PromptAssembly`。

然后是 `agent/pre-step` 瀑布：监听器可以接受、改写或拒绝这批消息。**拒绝或改写为空**，这个回合就以「没有步骤」结束——**不消耗任何模型调用**（`packages/core/agent-loop/src/agent.ts:336`）。

瀑布的返回值是权威的：监听器返回的是「接受这批消息」还是「拒绝」，以及是否 `startsRequestSeries`（开启一个新的请求系列）。包装型监听器如果调用了 `next()`，就要把下游的决定连同 `startsRequestSeries` 一起传下去——**除非它明确要替换**。这条规矩保证了「表面替换」（工具变了、图像卸载了）与「延续同一系列」的区别不会被中间某个监听器抹掉。

这个决定的形状是显式的（`packages/core/agent-loop/src/agent.ts:60`）：`{ kind: 'reject' }` 或者 `{ kind: 'enter', messages, startsRequestSeries?, assembly }`。**`reject` 那一支不带任何消息**——被拒绝的消息不会进入历史，也不会被装配引用。想表达「这条不要，但其余要」，就得在 `enter` 里改写消息列表，而不是拒绝。

装配本身还决定**系统提示怎么写**：`PromptAssembly.systemUpdates(retry)` 区分首次与重试——首次追加全部段落，重试时只写压缩所要求的重建，且只有需要重建时才写。

#### ToolStep 冻结了什么

`ToolStep` 这条机制值得单说（`packages/core/tools/src/step.ts`）：它冻结的是「本步骤声明了哪些工具」，本步之后的调用只允许执行这些条目；**模型响应期间新增或替换的工具，下一步才生效**。被撤销的工具会让本步尚未启动的调用以 `UNKNOWN_TOOL` 失败——而不是让模型调用一个它没被声明的工具。

这条规则解决的是一个真实事故：模型在流式响应中途，系统换掉了某个工具的实现，如果模型随后按新工具的语义发起调用，而执行体却按旧语义跑，结果就不可预测。**冻结把「这一步的世界」定死在一个时刻**，代价是工具变更有一拍的延迟。

:::warn
「重试沿用同一份装配」这条有个副作用值得记住：**工具表也沿用**。如果模型第一次响应后系统换了工具，重试用的仍然是旧的那份装配——新工具要等下一次装配才生效。这不是 bug，是冻结的代价：重试必须复现第一次尝试的环境，否则「重试」就不是同一次尝试。
:::

### 3.4 冻结的历史

请求在派发前被冻结，这是整套循环里最容易被忽略、也最关键的一步（`packages/core/agent-loop/src/agent.ts:710`）：

```ts
deepFreeze(header)
const boundaryMessages = session.deriveMessages()
for (const message of boundaryMessages) {
  if (this.frozenMessages.has(message)) continue
  deepFreeze(message)
  this.frozenMessages.add(message)
}
Object.freeze(boundaryMessages)
```

三个细节：

**历史从日志推导**（`session.deriveMessages()`），不是从内存里取。上一条已经说过这是「模型可见即已记录」的实现点。

**逐条深冻结，用 `WeakSet` 记住已冻结的身份。** 目的是：**已经发出的请求，它的身份不能因为后来的变化而改变**。适配器换了、设置改了、工具表变了，已经发出去的请求必须还是原来那个。用 `WeakSet` 而不是 `Set` 是为了不阻止垃圾回收——消息对象本身不该因为被记过一次就常驻。

**先冻结再构造请求对象**，冻结之后请求对象整体也是 `Object.freeze` 的。请求里还带上 `toolHistory`（工具调用在会话里的历史），因为部分供应商的接口要求工具调用与结果成对出现在历史中。

冻结之后构造出来的请求对象长这样（`packages/core/agent-loop/src/agent.ts:715`）：

```ts
const request = markAgentLoopRequest(Object.freeze({
  ...header.config,
  messages: boundaryMessages,
  toolHistory: session.toolHistory(),
  ...header.tools !== undefined ? { tools: header.tools } : {},
  sessionId: this.session.id,
  signal,
}))
```

七样东西：**供应商配置**（来自 header）、**消息**（冻结的推导结果）、**工具历史**、**工具 schema**（可选）、**会话 id**、**取消信号**。最后那一样是活的——它是这个请求里唯一允许在派发后改变的东西，而且它是**改变的方式**（取消），不是改变的内容。

配套的还有模型选型的冻结：`provider`、`model`、`reasoningEffort` 在装配阶段定下，`agent/request` 事件只允许调整控制项，**改这三项会被直接拒绝**（`packages/core/agent-loop/src/agent.ts:617`）：

```ts
if (proposedConfig.provider !== selection.provider
  || proposedConfig.model !== selection.model) {
  throw new Error(
    `agent "${this.id}": agent/request proposed `
    + `"${proposedConfig.provider}/${proposedConfig.model}" `
    + `after step preparation fixed `
    + `"${selection.provider}/${selection.model}"; `
    + `use agent.model.select() before step preparation`,
  )
}
```

注意这条比文档描述的更硬——想换模型，必须走 `agent.model.select()`，而且要在步骤准备之前。

派发用的 prepared call 是一次性句柄：同一个 prepared call 只能派发一次，且**派发前配置发生变化会被拒绝**（`packages/llm/llm/src/index.ts:975`）。这解决的是热重载场景下的竞态：适配器换了，能力结果配到了另一个适配器上。

### 3.5 派发、重试与取消

![一次 turn 内的 step：请求、流式、工具与落盘](figs/dsh-turn-step.svg)

**重试**由 `agent/request-error` waterfall 决定：只有它明确返回「重试」，本步才重来，否则原样抛出。

![重试复现的是环境，不是流程](figs/dsh-loop-retry.svg)

重试沿用**同一份装配结果与工具表**，不重新认领输入，也不重新准入用户消息——否则同一条用户消息会在历史里出现两次。重试也不重新走一遍 `pre-step`：上一次已经裁决过这批消息了，再问一遍可能得到不同的答案。

**取消**的原因被收敛成一个联合类型（`packages/core/session/src/types.ts:181`）：`user`（用户主动停）、`parent`（父 Agent 停带走了子步骤）、`hook`（某个钩子叫停，带一句理由）、`disposed`（驱动被释放）。落盘时用的类型还多一种 `legacy`（`TurnEndCancelCause`）——那是给早期粗粒度记录补的兼容位，**没有原因的取消也被如实记下来**，而不是笼统地写成「未知」。

Node 的 fetch 会往取消 reason 上挂 `stack`，直接序列化会被 JSON 拒绝，所以落盘时只保留 `turn/end` 需要的字段（`packages/core/agent-loop/src/agent.ts:93`）。

取消时**已经启动的步骤不立即丢弃**，而是等到静止再结算；未被开启的步骤不消耗任何资源。关停顺序被写死为逆序：停机 → 释放作用域 → 排空并关闭会话写路径 → 离开注册表 → 释放簿记，所有失败收集后以 `AggregateError` 抛出，不被吞掉。

关停时还有一条容易被忽略的分支：**初始化失败时保留收件箱**。Agent 还没 ready 就被 dispose，说明它还没消费任何输入——这时候把待处理输入一起丢掉，用户的消息就无声无息地没了。实现上用 `dispose({ keepInbox: !ready })` 区分（`packages/core/agent-loop/src/index.ts:508`）。

### 3.6 失败步骤的补偿

步骤失败时，日志里可能留下一条「记了开始、但没有结果」的工具调用。这条悬空的调用会让重放卡住。

修复逻辑监听 `session/event`，收集这些悬空调用，在异常路径上补记一条 `tool/result`（`packages/core/session/src/repair.ts:105` 的 `ToolCallRecovery`）。**补记本身也失败，就抛 `AggregateError` 把两个原因都留着**——不吞掉任何一边。

补记的结果不是成功也不是失败，而是一条**明确说明「这次调用没有跑起来」的错误结果**。这样重放时，模型看到的是「工具没执行」，而不是一段缺失的上下文。

这条补偿的价值在于它承认了一个现实：**分布式系统里「已经发生但没记下来」是常态，不是异常**。把补偿写进正常路径，比指望异常路径永远不失败要现实得多。

:::tip
补偿逻辑本身也要能被验证：最省事的验证方式是**在工具执行体里主动抛错**，然后检查日志里工具调用与结果是否仍然配对。正常路径测不出来的东西，往往要靠故意制造失败才能看见。
:::


## 四、哪些地方故意不降级：宁可停住，不猜

循环里有五处不肯让步的地方。它们不是硬气，是各有各的故障要挡。

**模型选型缺失时不挑一个默认的。** 装配阶段读不到当前的 provider 与 model，直接抛错（`packages/core/agent-loop/src/agent.ts:286`）。随便补一个默认模型跑下去，故障会漂到回答质量上——那时候没人看得出是选型没配。

**步骤被否决时不消耗一次模型调用。** `agent/pre-step` 说不要，这轮就以没有步骤收尾（`packages/core/agent-loop/src/agent.ts:336`）。先把请求发出去再退回，等于为一个已经被否定的动作付了钱。

**装配之后不许改模型与 provider。** 这两项在步骤准备阶段定死，`agent/request` 事件再提就抛（`packages/core/agent-loop/src/agent.ts:617`）。改得动的话，一次请求的前后半截可能出自两个模型，而日志只看得出最后一段。

**派发之前配置变了，就不让它发。** prepared call 是一次性句柄，配置对不上直接拒绝（`packages/llm/llm/src/index.ts:975`）。发出去的是一份配置、记进日志的是另一份，这笔账后面算不清。

**Agent 还没 ready 就被释放时，输入要留着。** 这时候它没消费任何输入，待处理的那批也一并丢掉，用户的消息会无声无息地没了（`packages/core/agent-loop/src/index.ts:508`）。

## 五、代价：循环与并发的账单

### 5.1 循环的代价与并发模型

**循环很小，边界很大。** 六个文件两千行不是因为这件事简单，而是因为复杂度被推给了日志、投影与工具管线。读这套代码要先读懂源码手记第 03 篇的日志约定，否则循环里的每个 `session.append` 都只是噪音。

**重试语义要逐处读。** 重试沿用旧装配、压缩推进表面替换代、工具失败补记结果——每一条都是独立的设计决定，加起来才构成「失败时系统处在什么状态」的完整答案。

**取消是异步的。** 取消信号发出后，已经在跑的请求不会立刻停；它会等到静止。这意味着取消的延迟取决于最慢的那次调用。

**归属不等于授权。** `AsyncLocalStorage` 只能告诉你「谁发起的」，不能告诉你「凭什么允许」。后者要靠策略层自己留痕。

四类失败路径各有各的落点，混在一起就容易漏：

| 失败发生在 | 落点 | 补偿方式 |
| --- | --- | --- |
| 装配阶段（被拒绝、缺选型） | 回合关闭，没有步骤 | 不消耗模型调用 |
| 模型请求阶段 | `assistant/attempt` | 原样抛出，或由瀑布判定后重试 |
| 工具执行阶段 | `tool/call` 已在日志里 | 补记 `tool/result`，补记也失败则 `AggregateError` |
| 上下文超限 | `agent/request-error` | 裁剪或摘要推进表面替换代之后重试 |

#### 并发模型

**一个会话一个驱动，会话内串行。** `ReactLoopAgent` 每个实例持有自己的 Phase 与 AbortController，步骤内的模型请求也是串行 `await`。工具体是唯一的并行面（源码手记第 05 篇）。

跨会话之间是各自独立的 Agent，同一进程、同一事件循环。跨 agent 的因果归属靠 `AsyncLocalStorage` 建立（`packages/core/agent/src/index.ts:297`），但它**只是归属标注**——不是活性证明，也不是授权。谁发起的调用能追到，但「这次调用为什么被允许」要靠策略快照。

真正跨进程的是工具执行与子智能体：子智能体可以交给 ACP、Codex、Claude Code 等进程外后端。**Agent 循环本身不使用 worker_threads 做隔离**——全仓的 `worker_threads` 命中只在实验性包里（浏览器端预览与 inspector 桥接）。

:::note
「一个会话一个驱动、会话内串行」这个选择，代价是**同一会话内无法并行跑两个步骤**。对多数场景这是对的：模型请求本来就贵，并行两个步骤只会让上下文更乱。但如果你的场景是「一次会话里同时推进多条独立任务」，那要么开多个会话（各自驱动），要么把并行放在工具层——后者更常见，也更安全。
:::


## 六、怎么验证：循环层能注入的故障

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 拒绝的步骤不耗模型调用 | 让 `agent/pre-step` 拒绝消息 | 回合关闭且没有请求发出 |
| 工具表按步骤冻结 | 模型响应期间新增一个工具 | 本步调用不到它，下一步可以 |
| 历史不因后续变化而改变 | 派发后改配置 | 已发出的请求内容不变 |
| 重试不重复准入用户消息 | 让一次请求失败并重试 | 历史里用户消息只有一条 |
| 重试沿用同一份装配 | 让请求失败后换掉工具表 | 重试用的是旧工具表 |
| 失败步骤补齐工具结果 | 让工具执行后抛错 | 日志里工具调用与结果配对 |
| 收件箱可由日志重建 | 重启后读同一会话 | 待处理输入与重启前一致 |
| fork 不继承父的认领 | 在回合中途 fork | 子会话没有多出输入 |
| 取消后不留悬空调用 | 请求进行中取消 | 回合以中断原因关闭，无悬空结果 |

其中「重试不重复准入用户消息」和「工具表按步骤冻结」最容易被忽略：它们坏掉的时候不会报错，只会**悄悄改变模型看到的历史**，进而让整个行为变得无法解释。

## 七、还能接什么：上下文吃紧时的接法

上下文超限是绕不开的。压缩插件挂在 `agent/pre-step` 上——**在请求推导之前**判断压力；`agent/request-error` 只处理真正的上下文溢出。两者都命中后：先做可选的工具结果裁剪，再选摘要。

两条触发路径的分工值得说清楚：`pre-step` 那条是**预防**——上下文还没超，只是快满了，先裁一点；`request-error` 那条是**补救**——真的被拒绝了，才不得不处理。前者可以随时发生，后者只在特定错误码下触发。

恢复动作**在已开启的步骤内完成**，而且只有当裁剪或摘要推进了「表面替换代」时才重试；否则**原始错误保持权威**——不因为「顺手裁了点东西」就把一个真实的错误变成另一个。

被裁剪或摘要过的内容，要按普通事件写回去：首次尝试之后的那次（哪怕是重试）会清掉之前累积的系统补充，把初始系统节点换成捕获下来的指令。

## 自检清单

- [ ] 你能说清一次请求的完整次序吗：从认领输入到落盘，每一步做了什么？
- [ ] 一个步骤被拒绝时，会不会白白消耗一次模型调用？
- [ ] 工具表在一步之内是冻结的吗？中途新增的工具什么时候生效？
- [ ] 已经派发的请求，会不会因为后来的配置变化而内容改变？
- [ ] 重试时用户消息会不会被重复写进历史？
- [ ] 重试时用的是不是同一份装配？换掉的工具会不会已经生效？
- [ ] 上下文超限时，压缩发生在请求之前还是之后？重试会不会把压缩做两遍？
- [ ] 工具执行到一半失败时，日志里会不会留下悬空的调用？
- [ ] 取消一个正在跑的请求，需要多久才真正停下来？
- [ ] 待处理的输入存在哪儿？重启之后还在吗？
- [ ] fork 出来的子会话里，会不会凭空多出一段输入？

## 小结

这一篇的循环可以压成三句：**turn 拥有 step，step 拥有请求**；**收件箱是日志的投影，不是队列**；**每一步的装配与历史都在派发前冻结**。前两句划清了生命周期，第三句保证了一致性。

它最值得学的地方是**把「进行中」和「已发生」彻底分开**：在途的东西进 live 事件，发生过的东西进日志，于是重启、fork、审计全都只是同一份数据的读法。它最贵的地方是**每个失败分支都要单独处理**——重试、取消、压缩、补偿四条路径各有各的语义，加起来才是完整的失败模型。

---
title: 智能体循环的回合与步骤
desc: DeepSeek Harness 源码手记第 04 篇：一次 turn 从认领输入到收尾落盘的执行流，turn 与 step 的边界、收件箱作为日志投影、派发前的冻结，以及重试、取消与悬空调用的补偿。
date: 2026-12-13
section: 源码手记
slug: agent-loop
---

一个最小 Agent 循环只有四步：发请求、解析工具调用、执行工具、把结果塞回上下文，然后再发一次。真正难的从来不是这四步，是最后那个「再」字。

一次请求失败，重试还是放弃；重试用同一份装配，还是重新装配；上下文被压缩，压缩这一轮就生效，还是等下一轮；用户在你等待时又发来一条消息，这条消息插在哪一步。四个问题都指向同一件事：谁来规定次序。

上一篇把状态定下来了：模型看见的东西只有一份，日志说了算。这一篇讲的是在那份状态上跑起来的机器。它夹在会话日志与工具管线之间，往下读收件箱与历史，往上把请求交给模型适配器，把工具批次交给工具管线，再把结算写回日志。它不拥有状态，也不定义工具语义，只拥有次序。

`dsh` 把这层放在 `packages/core/agent-loop`，六个文件两千余行，核心是 `ReactLoopAgent`（`packages/core/agent-loop/src/agent.ts:111`）。整个目录这么小，是因为复杂度被推到了两边：状态在日志里（第 03 篇），策略在工具管线里（第 05 篇），这里只剩下「什么时候做什么」。

全文追一条执行流：认领 → 装配 → 冻结 → 派发 → 结算 → 收尾。从 `kick()` 的 `while` 进去，经 `turn/start`、`preStep` 的认领与捕获、派发前的深冻结、assistant 流的结算、工具批次的按序提交，停在 `turn/end` 的收尾原因上。失败路径也走：被 `pre-step` 拒绝、请求重试、取消、工具执行到一半失败，各看它退到哪。下一篇讲工具执行管线，模型说话留在循环里，能改到世界上的那条通道归下一篇。

## 一、循环只留次序，状态与工具都被推到别处

驱动器注册成 `ctx.agentLoop`，注册那一行顺带交代了它依赖谁：

```ts
// packages/core/agent-loop/src/index.ts:285
static inject = [
  'agents', 'sessions', 'llm', 'tools',
  'systemPrompt', 'sessionProjections', 'sessionData',
]
```

七个依赖全是服务名，没有一个是具体实现：`agents` 给身份，`sessions` 给日志，`llm` 给模型适配器，`tools` 给注册表，`systemPrompt` 给系统段落，两个投影服务给收件箱与会话视图。换成另一套实现，只要服务名还在，循环一行不用改。这是第 01 篇的「替换实现不改调用点」在这一层的落点。

六个文件各管一件事：

![循环的六个文件各管一件事](figs/dsh-loop-files.svg)

`agent.ts` 是驱动器本体，回合、步骤、装配、派发都在这里；`inbox.ts` 做收件箱的投影与写入；`assistant-stream.ts` 把一次尝试折叠成一条紧凑流和一串临时帧；`runtime-context.ts` 维护运行时上下文变量；`constants.ts` 只有几行常量；`index.ts` 把驱动器注册成 `ctx.agentLoop`（`packages/core/agent-loop/src/index.ts:284`）。

这层反复出现的五个词，后面按它们拆：

| 词 | 在这层指什么 |
| --- | --- |
| turn | 模型与工具交互的一轮；认领第一条输入之前开启，不欠任何东西之后关闭 |
| step | 一轮里的一次具体动作：一次模型调用，或一次工具执行 |
| 收件箱 | 待处理的输入；会话日志的投影，不是内存队列 |
| 认领 | 一次取走整个 next-step 批次，并发一条事件告诉界面这批归这轮 |
| 冻结 | 派发前把历史、工具表与模型选型定死，之后不再变 |

为什么次序必须单独有一层？认领、装配、冻结、派发、结算这五件事，单看每一件都不复杂，难在它们必须按同一个回合身份串起来。把次序散到调用方，等于每个入口都要重新回答「这条输入归哪一轮」「重试算不算新请求」。循环把这几个答案收进 `turn` 与 `step` 两个编号，别处只读不判。

## 二、一次 turn 从认领走到落盘

循环的外壳只有五行（`packages/core/agent-loop/src/agent.ts:271`）：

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

`turn()` 返回布尔，表示还有没有下一个回合。一个回合跑完，收件箱里还有东西，就就地再开一个；没有就退出 `while`。`finally` 做复位：把相位从 `running` 拉回 `idle`，如果等待期间有人请求唤醒、收件箱里还有待处理输入，再叫一次驱动器。异常不会穿出这个边界，失败与取消都停在这里。

驱动器当前的处境是一个显式判别联合（`packages/core/agent-loop/src/agent.ts:52`）：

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

三态而不是一个布尔量，是为了把「维护中」和「运行中」分开。维护态有自己的 `AbortController`，但不带 turn 与 step 编号，它在语义上不属于任何回合。状态只是一个布尔的话，取消信号该发给正在跑的回合还是正在做的维护，就无从判断。`abort` 挂在状态里而不是另存一个字段，也定下一条纪律：每一轮、每一个阶段用自己那份取消信号。

![turn 与 step 的嵌套：回合里可以有多个步骤](figs/dsh-loop-phase.svg)

一次 turn 里，驱动器按固定顺序做六件事：认领、装配、冻结、派发、结算、收尾。下面的交互台把它们摊成八个相位——待命与运行中是边界，装配、流式、工具批次是主体，结算、收尾、复位是后半程。点一个相位，左边换成那一步的实现；取消与补偿的落点也在图上。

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

认领发生在装配之前。回合边界先落盘，`turn/start` 在认领第一条输入之前追加（`packages/core/agent-loop/src/agent.ts:324`），随后 `claim(target, position.turn)` 取走整个 next-step 批次。认领不是从内存队列里 pop，而是往日志里写事件，再由投影折出新状态；每认领一条，发一个 `agent/inbox/claimed` 告诉界面这批归这轮。投影的细节在 3.2 拆。

装配由 `preStep` 负责（`packages/core/agent-loop/src/agent.ts:286`）。它做四件事：认领输入、读当前模型选型、捕获工具表、装配系统提示。缺选型直接抛错，错误信息就是 `agent has no provider/model`。四件事做完，再进 `agent/pre-step` 瀑布。

裁决发生在 `agent/pre-step` 瀑布里。监听器可以接受、改写或拒绝这批消息。拒绝或改写为空，回合就以零步骤结束，一次模型调用都不消耗（`packages/core/agent-loop/src/agent.ts:336`）。返回值形状是显式的（`packages/core/agent-loop/src/agent.ts:60`）：`{ kind: 'reject' }` 或者 `{ kind: 'enter', messages, startsRequestSeries?, assembly }`。`reject` 不带消息，被拒绝的内容不会进历史，也不会被装配引用；想表达「这条不要、其余要」，得在 `enter` 里改写列表。包装型监听器调用 `next()` 时，要把下游的决定连同 `startsRequestSeries` 一起传下去，除非它明确要替换。少了这一条，中间某个监听器就能把「表面替换」与「延续同一系列」的区别抹掉。

冻结在派发之前完成。历史从 `session.deriveMessages()` 推导，逐条 `deepFreeze`，数组再整体 `Object.freeze`；随后构造请求对象，把供应商配置、消息、工具历史、工具 schema、会话 id 和取消信号装进去（`packages/core/agent-loop/src/agent.ts:715`）。七样东西里只有取消信号是活的，它改变的是请求的命运，不是请求的内容。冻结为什么这么硬，3.3 单独说。

派发之后，模型返回的 chunk 帧是瞬时的，重放读不到；`assistant-stream.ts` 的 `settle()` 在真正提交时才写一条事件，并广播 `committed`（`packages/core/agent-loop/src/assistant-stream.ts:79`）。流式期间界面能看见增量，日志里只有结算后的那一条。

工具批次交给工具管线。模型要求调用工具时，`prepare()` 先创建执行体，再走 `tools/pre-execute` 瀑布，由它裁决放行与审批；工具执行体可以重叠跑，但落盘顺序必须与模型给出的一致（`packages/core/tools/src/batch.ts:139` 的 `commitReady`）。六道关口在下一篇拆，这里只记循环对它的要求：批次要么整体结算，要么留下可补偿的悬空调用。

![一次 turn 内的 step：请求、流式、工具与落盘](figs/dsh-turn-step.svg)

收尾时，回合检查自己还欠不欠东西：还有没有未结算的工具，收件箱里还有没有认领了却没开步骤的输入。不欠了才 `turn/end`。收尾原因是一个可扩展的和类型（`packages/core/session/src/types.ts:193` 的 `TurnEndReasonMap`），七种：

| 原因 | 含义 |
| --- | --- |
| `completed` | 正常走完 |
| `aborted` | 被取消，带取消原因 |
| `blocked` | 被 `agent/pre-step` 拒绝，没有消耗模型调用 |
| `error` | 失败，带结构化的失败信息 |
| `max-tokens` | 至少一步撞到了输出上限 |
| `interrupted` | 事后补的：崩溃留下未闭合的回合，恢复时补上 |
| `forked` | 只有 fork 种子才有：在切点处仍然开着的回合被补上收尾 |

七种里有两种循环自己从不发。`interrupted` 是恢复流程给崩溃留下的未闭合回合补的，`forked` 是 fork 种子构造时给切点处仍开着的回合补的。循环不发、日志里却会出现，因为补偿路径和正常运行走的是同一套事件。回合一收尾，「为什么结束」就成了一条可枚举、可查询的事实，不是一句自然语言。

相位回到 `idle`，`wakeRequested` 决定要不要立刻再开一轮。驱动器被释放时用 `dispose({ keepInbox: !ready })` 收尾（`packages/core/agent-loop/src/index.ts:508`），收件箱留不留取决于它有没有消费过输入，这一条在失败路径里展开。

## 三、四处硬约束把一步棋定死

核心链路只是把次序摆出来。真正让这条链在失败时不散架的，是四组约束：回合与步骤的所有权、收件箱的投影性质、派发前的冻结、三条失败路径各自的落点。它们彼此咬合，拆开任何一处，故障都会漂到别的地方。

### 3.1 turn 拥有 step，step 拥有请求

step 是一次模型请求加上它调的工具，有明确的 `step/start` 与 `step/end`。turn 是零个或多个 step，在认领第一条输入之前开启，直到不再欠任何东西才关闭。所有权可以压成一句：turn 拥有 step，step 拥有请求。

层级直接落在日志序号上：`turn/start` 的序号小于它包含的所有 `step/start`，`step/end` 又小于 `turn/end`。重放时不需要额外的树结构，按序号读就能还原嵌套。

这个划分挡住两类混淆。如果 step 拥有输入，一次失败的 step 就得自己决定要不要把输入还回去，重试与归还搅在一起；如果 turn 拥有请求，重试看上去就像新开了一轮，`pre-step` 会被再问一遍，用户消息可能被再认领一次。现在的划分让重试停在一个 step 内部，turn 的边界不动。

回合可以没有 step。`pre-step` 拒绝整批消息时，`turn/end` 的原因就是 `blocked`，日志里没有对应的 `step/start`。重放看到这种回合，知道它没有消耗模型调用。

代价是编号要一直对得上。恢复流程补 `interrupted`、fork 补 `forked`，都得找到那个未闭合的 turn 编号；编号错了，收尾就会挂到别的回合上。

### 3.2 收件箱是投影，不是队列

待处理输入放在哪儿，是循环里最容易写错的地方。多数实现用一个内存队列，重启时再想办法把没消费的补回来。`dsh` 把收件箱做成会话日志的投影（`packages/core/agent-loop/src/inbox.ts:94` 的 `inboxProjectionDefinition`），折叠规则只有四条：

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

`agent/inbox/spliced` 把插入、删除、替换归一成一次队列变更；`step/start` 清空已认领的输入，因为这一步已经把输入消费掉了；`turn/end` 把没开启步骤的认领转成中断态；`session/end-seed` 只继承父会话排着的消息，不继承父会话已经认领却没开步骤的那批。最后一条最容易被忽略：继承了「已认领未消费」，子会话会凭空多出一段输入。

认领的语义在 `claim()`（`packages/core/agent-loop/src/inbox.ts:201`）：一次取走整个 next-step 批次；如果目标是回合边界，再追加一条排队的消息。每认领一条，发一个 `agent/inbox/claimed`。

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

与认领相对的是归还：`returnClaims()` 在 `turn/end` 结算之前把没开步骤的认领还回队首，`restoreInterrupted()` 把中断态的认领还回去，归还时跳过队列里已有的同一条消息，避免重复入队。

写入路径的次序也定死了（`packages/core/agent-loop/src/inbox.ts:280`）：先做边界归一化，再落盘事件，最后广播通知。落盘在广播之前。反过来，界面会先看到一条日志里还没有的消息，刷新之后又消失。取消时收件箱被清空，`clear()` 先清 next-step 再清 next-turn；被打上 `claimDiscarded` 的批次不会回来，那些输入是用户明确放弃的。

代价是读收件箱状态要折日志。内存队列可以 O(1) 读长度，投影得从头 apply 一遍；会话越长，重建越慢。换来的是重启、fork、换机器都能从日志恢复，不需要给收件箱单独做持久化。真用内存队列，重启时第一件事就是判断「这一批输入丢没丢」，而这个问题没有日志就答不了。

### 3.3 冻结把这一步的世界定死

请求在派发前被冻结（`packages/core/agent-loop/src/agent.ts:710`）：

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

三个细节。历史从 `session.deriveMessages()` 推导，不从内存里取，这是「模型可见即已记录」的实现点。逐条深冻结，用 `WeakSet` 记住已冻结的身份，目的是已经发出的请求不能因为后来的变化而改变；用 `WeakSet` 而不是 `Set`，是为了不阻止垃圾回收。先冻结消息，再构造请求对象，冻结之后请求对象整体也是 `Object.freeze` 的。

请求对象长这样（`packages/core/agent-loop/src/agent.ts:715`）：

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

七样东西：供应商配置、消息、工具历史、工具 schema、会话 id、取消信号。工具历史必须带上，因为部分供应商的接口要求工具调用与结果成对出现在历史里。最后那一样取消信号是活的，它是这个请求里唯一允许在派发后改变的东西，而且它改变的是请求的命运，不是内容。

模型选型在装配阶段就定死。`agent/request` 事件只允许调整控制项，改 `provider` 或 `model` 会被直接拒绝（`packages/core/agent-loop/src/agent.ts:617`）：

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

报错里给了正确做法：想换模型，走 `agent.model.select()`，而且要在步骤准备之前。这条比文档写的更硬，原因是日志只看得到最后一段；一次请求的前后半截出自两个模型，事后没人能还原。

工具表按同样的方式冻结。`ToolStep.capture(this.loopCtx.tools, this)` 记下本步骤声明了哪些工具，本步之后的调用只允许执行这些条目（`packages/core/tools/src/step.ts`）。模型响应期间新增或替换的工具，下一步才生效；被撤销的工具会让本步尚未启动的调用以 `UNKNOWN_TOOL` 失败，而不是让模型调用一个没被声明的工具。

派发用的 prepared call 也是一次性句柄（`packages/llm/llm/src/index.ts:975`）：同一个只能派发一次，派发前配置变了会被拒绝。这挡的是热重载竞态——适配器换了，能力结果却配到了另一个适配器上。

代价是变更慢一拍。工具换了，本步还在用旧的；模型换了，得等下一次装配。重试也必须复现第一次尝试的环境，于是工具表的变更要等下一拍。这不是 bug，是冻结的定义：重试要复现的是环境，否则「重试」就不是同一次尝试。

拿掉冻结，故障会漂到最难查的地方。模型在流式响应中途，系统换掉某个工具的实现，模型按新语义发起调用，执行体却按旧语义跑；日志里两条记录都合法，结果对不上。再往后查，只能看到一次莫名其妙的工具结果。

### 3.4 重试、取消与补偿各有各的落点

失败不是一个分支，是三条语义不同的路径。混在一起处理，最后一定漏一条。

重试由 `agent/request-error` 瀑布决定：只有它明确返回「重试」，本步才重来，否则原样抛出。

![重试复现的是环境，不是流程](figs/dsh-loop-retry.svg)

重试沿用同一份装配结果与工具表，不重新认领输入，也不重新走 `pre-step`。前一条是为了同一条用户消息不在历史里出现两次，后一条是因为上一次已经裁决过这批消息，再问一遍可能得到不同答案。系统提示也分首次与重试：`PromptAssembly.systemUpdates(retry)` 首次追加全部段落，重试只写压缩要求的重建，而且只有需要重建时才写。

取消的原因收敛成一个联合类型（`packages/core/session/src/types.ts:181`）：`user` 是用户主动停，`parent` 是父 Agent 停带走了子步骤，`hook` 是某个钩子叫停并带一句理由，`disposed` 是驱动被释放。落盘用的 `TurnEndCancelCause` 还多一种 `legacy`，给早期粗粒度记录补兼容位；没有原因的取消也如实记下来，不写成「未知」。Node 的 fetch 会往取消 reason 上挂 `stack`，直接序列化会被 JSON 拒绝，所以落盘时只保留 `turn/end` 需要的字段（`packages/core/agent-loop/src/agent.ts:93`）。

取消是异步的。信号发出后，已经启动的步骤不会立刻丢弃，而是等它静止再结算；没开启的步骤不消耗任何资源。关停顺序写死为逆序：停机、释放作用域、排空并关闭会话写路径、离开注册表、释放簿记。任何一步失败都收集起来，最后以 `AggregateError` 抛出，不吞掉。

还有一条容易漏的分支：初始化失败时保留收件箱。Agent 还没 ready 就被 dispose，说明它没消费任何输入；这时候把待处理输入一起丢掉，用户的消息就无声无息地没了。实现就是 `dispose({ keepInbox: !ready })`（`packages/core/agent-loop/src/index.ts:508`）。

步骤失败时，日志里可能留下一条「记了开始、没有结果」的工具调用。悬空调用会让重放卡住。修复逻辑监听 `session/event`，收集这些调用，在异常路径上补记一条 `tool/result`（`packages/core/session/src/repair.ts:105` 的 `ToolCallRecovery`）。补记本身也失败，就抛 `AggregateError` 把两个原因都留着。补记的内容不是成功也不是失败，而是一条明确说明「这次调用没有跑起来」的错误结果；重放时模型看到的是「工具没执行」，不是一段缺失的上下文。

这条补偿承认了一个现实：已经发生但没记下来是常态，不是异常。把补偿写进正常路径，比指望异常路径永远不失败更现实。

上下文超限也在这条失败面上。压缩插件挂在 `agent/pre-step` 上，在请求推导之前判断压力，这是预防；`agent/request-error` 只处理真正的溢出，这是补救。两者的恢复动作都在已开启的步骤内完成，而且只有裁剪或摘要推进了「表面替换代」时才重试；否则原始错误保持权威。顺手裁了点东西，不等于原始错误可以被换掉。被裁剪或摘要过的内容按普通事件写回去；首次尝试之后的那次，哪怕是重试，会清掉之前累积的系统补充，把初始系统节点换成捕获下来的指令。

代价是四条路径要分别读。重试沿用旧装配、压缩推进表面替换代、取消等静止、悬空调用补结果，每一条都是独立决定，加起来才是「失败时系统处在什么状态」的完整答案。想从一处代码里读出全部，找不到。

## 四、不降级的选择，账单落在排障上

循环里有五处拿不到保证就停住。它们不是保守，每一处都对着一个具体故障。停住之后，账单落在排障上：错误更早、更近现场，但要求读代码的人知道自己在看哪一层。

| 不降级的地方 | 挡住的故障 | 停住之后的代价 |
| --- | --- | --- |
| 缺模型选型直接抛错 | 默认模型把故障漂到回答质量 | 首步就失败，配置问题当场暴露 |
| `pre-step` 拒绝不消耗模型调用 | 为已被否定的动作付一次请求 | 调用方要处理零步骤回合 |
| 装配后拒绝改 provider/model | 一次请求前后半截出自两个模型 | 换模型必须回到 `agent.model.select()` |
| prepared call 配置不符就拒发 | 发出去的配置与记下来的不是同一份 | 热重载后要重新准备整次派发 |
| 未 ready 的 Agent 释放时保留收件箱 | 用户消息无声消失 | `dispose` 的语义分成两种 |

这五处的共同点是不补默认值：配置不全就报错，裁决否定就不发请求，环境对不上就拒发。把故障留在发生的那一步，比让它漂到结果里便宜。默认值只是把错误换了个地方出现，通常还是更晚、更难查的地方。

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 循环小、边界大 | 读懂每个 `session.append` 要先懂日志约定 | 第一次排障 |
| 重试语义分散 | 失败后的状态要逐处读 | 写恢复逻辑 |
| 取消是异步的 | 停止的延迟取决于最慢的那次调用 | 用户按停止 |
| 归属不等于授权 | 知道谁发起，不知道怎么被允许 | 做审计或策略 |
| 一会话一驱动 | 同一会话不能并行两步 | 一次推进多条独立任务 |

并发模型很克制：一个会话一个驱动，会话内串行。`ReactLoopAgent` 每个实例持有自己的 `Phase` 与 `AbortController`，步骤内的模型请求也是串行 `await`。唯一的并行面是工具执行体，归工具管线管。

跨会话之间是各自独立的 Agent，同进程、同一事件循环。跨 agent 的因果归属靠 `AsyncLocalStorage` 建立（`packages/core/agent/src/index.ts:297`），但它只是归属标注，不是活性证明，也不是授权。谁发起的调用能追到，「这次调用为什么被允许」要靠策略快照。

真正跨进程的是工具执行与子智能体，子智能体可以交给 ACP、Codex、Claude Code 等进程外后端。循环本身不用 `worker_threads` 做隔离，全仓的命中只在实验性包里。

这套并发模型什么时候咬人？场景是「一次会话里同时推进多条独立任务」。这时候要么开多个会话，各自有驱动；要么把并行放到工具层。后者更常见，也更安全，因为工具层的并行有明确的结算顺序，而两个步骤并行只会让上下文更乱。

四类失败各有各的落点，混在一起就容易漏：

| 失败发生在 | 落点 | 补偿方式 |
| --- | --- | --- |
| 装配阶段（被拒绝、缺选型） | 回合关闭，没有步骤 | 不消耗模型调用 |
| 模型请求阶段 | `assistant/attempt` | 原样抛出，或由瀑布判定后重试 |
| 工具执行阶段 | `tool/call` 已在日志里 | 补记 `tool/result`，补记也失败则 `AggregateError` |
| 上下文超限 | `agent/request-error` | 裁剪或摘要推进表面替换代之后重试 |

## 五、抄三件事，再验七条不变量

把循环搬进自己的运行时，先抄三件事，再验不变量。抄错结构，后面的故障注入只会告诉你「确实坏了」，不会告诉你坏在哪。

第一件，给 turn 与 step 各一份显式身份，并让日志序号体现层级。入口是驱动器的 `turn()` 与 step 的开始、结束写入：`turn/start` 必须先于它包含的所有 `step/start`。身份不显式，重放就得靠时间戳猜嵌套。

第二件，把待处理输入做成日志投影。入口是收件箱的 `apply` 与 `claim`：插入、删除、替换归一成一种事件，认领发一条事件，归还跳过重复消息。别在投影之外再维护一个「权威队列」，两份状态迟早对不上。

第三件，派发前冻结装配，重试只复现环境。入口是 `preStep` 与 prepared call：历史从日志推导后深冻结，模型选型与工具表在装配时定死，重试不重新认领、不重走 `pre-step`。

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

其中两条最容易被忽略：重试不重复准入用户消息、工具表按步骤冻结。它们坏掉时不会报错，只会悄悄改变模型看到的历史，然后整个行为变得无法解释。补偿逻辑本身也要验证：在工具执行体里主动抛错，检查日志里工具调用与结果是否仍然配对。正常路径测不出来的东西，往往要靠故意制造失败才能看见。

验证顺序建议照执行流来：先验拒绝与冻结，再验重试与取消，最后验补偿与重建。

## 六、结语：把进行中与已发生分开

这一层的做法可以收成三条：turn 是 step 的容器，step 是请求的容器；收件箱由日志折出；每一步的装配与历史在派发前定死。前两条划清生命周期，第三条保证一致性。

循环的取舍是把「进行中」与「已发生」彻底分开。在途的东西进 live 事件，发生过的东西进日志，于是重启、fork、审计都只是同一份数据的读法。代价是每个失败分支都要单独处理：重试、取消、压缩、补偿四条路径各有各的语义，加起来才是完整的失败模型。它换来的不是代码少，而是每种失败都有确定答案。

如果你的运行时也在写 Agent 循环，有一个问题值得先回答：取消信号是挂在步骤上，还是挂在会话上？挂在会话上，一次工具调用卡住会不会把整个回合一起带走；挂在步骤上，同一会话里的其它步骤又该不该感知到这次取消。你现在选的是哪一边？

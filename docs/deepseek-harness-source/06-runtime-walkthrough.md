---
title: 一次请求的完整链路
desc: DeepSeek Harness 源码手记第 06 篇：从启动装配到回合收尾，追一次请求穿过五层所有权边界、十个环节与三种视图，重点看层与层交接时失败证据落在哪一层。
date: 2026-12-15
section: 源码手记
slug: runtime-walkthrough
---

五篇拆开读，每一篇都能自洽：内核讲注册怎么撤销，装配讲补丁怎么结算，日志讲事件怎么落盘，循环讲回合怎么推进，工具讲能力怎么放行。合起来却有一段时间没人交代：一次请求在层与层之间怎么走。哪一层先把结果交给下一层，交接失败时上一层的状态停在哪，界面上的变化对应磁盘上的哪条事件。这些问题在图和接口清单里都找不到答案。

缺的不是又一张分层图，而是五次所有权切换。配置树的拥有者从 profile 目录换成 fiber 树，事实的拥有者从 `append` 换成日志，请求的拥有者从循环换成本步冻结的装配，执行结果的拥有者从工具体换成交付顺序，界面状态的拥有者从运行时换成投影。每次切换都有一个入口函数，也都有一个失败分支。所有权没交接完，后一层看到的仍是前一层的半成品。

三个可点视图各回答一个侧面。架构给出层与所有权，流程给出环节与证据，时序给出消息与落盘次序。任何一个单独看都不完整，正文会把它们摆在一起对照，看哪一处对不上。

这篇导览追一次请求，从启动装配到回合收尾，共十个环节、四个相位。重点停在三个过界处：请求派发前的冻结、工具执行前的默认拒绝、结果广播前的落盘。前五篇讲过的机制细节只给坐标，不再展开。

## 一、五层不是分层图，是五次所有权切换

把五层画成栈很容易，难的是说清相邻两层之间交接了什么。组合层算出配置树，内核层把每一行挂成 fiber；内核层找到服务，状态层把事实写成事件；状态层记下事实，循环层把事件推成请求；循环层决定调用，能力层决定这次调用能不能落到世界。每一对相邻层之间都有一次所有权切换，切换点上各有一个入口。

<div class="dsh-lab" id="dsh-lab-arch">
<div class="dsh-lab-head"><b>动态架构图 · 五层与各自的实现入口</b><span>点一层，左边换成它的实现</span></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">

<div class="dsh-code-panel is-on" data-code="compose">
<div class="dsh-code-head"><span>组合层 · 补丁摊平成一次计算</span><em>profile.ts:857</em></div>
<pre><code>// app-boot/src/profile.ts:857
export function composeEntries(
  layers: readonly PatchOptions[][],
): EntryOptions[] {
  const flat = layers.flat()
  return applyEntryPatches(
    [], structuredClone(flat), warn).data
}</code></pre>
<p class="dsh-code-note">补丁不是逐层叠加，而是一次结算；根配置恒为空数组。</p>
</div>

<div class="dsh-code-panel" data-code="kernel">
<div class="dsh-code-head"><span>内核层 · 可回滚的注册</span><em>fiber.ts:446</em></div>
<pre><code>// vendor/cordis/src/fiber.ts:446
effect(execute, label = 'anonymous') {
  this.assertActive()
  if (this.state === FiberState.UNLOADING)
    throw new CordisError('INACTIVE_EFFECT')
  ...
}</code></pre>
<p class="dsh-code-note">撤销按注册逆序执行且只跑一次；fiber 卸载后再注册直接抛错。</p>
</div>

<div class="dsh-code-panel" data-code="state">
<div class="dsh-code-head"><span>状态层 · 事件是唯一事实源</span><em>types.ts:274</em></div>
<pre><code>// core/session/src/types.ts:274
export interface SessionEventMap {
  'turn/start': { turn: number }
  'user/message': UserMessage
  'assistant/attempt': { ... }
  'tool/call': { turn: number; step: number
    callId: ToolCallId; name: string }
  'tool/result': { ... }
}</code></pre>
<p class="dsh-code-note">日志只追加；界面历史与模型历史都是它的投影。</p>
</div>

<div class="dsh-code-panel" data-code="loop">
<div class="dsh-code-head"><span>循环层 · 认领、装配、冻结</span><em>agent.ts:286</em></div>
<pre><code>// core/agent-loop/src/agent.ts:286
private async preStep(target, position) {
  const claimed = this.inbox.claim(
    target, position.turn)
  const selection = this.model.current()
  if (selection === undefined)
    throw new Error(
      `agent "${id}" has no provider/model`)
  const toolStep =
    ToolStep.capture(this.loopCtx.tools, this)
}</code></pre>
<p class="dsh-code-note">没有模型选型就在派发前失败，错误不落到日志里。</p>
</div>

<div class="dsh-code-panel" data-code="cap">
<div class="dsh-code-head"><span>能力层 · 六个关口，默认拒绝</span><em>pipeline.ts:305</em></div>
<pre><code>// core/tools/src/pipeline.ts:305
async prepare(input) {
  const created = this.createExecution(input)
  if (created.kind !== 'ready') return created
  const gate = await this.ctx.waterfall(
    carrier, 'tools/pre-execute', exec, allow)
  const ask = gate.kind === 'ask'
    ? await this.serviceAsk(exec, gate) : gate
}</code></pre>
<p class="dsh-code-note">审批服务缺席时 serviceAsk 判拒绝，不是判放行。</p>
</div>

</div>
<div class="dsh-lab-canvas">
<div class="dsh-arch-3d">
<div class="dsh-arch-stack">
<button class="dsh-arch-layer" type="button" data-pick="compose" style="--z:0px"><span class="dsh-arch-name">组合层</span><span class="dsh-arch-sub">profile / bundle / patch</span><span class="dsh-arch-meta">源码手记第 02 篇</span></button>
<button class="dsh-arch-layer" type="button" data-pick="kernel" style="--z:-16px"><span class="dsh-arch-name">内核层</span><span class="dsh-arch-sub">ctx / effect / epoch</span><span class="dsh-arch-meta">源码手记第 01 篇</span></button>
<button class="dsh-arch-layer" type="button" data-pick="state" style="--z:-32px"><span class="dsh-arch-name">状态层</span><span class="dsh-arch-sub">事件日志 / 投影 / 持久化</span><span class="dsh-arch-meta">源码手记第 03 篇</span></button>
<button class="dsh-arch-layer" type="button" data-pick="loop" style="--z:-48px"><span class="dsh-arch-name">循环层</span><span class="dsh-arch-sub">turn / step / 冻结 / 重试</span><span class="dsh-arch-meta">源码手记第 04 篇</span></button>
<button class="dsh-arch-layer" type="button" data-pick="cap" style="--z:-64px"><span class="dsh-arch-name">能力层</span><span class="dsh-arch-sub">工具管线 / 能力缝</span><span class="dsh-arch-meta">源码手记第 05 篇</span></button>
</div>
</div>
</div>
</div>
<p class="dsh-lab-note">层序自上而下是依赖方向：上层的结果要靠下层的机制才能生效。点一层会把它抬到前面（CSS 3D 的 translateZ），左边的代码同步换成该层的实现入口。</p>
</div>

### 1.1 每层只对外交一个入口

五层的边界落在「谁拥有这份状态」上。组合层拥有配置，配置在运行时不再变；内核层拥有注册，注册随插件生死；状态层拥有事实，事实只追加；循环层拥有「现在停在哪」；能力层拥有「能不能动世界」。按这个划法，每层只向下依赖：组合算出的行要靠内核的 epoch 排顺序，内核找到的服务要靠状态的事件落盘，状态记下的事实要靠循环推成请求，循环要动的世界要靠能力的闸门放行。

| 层 | 核心机制 | 实现入口 |
| --- | --- | --- |
| 组合 | profile / bundle / patch 四层摊平 | `packages/boot/app-boot/src/profile.ts:857` |
| 内核 | ctx 代理、effect、epoch | `vendor/cordis/src/fiber.ts:446` |
| 状态 | 只追加日志、投影 seam、独占发布 | `packages/core/session/src/types.ts:274` |
| 循环 | turn / step、冻结、重试与取消 | `packages/core/agent-loop/src/agent.ts:286` |
| 能力 | 三段管线、六个关口、能力缝 | `packages/core/tools/src/pipeline.ts:305` |

点一层，左边换的不是概述，是那一层的实现入口。组合层给 `composeEntries`，四层补丁摊平成一次结算；内核层给 `effect`，所有注册的可回滚包装；状态层给 `SessionEventMap`，事件的类型全集；循环层给 `preStep`，认领、选型、冻结工具、组装提示都从这里进；能力层给 `prepare`，六个关口的第一个。入口收敛到一个函数，层与层之间的过界才是可数的。

### 1.2 依赖方向决定替换成本

依赖方向反过来，替换成本就变了。下层若回头依赖上层，换掉底层就得改上层，分层只剩命名。现在这条单向依赖让替换停在服务名上：`fs-local` 换成 `fs-sandbox`，`tool-fs` 一行不改；模型适配器换一家，循环只认 `stream`。代价是链路变深，读一个值要穿代理、穿 fiber 链、穿作用域，插件树越深，热路径越慢。

![五层的平面版：依赖方向自上而下](figs/dsh-walk-layers.svg)

平面的准确关系比三维的空间感更有用：上层的结果要靠下层的机制才生效，下层从不反过来依赖上层。这套实现能被逐层替换，靠的就是这条方向。三维图只是把「谁盖住谁」显影出来，权威表述仍是表格与文字。

## 二、一次请求的十个环节

启动装配只决定机器长什么样，请求跑起来是另一条线。十个环节从补丁摊平开始，到回合收尾结束；前三个环节把「要发什么」定死，中间两个环节让模型与世界往返，最后三个环节把发生过的事写成事实。

<div class="dsh-lab" id="dsh-lab-flow">
<div class="dsh-lab-head"><b>动态流程图 · 一次模型请求的十个环节</b><span>点节点，左边换成这一步的实现</span><button class="dsh-lab-play" type="button" data-paused="0">暂停动画</button></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">

<div class="dsh-code-panel is-on" data-code="s1">
<div class="dsh-code-head"><span>1 启动装配 · 摊平补丁</span><em>profile.ts:857</em></div>
<pre><code>// app-boot/src/profile.ts:857
export function composeEntries(
  layers: readonly PatchOptions[][],
): EntryOptions[] {
  const flat = layers.flat()
  return applyEntryPatches(
    [], structuredClone(flat), warn).data
}</code></pre>
<p class="dsh-code-note">四层补丁被摊平成一次结算，配置树即运行时拓扑。</p>
</div>

<div class="dsh-code-panel" data-code="s2">
<div class="dsh-code-head"><span>2 开启回合 · 边界先落盘</span><em>agent.ts:324</em></div>
<pre><code>// core/agent-loop/src/agent.ts:324
this.session.append('turn/start', { turn })</code></pre>
<p class="dsh-code-note">回合在认领第一条输入之前就开启，先定边界再谈内容。</p>
</div>

<div class="dsh-code-panel" data-code="s3">
<div class="dsh-code-head"><span>3 认领输入 · 收件箱是投影</span><em>inbox.ts:201</em></div>
<pre><code>// core/agent-loop/src/inbox.ts:201
claim(target: InboxTarget, turn: number) {
  const claimed = this.mutate(
    'next-step', 0, this.nextStep.length,
    [], false)
  ...
}</code></pre>
<p class="dsh-code-note">一次取走整个 next-step 批次；输入离开收件箱，但仍在日志里。</p>
</div>

<div class="dsh-code-panel" data-code="s4">
<div class="dsh-code-head"><span>4 装配请求 · 三件事定死</span><em>agent.ts:286</em></div>
<pre><code>// core/agent-loop/src/agent.ts:286
const toolStep = ToolStep.capture(
  this.loopCtx.tools, this)
const assembly =
  await this.loopCtx.systemPrompt.assemble({
    ...assembleContextFor(this, signal),
    modelSelection: selection, toolStep })
</code></pre>
<p class="dsh-code-note">没有模型选型就抛错；工具表在这一步冻结。</p>
</div>

<div class="dsh-code-panel" data-code="s5">
<div class="dsh-code-head"><span>5 冻结历史 · 历史来自投影</span><em>agent.ts:710</em></div>
<pre><code>// core/agent-loop/src/agent.ts:710
const boundary = session.deriveMessages()
for (const message of boundary) {
  if (this.frozenMessages.has(message))
    continue
  deepFreeze(message)
  this.frozenMessages.add(message)
}</code></pre>
<p class="dsh-code-note">冻结之后，已发出的请求身份不再随后续变化而改变。</p>
</div>

<div class="dsh-code-panel" data-code="s6">
<div class="dsh-code-head"><span>6 流式返回 · 结算才持久</span><em>assistant-stream:79</em></div>
<pre><code>// core/agent-loop/src/assistant-stream.ts:79
settle(eventType, append) {
  const seq = append()
  this.emit({ type: 'end', outcome: {
    kind: 'committed', eventType, seq } })
}</code></pre>
<p class="dsh-code-note">落盘成功才广播「结束」；失败时广播的是「放弃」。</p>
</div>

<div class="dsh-code-panel" data-code="s7">
<div class="dsh-code-head"><span>7 工具批次 · 结果按序提交</span><em>pipeline.ts:305</em></div>
<pre><code>// core/tools/src/pipeline.ts:305
async prepare(input) {
  const created = this.createExecution(input)
  if (created.kind !== 'ready') return created
  const gate = await this.ctx.waterfall(
    carrier, 'tools/pre-execute', exec, allow)
  ...
}
// dispatch 跑 execute 环绕层，complete 落盘</code></pre>
<p class="dsh-code-note">pre-execute 裁决放行与审批，守卫短路，execute 环绕执行。</p>
</div>

<div class="dsh-code-panel" data-code="s8">
<div class="dsh-code-head"><span>8 结算落盘 · 成对且有序</span><em>batch.ts:139</em></div>
<pre><code>// core/tools/src/batch.ts:139
const commitReady =
  async (): Promise&lt;void&gt; =&gt; {
    ...
  }</code></pre>
<p class="dsh-code-note">工具体可以并行，但提交只能按模型给出的槽位顺序推进。</p>
</div>

<div class="dsh-code-panel" data-code="s9">
<div class="dsh-code-head"><span>9 投影回界面 · 界面读快照</span><em>projection:520</em></div>
<pre><code>// session-projection/src/index.ts:520
snapshot(session: Session, keys?) {
  const view = session.readonlyView()
  return this.snapshotData(view, keys)
}</code></pre>
<p class="dsh-code-note">界面不持有运行时状态，它读的是投影单元的状态。</p>
</div>

<div class="dsh-code-panel" data-code="s10">
<div class="dsh-code-head"><span>10 回合收尾 · 七种原因</span><em>types.ts:193</em></div>
<pre><code>// core/session/src/types.ts:193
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
<p class="dsh-code-note">收尾原因是一个可扩展的和类型，不是自由文本。</p>
</div>

</div>
<div class="dsh-lab-canvas">
<svg class="dsh-flow-svg" viewBox="0 0 240 470" role="img" aria-label="从启动装配到回合收尾的十个环节">
<path class="dsh-route" id="dsh-route" d="M 22,26 L 22,440"/>
<path class="dsh-route-flow" d="M 22,26 L 22,440"/>
<circle class="dsh-runner" r="4.5"><animateMotion dur="22s" repeatCount="indefinite" rotate="auto"><mpath href="#dsh-route" xlink:href="#dsh-route"/></animateMotion></circle>
<g class="dsh-node" data-pick="s1" tabindex="0" role="button" aria-label="第 1 步 启动装配"><circle cx="22" cy="26" r="12"/><text class="dsh-num" x="22" y="30">1</text><text class="dsh-node-label" x="42" y="31">启动装配</text></g>
<g class="dsh-node" data-pick="s2" tabindex="0" role="button" aria-label="第 2 步 开启回合"><circle cx="22" cy="72" r="12"/><text class="dsh-num" x="22" y="76">2</text><text class="dsh-node-label" x="42" y="77">开启回合</text></g>
<g class="dsh-node" data-pick="s3" tabindex="0" role="button" aria-label="第 3 步 认领输入"><circle cx="22" cy="118" r="12"/><text class="dsh-num" x="22" y="122">3</text><text class="dsh-node-label" x="42" y="123">认领输入</text></g>
<g class="dsh-node" data-pick="s4" tabindex="0" role="button" aria-label="第 4 步 装配请求"><circle cx="22" cy="164" r="12"/><text class="dsh-num" x="22" y="168">4</text><text class="dsh-node-label" x="42" y="169">装配请求</text></g>
<g class="dsh-node" data-pick="s5" tabindex="0" role="button" aria-label="第 5 步 冻结历史"><circle cx="22" cy="210" r="12"/><text class="dsh-num" x="22" y="214">5</text><text class="dsh-node-label" x="42" y="215">冻结历史</text></g>
<g class="dsh-node" data-pick="s6" tabindex="0" role="button" aria-label="第 6 步 流式返回"><circle cx="22" cy="256" r="12"/><text class="dsh-num" x="22" y="260">6</text><text class="dsh-node-label" x="42" y="261">流式返回</text></g>
<g class="dsh-node" data-pick="s7" tabindex="0" role="button" aria-label="第 7 步 工具批次"><circle cx="22" cy="302" r="12"/><text class="dsh-num" x="22" y="306">7</text><text class="dsh-node-label" x="42" y="307">工具批次</text></g>
<g class="dsh-node" data-pick="s8" tabindex="0" role="button" aria-label="第 8 步 结算落盘"><circle cx="22" cy="348" r="12"/><text class="dsh-num" x="22" y="352">8</text><text class="dsh-node-label" x="42" y="353">结算落盘</text></g>
<g class="dsh-node" data-pick="s9" tabindex="0" role="button" aria-label="第 9 步 投影回界面"><circle cx="22" cy="394" r="12"/><text class="dsh-num" x="22" y="398">9</text><text class="dsh-node-label" x="42" y="399">投影回界面</text></g>
<g class="dsh-node" data-pick="s10" tabindex="0" role="button" aria-label="第 10 步 回合收尾"><circle cx="22" cy="440" r="12"/><text class="dsh-num" x="22" y="444">10</text><text class="dsh-node-label" x="42" y="445">回合收尾</text></g>
</svg>
</div>
</div>
<p class="dsh-lab-note">光点沿路径走一遍是十步；点节点换出那一步的实现。动画只用来记次序，判定依据在左边的代码里。</p>
</div>

十步的顺序是：启动装配、开启回合、认领输入、装配请求、冻结历史、流式返回、工具批次、结算落盘、投影回界面、回合收尾。第 1 步还没有会话，只有配置树；第 2 步先写 `turn/start` 再认领输入；第 4 步读模型选型并捕获工具表；第 5 步从 `deriveMessages()` 取历史并逐条深冻结；第 6 步落盘成功才广播结束；第 7 步过 `tools/pre-execute`；第 8 步按模型给的顺序提交结果；第 9 步界面读投影快照；第 10 步用七种原因之一关闭回合。

### 2.1 四个相位决定证据

| 相位 | 环节 | 产出物 | 失败后谁接手 |
| --- | --- | --- | --- |
| 启动期 | 1 装配 | 配置树 | 无，进程不进入运行态 |
| 输入期 | 2 开回合、3 认领 | 回合边界与输入 | 回合以 `aborted` 关闭 |
| 准备期 | 4 装配、5 冻结 | 不可变的请求 | 步骤不发出，无请求 |
| 交互期 | 6 流式到 10 收尾 | 已发生的事实 | 补偿逻辑补齐日志 |

相位切法的用处是回答「失败之后手上还剩什么」。第 1 步失败时没有会话日志，排查对象是配置和退出码；第 2 步之后日志开始有内容，任何故障都能靠事件复原现场。准备期失败只需要关掉步骤，因为请求还没发出去；交互期失败要补偿，因为世界已经被改动过。

![一次 turn 的三个相位](figs/dsh-walk-timeline.svg)

相位之间不重叠，前一个的产物是后一个的输入。这条性质让「在哪一步失败」有确定答案：失败落在哪个相位，就由哪个相位的补偿逻辑接手。启动期没有补偿逻辑，因为还没有会话可补偿；准备期的失败只需要关步骤，因为它还没发过请求；只有交互期需要真正的补偿，因为那时世界已经被改动过了。

### 2.2 冻结把一次尝试定死

第 5 步冻结的不是一个对象，是一次尝试的身份。模型选型、工具表、系统提示、消息历史都在派发前定死；第 7 步的工具批次、第 8 步的落盘读的都是这份冻结结果。两条看起来任性的规则由此而来：重试沿用同一份装配，否则「重试」不再是同一次尝试；模型响应期间新增的工具要等下一步才生效，因为本步的工具集已经在第 4 步捕获。

冻结的代价是延迟一拍。工具在流式响应中途被换掉，本步尚未启动的调用会以 `UNKNOWN_TOOL` 失败，而不是让模型按新语义调用旧执行体。这个失败比「结果不可预测」好查，但它确实让工具变更不能即时生效。重试也沿用旧工具表，新工具要等下一次装配。

工具批次还有一条顺序约束。工具体可以重叠执行，提交却必须按模型给出的顺序推进；`commitReady` 只跨连续槽位前进（`packages/core/tools/src/batch.ts:139`）。五个互不相干的调用可以并行，但某个槽位没就绪，后面的结果就得等。顺序被保住，代价是尾部等待。

![执行可以乱，落盘不能乱](figs/dsh-walk-parallel.svg)

## 三、写日志先于告诉别人

流程视图给出次序，时序视图给出收件人。一次 turn 里有五方：界面、循环、日志、模型、工具。界面把输入递给循环，循环先向日志报 `turn/start`，再向模型发请求；模型回临时帧，循环结算成持久消息；循环向工具要执行，工具把调用与结果报给日志；日志把投影快照交给界面；最后循环向日志报收尾原因。

<div class="dsh-lab" id="dsh-lab-seq">
<div class="dsh-lab-head"><b>动态时序图 · 谁跟谁说话</b><span>点一条消息，左边换成它的发出点</span><button class="dsh-lab-play" type="button" data-paused="0">暂停动画</button></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">

<div class="dsh-code-panel is-on" data-code="m1">
<div class="dsh-code-head"><span>用户输入 · 界面递进消息</span><em>index.ts:285</em></div>
<pre><code>// core/agent-loop/src/index.ts:285
inject(message: UserMessage) {
  this.inbox.mutate('next-step',
    this.nextStep.length, 0, [message], false)
}</code></pre>
<p class="dsh-code-note">输入不是直接进循环，而是进收件箱这个投影。</p>
</div>

<div class="dsh-code-panel" data-code="m2">
<div class="dsh-code-head"><span>开回合 · 循环报边界</span><em>agent.ts:324</em></div>
<pre><code>// core/agent-loop/src/agent.ts:324
this.session.append('turn/start', { turn })</code></pre>
<p class="dsh-code-note">回合边界先落盘，再去认领输入。</p>
</div>

<div class="dsh-code-panel" data-code="m3">
<div class="dsh-code-head"><span>冻结请求 · 发一份定死的请求</span><em>agent.ts:710</em></div>
<pre><code>// core/agent-loop/src/agent.ts:710
const boundary = session.deriveMessages()
for (const message of boundary) {
  deepFreeze(message)
  this.frozenMessages.add(message)
}</code></pre>
<p class="dsh-code-note">请求发出时，工具表、模型选型、系统提示都已定死。</p>
</div>

<div class="dsh-code-panel" data-code="m4">
<div class="dsh-code-head"><span>流式片段 · 模型回临时帧</span><em>assistant-stream:79</em></div>
<pre><code>// core/agent-loop/src/assistant-stream.ts:79
settle(eventType, append) {
  const seq = append()
  this.emit({ type: 'end', outcome: {
    kind: 'committed', eventType, seq } })
}</code></pre>
<p class="dsh-code-note">chunk 帧是瞬时的，重放读不到；结算才是持久事实。</p>
</div>

<div class="dsh-code-panel" data-code="m5">
<div class="dsh-code-head"><span>工具调用 · 向工具要执行</span><em>pipeline.ts:421</em></div>
<pre><code>// core/tools/src/pipeline.ts:421
async dispatch(exec) {
  const carrier =
    scopeTarget(this.tools, exec.agent)
  return this.ctx.waterfall(
    carrier, 'tools/execute',
    exec, exec.impl.execute)
}</code></pre>
<p class="dsh-code-note">真正被调用的工具体在最内层，外面还套着环绕层。</p>
</div>

<div class="dsh-code-panel" data-code="m6">
<div class="dsh-code-head"><span>调用与结果 · 报给日志两次</span><em>batch.ts:139</em></div>
<pre><code>// core/tools/src/batch.ts:139
const commitReady =
  async (): Promise&lt;void&gt; =&gt; {
    ...
  }
// tool/call 开始时记，tool/result 提交时记</code></pre>
<p class="dsh-code-note">两条事件指回同一次调用，未启动的调用补合成结果。</p>
</div>

<div class="dsh-code-panel" data-code="m7">
<div class="dsh-code-head"><span>投影快照 · 交给界面</span><em>projection:520</em></div>
<pre><code>// session-projection/src/index.ts:520
snapshot(session: Session, keys?) {
  const view = session.readonlyView()
  return this.snapshotData(view, keys)
}</code></pre>
<p class="dsh-code-note">界面读的是 fold 出来的快照，不读运行时对象。</p>
</div>

<div class="dsh-code-panel" data-code="m8">
<div class="dsh-code-head"><span>回合收尾 · 报出原因</span><em>types.ts:193</em></div>
<pre><code>// core/session/src/types.ts:193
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
<p class="dsh-code-note">「这一轮为什么结束」有确定答案，不需要猜。</p>
</div>

</div>
<div class="dsh-lab-canvas">
<svg class="dsh-seq-svg" viewBox="0 0 240 380" role="img" aria-label="一次 turn 里循环、日志、模型、工具、界面之间的消息次序">
<defs>
<marker id="dsh-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
<path d="M 0 0 L 10 5 L 0 10 z" fill="var(--brand)"/>
</marker>
</defs>
<rect class="dsh-seq-box" x="2" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="24" y="20">界面</text>
<rect class="dsh-seq-box" x="50" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="72" y="20">循环</text>
<rect class="dsh-seq-box" x="98" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="120" y="20">日志</text>
<rect class="dsh-seq-box" x="146" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="168" y="20">模型</text>
<rect class="dsh-seq-box" x="194" y="6" width="44" height="20" rx="5"/>
<text class="dsh-seq-part" x="216" y="20">工具</text>
<line class="dsh-seq-life" x1="24" y1="28" x2="24" y2="360"/>
<line class="dsh-seq-life" x1="72" y1="28" x2="72" y2="360"/>
<line class="dsh-seq-life" x1="120" y1="28" x2="120" y2="360"/>
<line class="dsh-seq-life" x1="168" y1="28" x2="168" y2="360"/>
<line class="dsh-seq-life" x1="216" y1="28" x2="216" y2="360"/>
<g class="dsh-msg-group" data-pick="m1" tabindex="0" role="button" aria-label="用户输入">
<text class="dsh-msg-label" x="48" y="52">用户输入</text>
<line id="dsh-sm-m1" class="dsh-msg dsh-msg-dash" x1="24" y1="58" x2="72" y2="58" marker-end="url(#dsh-arr)"/>
</g>
<g class="dsh-msg-group" data-pick="m2" tabindex="0" role="button" aria-label="开回合">
<text class="dsh-msg-label" x="96" y="90">开回合</text>
<line id="dsh-sm-m2" class="dsh-msg dsh-msg-dash" x1="72" y1="96" x2="120" y2="96" marker-end="url(#dsh-arr)"/>
</g>
<g class="dsh-msg-group" data-pick="m3" tabindex="0" role="button" aria-label="冻结请求">
<text class="dsh-msg-label" x="120" y="128">冻结请求</text>
<line id="dsh-sm-m3" class="dsh-msg dsh-msg-dash" x1="72" y1="134" x2="168" y2="134" marker-end="url(#dsh-arr)"/>
</g>
<g class="dsh-msg-group" data-pick="m4" tabindex="0" role="button" aria-label="流式片段">
<text class="dsh-msg-label" x="120" y="166">流式片段</text>
<line id="dsh-sm-m4" class="dsh-msg dsh-msg-back dsh-msg-dash" x1="168" y1="172" x2="72" y2="172" marker-end="url(#dsh-arr)"/>
</g>
<g class="dsh-msg-group" data-pick="m5" tabindex="0" role="button" aria-label="工具调用">
<text class="dsh-msg-label" x="144" y="204">工具调用</text>
<line id="dsh-sm-m5" class="dsh-msg dsh-msg-dash" x1="72" y1="210" x2="216" y2="210" marker-end="url(#dsh-arr)"/>
</g>
<g class="dsh-msg-group" data-pick="m6" tabindex="0" role="button" aria-label="调用结果">
<text class="dsh-msg-label" x="168" y="242">调用结果</text>
<line id="dsh-sm-m6" class="dsh-msg dsh-msg-back dsh-msg-dash" x1="216" y1="248" x2="120" y2="248" marker-end="url(#dsh-arr)"/>
</g>
<g class="dsh-msg-group" data-pick="m7" tabindex="0" role="button" aria-label="投影快照">
<text class="dsh-msg-label" x="72" y="280">投影快照</text>
<line id="dsh-sm-m7" class="dsh-msg dsh-msg-back dsh-msg-dash" x1="120" y1="286" x2="24" y2="286" marker-end="url(#dsh-arr)"/>
</g>
<g class="dsh-msg-group" data-pick="m8" tabindex="0" role="button" aria-label="回合收尾">
<text class="dsh-msg-label" x="96" y="318">回合收尾</text>
<line id="dsh-sm-m8" class="dsh-msg dsh-msg-dash" x1="72" y1="324" x2="120" y2="324" marker-end="url(#dsh-arr)"/>
</g>
<circle class="dsh-seq-dot" r="3.4"><animateMotion dur="3.4s" begin="0.6s" repeatCount="indefinite"><mpath href="#dsh-sm-m3" xlink:href="#dsh-sm-m3"/></animateMotion></circle>
<circle class="dsh-seq-dot" r="3.4"><animateMotion dur="3.4s" begin="1.9s" repeatCount="indefinite"><mpath href="#dsh-sm-m5" xlink:href="#dsh-sm-m5"/></animateMotion></circle>
<circle class="dsh-seq-dot" r="3.4"><animateMotion dur="3.4s" begin="3.2s" repeatCount="indefinite"><mpath href="#dsh-sm-m6" xlink:href="#dsh-sm-m6"/></animateMotion></circle>
</svg>
</div>
</div>
<p class="dsh-lab-note">实线是循环主动发出的，虚线是回给循环的。点一条消息，左边换成它的发出点；两个圆点沿请求、工具调用与结果三条消息往返。</p>
</div>

这条次序里有一条硬规则：要持久化的事实，先写日志，再告诉别人。第 6 步的 `settle()` 先 `append()` 拿 `seq`，成功后才广播 `committed`；第 8 步先提交 `tool/result`，第 9 步才把快照交给界面。没有任何一条消息是界面先拿到、磁盘后补上。

### 3.1 失败时广播什么

`settle()` 里只要 `append()` 失败，结果就落到 `abandon()`：界面看到「放弃」，而不是「结束」。这条分支挡的是一类假象——界面已经收尾，日志里却没有对应事件。进程若死在写盘之前，chunk 全留在内存，重放时不会多出一轮模型从未完成的输出。

工具侧同理。`tool/call` 在调用开始时记，`tool/result` 在提交时记，两条事件用来源序号互相指回。取消时已启动的调用等到静止再结算，未启动的补一条合成结果。日志里不会出现「调用了但没结果」的悬空状态，重放时模型看到的是一段完整历史。

### 3.2 代价是每一步多一次 IO

先落盘再广播不是免费的。界面的收尾时间取决于 `append()` 的返回时间：磁盘慢，它就慢；`append()` 阻塞，它也跟着停。每一步都多一次写入，每个工具结果都要等提交器推进。这套实现选择宁可晚说「结束」，也不说一个日志里没有的「结束」。

反过来做呢：先把结束帧发出去，再落盘。进程在这两步之间死掉，界面已经显示收尾，日志里却什么都没有；重启重放，那一轮根本不存在。更隐蔽的一种是落盘失败、结束帧照发，用户以为消息保存了，下一次请求却读不到。

## 四、三个视图各自的盲区

三个视图看的是同一件事的三个切面：架构是空间，流程是时间轴，时序是消息流。它们能互相对上，导览才没有画错。对不上时，先别改图，先看是哪个视图缺了维度。

| 关心的问题 | 架构视图 | 流程视图 | 时序视图 |
| --- | --- | --- | --- |
| 谁在哪一层 | 五层栈，层序即依赖方向 | 十步分别落在哪一层 | 五个参与方各属于哪一层 |
| 先后次序 | 看不出 | 十步的主线 | 消息的往返与交错 |
| 消息发给谁 | 看不出 | 只标出步骤归属 | 谁向谁发、实线还是虚线 |
| 落盘在哪一步 | 看不出 | 第 8 步 | 「调用与结果」那条消息 |
| 出错时证据在哪 | 只有层，没有证据 | 相位决定证据多少 | 消息落在日志的哪个域 |

架构图说不出先后。它只有空间，没有时间；五层按依赖排开，但一次请求先经过哪一层、后经过哪一层，图上没有。流程视图说不出消息发给谁。第 8 步「结算落盘」在流程图上是一格，在时序图上却是 `tool/call` 与 `tool/result` 两条消息分别落盘。时序图说不出层次。日志与工具都是参与者，谁也不比谁高；谁拥有状态、谁能替换谁，图上读不出来。

三维和动画也不是论证。纵深要靠直觉读，「哪一层压在哪一层之上」需要看几眼才建立映射，而且一次只能展开一层；光点走过十步、圆点沿消息往返，只帮人记住次序，判定依据仍在左边的代码里。动画读得快也忘得快，别拿它当证据。分层关系的权威表述还是表格与文字。

导览会过期。组件里的坐标、层数、十步的名字，都是从源码里抄的快照；源码改了，页面不会自动跟着改。这篇按路径讲，路径一改，十个环节的名字与顺序就全要跟着改，所以它是整组里最容易过期的一篇。复核的判据很简单：点开每个环节的源码坐标，看那段代码还在不在原地。

## 五、照着源码复核这张导览

图上画的每一步，都对应源码里的一次调用或一次落盘。第 4 步的 `ToolStep.capture`、第 5 步的 `deriveMessages`、第 8 步的 `commitReady` 都能直接搜到，不是示意。坐标是图和源码之间唯一的连接点；没有坐标，图就是插图，有了坐标，图才是索引。

导览本身也要能被验：每个环节都应该有一个能注入的故障，验证它确实在那个位置发生。

| 要验的环节 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 1 启动装配 | 写一份不合 schema 的补丁 | 插件启动前被拒，错误指向那一行 |
| 2 开启回合 | 让 `agent/pre-step` 拒绝消息 | 回合关闭，且没有请求发出 |
| 3 认领输入 | 重启后读同一会话 | 待处理输入与重启前一致 |
| 4 装配请求 | 模型响应期间新增一个工具 | 本步调用不到它，下一步可以 |
| 5 冻结历史 | 派发后改配置 | 已发出的请求内容不变 |
| 6 流式返回 | 让请求失败 | 历史里没有那次内容，只有 `assistant/attempt` |
| 7 工具批次 | 摘掉审批服务 | 调用被拒，原因指向能力缺失 |
| 8 结算落盘 | 让两个工具反序返回 | 日志里结果仍是模型给的顺序 |
| 9 投影回界面 | 重启后读投影 | 界面状态与重启前一致 |
| 10 回合收尾 | 在 turn 中途 fork | 子会话里那个回合有 `forked` 原因的收尾 |

这张表与前五篇的验证表排列方式不同。前五篇按层分组，同一张表里的不变量属于同一层；这张按路径排列，同一行里的不变量分属不同层。好处是能直接问「这条不变量离谁最近」，代价是同一层的多个不变量被拉开距离，看不出它们之间的关系。

验证顺序按路径走。先在启动期注入配置错误，成本最低、证据最少；再在交互期注入工具失败，成本最高、证据最全。反过来做，通常会得到一堆「看起来像别的问题」的现象。每一行都要能单独失败；如果某一步失败后系统进入无法描述的状态，这条路径就不可验证。

没有 JavaScript 时三个视图照样能读：代码面板默认全部展开，图和代码按上下顺序读。脚本只做三件事：面板与图元联动、选中项高亮、流程图动画暂停。图上的节点可聚焦，回车即切换。

## 六、结语：运行时的形状在过界处

这套运行时的真实形状不在接口清单里，也不在类图里，而在五次所有权切换和十个环节的交接顺序里。每一层只对外交一个入口，每一次交接都有一个失败分支，每一个持久事实都先落盘再广播。三件事合起来，才撑得住「任何时刻都能从持久化状态重建模型看见的东西」。

三个取舍撑起这条路径：已经发生的不能改写，所以冻结；没配好的不能生效，所以 fail-closed；发生过的必须找得回来，所以先写日志。三者都让系统更慢、更容易报错、多写一次 IO，也都把故障从「结果不对」拉回「启动失败」或「明确的拒绝」。这套实现宁可停住，也不猜。

如果你的运行时也在处理一次请求的完整路径，有一个问题值得先回答：界面先知道，还是磁盘先知道？前者让交互更跟手，后者让重启后的世界还能对上。你的系统现在选的是哪一边，切换点又在哪个函数里？

---
title: 一次请求的完整链路
desc: DeepSeek Harness 源码手记第 06 篇：一次请求的动态导览：架构、流程、时序三个可点视图，左边是实现代码，右边是交互图，把一次请求的十个环节连起来。
date: 2026-12-15
section: 源码手记
slug: runtime-walkthrough
---

> **接哪条线**：前五篇把运行时拆开讲过：内核机制、装配、状态、循环、能力缝。这一篇把它合起来——一次模型请求从启动装配到回合收尾，依次穿过哪几层、每层做了什么、在哪一步可以被拒绝。
>
> **读完能回答**：一次请求穿过哪五层，每层的边界落在「谁拥有这份状态」的哪个切换点上；十个环节分成哪四个相位，相位决定故障之后你手上还剩多少证据；界面看到过的每件事，日志里为什么一定有一条对应的事实。
>
> **下一篇**：第二辑从第 07 篇开始。第一辑讲的是运行时有哪些对象、怎么组成；第二辑顺着一次请求的流向走——请求怎么发出去、模型让工具做的事在哪儿执行、人怎么介入。

## 一、这一层解决什么问题：把前五篇叠起来走一遍

拆开讲有个代价：每一篇都合情合理，但没有人告诉你它们**怎么咬合**。装配完的那棵树，跑起来的时候是一个请求在五层之间来回穿——哪一层先谁后、哪一步落盘、哪一步可以被拒绝，拆开看是看不出来的。

所以这一篇换三个视图。

**架构图**把运行时按依赖方向摆成五层：组合层在最上，往下是内核层、状态层、循环层，最下面是能力层。点一层，那层从栈里浮到前面，**左边的代码同时换成这一层的实现入口**。

**流程图**是一次请求的十个环节，一个光点沿着路径走，走过谁谁亮起；点节点，左边换成这一步的源码。

**时序图**是一次 turn 里的消息次序：循环、日志、模型、工具、界面五方，谁向谁发了什么。点一条消息，左边换成那条消息的发出点。

三个视图各自回答一个问题，缺一不可：架构图回答**谁在哪一层**，流程图回答**次序**，时序图回答**谁跟谁说话**。只看架构图会以为「装配 → 日志 → 循环 → 工具」是一条直线；只看流程图会以为每一步都在同一个抽象层上；只看时序图会以为消息就是事件本身，看不出事件在磁盘上的先后。

:::key
这一篇想立的判断只有一条：**一个 Agent 运行时的真实形状，既不在它的接口清单里，也不在它的类图里，而在「一次请求依次穿过哪几层、每一步留下什么」的顺序里**。前五篇给的是每一层的内部构造，这一篇给的是层与层之间的过界——那才是「实现」最难讲清的部分。
:::

图右代码左的排布不是装饰。源码手记这类文章最容易滑向两种失败：一种是只贴代码，读者不知道这段代码在整条路径的哪个位置；另一种是只画图，图成了插画。**把两样东西绑在一起，点哪个就换哪个**，图才变成索引而不是插图。

这一篇不重复前五篇的机制细节。凡是能在前五篇里查到答案的，这里只给坐标；只有「跨层的过界」才展开讲。

## 二、词汇：这一篇自己的坐标

这篇不讲新机制，它讲的是怎么读机制。跨篇的词——`turn`、`step`、投影、工具——在[术语表](/categories/deepseek-harness/glossary/)里有条目，这里只讲这篇自己发明的五个坐标。

| 词 | 一句话 |
| --- | --- |
| 层 | 按依赖方向摆开的一组机制；上层的结果要靠下层的机制才生效 |
| 环节 | 一次请求上的一步；十个环节分属四个相位 |
| 相位 | 一段连续的环节；相位之间不重叠，前一个的产物是后一个的输入 |
| 证据 | 失败之后还能拿到的东西；启动期没有会话日志，交互期什么都有 |
| 坐标 | 环节在源码里的落点，一个函数名；图与源码之间唯一的连接点 |

第三章按「架构 → 流程 → 相位 → 时序 → 对表」的顺序走一遍。

## 三、它怎么工作：一次请求的三个视图

### 3.1 架构视图：五层各自由谁实现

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

#### 五层的边界落在「谁拥有这份状态」上

五层不是随手划的：**每一层的边界都落在一个「谁拥有这份状态」的切换点上**。组合层拥有配置，配置在运行时不再变；内核层拥有注册，注册随插件生死；状态层拥有事实，事实只追加；循环层拥有「现在停在哪」；能力层拥有「能不能动世界」。

按这个划法，**每一层只向下依赖，不向上依赖**。这不是风格偏好，是可替换性的前提——否则换掉底层就得动上层。

五层各自回答的问题也是一层一个：**组合层**回答「这台机器跑的是什么」，**内核层**回答「服务怎么被找到、注册怎么撤销」，**状态层**回答「发生过什么、怎么重放」，**循环层**回答「接下来做什么」，**能力层**回答「能对世界做什么」。越往下越具体，越往上越接近配置。

| 层 | 核心机制 | 实现入口 |
| --- | --- | --- |
| 组合 | profile / bundle / patch 四层摊平 | `app-boot/src/profile.ts:857` |
| 内核 | ctx 代理、effect、epoch | `vendor/cordis/src/fiber.ts:446` |
| 状态 | 只追加日志、投影 seam、独占发布 | `core/session/src/types.ts:274` |
| 循环 | turn / step、冻结、重试与取消 | `core/agent-loop/src/agent.ts:286` |
| 能力 | 三段管线、六个关口、能力缝 | `core/tools/src/pipeline.ts:305` |

#### 点一层时，左边换的是什么

左边换的不是「这一层的概述」，而是**这一层的实现入口**——一个函数、一段接口声明。点组合层给的是 `composeEntries`，它把四层补丁摊平成一次结算；点内核层给的是 `effect`，它是所有注册的可回滚包装；点状态层给的是 `SessionEventMap`，它是事件的类型全集；点循环层给的是 `preStep`，它是「认领 → 选型 → 冻结工具 → 组装提示」的入口；点能力层给的是 `prepare`，它是六个关口的第一个。

这个对应关系本身就是结论：**每一层对外暴露的东西都收敛到一个入口**，层与层之间的过界因此是可数的。跨层调用不必去翻目录找实现——从上一层给的那个入口跳进去，边界就露出来了。

![五层的平面版：依赖方向自上而下](figs/dsh-walk-layers.svg)

上面那张三维架构图给的是空间感，这张平面图给的是准确关系：**组合层算出的配置树要靠内核层的 epoch 才排得出顺序；内核层找到的服务要靠状态层的事件才落得了盘；状态层记下的事实要靠循环层推成请求；循环层要动的世界要靠能力层的闸门放行**。反过来，下层从不反过来依赖上层——这套实现能被逐层替换，靠的就是这条方向。

### 3.2 流程视图：一次请求的十个环节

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
<p class="dsh-code-note">工具体可重叠执行，提交顺序必须与模型给的顺序一致。</p>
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

### 3.3 十个环节的四个相位

十步按职责可以分成四组：**第 1 步是启动期**的（此时还没有会话，只有配置树）；**第 2、3 步是输入期**（回合开起来，输入被认领）；**第 4、5 步是准备期**（把「要发什么」彻底定死）；**第 6 到第 10 步是交互期**（模型说话、模型动手、结果落盘、界面更新、回合关闭）。

这个切法有个用处：**第 1 步之前没有任何会话存在**，所以第 1 步失败时，排查的对象是配置而不是日志；第 2 步之后日志才开始有内容，所以第 2 步之后的任何故障都能靠日志复原现场。**哪一步在哪一期，决定了你手上有多少证据。**

十个环节还可以按**相位**再切一刀：请求之前的三个环节（认领、装配、冻结）产出的是一份「不可再变」的请求；请求期间的两个环节（流式、工具批次）是模型与世界的往返；请求之后的三个环节（结算、投影、收尾）产出的是「已经发生」的事实。

| 相位 | 环节 | 产出物 | 失败后谁接手 |
| --- | --- | --- | --- |
| 启动期 | 1 装配 | 配置树 | 无，进程不进入运行态 |
| 输入期 | 2 开回合、3 认领 | 回合边界与输入 | 回合以 `aborted` 关闭 |
| 准备期 | 4 装配、5 冻结 | 不可变的请求 | 步骤不发出，无请求 |
| 交互期 | 6 流式到 10 收尾 | 已发生的事实 | 补偿逻辑补齐日志 |

**相位之间没有重叠**——前一个相位的产物是后一个的输入，这条性质让「在哪一步失败」这个问题有确定答案：失败在哪个相位，就由哪个相位的补偿逻辑接手。

![一次 turn 的三个相位](figs/dsh-walk-timeline.svg)

这条性质也是那张表最后一列的来源。启动期没有补偿逻辑，因为它还没有会话可补偿；准备期的失败只需要关闭那个步骤，因为它还没发过请求；只有交互期需要真正的补偿，因为那时世界已经被改动过了。

### 3.4 时序视图：一次 turn 里的消息次序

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

时序图上最该看的是**竖线与横线的交错**：界面的输入落到循环，循环先向日志报边界，再向模型发请求；模型回的是临时帧，循环把它结算成持久消息；循环向工具要执行，工具把调用与结果报给日志；日志把投影快照交给界面；最后循环向日志报收尾原因。

这条次序里藏着一条硬规则：**凡是要持久化的事实，都先写日志再告诉别人**。第 8 步的落盘先于第 9 步的投影，第 6 步的结算先于界面的更新。**没有任何一条消息是「界面先知道、磁盘后知道」**。

这条规则不是风格问题。崩溃恢复靠的是「界面看到过的每一件事，日志里都有一条对应的事实」——只要反过来，这条承诺就断了，重启之后界面与日志就对不上。

### 3.5 三个视图对起来看

三个视图看的是同一件事的三个切面：**架构图是空间，流程图是时间轴，时序图是消息流**。它们能互相对上，才说明这张导览没有画错。

| 关心的问题 | 架构视图 | 流程视图 | 时序视图 |
| --- | --- | --- | --- |
| 谁在哪一层 | 五层栈，层序即依赖方向 | 十步分别落在哪一层 | 五个参与方各属于哪一层 |
| 先后次序 | 看不出 | 十步的主线 | 消息的往返与交错 |
| 消息发给谁 | 看不出 | 只标出步骤归属 | 谁向谁发、实线还是虚线 |
| 落盘在哪一步 | 看不出 | 第 8 步 | 「调用与结果」那条消息 |
| 出错时证据在哪 | 只有层，没有证据 | 相位决定证据多少 | 消息落在日志的哪个域 |

对照这张表能看出三个视图各自的盲区。**架构图说不出先后**——它只有空间，没有时间；**流程图说不出消息发给谁**——第 8 步「结算落盘」在流程图上是一格，在时序图上却是两条消息（`tool/call` 与 `tool/result`）分别落盘；**时序图说不出层次**——日志与工具都是参与者，谁也不比谁高。

这也解释了为什么三个视图都要留：层次给你「谁能替换谁」，次序给你「失败时先看哪里」，消息流给你「这件事到底发生了什么」。

:::tip
读法上有个省事的顺序：**先在架构图上点一遍五层**，确认每层对外只暴露一个入口；**再在流程图上把十步走一遍**，确认每一步的证据落点；**最后在时序图上挑三条消息**（请求、工具调用、落盘），看它们的发出点是不是真在流程图对应的那一步里。三处对不上，就说明这个导览过期了。
:::


## 四、哪些地方故意不降级：承重点与失败路径

### 4.1 这条路径上最值得停一下的三处

十个环节里有三处是**别的环节都依赖它**的。它们各占一个 `###`，因为每一处都不是「细节」，而是路径上的承重点。

#### 冻结：请求一旦派发，内容就不可变

第 5 步冻结的不是「一个对象」，而是**一次尝试的身份**：模型选型、工具表、系统提示、消息历史，全部在派发前定死。第 7 步的工具批次、第 8 步的落盘，读的都是这份冻结的结果。

这解释了两条看起来任性的规则：**重试沿用同一份装配**（否则「重试」就不是同一次尝试），以及**模型响应期间新增的工具要等下一步才生效**（本步的工具集在第 4 步就冻结了）。

#### 能力缺失即拒绝

第 7 步的六个关口里，最要紧的不是顺序，是**默认值方向**：审批服务不存在、工具没声明并发安全、参数不是合法 JSON——全部倒向拒绝。

这让「配置没写对」变成第一次就可见的失败，而不是安静地放行一次。代价是故障表现变钝：工具被拒绝时，用户看到的是「被拒绝」，不是「配置错了」。

#### 落盘先于广播

第 6、8 步都是同一个次序：**先把事实写进日志，再把消息告诉界面**。第 6 步落盘失败时广播的是「放弃」而不是「结束」；第 8 步取消时未启动的调用会补一条合成结果，保证日志里调用与结果仍然配对。

这条次序是「崩溃后可重建」的直接来源——界面看到过的每一件事，日志里都有一条对应的事实。

三处放在一起看，会发现它们是同一条设计线索的三个出口：**不可变、可拒绝、可重建**。冻结保证「已经发生的不会被改写」，fail-closed 保证「没配好的不会生效」，落盘先行保证「发生过的都找得回来」。三者合起来，才撑得住「任何时刻都能从持久化状态重建模型看见的东西」这句承诺。

:::warn
三处也各有各的代价：冻结让工具变更延迟一步，fail-closed 让故障表现变钝，落盘先行让每一步都多一次 IO。三者叠在一起，是这套实现**整体偏保守**的根源——它宁可慢、宁可报错、宁可多写一次，也不猜。
:::

![执行可以乱，落盘不能乱](figs/dsh-walk-parallel.svg)

上面这条性质值得单独看一眼，因为它是第 7 步与第 8 步之间唯一真正的约束：模型一次给出五个互不相干的调用，工具体可以重叠执行，但**提交必须按模型给的顺序**。提交器只跨连续的槽位推进（`packages/core/tools/src/batch.ts:139`），所以一旦某个槽位还没就绪，后面的结果就得等——**顺序是被保住的，代价是尾部等待**。

### 4.2 失败长什么样：四条路径

一条路径要能被信任，得能说出它失败时**长什么样**。这套实现里最常见的失败有四条，它们的现象和证据位置完全不同。

**配置错**发生在第 1 步，进程还没进入运行态。现象是启动直接失败，错误指向具体某一行补丁；证据是启动日志与退出码，**没有会话日志**——因为那时还没有会话。

**模型错**发生在第 4 步或第 6 步。选型缺失是第 4 步抛错，请求失败是第 6 步落盘失败，广播出去的是「放弃」。现象是回合以 `error` 收尾，日志里有一条 `assistant/attempt` 而**没有** `assistant/message`——**尝试被记下了，结论没有被记下**。

**能力错**发生在第 7 步。现象是工具调用被拒绝，拒绝原因指向能力缺失而不是工具本身。日志里 `tool/call` 与 `tool/result` 仍然配对，结果是拒绝。**这类失败最容易被误读成「模型乱调工具」**。

**取消错**贯穿全程。现象是回合以 `aborted` 关闭，原因带取消来源；未启动的工具调用会补一条合成结果。**日志里不会出现「调用了但没结果」这种悬空状态**。

四条路径的共同点是：**失败也必须留下痕迹**。没有痕迹的失败才是最难查的那种——这条要求反过来决定了日志的写入时机（先写再广播），也决定了工具结果的补偿逻辑。


## 五、代价：这份导览自己的账

**三维是有代价的。** 纵深要靠直觉读——「哪一层压在哪一层之上」不是字面意思，需要看几眼才建立映射；而且一次只能展开一层，想看第二层得先把当前层换掉。平面图不会误解，所以**分层关系的权威表述仍然是表格与文字**，三维只是把「谁盖住谁」这件事显影出来。

**动画不是论证。** 光点走过十步、圆点沿消息往返，只是让人记住次序；每一步的判定依据在左边的代码里，在源码里。动画读得快也忘得快，别拿它当证据。

**视图会漂。** 组件里的坐标、层数、十步的名字，都是从源码里抄的快照——源码改了，这里不会自动跟着改。**这一篇是最容易过期的一篇**，复核的判据很简单：点开每个环节的源码坐标，看那段代码还在不在原地。

:::note
这也是整组六篇的通病，只是这一篇最明显：前五篇按机制讲，机制比坐标活得久；这一篇按路径讲，路径一改，十个环节的名字与顺序就全要跟着改。**读的时候顺手指一下坐标还在不在，比读的时候相信它更省事。**
:::

没有 JavaScript 时三个视图照样能用：所有代码块默认全部展开，图与代码靠上下顺序读；脚本只做三件事——代码块与图元的联动、被选中项的高亮、流程图动画的暂停。纯键盘也能操作：图上的节点都是可聚焦的，回车即切换。

## 六、怎么验证：十个环节逐个注入故障

导览与源码的关系必须先说清楚：**图上画的每一步，都是源码里真实存在的一次调用或一次落盘**。第 4 步的 `ToolStep.capture`、第 5 步的 `deriveMessages`、第 8 步的 `commitReady`，都是可以直接搜到的函数名，不是「示意」。所以这张图既是讲解，也是**一份可执行的阅读清单**——顺着它走一遍，等于把整套实现的主干函数过了一遍。

它也解释了为什么每一步都要给坐标：坐标是这个图与源码之间唯一的连接点。没有坐标，图就是插图；有了坐标，图就是索引。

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

这张表的排列方式和前五篇不同：前五篇按「层」分组，每张表里的不变量属于同一层；这一张按**路径**排列，同一行里的不变量分属不同的层。好处是能直接问「这条不变量离谁最近」；代价是同一层的多个不变量被拉开距离，看不出它们之间的关系。

**验证的次序也应该按路径走。** 先在启动期注入配置错误（成本最低、证据最少），确认错误被拦在启动阶段；再在交互期注入工具失败（成本最高、证据最全），确认补偿逻辑把日志补齐。反过来做，通常会得到一堆「看起来像别的问题」的现象。

还有一层：**路径上的每一步都要能单独失败**。如果某一步失败后系统进入的状态无法描述（比如「不知道刚才那一步做到哪了」），那这条路径就不是可验证的——这正是第五步冻结、第七步 fail-closed、第八步补偿这三处存在的理由。

这张表和前五篇各自的验证表是对齐的：**同一批不变量，换成按路径排列的顺序**。这正是拆开讲给不了的东西——单看一篇，你知道「日志怎么写」，但不知道「日志在整条路径的第几位」。

## 七、还能接什么：第二辑接在哪一段

第一辑到这一篇结束，路径上留下十个环节。第二辑的七篇接着这条路径往下走，各接一段。

**第 07 篇接在第 6 步上。** 环节 4 装配请求与环节 6 流式返回之间那一段是黑盒：适配器把中立请求翻成各家报文，再把 provider 私有的流式事件统一成七种分片。

**第 08 篇接在第 7 步上。** 工具执行在哪儿跑、能碰哪些文件，属于执行边界。策略要落成强制，装不上强制机制就失败。

**第 09 篇接在第 7 步前面。** 守卫放行之前，人可以插一次审批，或者模型向人问一句。

**第 10 篇接在第 1 步上。** 往运行时里装外部能力：MCP 服务器、技能目录、远端脚本。

**第 11 篇接在第 7 步后面。** 模型决定把一件事交出去时，派生出来的子运行时怎么隔离、怎么回收。

**第 12 篇接在第 6 步与第 7 步之间。** 把「谁做什么」从模型的回合里搬出去，写成程序。

**第 13 篇接在第 8 步之后。** 一次请求结束之后，还有定时、后台作业与长目标三种时间尺度。

这张图只画到第一辑的边界。第二辑的每一篇都从这张图上某一段接着往下走。

## 自检清单

- [ ] 你能说出一次请求依次穿过哪五层、每层负责什么吗？
- [ ] 你的系统里，「模型可见的东西」和「界面显示的东西」是同一份数据的投影吗？
- [ ] 请求派发之后，装配结果还能变吗？如果能，重试复现的还是同一次尝试吗？
- [ ] 能力缺失（审批、守卫、并发声明）时，系统是拒绝还是放行？
- [ ] 落盘失败时，界面收到的是「结束」还是「放弃」？
- [ ] 工具结果写入日志的先后，和模型发请求的先后是同一个次序吗？
- [ ] 回合收尾的原因可枚举吗？你能回答「这一轮为什么结束」吗？
- [ ] 你的系统里，失败会不会留下痕迹，还是只留下一个现象？
- [ ] 这套导览里的源码坐标还准吗？源码改动后你复核过吗？

## 小结

这一篇只做一件事：**把前五篇叠起来，看一次请求怎么穿过它们**。架构图给出「谁在哪一层」，流程图给出「按什么次序」，时序图给出「谁跟谁说话」，左边的代码给出「这一步到底调了哪个函数」。

它最重要的副产品其实是第六章那张表：**同一批不变量，按路径重新排一遍**。拆开讲能知道每条规则是什么，只有串起来才知道每条规则在第几位、离谁最近。

最后留一句给要动手的人：导览会把过期风险带进来——**坐标、层数、十步都是快照**。照着源码读，永远比照着图读准。

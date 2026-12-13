---
title: 工具调用与能力边界
desc: DeepSeek Harness 源码手记第 05 篇：一次工具调用从模型声明到结果落盘要过六道关口，审批缺失即拒绝、并发按序落盘，以及能力缝怎么把一整族功能整体搬走。
date: 2026-12-14
section: 源码手记
slug: tool-pipeline
---

工具是模型唯一能改变世界的接口。模型说出去的话只留在上下文里，调一次工具却可以在磁盘上写一个文件、在远端起一个进程、把一条消息发出去。运行时里安全等级最高的代码就在这条通道上，难点不在执行那一行，而在一次调用要穿过多少道拒绝。

它夹在智能体循环和执行世界之间。循环把模型响应里的 tool call 交给工具管线，管线决定这次调用能不能跑、由谁来批、在哪个世界里跑、结果以什么形状回到模型。沙箱和审批不是它的替代品，是它在下游调用的能力。读这一篇之前，知道第 04 篇的 turn 与 step 边界、第 01 篇的 `ctx` 服务查找就够了。

这一篇追一次真实调用：模型在响应里给出工具名和参数，`prepare` 查定义、快照参数、跑 `tools/pre-execute`，必要时转审批；`dispatch` 在 `tools/execute` 的环绕层里调用工具体；`complete` 投影内容、跑 `tools/post-execute`、把结果写回会话日志。中间任何一步都能拒绝，拒绝也要留下一条和调用配对的结果。

下一篇把前五篇合成一次请求的全景。这一篇先把工具这条通道从声明走到落盘。

## 一、六个关口把一次调用围在中间

一次工具调用的输入很朴素：工具名、参数、调用方。管线在 `packages/core/tools/src/pipeline.ts:88` 把它拆成三段：`prepare` 判断能不能跑，`dispatch` 负责怎么跑，`complete` 负责结果长什么样。三段之间不传策略，只传执行上下文，策略全在事件里。

```ts
export class ToolExecutionPipeline {
  async prepare(
    input: ToolExecutionInput,
  ): Promise<ScheduledToolPreparation> { ... }
  async dispatch(
    exec: ToolRunContext,
  ): Promise<ScheduledToolDispatch> { ... }
  async complete(
    exec: ToolRunContext, outcome: ScheduledToolDispatch,
  ): Promise<...> { ... }
}
```

把关口和收尾分开数，是七步；真正能拒绝调用的是前面六步。

![工具执行的六个关口](figs/dsh-tool-pipeline.svg)

交互台把它们排成一条线，点一关，左边换成那一关的实现。

<div class="dsh-lab" id="dsh-lab-tools">
<div class="dsh-lab-head"><b>工具执行的六道关口</b><span>点节点，左边换成这一步的实现</span><button class="dsh-lab-play" type="button" data-paused="0">暂停动画</button></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="def">
<div class="dsh-code-head"><span>1 查定义 · 一份契约</span><em>contracts.ts:57</em></div>
<pre><code>// packages/core/tools/src/contracts.ts:57
export interface ToolDefinition
  extends ToolSchema {
  readonly output: ToolOutputDefinition
  execute(
    args: unknown,
    exec: ToolRunContext,
  ): Promise&lt;unknown&gt;
  projectContent?(
    exec, result,
  ): ContentBlock[] | undefined
}</code></pre>
<p class="dsh-code-note">输入是模型给的 schema，输出是声明的契约。</p>
</div>
<div class="dsh-code-panel" data-code="snap">
<div class="dsh-code-head"><span>2 快照参数 · 模型看不见执行期字段</span><em>schema.ts:647</em></div>
<pre><code>// packages/core/tools/src/schema.ts:647
export function projectToolSchema(
  definition: ToolDefinition,
  detachParameters: boolean,
): ToolSchema {
  const { name, description, parameters } =
    definition
  const detached = detachParameters
    ? snapshotJsonValue(parameters)
    : parameters
  return {
    name, description, parameters: detached,
  }
}</code></pre>
<p class="dsh-code-note">执行与展示回调不会出现在模型看到的 schema 里。</p>
</div>
<div class="dsh-code-panel" data-code="pre">
<div class="dsh-code-head"><span>3 pre-execute · 裁决放行或审批</span><em>pipeline.ts:305</em></div>
<pre><code>// packages/core/tools/src/pipeline.ts:305
const gate = await this.ctx.waterfall(
  carrier, 'tools/pre-execute', exec,
  () =&gt; Promise.resolve({ kind: 'allow' }))
const ask = gate.kind === 'ask'
  ? await this.serviceAsk(exec, gate) : gate</code></pre>
<p class="dsh-code-note">第一个 waterfall 决定放行、否决还是转审批。</p>
</div>
<div class="dsh-code-panel" data-code="ask">
<div class="dsh-code-head"><span>4 审批 · 服务缺失即拒绝</span><em>pipeline.ts:568</em></div>
<pre><code>// packages/core/tools/src/pipeline.ts:568
private async serviceAsk(exec, ask) {
  const approval = this.ctx.get('approval')
  if (approval === undefined) {
    return { decision: approvalDenial(
      `tool "${exec.name}" requires approval`,
      APPROVAL_UNAVAILABLE) }
  }
  ...
}</code></pre>
<p class="dsh-code-note">拿不到审批服务就拒绝，不放行。</p>
</div>
<div class="dsh-code-panel" data-code="guard">
<div class="dsh-code-head"><span>5 守卫与并发 · 严格 true 才并行</span><em>pipeline.ts:170</em></div>
<pre><code>// packages/core/tools/src/pipeline.ts:170
executionMode(
  exec: ToolExecutionInput,
): ToolExecutionMode {
  const tool = this.resolveExecution(exec)
  if (!tool?.isConcurrencySafe)
    return { kind: 'exclusive' }
  const concurrencySafe =
    tool.isConcurrencySafe(exec.arguments)
  return concurrencySafe === true
    ? { kind: 'parallel' }
    : { kind: 'exclusive' }
}</code></pre>
<p class="dsh-code-note">未知、隐藏、抛错一律按独占处理。</p>
</div>
<div class="dsh-code-panel" data-code="exec">
<div class="dsh-code-head"><span>6 execute · 环绕层里跑工具体</span><em>pipeline.ts:421</em></div>
<pre><code>// packages/core/tools/src/pipeline.ts:421
async dispatch(exec) {
  const carrier =
    scopeTarget(this.tools, exec.agent)
  return this.ctx.waterfall(
    carrier, 'tools/execute',
    exec, exec.impl.execute)
}</code></pre>
<p class="dsh-code-note">最内层才是工具体，外面还套着策略层。</p>
</div>
<div class="dsh-code-panel" data-code="done">
<div class="dsh-code-head"><span>7 complete · 投影结果再落盘</span><em>pipeline.ts:471</em></div>
<pre><code>// packages/core/tools/src/pipeline.ts:471
async complete(exec, outcome) {
  const project =
    this.contentProjectors.get(exec)
  this.contentProjectors.delete(exec)
  const content =
    project?.(exec, outcome.result)
  const projected = content === undefined
    ? outcome.result
    : this.materializeFinalResult({
      ...outcome.result, content,
    })
  const postResult = await this.postExecute(
    exec, projected)
  ...
}</code></pre>
<p class="dsh-code-note">投影在 post-execute 之前，结果先定形再交策略。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<svg class="dsh-flow-svg" viewBox="0 0 240 328" role="img" aria-label="工具执行的六道关口">
<path class="dsh-route" id="dsh-route-dsh-lab-tools" d="M 22,26 L 22,302"/>
<path class="dsh-route-flow" d="M 22,26 L 22,302"/>
<circle class="dsh-runner" r="4.5"><animateMotion dur="32s" repeatCount="indefinite" rotate="auto"><mpath href="#dsh-route-dsh-lab-tools" xlink:href="#dsh-route-dsh-lab-tools"/></animateMotion></circle>
<g class="dsh-node" data-pick="def" tabindex="0" role="button" aria-label="查定义"><circle cx="22" cy="26" r="12"/><text class="dsh-num" x="22" y="30">1</text><text class="dsh-node-label" x="42" y="31">查定义</text></g>
<g class="dsh-node" data-pick="snap" tabindex="0" role="button" aria-label="快照参数"><circle cx="22" cy="72" r="12"/><text class="dsh-num" x="22" y="76">2</text><text class="dsh-node-label" x="42" y="77">快照参数</text></g>
<g class="dsh-node" data-pick="pre" tabindex="0" role="button" aria-label="pre-execute 裁决"><circle cx="22" cy="118" r="12"/><text class="dsh-num" x="22" y="122">3</text><text class="dsh-node-label" x="42" y="123">pre-execute 裁决</text></g>
<g class="dsh-node" data-pick="ask" tabindex="0" role="button" aria-label="审批"><circle cx="22" cy="164" r="12"/><text class="dsh-num" x="22" y="168">4</text><text class="dsh-node-label" x="42" y="169">审批</text></g>
<g class="dsh-node" data-pick="guard" tabindex="0" role="button" aria-label="守卫与并发"><circle cx="22" cy="210" r="12"/><text class="dsh-num" x="22" y="214">5</text><text class="dsh-node-label" x="42" y="215">守卫与并发</text></g>
<g class="dsh-node" data-pick="exec" tabindex="0" role="button" aria-label="execute 执行"><circle cx="22" cy="256" r="12"/><text class="dsh-num" x="22" y="260">6</text><text class="dsh-node-label" x="42" y="261">execute 执行</text></g>
<g class="dsh-node" data-pick="done" tabindex="0" role="button" aria-label="complete 与落盘"><circle cx="22" cy="302" r="12"/><text class="dsh-num" x="22" y="306">7</text><text class="dsh-node-label" x="42" y="307">complete 与落盘</text></g>
</svg>
</div>
</div>
<p class="dsh-lab-note">六道关口默认值全朝拒绝。点节点换出那一关的实现。</p>
</div>

这六道关口在管线里是三段：`prepare` 跑前两道与审批，`dispatch` 跑执行环绕层，`complete` 投影结果并落盘。下面按执行顺序看每一步在拒绝什么。

### 1.1 查定义：同名工具在不同会话里可以是不同实现

工具定义（`ToolDefinition`，`packages/core/tools/src/contracts.ts:57`）继承工具 schema（名字、描述、参数 schema），再加三组职责。执行体是纯函数：`execute(args, exec)` 拿到的参数是无损 JSON 快照且已冻结，`exec` 携带信号、延迟上下文、结束回合的能力；执行体只返回 canonical 的 JSON 值。

输出契约独立于执行。`ToolOutputDefinition`（`packages/core/tools/src/contracts.ts:19`）里，`schema` 对每个成功的 canonical 值做校验，`render` 把它投影成模型可见的内容块。执行与渲染分开，换一种渲染（比如从文本变成图片）不用改执行体。工具还可以声明自己在哪种执行世界运行（`bound`、`explicit`、`independent`），并给出解析规则，这一条是后面搬迁的前提。

注册本身有作用域规则（`packages/core/tools/src/index.ts:113` 的 `ToolsService`）。`register(tool)` 在调用方作用域插入，被这个作用域及其后代看到，同层重名直接抛错。`restrict(filter)` 编译一条作用域级允许或拒绝名单，但它要求带作用域的上下文，否则直接报错——全局限制会遮蔽所有 Agent，在多 Agent 场景里几乎一定是配置错误，所以宁可拒绝。`setRoot(registry)` 为某个作用域选择根注册表，一个作用域只能装一个根；根注册表自己不能反向读 `ctx.tools`，否则抛 `ToolCompositionError`。

这套规则解决一个具体问题：同一个工具名可以在不同会话里有不同的实现，而模型永远只看见本会话该看见的那一份。查定义这一步把调用绑定到本会话可见的那一份注册，后面的参数快照、审批、并发判定都基于这一份。

### 1.2 快照参数：模型看到的 schema 少一栏

`projectToolSchema`（`packages/core/tools/src/schema.ts:647`）只保留四个字段：

```ts
export function projectToolSchema(
  definition: ToolDefinition, detachParameters: boolean,
): ToolSchema {
  const { name, description, parameters, deferLoading } = definition
  ...
}
```

工具定义上还挂着一批只给宿主看的元数据：`isConcurrencySafe(args)`（并发判定）、`presentCall` / `presentResult`（界面上的卡片怎么呈现）、`timeoutMs`（超时）、`guidance`（系统提示里给模型看的那段工具说明）。它们的共同点是都不进 schema：`projectToolSchema` 只挑走名字、描述、参数和延迟加载四项，其余一概不进模型视野。超时、重试次数、限流这些宿主侧策略也绝不进模型——工具的描述是给模型看的契约，超时不是。

这条边界很重要：模型能看到的和宿主能看到的，分成两栏。凡是会改变执行行为的信息，都不告诉模型——告诉它反而会让它做出错误假设，比如以为某个工具一定很快返回。

:::tip
拆成两栏之后，最容易犯的错是把宿主信息塞进 `description` 图省事。一句「这个工具最多跑 30 秒」对模型没有帮助，只会让它把参数调得更保守；`timeoutMs` 那个字段才是它该待的地方。判断标准很简单：这句话是说给模型听的，还是说给宿主听的？
:::

### 1.3 裁决：pre-execute 能改写参数，也能把调用转给审批

`tools/pre-execute` 是第一个 waterfall，裁决四种结果：放行、拒绝、取消、需要审批。它是最外层，也是唯一一个能改写调用参数的地方。参数一旦进入 `execute`，就已经是快照后的值，改名字、改参数都只能在它之前发生。

当 `pre-execute` 返回 `ask`，管线走 `serviceAsk`，把决定交给 `ctx.approval`。`ask` 不是放行，它只是把决定转给另一个服务；服务怎么答、答不上来怎么办，是下一章的事。

拒绝和取消也在这里发生，但它们不改变后面的路径：调用不会进入 `dispatch`，结果仍要按失败或取消结算。区别在于拒绝是谁给的，取消是信号给的；日志里能看出是哪一类。

### 1.4 执行与收尾：dispatch 套策略，complete 先投影再落盘

`dispatch`（`packages/core/tools/src/pipeline.ts:421`）在 `tools/execute` 的 waterfall 里调用 `exec.impl.execute`。工具体看到的是已经快照、已经冻结的参数；外面套着什么策略，它不知道。超时、重试、埋点、限流这些包装器都在这一层，具体怎么套由事件的注册顺序决定。

`complete`（`packages/core/tools/src/pipeline.ts:471`）先取出这次调用的投影器，取完就删，然后决定结果的内容。`contentProjectors` 是一个按执行上下文索引的映射：工具在执行前注册投影器，收尾时只取一次，避免同一个结果被投影两次。投影出 `content` 之后，`materializeFinalResult` 把成功值、内容和附加上下文合成最终结果，再交给 `tools/post-execute`。

投影放在 `post-execute` 之前，是为了让策略看到定形后的结果，而不是半成品。`post-execute` 可以接受它，可以替换内容，也可以把它转成一条纠正性的错误。三种动作的语义不同：替换内容改变模型看到的块，转成错误改变这一轮的走向。

## 二、关口顺序错了，拒绝就发生在不该发生的地方

三个 waterfall 的分工不是并列的。`pre-execute` 在最外层，`execute` 在环绕层，`post-execute` 在结果侧。顺序写死在管线里，装策略时能插的位置却很多，插错一层，语义就变了。

### 2.1 三个 waterfall 各管一段，位置不能互换

三者的顺序是硬的：`pre-execute` 裁决，`execute` 环绕，`post-execute` 收结果。真正容易配错的是审批与守卫的相对位置。

`ctx.approval` 在守卫之前解决「要不要问人」，必须不被重排的策略注册成守卫。守卫求值按「全局层 → 作用域链」的顺序，第一个给出拒绝的短路，后面的守卫不再参与（`packages/core/tools/src/index.ts:592`）。审批先问人，守卫再按固定顺序检查；把审批放到守卫之后，本该弹窗问人的操作会被守卫悄悄拒掉，用户只看到「工具被拒绝」，看不到「本来应该有人来批」。

:::warn
守卫与审批的次序如果配错，后果是静默的。装策略时先问一句：这条策略需要「不被重排」吗？需要就注册成守卫，不需要就挂在 waterfall 上。两种机制的顺序模型不同，混着用会让拒绝发生在错误的层。
:::

### 2.2 审批缺失即拒绝，守卫不能代替审批

审批由 `ctx.approval` 提供，结局有三种：放行一次、拒绝、取消（`packages/core/tools/src/error-codes.ts`）。但拿不到审批服务时的行为才是这条管线最该盯的地方（`packages/core/tools/src/pipeline.ts:568`）：

```ts
if (approval === undefined) {
  decision: approvalDenial(..., APPROVAL_UNAVAILABLE)
}
if (exec.agent === undefined) {
  decision: approvalDenial(
    '... but the call has no agent to route it through',
    APPROVAL_UNAVAILABLE,
  )
}
```

审批服务不存在，或者这次调用没有 Agent 可路由，一律拒绝，不放行。这是整条管线里最重要的一条默认值。配置漏了一项，第一次用到需要审批的工具时就会失败，而不是安静地跑完一次写操作。

审批事件本身可以落盘：`approval/asked`、`approval/decided`、`approval/policy` 都在会话事件表里。谁在什么时候批准了一次写文件，因此是留痕的，不是只在内存里发生过。

守卫不都是拦截器。超时策略是个 `tools/execute` 包装器：它把执行信号换成派生的截止时间，结束时用错误码的作用域判定是不是自己的定时器触发——不这么做就会把外层传下来的 deadline 误判成自己的超时。重复工具提醒是纯建议型：只在执行后阶段富化模型上下文，不否决调用。文件系统的「先读后改」检查挂在 `fs/write-intent`、`fs/edit-intent` 上，位置在 `tool-fs` 之下，因此它对所有走文件工具的调用都生效，而不是某一个工具自己记得检查。

这三种守卫的差别在于拒绝权：超时包装器替换信号但不改调用身份，建议型守卫只加上下文，文件系统守卫在关口上直接拒绝。装策略时先确定它有没有拒绝权，再决定挂在哪一层。

## 三、并发执行，按序落盘

并发判定的入口只有一个：`executionMode()`。它只回答这次调用能不能和别的调用重叠，不回答它会不会成功。

### 3.1 严格 true 才并行

`packages/core/tools/src/pipeline.ts:170` 的判定：

```ts
executionMode(exec: ToolExecutionInput): ToolExecutionMode {
  try {
    const tool = this.resolveExecution(exec)
    if (!tool?.isConcurrencySafe) return { kind: 'exclusive' }
    const concurrencySafe: unknown =
      tool.isConcurrencySafe(exec.arguments)
    return concurrencySafe === true
      ? { kind: 'parallel' }
      : { kind: 'exclusive' }
  } catch {
    return { kind: 'exclusive' }
  }
}
```

四种情况落到独占执行：工具没声明、声明缺失、声明抛异常、返回值不是布尔 `true`。注意 `=== true` 这个写法——返回真值对象也算不行。工具没声明自己并发安全，就当它不安全。这条比默认并行安全得多：写工具的人忘了声明，代价是他的工具变慢；反过来默认并行，代价是数据竞争。

批次调度在 `packages/core/tools/src/batch.ts:54`：独占调用构成顺序屏障，并行的走有上限的滚动池（默认 10，`packages/core/tools/src/batch.ts:24`）。提交按模型返回顺序进行（`packages/core/tools/src/batch.ts:139` 的 `commitReady` 只跨连续槽位推进）。执行可以重叠，落盘顺序必须与模型给的顺序一致。

这条不变量是正确性要求，不是性能妥协。模型下一轮读到的历史里，工具结果如果顺序变了，它对「哪个结果对应哪个调用」的判断就可能出错，尤其当两个工具返回相似内容时。执行可以乱，落盘不能乱。

### 3.2 结果契约：成功与失败各自带什么

结果是成功或失败两种（`packages/core/tools/src/contracts.ts:470`）：

```ts
export type ToolExecutionResult =
  ToolExecutionSuccess | ToolExecutionFailure
```

成功侧带 `value`（执行内的局部值，不进持久化事件）、`content`、`additionalContexts`、`concludesTurn`；失败侧带 `error { message, info { name, code, reason? } }`，其中 `reason` 留给用户与诊断，不进模型可见内容。`value` 不进日志这一条很关键：模型看到的是 `content`，重放时重建的也是 `content`，执行的局部对象不参与回放。

`concludesTurn()` 让 Agent 循环在提交这批结果后停止本轮。「这个工具说完了，别再问了」是工具的一种正当主张，不需要模型再补一句空话。

工具还能往上下文里追加内容（`additionalContexts`）：一批工具结果提交之后，追加的内容作为一条用户消息注入。这让「工具在执行时发现了需要告诉模型的事」有了正规通道，而不是靠拼接返回值。追加内容按 FIFO 排队，注入发生在已记录的工具结果之后——顺序不能乱，否则模型会读到一条引用了尚不存在结果的上下文。

### 3.3 取消与日志：调用与结果必须配对

取消时的两类结局必须分清：已经启动的调用不会被丢下，会等到静止才结算成 `ABORTED`；尚未启动的记成 `ABORTED_BEFORE_DISPATCH`。调用方信号与包装器替换后的信号是「融合」而不是嵌套 `AbortSignal.any`（`packages/core/tools/src/pipeline.ts:858`），避免包装器把调用方的取消摘掉。

日志侧的次序同样重要：`tool/call` 在调用开始时记，`tool/result` 在提交时记，并用来源序号指回那次调用。所以从日志看，调用与结果永远配对；取消时尚未启动的调用会补一条合成的结果。反过来，如果只记调用不记结果，重放时就会看到一条永远悬空的调用，模型下一轮收到的是残缺的历史。

这条配对规则也覆盖拒绝路径。拒绝发生在执行之前，结果仍要落盘；一个被守卫拒掉的调用，日志里是一条完整的「调用 + 失败结果」，不是一条裸调用。

## 四、能力缝缺一个角色就退化

工具管线回答的是「怎么执行」。还有一个问题不在管线里：这套执行能不能换一个世界。`dsh` 把后者交给能力缝。

### 4.1 三角色与搬迁

能力缝有三个角色：定义接口、提供实现、消费能力。消费者通常就是模型可见的工具。

![能力缝的三角色：缺一个就退化成 fork](figs/dsh-seam.svg)

| 能力 | 服务定义 | 提供者 | 消费者 |
| --- | --- | --- | --- |
| 文件系统 | `packages/fs/fs` | `fs-local` / `fs-sandbox` | `packages/fs/tool-fs` |
| Shell 执行 | `packages/shell/shell` | `bash-local` / `bash-sandbox` | 工具插件 |
| 模型接入 | `packages/llm/llm` | `llm-deepseek` / `llm-pi-ai` | `packages/core/agent-loop` |
| 子智能体 | `packages/subagent/subagent` | spawn / fork / acp / codex / claude-code | `dsh-tool-subagent` |

三角色缺一个，缝就退化。只有定义没有实现，等于一个接口；只有实现没有消费者，等于一段死代码；只有消费者没有定义，等于在具体实现上写分支。

真正值得看的是搬迁的效果。文件系统和子进程共享同一个执行世界——同一个宿主内核、同一套文件系统。把这两个 provider 一起指向远程沙箱，Bash、PTY、LSP 就整体搬了过去。

![换一个 provider，搬走的是一整族功能](figs/dsh-seam-move.svg)

不需要为远程场景 fork 一份工具实现。解耦让你能替换一个函数，能力缝让你能替换一整个执行环境。前提是工具声明自己能跑在哪种世界里（`bound`、`explicit`、`independent`，`packages/core/tools/src/contracts.ts:96`）。声明了，执行器才知道该把它交给哪个 provider；没声明的工具在换世界之后只能留在原地。新写工具时顺手写上这一行，是为将来省事。

另一个常被忽略的前提：沙箱不是「更严的本地」。沙箱提供方自己的注释写得很直白——这是同世界约束，共享宿主内核与文件系统；真正的隔离必须换容器、microVM 或远程执行器。所以「启用沙箱」和「隔离充分」不能画等号。

### 4.2 同一个缝上的三个例子

子智能体的 provider 谱系跨度很大（`packages/subagent/subagent/src/types.ts:331` 的 `SubagentProvider`）：进程内派生、进程内 fork、ACP 委派、Codex 委派、Claude Code 委派、Harness SDK 委派。每个 provider 声明自己支持什么能力、是否继承父上下文。管理器的策略是「宁可拒绝也不死锁」：默认最多 8 个活跃子体，满了直接拒绝而不是排队——等待中的父进程本身占着槽位，排队会死锁；默认只允许直接子级（`packages/subagent/subagent/src/index.ts:200`）。命名规则是父内唯一的 `agent-N`，根恒为 `lead`，完整名是斜杠路径。

模型适配器的接口小得出奇（`packages/llm/llm/src/index.ts`）：唯一必须实现的方法是 `stream(options)`，其余全是可选钩子——列模型、解析模型、算价格、算重试策略。适配器注册进 `LlmRuntime`（`packages/llm/llm/src/index.ts:336`），路由提交是全有或全无：先全量校验，再在一个同步段里完成「释放旧路由 + 写入新路由 + 广播」，任何观察者都看不到中间空窗。`llm-deepseek` 这个适配器打的是 Anthropic Messages 兼容线路（请求头带 `anthropic-version`，`packages/llm/llm-deepseek/src/adapter.ts:156`），所以动态增减工具需要专门的 beta 通道。适配器只暴露七种流式词汇（`packages/llm/llm/src/types.ts:496`），provider 的私有报文由适配器自己翻译。

文件系统和 Shell 的缝已经写在表里：定义在 `packages/fs/fs`，本地实现是 `fs-local`，沙箱实现是 `fs-sandbox`，消费者是 `tool-fs`；Shell 同理。这三个例子放在一起看，缝的形态是同一种：服务名是契约，包名是实现，消费者只认服务名。

### 4.3 缝的尽头是扩展面与两条外壳

到这一篇为止讲的是骨架。真正的产品形态来自挂在骨架上的插件，它们以同样的方式组合进同一个上下文。

![扩展面：能力以插件形式挂进同一个上下文](figs/dsh-extensions.svg)

| 能力 | 包 | 提供的服务 | 它解决什么 |
| --- | --- | --- | --- |
| MCP 客户端 | `packages/mcp/mcp-client` | 模型可见工具，命名 `mcp__<server>__<tool>` | 把外部系统的能力接进来 |
| MCP 管理 | `packages/mcp/mcp-manager`、`mcp-resources` | `ctx.mcpManager`、`ctx.mcpResources` | 服务器增删与资源发现 |
| 技能 | `packages/skill/skill`、`skill-filesystem` | `ctx.skills` | 多来源技能目录，注册表合并各 provider 的报告 |
| 编排 | `packages/workflow/workflow` | `ctx.workflowEngine` | 纯脚本编排：`agent()`、`parallel()`、`pipeline()`、`phase()` |
| 沙箱 | `packages/sandbox/sandbox`、`sandbox-policy` | `ctx.sandbox`、`ctx.sandboxPolicy` | 三档文件访问策略；无法强制时失败，绝不降级裸跑 |
| Shell | `packages/shell/shell`、`bash-local`、`bash-sandbox` | `ctx.shell` | 前后台统一的执行句柄 |
| 持久终端 | `packages/terminal/terminal`、`terminal-bash` | `ctx.terminals` | 跨工具调用保持状态的终端，按 owner 隔离 |
| 语言服务 | `packages/lsp/lsp`、`lsp-stdio` | `ctx.lsp` | 语言服务接入 |
| 后台作业 | `packages/jobs/jobs`、`jobs-local` | `ctx.jobs` | 长任务与它们的读/停工具 |
| 长目标 | `packages/goal/goal`、`goal-round-driver` | `ctx.goals` | 跨进程重启的目标，轮次上限默认 256 |
| 计划模式 | `packages/plan/plan-mode` | `ctx.planMode` | 先出计划待审批再执行，状态随 resume/fork 保留 |
| 任务清单 | `packages/todo/tool-todo` | — | 跨轮次、跨会话存活的清单 |
| 附件 | `packages/attachment/attachment`、`attachment-local` | `ctx.attachments` | 图片归一化；文件按引用投递，模型只拿到只读路径 |
| 文档 | `packages/document/office-kit`、`tool-document` | `ctx.officeKit` | 渲染成图、转格式、重算公式 |
| 压缩 | `packages/compaction/compaction-basic` | — | 上下文吃紧时的裁剪与摘要（源码手记第 04 篇） |

这张表里最该看的是服务名与包名的分离：`ctx.skills` 由 `packages/skill/skill` 提供，消费者可以是任何插件；服务名是契约，包名是实现。同一个服务名可以有两个包提供它——比如 `fs-local` 与 `fs-sandbox`——选择权在配置里，不在代码里。沙箱那条要单独说：无法强制时失败（`SANDBOX_UNAVAILABLE`），绝不降级裸跑。一个「装不上沙箱就照常在本机跑」的策略，等于把沙箱变成一个可选项，而沙箱的全部意义就在于是不是可选项。

Web 前端与运行时之间是双通道：一元调用走 HTTP POST，流走 WebSocket（`/api/remote.mux`，`packages/api/gateway/src/stream-protocol.ts:8`）。

![浏览器与运行时之间的两条通道](figs/dsh-web-rpc.svg)

浏览器侧的信任边界检查很硬：Host 必须是回环地址、绑定的 IP 字面量，或命中 `trustedHosts` 里声明的 authority（`packages/client/connection/src/api-request-trust.ts:77`）；`Origin` 必须同源，`sec-fetch-site: cross-site` 直接拒绝——防的是 DNS rebinding，不是身份认证。所以 `dsh web --host 0.0.0.0` 明确不支持。

桌面版是同一套运行时的另一个外壳：Electron 以 Node 模式拉起 Host 进程（`apps/desktop/src/host-process.ts:254`），跑的是同一份 profile 与 Web 应用，窗口加载打包资源后不跳转文档，等启动注入到达再激活客户端插件。凭据由 Electron 为每个 Host 进程随机生成，经私有 IPC 下发，渲染进程拿不到。界面与运行时之间只有一条窄接口，界面不持有运行时状态，所有状态都从日志投影来，所以同一个会话可以在 Web 里开一半、在桌面里开另一半。

存储是一个中枢，不是一个实现。`packages/storage` 负责两件映射——把名字映射到后端，把表单映射到设施；它自己不碰 IO。JSON 与 SQLite 两个后端共用同一份契约测试套件，会话持久化（JSONL）又是另一条线。好处是换存储后端不动调用方，坏处是多了一层间接——排障时先要确认这次读的是哪个后端。

## 五、策略密度是有代价的，验证比读代码快

上面这些默认值都要付账。每一次拒绝都让故障更早暴露，也让排查的入口变得更窄。

### 5.1 每条默认都有人在付账

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 策略密度高 | 插错一层顺序就改变语义 | 第一次装自定义守卫 |
| fail-closed 表现钝 | 配置没写对只看到「工具被拒绝」 | 第一次配错 |
| 并发默认保守 | 没声明的工具全部串行，批量调用变慢 | 第一次批量调工具 |
| 缝的成本在接口先行 | 缝退化成「再加一个 if 分支」 | 第一次加能力 |
| 三角色跨团队 | 缝变成某一家私有的小工具 | 第一次多方协作 |

策略密度高，改动要谨慎。每加一条策略，都要先回答它挂在哪一层、有没有拒绝权、顺序能不能被重排；答错一个，语义就变。

fail-closed 的代价是钝。配置没写对的表现是「工具被拒绝」而不是「启动报错」，排查时容易先怀疑工具本身。

并发默认保守。没声明的工具全部串行，模型一次给五个调用时会明显变慢——这是刻意的保守，但确实是性能成本。

缝的成本在接口先行。每加一条缝就要设计定义、提供者、消费者三件；接口没想清楚就动手，最后往往会退化成「再加一个 if 分支」。三个角色还常常分属三个团队：谁先动、接口归谁管，不先说清楚，缝就会退化成某一家私有的小工具。

还有一条不写在表里：换 provider 之后，语义是否等价要重新确认。`fs-local` 和 `fs-sandbox` 共用一份接口，不代表写操作的失败方式、权限错误、路径解析完全一致；消费者一行不改，行为可能变。这是缝的隐性成本。

### 5.2 哪些地方故意不降级

这套管线有几处拿不到保证就停住的选择，每一处都对应一个具体故障。

审批服务不在，拒绝，不放行。缺了它，第一次需要人批的写操作就会失败，而不是悄悄执行。

工具没声明并发安全，按独占处理。默认并行会把「作者忘了声明」变成数据竞争，前者只是慢。

沙箱不可用，报 `SANDBOX_UNAVAILABLE`，不退回本机执行。退回本机等于把沙箱变成可选项，而它的全部意义就在于是不是可选项。

被拒绝的调用也要留下结果。拒绝发生在执行之前，日志里仍要有一条配对的结果；只留调用不留结果，重放时会读到一段缺了回应的历史。

事件类型不认识、参数不是合法 JSON，同样倒向拒绝。这些默认值合起来做一件事：让「配置没写对」在第一次发生时就变成可见的失败，而不是安静地放行一次。

### 5.3 换到自己的项目：三件事与八条故障注入

第一件，把每个关口的默认值设成拒绝。审批服务缺失、并发属性没声明、事件类型不认识、参数不是合法 JSON，全部倒向拒绝。抄的时候要改的入口是 `prepare` 里做决定的那一段，不是每个工具自己写检查；默认值放在管线里，工具作者才不用每次记得。

第二件，把顺序当成一等机制。审批在守卫之前，守卫按全局层到作用域链求值，需要「不被重排」的策略注册成守卫，其余挂在 waterfall 上。抄的时候要改的是事件注册与守卫注册两个入口；顺序写错不会报错，只会改变拒绝发生在哪一层。

第三件，把结果契约与执行分开，并按模型顺序提交。执行体返回 canonical 值，输出 schema 与 render 单独声明；批次提交按模型请求顺序推进，不按完成顺序。抄的时候要改的是 `post-execute` 的投影与批处理的 `commitReady`；前者决定模型看到什么，后者决定模型按什么顺序看到。

工具层的行为差异，注入一次拒绝或一次乱序就能看出来。

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 缺审批服务即拒绝 | 摘掉审批服务 | 调用被拒，且原因指向能力缺失 |
| 未声明并发即独占 | 工具不声明 `isConcurrencySafe` | 该调用不与其他调用重叠 |
| 结果按模型顺序落盘 | 让两个工具反序返回 | 日志里结果仍是模型给的顺序 |
| 工具描述不含宿主策略 | 检查投影后的 schema | 只有名字、描述、参数、延迟加载 |
| 换 provider 不改调用点 | 把 fs provider 换成沙箱版 | 工具代码不变，写操作落到沙箱 |
| 取消后调用结果仍配对 | 执行中取消 | 未启动的调用补一条合成结果 |
| 拒绝的调用不留悬空 | 让守卫拒绝一次调用 | 日志里有结果，日志里没有裸调用 |
| 沙箱不可用即失败 | 摘掉沙箱 provider | 报 `SANDBOX_UNAVAILABLE`，不退回本机执行 |

拒绝那一行最容易被忽略：拒绝也是一次结果，不能只留下调用。验证顺序建议先在单工具层面验默认值，再在批次层面验顺序，最后换一个 provider 验搬迁。默认值错了，后面的现象都会跟着错位。

## 六、结语：默认值就是这一层的人格

工具管线的形状可以收成三段、六道关口、三个 waterfall，所有拿不到保证的地方都停下来。`prepare` 决定能不能跑，`dispatch` 决定怎么跑，`complete` 决定结果长什么样；策略不写在管线里，写在事件里，所以同一套骨架可以装不同团队的权限、沙箱、审批与审计。

能力缝把这套骨架的收益放大了一档。服务名是契约，包名是实现；换一个 provider，搬走的不是一次调用，是一整族功能。代价在接口先行：三角色要齐，执行世界要声明，换完之后语义要重新确认。这些成本不会因为缝好看就消失。

如果你的运行时也在做工具管线，有一个问题值得先回答：默认是放行还是拒绝？审批服务没挂上时，调用会停下来，还是会悄悄跑完？如果现在有人把审批放到守卫之后，你的系统会怎么表现？这三个答案，决定了你的工具层是在保护模型，还是在替模型猜。

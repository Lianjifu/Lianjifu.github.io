---
title: 工具调用与能力边界
desc: DeepSeek Harness 源码手记第 05 篇：工具执行的六个关口与 fail-closed 默认值、并发屏障与结果顺序，以及能力缝怎么把一整族功能整体搬走。
date: 2026-12-14
section: 源码手记
slug: tool-pipeline
---

> **接哪条线**：第 04 篇讲完了循环怎么跑——模型说话、工具动手、轮次收尾。这一篇讲循环之外那条通道：模型能做的两类事里，说话进不了世界，工具可以。这一层是模型与世界之间唯一的接口，权限最高，错了就是错在真实世界上。
>
> **读完能回答**：一次工具调用要过哪几道关口，每道关口能拦下什么；拿不到审批服务时系统是拒绝还是放行，为什么默认值要倒向拒绝；换一个执行世界的时候，为什么不需要为远程场景单独写一份工具实现。
>
> **下一篇**：第 06 篇把前五篇合起来走一遍——一次请求依次穿过哪几层、每层做了什么。第一辑到这里结束。

## 一、这一层解决什么问题：模型唯一能改变世界的接口

源码手记系列的第五篇。上一篇讲循环怎么跑；这一篇讲循环之外那条通道。

模型能做的事里，只有两类：**说话**和**调用工具**。说话进不了世界，工具可以。所以工具执行管线是整个运行时里安全等级最高的一段代码。

它要同时满足四组互相拉扯的要求：**要能加策略**（权限、沙箱、审批、计费、审计，各家都要插一脚），**要能改结果**（有的工具要把输出裁剪后才给模型），**要能并行**（模型一次给五个互不相干的调用，不该排队等），**要能解释**（出了事要说得清是哪一层拦的）。

`dsh` 的解法是**一条三段式管线加三个 waterfall 事件**。管线的骨架在 `packages/core/tools/src/pipeline.ts:88`：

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

`prepare` 决定「能不能跑、要不要人批」，`dispatch` 负责「怎么跑」，`complete` 负责「结果长什么样」。三段之间不传策略，只传执行上下文——**策略全在事件里**。

![工具执行的六个关口](figs/dsh-tool-pipeline.svg)

## 二、词汇：工具这一层的四个词

这一层有四个词反复出现。工具与能力清单在[术语表](/categories/deepseek-harness/glossary/)里各有一条；输出契约与守卫是这一层自己的说法，下面各留一句。

| 词 | 一句话 |
| --- | --- |
| 工具 | 模型唯一能改变世界的接口；一个 schema、一个纯函数、一份输出契约 |
| 能力清单 | 运行时能对外提供的全部能力的目录；装了什么就有什么 |
| 输出契约 | 成功结果该长什么样；校验与渲染都归它管，与执行体分开 |
| 守卫 | 挂在关口上的硬性检查；第一个给出拒绝的短路，后面的不再参与 |

第三章按「定义 → 关口 → 并发 → 结果」的顺序走一遍。

## 三、它怎么工作：一次调用怎么走完六道关口

### 3.1 工具定义：一个 schema、一个纯函数、一份输出契约

工具定义（`ToolDefinition`，`packages/core/tools/src/contracts.ts:57`）继承工具 schema（名字、描述、参数 schema），再加三组职责。

**执行体是纯函数。** `execute(args, exec)` 拿到的参数是**无损 JSON 快照且已冻结**，`exec` 携带信号、延迟上下文、结束回合的能力。执行体只返回 canonical 的 JSON 值。

**输出契约独立于执行。** `ToolOutputDefinition`（`packages/core/tools/src/contracts.ts:19`）里，`schema` 对每个成功的 canonical 值做校验，`render` 把它投影成模型可见的内容块。**执行与渲染分开**，意味着换一种渲染（比如从文本变成图片）不用改执行体。

**执行环境是声明出来的。** 工具可以声明自己在哪种执行世界运行（`bound`、`explicit`、`independent`），并给出解析规则。这一条是后面「搬迁」的前提。

投影给模型时，只保留四个字段（`packages/core/tools/src/schema.ts:647`）：

```ts
export function projectToolSchema(
  definition: ToolDefinition, detachParameters: boolean,
): ToolSchema {
  const { name, description, parameters, deferLoading } = definition
  ...
}
```

**超时、重试次数、限流这些宿主侧策略绝不进模型**——工具的描述是给模型看的契约，超时不是。

工具定义上还挂着一批**只给宿主看**的元数据：`isConcurrencySafe(args)`（并发判定）、`presentCall` / `presentResult`（界面上的卡片怎么呈现）、`timeoutMs`（超时）、`guidance`（系统提示里给模型看的那段工具说明）。它们的共同点是**都不进 schema**：`projectToolSchema` 只挑走名字、描述、参数和延迟加载四项，其余一概不进模型视野。

这条边界很重要：模型能看到的和宿主能看到的，分成两栏。**凡是会改变执行行为的信息，都不告诉模型**——告诉它反而会让它做出错误假设（比如以为某个工具一定很快返回）。

:::tip
拆成两栏之后，最容易犯的错是**把宿主信息塞进 `description` 图省事**。一句「这个工具最多跑 30 秒」对模型没有帮助，只会让它把参数调得更保守；而 `timeoutMs` 那个字段才是它该待的地方。判断标准很简单：**这句话是说给模型听的，还是说给宿主听的？**
:::

工具注册本身也有作用域规则（`packages/core/tools/src/index.ts:113` 的 `ToolsService`）：`register(tool)` 在**调用方作用域**插入，于是被这个作用域及其后代看到，同层重名直接抛错。`restrict(filter)` 编译一条作用域级限制（允许/拒绝名单），但它**要求带作用域的上下文**，否则直接报错——理由是「全局限制会遮蔽所有 Agent」，这在多 Agent 场景里几乎一定是配置错误，所以宁可拒绝。

`setRoot(registry)` 为某个作用域**选择根注册表**，一个作用域只能装一个根。根注册表自己不能反向读 `ctx.tools`，否则抛 `ToolCompositionError`——它只能通过 `setRoot()` 拿到各作用域可见的那些注册。

这套规则解决的是一个具体问题：**同一个工具名可以在不同会话里有不同的实现，而模型永远只看见本会话该看见的那一份**。

### 3.2 六个关口

一次调用依次经过六个关口，每个关口都有明确的否决权。

#### 三个 waterfall 的分工

**`tools/pre-execute`** 裁决四种结果：放行、拒绝、取消、**需要审批**。它是最外层，也是唯一一个能改写调用参数的地方。

**`tools/execute`** 是环绕层——超时、重试、埋点、限流都挂在这里，最内层才是工具体的 `execute`。它**只能替换执行信号，不能改调用身份**：换个工具名、改个参数，那是 `pre-execute` 的事。

**`tools/post-execute`** 处理结果：接受、替换内容、或把它转成一条纠正性的错误。

三者的顺序是硬的。文档里有一句总结很到位：**`ctx.approval` 在守卫之前解决「要不要问人」，而必须不被重排的策略注册成守卫**——守卫求值按「全局层 → 作用域链」的顺序，第一个给出拒绝的短路，后面的守卫不再参与（`packages/core/tools/src/index.ts:592`）。

#### 审批：服务缺失即拒绝

审批由 `ctx.approval` 提供，结局有三种：放行一次、拒绝、取消（`packages/core/tools/src/error-codes.ts`）。但**拿不到审批服务时的行为**才是这条管线最该盯的地方（`packages/core/tools/src/pipeline.ts:568`）：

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

**审批服务不存在、或者这次调用没有 Agent 可路由，一律拒绝，不放行。** 这是整条管线里最重要的一条默认值。

还有一层：**审批事件本身可以落盘**（`approval/asked`、`approval/decided`、`approval/policy` 都在会话事件表里）。「谁在什么时候批准了一次写文件」因此是留痕的，不是只在内存里发生过。

守卫本身也不都是拦截器。超时策略是个 `tools/execute` 包装器：它把执行信号换成派生的截止时间，结束时**用错误码的作用域判定**是否是自己的定时器触发——不这么做就会把外层传下来的 deadline 误判成自己的超时。而「重复工具提醒」这类守卫是**纯建议型**：只在执行后阶段富化模型上下文，不否决调用。

文件系统的门禁位置也遵循同样的原则：「先读后改」的检查挂在 `fs/write-intent`、`fs/edit-intent` 上，位置在 `tool-fs` 之下，因此它对所有走文件工具的调用都生效，而不是某一个工具自己记得检查。

:::warn
守卫与审批的次序如果配错，后果是**静默的**：把审批放到守卫之后，本该弹窗问人的操作会被守卫悄悄拒掉，用户只看到「工具被拒绝」，看不到「本来应该有人来批」。所以装策略时要先问一句：这条策略需要「不被重排」吗？需要就注册成守卫，不需要就挂在 waterfall 上。
:::

:::key
工具管线的默认值可以压成一句：**能力缺失一律拒绝。** 审批服务不在、并发属性没声明、事件类型不认识、参数不是合法 JSON——全部倒向拒绝。这条取向比任何单个功能都重要，因为它让「配置没写对」这件事**在第一次发生时就变成可见的失败**，而不是安静地放行一次。
:::

六道关口在 `ToolExecutionPipeline` 里是三段：`prepare` 跑前两道与审批，`dispatch` 跑执行环绕层，`complete` 投影结果并落盘。下面的交互台把关口排成一条线——**点一关，左边换成那一关的代码**。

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

### 3.3 并发：严格 true 才并行

并发判定在 `packages/core/tools/src/pipeline.ts:170`：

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

四种情况落到独占执行：工具没声明、声明缺失、声明抛异常、返回值不是布尔 `true`。注意 `=== true` 这个写法——返回真值对象也算不行。

**工具没声明自己并发安全，就当它不安全。** 这条比「默认并行」安全得多：写工具的人忘了声明，代价是他的工具变慢；反过来默认并行，代价是数据竞争。

批次调度在 `packages/core/tools/src/batch.ts:54`：独占调用构成**顺序屏障**，并行的走有上限的滚动池（默认 10，`packages/core/tools/src/batch.ts:24`）。而提交是**按模型返回顺序**的（`packages/core/tools/src/batch.ts:139` 的 `commitReady` 只跨连续槽位推进）——**执行可以重叠，但落盘顺序必须与模型给的顺序一致**。

这两条合起来是一条不变量：**模型的上下文里，工具结果永远按它自己请求的顺序排列**，不管实际执行完的顺序是什么。

:::note
「按模型顺序提交」这条经常被当成一种性能妥协，其实它首先是**正确性要求**：模型下一轮读到的历史里，工具结果如果顺序变了，它对「哪个结果对应哪个调用」的判断就可能出错——尤其当两个工具返回相似内容时。执行可以乱，落盘不能乱。
:::

### 3.4 结果形状与取消

结果是成功或失败两种（`packages/core/tools/src/contracts.ts:470`）：

```ts
export type ToolExecutionResult =
  ToolExecutionSuccess | ToolExecutionFailure
```

成功侧带 `value`（执行内的局部值，**不进持久化事件**）、`content`、`additionalContexts`、`concludesTurn`；失败侧带 `error { message, info { name, code, reason? } }`，其中 `reason` 留给用户与诊断，**不进模型可见内容**。

`concludesTurn()` 让 Agent 循环在提交这批结果后停止本轮——「这个工具说完了，别再问了」是工具的一种正当主张。

工具还能往上下文里**追加内容**（`additionalContexts`）：一批工具结果提交之后，追加的内容作为一条用户消息注入。这让「工具在执行时发现了需要告诉模型的事」有了正规通道，而不是靠拼接返回值。追加内容按 FIFO 排队，**注入发生在已记录的工具结果之后**——顺序不能乱，否则模型会读到一条引用了尚不存在结果的上下文。

取消时的两类结局必须分清：**已经启动**的调用不会被丢下，会等到静止才结算成 `ABORTED`；**尚未启动**的记成 `ABORTED_BEFORE_DISPATCH`。调用方信号与包装器替换后的信号是「融合」而不是嵌套 `AbortSignal.any`（`packages/core/tools/src/pipeline.ts:858`），避免包装器把调用方的取消摘掉。

日志侧的次序也很重要：`tool/call` 在调用**开始**时记，`tool/result` 在**提交**时记，并用来源序号指回那次调用。所以从日志看，调用与结果永远配对；取消时尚未启动的调用会补一条合成的结果。


## 四、哪些地方故意不降级：能力缝缺一个角色就退化

### 4.1 能力缝：三角色与搬迁

工具管线是「怎么执行」的答案，「能不能换一个执行世界」是另一个问题。后者由**能力缝**回答。

![能力缝的三角色：缺一个就退化成 fork](figs/dsh-seam.svg)

一个缝由三部分组成：**服务定义**声明接口、**服务提供者**实现它、**消费者**使用它。消费者通常就是模型可见的工具。

| 能力 | 服务定义 | 提供者 | 消费者 |
| --- | --- | --- | --- |
| 文件系统 | `packages/fs/fs` | `fs-local` / `fs-sandbox` | `packages/fs/tool-fs` |
| Shell 执行 | `packages/shell/shell` | `bash-local` / `bash-sandbox` | 工具插件 |
| 模型接入 | `packages/llm/llm` | `llm-deepseek` / `llm-pi-ai` | `packages/core/agent-loop` |
| 子智能体 | `packages/subagent/subagent` | spawn / fork / acp / codex / claude-code | `dsh-tool-subagent` |

**三角色缺一个，缝就退化**。只有定义没有实现，等于一个接口；只有实现没有消费者，等于一段死代码；只有消费者没有定义，等于在具体实现上写分支。

真正值得看的是**搬迁**的效果。文件系统和子进程共享同一个「执行世界」——同一个宿主内核、同一套文件系统。把这两个 provider 一起指向远程沙箱，Bash、PTY、LSP 就整体搬了过去。

![换一个 provider，搬走的是一整族功能](figs/dsh-seam-move.svg)

**不需要为远程场景 fork 一份工具实现。** 这就是能力缝相对于「解耦」的全部差别：解耦让你能替换一个函数，能力缝让你能替换一整个执行环境。

前提是**工具声明自己能跑在哪种世界里**（`bound`、`explicit`、`independent`，`packages/core/tools/src/contracts.ts:96`）。声明了，执行器才知道该把它交给哪个 provider；没声明的工具在换世界之后只能留在原地——所以新写工具时顺手写上这一行，是为将来省事。

另一个常被忽略的前提：**沙箱不是「更严的本地」**。沙箱提供方自己的注释写得很直白——这是同世界约束，共享宿主内核与文件系统；真正的隔离必须换容器、microVM 或远程执行器。所以「启用沙箱」和「隔离充分」不是同一句话。

#### 子智能体

**子智能体** provider 的谱系跨度很大（`packages/subagent/subagent/src/types.ts:331` 的 `SubagentProvider`）：进程内派生、进程内 fork、ACP 委派、Codex 委派、Claude Code 委派、Harness SDK 委派。每个 provider 声明自己支持什么能力、是否继承父上下文。

管理器的策略是「宁可拒绝也不死锁」：默认最多 8 个活跃子体，满了**直接拒绝而不是排队**——等待中的父进程本身占着槽位，排队会死锁；默认只允许直接子级（`packages/subagent/subagent/src/index.ts:200`）。命名规则是父内唯一的 `agent-N`，根恒为 `lead`，完整名是斜杠路径。

#### 模型适配器

**模型适配器**的接口小得出奇（`packages/llm/llm/src/index.ts`）：**唯一必须实现的方法是 `stream(options)`**，其余全是可选钩子——列模型、解析模型、算价格、算重试策略。

适配器注册进 `LlmRuntime`（`packages/llm/llm/src/index.ts:336`），路由提交是**全有或全无**：先全量校验，再在一个同步段里完成「释放旧路由 + 写入新路由 + 广播」，任何观察者都看不到中间空窗。

`llm-deepseek` 这个适配器打的是 **Anthropic Messages 兼容线路**（请求头带 `anthropic-version`，`packages/llm/llm-deepseek/src/adapter.ts:156`），所以动态增减工具需要专门的 beta 通道。适配器只暴露七种流式词汇（`packages/llm/llm/src/types.ts:496`），provider 的私有报文由适配器自己翻译。


## 五、代价：策略密度高的账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 策略密度高 | 插错一层顺序就改变语义 | 第一次装自定义守卫 |
| fail-closed 表现钝 | 配置没写对只看到「工具被拒绝」 | 第一次配错 |
| 并发默认保守 | 没声明的工具全部串行，批量调用变慢 | 第一次批量调工具 |
| 缝的成本在接口先行 | 缝退化成「再加一个 if 分支」 | 第一次加能力 |
| 三角色跨团队 | 缝变成某一家私有的小工具 | 第一次多方协作 |

**策略密度高，改动要谨慎。** 六道关口、三种 waterfall、守卫与审批两套机制，插错一层顺序就会改变语义——比如把审批放进守卫之后，本该问人的操作会被静默拒掉。

**fail-closed 的代价是钝。** 配置没写对的表现是「工具被拒绝」而不是「启动报错」，排查时容易先怀疑工具本身。

**并发默认保守。** 没声明的工具全部串行，模型一次给五个调用时会明显变慢——这是刻意的保守，但确实是性能成本。

**缝的成本在接口先行。** 每加一条缝就要设计定义、提供者、消费者三件；接口没想清楚就动手，最后往往会退化成「再加一个 if 分支」。三个角色还常常分属三个团队：**谁先动、接口归谁管**，不先说清楚，缝就会退化成某一家私有的小工具。

## 六、怎么验证：工具层的故障注入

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

最后一条最容易被忽略：**被拒绝的调用也必须留下结果**。拒绝发生在执行之前，如果只记 `tool/call` 不记结果，重放时就会看到一条永远悬空的调用——模型下一轮收到的是残缺的历史。

## 七、还能接什么：挂上去的能力与两个外壳

### 7.1 运行时还能挂什么

到这一篇为止讲的都是「骨架」。真正的产品形态来自骨架上挂的那些插件——它们全部以同样的方式组合进同一个上下文。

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

这张表最值得看的是**服务名与包名的分离**：`ctx.skills` 由 `packages/skill/skill` 提供，`ctx.skills` 的消费者可以是任何插件；服务名是契约，包名是实现。同一个服务名可以有两个包提供它——比如 `fs-local` 与 `fs-sandbox`——**选择权在配置里，不在代码里**。

沙箱那条尤其值得单说：**无法强制时失败（`SANDBOX_UNAVAILABLE`），绝不降级裸跑**。一个「装不上沙箱就照常在本机跑」的策略，等于把沙箱变成一个可选项——而沙箱的全部意义就在于是不是可选项。

### 7.2 前端与桌面外壳

Web 前端与运行时之间是双通道：**一元调用走 HTTP POST，流走 WebSocket**（`/api/remote.mux`，`packages/api/gateway/src/stream-protocol.ts:8`）。

![浏览器与运行时之间的两条通道](figs/dsh-web-rpc.svg)

浏览器侧的信任边界检查很硬：Host 必须是回环地址、绑定的 IP 字面量，或命中 `trustedHosts` 里声明的 authority（`packages/client/connection/src/api-request-trust.ts:77`）；`Origin` 必须同源，`sec-fetch-site: cross-site` 直接拒绝——**防的是 DNS rebinding，不是身份认证**。所以 `dsh web --host 0.0.0.0` 明确不支持。

桌面版是同一套运行时的另一个外壳：Electron 以 Node 模式拉起 Host 进程（`apps/desktop/src/host-process.ts:254`），跑的是同一份 profile 与 Web 应用，窗口加载打包资源后**不跳转文档**，等启动注入到达再激活客户端插件。凭据由 Electron 为每个 Host 进程随机生成，经私有 IPC 下发，渲染进程拿不到。

这三条合起来说明一件事：**界面与运行时之间只有一条窄接口**，界面不持有运行时状态，所有状态都从日志投影来。所以同一个会话可以在 Web 里开一半、在桌面里开另一半。

还有一层值得单独提：**存储是一个中枢，不是一个实现**。`packages/storage` 只做两件事——把「名字」映射到后端，把「表单」映射到设施；它自己不碰 IO。JSON 与 SQLite 两个后端共用同一份契约测试套件，会话持久化（JSONL）又是另一条线。好处是换存储后端不动调用方，坏处是多了一层间接——排障时先要确认「这次读的是哪个后端」。


## 自检清单

- [ ] 你的工具执行体是纯函数吗？它返回的是 canonical 值还是已经渲染好的内容？
- [ ] 超时、重试次数、限流这些策略，有没有不小心混进模型看得见的描述里？
- [ ] 工具声明了并发安全性吗？没声明的默认串行，你接受这个代价吗？
- [ ] 工具结果落盘的顺序，和模型请求的顺序一致吗？
- [ ] 审批服务缺失时，系统是拒绝还是放行？
- [ ] 守卫与审批的顺序对吗？需要「不被重排」的策略放在守卫里了吗？
- [ ] 工具被拒绝时，日志里留下的是完整的一对调用与结果吗？
- [ ] 你要加的这条「缝」，定义、提供者、消费者三件都齐了吗？谁拥有这个接口？
- [ ] 换一个执行环境时，需要为远程场景单独 fork 一份工具实现吗？
- [ ] 沙箱不可用的时候，系统是失败还是悄悄退回本机执行？

## 小结

这一篇把两条线收在一起：**工具管线是模型与世界的边界，所以它的每个默认值都倒向拒绝**；**能力缝是这套架构最终兑现收益的地方，所以它把「换一个实现」变成「搬走一整族功能」**。

前五篇连起来是一条自上而下的线：内核提供机制（01），装配把机制变成运行时（02），日志给运行时一个唯一事实源（03），循环在事实源之上跑模型（04），工具与缝把能力交出去（05）。每一层都只依赖服务名，不依赖具体实现——这是「一切皆插件」在这套代码里唯一兑现的方式，也是它最值得抄的部分。

代价同样贯穿全系列：依赖顺序要推导、配置层没有编译期检查、日志写入路径变长、失败分支要逐个处理、缝的成本在接口先行。**这套设计适合形态多、替换频繁的系统**；形态单一、追求稳定的小系统，照抄会背上一堆用不上的复杂度。

最后留一句给要动手的人：先抄**唯一事实源的日志**和**fail-closed 的默认值**这两条——它们与插件化无关，独立可用，而且直接消灭一整类「说不清模型当时看见了什么」和「配错了却安静放行」的故障。至于「一切皆插件」，等你的系统真的有了第二个形态再说。

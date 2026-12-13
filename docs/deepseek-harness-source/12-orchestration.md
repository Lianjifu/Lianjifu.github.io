---
title: 编排与脚本化
desc: DeepSeek Harness 源码手记第 12 篇：四种编排原语各画什么形状，身份块与终态结果为什么必须存在，fatal 纪律怎么把脚本误用和子智能体失败分开，以及宿主函数怎么变成程序里的全局变量。
date: 2026-12-21
section: 源码手记
slug: orchestration
---

第 11 篇讲完了一次委派怎么成：谁提供子智能体、运行时怎么派生、结果怎么回收。多个子级要组合成一条流程时，问题换了一个面。任务能切成 N 份互不相干的活，每份要一个子智能体跑完；不写脚本，模型就在回合里调度，这一轮调一个，等回来，读一眼结果，再决定下一轮。N 份活就是 N 个回合，每个回合都要重读一遍上下文、重新判断还剩什么没干。注意力花在重复调度上，不花在干活上。

脚本化把这件事翻过来。模型写一份程序交出去，程序决定谁做什么、并行到什么程度、分几个阶段。计划只写一次。

位置先说清楚。`ctx.workflowEngine` 是一条 seam，一个上下文只允许一个引擎实现，换引擎是换插件而不是改调用点（`packages/workflow/workflow/src/index.ts:163`）。给出实现的是 `packages/workflow/workflow-ptc`，它注入四个服务：子智能体、PTC 运行时、沙箱策略、工作目录（`packages/workflow/workflow-ptc/src/index.ts:106`）。编排工具注册进 `ctx.tools`，环境标成 `independent`（`packages/workflow/tool-workflow/src/index.ts:336`），第 05 篇那六个关口一个不少。特殊的地方只有结果形状：它是一个 `oneOf`，前台跑法给 `runId`、`agentsStarted` 和结果值，后台跑法给 `jobId` 与 `runId`（`packages/workflow/tool-workflow/src/index.ts:383`）。

计划从回合里搬出来之后，难处换成三件。脚本是模型写的代码，选项名可能拼错，`await` 可能忘写，`parallel` 可能写成别的名字；这类错误不能被消融成「某个子任务失败」，否则模型只会拿到一堆 `null`，还以为自己写对了。脚本又要跑在宿主里，它能碰到什么由第 08 篇那套文件策略管。脚本的产物还得变成工具结果，所以终态必须压成一个封闭类型，不能一路抛异常。

这一篇追一次执行：宿主把 `workflowHost` 与四个原语注入 guest，脚本跑完，组合器收口，`WorkflowResult` 兑现，最后变成工具结果。中间停在三处判断：原语怎么组合、宿主函数怎么过 JSON 通道、fatal 在哪一行重新抛出。核心判断是，编排的收益不在「能并行」，在「失败能被分开」；拼错的选项名让整个脚本停下，子智能体自己失败只让那一格变成 `null`。

## 一、一次脚本执行：身份先行，终态兜底

脚本不是从 `agent()` 开始跑的。在 guest 拿到全局变量之前，引擎先做两件事：校验这次运行的身份，确认运行时能强制会话的文件策略。

身份校验在脚本求值之前完成。请求里的 meta 先过校验器，通过之后才发 `workflow/start`；不合形状的 meta 连事件都发不出去，脚本根本没跑（`packages/workflow/workflow-ptc/src/index.ts:137`）。接着检查 PTC 运行时能不能按会话的文件策略划边界，强制不了就直接失败（`packages/workflow/workflow-ptc/src/host.ts:300`）。这两道关都在 guest 之外，脚本里的 `try/catch` 够不着。

过了关，`ctx.ptcRuntime` 的 `resolve` 补齐目录、截止时间与文件策略，`run` 把 guest 送进 PTC 进程（`packages/ptc-runtime/ptc-runtime/src/index.ts:174`）。宿主在 VM 上装好的全局变量只有 `agent`、`parallel`、`pipeline`、`phase`、`log`，加上工具调用原样透传的 `args`（`packages/workflow/workflow-ptc/src/runtime.ts:77`）。脚本最初的同步段有 5 秒的 VM 超时（`packages/workflow/workflow-ptc/src/runtime.ts:99`），之后每一次 `agent()` 都要先拿一个并发槽（`packages/workflow/workflow-ptc/src/runtime.ts:141`）。

脚本的返回值或异常最终都收进 `WorkflowRun.result`。这个 Promise 不会拒绝，脚本失败以 `stopReason: 'error'` 兑现，取消以 `'cancelled'` 兑现（`packages/workflow/workflow/src/runtime-types.ts:44`）。工具层再把这个终态翻成工具结果：`completed` 不算错，`cancelled` 变成 `CANCELLED`，`error` 取 `errorCode`，没有码就退成 `RUN_FAILED`（`packages/workflow/tool-workflow/src/index.ts:199`）。整条执行流里，只有这一步会抛给调用方。

### 1.1 身份先于脚本：`WorkflowMeta` 只能走请求字段

meta 随启动请求一起来，是普通 JSON（`packages/workflow/workflow/src/runtime-types.ts:19`）。字段四个：`name`、`description` 必填，`whenToUse`、`phases` 可选（`packages/workflow/workflow/src/types.ts:47`）。校验器把所有违规一次性列出来（`packages/workflow/workflow-ptc/src/meta.ts:79`），返回的是归一化副本，引擎不持有调用方那个对象（`packages/workflow/workflow-ptc/src/meta.ts:76`）。

`whenToUse` 只是给列表看的一句说明，引擎不读它，也不据此改变任何行为（`packages/workflow/workflow/src/types.ts:54`）。`phases` 同样只是一份展示词汇。`phase()` 调用按精确字符串匹配它（`packages/workflow/workflow/src/types.ts:29`），匹配不上不报错；声明了不等于要跑，脚本可以跳过任何一个声明的阶段，也可以调用一个没声明的阶段。

meta 不能写在脚本里。脚本报 `export const meta = {...}` 会被引擎拒绝，码是 `SCRIPT_PARSE`（`packages/workflow/workflow-ptc/src/index.ts:58`）。引擎从不对脚本文本求值来取身份，身份是数据，从请求字段里来。

需要它的地方有三处。每个 `workflow/*` 事件都带一份 `WorkflowRunInfo`，内容是 id 加 meta（`packages/workflow/workflow/src/types.ts:96`），观察者拿到的是身份快照，不是活的运行句柄。持久记录 `tool-workflow/run-start` 只写 runId 和 name（`packages/workflow/tool-workflow/src/types.ts:14`）。工具卡片按 `meta.name` 命名（`packages/workflow/tool-workflow/src/index.ts:186`）。

代价在这里：身份和脚本是两份东西，模型分别写，引擎不检查两者是否一致。`meta.name` 叫 `audit`，脚本干的却是别的事，没有任何机制拦得住。meta 校验的是形状，不是内容。

### 1.2 终态永不拒绝：`WorkflowResult` 是一个封闭结果

`stopReason` 是封闭联合，三个值：`completed`、`cancelled`、`error`（`packages/workflow/workflow/src/types.ts:64`）。`value` 是脚本的返回值，只有 `completed` 时才有意义（`packages/workflow/workflow/src/types.ts:75`）；非 `completed` 时失败信息放在 `error` 里。

`errorCode` 是机器可路由的码。致命错误结束时它就是那个致命码；脚本自己抛异常或引擎运行时失败时，这个字段缺席（`packages/workflow/workflow/src/types.ts:84`）。`agentsStarted` 记的是 `agent()` 调用次数，两条路径上的口径不同：正常结束时是脚本侧计数，还在排队等并发槽的调用也算进去；取消或进程失败这类终止路径上，它降级成宿主观测到的数量，因为被终止的脚本内部排了多少个调用已经无从得知（`packages/workflow/workflow/src/types.ts:88`）。

`workflow/end` 事件刻意不带 value（`packages/workflow/workflow/src/types.ts:130`）。理由写在那段注释里：观察结果的监听器不该拿到调用方结果的可变别名。需要值的消费方持有 run，等 `result`。

前台调用在抛错之前先调 `exec.signal.throwIfAborted()`，保住调用方取消时 `AbortError` 的身份（`packages/workflow/tool-workflow/src/index.ts:466`）。这一行让「运行被取消」和「运行失败」在工具层保持两种错误，不会因为都走异常通道而混成一种。

代价是结果类型里没有「部分成功」。十个子任务成功三个，脚本要么自己过滤掉 `null`（工具描述里教模型用 `.filter(Boolean)`，`packages/workflow/tool-workflow/src/index.ts:163`），要么整体失败。工具看不出「七成完成」这种状态。

## 二、四个原语画出四种形状

guest 里能用的东西一只手数得完。没有定时器，没有文件系统，没有 Node API，脚本能做的事只有调度。这条限制不是建议，是结构：脚本是控制面，活是子智能体干的（`packages/workflow/tool-workflow/src/index.ts:168`）。`args` 是工具调用带进来的那份输入，原样透传，不校验形状（`packages/workflow/workflow-ptc/src/runtime.ts:84`）。四个原语各自解决一件事，画出的形状并不一样。

### 2.1 `agent()`：一个子智能体跑到完

`agent(prompt, opts)` 启动一个子智能体并等它跑完。opts 支持 `label`、`phase`、`schema`、`provider`、`model` 五个键（`packages/workflow/workflow-ptc/src/runtime.ts:33`），多写一个键就报 `UNSUPPORTED_OPTION`（`packages/workflow/workflow-ptc/src/runtime.ts:255`）。不带 `schema` 时返回子智能体的最终文本，带 `schema` 时返回校验过的对象（`packages/workflow/workflow-ptc/src/runtime.ts:206`）。

带 `schema` 还有一层门控：提供方在启动时就得承诺支持结构化输出（`packages/workflow/workflow-ptc/src/runtime.ts:207`）。子智能体跑完了却没给出结构化值，这一项也是 `null`，不算错（`packages/workflow/workflow-ptc/src/runtime.ts:210`）。

子智能体自己失败时，`agent()` 返回 `null`，不抛（`packages/workflow/workflow-ptc/src/runtime.ts:220`）。这是原语层面最重要的一条：失败是值，不是异常。脚本拿到 `null` 还能决定接下来怎么办，抛出去就只剩组合器兜底。

### 2.2 `parallel()` 与 `pipeline()`：栅栏是唯一区别

`parallel(thunks)` 并发跑一批零参数函数，等全部结束才往下走。这是栅栏。抛错的 thunk 变成 `null`，其余照常（`packages/workflow/workflow-ptc/src/runtime.ts:283`）。

`pipeline(items, ...stages)` 让每个 item 独立穿过若干阶段。阶段之间没有栅栏：item A 的第二阶段可以和 item B 的第一阶段同时跑（`packages/workflow/workflow-ptc/src/runtime.ts:309`）。每个阶段拿到 `(prev, item, index)` 三个参数。某阶段抛错，这一项变 `null`，剩下的阶段不再跑（`packages/workflow/workflow-ptc/src/runtime.ts:335`）。

| 原语 | 并发单位 | 阶段之间 | 失败粒度 | 典型用法 |
| --- | --- | --- | --- | --- |
| `agent()` | 一个子智能体 | 无 | 抛错或 `null` | 单份活 |
| `parallel()` | 每个 thunk 一个 | 有栅栏 | 每项一个 `null` | 一批互不相干的活 |
| `pipeline()` | 每个 item 一条链 | 无栅栏 | 每项一个 `null` | 一批活各走同一条流水线 |
| `phase()` | 不启动任何东西 | 无 | 无 | 给观察者分组 |

两种组合器的差别只有一条栅栏，后果却很大。`pipeline()` 的无栅栏是它比 `parallel()` 快的唯一原因，也是它最容易写错的地方。阶段 B 想看到阶段 A 的全部结果，就做不到；那不是 pipeline 的形状，只能用 `parallel()` 包一层，而那会把栅栏加回来。

### 2.3 `phase()` 只改标签，不改调度

`phase(title)` 只做两件事：记下当前阶段标题，通知观察者（`packages/workflow/workflow-ptc/src/runtime.ts:350`）。它不启动任何东西，也不改变并发结构。后续的 `agent()` 调用会带上这个阶段标题，除非自己显式传了 `phase` 选项。

这个原语看起来最轻，却是观察者唯一的阶段信号。没有它，事件流里只有一串 `agent-start` 与 `agent-end`，看不出脚本走到哪一段。它也不做校验之外的判断：标题不是非空字符串就抛 `INVALID_ARGUMENT`，合法字符串原样记下。

<div class="dsh-lab" id="dsh-lab-orchestration">
<div class="dsh-lab-head"><b>四种原语画出的形状</b><span>点一种，左边换成它的实现</span></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="agent">
<div class="dsh-code-head"><span>1 agent() · 一个子智能体跑到完</span><em>runtime.ts:161</em></div>
<pre><code>// packages/workflow/workflow-ptc/src/runtime.ts:161
const seq = ++this.started
await this.acquireSlot()
try {
  const run = await this.children.startAgent({
    prompt: rawPrompt,
    ...opts.schema !== undefined ? { schema: opts.schema } : {},
  })
  const result = await run.result
  if (result.stopReason === 'completed') return extractTextContent(result.output)
  return null
} finally {
  await run.dispose()
  this.releaseSlot()
}</code></pre>
<p class="dsh-code-note">失败不是抛错，是这一项拿到 null。</p>
</div>
<div class="dsh-code-panel" data-code="parallel">
<div class="dsh-code-head"><span>2 parallel() · 栅栏</span><em>runtime.ts:283</em></div>
<pre><code>// packages/workflow/workflow-ptc/src/runtime.ts:283
return Promise.all(thunks.map(async (thunk) => {
  try {
    return await thunk()
  } catch (error: unknown) {
    if (isFatalWorkflowError(error)) throw error
    return null
  }
}))</code></pre>
<p class="dsh-code-note">等齐了才继续；抛错的那一项变 null。</p>
</div>
<div class="dsh-code-panel" data-code="pipeline">
<div class="dsh-code-head"><span>3 pipeline() · 无栅栏</span><em>runtime.ts:309</em></div>
<pre><code>// packages/workflow/workflow-ptc/src/runtime.ts:323
return Promise.all(rawItems.map(async (item, index) => {
  let value: unknown = item
  try {
    for (const stage of stages) {
      value = await stage(value, item, index)
    }
    return value
  } catch (error: unknown) {
    if (isFatalWorkflowError(error)) throw error
    return null
  }
}))</code></pre>
<p class="dsh-code-note">每项独立穿链，阶段之间不互相等待。</p>
</div>
<div class="dsh-code-panel" data-code="phase">
<div class="dsh-code-head"><span>4 phase() · 只改标签</span><em>runtime.ts:350</em></div>
<pre><code>// packages/workflow/workflow-ptc/src/runtime.ts:350
private phase(title: unknown): void {
  if (typeof title !== 'string' || title.length === 0) {
    throw new WorkflowError(
      'phase() requires a non-empty title string', 'INVALID_ARGUMENT')
  }
  this.currentPhase = title
  this.observer.phase(title)
}</code></pre>
<p class="dsh-code-note">只影响后续 agent() 的分组标签，不影响调度。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<svg class="dsh-flow-svg" viewBox="0 0 300 380" role="img" aria-label="四种编排原语各自的执行形状">
<g class="dsh-node" data-pick="agent" tabindex="0" role="button" aria-label="agent">
<circle cx="24" cy="40" r="12"/><text class="dsh-num" x="24" y="44">1</text><text class="dsh-node-label" x="44" y="45">agent()</text>
<rect x="150" y="32" width="34" height="16" rx="4" fill="#f2f2ef" stroke="#cfd2d6"/>
<line x1="184" y1="40" x2="212" y2="40" stroke="#1f5c8b" stroke-width="1.6"/>
<rect x="214" y="30" width="50" height="20" rx="4" fill="#eaf2f8" stroke="#1f5c8b"/>
<text class="dsh-num" x="239" y="44">child</text>
</g>
<g class="dsh-node" data-pick="parallel" tabindex="0" role="button" aria-label="parallel">
<circle cx="24" cy="140" r="12"/><text class="dsh-num" x="24" y="144">2</text><text class="dsh-node-label" x="44" y="145">parallel()</text>
<line x1="150" y1="140" x2="176" y2="120" stroke="#1f5c8b" stroke-width="1.6"/>
<line x1="150" y1="140" x2="176" y2="140" stroke="#1f5c8b" stroke-width="1.6"/>
<line x1="150" y1="140" x2="176" y2="160" stroke="#1f5c8b" stroke-width="1.6"/>
<line x1="196" y1="116" x2="196" y2="164" stroke="#a2541f" stroke-width="2.4"/>
<line x1="196" y1="120" x2="222" y2="120" stroke="#2f7d5b" stroke-width="1.6"/>
<line x1="196" y1="140" x2="222" y2="140" stroke="#2f7d5b" stroke-width="1.6"/>
<line x1="196" y1="160" x2="222" y2="160" stroke="#2f7d5b" stroke-width="1.6"/>
</g>
<g class="dsh-node" data-pick="pipeline" tabindex="0" role="button" aria-label="pipeline">
<circle cx="24" cy="240" r="12"/><text class="dsh-num" x="24" y="244">3</text><text class="dsh-node-label" x="44" y="245">pipeline()</text>
<rect x="150" y="228" width="34" height="16" rx="4" fill="#eaf2f8" stroke="#1f5c8b"/>
<rect x="222" y="228" width="34" height="16" rx="4" fill="#eaf2f8" stroke="#1f5c8b"/>
<line x1="184" y1="236" x2="218" y2="236" stroke="#1f5c8b" stroke-width="1.6"/>
<line x1="150" y1="236" x2="150" y2="272" stroke="#6b7280" stroke-width="1.4"/>
<line x1="150" y1="272" x2="222" y2="272" stroke="#6b7280" stroke-width="1.4"/>
<line x1="256" y1="236" x2="256" y2="272" stroke="#6b7280" stroke-width="1.4"/>
</g>
<g class="dsh-node" data-pick="phase" tabindex="0" role="button" aria-label="phase">
<circle cx="24" cy="340" r="12"/><text class="dsh-num" x="24" y="344">4</text><text class="dsh-node-label" x="44" y="345">phase()</text>
<line x1="150" y1="344" x2="270" y2="344" stroke="#cfd2d6" stroke-width="1.6"/>
<path d="M 160,344 L 160,326 L 210,326 L 210,344" fill="none" stroke="#1f5c8b" stroke-width="1.6"/>
<path d="M 220,344 L 220,326 L 262,326 L 262,344" fill="none" stroke="#a2541f" stroke-width="1.6"/>
</g>
</svg>
</div>
</div>
<p class="dsh-lab-note">橙色竖线是栅栏。第三种形状里没有它——这是 pipeline 与 parallel 的唯一区别。</p>
</div>

![四种编排原语各自画出的形状](figs/dsh-orchestration-primitives.svg)

### 2.4 并发不是无限的：一个 FIFO 槽位与三道闸

`agent()` 调用要先拿一个并发槽，槽是先进先出的（`packages/workflow/workflow-ptc/src/runtime.ts:141`）。槽的上限默认按机器核数算，取 `min(16, max(1, cores - 2))`（`packages/workflow/workflow-ptc/src/index.ts:144`）。超过上限的调用排队，不失败。

另外三道闸兜的是另一类事故。单次运行总的 `agent()` 次数默认 1000，是失控循环的兜底（`packages/workflow/workflow-ptc/src/index.ts:111`）；一次 `parallel()` 或 `pipeline()` 收到的条目数默认 4096（`packages/workflow/workflow-ptc/src/index.ts:112`）；脚本最初那段同步代码有 5 秒的 VM 超时（`packages/workflow/workflow-ptc/src/runtime.ts:99`）。

槽位和上限管的不是一件事。槽位限制同时在跑的子智能体数，超了排队；总上限限制整个脚本一共能启动多少次，超了报 `AGENT_CAP`。一个脚本可以只有四个并发槽，却因为循环里反复启动而撞上 1000 次的总上限。这两条失败路径看起来都像「跑不动」，停的位置完全不同。

## 三、宿主函数怎么变成程序里的全局变量

编排脚本跑在 PTC 运行时里。`ctx.ptcRuntime` 是一条 seam，两个方法：`resolve` 补齐目录、截止时间与文件策略，`run` 执行（`packages/ptc-runtime/ptc-runtime/src/index.ts:174`）。绑定模型可以压成一条规则：每个命名空间变成程序里的一个全局对象，成员是异步可调用的函数（`packages/ptc-runtime/ptc-runtime/src/types.ts:58`）。

这条规则背后隔着一条进程边界。宿主在 Node 进程里，guest 在 PTC 子进程里，两边靠 JSON 线格式通信。脚本里写 `await workflowHost.startChild(...)`，实际发生的是参数被快照、编码、过通道、在宿主侧解码、调用真实函数、返回值再按相反方向回来。理解这条通道，才能理解为什么返回值只能是无损 JSON，以及为什么一个被拒绝的成员调用会带成员名。

### 3.1 命名空间是空原型对象，成员是 async 函数

Node 提供方的实现值得看一眼。命名空间对象是 `Object.create(null)` 造的空原型对象，成员用 `defineProperty` 挂上去，每个成员是一个 async 函数（`packages/ptc-runtime/ptc-runtime-node/src/bootstrap.ts:352`）。调用时先把参数用 `snapshotPtcJsonValue` 脱离出去，参数不是无损 JSON 就抛错（`packages/ptc-runtime/ptc-runtime-node/src/bootstrap.ts:364`）；宿主返回后再快照一次，返回值不是无损 JSON 也抛错（`packages/ptc-runtime/ptc-runtime-node/src/bootstrap.ts:372`）。整个通道走 JSON 线格式，跨进程。

空原型是一个安全选择。guest 里的命名空间对象没有 `__proto__` 那条链可以爬，`Object.prototype` 上的方法也拿不到。脚本能看到的只有显式挂上去的成员。

命名空间还可以声明一个错误类。运行时注入一个真正的错误构造器，成员调用被拒绝时抛出的就是它的实例，并且带上被拒成员的名字（`packages/ptc-runtime/ptc-runtime-node/src/bootstrap.ts:316`）。这条规则是给「程序要能分辨自己调错了哪个成员」用的。错误消息里没有成员名，脚本只能看到一句「调用失败」。

绑定全局的名字有硬规则：必须是合法标识符，不能是 ECMAScript 关键字，不能是 `console`、`inspect`、`Image` 这三个运行时保留名，同一个程序里不能重复（`packages/ptc-runtime/ptc-runtime-node/src/bindings.ts:17`）。保留名清单在 `packages/ptc-runtime/ptc-runtime/src/index.ts:30`。名字冲突在绑定阶段就失败，不会等到脚本运行到一半才发现自己覆盖了一个宿主对象。

### 3.2 `workflowHost` 的五个成员与一段生成的 guest

编排用的是 `workflowHost` 这一个命名空间，五个成员：`begin`、`startChild`、`childResult`、`disposeChild`、`progress`（`packages/workflow/workflow-ptc/src/host.ts:193`）。脚本所在的 guest 是一段自包含的 ESM 模块，用 data URL 送进 PTC 进程（`packages/workflow/workflow-ptc/src/host.ts:28`）。

这段 guest 源码是生成物。仓库里存的是把 VM 辅助函数打包成一段字符串的产物（`packages/workflow/workflow-ptc/src/guest-source.ts:1`）。改 guest 的行为要改生成前的辅助函数再重新打包，直接改那串字符串会在下一次生成时被覆盖。排障时栈里出现的是生成后的位置，与生成前的源码对不上，得先回到生成物。

四个原语与 `workflowHost` 的关系是单向的。脚本只看见 `agent()` 这类原语，原语内部调 `workflowHost.startChild` 与 `childResult`，后者再穿过 JSON 通道回到宿主。脚本看不见 `workflowHost`，也就没法绕过原语直接操作子智能体的生命周期。这一层收口让原语可以换实现，只要五个成员的行为不变。

### 3.3 失败分类有八种，编排只看到一段文本

输出与失败是两份独立的事实。输出按发出顺序存在 `output` 数组里，文本与图片分开记（`packages/ptc-runtime/ptc-runtime/src/types.ts:13`）。失败是结果上的一个字段，不是 `run()` 的拒绝（`packages/ptc-runtime/ptc-runtime/src/types.ts:154`）。

失败有八种互不替代的类别（`packages/ptc-runtime/ptc-runtime/src/types.ts:148`）：程序抛错是 `exception`，预算耗尽是 `timeout`，中止是 `abort`，子进程死了是 `worker-exit`，完成值不是 JSON 是 `invalid-output`，完成值超限是 `output-limit`，控制通道出乱子是 `protocol`，沙箱装不上是 `sandbox-unavailable`。

这八种在 Node 提供方里是分开判的：子进程自己退出算 `worker-exit`（`packages/ptc-runtime/ptc-runtime-node/src/worker.ts:118`），超时算 `timeout`（`packages/ptc-runtime/ptc-runtime-node/src/worker.ts:130`），信号中止算 `abort`（`packages/ptc-runtime/ptc-runtime-node/src/worker.ts:116`），沙箱起不来算 `sandbox-unavailable`（`packages/ptc-runtime/ptc-runtime-node/src/worker.ts:415`）。

输出有预算。`OutputLedger` 把所有文本和图片按字节合并计量，超了就截断并置 `outputTruncated`；失败信息优先保留，输出让位（`packages/ptc-runtime/ptc-runtime-node/src/output-ledger.ts:47`）。这条优先级是有意的：一个被截断的结果里，最该留下的是它为什么失败。

宿主还能往程序里递两种特别的值。`PtcImage` 是一张存好的图片，程序拿到的是它在执行环境里的路径（`packages/ptc-runtime/ptc-runtime/src/image.ts:6`）。`PtcInspectableValue` 把一份 JSON 数据和一段宿主写的文本绑在一起，程序直接查看这个对象时看到的是那段文本，拷贝或者改过字段之后看到的就是普通格式（`packages/ptc-runtime/ptc-runtime/src/inspectable-value.ts:5`）。这两种都不走 JSON 通道的普通路径，编排的脚本用不上它们。

编排这一层看不到这套分类。`workflow-ptc` 只把失败类别和文本拼进一条错误消息（`packages/workflow/workflow-ptc/src/host.ts:318`），`workflow/end` 事件里也只有 stopReason 和错误文本。脚本崩了、沙箱没装上、宿主被杀了，在编排结果里长得一样。要区分只能去翻底层运行时自己的日志。

![宿主函数经过 JSON 通道变成程序里的全局对象](figs/dsh-orchestration-binding.svg)

## 四、致命与可降级之间有一条线

`WorkflowError` 有两个字段：`code` 与 `fatal`（`packages/workflow/workflow/src/index.ts:137`）。这个标志的出厂取值是 `true`（`packages/workflow/workflow/src/index.ts:143`）。码有十二个（`packages/workflow/workflow/src/index.ts:111`）：`SCRIPT_PARSE`、`META_INVALID`、`INVALID_ARGUMENT`、`UNSUPPORTED_OPTION`、`UNSUPPORTED_SCHEMA`、`AGENT_CAP`、`ITEM_CAP`、`AGENT_START`、`AGENT_RESULT`、`RESULT_UNSERIALIZABLE`、`CANCELLED`、`RUN_FAILED`。

这条线画在「谁写错了」上。脚本作者用错了钩子，错误出在控制面，整批结果不可信；子智能体自己失败，错误出在数据面，其余项还能用。两类错误混在一起，脚本就失去了自纠能力：模型看到一堆 `null`，分不清是自己参数拼错还是任务真的失败。

### 4.1 该 fatal 的是脚本作者用错了钩子

选项名拼错、参数类型不对、`schema` 超出支持的子集、`parallel()` 收到非函数、脚本返回值不是 JSON，这些是脚本自己的错，不是执行环境的意外。组合器因此有一条纪律：`parallel()` 和 `pipeline()` 遇到 fatal 错误直接重新抛出，不把它映射成 `null`（`packages/workflow/workflow-ptc/src/runtime.ts:302`）。一个拼错的选项名必须让整个脚本停下来，不能消融成「看起来像某个子智能体失败了」。

fatal 的判定用的是宿主 realm 的 `instanceof`（`packages/workflow/workflow/src/index.ts:152`）。脚本 realm 里造不出一个真的 `WorkflowError`，所以致命性既不能被伪造，也不会被意外溶解。这个判据比读一个布尔字段更硬：脚本可以复制 `{ code, fatal: true }` 这个形状，但拿不到宿主 realm 的原型链。

### 4.2 该降级的是子智能体自己失败

子智能体跑完了，失败了，原因在它那边；这一项变 `null`，其余项照常（`packages/workflow/workflow-ptc/src/runtime.ts:220`）。阶段里的普通脚本错误同理：这一项变 `null`，后面的阶段跳过（`packages/workflow/workflow-ptc/src/runtime.ts:335`）。这两处降级都有明确的边界，失败被关在一个格子里。

两个跟子智能体有关的码要分清。`AGENT_START` 是子智能体压根没起来，提供方在启动阶段抛错（`packages/workflow/workflow-ptc/src/runtime.ts:188`）。`AGENT_RESULT` 是它起来了、跑了，宿主转达结果的时候被拒绝（`packages/workflow/workflow-ptc/src/runtime.ts:203`）。前者是编排没派出去，后者是派出去了收不到回音。

有一处例外要单独记：宿主转达的子智能体结果如果被拒绝，那不是「子智能体失败」，是提供方坏了。这种情况按 `AGENT_RESULT` 当 fatal 处理（`packages/workflow/workflow-ptc/src/runtime.ts:203`）。一个坏掉的提供方不能读成一次普通的任务失败，否则脚本会拿着七个 `null` 继续往下跑，把基础设施故障伪装成业务结果。

### 4.3 fatal 的执行点在组合器，不在语言

`fatal` 的执行点在组合器的 catch 里，不在语言里。脚本自己 `try/catch` 住这个错误再原样抛出，组合器照样认出它；脚本改抛一个普通对象，fatal 就被降级成了 `null`。所以 `fatal` 约束的是组合器的行为，不是脚本的语法。

这带来一个反直觉的后果：脚本作者可以用 `try/catch` 把一次本该致命的错误吞掉，然后继续跑。引擎不会阻止，因为从它的位置看，脚本只是捕获并处理了一个异常。代价是纪律靠脚本作者维持，模型通常不会写这种 `try/catch`，但一旦写了，防线就在脚本这一侧。

fatal 是全有全无。十个任务里因为第九个的选项名写错，前八个的结果全丢。补救只能靠脚本自己 `try/catch` 再决定怎么办，而那等于把 fatal 的判定权交回给脚本。

![失败分流：致命错误与可降级错误走两条路](figs/dsh-orchestration-fatal.svg)

### 4.4 脚本决定谁做什么，子智能体管自己的生死

编排是脚本决定谁做什么。启动几个、并发多少、分几个阶段，全在脚本里写死。子智能体是运行时自己派生一个 agent，派生规则由提供方与模型决定，脚本无权参与。

两者的生命周期归谁管也不同。编排的运行由持有者拥有：`WorkflowRun` 上有 `cancel` 和 `dispose`，谁拿到 run 谁负责收场（`packages/workflow/workflow/src/runtime-types.ts:40`）。编排里每个 `agent()` 调用都记在发起它的那个 agent 名下（`packages/workflow/workflow/src/runtime-types.ts:17`），子智能体自己的生死归子智能体那条线管。

还有两件事脚本看不见。启动请求上可以带 `subagentProvider` 与 `maxTotalAgents` 两个覆盖项（`packages/workflow/workflow/src/runtime-types.ts:27`），它们是引擎级的：脚本既读不到也改不了。请求的总上限还要跟部署天花板比一比，超过天花板直接报 `INVALID_ARGUMENT`（`packages/workflow/workflow-ptc/src/index.ts:85`）。这两项留给消费方，用来把一次编排钉在某个提供方上，或者把它的规模压小。

文件策略在这里是硬约束。`workflow-ptc` 把会话的文件策略交给 PTC 执行（`packages/workflow/workflow-ptc/src/index.ts:169`），跑之前检查运行时能不能强制这个策略；不能强制就直接失败，不降级（`packages/workflow/workflow-ptc/src/host.ts:300`）。这一条的取向和第 08 篇的沙箱策略是同一套。

一条可以直接验证的差别：编排脚本里没有编排。VM 上只装了四个原语加 `log` 和 `args`（`packages/workflow/workflow-ptc/src/runtime.ts:77`），脚本拿不到 `workflow` 工具，所以没法在一个工作流里直接起另一个工作流。嵌套只能绕一圈，让子智能体去调 `workflow` 工具。

想让某个阶段的策略和别的阶段不一样，只能靠 `agent()` 的 `provider`、`model` 选项逐个改，没有「按阶段批量换策略」的写法。阶段是标签，不是策略容器。

![编排与子智能体：谁决定，谁管生命周期](figs/dsh-orchestration-boundary.svg)

## 五、前台、后台与可换的引擎，以及要注入的故障

前台调用直接 `await run.result`，拿到结果就返回（`packages/workflow/tool-workflow/src/index.ts:460`）。后台调用带 `run_in_background: true`，把这次运行注册成 `ctx.jobs` 里的一个作业，立刻返回作业 id，运行值随作业完成通知一起到（`packages/workflow/tool-workflow/src/index.ts:265`）。作业归调用它的 agent 所有，杀作业就是取消这次运行（`packages/workflow/tool-workflow/src/index.ts:312`）。

### 5.1 进度、记录与事件是三样东西

后台跑的进度会流进作业的输出环。`phase`、`log`、每个成员的开始与结束都转成 `log` 通道的文本（`packages/workflow/tool-workflow/src/record.ts:40`）。这些文本是给人看的，`job_output` 不渲染它们。

顶层运行还会写一条持久记录：一次运行一条 `tool-workflow/run-start`，每个成员一对 `agent-start` 与 `agent-end`，最后一条 `tool-workflow/run-end`（`packages/workflow/tool-workflow/src/types.ts:14`）。第一次 append 失败就禁用这次运行的全部后续写入，日志保持为空或者一段合法的前缀，工具结果不受影响（`packages/workflow/tool-workflow/src/index.ts:112`）。记录是旁路，坏了不能拖垮运行。

进度事件不是一条一条送出去的。guest 把事件排队，一批一批交给宿主（`packages/workflow/workflow-ptc/src/guest.ts:21`）；第一批保证在同步脚本抢住事件循环之前到宿主（`packages/workflow/workflow-ptc/src/guest.ts:37`）。收尾时要把在途的那批排干，否则最后一条进度会落在结果之后（`packages/workflow/workflow-ptc/src/guest.ts:68`）。代价是进度近似：脚本跑得极快时，中间的 phase 可能一批都不落。

事件与记录是两回事。`workflow/*` 事件是仅供观察的 emit，载荷是数据快照，订阅者拿不到 `cancel`，也没有 `dispose`（`packages/workflow/workflow/src/index.ts:181`）。每个监听器收到自己的载荷副本，监听器抛错只被记进日志，不影响别的监听器，也不会让运行失败。记录是写进会话日志的，事后能查；事件只活在当下。

引擎可换。`dsh-tool-workflow` 只依赖 `ctx.workflowEngine`，模型看到的工具描述与结果形状都不随引擎变（`packages/workflow/tool-workflow/src/index.ts:43`）。代价是模型什么时候用这个工具，靠的是系统提示词里的一条说明：「只在用户明确要求工作流或大规模多智能体编排时用」（`packages/workflow/tool-workflow/src/index.ts:331`）。这条约束是提示，不是机制；模型判断错了，就会用编排去做本该两三次子智能体调用就完的小事。

![一次运行里的事件线与记录线](figs/dsh-orchestration-run.svg)

### 5.2 账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 脚本错了整批归零 | 一个选项名拼错，fan-out 全部作废 | 模型写错一个钩子参数 |
| fatal 拦在组合器里 | 脚本自己 catch 之后，致命性可以消失 | 模型在脚本里包了 try/catch |
| 结果没有部分成功 | 七成完成与全部失败长得一样 | 需要区分「部分可用」 |
| 计数有两套口径 | 取消后的 `agentsStarted` 小于实际发起数 | 运行被取消 |
| meta 与脚本各写各的 | 名字叫 `audit`，脚本干的是别的 | 模型同时写两份东西 |
| PTC 的失败分类被丢掉 | 沙箱没装上与脚本崩了是同一种 `error` | 运行期失败要分因 |
| 跨进程绑定有成本 | 每个子智能体一次 JSON 往返 | 大规模 fan-out |
| 编排不能嵌套 | 脚本里没有 workflow 工具 | 想在工作流里起工作流 |
| 提示词不是机制 | 模型给小活也开编排 | 模型判断失误 |

账单里最重的一笔是 fatal 的全有全无。它换来的是「脚本写错了必须立刻死」这条纪律，而这条纪律是整个编排能被模型自纠的前提。代价是全批归零：十个任务里第九个的参数拼错，前八个的结果全丢。

第二笔是结果类型里没有部分成功。`WorkflowResult` 只有一个 `stopReason`（`packages/workflow/workflow/src/types.ts:64`），工具层拿到的要么是完整值，要么是 `isError`。想做「先交七成、剩下的标记出来」的应用，得自己在脚本里把状态编进返回值。

第三笔是身份与内容各写各的。meta 是数据、脚本是代码，两份都由模型产出，引擎只校验 meta 的形状。要让两者对齐，只能靠模型自觉，或者在工具描述里多说一遍。

第四笔是编排丢掉了底层运行时的失败分类。PTC 那八种失败类别在 `workflow-ptc` 这一层被压成一段文本（`packages/workflow/workflow-ptc/src/host.ts:318`）。脚本崩了、沙箱装不上、宿主被杀了，在结果里长得一模一样。

还有一笔不显眼：跨进程绑定的成本落在大规模 fan-out 上。每个 `agent()` 的参数与结果都要过一次 JSON 快照与编码，子智能体越多，通道上的往返越多。这也是并发槽默认按核数取一个不大上限的原因之一。

### 5.3 注入故障，看它停在哪

验证这套编排，从终态类型下手最省事。`WorkflowResult` 的四个字段（`packages/workflow/workflow/src/types.ts:73`）加 `errorCode` 的枚举就是全部可观察面：值、原因、失败文本、机器码、计数。日志是给人看的，这几个字段是给测试看的。

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| meta 形状非法 | meta 少一个 `description` | 启动就抛 `META_INVALID`，没有 `workflow/start` 事件，脚本没跑 |
| 身份不能写在脚本里 | 脚本第一行写 `export const meta = {...}` | 抛 `SCRIPT_PARSE`，错误信息说 meta 走请求字段 |
| 选项名拼错 | 写 `agent('x', { lable: 'a' })` | `UNSUPPORTED_OPTION`，整个脚本失败，不是那一项 `null` |
| schema 超出子集 | schema 里写 `pattern` | `UNSUPPORTED_SCHEMA`，脚本失败 |
| 子智能体失败只影响一项 | 一个 `agent()` 的子智能体失败 | `parallel()` 里那一项是 `null`，其余项有值 |
| 阶段错误丢一项 | `pipeline()` 的第一阶段对某一项抛错 | 那项是 `null`，后面的阶段不再跑 |
| 总上限会兜底 | 让脚本循环调用 `agent()` 超过 `maxTotalAgents` | `AGENT_CAP`，错误信息里带着上限数字 |
| 单次条目上限 | `parallel()` 传入超过 `maxItemsPerCall` 的数组 | `ITEM_CAP` |
| 脚本自己的异常没有码 | 脚本里 `throw new Error('x')` | `stopReason` 是 `error`，没有 `errorCode`，工具以 `RUN_FAILED` 失败 |
| 取消有独立身份 | 父步骤 abort | `stopReason` 是 `cancelled`，工具以 `CANCELLED` 失败 |
| 返回值必须是 JSON | `return` 一个函数 | `RESULT_UNSERIALIZABLE` |
| 宿主转达的失败是致命的 | 让子智能体提供方抛错 | `AGENT_RESULT`，脚本整体失败，不降级成 `null` |
| 沙箱不可用就失败 | 会话策略不是 `danger-full-access`，而运行时不支持文件策略 | 报「workflow runtime cannot enforce the ... file policy」，脚本没跑起来 |

其中三条最容易测错。「脚本自己抛异常」和「钩子误用」的 `stopReason` 都是 `error`，差别在 `errorCode`：前者没有码，工具以 `RUN_FAILED` 失败；后者带着精确的码。只看 stopReason 会以为两者一样。

「宿主转达的失败」不能降级成 `null`。这是 fatal 纪律里最容易写错的一处：一个坏掉的提供方如果被当成普通任务失败，脚本会拿着七个 `null` 继续往下跑。测的时候要让提供方抛错，而不是让子智能体失败，两个故障点隔着一层。

「沙箱不可用」在编排里是一条独立的失败。编排的脚本要跑在 PTC 里，PTC 要按会话的文件策略强制边界。运行时给不出这个强制时，编排选择失败而不是裸跑（`packages/workflow/workflow-ptc/src/host.ts:301`）。这条不变量平时根本不出现，要单独测一次。

验证顺序建议照执行流来：先验身份与终态，再验原语的失败粒度，最后验 fatal 与宿主通道。身份错了，后面的现象都跟着错位；终态类型不对，故障注入的观察面就没了。

## 六、结语：把调度从回合里搬出来之后

这套编排收束成一条规则：模型只写计划，程序负责调度；身份走请求字段，终态是一个封闭结果，fatal 只留给脚本作者写错的地方。四个原语、五个 `workflowHost` 成员、十二个错误码，都是这条规则的展开。

编排层的取舍是让失败分得开。脚本写错了就立刻死，因为让一个拼错的选项名变成七个 `null` 比直接失败更难查；子智能体失败了就只丢一格，因为基础设施故障和业务失败不能用同一种方式收场。代价是全有全无：致命错误不保留部分结果，终态里也没有「七成完成」这一档。

如果你的运行时也在做编排，有一个问题值得先回答：`parallel()` 里一项失败时，你是取消所有兄弟任务，还是让它们跑完？前者省资源，但会让「失败一格」变成「整批取消」；后者保住其余结果，却要接受失败后还在消耗的并发槽。这里的实现选了后者，因为 `parallel()` 的语义是等齐，不是短路。你们的编排层选的是哪一边？

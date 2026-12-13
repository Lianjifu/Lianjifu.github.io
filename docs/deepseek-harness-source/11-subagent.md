---
title: 子智能体与跨进程委派
desc: DeepSeek Harness 源码手记第 11 篇：一次委派怎样被拆成能力声明、准入所有权与孩子生命周期三份契约，进程内 spawn 与 fork 的 seed 切点在哪，外部 backend 的边界为什么落在进程上。
date: 2026-12-20
section: 源码手记
slug: subagent
---

一次委派在工具层只有一个 `startActivation` 调用，进到源码里却被拆成三份互不相邻的契约。provider 回答「我能怎么开始一个孩子」，manager 回答「这次创建准不准、谁拥有它、失败怎么退」，孩子的会话日志回答「它和父到底是什么关系」。三份契约分开之后，最难的一步不是创建，而是创建之前的拒绝：能力不支持、深度超限、名字被占、容量满了，都要在动任何运行时状态之前停下来。

`SubagentRuntime` 是这三份契约交汇的地方。它作为 `subagents` 服务挂在 Cordis 的插件树上，声明依赖 `workingDirectory` 与 `sessionProjections`（`packages/subagent/subagent/src/index.ts:202`），等 `agents` 服务注入后才构造 manager（`packages/subagent/subagent/src/index.ts:223`）。provider 注册在服务自己的 Map 里（`packages/subagent/subagent/src/index.ts:203`），manager 负责准入、树根、容量、目录事件与回收。工具层、team 任务板和宿主控制面都只是它的调用方，不拥有孩子的生命周期。

这里跟一个本地 fork 孩子的完整生命周期：模型调用委派工具，工具拼出 `SubagentActivationSpec` 交给 `startActivation`，服务层查能力后分派给 manager；manager 先在 await 之前抢名字、算深度、抓父的权限状态，再在子锁里建会话、投首条消息、写目录事件、标记接受；孩子跑完后 watcher 观察空闲状态，`finishDisposal` 按固定顺序释放句柄、退容量槽、通知父、发 `subagent/end`，最后才 resolve 结果。失败路径按同样的顺序往回退，区别只在于退到哪一步。

外部 backend 走另一条分支。它不声明 `continuable`，只实现 `start`，返回一个执行句柄；边界因此从「同一个进程里的一个 session」变成「另一个进程」。第 12 篇讲多个子级怎样被编排成流程，这一篇先把单个孩子的准入、创建、消息、枚举与回收走完。

## 一、十一步准入：一次委派从请求到结果

本地孩子的 `provider.start` 从头到尾不会被调用。provider 只声明 `continuable = true`，manager 接管身份预留、历史选择、组合、Agent 创建、首条消息、冷恢复、所有权与拆除（`packages/subagent/subagent/src/types.ts:315`）。这条分工决定了准入顺序：所有判断都发生在 manager 里，provider 看不到孩子的 Agent、句柄、轮次和 teardown。

### 1.1 请求进入服务层：先查能力，再碰运行时

`startActivation` 的前半段没有副作用。它先按名字取 provider，缺了就抛 `NO_PROVIDER`；带 `childId` 的请求必须落到本地 backend，否则抛 `UNSUPPORTED_CAPABILITY`；再校验 `maxDepth` 的数值形态（`packages/subagent/subagent/src/index.ts:275`）。接着 `assertCapabilities` 逐条比对请求要的四个能力位（`packages/subagent/subagent/src/index.ts:658`），最后确认调用方是那个确切的在线父 agent，不是同 id 的另一个实例（`packages/subagent/subagent/src/index.ts:283`）。

能力检查里有一条容易漏看的联动：请求 `agentPreset` 时，provider 必须支持这个位；同时它不能 `inheritsParentContext`（`packages/subagent/subagent/src/index.ts:659`）。原因是独立 preset 换掉的是孩子的整套组装，而继承了父对话的孩子已经带着父的组装跑了那段 seed，两者对不上。运行时在这里直接拒绝，不尝试合并。

分派本身很短。`continuable` 为真就进 `manager.startLocal`，否则把 `provider.start` 绑好交给 `manager.startExternal`；两次调用都套了一层 `assertProviderCurrent`，provider 在启动途中被换掉就抛 `PROVIDER_CHANGED`（`packages/subagent/subagent/src/index.ts:287`、`packages/subagent/subagent/src/index.ts:631`）。这条检查堵的是「能力按旧 provider 查过，实际执行却换了人」的窗口。

### 1.2 十一步准入

一条本地委派从请求变成一个活着的孩子，中间有十一步。顺序不能换，因为后一步的输入常常是前一步的结论。

| 步骤 | 做什么 | 出处 |
| --- | --- | --- |
| 准入检查 | 父还活着、树没在排空、成员没在关闭；`DRAINING` 与 `ACTIVATION_CLOSING` 都从这里出 | `packages/subagent/subagent/src/manager.ts:868` |
| 算祖先链 | 用运行时所有权定根，再把创建者追加到祖先链；这条链决定谁能中断它、谁能给它换模型 | `packages/subagent/subagent/src/manager.ts:540` |
| 抢名字 | 任何 await 之前同步占住兄弟名；省略时取第一个空闲的 `agent-N`，成败都在 `finally` 里归还 | `packages/subagent/subagent/src/manager.ts:337` |
| 查孩子 id | 这个 id 是不是已被活着的 agent、resident activation 或已存在的会话占着 | `packages/subagent/subagent/src/manager.ts:837` |
| 算深度 | 父的深度加一，跟 `maxDepth` 比（默认 1），超了抛 `DEPTH_EXCEEDED` | `packages/subagent/subagent/src/child-agent.ts:49` |
| 解子级 options | 默认继承父的 provider / model / effort / maxTokens；换了路由又没显式给 effort，就把继承的 effort 删掉 | `packages/subagent/subagent/src/child-agent.ts:91` |
| 抓父的权限状态 | 沙箱覆盖、审批钉子、权限档位，在第一次 await 之前抓下来 | `packages/subagent/subagent/src/manager.ts:369` |
| 校验模型路线 | 只有显式指定了 provider / model / effort 才校验 | `packages/subagent/subagent/src/manager.ts:371` |
| 定目录 | 绝对路径原样用，相对路径以父的当前目录为基准，不传就继承 | `packages/subagent/subagent/src/manager.ts:510` |
| 记 forkAsOf | provider 声明继承父上下文时，记下父当时的 session seq；不继承就不记 | `packages/subagent/subagent/src/manager.ts:376` |
| 子锁内落地 | 建会话、投首条消息、写目录事件、标记接受；`subagent/start` 在 materialize 结束时已经发出 | `packages/subagent/subagent/src/manager.ts:383` |

骨架把「哪些事必须在锁外、哪些必须在锁内」写得很清楚：

```ts
// packages/subagent/subagent/src/manager.ts:350（startLocalNamed，压缩后的骨架）
return this.trackStartup(ancestry.root, spec.signal, async (signal) => {
  const childId = spec.childId ?? brandString<SessionId>(randomUUID())
  this.assertChildIdAvailable(childId)
  const childDepth = resolveChildDepth(parent, spec.maxDepth)
  const agentOptions = resolveChildAgentOptions(parent, spec.agentOptions, childDepth)
  const delegatedPolicies = captureDelegatedPolicyOverrides(parent)
  const cwd = await this.resolveDirectory(spec, signal)
  const forkAsOf = currentProvider().inheritsParentContext ? parent.session.seq : undefined
  const messageId = await this.locks.run(childId, async () => {
    const activation = await this.materialize({ kind: 'local', childId, ..., create: { parent, cwd, forkAsOf, ... } })
    return await this.submitMaterialized(activation, task, { delivery: 'queue', ... }, ancestry.root,
      () => establishCatalogChild(parent.session, child.header, descriptor, reservation.name))
  })
  return { ...this.receipt(established), childId, messageId }
})
```

锁外的是可以从父身上读出来的东西：深度、options、权限快照、目录。锁内的是会改动运行时状态的三步：建会话、投消息、写目录。锁只按 `childId` 串行化同一个孩子，兄弟之间可以并行启动。外部路径短一些：准入、祖先、抢名、定目录、起进程、写目录、接受（`packages/subagent/subagent/src/manager.ts:444`）。

「抓权限状态在第一次 await 之前」这条约束有具体原因。父在委派之后可能切沙箱、改审批、换权限档，晚一步抓到的就是父的未来，而不是这次委派应该继承的那一版。名字也一样，`reserve` 在 await 之前同步完成，两个并发兄弟不可能抢到同一个名字（`packages/subagent/subagent/src/names.ts:78`）。

### 1.3 中途失败停在哪

每一步都有失败码，失败之后不会留下半个孩子。

| 失败点 | 错误码 | 状态停在哪 |
| --- | --- | --- |
| 树在排空 / 成员在关闭 | `DRAINING` / `ACTIVATION_CLOSING` | 没建任何东西 |
| 深度超限 | `DEPTH_EXCEEDED` | 没有子会话 |
| provider 不支持要的能力 | `UNSUPPORTED_CAPABILITY` | 没有子会话，provider 的 `start` 没被调用 |
| provider 在启动途中被换掉 | `PROVIDER_CHANGED` | 同上 |
| 孩子 id 已被占用 | `DUPLICATE_CHILD` | 同上 |
| 名字不合法 / 与兄弟重名 | `INVALID_AGENT_NAME` / `DUPLICATE_AGENT_NAME` | 名字已归还 |
| 容量满了 | `ACTIVATION_LIMIT_REACHED` | 槽位已退 |
| 会话持久化没装 | `PERSISTENCE_UNAVAILABLE` | 没建句柄 |
| 会话查询没装 | `CONTINUATION_UNAVAILABLE` | 同上 |
| 外部目录不可用 | `INVALID_CWD` | 子进程没有 spawn |

「没建任何东西」靠两层保证。启动过程被 `trackStartup` 挂进一个 materialization 集合，失败时集合里的控制器被 abort，并等每个元素结算（`packages/subagent/subagent/src/manager.ts:902`）。已经建出句柄但还没发布的 activation 走 `rollbackUnpublished`：释放句柄、删掉 resident 条目、退掉容量槽、reject 掉结果 promise（`packages/subagent/subagent/src/manager.ts:1152`）。如果 `subagent/start` 已经发出、随后投递或写目录失败，`submitMaterialized` 会 dispose 这个 activation，走正常的 `finishDisposal`，于是父会看到一对 start/end，而不是一个悬空的孩子（`packages/subagent/subagent/src/manager.ts:1510`）。

这里的时序要按 `materialize` 的边界看。`subagent/start` 在 `materialize` 末尾发布，发生在首条消息被接受和目录事件写入之前（`packages/subagent/subagent/src/manager.ts:1119`）。所以监听 `subagent/start` 的人不能假设目录里已经有这个孩子，也不能假设 `accepted` 为真；接受是 `submitMaterialized` 里 `commit()` 与 `accept()` 之后的事（`packages/subagent/subagent/src/manager.ts:1507`）。这个窗口正是上面那条「start 已发、投递失败、再补 end」的路径存在的原因。

### 1.4 结算与回收：end 先到，结果后到

本地孩子跑完之后不会立刻报结果。`accept` 时挂上的 watcher 先等 agent 空闲，再在子锁里看两件事（`packages/subagent/subagent/src/manager.ts:1172`）：子级还有没有没被认领的输入，有就返回 `wait`；观察期间 session 序号变了，就返回 `retry`；两边都稳了才返回 `ready`。进入 `ready` 之后还要再确认一次序号没变，然后在 `runMaintenance` 里关闭（`packages/subagent/subagent/src/manager.ts:1188`）。

关闭顺序在 `finishDisposal` 里写死（`packages/subagent/subagent/src/manager.ts:1241`）：先抓结果，再释放句柄，再删 resident 条目并退容量槽，然后通知父，发 `subagent/end`，最后才 resolve 结果 promise（`packages/subagent/subagent/src/manager.ts:1317`）。这个顺序有一个可观察的后果：`subagent/end` 到达时，结果 promise 还没 resolve。监听事件的人不能假设事件里带着结果，结果要去 await 那个 promise。

teardown 失败时的语义更绕。`dispose()` 会 reject，`subagent/end` 的 `stopReason` 被压成 `error`，但结果 promise 仍可能 resolve 出关闭前抓到的那个结果（`packages/subagent/subagent/src/manager.ts:1306`）。契约把「执行结果」和「拆除是否干净」分成两件事：结果可以是一个完整答案，拆除失败单独由 dispose 报告（`packages/subagent/subagent/src/types.ts:68`）。消费方如果只 await 结果，会看不到拆除失败；只监听 end，又会把一次完整答案当成基础设施失败。

![一次委派的准入顺序与结算顺序](figs/dsh-subagent-activation.svg)

## 二、provider 只声明怎么开始，manager 管剩下的事

`SubagentProvider` 的形状很窄：一个名字、四张能力牌、一个 `inheritsParentContext`、一个可选的 `continuable`，以及一个只给外部 backend 用的 `start`（`packages/subagent/subagent/src/types.ts:294`）。本地 provider 不交创建说明，只交一个布尔声明，seed 由 manager 自己切。

### 2.1 四张能力牌与两个描述位

能力牌是 `agentOptions`、`agentPreset`、`outputSchema`、`depthLimit` 四个布尔位（`packages/subagent/subagent/src/types.ts:140`）。它们描述的是「启动时这些请求能不能被兑现」，不是「孩子运行中能做什么」。外部 backend 把四个位全关，因为父进程管不到另一个进程里的 start 语义。

`inheritsParentContext` 是另一个维度，和四个能力位正交（`packages/subagent/subagent/src/types.ts:305`）。它只回答孩子的对话是不是从父的已完成轮次开始，不说明工具注册、注入服务或权限继承。`agentRouteDefaults` 则给外部 backend 一个静态的 provider/model 路线，供工具层在用户没显式指定时合并（`packages/subagent/subagent/src/types.ts:312`）。

`continuable` 是本地与外部之间的开关（`packages/subagent/subagent/src/types.ts:321`）。声明了它，manager 就接管一切，provider 的 `start` 不会被调用；没声明就必须实现 `start`，否则注册时直接抛 `UNSUPPORTED_CAPABILITY`（`packages/subagent/subagent/src/index.ts:602`）。这条规则把「本地孩子」和「一次外部执行」分成两种互斥形态，不存在半本地半外部的 provider。

调用方拿到的是 `SubagentActivation`：孩子的 id、面向模型的名字、结果 promise，以及 `dispose()`（`packages/subagent/subagent/src/types.ts:57`）。`dispose()` 释放的是这一次执行，不是这个孩子的全部未来。回执按 activation 对象造，闭包捕获了那个具体对象（`packages/subagent/subagent/src/manager.ts:1360`）；同一个孩子冷恢复之后会有新回执，旧回执 dispose 不掉新的一次。

窄接口的代价是本地 provider 失去定制启动流程的自由。它不能在 manager 的准入顺序里插一步，也不能自己决定首条消息怎么投；要加行为只能改 manager 或通过子级 setup 钩子做。换来的是所有本地孩子在同一个顺序里创建，失败路径只有一套。

### 2.2 进程内 spawn 与 fork 的切点在 manager

两个本地 provider 的差别只有一处：`inheritsParentContext`。fork 声明 `true`（`packages/subagent/subagent-fork-in-process/src/index.ts:41`），spawn 声明 `false`（`packages/subagent/subagent-spawn-in-process/src/index.ts:42`）。其余三个能力位两个 provider 都开，`agentPreset` 是唯一分开的：spawn 为 `true`（`packages/subagent/subagent-spawn-in-process/src/index.ts:37`），fork 为 `false`（`packages/subagent/subagent-fork-in-process/src/index.ts:37`）。

seed 的切点在 manager，不在 provider。`startLocalNamed` 在 await 目录之后读 `currentProvider().inheritsParentContext`，真就把 `parent.session.seq` 记成 `forkAsOf`（`packages/subagent/subagent/src/manager.ts:376`）。materialize 时按这个偏移读出父日志，找其中最后一个 `turn/end`，再把 `forkAt + 1` 之前的全部事件作为 seed 交给 `agents.create`（`packages/subagent/subagent/src/manager.ts:1013`、`packages/subagent/subagent/src/manager.ts:1059`）。孩子从 seq 0 开始看到这段前缀，后面的日志接在自己身上。

切点选最后一个 `turn/end`，理由是往返配平。正在飞的那一轮，工具调用还没闭合，切进去会得到一个不成对的子会话日志。父还没完成过任何一轮时，`forkAt` 是 `undefined`，manager 走普通 create，fork 退化成 spawn（`packages/subagent/subagent/src/manager.ts:1051`）。

seed 只在创建时切一次。孩子冷恢复走 `agents.resume`，重放的是自己日志里那段前缀，不会重新去读父的新历史（`packages/subagent/subagent/src/manager.ts:1050`）。好的一面是孩子看到的父历史稳定；坏的一面是父在委派之后又聊了十轮，孩子恢复后看到的还是委派那一刻的父。

`agentPreset` 的冲突也在这里闭环。fork 继承了父的对话，也继承了父当时的组装；换一个独立 preset 会让 seed 和新的组装对不上。`assertCapabilities` 因此把「请求 preset」和「provider 继承父上下文」设成互斥（`packages/subagent/subagent/src/index.ts:659`）。spawn 没有 seed，可以从零套一套新 preset，所以它开着这个位。

模型面前的措辞也由这个布尔位推导。`providerWording` 读 `inheritsParentContext`，fork 的工具描述告诉模型「孩子已经看到这段对话已完成的轮次，接着写就行」，spawn 的描述则要求「把任务写全，它不共享这段对话的上下文」（`packages/subagent/tool-subagent/src/index.ts:120`）。文案跟着代码事实走，不维护两套手工描述。

![spawn 与 fork：切点在最后一个 turn/end](figs/dsh-subagent-modes.svg)

fork 的代价是复制。孩子的日志里躺着父的旧轮次，父日志越长，孩子的起始日志越长，冷恢复要重放的也越多。spawn 的代价是任务必须自包含，模型漏写的信息孩子拿不到，只能在结果里体现为「它没按我以为的做」。

### 2.3 能力位冲突时先拒绝

四个能力位不是装饰。请求带了 `agentOptions`、`outputSchema` 或 `maxDepth`，provider 对应的位是 `false`，`assertCapabilities` 在调用 `start` 之前就抛 `UNSUPPORTED_CAPABILITY`（`packages/subagent/subagent/src/index.ts:665`）。如果先接下再忽略，父这边以为递归预算被管住了，子进程内部却可以继续往下委派，预算在进程边界上被静默漏掉。

工具层还提前做了一次挂载检查：`tool-subagent` 发现 provider 没有 `depthLimit` 而配置又要求一个数值上限时，直接让挂载失败，并在错误里告诉调用方把 `maxDepth` 改成 `'provider-managed'`（`packages/subagent/tool-subagent/src/index.ts:171`）。这是把配置错误从运行期挪到装配期。

真要让子运行时自己管预算，写法是显式的：`resolveMaxDepth` 遇到 `'provider-managed'` 返回 `undefined`，请求里就不带 `maxDepth`（`packages/subagent/subagent/src/index.ts:247`）。运行时不再检查，语义变成「递归预算归子运行时」。这是一句明说的让权，不是含糊的忽略。

<div class="dsh-lab" id="dsh-lab-subagent">
<div class="dsh-lab-head"><b>四个 provider 的边界</b><span>点一个 provider，左边换成它的声明</span></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="spawn">
<div class="dsh-code-head"><span>spawn · 进程内 · 从零开始</span><em>subagent-spawn-in-process/src/index.ts:34</em></div>
<pre><code>// packages/subagent/subagent-spawn-in-process/src/index.ts:34
class SpawnInProcessProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = {
    agentOptions: true,
    agentPreset: true,
    outputSchema: true,
    depthLimit: true,
  }
  // 孩子从空白开始，不继承父的对话
  readonly inheritsParentContext = false
  readonly continuable = true
}</code></pre>
<p class="dsh-code-note">没有 seed，孩子从自己的 session 开始；四项能力全开。</p>
</div>
<div class="dsh-code-panel" data-code="fork">
<div class="dsh-code-head"><span>fork · 进程内 · 继承父的已完成轮次</span><em>subagent-fork-in-process/src/index.ts:34</em></div>
<pre><code>// packages/subagent/subagent-fork-in-process/src/index.ts:34
class ForkInProcessProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = {
    agentOptions: true,
    agentPreset: false,
    outputSchema: true,
    depthLimit: true,
  }
  readonly inheritsParentContext = true
  readonly continuable = true
}</code></pre>
<p class="dsh-code-note">seed 由 manager 在创建时切一次，冷恢复重放自己日志里那段前缀。</p>
</div>
<div class="dsh-code-panel" data-code="acp">
<div class="dsh-code-head"><span>acp · 跨进程 · 一次执行</span><em>subagent-acp/src/index.ts:80</em></div>
<pre><code>// packages/subagent/subagent/src/out-of-process.ts:57
export const NO_START_CAPABILITIES = Object.freeze({
  agentOptions: false,
  agentPreset: false,
  outputSchema: false,
  depthLimit: false,
})

// packages/subagent/subagent-acp/src/index.ts:80
class AcpProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = {
    agentOptions: false,
    agentPreset: false,
    outputSchema: false,
    depthLimit: false,
  }
  readonly inheritsParentContext = false
  start(request) { /* 拉起 ACP 子进程，交一个 SubagentRun */ }
}</code></pre>
<p class="dsh-code-note">能力全无，只交一个执行句柄；result 发布后永不 reject。</p>
</div>
<div class="dsh-code-panel" data-code="dshsdk">
<div class="dsh-code-head"><span>dsh-sdk · 跨进程 · 一整套子运行时</span><em>subagent-dsh-sdk/src/index.ts:100</em></div>
<pre><code>// packages/subagent/subagent-dsh-sdk/src/index.ts:100
const SDK_START_CAPABILITIES = Object.freeze({
  ...NO_START_CAPABILITIES,
  agentOptions: true,
})

class SdkSubagentProvider implements SubagentProvider {
  readonly capabilities = SDK_START_CAPABILITIES
  readonly agentRouteDefaults = { provider, model }
  readonly inheritsParentContext = false
}</code></pre>
<p class="dsh-code-note">唯一跨进程还能换模型的：路线参数走子运行时的 initialize 握手。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<svg class="dsh-flow-svg" viewBox="0 0 240 250" role="img" aria-label="四个子智能体 provider 的边界">
<g class="dsh-node" data-pick="spawn" tabindex="0" role="button" aria-label="spawn"><circle cx="26" cy="26" r="12"/><text class="dsh-num" x="26" y="30">1</text><text class="dsh-node-label" x="48" y="31">spawn 进程内</text></g>
<g class="dsh-node" data-pick="fork" tabindex="0" role="button" aria-label="fork"><circle cx="26" cy="82" r="12"/><text class="dsh-num" x="26" y="86">2</text><text class="dsh-node-label" x="48" y="87">fork 进程内</text></g>
<g class="dsh-node" data-pick="acp" tabindex="0" role="button" aria-label="acp"><circle cx="26" cy="138" r="12"/><text class="dsh-num" x="26" y="142">3</text><text class="dsh-node-label" x="48" y="143">acp 跨进程</text></g>
<g class="dsh-node" data-pick="dshsdk" tabindex="0" role="button" aria-label="dsh-sdk"><circle cx="26" cy="194" r="12"/><text class="dsh-num" x="26" y="198">4</text><text class="dsh-node-label" x="48" y="199">dsh-sdk 跨进程</text></g>
<text x="120" y="232" text-anchor="middle" font-size="11" fill="#6b7280">前两个留在进程内，后两个各有自己的进程</text>
</svg>
</div>
</div>
<p class="dsh-lab-note">codex 与 claude-code 用的是同一张能力牌，这里不重复列。</p>
</div>

把四张牌摆在一起，两条规则就出来了。进程内的 provider 才有本地状态：能接受后续消息、能冷恢复、能有结构化输出，因为孩子是同一棵树里的一个 session。跨进程的 provider 只有一次执行，因为对面是一个进程，进程里发生的事宿主看不见。

跨进程只有一个例外。`dsh-sdk` 的 `agentOptions` 是真的，它的 provider/model/effort/maxTokens 会被合并进子运行时的 initialize 握手（`packages/subagent/subagent-dsh-sdk/src/index.ts:134`、`packages/subagent/subagent-dsh-sdk/src/run.ts:248`）。其余三个外部 backend 一个位都不给。

## 三、跨进程委派的边界落在进程上

交给 ACP、Codex、Claude Code、DSH SDK 这类外部 backend 时，边界落在进程上，不是工具上。工具层只负责把任务写进请求；能力、目录、结果形状、拆除顺序都归 provider 和 manager 管。跨过进程边界之后，宿主能拿到的只有对方愿意通过协议交出来的东西。

### 3.1 能力广告：边界上的第一块牌

每个外部 provider 进门时先亮一张能力牌。`NO_START_CAPABILITIES` 把四个位全部冻成 `false`（`packages/subagent/subagent/src/out-of-process.ts:57`）。ACP 声明同一组四个 `false`（`packages/subagent/subagent-acp/src/index.ts:81`），Codex 与 Claude Code 直接复用这个常量（`packages/subagent/subagent-codex/src/index.ts:64`、`packages/subagent/subagent-claude-code/src/index.ts:74`）。

这张牌的作用是让「不支持」在开始之前暴露。服务层先跑 `assertCapabilities`，发现请求要的东西 provider 没有，直接抛错，provider 的 `start` 根本不会被调用（`packages/subagent/subagent/src/index.ts:281`）。如果先接下再忽略，父这边会在自己的深度上做检查，子进程内部还能再往下委派几层，没人管。递归预算在进程边界上被静默漏掉，比直接报错难查得多。

DSH SDK 是唯一的例外。它在全 false 的基础上把 `agentOptions` 点成 `true`（`packages/subagent/subagent-dsh-sdk/src/index.ts:100`），因为它的路线参数走子运行时的 initialize 握手，那条路确实跨得过进程边界。其余三个位仍然关着：output schema、独立 preset、深度上限都不是一次握手能带过去的。

必要时可以显式放权。工具配置写 `maxDepth: 'provider-managed'`，manager 返回 `undefined`，请求里不带上限（`packages/subagent/subagent/src/index.ts:247`）。这句话的意思是「预算由子运行时自己看着办」，不是「这里忘了检查」。放权必须写出来，读代码的人才知道边界在哪。

### 3.2 目录、结果与两条生死线

外部 provider 的第一个动作是校验 `cwd`：必须是绝对路径，必须是一个可以进去的目录（`packages/subagent/subagent/src/out-of-process.ts:106`）。「可以进去」不是多余检查。`statSync` 说它是目录，但权限是 600，子进程拿它当 cwd 会 EACCES；与其让 spawn 抛一个含糊的 ENOENT，不如在边界这一侧把话说清楚（`packages/subagent/subagent/src/out-of-process.ts:82`）。相对路径直接拒掉，因为它会被重新锚到服务进程的启动目录，那不是任何人以为的工作区。

外部结果有一个硬约定：发布之后永不 reject（`packages/subagent/subagent/src/out-of-process.ts:143`）。失败被压成 `stopReason: 'error'`，原因写进 `diagnostic`；`diagnostic` 有 4096 字节上限，不能带工具入参、文件内容、环境变量、凭据或原始协议载荷（`packages/subagent/subagent/src/out-of-process.ts:20`）。ACP 还多做一层映射：`max_turn_requests` 表示孩子用完了轮次预算但没有干净完成，映射成 `error` 而不是 `completed`（`packages/subagent/subagent-acp/src/run.ts:234`）。

这条约定让结果形状统一，代价是「失败」变钝。拿到 `stopReason: 'error'` 时，得再读 `diagnostic` 才知道是传输断了、协议错了还是模型拒了。

本地孩子和外部孩子，父这边都有同一个 `Activation`，结束方式却不同。本地 `dispose` 是取消 agent、等空闲、刷盘、释放句柄，全在进程内。外部 `dispose` 是先发取消，再等 backend 自己的拆除阶梯（`packages/subagent/subagent/src/out-of-process.ts:206`）。ACP 的阶梯分三级（`packages/subagent/subagent-acp/src/run.ts:192`）：先关子进程 stdin，给它 6 秒自己 flush 持久化、收自己的后代（`disposeEofGraceMs` 默认 6000）；不出来就 `terminate()`，由共享的子进程归属方做 SIGTERM 到 SIGKILL 的升级，中间 3 秒（`disposeGraceMs` 默认 3000）；最后等整个托管进程范围真的空了才算拆完（`packages/subagent/subagent-acp/src/run.ts:82`）。

顺序有讲究。先 EOF 再信号，是给孩子一次自己收尾的机会，信号只是兜底。子进程被 SIGKILL 打断，它自己的持久化就是残的。

于是有两条线。第一条是父的 activation：从 `startActivation` 返回到 `subagent/end` 发出。第二条是子进程的：从 spawn 成功到进程真正退出。两条线不重合。父的 activation 可以先结束，子进程还在跑，这时是 dispose 的阶梯在收拾它。反过来，子进程先退，父通过 `run.result` 拿到一个 `stopReason: 'error'` 的结果，父的 activation 照常结算（`packages/subagent/subagent/src/manager.ts:1260`）。委派的完成条件不再等于父的完成条件。

![两条生死线：父的 activation 与子进程的生命周期](figs/dsh-subagent-boundary.svg)

跨进程还有一处边界细节值得记。Claude Code 的官方 SDK 会自己拼装子进程环境，其中包含它删掉的名字；适配层把这些删除表达成显式的墓碑，而不是「不设置」（`packages/subagent/subagent-claude-code/src/process.ts:30`）。差别在于：父环境里本来有 `FOO`，SDK 删了它，如果只是不设置，`FOO` 会从继承环境里漏回子进程。

审批是另一处。ACP 子进程发权限请求时，客户端按固定策略自动回答：`allow` 就选第一个允许项，没有就回答 `cancelled`（`packages/subagent/subagent-acp/src/run.ts:431`）。诊断里只记策略、请求种类和决定，不记工具标题与选项文本（`packages/subagent/subagent-acp/src/run.ts:136`）。进程内可以停下来问人，跨过进程边界之后只能按策略自动答。ACP 协议本来有完整的权限协商能力，这套实现没有把它接回宿主。

### 3.3 四个外部后端各自的形状

| provider | 孩子是什么 | 边界上的一次握手 | 结束方式 |
| --- | --- | --- | --- |
| `acp` | 一个说 ACP 协议的外部 agent 进程 | `initialize` + `session/new`，广告的客户端能力是空的（`packages/subagent/subagent-acp/src/run.ts:485`） | EOF 宽限 → 信号升级 → 范围退出 |
| `codex` | 一个 Codex app-server 进程 | 自己的 JSON-RPC wire 协议（`packages/subagent/subagent-codex/src/wire.ts:1`） | 同上 |
| `claude-code` | 官方 Agent SDK 拉起来的真实 CLI | SDK 的 custom spawn 适配到共享子进程归属方（`packages/subagent/subagent-claude-code/src/process.ts:46`） | 同上，另有 SDK 环境覆盖 |
| `dsh-sdk` | 一整套完整的 Harness 运行时 | stdio 上的 JSON-RPC，独立的 profile、patch、session、模型路线、工具（`packages/subagent/subagent-dsh-sdk/src/index.ts:2`） | EOF 宽限 → shutdown 握手 → 信号升级 |

四个后端里，`dsh-sdk` 的协议面最宽，也最像「另一个自己」：它有独立的 profile 与 patch 组合、自己的 session、模型路线和工具表（`packages/subagent/subagent-dsh-sdk/src/index.ts:2`）。路线参数在 `createHarness` 时一次性传过去（`packages/subagent/subagent-dsh-sdk/src/run.ts:248`），所以它的 `agentOptions` 能力位能开。其余三个后端只拿一个任务和目录，孩子内部怎么组装宿主看不到。

外部 backend 的代价集中在两处：一次执行不能续轮，权限请求不能问人。进程内的孩子跑完还能追问「再帮我改一处」；外部孩子的一次执行结束就是结束，要接着做得重新起一个。外部孩子申请写文件时，宿主只能按固定策略回答，答复不会送到用户面前。这两条不是实现偷懒，是进程边界和协议边界决定的，补不回来。

## 四、子树里的消息、名字与共享任务板

孩子创建出来之后，父要通过名字找到它、通过消息驱动它、通过枚举看见整棵树。这三件事都建立在父日志里的目录事件上。`subagent/catalog` 事件当前是版本 3，记孩子的 id、创建时间、模式与面向模型的名字（`packages/subagent/subagent/src/catalog.ts:22`、`packages/subagent/subagent/src/catalog.ts:149`）。目录只记成员关系，不记执行状态：前者是持久事实，后者是瞬时事实。

### 4.1 消息与结算通知

同一个 `deliver` 动作有两种投递方式（`packages/subagent/subagent/src/manager.ts:818`）：`queue` 把消息放进下一轮，`steer` 让它在最近的一步被读到。初始任务是 `queue`（`packages/subagent/subagent/src/manager.ts:426`），`send_message` 走 `steer`（`packages/subagent/subagent/src/manager.ts:590`）。结算通知看父的状态：父空闲就 `queue`，父在跑就 `steer`（`packages/subagent/subagent/src/manager.ts:1338`）。

发消息前要过三关：发送者必须是确切的在线 agent；目标必须在同一棵树里；发消息这个动作本身要通过准入检查（`packages/subagent/subagent/src/manager.ts:582`）。真正的准入发生在子锁里面，sender 身份在那一刻重新核对一次，因为核对与投递之间隔了 await，中途可能已经换人。

被接受的消息不会因为取消而撤回。取消只管「还没被收进 inbox 的那部分」（`packages/subagent/subagent/src/index.ts:375`）。这条规则让「已送达」有确定语义：消息一旦进了 inbox，就属于下一轮或下一步，发送方的取消不再改变它。

父收到的结算通知不是孩子的原话，是运行时自己写的（`packages/subagent/subagent/src/continuation-messages.ts:141`）。开头一句是状态：完成了、被停了、token 用完了、拒了、失败了（`packages/subagent/subagent/src/continuation-messages.ts:106`）。后面可能跟孩子的收尾文字，也可能没有。如果孩子最后的动作是给父发消息，收尾文字就省掉，改成一句「它刚刚给你发了消息，所以省略了收尾内容」（`packages/subagent/subagent/src/continuation-messages.ts:157`）。

通知的持久归属和 agent 之间的消息是两种不同的 kind（`packages/subagent/subagent/src/continuation-messages.ts:29`）。前者是运行时在陈述孩子怎么了，后者是发送者自己写的。混在一起，一份记录就会把孩子没说过的话算到它头上。

### 4.2 中断与模型选择

`interrupt` 是 fire-and-return：发出取消信号就返回，目标可能还在跑（`packages/subagent/subagent/src/index.ts:408`）。授权分两种：`user` 是宿主可信操作；`ancestor` 必须携带一个确切的在线祖先 agent，而且这个祖先得在目标的祖先链里、和目标同属一棵树，否则抛 `UNAUTHORIZED`（`packages/subagent/subagent/src/manager.ts:236`）。目标不存在时是「被接受的空操作」，不报错。

中断的语义是保守的：还没被认领的输入保留，activation 保留，已经发布的后代保留，已经被认领的工作不重排（`packages/subagent/subagent/src/manager.ts:243`）。本地子级调 `cancel` 时带 `keepInbox: true`，外部子级则是 abort 加上 dispose（`packages/subagent/subagent/src/manager.ts:247`）。

给一个子级换模型走单独的 `selectModel`（`packages/subagent/subagent/src/index.ts:425`）。在线的子级直接改，然后把选择追加进它自己的 session 日志，刷盘，再从持久存储里读回那一条确认（`packages/subagent/subagent/src/manager.ts:785`）。只有确认过，回执才算数。冷着的子级走维护式恢复：把它恢复出来，只为了记一条选择，然后立刻关掉；它不占容量槽，不发生命周期事件，不接收输入（`packages/subagent/subagent/src/manager.ts:660`）。写下去之后回读确认没成功，码是 `PERSISTENCE_UNCONFIRMED`，意思是「可能已经改了，但我没法确认」，和「没改」是两回事（`packages/subagent/subagent/src/manager.ts:809`）。选择与图片准入共用子级的操作顺序，所以不会出现「模型还没换，图片就先按旧模型的模态进来了」这种错位。

### 4.3 名字、枚举与不可见的分支

模型看到的是名字，执行身份是 session id。根的名字恒为 `lead`（`packages/subagent/subagent/src/names.ts:13`），后代的名字是从根出发的斜杠路径（`packages/subagent/subagent/src/names.ts:33`）。兄弟之间的名字唯一性只在同一个创建者的孩子之间成立，`agent-1` 在 A 名下和在 B 名下可以同时存在（`packages/subagent/subagent/src/names.ts:78`）。

`resolveName` 的解析规则有一条不对称：带斜杠的路径查不到就抛 `AGENT_NAME_NOT_FOUND`，不带斜杠的文本原样当 session id 用（`packages/subagent/subagent/src/index.ts:347`）。因为单个 token 可能是 id，斜杠路径不可能是。这个不对称让模型既可以用名字，也可以直接拿 id 调控制面。

`listDescendants` 递归读父拥有的目录，做稳定的前序遍历（`packages/subagent/subagent/src/list-children.ts:83`）。几条边界规则决定了它能用来做什么。外部条目是叶子，没有本地 session，也不接受后续消息（`packages/subagent/subagent/src/list-children.ts:121`）。读不出的分支只停那一支，产生一条 `corrupt` 或 `unavailable` 的诊断，别的分支照常走（`packages/subagent/subagent/src/list-children.ts:126`）。不在可达目录里的 session 不会被发现，包括普通的会话 fork 以及它底下的子 agent。

最后一条是理解枚举的关键。`listDescendants` 不是「列出所有子级」，是「列出从根的目录出发能走到的所有子级」。一个曾经被委派、后来父日志被裁剪掉的子级，就再也找不到了。普通会话 fork 也一样：它有自己的 session，但不属于任何一棵子智能体树，`rootOf` 把它当成自己的根（`packages/subagent/subagent/src/manager.ts:524`）。

`list_agents` 工具把枚举结果翻译成模型看得懂的行（`packages/subagent/tool-subagent-control/src/list-agents.ts:27`）。状态只有 `running` 与 `inactive` 两档，来自 agent 注册表里有没有这个 id、状态是不是 running（`packages/subagent/tool-subagent-control/src/list-agents.ts:24`）。它不表示任务完成，也不保证 `send_message` 会成功，工具描述把这句话原样写给了模型。不可读的分支会以 `corrupt`、`unsupported` 或 `unavailable` 出现在行里；one-shot 与外部条目不会出现在 `list_agents` 里，因为模型没法继续它们。

等待这一侧由另一个工具补上。`wait_agent` 让调用方在自己的下一个 step 前等输入（`packages/subagent/tool-subagent-control/src/wait-agent.ts:84`），并且做了防自旋处理：一次模型工具调用里已经报告过的待处理输入，不会让等待循环空转（`packages/subagent/tool-subagent-control/src/wait-agent.ts:18`）。

### 4.4 team：树之上的共享任务板

`packages/team` 不是另一套多 agent 系统，是子智能体树之上的一块共享任务板。证据在配置里：Team 服务的 `inject` 明确列了 `subagents`（`packages/team/agent-team/src/index.ts:47`），读写接口都先 `rootOf(caller)` 把调用者归到树上再操作。三个被删掉的配置项 `maxMembers`、`maxMessageBytes`、`disposalTimeoutMs` 现在会直接抛错，错误消息写明队友就是子智能体，所以子智能体的上限和 inbox 投递规则适用（`packages/team/agent-team/src/index.ts:62`）。

Team 自己的东西只剩三样。一个模式开关，存在根 Session 的日志上，只允许根自己改，后代共享这个模式（`packages/team/agent-team/src/index.ts:112`）。一块任务板，任务是带 revision 的完整快照，`blockedBy` 必须无环，`writeScopes` 是提示性的路径前缀而不是锁（`packages/team/agent-team/src/task-graph.ts:21`、`packages/team/tool-agent-team/src/index.ts:30`）。一组工具，工具提供方在 `subagent/start` 事件上同步新孩子的工具表，在根的模式变更时同步整棵树（`packages/team/tool-agent-team/src/index.ts:123`）。

任务变更不结束收件箱等待，不加 inbox 消息，也不启动空闲 agent（`packages/team/tool-agent-team/src/index.ts:34`）。要让某个 agent 处理任务更新，得显式发消息。这条规则把「任务板」和「通信」分开了：任务板是共享状态，通信走子智能体的 inbox。

所以 `packages/team` 与子智能体的关系是：子智能体提供人和进程，team 提供共享状态。反过来 team 也不完整，它没有成员管理、没有消息投递、没有生命周期，全靠 subagent 那套。

## 五、代价与工程落地：先拒绝，再开始

委派这一层的难处在于它跨了一条边界，而边界两侧的失败形状完全不同。这一层在每一处边界上都选了同一边：先说清楚不做什么。能力位逐条比对，深度在创建会话之前挡住，容量满了就拒绝，相对目录在边界这一侧就拒，失败不留半个孩子，外部结果永不 reject。这些选择都有具体故障要挡。

### 5.1 委派的账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 关系事实要落盘 | 父日志里多出一串 `subagent/catalog` 事件 | 每创建一个子级 |
| fork 复制历史 | 孩子的日志里躺着父的旧轮次 | 选 fork provider |
| 名字被占用 | 兄弟重名直接抛 `DUPLICATE_AGENT_NAME` | 两个孩子想用同一个名字 |
| 深度单调不降 | 冷恢复的子级比想象中深一层 | 恢复一个曾被委派过的会话 |
| 容量满即拒绝 | `ACTIVATION_LIMIT_REACHED`，不是排队 | 活跃子级超过上限 |
| 外部后端不能续轮 | 子级跑完就结束，问不了第二句 | 用 acp / codex / claude-code |
| 跨进程不能审批 | 权限请求被策略自动回答 | 外部后端申请写文件 |
| 外部结果不 reject | 失败被压成 `stopReason: 'error'` | 外部后端传输断了 |
| 拆除有阶梯 | EOF 6 秒、信号 3 秒 | 关闭外部子级 |
| 目录只记成员 | `list_agents` 的状态来自实时注册表 | 想知道孩子是不是还活着 |
| 树外不可见 | 会话 fork 及其子树枚举不到 | 用普通 fork 当子智能体 |
| team 依赖根 | 后代改不了模式，报 `TEAM_LEAD_REQUIRED` | 在子级里想开 team |

关系事实要落盘的代价，是父日志会变长。每个子级一条目录事件，长任务跑下来父日志里全是这些。父日志本身要持久化、要重放，第 16 篇会讲那另一半。

深度单调不降的代价，是恢复出来的子级比它看起来更深。`delegationDepthOf` 取持久 session header 里的深度与运行时 options 里的深度的较大者（`packages/subagent/subagent/src/depth.ts:29`）。一个被委派过两层的会话，单独打开时仍带着 depth 2，于是它不能再往下委派。这个设计挡住了「冷恢复绕过递归预算」，代价是一个孤零零恢复出来的子级可能什么也做不了。

跨进程不能续轮是这一层最重的一条。进程内的孩子跑完还能问「再帮我改一处」；外部 backend 的孩子跑完就结束，只能重新起一个。外部执行是一次性的（`packages/subagent/subagent/src/types.ts:268` 的 `SubagentRun` 契约），这不是实现取巧，是协议决定的：子进程的会话在宿主这边没有投影。跨进程不能审批是它的直接后果，这条账记在部署方头上。

拆除阶梯的代价，是关闭外部子级要等。最坏情况是 EOF 宽限 6 秒加信号升级 3 秒，再加上进程真正退出的时间。名字被占用的代价，是模型会撞名。名字是模型自己起的，它不知道哪个已经被占了；运行时给的报错是「这个名字你已经用过了，换一个」（`packages/subagent/subagent/src/names.ts:94`），代价是模型要重新想一个名字再试一次。

有几处是故意不降级的。能力不支持时抛错，不尝试降级执行。深度超限在建会话之前挡住，不先建再查。容量满了拒绝，不排队，因为等待中的父进程自己占着槽位，排队等于让等待者占着位等另一个等待者腾位（`packages/subagent/subagent/src/activation.ts:29`）。相对目录在边界这一侧拒，不交给 spawn 去猜。还没发布出去的 activation 一律撤回，句柄、resident 条目、容量槽、结果 promise 都还回去。换模型写下去之后回读确认失败，错误码会把「可能改了」和「没改」分开，不谎报成后一种（`packages/subagent/subagent/src/manager.ts:809`）。

### 5.2 换到自己的项目，抄哪三件事

第一件，把能力检查放在任何副作用之前。给每个 backend 一份能力描述，请求进来先逐条比对，不支持就抛错，不要「先接下再忽略」。抄的时候要改的入口是服务层的 dispatch：provider 查找、能力检查、父身份确认、深度校验，四步都应在创建句柄之前完成。否则递归预算、结构化输出这类约束会在边界上静默失效。

第二件，把关系事实写进父的日志，而不是只放在内存指针里。孩子的 id、创建时间、模式、名字写进一条目录事件；根、祖先链、深度从持久 header 与运行时所有权推导。抄的时候要改的是会话日志的事件表与树的查找逻辑：父进程重启之后，树要能从日志里重建，枚举要能沿目录走。只存在内存里的父子关系，一重启就蒸发。

第三件，把外部执行压成一个句柄，并约定结果永不 reject。句柄带 id、result promise 和 dispose；失败压成 stop reason 与受长度限制的 diagnostic，拆除走明确的阶梯。抄的时候要改的是 provider 接口与关闭路径：启动失败要清理半成品再 reject，发布之后的失败只能通过结果表达，dispose 要能重复调用。

### 5.3 注入什么故障，期望什么现象

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 能力不支持时先拒绝 | 给 acp provider 的委派带上 `agentPreset` | 抛 `UNSUPPORTED_CAPABILITY`，子进程根本没有被 spawn |
| 深度超限被挡 | 把 `maxDepth` 设成 0，再让模型委派 | 抛 `DEPTH_EXCEEDED`，没有子会话被创建 |
| 容量满即拒绝 | 把 `maxActiveSubagents` 设成 1，连续起两个子级 | 第二个抛 `ACTIVATION_LIMIT_REACHED`，不是排队等 |
| 目录在结果之前落地 | 父投递一个本地子级，等初始消息被接受 | 父 Session 日志里已有一条 `subagent/catalog` |
| 结算顺序不乱 | 监听 `subagent/end` 并同时 await 结果 promise | `end` 事件先到，此时结果 promise 仍未 resolve |
| 通知与结果不混淆 | 让子级最后一句话是发给父的消息 | 结算通知里说「省略了收尾内容」，没有重复正文 |
| 兄弟名唯一 | 两个子级请求同一个名字 | 第二个抛 `DUPLICATE_AGENT_NAME`，名字在失败后归还 |
| 冷恢复仍能枚举 | 重启宿主后对根 session 调 `listDescendants` | 目录里的子级仍在，深度与创建时的路径一致 |
| 外部条目是叶子 | 用 acp 起一个子级，再枚举 | 那一行是叶子，没有后代，`mode` 是 external |
| 读不出的分支只停一支 | 让一个子 session 的日志损坏，再枚举 | 那一支出 `corrupt` 诊断，兄弟分支照常列出 |
| 树外不可见 | 对一个普通会话 fork 调 `listDescendants` | 空列表 |
| 冷子级换模型不占位 | 对一个已结束的子级调 `selectModel` | 选择被记录并持久化，容量计数不增加，也不发生命周期事件 |
| 持久化不确定不谎报 | 让子级的持久化后端在确认那一步失败 | 抛 `PERSISTENCE_UNCONFIRMED`，不是「未修改」 |
| 外部失败压成 error | 让 acp 子进程在 `session/prompt` 中途退出 | 结果 promise resolve 出 `stopReason: 'error'`，不是 reject |
| 拆除走完阶梯 | 关闭一个挂着外部后端的父 | 先 stdin EOF，等宽限，再信号升级，最后范围为空 |
| 跨进程权限自动答 | 让 acp 子进程请求一次写文件 | 按固定策略回答，诊断里只有策略与请求种类 |
| team 模式只在根 | 在子级里调 `setEnabled` | 抛 `TEAM_LEAD_REQUIRED` |
| team 任务不驱动通信 | 在任务板上改一个任务的状态 | 没有 inbox 消息被投递给负责人 |

最后四条适合单独看。`subagent/end` 与结果 promise 的先后是一条可以测的时序，监听器里立刻 await 结果 promise 会挂住，因为源码里事件先发、promise 后 resolve（`packages/subagent/subagent/src/manager.ts:1308`）。这条顺序是文档化的契约，不是实现细节。

`PERSISTENCE_UNCONFIRMED` 不能被吞成「没改」。验证它要制造一次持久化确认失败，然后看错误码。这个错误码的价值在于它没有把「不知道」说成「没有」。

外部后端的拆除要看得见三段。只测「子进程最后没了」会通过，但那只证明最终状态对。要看的是中间顺序：stdin 先关、宽限期内进程自己退，还是撑到信号升级。前者说明子进程能自己收尾，后者说明它卡住了。

team 任务不驱动通信，要在任务板上把任务从 `pending` 改成 `in_progress`，然后盯着负责人的 inbox，空的。这是故意的，要让 agent 干活得显式发消息。

验证的可观察面有三个：`subagent/start` 与 `subagent/end` 这一对事件、`ctx.subagents.capacityOf(caller)` 返回的占用与上限（`packages/subagent/subagent/src/manager.ts:971`），以及 `listDescendants` 返回的行。

## 六、结语：委派的完成条件不等于父的完成条件

这一层收束成两条规则。创建之前先拒绝，能力、深度、容量、目录、名字，任何一项拿不到保证就停下来。创建之后把关系写成持久事实，根、祖先链、名字、深度、目录事件，让树在重启之后还能重建。两条规则合起来，委派才是可逆、可推导的。

所有注册都挂在可回滚的 activation 上，启动失败整体回滚，不留半个孩子；根由运行时所有权决定，名字由目录路径决定，深度取持久 header 与运行时 options 的较大者，不靠一份单独的配置；能力不支持就抛错，相对目录就拒，持久化不确定就报 `PERSISTENCE_UNCONFIRMED`，不拿一个看起来能用的默认值把故障推到下游。跨进程的那部分把代价摊开了：进程内可以续轮、可以问人、可以靠同一个 session 共享状态；跨过进程边界之后，只剩一次执行和一套自动策略。这是边界本身决定的。团队要用外部 backend，就得接受「委派是一次性的」这个前提，把需要多轮的工作留在进程内。

如果你的运行时也在做子智能体，有一个问题值得先回答：父的哪些状态该继承，哪些必须切断？对话历史、工具表、权限档位、模型路线、工作目录、递归深度、名字，每一样都要单独决定。fork 选择了继承对话历史但切断独立 preset，spawn 选择了全部切断，外部 backend 则什么都带不过去。你的选择是什么？

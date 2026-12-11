---
title: 子智能体与跨进程委派
desc: DeepSeek Harness 源码手记第 11 篇：子运行时怎样被激活，进程内 spawn 与 fork 差在哪，交给 ACP、Codex、Claude Code 时边界落在哪一层，消息、中断、模型选择与持久枚举各自带走什么。
date: 2026-12-20
section: 源码手记
slug: subagent
---

> **接哪条线**：第 10 篇把外部能力拆成工具、指令、代码三类，说清了三者的权限边界归谁管。这一篇看第三类的一个特例：另一个运行时。子智能体不是一段代码被挂进这棵树，它是另一棵有自己会话、目录、模型选择和进程边界的运行时。父把任务交出去的那一刻，运行时里就多了一条要单独收拾的线。第 05 篇在扩展面表里给子智能体留了三句话——活跃子体有上限、默认只许直接子级、兄弟之间名字不重名——这一篇把这三句逐条落到源码上。跨进程的那部分，边界不画在循环里，画在 provider 上。
>
> **读完能回答**：一次委派里塞着哪三份契约，它们为什么必须分开；子运行时是怎么被激活的，十一步准入顺序里哪几步会留下半个孩子；进程内的 spawn 与 fork 差在哪一处，跨进程委派时边界落在哪一层，「父的 activation」与「子进程的生命周期」这两条生死线怎么分开。
>
> **下一篇**：第 12 篇讲编排与脚本化。单次委派跑通之后，多个子级怎么被组合成一条流程，谁来决定它们的顺序与依赖。

## 一、这一层解决什么问题：一次委派里塞了三份契约

一次委派请求看上去只有一个动作：让另一个 agent 去做一件事。源码里它是三份不同的契约叠在一起。

**第一份是能力请求。** 这个 provider 能不能接受这件事？要不要换一个独立的 agent preset？要不要结构化输出？要不要限制递归深度？能不能换模型路线？四个问题由 provider 自己用四个布尔位回答（`packages/subagent/subagent/src/types.ts:331`）。

**第二份是激活请求。** 谁 provider、做什么任务、父是谁、在哪个目录、用哪个取消信号、结果交给父还是交给调用方。这些是一次性的执行参数。

**第三份是关系事实。** 父是谁，根是谁，祖先链有多长，委派深度是几，叫什么名字，这孩子算不算这棵树的一员。

常见的省事做法是把这三份合成一个 `spawnAgent(prompt, options)`。合成之后有三个后果：provider 不支持的能力被**默默忽略**（给外部后端传 `maxDepth`，后端收下、不生效，调用方以为递归被管住了）；关系事实没有落盘的地方，父子关系只活在内存指针里，父进程一重启整棵树蒸发；取消只有一个 `AbortSignal`，分不清「启动之前取消」和「运行之中取消」——前者要回滚一次没发布成功的启动，后者要停一个已经在跑的子级。

这套代码的做法是三份分开，而且**能力检查发生在开始之前**。`startActivation` 先查 provider 在不在，再逐条比能力，最后才调用 provider 的 `start`（`packages/subagent/subagent/src/index.ts:276`）。不支持就抛 `UNSUPPORTED_CAPABILITY`，不给「先接下再忽略」的机会（`packages/subagent/subagent/src/index.ts:659`）。

第三份关系事实落在父 Session 的日志上：父每建一个孩子，就追加一条 `subagent/catalog` 事件，记下这个孩子是谁、什么模式、叫什么名字（`packages/subagent/subagent/src/catalog.ts:149`）。树的形状因此是可持久化的，而不是内存里的一棵树。

## 二、词汇：五个委派概念

### 2.1 provider：一份「我能怎么开始一个孩子」的声明

`SubagentProvider` 有两个可选的执行方法：`start` 与 `prepareContinuable`（`packages/subagent/subagent/src/types.ts:331`）。这个「二选一」是整套设计里最省事的一处切分。

有 `prepareContinuable` 的是**本地 provider**。它唯一参与的事情，是贡献一份 `ContinuableCreateSpec`——实际上就是「要不要把父的日志前缀 seed 给孩子」（`packages/subagent/subagent/src/types.ts:373`）。身份预留、组合创建、首条消息投递、冷恢复、所有权、释放，全归 manager；provider 从头到尾见不到孩子的 Agent、句柄、轮次和拆除。

只有 `start` 的是**外部 provider**。它返回的是一个执行句柄 `SubagentRun`：一个 id、一个 result promise、一个 dispose（`packages/subagent/subagent/src/types.ts:315`）。一次执行，没有多轮。

provider 还带四张能力牌——`agentOptions`、`agentPreset`、`outputSchema`、`depthLimit`——和两个描述位：`inheritsParentContext`（孩子看得到父的对话吗）与 `agentRouteDefaults`（provider 自带的模型路线）。

### 2.2 activation：一次执行期的记录

`SubagentActivation` 是调用方拿到的那张回执：孩子的 id、面向模型的名字、结果 promise、以及 `dispose()`（`packages/subagent/subagent/src/types.ts:57`）。

有个容易忽略的细节：`dispose()` 释放的是**这一次执行**，不是这个孩子的全部未来。回执按 activation 对象造，闭包捕获了那个具体对象（`packages/subagent/subagent/src/manager.ts:1361`）。同一个孩子冷恢复之后会有新的回执，旧的回执 dispose 不掉新的那一次。

### 2.3 树：根由运行时所有权决定

`rootOf(caller)` 回答「你属于哪棵树」（`packages/subagent/subagent/src/manager.ts:530`）。判定依据不是配置，是**这个 agent 是不是被委派出来的**，以及它的运行时所有者还在不在。

结果是：普通的会话 fork 各自是一棵独立的树，哪怕来自同一段对话历史。被委派出来的孩子才共享一个根。树共享两样东西：容量池（`packages/subagent/subagent/src/manager.ts:985`）和根这个 agent 本身。

兄弟之间的名字唯一性只在**同一个创建者**的孩子之间成立（`packages/subagent/subagent/src/names.ts:78`），`agent-1` 在 A 名下和在 B 名下可以同时存在。

### 2.4 目录：父拥有的持久成员表

`subagent/catalog` 事件的当前版本是 3（`packages/subagent/subagent/src/catalog.ts:22`）。一条事件记四样东西：孩子的 id、创建时间、模式（`continuable` / `external` / `one-shot` / `unknown`）、以及面向模型的名字。

目录只记成员关系，**不记执行状态**。前者是持久事实，后者是瞬时事实。目录负责的是「重启之后我还能不能认出这个孩子」。

### 2.5 深度预算：单调不降的一个数

`delegationDepthOf` 取持久 session header 里的深度与运行时选项里的深度的**较大者**（`packages/subagent/subagent/src/depth.ts:29`）。只能变深，不能变浅——冷恢复回来的孩子带着新的 options 进来，如果从零开始数，它就能当顶级 agent 再往下委派一层。

默认上限是 1，也就是只许有直接子级（`packages/subagent/subagent/src/index.ts:200`）；配 `0` 表示彻底禁止委派。

:::key
一套委派机制要成立，运行时得同时确认三件事：**能力配不配**（provider 声明的四个布尔位）、**关系接不接得上**（根、祖先链、名字、深度）、**事实记不记得住**（父日志里的目录事件）。前两件在内存里做完，第三件必须落到父 Session 的日志上——只有第三件做对了，父进程重启之后树才还在。
:::


五个委派概念与「三份契约」的完整写法在[术语表](/categories/deepseek-harness/glossary/)，这一篇只取它们在一次委派里各自负责的那一段。

## 三、它怎么工作：准入、两种进程内模式与外部后端

### 3.1 activation 的准入顺序

一条委派要变成一个活着的子级，中间有十一步，顺序不能换。

#### 十一步

| 步骤 | 做什么 | 出处 |
| --- | --- | --- |
| 准入检查 | 父还活着、树没在排空、成员没在关闭 | `packages/subagent/subagent/src/manager.ts:873` |
| 算祖先链 | 根是谁，从根到创建者的链有多长；这条链决定谁能中断它、谁能给它换模型 | `packages/subagent/subagent/src/manager.ts:546` |
| 抢名字 | 任何 `await` 之前同步抢兄弟名，省略时取第一个空闲的 `agent-N`，成败都归还 | `packages/subagent/subagent/src/manager.ts:337` |
| 查孩子 id | 这个 id 是不是已被活着的 agent 或已存在的会话占着 | `packages/subagent/subagent/src/manager.ts:843` |
| 算深度 | 父的深度加一，跟 `maxDepth` 比，超了抛 `DEPTH_EXCEEDED` | `packages/subagent/subagent/src/child-agent.ts:32` |
| 解子级 options | 默认继承父的 provider / model / effort / maxTokens；换了路由又没显式给 effort，就把继承的 effort 删掉 | `packages/subagent/subagent/src/child-agent.ts:109` |
| 抓父的权限状态 | 沙箱覆盖、审批钉子、权限档位，在第一次 `await` 之前抓下来——晚一步抓到的是父的未来 | `packages/subagent/subagent/src/manager.ts:369` |
| 校验模型路线 | 只有显式指定了 provider / model / effort 才校验 | `packages/subagent/subagent/src/manager.ts:373` |
| 定目录 | 绝对路径原样用，相对路径以父的当前目录为基准，不传就继承 | `packages/subagent/subagent/src/manager.ts:516` |
| 问 provider 要 seed | 本地 provider 交出「要不要带上父的历史前缀」这一个决定 | `packages/subagent/subagent/src/manager.ts:376` |
| 落地 | 子锁里建会话、投首条消息、写目录事件、标记接受，最后才发布 `subagent/start` | `packages/subagent/subagent/src/manager.ts:1120` |

外部路径短一些，形状一样：准入、祖先、抢名、定目录、起进程、写目录、接受（`packages/subagent/subagent/src/manager.ts:450`）。差别在「问 provider 要 seed」那一步——外部 provider 不交 seed，它交一个执行句柄。

骨架是这样的：

```ts
// packages/subagent/subagent/src/manager.ts:347（startLocalNamed，压缩后的骨架）
private startLocalNamed(spec, prepare, ancestry, reservation, path) {
  return this.trackStartup(ancestry.root, spec.signal, async (signal) => {
    const childId = spec.childId ?? brandString<SessionId>(randomUUID())
    this.assertChildIdAvailable(childId)
    const childDepth = resolveChildDepth(parent, spec.maxDepth)
    const agentOptions = resolveChildAgentOptions(parent, spec.agentOptions, childDepth)
    const delegatedPolicies = captureDelegatedPolicyOverrides(parent)
    const cwd = await this.resolveDirectory(spec, signal)
    const prepared = await prepare({ sessionId: childId, cwd, parent, signal })
    const messageId = await this.locks.run(childId, async () => {
      const activation = await this.materialize({ kind: 'local', childId, ... })
      return await this.submitMaterialized(activation, task, { delivery: 'queue', ... },
        ancestry.root,
        () => establishCatalogChild(parent.session, child.header, descriptor, reservation.name))
    })
    return { ...this.receipt(established), childId, messageId }
  })
}
```

骨架里看出一件事：昂贵的那几步——建会话、投递消息、写目录——全在**子锁里面**，而且在拿到 seed、算完目录、验完路线之后。锁只串行化同一个孩子的操作。

#### 中途失败停在哪

每一步都有自己的失败码，而且失败之后**不会留下半个孩子**。

| 失败点 | 错误码 | 状态停在哪 |
| --- | --- | --- |
| 树在排空 / 成员在关闭 | `DRAINING` / `ACTIVATION_CLOSING` | 没建任何东西 |
| 深度超限 | `DEPTH_EXCEEDED` | 同上 |
| provider 不支持要的能力 | `UNSUPPORTED_CAPABILITY` | 同上 |
| provider 在启动途中被换掉 | `PROVIDER_CHANGED` | 同上（`packages/subagent/subagent/src/index.ts:632`） |
| 孩子 id 已被占用 | `DUPLICATE_CHILD` | 同上 |
| 名字不合法 / 与兄弟重名 | `INVALID_AGENT_NAME` / `DUPLICATE_AGENT_NAME` | 名字已归还 |
| 容量满了 | `ACTIVATION_LIMIT_REACHED` | 槽位已退 |
| 会话持久化没装 | `PERSISTENCE_UNAVAILABLE` | 同上（`packages/subagent/subagent/src/manager.ts:1565`） |
| 会话查询没装 | `CONTINUATION_UNAVAILABLE` | 同上（`packages/subagent/subagent/src/manager.ts:1577`） |

「没建任何东西」这句有保证。启动过程被 `trackStartup` 挂进一个 materialization 集合，失败时集合里的元素会被 abort 并等它结算（`packages/subagent/subagent/src/manager.ts:908`）；已经建出句柄但还没发布的 activation 走 `rollbackUnpublished`，释放句柄、删掉 resident 条目、退掉容量槽、reject 掉结果 promise（`packages/subagent/subagent/src/manager.ts:1153`）。

#### 结算的顺序

本地子级跑完之后不是立刻报结果。有一个 watcher 盯着它的空闲状态（`packages/subagent/subagent/src/manager.ts:1173`）：子级还有没被认领的输入，状态是 `wait`，先不结算；session 序号在观察期间变了，状态是 `retry`，重新看一遍；两边都稳了，在子锁里再确认一次序号没变，然后在 `runMaintenance` 里关闭。

关闭的顺序在 `finishDisposal` 里写死了（`packages/subagent/subagent/src/manager.ts:1242`）：先抓结果，再释放句柄，再删 resident 条目并退容量槽，然后**通知父**，然后发 `subagent/end` 事件，最后才 resolve 结果 promise（`packages/subagent/subagent/src/manager.ts:1318`）。

这个顺序有一个可观察的后果：`subagent/end` 到达时，结果 promise 还没 resolve。监听事件的人不能假设「事件里有结果」——结果得去 await 那个 promise。

![一次委派的准入顺序与结算顺序](figs/dsh-subagent-activation.svg)

### 3.2 进程内两种模式：spawn 与 fork

两个本地 provider 的差别只有一句话：**要不要把父的日志前缀 seed 给孩子**。

#### seed 是什么

`prepareContinuable` 返回的 `ContinuableCreateSpec` 里只有一个字段有意义：`seed`，一段父会话日志的前缀（`packages/subagent/subagent/src/types.ts:241`）。这段前缀会成为**孩子自己日志的一部分**，从 seq 0 开始。

spawn 不给 seed（`packages/subagent/subagent-spawn-in-process/src/index.ts:50`），回一个空对象：孩子从零开始，有自己的会话、自己的系统提示、零父上下文。fork 给 seed（`packages/subagent/subagent-fork-in-process/src/index.ts:71`），孩子看到父已完成的所有轮次。

#### 切点在哪里

切点固定在**父日志里最后一个 `turn/end`**（`packages/subagent/subagent-fork-in-process/src/index.ts:46`）。理由是往返配平：正在飞的那一轮，工具调用还没闭合，把它切进去会得到一个不成对的子会话日志。

还没完成过一轮的父，切点不存在，fork 退化成 spawn，返回空 seed。

#### fork 只切一次

fork 的 seed 是**创建时切一次**，然后固化在孩子的日志里（`packages/subagent/subagent-fork-in-process/src/index.ts:72`）。孩子冷恢复时重放的是自己日志里那段前缀，不是重新去切父的新历史。

好的一面：孩子看到的父历史是稳定的。坏的一面：父在委派之后又聊了十轮，孩子恢复之后看到的还是委派那一刻的父。

#### 能力位的差别

fork 的 `agentPreset` 是 `false`（`packages/subagent/subagent-fork-in-process/src/index.ts:63`），spawn 是 `true`（`packages/subagent/subagent-spawn-in-process/src/index.ts:42`）。

独立选 preset 的前提是「孩子不看父的对话」。fork 继承了父的对话，继承的还有父当前的组装——换 preset 会让那段 seed 和新的组装对不上。运行时因此直接拒绝：`agentPreset` 请求撞上 `inheritsParentContext` 的 provider 就抛 `UNSUPPORTED_CAPABILITY`（`packages/subagent/subagent/src/index.ts:660`）。

#### 各自适合什么

spawn 适合自包含的活：调研、一段独立的实现、一次分析。任务的全部信息都得写进 prompt——工具描述里那句话说得很直白，它不共享这段对话的上下文，所以要把需要的东西都写进去（`packages/subagent/tool-subagent/src/index.ts:134`）。

fork 适合接着这段对话往下做的活：一次复查、一个续写、一份基于前文的分析。工具描述会自动换一套说法，告诉模型孩子已经看得到前面完成的轮次（`packages/subagent/tool-subagent/src/index.ts:120`）。

![spawn 与 fork：切点在最后一个 turn/end](figs/dsh-subagent-modes.svg)

### 3.3 外部 harness：边界落在哪一层

交给 ACP、Codex、Claude Code、DSH SDK 这类外部后端时，边界落在**进程**上，不是工具上。

#### 边界上先立一块牌：能力广告

每个外部 provider 进门时先亮一张能力牌。Claude Code 用的是 `NO_START_CAPABILITIES`——`agentOptions`、`agentPreset`、`outputSchema`、`depthLimit` 四个位全是 `false`（`packages/subagent/subagent/src/out-of-process.ts:57`）。

Codex 同一张（`packages/subagent/subagent-codex/src/index.ts:64`），Claude Code 也是（`packages/subagent/subagent-claude-code/src/index.ts:74`）。

DSH SDK 是唯一的例外：它在全 false 的基础上把 `agentOptions` 点成 `true`（`packages/subagent/subagent-dsh-sdk/src/index.ts:100`）。理由是它的路线参数走进程握手里的一次性初始化，那条路确实跨得过进程边界。

这张牌的意义是：**能力不支持时，请求在开始之前就被拒**。服务层先跑 `assertCapabilities`，发现请求要的东西 provider 没有，直接抛错，provider 的 `start` 根本不会被调用（`packages/subagent/subagent/src/index.ts:282`）。

如果先接下再忽略，一个请求 `maxDepth: 3` 给了外部后端，运行时会在父这边检查深度（父自己知道深度），但子进程内部还能再往下委派几层没人管。递归预算在进程边界上被静默漏掉，比直接报错难查得多。

需要真正的「不受管」时，写法是显式的：把工具配成 `maxDepth: 'provider-managed'`，`resolveMaxDepth` 返回 `undefined`，运行时就不设上限（`packages/subagent/subagent/src/index.ts:248`）。这是明说「递归预算归子运行时自己管」，不是含糊地忽略。

#### 边界上的第二道校验：目录

外部 provider 的第一个动作是校验 `cwd`：必须是绝对路径，必须是一个**可以进去**的目录（`packages/subagent/subagent/src/out-of-process.ts:106`）。

「可以进去」这个检查有具体来由。`statSync` 说它是个目录，但权限是 600——子进程拿它当 cwd 会 EACCES 失败。与其让 spawn 抛一个含糊的 ENOENT，不如在边界这一侧把话说清楚（`packages/subagent/subagent/src/out-of-process.ts:82`）。

相对路径在这里被直接拒掉，因为它会被重新锚到服务进程的启动目录——那不是任何人以为的工作区。

#### 两条生死线

本地子级和外部子级，父这边都有同一个东西：一个 `Activation`。但它们的结束方式不一样。

本地子级的 `dispose` 是「取消 agent、等到空闲、刷盘、释放句柄」，全在进程内。外部子级的 `dispose` 是「先发取消，再等后端自己的拆除阶梯」（`packages/subagent/subagent/src/out-of-process.ts:206`）。

ACP 后端的拆除是三级阶梯（`packages/subagent/subagent-acp/src/run.ts:192`）：

1. 关掉子进程的 stdin，给它 6 秒（`disposeEofGraceMs` 默认 6000）自己 flush 持久化、收自己的后代进程；
2. 不出来就 `terminate()`，由共享的子进程归属方负责 SIGTERM 到 SIGKILL 的升级，中间 3 秒（`disposeGraceMs` 默认 3000）；
3. 最后等整个托管进程范围真的空了，才算拆完。

顺序有讲究：先 EOF 再信号，是为了给孩子一次**自己收尾**的机会，信号只是兜底。子进程如果被 SIGKILL 打断，它自己的持久化就是残的。

于是有了两条线：

- **第一条**是父的 activation：从 `startActivation` 返回，到 `subagent/end` 事件发出。
- **第二条**是子进程的：从 spawn 成功，到进程真正退出。

两条线不重合。父的 activation 可以先结束（父被关闭了），子进程还在跑——这时候是 dispose 的拆除阶梯在收拾它。反过来，子进程自己退了，父这边通过 `run.result` 拿到一个 `stopReason: 'error'` 的结果（`packages/subagent/subagent/src/manager.ts:1261`），父的 activation 照常结算。

这就是「子智能体有自己的进程与生命周期，委派就有了第二条生死线」落到实处的地方：**委派的完成条件不再等于父的完成条件**。

![两条生死线：父的 activation 与子进程的生命周期](figs/dsh-subagent-boundary.svg)

#### 结果永不 reject

外部 provider 的 `result` promise 有一个硬约定：**发布之后永不 reject**（`packages/subagent/subagent/src/out-of-process.ts:153`）。

处理失败的做法是把它压成 `stopReason: 'error'`，同时把原因写进 `diagnostic`。`diagnostic` 有 4096 字节的上限，且不能带工具入参、文件内容、环境变量、凭据、原始协议载荷（`packages/subagent/subagent/src/out-of-process.ts:20`）。

ACP 后端还多做一步映射：ACP 的 `max_turn_requests` 表示孩子用完了它的轮次预算，任务**没有干净完成**，所以映射成 `error` 而不是 `completed`（`packages/subagent/subagent-acp/src/run.ts:220`）。未知的新 stop reason 同样落到 `error`。宁可报失败，不把半截答案报成成功。

代价是这个约定让「失败」这个概念变钝了。消费方拿到 `stopReason: 'error'` 时，得再去读 `diagnostic` 才知道是传输断了、协议错了还是模型拒了。

#### 四个外部后端各自的形状

| provider | 孩子是什么 | 边界上的一次握手 | 结束方式 |
| --- | --- | --- | --- |
| `acp` | 一个说 ACP 协议的外部 agent 进程 | `initialize` + `session/new`，广告的客户端能力是空的（`packages/subagent/subagent-acp/src/run.ts:489`） | EOF 宽限 → 信号升级 → 范围退出 |
| `codex` | 一个 Codex 进程 | 自己的 wire 协议（`packages/subagent/subagent-codex/src/wire.ts:1`） | 同上 |
| `claude-code` | 官方 Agent SDK 拉起来的真实 CLI | SDK 的 custom spawn 适配到共享子进程归属方（`packages/subagent/subagent-claude-code/src/process.ts:67`） | 同上，另有 SDK 环境覆盖 |
| `dsh-sdk` | 一整套完整的 Harness 运行时 | stdio 上的 JSON-RPC，独立的 profile、patch、session、模型路线、工具（`packages/subagent/subagent-dsh-sdk/src/index.ts:2`） | EOF 宽限 → shutdown 握手 → 信号升级 |

有一处细节能说明这套边界有多认真。Claude Code 的 SDK 会自己拼装子进程的环境变量，其中包含它**删掉**的名字。适配层把这些删除表达成显式的墓碑，而不是「不设置」（`packages/subagent/subagent-claude-code/src/process.ts:30`）。差别在于：父进程环境里本来有 `FOO`，SDK 删了它，如果适配层只是不设置，FOO 会从子进程的继承环境里漏回去。

ACP 那一侧还有一个选择值得记：子进程发权限请求时，客户端按固定策略自动回答——`allow` 就选第一个允许项，没有就回答 `cancelled`（`packages/subagent/subagent-acp/src/run.ts:430`）。诊断里只记策略、请求种类和决定，不记工具标题和选项文本（`packages/subagent/subagent-acp/src/run.ts:135`）。

跨进程委派真正的代价在这里：**审批这件事在进程内可以问人，跨过进程边界之后只能按策略自动答**。ACP 那套协议本来有完整的权限协商能力，这套实现放弃了它。

### 3.4 消息、中断、模型选择，以及怎么找到那个子级

#### 三档投递

同一个 `deliver` 动作，投递方式有两种（`packages/subagent/subagent/src/manager.ts:824`）：`queue` 把消息放进下一轮，`steer` 让它在最近的一步被读到。

初始任务是 `queue`（`packages/subagent/subagent/src/manager.ts:432`）。`send_message` 走 `steer`（`packages/subagent/subagent/src/manager.ts:595`）。结算通知看父的状态：父空闲就 `queue`，父在跑就 `steer`（`packages/subagent/subagent/src/manager.ts:1339`）。

发消息前要过三关：发送者必须是确切的在线 agent；目标必须在同一棵树里；发消息这个动作本身要通过准入检查（`packages/subagent/subagent/src/manager.ts:588`）。真正的准入发生在子锁里面，sender 身份在那一刻重新核对一次——核对与投递之间隔了 `await`，中途可能已经换人。

被接受的消息不会因为取消而撤回。取消只管「还没被收进 inbox 的那部分」（`packages/subagent/subagent/src/index.ts:571`）。

#### 结算通知长什么样

父收到的那条通知不是孩子的原话，是运行时自己写的（`packages/subagent/subagent/src/continuation-messages.ts:141`）。开头一句是状态：完成了、被停了、token 用完了、拒了、失败了（`packages/subagent/subagent/src/continuation-messages.ts:106`）。

后面可能跟孩子的收尾文字，也可能没有。有一条专门的规则：如果孩子最后的动作是给父发消息，收尾文字就省掉，改成一句「它刚刚给你发了消息，所以省略了收尾内容」（`packages/subagent/subagent/src/continuation-messages.ts:158`）。省掉的理由写在代码注释里：那句话已经在父的 inbox 里了，再抄一遍就是重复。

这条通知的持久归属和 agent 之间的消息是**两种不同的 kind**（`packages/subagent/subagent/src/continuation-messages.ts:29`）：前者是运行时在陈述孩子怎么了，后者是发送者自己写的。混在一起，一份记录就会把孩子没说过的话算到它头上。

#### 中断

`interrupt` 是 fire-and-return：它发出取消信号就返回，目标可能还在跑（`packages/subagent/subagent/src/index.ts:410`）。

授权分两种。`user` 是宿主可信操作；`ancestor` 必须携带一个**确切的在线祖先 agent**，而且这个祖先得在目标的祖先链里、并且和目标同属一棵树，否则抛 `UNAUTHORIZED`（`packages/subagent/subagent/src/manager.ts:237`）。

中断的语义是保守的：还没被认领的输入保留，activation 保留，已经发布的后代保留；已经被认领的工作不重排。外部后端的中断就是停掉那一次执行（`packages/subagent/subagent/src/manager.ts:251`）。目标不存在时是「被接受的空操作」，不报错。

#### 模型选择

给一个子级换模型，走的是一条单独的路径 `selectModel`（`packages/subagent/subagent/src/index.ts:427`）。

在线的子级直接改，然后把选择追加进它自己的 session 日志，刷盘，再从持久存储里读回那一条确认（`packages/subagent/subagent/src/manager.ts:791`）。只有确认过，回执才算数。

冷着的子级走**维护式恢复**：把子级恢复出来，只为了记一条选择，然后立刻关掉。它不占容量槽，不发生命周期事件，不接收输入（`packages/subagent/subagent/src/manager.ts:664`）。

有一个专门的处理值得记：持久化失败时，错误码是 `PERSISTENCE_UNCONFIRMED`，意思是「可能已经改了，但我没法确认」（`packages/subagent/subagent/src/manager.ts:815`）。它和「没改」是两回事。源码的措辞是「重新加载它的状态再重试」，不是「再试一次」。

选择与图片准入共用子级的操作顺序，所以不会出现「模型还没换，图片就先按旧模型的模态进来了」这种错位。

#### 持久枚举：怎么找到那个子级

要发消息，得先知道发给谁。模型看到的是名字，不是 session id。

名字是模型面向的引用，session id 是执行身份（路由、授权、持久化、任务归属都用 id）。根的名字恒为 `lead`（`packages/subagent/subagent/src/names.ts:13`），后代的名字是从根出发的斜杠路径（`packages/subagent/subagent/src/names.ts:33`）。`resolveName` 的解析规则有一条不对称：带斜杠的路径查不到就抛 `AGENT_NAME_NOT_FOUND`，不带斜杠的文本原样当 session id 用——因为单个 token 可能是 id，斜杠路径不可能是（`packages/subagent/subagent/src/index.ts:349`）。

`listDescendants` 递归读父拥有的目录，做稳定的前序遍历（`packages/subagent/subagent/src/list-children.ts:67`）。它的几条边界规则决定了这个枚举能用来做什么：

- **外部条目是叶子。** 它们没有本地 session，也不接受后续消息（`packages/subagent/subagent/src/list-children.ts:105`）。
- **读不出的分支只停那一支。** 目录读不出来会产生一条 `corrupt` 或 `unavailable` 的诊断，那一支不再往下走，别的分支照常（`packages/subagent/subagent/src/list-children.ts:106`）。根读不出来、服务缺失、投影缺失、调用方取消，才是整次查询失败。
- **不在可达目录里的 session 不会被发现。** 包括普通的会话 fork，以及它底下的子 agent。

最后一条是理解这套枚举的关键。`listDescendants` 不是「列出所有子级」，它是「列出从根的目录出发能走到的所有子级」。一个曾经被委派、后来父日志被裁剪掉的子级，就再也找不到了。

`list_agents` 工具把枚举结果翻译成模型看得懂的行（`packages/subagent/tool-subagent-control/src/list-agents.ts:44`）。状态只有 `running` 与 `inactive` 两档，来自 agent 注册表里有没有这个 id、状态是不是 running（`packages/subagent/tool-subagent-control/src/list-agents.ts:22`）。它不表示任务完成，也不保证 `send_message` 会成功——工具描述里把这句话原样写给了模型。

等待这一侧由另一个工具补上。`wait_agent` 让调用方在自己的下一个 step 前等输入（`packages/subagent/tool-subagent-control/src/wait-agent.ts:84`），并且做了防自旋处理：一次模型工具调用里已经报告过的待处理输入，不会让等待循环空转。


## 四、哪些地方故意不降级：先拒绝，再开始

委派这一层的难处在于它跨了一条边界，而边界两侧的失败形状完全不同。这一层在每一处边界上都选了同一边：先说清楚不做什么。

**能力位逐条比对，不支持的当场拒。** 请求要的东西 provider 没有，服务在调用 `start` 之前就抛 `UNSUPPORTED_CAPABILITY`（`packages/subagent/subagent/src/index.ts:659`），provider 那一侧根本不会收到请求（`packages/subagent/subagent/src/index.ts:282`）。先接下再忽略，等于让父子两侧各算各的，递归上限在边界上被悄悄漏掉，比直接报错难查得多。

**深度超限在建会话之前就挡住。** 父的深度加一，跟 `maxDepth` 比，超了抛 `DEPTH_EXCEEDED`（`packages/subagent/subagent/src/child-agent.ts:32`），没有子会话被创建。

**容量满了就拒绝，不排队。** 槽位预留失败抛 `ACTIVATION_LIMIT_REACHED`（`packages/subagent/subagent/src/activation.ts:29`）。等待中的父进程自己占着槽位，排队等于让等待者占着位等另一个等待者腾位。

**相对目录在边界这一侧就拒。** 传进来的 `cwd` 得是绝对路径，而且那个位置要真的能进去（`packages/subagent/subagent/src/out-of-process.ts:106`）。相对路径一旦传进来，会被挂到服务进程的启动目录上，和用户以为的那个工作区不是一回事。

**失败不留半个孩子。** 还没发布出去的 activation 一律撤回：句柄、驻留条目、容量槽，还有那个没兑现的结果 promise，都要还回去（`packages/subagent/subagent/src/manager.ts:1153`）。

**外部结果永不 reject。** 失败被压成 `stopReason: 'error'`，原因写进 `diagnostic`（`packages/subagent/subagent/src/out-of-process.ts:153`）。这条约定让「失败」这个概念变钝了，但换来的是消费方只有一种形状要处理。

**窄接口本身就是一道拒绝清单。** 从清单上能量出这条接口有多窄：能力不支持就拒，相对目录就拒，caller 投递的外部执行不许带名字（`packages/subagent/subagent/src/manager.ts:457`），结果 promise 不许 reject，外部执行不许接受后续输入（`packages/subagent/subagent/src/activation.ts:131`）。

**「不知道」不能被说成「没发生」。** 换模型那一步写下去之后，回读确认没成功，码是 `PERSISTENCE_UNCONFIRMED`（`packages/subagent/subagent/src/manager.ts:815`）——意思是「可能已经改了，但我没法确认」。

**读不出的分支只停那一支。** 某一支的目录读不动，枚举就停在这一支，留下一条 `corrupt` 或 `unavailable` 的诊断，别处的分支照常列出来（`packages/subagent/subagent/src/list-children.ts:106`）。

有一处是刻意的例外：真要放行不受管的委派，写法是 `maxDepth: 'provider-managed'`，运行时便不再设上限（`packages/subagent/subagent/src/index.ts:248`）。这句话的意思是：预算由子运行时自己看着办。

## 五、代价：委派的账单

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

**关系事实要落盘的代价，是父日志会变长。** 每个子级一条目录事件，长任务跑下来父日志里全是这些。父日志本身要持久化、要重放，第 16 篇会讲那另一半。

**深度单调不降的代价，是恢复出来的子级比它看起来更深。** 一个被委派过两层的会话，单独打开时仍带着 depth 2，于是它再也不能往下委派。这个设计挡住了「冷恢复绕过递归预算」，代价是一个孤零零恢复出来的子级可能什么也做不了。

**跨进程不能续轮，是这一篇最贵的一条。** 进程内的孩子跑完了还能问「再帮我改一处」；外部后端的孩子跑完了就结束，只能重新起一个。外部后端的一次执行是一次性的（`packages/subagent/subagent/src/types.ts:315` 一带的 `SubagentRun` 契约），这不是实现偷懒，是协议决定的——子进程的会话在宿主这边没有投影。跨进程不能审批是它的直接后果：进程内可以停下来问人，跨过进程边界就只能按策略自动答。这条账记在部署方头上。

**拆除阶梯的代价，是关闭外部子级要等。** 最坏情况是 EOF 宽限 6 秒加信号升级 3 秒，再加上进程真正退出的时间。**名字被占用的代价，是模型会撞名。** 名字是模型自己起的，它不知道哪个名字已经被占了；运行时给的报错是「这个名字你已经用过了，换一个」（`packages/subagent/subagent/src/names.ts:95`），代价是模型要重新想一个名字再试一次。

## 六、怎么验证：委派的性质

这一套机制的可观察面很宽。真正有用的验证不看日志，看下面这些状态与事件。

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 能力不支持时先拒绝 | 给 acp provider 的委派带上 `agentPreset` | 抛 `UNSUPPORTED_CAPABILITY`，子进程根本没有被 spawn |
| 深度超限被挡 | 把 `maxDepth` 设成 0，再让模型委派 | 抛 `DEPTH_EXCEEDED`，没有子会话被创建 |
| 容量满即拒绝 | 把 `maxActiveSubagents` 设成 1，连续起两个子级 | 第二个抛 `ACTIVATION_LIMIT_REACHED`，不是排队等 |
| 目录先于结果落地 | 父投递一个本地子级，等 `subagent/start` 事件 | 父 Session 日志里已有一条 `subagent/catalog` |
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

最后四条最值得单独记。

**`subagent/end` 与结果 promise 的先后，是一条可以测的时序。** 监听器里立刻 `await` 结果 promise 会挂住——因为源码里事件先发，promise 后 resolve。这条顺序不是实现细节，它是文档化的契约（`packages/subagent/subagent/src/manager.ts:1309`）。

**`PERSISTENCE_UNCONFIRMED` 不能被吞成「没改」。** 验证它要制造一次持久化确认失败，然后看错误码。这个错误码的价值全在于它没有把「不知道」说成「没有」。

**外部后端的拆除要看得见三段。** 只测「子进程最后没了」会通过，但那只证明最终状态对。要看的是中间顺序：stdin 先关、宽限期内进程自己退、还是撑到信号升级。前者说明子进程能自己收尾，后者说明它卡住了。**team 任务不驱动通信**，则要在任务板上把任务从 `pending` 改成 `in_progress`，然后盯着负责人的 inbox——空的。这是故意的，要让 agent 干活得显式发消息。

验证的可观察面有三个：`subagent/start` 与 `subagent/end` 这一对事件、`ctx.subagents.capacityOf(caller)` 返回的占用与上限（`packages/subagent/subagent/src/manager.ts:977`）、以及 `listDescendants` 返回的行。

## 七、还能接什么：树之上的任务板

### 7.1 team 任务板与 provider 对照

#### packages/team 站在哪一层

`packages/team` 不是另一套多 agent 系统，它是**子智能体树之上的一块共享任务板**。

证据在配置里。Team 服务的 `inject` 里明确列了 `subagents`（`packages/team/agent-team/src/index.ts:47`），它的读写接口都要先 `rootOf(caller)` 把调用者归到树上再操作（`packages/team/agent-team/src/index.ts:129`）。

更直接的证据是三个被删掉的配置项：`maxMembers`、`maxMessageBytes`、`disposalTimeoutMs`。它们现在会直接抛错，错误消息写得很清楚——队友就是子智能体，所以子智能体的上限和 inbox 投递规则适用（`packages/team/agent-team/src/index.ts:62`）。

Team 自己的东西只剩三样：

1. **一个模式开关。** 开或关，存在**根 Session** 的日志上，只允许根自己改（`packages/team/agent-team/src/index.ts:111`）。后代共享这个模式。
2. **一块任务板。** 任务是带 revision 的完整快照，`blockedBy` 必须无环，`writeScopes` 是提示性的路径前缀而不是锁。
3. **一组工具。** 工具提供方在 `subagent/start` 事件上同步新孩子的工具表，在根的模式变更时同步整棵树（`packages/team/tool-agent-team/src/index.ts:124`）。

任务变更不结束收件箱等待，不加 inbox 消息，也不启动空闲 agent。要让某个 agent 处理任务更新，得显式发消息。这条规则把「任务板」和「通信」两件事分开了。

所以 `packages/team` 与子智能体的关系是：**子智能体提供人和进程，team 提供共享状态**。反过来 team 也不完整——它没有成员管理、没有消息投递、没有生命周期，它全靠 subagent 那套。

#### 六个 provider 的能力对照

下面这个交互台可以逐个点开看每个 provider 的能力位。点一个节点，左边换成那个 provider 的声明。

<div class="dsh-lab" id="dsh-lab-subagent">
<div class="dsh-lab-head"><b>四个 provider 的边界</b><span>点一个 provider，左边换成它的声明</span></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="spawn">
<div class="dsh-code-head"><span>spawn · 进程内 · 从零开始</span><em>subagent-spawn-in-process/src/index.ts:38</em></div>
<pre><code>// packages/subagent/subagent-spawn-in-process/src/index.ts:38
class SpawnInProcessProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = {
    agentOptions: true,
    agentPreset: true,
    outputSchema: true,
    depthLimit: true,
  }
  readonly inheritsParentContext = false

  prepareContinuable(): Promise&lt;ContinuableCreateSpec&gt; {
    return Promise.resolve({})
  }
}</code></pre>
<p class="dsh-code-note">没有 seed，孩子从空白开始；四项能力全开。</p>
</div>
<div class="dsh-code-panel" data-code="fork">
<div class="dsh-code-head"><span>fork · 进程内 · 继承父的已完成轮次</span><em>subagent-fork-in-process/src/index.ts:59</em></div>
<pre><code>// packages/subagent/subagent-fork-in-process/src/index.ts:59
class ForkInProcessProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = {
    agentOptions: true,
    agentPreset: false,
    outputSchema: true,
    depthLimit: true,
  }
  readonly inheritsParentContext = true

  async prepareContinuable(request) {
    const seed = await completedTurnPrefix(request.parent)
    return seed.length &gt; 0 ? { seed } : {}
  }
}</code></pre>
<p class="dsh-code-note">seed 只在创建时切一次，冷恢复重放自己日志里那段前缀。</p>
</div>
<div class="dsh-code-panel" data-code="acp">
<div class="dsh-code-head"><span>acp · 跨进程 · 一次执行</span><em>subagent-acp/src/run.ts:336</em></div>
<pre><code>// packages/subagent/subagent/src/out-of-process.ts:57
export const NO_START_CAPABILITIES = Object.freeze({
  agentOptions: false,
  agentPreset: false,
  outputSchema: false,
  depthLimit: false,
})

// packages/subagent/subagent-acp/src/run.ts:336
export async function startAcpRun(request, spec) {
  ...
  return subprocessRunHandle({ id, result, ... })
}</code></pre>
<p class="dsh-code-note">能力全无，只交一个执行句柄；result 发布后永不 reject。</p>
</div>
<div class="dsh-code-panel" data-code="dshsdk">
<div class="dsh-code-head"><span>dsh-sdk · 跨进程 · 一整套子运行时</span><em>subagent-dsh-sdk/src/index.ts:124</em></div>
<pre><code>// packages/subagent/subagent-dsh-sdk/src/index.ts:100
const SDK_START_CAPABILITIES = Object.freeze({
  ...NO_START_CAPABILITIES,
  agentOptions: true,
})

// packages/subagent/subagent-dsh-sdk/src/index.ts:124
class SdkSubagentProvider implements SubagentProvider {
  readonly capabilities = SDK_START_CAPABILITIES
  readonly inheritsParentContext = false
  readonly agentRouteDefaults = { provider, model }
}</code></pre>
<p class="dsh-code-note">唯一跨进程还能换模型的：路线参数走进程握手传过去。</p>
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

把四张牌摆在一起，能读出两条规则。

**规则一：进程内才有本地状态。** 本地 provider 能接受后续消息、能冷恢复、能有结构化输出，因为孩子是同一棵树里的一个 session。外部 provider 只有一次执行，因为对面是一个进程，进程里发生的事宿主看不见。

**规则二：跨进程只有一个例外。** `dsh-sdk` 的 `agentOptions` 是真的——它的路线参数走进程握手，一次性传过去（`packages/subagent/subagent-dsh-sdk/src/index.ts:126`）。其余四个外部后端一个位都不给。

模型面前的措辞也按这张表分两套。`providerWording` 读 provider 的 `inheritsParentContext`，给它不同的工具描述（`packages/subagent/tool-subagent/src/index.ts:120`）。这是这套设计里少见的**模型可见文案由代码事实推导**的地方：不是维护两套文案，而是让描述跟着能力位走。

#### 树之外

有一类东西容易被误认成子智能体：普通的会话 fork。它同样是从一段历史分叉出来的，同样有自己的 session，但**不属于任何一棵子智能体树**——`rootOf` 会把它当成自己的根（`packages/subagent/subagent/src/manager.ts:530`），`listDescendants` 的可达性里也看不到它及其底下的东西。


## 自检清单

- [ ] 你的委派请求里，能力请求、激活参数、关系事实是分开的三份，还是压成了一个函数签名？
- [ ] provider 不支持的能力会被明确拒绝，还是被默默忽略？如果是后者，你打算怎么知道它被忽略了？
- [ ] 父子关系落盘了吗？父进程重启之后，这棵树还在不在？
- [ ] 取消信号分得清「启动前取消」和「运行中取消」吗？两者的回滚路径是同一条吗？
- [ ] 递归深度是单调的吗？一个冷恢复回来的子级，会不会因为重新从零计数而绕过预算？
- [ ] 你的容量策略是拒绝还是排队？等待中的父算不算占着槽位？
- [ ] 跨进程委派时，审批怎么办？如果子进程在另一个进程里找人提问，答复会送到哪里？
- [ ] 跨进程的孩子跑完了还能继续问吗？如果不能，你的编排是不是在假设它能？
- [ ] 失败的结果是怎么表达的？有没有把「不知道」当成「没发生」上报的路径？
- [ ] 你的枚举范围是「所有子级」还是「从根的目录能走到的子级」？不可见的那部分，你知道它在哪儿吗？

## 小结

这一篇做了三件事：**把一次委派拆成能力、激活、关系三份契约**，说明它们必须分开，否则关系事实无处落盘、能力会被默默忽略；**把进程内的 spawn 与 fork 讲成一个 seed 有无的问题**，再把跨进程的四个后端讲成一条画在进程上的边界；**把持久枚举与 team 任务板放回树上**，说明它们各占哪一层。

最值得学的地方是**先拒绝，再开始**。能力位在 `start` 之前逐条比对，目录必须在结果之前落地，目录读不出来只停那一支——这套代码在每一处边界上都选了「先说清楚不做什么」。跨进程委派尤其如此：它宁可让 `maxDepth` 配成显式的 `provider-managed`，也不肯默默放过一个递归预算。

最贵的地方是**跨进程之后只剩一次执行**。进程内的孩子可以接着聊，外部后端的孩子跑完就结束；进程内可以停下来问人，外部后端的权限请求只能按策略自动答。这两条不是实现取巧，是进程边界的直接后果，补不回来。

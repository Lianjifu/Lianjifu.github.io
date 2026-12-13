---
title: 权限审批与交互回合
desc: DeepSeek Harness 源码手记第 09 篇：一次审批从工具管线裁决到审计落盘的执行流，四元组结果与回合封闭，模型提问的迟到答案，以及权限预设与 custom 的分工。
date: 2026-12-18
section: 源码手记
slug: approval-interaction
---

模型已经决定要调用一个工具，但世界的状态还没有变。审批要处理的就是这个窗口：工具已经被选中，参数已经生成，副作用还没发生，系统在这里停下来等一个人点头。窗口很短，却决定了两件事——这次操作能不能发生，以及事后能不能说清是谁允许它发生。

很多实现把审批做成一个布尔开关：`autoApprove` 打开就全部放行，关掉就全部拦截。这个开关没有范围，也没有回收点；批准一次等于永久批准。另一种做法是记住上次的选择，于是授权悄悄变成策略，而策略只能靠人再点一次才收得窄。第三种是在内存里问一句，拿到布尔值就往下走，出事之后说不清谁批的、批的是哪一次调用。

一套可用的审批至少要回答四件事：这次问的是哪一次操作，授权覆盖什么范围，结果集是不是闭合的，谁在什么时候批了什么。上游把这四件事拆进 `packages/interaction/` 下的几个包：`user-approval` 管一次性的授权，`user-questions` 管向人要信息，`permission-presets` 管策略组合，`action-cards` 管另一种人操作载体。它们都叫「人参与」，失败语义却完全不同，把它们统统叫「审批」，是大多数实现里错误的起点。

这篇追一次审批的完整执行：工具管线判出需要审批，`ctx.approval.request()` 在回合里生成标识、先记 `approval/asked`，应答者链给出结果，再记 `approval/decided`，调用方按结果决定继续还是拒绝。然后走另一条回路：模型通过 `ctx.userQuestions.ask()` 向人提问，答案怎么回到会话，迟到的回答算不算答案。最后看权限预设与 `custom` 的关系，以及这一层不降级时付出的代价。

## 一、守卫拦下之后，审批才有位置

审批不是权限检查本身。它发生在权限之后，是权限框架里的一环；权限判断这次调用有没有越过某条线，审批判断这次调用要不要由人再点一次头。工具管线在 `prepare` 里发现这次调用需要人批，才把请求交给 `ctx.approval`。`ctx.approval` 由 `packages/interaction/user-approval` 提供，它读会话日志折叠出的回合状态，也通过 `approval/request` waterfall 找应答者。至于怎么执行、结果怎么投影，仍然归工具管线的 `dispatch` 与 `complete`。这一层不增加新的拒绝能力，它增加的是「问出来的东西可信」。

「人参与」在运行时有五种形态，发起方、答案去处、能不能进模型 transcript 都不一样。

| 包 | 服务 | 谁发起 | 答案回哪 | 进模型 transcript |
| --- | --- | --- | --- | --- |
| `user-approval` | `ctx.approval` | 工具管线或插件 | 调用方拿到一个闭合结果 | 否 |
| `user-questions` | `ctx.userQuestions` | 工具或插件 | 工具结果，或一条 steer 进来的用户消息 | 是 |
| `tool-ask-user` | 模型可见工具 | 模型 | 走 `ctx.userQuestions` | 是 |
| `permission-presets` | `ctx.permissionPresets` | 用户 | 两个旋钮各自的 setter | 否 |
| `action-cards` | `ctx.actionCards` | 模型写卡片，人点按钮 | 卡片决策事件 | 是 |

`user-approval` 回答「这个操作能不能继续」，调用方拿到 `allowed-once`、`rejected`、`cancelled`、`unavailable` 四个值之一（`packages/interaction/user-approval/src/types.ts:32`），除 `allowed-once` 外一律按拒绝处理。`user-questions` 回答「我需要一个信息」，答案是结构化的：每个问题一个稳定 id，用户选中的标签原样回给模型。`tool-ask-user` 是模型看得见的那一个（`packages/interaction/tool-ask-user/src/index.ts:100`），模型调用它，剩下的都是 `ctx.userQuestions` 的事。`permission-presets` 不参与一次一回合，它把沙箱模式和审批策略两个旋钮捆成一个名字，让用户点一下（`packages/interaction/permission-presets/src/index.ts:66`）。`action-cards` 把「人操作」放进模型回答本身：卡片由一段围栏代码块描述，决策同样落进会话日志（`packages/interaction/action-cards/src/fence.ts:5`）。

五样里只有前两样是「一次交互回合」。第三样是前两样的消费者，第四样是旋钮的组合面，第五样是另一种「人操作」的载体。审批的结果是四元组，提问的结果是结构化答案，卡片的结果又是另一套；成功语义各不相同，后面的机制才谈得上分开拆。术语表里各有条目，这里只标它们在执行流里的位置。

审批的应答者是 `approval/request` waterfall 上的监听器（`packages/interaction/user-approval/src/types.ts:87`）。上游点名的有两类：UI 通道，人在界面上点；ACP 桥接层，机器替它拥有的 agent 做一次性决定。除此之外没有别的登记处，waterfall 上挂什么完全由装配决定。这个扩展点有一个直接后果：同一个会话里，问句和答者可以完全不在一个进程里。代价是问题必须是只读的、结构化的、可序列化的，`ApprovalRequestEvent` 里连 `AbortSignal` 都是可选的（`packages/interaction/user-approval/src/types.ts:63`）。

## 二、一次审批从守卫到落盘

一次审批从工具管线的一句裁决开始。`prepare` 发现这次调用需要人批，就把 `ApprovalRequest` 交给 `ctx.approval.request()`。请求里带替谁问（`agent`）、问哪个工具（`toolName`）、哪一次调用（`callId`，可选）、为什么问（`reason`），以及这次等待的生命周期（`signal`）（`packages/interaction/user-approval/src/index.ts:129`）。它刻意不带工具参数：应答者拿 `callId` 就能把提示挂到已经流式输出给用户的那次工具调用上；如果再带一份参数副本，两份可能漂移，界面上就会出现「问的是 A，执行的是 B」。

`displayReason` 是另一个方向上的例外：它只给界面看，永远不进审计事件（`packages/interaction/user-approval/src/types.ts:73`）。审计文本和本地化展示被分开，因为它们会漂移得不一样快。

`request()` 的次序是硬的（`packages/interaction/user-approval/src/index.ts:243`）。先检查这次请求是否在一个打开的回合里，不在就直接抛错；生成一个全新的 `ApprovalRequestId`；追加 `approval/asked`；问应答者；追加 `approval/decided`，返回结果。回合状态不是内存里的一个布尔值，而是从日志折叠出来的：`turn/start` 把它打开，`turn/end` 把它关上（`packages/interaction/user-approval/src/index.ts:102`）。回合之外 ask 抛错，理由写得很直白：审计对必须被回合包住，否则重载时它就是一条悬在回合之间的垃圾事件（`packages/interaction/user-approval/src/index.ts:246`）。

应答者链是一个 waterfall：`approval/request`。没有监听器时默认返回 `unavailable`（`packages/interaction/user-approval/src/index.ts:307`）。UI 通道上的人点一下，ACP 桥接层替它拥有的 agent 做一次性决定。应答者只回答它拥有的 agent，`ApprovalRequest.agent` 上的注释写得很直白（`packages/interaction/user-approval/src/index.ts:137`），所以「这次审批归谁」和「这次调用挂在谁的会话上」是同一个答案。

`never` 策略在服务内部先判 `rejected`，根本不进 waterfall（`packages/interaction/user-approval/src/index.ts:302`）。理由在代码注释里：`prepend: true` 注册的监听器会排在任何 gate 监听器前面，一个用监听器实现的 gate 保证不了 `never` 的确定性，只有服务自己的请求路径能保证。代价是策略这一刀绕过扩展点，插件插不进去。挂上去的应答者也没有豁免权：加一个监听器不能把 `never` 变成 `ask`。一个「永不询问」的会话，如果某个插件挂了个应答者就变成「会去问」，这个策略就只靠约定维持。代价是应急通道不存在：CI 里跑了 `never`，想临时问一句，只能切策略，而切策略本身要走命令或 Remote。

异常不会让工具调用失败，而是让这次审批变成 `unavailable`（`packages/interaction/user-approval/src/index.ts:318`）。缝住的是问题，不是调用；调用方看到的仍然是 `unavailable`，然后按拒绝处理。请求带 `signal` 时，`decide()` 用一个 Promise 包住应答链，`abort` 先到就 resolve 成 `cancelled`；应答后来才回来，那次 resolve 是空操作（`packages/interaction/user-approval/src/index.ts:321`）。迟到的应答按构造被丢弃，不需要额外写一段判断。

四个结果落定之后，调用方只认 `allowed-once`，其余三个都变成一条失败的工具结果。审批事件不出现，模型拿到的是调用方派生的工具结果。结果集的四个值分别由谁定、之后发生什么，下一节展开；先看整条生命周期。

![一次审批的生命周期](figs/dsh-approval-lifecycle.svg)

下面的交互台把四个结果排开，点一个结果，左边换成它是怎么落定的。

<div class="dsh-lab" id="dsh-lab-approval">
<div class="dsh-lab-head"><b>一次审批的四种落定</b><span>点结果，左边换成它的实现</span></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="allow">
<div class="dsh-code-head"><span>allowed-once · 唯一的放行</span><em>user-approval/src/index.ts:243</em></div>
<pre><code>// packages/interaction/user-approval/src/index.ts:243
async request(req: ApprovalRequest): Promise&lt;ApprovalOutcome&gt; {
  const session = req.agent.session
  if (!this.approvalStateOf(session).turnOpen) {
    throw new Error(
      'approval.request() outside an open turn: the approval/asked'
      + ' + approval/decided audit pair must be turn-enclosed ...')
  }
  const id = brandString&lt;ApprovalRequestId&gt;(randomUUID())
  session.append('approval/asked', { id, toolName: req.toolName })
  const outcome = await this.decide(req, session)
  session.append('approval/decided', { id, outcome })
  return outcome
}</code></pre>
<p class="dsh-code-note">审计对先记后问；只有这一档会往下走。</p>
</div>
<div class="dsh-code-panel" data-code="reject">
<div class="dsh-code-head"><span>rejected · 人说不，或者策略说不</span><em>user-approval/src/index.ts:302</em></div>
<pre><code>// packages/interaction/user-approval/src/index.ts:302
// The 'never' policy is decided HERE, before any dispatch: a listener
// registered with `prepend: true` after this service mounts would sit
// ahead of any gate LISTENER ...
if (this.effectivePolicy(session) === 'never') return 'rejected'</code></pre>
<p class="dsh-code-note">策略这一刀在扩展点之前，插件绕不过去。</p>
</div>
<div class="dsh-code-panel" data-code="cancel">
<div class="dsh-code-head"><span>cancelled · 问句被撤回</span><em>user-approval/src/index.ts:321</em></div>
<pre><code>// packages/interaction/user-approval/src/index.ts:321
return await new Promise&lt;ApprovalOutcome&gt;((resolve) =&gt; {
  const onAbort = () =&gt; {
    signal.removeEventListener('abort', onAbort)
    resolve('cancelled')
  }
  signal.addEventListener('abort', onAbort, { once: true })
  void answer.then((outcome) =&gt; {
    signal.removeEventListener('abort', onAbort)
    // After an abort won the race this resolve is a settled-promise no-op
    resolve(outcome)
  })
})</code></pre>
<p class="dsh-code-note">abort 先到就取消，迟到的应答按构造被丢弃。</p>
</div>
<div class="dsh-code-panel" data-code="unavailable">
<div class="dsh-code-head"><span>unavailable · 没人能答</span><em>user-approval/src/index.ts:307</em></div>
<pre><code>// packages/interaction/user-approval/src/index.ts:307
const answer: Promise&lt;ApprovalOutcome&gt; = Promise.resolve().then(
  () =&gt; this.ctx.waterfall(
    scopeTarget(req.agent, req.agent), 'approval/request', req,
    () =&gt; Promise.resolve&lt;ApprovalOutcome&gt;('unavailable'),
  ),
).then(
  outcome =&gt; OUTCOMES.includes(outcome) ? outcome : 'unavailable',
  () =&gt; 'unavailable',
)</code></pre>
<p class="dsh-code-note">异常和越界返回值都归一到 unavailable，调用方按拒绝处理。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<svg class="dsh-flow-svg" viewBox="0 0 240 300" role="img" aria-label="一次审批的四种落定">
<path class="dsh-route" id="dsh-route-dsh-lab-approval" d="M 24,26 L 24,274"/>
<path class="dsh-route-flow" d="M 24,26 L 24,274"/>
<circle class="dsh-runner" r="4.5"><animateMotion dur="26s" repeatCount="indefinite" rotate="auto"><mpath href="#dsh-route-dsh-lab-approval" xlink:href="#dsh-route-dsh-lab-approval"/></animateMotion></circle>
<g class="dsh-node" data-pick="allow" tabindex="0" role="button" aria-label="allowed-once"><circle cx="24" cy="26" r="12"/><text class="dsh-num" x="24" y="30">1</text><text class="dsh-node-label" x="44" y="31">allowed-once</text></g>
<g class="dsh-node" data-pick="reject" tabindex="0" role="button" aria-label="rejected"><circle cx="24" cy="104" r="12"/><text class="dsh-num" x="24" y="108">2</text><text class="dsh-node-label" x="44" y="109">rejected</text></g>
<g class="dsh-node" data-pick="cancel" tabindex="0" role="button" aria-label="cancelled"><circle cx="24" cy="182" r="12"/><text class="dsh-num" x="24" y="186">3</text><text class="dsh-node-label" x="44" y="187">cancelled</text></g>
<g class="dsh-node" data-pick="unavailable" tabindex="0" role="button" aria-label="unavailable"><circle cx="24" cy="260" r="12"/><text class="dsh-num" x="24" y="264">4</text><text class="dsh-node-label" x="44" y="265">unavailable</text></g>
</svg>
</div>
</div>
<p class="dsh-lab-note">四个结果里只有 allowed-once 会往下走，其余三个在模型看到的地方长得一模一样。</p>
</div>

## 三、标识、结果、审计：审批留下三条记录

### 3.1 标识：一个只属于这次问句的品牌 id

`ApprovalRequestId` 是一个品牌类型（`packages/interaction/user-approval/src/types.ts:17`），每次 `request()` 生成一个全新的 id（`packages/interaction/user-approval/src/index.ts:252`）。这个 id 唯一的职责是把 `approval/asked` 与 `approval/decided` 配成一对。它不和工具调用 id、agent id、会话 id 混用；品牌类型让类型层不可能把审批 id 当成工具调用 id 传下去。代价是多一层导入，以及读代码时要认出那个品牌函数背后的意图。

请求里的 `callId` 和审批 id 是两件事。`callId` 指向被问的那次工具调用，审批 id 指向这次问句本身；前者让界面把提示挂到正在流式输出的调用上，后者让审计对能配对。把两者混用，事后就只能靠时间戳猜哪次审批对应哪次调用。

### 3.2 结果：四个值里三个是拒绝

`ApprovalOutcome` 是闭合的四元组：`allowed-once`、`rejected`、`cancelled`、`unavailable`（`packages/interaction/user-approval/src/types.ts:32`）。`allowed-once` 的字面意思就是只授权被问的那一个操作。这一层没有「永久允许」这一档；需要长期授权的地方走 `permission-presets`，不是把审批的结果放宽。

`unavailable` 是这套设计里最要紧的一个值。它的含义是「没有人能回答这个问题」：应答者不存在、不负责这个 agent、抛了异常，或者返回了一个词汇表外的值（`packages/interaction/user-approval/src/index.ts:315`）。四种情况一律归一到 `unavailable`，调用方对 `unavailable` 一律按拒绝处理。把「没有人应答」当成「没有人反对」，等于把「界面没接上」变成「默认全部批准」。

| 结果 | 谁定的 | 之后发生什么 |
| --- | --- | --- |
| `allowed-once` | 应答者 | 调用方继续这一次操作，没有第二次机会 |
| `rejected` | 应答者，或 `never` 策略 | 调用方拒绝，模型拿到一条失败结果 |
| `cancelled` | 请求的 `signal` | 这次问句作废，迟到的应答按构造被丢弃 |
| `unavailable` | 无人应答或应答者出错 | 调用方按拒绝处理，模型拿到的仍然是拒绝 |

`rejected` 与 `unavailable` 在模型看到的东西上完全一样，都是一条失败的工具结果。差别只存在于审计事件里：`approval/decided` 记的是 `rejected` 还是 `unavailable`（`packages/interaction/user-approval/src/types.ts:55`）。模型不需要知道「刚才没人能批」和「有人明确拒绝」的区别，排障的人需要。

:::tip
自己接这套接口时，把这条规则写进调用方：`outcome === 'allowed-once'` 才继续，其余全部拒绝。不要写成 `outcome !== 'rejected'` 就继续——`cancelled` 和 `unavailable` 会被你放过。
:::

### 3.3 审计：asked 与 decided 必须成对

审计是两条事件：`approval/asked` 和 `approval/decided`，用同一个 id 配对（`packages/interaction/user-approval/src/types.ts:44`）。两条都只进日志，不进模型 transcript。模型读到的是调用方为这次调用合成的工具结果。这条分界挡的是另一件事：如果审批事件进 transcript，模型会学到「我可以触发审批」，于是策略就成了它的可用工具，而不是它的约束。

`request()` 的次序里，asked 先于问，decided 后于答（`packages/interaction/user-approval/src/index.ts:243`）。结果要回去之前，得先有一条配对的 decided 落下来。落不下来，整个请求就作废，不会返回一个没人记得的放行。

回合封闭是这条审计对的前提。审批状态从日志折叠出来：`turn/start` 打开，`turn/end` 关上（`packages/interaction/user-approval/src/index.ts:102`）。一次审批必然发生在某个回合内部，因为它的产物要立刻被这个回合里的工具调用消费；回合关着的时候再问，就是问了个没有答案能落地的对象。所以一次审批的边界不是运行期的一个标志位，而是日志里一对已经开合过的事件。

## 四、提问是另一条回路，预设不是审批的快捷方式

### 4.1 提问要的是信息，不是授权

审批问「能不能」，提问问「是什么」。`ctx.userQuestions.ask()` 收一批问题，每个问题有稳定 id、题干、可选选项、可选补充说明（`packages/interaction/user-questions/src/types.ts:55`）。id 由调用方给，在这一批里必须唯一；工具层校验唯一性（`packages/interaction/tool-ask-user/src/timed.ts:19`），语义上的唯一性得靠调用方自己保证。

选项标签有双重身份：给人看，也给模型看。用户选了什么，`selected` 里就回什么（`packages/interaction/user-questions/src/types.ts:73`），中间没有翻译层。标签写得含糊，模型收到的也含糊。

`intent` 是呈现意图（`packages/interaction/user-questions/src/types.ts:24`）：`plan-review` 表示这是批一份计划，`approval` 表示这是批一个权限。意图只改呈现，不改协议——一个不认识这个标签的界面照样渲染成普通选项列表，回来的答案格式完全一样。但 `approval` 意图的校验很硬（`packages/interaction/user-questions/src/index.ts:346`）：只能一个问题、不能多选、不能带 `wait`，选项必须与 approve、reject、always 三个动作标签一一对应且互不相同。

这条校验堵的是一条具体的路：审批不能做成带超时的提问。一旦审批有了 pending 形态，一个只被授予「会话读权限」的旁观者就能替它回答。代码把这个风险写进了注释（`packages/interaction/user-questions/src/index.ts:174`），并用「审批问题禁止带 `wait`」这条硬规则堵上。

谁可以问也有边界。`ask()` 带 agent 时，先检查这个 agent 是不是注册表里那个确切的存活实例（`packages/interaction/user-questions/src/index.ts:137`），不是就抛 `CALLER_NOT_LIVE`。再检查它的会话是不是子智能体来源，是就抛 `DELEGATED_CALLER`（`packages/interaction/user-questions/src/index.ts:144`）。子智能体不能问人，代价是委派链上的人机交互必须由根 agent 代劳；模型如果在一个子任务里卡住，子智能体给不出任何东西，只能失败或猜。

![提问回路与迟到回复](figs/dsh-approval-question.svg)

### 4.2 pending 不是拒绝，迟到的答案也是一条消息

工具层有两种问法。默认是 `legacy`：阻塞式，不带 `wait`，用户不回答就一直等（`packages/interaction/tool-ask-user/src/index.ts:24`）。另一种是 `timed`：多一个 `timeout` 参数，前台等一个有限窗口。计时版的结果二选一（`packages/interaction/tool-ask-user/src/timed.ts:157`、`packages/interaction/tool-ask-user/src/timed.ts:203`）：窗口内答了，返回整批答案；没答，返回 `{ pending: true, callId }`。

`pending` 不是「用户没回答」，也不是「用户拒绝了」。它的含义是「这个问题仍然可回答，你先去干别的」。工具的描述里为此专门写了一句（`packages/interaction/tool-ask-user/src/timed.ts:28`）：一个 `selected` 为空又没有 `custom` 的答案是跳过，而 pending 是还没到。两者必须能被模型区分开，因为把 pending 当跳过，会让模型以为用户不想回答这个问题，然后自作主张地往下走。

计时器在宿主这一侧，而倒计时的责任在客户端：Host 只在没有客户端接手时跑定时器，客户端接手后由它自己算剩余时间（`packages/interaction/user-questions/src/timed-wait.ts:33`）。理由是倒计时要跟界面焦点走，而焦点状态是客户端独有的。代价是客户端全跑掉时，等待要等到没有接手方才超时。

窗口关掉之后，用户仍然可以回答。回复走 `ctx.userQuestions.answer()`（`packages/interaction/user-questions/src/index.ts:188`）。这条路有几个特点。授权来自投影，不来自应答者：`answer()` 只接受投影里状态为 `continued` 的那次调用（`packages/interaction/user-questions/src/index.ts:193`）。只有 timed 的提问会进这个投影，判据是请求头里记录的工具 schema 有没有 `timeout` 参数（`packages/interaction/user-questions/src/projection.ts:127`）；legacy 的阻塞提问永远不在里面，所以它的答案只能当场给。

回复被 steer 成一条用户消息（`packages/interaction/user-questions/src/index.ts:212`），消息的 source 标着 `user-question-reply` 和对应的 `callId`。这条消息进会话、进模型上下文，正文是一个 JSON 批次。模型最终看到的是这条消息，不是一个「审批结果」。在消息被收下之前，问题仍然可答：回复进的是 agent 的 inbox，而 inbox 里的消息在准入前可以作废（`packages/interaction/user-questions/src/index.ts:109`）；作废之后投影不认为这个问题被回答过。

重复提交会被顶回去。同一个问题已有回复在排队时，再提交一次抛 `REPLY_QUEUED`（`packages/interaction/user-questions/src/index.ts:198`）；答案批次漏题或重题抛 `BAD_ANSWER`（`packages/interaction/user-questions/src/index.ts:205`）。迟到回复的处理回答了一个问题：答案迟到不是没有答案。它被记成一条正常的用户消息，模型下一轮读到的历史里就有它，只不过它的前面还留着一个 pending 的工具结果。这两件事并存，才是真相。

### 4.3 预设是两个旋钮的组合，custom 是派生值

审批策略本身只是一个旋钮：`ask` 还是 `never`。真正决定「人批什么」的，是它和沙箱模式一起看。一个预设是一组捆绑：`sandbox` 模式加 `approval` 策略，外加可选的展示信息（`packages/interaction/permission-presets/src/index.ts:66`）。默认表自带两条：`workspace-write`（workspace-write + ask）和 `danger-full-access`（danger-full-access + never）（`packages/interaction/permission-presets/src/index.ts:200`）。`custom` 和 `auto` 是保留名，不能配（`packages/interaction/permission-presets/src/index.ts:233`）：前者是派生状态，后者是 Auto review 那条集成的专属身份。

装配期还有一条硬检查：挂着的 bash 执行器必须能施加隔离，也就是得有 `sandboxMode` 这个能力事实，否则这个插件直接拒绝装配（`packages/interaction/permission-presets/src/index.ts:239`）。理由是预设捆绑的是一个沙箱模式，没有沙箱模式时这个捆绑写不进去。

`current(session)` 不读配置，它读会话日志折叠出来的旋钮状态，再拿这些值去匹配预设表（`packages/interaction/permission-presets/src/index.ts:441`）。上一次记录的预设如果仍然匹配当前两个旋钮，就还是它；否则按配置表的声明顺序，第一个匹配的赢；都不匹配，返回 `custom`。所以 `custom` 不是一个可选项，是一个派生值：它不会被写进事件，不会出现在目录里，只能作为「当前值」显示（`packages/interaction/permission-presets/src/index.ts:477`）。

`auto` 有一条额外的匹配规则：已经记成 auto 的会话，即使审批策略被别的路径改成了 `never`，仍然匹配 auto（`packages/interaction/permission-presets/src/index.ts:448`）。因为 auto 这个身份本身携带意图：这个会话的评审否决是终局的，不能让子会话把它降级成普通的 `never`。这条规则也解释了 `permission/preset` 事件存在的理由：两个预设可能共享同一组旋钮，只记旋钮，回放时无法区分用户选的是哪一个；只记预设，旋钮的持有者又读不到自己关心的东西。两个都记，是让每个消费者各取所需。

`apply()` 的写入顺序是固定的（`packages/interaction/permission-presets/src/index.ts:496`）。解析预设，未知名字直接抛；如果是 auto，先跑它的同步准入检查；如果目标预设不是当前预设，追加一条 `permission/preset` 事件；然后逐个旋钮写，沙箱变了就调 `setSandboxMode`，审批变了就调 `setApprovalPolicy`，没变的旋钮不写。一次切换最多产生三条事件，顺序固定：先「选了哪个预设」，再「哪个旋钮变了」。`permission/preset` 是只记日志的用户意图，不进模型 transcript（`packages/interaction/permission-presets/src/index.ts:61`）。

写入路径有三条，模型可见性不一样。`/permission` 命令（`packages/interaction/permission-presets/src/index.ts:278`）走 `setPolicy`，会额外给模型发一条切换通知，告诉它策略变了（`packages/interaction/user-approval/src/index.ts:216`）；`permissionPresets.set` 这个 Remote（`packages/interaction/permission-presets/src/index.ts:348`）走 `setApprovalPolicy`，直接写旋钮，因为 Remote 的参数里带不了 Agent，所以不会给模型发消息；装配时的初始化是第三条（`packages/interaction/permission-presets/src/index.ts:522`）。前两条的区别不只是写法：走命令的会话，模型下一轮会看到「用户把审批策略从 X 改成 Y」；走 Remote 的不会，模型不知道有人改过策略，只能从策略自己的行为里猜。命令本身有中英文两个拼法，`permission` 和「权限」（`packages/interaction/commands/src/builtin.ts:18`），执行也会落一对 `command/run` 与 `command/done` 事件（`packages/interaction/commands/src/types.ts:105`）。

![权限预设与两个旋钮](figs/dsh-approval-policy.svg)

## 五、问不出来就是不行：代价、边界与故障注入

### 5.1 边界：工具管线管执行，这一层管授权

这一层和工具管线的分工可以用一张表压住。

| 问题 | 谁回答 | 出处 |
| --- | --- | --- |
| 这次调用要不要走审批 | 工具管线的 `prepare` | 第 05 篇的第四关 |
| 这次调用能不能继续 | `ctx.approval` | 这篇的审批执行流 |
| 谁来回答 | `approval/request` 应答者链 | 这篇的标识与审计 |
| 这次调用怎么执行 | 工具管线的 `dispatch` | 第 05 篇 |
| 结果长什么样 | 工具管线的 `complete` | 第 05 篇 |

边界可以压成一句：工具管线管执行，这一层管授权。工具管线的关口关心的是调用本身——参数是不是合法 JSON、并发安不安全、要不要超时重试；这一层的关口关心的是人的决定——谁问的、问了什么、答了什么、能不能重放。工具管线里那句「审批服务缺失就拒绝」，是工具管线自己的默认值。这一层保证的是另一件事：服务在的时候，它给出的每个结果都闭合、都能落成一对审计事件。它不参与顺序编排，只保证被问到时的结果可靠，不保证被问到。谁有资格回答，是按 agent 归属判的，不是按谁先注册监听器（`packages/interaction/user-approval/src/index.ts:137`）。

`action-cards` 是另一种「人操作」的通道：模型在回答里写一段围栏代码块，宿主把它解析成卡片，人点按钮。围栏的语言是 `action-card`（`packages/interaction/action-cards/src/fence.ts:5`），解析规则与 Markdown 代码块一致；模型写坏 JSON 就不产生卡片，而不是让会话失败（`packages/interaction/action-cards/src/projection.ts:69`）。卡片动作的结果有四档（`packages/interaction/action-cards/src/types.ts:52`）：`accepted`、`settled`、`refused`、`unconfirmed`。最后一档是动作的结果丢给了一个正在卸载的持有者，会话重开时由它自己补记。卡片也走 fail-closed：只读沙箱下要求写入的动作直接被拒（`packages/interaction/action-cards/src/index.ts:349`）；同一张卡上的并发动作共用一个操作（`packages/interaction/action-cards/src/index.ts:300`），不会各写一份决策。

![这一层与工具管线的分工](figs/dsh-approval-layers.svg)

### 5.2 账单：约定落在调用方身上

这一层在几处边界上宁可停下，也不替调用方猜；每一处都对着一个具体故障。应答者缺席归一到 `unavailable`，而不是放行；策略那一刀在扩展点之前，`never` 不走 waterfall；审计写不进去就整体失败；审批不能有 pending 形态；委派链上问不了人；取消靠竞速决定；审计与对话之间有一条界。这些选择都压在同一边：问不出来和问出来了但不行，都算不行。

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 结果是四元组不是布尔 | 调用方漏判 `cancelled` 与 `unavailable` | 第一次接 `ctx.approval` |
| 审计对必须成对 | 日志 append 失败，整个请求失败 | 第一次遇到日志写不进去 |
| 回合封闭 | 回合外 ask 直接抛错 | 第一次在异步回调里发起审批 |
| `custom` 不可选 | 界面上的当前值点不动 | 第一次手工改过旋钮 |
| 预设切换两条路径 | 走命令的会话模型看得见，走 Remote 的看不见 | 第一次用 Remote 切预设 |
| 审批不能计时 | 审批一旦 pending，旁观者就能代答 | 第一次想给审批加超时 |
| 子智能体不能问人 | 委派链上的人机交互要根 agent 代劳 | 第一次在子 agent 里卡住 |

四元组的代价落在调用方身上。「除 `allowed-once` 外都是拒绝」这条规则不在类型里，系统也不阻止你写 `outcome !== 'rejected'`。它写在文档里、写在注释里，但挡不住手滑。

审计对让「日志写不进去」变成硬失败。决策必须有一条配对的记录才能返回，所以 `approval/decided` 的 append 失败时整个请求失败，而不是返回一个没人记得的放行。代价是日志盘满了会连带审批不可用。回合封闭和异步回调天然冲突：一个在工具回调里发起的审批，如果那个回调跑在回合之外，就会抛错。这条约束是对的，但它把「什么时候算回合内」从运行期挪到了日志上，排障时得回放日志才知道。

`custom` 的代价是界面上有一个点不动的当前值。用户手工改过一个旋钮，当前值就变成 `custom`，而它不是可选项。界面上要么显示成不可选的只读项，要么悄悄把它映射到某个最接近的预设，后者会撒谎。预设切换的模型可见性也不一致：走命令的会话告诉模型策略变了，走 Remote 的不告诉。同一个用户在不同入口做了同一个动作，模型的行为会不一样。审批不能计时是一条安全约束而不是省事，它意味着审批没有「等不及就自己往下走」的选项：要么有人回答，要么这一轮就停在那儿。子智能体不能问人，委派链上的人机交互是根 agent 的特权；模型在子任务里卡住时，子智能体只能失败或猜，而它的失败会一路冒回根。

### 5.3 换到自己的项目：三条不变量与一张故障注入表

换到自己的项目，先抄三件事。

1. **结果集闭合、失败即拒绝。** 调用方只认放行值，其余全部拒绝；不要把「没有人应答」当成「没有人反对」。
2. **审计成对写入，只进日志不进 transcript。** 审批的结论不需要模型知道过程；提问的答案反过来要进模型上下文，因为它要交给模型接着用。
3. **权限预设等系统真的有两个以上可切换的策略组合再上。** `custom` 只作当前值，不作可选项；切预设只写变化的旋钮。

审批层的边界，靠制造一次缺席或一次迟到来验最直接。

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 回合外审批被拒 | 在 turn 之外调 `ctx.approval.request()` | 抛错，且日志里没有 `approval/asked` |
| 缺应答者即拒绝 | 摘掉所有 `approval/request` 监听器 | 结果是 `unavailable`，调用方按拒绝处理 |
| 应答者抛错不外泄 | 让应答者 throw | 结果是 `unavailable`，工具侧拿到的是拒绝不是异常 |
| 越权应答不被采纳 | 让一个不拥有该 agent 的 UI 应答器回答 | 它拿不到请求，这次审计里没有它的痕迹 |
| 审计对成对 | 让 `approval/decided` 的 append 失败 | 整个请求失败，不返回一条没人记得的放行 |
| `never` 绕不过去 | 在 `never` 会话上注册一个 `prepend` 应答者 | 结果仍是 `rejected` |
| 切预设只写变化的旋钮 | 从 workspace-write 切到 danger-full-access | 日志里有 `permission/preset`，加两条旋钮事件 |
| `custom` 只作当前值 | 手工写一个不匹配的旋钮值 | 当前值显示 `custom`，目录里没有这一项 |
| 迟到回复仍被接受 | 让计时窗口过期之后再回复 | 一条 `user-question-reply` 消息进 inbox，问题从 `continued` 变 `settled` |
| 审批不进模型 transcript | 检查模型可见的消息 | 看不到 `approval/asked` 与 `approval/decided` |
| 提问进模型 transcript | 检查模型可见的消息 | 能看到那条 `user-question-reply` |

最该先做的是「回合外审批被拒」和「缺应答者即拒绝」：它们是这一层最核心的两条不变量，注入成本也最低——一个在 turn 之外调 `request()` 的脚本，一个摘掉监听器的配置改动。「审批不进模型 transcript」这条容易被忽略，但它是「审批是约束而不是工具」的唯一证据。检查方法也简单：把模型可见的那几段消息拉出来，找不到 `approval` 相关的条目，就算通过。最后两行的对照更有意思：同一条回复，在提问这一侧是模型看得见的（`user-question-reply` 是一条用户消息），在审批这一侧是模型看不见的（审计事件只进日志）。这两种安排不是随意的：提问的答案需要模型接着用，审批的结论不需要模型知道过程。

验证顺序按层的边界来：先验单服务的不变量（回合外拒绝、缺应答者拒绝、异常归一、审计成对），再验策略（`never` 绕不过去），最后验预设（只写变化的旋钮、`custom` 只作当前值、迟到回复）。前三类失败是实现 bug，后两类失败往往是装配或策略配错了，排查路径不同。

## 六、结语：把「问不出来」算成不行

审批层最后收敛成一条规则：问不出来，就当不行。标识、结果、审计、回合四样东西各自落在一个具体入口上：品牌 id、闭合的四元组、只进日志的事件对、从日志折叠出来的 turn 开合。这套设计的产物不是一次弹窗，而是一张一次性的、只覆盖被问的那一个动作的授权凭据。

这一层在三个方向里选了最保守的一边：拒绝猜测。拿不到保证时停下来：没有人应答就拒绝，`never` 不进入分发，日志写不进去就整体失败，迟到的应答要么被取消，要么变成一条正常的用户消息。代价是规则落在调用方身上，四元组不是布尔值，类型系统不阻止你写错；审计对让日志故障连带审批不可用；回合封闭和异步回调天然冲突。

如果你的运行时也在做审批，有一个问题值得先回答：你的审批记录里，「谁批的」和「批的是哪一次调用」能不能对上？拿一个 `approval/asked` 和配对的 `approval/decided`，再顺着 `callId` 找到那次工具调用；如果这条链断在任何一段，你手里可能只是一个布尔值，而不是一次可追溯的授权。你的实现里，这条链是完整的吗？

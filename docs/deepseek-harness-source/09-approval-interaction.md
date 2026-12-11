---
title: 权限审批与交互回合
desc: DeepSeek Harness 源码手记第 09 篇：审批的标识、闭合结果与审计对怎么走，权限预设与派生的 custom 是什么关系，提问的答案如何回到会话，以及不可逆操作必须人批靠什么保证。
date: 2026-12-18
section: 源码手记
slug: approval-interaction
---

> **接哪条线**：第 08 篇把执行边界落成了强制，并且立了一条硬规矩：拿不到保证就失败。这一篇管的是另一侧的边界——谁点头。审批在第一辑里出现过三处：循环的 `pre-execute` 裁决、工具管线的第四关、一次请求导览里的「能力缺失即拒绝」。三处说的都是同一件事：缺能力就拒。至于「问人」这个动作本身，第一辑没有展开过。
>
> **读完能回答**：一次审批的标识、结果与审计各由什么承担，为什么「没有人应答」必须和「有人明确拒绝」分开算；审批和权限预设怎么分工，`custom` 这个预设为什么是派生值而不是一个可选项；模型向人提问的答案怎么回到会话里去，迟到的回答算不算答案。
>
> **下一篇**：第 10 篇讲外部能力接入。审批这一层管的是「谁点头」，外部能力那一层管的是「入口是谁」——MCP 服务器、技能、插件代码进来之后，凭什么被当成可信能力，而不是一段模型可以随便调用的代码。

## 一、这一层解决什么问题：人批一次操作，难在哪

审批的难处不在「弹窗」，在**它的产物是什么**。

一次审批的产物应该是一张**一次性的、只覆盖被问的那一个动作的授权凭据**。三个常见做法都做不到这一点。

**做法一：一枚布尔开关。** `autoApprove` 一开，需要审批的操作全部通过。它没有范围，也没有回收点。代价是：批准一次等于永久批准。

**做法二：记住上次的选择。** 「上次允许写这个目录」，于是这一次也允许。代价是授权悄悄变成了策略，而策略只能靠人再点一次才收得窄。

**做法三：只问不问。** 在内存里问一句，拿到一个布尔值，不落盘。代价是出事之后说不清谁批的、批的是哪一次调用。

所以一套可用的审批层至少要回答四件事。

1. **标识**：这次问的是哪一次操作？答案要能回到它身上。
2. **范围**：授权覆盖什么？是这一次，还是这一类？
3. **结果**：结果集是闭合的吗？没有人应答时怎么办？
4. **审计**：谁在什么时候批了什么，能不能事后重建。

这四条正好对应上游 `packages/interaction/` 下几个包的分工。这一篇按这个顺序拆，不按包名拆。

## 二、词汇：五种「人参与」

上游把「人要参与」拆成了好几件事。它们的发起方、答案的去处、能不能迟到都不一样。

| 包 | 服务 | 谁发起 | 答案回哪 | 进模型 transcript |
| --- | --- | --- | --- | --- |
| `user-approval` | `ctx.approval` | 工具管线或插件 | 调用方拿到一个闭合结果 | 否 |
| `user-questions` | `ctx.userQuestions` | 工具或插件 | 工具结果，或一条 steer 进来的用户消息 | 是 |
| `tool-ask-user` | 模型可见工具 | 模型 | 走 `ctx.userQuestions` | 是 |
| `permission-presets` | `ctx.permissionPresets` | 用户 | 两个旋钮各自的 setter | 否 |
| `action-cards` | `ctx.actionCards` | 模型写卡片，人点按钮 | 卡片决策事件 | 是 |

`user-approval` 回答的是「这个操作能不能继续」。调用方拿到 `allowed-once`、`rejected`、`cancelled`、`unavailable` 四个值之一（`packages/interaction/user-approval/src/types.ts:32`）。**除 `allowed-once` 外一律按拒绝处理**，所以这套接口的失败方向是闭的。

`user-questions` 回答的是「我需要一个信息」。它的答案是结构化的：每个问题一个稳定 id，用户选中的标签原样回给模型（`packages/interaction/user-questions/src/types.ts:73`）。中间没有翻译层，所以标签写得含糊，模型收到的也含糊。

`tool-ask-user` 是模型看得见的那一个（`packages/interaction/tool-ask-user/src/index.ts:100`）。模型调用它，剩下的都是 `ctx.userQuestions` 的事。

`permission-presets` 不参与一次一回合，它是**面向界面的组合器**：把沙箱模式和审批策略两个旋钮捆成一个名字，让用户点一下（`packages/interaction/permission-presets/src/index.ts:66`）。

`action-cards` 是另一种形态：模型在回答里写一段 `action-card` 围栏代码块，宿主把它读成卡片，人点按钮，决策落进会话日志（`packages/interaction/action-cards/src/fence.ts:5`）。

:::key
这五样里只有前两样是「一次交互回合」。第三样是前两样的消费者，第四样是旋钮的组合面，第五样是另一种「人操作」的载体。**把它们统统叫「审批」，是大多数实现里错误的起点**——它们的失败语义完全不同：审批的结果是四元组，提问的结果是结构化答案，卡片的结果又是另一套。
:::


这五种「人参与」的成功语义各不相同，[术语表](/categories/deepseek-harness/glossary/)里各给了一条；先把它们分开，后面才谈得上统一。

## 三、它怎么工作：一次审批、一次提问、一次切预设

### 3.1 一次审批的完整生命周期

#### 请求长什么样

`ApprovalRequest`（`packages/interaction/user-approval/src/index.ts:129`）刻意**不带工具参数**。它带的是：替谁问（`agent`）、问哪个工具（`toolName`）、哪一次调用（`callId`，可选）、为什么问（`reason`），以及这次等待的生命周期（`signal`）。

**不带参数是设计，不是省略。** 应答者拿 `callId` 就能把提示挂到已经流式输出给用户的那次工具调用上；如果另带一份参数副本，两份可能漂移，界面上就会出现「问的是 A，执行的是 B」。

`displayReason` 是另一个方向上的例外：它只给界面看，**永远不进审计事件**（`packages/interaction/user-approval/src/types.ts:73`）。审计文本和本地化展示被分开了，因为它们会漂移得不一样快。

#### 标识：每次请求一个全新的 id

`ctx.approval.request()` 每次调用生成一个全新的 `ApprovalRequestId`（`packages/interaction/user-approval/src/index.ts:252`）。这个 id 是**品牌类型**（`packages/interaction/user-approval/src/types.ts:17`），它唯一的职责是把 `approval/asked` 与 `approval/decided` 配成一对。

**它不和工具调用 id、agent id、会话 id 混用。** 品牌类型在这里买到的正是这个：类型层就不可能把审批 id 当成工具调用 id 传下去。代价是多了一层导入，以及读代码时要认出那个品牌函数背后的意图。

#### 结果：四个值，失败即拒绝

`ApprovalOutcome` 是闭合的四元组：`allowed-once`、`rejected`、`cancelled`、`unavailable`（`packages/interaction/user-approval/src/types.ts:32`）。

`allowed-once` 的字面意思就是字面意思：**只授权被问的那一个操作**。这一层没有「永久允许」这一档。需要长期授权的地方走 `permission-presets` 那一层，而不是把审批的结果放宽。

`unavailable` 是这套设计里最要紧的一个值。它的含义是「没有人能回答这个问题」：应答者不存在、不负责这个 agent、抛了异常，或者返回了一个词汇表外的值（`packages/interaction/user-approval/src/index.ts:315`）。**这四种情况一律归一到 `unavailable`，而调用方对 `unavailable` 一律按拒绝处理。**

:::warn
最容易踩的坑是把「没有人应答」当成「没有人反对」。这两个在语义上完全相反：前者是**没人被问到**，后者是**有人说了不行**。把前者当放行，等于把「界面没接上」变成「默认全部批准」。这是 fail-closed 唯一真正吃劲的地方，也是这一层最容易写出 bug 的地方。
:::

四个结果的落定方式各不相同，而且只有一种会往下走：

| 结果 | 谁定的 | 之后发生什么 |
| --- | --- | --- |
| `allowed-once` | 应答者 | 调用方继续这一次操作，没有第二次机会 |
| `rejected` | 应答者，或 `never` 策略 | 调用方拒绝，模型拿到一条失败结果 |
| `cancelled` | 请求的 `signal` | 这次问句作废，迟到的应答按构造被丢弃 |
| `unavailable` | 无人应答或应答者出错 | 调用方按拒绝处理，模型拿到的仍然是拒绝 |

注意 `rejected` 与 `unavailable` 在**模型看到的东西上完全一样**：都是一条失败的工具结果。差别只存在于审计事件里——`approval/decided` 记的是 `rejected` 还是 `unavailable`（`packages/interaction/user-approval/src/types.ts:55`）。

这是有意的：**模型不需要知道「刚才没人能批」和「有人明确拒绝」的区别**，但排障的人需要。

#### 顺序：先记再问

审计是**两条事件**：`approval/asked` 和 `approval/decided`，用同一个 id 配对（`packages/interaction/user-approval/src/types.ts:44`）。

这两条事件**只进日志，不进模型 transcript**。模型看不见「我问过人」这件事，它看到的是调用方派生出来的工具结果。这条分界很重要：如果审批事件进 transcript，模型会学到「我可以触发审批」，于是策略就成了它的可用工具，而不是它的约束。

`request()` 的次序是硬的（`packages/interaction/user-approval/src/index.ts:243`）：

1. 检查这次请求是否在**一个打开的回合里**。不在，直接抛错。
2. 生成 id，追加 `approval/asked`。
3. 问应答者。
4. 追加 `approval/decided`，返回结果。

第 1 步值得单说。审批状态是**从日志折叠出来的**：`turn/start` 把它打开，`turn/end` 把它关上（`packages/interaction/user-approval/src/index.ts:102`）。回合之外的 ask 抛错，理由写得很直白：审计对必须被回合包住，否则重载时它就是一条悬在回合之间的垃圾事件（`packages/interaction/user-approval/src/index.ts:246`）。

:::note
这条约束把审批和第 04 篇的 turn 绑在了一起。**一次审批必然发生在某个回合内部**，因为它的产物要立刻被这个回合里的工具调用消费。回合关着的时候再问，就是问了个没有答案能落地的对象。
:::

第 3 步的实现里有三个细节，每一个都对应一处踩过的坑。

**策略闸门在分发之前。** `never` 策略在服务内部直接判 `rejected`，根本不进 waterfall（`packages/interaction/user-approval/src/index.ts:302`）。理由写在代码注释里：`prepend: true` 注册的监听器会排在任何 gate 监听器前面，一个「用监听器实现的 gate」保证不了 `never` 的确定性，**只有服务自己的请求路径能保证**。代价是策略这一刀绕过了扩展点，任何插件都插不进去。

**异常被缝住。** 应答者抛错不会让工具调用失败，而是让这次审批变成 `unavailable`（`packages/interaction/user-approval/src/index.ts:318`）。缝住的是**问题**，不是调用——调用方看到的仍然是 `unavailable`，然后按拒绝处理。

**取消是一场竞速。** 请求带 `signal` 时，`decide()` 用一个 Promise 包住应答链，`abort` 先到就 resolve 成 `cancelled`；应答后来才回来，那次 resolve 就是空操作（`packages/interaction/user-approval/src/index.ts:321`）。**迟到的应答按构造被丢弃**，不需要额外写一段判断。

![一次审批的生命周期](figs/dsh-approval-lifecycle.svg)

#### 交互台：四个结果各自的落定方式

下面的交互台把四个结果排开——**点一个结果，左边换成它是怎么落定的**。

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

### 3.2 问题回路：模型向人提问

审批问的是「能不能」，提问问的是「是什么」。两者的回路不一样。

#### 提问的形状

`ctx.userQuestions.ask()` 收一个请求，里面是若干个问题，每个问题有稳定 id、题干、可选的选项、可选的补充说明（`packages/interaction/user-questions/src/types.ts:55`）。**id 由调用方给，且在这一批里必须唯一**——唯一性在工具层校验（`packages/interaction/tool-ask-user/src/timed.ts:19`），语义上的唯一性得靠调用方自己保证。

选项标签有个双重身份：给人看，也给模型看。用户选了什么，`selected` 里就回什么（`packages/interaction/user-questions/src/types.ts:73`）。中间没有翻译层。

`intent` 是呈现意图（`packages/interaction/user-questions/src/types.ts:24`）：`plan-review` 表示这是「批一份计划」，`approval` 表示这是「批一个权限」。意图**只改呈现，不改协议**——一个不认识这个标签的界面照样渲染成普通选项列表，回来的答案格式完全一样。

但 `approval` 意图的校验很硬（`packages/interaction/user-questions/src/index.ts:346`）：只能一个问题、不能多选、不能带 `wait`，选项必须与 approve、reject、always 三个动作标签一一对应且互不相同。

:::warn
这些校验是为了堵一条具体的路：**审批不能做成带超时的提问**。一旦审批有了 pending 形态，一个只被授予「会话读权限」的旁观者就能替它回答。代码把这个风险写进了注释（`packages/interaction/user-questions/src/index.ts:174`），并用「审批问题禁止带 `wait`」这条硬规则堵上。
:::

#### 谁可以问

`ask()` 带 agent 时，先检查这个 agent 是不是注册表里**那个确切的存活实例**（`packages/interaction/user-questions/src/index.ts:137`）。不是就抛 `CALLER_NOT_LIVE`。

再检查它的会话是不是子智能体来源。是就抛 `DELEGATED_CALLER`：调用 agent 属于另一个存活 agent 时，人机交互不可用，未解决的问题或决定要写进子智能体的最终结果（`packages/interaction/user-questions/src/index.ts:144`）。

**子智能体不能问人。** 代价是委派链上的人机交互必须由根 agent 代劳——模型如果在一个子任务里卡住，子智能体给不出任何东西，只能失败或猜。

#### 计时窗口与 pending

工具层有两种问法。默认是 `legacy`：阻塞式，不带 `wait`，用户不回答就一直等（`packages/interaction/tool-ask-user/src/index.ts:24`）。另一种是 `timed`：多一个 `timeout` 参数，前台等一个有限窗口。

计时版的结果二选一（`packages/interaction/tool-ask-user/src/timed.ts:157` 声明这两种形状，`packages/interaction/tool-ask-user/src/timed.ts:203` 决定走哪一条）：窗口内答了，返回整批答案；没答，返回 `{ pending: true, callId }`。

**`pending` 不是「用户没回答」，也不是「用户拒绝了」。** 它的含义是「这个问题仍然可回答，你先去干别的」。工具的描述里为此专门写了一句（`packages/interaction/tool-ask-user/src/timed.ts:28`）：一个 `selected` 为空又没有 `custom` 的答案是**跳过**，而 pending 是**还没到**。两者必须能被模型区分开，因为把 pending 当跳过，会让模型以为「用户不想回答这个问题」，然后自作主张地往下走。

计时器在宿主这一侧，而**倒计时的责任在客户端**：Host 只在没有客户端接手时跑定时器，客户端接手后由它自己算剩余时间（`packages/interaction/user-questions/src/timed-wait.ts:33`）。理由是倒计时要跟界面焦点走，而焦点状态是客户端独有的。代价是客户端全跑掉时，等待要等到没有接手方才超时。

#### 迟到的回复算什么

窗口关掉之后，用户仍然可以回答。回复走 `ctx.userQuestions.answer()`（`packages/interaction/user-questions/src/index.ts:188`）。

这条路有几个特点。

**授权来自投影，不来自应答者。** `answer()` 只接受投影里状态为 `continued` 的那次调用（`packages/interaction/user-questions/src/index.ts:193`）。**只有 timed 的提问会进这个投影**——判据是请求头里记录的工具 schema 有没有 `timeout` 参数（`packages/interaction/user-questions/src/projection.ts:127`）。legacy 的阻塞提问永远不在里面，所以它的答案只能当场给。

**回复被 steer 成一条用户消息**（`packages/interaction/user-questions/src/index.ts:212`），消息的 source 标着 `user-question-reply` 和对应的 `callId`。这条消息进会话、进模型上下文，正文是一个 JSON 批次。**模型最终看到的是这条消息，不是一个「审批结果」。**

**在消息被收下之前，问题仍然可答。** 回复进的是 agent 的 inbox，而 inbox 里的消息在准入前可以作废（`packages/interaction/user-questions/src/index.ts:109`）。作废之后投影不认为这个问题被回答过。

**重复提交会被顶回去。** 同一个问题已有回复在排队时，再提交一次抛 `REPLY_QUEUED`（`packages/interaction/user-questions/src/index.ts:198`）。答案批次漏题或重题抛 `BAD_ANSWER`（`packages/interaction/user-questions/src/index.ts:205`）。

:::key
迟到回复的处理回答了一个问题：**「答案迟到」不是「没有答案」**。它被记成一条正常的用户消息，模型下一轮读到的历史里就有它——只不过它的前面还留着一个 `pending` 的工具结果。这两件事并存，才是真相。
:::

![提问回路与迟到回复](figs/dsh-approval-question.svg)

### 3.3 权限预设：两个旋钮的组合面

审批策略本身只是一个旋钮：`ask` 还是 `never`。真正决定「人批什么」的，是它和沙箱模式一起看。

#### 预设表

一个预设是一组捆绑：`sandbox` 模式加 `approval` 策略，外加可选的展示信息（`packages/interaction/permission-presets/src/index.ts:66`）。默认表自带两条：`workspace-write`（workspace-write + ask）和 `danger-full-access`（danger-full-access + never）（`packages/interaction/permission-presets/src/index.ts:200`）。

`custom` 和 `auto` 是保留名，不能配（`packages/interaction/permission-presets/src/index.ts:233`）。前者是派生状态，后者是 Auto review 那条集成的专属身份。

装配期还有一条硬检查：**挂着的 bash 执行器必须能施加隔离**，也就是得有 `sandboxMode` 这个能力事实，否则这个插件直接拒绝装配（`packages/interaction/permission-presets/src/index.ts:239`）。理由是预设捆绑的是一个沙箱模式，没有沙箱模式时这个捆绑写不进去。

#### `custom` 是怎么来的

`current(session)` 不读配置，它**读会话日志折叠出来的旋钮状态**，再拿这些值去匹配预设表（`packages/interaction/permission-presets/src/index.ts:441`）：

1. 上一次记录的预设如果仍然匹配当前两个旋钮，就还是它。
2. 否则按配置表的声明顺序，第一个匹配的赢。
3. 都不匹配，返回 `custom`。

`custom` 因此**不是一个可选项，是一个派生值**。它不会被写进事件，不会出现在目录里，只能作为「当前值」显示（`packages/interaction/permission-presets/src/index.ts:477`）。

`auto` 有一条额外的匹配规则：已经记成 auto 的会话，即使审批策略被别的路径改成了 `never`，仍然匹配 auto（`packages/interaction/permission-presets/src/index.ts:448`）。因为 auto 这个身份本身携带意图：**这个会话的评审否决是终局的**，不能让子会话把它降级成普通的 `never`。

:::note
这条规则解释了 `permission/preset` 事件存在的理由。两个预设可能共享同一组旋钮；只记旋钮，回放时无法区分用户选的是哪一个；只记预设，旋钮的持有者又读不到自己关心的东西。两个都记，是让每个消费者各取所需。
:::

#### 切预设时写了什么

`apply()` 的写入顺序是固定的（`packages/interaction/permission-presets/src/index.ts:496`）：

1. 解析预设。未知名字直接抛。
2. 如果是 auto，先跑它的同步准入检查。
3. **如果目标预设不是当前预设，追加一条 `permission/preset` 事件**。
4. **逐个旋钮写**：沙箱变了就调 `setSandboxMode`，审批变了就调 `setApprovalPolicy`。**没变的旋钮不写。**

所以一次切换最多产生三条事件，顺序固定：先「选了哪个预设」，再「哪个旋钮变了」。

`permission/preset` 是**只记日志的用户意图**，不进模型 transcript（`packages/interaction/permission-presets/src/index.ts:61`）。模型看到的是旋钮事件各自的后果。

#### 写入路径有三条，模型可见性不一样

- `/permission` 命令（`packages/interaction/permission-presets/src/index.ts:278`），走 `setPolicy`，会额外给模型发一条切换通知。
- `permissionPresets.set` 这个 Remote（`packages/interaction/permission-presets/src/index.ts:348`），走 `setApprovalPolicy`，直接写旋钮。
- 装配时的初始化（`packages/interaction/permission-presets/src/index.ts:522`）。

前两条的区别不只是写法。命令那条会调 `ctx.approval.setPolicy()`，它**给模型发一条用户消息**，告诉它策略变了（`packages/interaction/user-approval/src/index.ts:216`）。Remote 那条不会，因为 Remote 的参数里带不了 Agent。

**代价是：同一个语义的动作，走两条路对模型的影响不一样。** 走命令的会话，模型下一轮会看到「用户把审批策略从 X 改成 Y」；走 Remote 的不会。模型不知道有人改过策略，它只能从策略自己的行为里猜。

命令本身有中英文两个拼法，`permission` 和「权限」（`packages/interaction/commands/src/builtin.ts:18`），并且命令的执行也会落一对 `command/run` 与 `command/done` 事件（`packages/interaction/commands/src/types.ts:105`）。

![权限预设与两个旋钮](figs/dsh-approval-policy.svg)

### 3.4 这一层和工具管线的六个关口怎么分工

第 05 篇讲过工具管线的六个关口。这一篇不重复那六个关口，只说**边界在哪**。

| 问题 | 谁回答 | 出处 |
| --- | --- | --- |
| 这次调用要不要走审批 | 工具管线的 `prepare` | 第 05 篇的第四关 |
| 这次调用能不能继续 | `ctx.approval` | 本篇第三章 |
| 谁来回答 | `approval/request` 应答者链 | 本篇第八章 |
| 这次调用怎么执行 | 工具管线的 `dispatch` | 第 05 篇 |
| 结果长什么样 | 工具管线的 `complete` | 第 05 篇 |

边界可以压成一句：**工具管线管「执行」，这一层管「授权」。**

具体说四处。

- 工具管线的关口关心的是**调用本身**：参数是不是合法 JSON、并发安不安全、要不要超时重试。这一层的关口关心的是**人的决定**：谁问的、问了什么、答了什么、能不能重放。
- 工具管线里那句「审批服务缺失就拒绝」，是**工具管线自己的默认值**。这一层保证的是另一件事：**服务在的时候，它给出的每个结果都闭合、都能落成一对审计事件。**
- 「`ctx.approval` 在守卫之前解决要不要问人」——这一层不参与顺序编排。它只保证被问到时的结果可靠，不保证被问到。
- **谁有资格回答，是按 agent 归属判的**，不是按谁先注册监听器。`ApprovalRequest.agent` 上的注释写得很直白：UI 应答者只回答它拥有的 agent（`packages/interaction/user-approval/src/index.ts:137`）。所以「这次审批归谁」和「这次调用挂在谁的会话上」是同一个答案。

**这一层不增加任何新的拒绝能力，它增加的是「问出来的东西可信」。** 代价是多一层包：调用方拿到的不是布尔值，而是一个四元组，调用方必须自己记得「除 `allowed-once` 外都是拒绝」。

:::tip
自己接这套接口时，把这条规则写进你的调用方：**`outcome === 'allowed-once'` 才继续，其余全部拒绝**。不要写成 `outcome !== 'rejected'` 就继续——`cancelled` 和 `unavailable` 会被你放过。
:::


## 四、哪些地方故意不降级：问不出来就是不行

把「没人应答」当成「没人反对」，是这一层最容易出的错。一个说的是没人被问到，另一个说的是有人明确说了不行，两者的后果完全相反。下面几处选择都压在同一边。

**应答者缺席归一到 `unavailable`，而不是放行。** 应答者不存在、不负责这个 agent、抛了异常，或者返回了词汇表外的值，四种情况一律收敛到同一个结果（`packages/interaction/user-approval/src/index.ts:315`）。拿到这个结果的调用方只能当拒绝处理。这条规则让「界面没接上」不会被读成「默认全部批准」。

**策略的那一刀在扩展点之前。** `never` 走到服务内部就判 `rejected`，不会进 waterfall（`packages/interaction/user-approval/src/index.ts:302`）。靠监听器实现的 gate 保证不了这个确定性——`prepend: true` 注册的监听器会排在 gate 前面。代价是这一刀绕过了扩展点，插件插不进去。

**审计写不进去就整体失败。** `approval/asked` 与 `approval/decided` 是一对，同一个 id 配对（`packages/interaction/user-approval/src/types.ts:44`）。结果要回去之前，得先有一条配对的记录落下来。落不下来，整个请求就作废，不会返回一个没人记得的放行。

**审批不能有 pending 的形态。** `approval` 意图的问题禁止带 `wait`，代码把这个风险写进了注释（`packages/interaction/user-questions/src/index.ts:174`）。有了 pending，就等于给了一个只拿到会话读权限的旁观者代答的机会。

**委派链上问不了人。** 调用方是子智能体来源就抛 `DELEGATED_CALLER`（`packages/interaction/user-questions/src/index.ts:144`），这条链上的人机交互只能由根 agent 代劳。

**取消靠竞速决定。** `abort` 先到，这次问句就 resolve 成 `cancelled`；应答后来才回来，那次 resolve 就是空操作（`packages/interaction/user-approval/src/index.ts:321`），迟到的应答按构造被丢弃。

**审计与对话之间有一条界。** 模型那边读到的是调用方派生出来的工具结果，审批这两条事件本身不出现（`packages/interaction/user-approval/src/types.ts:44`）。这条界挡的是另一件事：模型一旦能读到「我问过人」，就会把它当成一个可以主动触发的动作，策略于是从约束变成它手上的一张牌。

最后一条相反的方向也要记住：**提问的答案要进模型上下文**。它被 steer 成一条用户消息（`packages/interaction/user-questions/src/index.ts:212`）。理由：提问的答案要交给模型接着使，审批的结论不必让模型知道过程。

## 五、代价：审批层的账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 结果是四元组不是布尔 | 调用方漏判 `cancelled` 与 `unavailable` | 第一次接 `ctx.approval` |
| 审计对必须成对 | 日志 append 失败，整个请求失败 | 第一次遇到日志写不进去 |
| 回合封闭 | 回合外 ask 直接抛错 | 第一次在异步回调里发起审批 |
| `custom` 不可选 | 界面上的当前值点不动 | 第一次手工改过旋钮 |
| 预设切换两条路径 | 走命令的会话模型看得见，走 Remote 的看不见 | 第一次用 Remote 切预设 |
| 审批不能计时 | 审批一旦 pending，旁观者就能代答 | 第一次想给审批加超时 |
| 子智能体不能问人 | 委派链上的人机交互要根 agent 代劳 | 第一次在子 agent 里卡住 |

**四元组的代价落在调用方身上。** 「除 `allowed-once` 外都是拒绝」这条规则不在类型里，系统也不阻止你写 `outcome !== 'rejected'`。它写在文档里、写在注释里，但挡不住手滑。

**审计对让「日志写不进去」变成硬失败。** 决策必须有一条配对的记录才能返回，所以 `approval/decided` 的 append 失败时整个请求失败，而不是返回一个没人记得的放行。代价是日志盘满了会连带审批不可用。

**回合封闭和异步回调天然冲突。** 一个在工具回调里发起的审批，如果那个回调跑在回合之外，就会抛错。这条约束是对的，但它把「什么时候算回合内」这件事从运行期挪到了日志上——排障时得回放日志才知道。

**`custom` 的代价是界面上有一个点不动的当前值。** 用户手工改过一个旋钮，当前值就变成 `custom`，而它不是可选项。界面上要么显示成不可选的只读项，要么悄悄把它映射到某个最接近的预设——后者会撒谎。

**预设切换的模型可见性不一致。** 走命令的会话告诉模型策略变了，走 Remote 的不告诉。同一个用户在不同入口做了同一个动作，模型的行为会不一样。

**审批不能计时，是一条安全约束而不是省事。** 它意味着审批没有「等不及就自己往下走」的选项：要么有人回答，要么这一轮就停在那儿。

**子智能体不能问人。** 委派链上，人机交互是根 agent 的特权。模型在一个子任务里卡住时，子智能体给不出任何东西，只能失败或猜——而它的失败会一路冒回根。

## 六、怎么验证：审批层的性质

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

这几行里最值得先做的是「回合外审批被拒」和「缺应答者即拒绝」：它们是这一层最核心的两条不变量，而且**注入成本极低**——一个在 turn 之外调 `request()` 的脚本，一个摘掉监听器的配置改动。

「审批不进模型 transcript」这条容易被忽略，但它是「审批是约束而不是工具」这条设计的唯一证据。检查方法也简单：把模型可见的那几段消息拉出来，找不到 `approval` 相关的条目，就算通过。

最后两行的对照更有意思。同一条回复，在提问这一侧是**模型看得见的**（`user-question-reply` 是一条用户消息），在审批这一侧是**模型看不见的**（审计事件只进日志）。这两种安排不是随意的：**提问的答案需要模型接着用，审批的结论不需要模型知道过程。**

## 七、还能接什么：谁可以当应答者

### 7.1 应答者的来源与另一种形态

#### 应答者的来源

审批的应答者是 `approval/request` waterfall 上的监听器（`packages/interaction/user-approval/src/types.ts:87`）。任何人都可以挂一个。

上游文档点名的有两类：**UI 通道**，人在界面上点；**ACP 桥接层**，机器替它拥有的 agent 做一次性决定。除此之外没有别的登记处——waterfall 上挂什么，完全由装配决定。

这个扩展点有一个后果：**同一个会话里，问句和答者可以完全不在一个进程里。** waterfall 是进程内事件，答者必须能通过某种传输把问题送到人面前。代价是问题必须是**只读的、结构化的、可序列化的**——`ApprovalRequestEvent` 里连 `AbortSignal` 都是可选的（`packages/interaction/user-approval/src/types.ts:63`）。

#### 挂上去的应答者没有豁免权

`never` 策略在服务内部生效，早于任何分发。所以**加一个应答者不能把 `never` 变成 `ask`**。这是有意的：一个「永不询问」的会话，如果某个插件挂了个应答者就变成了「会去问」，那这个策略就只靠约定维持。

代价是**应急通道不存在**。CI 里跑了 `never`，想临时问一句，只能切策略，而切策略本身要走命令或 Remote。

#### 另一种形态：动作卡

`action-cards` 提供的是另一条「人操作」的通道：模型在回答里写一段围栏代码块，宿主把它解析成卡片，人点按钮。

围栏的语言是 `action-card`（`packages/interaction/action-cards/src/fence.ts:5`），解析规则与 Markdown 代码块一致，容错很实在：模型写坏 JSON 就不产生卡片，而不是让会话失败（`packages/interaction/action-cards/src/projection.ts:69`）。

卡片动作的结果有四档（`packages/interaction/action-cards/src/types.ts:52`）：`accepted`、`settled`、`refused`、`unconfirmed`。最后一档有意思——**动作的结果丢给了一个正在卸载的持有者**，会话重开时由它自己补记。

卡片也走 fail-closed：只读沙箱下要求写入的动作直接被拒（`packages/interaction/action-cards/src/index.ts:349`）。同一张卡上的并发动作共用一个操作（`packages/interaction/action-cards/src/index.ts:300`），不会各写一份决策。

![这一层与工具管线的分工](figs/dsh-approval-layers.svg)


## 自检清单

- [ ] 你的审批结果是一个闭合的枚举吗？除了「放行」，其余全部落到拒绝上了吗？
- [ ] 你有没有把「没有人应答」当成「没有人反对」？
- [ ] 一次审批有唯一的标识吗？出事后能定位到是哪一次调用、哪一次决策吗？
- [ ] 审批事件进模型 transcript 了吗？如果进了，模型是不是学会了怎么触发审批？
- [ ] 审批必须在某个明确的边界内发生吗？这个边界是运行期判定的，还是从日志折叠出来的？
- [ ] 审计事件成对写入吗？写不进去的时候，系统是失败还是放行？
- [ ] 你的权限预设和 `custom` 是什么关系？`custom` 能不能被当成一个可选项？
- [ ] 切换预设时，你写了几条事件？顺序固定吗？没变的旋钮会不会也被写一遍？
- [ ] 同一个人机交互，如果答案迟到，它算答案还是不算？
- [ ] 你的提问回路和审批回路，失败语义是不是同一个？迟到和拒绝，模型分得清吗？
- [ ] 有人能不能在你没打算让他回答的时候，替你回答？

## 小结

这一篇把「审批」拆成了四层：**标识、结果、审计、回合**。四层各有一个落点——品牌 id、闭合的四元组、只进日志的事件对、从日志折叠出来的 turn 开合。

最值得学的地方是**结果集闭合、失败即拒绝**这一条取向，以及它带来的配套决定：策略闸门放在分发之前，异常被缝住，迟到应答按构造丢弃，审计写不进去就整体失败。这些决定的共同点是**把「问不出来」和「问出来了但不行」都算成不行**。

最贵的地方也很清楚：**规则落在调用方身上**。四元组不是布尔值，类型系统不阻止你写错；审计对让日志故障连带审批不可用；回合封闭和异步回调天然冲突；`custom` 是派生值，界面上点不动；预设切换的两条路径对模型的影响不一致。这一层的复杂度不在算法，在**约定**。

如果要动手，先抄两件事：**结果集闭合、失败即拒绝**的判定规则，以及**审计事件成对写入、只进日志不进 transcript**的分界。这两条与插件化无关，独立可用，而且直接消灭一整类「说不清当时谁批了什么」和「没人应答却放行了」的故障。至于权限预设那一层，它要等你的系统真的有了两个以上可切换的策略组合再上。

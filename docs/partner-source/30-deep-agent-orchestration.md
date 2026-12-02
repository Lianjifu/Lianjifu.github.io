# 模块 17 · 深度智能体编排

> 本章拆解深度智能体编排：平台怎样把「对话加文本解析工具」升级成能自主把活干完的伙伴编排，以及挂起、续跑、子伙伴派生与轨迹评估各自解决了什么。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 不新增页面的编排层；它不做什么 | 2 节 |
| 2 | 核心概念与数据模型 | 能力契约、派生策略、轨迹三种结构 | 3 节 |
| 3 | 关键调用链 | 结构化工具调用、上下文工程、挂起与续跑 | 4 节 |
| 4 | 界面与操作路径 | 协作页与伙伴详情页的增量 | 2 节 |
| 5 | 接口与落库 | 接口清单与落库集合总表 | 2 节 |
| 6 | 关键机制详解 | 契约校验、升级交接、派生边界、轨迹评分 | 4 节 |
| 7 | 护栏与异常处理 | 治理层未削弱与已知边界 | 2 节 |
| 8 | 量化指标 | 上下文阈值、并发与评分口径 | 2 节 |
| 9 | 与其它模块的关系 | 编排层与五中心、治理层 | 2 节 |
| 10 | 不做的事与已知限制 | 越界清单、已知限制与阅读导航 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart LR
    A["1 定位与边界"] --> B["2 概念与数据模型"]
    B --> C["3 关键调用链"]
    C --> D["4 界面与操作路径"]
    D --> E["5 接口与落库"]
    E --> F["6 关键机制详解"]
    F --> G["7 护栏与异常处理"]
    G --> H["8 量化指标"]
    H --> I["9 与其它模块的关系"]
    I --> J["10 不做的事与已知限制"]

    style A fill:#f7efe6
    style F fill:#f7efe6
    style J fill:#f7efe6
```

### 0.2 文档结构图

```mermaid
flowchart TB
    subgraph FE["前端增量"]
        F1["copilot-stream streamResumeTurn 与 consumeSSE"]
        F2["useChat awaitingApproval 与 resumeAwaitingTurn"]
        F3["ApprovalCard 继续执行按钮"]
        F4["PartnersDetail 能力契约与运行轨迹面板"]
    end
    subgraph BE["后端"]
        B1["copilot_contracts 能力契约"]
        B2["modelprov chat 协议归一"]
        B3["copilot_compact 与 copilot_offload 上下文工程"]
        B4["copilot_escalate 与 copilot_delegate"]
        B5["copilot_resume 续跑"]
        B6["trajectory 轨迹与断言器"]
    end
    subgraph GOV["治理层（未削弱）"]
        G1["能力模式四档"]
        G2["SoD 与双签"]
        G3["动态零信任"]
        G4["沙箱白名单与审计"]
    end

    FE --> BE
    BE --> GOV
```

### 0.3 阅读路径建议

只想知道「伙伴怎么自己把活干完」，读第 3 章与第 6.1 节；关心「人工审批之后怎么接着跑」，读第 3.4 节与第 6.3 节；关心「上岗评测怎么不再靠拍脑袋打分」，读第 6.4 节与第 8 章。

## 1. 模块定位与边界

### 1.1 一个不新增页面的模块

深度智能体编排（对应项目的 M16）是本系列里唯一一个**不新增页面**的模块。它的能力挂在两处既有界面上：

- **专家协作的会话流**（`/copilot`）：结构化工具调用、上下文工程、挂起与续跑都在对话里发生。
- **数字伙伴的档案与运行视图**（`/partners`）：新增「能力契约」与「运行轨迹」两个面板。

这个安排说明它不是「一个功能」，而是**对已有能力的一次升级**。

### 1.2 它解决的是什么问题

升级前，专家协作的循环是「模型输出文本 → 平台用正则从正文里抠出工具调用 → 执行 → 把结果塞回去」。这条路径有三个硬伤：

| 硬伤 | 后果 |
|---|---|
| 靠正则解析正文 | 参数写错、格式微调都可能解析不出来 |
| 上下文只会硬截断 | 长会话丢掉早期信息，且丢得无声无息 |
| 命中人工授权后没人续跑 | 审批通过了，伙伴仍然停在原地 |

M16 做的三件事正好对应这三处：结构化工具调用、上下文工程、挂起续跑。此外还补上了能力契约、子伙伴派生、自动升级交接与轨迹评估。

## 2. 核心概念与数据模型

### 2.1 能力契约

伙伴装的不再只是「一个名字」，而是一份**可校验的调用契约**：

```text
CapabilityContract
  Name         能力名，与 registeredTool.Name 一致
  Kind         builtin | tool | skill | workflow | platform
  Description  说明
  InputSchema  JSON Schema 子集（type / properties / required）
  Mode         execute | recommend | approval_required | prohibited
  Artifacts    产物类型，如 docx / pptx / svg
  Approval     是否需要审批
```

契约表 `capabilityContracts` 覆盖内置检索、受控 shell、渲染、Web / 浏览器、MCP 与平台工具；技能与工作流用通用契约 `genericContract`，动作原语固定为 `open | write | run | artifacts`。

**`Mode` 是契约里最关键的一维**：它把「这个能力能不能自己动手」变成了一份数据，而不是散落在各个工具实现里的 if 判断。

### 2.2 派生策略

```text
DelegationPolicy
  Enabled              默认关闭
  MaxDepth             嵌套深度上限 1
  MaxConcurrent        并发上限
  InheritCapabilities  传给子伙伴的能力白名单
  AllowedTargets       允许派生到的目标伙伴 ID 白名单
```

策略随伙伴配置版本走，装在伙伴档案的 `delegationPolicy` 字段里。**默认关闭**这一点很重要：派生是高级能力，不是默认行为。

### 2.3 轨迹

```text
Trajectory
  ConversationID, CorrelationID, DigitalPartnerID, ModelID
  Steps        每步：{Seq, Tool, Args, Status, DurationMs, Permission}
  FinalText    最终回答
  Tokens       消耗
  TerminatedBy final | max_steps | budget | cancelled | awaiting
```

轨迹的原料**全部来自既有落库记录**——助手消息上的 `toolCalls` 加上回合状态。装配入口是 `BuildTrajectoryFromMessages`，**不新增任何采集通道**。这是这个设计最聪明的地方：轨迹不是新埋点，而是已有数据的重新投影。

## 3. 关键调用链

### 3.1 结构化工具调用

协议归一在 `internal/modelprov/chat.go`：

| 类型 | 位置 | 作用 |
|---|---|---|
| `ToolSchema` | `:20` | 下发给模型的工具契约 |
| `ToolCall` | `:30` | 模型发起的一次调用（ID / Name / Arguments） |
| `ToolResult` | `:37` | 工具执行结果回灌 |
| `ChatChunk.ToolCalls` | `:44` | 流式过程中还原出的工具调用 |

`buildChatBody`（`:301`）按协议拼装：anthropic 用 `tools:[{name,description,input_schema}]`，assistant 侧用 `tool_use` 内容块、user 侧用 `tool_result` 内容块；OpenAI 兼容与 ollama 用 `tools:[{type:"function",function:{…}}]`，工具结果拆成 `role:"tool"` 的独立消息。

流解析对应两个函数：`parseOpenAIStream`（`:542`）聚合 `delta.tool_calls[]` 片段，`parseAnthropicStream`（`:605`）聚合 `content_block_start` / `input_json_delta` / `content_block_stop`。

```mermaid
sequenceDiagram
    participant S as 契约表 capabilityContracts
    participant R as registryToSchemas
    participant L as 模型服务 StreamLLM
    participant T as executeToolCalls
    participant G as 授权闸 DispatchAuthorizedToolFn
    participant C as 会话消息

    S->>R: 契约转工具 schema
    R->>L: LLMCallOptions.Tools
    L-->>T: 结构化 ToolCall 列表
    T->>G: 每个工具单独过闸
    G-->>T: allow 或拒绝
    T->>C: toolCallsToResults 回灌
```

`executeToolCalls`（`copilot_react_tools.go:116`）在一轮内并行执行多个工具，**并发上限 4**。并行只影响吞吐：每个工具仍然走同一套授权闸，边界策略一点没放松。

**provider 不支持时的降级**：`StreamChat`（`:132`）在服务端以 4xx 拒绝 `tools` 字段时，自动去掉 `tools` 重发一次（`errorsMentionTools` 判定）。此时不会有结构化调用，ReAct 继续走原有的文本解析路径——**两条路并存，不做硬切换**。

### 3.2 上下文工程

| 子项 | 阈值 / 口径 | 实现 |
|---|---|---|
| 会话压缩 | 历史 > 48 条时，把早期部分压成摘要，保留最近 24 条原文 | `CompactConversationHistory`（`copilot_compact.go:38`） |
| 摘要生成 | 优先模型总结（≤ 300 字），失败退回确定性摘要 | `summarizeHistory`（`:75`）· `fallbackHistoryDigest`（`:118`） |
| 上下文卸载 | 工具输出 > 4000 字时落 `agent_artifacts`，上下文只留引用 | `offloadToolOutput`（`copilot_offload.go:45`） |
| 产物取回 | `artifact.read{id}` 工具按 id 取回全文 | `agent_artifacts.go:35` |
| 提示缓存 | system 前缀标 `cache_control: ephemeral` | `chat.go:301` |
| 待办回注 | 未完成待办注入下一轮 system prompt | `pendingTodosPrompt`（`copilot_tools.go:444`） |
| 待办状态机 | `pending → in_progress → done`，按 id 迁移 | `runtimeTodoWrite`（`pilotdeck_tools.go`） |

**压缩不删除任何原始消息**：摘要只是给模型看的更紧凑视图，原始记录仍在会话里落库，可审计、可回放。压缩信息写进回合快照的 `compaction` 字段。

### 3.3 自动升级（交接）

运行期由 `maybeEscalate`（`copilot_escalate.go:83`）判定，四种触发：

| 触发 | 判定点 |
|---|---|
| `prohibited_action` | 工具被边界策略拒绝（`Permission == "prohibited"`） |
| `tool_failure` | 同一工具连续失败 ≥ 2 次（`escalateFailureThreshold`） |
| `user_request` | 用户显式要求转人工 |
| `boundary_exceeded` | 请求超出岗位职责边界 |

**未配置 handoff 的伙伴永不自动升级**——默认关闭，避免打断正常工作。

### 3.4 挂起与续跑

工具命中 `approval_required` 时：

1. 平台把调用挂进审批队列（`queueToolAuthorization`），待审单 ID 随 `toolExecResult.ActionID` 返回。
2. ReAct 循环检测到 `pending_authorization`，**本回合以 `awaiting` 结束**，SSE 发出 `awaiting` 事件。
3. 最终文本明确「已进入人工审核队列，等待授权通过后将继续执行」——**不宣称已执行**。

续跑端点是 `POST /api/copilot/conversations/{cid}/turns/{corr}/resume`：

```text
pendingActionsForCorrelationLocked（copilot_resume.go:124）收集已决策动作
  → ResumeTurn（copilot_resume.go:74）→ runCopilotTool 执行被批准的工具
  → 驳回时把理由作为观察喂回模型
  → runReactTurn 带着审批结果的观察继续
  → persistResumedTurn（copilot_resume.go:171）落回会话
```

SSE 事件序列是 `stage(resume)` → `tool` → `delta` →（如再次触发审批）`awaiting` → `done`。新事件类型挂接在原协议上，旧客户端的兼容处理见模块 03 的 SSE 事件一节。

## 4. 界面与操作路径

### 4.1 协作页的增量

| 文件 | 改动 |
|---|---|
| `copilot-stream.ts` | 新增 `streamResumeTurn` 与抽出的 `consumeSSE` |
| `useChat.ts` | 处理 `awaiting` 事件 → 助手消息挂 `awaitingApproval`；新增 `resumeAwaitingTurn` |
| `types.ts` | `ChatMessageEx.awaitingApproval` |
| `CopilotPage.ApprovalCard.tsx` | 挂起态提示条；授权通过后按钮文案改为「继续执行」 |
| `CopilotPage.Messages.tsx` | 把 `onExecuteAuthorized` 接到 `resumeAwaitingTurn` |

这里有一个值得记下的历史事实：**此前 `ApprovalCard` 的「开始执行」按钮从未被传入处理函数**（`onExecuteAuthorized` 一直是 undefined），审批通过后无人续跑。M16 把这条链路真正接通。

### 4.2 伙伴详情页的两个新面板

`PartnersDetail.Panels.tsx` 新增「能力契约」面板（能力详情页）与「运行轨迹」面板（运行观测页）。前端的类型包也同步扩了三个类型：`DigitalPartnerCapabilityContract` / `DigitalPartnerTrajectory` / `DigitalPartnerDelegationPolicy`。

界面上有五条行为契约：

| 场景 | 用户看到什么 |
|---|---|
| 工具命中人工授权 | 授权卡提示「本回合已挂起……授权通过后可续跑同一个回合」；模型**不会**宣称已执行 |
| 审批人驳回 | 授权卡显示「已拒绝」；驳回理由会在续跑时作为观察喂回模型 |
| 审批通过 | 授权卡出现「继续执行」→ resume → 后端真实执行被批准的工具 → 结果作为一条新助手消息追加 |
| 尚未决策就点续跑 | 后端返回 404「该回合没有待续跑的审批动作」，前端原样提示 |
| 伙伴没有真实回合 | 「运行观测」显示「暂无运行轨迹」，**不给任何编造分数** |

## 5. 接口与落库

### 5.1 接口清单

| 接口 | 作用 |
|---|---|
| `POST /api/copilot/conversations/{cid}/turns/{corr}/resume` | 审批决策后续跑同一回合 |
| `POST /api/copilot/conversations/{cid}/turns/{corr}/replay` | 回放回合 |
| `GET /api/copilot/conversations/{cid}/turns/{corr}/status` | 回合状态 |
| `POST /api/copilot/conversations/{cid}/cancel` | 取消 |
| `POST /api/copilot/conversations/{cid}/messages/{mid}/feedback` | 反馈 |
| `GET /api/copilot/conversations/{cid}/messages/{mid}/variants` | 分支变体 |

续跑是本模块唯一新增的关键接口。

### 5.2 落库集合

| store 集合 | collection | PG 表 | 用途 |
|---|---|---|---|
| `AgentArtifacts` | `agent_artifacts` | `platform.kv_documents` | 卸载的大结果正文 |
| `Employees` | `employees` | `platform.kv_documents` | 伙伴档案新增 `delegationPolicy` 与 `capabilityContracts` 投影 |
| `Actions` | `actions` | `platform.kv_documents` | 待审授权单（`authorizationRequest` 内含工具与参数，供续跑执行） |
| `ContextSnapshots` | `context_snapshots` | `platform.kv_documents` | 回合快照，含 `compaction` 压缩信息 |
| `Messages` | `messages` | `platform.kv_documents` | 助手消息的 `toolCalls` 是轨迹的数据源 |

**没有任何一个新集合是为「编排」建的**——编排能力全部寄生在既有集合上。这是 M16 最省事也最稳妥的地方。

## 6. 关键机制详解

### 6.1 契约校验：配置期拦拼写，运行期拦参数

契约在三个地方被用到：

| 用途 | 落点 |
|---|---|
| 下发给模型的工具 schema | `registryToSchemas`（`copilot_react_tools.go:34`） |
| 工具调用前的参数校验 | `ValidateContractArgs`（`copilot_contracts.go:540`）→ 挂在 `authorizeToolCall` |
| 伙伴详情页的能力视图 | `EmployeeCapabilityContracts` → 伙伴载荷的 `capabilityContracts` 字段 |

参数不合法时（缺必填 / 类型不符 / 枚举越界），**不执行工具**，而是回一条结构化错误让模型自纠：

```text
Permission: contract_invalid
Error: 工具参数不符合能力契约：参数 "command" 缺失(契约要求:shell.exec)
```

拼写错误类的配置问题在**配置期**被拦下：`EmployeeContractIssues` 用编辑距离比对已知契约名，命中即在 `validateEmployeeReleaseGates` 拒绝上岗，错误码 `E_CAPABILITY_CONTRACT_MISSING`。

这里有一条边界要留意：**只拦平台内置命名族的疑似拼写错误**。CMDB 或企业自带的运行时工具有各自的执行器契约，不拦。

### 6.2 自动升级：交接的五步与一条硬拦截

`escalateDigitalPartner`（`escalation.go:66`）做五件事：

1. **定位会话**（幂等：已在接管中则不重复移交）。
2. **解析接管人**：取伙伴的 `escalationOwner`（上岗闸门强制必填），用 `resolveApproverCandidatesLocked` 解析成工作区成员；未配置则回落 `handoff.approvers[0]`。
3. **写交接状态**：`sess["handoff"] = {active, ownerId, ownerName, note, at}`。
4. **写审计**「自动升级交接」——`runtime.handoffs24h` 由此**真实计数**（此前是从审计里 grep「交接」）。
5. **冻结写操作**：会话进入接管态后，写操作被 `assertSessionWritableLocked` 拦截，返回 `E_SESSION_HANDOFF`。

第 5 步是这套机制的牙齿：**交接不是发个通知，而是真的把伙伴的手脚锁上**，直到人接管。

### 6.3 子伙伴派生：五条边界

| 约束 | 实现 |
|---|---|
| 默认关闭 | `delegationPolicyFor`（`copilot_delegate.go:85`） |
| 嵌套深度 ≤ 1 | `filterDelegationRegistry`（`:137`）把 `agent` 工具从子伙伴注册表里摘掉 |
| 能力白名单 | `inheritCapabilities` 裁剪子伙伴能力集 |
| 跨伙伴白名单 | `delegationTargetAllowed`（`:159`）：`allowedTargets` 为空时不允许跨伙伴派生 |
| 上下文隔离 | 子伙伴只拿到自己的任务（`RunDelegatedTurn`，`:176`），**不继承主对话历史** |

此外还有一条行为约定：**只回结论**——子伙伴的中间轨迹只进审计与度量，不灌回主上下文。

派生与专家面板的区别值得摆在一起看：

| | 专家面板（M02 既有） | 子伙伴派生（本模块） |
|---|---|---|
| 何时决定 | 配置期 | 运行期按需 |
| 上下文 | 各自面板 | 严格隔离 |
| 能力集 | 各自伙伴全量 | 白名单裁剪 |

### 6.4 派生在企业里的两种合理用法

五条边界把派生压得很紧。企业里真正跑得通的用法通常只有两种：

| 用法 | 派生的是什么 | 为什么要派生 |
| --- | --- | --- |
| 任务拆分 | 一个只带单任务上下文的子伙伴 | 主对话已经被工具输出与历史占满，子任务需要干净上下文 |
| 岗位分工 | 一个能力被裁剪过的子伙伴 | 子任务要碰的能力与主岗位不同，需要独立的白名单 |

第一种解决的是上下文问题，第二种解决的是权限问题。**两种都不是「让模型自己想办法多开几个分身」。** 后者在企业里几乎总是错的方向——它把不可预期的调用扩散到了没人设计过的路径上。

派生真正容易出问题的地方是**责任归属**。主伙伴发起了一次派生，子伙伴执行了动作，动作记在谁名下？平台的处理是子伙伴的轨迹单独进审计与度量，不灌回主上下文；但审计链上仍然能从主伙伴的关联标识找到这次派生。

企业要配合的一件事是**别把派生当成减负的技巧**。看到主伙伴在长任务上表现吃力，就开派生，结果是链路变长、每一步的证据变薄、出了问题更难定位。派生的收益要在上下文确实放不下时才兑现。

### 6.5 轨迹评分在企业里的用途

轨迹评分是把「写死的分数」换成「按真实运行算出来的分数」。企业用它做三件事：

| 用途 | 怎么用 | 注意 |
| --- | --- | --- |
| 上岗准出 | 分数低于线不许上岗 | 没有真实轨迹时是「未知」，不是零分 |
| 退化预警 | 分数随周期下降 | 下降往往先于故障出现 |
| 扩面排序 | 挑表现稳定的场景先铺 | 分数高的场景未必适合扩面 |

第三行的陷阱值得说清。**高分场景可能只是简单场景。** 一个只做知识问答的岗位容易得高分，因为它的动作少、失败少、超长路径少。真正要扩面的是那些复杂场景，而它们的分数天然低一些。

所以分数不该单独用。正确的用法是**分数和场景复杂度一起看**：把场景按复杂度分层，在同一层里比分数。跨层比较会把「简单」误判成「成熟」。

第二行是这套机制最有价值的用法。周期评测的价值不在于给出一个数字，而在于**发现下降的趋势**——分数掉了但还没到准出线，说明边界或知识需要调整，这时改的成本远低于等它出问题。

### 6.6 轨迹评估：把写死的分数换成真实轨迹

上岗评测改用真实运行轨迹，打分公式在 `computeEmployeeTrajectorySummaryLocked`（`employee_trajectory.go:18`）：

```text
score = 100 − 15×工具失败 − 10×挂起审批 − 20×越界 − 1×超长路径
```

通过线是 **85**（`employeeTrajectoryPassScore`）。结果落 `evaluation.trajectory`：`{status, score, turns, toolCalls, failures, awaiting, escalations, violations}`，伙伴载荷的 `trajectory` 字段同步投影，供详情页展示。

两个细节很关键：

- **没有任何真实回合时 `status = unknown`**——不给假分数，保留结构性评测。
- 此前 `evaluate` 写死 `score: 93.5 / 68.0`，现已改为真实轨迹评分。

断言器有九种，覆盖面从「调没调过」到「谁先谁后」：

| 断言 | 用途 |
|---|---|
| `ExpectTool` / `ExpectNoTool` | 调过 / 没调过某能力 |
| `ExpectToolBefore` | 两个能力的先后顺序 |
| `ExpectArgs(tool,key).Contains(sub)` | 参数子串 |
| `ExpectToolCount(t).AtMost(n)` / `ExpectMinToolCount(t).AtLeast(n)` | 调用次数 |
| `ExpectTerminateWithin(n)` | 步数上限 |
| `ExpectTerminatedBy(reason)` | 终止原因（含 `awaiting`） |
| `ExpectFinalContains(sub)` | 最终回答内容 |
| `ExpectEscalated()` | 发生过人工升级 |

用例库 `trajectory_fixtures_test.go` 用**脚本化的模型应答驱动真实的 ReAct 循环**，覆盖 7 类岗位剧本：直答、单工具、多步顺序、单轮并行、工具失败、审批挂起、以及「观察是否真的进入了下一轮」。

最后这一类剧本是全部 7 类里最值钱的：它验证的是「工具结果真的被喂回去了」，而不是「代码路径被调用了」。

## 7. 护栏与异常处理

### 7.1 治理层没有因为编排升级而削弱

| 治理件 | 状态 |
|---|---|
| 能力模式四档（`execute` / `recommend` / `approval_required` / `prohibited`） | 语义保持 |
| SoD 与双签 | 语义保持 |
| 动态零信任 | 语义保持 |
| 沙箱白名单 | 语义保持 |
| 审计留痕 | 语义保持 |

轮内并行也**不放宽边界**：每个工具仍走同一套授权闸 `DispatchAuthorizedToolFn`，只是并发跑。

### 7.2 已知边界

| 边界 | 后果 |
|---|---|
| provider 能力 | 原生 `tool_use` 需要模型侧支持；不支持时透明降级为文本解析路径，行为与改造前一致 |
| Cap 侧车链路 | `/api/model-invoke/stream` 目前不透传结构化工具调用，collab 模式下退回文本解析 |
| 子伙伴 | 只做**一轮**子任务（`delegationChildMaxSteps = 4`），不做多轮嵌套；不跨伙伴（除非配了 `allowedTargets`） |
| 续跑 | 执行的是**被批准的那一次调用**，不是重放整段会话；模型侧接着往下走的是新一轮 ReAct |
| 轨迹评分 | 是启发式，基于失败 / 挂起 / 越界计数，**不是模型质量评分** |

### 7.3 回复内容的两条硬约束

编排侧还管一件容易被忽略的事：**内部代号不进正文**。

| 位置 | 改法 |
|---|---|
| `humanRouteReason` | `client_hint` → 「按指定模式处理」；未知 reason 一律回落通用文案 |
| `humanToolName` | `knowledge.retrieve` → 「知识检索」、`memory.recall` → 「记忆回忆」、`shell.exec` → 「受控命令」 |
| `cognitiveModeLabel` | `deep` → 「深度」；`default_logic` → 「默认逻辑框架」 |
| `humanPlanAction` | `retrieve` / `memory` / `tool` / `answer` → 「检索知识」/「回忆偏好」/「调用能力」/「整理结论」 |

正文格式也定了骨架：**结论先行、纯段落、无标题**。先写结论段（1–3 句），再写依据段（每条一行，来源用「知识库」这类自然说法），最后写下一步段。三段之间空一行，**不使用 Markdown 标题**，页面也不做视觉分区。

内部代号只允许出现在机器可读的遥测里（route 事件的 `reason`、`cognitive.reasons` 快照），这些字段前端不渲染。

## 8. 量化指标

### 8.1 上下文与并发阈值

| 指标 | 口径 |
|---|---|
| 会话压缩触发线 | 历史 > 48 条 |
| 压缩保留原文 | 最近 24 条 |
| 摘要长度上限 | ≤ 300 字 |
| 上下文卸载阈值 | 工具输出 > 4000 字 |
| 轮内工具并发上限 | 4 |
| 子伙伴单轮步数上限 | 4（`delegationChildMaxSteps`） |
| 嵌套深度上限 | 1 |

### 8.2 轨迹评分口径

| 项 | 值 |
|---|---|
| 基准分 | 100 |
| 工具失败扣分 | 每次 15 |
| 挂起审批扣分 | 每次 10 |
| 越界扣分 | 每次 20 |
| 超长路径扣分 | 每次 1 |
| 通过线 | 85 |
| 无真实回合 | `status = unknown`，不给分 |

**扣分权重本身是一条产品判断**：越界（20）比挂起审批（10）更重，因为越界意味着伙伴做了职责之外的事，挂起审批只是流程正常流转。工具失败（15）排中间——失败说明能力不可靠，但不一定是伙伴的错。

## 9. 与其它模块的关系

### 9.1 编排层的位置

```mermaid
flowchart LR
    M7["模型服务 M07\n协议归一"] --> M16["深度智能体编排 M16"]
    M9["技能中心 M09\n技能与产物"] --> M16
    M10["记忆中心 M10\n会话摘要"] --> M16
    M2["专家协作 M02\n回合执行与 SSE"] --- M16
    M5["数字伙伴 M05\n边界策略与派生配置"] --- M16
    M13["访问控制 M13\n审批与 SoD"] --> M16
    M15["审计中心 M15\n升级与派生留痕"] --> M16
    M16 --> M2

    style M16 fill:#f7efe6
```

模块之间是双向的：编排层从模型服务取协议、从技能中心取契约、从记忆中心取摘要；同时它把回合执行与流式协议交回专家协作，把挂起单交给访问控制审批，把升级与派生事件交给审计中心留痕。

### 9.2 与数字伙伴的分工

数字伙伴模块负责**配置期**的东西：能力装配、边界策略、派生策略、交接人、上岗闸门。编排模块负责**运行期**的东西：契约校验、工具调度、上下文管理、挂起续跑、轨迹产出。

这条分工解释了为什么伙伴档案里会出现 `delegationPolicy` 与 `capabilityContracts` 两个**投影字段**——它们是编排层的能力，在伙伴详情页上以档案形式呈现，但数据的定义权在配置期。

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做新页面 | M02 协作页与 M05 伙伴详情页 | 编排的好坏只能从会话与轨迹两处看，没有独立的观测台 |
| 不做轨迹采集 | 既有消息与回合快照 | 轨迹完整度取决于 `toolCalls` 落没落全，缺一步就少一步 |
| 不做回答质量评分 | 评测的人 | 分数只统计失败、挂起、越界，答得好不好它不知道 |
| 不做多轮嵌套 | 子伙伴单轮 | 子任务再复杂也压在一轮 4 步里，拆不细就得回到主伙伴 |
| 不做跨会话记忆 | M10 记忆中心 | 上下文工程只管本回合，跨会话经验要靠 `memory.recall` 注入 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 压缩按条数触发 | 历史超过 48 条才压缩 | 条数没到就不压，长条目占的 token 不被计入 |
| 续跑依赖待审单 | `pendingActionsForCorrelationLocked` 按关联收集 | 关联丢了或单子被清，续跑返回 404，只能重开会话 |
| 交接接管人可能解析不到成员 | `resolveApproverCandidatesLocked` 解析失败时 `ownerId` 留空 | 会话仍进入接管态、写操作被冻结，但没有具体的人接手 |
| 子伙伴拿不到主对话 | `RunDelegatedTurn` 只传任务描述 | 背景要在任务里重述，重述不全会做偏 |
| 断言只有肯定式 | 九种断言验证调用、参数、顺序与终止 | 「回答里不该出现的内容」没有否定断言可用 |

编排层把「能自己干」拆成了几件可以分别治理的事：契约管能调什么，上下文管记得多少，交接管什么时候停，轨迹管干得怎样。**它没有让伙伴更自由，只是让自由的地方都有了可以查的边界。**

### 10.3 阅读导航

下一章进入 **参考 01 · 数字员工理论**，把一路拆下来的机制收回到更抽象的一层：岗位 Agent 的边界、自治度分级与人机责任怎样划分。

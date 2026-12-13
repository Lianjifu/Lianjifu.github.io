# 模块 17 · 深度智能体编排

> 审批通过了，伙伴却停在原地：改造前的协作循环里，批准之后没有人把那一回合接下去。

---

一次生产变更的协同，伙伴把命令挂进了审批队列，回复写得很清楚：已进入人工审核，等待授权后继续。值班主管十分钟后点了批准，然后等。伙伴没有再说话。

他以为是自己没刷新，重新问了一遍「刚才那个变更执行了吗」。伙伴重新规划、重新调用、再次挂起。第二次审批通过后，同一个变更被执行了两遍。事后复盘发现，审批卡上的「开始执行」按钮从来没有接过处理函数——`onExecuteAuthorized` 一直是 `undefined`。

这不是模型的问题，是执行链断在了人和模型之间。深度智能体编排（对应项目的 M16）做的就是把这条链接上，并把「能自己干」拆成几件可以分别治理的事：契约管能调什么，上下文管记得多少，交接管什么时候停，轨迹管干得怎样。

## 1. 问题不在模型

### 1.1 三个硬伤

升级前的专家协作循环是「模型输出文本 → 平台用正则从正文里抠出工具调用 → 执行 → 把结果塞回去」。这条路径有三个硬伤：

| 硬伤 | 后果 |
| --- | --- |
| 靠正则解析正文 | 参数写错、格式微调都可能解析不出来 |
| 上下文只会硬截断 | 长会话丢掉早期信息，且丢得无声无息 |
| 命中人工授权后没人续跑 | 审批通过了，伙伴仍然停在原地 |

前两个让伙伴「干不稳」，第三个让伙伴「干到一半消失」。第三条尤其伤信任：人已经签了字，系统却没有把签字变成动作。

### 1.2 升级不新增页面

M16 是整套模块里唯一一个不新增页面的模块。它的能力挂在两处既有界面上：专家协作的会话流（`/copilot`）承载结构化工具调用、上下文工程、挂起与续跑；数字伙伴的档案与运行视图（`/partners`）新增「能力契约」与「运行轨迹」两个面板。

这个安排说明它不是「一个功能」，而是对已有能力的一次升级。页面上看不到新入口，但每一轮执行的底层换了一套。

### 1.3 三件事分别对应三个硬伤

结构化工具调用接住第一个硬伤，上下文工程接住第二个，挂起续跑接住第三个。此外还补上了能力契约、子伙伴派生、自动升级交接与轨迹评估——它们不是并列的功能点，而是让前三件事在运行期站得住的配套。

## 2. 能力契约：能调什么变成数据

### 2.1 契约里有什么

伙伴装的不再只是一个「名字」，而是一份可校验的调用契约：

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

契约表 `capabilityContracts` 覆盖内置检索、受控 shell、渲染、Web 与浏览器、MCP 与平台工具；技能与工作流用通用契约 `genericContract`，动作原语固定为 `open | write | run | artifacts`。

`Mode` 是契约里最关键的一维：它把「这个能力能不能自己动手」变成了一份数据，而不是散落在各个工具实现里的 if 判断。

### 2.2 契约在三个地方被用到

| 用途 | 落点 |
| --- | --- |
| 下发给模型的工具 schema | `registryToSchemas`（`copilot_react_tools.go:34`） |
| 工具调用前的参数校验 | `ValidateContractArgs`（`copilot_contracts.go:540`）→ 挂在 `authorizeToolCall` |
| 伙伴详情页的能力视图 | `EmployeeCapabilityContracts` → 伙伴载荷的 `capabilityContracts` 字段 |

### 2.3 配置期拦拼写，运行期拦参数

参数不合法时（缺必填、类型不符、枚举越界），不执行工具，而是回一条结构化错误让模型自纠：

```text
Permission: contract_invalid
Error: 工具参数不符合能力契约：参数 "command" 缺失(契约要求:shell.exec)
```

拼写错误类的配置问题在配置期被拦下：`EmployeeContractIssues` 用编辑距离比对已知契约名，命中即在 `validateEmployeeReleaseGates` 拒绝上岗，错误码 `E_CAPABILITY_CONTRACT_MISSING`。

这里有一条边界：只拦平台内置命名族的疑似拼写错误。CMDB 或企业自带的运行时工具有各自的执行器契约，不拦。

## 3. 上下文工程：记得多少

### 3.1 七项阈值

| 子项 | 阈值 / 口径 | 实现 |
| --- | --- | --- |
| 会话压缩 | 历史超过 48 条时，把早期部分压成摘要，保留最近 24 条原文 | `CompactConversationHistory`（`copilot_compact.go:38`） |
| 摘要生成 | 优先模型总结（不超过 300 字），失败退回确定性摘要 | `summarizeHistory`（`:75`）· `fallbackHistoryDigest`（`:118`） |
| 上下文卸载 | 工具输出超过 4000 字时落 `agent_artifacts`，上下文只留引用 | `offloadToolOutput`（`copilot_offload.go:45`） |
| 产物取回 | `artifact.read{id}` 工具按 id 取回全文 | `agent_artifacts.go:35` |
| 提示缓存 | system 前缀标 `cache_control: ephemeral` | `chat.go:301` |
| 待办回注 | 未完成待办注入下一轮 system prompt | `pendingTodosPrompt`（`copilot_tools.go:444`） |
| 待办状态机 | `pending → in_progress → done`，按 id 迁移 | `runtimeTodoWrite`（`pilotdeck_tools.go`） |

### 3.2 压缩不删除任何原始消息

摘要只是给模型看的更紧凑视图，原始记录仍在会话里落库，可审计、可回放。压缩信息写进回合快照的 `compaction` 字段。

这条设计决定了压缩不会变成「证据消失」：模型看到的是摘要，审计看到的是原文。两者不一致时，以原文为准。

### 3.3 卸载与取回

工具输出超过 4000 字时落 `agent_artifacts`，上下文只留引用，需要时用 `artifact.read{id}` 取回全文。卸载省的是单次工具结果占用的上下文，删掉的不是数据。

### 3.4 待办要回注

`todo_write` 写下的待办，在下一轮 system prompt 里回注。没有这一条，模型每轮都会「忘记自己刚才计划到哪」，长任务会反复从头开始。

## 4. 结构化工具调用

### 4.1 协议归一

协议归一在 `internal/modelprov/chat.go`：

| 类型 | 位置 | 作用 |
| --- | --- | --- |
| `ToolSchema` | `:20` | 下发给模型的工具契约 |
| `ToolCall` | `:30` | 模型发起的一次调用（ID / Name / Arguments） |
| `ToolResult` | `:37` | 工具执行结果回灌 |
| `ChatChunk.ToolCalls` | `:44` | 流式过程中还原出的工具调用 |

`buildChatBody`（`:301`）按协议拼装：anthropic 用 `tools:[{name,description,input_schema}]`，assistant 侧用 `tool_use` 内容块、user 侧用 `tool_result` 内容块；OpenAI 兼容与 ollama 用 `tools:[{type:"function",function:{…}}]`，工具结果拆成 `role:"tool"` 的独立消息。

流解析对应两个函数：`parseOpenAIStream`（`:542`）聚合 `delta.tool_calls[]` 片段，`parseAnthropicStream`（`:605`）聚合 `content_block_start`、`input_json_delta`、`content_block_stop`。

### 4.2 一轮内并行，但每个工具都过闸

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

`executeToolCalls`（`copilot_react_tools.go:116`）在一轮内并行执行多个工具，并发上限 4。并行只影响吞吐：每个工具仍然走同一套授权闸，边界策略一点没放松。

### 4.3 provider 不支持时透明降级

`StreamChat`（`:132`）在服务端以 4xx 拒绝 `tools` 字段时，自动去掉 `tools` 重发一次（`errorsMentionTools` 判定）。此时不会有结构化调用，ReAct 继续走原有的文本解析路径。两条路并存，不做硬切换——这是为了在旧供应商上仍能跑，而不是为了兼容而妥协。

## 5. 挂起与续跑

### 5.1 挂起的三步

工具命中 `approval_required` 时：

1. 平台把调用挂进审批队列（`queueToolAuthorization`），待审单 ID 随 `toolExecResult.ActionID` 返回。
2. ReAct 循环检测到 `pending_authorization`，本回合以 `awaiting` 结束，SSE 发出 `awaiting` 事件。
3. 最终文本明确「已进入人工审核队列，等待授权通过后将继续执行」，不宣称已执行。

### 5.2 续跑链

续跑端点是 `POST /api/copilot/conversations/{cid}/turns/{corr}/resume`：

```text
pendingActionsForCorrelationLocked（copilot_resume.go:124）收集已决策动作
  → ResumeTurn（copilot_resume.go:74）→ runCopilotTool 执行被批准的工具
  → 驳回时把理由作为观察喂回模型
  → runReactTurn 带着审批结果的观察继续
  → persistResumedTurn（copilot_resume.go:171）落回会话
```

SSE 事件序列是 `stage(resume)` → `tool` → `delta` →（如再次触发审批）`awaiting` → `done`。新事件类型挂接在原协议上，旧客户端的兼容处理见模块 03 的 SSE 事件一节。

### 5.3 界面上五条行为契约

| 场景 | 用户看到什么 |
| --- | --- |
| 工具命中人工授权 | 授权卡提示「本回合已挂起……授权通过后可续跑同一个回合」；模型不会宣称已执行 |
| 审批人驳回 | 授权卡显示「已拒绝」；驳回理由会在续跑时作为观察喂回模型 |
| 审批通过 | 授权卡出现「继续执行」→ resume → 后端真实执行被批准的工具 → 结果作为一条新助手消息追加 |
| 尚未决策就点续跑 | 后端返回 404「该回合没有待续跑的审批动作」，前端原样提示 |
| 伙伴没有真实回合 | 「运行观测」显示「暂无运行轨迹」，不给任何编造分数 |

这些行为由前端几处改动支撑：`copilot-stream.ts` 新增 `streamResumeTurn` 与抽出的 `consumeSSE`；`useChat.ts` 处理 `awaiting` 事件并新增 `resumeAwaitingTurn`；`types.ts` 加 `ChatMessageEx.awaitingApproval`；`CopilotPage.ApprovalCard.tsx` 增加挂起态提示条，授权通过后按钮文案改为「继续执行」；`CopilotPage.Messages.tsx` 把 `onExecuteAuthorized` 接到 `resumeAwaitingTurn`。

### 5.4 接口与落库

| 接口 | 作用 |
| --- | --- |
| `POST /api/copilot/conversations/{cid}/turns/{corr}/resume` | 审批决策后续跑同一回合 |
| `POST /api/copilot/conversations/{cid}/turns/{corr}/replay` | 回放回合 |
| `GET /api/copilot/conversations/{cid}/turns/{corr}/status` | 回合状态 |
| `POST /api/copilot/conversations/{cid}/cancel` | 取消 |
| `POST /api/copilot/conversations/{cid}/messages/{mid}/feedback` | 反馈 |
| `GET /api/copilot/conversations/{cid}/messages/{mid}/variants` | 分支变体 |

续跑是本模块唯一新增的关键接口。

| store 集合 | collection | PG 表 | 用途 |
| --- | --- | --- | --- |
| `AgentArtifacts` | `agent_artifacts` | `platform.kv_documents` | 卸载的大结果正文 |
| `Employees` | `employees` | `platform.kv_documents` | 伙伴档案新增 `delegationPolicy` 与 `capabilityContracts` 投影 |
| `Actions` | `actions` | `platform.kv_documents` | 待审授权单（`authorizationRequest` 内含工具与参数，供续跑执行） |
| `ContextSnapshots` | `context_snapshots` | `platform.kv_documents` | 回合快照，含 `compaction` 压缩信息 |
| `Messages` | `messages` | `platform.kv_documents` | 助手消息的 `toolCalls` 是轨迹的数据源 |

没有任何一个新集合是为「编排」建的，编排能力全部寄生在既有集合上。这是 M16 最省事也最稳妥的地方。

## 6. 派生与交接

### 6.1 派生策略默认关闭

```text
DelegationPolicy
  Enabled              默认关闭
  MaxDepth             嵌套深度上限 1
  MaxConcurrent        并发上限
  InheritCapabilities  传给子伙伴的能力白名单
  AllowedTargets       允许派生到的目标伙伴 ID 白名单
```

策略随伙伴配置版本走，装在伙伴档案的 `delegationPolicy` 字段里。默认关闭这一点很重要：派生是高级能力，不是默认行为。

### 6.2 子伙伴的五条边界

| 约束 | 实现 |
| --- | --- |
| 默认关闭 | `delegationPolicyFor`（`copilot_delegate.go:85`） |
| 嵌套深度不超过 1 | `filterDelegationRegistry`（`:137`）把 `agent` 工具从子伙伴注册表里摘掉 |
| 能力白名单 | `inheritCapabilities` 裁剪子伙伴能力集 |
| 跨伙伴白名单 | `delegationTargetAllowed`（`:159`）：`allowedTargets` 为空时不允许跨伙伴派生 |
| 上下文隔离 | 子伙伴只拿到自己的任务（`RunDelegatedTurn`，`:176`），不继承主对话历史 |

此外还有一条行为约定：只回结论。子伙伴的中间轨迹只进审计与度量，不灌回主上下文。

### 6.3 两种合理用法

| 用法 | 派生的是什么 | 为什么要派生 |
| --- | --- | --- |
| 任务拆分 | 一个只带单任务上下文的子伙伴 | 主对话已经被工具输出与历史占满，子任务需要干净上下文 |
| 岗位分工 | 一个能力被裁剪过的子伙伴 | 子任务要碰的能力与主岗位不同，需要独立的白名单 |

第一种解决上下文问题，第二种解决权限问题。两种都不是「让模型自己想办法多开几个分身」——后者会把不可预期的调用扩散到没人设计过的路径上。

派生真正容易出问题的地方是责任归属。主伙伴发起派生，子伙伴执行动作，动作记在谁名下？平台的处理是子伙伴的轨迹单独进审计与度量，不灌回主上下文；审计链上仍然能从主伙伴的关联标识找到这次派生。

### 6.4 自动升级的五步

`escalateDigitalPartner`（`escalation.go:66`）做五件事：

1. 定位会话，幂等：已在接管中则不重复移交。
2. 解析接管人：取伙伴的 `escalationOwner`（上岗闸门强制必填），用 `resolveApproverCandidatesLocked` 解析成工作区成员；未配置则回落 `handoff.approvers[0]`。
3. 写交接状态：`sess["handoff"] = {active, ownerId, ownerName, note, at}`。
4. 写审计「自动升级交接」，`runtime.handoffs24h` 由此真实计数（此前是从审计里 grep「交接」）。
5. 冻结写操作：会话进入接管态后，写操作被 `assertSessionWritableLocked` 拦截，返回 `E_SESSION_HANDOFF`。

第 5 步是这套机制的牙齿：交接不是发个通知，而是真的把伙伴的手脚锁上，直到人接管。

运行期由 `maybeEscalate`（`copilot_escalate.go:83`）判定，四种触发：

| 触发 | 判定点 |
| --- | --- |
| `prohibited_action` | 工具被边界策略拒绝（`Permission == "prohibited"`） |
| `tool_failure` | 同一工具连续失败达到 2 次（`escalateFailureThreshold`） |
| `user_request` | 用户显式要求转人工 |
| `boundary_exceeded` | 请求超出岗位职责边界 |

未配置 handoff 的伙伴永不自动升级，默认关闭，避免打断正常工作。

### 6.5 派生与专家面板

| | 专家面板（M02 既有） | 子伙伴派生（本模块） |
| --- | --- | --- |
| 何时决定 | 配置期 | 运行期按需 |
| 上下文 | 各自面板 | 严格隔离 |
| 能力集 | 各自伙伴全量 | 白名单裁剪 |

## 7. 轨迹评估

### 7.1 分数来自真实轨迹

上岗评测改用真实运行轨迹，打分公式在 `computeEmployeeTrajectorySummaryLocked`（`employee_trajectory.go:18`）：

```text
score = 100 − 15×工具失败 − 10×挂起审批 − 20×越界 − 1×超长路径
```

通过线是 85（`employeeTrajectoryPassScore`）。结果落 `evaluation.trajectory`：`{status, score, turns, toolCalls, failures, awaiting, escalations, violations}`，伙伴载荷的 `trajectory` 字段同步投影，供详情页展示。

两个细节很关键：没有任何真实回合时 `status = unknown`，不给假分数，保留结构性评测；此前 `evaluate` 写死 `score: 93.5 / 68.0`，现已改为真实轨迹评分。

### 7.2 九种断言

| 断言 | 用途 |
| --- | --- |
| `ExpectTool` / `ExpectNoTool` | 调过 / 没调过某能力 |
| `ExpectToolBefore` | 两个能力的先后顺序 |
| `ExpectArgs(tool,key).Contains(sub)` | 参数子串 |
| `ExpectToolCount(t).AtMost(n)` / `ExpectMinToolCount(t).AtLeast(n)` | 调用次数 |
| `ExpectTerminateWithin(n)` | 步数上限 |
| `ExpectTerminatedBy(reason)` | 终止原因（含 `awaiting`） |
| `ExpectFinalContains(sub)` | 最终回答内容 |
| `ExpectEscalated()` | 发生过人工升级 |

用例库 `trajectory_fixtures_test.go` 用脚本化的模型应答驱动真实的 ReAct 循环，覆盖 7 类岗位剧本：直答、单工具、多步顺序、单轮并行、工具失败、审批挂起、以及「观察是否真的进入了下一轮」。最后这一类最值钱：它验证的是工具结果真的被喂回去了，而不是代码路径被调用了。

### 7.3 企业里的三种用法

| 用途 | 怎么用 | 注意 |
| --- | --- | --- |
| 上岗准出 | 分数低于线不许上岗 | 没有真实轨迹时是「未知」，不是零分 |
| 退化预警 | 分数随周期下降 | 下降往往先于故障出现 |
| 扩面排序 | 挑表现稳定的场景先铺 | 分数高的场景未必适合扩面 |

扩面排序的陷阱值得说清：高分场景可能只是简单场景。一个只做知识问答的岗位容易得高分，因为动作少、失败少、超长路径少。真正要扩面的是复杂场景，它们的分数天然低一些。分数要和场景复杂度一起看，跨层比较会把「简单」误判成「成熟」。

退化预警是这套机制最有价值的用法。周期评测的价值不在给出一个数字，而在发现下降的趋势：分数掉了但还没到准出线，说明边界或知识需要调整，这时改的成本远低于等它出问题。

## 8. 治理与边界

### 8.1 编排升级没有削弱治理

| 治理件 | 状态 |
| --- | --- |
| 能力模式四档（`execute` / `recommend` / `approval_required` / `prohibited`） | 语义保持 |
| SoD 与双签 | 语义保持 |
| 动态零信任 | 语义保持 |
| 沙箱白名单 | 语义保持 |
| 审计留痕 | 语义保持 |

轮内并行也不放宽边界：每个工具仍走同一套授权闸 `DispatchAuthorizedToolFn`，只是并发跑。

### 8.2 内部代号不进正文

编排侧还管一件容易被忽略的事：回复里不能出现内部代号。

| 位置 | 改法 |
| --- | --- |
| `humanRouteReason` | `client_hint` → 「按指定模式处理」；未知 reason 一律回落通用文案 |
| `humanToolName` | `knowledge.retrieve` → 「知识检索」、`memory.recall` → 「记忆回忆」、`shell.exec` → 「受控命令」 |
| `cognitiveModeLabel` | `deep` → 「深度」；`default_logic` → 「默认逻辑框架」 |
| `humanPlanAction` | `retrieve` / `memory` / `tool` / `answer` → 「检索知识」/「回忆偏好」/「调用能力」/「整理结论」 |

正文格式也定了骨架：结论先行、纯段落、无标题。先写结论段（1–3 句），再写依据段（每条一行，来源用「知识库」这类自然说法），最后写下一步段。三段之间空一行，不使用 Markdown 标题，页面也不做视觉分区。

内部代号只允许出现在机器可读的遥测里（route 事件的 `reason`、`cognitive.reasons` 快照），这些字段前端不渲染。

### 8.3 编排层的位置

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

模块之间是双向的：编排层从模型服务取协议、从技能中心取契约、从记忆中心取摘要；同时把回合执行与流式协议交回专家协作，把挂起单交给访问控制审批，把升级与派生事件交给审计中心留痕。

数字伙伴模块负责配置期的东西：能力装配、边界策略、派生策略、交接人、上岗闸门。编排模块负责运行期的东西：契约校验、工具调度、上下文管理、挂起续跑、轨迹产出。

这条分工解释了为什么伙伴档案里会出现 `delegationPolicy` 与 `capabilityContracts` 两个投影字段：它们是编排层的能力，在伙伴详情页上以档案形式呈现，但数据的定义权在配置期。

## 9. 量化指标

### 9.1 上下文与并发阈值

| 指标 | 口径 |
| --- | --- |
| 会话压缩触发线 | 历史超过 48 条 |
| 压缩保留原文 | 最近 24 条 |
| 摘要长度上限 | 不超过 300 字 |
| 上下文卸载阈值 | 工具输出超过 4000 字 |
| 轮内工具并发上限 | 4 |
| 子伙伴单轮步数上限 | 4（`delegationChildMaxSteps`） |
| 嵌套深度上限 | 1 |

### 9.2 扣分权重是一条产品判断

| 项 | 值 |
| --- | --- |
| 基准分 | 100 |
| 工具失败扣分 | 每次 15 |
| 挂起审批扣分 | 每次 10 |
| 越界扣分 | 每次 20 |
| 超长路径扣分 | 每次 1 |
| 通过线 | 85 |
| 无真实回合 | `status = unknown`，不给分 |

越界（20）比挂起审批（10）更重，因为越界意味着伙伴做了职责之外的事，挂起审批只是流程正常流转。工具失败（15）排中间：失败说明能力不可靠，但不一定是伙伴的错。

### 9.3 三条阈值背后的取舍

压缩按条数触发，条数没到就不压，长条目占的 token 不被计入；并发上限 4，是为了让一轮内的工具调用有可预期的资源占用；子伙伴单轮 4 步，是为了让派生只承担「一件小任务」，而不是在主对话之外再开一条长链。

## 10. 落地反思

### 10.1 这套设计成立的前提

编排层的价值建立在三个前提上：工具的参数能被 schema 描述；高风险动作有人愿意审；供应商支持结构化工具调用，或至少接受降级到文本解析。

第一个不成立，契约校验就无从做起；第二个不成立，挂起会变成堆积；第三个不成立时，系统能跑，但会退回改造前的解析路径，结构化调用带来的稳定性不会兑现。

### 10.2 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做新页面 | M02 协作页与 M05 伙伴详情页 | 编排的好坏只能从会话与轨迹两处看，没有独立的观测台 |
| 不做轨迹采集 | 既有消息与回合快照 | 轨迹完整度取决于 `toolCalls` 落没落全，缺一步就少一步 |
| 不做回答质量评分 | 评测的人 | 分数只统计失败、挂起、越界，答得好不好它不知道 |
| 不做多轮嵌套 | 子伙伴单轮 | 子任务再复杂也压在一轮 4 步里，拆不细就得回到主伙伴 |
| 不做跨会话记忆 | M10 记忆中心 | 上下文工程只管本回合，跨会话经验要靠 `memory.recall` 注入 |

### 10.3 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 压缩按条数触发 | 历史超过 48 条才压缩 | 条数没到就不压，长条目占的 token 不被计入 |
| 续跑依赖待审单 | `pendingActionsForCorrelationLocked` 按关联收集 | 关联丢了或单子被清，续跑返回 404，只能重开会话 |
| 交接接管人可能解析不到成员 | `resolveApproverCandidatesLocked` 解析失败时 `ownerId` 留空 | 会话仍进入接管态、写操作被冻结，但没有具体的人接手 |
| 子伙伴拿不到主对话 | `RunDelegatedTurn` 只传任务描述 | 背景要在任务里重述，重述不全会做偏 |
| 断言只有肯定式 | 九种断言验证调用、参数、顺序与终止 | 「回答里不该出现的内容」没有否定断言可用 |

### 10.4 回到那次空转

那次事故里，审批人没有做错，模型也没有做错。错在「批准」这个动作没有接到「续跑」上：授权卡收集了决定，却没有把决定送回执行链。

补上续跑之后，同一类场景的行为变成：挂起时保留上下文，批准后同一回合继续，驳回时把理由作为观察喂回模型。人不需要重新问一遍，也就不再出现「问一遍、批一次、执行两遍」的循环。

编排层把「能自己干」拆成了几件可以分别治理的事。它没有让伙伴更自由，只是让自由的地方都有了可以查的边界。

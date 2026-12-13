# 模块 03 · 专家协作

> 用户只看到一段流式回答；真正决定能不能托付的，是这段回答背后八道校验有没有跑、工具调用有没有留痕、高风险动作有没有停下来。

---

客服在协作页里对伙伴说「把这张单退了」。几秒后收到一句「已为您处理」，语气笃定、格式完整。半小时后客户投诉没有退款，排查发现退款工具的配置漏了一个参数，模型没有拿到工具返回，自己按上下文补了一句「已处理」。

同一天还发生了另一起：一位使用者网络抖动，前端自动重试了上一次提交，同一个回合被执行了两遍。两次都留下了审批记录，两次都合规，钱退了两遍。

两次事故都不是模型能力问题。第一次是工具失败没有被如实说出来，第二次是重试没有幂等。专家协作要处理的就是这两件事：一次回合在什么条件下才允许开始，以及失败与挂起怎样被如实表达。

## 1. 协作页要接住什么

### 1.1 四件事共享一条会话流

专家协作（路由 `/copilot`）是业务使用者待得最久的地方，它承担四件事：

| 职责 | 表现 |
| --- | --- |
| 研判 | 与在岗伙伴问答，拿到带出处的结论 |
| 执行 | 调用技能、MCP、平台工具产出制品与动作 |
| 审核 | 高风险写操作转成待审事件，人批了才落地 |
| 交接 | 命中禁区或工具连续失败时移交给接管人并暂停写操作 |

四件事共享同一条会话流，不是四个页面。用户在一次对话里既可能要一份结论，也可能要它顺手把工单建了。这个形态带来一个直接后果：**同一个入口要足够快，关键动作却必须慢下来**。开头第二次事故，就是「快」压过了「只执行一次」。

### 1.2 实现位置的历史分裂

M02 的实现横跨两个目录，查代码时必须知道。

| 目录 | 内容 |
| --- | --- |
| `internal/copilot/`（约 1.6 万行） | 域逻辑与 façade：`service.go`（`Service` + `Deps` 门面）、`copilot_harness.go`、`copilot_react.go`、`copilot_plan.go`、`copilot_multi.go`、`copilot_live_stream.go`、`copilot_tools.go`、`copilot_thought.go`、`copilot_reflect.go`、`copilot_snapshot.go`、`copilot_evolve.go`、`copilot_ratelimit.go`、`copilot_turn_state.go`、`mcp_client.go`、`shell_tools.go`、`web_tools.go` |
| `internal/server/` | HTTP 路由仍在这里：`handlers_c.go`、`handlers_copilot_variants.go` |

后端 HTTP 路由只有一份，在 `server.go` 的 route switch 里。包内集成测试用的路由夹具（`internal/copilot/handler_test.go`）只在测试构建里存在。它历史上曾放在生产文件 `handler.go` 中，导致同一批路径有两处声明、需手工同步，已迁出。

### 1.3 谁在什么条件下能看到这个页面

`user` 是协作页的主要使用者，能与自己被授权的伙伴对话、派任务；`admin` 额外能做审批类动作；`auditor` 只能读，不参与协同。

伙伴本身也带可见性：只有已上岗的伙伴才在协作页可选，未通过上岗审核的伙伴在业务侧根本不可见。这条约束把「配置好的伙伴」和「能接活的伙伴」分开了，也避免了开头那种「一个没上线的东西被当成正式能力用」的事故。

## 2. 数据模型

### 2.1 会话、消息、回合三层

| 对象 | 标识 | 含义 |
| --- | --- | --- |
| 会话 | `conv-` 前缀 | 一段人机对话的容器 |
| 消息 | 挂在会话下 | 用户或助手的一条发言，助手消息携带 `feedback`、变体等信息 |
| 回合 | `correlationId` | 一次「发一条消息，得到完整回复」的执行单元，可取消、可回放、可挂起续跑 |

回合是最小的工作单元，因为可取消、可回放、可挂起这三个能力全都挂在回合上。重试幂等也挂在它上面：同一个 `correlationId` 重复提交，回放上一次的结果，不重新执行。

### 2.2 边界模式

伙伴在 `boundaryPolicy.capabilityModes` 上按 `(capabilityType, capabilityName)` 逐能力配置模式。

| 模式 | 含义 |
| --- | --- |
| `execute` | 直接执行 |
| `recommend` | 只建议，不执行 |
| `approval_required` | 强制要求人工审批，工具执行前挂起 |
| `prohibited` | 直接丢弃，不进入工具注册表 |

这套模式是零信任决策在协作页上的落地形式：不对整个伙伴设一个权限档位，而是逐能力决定。出厂伙伴 `de-office` 用它把 7 个 shell 工具（`bash`、`write_file`、`edit_file`、`execute_code`、`edit_notebook`、`agent`、`task_stop`）设为 `approval_required`，其余保持 `execute`。

### 2.3 上下文快照与幂等

| 机制 | 作用 | 落点 |
| --- | --- | --- |
| 上下文快照 | 按 `(corr, ws, conversationId)` 保存一次回合的上下文，用于回放 | `ContextSnapshots` → `collab.context_snapshots` |
| 幂等记录 | 同一 `correlationId` 重复提交时回放上次结果，而不是重跑一遍 | `CopilotIdempotency` → `platform.kv_documents` |

幂等存在的理由很实际：SSE 连接断了之后，前端往往会重试同一个回合。没有幂等，一次「确认」可能被执行两遍。

## 3. 调用链

### 3.1 流式回合的八道校验

`POST /api/copilot/conversations/{id}/stream`（SSE）的校验链：

| 序 | 检查 | 不通过 |
| --- | --- | --- |
| 1 | `content` 非空 | `BadRequest` |
| 2 | `correlationId` 缺失则 `Store.ID("corr")` 生成 | 无 |
| 3 | 岗位硬拒 `ShouldRefuse` | 直接 SSE `status=refused` |
| 4 | 限流 `allowCopilotTurn` | `E_RATE_LIMITED` |
| 5 | `copilot.ApplyContentSafety` | `E_ACCESS_WRITE_FORBIDDEN` |
| 6 | `evaluateZeroTrust` | `E_ZERO_TRUST_DENY` |
| 7 | `checkModelBudgetLocked` | `E_BUDGET_EXCEEDED` |
| 8 | 幂等命中则 `LoadIdempotentTurn` 回放 | 无 |

八道闸的顺序有讲究：便宜的检查在前，昂贵的在后。非空判断、ID 生成、硬拒判定都在本地；内容安全、零信任、预算查询需要访问上下文；幂等回放放最后，因为它要在前面所有检查都通过之后才决定这次是新跑还是回放。

第 3 步值得单独说：岗位硬拒不抛错，而是直接以 SSE `status=refused` 回给前端。用户看到的是伙伴明确拒绝，不是一个报错弹窗。拒绝与故障在界面上的表达不同，处置方式也不同。

### 3.2 ReAct 回合内部

回合主体委托 `internal/copilot/copilot_harness.go:20` 的 `runHarnessTurn`，按模式分派到 `runReactTurn`、`runPlanExecuteTurn`、`runMultiAgentTurn`。

ReAct 路径（`copilot_react.go:118`）的内部机制：

| 环节 | 口径 |
| --- | --- |
| 步数上限 | `reactMaxSteps = 10`；到达上限再喂一次 system 提醒，逼出最终回答 |
| bootstrap retrieve | 首轮自动跑 `knowledge.retrieve`，不依赖 LLM 主动调用；主路径已预检索时跳过 |
| 工具解析 | 支持 `<<<TOOL>>>…<<<END>>>` 与 `<name>{…}</name>` 两种块格式 |
| 工具注册 | `buildToolRegistry`（`copilot_tools.go:154`）：伙伴已装配能力、边界策略允许、本次会话勾选的交集；`prohibited` 直接丢弃；`approval_required` 强制置 `RequiresApproval` |
| 观察注入 | 上限 `reactToolObservationMaxRunes = 800` |
| 自动续跑 | 写工具成功后自动接一次 run 工具，避免只写不跑 |

首轮自动检索这条设计值得留意：检索不交给模型决定要不要调。模型可能压根不调，于是答案里就没有出处。首轮预检索把「有没有依据」从模型的自由度里拿走了。

### 3.3 SSE 事件协议

| 事件 | 说明 |
| --- | --- |
| `stage` | `memory`、`runtime`、`meter`；`memory` 可带 `provenance[{id,title,layer,score}]` |
| `route` | `mode`（direct、react、plan_exec、multi_agent）+ `policyLevel`、`policyId` |
| `agent` | 多智能体督导、委派、回执 |
| `plan`、`reflect`、`tool`、`delta` | 计划、反思、工具、增量文本 |
| `evolve` | Self-Evolution 候选（kind、status、title） |
| `awaiting` | 命中人工授权，回合挂起（由 M16 引入） |
| `done` | 含 `messageId`、`memoryProvenance`、`evolveCandidates` |

协议只增不改：新增 `awaiting` 事件类型，旧前端忽略未知事件即可。这条约定的代价写在 10.3：旧客户端会把挂起误判成超时。

## 4. 界面与操作路径

### 4.1 三栏布局

```mermaid
flowchart LR
    S[会话列表\nSessionsAside] --> C[对话区\nConversation]
    C --> X[上下文面板\nContextAside]
    C -.->|@ 引用 · 附件 · 命令插入| CP[Composer]
    C --> TB[工具调用组\nToolCallGroup]
    C --> AC[授权卡\nApprovalCard]
    C --> AF[制品卡\nArtifactCard]
    X --> CTX[岗位契约 · 技能/工具/流程\n检索与证据 KPI]

    style S fill:#f7efe6
    style C fill:#f7efe6
    style X fill:#f7efe6
    style AC fill:#f7efe6
```

前端状态分散在 `useCopilotController`、`useCopilotState`、`useCopilotEffects`、`useCopilotActions` 四个 hook 里，流式客户端是 `lib/copilot-stream.ts`，断线恢复是 `lib/pending-turn-recovery.ts`。

### 4.2 推理不进正文

这是协作页近期改动最多的一块，规则可以概括成一句话：内部推理不进入答复正文。

| 位置 | 改法 |
| --- | --- |
| `BubbleSplitter.ts` `extractThought` | reasoningSteps 只作结构化数据返回，不再把 `step.detail` 拼成正文 |
| 同上 `splitMessageIntoBubbles` | thought 片段 `content` 置空；叙述文本改挂 `thinking` 字段，由 `TurnThoughtPanel` 折叠展示 |
| `MessageBubble.tsx` | 助手头部拆成「身份（左）」与「状态、时间、审计（右）」两段 |
| `ToolCallRow.tsx` + `human-tool-name.ts` | 工具卡片显示「知识检索、记忆回忆、受控命令」等能力名；原始标识保留在展开明细里 |

答复正文走 markdown-it（CommonMark + GFM 全量），以 `html: false` 运行。原始 HTML 一律转义，链接 URL 走 markdown-it 自带的 `validateLink`，`javascript:` 之类协议不生成 `href`。

### 4.3 恢复、回放与反馈

| 能力 | 路径 | 说明 |
| --- | --- | --- |
| 断线恢复 | `GET /api/copilot/conversations/{id}/turns/{corr}/status` | 查回合状态，决定是续接还是重来 |
| 回放 | `GET .../turns/{corr}/replay` | 按 `(corr, ws, conversationId)` 查上下文快照；无快照报 `E_REPLAY_NOT_FOUND` |
| 取消回合 | `POST /api/copilot/conversations/{id}/cancel` | 缺 `correlationId` 报 `BadRequest` |
| 多分支变体 | `POST .../messages/{mid}/branch-active`、`GET .../messages/{mid}/variants` | 同一条消息可保留多个候选分支并切换 |
| 点赞点踩 | `POST .../messages/{mid}/feedback` | `kind` 为 like、dislike、none；like 与 dislike 生成自进化候选 |

点赞点踩落到 `EvolveCands`（`evolve_candidates`），`kind=none` 时删除 `target["feedback"]`。把「无反馈」和「取消反馈」区分开，而不是都当成没表态。

### 4.4 使用者关心的是会不会浪费时间

协作页是使用者每天打开的页面。平台方问「功能全不全」，使用者问「这东西会不会浪费我时间」。

三个设计直接影响第二问。

| 设计 | 对使用者的影响 |
| --- | --- |
| 多气泡回合 | 长回答拆成几段，看得清哪一段是结论、哪一段是过程 |
| 工具调用可视化 | 判断结果可不可信，不用盲信 |
| 上下文面板 | 知道它看了什么、依据是什么 |

第二个最关键。使用者对一次回答的信任，取决于能不能看到过程。把工具调用折叠起来只留结果，界面更干净，但使用者的选择只剩下全信或全不信两个极端。开头那句「已为您处理」之所以能骗过人，就是因为过程被折叠掉了。

企业场景下还要多看一层：使用者往往不是技术岗。客服关心话术能不能直接用，会计关心金额对不对，分析员关心依据是哪几份文件。平台提供的三栏结构覆盖了这三种需要，但交付物格式仍然由岗位配置决定，不是页面决定的。

### 4.5 反馈在企业里的用法

点赞点踩进入自进化候选，这个机制在企业里的用法有一个前提：反馈得有人处理。

| 反馈量级 | 可行的做法 |
| --- | --- |
| 零散 | 只做趋势观察，不进流程 |
| 稳定 | 定期看候选，挑有代表性的走发布审批 |
| 密集 | 建一条候选处理流程，指定谁看、多久处理一次 |

第三行是分水岭。反馈量一大而没有处理流程，候选会堆在那里，最后所有人都不看它。反馈机制失效的标志不是没有反馈，而是反馈不再带来任何变化。

企业还要注意一点：反馈来自使用者，使用者往往不知道平台的能力边界在哪。「它应该能查订单状态」这类反馈通常不是能力问题，是知识或接口没接。把这类反馈误当成改进提案，会让改进队列塞满本来该走集成流程的事。区分的办法是看反馈指向的是「说得不好」还是「做不到」：前者是改进，后者是建设。

## 5. 接口与落库

### 5.1 接口清单

| 方法与路径 | 用途 |
| --- | --- |
| `POST /api/copilot/conversations/{id}/stream` | 流式回合（SSE） |
| `POST /api/sessions` | 创建会话 |
| `GET /api/sessions`、`GET /api/conversations/{id}` | 会话列表与详情 |
| `POST /api/copilot/conversations/{id}/cancel` | 取消回合 |
| `GET .../turns/{corr}/status`、`GET .../turns/{corr}/replay` | 回合状态与回放 |
| `POST .../turns/{corr}/resume` | 挂起回合授权后同 run 续跑 |
| `POST .../messages/{mid}/feedback` | 点赞点踩，生成自进化候选 |
| `POST .../messages/{mid}/branch-active`、`GET .../messages/{mid}/variants` | 变体分支 |
| `GET /api/conversations/{id}/tasks` | 会话转任务（到 M03） |
| `POST /api/model-invoke`、`/api/model-invoke/stream` | 推理调用（经 M07 路由） |

### 5.2 落库集合

| store 集合 | PG 表 |
| --- | --- |
| `Messages` | `collab.messages`（kernel 表） |
| `Sessions` | `collab.sessions`（kernel 表） |
| `ContextSnapshots` | `collab.context_snapshots`（kernel 表） |
| `Conversations` | `platform.kv_documents` |
| `CopilotIdempotency` | `platform.kv_documents` |
| `EvolveCands` | `platform.kv_documents`（`evolve_candidates`） |
| `MemoryRecords` | `platform.kv_documents`（`memory_records`） |
| `Actions` | `platform.kv_documents`（`actions`） |

三个 kernel 表用整表 upsert，删除时同时清 legacy kv 副本；其余走增量 upsert。

## 6. 关键机制

### 6.1 工具类型矩阵

| 类型 | 实现位置 | 说明 |
| --- | --- | --- |
| 内置 | `copilot_tools.go:209` | `knowledge.retrieve`、`memory.recall`、`skill.read`、`time.now`、`todo_write`、`ask_user_question`、`structured_output` |
| Shell | `internal/copilot/shell_tools.go` | 受控读写、搜索、exec，经 workspace 白名单、exec 白名单、audit 留痕 |
| Web | `internal/copilot/web_tools.go` | 搜索、抓取 |
| Skill | `internal/copilot/skill_artifacts_helpers.go` | 脚本在 `qzda-sandbox` 执行，产物经 `/api/skill-artifacts/` |
| MCP | `internal/copilot/mcp_client.go` | JSON-RPC 2.0 over stdio 或 http |
| Chart | `internal/copilot/chart_artifacts.go` | 结构化数据转 SVG 或 markdown table |
| computer-use | `internal/copilot/` | playwright 后端，需 chromium binary（可选） |

### 6.2 能力契约在调用前校验

M16 给协作页补上了能力契约：工具参数在执行前校验，参数不合法不执行，而是回结构化错误让模型自纠（`Permission: contract_invalid`）。

| 落点 | 说明 |
| --- | --- |
| 伙伴载荷 `capabilityContracts` | 详情页可见每个已装配能力要什么参数 |
| `ValidateContractArgs` | 挂在 `authorizeToolCall` 上，执行前校验 |
| 上岗闸门 | 平台内置能力的疑似拼写错误（如 `knowlege.retrieve`）拒绝上岗，错误码 `E_CAPABILITY_CONTRACT_MISSING`；CMDB 与企业自带工具不拦 |

### 6.3 上下文工程

| 手段 | 口径 | 落点 |
| --- | --- | --- |
| 会话压缩 | 历史超过 48 条时压成摘要，原始消息一条不删 | `copilot_compact.go` |
| 上下文卸载 | 大结果落 `agent_artifacts`，上下文只留引用，可用 `artifact.read` 取回 | `copilot_offload.go` |
| 待办回注 | `todo_write` 的待办回到下一轮 system prompt | `copilot_tools.go:444` |
| 轮内并行 | 一轮内多个工具并发执行，治理闸不变 | `copilot_react_tools.go:116` |

压缩与卸载是两种不同的省上下文手段：压缩减少历史条数，卸载减少单条体积。前者是不可逆的信息损失（尽管原始消息仍在），后者是可逆的引用替换。

## 7. 护栏与异常处理

### 7.1 高风险门禁与双签

高风险写操作需双签与零信任决策后才落地。执行顺序是内容安全、零信任、预算、执行；命中人工授权时回合以 `awaiting` 挂起（SSE 新事件），批准后通过 `POST /api/copilot/conversations/{cid}/turns/{corr}/resume` 在同一个 run 上续跑。

### 7.2 fail-closed 的三处体现

| 场景 | 行为 |
| --- | --- |
| 未知或未挂执行器的工具 | 返回 `status=unavailable`，不伪造 success |
| RAG sidecar 不可达 | 降级为已发布语料的关键词匹配，并在响应中标记 `degraded: true` |
| 旁路生成 office 产物 | 禁止。docx、pptx、pdf 必须由 skill 脚本产出 |

第一条是这类系统最容易犯的错误：工具没配好时返回一句「已完成」，用户会以为事情做完了。返回 `unavailable` 至少让用户知道还得自己去办。开头那句「已为您处理」正是这条底线没守住的结果。

### 7.3 错误码

`E_BAD_REQUEST`、`E_NOT_FOUND`、`E_UNAUTHORIZED`、`E_RATE_LIMITED`、`E_ZERO_TRUST_DENY`、`E_ACCESS_WRITE_FORBIDDEN`、`E_REPLAY_NOT_FOUND`、`E_WORKSPACE_SCOPE`、`E_ADMIN_REQUIRED`、`E_MEMORY_WRITE_FORBIDDEN`、`E_BUDGET_EXCEEDED`。

## 8. 量化指标

### 8.1 回合级指标

| 指标 | 口径 |
| --- | --- |
| ReAct 步数上限 | 10 步（达上限后追加一次 system 提醒） |
| 工具观察注入上限 | 800 runes |
| 会话压缩触发阈值 | 历史消息超过 48 条 |
| 上下文窗口占用 | 协作页右侧面板可视化展示 |
| 推理档位 | 省、标准、深 |
| 能力调用数 | 回放与审计视图可见 |
| 挂起与续跑 | 命中人工授权时回合 `awaiting`，批准后同 run 续跑 |
| 记忆写入判定 | 有工具调用、会话消息不超过 2 条、消息数能被 4 整除、文本不少于 400 字，任一成立即写 |

### 8.2 规模口径

| 项 | 口径 |
| --- | --- |
| 后端实现规模 | `internal/copilot/` 约 1.6 万行 |
| 路由分布 | `internal/server/handlers_c.go` 与 `handlers_copilot_variants.go` |
| 内置工具数 | 7 个 |
| 回合模式数 | 4 种（direct、react、plan_exec、multi_agent） |
| 边界模式数 | 4 种（execute、recommend、approval_required、prohibited） |
| 前端 hook 数 | 4 个（Controller、State、Effects、Actions） |
| 落库集合数 | 8 个（其中 3 个走 kernel 表） |

## 9. 与其它模块的关系

### 9.1 依赖矩阵

| 方向 | 模块 | 关系 |
| --- | --- | --- |
| 依赖 | M05 数字伙伴 | 选用的在岗伙伴、边界模式、是否硬拒 |
| 依赖 | M07 模型服务 | 路由与推理调用 |
| 依赖 | M08 知识中心 | 知识检索 |
| 依赖 | M09 技能中心 | 技能与工具执行 |
| 依赖 | M10 记忆中心 | 记忆召回与回合后写入 |
| 依赖 | M13、M14 | 访问控制与零信任决策 |
| 被依赖 | M03 任务中心 | 会话转任务 |
| 被依赖 | M15 审计中心 | 证据回写 |
| 被依赖 | M01 运营总览 | 协作数 live-aggregate |
| 被依赖 | M16 | 工具调用、上下文工程、挂起续跑、轨迹评估 |

### 9.2 一次回合的时序

```mermaid
sequenceDiagram
    autonumber
    participant UI as 协作页
    participant S as server route switch
    participant Cop as internal/copilot
    participant Store as store
    participant SK as qzda-sandbox
    participant PG as PostgreSQL

    UI->>S: POST /stream（SSE）· content · correlationId
    S->>Cop: 八道校验
    Cop->>Cop: 内容安全 → 零信任 → 预算
    Cop->>Store: LoadIdempotentTurn
    alt 幂等命中
        Cop-->>UI: 回放上次结果
    else 新回合
        Cop->>Cop: runHarnessTurn → runReactTurn
        Cop->>Store: 解析已发布能力 · 建工具注册表
        Cop->>PG: 首轮 knowledge.retrieve
        Cop-->>UI: stage / route / delta / tool
        opt 调用技能
            Cop->>SK: POST /v1/execute
            SK-->>Cop: SkillResult · 制品
        end
        Cop->>Store: 写消息 + 会话 + 快照
        Cop-->>UI: done
        Cop--)Store: 回合后记忆写入
    end
```

## 10. 落地反思

### 10.1 协作页成立的前提

三条前提同时成立，协作页才配得上「受控协同」。每个回合都有稳定的 `correlationId`；工具失败如实返回而不是补一句「已完成」；高风险动作停下来之后能在同一个 run 上续跑。

第一条支撑幂等与回放，第二条支撑使用者对结果的判断，第三条支撑审批不会逼人绕过。开头两次事故各对应其中一条：第二次是 `correlationId` 没被用于去重，第一次是工具失败没有如实表达。

### 10.2 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做任务管理：会话结论要落成任务才有后续流转 | M03 任务中心 | 一次很有价值的对话，如果没人转任务，就停在对话里 |
| 不做权限判定与审批：挂起之后谁能批、批了怎么放行 | M13 访问控制 | 协作层只保证停下来，停得对不对由策略层决定 |
| 不做记忆取舍：写不写由 `ShouldIngestTurnMemory` 判定，写什么归记忆中心 | M10 记忆中心 | 判定规则一变，历史会话的召回质量跟着变 |
| 不做工具执行：工具在沙箱里跑 | M09 技能中心与 `qzda-sandbox` | 沙箱不可用时会话仍能继续，只是所有工具都调不通 |
| 不做模型路由：用哪个模型来自已发布的路由策略 | M07 模型服务 | 换模型不需要改代码，但换完的效果要另找地方看 |

### 10.3 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| RAG 降级只标不告警 | sidecar 不可达时退回关键词匹配，响应带 `degraded: true` | 不读响应体的调用方看不出召回质量已变 |
| ReAct 步数是常量 | 上限 10 步，到点即结束 | 复杂任务被截断时，用户看到的是「答完了」而不是「没跑完」 |
| 推理不进正文 | 中间判断不展示 | 结论错了只能从轨迹里回看，页面本身不解释怎么想的 |
| 旧客户端忽略新事件 | SSE 协议只增不改 | 把 `awaiting` 当成还在跑，挂起的回合被误判为超时 |

降级与限流按 fail-open 处理：会话尽量继续，把异常写进响应体。这与写路径的 fail-closed 正好相反。读的能力可以打折，写的能力不能。

### 10.4 一次真实回看

那两起事故之后，协作页补了两处。工具执行器缺失时返回 `unavailable`，界面显示「这项能力当前不可用」，不再生成一句像样的完成语。回合入口强制带 `correlationId`，前端重试走同一 ID，命中幂等直接回放。

改动都不大，改变的是使用者的判断方式：以前只能看回答像不像真的，现在能看工具到底有没有跑、这次是不是重放。**协作页的价值不在回答多流畅，在它把「做过什么」和「没做成什么」都摊开给人看。**

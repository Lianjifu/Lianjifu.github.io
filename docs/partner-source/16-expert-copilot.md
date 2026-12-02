# 模块 03 · 专家协作

> 本章拆解专家协作页的流式回合：八道校验如何串成一道闸、ReAct 内部如何装配工具与观察、SSE 事件协议怎样把一次执行过程摊开给人看，以及断线恢复与回放凭什么可用。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 协作页的职责、实现位置的分裂 | 3 节 |
| 2 | 核心概念与数据模型 | 会话 / 消息 / 回合、边界模式、快照与幂等 | 3 节 |
| 3 | 关键调用链 | 八道校验、ReAct 内部、SSE 事件协议 | 3 节 |
| 4 | 界面与操作路径 | 三栏布局、呈现规则、恢复与回放 | 3 节 |
| 5 | 接口与落库 | 接口清单、持久化集合 | 2 节 |
| 6 | 关键机制详解 | 工具类型矩阵、能力契约、上下文工程 | 3 节 |
| 7 | 护栏与异常处理 | 高风险门禁、fail-closed 边界、错误码 | 3 节 |
| 8 | 量化指标 | 回合级指标与规模口径 | 2 节 |
| 9 | 与其它模块的关系 | 依赖矩阵与回合时序 | 2 节 |
| 10 | 不做的事与已知限制 | 越界清单、已知限制与阅读导航 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart LR
    A["1 模块定位与边界"] --> B["2 核心概念与数据模型"]
    B --> C["3 关键调用链"]
    C --> D["4 界面与操作路径"]
    D --> E["5 接口与落库"]
    E --> F["6 关键机制详解"]
    F --> G["7 护栏与异常处理"]
    G --> H["8 量化指标"]
    H --> I["9 与其它模块的关系"]
    I --> J["10 不做的事与已知限制"]
```

### 0.2 阅读路径建议

协作页是整个平台交互最重的一页，但它的**执行路径是单线的**：一条消息进来，经过校验、规划、工具执行、门禁，最后落地成一组可审计的记录。本章按这条线走，第 3 章是最核心的部分。

---

## 1. 模块定位与边界

### 1.1 协作页要完成的四件事

专家协作（路由 `/copilot`）是业务使用者真正待得最久的地方。它承担四件事：

| 职责 | 表现 |
| --- | --- |
| 研判 | 与在岗伙伴问答，拿到带出处的结论 |
| 执行 | 调用技能 / MCP / 平台工具产出制品与动作 |
| 审核 | 高风险写操作转成待审事件，人批了才落地 |
| 交接 | 命中禁区或工具连续失败时移交给接管人并暂停写操作 |

这四件事共享同一条会话流，而不是四个页面。用户在一次对话里既可能要一份结论，也可能要它顺手把工单建了。

### 1.2 实现位置的历史分裂

M02 的实现横跨两个目录，这一点在查代码时必须知道：

| 目录 | 内容 |
| --- | --- |
| `internal/copilot/`（约 1.6 万行） | 域逻辑与 façade：`service.go`（`Service` + `Deps` 门面）、`copilot_harness.go`、`copilot_react.go`、`copilot_plan.go`、`copilot_multi.go`、`copilot_live_stream.go`、`copilot_tools.go`、`copilot_thought.go`、`copilot_reflect.go`、`copilot_snapshot.go`、`copilot_evolve.go`、`copilot_ratelimit.go`、`copilot_turn_state.go`、`mcp_client.go`、`shell_tools.go`、`web_tools.go` |
| `internal/server/` | **HTTP 路由仍在这里**：`handlers_c.go`、`handlers_copilot_variants.go` |

后端 HTTP 路由只有一份，在 `server.go` 的 route switch 里。包内集成测试用的路由夹具（`internal/copilot/handler_test.go`）只在测试构建里存在——它历史上曾放在生产文件 `handler.go` 中，导致同一批路径有两处声明、需手工同步，已迁出。

### 1.3 角色可见性

`user` 是协作页的主要使用者，能与自己被授权的伙伴对话、派任务；`admin` 额外能做审批类动作；`auditor` 只能读，不参与协同。伙伴本身也带可见性——只有**已上岗**的伙伴才在协作页可选，未通过上岗审核的伙伴在业务侧根本不可见。

---

## 2. 核心概念与数据模型

### 2.1 会话、消息、回合三层

| 对象 | 标识 | 含义 |
| --- | --- | --- |
| 会话 | `conv-` 前缀 | 一段人机对话的容器 |
| 消息 | 挂在会话下 | 用户或助手的一条发言，助手消息携带 `feedback`、变体等信息 |
| 回合 | `correlationId` | 一次「发一条消息 → 得到完整回复」的执行单元，可取消、可回放、可挂起续跑 |

回合是最小的工作单元，因为可取消、可回放、可挂起这三个能力全都挂在回合上。

### 2.2 边界模式：同一能力的四种处置

伙伴在 `boundaryPolicy.capabilityModes` 上按 `(capabilityType, capabilityName)` 逐能力配置模式：

| 模式 | 含义 |
| --- | --- |
| `execute` | 直接执行 |
| `recommend` | 只建议，不执行 |
| `approval_required` | 强制要求人工审批，工具执行前挂起 |
| `prohibited` | 直接丢弃，不进入工具注册表 |

这套模式是「零信任决策」在协作页上的落地形式：不是对整个伙伴设一个权限档位，而是**逐能力**决定。出厂伙伴 `de-office` 就用它把 7 个 shell 工具（`bash`、`write_file`、`edit_file`、`execute_code`、`edit_notebook`、`agent`、`task_stop`）设为 `approval_required`，其余保持 `execute`。

### 2.3 上下文快照与幂等

| 机制 | 作用 | 落点 |
| --- | --- | --- |
| 上下文快照 | 按 `(corr, ws, conversationId)` 保存一次回合的上下文，用于回放 | `ContextSnapshots` → `collab.context_snapshots` |
| 幂等记录 | 同一 `correlationId` 重复提交时回放上次结果，而不是重跑一遍 | `CopilotIdempotency` → `platform.kv_documents` |

幂等存在的理由很实际：SSE 连接断了之后，前端往往会重试同一个回合。没有幂等的话，一次「确认」可能被执行两遍。

---

## 3. 关键调用链

### 3.1 流式回合的八道校验

`POST /api/copilot/conversations/{id}/stream`（SSE）的校验链：

| 序 | 检查 | 不通过 |
| --- | --- | --- |
| 1 | `content` 非空 | `BadRequest` |
| 2 | `correlationId` 缺失则 `Store.ID("corr")` 生成 | — |
| 3 | 岗位硬拒 `ShouldRefuse` | 直接 SSE `status=refused` |
| 4 | 限流 `allowCopilotTurn` | `E_RATE_LIMITED` |
| 5 | `copilot.ApplyContentSafety` | `E_ACCESS_WRITE_FORBIDDEN` |
| 6 | `evaluateZeroTrust` | `E_ZERO_TRUST_DENY` |
| 7 | `checkModelBudgetLocked` | `E_BUDGET_EXCEEDED` |
| 8 | 幂等命中 → `LoadIdempotentTurn` 回放 | — |

八道闸的顺序是有讲究的：**便宜的检查在前，昂贵的在后**。非空判断、ID 生成、硬拒判定都在本地；内容安全、零信任、预算查询需要访问上下文；而幂等回放放最后，因为它要在前面所有检查都通过之后才决定「这次是新跑还是回放」。

第 3 步值得单独说：岗位硬拒不抛错，而是直接以 SSE `status=refused` 回给前端。这是「拒绝」而不是「故障」——用户看到的是伙伴明确拒绝，而不是一个报错弹窗。

### 3.2 ReAct 回合内部

回合主体委托 `internal/copilot/copilot_harness.go:20` `runHarnessTurn`，按模式分派到 `runReactTurn` / `runPlanExecuteTurn` / `runMultiAgentTurn`。

ReAct 路径（`copilot_react.go:118`）的内部机制：

| 环节 | 口径 |
| --- | --- |
| 步数上限 | `reactMaxSteps = 10`；到达上限再喂一次 system 提醒，逼出最终回答 |
| bootstrap retrieve | 首轮自动跑 `knowledge.retrieve`，不依赖 LLM 主动调用；主路径已预检索时跳过 |
| 工具解析 | 支持 `<<<TOOL>>>…<<<END>>>` 与 `<name>{…}</name>` 两种块格式 |
| 工具注册 | `buildToolRegistry`（`copilot_tools.go:154`）：伙伴已装配能力 ∩ 边界策略允许 ∩ 本次会话勾选；`prohibited` 直接丢弃；`approval_required` 强制置 `RequiresApproval` |
| 观察注入 | 上限 `reactToolObservationMaxRunes = 800` |
| 自动续跑 | 写工具成功后自动接一次 run 工具，避免「只写不跑」 |

「首轮自动检索」这条设计值得留意：检索不交给模型决定要不要调。模型可能压根不调，于是答案里就没有出处。首轮预检索把「有没有依据」从模型的自由度里拿走了。

### 3.3 SSE 事件协议

| 事件 | 说明 |
| --- | --- |
| `stage` | `memory` / `runtime` / `meter`；`memory` 可带 `provenance[{id,title,layer,score}]` |
| `route` | `mode`（direct / react / plan_exec / multi_agent）+ `policyLevel` / `policyId` |
| `agent` | 多智能体督导 / 委派 / 回执 |
| `plan` / `reflect` / `tool` / `delta` | 计划、反思、工具、增量文本 |
| `evolve` | Self-Evolution 候选（kind / status / title） |
| `awaiting` | 命中人工授权，回合挂起（由 M16 引入） |
| `done` | 含 `messageId`、`memoryProvenance`、`evolveCandidates` |

协议只增不改：新增 `awaiting` 事件类型，旧前端忽略未知事件即可。

---

## 4. 界面与操作路径

### 4.1 三栏布局

```mermaid
flowchart LR
    S["会话列表\nSessionsAside"] --> C["对话区\nConversation"]
    C --> X["上下文面板\nContextAside"]
    C -.->|"@ 引用 · 附件 · 命令插入"| CP["Composer"]
    C --> TB["工具调用组\nToolCallGroup"]
    C --> AC["授权卡\nApprovalCard"]
    C --> AF["制品卡\nArtifactCard"]
    X --> CTX["岗位契约 · 技能/工具/流程\n检索与证据 KPI"]

    style S fill:#f7efe6
    style C fill:#f7efe6
    style X fill:#f7efe6
    style AC fill:#f7efe6
```

前端状态分散在 `useCopilotController` / `useCopilotState` / `useCopilotEffects` / `useCopilotActions` 四个 hook 里，流式客户端是 `lib/copilot-stream.ts`，断线恢复是 `lib/pending-turn-recovery.ts`。

### 4.2 呈现规则：推理不进正文

这是协作页近期改动最多的一块，规则可以概括成一句话：**内部推理不进入答复正文**。

| 位置 | 改法 |
| --- | --- |
| `BubbleSplitter.ts` `extractThought` | reasoningSteps 只作结构化数据返回，不再把 `step.detail` 拼成正文 |
| 同上 `splitMessageIntoBubbles` | thought 片段 `content` 置空；叙述文本改挂 `thinking` 字段，由 `TurnThoughtPanel` 折叠展示 |
| `MessageBubble.tsx` | 助手头部拆成「身份（左）/ 状态·时间·审计（右）」两段 |
| `ToolCallRow.tsx` + `human-tool-name.ts` | 工具卡片显示「知识检索 / 记忆回忆 / 受控命令」等能力名；原始标识保留在展开明细里 |

答复正文走 **markdown-it**（CommonMark + GFM 全量），以 `html: false` 运行——原始 HTML 一律转义，链接 URL 走 markdown-it 自带的 `validateLink`，`javascript:` 之类协议不生成 `href`。

### 4.3 恢复、回放与反馈

| 能力 | 路径 | 说明 |
| --- | --- | --- |
| 断线恢复 | `GET /api/copilot/conversations/{id}/turns/{corr}/status` | 查回合状态，决定是续接还是重来 |
| 回放 | `GET .../turns/{corr}/replay` | 按 `(corr, ws, conversationId)` 查上下文快照；无快照 → `E_REPLAY_NOT_FOUND` |
| 取消回合 | `POST /api/copilot/conversations/{id}/cancel` | 缺 `correlationId` → `BadRequest` |
| 多分支变体 | `POST .../messages/{mid}/branch-active` · `GET .../messages/{mid}/variants` | 同一条消息可保留多个候选分支并切换 |
| 点赞点踩 | `POST .../messages/{mid}/feedback` | `kind ∈ {like, dislike, none}`；like / dislike 生成自进化候选 |

点赞点踩落到 `EvolveCands`（`evolve_candidates`），`kind=none` 时删除 `target["feedback"]`——把「无反馈」和「取消反馈」区分开，而不是都当成没表态。

### 4.4 企业里的日常使用

协作页是使用者每天打开的页面。企业关心的问题和平台员关心的问题不一样：平台员问「功能全不全」，使用者问「这东西会不会浪费我时间」。

三个设计直接影响第二问：

| 设计 | 对使用者的影响 |
| --- | --- |
| 多气泡回合 | 长回答拆成几段，看得清哪一段是结论、哪一段是过程 |
| 工具调用可视化 | 判断结果可不可信，不用盲信 |
| 上下文面板 | 知道它看了什么、依据是什么 |

第二个最关键。使用者对一次回答的信任，取决于能不能看到过程。**把工具调用折叠起来只留结果，界面更干净，但使用者的选择只剩下全信或全不信两个极端。**

企业场景下还要多看一层：**使用者往往不是技术岗。** 一个客服、一名会计、一次分析员，看到的是同一个页面，但他们判断结果的方式不同——客服关心话术能不能直接用，会计关心金额对不对，分析员关心依据是哪几份文件。平台提供的三栏结构（对话 / 能力调用 / 上下文）覆盖了这三种需要，但**交付物格式仍然是岗位配置决定的**，不是页面决定的。

### 4.5 反馈在企业里的用法

点赞点踩落到 `EvolveCands`，进入自进化候选。这个机制在企业里的用法有一个前提：**反馈得有人处理。**

| 反馈量级 | 可行的做法 |
| --- | --- |
| 零散 | 只做趋势观察，不进流程 |
| 稳定 | 定期看候选，挑有代表性的走发布审批 |
| 密集 | 建一条候选处理流程，指定谁看、多久处理一次 |

第三行是分水岭。反馈量一大而没有处理流程，候选会堆在那里，**最后所有人都不看它**。反馈机制失效的标志不是没有反馈，而是反馈不再带来任何变化。

企业还要注意一点：反馈来自使用者，使用者往往不知道平台的能力边界在哪。**「它应该能查订单状态」这类反馈通常不是能力问题，是知识或接口没接。** 把这类反馈误当成改进提案，会让改进队列塞满本来该走集成流程的事。区分的办法是看反馈指向的是「说得不好」还是「做不到」——前者是改进，后者是建设。

---

## 5. 接口与落库

### 5.1 接口清单

| 方法与路径 | 用途 |
| --- | --- |
| `POST /api/copilot/conversations/{id}/stream` | 流式回合（SSE） |
| `POST /api/sessions` | 创建会话 |
| `GET /api/sessions` · `GET /api/conversations/{id}` | 会话列表与详情 |
| `POST /api/copilot/conversations/{id}/cancel` | 取消回合 |
| `GET .../turns/{corr}/status` · `GET .../turns/{corr}/replay` | 回合状态与回放 |
| `POST .../turns/{corr}/resume` | 挂起回合授权后同 run 续跑 |
| `POST .../messages/{mid}/feedback` | 点赞点踩 → 自进化候选 |
| `POST .../messages/{mid}/branch-active` · `GET .../messages/{mid}/variants` | 变体分支 |
| `GET /api/conversations/{id}/tasks` | 会话转任务（到 M03） |
| `POST /api/model-invoke` · `/api/model-invoke/stream` | 推理调用（经 M07 路由） |

### 5.2 落库集合

| store 集合 | PG 表 |
| --- | --- |
| `Messages` | **`collab.messages`**（kernel 表） |
| `Sessions` | **`collab.sessions`**（kernel 表） |
| `ContextSnapshots` | **`collab.context_snapshots`**（kernel 表） |
| `Conversations` | `platform.kv_documents` |
| `CopilotIdempotency` | `platform.kv_documents` |
| `EvolveCands` | `platform.kv_documents`（`evolve_candidates`） |
| `MemoryRecords` | `platform.kv_documents`（`memory_records`） |
| `Actions` | `platform.kv_documents`（`actions`） |

三个 kernel 表用整表 upsert，删除同时清 legacy kv 副本；其余走增量 upsert。

---

## 6. 关键机制详解

### 6.1 工具类型矩阵

| 类型 | 实现位置 | 说明 |
| --- | --- | --- |
| 内置 | `copilot_tools.go:209` | `knowledge.retrieve` · `memory.recall` · `skill.read` · `time.now` · `todo_write` · `ask_user_question` · `structured_output` |
| Shell | `internal/copilot/shell_tools.go` | 受控读写 / 搜索 / exec，经 workspace 白名单 + exec 白名单 + audit 留痕 |
| Web | `internal/copilot/web_tools.go` | 搜索 / 抓取 |
| Skill | `internal/copilot/skill_artifacts_helpers.go` | 脚本在 `qzda-sandbox` 执行，产物经 `/api/skill-artifacts/` |
| MCP | `internal/copilot/mcp_client.go` | JSON-RPC 2.0 over stdio / http |
| Chart | `internal/copilot/chart_artifacts.go` | 结构化数据 → SVG / markdown table |
| computer-use | `internal/copilot/` | playwright 后端，需 chromium binary（可选） |

### 6.2 能力契约：调用前校验

M16 给协作页补上了**能力契约**：工具参数在执行前校验，参数不合法**不执行**，而是回结构化错误让模型自纠（`Permission: contract_invalid`）。

| 落点 | 说明 |
| --- | --- |
| 伙伴载荷 `capabilityContracts` | 详情页可见每个已装配能力要什么参数 |
| `ValidateContractArgs` | 挂在 `authorizeToolCall` 上，执行前校验 |
| 上岗闸门 | 平台内置能力的疑似拼写错误（如 `knowlege.retrieve`）拒绝上岗，错误码 `E_CAPABILITY_CONTRACT_MISSING`；CMDB / 企业自带工具不拦 |

### 6.3 上下文工程

| 手段 | 口径 | 落点 |
| --- | --- | --- |
| 会话压缩 | 历史超过 48 条时压成摘要，**原始消息一条不删** | `copilot_compact.go` |
| 上下文卸载 | 大结果落 `agent_artifacts`，上下文只留引用，可用 `artifact.read` 取回 | `copilot_offload.go` |
| 待办回注 | `todo_write` 的待办回到下一轮 system prompt | `copilot_tools.go:444` |
| 轮内并行 | 一轮内多个工具并发执行，治理闸不变 | `copilot_react_tools.go:116` |

压缩与卸载是两种不同的省上下文手段：压缩**减少历史条数**，卸载**减少单条体积**。前者是不可逆的信息损失（尽管原始消息仍在），后者是可逆的引用替换。

---

## 7. 护栏与异常处理

### 7.1 高风险门禁与双签

高风险写操作需双签 + 零信任决策后才落地。执行顺序是：内容安全 → 零信任 → 预算 → 执行；命中人工授权时回合以 `awaiting` 挂起（SSE 新事件），批准后通过 `POST /api/copilot/conversations/{cid}/turns/{corr}/resume` 在**同一个 run** 上续跑。

### 7.2 fail-closed 的两处体现

| 场景 | 行为 |
| --- | --- |
| 未知或未挂执行器的工具 | 返回 `status=unavailable`，**而非伪造 success** |
| RAG sidecar 不可达 | 降级为已发布语料的关键词匹配，并在响应中标记 `degraded: true` |
| 旁路生成 office 产物 | **禁止**——docx / pptx / pdf 必须由 skill 脚本产出 |

第一条是这类系统最容易犯的错误：工具没配好时返回一句「已完成」，用户会以为事情做完了。返回 `unavailable` 至少让用户知道还得自己去办。

### 7.3 错误码

`E_BAD_REQUEST` · `E_NOT_FOUND` · `E_UNAUTHORIZED` · `E_RATE_LIMITED` · `E_ZERO_TRUST_DENY` · `E_ACCESS_WRITE_FORBIDDEN` · `E_REPLAY_NOT_FOUND` · `E_WORKSPACE_SCOPE` · `E_ADMIN_REQUIRED` · `E_MEMORY_WRITE_FORBIDDEN` · `E_BUDGET_EXCEEDED`。

---

## 8. 量化指标

### 8.1 回合级指标

| 指标 | 口径 |
| --- | --- |
| ReAct 步数上限 | 10 步（达上限后追加一次 system 提醒） |
| 工具观察注入上限 | 800 runes |
| 会话压缩触发阈值 | 历史消息 > 48 条 |
| 上下文窗口占用 | 协作页右侧面板可视化展示 |
| 推理档位 | 省 / 标准 / 深 |
| 能力调用数 | 回放 / 审计视图可见 |
| 挂起与续跑 | 命中人工授权时回合 `awaiting`，批准后同 run 续跑 |
| 记忆写入判定 | 有工具调用 / 会话消息 ≤2 条 / 消息数 %4 == 0 / 文本 ≥400 字，任一成立即写 |

### 8.2 规模口径

| 项 | 口径 |
| --- | --- |
| 后端实现规模 | `internal/copilot/` 约 1.6 万行 |
| 路由分布 | `internal/server/handlers_c.go` + `handlers_copilot_variants.go` |
| 内置工具数 | 7 个 |
| 回合模式数 | 4 种（direct / react / plan_exec / multi_agent） |
| 边界模式数 | 4 种（execute / recommend / approval_required / prohibited） |
| 前端 hook 数 | 4 个（Controller / State / Effects / Actions） |
| 落库集合数 | 8 个（其中 3 个走 kernel 表） |

---

## 9. 与其它模块的关系

### 9.1 依赖矩阵

| 方向 | 模块 | 关系 |
| --- | --- | --- |
| 依赖 | M05 数字伙伴 | 选用的在岗伙伴、边界模式、是否硬拒 |
| 依赖 | M07 模型服务 | 路由与推理调用 |
| 依赖 | M08 知识中心 | 知识检索 |
| 依赖 | M09 技能中心 | 技能与工具执行 |
| 依赖 | M10 记忆中心 | 记忆召回与回合后写入 |
| 依赖 | M13 / M14 | 访问控制与零信任决策 |
| 被依赖 | M03 任务中心 | 会话转任务 |
| 被依赖 | M15 审计中心 | 证据回写 |
| 被依赖 | M01 运营总览 | 协作数 live-aggregate |
| 被依赖 | M16 | 工具调用 / 上下文工程 / 挂起续跑 / 轨迹评估 |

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

---

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做任务管理：会话结论要落成任务才有后续流转 | M03 任务中心 | 一次很有价值的对话，如果没人转任务，就停在对话里 |
| 不做权限判定与审批：挂起之后谁能批、批了怎么放行 | M13 访问控制 | 协作层只保证「停下来」，停得对不对由策略层决定 |
| 不做记忆取舍：写不写由 `ShouldIngestTurnMemory` 判定，写什么归记忆中心 | M10 记忆中心 | 判定规则一变，历史会话的召回质量跟着变 |
| 不做工具执行：工具在沙箱里跑 | M09 技能中心 + `qzda-sandbox` | 沙箱不可用时会话仍能继续，只是所有工具都调不通 |
| 不做模型路由：用哪个模型来自已发布的路由策略 | M07 模型服务 | 换模型不需要改代码，但换完的效果要另找地方看 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| RAG 降级只标不告警 | sidecar 不可达时退回关键词匹配，响应带 `degraded: true` | 不读响应体的调用方看不出召回质量已变 |
| ReAct 步数是常量 | 上限 10 步，到点即结束 | 复杂任务被截断时，用户看到的是「答完了」而不是「没跑完」 |
| 推理不进正文 | 中间判断不展示 | 结论错了只能从轨迹里回看，页面本身不解释怎么想的 |
| 旧客户端忽略新事件 | SSE 协议只增不改 | 把 `awaiting` 当成还在跑，挂起的回合被误判为超时 |

降级与限流都按 fail-open 的思路处理——会话尽量继续，把异常写进响应体。这与写路径的 fail-closed 正好相反：**读的能力可以打折，写的能力不能。**

### 10.3 阅读导航

下一章进入 **模块 04 · 任务中心**，讲协作回合与外部事件如何被任务化、任务如何流转与被审批。本章的「会话转任务」在下一章有完整链路。

相关阅读：

- [企智搭 · 数字伙伴产品设计手记](/categories/digital-partner/)
- [业务 09 · 受控协同](/2026/12/03/partner-09-controlled-collaboration/)——协作段的业务视角
- [模块 01 · 总体架构](/2026/12/05/partner-14-overall-architecture/)——统一入口与写路径约定

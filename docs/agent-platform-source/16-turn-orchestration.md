# 模块 16 · 会话与轮次编排实现

> 一次对话请求进入之后，平台先把它归一化成身份与幂等键，再排队、认领、执行、落库、投递。这一篇讲这条链路上的四个门面、入站幂等与排队的具体机制。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 应用层的四个门面 | 各管什么 · 契约层放在哪 · 契约的形态 | 3 节 |
| 2 | 一次轮次的链路 | 六个阶段 · 落库先于投递 | 2 节 |
| 3 | 入站幂等 | 去重表 · 四种键的派生 · 原子认领 | 3 节 |
| 4 | 排队 | 深度与等待上限 · 原子状态迁移 · 队列满时的行为 · 长任务的落点 | 6 节 |
| 5 | 数据模型 | 七张表 · 两列已退役 | 2 节 |
| 6 | 已知限制 | 四处 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart LR
    A["1 应用层的四个门面"] --> B["2 一次轮次的链路"]
    B --> C["3 入站幂等"]
    C --> D["4 排队"]
    D --> E["5 数据模型"]
    E --> F["6 已知限制"]
```

---

## 1. 应用层的四个门面

### 1.1 各管什么

`backend/modules/agent_runtime/src/qzdap/modules/agent_runtime/application/` 下有四个服务门面：

| 门面 | 职责 |
| --- | --- |
| `CopilotSessionService` | 会话编排：认领、幂等、取消、审批合在一起 |
| `TurnEntryService` | 跑一轮的入口：读会话、读历史、读智能体，组装轮次请求 |
| `OneShotTurnService` | 一次性问答，子智能体与内部调用用 |
| `ChannelTurnService` | 消息渠道的回合驱动 |

`CopilotSessionService` 是主入口。它的方法名本身就是设计说明——认领、幂等、取消、审批这四件事被合在一个门面上，而不是散在四个地方。

### 1.2 契约层放在运行时包里

循环本体不在能力域里，而在 `backend/runtimes/agent_runtime/src/qzdap_agent_runtime/`：

```text
agent_loop/    runner · reason · evaluate · observe · expert · state
context/       builder · compressor · prompts · tokens
session/       turn_runner · state · completion · queue · claim · approval
gateway/       facade · idempotency · identity · normalizer · replay · outbound
router/        strategy · session_key
memory/        retrieval · writer · eviction · promotion · policy
execution/     chat_model · llm_client · tool_binding
```

拆成两个命名空间（`qzdap.modules.*` 与 `qzdap_agent_runtime`）的意义在模块 12 讲过：导入图上一眼能看出后者是契约而不是能力域。

这样做还有一个好处：**能力域依赖契约，契约不依赖能力域**。对话运行时实现契约里的接口，契约本身不知道有谁在用。

### 1.3 契约的形态

契约层定义的是协议（Python 的 Protocol 类型）与状态机，不是具体实现。

| 契约 | 职责 |
| --- | --- |
| `TurnRunner` | 幂等 → 排队 → 执行 → 落库 → 投递 |
| `AgentLoopRunner` | 循环本体：推理 → 判定 → 审批 → 执行 → 观察 |
| `Evaluator` | 终止条件的单一判定点 |
| `ContextBuilder` | 上下文按固定优先级装配 |
| `IdempotencyGuard` | 入站去重 |

## 2. 一次轮次的链路

### 2.1 六个阶段

一次流式轮次请求的完整路径：

```text
POST /api/sessions/{id}/turns/stream
  → session_router.py:327        附件解析 → 网关受理（归一化身份 / 幂等键）
  → TurnEntryService.stream      读会话 + 历史 + 智能体 → 轮次请求
  → TurnRunner.run               幂等受理 → 认领 / 排队 → 执行 → 落库先于投递
  → SessionGraphRunner           装配上下文 → 压缩 → 选专家 → 跑循环
  → AgentLoopRunner.run          推理 → 判定 → 审批判定 → 调用 → 观察
  → ModuleToolRuntime            技能 → 沙箱 → 目录工具，落到工具模块唯一执行口
```

`adapter/graph/runner.py` 的 `SessionGraphRunner` 是这一层的编排器。它自己不实现循环，循环交给 `AgentLoopRunner`。

### 2.2 落库先于投递

链路里那句「落库先于投递」是刻意的顺序：**先把轮次状态与产出写进数据库，再推给客户端**。

反过来做（先推给客户端再落库）会有两个问题。第一个是客户端已经收到内容、库里却没有记录，崩溃后这段对话消失。第二个是用户刷新页面看到的与服务端记的不一致。

「先落库」也意味着用户收到流式内容时，数据库里已经有了这次轮次的主体记录。

## 3. 入站幂等

### 3.1 去重表

幂等的权威不在进程内，而在 `session_inbox` 表。仓储在 `adapter/persistence/idempotency_store.py`。

跨进程可见是这里的关键：早先进程内的 LRU 去重方案，在多进程部署下会漏——两个进程各自不知道自己见过这个键。

`session_inbox` 的幂等键列长度是 128 字符，超出的键要压进去。

### 3.2 四种键的派生

运行时包的 `gateway/idempotency.py` 里提供了四种派生方式：

| 函数 | 用途 |
| --- | --- |
| `client_request_key` | 客户端请求携带的键 |
| `platform_message_key` | 渠道消息的键 |
| `approval_key` | 审批恢复的键 |
| `payload_fingerprint_key` | 按载荷内容派生的键 |

`payload_hash_of` 负责算出载荷的指纹。

**审批键的派生方式值得单独说。** 审批恢复的键从审批标识派生，**不掺原轮次的键**。原因是审批恢复时原轮次的状态已经推进，原来的键取不到，用原键会导致键漂移、连续点击两次批准会执行两次。

### 3.3 原子认领

存储接口上的 `claim` 是**原子**的：多个执行者同时拿同一个键，只有一个能拿到执行权。

接口有四个方法：

| 方法 | 用途 |
| --- | --- |
| `claim` | 原子认领 |
| `record_weak` | 记录一条弱去重（不占认领） |
| `mark_completed` | 标记完成，带轮次标识 |
| `release` | 释放认领 |

`release` 的存在是因为执行过程中可能出错。执行者出错时释放认领，下一次同键的请求能重试；执行成功时标记完成，后来的同键请求直接拿结果。

弱去重是另一条路：它只记一条痕迹，不阻止执行。适合「同一平台消息可能被多个渠道重复投递」这类场景。

## 4. 排队

### 4.1 深度与等待上限

`session/queue.py` 里两个常量：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `QUEUE_MAX_DEPTH` | 5 | 同一会话最多排 5 个 |
| `QUEUE_MAX_WAIT_SECONDS` | 60 | 最多等 60 秒 |

`wait_for_turn_slot` 用这两个值控制等待。

### 4.2 原子状态迁移

队列的核心规则写在 `session/queue.py` 的文件头注释里：

> `status` 从 `queued` **原子地**改成 `running` 的那个 worker 才能执行

这个「原子地」是整个排队机制的支点。轮次记录的状态是 `queued`，某个执行者把状态改成 `running` 的那一刻，它就获得执行权。

```mermaid
stateDiagram-v2
    [*] --> queued: 请求到达 · 写入入站序号
    queued --> running: 原子认领成功
    queued --> [*]: 队列满 / 等待超时 / 被取消
    running --> succeeded: 正常结束
    running --> failed: 收到错误事件
    running --> pending_approval: 挂起等审批
    pending_approval --> running: 审批恢复 · 带续跑标记重跑
    running --> cancelled: 用户取消
```

从排队到运行是唯一的一次状态迁移，也是唯一需要原子性的那一次。后面的分支都不涉及竞争——只有一个执行者持有这轮的执行权。


如果状态迁移不是原子的，两个执行者可能同时读到 `queued`，都认为自己该执行——同一会话里两个轮次并发跑，记忆写入顺序、额度扣减顺序都会乱。

入队时同时写入一个入站序号（`ingress_seq`），这个序号定义了同一会话里多个排队的先后顺序。

### 4.3 队列满时的行为

队列满时抛 `QueueFullError`，等待超时抛 `QueueTimeoutError`，取消时抛 `QueueCancelled`。

队列满这个事件还会被记进指标：`record_router_concurrency_rejected(reason="queue_full")`。这是值班手册里「路由拒绝率偏高」那条告警的数据来源。

### 4.4 排队状态会推给客户端

入队之后会发出一个排队事件，客户端据此显示「排队中」。

这不是可选的提示。排队是用户可感知的等待，如果界面上什么都不显示，用户会以为请求没发出去。

### 4.5 审批与排队的交互

审批挂起与排队是两回事。审批挂起时轮次停在原地等用户，队列里的后续轮次仍然在排队。

这意味着**一个待审批的动作会卡住整个会话的后续消息**。用户批不批，后面的消息就一直在等。

### 4.6 长任务在这一层的样子

排队模块的两个上限——深度 5、等待 60 秒——是为「一问一答」调的。一项跑十几分钟的批量核对，或者一份等人工签字再继续的报告，走的是同一套队列，撞的是同一个 60 秒。

这不是缺陷，是这两件事的形状本来就不同。问答要的是快进快出，长任务要的是挂得住。平台当前让长任务挂得住的地方收敛在三处：

| 机制 | 落在哪 | 覆盖什么 |
| --- | --- | --- |
| 轮次停在待审批 | 轮次状态机 | 一次人工放行 |
| 恢复键单独派生 | 入站幂等 | 连点两下不重复执行 |
| 恢复前的四项校验 | 审批门 | 放行的是不是同一件事 |

第一处是唯一让长任务真正离开连接的地方。轮次停在待审批时，用户可以关掉页面，几小时后回来点同意，这一轮接着往下跑——它跨过了会话的空闲期。

第二处是键的派生规则。审批的键从审批记录本身派生，不从原轮次派生。原轮次的状态在恢复时已经推进过了，拿它当键会出现漂移，连点两下批准就放行了两次。

第三处里最容易被漏掉的是「参数摘要一致」这一项。恢复前只确认批准属于这个会话是不够的：挂起期间参数被改过的话，原批准会被套用到新参数上，人批的是一件事，落地的是另一件。

按可恢复的三个级别对照，这一层做到的是第二级的一部分——能续跑，但续跑的范围是「一次被批准的调用」，不是「整个任务的第几步」。第一级的可重放靠幂等键兜住，第三级的接管在这一层没有对应机制。

要在这一层支撑真正的长任务，还缺三样：

| 缺什么 | 缺了会怎样 |
| --- | --- |
| 步骤级检查点 | 中途失败只能从头重跑，昂贵的那几步白做 |
| 会话级额度闸 | 一项任务跑一百轮，每轮都合法，账单却失控 |
| 跨进程接管 | 进程挂掉后，那一轮就没人再推进了 |

第三样决定的是「能不能扛住故障」，前两样决定的是「做得好不好」。两件事的优先级不同，不能互相顶替。

## 5. 数据模型

### 5.1 七张表

| 表 | 职责 | 关键列 |
| --- | --- | --- |
| `agent_sessions` | 会话 | id / tenant_id / workspace_id / owner_id / **agent_id** / **agent_version** / status / current_turn_id / metadata(JSONB) / rolling_summary |
| `session_turns` | 轮次 | id / session_id / ingress_seq / status / user_input / final_response / input_tokens / output_tokens / cost_usd / route_decision / agent_decision / pending_approval / cancel_requested / model_version |
| `session_messages` | 消息 | id / session_id / session_seq / role / content / tool_name |
| `session_events` | 事件流 | session_id / seq / kind / payload |
| `session_artifacts` | 产物 | session_id / turn_id / name / mime / size_bytes / path |
| `admin_agents` | 智能体目录 | id / name / status / version / prompts(JSONB) / model / tools(JSONB) / knowledge_refs / memory_policy / max_steps / profile |
| `copilot_attachments` | 附件 | session_id / name / mime / size / storage_key |

`agent_sessions` 上的智能体标识与版本标识两列是「会话绑定某个智能体的某个版本」这条规则的落点。

`session_turns` 上的待审批标识、取消请求标识、路由决策、智能体决策、模型版本，是一次轮次执行过程的全部快照。

`session_events` 带序号，是断线重放的依据。

### 5.2 两列已退役

`session_turns.wait_status` 与 `agent_sessions.graph_state` 两列已退役。

| 退役的列 | 现在从哪里推导 |
| --- | --- |
| `session_turns.wait_status` | `session_turns.status` 与 `agent_sessions.current_turn_id` |
| `agent_sessions.graph_state` | `agent_sessions.metadata` 里的续跑状态 |

退役用数据库迁移完成。留着两列但不再更新，比删掉更危险——读代码的人会以为它们还有意义。

## 6. 已知限制

### 6.1 六处

**待审批会卡住整个会话。** 详见 4.5 节。

**会话目录与工厂目录可能漂移。** 发布事件投递失败时两侧不一致，当前没有对账机制。详见模块 15。

**执行器出错时依赖释放认领。** 释放逻辑如果本身出错，认领会卡住，后续同键请求全部超时。

**路由决策有两份。** `session_turns` 上有路由决策与智能体决策两列，加上 `agent_sessions` 上绑定的路由标识，三处信息可能不一致。当前没有一致性校验。

**排队上限没有为长任务让路。** 深度 5、等待 60 秒是按问答的节奏定的，长任务撞上的是同一组数字。详见 4.6 节。

**恢复目前只在审批这一种情形下成立。** 步骤级检查点与跨进程接管都还没有，第三级恢复语义没有承载体。详见 4.6 节。

### 6.2 没覆盖的部分

这一篇讲编排。循环本体的推理、判定、观察三个阶段，归模块 17。上下文装配的六级优先级与压缩顺序，归模块 17。流式事件的帧格式与十七种事件种类，归模块 18。

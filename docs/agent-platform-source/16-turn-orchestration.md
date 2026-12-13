# 模块 16 · 会话与轮次编排实现

> 一条消息进来之后，平台先把它归一化成身份与幂等键，再排队、认领、执行、落库、投递。这一篇讲这条链路上的四个门面、去重表为什么必须跨进程、原子认领怎么决定谁执行，以及长任务为什么会在问答队列里卡住。

---

## 1. 引言：请求进来之后，在哪一步丢的

### 1.1 同一条消息被投递两次

渠道重投、客户端重试、用户连点两次发送，都会让同一条消息到达平台两次。如果平台不认这个重复，一次提问会跑出两轮回答，记忆写入两次，额度扣两次。

去重不能靠前端。用户的重试发生在请求已经发出之后，前端的按钮状态管不到服务端。去重必须发生在入站处，而且要跨进程可见。

### 1.2 客户端先收到，库里没有

流式响应最容易做反顺序：先把内容推给客户端，再找时间落库。进程在推流途中崩掉，客户端已经看到回答，库里没有这次轮次的记录。用户刷新页面，对话消失了。

落库先于投递，解决的是「看到了但查不到」。用户收到流式内容时，数据库里已经有了这一轮的主体记录。

### 1.3 同一会话两个轮次并发

多个执行者同时拿到同一个会话的新轮次，各自认为该自己执行。两个循环并发跑，记忆写入顺序、额度扣减顺序、会话当前轮次指针都会乱。

并发控制不能靠「查一下状态是不是 queued 再执行」，查询与执行之间有空隙。状态迁移必须原子。引言留下的问题是：幂等、顺序、认领这三件事，在这一层由哪几个组件分别负责？

## 2. 方案瓶颈：三种朴素实现各自漏在哪

### 2.1 进程内 LRU 去重

用进程内的 LRU 缓存记住最近见过的键，实现简单，单进程下好用。多进程部署后，两个进程各自不知道自己见过这个键，同一请求落在不同进程上会执行两次。

进程内去重还有一个重启问题：进程重启，缓存清空，所有在途键都被当成新的。

### 2.2 先推流再落库

先推流的好处是首字延迟低，库里写入慢一点用户也感觉不到。代价是失败语义丢了：客户端已经消费了内容，服务端没有记录，重试时无法判断这一轮到底算不算发生过。

顺序反过来，落库先于投递，首字延迟会多一次写库的时间。这个代价换的是可恢复性——进程崩了，至少知道崩之前发生过什么。

### 2.3 读到 queued 就执行

执行者读到轮次状态是 `queued`，就认为执行权归自己。两个执行者同时读，同时看到 `queued`，同时开始执行。

加一把进程内的锁只能解决单进程内的竞争。多进程部署下，锁不在同一个内存里。要真正互斥，必须有一个所有执行者共享的原子操作。

## 3. 架构破局：门面分工、契约独立、状态机收口

### 3.1 四个应用门面各管一段

`backend/modules/agent_runtime/src/qzdap/modules/agent_runtime/application/` 下有四个服务门面：

| 门面 | 职责 |
| --- | --- |
| `CopilotSessionService` | 会话编排：认领、幂等、取消、审批合在一起 |
| `TurnEntryService` | 跑一轮的入口：读会话、读历史、读智能体，组装轮次请求 |
| `OneShotTurnService` | 一次性问答，子智能体与内部调用用 |
| `ChannelTurnService` | 消息渠道的回合驱动 |

`CopilotSessionService` 是主入口。它的方法名本身就是设计说明：认领、幂等、取消、审批这四件事合在一个门面上，不散在四个地方。

### 3.2 契约层放在运行时包里

循环本体不在能力域里，在 `backend/runtimes/agent_runtime/src/qzdap_agent_runtime/`：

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

这样拆还有一个好处：能力域依赖契约，契约不依赖能力域。对话运行时实现契约里的接口，契约本身不知道有谁在用。

### 3.3 一次轮次穿过六个阶段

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

```mermaid
flowchart LR
    R["请求进入"] --> N["归一化身份与幂等键"]
    N --> I{"幂等命中?"}
    I -->|是| DONE["返回已有结果"]
    I -->|否| Q["认领 / 排队"]
    Q --> X["执行轮次"]
    X --> DB[("先落库")]
    DB --> OUT["再投递流式事件"]
```

`adapter/graph/runner.py` 的 `SessionGraphRunner` 是这一层的编排器。它自己不实现循环，循环交给 `AgentLoopRunner`。

### 3.4 落库先于投递

链路里「落库先于投递」是刻意的顺序：先把轮次状态与产出写进数据库，再推给客户端。

反过来做有两个问题。客户端已经收到内容、库里却没有记录，崩溃后这段对话消失；用户刷新页面看到的与服务端记的不一致。落库在前还让重试有据：同一请求再次到达时，幂等键能查到已完成的轮次，直接返回结果。

## 4. 拆解：入站幂等

### 4.1 去重表是跨进程的唯一权威

幂等的权威不在进程内，在 `session_inbox` 表，仓储在 `adapter/persistence/idempotency_store.py`。跨进程可见是这里的关键：进程内 LRU 在多进程部署下会漏，两个进程各自不知道自己见过这个键。

`session_inbox` 的幂等键列长度是 128 字符，超出的键要压进去。

```mermaid
flowchart LR
    REQ["同一条消息"] --> P1["进程 A"]
    REQ --> P2["进程 B"]
    P1 --> T[("session_inbox")]
    P2 --> T
    T -->|认领成功| RUN["只执行一次"]
    T -->|认领失败| SKIP["读取已有结果"]
```

### 4.2 四种键各有用途

运行时包的 `gateway/idempotency.py` 提供四种派生方式：

| 函数 | 用途 |
| --- | --- |
| `client_request_key` | 客户端请求携带的键 |
| `platform_message_key` | 渠道消息的键 |
| `approval_key` | 审批恢复的键 |
| `payload_fingerprint_key` | 按载荷内容派生的键 |

`payload_hash_of` 负责算载荷指纹。

### 4.3 审批键不掺原轮次的键

审批恢复的键从审批标识派生，不掺原轮次的键。审批恢复时原轮次的状态已经推进，原来的键取不到；用原键会导致键漂移，连续点两次批准会执行两次。

这条派生规则单独拎出来讲，是因为它容易写错。一个自然的写法是「恢复就是继续原轮次，用原轮次的键」，恰好把幂等做反了。

### 4.4 原子认领与弱去重

存储接口上的 `claim` 是原子的：多个执行者同时拿同一个键，只有一个能拿到执行权。

| 方法 | 用途 |
| --- | --- |
| `claim` | 原子认领 |
| `record_weak` | 记录一条弱去重（不占认领） |
| `mark_completed` | 标记完成，带轮次标识 |
| `release` | 释放认领 |

`release` 的存在是因为执行过程中可能出错。执行者出错时释放认领，下一次同键的请求能重试；执行成功时标记完成，后来的同键请求直接拿结果。

弱去重是另一条路：只记一条痕迹，不阻止执行。适合「同一平台消息可能被多个渠道重复投递」这类场景。

## 5. 拆解：排队与原子迁移

### 5.1 深度与等待上限

`session/queue.py` 里两个常量：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `QUEUE_MAX_DEPTH` | 5 | 同一会话最多排 5 个 |
| `QUEUE_MAX_WAIT_SECONDS` | 60 | 最多等 60 秒 |

`wait_for_turn_slot` 用这两个值控制等待。

### 5.2 从 queued 到 running 只有一次迁移需要原子

队列的规则写在 `session/queue.py` 的文件头注释里：

> `status` 从 `queued` **原子地**改成 `running` 的那个 worker 才能执行

这个「原子地」是整个排队机制的支点。轮次记录的状态是 `queued`，某个执行者把状态改成 `running` 的那一刻，它获得执行权。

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

从排队到运行是唯一需要原子性的迁移。后面的分支不涉及竞争——只有一个执行者持有这轮的执行权。如果状态迁移不是原子的，两个执行者可能同时读到 `queued`，都认为自己该执行，同一会话里两个轮次并发跑，记忆写入顺序、额度扣减顺序都会乱。

入队时同时写入一个入站序号（`ingress_seq`），这个序号定义同一会话里多个排队的先后顺序。

### 5.3 队列满是可观测的事件

队列满时抛 `QueueFullError`，等待超时抛 `QueueTimeoutError`，取消时抛 `QueueCancelled`。

队列满还会被记进指标：`record_router_concurrency_rejected(reason="queue_full")`。这是值班手册里「路由拒绝率偏高」那条告警的数据来源。

入队之后会发出一个排队事件，客户端据此显示「排队中」。这不是可选提示：排队是用户可感知的等待，界面上什么都不显示，用户会以为请求没发出去。

### 5.4 审批挂起会卡住整个会话

审批挂起与排队是两回事。审批挂起时轮次停在原地等用户，队列里的后续轮次仍然在排队。

这意味着一个待审批的动作会卡住整个会话的后续消息。用户批不批，后面的消息一直在等。这个行为在问答场景里可以接受，在长任务里会变成阻塞。

## 6. 拆解：会话、轮次与事件的数据形状

### 6.1 七张表

| 表 | 职责 | 关键列 |
| --- | --- | --- |
| `agent_sessions` | 会话 | id / tenant_id / workspace_id / owner_id / **agent_id** / **agent_version** / status / current_turn_id / metadata(JSONB) / rolling_summary |
| `session_turns` | 轮次 | id / session_id / ingress_seq / status / user_input / final_response / input_tokens / output_tokens / cost_usd / route_decision / agent_decision / pending_approval / cancel_requested / model_version |
| `session_messages` | 消息 | id / session_id / session_seq / role / content / tool_name |
| `session_events` | 事件流 | session_id / seq / kind / payload |
| `session_artifacts` | 产物 | session_id / turn_id / name / mime / size_bytes / path |
| `admin_agents` | 智能体目录 | id / name / status / version / prompts(JSONB) / model / tools(JSONB) / knowledge_refs / memory_policy / max_steps / profile |
| `copilot_attachments` | 附件 | session_id / name / mime / size / storage_key |

`agent_sessions` 上的智能体标识与版本标识两列，是「会话绑定某个智能体的某个版本」这条规则的落点。`session_turns` 上的待审批标识、取消请求标识、路由决策、智能体决策、模型版本，是一次轮次执行过程的全部快照。`session_events` 带序号，是断线重放的依据。

### 6.2 两列已退役

`session_turns.wait_status` 与 `agent_sessions.graph_state` 两列已退役。

| 退役的列 | 现在从哪里推导 |
| --- | --- |
| `session_turns.wait_status` | `session_turns.status` 与 `agent_sessions.current_turn_id` |
| `agent_sessions.graph_state` | `agent_sessions.metadata` 里的续跑状态 |

退役用数据库迁移完成。留着两列但不再更新，比删掉更危险——读代码的人会以为它们还有意义。

## 7. 落地反思：长任务与这一层的距离

### 7.1 长任务撞上问答的队列

排队模块的两个上限——深度 5、等待 60 秒——是按「一问一答」调的。一项跑十几分钟的批量核对，或者一份等人工签字再继续的报告，走同一套队列，撞同一个 60 秒。

这不是缺陷，是两件事的形状不同。问答要快进快出，长任务要挂得住。平台当前让长任务挂得住的地方收在三处：

| 机制 | 落在哪 | 覆盖什么 |
| --- | --- | --- |
| 轮次停在待审批 | 轮次状态机 | 一次人工放行 |
| 恢复键单独派生 | 入站幂等 | 连点两下不重复执行 |
| 恢复前的四项校验 | 审批门 | 放行的是不是同一件事 |

第一处是唯一让长任务真正离开连接的地方。轮次停在待审批时，用户可以关掉页面，几小时后回来点同意，这一轮接着跑，它跨过了会话的空闲期。

第三处里最容易被漏掉的是「参数摘要一致」。恢复前只确认批准属于这个会话不够：挂起期间参数被改过的话，原批准会被套用到新参数上，人批的是一件事，落地的是另一件。

### 7.2 还缺三样

按可恢复的三个级别对照，这一层做到的是第二级的一部分——能续跑，但续跑范围是「一次被批准的调用」，不是「整个任务的第几步」。第一级的可重放靠幂等键兜住，第三级的接管在这一层没有对应机制。

要在这一层支撑真正的长任务，还缺：

| 缺什么 | 缺了会怎样 |
| --- | --- |
| 步骤级检查点 | 中途失败只能从头重跑，昂贵的那几步白做 |
| 会话级额度闸 | 一项任务跑一百轮，每轮都合法，账单却失控 |
| 跨进程接管 | 进程挂掉后，那一轮没人再推进 |

第三样决定「能不能扛住故障」，前两样决定「做得好不好」。两件事的优先级不同，不能互相顶替。

### 7.3 六处已知限制

**待审批会卡住整个会话。** 后续消息一直等在队列里。

**会话目录与工厂目录可能漂移。** 发布事件投递失败时两侧不一致，没有对账机制。

**执行器出错时依赖释放认领。** 释放逻辑本身出错，认领会卡住，后续同键请求全部超时。

**路由决策有两份。** `session_turns` 上的路由决策与智能体决策两列，加上 `agent_sessions` 上绑定的路由标识，三处信息可能不一致，当前没有一致性校验。

**排队上限没有为长任务让路。** 深度 5、等待 60 秒是按问答节奏定的。

**恢复只在审批这一种情形下成立。** 步骤级检查点与跨进程接管都没有，第三级恢复语义没有承载体。

### 7.4 这一层真正守住的东西

编排层的价值不在「能把消息跑完」，在**把重复、顺序、归属这三件事收在入口**。幂等键跨进程可见，同一条消息只执行一次；落库先于投递，崩了也知道发生过什么；状态迁移原子，同一会话只有一个执行者；轮次记录带完整快照，审计有据可查。

代价是路径长，一次请求穿过网关、入口服务、轮次运行器、图编排器、循环本体五层。任何一层出问题，表现都是「对话没反应」，定位要沿链路逐段看。这套结构的可靠程度取决于最弱的那个原子操作，而不是最厚的那个状态机。循环本体的推理、判定、观察三个阶段归模块 17，上下文装配的六级优先级与压缩顺序归模块 17，流式事件的帧格式与十七种事件种类归模块 18。

---
desc: 自动执行模块把 ActionPlan 落到生产环境：审批门控的六项检查、四条执行通道、快照先行的回滚、安全护栏与执行状态机，核心是出错时能安全停下并退回去。
---

> 自动执行模块收到的不是自然语言，而是一份 `ActionPlan` 和一组审批状态；它要把 `RESTART`、`SCALE_OUT`、`SWITCH_TRAFFIC` 这些枚举动作映射到 Kubernetes API、CMDB、负载均衡或脚本，并且只在健康检查通过之后才允许把 `execution_id` 标成 `SUCCESS`。技术上最容易出事的有三处：同一节点被两个计划同时操作、探针还没就绪就被判定失败、回滚时发现执行前没有存下还原点。
>
> 它也是整条运维链路里唯一会改变生产状态的一环，所以设计顺序和别的模块相反：先定状态机与回滚快照，再写执行通道，最后才谈自动化覆盖率。命令返回 200 不算成功，健康检查通过、状态可回退、时间线可追溯才算。

## 职责边界与接口契约

### 五个子模块与「唯一动手的一环」

#### 五块职责与各自的失败模式

模块按职责拆成五块。`Executor` 对接 K8s、CMDB、负载均衡和远程脚本等执行层 API；`GateKeeper` 审批门控负责安全检查、合规验证与审批流；`RollbackController` 保存回滚上下文并在失败时按快照还原；`ExecutionTracker` 记录日志、状态变更与时间线；`SafetyGuard` 拦截危险操作、限制影响范围与并发。五块的失败模式各不相同：门控漏查一项会把本该人工审批的动作自动放行，执行器不设超时会卡死 Worker，回滚没有上下文就无路可退，护栏规则写错会把正常动作也拦掉。

![自动执行模块的输入输出契约：动作计划与审批状态进来，四条通道执行完把结果、回滚与证据链送回下游](figs/m21-execution-io.svg)

#### 只执行、不重选

模块边界只覆盖「执行」这一件事。动作计划由智能决策给出，本模块不重新选动作、不重算风险分；执行失败后是否尝试第二种修复方案，也由决策模块根据回传结果重新出计划，自动执行只负责把当前动作的结果、回滚和证据链写清楚。回滚只做一次自动尝试，失败就升级为告警转人工，不自动发起第二次回滚，因为第二次回滚可能把系统带到一个谁都没有预期过的状态。

```mermaid
flowchart LR
  DEC["09 智能决策<br/>ActionPlan"] -->|Kafka| ES["Execution Service"]
  AP["人工审批<br/>workflow_id"] --> GK["GateKeeper<br/>六项检查"]
  ES --> GK
  GK --> EX["Executor<br/>四条通道"]
  EX --> K8S["K8s API"]
  EX --> CMDB["CMDB API"]
  EX --> LB["负载均衡 API"]
  EX --> SSH["Script Executor"]
  EX --> RES["执行结果回传<br/>决策与知识进化"]
```

### 输入契约与对外接口

#### ActionPlan、审批工作流与结果回传

输入是决策模块送来的 `ActionPlan`，每个动作单元带 `action_id`、`action_type`、`target_node_id`、`parameters`、`prerequisites` 与 `order`。审批工作流用 `workflow_id` 标识，关联 `plan_id`，包含有序的 `steps`、`current_step`、`status`（PENDING / APPROVED / REJECTED）和 `timeout_seconds`。审批超时按不通过处理，这条规则写死在流程里，不让超时变成默认放行；夜间无人值守时，高风险动作宁可停在待审批，也不让它在无人确认的情况下执行。

输出是执行结果回传，字段契约固定：`execution_id`、`action_id`、`status`、`start_time`、`end_time`、`duration_seconds`，`result` 里有 `message`、`health_check_passed` 和 `replicas_after`，`impact` 里有受影响节点和流量影响；回滚结果同样带 `rollback_id`、`rollback_type`、`trigger_condition` 与步骤明细。这些字段经 Kafka 的 `execution.completed`、`execution.failed`、`execution.rollback.triggered` 推给智能决策、知识进化和告警系统，决策模块用它修正动作成功率与风险分，知识进化用它在案例库里沉淀「什么条件下重启有效」。

#### 参数 schema 校验

进入执行之前还要校验 `parameters` 是否符合动作类型要求的 schema：`RESTART` 需要 `restart_timeout` 与 `health_check_interval`，`SCALE_OUT` 需要目标副本数，`SWITCH_TRAFFIC` 需要流量权重与目标节点。参数缺失、类型不对或超出取值范围的动作直接拒绝，回执写清是哪一项不合法，不带着半套参数去调下游 API。参数校验放在门控之前，是为了让明显无效的请求连审批都不必占用。

#### 三组对外接口

同步接口给人工和看板用：`POST /api/v1/execution/execute` 接收并执行动作计划，`GET /api/v1/execution/status/{execution_id}` 查执行状态，`GET /api/v1/execution/logs/{execution_id}` 按 `tail` 参数查日志，`POST /api/v1/execution/rollback/{execution_id}` 触发回滚，`GET /api/v1/execution/history` 查执行历史，`POST /api/v1/execution/approve/{workflow_id}` 与 `/reject/{workflow_id}` 处理人工审批，`PUT /api/v1/execution/safety-rules` 更新护栏规则。

实时链路走 gRPC：`ExecuteAction` 要求 P99 小于 30 秒，具体取决于动作类型；`GetExecutionStatus` 的 P99 小于 100 毫秒；`StreamExecutionLog` 的推送延迟小于 100 毫秒。异步事件走 Kafka，发布 `execution.started`、`execution.completed`、`execution.failed`、`execution.rollback.triggered` 与 `execution.approval.required` 五类事件。同步接口只负责下命令和查状态，长时间执行放到异步回报里，避免执行一个扩容动作把 HTTP 连接挂住几十秒。

## 数据模型与存储设计

### 执行记录与状态机

#### 状态迁移与卡住的处理

一条执行记录以 `execution_id` 为主键，关联 `action_id`、`action_type`、`target_node_id`，记录 `status`、`start_time`、`end_time`、`result` 与 `rollback_context`。状态从 `PENDING` 开始：门控通过进入 `APPROVED`，高风险动作进入 `MANUAL_REVIEW`，被拒绝进入 `REJECTED`；`APPROVED` 之后才能进入 `EXECUTING`，执行成功落到 `SUCCESS`，失败进入 `FAILED`，再沿 `ROLLING_BACK` 走到 `ROLLED_BACK` 或 `ROLLBACK_FAILED`，`ROLLBACK_FAILED` 最终转 `MANUAL_INTERVENTION`。

状态只能沿固定方向迁移，不能从 `FAILED` 直接改成 `SUCCESS`，也不能跳过 `APPROVED` 直接 `EXECUTING`。状态机的价值在于让「卡住」变成可观测事件：一条记录在 `EXECUTING` 停留超过该动作类型的超时时间，系统自动把它推进回滚触发流程，而不是永远挂在那里等下一轮扫描。每次状态变更都写追踪记录，带时间戳和触发者，包括是哪个 Worker、哪次人工操作、哪条自动判定；排查事故时，这条时间线比散落在各容器里的日志好读得多。

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> APPROVED: 门控通过
  PENDING --> MANUAL_REVIEW: 高风险
  PENDING --> REJECTED: 门控拒绝
  MANUAL_REVIEW --> APPROVED: 人工通过
  MANUAL_REVIEW --> REJECTED: 人工拒绝
  APPROVED --> EXECUTING
  EXECUTING --> SUCCESS: 健康确认通过
  EXECUTING --> FAILED: 失败或超时
  FAILED --> ROLLING_BACK: 触发回滚
  ROLLING_BACK --> ROLLED_BACK: 回滚成功
  ROLLING_BACK --> ROLLBACK_FAILED: 回滚失败
  ROLLBACK_FAILED --> MANUAL_INTERVENTION
  SUCCESS --> [*]
  ROLLED_BACK --> [*]
```

#### 幂等入口与节点级并发锁

每条执行记录在创建时绑定唯一的 `action_id`，重复到达的 `execute` 请求按 `action_id` 去重，直接返回已有的 `execution_id`。这条幂等入口拦住的是网络重试和上游重复投递造成的两条并行执行，节点级并发锁则是执行层的第二道保险；两者分开做，是因为前者在接单时就能省掉一次调度，后者要等到动作真正落到节点前才生效。

### 审批、回滚 Schema 与存储分工

#### 审批与回滚字段

审批工作流字段已经在输入契约里定死，状态只取 PENDING、APPROVED、REJECTED 三值，`steps` 支持多级审批，`current_step` 指向当前处理到哪一级，任何一级拒绝都终止流程。回滚策略以 `rollback_id` 关联 `execution_id`，记录 `rollback_type`（`CONFIG_RESTORE`、`REPLICA_RESTORE`、`TRAFFIC_RESTORE`、`VERSION_ROLLBACK`）、`rollback_steps`、`status`（PENDING / IN_PROGRESS / SUCCESS / FAILED）和 `trigger_condition`。

#### rollback_context 快照先行

`rollback_context` 是回滚能成立的前提：配置快照、扩容前的副本数、切流前的权重、发布前的版本号，都在执行动作之前写进执行记录。`rollback_type` 与快照类型一一对应，回滚按快照还原，不靠执行器临时去查当前状态，更不是凭印象把动作反过来做一遍。比如扩容的回滚是恢复 `replicas_before`，不是简单地「缩容到某个数」；切流的回滚是恢复 `TRAFFIC_RESTORE` 里记录的权重，而不是把流量平均分回去。

```mermaid
erDiagram
  EXECUTION ||--|| APPROVAL_WORKFLOW : requires
  EXECUTION ||--o| ROLLBACK : triggers
  EXECUTION {
    string execution_id
    string action_id
    string status
    json rollback_context
  }
  APPROVAL_WORKFLOW {
    string workflow_id
    string plan_id
    string status
    int current_step
  }
  ROLLBACK {
    string rollback_id
    string rollback_type
    string trigger_condition
    string status
  }
```

#### 状态缓存与日志的存储分工

执行状态放 Redis Cluster，三个节点、每节点 2 核 8 GB，按 `execution_id` 存当前状态与最近的检查点，给网关和看板做低延迟查询。执行日志与完整时间线落 Elasticsearch，三个节点、每节点 4 核 16 GB 加 500 GB SSD，支撑事后检索与时间线还原；`GET /api/v1/execution/logs/{execution_id}?tail=100` 和流式日志接口都从这里读。Kafka 负责事件持久化，下游消费失败可以重试，事件不因某一次消费失败而丢。

:::warn
日志完整率要求 100%，告警阈值低于 99%。这个指标定得比执行成功率还严格，因为执行失败可以重试，证据链断了就再也补不回来。
:::

Redis 不可用时，以数据库里的执行记录为准重建状态缓存，恢复期间暂停派发新的执行任务；Elasticsearch 写入变慢时先对日志做限速，保住执行通道本身。

## 处理链路与核心算法

### 审批门控：六项检查与风险分流

#### 六项检查与成本顺序

`GateKeeper` 对每个进入自动执行的动作做六项检查：安全护栏判断是否命中黑名单；权限检查用 RBAC 验证执行账号能否操作目标节点；资源检查确认目标节点有足够资源执行动作；影响范围检查确认受影响节点数没有超过阈值；业务窗口检查判断当前是否处于禁止操作时段；前置条件检查验证 `prerequisites` 是否满足。

检查顺序按成本从低到高排，先跑黑名单和权限这类纯本地规则，再查资源和影响范围这类需要外部查询的项目，最后验证前置条件。每项失败后的处理也不一样：黑名单命中直接拒绝并提示走人工，权限不足直接拒绝，资源不足拒绝或降级到更小的动作规模，影响范围超限强制人工审批，落在禁止窗口内延迟到窗口开启后再执行，前置条件不满足就等待或跳过。

```mermaid
flowchart LR
  PLAN["ActionPlan"] --> GK{"GateKeeper<br/>六项检查"}
  GK -->|拒绝| REJ["REJECTED"]
  GK -->|高风险| MAN["人工审批"]
  GK -->|放行| EX["Executor<br/>四条通道"]
  MAN -->|通过| EX
  EX --> HC{"健康确认<br/>连续通过?"}
  HC -->|是| OK["SUCCESS"]
  HC -->|否| RB["RollbackController<br/>按快照还原"]
  RB --> LOG["ExecutionTracker<br/>记录与回传"]
  OK --> LOG
```

#### 三档风险放行规则

门控把动作按风险分三档，放行规则如下：

| 风险等级 | 动作类型 | 审批要求 | 自动放行条件 |
| --- | --- | --- | --- |
| 低风险 | `RESTART`（非核心服务）、`SCALE_OUT` | 不审批，自动执行 | 无 |
| 中风险 | `RESTART`（核心服务）、`SWITCH_TRAFFIC` | 自动执行，事后通知 | 影响节点少于 5 个 |
| 高风险 | `ISOLATE`、生产环境 `ROLLBACK`、`CONFIG_FIX` | 必须人工审批 | 无 |

中风险动作的「自动执行、事后通知」是最需要拿捏的一档。它动的是仍在提供服务的核心节点，每次都停下来等人会被人审批卡住，全部自动放行又可能在故障高峰期把影响面扩大；折中是限定影响节点数少于 5 个才自动放行，超过就升级为人工审批。规则可以按业务等级调整，但任何调宽都要留审批记录，并且在配置中心带版本号，方便回滚。护栏规则的更新走 `PUT /api/v1/execution/safety-rules`，每次修改带版本号和操作人，新规则只对之后通过门控的请求生效，不影响正在执行的动作；门控的放行或拒绝结果连同失败项 ID 写进执行记录，复盘时能分清是规则拦下还是人工拒绝。

![门控的放行判定：黑名单与权限不足直接拒绝，高风险与影响超限转人工，六项检查全过才进入执行通道](figs/m21-gate-tree.svg)

### 执行器：四条通道与健康确认

#### 四类通道与各自接口

执行层不是一个统一 API，而是四类通道各自对接一套系统。K8s Executor 负责 `RESTART`、`SCALE_OUT`、`ISOLATE`，调 K8s API，用 readiness 和 liveness 探针判断是否恢复；CMDB Executor 负责 `CONFIG_FIX`、`SWITCH_TRAFFIC`，调 CMDB 的 REST API，用 HTTP 健康检查或 telnet 验证；LoadBalancer Executor 负责 `SWITCH_TRAFFIC`，调 nginx、HAProxy 或云负载均衡的 API，用 TCP 端口检查；Script Executor 跑自定义修复脚本，走 SSH 远程执行，看返回码和输出。

四条通道的失败表现各不相同。K8s 的重启命令发出去，Pod 可能停在 ContainerCreating，探针一直不通过；负载均衡的切流 API 返回成功，流量可能因为会话保持没有真正切走；脚本返回 0，实际检查时目标服务已经变了。每条通道在执行器里都有对应的健康确认步骤，确认不通过就按失败处理并触发回滚。

:::key
没有健康确认这一步，执行器只会把「命令回复 200」当成「服务已恢复」。
:::

#### 健康确认的时间窗

健康确认的时间窗按动作类型配置，不用统一的 60 秒衡量所有动作。扩容的期望执行时间在秒级到几十秒之间，重启要等探针通过可能接近一分钟，配置修复走的是 CMDB 接口，快慢取决于目标系统。用一个统一阈值，要么把慢动作误判成超时触发回滚，要么给快动作留了过长的卡死窗口。

![执行的时间与容量预算：动作执行 30 秒、状态查询 100 毫秒、平均 60 秒、并发 20 个、同一动作 5 分钟冷却](figs/m21-exec-timeline.svg)

### 回滚控制器：触发条件与观察期

#### 四类触发条件与成功率

回滚有四类触发条件：执行超过预设超时时间、执行后健康检查持续失败超过阈值、执行 API 返回错误、运维人员手动触发。触发后进入 `IN_PROGRESS`，按 `rollback_steps` 逐步还原，每一步记录结果，全部成功才算 `SUCCESS`；回滚成功率的基线是 90%，目标 98% 以上。

```mermaid
flowchart TD
  A["触发回滚<br/>超时 / 健康失败 / API 错误 / 人工"] --> B["读取 rollback_context 快照"]
  B --> C["按 rollback_type 还原<br/>配置 / 副本 / 权重 / 版本"]
  C --> D{"健康确认连续通过?"}
  D -->|是| E["ROLLED_BACK<br/>进入观察期"]
  D -->|否| F["ROLLBACK_FAILED<br/>告警转人工，不再自动重试"]
```

#### 快照先行的顺序

回滚能否成功，取决于快照是否在执行之前落盘。执行动作和保存快照的先后顺序不能反：先存快照、再发命令，哪怕中间多一次存储写入；先发命令再存快照，失败后拿到的「当前状态」可能已经是改坏之后的状态。回滚完成后也不等于结束：恢复后的新实例可能冷启动慢，探针还没通过就被下一个故障计划当成异常节点再次重启，所以回滚后的节点要有一段观察期，观察期内禁止新的自动动作，等健康检查连续通过、指标回到基线附近才解除。

#### 四种 rollback_type 与连续健康确认

四种 `rollback_type` 各自读自己的快照字段：`REPLICA_RESTORE` 读 `replicas_before` 把副本数还原，`CONFIG_RESTORE` 读 `config_snapshot` 恢复配置内容，`TRAFFIC_RESTORE` 读切流前记录的权重，`VERSION_ROLLBACK` 回到发布前的版本号。健康确认也要求连续多次通过而不是单次通过，探针刚启动时的瞬时抖动不应该被当成服务恢复的证明，同样也不应该被当成回滚的依据。

回滚脚本要定期在演练环境里真跑一遍，确认快照能读、步骤能执行、健康检查能恢复。纸面上写好的回滚步骤没有跑过，真正需要它的时候大概率会卡在某一步。

:::warn
自动回滚失败之后不再自动重试，直接发告警转人工，同时把失败步骤和已还原的步骤写进结果回传。
:::

### 安全护栏与幂等重试

#### 护栏红线与门控分工

`SafetyGuard` 的规则是硬性的，不参与任何风险打分：黑名单拦截 `rm -rf /`、`drop database` 这类危险操作；单次操作影响节点数不超过 20 个，超过阈值的批量操作必须拆批或转人工；同一节点同一时间只能有一个执行任务，冲突请求排队或拒绝；同一动作在同一节点需要间隔 5 分钟才能再次执行；生产环境变更只能在维护窗口内进行。

护栏和门控的分工要分清楚：`SafetyGuard` 守的是不随业务场景改变的红线，`GateKeeper` 看的是这一次动作在当下业务上下文里能不能放行。黑名单、影响上限、并发锁属于护栏，发布窗口、资源余量、前置条件属于门控。把两者混在一起，就会出现「大促时段把黑名单也放宽」这种危险配置；分开之后，门控可以按环境调窗口，护栏的生产红线仍然保持不动。

这些规则里最容易被要求放宽的是时间窗口和冷却时长，发布高峰期要白天变更，连续恢复要缩短冷却。规则可以按环境分级配置，生产环境的放宽必须走审批并记录原因；窗口放宽的同时，审批门控对高风险动作的人工审批不能撤，否则护栏被调宽之后就没有第二道防线。每次拦截留下动作类型、目标节点、命中的规则、发起计划和拦截后的去向，拦截次数突增要么是候选生成在推荐危险动作，要么是业务变更导致正常动作被误拦，不记录就分不清。

#### 幂等设计与重试边界

自动执行里最危险的不是动作失败，而是同一个动作被执行两次。所有动作按幂等设计：重启使用声明式的期望状态，执行两次结果一样；扩容先查当前副本数，目标副本数不大于当前值就跳过；脚本执行带幂等标记，重复触发时直接返回上次结果。幂等是重试的前提，没有幂等的动作不允许自动重试；重试同时受 5 分钟冷却和节点级并发锁约束，冷却挡住短时间重复触发，并发锁挡住不同 Worker 的竞争。

#### 执行追踪的五个时机

`ExecutionTracker` 在五个时机写记录：执行开始时记录时间、参数与环境；状态变更时记录 `APPROVED → EXECUTING → SUCCESS` 这类迁移；执行过程中实时记录 stdout 与 stderr；执行中与完成后记录耗时、资源使用、吞吐变化等指标；执行完成时记录结果、返回数据与影响范围。日志统一落 Elasticsearch，一次执行的追踪记录要能独立回答四个问题：动作是什么时候、由谁、带什么参数发起的；哪一步变慢或报错；结果校验的指标在什么时刻通过或失败；触发回滚时用了多久、还原到哪个快照。

日志按 `execution_id` 建索引，看板用 `tail` 参数拉最近一段，值班员追进度时不必等整份日志写完；排查跨 Worker 的执行冲突时，按 `target_node_id` 加时间范围查，比从头翻某个 Worker 的本地日志快得多。

## 部署架构与性能指标

### 部署拓扑、延迟预算与模块指标

#### 组件与资源配额

自动执行在 Kubernetes 上以 StatefulSet 提供 Execution Service，Executor Worker 无状态并行，GateKeeper 独立部署，状态与日志分别落 Redis Cluster 与 Elasticsearch：

| 组件 | 副本数 | CPU | 内存 | 存储 | 职责 |
| --- | --- | --- | --- | --- | --- |
| Execution Service | 2（主备） | 4 核 | 8 GB | —— | 接收执行请求、状态机推进 |
| Executor Worker | 3（并行） | 2 核 | 4 GB | —— | 四条通道实际执行动作 |
| GateKeeper | 2 | 2 核 | 4 GB | —— | 审批门控与六项检查 |
| Redis Cluster | 3 节点 | 2 核 | 8 GB | —— | 执行状态缓存 |
| Elasticsearch | 3 节点 | 4 核 | 16 GB | 500 GB SSD | 执行日志与时间线 |

Execution Service 双副本由 Kubernetes 做负载均衡，Executor Worker 三个副本并行处理不同动作；GateKeeper 独立成服务，是为了门控规则更新时不重启执行器，避免正在执行的动作被中断。

```mermaid
flowchart LR
  DEC["09 智能决策"] -->|Kafka| ES["Execution Service x2"]
  ES --> GK["GateKeeper x2"]
  ES --> EW["Executor Worker x3"]
  EW --> K8S["K8s API"]
  EW --> CMDB["CMDB API"]
  EW --> LB["负载均衡 API"]
  EW --> SSH["Script Executor"]
  ES --> RD[("Redis Cluster x3<br/>状态缓存")]
  ES --> ELK[("Elasticsearch x3<br/>执行日志")]
```

#### 延迟预算与降级路径

接口性能目标按调用区分：`ExecuteAction` 的 P99 小于 30 秒，具体取决于动作类型；`GetExecutionStatus` 的 P99 小于 100 毫秒；`StreamExecutionLog` 的延迟小于 100 毫秒。运维阈值包括平均执行时间小于 60 秒、超过 120 秒告警；审批延迟小于 30 秒、超过 60 秒告警；并发执行能力 20 个动作，低于 10 告警；日志完整率 100%，低于 99% 告警；月度可用率 99.9%。

降级路径提前写清：门控某个检查依赖不可用时，按最严格处理，转人工审批，不默认放行；执行器超时进入回滚流程，回滚也超时就发告警转人工；Redis 状态缓存不可用时，以数据库里的执行记录为准重建缓存，恢复期间暂停新任务派发；Elasticsearch 写入变慢时对日志限速，先保住执行通道。

:::tip
执行模块宁可停下来，也不在状态不可知的情况下继续发命令。检查依赖不可用一律按最严格处理。
:::

#### 审批持久化与负载放大十倍

审批工作流的状态同样要持久化。审批请求经 Kafka 的 `execution.approval.required` 推给告警系统，值班人点通过或拒绝时带 `workflow_id` 回调，按该 ID 做幂等处理，防止消息重复投递把一次拒绝又改成通过；换班时新值班人看到的是同一份待审批步骤与理由。审批耗时计入审批延迟 SLO，超时按不通过处理，并写入审批审计日志，复盘时可以回答「当时是哪一级、谁、在什么依据下放行的」。

把负载放大 10 倍，先坏的不是 Worker 数量，而是被调用的执行层：K8s API 的并发限制、负载均衡 API 的配额、单节点并发锁，都会让大量执行请求排队。Worker 加副本能缓解自身计算，缓解不了下游限流；解法是把执行请求按目标节点分片排队，对下游 API 调用做令牌桶限速，队列积压时优先放行 P0 动作、延后低优先级动作并在看板标出延迟原因。日志侧同样要先做写入限速，否则执行风暴会把 Elasticsearch 打满，把追踪链路一起拖垮。

#### 质量与价值指标

执行侧的指标分质量与价值两组：执行成功率从 88% 提到 95% 以上，需要回滚的比例从 12% 压到 5% 以内，回滚成功率从 90% 提到 98% 以上，护栏拦截次数保持统计；自动化执行覆盖率从 65% 提到 85%，执行可靠性提升 30%，平均恢复时间缩短 40%。覆盖率不是靠放宽审批换来的，高风险动作、生产环境回滚和配置修复始终保留人工审批。

## 技术选型与演进取舍

### 通道化、快照回滚与不可逆决定

#### 通道化与快照回滚的取舍

执行器按 K8s、CMDB、负载均衡、脚本四条通道拆开，而不是封装一个统一执行 API，原因是四套系统的失败语义与健康检查方式完全不同。K8s 用探针判断，LB 用端口和会话状态判断，CMDB 用接口返回和数据校验判断，脚本只能靠返回码加二次确认；如果强行抽象成一个「执行接口」，每条通道的特殊失败分支只能塞进 if/else，最后既难测也难定位。通道化的代价是调用方要感知通道类型，换来的是每类动作的超时、健康确认和回滚步骤都能单独配置。

回滚按 `rollback_type` 对应的快照还原，而不是做通用 undo。通用逆向操作看起来优雅，实际不可行：重启没有逆操作，扩容的反向是缩容到执行前副本数而不是减一，切流的反向是恢复权重而不是把流量平均分回去。快照先行的设计把「还原成什么」变成执行前就能确定的常量，回滚成功率才有可能做到 98%。代价是多一次存储写入，并且快照留存周期要单独规划。

#### 日志存储的取舍

执行日志放在 Elasticsearch，而不是各 Worker 的本地文件，原因有两个：执行任务可能在任一副本上重试，本地文件查不到前一次失败的完整时间线；事故复盘往往在几天后进行，需要按执行 ID、目标节点、时间范围做查询，还要支持 `tail` 增量读取。代价是日志集群本身要占三个 4 核 16 GB 节点和 500 GB SSD，运维成本比写本地文件高，但换来的时间线一致性对事故复盘是刚需。

#### 不可逆决定与可调参数

安全护栏的黑名单、20 个节点的单次影响上限、状态机的迁移规则、回滚快照的留存周期，这四项改起来代价最高，改之前要有评审和回放：黑名单和上限直接决定自动执行能造成多大破坏，状态机一旦放宽迁移条件，所有依赖状态判断的下游都要跟着改，快照留存周期则决定了事后审计和复盘能取到多细的数据。动作优先级、冷却时长、审批时限属于可调参数，可以灰度调整。

#### 底线与演进方向

「先确认，再动手；不确定，就停下」是这套模块的底线：命令返回 200 不算成功，健康检查通过才算；动作失败不自动重试第二次回滚，转人工；检查依赖不可用按最严格处理，不默认放行。演进方向有三个：在演练环境预演动作效果，把爆炸半径在真实执行前算出来；按业务等级动态调整风险分流阈值，用历史执行结果校准；把回滚演练变成定期任务和指标，而不是靠事故倒逼。任何演进都不能绕开状态机和快照，先放宽再补证据的顺序会把自动化变成拿生产环境做试验。四项不可逆约束在配置中心各自带独立的版本号，修改需要两人复核并先在预演环境回放。

> 你们现在自动执行的边界画在哪里：哪些动作允许无人值守，哪些必须有人点确认？如果一次自动回滚本身失败了，你希望系统继续重试，还是立刻停下来等人？

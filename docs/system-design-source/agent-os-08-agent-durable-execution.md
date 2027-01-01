---
title: 持久化执行：长任务恢复、等待与补偿
desc: 长任务怎么在进程重启后接着跑：任务模型与状态机、持久化执行引擎、检查点与事件溯源、租约与围栏令牌、重试与幂等、人工审批挂起、取消与补偿、调度背压与动态规划。
date: 2026-12-30
section: Agent OS 设计手记
slug: agent-durable-execution
---

> 一个线上故障排查任务跑了四十分钟，Agent 已经查完日志、算完指标、定位到根因，准备提交结论时，调度它的那个 Pod 被驱逐了。
>
> 重启后的 Worker 接回任务，发现手里什么都没有：不知道查过哪些日志，不知道算出了什么，也不知道结论草稿写到哪一步。四十分钟的模型调用与工具费用付之一炬。如果这次任务前半段已经在工单系统里创建过一张单子，重跑一次还会再创建一张。
>
> 根子不在模型，也不在工具，而在于执行过程没有落盘。推理与工具调用被当成了一次普通的函数调用——进程在，就都在；进程一死，全没了。
>
> 长任务与持久化执行架构解决的就是这件事：把推理、工具调用、调度、审批这些过程，转换成可持久化、可恢复、可重试、可控制的状态。这一篇讲它的整体结构，以及每个部件的边界。

## 一、长任务与持久化执行的全景

### 1.1 它管什么，不管什么

一次 Agent 调用的正常路径并不复杂：拿到目标，规划几步，调几次工具，出个结论。难的是它跑不完。故障排查要几十分钟，批量分析要几小时，等到人工审批可能跨过一天，中途还会碰上 Worker 宕机、调度器重启、网络分区、下游限流。

所以这一层管的是**执行被打断之后仍然正确**这件事，边界可以划得很清楚：

| 它管 | 它不管 |
| --- | --- |
| 任务状态存在哪儿、怎么落盘 | 一次任务怎么拆成依赖图 |
| 进程重启后从哪儿接着跑 | 谁来执行这一次的具体动作 |
| Worker 死了别人怎么接手 | 任务该分给哪个 Agent |
| 副作用操作怎么不重复 | 任务正常流转时的调度策略 |
| 等待人工时资源怎么释放 | 一条任务内部的状态怎么流转 |
| 跨系统失败后怎么补偿 | 工具本身怎么调 |

左边这些有一个共同点：它们都假设「执行会在任意一点被掐断」。正常路径的假设是「这一步会成功」，而持久化路径的假设是「这一步可能没成功，但系统必须知道它到底成没成」。

### 1.2 十二项设计目标

| 能力 | 设计目标 | 做不到会怎样 |
| --- | --- | --- |
| Durable Execution | 执行状态持久化，进程退出后仍可恢复 | 重启即从头再来 |
| Long-running Task | 支持分钟、小时、天级任务 | 长任务被网关超时掐断 |
| Checkpoint | 保存执行位置 | 恢复时不知道从哪接 |
| Resume | 从最近有效检查点恢复 | 只能整段重跑 |
| Retry | 自动重试与退避 | 瞬时抖动直接让任务失败 |
| Idempotency | 重试不产生重复副作用 | 重试一次多下一张单 |
| Scheduling | 异步调度与延迟执行 | 任务必须同步阻塞等待 |
| Concurrency | 高并发下的配额与隔离 | 一个租户拖垮所有人 |
| Human-in-the-loop | 等待审批与补充输入 | 审批要人守着页面 |
| Cancellation | 取消与资源释放 | 任务取消后资源还在烧 |
| Compensation | 失败补偿与业务回滚 | 半截操作留在业务系统里 |
| Observability | 全链路执行追踪 | 出问题只能靠猜 |

这十二项不是一堆并列能力，分四组看：Durable Execution、Checkpoint、Resume、Retry、Idempotency、Compensation 六项管执行可靠性——进程怎么死、状态怎么不丢、重复执行怎么被挡住；Long-running Task、Scheduling 两项管长任务特性——任务能挂几天、能异步等外部输入；Concurrency 一项管资源与并发；Human-in-the-loop、Cancellation 两项管人机协同——等人来的时候不占资源、不想等时能停；Observability 一项管治理，是前十一项能不能运维起来的前提。

持久化执行最怕的不是失败，而是失败了却不知道失败在第几步、当时装的是什么、那次调用花了多少钱。

### 1.3 分层结构

![长任务与持久化执行的分层：接入层、控制面、执行面与持久层四段，以及横切的治理与可观测](figs/agent-os-durable-layers.svg)

四段，自上而下。

**接入层**是 Agent Gateway：任务提交、查询、暂停、恢复、取消。它是外部世界唯一能碰到的面，长任务的异步语义也从这里开始——提交即返回，不阻塞。

**控制面**是这一层的全部逻辑所在，八个部件各管一段：任务服务管生命周期与执行实例，工作流引擎管编排，任务调度器管分发，状态机管状态转换的合法性，检查点管理器管执行位置，恢复管理器管故障接管，审批服务管人工等待，资源治理管并发与配额。控制面不执行任何耗时动作，它只做决定。

**执行面**是真正干活的 Worker：Agent Worker 跑推理与编排，工具 Worker 跑外部调用，计算 Worker 跑重活，沙箱 Worker 跑模型生成的代码，模型 Worker 跑纯推理调用，多 Agent Worker 跑多 Agent 之间的协作。执行面应该尽可能无状态——它拿到的每一份状态都是从持久层读来的。

**持久层**是六类存储：状态库存任务与工作流状态，事件库存执行事实，检查点库存执行位置，产物库存中间结果与文件，对象存储放大文件，记忆库存跨任务的记忆。

右边一条是横切所有段的治理与可观测：链路追踪、指标、审计、成本归因与评估。

Worker 可以缓存状态，恢复用到的执行位置、产物引用与外部调用记录必须有持久副本。本文采用两种恢复路径作为对照：解释器加载快照与增量事件，重放式引擎按事件历史重跑控制流。两种路径都需要明确哪些结果已经提交。

### 1.4 一次长任务的链路

![一次长任务的完整链路：提交、编排、执行、等待与恢复、回传五段](figs/agent-os-durable-chain.svg)

链路五段。

**提交**：调用方 POST 一个任务，拿到 job_id 与 run_id，HTTP 202 立即返回。任务此刻只是排队中，谁也没开始执行。

**编排**：工作流引擎把目标拆成带依赖的子任务，落成执行计划，调度器按依赖就绪情况分发给 Worker。

**执行**：Worker 领取任务并建立租约，跑 Activity（一次具体的模型调用或工具调用），每完成一个 Activity 就写检查点。

**等待与恢复**：这是长任务独有的段落。任务可能因为等待审批、等待子任务、等待定时器而进入 WAITING，Worker 与算力当场释放；也可能因为 Worker 宕机而由别的 Worker 接管，从检查点接着跑。两件事在任务状态上看起来相似——都不在执行——但唤醒来源完全不同：一个是外部事件，一个是租约失效。

三类等待源的落地方式不一样。人工审批靠审批服务把审批结果作为事件投递过来；子任务完成靠执行面的结果回传事件带出依赖就绪；定时等待没有外部系统，得靠自己记：定时点作为一等事件写进事件日志，记录到期时刻与到期后要做的事，由控制面按到期扫描唤醒。定时器的状态因此不能只放在任何进程的内存里——进程一死，那个时间点就永远等不到。写入事件日志还带来一个好处：恢复时能看出这个任务当时在等什么、等了多久、有没有过期。

**回传**：执行结果以事件与产物的形式落库，进度通过 SSE 推给订阅方。调用方随时可以拿 job_id 查当前状态、当前步骤、已完成的节点清单。

这条链路上最容易被忽略的是「等待与恢复」这一段里的分叉：等待是**主动挂起**，恢复是**被动重放**。前者要有人或某个事件来唤醒，后者要有人确认旧 Worker 真的不会再写状态——这就是围栏令牌存在的理由。

### 1.5 五条原则

**执行与状态分离。** Worker 无状态化，状态独立持久化。

**编排与执行分离。** 工作流负责控制流，Activity 负责具体执行。LLM 推理、外部 API 调用这些不确定的操作必须封装成 Activity，把结果持久化，而不是直接写进工作流逻辑。

**控制面与数据面分离。** 调度系统不承担实际计算。控制面延迟要低、执行面可以慢，两者的伸缩策略完全不同。

**等待与资源占用分离。** 等审批、等子任务、等定时器期间，只保留持久化状态，不占 Worker、线程、连接与沙箱。

**推理与持久化分离。** 模型输出是非确定性结果，一旦产生就当作事实持久化，恢复时直接复用而不是重新推理。

第五条容易被质疑：为什么不干脆重新推理一次？因为推理代价高，结果也不稳定。同一份上下文重新推理，可能给出不同结论，恢复出来的任务与中断前已经不是一件事了。

## 二、任务模型：把一次调用拆成六层

### 2.1 六个层级

![任务的六个层级：Job、Workflow、Workflow Run、Task、Activity 与 Attempt](figs/agent-os-durable-task.svg)

一次 Agent 调用不是一个任务，而是六层。

| 层级 | 是什么 | 例子 |
| --- | --- | --- |
| Job | 用户提交的业务目标 | 生产环境故障排查 |
| Workflow | 流程定义 | 排查流程的五个阶段 |
| Workflow Run | 流程的运行实例 | 这次排查的第 3 次执行 |
| Task | 可独立调度的任务单元 | 分析异常日志 |
| Activity | 具体执行动作 | 检索日志、聚类异常 |
| Attempt | Activity 的一次执行尝试 | 第 2 次重试 |

分层不是为了术语整齐，是为了让重试与恢复有明确的粒度。日志检索失败要重试，重试的是 Activity 的一次 Attempt；根因推理失败要重试，重试的是整个 Task。粒度选错，重试就会连着已经成功的步骤一起重来。

一次故障排查展开成的样子：

```text
Job: 生产环境故障排查
 └─ Workflow Run
     ├─ Task: 指标分析
     │   ├─ Activity: 查询指标
     │   └─ Activity: 异常解读
     ├─ Task: 日志分析
     │   ├─ Activity: 检索日志
     │   └─ Activity: 异常聚类
     ├─ Task: 事件链回溯
     ├─ Task: 根因推理
     └─ Task: 生成分析报告
```

### 2.2 Task 数据结构

```python
class AgentTask(BaseModel):
    task_id: str
    job_id: str
    workflow_run_id: str
    parent_task_id: str | None

    tenant_id: str
    agent_id: str
    agent_version: str

    task_type: str
    status: TaskStatus
    priority: int

    input: dict
    output: dict | None

    checkpoint_id: str | None
    current_activity: str | None

    retry_count: int
    max_retries: int
    timeout_seconds: int

    worker_id: str | None
    lease_expires_at: datetime | None

    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
```

七个字段决定了这套东西能不能撑住长任务：

- `job_id` 把所有子任务挂回同一个业务目标。没有它，跨小时的排查会碎成一堆互不相识的 Task
- `parent_task_id` 建立父子关系，父任务才能等子任务
- `workflow_run_id` 关联运行实例，重放与对比才有锚点
- `checkpoint_id` 指向最近一次有效检查点，恢复的入口
- `agent_version` 保证恢复时用的是同一版 Agent 逻辑。代码改了但任务还在跑，恢复后跑的是新逻辑，等于中途换了人
- `tenant_id` 多租户隔离的依据
- `lease_expires_at` Worker 租约的到期时间，故障接管的依据

### 2.3 不要越级调用

最常见的模型错误是把 Job 当成 Task 用：提交一个任务，里面直接调工具、调模型、拼结果。

这么写在小任务上没问题，长任务上会出三个错：

**失败粒度错位。** 整个 Job 成了一个重试单位，工具调用失败一次，前面所有成功的调用都要重跑。

**无法部分恢复。** 没有子任务边界，也就没有检查点边界，只能从头再来。

**取消不彻底。** 取消 Job 时不知道该停在哪一步，工具调用停不下来，沙箱还在烧钱。

正确的做法是两层拆开：Job 是业务边界，Task 是调度边界，Activity 是执行边界。三层各自能独立失败、独立重试、独立取消。

## 三、状态机：任务在十种状态之间走

### 3.1 十个状态

```python
class TaskStatus(str, Enum):
    CREATED = "created"
    QUEUED = "queued"
    RUNNING = "running"

    WAITING = "waiting"
    PAUSED = "paused"
    RETRYING = "retrying"

    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"
    TIMED_OUT = "timed_out"
```

其中三个中间态撑起了长任务：

- **WAITING**：任务本身没问题，在等外部事件——等审批、等子任务完成、等定时器
- **PAUSED**：有人按了暂停，等人来恢复
- **RETRYING**：刚失败过，等退避时间到了重排

### 3.2 WAITING 与 PAUSED 与 RETRYING

三者看起来都是「没在跑」，行为却完全不同。

| 状态 | 谁能让它结束 | 需要什么才能继续 | 等待期间占资源吗 |
| --- | --- | --- | --- |
| WAITING | 外部事件（人工审批、子任务完成、定时器到期） | 对应的事件或信号 | 不占 |
| PAUSED | 人 | 显式恢复指令 | 不占 |
| RETRYING | 退避计时器 | 退避时间到 | 不占 |

把 WAITING 和 PAUSED 合成一个状态是最常见的省事做法，代价是：任务挂起后没法区分是「在等审批」还是「有人按了暂停」，恢复时的逻辑就得写成一大坨 if。审批场景下这尤其致命——审批通过的信号到了，任务却因为状态是 PAUSED 而没人理它。

RETRYING 也不能省。没有它，重试就是在 RUNNING 状态里直接再跑一遍，监控上看不出这个任务正在退避，容量统计也全乱。

### 3.3 转换表与原子性

```python
ALLOWED_TRANSITIONS = {
    "created": ["queued", "cancelled", "timed_out"],
    "queued": ["running", "cancelled", "timed_out"],
    "running": ["waiting", "paused", "retrying",
                "completed", "failed", "cancelled", "timed_out"],
    "waiting": ["queued", "cancelled", "timed_out"],
    "paused": ["queued", "cancelled", "timed_out"],
    "retrying": ["queued", "failed", "cancelled", "timed_out"],
}
```

三条约束：

**只能由状态机改状态。** Worker 不允许直接写库改状态，只能发命令给状态机，由状态机校验转换合法性后落库。例如 running → completed 要同时验证必需节点和结果引用已提交，否则观察到完成状态的调用方仍可能取不到结果。

**转换必须原子。** 一个事务里同时校验旧状态、写新状态、写事件、写检查点：

```sql
UPDATE task_runs
SET status = :new_status,
    version = version + 1,
    updated_at = now()
WHERE id = :task_id
  AND status = :expected_status
  AND version = :expected_version;
```

更新行数为零说明有人抢先改了状态，这次转换作废，重新读取再判断。

**终态不可回退。** COMPLETED、FAILED、CANCELLED、TIMED_OUT 是终态，从终态回到 RUNNING 不是「恢复」，是「重跑」，必须显式发起一次新的 run，而不是把旧任务改回去。

### 3.4 超时与重试耗尽是两种终态

超时不是失败的一种，是独立的终态。区别在排查时很要紧：超时的任务大概率是「慢」而不是「错」，重新跑一次可能还是慢；失败的任务是「做不动」，重跑可能遇到同样的问题。

单次 Activity 超时先记在该次 Attempt，按剩余预算与操作安全性决定是否重试。重试次数用尽可以落 FAILED；队列等待、重试窗口或 Task 截止时间用尽则按本文的策略落 TIMED_OUT，并保留具体原因。

## 四、持久化执行引擎：执行不依赖进程

### 4.1 两种模式

传统写法：

```python
async def run_agent(task):
    plan = await planner.generate(task)
    result = await execute_tools(plan)
    report = await llm.generate(result)
    return report
```

这段代码本身没问题，问题在它的隐含假设：三个调用之间共享的是**进程的内存**。进程在，计划、结果、报告都在；进程不在，全没了。中间任何一个调用失败，已经完成的调用会被重做。

持久化写法：

```python
async def run_agent(run_id):
    state = await state_store.load(run_id)

    if "plan" not in state.completed_steps:
        state.plan = await planner.generate(state.input)
        await checkpoint.commit_step(state, "plan")

    if "execute_tools" not in state.completed_steps:
        state.tool_result = await execute_activity(
            run_id=run_id,
            activity="execute_tools",
            plan=state.plan,
        )
        await checkpoint.commit_step(state, "execute_tools")

    if "report" not in state.completed_steps:
        state.report = await llm.generate(state.tool_result)
        await checkpoint.commit_step(state, "report")

    return state.report
```

这是显式检查点写法：每一步把结果和完成标记一起提交，空集合、空字符串等合法输出仍可复用。进程在第二步崩溃时，第一步已提交的结果可以直接使用，第二步则要根据调用记录决定是否重试或对账。

生产环境还要在这段示意之外解决四件事：并发控制、原子提交、幂等、以及执行结果本身的不确定——外部系统到底成没成，本地不一定知道。这四件事分别由 3.3 的原子转换、8.3 的幂等键、8.5 的结果核对与 10.7 的并发维度处理。

### 4.2 Workflow 与 Activity 分离

把「编排」和「执行」分开，是持久化执行的地基。

| Workflow | Activity |
| --- | --- |
| 负责流程编排 | 负责具体执行 |
| 状态转换 | 模型调用 |
| 条件分支 | 外部 API 调用 |
| 并行与汇聚 | 数据库查询 |
| 等待外部事件 | 文件处理 |
| 超时与重试决策 | 外部系统操作 |

拆分之后，Workflow 侧不出现任何会因外部世界而变化的东西：没有直接的网络调用，没有直接的数据库查询，没有模型调用。所有这些都被封成 Activity，Activity 的结果持久化。

事件历史已记录完成的 Activity，重放式引擎直接注入已记录结果。业务代码调用引擎的 Workflow API 即可，由引擎匹配历史记录。显式检查点方案则由编排代码读取已提交的完成标记。

### 4.3 确定性的边界

重放式引擎要求 Workflow 在同一份历史下产生一致的命令序列。时间、随机数、外部读结果与运行时配置都可能随重放改变。优先使用 SDK 提供的确定性时间或随机接口，外部查询封装成 Activity 并记录结果。以 Temporal Python SDK 为例，Workflow 可以用 `workflow.now()` 和 `workflow.random()`，Activity 才执行真实的网络或数据库调用。参见 [Temporal Workflow 概念](https://docs.temporal.io/workflows)与 [Temporal Python SDK](https://github.com/temporalio/sdk-python#workflow-code)。

使用历史中已记录的配置版本继续运行。发布新版本时，保留旧版本的执行能力，或者通过引擎支持的版本迁移机制兼容正在运行的历史。

这里要分清两个词：重放是重建状态，不产生新的外部副作用；重试是重新发起一次执行，会。恢复走的是重放——已完成的 Activity 直接注入历史结果，不重新调用外部系统；重试走的是重新执行。两者不可互换：把恢复写成重试，代价是每次恢复都可能重复一次发邮件、一次扣款、一次创建工单。

## 五、检查点：把执行位置钉进存储

### 5.1 为什么需要检查点

假设一个任务有 100 个 Activity，执行到第 80 个时 Worker 宕机。

没有检查点：第 80 个 Activity 失败，第 1 到 79 个全部重做。假设每个 Activity 一次模型调用、每次三十秒、每次四毛钱，重做一次就是四十分钟、三十来块，还不算工具调用的副作用。

有检查点：从最后一个已落盘的检查点恢复——按每个 Activity 写一次检查点的策略，那就是第 79 个，只处理尚未提交的第 80 个。

检查点的价值不在于「恢复快」，而在于**恢复的起点是确定的**。没有检查点，恢复逻辑得靠猜——猜到哪一步做完了、哪些结果还能用。猜错了就是重复副作用。

### 5.2 检查点存什么

```python
class AgentCheckpoint(BaseModel):
    checkpoint_id: str
    workflow_run_id: str
    task_id: str

    sequence: int
    current_activity: str
    execution_state: dict

    context_snapshot_ref: str
    memory_snapshot_ref: str

    completed_activities: list[str]
    pending_activities: list[str]

    artifact_refs: list[str]

    workflow_version: str
    agent_version: str

    created_at: datetime
```

八类内容：

- **当前执行位置**：`current_activity` 与 `sequence`，恢复的起点
- **已完成的 Activity**：`completed_activities`，恢复时直接跳过的清单
- **待执行的 Activity**：`pending_activities`，恢复时要接着跑的清单
- **执行状态**：`execution_state`，工作流变量
- **上下文与记忆快照的引用**：`context_snapshot_ref`、`memory_snapshot_ref`，只存引用不存内容——这里的快照指上下文与记忆的不可变副本，与检查点不是一回事
- **中间产物引用**：`artifact_refs`
- **版本**：`workflow_version` 与 `agent_version`，保证恢复的是同一套逻辑
- **序号**：`sequence`，快照的先后顺序

只存引用不存内容这一条要守住：检查点写得越胖，写它的代价越大，而写检查点的动作往往紧跟在关键 Activity 之后——它自己就可能成为延迟瓶颈。

### 5.3 什么时候写

| 时机 | 写什么 |
| --- | --- |
| 任务规划完成 | 完整执行计划 |
| 模型推理完成 | 推理结果与用量 |
| 工具调用完成 | 调用结果 |
| 子任务完成 | 子任务结果与汇总 |
| 进入等待状态 | 等待原因与关联标识 |
| 人工审批之前 | 待审批动作与参数 |
| 关键外部操作之前 | 执行意图 |
| 关键外部操作之后 | 执行结果 |
| 普通内存变量变化 | 不写 |

「关键外部操作之前」记执行意图、「之后」记执行结果，这两条看着多余，实际是排查重复副作用时唯一能自证清白的材料。只有结果没有意图，就说不清这次操作是谁发起的；只有意图没有结果，就说不清它成没成。

最后一行同样重要：每个内存变量变化都存一次全量快照，会把存储和 IO 拖垮。检查点的触发要挑在**有外部可见影响**的节点上。

### 5.4 四种检查点方案

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 全量检查点 | 恢复简单，读一次就够 | 存储与写入开销随状态增长 |
| 增量检查点 | 存储成本低 | 恢复要合并，链断了就废 |
| 事件溯源 | 可审计、可重放 | 实现复杂，读状态要重放事件 |
| 检查点加事件 | 兼顾恢复与审计 | 要维护两者一致 |

实践里用的是最后一种：**周期性全量检查点 + 检查点之后的增量事件**。

```text
Event 1 → Event 2 → Event 3
                      ↓
                 Snapshot 1
                      ↓
Event 4 → Event 5 → Event 6
                      ↓
                 Snapshot 2
                      ↓
Event 7 → Event 8 → Failure
```

恢复时读最近的有效检查点，把之后的事件重放一遍，状态就回来了。事件同时也是审计材料，一次任务从头到尾发生过什么，读事件就够了。

### 5.5 恢复的五步

1. 加载最近一个有效检查点；
2. 读取该快照之后的全部事件；
3. 重放事件重建执行状态；
4. 比对已完成与待执行清单，确定从哪个 Activity 接着跑；
5. 恢复执行并继续推进。

快照要记下最后纳入的事件序号。接管者先取得执行权，从该序号之后重放到一个明确的上界；重放期间到达的审批等事件可继续持久化，随后补读。提交下一次状态转换时校验读取的事件序号和围栏令牌；两者任一变化就重新读取，避免覆盖并发推进的历史。

### 5.6 两条恢复路径

![两条恢复路径：左边是检查点恢复（加载最近有效快照 → 重放快照之后的事件 → 继续执行），右边是事件溯源重放（事件 1 … n → 重演控制流 → 注入已记录结果 → 继续执行），中间虚线标出重放与重试的边界，边界之外只剩幂等键一道防线](figs/agent-os-durable-replay.svg)

同一件事有两种做法，取决于引擎把状态存在哪儿。

**检查点恢复**读最近一个有效快照，把快照之后的事件按序重放，状态回到崩溃前的那一步。快照之间的间隔越长，要重放的事件越多，恢复越慢。**事件溯源重放**不读快照，从第一个事件开始重演控制流；重演到某个 Activity 时，引擎把历史里已记录的结果注入进去，不再调用外部系统。重演的范围更大，但历史同时就是完整的执行记录，审计与回放读的是同一份数据。

图中间那道虚线是两条路径共同的边界：一条走重放，一条走重试。恢复路径上混进重试，就意味着重新发起了一次执行，副作用可能再来一遍。虚线右侧挂着的红框是这条边界之外唯一能用的防线——非确定性副作用靠幂等键挡住，而幂等键必须由确定性输入派生；边界怎么划见 4.3，键怎么派生见 8.3。

## 六、事件溯源：事件是执行事实的权威

### 6.1 事件模型

```python
class ExecutionEvent(BaseModel):
    event_id: str
    workflow_run_id: str
    task_id: str

    sequence: int
    event_type: str
    payload: dict

    timestamp: datetime
    schema_version: int
```

事件是不可变的。典型类型有十三种：

| 事件 | 记什么 |
| --- | --- |
| WorkflowStarted | 任务输入 |
| PlanGenerated | 执行计划 |
| TaskScheduled | 任务入队 |
| TaskStarted | 开始执行 |
| LLMCallCompleted | 模型结果与用量 |
| ToolCallRequested | 工具调用意图与参数 |
| ToolCallCompleted | 工具结果 |
| CheckpointCreated | 检查点标识 |
| ApprovalRequested | 待审批动作 |
| ApprovalReceived | 审批结果 |
| TaskRetried | 重试次数与原因 |
| TaskCompleted | 任务产出 |
| WorkflowCompleted | 整体结束 |

`sequence` 在同一个 run 内严格递增，恢复与重放都靠它定序。

### 6.2 事件日志的六种用途

状态重建只是其中一种。事件日志支撑六件事：状态重建、完整执行历史、故障定位与审计、Agent 行为分析、任务回放、执行成本统计。

成本统计这一项常被忽略但很有用：把每个事件里的 token 用量、模型名、工具耗时累加起来，就能算出「这个 Job 花了多少钱」。成本按事件归因，比按请求归因准得多——一次请求里可能有三段执行，各段的成本天差地别。

### 6.3 事件存储与可观测的边界

| | Event Store | Observability |
| --- | --- | --- |
| 记什么 | 业务执行事实 | 链路、指标、日志 |
| 可变性 | 不可变，只追加 | 可采样、可丢弃 |
| 保留期 | 与业务任务同寿 | 通常几天到几周 |
| 用途 | 状态恢复、审计、回放 | 监控、告警、诊断 |

两者不能互相替代。拿日志系统当执行状态的唯一来源，遇到日志采样、日志过期、日志丢失时，任务就恢复不回来了；拿事件存储当监控系统，则会被里面那些「每一步都记一笔」的噪音淹掉。

工程上常见的错误是只建了其中一套，然后指望它干两件事。可靠的做法是分开建：事件存储保证不丢，监控系统保证够用。

### 6.4 事务性发件箱

有一个经典问题：

```text
数据库更新成功  →  消息发送失败  →  任务无法继续执行
```

数据库和消息队列是两个系统，没有跨系统的原子提交。直接「先写库再发消息」，写库成功发消息失败，任务就卡在那儿；反过来「先发消息再写库」，消息到了但状态还没落，下游查不到这个任务。

事务性发件箱的做法是把两件事塞进同一个数据库事务：

```text
Database Transaction
  ├─ 更新 Task State
  ├─ 写入 Execution Event
  └─ 写入 Outbox Event
  同一事务提交
        ↓
Outbox Dispatcher  →  Message Queue  →  Worker
```

事件与状态在同一个事务里落库，不会出现「状态变了但事件丢了」。发件箱由独立的投递器扫描，把未投递的事件发到消息队列，投递成功后标记。

代价是投递可能重复——事务提交了但投递器还没来得及标记就崩了，重启后会再发一次。所以消息消费者必须幂等，这不是可选项。

## 七、故障接管：Worker 死了谁来接手

### 7.1 恢复链路

![Worker 故障后的接管链路：租约失效、重新调度、检查点恢复与围栏校验](figs/agent-os-durable-recovery.svg)

七步：

1. Worker 领取任务，同时建立租约（写入 worker_id 与租约到期时间）
2. Worker 执行 Activity
3. 持久化执行结果与检查点
4. Worker 异常退出
5. 心跳超时，租约失效
6. 调度器扫到失效租约，把任务重新入队
7. 新 Worker 加载检查点，恢复执行

第五步是唯一的触发点。调度器不靠「Worker 挂了」这个事件——它根本收不到——而靠租约到期这个事实。

### 7.2 心跳与租约

```python
async def heartbeat(task_id, worker_id, token):
    while True:
        renewed = await lease_store.renew(
            task_id=task_id,
            worker_id=worker_id,
            fencing_token=token,
            ttl=90,
        )
        if not renewed:
            raise LeaseLost(task_id)
        await asyncio.sleep(15)
```

| 参数 | 示例值 | 定这个值的依据 |
| --- | --- | --- |
| 心跳间隔 | 15 秒 | 与调度器的 Worker 注册心跳同频 |
| 租约有效期 | 90 秒 | 允许多次续约失败，具体按延迟和接管目标定 |
| 恢复扫描间隔 | 10 秒 | 扫描持续及时完成时，发现到期租约的额外上界 |
| Activity 超时 | 300 秒 | 模型调用与工具调用的耗时差异很大，按任务类型配 |

心跳续约和 Activity 执行要独立推进。90 秒的租约可以覆盖一个运行 300 秒的 Activity，只要它每次到期前续约成功。一旦租约已经过期，续约必须失败；Worker 停止后续操作，并尽力取消正在执行的调用。恢复扫描和重新入队也应各自监控积压。

按这组配置，最后一次成功续约后到扫描发现失效约为 90 至 100 秒，另计扫描排队、接管事务和重新调度的实际延迟。

### 7.3 网络分区与围栏令牌

只看心跳会漏掉一种情况：网络分区。

```text
1. Worker A 与调度中心断开连接
2. 调度中心认为 A 已宕机，租约失效
3. Worker B 接管任务
4. Worker A 其实还在跑，只是联系不上调度中心
```

此时 A 和 B 同时在执行同一个任务。要挡住 A 的写入，需要三样东西：

- **租约**：任务执行权的一段时间内的独占
- **围栏令牌**：单调递增的执行令牌，接管一次就加一
- **CAS**：基于版本号的条件更新

```text
Task A
 ├─ Worker A  └─ Fencing Token = 101
 └─ Worker B  └─ Fencing Token = 102
```

提交状态时把令牌带上：

```sql
UPDATE task_runs
SET status = :new_status,
    version = version + 1
WHERE id = :task_id
  AND status = :expected_status
  AND version = :expected_version
  AND fencing_token = :token
  AND lease_expires_at > statement_timestamp();
```

这道更新由状态机代为执行，Worker 只提交带围栏令牌的状态变更命令；命中零行时先分清是「令牌过期」还是「版本已被别人推进」，前者静默丢弃，后者重新读取再判断。

Worker B 接管后令牌变成 102，A 手里的 101 再也提交不上去——它的更新会命中零行，被静默丢弃。

围栏令牌比「检查 worker_id 还是不是我」更可靠。Worker A 拿着自己的 worker_id 去提交，数据库一看 worker_id 没变，照样放行；令牌则是每次接管都会变的。

### 7.4 重复执行窗口

围栏令牌只能挡住**状态提交**，挡不住**已经发出的外部操作**。

Worker A 已经发出创建工单的请求，租约到期前工单可能已经创建。Worker B 即使用更新的围栏令牌提交，下游也可能再创建一张。下游支持围栏时，可以用它拒绝过期所有者的写入；对同一逻辑操作去重，还需要下游接受稳定的业务幂等键，或有能确认结果的业务协议。

## 八、重试与幂等：重试不能变成重复下单

### 8.1 退避与抖动

```python
class RetryPolicy(BaseModel):
    max_attempts: int = 5
    initial_interval: float = 1
    backoff_coefficient: float = 2
    max_interval: float = 60

    non_retryable_errors: list[str] = []
```

退避公式：

```text
T_cap(n) = min(T_max, T_0 × 2^(n-1))
T_n = Uniform(0, T_cap(n))
```

| 重试次序 | 等待上界 |
| --- | --- |
| R1 | 1 秒 |
| R2 | 2 秒 |
| R3 | 4 秒 |
| R4 | 8 秒 |

`max_attempts = 5` 包含首次执行，因此最多四次重试。

上表给出全抖动的取值上界。实际等待在零与上界之间抽样，避免这样一个场景：下游服务刚恢复，上百个任务同时在第 4 次重试，退避值全是 8 秒，于是这批请求在同一秒涌过去，把刚恢复的下游再次打挂，然后进入下一轮循环。

定下一次执行时间时还要检查剩余重试窗口和任务截止时间：退避时刻不能落在重试窗口之外，也不能晚于任务截止时间。这个时点由调度器保存并负责到点执行——延迟队列具体怎么落地本篇不展开，只要求这一层把时点交给一个可靠的计时器：计时器的状态不能只放在某个进程的内存里，进程重启之后，到点的任务仍然要被重新入队。

另外要注意 `non_retryable_errors`：参数校验失败、权限不足、业务规则冲突这三类重试一万次也是同样的结果，必须显式列出来不进重试队列。清单漏了一条，任务就会安静地耗尽所有重试次数才失败。

### 8.2 错误分类

| 错误类型 | 是否重试 | 处理策略 |
| --- | --- | --- |
| 网络超时 | 视操作而定 | 读请求退避重试，写请求使用下游幂等键或先核对结果 |
| 模型限流 | 是 | 退避并降级模型 |
| 模型服务端错误 | 是 | 重试或换模型 |
| 参数校验失败 | 否 | 修正参数或重新规划 |
| 权限不足 | 否 | 终止或申请授权 |
| 业务规则冲突 | 否 | 走业务处理 |
| Worker 宕机 | 是 | 重新调度 |
| 人工审批拒绝 | 否 | 终止任务 |

这张表和退避策略是两件事：表决定**能不能重试**，策略决定**隔多久重试**。把两者混在一个配置里，最常见的后果是把「参数错了」也配成退避重试，于是任务安静地失败五次，而错误原因一直没人看。

### 8.3 幂等键与执行记录

Agent 最容易出问题的动作是带副作用的调用：

```text
Agent 创建工单  →  外部系统创建成功  →  Worker 尚未保存结果时宕机
                →  恢复后再次创建工单  →  两张重复工单
```

解法是给每个逻辑操作一个稳定的幂等键：

```python
idempotency_key = f"{workflow_run_id}:{activity_id}:{operation_id}"
```

三个部分分别对应：哪一次运行、哪个 Activity、Activity 里的第几个逻辑操作。同一个逻辑操作的所有重试必须用同一个键——重试时如果重新生成键，幂等就失效了。

这三个部分都得是确定性输入。`workflow_run_id` 与 `activity_id` 来自状态，天然确定；`operation_id` 必须是 Activity 内部按固定顺序数出来的序号，不能用随机数或当前时间。重放一次会重新走一遍同样的控制流，只有序号是确定的，重建出来的键才和当初那次一样；键一变，下游就认不出这是同一件事，幂等与围栏两道防线一起失效。

执行记录表：

```sql
CREATE TABLE activity_executions (
    id BIGSERIAL PRIMARY KEY,
    idempotency_key VARCHAR(255) NOT NULL UNIQUE,
    status VARCHAR(32) NOT NULL,
    result JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
```

执行流程是三步：拿到幂等键先查执行记录；已 COMPLETED 就直接返回已有结果，RUNNING 或 UNKNOWN 先按 8.5 的办法核对下游；确认为未执行才执行，但执行记录要先以 RUNNING 落库再调外部调用，落 COMPLETED 后再回传结果。唯一约束在这里兜底——两个 Worker 同时插入同一条记录时，其中一个会被数据库拒绝，它拿到的正是「已经有人在做这件事」的信号，不需要再发一次请求。

### 8.4 三种执行语义

| 语义 | 含义 | 后果 |
| --- | --- | --- |
| At-most-once | 最多执行一次 | 可能丢失 |
| At-least-once | 至少执行一次 | 可能重复 |
| Exactly-once | 恰好一次效果 | 成本最高 |

分布式系统里跨系统的 Exactly-once 很难，成本极高。生产级的 Agent 通常采用另一条路：

**At-least-once 调度 + 幂等执行 + 结果核对**，在业务层面实现「有效的一次」。

调度层不去追求不重复——网络分区时没人能保证不重复，也不该为此阻塞交付。重复交给执行层的幂等键消化，不确定交给结果核对消化。

### 8.5 结果核对：UNKNOWN 状态

最难处理的是这一种：外部系统**已经成功**，但本地没收到响应。

```text
调用外部系统  →  外部系统执行成功  →  响应在网络上丢了
              →  本地状态是 UNKNOWN
```

这时候直接重试会重复副作用，直接当失败会丢结果。正确做法是先核对：

```text
收到 UNKNOWN
   ↓
用业务标识去下游查这次操作的结果
   ↓
查得到  → 补写本地结果，标记成功
确认未执行 → 按当前权限与预算重试
暂时查不到 → 保持 UNKNOWN，按期限继续核对
```

所以执行记录的状态不能只有「成功/失败」，至少要有 RUNNING、UNKNOWN、COMPLETED、FAILED 四种。UNKNOWN 是唯一一个「需要额外动作才能定性」的状态。

创建工单时可以带上可查询的外部单号。下游若支持稳定幂等键，在其去重有效期内可重发同一个键。查询存在延迟或下游两种能力都缺失时，保留 UNKNOWN 并按策略转人工；查询暂时为空无法证明请求未执行。

## 九、人工审批与长等待

### 9.1 等待的八步

```text
Agent 生成执行计划
  → 识别需要人工确认的操作
  → 持久化检查点
  → 任务进入 WAITING
  → 释放 Worker 与计算资源
  → 用户审批
  → 审批事件触发调度
  → 恢复任务继续执行
```

第五步是关键。等待期间如果继续占着 Worker，一个等待审批的任务就把一个执行槽位占住了。几十个任务排队等审批，可以把整个执行池占满，而它们一个字节的数据都没在算。

### 9.2 审批模型

```python
class ApprovalRequest(BaseModel):
    approval_id: str
    workflow_run_id: str
    task_id: str

    action: str
    action_payload: dict
    risk_level: str

    approver_id: str | None
    status: str

    expires_at: datetime
    created_at: datetime
```

`action_payload` 要存**完整**的待执行动作与参数，不能只存一个描述。审批人看到的是参数，批的是参数，执行时也必须执行同一份参数——中途被人改过参数再执行，审批就名存实亡。稳妥做法是把参数算一个哈希写进审批单，执行前先比对哈希。

### 9.3 挂起与唤醒

```python
async def wait_for_approval(state):
    approval = await approval_service.create(
        task_id=state.task_id,
        action=state.pending_action,
    )

    await checkpoint.save(state)

    await workflow.suspend(
        reason="waiting_approval",
        correlation_id=approval.approval_id,
    )


async def on_approval_received(event):
    await workflow_engine.signal(
        workflow_run_id=event.workflow_run_id,
        event_type="approval_received",
        payload=event.model_dump(),
    )
```

唤醒靠事件，不靠轮询。轮询意味着每个挂起的任务都要定时去问一遍审批状态，任务一多，轮询本身的负载就不可忽略了。

### 9.4 审批事件的四道校验

审批事件是从外部来的，不能想当然地信：

- **身份校验**：事件来源是不是审批服务本身，签名或令牌对不对
- **有效期校验**：`expires_at` 过了没，过期的审批不该再能唤醒任务
- **去重**：同一个审批事件可能被投递多次，重复唤醒要幂等
- **内容绑定**：事件里的动作与任务挂起时记录的动作是不是同一个，哈希对不上就拒绝

最后一条最容易被漏。攻击者拿到一个合法的审批事件，替换成另一个动作再投进来，任务就会执行没被审过的操作。审批是整条链路上唯一由人参与的环节，它一旦可篡改，整条链路的可信度就没了。

## 十、运行时的约束：超时、取消、调度与背压


### 10.1 七级超时

| 超时类型 | 管什么 |
| --- | --- |
| 工作流超时 | 整个流程的最大执行时长 |
| 任务超时 | 单个 Task 的最大执行时长 |
| Activity 超时 | 单次执行的最大时长 |
| 队列超时 | 排队等待的最长时间 |
| 心跳超时 | Worker 多久不上报算失效 |
| 审批超时 | 等待人工的最长时间 |
| 重试窗口 | 全部重试加起来的时间上限 |

```python
class TimeoutPolicy(BaseModel):
    workflow_timeout: int = 86400
    task_timeout: int = 7200
    activity_timeout: int = 300
    queue_timeout: int = 600
    heartbeat_timeout: int = 90
    approval_timeout: int = 3600
    retry_window: int = 1800
```

工作流截止时间约束全程，任务、审批和重试窗口按各自的起算点计时，单次调用使用自身上限与上层剩余时间的较小值。串行阶段用时间之和估算，包含并行分支时看关键路径。心跳超时用于判定执行权是否到期，独立于业务阶段超时。

必须审批的操作在审批到期后保持未授权，可以终止该步骤或转人工工单。只有策略事先明确允许的低风险分支才能自动继续。

### 10.2 取消传播

父任务取消后，取消信号要向下传播：

```text
Parent Workflow  ── 取消请求 ──→  子任务 A / 子任务 B / 子任务 C
                                        ↓
                                 资源释放与状态收敛
```

父任务先记录取消请求并禁止新动作。子任务在安全点停止并报告终态；超过取消宽限期的执行须撤销提交权，并登记待清理资源或未知外部结果。父任务在平台侧收敛后转 CANCELLED，待对账和补偿事项仍可独立追踪。


### 10.3 三种取消

| 方式 | 做什么 | 适用 |
| --- | --- | --- |
| 协作式取消 | 在下一个安全检查点停止 | 有外部副作用的步骤 |
| 强制取消 | 终止执行进程或隔离环境 | 沙箱里的死循环代码 |
| 补偿式取消 | 取消后执行必要的业务补偿 | 已经产生了业务影响 |

强制取消用起来最直接，但它会在任意位置掐断——如果这时候正在写文件或正在调用外部系统，就留下半个状态。沙箱里跑的是模型生成的代码，强制杀进程是常规操作；跑的是业务逻辑时，就得用协作式取消。

无论哪种取消，**已经发生的外部操作不会自动撤销**。取消一个创建过工单的任务，工单还在。这正是补偿机制要解决的。


### 10.4 队列划分与独立 Worker Pool

| 队列 | 装什么 |
| --- | --- |
| agent.task.high | 高优先级业务任务 |
| agent.task.normal | 普通任务 |
| agent.task.background | 后台与可延迟任务 |
| agent.task.model | 模型调用 |
| agent.task.tool | 工具调用 |
| agent.task.compute | 计算任务 |
| agent.task.sandbox | 沙箱任务 |
| agent.task.retry | 重试任务 |
| agent.task.dead-letter | 死信 |

不同类型用独立的 Worker Pool。理由很实际：一个跑数据分析的计算任务可能占住核十分钟，如果它和模型调用共用一个池，这一池里的模型调用就全在排队。反过来，用九个池意味着资源利用不均——某类任务空闲时另一类在排队。池的数量与容量要按各类的实际流量配，不是按类型数配。


### 10.5 优先级与老化

```python
class TaskPriority(IntEnum):
    CRITICAL = 100
    HIGH = 75
    NORMAL = 50
    LOW = 25
    BACKGROUND = 10
```

纯优先级调度有个副作用：低优先级的任务可能一直排不上，尤其在高优先级任务源源不断的时候。所以要加**老化**——任务在队列里每等一分钟，有效优先级加一，等待足够久之后，它会自己升到能插队的级别。

老化参数决定了两件事：低优先级任务最多等多久，以及高优先级任务的插队特权有多强。两者是对冲的，老化太快等于没有优先级。


### 10.6 背压

当下游处理不过来时，不该无限地创建任务：

```text
生产速度 > 消费速度
        ↓
    队列积压
        ↓
    背压控制
        ↓
限流 / 降级 / 延迟调度
        ↓
  系统恢复稳定
```

常用手段七种：令牌桶、信号量、分布式限流器、队列容量上限、准入控制、熔断、负载丢弃。

这七种作用点不同：令牌桶与信号量限制速率，队列容量上限限制积压深度，准入控制在入口就拒绝，熔断在下游已经不可用时快速失败，负载丢弃在系统过载时牺牲一部分请求保主体。

背压要落在**入口**而不是出口。等到队列积压到内存爆掉再处理，丢掉的就不只是流量了，还有已经排队的执行状态。


### 10.7 并发的八个维度

| 维度 | 谁在限制 |
| --- | --- |
| 全局并发 | 整个系统的总槽位 |
| 租户并发 | 单个租户占用的上限 |
| Agent 并发 | 单个 Agent 的并发上限 |
| 工作流并发 | 单个流程的并发上限 |
| 模型供应商并发 | 外部 API 的配额 |
| 工具并发 | 外部系统的承受力 |
| Token 速率 | 每分钟 token 配额 |
| 计算资源配额 | CPU、GPU、内存 |

```python
class ConcurrencyPolicy(BaseModel):
    global_limit: int = 1000
    tenant_limit: int = 100
    agent_limit: int = 50
    workflow_limit: int = 20

    llm_concurrency: int = 100
    tool_concurrency: int = 200

    tokens_per_minute: int = 1_000_000
    compute_slots: int = 500
```

租户这一维最容易被漏。少了它，一个租户的批量任务能吃光全局配额，其他租户全部排队。多租户产品的第一道公平性保障就是租户并发上限。


### 10.8 Saga 补偿

Agent 跨多个业务系统执行操作时，没有单个数据库事务能覆盖全部，只能用 Saga：

```text
T1: 创建业务工单
T2: 分配处理人员
T3: 提交后续处理请求
     ↓
   T3 执行失败
     ↓
   C2: 撤销人员分配
   C1: 关闭或撤销工单
```

```python
class SagaStep(BaseModel):
    action: str
    compensation: str
    input: dict
    compensation_input: dict


async def execute_saga(steps):
    completed = []

    try:
        for step in steps:
            result = await execute(step.action, step.input)
            completed.append((step, result))
    except Exception:
        for step, result in reversed(completed):
            await compensate(step, result)
        raise
```

什么时候该上 Saga，什么时候不该：同一个数据库里的多个写操作不要用 Saga，本地事务成本低得多，还有隔离性；操作跨多个系统、每一步都能给出对应的补偿动作，才轮到 Saga。Saga 的代价是只保证最终一致，不保证隔离性——中间状态对外可见，下游可能已经看到「工单已创建」，而补偿还没开始跑。

三个容易漏的点：

**补偿步骤本身也要持久化。** 补偿失败时不能从头再补偿一遍——那可能撤掉不该撤的东西。补偿的进度同样要落库。

**补偿要支持重试与幂等。** 补偿是对外部系统的写操作，同样可能重复。

**不可逆操作不能假设能回滚。** 发出去的短信、已经扣的款、已经通知到人的工单。要么在设计阶段就把它们放到 Saga 的最后一步，要么为它们准备人工介入的口子，而不是假设所有操作都能回滚。

## 十一、上下文、产物与动态规划

### 11.1 执行状态与上下文分开

| 数据 | 回答什么问题 |
| --- | --- |
| Execution State | 任务执行到哪一步 |
| Context State | 这次推理需要哪些信息 |
| Memory | 跨步骤跨任务的知识与经验 |
| Event History | 历史上发生过什么 |
| Artifact | 文件、报告、数据集等产物 |

长任务里上下文会持续增长。几十万条日志的检索结果如果全塞进对话，下一次模型调用就超窗了；就算压进窗口，每次都要重新发送，费用也跟着涨。

所以执行历史要完整保留，而模型上下文按当前步骤动态组装。前者是事实，后者是投喂。

### 11.2 上下文快照与重建

```python
class ContextSnapshot(BaseModel):
    goal: str
    current_activity: str
    plan_version: int

    execution_summary: str
    completed_results: list[str]
    pending_actions: list[str]

    memory_refs: list[str]
    artifact_refs: list[str]

    token_budget: int
```

恢复时不还原全部历史对话，而是按当前步骤重建必要上下文：

```text
Checkpoint ──┐
Event History┤
Memory Service├─→ Context Rebuilder ─→ Agent Runtime
Artifact Store┘
```

重建器做三件事：把状态恢复出来，按当前步骤筛选相关信息，按预算压缩。`completed_results` 存的是引用不是内容——真正要用的结果从产物存储里取。

### 11.3 数据引用：数算分离

任务消息里不该塞大数据：

```json
{
  "task": "analyze_logs",
  "logs": ["几百万条日志数据"]
}
```

正确做法是传引用：

```json
{
  "task": "analyze_logs",
  "input_ref": "s3://agent-data/job-001/logs.parquet",
  "output_ref": "s3://agent-data/job-001/result.json"
}
```

这么做换来七件事：Worker 无状态化、大数据量任务能跑、计算节点能弹性扩缩容、中间产物能复用、失败后能恢复、消息队列负载降下来、模型上下文成本降下来。

最后一条常被忽略：几百万条日志如果进了上下文，光重发一次就是钱。走引用之后，模型只看到聚合后的结论。

### 11.4 动态重规划

![动态重规划：计划版本演进、已完成结果的复用与新增任务的重新校验](figs/agent-os-durable-replan.svg)

静态工作流是预先定义的 DAG，但 Agent 常常在执行中发现原计划不对——查完日志才知道该先看指标。这时要支持重新规划。

```text
Plan V1
 ├─ Task A  Completed
 ├─ Task B  Completed
 └─ Task C  Failed
        ↓
    Replanner
        ↓
Plan V2
 ├─ Task A  Reuse Result
 ├─ Task B  Reuse Result
 ├─ Task D  New Task
 └─ Task E  New Task
```

重新规划有六条硬约束：

1. 保留已完成任务及其结果，不重做
2. 新旧计划做版本管理，能看出哪一版产出了最终结果
3. 校验依赖关系，防止成环
4. 限制最大规划轮数，防止无限重规划
5. 限制任务数量、Token 与执行预算
6. 对新增操作重新执行权限校验

第六条是安全边界。规划是模型生成的，模型可能提出一个原本没被授权的操作——比如去查一个更敏感的数据源。重新规划的产物要过一遍权限校验才能进调度队列，不能因为「是 Agent 自己提的」就放行。

同理，不能让模型直接改底层任务状态。它提交的是一份新计划，由计划校验与状态机按规则处理。

## 十二、数据模型、接口、治理与选型

### 12.1 十五张表

| 表 | 职责 |
| --- | --- |
| jobs | 业务任务 |
| workflow_definitions | 工作流定义 |
| workflow_versions | 工作流版本 |
| workflow_runs | 工作流运行实例 |
| task_runs | 子任务执行实例 |
| activity_executions | Activity 执行记录 |
| activity_attempts | 执行尝试记录 |
| execution_events | 执行事件 |
| checkpoints | 检查点 |
| task_leases | Worker 租约 |
| scheduled_timers | 延迟与定时任务 |
| approval_requests | 人工审批 |
| artifact_metadata | 产物元数据 |
| outbox_events | 待投递事件 |
| compensation_records | 补偿记录 |

`activity_executions` 与 `activity_attempts` 分开：前者是一个逻辑操作（幂等键在这张表上），后者是这个操作的第几次尝试。分开的意义是，幂等约束作用在逻辑操作上，重试记录作用在尝试上，两者的生命周期不同。

### 12.2 接口

| 方法 | 接口 | 功能 |
| --- | --- | --- |
| POST | /v1/jobs | 创建任务 |
| GET | /v1/jobs/{id} | 查询任务 |
| POST | /v1/jobs/{id}/pause | 暂停 |
| POST | /v1/jobs/{id}/resume | 恢复 |
| POST | /v1/jobs/{id}/cancel | 取消 |
| POST | /v1/jobs/{id}/retry | 重试 |
| GET | /v1/jobs/{id}/events | 查询执行事件 |
| GET | /v1/jobs/{id}/checkpoints | 查询检查点 |
| GET | /v1/jobs/{id}/artifacts | 查询产物 |
| POST | /v1/approvals/{id} | 提交审批结果 |

创建任务立即返回，不阻塞：

```json
POST /v1/jobs

{
  "agent_id": "sre-agent",
  "input": { "goal": "分析生产环境服务异常" },
  "priority": "high",
  "timeout_seconds": 7200,
  "retry_policy": { "max_attempts": 5 }
}
```

```json
{
  "job_id": "job-001",
  "workflow_run_id": "run-001",
  "status": "queued"
}
```

HTTP 状态码是 202 Accepted。长任务不能靠同步 HTTP 请求一路阻塞——连接要活几个小时，网关的空闲超时会掐断它，客户端断开后任务还在跑，调用方却什么都不知道。

进度用 SSE 推：

```json
{
  "event": "task.progress",
  "task_id": "task-003",
  "current_activity": "root_cause_analysis",
  "completed_tasks": 3,
  "total_tasks": 5,
  "status": "running"
}
```

进度不要用固定百分比。动态规划下总任务数会变——原来 5 个任务，重规划后变成 7 个，百分比会先到 100% 又掉回去。给完成的计数与当前步骤，比给一个会骗人的比例有用。

### 12.3 指标与执行预算

| 指标 | 说明 |
| --- | --- |
| 工作流成功率 | 端到端成功率 |
| 任务失败率 | 单任务失败比例 |
| 重试比例 | 发生过重试的任务占比 |
| 恢复延迟 | 故障到任务恢复推进的时间 |
| 队列延迟 | 排队等待时长 |
| 执行耗时 | 单节点实际执行时长 |
| 端到端时长 | 从提交到完成 |
| 检查点延迟 | 写检查点的耗时 |
| Worker 利用率 | 有效执行时间占比 |
| 队列深度 | 待执行任务数 |
| Token 消耗 | 每次执行的 token |
| 单任务成本 | 一次工作流的总花费 |
| 重复发生率 | 同一逻辑操作进入执行层两次以上的比例 |
| 防线拦截率 | 幂等命中与围栏拒绝的次数占重复尝试的比例 |

这两个指标要一起看。重复发生率高，说明抢占、故障接管或消息重投让同一个逻辑操作反复进入执行层，要查的是重复从哪来；防线拦截率低，说明防线没挡住——幂等键没生成对、围栏令牌没带上、下游不认键——重复就真的落到业务系统里了。拦截率高而重复发生率也高，副作用没有重复，但算力在空转。只看其中一个都会得出错的结论：只看拦截率，会把「防线在工作」当成「系统健康」；只看重复发生率，会把「防线在工作」当成「有 bug」。

长任务不能无限制烧钱：

```python
class ExecutionBudget(BaseModel):
    max_duration_seconds: int
    max_llm_calls: int
    max_tool_calls: int
    max_total_tokens: int
    max_cost_usd: float
    max_plan_iterations: int
    max_subtasks: int
```

预算耗尽时的处置有五种：暂停任务、请求人工授权、降级模型、返回部分结果、终止任务。选哪种取决于任务性质——分析类任务返回部分结果往往比直接失败有用，写操作类任务则宁可停也不要降级执行。

### 12.4 技术选型

| 技术 | 特点 | 适用 |
| --- | --- | --- |
| Temporal | 持久化执行、重放、重试、信号 | 生产级长任务 |
| DBOS | 基于数据库的持久化工作流 | 轻量持久化执行 |
| LangGraph | 状态图、检查点、中断 | Agent 推理编排 |
| Celery | 分布式异步任务队列 | 普通后台任务 |
| Argo Workflows | Kubernetes 原生工作流 | 容器化计算任务 |
| Airflow | DAG、周期性调度 | 离线数据工作流 |
| Ray | 分布式计算与资源调度 | 大规模计算任务 |

这七者不在同一层级，不能互相替代。Celery 解决的是异步队列，不解决持久化恢复；LangGraph 解决的是 Agent 状态图，不解决分布式调度；Temporal 解决前两者，但不是计算引擎。

两个最常被混用的，职责要分清：

| 能力 | Temporal | LangGraph |
| --- | --- | --- |
| 长任务持久化 | 核心能力 | 支持检查点 |
| Agent 推理状态图 | 需自行实现 | 核心能力 |
| 分布式任务调度 | 核心能力 | 需结合执行设施 |
| 故障恢复 | 核心能力 | 基于检查点 |
| 人工中断 | 信号与更新 | 中断机制 |
| 定时器 | 原生支持 | 需结合外部调度 |
| Activity 重试 | 原生支持 | 可配置 |
| 动态 Agent 决策 | 自行编排 | 适合 |

常见组合是：**Temporal 管外层业务任务生命周期，LangGraph 或自研运行时管内层 Agent 推理流程。**

组合的最大风险是双重重试与双重调度——两层各有各的重试机制，一个失败在两层各重试三次，实际就是九次；两层各有各的定时器，任务会被调度两次。所以组合时必须明确两件事：状态归属哪一层、恢复边界划在哪一层。

### 12.5 六个阶段

| 阶段 | 建设内容 | 目标 |
| --- | --- | --- |
| Phase 1 | 任务服务、状态存储、Worker | 支持异步任务 |
| Phase 2 | 检查点、重试、恢复 | 支持持久化恢复 |
| Phase 3 | 工作流、DAG、信号、定时器 | 支持复杂长任务 |
| Phase 4 | 幂等、补偿、人工审批 | 支持可靠业务执行 |
| Phase 5 | 多租户、资源配额、弹性扩缩容 | 支持高并发 |
| Phase 6 | 数算分离、动态规划、执行治理 | 支持大规模任务 |

Phase 1 和 Phase 2 之间有一道必须过的坎：状态落盘。状态存在 Worker 内存里的系统，加了检查点也白搭——检查点得从某个持久的地方读出来才有意义。

Phase 4 里的三件事是一组：幂等、补偿、审批分别对付「重试重复」「失败留痕」「等待占资源」，缺一件都会在真实业务里出事。

## 小结

这一篇的主线是三句话：进程可以死，状态不能丢；重放不是重试；已经发出去的外部操作，事后查不清就是重复。

拿跨天审批场景走一遍：提交审批后释放 Worker，重启后能通过审批事件唤醒同一个 run，审批动作与持久化参数绑定。批准后如果创建工单的响应丢失，接管者先用业务键核对，补记已发生的结果。旧 Worker 恢复联网时，已过期的执行权无法覆盖当前状态。

设计评审时对着下面几条自查，任何一条答不上来，方案都还没落地：

- 进程在任意一步被杀，重启后能不能接着跑？接得上的是检查点还是重放？
- 重启之后，已经发出去的外部操作会被再做一遍吗？靠什么挡住——幂等键、下游围栏，还是两者都有？
- 任务等审批、等子任务、等定时器时，有没有占着 Worker、线程、连接和沙箱？
- 定时点存在哪儿？进程重启之后，那个时间点还会不会被人想起来？
- 重试同一个逻辑操作时，用的还是原来那个幂等键吗？这个键能从确定性的输入重新算出来吗？
- 围栏令牌有没有一路传到下游？它挡得住状态提交，挡不住已经发出的请求。
- 超时、失败、取消是三件不同的事吗？任务被取消之后，已经创建的那张工单谁来撤销？
- 追踪一次执行的花费，靠的是事件里记的用量，还是靠事后猜？

这条链路把三种持久事实串在一起：检查点记录执行位置，事件历史记录状态如何推进，外部执行记录标明业务操作是否已有确定结果。分别保存它们，任务才有足够的信息在中断后继续做决定。

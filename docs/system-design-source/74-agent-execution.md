---
title: 任务执行：状态机、依赖与幂等
desc: 任务执行层怎么搭：任务状态机与双层模型、调度与配额、DAG 工作流引擎、执行器抽象、检查点恢复、幂等与事件反馈，每一节给出数据结构、阈值与验收口径。
date: 2026-12-30
section: Agent OS 设计手记
slug: agent-execution
---

> 设想一个运维 Agent 要分析订单服务异常：查指标、查日志、跑一条根因分析的推理链、生成报告。整条链路跑三到五分钟，中间经过十几个执行节点。设计可以从三项可验收的承诺开始：HTTP 断开后仍能按任务 ID 查询，Worker 重启后已提交的节点结果能复用，一个租户的积压有明确的资源上限。
>
> 最初的实现把它当成一次同步请求：HTTP 里面等着，跑完返回结果。上线以后问题接踵而来。网关在 60 秒时把连接掐了，可后边的执行还在跑，费用照付；Worker 扩到八个实例，其中一个重启，正在跑的任务凭空消失，用户只看到一句「服务异常」；某个租户半夜提交三十个批量分析，把队列占满，其他租户全在排队。
>
> 任务执行层要解决的就是这些：把「跑一次工具调用」升级成「跑一个可调度、可追踪、可恢复的任务」。推理引擎负责决定下一步做什么，这一层负责把决定可靠地做完。

## 一、任务执行层的全景：把决策变成可靠的动作

### 1.1 谁决定做什么，谁负责做完

Agent OS 里的四个部件分工要划干净。划不干净的典型症状是：调度逻辑写进了模型提示词，恢复逻辑写进了工具实现，最后谁也说不清任务到底卡在哪。

| 部件 | 决定什么 | 不管什么 |
| --- | --- | --- |
| Reasoning Engine | 下一步做什么、用哪种推理模式、要不要重新规划 | 任务排不排队、进程挂了怎么接上 |
| Execution Runtime | 任务怎么排队、怎么执行、失败怎么恢复、结果怎么交回 | 下一步做什么 |
| Tool Framework | 工具有哪些、怎么注册、怎么调用、参数怎么校验 | 任务处于什么状态 |
| Agent Gateway | 请求接入、身份与租户上下文、入口限流 | 任务内部怎么跑 |

推理引擎的产物是一份意图：调这个工具、跑这条子流程、或者停下来等人工。把它变成可靠动作，需要状态、并发、超时、重试、恢复、幂等，这些全都不依赖模型。

让推理引擎自己管这些，等于让模型去记状态。模型的内部状态不可靠：进程重启就没了，请求结束就散了，多个 Worker 之间更不共享。

### 1.2 分层结构

![任务执行层的分层：接入层、执行运行时层、运行时设施层、执行对象层四段结构，以及横切全层的治理与可观测](figs/agent-os-execution-layers.svg)

自上而下四段。接入层是 Agent Gateway 与 Reasoning Engine，它们把一次请求变成一个任务，把决策变成执行计划。

执行运行时层是本篇的主体。八个模块各管一段：任务管理管创建与生命周期，调度器管队列、优先级与并发配额，工作流引擎管节点与依赖，执行引擎管分发到具体执行器，状态管理管落库与检查点，恢复管理管超时、重试、租约过期与续跑，资源管理管配额与隔离，事件管理管发布与订阅。

运行时设施层是底下那一段基础设施：任务队列、状态存储、事件总线。再往下是被执行的对象：工具框架、子 Agent、沙箱、外部服务。

右边那条竖带是治理与可观测，横切所有层：任务配额、租户隔离、执行审计、链路追踪。

### 1.3 一次任务执行的完整链路

![任务从接入到收口的九步链路，以及失败重试与取消信号两条旁路](figs/agent-os-execution-pipeline.svg)

链路是九步：接入鉴权、创建任务、入队、调度分配、装载执行计划、节点执行、状态与检查点落库、回传结果、汇总收口。

每一步都有各自的失败形态，链路图上画了两条旁路。一条是失败旁路：节点执行失败先分类，可重试的进重试队列，超过上限进死信队列。另一条是取消旁路：取消信号从任务管理一路传到正在执行的 Worker，Worker 终止当前动作后释放资源再落状态。

### 1.4 这一层要解决的六类麻烦

**任务跑得比连接久。** 一次工具调用可能三秒，一个任务可能五分钟，一个工作流可能半小时。同步 HTTP 请求撑不住，得改成异步任务加事件回传。

**状态只存在内存里。** 进程一重启，正在跑的任务、已经完成的节点、攒了一半的上下文全部丢失。状态必须落到能跨进程读写的存储里。

**重试会放大副作用。** 查询重试仍会占用下游容量，下单重试还可能创建两张订单。运行时要同时约束重试预算和业务副作用。

**一个租户能占满资源。** 并发上限不分层，队头会被单个租户的任务堵死，其他租户的任务全部超时。

**失败之后不知道从哪接着跑。** 没有检查点，恢复就只能从头再来一遍，前面几分钟的推理和几十次工具调用的钱全白花。

**执行过程对用户不可见。** 任务跑了三分钟，界面上一句话都没有，用户以为卡死了。

## 二、任务生命周期：把状态变成一台状态机

### 2.1 状态定义与终态

任务状态是这一层最基础的东西。状态没有定义清楚，后面的排队、恢复、重试全是补丁。

| 状态 | 含义 | 能否再迁移 |
| --- | --- | --- |
| PENDING | 已创建，还没进队列 | 能 |
| QUEUED | 进了待执行队列，等 Worker | 能 |
| RUNNING | 正在执行 | 能 |
| PAUSED | 已暂停，等恢复 | 能 |
| RETRY_WAIT | 等重试 | 能 |
| COMPLETED | 执行成功 | 终态 |
| FAILED | 执行失败 | 终态 |
| CANCELLED | 执行权已撤销，平台侧取消完成。外部操作的结果另行记录 | 终态 |
| TIMED_OUT | 超过任务截止时间 | 终态 |

PAUSED 要和 CANCELLED 分开。把暂停做成取消的别名，暂停就变成了不可恢复；两者混在一起，「等人工确认」这类场景就没法实现。

TIMED_OUT 也别并进 FAILED。超时是外部时钟判定的，失败是执行器报的，两者的排查路径不一样：超时先看超时预算配得合不合适，失败先看错误栈。

![任务状态机：五个非终态、四个终态，主链路与两条回边](figs/agent-os-execution-state.svg)

图里中间一列是主链路：创建、入队、执行；终态挂在执行的两侧。重试与暂停是两条回边——重试回到队列，暂停恢复后的示意终点是执行中，按 2.3 的转换表，恢复指令先将任务重新入队，再领取执行权。图上的取消和超时分支以执行中为例，其他允许的起点见转换表。

### 2.2 Task 与 Execution 的双层模型

一个任务往往被尝试多次：第一次超时，第二次失败，第三次成功。如果任务表里只有状态这一个字段，三次尝试的信息会互相覆盖，排查时看不出「这个任务其实已经试了三次」。

所以要分两层。

| 层 | 记录什么 | 生命周期 |
| --- | --- | --- |
| Task | 任务身份、输入、最终状态、结果引用 | 一个任务一条 |
| Execution | 某一次逻辑执行：节点、幂等键、执行器、Worker、开始结束时间、错误 | 一个逻辑节点实例一条，迭代或扇出可产生多个实例，每次重试追加尝试记录 |

```json
{
  "task_id": "task_001",
  "status": "RUNNING",
  "input": { "goal": "分析订单服务异常", "time_range": "30m" },
  "result_ref": null,
  "deadline_at": "2026-12-30T10:15:00Z"
}
```

```json
{
  "execution_id": "exec_004",
  "task_id": "task_001",
  "node_id": "node_2",
  "idempotency_key": "tenantA_task001_node2_wf3",
  "status": "FAILED",
  "worker_id": "worker-7",
  "started_at": "2026-12-30T10:02:11Z",
  "finished_at": "2026-12-30T10:03:02Z",
  "error": { "type": "TimeoutError", "message": "日志查询超过 60 秒" }
}
```

分开之后有三个好处：任务的最终状态和过程细节互不干扰；重试次数、每次的 Worker 与耗时可以直接聚合出来；「这个任务慢，是因为试了三次」这类问题一眼能看出来。

一次逻辑执行对应一条 Execution 记录，重试在它上面追加 `attempt=2`、`attempt=3` 的尝试记录，不新建 Execution——这正是幂等键能跨尝试保持稳定的前提。

### 2.3 状态迁移的约束

状态变更必须走统一的接口，不能由各个执行器各自去改数据库里的字段。

```python
ALLOWED = {
    "PENDING": {"QUEUED", "CANCELLED", "TIMED_OUT"},
    "QUEUED": {"RUNNING", "CANCELLED", "TIMED_OUT"},
    "RUNNING": {"COMPLETED", "FAILED", "PAUSED", "RETRY_WAIT",
                "CANCELLED", "TIMED_OUT"},
    "PAUSED": {"QUEUED", "CANCELLED", "TIMED_OUT"},
    "RETRY_WAIT": {"QUEUED", "FAILED", "TIMED_OUT", "CANCELLED"},
}

async def transition(task_id: str, target: str, expected_version: int):
    task = await repo.get_for_update(task_id)
    allowed = ALLOWED.get(task.status, frozenset())
    if target not in allowed:
        raise IllegalTransition(task.status, target)
    if task.version != expected_version:
        raise ConcurrentModification(task_id)
    await repo.save(task_id, target, version=task.version + 1, where_version=expected_version)
```

四种情况要靠这套约束挡住：已完成的任务被重新拉回运行状态，已经取消的任务还在继续执行，两个 Worker 同时改同一个任务的状态，任务状态和执行记录对不上。

状态校验和写回处在同一个事务中。行锁可串行化读改写，版本条件可拒绝依据旧状态发出的命令。Worker 命令还要在同一事务里校验租约持有者、围栏令牌和到期时间，否则失去执行权的 Worker 仍可能提交结果。需要一起发布的状态事件和结果引用也应随事务提交。

这张表约束任务级状态。工作流根据必需节点是否完成、失败是否允许跳过等规则决定任务终态。取消和超时从所有非终态发起，节点执行权的撤销与资源回收由执行器完成，具体见 7.2。

## 三、调度：谁先跑，跑多少

### 3.1 队列与调度策略

Worker 从队列领任务，调度器决定给谁。策略不止一种，差别在「公平」和「效率」怎么取舍。

| 策略 | 规则 | 用在哪 |
| --- | --- | --- |
| FIFO | 先进先出 | 普通任务，队列不长时 |
| Priority | 优先级高的先跑 | 有紧急任务混入 |
| Fair Scheduling | 按租户轮转 | 多租户平台 |
| Weighted Round Robin | 按权重轮转 | 不同等级任务 |
| Resource-aware | 按 Worker 负载与资源匹配选 | 大规模执行 |

生产上通常是组合：先按优先级分队列，每个队列内部按租户轮转，租户内部再按 FIFO。单一策略撑不住多租户场景——纯 FIFO 会被一个租户刷屏，纯优先级会被高优任务饿死低优任务。

### 3.2 多租户并发配额

配额要分层设，只设一个全局上限挡不住单租户独占。

| 层级 | 示例值 | 挡住什么 |
| --- | --- | --- |
| 全局并发上限 | 200 | 集群整体被打垮 |
| 租户并发上限 | 每租户 50 | 单租户独占 Worker |
| Agent 级并发上限 | 每个 Agent 20 | 单个 Agent 疯狂提交 |
| 单任务并发上限 | 每任务 8 | 任务内部并行过量 |
| 单 Worker 容量 | 每实例 4 | 单实例负载过高 |

这五个数不是独立生效的，是逐层收敛的：Worker 领任务时要同时满足全局余量、租户余量、Agent 余量、该任务自身的并行余量、本 Worker 的容量。任一条不满足，任务就留在队列里等下一轮。

租户配额要能被临时调高，也要能被临时调低。出故障时把某个租户压到 5，能立刻把资源让给其他租户。

### 3.3 Worker 与租约

Worker 从队列领到任务，不是直接开跑，而是先拿一个租约。

```python
async def run(self, task):
    lease = await lease_manager.acquire(task.id, ttl=180)
    try:
        await self.state.mark_running(task.id, lease.token)
        result = await self.executor.execute(task.payload, lease.token)
        await self.state.mark_completed(task.id, result, lease.token)
    except RetryableError as exc:
        await self.state.mark_retry_wait(task.id, exc, lease.token)
        await self.retry.schedule(task, exc)
    except Exception as exc:
        await self.state.mark_failed(task.id, str(exc), lease.token)
    finally:
        await lease_manager.release(task.id, lease.token)
```

租约把任务的提交权授予一个 Worker，并为接管设定最早时刻。旧 Worker 可能在网络分区时继续执行，因此状态提交必须同时检查令牌和租约是否有效，外部写操作还要靠第八章的幂等与对账保护。

心跳独立于节点执行。续约失败后停止领取新节点，并尽力取消当前动作。租约有效期按心跳间隔、调度或数据库延迟、允许的接管时间来定；只要心跳能独立续约，有效期可以短于节点超时。示例中 15 秒是续约间隔，180 秒是未能续约时的到期窗口。重试到期时间应与 `RETRY_WAIT` 一起持久化，或者通过同事务发件箱投递，以便在两步之间崩溃后继续调度。

## 四、工作流引擎：把复杂任务拆成依赖图

### 4.1 流程的六种形态

一次根因分析不是一串顺序调用，它有分支、有并行、有汇聚。

| 形态 | 结构 | 例子 |
| --- | --- | --- |
| 串行 | A → B → C | 先取服务信息再查日志 |
| 并行 | A → {B, C} | 日志分析与指标分析同时跑 |
| 条件分支 | A → 条件 → {B 或 C} | 错误率超阈值才深挖 |
| 有界循环 | A → 条件 → 回到 A（需带最大迭代次数） | 反复探测直到指标恢复（上限 10 次） |
| 嵌套 | A → {B, 子流程 D} | 子 Agent 自己带流程 |
| 扇出扇入 | A → {B, C, D} → E | 三路证据汇成根因 |

这六种形态里，去掉有界循环之后的五种（串行、并行、条件分支、嵌套、扇出扇入）可以用 DAG 表达；循环需要额外的迭代计数器与回边标注，本篇不展开，落地时要么改成有界的重试节点，要么把循环体展开成有限层。

### 4.2 节点数据模型

```json
{
  "workflow_id": "wf_001",
  "nodes": [
    { "id": "node_1", "type": "tool", "name": "query_service",
      "dependencies": [], "timeout": 10 },
    { "id": "node_2", "type": "agent", "name": "log_analysis",
      "dependencies": ["node_1"], "timeout": 60 },
    { "id": "node_3", "type": "agent", "name": "metric_analysis",
      "dependencies": ["node_1"], "timeout": 60 },
    { "id": "node_4", "type": "agent", "name": "root_cause_analysis",
      "dependencies": ["node_2", "node_3"], "timeout": 60 }
  ]
}
```

节点类型对应后面执行器章节的六类执行器。`dependencies` 只表达静态依赖；运行时的跳过与终止语义放在节点的 `on_failure` 字段上，取值 `SKIP` 或 `ABORT`。上游产物作为下游输入时，计划还要保存参数到结果引用的绑定。条件分支需要单独记录选择结果，汇聚节点按已选分支的完成情况判断就绪。下一节的简化算法仅覆盖全依赖成功的汇聚。

### 4.3 就绪队列调度

DAG 的调度是动态的，不是拓扑序一次排完。下面伪代码里的状态是节点级状态，取值 RUNNING / COMPLETED / FAILED / SKIPPED；任务级状态见 2.1，两者不要混用。

```python
async def tick(self, workflow):
    ready, skipped = [], []
    for n in workflow.pending_nodes():
        deps = [workflow.state_of(d) for d in n.dependencies]
        if all(s == "COMPLETED" for s in deps):
            ready.append(n)
        elif any(s in ("FAILED", "SKIPPED") for s in deps):
            if workflow.on_failure(n) == "SKIP":
                skipped.append(n)
            else:
                await self.abort(workflow, reason="upstream_failed")
                return
    for n in skipped:
        await self.mark_skipped(workflow, n)
    slots = await self.quota.reserve(workflow.tenant_id, len(ready))
    for node in ready[:slots]:
        await self.dispatch(node)
```

每轮做三件事：算就绪节点、按配额取名额、把取到的节点分发出去。

节点完成之后回到循环，下一轮就绪集合就变了。这种「按完成事件推进」的调度，比一次算好顺序要灵活——条件分支的走向、失败节点的跳过，都要在运行时才能确定。

### 4.4 拓扑序的用途与局限

拓扑排序在这里有两个用途：建工作流时验证有没有环，有环直接拒绝入库；给执行顺序提供一个大致的参考，让常见的串行路径不必每次都算一遍就绪集合。拓扑排序要求输入图无环；有限循环须先展开成不同的节点实例，或者交给一个有迭代上限的执行器处理。

它不能替代运行时调度。拓扑序是静态的，而分支走向、失败跳过、动态并行度都是运行时才知道的事。真按拓扑序一条条执行，并行就无从谈起。

## 五、执行器：把不同执行方式收成一套接口

### 5.1 六类执行器

节点要执行的东西形态差别很大，但对外接口可以一样。

| 执行器 | 执行什么 | 隔离要求 |
| --- | --- | --- |
| Tool Executor | API、数据库、搜索等工具调用 | 独立异步任务 |
| Agent Executor | 调用另一个 Agent | 独立 Worker，预算继承 |
| Workflow Executor | 执行子工作流 | 独立任务队列 |
| Code Executor | 执行代码 | 独立进程或容器 |
| HTTP Executor | 普通 HTTP 服务 | 独立异步任务 |
| Human Executor | 等人工输入或确认 | 状态机里的等待态 |

Human Executor 容易被忽略，但它是「等人工确认」这类需求的正确落点：任务进入等待态，不占用 Worker，恢复靠外部事件驱动。

### 5.2 统一接口

```python
class BaseExecutor(ABC):
    @abstractmethod
    async def execute(self, context: ExecutionContext) -> ExecutionResult: ...

    @abstractmethod
    async def cancel(self, execution_id: str) -> None: ...
```

`ExecutionContext` 里要带的东西不少：任务标识、节点标识、输入数据、超时预算、取消信号、调用身份、资源配额、追踪上下文。少一样都会出事——没有取消信号，任务取消了工具调用还在跑；没有调用身份，权限校验落到 Agent 自己的账号上；没有超时预算，节点可以一直挂着。

### 5.3 注册与分发

```python
class ExecutorRegistry:
    def __init__(self):
        self.executors = {}

    def register(self, executor_type, executor):
        self.executors[executor_type] = executor

    def get(self, executor_type):
        if executor_type not in self.executors:
            raise UnknownExecutor(executor_type)
        return self.executors[executor_type]


class ExecutionEngine:
    def __init__(self, registry):
        self.registry = registry

    async def execute(self, context):
        executor = self.registry.get(context.executor_type)
        return await executor.execute(context)
```

策略模式加注册表，新增执行器不需要动调度逻辑。调度器只认 `executor_type` 这个字符串，不认实现。

### 5.4 子 Agent 与嵌套

Agent Executor 调起另一个 Agent 时，是新任务还是当前任务的子节点，要在设计上定清楚。

定为子任务的好处是隔离：子 Agent 有自己的状态、超时和预算，父任务通过显式的失败策略决定降级、等待还是终止。代价是开销——每个子任务都要走一遍创建、入队、调度。

嵌套深度要有上限。例如先限制三层，同时分别限制子任务总数和上下文预算。多路扇出会让节点数随深度快速增长，逐层复制历史也会放大 Token 成本。

预算要向下传递。子 Agent 消耗的 token、工具调用次数、并发名额都要记在父任务头上，父任务超预算时子任务一起停。

## 六、检查点与恢复：进程死后接着跑

### 6.1 检查点存什么

任务是分钟级甚至小时级的，状态不能只放在进程内存里。

| 内容 | 说明 |
| --- | --- |
| 任务当前状态 | 与任务表一致 |
| 当前执行节点 | 断点位置 |
| 已完成节点集合 | 哪些不用重做 |
| 节点输出结果 | 大结果只存引用 |
| 工作流上下文 | 变量与中间结论 |
| 重试次数 | 决定还要不要退避 |
| 工作流版本 | 恢复时校验计划是否变过 |

节点输出是最占地方的一项。日志分析可能产出几兆文本，全量塞进检查点，检查点会变得很重，写入也变慢。做法是正文进对象存储，检查点里只放引用。

### 6.2 写入时机与版本号

检查点有两个触发点：节点执行成功后立即写一次，任务状态变更时写一次。

节点完成就写，是为了把「已经做完的事」和「正在做的事」分开。中间还可能做节流——多个节点在几十秒内相继完成，可以合并成一次写入，但节流窗口不能太大，否则崩溃时要重做的部分变多。

检查点带上已提交的状态版本。节点结果和对应进度同事务落库，或先提交节点完成事件，再从明确的事件序号生成快照。合并快照可以节省写入，但已提交的节点结果仍要能从事件或执行记录补齐。

### 6.3 恢复流程

![从 Worker 失联到任务续跑的恢复链路，包含租约过期、读取检查点、幂等比对与跳过已完成节点](figs/agent-os-execution-recovery.svg)

恢复链路七步：Worker 失联、租约过期、恢复管理扫描到期租约、读取最近检查点、校验工作流版本、比对幂等记录、从未完成节点续跑。

两个判断点值得单独说。校验工作流版本：任务跑到一半，工作流定义被改了（比如某个节点的超时被调短），这时候按哪个版本续跑要有明确规则——要么拒绝恢复并标记为需要人工介入，要么按检查点里记录的版本跑完再作废。比对幂等记录：节点仍在执行中或结果未知时，先按稳定业务标识查询下游。查到成功就补记结果，确认未执行才进入重试；下游不能确认时保留未知状态，交给对账或人工处理。

### 6.4 Checkpoint 不等于 exactly-once

检查点只能保证「我以为我做完了什么」，不能保证「外部系统只被我做了一次」。

崩在这两步之间是常态：外部操作已经成功，结果还没落库。恢复之后按检查点重放，外部系统就会收到第二次请求。

所以恢复流程里必须有一道幂等闸门。这道闸门不是检查点本身，而是外部系统的幂等键加结果对账。检查点能告诉你「上次执行到哪儿了」，幂等键能告诉你「这次执行会不会重复生效」，两件事各管一头。

## 七、超时、取消与重试

### 7.1 分层超时

每一层都要有独立的上限，外层放弃时内层必须跟着停。

| 层级 | 示例值 | 谁来兜 |
| --- | --- | --- |
| 单次工具调用 | 10 秒 | 调用引擎 |
| 单个执行节点 | 60 秒 | 工作流引擎 |
| 子 Agent 任务 | 180 秒 | 任务管理 |
| 工作流 | 600 秒 | 工作流引擎 |
| 整体任务 | 900 秒 | 任务管理 |

这些数值只说明量级关系，实际要按业务 SLA 定。总预算覆盖排队、关键路径、重试和收尾。并行分支按关键路径估算，执行时将子步骤的截止时间限制为本级上限与父级剩余时间的较小值。

一条硬规则：外层超时触发时，要向下传递取消信号，不能只是把状态改成 TIMED_OUT。状态改了而实际执行还在跑，资源就泄漏了。

### 7.2 取消的传播

取消信号是一条链：取消请求 → 任务管理 → 取消信号 → 执行 Worker → 终止当前动作 → 释放资源 → 落终态。

取消和超时的区别在于目标：超时是「我不等了」，取消是「别做了」。取消更主动，要真的去中断正在跑的动作。

对不支持取消的外部调用，撤销后续调度权，并按期限等待当前操作确认。即使平台侧取消已经收口，外部副作用仍可能发生，执行记录需要区分已停止、结果未知和待补偿。

已经发生的外部副作用要单独确认，这是取消路径上最容易漏的一步。

### 7.3 重试的分类

重试只对可恢复异常有意义。分类错了，重试就变成放大器。

| 异常 | 怎么处理 | 重试 |
| --- | --- | --- |
| 网络超时 | 读请求有限次重试，写请求先核对结果或使用下游幂等契约 | 视操作而定 |
| 限流 | 尊重 Retry-After 后重试 | 是 |
| 服务不可用 | 指数退避后重试 | 是 |
| 参数非法 | 修正参数或直接失败 | 否 |
| 权限不足 | 直接失败 | 否 |
| Worker 崩溃 | 租约过期后恢复，未确认的写操作先对账 | 视执行结果而定 |
| 依赖失败 | 跳过、补偿或终止 | 视情况 |
| 业务规则不满足 | 按业务处理 | 否 |

退避用指数加抖动，n 从第 1 次重试算起：

```
delay_n = Uniform(0, min(delay_max, delay_0 × 2^(n-1)))
```

抖动是必须的。几十个任务同时失败，没有抖动的退避会让它们在同一秒集体重来，把刚恢复的下游再打垮一次。

### 7.4 死信队列

超过重试上限的任务不能直接丢，也不能无限重试，要进死信队列。

死信里的任务保留完整的失败上下文：错误类型、最后一次的请求与响应摘要、已重试次数、所属工作流版本。人工处理或受控重新投递时，这些上下文是唯一的线索。

死信队列要有监控和告警。结合死信新增速率、最老任务年龄和失败类型，判断是持续故障还是待处理的历史积压。

## 八、幂等：重试不能变成重复下单

### 8.1 重复副作用从哪来

五步就能复现一次重复下单：Worker 发起请求、外部系统执行成功、Worker 在收到响应前崩溃、恢复任务并重新执行、外部系统创建了第二张订单。

关键在于第二步和第三步之间有个窗口，外部系统的状态已经变了，而 Worker 不知道。恢复动作重放请求，外部系统就收到两次。

所以「重试是安全的」这句话不成立。重试安全的前提是执行动作幂等。

### 8.2 幂等键的设计

幂等键要在同一业务执行的多次尝试之间保持稳定。

```
idempotency_key = encode(tenant_id, task_id, node_instance_id, operation_id)
```

这里有个容易搞错的地方：键里不能带尝试序号。带 attempt 序号的话，第二次尝试算出一个新键，外部系统认为是两次不同的业务请求，去重就失效了。同理，键里也不能带随机数或时间戳。

对字段使用无歧义编码，节点实例 ID 区分同一节点的循环与扇出，操作 ID 区分节点内的多次逻辑写入。工作流版本用于恢复兼容性检查。同一个业务动作跨运行或跨版本续作时，应继续使用原有业务键，避免发布新版本后绕过下游去重。

### 8.3 执行记录与唯一约束

```json
{
  "execution_id": "exec_001",
  "task_id": "task_001",
  "node_id": "node_2",
  "idempotency_key": "tenantA_task001_node2_wf3",
  "status": "COMPLETED",
  "result_ref": "artifact_001"
}
```

`idempotency_key` 上建唯一索引，靠数据库约束而不是应用层判断来挡重复。应用层判断有竞态：两个 Worker 同时查到「没有这条记录」，然后都去写。

执行记录先落「进行中」再执行外部调用，落「已完成」再回传结果。恢复时看到「进行中」的记录，不能直接重跑，要先去查外部系统这个幂等键的实际状态。

第二次尝试不新建 Execution 行，只在尝试表上追加一条 `attempt=2`；Execution 那行从「进行中」改写为「已完成」，`idempotency_key` 保持不变。

### 8.4 一致性组合

| 手段 | 解决什么 |
| --- | --- |
| PostgreSQL 事务 | 单次状态更新的原子性 |
| 唯一约束 | 重复写入 |
| 乐观锁版本号 | 并发状态修改 |
| Transactional Outbox | 消息与状态不一致 |
| 消费端去重 | 消息重复投递 |
| 结果对账 | 外部副作用状态未知 |
| Saga 补偿 | 对已发生的业务操作发起语义上的反向动作，例如撤销预留 |

Outbox 值得多说一句：把「改状态」和「发消息」放进同一个事务，消息写进同库的 outbox 表，再由独立的投递进程读出来发。先改状态再发消息，崩溃会留下未通知的状态。先发消息再写状态，下游可能读不到对应状态。发件箱解决这两种双写窗口，但投递进程在发送后、标记前崩溃仍会产生重复消息。

## 九、任务事件与结果反馈

### 9.1 事件类型

执行过程会产生大量状态变化，事件机制用来把各模块解耦。

| 事件 | 什么时候发 |
| --- | --- |
| TaskCreated | 任务创建 |
| TaskQueued | 任务入队 |
| TaskStarted | Worker 领到任务 |
| NodeStarted | 节点开始执行 |
| NodeCompleted | 节点执行完成 |
| NodeFailed | 节点执行失败 |
| TaskPaused | 任务暂停 |
| TaskResumed | 任务恢复 |
| TaskCompleted | 任务完成 |
| TaskFailed | 任务失败 |
| TaskTimedOut | 任务超过截止时间 |
| TaskRetried | 一次尝试失败后进入重试等待 |
| TaskDeadLettered | 重试耗尽，任务进入死信队列 |
| TaskCancelled | 任务取消 |

### 9.2 顺序、去重与订阅

```json
{
  "event_id": "evt_001",
  "event_type": "NodeCompleted",
  "task_id": "task_001",
  "node_id": "node_2",
  "sequence": 12,
  "timestamp": "2026-12-30T10:00:00Z",
  "payload": { "status": "COMPLETED", "result_ref": "artifact_001" }
}
```

`sequence` 是任务内的单调序号，消费端可按序号排序并记录游标；需要探测缺口时，写入端应在任务事务内分配连续序号，客户端重连后从持久事件表补齐。`event_id` 用来去重——至少一次投递下，同一个事件被收到两次是常态。

事件追加写入，不要原地更新。存了历史才能重放、才能对账。

订阅方按用途分开：状态消费方更新任务视图，可观测消费方接追踪与指标，通知消费方发消息给用户，分析消费方挖运行统计。四类消费方各自独立，慢的拖不快的。

### 9.3 结果回传给推理引擎

执行结果要变成推理引擎能消化的东西。

| 字段 | 内容 |
| --- | --- |
| 状态 | 成功、失败、超时、取消 |
| 结果引用 | 大结果的存储引用 |
| 摘要 | 一两句话的结论 |
| 错误 | 错误类型与可读描述 |
| 耗时 | 节点实际耗时 |
| 实际执行次数 | 含重试 |

摘要这一项是给模型看的，回传的就是摘要加引用，不是原始大结果。原始结果留着，需要时按引用再取一段。

## 十、数据模型与 API

### 10.1 六张表

核心状态放关系库，六张表撑起整个运行时。

| 表 | 关键字段 |
| --- | --- |
| tasks | id、tenant_id、agent_id、status、priority、input、result_ref、deadline_at、version |
| executions | id、task_id、node_id、workflow_version、idempotency_key、executor_type、status、worker_id、started_at、finished_at、result_ref、error |
| execution_attempts | id、execution_id、attempt、worker_id、status、started_at、finished_at、error |
| checkpoints | id、task_id、version、state、created_at |
| task_leases | task_id、worker_id、token、expires_at、renewed_at |
| task_events | event_id、task_id、sequence、event_type、payload、created_at |

`tasks.version` 是乐观锁字段。`executions.idempotency_key` 上建唯一索引，约束作用在一个逻辑操作上；`execution_attempts` 只记第几次尝试，不带幂等键，两者分开是为了让重试记录与幂等约束各有各的生命周期。`task_events` 上建 `(task_id, sequence)` 唯一索引，防止同一个序号写入两次。

死信任务不另设表：`tasks.status` 取 `FAILED` 且 `task_events` 里存在 `TaskDeadLettered` 事件的记录就是死信任务，失败上下文写在 `task_events` 的 `TaskFailed` 事件载荷里；发件箱复用 `task_events` 表——事件本身就是事务内写入的「消息」，投递进程读它再发，不需要第二张表。

### 10.2 任务接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| POST | /api/tasks | 创建任务 |
| GET | /api/tasks/{id} | 查询任务 |
| GET | /api/tasks | 任务列表 |
| POST | /api/tasks/{id}/start | 启动 |
| POST | /api/tasks/{id}/pause | 暂停 |
| POST | /api/tasks/{id}/resume | 恢复 |
| POST | /api/tasks/{id}/cancel | 取消 |
| GET | /api/tasks/{id}/events | 任务事件 |
| GET | /api/tasks/{id}/executions | 执行记录 |
| GET | /api/tasks/{id}/result | 执行结果 |

创建任务返回任务标识和初始状态，不等执行完。

```json
{
  "task_id": "task_001",
  "status": "QUEUED",
  "created_at": "2026-12-30T10:00:00Z"
}
```

暂停与恢复要成对存在。恢复时不能简单把状态改回运行中就完事，得先检查执行计划是不是还在、超时预算还剩多少、依赖的节点是不是还成立。

### 10.3 进度推送

| 方式 | 适用 |
| --- | --- |
| SSE | 任务进度单向推送 |
| WebSocket | 双向交互与实时控制 |
| Webhook | 任务完成后的异步通知 |

普通 Agent 任务的进度展示用 SSE 就够，架构比 WebSocket 简单，服务端不用维护长连接的读写两端。

## 十一、资源、隔离与技术选型

### 11.1 资源限制

| 限制项 | 作用 |
| --- | --- |
| 最大并发任务数 | 集群整体容量 |
| 最大执行时间 | 单任务墙钟上限 |
| 最大工具调用次数 | 防任务无限调工具 |
| 最大子 Agent 数量 | 防嵌套爆炸 |
| 最大工作流深度 | 防流程无限嵌套 |
| 最大输出数据量 | 防单个结果撑爆内存 |
| 最大 Token 消耗 | 防推理成本失控 |

这几项是最后一道闸门。前面所有的配额都在正常路径上起作用，这几项管的是异常路径——一个死循环的推理流程，或者一个递归调用自己的 Agent。

### 11.2 隔离方式

| 执行类型 | 隔离方式 |
| --- | --- |
| 普通 API 调用 | 独立异步任务 |
| CPU 密集任务 | 独立进程 |
| 不可信代码执行 | 独立容器或专用沙箱 |
| 长时间任务 | 独立 Worker |
| 大型工作流 | 独立任务队列 |

隔离强度的选择跟着风险走。调用一个自家服务的 HTTP 接口，不需要隔离；执行模型生成的代码，必须上容器，不能跟运行时跑在同一个进程里。

### 11.3 技术选型

| 模块 | 轻量方案 | 生产级方案 | 高吞吐方案 |
| --- | --- | --- | --- |
| 接口层 | FastAPI | FastAPI | FastAPI |
| 任务分发 | Redis Streams | Temporal Task Queue 或 RabbitMQ | Kafka（按分区有序） |
| 状态存储 | PostgreSQL | PostgreSQL | PostgreSQL |
| 事件分发 | 持久事件表轮询 | 持久事件表 + Redis Pub/Sub 唤醒 | Kafka |
| 工作流 | 自研 DAG 引擎 | Temporal | Temporal |
| 对象存储 | MinIO | S3 / MinIO | S3 |
| 可观测 | 基础指标 | OpenTelemetry | OpenTelemetry + 分析库 |

每档都需要验证接收确认、故障恢复和积压重放。Redis Pub/Sub 提供至多一次投递，可以唤醒在线订阅者，断线补读仍从持久事件表按游标恢复。选型时把任务分发、执行状态与用户事件的交付保证分别写清楚。参见 [Redis Pub/Sub 交付语义](https://redis.io/docs/latest/develop/pubsub/#delivery-semantics)。

### 11.4 引擎边界

LangGraph 和 Temporal 能组合，但状态边界必须划清。

| 对比 | LangGraph | Temporal |
| --- | --- | --- |
| 核心抽象 | State、Node、Edge | Workflow、Activity |
| 状态恢复 | 靠自己的 Checkpoint | 靠事件历史重放 |
| 等待与定时 | `interrupt` 可暂停后恢复，定时唤醒由部署平台或外部调度负责 | 支持持久化定时器和外部信号 |
| 适合 | 推理状态流转 | 长任务与可靠执行 |

一种组合方式是让 LangGraph 保存推理节点状态，由 Temporal 管长任务的生命周期。按任务 ID 保存与 LangGraph `thread_id` 的对应关系，并明确哪一层负责重新调度。参见 [LangGraph 持久化执行](https://docs.langchain.com/oss/python/langgraph/durable-execution)与 [Temporal Workflow 执行](https://docs.temporal.io/workflow-execution)。

### 11.5 代码结构

```text
execution_runtime/
├── api/            任务与工作流接口
├── core/           任务管理、执行引擎、调度器
├── workflow/       工作流引擎、DAG 调度、节点与条件
├── executor/       六类执行器与注册表
├── state/          状态管理、检查点、仓储
├── scheduler/      队列、调度器、Worker
├── recovery/       重试、超时、取消、恢复管理
├── resource/       配额与并发
├── events/         事件总线与发布
└── observability/  追踪与指标
```

拆分的依据是「谁需要独立演进」和「谁会各自出事」。执行器要能单独扩展，所以它独立；恢复逻辑的故障率最高，所以它独立；调度器要能单独扩容到多实例，所以它不碰状态写入。

## 小结

任务执行层的完整链路是：接入 → 任务创建 → 入队 → 调度 → 装载计划 → 节点执行 → 状态与检查点落库 → 结果回传 → 汇总收口。

验收时把故障打在四个时点：提交响应发出前、节点完成落库后、外部写操作成功但结果未落库时，以及旧 Worker 失去租约后尝试提交时。用同一张工单串起这几次实验：任务可按原标识查回，已提交的节点结果可复用，未知结果经过下游对账，过期 Worker 的写入被拒绝。

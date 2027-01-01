---
title: 分布式调度：队列、资源匹配与故障接管
desc: 任务该分给谁执行：统一调度协议与任务状态、Worker 注册与心跳、队列分区、优先级与老化、多租户公平、资源匹配与负载均衡、依赖调度、重试与死信、租约与接管、弹性扩缩容与抢占。
date: 2026-12-30
section: Agent OS 设计手记
slug: agent-distributed-scheduler
---

> 一次故障排查生成了三个子任务：日志分析、指标分析、事件溯源。调度器把它们分发出去，结果三个 Worker 里有两个在跑 CPU 密集的计算任务，模型调用排在后面排队；而那个租户十分钟前刚提交了六千条批量索引任务，把整个池子占满了。
>
> 调度的难处不在「把任务发出去」，这一行代码谁都会写。难的是同时满足四件互相拉扯的事：业务优先级要生效，租户之间要公平，资源要放得下，任务还不能丢。
>
> 更麻烦的是失败。调度器自己会宕机，消息可能重复投递也可能丢，Worker 可能网络分区还在执行而调度器以为它死了。分布式调度的难点不在正常情况下怎么分配，而在异常情况下怎么保持系统正确。
>
> 分布式任务调度系统解决的就是这些：把 Agent 产生的任务，可靠、公平、可控地放到合适的 Worker 上。这一篇讲它的整体结构与每个部件的边界。

## 一、分布式任务调度的全景

### 1.1 它管什么，不管什么

调度系统的职责一句话说清：**决定任务什么时候执行、分配给谁执行、放在哪里执行。**

它不管任务本身该怎么做。任务是一次日志检索、一次模型调用、一次代码执行，执行逻辑属于 Worker；任务之间的先后依赖属于工作流引擎；执行状态在中断后怎么恢复，属于持久化执行。

这四者的分工画出来最清楚：

```text
用户提交故障排查任务
        ↓
Workflow Engine        决定下一步该执行什么
        ↓
生成三个子任务
        ↓
Distributed Scheduler  决定这一步分配给哪个 Worker
        ↓
  ┌─────┼─────┐
  ↓     ↓     ↓
Log   Metric  Event
Worker Worker Worker
  └─────┼─────┘
        ↓
Result Aggregator

并行推进的三件事：
  Durable Execution   保证执行状态在中断后能恢复
  Resource Governor   控制并发、配额与成本
  Observability       记录调度与执行的事实
```

最容易混的是 Scheduler 和 Workflow Engine。两者都在「决定下一步」，区别在于决定的粒度：工作流引擎决定「下一步是哪个节点」，调度器决定「这个节点交给哪个 Worker、什么时候交」。前者看依赖图，后者看资源与负载。

同样容易混的是 Scheduler 和 Durable Execution。调度器决定「谁来做」，持久化执行保证「做了一半还能接着做」。租约与重试这两件事两者都会碰，但角度不同：调度器关心的是任务归属，持久化执行关心的是执行状态。

### 1.2 十二项设计目标

| 能力 | 设计目标 | 做不到会怎样 |
| --- | --- | --- |
| 分布式调度 | 任务跨节点分发 | 单机跑不满 |
| 任务分发 | 任务投递到正确节点 | 任务丢失或重复 |
| 优先级调度 | 业务优先级真的生效 | 故障处理排在批量任务后面 |
| 公平调度 | 多租户按权重使用资源 | 一个租户吃掉整个池子 |
| 资源感知 | 任务放到满足约束的节点 | GPU 任务排到 CPU 节点上 |
| 弹性扩缩容 | Worker 随负载增减 | 忙时不够、闲时浪费 |
| 并发控制 | 多层并发上限 | 单租户或单 Agent 打满 |
| 背压 | 生产快于消费时挡住上游 | 队列无限增长直到崩 |
| 故障容错 | 调度器与 Worker 挂掉后接管 | 任务卡在无人认领状态 |
| 重试调度 | 延迟重试与重新调度 | 重试风暴打垮下游 |
| 任务亲和 | 同类任务落到同类节点 | 缓存与本地状态失效 |
| 负载均衡 | 节点负载均匀 | 热点节点排队、其余空闲 |

这套设计先在有积压且符合配额的租户之间分配容量，再在租户内按优先级挑任务。跨租户的紧急任务如需单独的服务等级，应有明确的容量预留与准入规则。验收时同时看各租户的排队时延和实际资源占比。

### 1.3 分层结构

![分布式任务调度的五层结构：接入层、调度层、队列层、执行层与基础设施层](figs/agent-os-sched-layers.svg)

五层，自上而下。

**接入层**是 Agent Gateway 与 Workflow Engine：接收任务提交，展开 DAG 依赖，产出执行计划。它只管「任务长什么样」，不管「任务去哪」。

**调度层**是本篇的主体，八个部件各管一段：任务准入做校验与限流，优先级调度器排队，公平调度器在租户之间分资源，资源匹配器筛节点并做原子预留，分发管理器投递，租约管理器管归属，重试调度器管到期重投，负载均衡器挑节点。

**队列层**把任务生产与 Worker 消费解耦。按优先级分高、中、低三条，按任务类型分模型、工具、计算三类——六条逻辑队列。

类型轴只覆盖这三类，是有取舍的：Agent 任务、沙箱任务、GPU 任务各有专门的资源通道，不进这三条类型队列。Agent 任务的编排状态由持久化执行层托管，它要的是「有人来领」，不是「进某个类型队列排队」；沙箱任务要独占一个隔离环境，生命周期由沙箱运行时管；GPU 任务是离散设备资源，通常按整卡分配，放进通用队列只能靠字段区分。把这三类塞进通用队列，调度时还得在队列里再做一次特殊判断，等于把类型判断做了两遍；给它们各留一条专用通道，代价是多几份配置，收益是各自的约束不被别的任务稀释。

**执行层**是六类 Worker Pool：Agent Worker 跑编排与推理，模型 Worker 跑模型调用，工具 Worker 跑外部调用，沙箱 Worker 跑不可信代码，CPU Worker 跑普通计算，GPU Worker 跑训练与推理。

**基础设施层**是 PostgreSQL、Redis、Kafka、Prometheus、对象存储与 Kubernetes。

右边一条是横切的调度治理：链路追踪、调度指标、公平性度量、审计日志、配额策略与权限校验。

这里要强调一句：**上面是逻辑架构，不是部署架构。** 生产环境里调度层这八个部件完全可以先做成一个 Scheduler 进程里的八个模块，等吞吐真的成为瓶颈再拆。八个微服务意味着八份部署、八套监控和八条跨进程链路，换来的只是「拆得好看」。

### 1.4 一次调度的链路

![一次调度的八步决策：从任务准入到任务分发](figs/agent-os-sched-pipeline.svg)

八步：

1. **任务准入**：校验参数、租户配额、限流，不合规的直接拒
2. **公平调度**：挑一个有权使用资源的租户
3. **优先级调度**：在该租户内部挑优先级最高的任务
4. **依赖检查**：DAG 依赖是否满足，不满足就退回等待
5. **资源匹配**：过滤掉不满足硬约束的节点
6. **负载均衡**：在候选节点里挑负载最低的
7. **资源预留**：原子预留 CPU、内存、GPU
8. **任务分发**：投递任务并建立租约

每一步都可能失败，失败的处理各不相同：准入失败是拒绝，依赖不满足是延后，资源匹配失败是延后并等待新节点，资源预留失败是放弃本次调度（下一轮再来）。

**第八步的失败最值得单说。** 资源预留成功但分发失败，预留就泄漏了——那部分 CPU 谁也用不了，直到过期。所以预留必须带过期时间，必须能被回收。

### 1.5 五条原则

**先硬过滤再打分。** 资源匹配的两步顺序不能反：先按硬约束筛掉不可能的节点，再在剩下的里按负载打分。只按平均负载挑节点，会把 GPU 任务送到没有 GPU 的节点上。

**租户隔离优先于业务优先级。** 一个租户再高优先级，也不能越过别的租户的配额上限。优先级决定的是「同等条件下的先后」，不是「不受限制」。

**消息投递成功不等于任务执行成功。** 消息进队列、Worker 收到消息、Worker 开始执行、结果落库、结果回传——五个环节，任何一个都不能当成另一个的证明。

**调度状态以数据库为准，Redis 只做缓存。** Redis 宕机时，调度系统应该退化成「慢一点」而不是「不知道谁在跑」。

**调度决策要可回放。** 每次调度都记下当时的策略、候选节点、评分与最终选择。任务为什么排了两分钟、为什么这个租户占了八成资源，事后要能从记录里查出来。

## 二、任务模型与统一调度协议

### 2.1 七类任务，六类直接进入 Worker Pool

不同 Agent、工具、模型、沙箱产生的任务，必须用同一套调度协议描述，否则调度器就得为每种任务写一套分支。

| 任务类型 | 资源特征 | 落在哪 |
| --- | --- | --- |
| Agent 任务 | CPU 与 I/O 混合 | Agent Worker |
| 模型任务 | 网络 I/O 与 Token 配额 | 模型 Worker |
| 工具任务 | 网络 I/O（含数据库与检索类工具） | 工具 Worker |
| 沙箱任务 | CPU、内存与隔离环境 | 沙箱 Worker |
| 计算任务 | CPU 与内存 | CPU Worker |
| GPU 任务 | 显存与算力 | GPU Worker |
| 工作流任务 | 依赖编排 | 不直接进 Worker Pool，由工作流引擎展开成具体任务 |

分类型不是为了分类本身，是为了分流：直接进入 Worker Pool 的六类任务资源特征完全不同，混在一个池子里，长任务会把短任务堵死。工作流任务不进池子，它由工作流引擎展开成上面六类里的具体任务，再交给调度器分发。

### 2.2 任务数据结构

```python
class DistributedTask(BaseModel):
    task_id: str
    job_id: str
    workflow_run_id: str

    tenant_id: str
    agent_id: str

    task_type: TaskType
    priority: TaskPriority

    input_ref: str | None
    input: dict[str, Any]

    required_resources: dict[str, Any]
    constraints: dict[str, Any]

    timeout_seconds: int
    deadline: datetime | None

    retry_count: int
    max_retries: int

    status: str
    scheduled_worker_id: str | None

    created_at: datetime
```

四个字段是调度策略的输入，不是执行细节：

- `task_type` 决定进哪条队列、找哪类节点
- `priority` 决定同租户内的先后
- `required_resources` 决定这个节点放不放得下
- `constraints` 决定这个节点合不合格

`input_ref` 与 `input` 并存是有意的：大批量数据走引用，小参数直接内联。调度器不需要看内容，但投递时得知道内容在哪。

`deadline` 与 `timeout_seconds` 也要分开：前者是业务上的最晚完成时间，会影响排队顺序；后者是执行超时，超了就该终止。两者混用，会把「排队排太久」误判成「执行超时」。

### 2.3 资源需求与约束

```json
{
  "task_type": "compute",
  "required_resources": { "cpu": 4, "memory_mb": 8192, "gpu": 0 },
  "constraints": { "region": "us-west", "runtime": "python", "sandbox": true }
}
```

`required_resources` 是量，`constraints` 是性。量能累加、能预留、能打分；性是布尔判断——这个节点是不是 python 运行时、是不是在指定区域、是不是带沙箱隔离。

把两者混在一个字典里，调度器就只能对所有字段做同一种判断，而资源预留只能处理可加的字段。

### 2.4 任务的十一个状态

```text
CREATED → ADMITTED → QUEUED → SCHEDULED → DISPATCHED → RUNNING
                                                       ├─→ COMPLETED
                                                       ├─→ FAILED
                                                       ├─→ RETRYING
                                                       ├─→ CANCELLED
                                                       └─→ TIMED_OUT
```

中间四个状态必须分开，它们是失败处理差异最大的地方：

| 状态 | 含义 | 失败时退回哪 |
| --- | --- | --- |
| QUEUED | 等待被调度 | 继续等 |
| SCHEDULED | 已选定执行目标，资源已预留 | 释放预留，退回 QUEUED |
| DISPATCHED | 已投递，Worker 还没确认 | 租约到期后接管 |
| RUNNING | Worker 已确认开始执行 | 按重试策略走 |

最常见的错误是把 QUEUED 与 SCHEDULED 合成一个。合成之后「资源已预留但还没投递」这个状态就消失了，一旦投递失败，预留的资源没人认领也没人释放，池子会慢慢被幽灵预留吃光。

这十一个状态是**调度器视角**：它描述的是一条任务在调度链路上走到了哪一步，比任务本身的状态细。任务本身的状态是 created / queued / running / waiting / paused / retrying / completed / failed / cancelled / timed_out 这一套；两套的对应关系是：调度器的 CREATED、ADMITTED、QUEUED 都落在任务的 queued 之前，SCHEDULED 与 DISPATCHED 对应任务的 queued 与 running 之间，RETRYING 与任务同名，RUNNING 之后与任务状态同名。调度器多了 ADMITTED、SCHEDULED、DISPATCHED 这三格，是为了把「准入通过」「资源已预留」「已投递未确认」这三段分开记——它们各自有独立的失败处理，合进一个状态就没有地方记失败。

## 三、Worker 注册、健康与故障检测

### 3.1 Worker 注册模型

```python
class WorkerInfo(BaseModel):
    worker_id: str
    hostname: str

    worker_type: str
    supported_tasks: list[str]

    capabilities: dict

    total_slots: int
    active_tasks: int

    cpu_total: float
    cpu_used: float

    memory_total: int
    memory_used: int

    gpu_count: int
    gpu_memory_total: int

    status: str

    last_heartbeat: datetime
```

这张表回答调度器的六个问题：谁在线、能接什么活、现在有多忙、还剩几个槽位、有没有 GPU、在不在维护。

`capabilities` 是最容易被忽略的字段。Agent Worker 之间并不等价——有的装了浏览器运行时，有的接了特定的模型客户端，有的能跑 GPU 推理。能力标签比类型标签更细，匹配时要先看能力再看类型。

### 3.2 注册与心跳

```python
async def worker_heartbeat(worker_id):
    while True:
        await registry.update_heartbeat(
            worker_id=worker_id,
            active_tasks=runtime.active_tasks,
            cpu_usage=get_cpu_usage(),
            memory_usage=get_memory_usage(),
            available_slots=runtime.available_slots,
        )
        await asyncio.sleep(10)
```

心跳要带负载，不只是「我还活着」。只发存活信号的注册表，调度器只能按类型轮询分配；带上负载与可用槽位，调度器才有得选。

心跳 15 秒一次、租约 90 秒到期时，连续丢失五次心跳后，第六次会撞在到期边界上。按续约延迟分布留出余量，并明确 Worker 注册心跳与单任务续租各用什么记录。

### 3.3 健康与容量是两个维度

| 维度 | 状态 | 含义 |
| --- | --- | --- |
| Worker 健康 | HEALTHY / SUSPECT / DEAD | 进程还在不在、能不能联系上 |
| Worker 容量 | AVAILABLE / BUSY / SATURATED | 还有没有执行槽位 |

两个维度必须分开。HEALTHY 的 Worker 可能是 SATURATED 的——进程好好的，但槽位满了；而 HEALTHY 的 Worker 也可能 BUSY 到不接受新任务但仍能完成手上的活。

合成一个状态字段的后果是：调度器要么把满载节点当健康节点往里塞（排队时间暴涨），要么把满载节点当故障节点回收它的租约（任务被重复执行）。

### 3.4 故障检测

```text
Worker A ──心跳──→ Registry
                     │
                     │ 超过心跳阈值
                     ↓
                  SUSPECT
                     │
                     │ 持续超时
                     ↓
                   DEAD
                     ↓
                回收租约
                     ↓
             重新调度未完成任务
```

从 SUSPECT 到 DEAD 要一段确认时间。一次心跳丢失可能是网络抖动，也可能是进程被 kill 了。立刻判死会把正在跑的任务重复分发一次；判得太慢，节点真正宕机后任务要空等。

五道判据一起用：心跳超时、连续失败次数、状态过期时间、Worker 主动注销、节点健康探测。前两道抓进程死，第三道抓注册信息陈旧，第四道抓优雅退出，第五道抓机器级故障（宿主机断电、容器被驱逐）。

网络分区是所有检测手段都盖不住的：Worker 明明活着，只是连不上注册中心。所以还要靠租约与围栏令牌挡住旧节点回来之后继续提交过期结果。

## 四、任务队列：两级设计与消息选型

### 4.1 为什么不把所有任务放进一个队列

一个 FIFO 队列在三种情况下会明显劣化：

**长任务堵死短任务。** 一个跑十分钟的计算任务排在前面，后面所有模型调用都在等。

**低优先级被饿死。** 高优先级任务源源不断，低优先级的批量任务可能永远排不上。

**资源特征冲突。** GPU 任务进了按 CPU 负载算的队列，调度器只能选出一堆 CPU 空闲但没卡的节点。

### 4.2 两级队列

```text
Task Admission
      ↓
Task Classification
      ↓
  ┌───┴───┐
  ↓   ↓   ↓
Priority  Task Type  Resource
Routing   Routing     Routing
  └───┬───┘
      ↓
Distributed Queues
      ↓
  ┌───┴───┐
  ↓   ↓   ↓
High  Normal  Low
Queue Queue  Queue
  ↓   ↓   ↓
Worker Worker Worker
Pool Pool Pool
```

**第一级是逻辑调度队列**，按优先级、租户、任务类型组织任务。这一级决定「谁先谁后」，是调度策略的地盘。

物理上分三条优先级队列（高、中、低），而 5.1 讲的是五档业务优先级，两者不是一一对应：Critical 与 High 进高优队列，Normal 进中优队列，Low 与 Background 进低优队列。分三条而不是分五条，是因为队列是物理分区——每条都要一个消费组与一组 Worker Pool，分太细会让大多数池长期空转。

物理队列的名字统一用 `agent.task.` 单数前缀，一眼能看出装的是什么：

| 物理队列 | 装什么 |
| --- | --- |
| agent.task.high / agent.task.normal / agent.task.background | 三档优先级的任务 |
| agent.task.model / agent.task.tool / agent.task.compute | 三类资源特征的任务 |
| agent.task.retry | 到期才重投的任务 |
| agent.task.dead-letter | 重试耗尽、进人工排查的任务 |

Agent、沙箱、GPU 的专用队列不在表内。

```text
tenant-A
 ├── high
 ├── normal
 └── low

tenant-B
 ├── critical
 ├── high
 ├── normal
 └── background
```

**第二级是物理消息队列**，负责可靠投递与消费者协调。逻辑队列与物理队列之间靠路由规则映射：调度器决定任务进哪条逻辑队列，投递器决定它落到哪个物理 topic 或队列。

上表里的名字就是这一层的落点：三条优先级队列承载第一级逻辑队列的任务类型轴与优先级轴，路由规则把两者合成一个物理队列名。上面的 tenant-A / tenant-B 示例里，tenant-B 的 critical 与 high 都落到 agent.task.high，tenant-B 的 background 落到 agent.task.background——逻辑上分开的两档，物理上共用一条队列。

分成两级的原因是策略与传输要解耦。调度策略变了（改成按租户权重分），只要改路由规则，物理队列不用动；物理队列换了（Kafka 换成 Redis Streams），逻辑队列与策略不用动。

### 4.3 消息队列选型

| 技术 | 优势 | 适用 |
| --- | --- | --- |
| Redis Streams | 轻量、消费组、Pending List | 中小规模任务分发 |
| RabbitMQ | 确认与拒绝、路由、死信 | 复杂任务路由 |
| Kafka | 高吞吐、持久化、分区 | 大规模事件与任务流 |
| PostgreSQL | 事务一致性、状态查询 | 任务状态与轻量队列 |

务实的组合是：PostgreSQL 存任务权威状态，Redis 存热数据与调度缓存，Kafka 承载高吞吐事件与异步分发。

不要为了技术栈完整把四个都引进来。每多一个组件，就多一套故障模式、多一份监控、多一条排查路径——Redis 与 Kafka 之间的数据一致性问题，能耗掉一个工程师一整个季度。

### 4.4 投递与消费

```python
async def dispatch_task(task, assignment):
    await queue.publish(
        topic="agent.task.compute",
        message={
            "task_id": task.task_id,
            "tenant_id": task.tenant_id,
            "task_type": task.task_type,
            "priority": task.priority,
            "fencing_token": assignment.fencing_token,
        },
    )
```

```python
async def consume_task(message):
    task = await task_store.get(message["task_id"])
    if not task:
        await queue.ack(message)
        return

    claim = await task_store.claim(
        task_id=task.task_id,
        worker_id=runtime.worker_id,
        fencing_token=message["fencing_token"],
    )
    if not claim:
        await queue.ack(message)
        return

    try:
        result = await worker.execute(task, claim.fencing_token)
        await task_store.complete(task.task_id, result, claim.fencing_token)
        await queue.ack(message)
    except RetryableError as e:
        await retry_scheduler.enqueue(
            task_id=task.task_id,
            error=e,
            attempt=task.retry_count + 1,
            fencing_token=claim.fencing_token,
        )                      # 进延迟重试队列，到期后再回原队列
        await queue.ack(message)
    except Exception as e:
        await task_store.fail(task.task_id, e, claim.fencing_token)
        await queue.ack(message)
```

`claim` 必须是原子条件更新，两个 Worker 同时领到同一条消息时只能有一个成功。

消息确认发生在结果或重试计划已持久提交之后。只有能确认消息重复、任务已经终结或当前分配已被替换时，才确认没有领到执行权的消息。状态库暂时不可用时按队列协议保留或延后投递。带重试的状态更新和 `not_before` 同事务保存，投递端从发件箱或持久化延迟队列恢复。

## 五、优先级调度：老化与截止时间

### 5.1 五档业务优先级

| 任务 | 优先级 |
| --- | --- |
| 生产环境故障自愈 | Critical |
| 用户实时问答 | High |
| 客服工单处理 | Normal |
| 批量文档解析 | Low |
| 夜间知识库索引 | Background |

### 5.2 最大堆

```python
import heapq


class PriorityQueue:
    def __init__(self):
        self.heap = []

    def push(self, task):
        heapq.heappush(self.heap, (-task.priority, task.created_at, task.task_id, task))

    def pop(self):
        if not self.heap:
            return None
        return heapq.heappop(self.heap)[3]
```

优先级取负数入堆，是为了让 Python 的最小堆能弹出最大值。`created_at` 是次级排序键，保证同优先级的任务按先进先出走，不会被后来者插队。

| 操作 | 时间复杂度 |
| --- | --- |
| 插入任务 | O(log N) |
| 取出最高优先级 | O(log N) |
| 查看队首 | O(1) |

这里有个必须点破的前提：**上面这份代码只在单进程里成立。** 多个调度进程各维护一个堆，堆与堆之间互不可见，同一个任务可能在两个堆里都有一份。生产级调度不能靠进程内堆，要靠共享队列、分区所有权或集中协调来保证唯一性。

### 5.3 优先级饥饿与老化

![优先级队列与老化：固定优先级下的饥饿，以及等待时间参与打分后的抬升](figs/agent-os-sched-priority.svg)

高优先级任务持续进入时，低优先级任务可能永远排不上。老化（Priority Aging）的做法是让等待时间也参与打分：

```text
P_effective = P_base + α × T_wait
```

`α` 决定等待时间在评分中的权重。引入老化后，需要在取任务时按当前时间算分，或者在优先级档位变化时刷新索引。更高的分数只能提高被选中的机会，等待时间仍取决于剩余容量和到达率。

要加一个上限。没有上限的话，后台任务等久了会自己涨到 Critical 优先级，把在线请求挤掉——老化本是用来救低优先级的，不是用来搞突袭的。

### 5.4 与截止时间结合

真实业务里优先级不是唯一因素。一个「十分钟后必须出结果」的分析任务，业务优先级可能只是 Normal，但它比一个 Critical 的批量索引更急。

综合评分：

```text
Score = w1×P + w2×A + w3×D - w4×C
```

| 项 | 含义 |
| --- | --- |
| P | 业务优先级 |
| A | 已等待时间 |
| D | 截止时间紧迫程度 |
| C | 预计资源成本 |

负的 C 项是有意的：同等条件下，预计代价小的任务先做，整体吞吐更高。

这是一条可配置的启发式规则，不是最优调度算法。权重靠线上数据调，不要指望它有理论保证。

## 六、多租户公平调度与容量治理

### 6.1 失衡是什么样

| 租户 | 提交任务数 |
| --- | --- |
| Tenant A | 10000 |
| Tenant B | 100 |
| Tenant C | 50 |

用全局 FIFO 或简单优先级队列，A 会吃掉绝大部分执行资源，B 与 C 排队等 A 跑完。对一个多租户产品来说，这就是「租户 B 付了钱却用不了」。

### 6.2 租户配额

```python
class TenantQuota(BaseModel):
    tenant_id: str

    max_concurrent_tasks: int
    max_running_workflows: int

    max_llm_concurrency: int
    max_tool_concurrency: int

    tokens_per_minute: int
    daily_cost_limit: float

    cpu_quota: int
    memory_quota: int
```

配额是硬约束，不是建议值。调度器在准入阶段就要查这张表：超了直接拒或延后，而不是等任务都进队列了再想办法。

`daily_cost_limit` 与 `tokens_per_minute` 是从「资源」换算到「钱」的维度。没有这一层，一个租户的模型调用能把当天的账单吃掉。

### 6.3 公平队列与加权公平

每个租户一条独立队列，调度器按权重轮流分配执行机会：

```text
A → B → C → A → B → C → …
```

租户权重不同时用加权公平队列：

| 租户 | 权重 |
| --- | --- |
| Tenant A | 5 |
| Tenant B | 3 |
| Tenant C | 2 |

在资源需求相近且持续有任务的理想情况下，分配比例约为 5 : 3 : 2。

这个比例描述分发机会。任务耗时或规格差异较大时，轮次数无法代表资源份额。可以按 CPU 核秒、GPU 占用时间等对应瓶颈资源计费，用估算值做分发预算，完成后以实测用量修正。

### 6.4 公平调度的分层职责

```text
Global Scheduler
      ↓
Tenant Fair Scheduler
      ↓
Priority Scheduler
      ↓
Task Type Scheduler
      ↓
Worker
```

![公平调度的五层职责：全局、租户、优先级、任务类型到 Worker](figs/agent-os-sched-fair.svg)

五层各管一段。这里列的是**每一层的职责**，不是 1.4 节那条八步时序：

1. Global Scheduler：管平台总并发上限，超了就不排
2. Tenant Fair Scheduler：按权重在租户之间分，配额满的租户直接跳过
3. Priority Scheduler：在该租户内部挑优先级最高的任务
4. Task Type Scheduler：按任务类型挑对应的队列与 Worker 池
5. Worker：资源匹配筛出候选、负载均衡挑一个、预留槽位并投递

一次调度的完整时序见 1.4 节的八步与 12.2 节的决策流程。

这个顺序不能乱。把优先级放在公平前面，高优先级的任务会把配额占满，其余租户照样饿死；把资源匹配放在公平前面，等于在决定「给谁」之前先决定「给谁什么」，而这两件事的层次不同。

### 6.5 并发的八个层级

| 层级 | 限制什么 |
| --- | --- |
| Global | 整个平台的最大并发 |
| Tenant | 单租户最大并发 |
| Agent | 单 Agent 最大并发 |
| Workflow | 单工作流最大并发 |
| Worker | 单节点最大执行数 |
| Provider | 模型供应商并发 |
| Tool | 单工具最大并发 |
| Sandbox | 沙箱实例数量 |

```python
class ConcurrencyConfig:
    GLOBAL_LIMIT = 10000

    TENANT_LIMIT = 500
    AGENT_LIMIT = 100
    WORKFLOW_LIMIT = 50

    WORKER_LIMIT = 20
    LLM_PROVIDER_LIMIT = 200
    TOOL_LIMIT = 100
    SANDBOX_LIMIT = 50
```

这些值要走配置中心，不能写死在代码里。写死的后果是：线上要临时收紧某个租户的并发时，只能改代码重新发布。

### 6.6 背压

```text
Task Producers
      ↓
Task Queue
      ↓
Queue Depth 增长
      ↓
Backpressure
      ↓
  ┌───┴───┐
  ↓   ↓   ↓
限流  延迟  拒绝
  └───┬───┘
      ↓
Worker 消费恢复
```

触发指标与策略：

| 指标 | 触发什么 |
| --- | --- |
| 队列深度 | 限制新任务准入 |
| 排队延迟 | 降低低优先级任务进入速度 |
| Worker 饱和 | 暂停向该池分配 |
| 模型限流 | 降低供应商并发 |
| CPU 饱和 | 限制计算任务 |
| 内存压力 | 停止高内存任务调度 |
| 成本预算 | 限制高成本模型调用 |

三级力度：轻度降生产速度，中度延迟低优先级任务，重度拒绝非关键任务并保住关键任务的资源。

**背压要发生在准入阶段。** 任务都进了队列才发现执行不了，队列里堆着的每一秒都在占用内存并让调用方一直等。宁可早拒，让调用方知道「现在排不上」，也不要让它排两小时。

## 七、资源匹配与任务分发

### 7.1 资源模型

```python
class ResourceRequirement(BaseModel):
    cpu_cores: float
    memory_mb: int

    gpu_count: int
    gpu_memory_mb: int

    network_bandwidth: int

    required_runtime: str
    required_capabilities: list[str]
```

```python
class WorkerResource(BaseModel):
    worker_id: str

    cpu_total: float
    cpu_available: float

    memory_total: int
    memory_available: int

    gpu_total: int
    gpu_available: int

    active_tasks: int
    max_concurrency: int

    supported_capabilities: list[str]
```

![资源匹配与分发放大：硬过滤、评分、原子预留与投递四步](figs/agent-os-sched-match.svg)

### 7.2 匹配流程

```text
Task Resource Requirement
          ↓
Filter Worker Candidates
          ↓
检查 CPU / Memory / GPU / Capability
          ↓
计算 Worker Score
          ↓
选择最优 Worker
          ↓
预留资源并 Dispatch
```

### 7.3 评分算法

```python
Score(w) = λ1×CPU(w) + λ2×MEM(w) + λ3×GPU(w) + λ4×Queue(w)
```

各项归一化后再比较。主口径只有一种：CPU、内存与 GPU 都用「已分配或已预留资源占该节点容量的比例」来算，它反映稳态占用，不受采样抖动影响。实时使用率与队列长度只作拥塞修正项，不进主项——这两项噪声大，混进主项会让同一批节点每分钟排一次不同的序。下面的例子只给 CPU 与内存各 0.5 的权重，按主口径计算：

| Worker | CPU 占用率 | 内存占用率 | 评分 |
| --- | --- | --- | --- |
| Worker A | 80% | 70% | 0.75 |
| Worker B | 35% | 40% | 0.375 |
| Worker C | 55% | 30% | 0.425 |

选 B。表里的占用率指已分配或已预留资源占容量的比例，不是瞬时采样值。

前提是「可行」已经筛过了。先硬过滤再评分，顺序反了就会出现「平均负载最低的节点没有 GPU」这种荒谬结果。

### 7.4 资源预留与超卖

多个调度器可能同时认为同一个节点资源够用：

```text
Worker A 可用 CPU = 8 Core

Scheduler 1 分配 6 Core
Scheduler 2 分配 6 Core

实际需求 = 12 Core
```

这就是超卖。六道防线：

- 原子资源预留
- Worker 本地执行槽位限制
- 资源租约
- 预留过期回收
- 调度分区或节点级所有权
- 容器平台的资源请求与限制

GPU 这类离散资源还要额外考虑显存碎片与设备兼容性——两台各有 8G 显存的机器，凑不出一个要 12G 的任务，标称总量够也没用。

### 7.5 分发模式

| 模式 | 说明 | 适用 |
| --- | --- | --- |
| Push | 调度器主动投递 | 需要精确资源匹配 |
| Pull | Worker 主动拉取 | Worker 扩缩容频繁 |
| Hybrid | 调度器分区，Worker 拉取 | 大规模分布式执行 |

推荐 Hybrid：

- 调度器负责任务分类、租户公平、资源约束与资源预留
- 调度器用原子 Claim 把任务指派给某个 Worker（写入 worker_id 与围栏令牌）
- Worker 从自己有权消费的队列拉取被指派给自己的任务
- 调度器管租约续期、超时与故障接管

这个组合把「选谁」和「怎么送」分开：调度器决定任务属于哪个分区，Worker 自己去分区里取。好处是 Worker 扩缩容不需要调度器同步感知——新节点上线后自己注册、自己开始拉，调度器下一次匹配时自然就能看到它。

### 7.6 负载均衡算法

| 算法 | 原理 | 适用 |
| --- | --- | --- |
| 轮询 | 依次分发 | 节点能力相近 |
| 加权轮询 | 按权重分发 | 节点性能不同 |
| 最少连接 | 选连接数最少 | 网络请求 |
| 最少负载 | 选负载最低 | 异构 Worker |
| 一致性哈希 | 同 Key 落同节点 | 有状态任务 |
| 二选一 | 随机取两个选较优 | 大规模集群 |

```python
import random


def select_worker(workers):
    if len(workers) < 2:
        return workers[0] if workers else None

    a, b = random.sample(workers, 2)
    return min([a, b], key=lambda w: w.load_score)
```

二选一比遍历全部节点选最优便宜得多，效果却接近最优——在节点数很多时，这个差别决定调度器自身会不会成为瓶颈。

组合建议：普通 Worker 用二选一，GPU Worker 用资源感知调度，有状态任务用一致性哈希，多租户场景在以上之外再叠一层公平调度。

### 7.7 任务亲和

亲和是软约束，硬约束优先。硬约束是能力标签、区域、隔离环境这类「不满足就不能跑」的条件；亲和是「尽量落在某类节点上」——能落在缓存热的那台就别落在另一台，能和上下游同节点就别跨网络。两者冲突时先满足硬约束：一条 GPU 任务与一台缓存热的 CPU 节点之间没有选择余地，只能用 GPU 节点，缓存热不热是下一轮调度才考虑的事。

粒度有三种，代价从低到高：

| 亲和粒度 | 落到哪 | 代价 |
| --- | --- | --- |
| 按任务类型 | 同类任务进同一批节点 | 最低，池子本身就是按类型分的 |
| 按租户 | 同一租户的任务尽量落在同一节点组 | 中，要维护租户到节点组的映射 |
| 按缓存键 | 同一份数据的后续任务落到存了它的节点 | 最高，键的分布决定命中率，命中率随数据变动而变 |

反亲和是同一件事的另一面：同一租户的大批量任务要尽量摊开，不能都堆在一台机器上，否则那台先被打挂，其余任务跟着一起排队。生产上常用「按租户反亲和 + 按数据键亲和」的组合——租户维度保证一个租户压不垮单节点，数据键维度保证依赖本地缓存的任务还能命中。

亲和也有代价：它会让负载分布变差，统计上最闲的节点不再是候选，命中率低的节点会一直空着。所以亲和要配一个上限和一个兜底——连续几次找不到满足亲和的节点，就退回普通选择，把空闲资源用起来。

## 八、DAG 依赖调度

### 8.1 依赖结构

```text
        故障分析
            ↓
         任务规划
            ↓
    ┌───────┼───────┐
    ↓       ↓       ↓
  日志     指标     事件
  分析     分析     分析
    └───────┼───────┘
            ↓
         根因分析
            ↓
         自动修复
            ↓
         生成报告
```

调度器要能回答两个问题：哪些任务现在可以执行，哪些必须等依赖完成。

边界先说清：**就绪集合由工作流引擎算出并落到依赖表**，调度器在决策的第 4 步只做一次确认——问这个候选任务的依赖是否已满足，不自己推进依赖图，也不决定下一个节点是哪个。

```python
class DAGTask(BaseModel):
    task_id: str
    task_type: str

    dependencies: list[str]

    status: str
    priority: int

    required_resources: dict
```

### 8.2 依赖推进的八个环节

1. 创建任务 DAG
2. 计算所有入度为零的节点
3. 把就绪任务放进调度队列
4. 调度器选择合适的 Worker
5. Worker 执行任务
6. 任务完成后更新依赖关系
7. 新产生的就绪任务放进队列
8. 全部完成后汇聚结果

### 8.3 依赖更新与入队的一致性

```text
Task A: COMPLETED
Task B: COMPLETED
Task C: RUNNING
Task D: BLOCKED
Task E: BLOCKED
```

C 完成后，D 与 E 变成 READY。

在一个事务里记录依赖完成事件，并将满足条件的后继节点从 BLOCKED 推到 READY，写入待投递记录。依赖边按前驱实例去重，防止重复事件把入度扣两次；多个前驱并发完成时，后继状态的条件更新只允许一次 READY 转换。

做法与事务性发件箱相同：状态更新与事件写入在同一个事务里，由投递器负责把事件推到队列。

## 九、重试、延迟与定时任务调度

### 9.1 独立的延迟重试队列

任务失败后直接重新投递到原队列，会形成高频重试风暴：任务 A 失败、立刻重投、再失败、再重投，下游在这段时间里被同一个任务打了很多次。

```text
Task Failed
     ↓
Error Classifier
     ↓
 ┌───┴───┐
 ↓       ↓
可重试   不可重试
 ↓       ↓
Retry   Failed
Policy
 ↓
Calculate Delay
 ↓
Delayed Task Queue
 ↓
Retry Scheduler
 ↓
Original Task Queue
```

重试任务走独立的延迟队列，到期后再回到原队列。这样重试任务不会插在正常任务前面抢资源，也不会形成瞬时尖峰。

### 9.2 退避与抖动

```text
Delay(n) = min(D_max, D_0 × 2^(n-1))
Delay_actual = Uniform(0, Delay(n))
```

| 重试次数 | 最大等待 |
| --- | --- |
| 1 | 1 秒 |
| 2 | 2 秒 |
| 3 | 4 秒 |
| 4 | 8 秒 |
| 5 | 16 秒 |
| 6 | 32 秒 |
| 7 | 60 秒（触顶） |

D_0 取 1 秒、D_max 取 60 秒。调度侧只管**重新入队的时机**：失败之后按退避公式算出该等多久，把这个时点交给延迟队列，到期再回原队列。错误分类与退避次数的判定归执行层，两层各管一半，才不会一个失败在两层各重试三轮。

抖动是必须的。全部任务在同一毫秒重试，下游刚恢复就被打回去，恢复周期被无限拉长。

### 9.3 死信队列

超过最大重试次数的任务转入死信队列：

```text
agent.task.normal → Worker → Failed
                            → Retry 1 → Retry 2 → Retry 3
                            → DLQ → 人工排查 / 修复 / 重新投递
```

死信里至少保留这些：任务 ID、租户 ID、原始队列、失败原因、最后一次错误、重试次数、执行 Worker、原始输入引用、创建时间与最后失败时间。

死信队列不是垃圾回收站。里面每一条都是一次真实的生产故障，是排查时最直接的证据。直接把它清空，等于把故障现场一起清掉了。

### 9.4 定时与延迟任务

Agent OS 里的定时任务很常见：十分钟后复查故障恢复、每天生成运维报告、等人工审批到点就放弃、模型限流后延迟重试、定期自检。

```text
Timer Service
      ↓
Scheduled Tasks
      ↓
Time Index
      ↓
Timer Dispatcher
      ↓
Task Queue
      ↓
Worker
```

| 方案 | 适用 |
| --- | --- |
| 最小堆 | 中小规模定时任务 |
| 时间轮 | 海量定时器 |
| Redis ZSET | 简单延迟调度 |
| 数据库轮询 | 规模小、事务优先 |
| 持久化工作流定时器 | 长流程里的定时点 |

分工建议：普通延迟任务用 Redis ZSET 或消息队列的延迟机制；长时间工作流里的定时点用持久化工作流的原生定时器；大规模定时事件用时间轮或分片定时服务。

定时任务的坑在重启：服务重启后内存里的定时器全丢了。所以定时任务的状态必须落在能持久化的存储里，不能只放在进程内存。

## 十、租约、接管与调度集群

### 10.1 为什么需要租约

```text
        Task A
           │
   ┌───────┴───────┐
   ↓               ↓
Scheduler A   Scheduler B
   ↓               ↓
Worker A      Worker B
```

两个调度器同时拿到同一个任务，任务就执行了两次。租约解决的是「谁有权调度这个任务」。

### 10.2 原子 Claim

```sql
UPDATE task_runs
SET
    status = 'scheduled',
    worker_id = :worker_id,
    lease_expires_at = NOW() + INTERVAL '90 seconds',
    fencing_token = fencing_token + 1
WHERE id = :task_id
  AND status = 'queued'
RETURNING *;
```

只有更新成功的调度器拿到调度权。`fencing_token` 每次 Claim 加一，是后续所有提交的凭证。

高并发下批量领取用：

```sql
SELECT id
FROM task_runs
WHERE status = 'queued'
  AND (not_before IS NULL OR not_before <= now())
ORDER BY priority DESC, created_at ASC, id ASC
LIMIT 100
FOR UPDATE SKIP LOCKED;
```

同一事务内完成选行和归属更新，提交后锁即释放。`SKIP LOCKED` 会跳过其他事务持有行锁的候选，适合队列式领取，忙碌时的全局出队顺序可能变化。参见 [PostgreSQL SELECT 文档](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE)。

### 10.3 租约续期与过期恢复

```python
async def renew_lease(task_id, worker_id, token):
    return await db.execute("""
        UPDATE task_runs
        SET lease_expires_at = NOW() + INTERVAL '90 seconds'
        WHERE id = :task_id
          AND worker_id = :worker_id
          AND fencing_token = :token
          AND lease_expires_at > statement_timestamp()
          AND status IN ('scheduled', 'dispatched', 'running')
    """)
```

续期同时校验 Worker、当前令牌和到期时间，避免已失效的租约被旧 Worker 续回。任务状态回报也使用同一组条件。

恢复扫描以数据库确认的到期时间为准，通过条件更新标记旧尝试失效并撤销其提交权。外部调用可能仍在进行：对有副作用且结果未知的操作先交持久化执行层核对。释放调度配额与实际停止进程是两件事，执行节点还要靠本地槽位限制和回收流程避免超配。

这里有两种租约，别混成一种：**执行权租约**挂在任务上，记在 task_leases 表，控制哪个 Worker 能提交这次执行，随任务流转、随接管换人；**调度分片权**挂在分片上，记在 scheduler_leases 表，控制哪个调度器能给这个分片分配任务，随分片重平衡流转。两者的有效期、续期周期与失效后果都不同：执行租约失效的后果是任务被接管，分片权失效的后果是整个分片被另一个调度器接过去。两种权力分别记录、分别续期。任务分配与对应的投递记录同事务提交，避免接管后只查到归属却找不到待发送的消息。

把这三个节奏放在同一条时间轴上，接管的全过程就清楚了：

![租约与接管的时间轴：心跳 15 秒、租约 90 秒、恢复扫描 10 秒三个节奏，以及 Worker B 网络分区后租约到期、Worker A 接管、B 回来提交被围栏令牌挡下的全过程](figs/agent-os-sched-lease-timeline.svg)

图里最该记住的是那条红色虚线：网络分区之后，旧 Worker 并没有停止执行，它只是失去了续约的能力。系统靠租约到期判定它不再持有执行权，靠围栏令牌判定它提交的任何状态都不再有效。两个机制缺一不可——没有租约就没人知道该接管，没有围栏令牌，接管之后新旧两个 Worker 就会同时写状态。

### 10.4 两种集群模式

| 模式 | 做法 | 优点 | 缺点 |
| --- | --- | --- | --- |
| 主备 | 只有一个 Leader 调度 | 简单、调度权清晰 | 单 Leader 吞吐受限，要做选举与切换 |
| 多活 | 多个调度器同时调度 | 横向扩展、吞吐高 | 一致性复杂，要做分区与 Claim |

生产级推荐：**逻辑分片 + 多活调度器 + 原子 Claim**。

### 10.5 调度分片

```text
Partition = Hash(TenantID) mod N
```

```text
Scheduler Cluster
    │
    ├── Partition 0
    │     ├── Tenant A
    │     └── Tenant B
    │
    ├── Partition 1
    │     ├── Tenant C
    │     └── Tenant D
    │
    └── Partition 2
          ├── Tenant E
          └── Tenant F
```

按租户分片而不是按任务分片，是因为租户是公平性与配额的边界。按任务分片，同一租户的任务会散落到不同调度器，租户级配额就不好统计了。

分片带来的四个问题：分片再平衡、热点租户、Worker 跨分片执行、调度器故障后的分片接管。

分片的归属由调度分片权租约记录，迁移或调度器故障之后按这张表重新划定。执行权租约管不到这一层：调度器失去某个分片，不代表它手上正在执行的任务也失效。

热点租户是最麻烦的一个：某个租户的任务量占了全系统的三成，它的那个分片就是全系统的瓶颈，而其他分片闲着。缓解办法是给分片设权重调度而不是严格轮流，或者对热点租户单独扩一个调度器。

## 十一、弹性扩缩容与抢占

### 11.1 扩缩容指标

| 指标 | 作用 |
| --- | --- |
| 队列深度 | 积压量 |
| 队列年龄 | 最老任务等了多久 |
| Worker 利用率 | 资源占用情况 |
| 任务吞吐 | 单位时间完成量 |
| CPU 与内存使用 | 资源压力 |
| GPU 利用率 | 算力压力 |
| 供应商限流 | 外部约束 |

### 11.2 按积压估算 Worker 数

```text
N = ceil((λ + Q / T) / μ)
```

Q 是积压任务数，λ 是新任务到达速率，μ 是单个已就绪 Worker 的稳定处理速率，T 是积压清空目标。

```text
积压 6000 个任务，新任务每秒到达 20 个，单 Worker 每秒处理 2 个，期望 60 秒清空

N = (20 + 6000 / 60) / 2 = 60
```

理论值 60 个已就绪的 Worker。实际要加上并发限制、任务耗时分布、资源瓶颈、容器启动时间，以及供应商侧的限流。

**扩容速度不能超过下游的承受力。** 队列积压 6000 个任务时一下子拉起 200 个 Worker，它们会同时去打同一个模型供应商，触发限流，然后集体重试，重试又触发更多限流。扩容之前要先确认下游还吃得下。

### 11.3 扩容的落地方式

| 组件 | 作用 |
| --- | --- |
| Kubernetes | Worker 容器编排 |
| HPA | 按资源、自定义或外部指标调整副本数 |
| KEDA | 按消息队列长度等外部指标扩缩容 |
| Cluster Autoscaler | 节点资源不足时扩集群 |

队列长度是最直接的信号，但它有滞后：从积压到拉起容器要几十秒，这段时间任务还在排队。可以同时观测队列长度和最老任务年龄。将年龄用于自动伸缩时，需要先确认所选 scaler 或外部指标适配器能否提供该指标。参见 [Kubernetes HPA 文档](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/)。

### 11.4 抢占

```text
Worker Pool: 10 个执行槽位

当前任务：
  Background Task：8
  Normal Task：2

新任务：
  Critical Task：5
```

槽位不够，得从低优先级手里拿。

| 策略 | 说明 |
| --- | --- |
| 不抢占 | 只能等 |
| 协作式抢占 | 低优先级任务主动暂停 |
| 检查点抢占 | 保存状态后暂停 |
| 强制抢占 | 强制终止执行 |
| 资源抢占 | 只回收部分资源 |

推荐流程：检查可用容量 → 容量不足 → 找低优先级任务 → 请求协作式暂停 → 保存检查点 → 释放槽位 → 调度关键任务。

不建议直接杀掉正在执行的 Agent 进程。四个原因：工具调用可能正在产生副作用，数据库事务可能尚未提交，外部系统操作可能处于不确定状态，上下文可能尚未持久化。杀掉进程很容易，让状态收干净很难。

### 11.5 定时与延迟任务的调度位置

定时任务不进主队列，它走定时服务到点后投递到普通队列，这样定时器本身不会占着 Worker。规模大的时候定时器也要分片，否则一个定时服务实例的定时器列表会撑爆。

## 十二、数据模型、决策流程、故障与治理

### 12.1 核心表

| 表 | 作用 |
| --- | --- |
| task_runs | 任务基本信息与调度执行实例，入队即改它的 status |
| task_attempts | 任务执行尝试 |
| workers | Worker 注册信息 |
| worker_resources | Worker 资源状态 |
| task_leases | 执行权租约，挂在任务上，控制谁能提交这次执行 |
| scheduler_leases | 调度分片权，挂在分片上，控制谁能分配任务 |
| tenant_quotas | 租户资源配额 |
| resource_reservations | 资源预留 |
| task_dependencies | DAG 依赖关系 |
| scheduled_tasks | 延迟任务 |
| scheduler_partitions | 调度分片 |
| dispatch_events | 任务分发事件 |
| dead_letter_tasks | 死信任务 |

排队状态只有一个真相：任务在不在队列里，看 `task_runs.status` 就够了，不要另建一张「待调度任务索引」表。两份记录迟早会不一致，调度器拿着旧的那份，就会把一个已经终态的任务重新发出去。

```sql
CREATE TABLE task_runs (
    id UUID PRIMARY KEY,

    tenant_id UUID NOT NULL,
    job_id UUID,
    workflow_run_id UUID,

    task_type VARCHAR(64) NOT NULL,
    priority INT NOT NULL DEFAULT 50,

    status VARCHAR(32) NOT NULL,

    agent_id UUID,
    worker_id UUID,
    scheduled_worker_id UUID,
    input_ref TEXT,
    timeout_seconds INT,

    lease_expires_at TIMESTAMPTZ,
    fencing_token BIGINT NOT NULL DEFAULT 0,

    input JSONB,
    output JSONB,

    required_resources JSONB,
    constraints JSONB,

    retry_count INT DEFAULT 0,
    max_retries INT DEFAULT 3,

    deadline TIMESTAMPTZ,
    not_before TIMESTAMPTZ,

    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
```

`not_before` 是延后重排的落点：资源匹配失败、依赖未就绪这类「现在做不了」的任务，写回 `queued` 的同时把最早可调度时刻记在这里，批量领取时按它过滤。

索引设计：

```sql
CREATE INDEX idx_tasks_tenant_status ON task_runs(tenant_id, status);
CREATE INDEX idx_tasks_priority       ON task_runs(status, priority DESC, created_at ASC);
CREATE INDEX idx_workers_status       ON workers(status);
CREATE INDEX idx_leases_expiration    ON task_leases(lease_expires_at);
```

第一条索引服务「这个租户有多少在跑」，第二条服务「取下一批可调度任务」。所有调度器都盯着同一条全局索引，是热点所在——分区调度能缓解这一点。

### 12.2 调度决策流程

```python
async def schedule():
    # 1. 任务准入：校验参数、租户配额、限流（上游已完成，这里只做校验结果判断）
    #    准入已在任务入队时完成，此处按当前条件复核候选

    # 2. 公平调度：挑一个有资源使用权的租户
    tenant = await fair_scheduler.next_tenant()
    if not tenant:
        return

    # 3. 优先级调度：租户内部挑任务
    task = await priority_scheduler.next_task(tenant_id=tenant.id)
    if not task:
        return
    if not await admission.still_eligible(task):
        await task_store.defer(task)
        return

    # 4. 依赖检查
    if not await dependency_service.is_ready(task):
        await task_store.defer(task)
        return

    # 5. 资源匹配：硬过滤
    workers = await worker_registry.get_healthy_workers(task.task_type)
    candidates = resource_matcher.filter(task, workers)
    if not candidates:
        await task_store.defer(task)
        return

    # 6. 负载均衡
    worker = load_balancer.select(candidates)

    # 7. 原子预留
    reservation = await resource_manager.reserve(task, worker)
    if not reservation:
        return

    # 8. 原子 Claim 后投递
    claim = await task_store.claim(
        task_id=task.task_id,
        worker_id=worker.worker_id,
        reservation_id=reservation.id,
    )
    if not claim:
        await resource_manager.release(reservation)
        return

    # Claim 的事务写入分发事件，由投递器异步发送
```

资源预留成功、归属提交失败时，立即释放预留。进程在两个步骤之间崩溃时，由过期扫描回收；状态与资源位于同一个事务库时，可以用一个事务完成预留、任务归属和待发事件。

延后（defer）不是丢回队列就不管它：任务被写回 `queued`，同时把最早可调度时刻记进 `not_before`。批量领取按 `not_before` 过滤，延后的任务不会被下一轮立刻再取出来——否则一个没有 GPU 的任务会在每一轮匹配里都失败一次，把调度循环空转。

### 12.3 故障场景

| 故障 | 会出什么问题 | 怎么兜 |
| --- | --- | --- |
| 调度器宕机 | 任务无人调度 | 多实例接管 |
| Worker 宕机 | 任务中断 | 租约与恢复扫描 |
| 消息重复投递 | 重复执行 | 幂等与原子 Claim |
| 消息丢失 | 任务遗漏 | 发件箱与对账 |
| Worker 网络分区 | 旧 Worker 仍可能执行 | 围栏拒绝过期提交，外部写操作靠幂等与对账 |
| Redis 宕机 | 缓存与协调不可用 | 回退到权威状态 |
| 消息队列宕机 | 消息积压 | 持久化发件箱与消费恢复 |
| 数据库宕机 | 状态不可写 | 数据库高可用 |
| Worker 资源耗尽 | 执行失败 | 资源治理与准入 |
| 单租户任务暴增 | 资源垄断 | 公平调度与配额 |
| 供应商限流 | 请求失败 | 供应商限流器 |
| 任务持续重试 | 重试风暴 | 退避与熔断 |

三个事实来源必须分清：

| 信息 | 权威来源 |
| --- | --- |
| 任务状态与执行归属 | PostgreSQL |
| Worker 实际健康 | 心跳与健康探测 |
| 消息投递状态 | 消息队列与发件箱 |

本方案在 PostgreSQL 记录任务归属与执行令牌。Redis 缓存丢失后可以重建；协调服务故障时先等权威存储恢复或安全切换，不能另起一套归属记录继续分发。

### 12.4 调度指标

| 指标 | 说明 |
| --- | --- |
| 调度决策耗时 | 一次调度决策花了多久 |
| 排队等待时间 | 任务从入队到被调度 |
| 分发耗时 | 从决策到 Worker 收到 |
| 任务吞吐 | 单位时间调度数 |
| 队列深度 | 积压量 |
| Worker 利用率 | 资源使用情况 |
| 调度失败率 | 调度不成功的比例 |
| 重试率 | 重试任务占比 |
| 租户公平性 | 各租户资源占比的离散度 |
| 任务拒绝率 | 被背压拒掉的比例 |
| 租约过期率 | 租约过期的比例 |

租约过期率是健康度的关键指标。它突然升高，说明 Worker 大量失联或者心跳链路有问题；它缓慢升高，说明 Worker 的负载太重、心跳发不出去。

调度链路要能按阶段展开：

```text
Task Submitted → Task Admission → Tenant Fair Scheduling → Priority Scheduling
  → Resource Matching → Worker Selection → Resource Reservation → Task Dispatch
  → Worker Execution → Task Completion
```

每阶段记录任务 ID、租户 ID、调度器 ID、分片 ID、Worker ID、队列名、调度策略、预留 ID、尝试 ID 与链路 ID。有了这些，任务为什么排了两分钟、为什么没匹配到节点、为什么某租户占了八成资源，都能从链路里查出来。

### 12.5 安全与调度治理

| 能力 | 方案 |
| --- | --- |
| 租户隔离 | 租户级任务与队列隔离 |
| Worker 身份认证 | Worker 接入时校验身份 |
| 任务授权 | 执行前校验任务权限 |
| 资源配额 | 租户资源配额 |
| 网络隔离 | Worker 网络隔离 |
| 密钥管理 | 密钥安全注入 |
| 任务签名 | 消息签名与完整性校验 |
| 审计日志 | 调度与执行审计 |
| 沙箱隔离 | 不可信代码隔离执行 |

五条不能破的规则：

1. Worker 不能仅凭收到消息就执行任务，必须验证任务来源与执行权限
2. Worker 不能自行提高任务优先级
3. 用户不能通过任务参数绕过租户配额
4. 调度器不能把高权限任务分给不可信 Worker
5. 重试与恢复时必须重新检查权限、策略与配额

第五条最容易漏。任务提交时权限校验通过，半小时后重试时环境可能已经变了——用户权限被回收了、策略更新了、配额用满了。重试必须重新过一遍准入。

涉及资金、生产环境变更、数据删除的操作，还要在执行层做二次授权。

### 12.6 选型与分层

| 模块 | 推荐 | 原因 |
| --- | --- | --- |
| 调度器 | Python 或 Go | 调度逻辑与高并发 |
| 接入层 | FastAPI | 任务接入 |
| 任务元数据 | PostgreSQL | 事务与状态管理 |
| 任务队列 | Kafka 或 Redis Streams | 异步分发 |
| 协调 | PostgreSQL 或 Redis | Claim、租约 |
| Worker 运行时 | Python 或 Go | 异构执行 |
| 资源调度 | Kubernetes | 容器与资源 |
| 弹性 | KEDA 或 HPA | 扩缩容 |
| 定时 | 持久化工作流定时器 | 长流程定时点 |
| 可观测 | OpenTelemetry | 全链路监控 |

现成框架的定位：

| 技术 | 定位 | 适合 |
| --- | --- | --- |
| 持久化工作流引擎 | 持久化流程执行 | 长任务、定时、恢复 |
| Celery / Dramatiq | 分布式任务队列 | 普通异步任务 |
| Ray | 分布式计算框架 | CPU 与 GPU 计算 |
| Kubernetes 调度器 | 容器资源调度 | Pod 放置与节点资源 |
| Volcano | 批量计算调度 | GPU 与 AI 作业 |

两个必须说清的边界：容器平台的调度器负责 Pod 放到哪个节点，不负责业务任务的优先级、公平性与依赖；Ray 解决分布式计算，不等于完整的 Agent 任务调度。

推荐的分工是三个层次，落到职责上是四件事：

```text
Agent 业务调度器      自研：租户公平、优先级、路由、Token 配额（就绪集合由工作流引擎提供）
        ↓
持久化工作流引擎      流程生命周期、持久化执行、定时、信号
        ↓
容器与计算调度        容器资源放置、集群扩缩容、分布式计算
```

四者协作的边界：

- 业务调度器决定任务分配
- 容器调度器决定计算资源放置
- 持久化执行保证任务执行可靠
- Worker 运行时负责实际执行

把这四层塞进一个调度器，是很多自研调度系统失败的起点。

### 12.7 三阶段路线

| 阶段 | 建设内容 | 目标 |
| --- | --- | --- |
| Phase 1 | 准入、队列、Worker 注册与心跳、优先级调度、分发、租约、重试、状态存储 | 支持多 Worker、异步执行、故障接管 |
| Phase 2 | 公平调度、资源匹配、多级并发、背压、死信、弹性扩缩容、依赖调度、调度监控 | 支持多租户、高并发、异构 Worker |
| Phase 3 | 抢占、截止时间、亲和性、成本感知、预测式调度、动态分片、多集群、GPU 感知 | 支持大规模集群与复杂资源调度 |

Phase 1 里最不该省的是租约。没有租约，Phase 1 的「故障接管」就是假的：调度器一重启，不知道哪些任务正在跑，只能全部重投一遍。

Phase 2 里最不该省的是公平调度。多租户产品上线第一天就会遇到一个大客户把池子占满的问题，那时候再补公平调度，等于把所有租户的队列结构重写一遍。

## 小结

这一篇的主线是三句话：归属只能有一个权威；先分公平再分优先级；异常路径决定这套调度可不可信。

用三个场景验证调度设计。两个调度器同时争用最后一个执行槽位时，只提交一份有效预留。任务分配已提交但分发器崩溃后，重启能补投，重复消息无法取得第二次执行权。一个租户持续积压时，检查其他租户的排队时间和实际资源份额是否仍在设计目标内。

上线前对着下面几条自查，任何一条答不上来，调度层就还差一层：

- 两个调度器同时看到同一个任务，最终会提交两份归属吗？归属写入与投递记录在同一个事务里吗？
- 预留成功但投递失败，那份预留多久会被回收？谁盯着过期预留的堆积？
- Worker 失联后多久被接管？接管延迟的告警阈值定在哪，超过多久算异常？
- 旧 Worker 恢复联网后，它的提交会被挡下来吗？靠围栏令牌，还是靠幂等？
- 亲和和负载均衡冲突时先满足哪一个？连续几次找不到满足亲和的节点，兜底规则是什么？
- 重试任务回到原队列时，会不会插到正常任务前面抢资源？
- 排队状态是不是只有一个来源？有没有第二张索引表在制造第二份真相？
- 一个租户把池子占满时，是靠配额挡住，还是靠公平调度稀释？

排队年龄、过期预留数量和失效租约的接管延迟能揭示吞吐数字掩盖的积压。扩容或增加调度分片之前，先按这些信号定位瓶颈属于资源容量、分发链路还是下游限流。

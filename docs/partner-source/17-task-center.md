# 模块 04 · 任务中心

> 协作页里一句「我建议联系客户补发」，如果不落成一条有责任人、有阶段、有截止时间的待办，三天后它就只是一段聊天记录。

---

一次客户投诉复盘，问题出在一条没有落地的结论上。客服在协作页里和伙伴分析完订单异常，伙伴给出建议：联系客户、补发商品、退运费。客服当时手头还有别的会话，关掉页面就忘了。三天后客户再次投诉，翻记录才发现建议早就给过。

另一件事发生在同一周：两个主管同时打开一条待审批任务，一个改了负责人，一个点了批准。后到的请求把前一个改动覆盖了，审批记录里看不出负责人已经换过。

两件事对应任务中心要解决的两个问题：结论要变成有主的待办，多人同时改一条任务时不能互相覆盖。生命周期、来源与派发、审批与并发控制各自有一处容易做错的地方，做错之后的症状都很像「任务丢了」。

## 1. 任务中心接住什么

### 1.1 进、中、出

任务中心（路由 `/tasks`）把对话与事件任务化，让看板与列表承接流转，并支持人工治理。三句话概括边界。

进：把协作会话里的结论、外部渠道来的事件、定时作业的触发，统一变成结构化任务。中：看板与列表承接流转、复核、SLA 风险提示。出：完成或评审时把经验沉淀为工作记忆，证据进审计中心。

它不负责怎么做，执行由伙伴在协作页完成。它负责的是「谁欠着、到哪一步了、能不能放行」。开头那条没有落地的建议，缺的正是第一件事。

### 1.2 两个 Tab

| Tab | key | 内容 |
| --- | --- | --- |
| 团队协助 | `collab` | 人与伙伴共同处置的任务：看板、抽屉、协作线程 |
| 定时作业 | `schedule` | 按计划触发的作业及其运行记录 |

定时作业不是另一套任务系统：作业每次运行会新建一条 `Store.Tasks`，走的是同一套生命周期、同一套审批与落库。

### 1.3 角色可见性

| 角色 | 能看 | 能做 |
| --- | --- | --- |
| admin | 工作区内全部任务 | 全部动作，含审批 |
| user | `TaskVisibleToUser` 判定可见的任务 | 流转自己可见的任务、评论；不能审批 |
| auditor | 全部任务与审计事件 | 只读核查，不参与执行 |

普通 `user` 无法自批审批，审批需 admin。这是 `baseline.release_admin` 静态基线在任务层的落地，也是第二起事故本可以被拆开的原因——改负责人与批准不该由同一个人完成。

## 2. 数据模型

### 2.1 任务的生命周期字段

任务的核心状态是阶段（stage），平台内流转的四个阶段是 `todo → doing → review → done`，与运营总览的任务态分布口径一致。

| 概念 | 含义 |
| --- | --- |
| stage | 任务处在哪个阶段 |
| risk | 风险等级，高风险任务在重试与审批上有额外约束 |
| approval | 审批状态，含四眼策略与双签结果 |
| assignee | 承接人 |
| priority | 优先级 |
| blocked | 是否被阻塞 |
| source | 来源：会话、事件、定时作业等 |
| agent | 关联的数字伙伴 |
| archived | 归档标记 |
| code | 任务编号，由 `NextTaskCode` 生成 |

列表查询支持按上述字段过滤：stage、risk、assignee、q、approval、source、priority、agent、archived、blocked。

### 2.2 来源与派发形态

创建任务时 `BuildControlledTask`（`domain.go:123`）做两件关键判断。

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `dispatchKind` | `assist` 或 `assign` | 派发形态：协助（伙伴辅助人做）还是指派（任务交给伙伴做） |
| `source` | `conversation` 等 | 来源；`source=conversation` 分支会自动设定 stage、gov、exec 三段治理字段 |
| `code` | `NextTaskCode` 生成 | 人类可读的任务编号 |

`source=conversation` 的自动设定很关键：从协作页转过来的任务天然带着治理上下文，从哪个会话来、当时谁在审批、执行权限是什么，不需要用户重填一遍。少了这段继承，转任务就会变成一次重新填表。

### 2.3 定时作业

| 对象 | 含义 |
| --- | --- |
| `ScheduledTasks` | 作业定义：触发计划、要做什么 |
| `ScheduledRuns` | 运行记录：每次触发的执行历史 |

作业的 `run` 动作是同步建单：调 `executeScheduleLocked`（`handlers_schedule.go:181`）新建一条 `Store.Tasks`（`:197`），并记 `Store.ScheduledRuns`。实际执行由后续 worker 消费 `Store.Tasks` 完成。

这个设计让定时作业和人工任务共享同一套治理能力：定时触发的任务同样要过工作区校验、同样进审计、同样可以被审批。

## 3. 调用链

### 3.1 列表与过滤

| 环节 | 位置 |
| --- | --- |
| 前端 | `TasksTab.Collab.tsx:76,77` → `GET /api/tasks`（facets 与 list，带 query） |
| 路由 | `server.go:846-857` → `s.taskSvc.ListTasks` |
| Handler | `internal/tasks/service.go:111` → `internal/tasks/handlers_list.go:18` `listTasks` |
| 校验 | `RequireWorkspaceAccess` 报 `E_WORKSPACE_SCOPE`；`role=="user"` 再过 `TaskVisibleToUser`（`domain_extra.go:256`） |
| 组装 | `EnsureTaskShape`（`domain_extra.go:180`）补齐字段；`FilterTasksQuery`（`domain_extra.go:311`）执行过滤 |
| 分页 | `paged=1` 时返回 `{items, total, limit, offset}` |

`EnsureTaskShape` 的作用是把历史任务补齐到当前字段口径。老数据不该因为新加了字段就在列表里显示成残缺的样子。

### 3.2 创建的校验顺序

| 环节 | 位置 |
| --- | --- |
| 前端 | `TasksTab.Collab.tsx:82` → `POST /api/tasks`；`useCopilotActions.ts:325` → `POST /api/conversations/{id}/tasks`（会话来源） |
| Handler | `internal/tasks/handlers_create.go:20` `createTask`、`:56` `conversationCreateTask` |
| 校验顺序 | `task.write` → `RequireWorkspaceAccess` → `title` 非空 → `E_BAD_REQUEST` |
| 组装 | `BuildControlledTask`：`dispatchKind` 为 assist 或 assign；`source=conversation` 自动设 stage、gov、exec；`item["code"] = NextTaskCode` |
| 落库 | `AppendTaskAuditLocked`（`domain.go:101`）→ 写 `Store.Tasks` → `AppendAudit` → `Persist("tasks")` |

校验顺序同样是权限先于内容：先判你有没有权限写这个工作区，再判标题合不合法。反过来的话，无权用户能通过报错信息试探出哪些标题非法。

### 3.3 动作子路由

`POST /api/tasks/:id/*` 统一进入 `taskRoute`（`handlers_route.go:23`）。

| 子动作 | 处理 | 约束 |
| --- | --- | --- |
| PATCH | 白名单字段更新 | `task.write` 与 user 可见性（否则 `E_TASK_OWNER_SCOPE`） |
| GET `audit` | 返回 `TaskAuditEvents`（`domain.go:90`） | 只读 |
| GET 与 POST `comments` | 任务评论线程 | 空 body 报 `E_BAD_REQUEST` |
| `transition` | `ApplyLifecycleTransition`（`domain.go:241`）→ `AssertLifecycleTransition`（`domain.go:74`） | 阶段流转合法性 |
| `approve` | `ApplyTaskApprove`（`domain.go:287`） | 仅 admin（`E_ADMIN_REQUIRED`）与 `EvaluateWriteLocked` 四眼策略；不满足可能报 `E_TASK_APPROVAL` |
| `takeover` | `ApplyTaskTakeover`（`domain.go:326`） | 人工接管 |
| `retry` | `ApplyTaskRetry`（`domain.go:347`） | 风险约束，不满足报 `E_TASK_RISK` |

外层校验是固定的：找不到报 `E_NOT_FOUND`，然后 `RequireWorkspaceAccess`，再 `CheckTaskVersion`（乐观锁，冲突报 `E_TASK_VERSION`）。

## 4. 界面与操作路径

### 4.1 看板与抽屉

前端在 `features/tasks/` 下：壳是 `TasksPage.tsx`（两个 Tab），下面是 `TasksTab.Collab.tsx`、`TasksTab.Schedule.tsx`、`TaskLifecycleBoard.tsx`（生命周期看板）、`TaskLifecycleDrawer.tsx`（抽屉，含动作与审计）、`TaskActionSummary.tsx`（动作摘要）、`TaskToolbar.tsx`、`TasksCollabThread.tsx`（协作线程）。

抽屉是任务的完整视图：基本字段、动作按钮、审计事件、评论线程都在里面。看板负责一眼看出哪些卡住了，抽屉负责处理这一条。

### 4.2 团队协助线程

任务与协作会话是双向的：会话可以转任务，任务的线程里也能继续讨论。这条闭环让「结论、任务、补充信息、重新推进」不必换页面，也避免了开头那种「建议停在聊天记录里」的断点。

### 4.3 操作路径

```mermaid
flowchart TB
    S1[来源] --> S2[创建任务\nPOST /api/tasks]
    S1 --> S2b[会话转任务\nPOST /api/conversations/{id}/tasks]
    S1 --> S3[定时作业触发\n新建一条 Tasks]
    S2 --> S4[看板 / 列表]
    S2b --> S4
    S3 --> S4
    S4 --> S5[流转 transition\n乐观锁校验版本]
    S5 --> S6{需要审批?}
    S6 -->|是 · 仅 admin| S7[approve\n四眼策略]
    S7 --> S8[takeover 接管]
    S8 --> S5
    S6 -->|否| S9[retry 重试]
    S9 --> S5
    S5 --> S10[完成 / 评审\n写工作记忆 + 审计事件]

    style S4 fill:#f7efe6
    style S7 fill:#f7efe6
    style S10 fill:#f7efe6
```

## 5. 接口与落库

### 5.1 接口清单

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/tasks` | 列表与 facets，支持多字段过滤与分页 |
| `POST /api/tasks` | 创建任务 |
| `POST /api/conversations/{id}/tasks` | 会话来源创建任务 |
| `GET /api/tasks/{id}` | 任务详情 |
| `GET /api/tasks/{id}/audit` | 任务审计事件 |
| `GET` 与 `POST /api/tasks/{id}/comments` | 任务评论 |
| `POST /api/tasks/{id}/transition` | 生命周期流转 |
| `POST /api/tasks/{id}/approve` | 审批（仅 admin） |
| `POST /api/tasks/{id}/takeover` | 人工接管 |
| `POST /api/tasks/{id}/retry` | 重试 |
| `GET /api/scheduled-tasks` | 定时作业列表 |
| `GET /api/scheduled-tasks/{id}/runs` | 作业运行记录 |
| `POST /api/scheduled-tasks` | 创建作业 |
| `POST /api/scheduled-tasks/{id}/pause`、`resume`、`run` | 作业控制 |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
| --- | --- | --- |
| `Tasks` | `tasks` | `platform.kv_documents` |
| `ScheduledTasks` | `scheduled_tasks` | `platform.kv_documents` |
| `ScheduledRuns` | `scheduled_runs` | `platform.kv_documents` |
| `MemoryRecords`（工作记忆） | `memory_records` | `platform.kv_documents` |
| `Audits` | 无 | `audit.events` |

## 6. 关键机制

### 6.1 乐观锁：版本冲突不覆盖

`CheckTaskVersion`（`domain_extra.go:236`）在每次动作前比对版本号，冲突即返回 `E_TASK_VERSION`。

多人同时改同一条任务时，后到的那次请求会被明确拒绝，而不是无声地覆盖前一个人的修改。任务中心的并发修改频率不高，不像消息流那么密，但覆盖在这里的代价很大：一次审批结论被另一次无关的字段更新冲掉，事后无法解释。第二起事故就出在这里。

### 6.2 审批的四眼策略

`approve` 子动作要过两道关。角色关：仅 `admin` 可审批，否则 `E_ADMIN_REQUIRED`。策略关：`EvaluateWriteLocked` 的四眼策略在任务层生效，审批人与提交人分离，否则 `E_TASK_APPROVAL`。

第二道关来自跨模块底座的静态基线 `baseline.sod`（提交人不可自批）与 `baseline.release_admin`（发布或批准需管理员）。任务层没有另写一套审批规则，只是把这套基线用在了自己的动作上。

### 6.3 完成即沉淀：工作记忆

任务流转到 `review` 或 `completed` 时，`taskRoute` 会调 `writeTaskWorkingMemoryLocked`（`handlers_memory.go:19`），把这次处置的经验写进工作记忆（`memory_records`）。

这条链路的意义在于任务不只是被做完，还要被记住。下次遇到同类任务，伙伴能召回上次的处置经验；而记忆晋升为知识候选时，这段经验又有了回到能力供给侧的机会。

### 6.4 任务在企业里属于谁

任务中心管的是任务，但它不管理组织的任务归属。企业里任务归谁、谁在看、谁在等，是组织现实，平台只提供三个挂载点。

| 挂载点 | 承载什么 | 谁来填 |
| --- | --- | --- |
| 工作区 | 任务属于哪个业务域 | 企业按工作区划分 |
| `code` | 人类可读的编号 | 自动生成，可与企业工单号对应 |
| 责任人 | 谁对这次任务负责 | 建任务时指定 |

第二行是企业集成时的关键。平台生成的编号是平台内部的，`code` 字段可以让它在企业工单系统里对上一条真实工单。对得上号，任务证据才能并进企业既有的追溯链。

第四个要做但平台不管的事是任务状态的回流。企业工单系统里的状态变化（被别人关掉了、被上级撤回了），要不要同步回平台？平台不提供这条通道，企业要用集成实现。常见做法是单向的：平台里产生的动作与结论回写到工单，工单里的状态变化由工单系统自己维护。

| 方向 | 常见做法 | 理由 |
| --- | --- | --- |
| 平台到工单 | 回写处置结论与证据引用 | 工单是面向人的视图 |
| 工单到平台 | 一般不做，或只做低频对齐 | 状态源唯一，避免双写冲突 |

状态源唯一这条原则在两个系统都会写状态时特别重要。两个系统都能改同一份状态，冲突时没有人知道该听谁的。定一个源，另一个只做投影，是这类集成唯一稳妥的做法。

### 6.5 SLA 的企业口径

平台的任务带一组 SLA 字段：时限、剩余时长、是否超期，运营总览读 `sla.risk` 判断哪些需要关注。

企业要定的是 SLA 本身，平台定的默认时限通常没有意义。

| 任务类型 | SLA 的来源 |
| --- | --- |
| 内部审批类 | 企业既有的审批时限承诺 |
| 客户响应类 | 对客户的合同承诺 |
| 系统处置类 | 既有 IT 事件管理里的分级 |
| 周期巡检类 | 巡检周期本身 |

第二行要特别注意。如果伙伴的响应时间比企业对客户的承诺慢，这个数字不会因为 SLA 设得宽松而消失，它会变成一次投诉。平台的 SLA 只用于内部关注清单的排序，不构成对外承诺。

## 7. 护栏与异常处理

### 7.1 角色写门

| 约束 | 触发 | 错误 |
| --- | --- | --- |
| 需要写权限 | 缺 `task.write` | `E_ROLE_FORBIDDEN` |
| 工作区范围 | 跨工作区访问 | `E_WORKSPACE_SCOPE` |
| 任务范围 | 访问不在范围内的任务 | `E_TASK_SCOPE` |
| owner 范围 | user 修改自己不可见的任务 | `E_TASK_OWNER_SCOPE` |
| 版本冲突 | 乐观锁失败 | `E_TASK_VERSION` |
| 审批权限 | 非 admin 审批 | `E_ADMIN_REQUIRED` |
| 审批策略 | 违反四眼策略 | `E_TASK_APPROVAL` |
| 风险约束 | 不满足条件的重试 | `E_TASK_RISK` |
| 参数非法 | 评论空 body、任务无标题 | `E_BAD_REQUEST` |

### 7.2 锁契约：一个真实踩过的坑

这条锁契约是整篇里最容易在线上复现的一处故障。

`transition` 把任务推到 `review` 或 `completed` 时，`taskRoute`（`handlers_route.go:35`，已持 `Store.Lock()`）会调 `writeTaskWorkingMemoryLocked` → `IngestRuntimeMemoryLocked` → `memory.Service.IngestRuntimeMemoryLocked`（`internal/memory/service.go:236`）。这个方法不取锁，因为调用方已经持锁。

同包还有一个自带 `Store.Lock()` 的变体 `IngestRuntimeMemory`（`:225`）。二者不可混用。历史上曾把此处误接成加锁版，结果 `running → completed` 请求自锁死，并连带阻塞整个后端（回归于 `4f6b588`，已修复）。

根本原因是 `Store.mu` 是不可重入的 `sync.RWMutex`。这类契约在 Go 里没有编译期保护，只能靠命名（`…Locked` 后缀）、注释和回归测试来守。

### 7.3 异步持久化的语义

任务变更后是 `go Store.Persist(...)`，不等待落库完成。两个后果必须知道。

变更几乎立即对后续读取可见，内存态先更新，落库稍后跟上。进程在落库前崩溃会丢掉这次变更。这是性能与持久化强度之间的显式取舍，不是 bug。

## 8. 量化指标

### 8.1 任务级指标

| 指标 | 口径 |
| --- | --- |
| 阶段分布 | `todo`、`doing`、`review`、`done` 四态 |
| SLA 风险 | 任务上的 `sla.risk` 标记，运营总览计入需关注 |
| 风险等级 | `risk` 字段，重试与审批受其约束 |
| 审批状态 | 含四眼策略与双签结果 |
| 阻塞标记 | `blocked`，进入运营总览的派生告警来源 |
| 活跃时段 | 任务按 12 小时桶聚合（M01 扩展面板口径） |

### 8.2 规模口径

| 项 | 口径 |
| --- | --- |
| 任务筛选维度 | 10 个（stage、risk、assignee、q、approval、source、priority、agent、archived、blocked） |
| 动作子路由 | 6 个（PATCH、audit、comments、transition、approve、takeover、retry 中除去只读与评论归并后的写动作） |
| 落库集合 | 5 个 |
| 生命周期阶段 | 4 个（todo、doing、review、done） |
| 派发形态 | 2 种（assist、assign） |

## 9. 与其它模块的关系

### 9.1 依赖矩阵

| 方向 | 模块 | 关系 |
| --- | --- | --- |
| 依赖 | M02 专家协作 | 会话转任务 |
| 依赖 | M06 工作流程 | 流程实例产生任务 |
| 依赖 | M11 消息渠道 | 事件入站形成任务 |
| 依赖 | M15 审计中心 | 任务审计事件 |
| 依赖 | M10 记忆中心 | 任务经验沉淀为工作记忆 |
| 被依赖 | M01 运营总览 | 任务态与 SLA 风险 |

### 9.2 生命周期状态机

```mermaid
stateDiagram-v2
    [*] --> todo : 创建
    todo --> doing : transition
    doing --> review : transition
    review --> done : transition
    review --> doing : approve 后退回
    doing --> todo : retry（受风险约束）
    todo --> todo : takeover（人工接管）
    done --> [*]
    doing --> blocked : 阻塞标记
    blocked --> doing : 解除阻塞

    note right of review
        评审需 admin 审批
        四眼策略：提交人不可自批
    end note
```

## 10. 落地反思

### 10.1 任务中心成立的前提

三条前提同时成立，任务才算被管住。每条结论都有人认领并转成任务；每次修改都带版本号；审批人与提交人确实能分开。

第一条靠「会话一键转任务」与默认派发形态支撑，第二条靠乐观锁，第三条靠四眼策略与至少两名管理员。三条缺一条，任务中心就会退回成一块好看板。

### 10.2 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做执行：定时作业只同步建单 | 消费 `Store.Tasks` 的 worker | 「任务已创建」不等于「活儿已开干」，两者之间有时延 |
| 不做权限模型：写权限与审批资格都问别处 | M13 访问控制 | 任务模块自己说不清谁能改，只能转述判定结果 |
| 不做流程编排：任务到流程的映射由流程模块定义 | M06 工作流程 | 同一条任务在不同流程下表现不同，排查要先看绑了哪条 |
| 不做通知：任务变化推给谁不在本模块 | M11 消息渠道 | 任务卡住时系统不会主动催，靠人回来看 |

### 10.3 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 异步落库 | 变更后 `go Store.Persist(...)` | 接口返回成功时数据可能还没写进 PG |
| 乐观锁只防覆盖 | `CheckTaskVersion` 拦住版本冲突 | 同一条业务事实被建两次任务，它管不了 |
| 锁契约靠命名 | `…Locked` 方法不取锁，`Store.mu` 不可重入 | 混用会自锁死并阻塞整个后端，历史上真发生过 |
| 审批只有 admin | 普通 user 无法自批，也没有部门负责人这一层 | 系统里只剩一名管理员时，四眼策略只能靠外部流程补位 |

最后一条是权限模型粒度带来的直接后果：制度要求两个人，系统却只认一个角色。当角色只有一种时，四眼只能靠组织纪律去凑，而不是靠平台去保证。

### 10.4 一次真实回看

回到开头那两起事故。第一条建议后来有了去处：协作页的结论可以一键转任务，转出来的任务默认带责任人、来源与治理字段，客服不需要再记一遍。第二起覆盖事故之后，每次动作都先校验版本，冲突时返回明确的错误，两个主管会看到「这条任务已被改动，请刷新后重试」。

两处改动都不涉及任务本身怎么做，只涉及它怎样被交接、被并发修改。**任务中心的价值不在看板多漂亮，在它让一件被交出去的事始终有人认领、有版本、有记录。**

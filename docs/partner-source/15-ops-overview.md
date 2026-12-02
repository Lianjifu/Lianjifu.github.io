# 模块 02 · 运营总览

> 本章拆解平台首页「运营总览」：它如何用实体集合做实时聚合、派生告警为什么用稳定的任务 ID、KPI 与成本卡片如何做到同源且不掺演示数据。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 首页回答什么问题、与审计中心的分工 | 3 节 |
| 2 | 核心概念与数据模型 | live-aggregate、派生告警、前端分层 | 3 节 |
| 3 | 关键调用链 | 总览聚合、KPI 同源、告警确认 | 3 节 |
| 4 | 界面与操作路径 | 页面骨架、需关注面板、成本卡片降级 | 3 节 |
| 5 | 接口与落库 | 接口清单、持久化集合 | 2 节 |
| 6 | 关键机制详解 | 只读与锁、告警 id、成本口径 | 3 节 |
| 7 | 护栏与异常处理 | 确认权限、P0 说明、错误码 | 3 节 |
| 8 | 量化指标 | 首页指标口径与规模口径 | 2 节 |
| 9 | 与其它模块的关系 | 依赖矩阵与数据流 | 2 节 |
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

本章描述的是一个**只读为主、写入极窄**的页面：除了告警确认，整个首页不落任何数据。理解这一点，后面所有「为什么它不存东西」的设计就都顺了。

---

## 1. 模块定位与边界

### 1.1 这个页面回答什么问题

平台首页回答的是四个问题：

| 问题 | 由哪个面板回答 |
| --- | --- |
| 现在有多少数字伙伴在岗、有没有异常 | KPI 磁贴 + 在岗伙伴视图 |
| 有什么需要我立刻处理 | 需关注面板（派生告警） |
| 团队在干什么 | 团队动态 + 工作记录日历 + 逐日下钻表 |
| 这些协作花了多少钱、值不值 | 成本卡片 + ROI 面板 |

页面归属 M01，路由 `/home`，后端前缀 `/api/home/*` 与 `/api/operations/overview`。

### 1.2 与审计中心的分工

两个模块都涉及「看发生过什么」，边界必须划清楚：

| | M01 运营总览 | M15 审计中心 |
| --- | --- | --- |
| 面向对象 | 管理员与团队负责人 | 审计员与合规 |
| 视角 | 现状聚合与趋势 | 单条事件的只读追溯 |
| 数据 | 多个集合的实时投影 | `audit.events` 的逐条明细 |
| 动作 | 告警确认 | 脱敏导出 |
| 角色 | admin 为主，user 可看协作侧 | auditor 专属只读视图 |

**运营总览是仪表盘，审计中心是卷宗。**前者由实体集合实时算出，后者由审计事件流沉淀而成。

### 1.3 角色可见性

前端有专门的 `RoleReadonlyBanner` 组件承接只读提示。`auditor` 角色进首页看到的是治理视角，不参与处置；`user` 看到的是自己被授权范围内的协作侧信息；`admin` 是全量。

### 1.4 与企业既有报表的分工

企业一般已经有 BI 报表、监控看板和管理驾驶舱。运营总览和它们不是同一类东西，混用会导致两套数字对不上。

| | 运营总览 | 企业既有报表 |
| --- | --- | --- |
| 刷新 | 实时聚合 | 按周期跑批 |
| 口径 | 平台内部的岗位与任务口径 | 企业的财务与经营口径 |
| 用途 | 处置当下 | 复盘与汇报 |
| 数据源 | 平台实体集合 | 数据仓库 |
| 谁看 | 平台管理员、团队负责人 | 管理层 |

两边要对齐的不是数字，是**口径的边界**。平台里的「完成的任务数」与企业报表里的「已办结工单数」不会相等：任务可以不走工单，工单也可能由人直接处理。

企业集成时的推荐做法是**平台做处置，企业报表做复盘**：

| 数据流向 | 内容 | 理由 |
| --- | --- | --- |
| 平台 → 企业数据仓库 | 用量、成本、任务与协作的度量 | 让成本能对进财务口径 |
| 企业数据仓库 → 平台 | 不建议 | 平台不依赖数仓做实时判定 |

第一行是运营总览最常被企业用到的部分——不是为了在页面上看，而是为了把用量与成本送进企业自己的口径体系。第二行是反向：平台做实时判定时读的是自己的实体集合，**不从数仓取数**。这条边界保证判定延迟可控，代价是平台与数仓之间存在一份延迟的数据副本，口径要对得上。

### 1.5 不同规模下看的重点

运营总览的四个面板在企业不同阶段的价值不一样：

| 阶段 | 主要看 | 为什么 |
| --- | --- | --- |
| 试点 | 需关注、异常 | 确认流程跑得通、异常有人接 |
| 部门落地 | 在岗伙伴、工作记录 | 谁在干活、干得怎么样 |
| 多部门扩面 | 成本卡片、需关注 | 钱花在哪、哪些岗位在退化 |
| 集团级 | 成本卡片、团队动态 | 场景库健康度、扩面与退役节奏 |

第一行与第四行的差别值得留意。**试点期的问题基本都集中在「它能不能跑」，规模化之后的问题集中在「它跑得值不值、还该不该跑」。** 运营视角跟着换，否则会在扩面之后还用试点期的指标看数据——比如只看异常数，看不出一个岗位在长期空转。

---

## 2. 核心概念与数据模型

### 2.1 live-aggregate：不用演示数字充数

运营总览不是 PPT，也不是预聚合报表，而是**每次请求实时算出来的聚合**。返回体里带 `source="live-aggregate"`，明确标注数据来源是实时聚合而非演示数。

这条约束决定了整个模块的写法：

- 每次请求现读九个实体集合（清单见下一节的数据源表），而不是读一张预汇总的表；
- 数据缺失时显示 `—`，而不是补一个 0 或者一个好看的假数字；
- 没有缓存层带来的口径漂移——今天算出来的和昨天算出来的不一样，说明底层数据真的变了。

### 2.2 派生告警：一个不落库的行

告警行本身**不落库**。它是从任务实时推导出来的视图：

| 项 | 口径 |
| --- | --- |
| 告警 id | `task-alert-<taskId>`——由任务 id 派生，因此重启后仍然稳定 |
| 告警内容 | 来自任务状态（open / risk / `sla.risk`） |
| 落库的只有 | 确认动作：`acknowledged` / `acknowledgedAt` / `acknowledgedBy` / `acknowledgementNote` |
| 落库集合 | `home_alert_acks` → `platform.kv_documents` |

这个设计的收益是「告警」与「任务」不会变成两份需要对齐的状态：任务改了，告警自然跟着变；确认状态单独存，重启后仍能恢复。

### 2.3 前端分层：数据请求只有一处

前端在 `features/dashboard/` 下：

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 壳 | `HomePage.tsx` | 页面布局与面板装配 |
| 数据层 | `hooks/useHomeLiveData.ts` | **全部数据请求都在这里** |
| 交互层 | `hooks/useAcknowledgeAlert.ts` | 告警确认动作 |
| 展示层 | `components/` | `KpiTiles` · `PartnerSpotlight` · `FunctionalRail` · `AttentionPanel` · `WorkRecordCalendar` · `PerDayDrillTable` · `RoiPanel` · `RunDetailsSection` · `RoleReadonlyBanner` |

一条纪律贯穿其中：**子组件只吃 props，不各自发请求**。所有数据在 `useHomeLiveData` 汇总后下发，因此不存在「KPI 磁贴和总览各算各的」这种常见问题——KPI 磁贴本来就是总览聚合结果的一个投影。

---

## 3. 关键调用链

### 3.1 运营总览聚合

| 环节 | 位置 |
| --- | --- |
| 前端 | `useHomeLiveData.ts:47` → `GET /api/operations/overview` |
| 路由 | `server.go:1292-1305` → `s.opsH.OpsOverview` |
| Handler | `internal/operations/handlers.go:113` → `internal/operations/aggregate.go:21` `opsOverviewLive` |
| 校验 | 只读；`Store.RLock` 全程持锁 |
| 数据源 | `Employees` · `Tasks` · `ChannelDLQ` · `UsageMeters` · `ReleaseApprovals` · `Backups` · `RoutingPolicies` · `KnowledgeExtra["packages"]` · `WorkflowSkills` |
| 返回 | `source="live-aggregate"` |

后端这一层的结构是**薄转发 + 分文件聚合**：`handlers.go` 只做转发，具体算法分别落在 `aggregate.go`（总览）、`home_extra.go`（扩展面板）、`kpis.go`（KPI）、`team.go`（团队成员）。Handler 由 `server.go:347` 构造，工厂在 `server.go:1455` `buildOpsHandler`。

### 3.2 KPI 与扩展面板：同源

| 环节 | 位置 |
| --- | --- |
| 前端 | `useHomeLiveData.ts:46` → `GET /api/home/kpis` · `:45` → `GET /api/home/extra` |
| Handler | `internal/operations/kpis.go:16` `homeKPIsLive` · `internal/operations/home_extra.go:19` `homeExtraLive` |
| 数据源 | KPI **直接复用 `opsOverviewLive`**，只投影 6 个 KPI 字段 |
| 扩展面板 | `Tasks`（算 done / doing / review / todo + 12 小时桶）· `Employees`（算 healthScore）· `Sessions` / `Conversations`（算协作数）· `Store.Members[ws]`（`operations/team.go:12` `liveTeamMembersLocked`）· `UsageMeters` + `Billing`（`home_extra.go:258` `billingCostLocked`） |

KPI 与总览同源是硬约束，不是巧合。两个接口如果各写一套聚合逻辑，迟早会出现「磁贴说今天 12 个任务，总览列表里数出 13 个」这种问题，而这类不一致会直接摧毁整个页面的可信度。

### 3.3 告警确认：首页唯一的写路径

| 环节 | 位置 |
| --- | --- |
| 前端 | `useAcknowledgeAlert.ts:22` → `POST /api/home/alerts/{alertId}/acknowledge` |
| 路由 | `server.go` → `s.ackAlertPath`（`internal/server/handlers_contract.go:17`）→ `internal/operations/handlers.go:81` `AckAlert` |
| 校验 | 仅 admin，否则 `apperr.Forbidden(apperr.RoleForbidden)`；**P0 告警必须带 `note`**，否则 `apperr.BadReq(apperr.AckNoteRequired)` |
| 落库 | 写 `Store.HomeAlertAcks` → `PersistCollection("home_alert_acks", …)` → `platform.kv_documents`，并调 `h.AuditSink(...)` 落 `audit.events` |

确认动作既写自己的集合，也落一条审计事件。这是平台统一的证据纪律：**用户对系统状态做出的每一次改变，都必须在审计中心留痕**。

---

## 4. 界面与操作路径

### 4.1 页面骨架

```mermaid
flowchart TB
    Home["运营总览 /home"] --> K["KPI 磁贴\n在岗 · 任务 · 健康度"]
    Home --> SP["在岗伙伴视图\nPartnerSpotlight"]
    Home --> FR["功能轨道\nFunctionalRail"]
    Home --> AT["需关注面板\nAttentionPanel"]
    Home --> WR["工作记录日历\nWorkRecordCalendar"]
    Home --> DR["逐日下钻表\nPerDayDrillTable"]
    Home --> ROI["成本卡片与 ROI\nRoiPanel"]
    Home --> RD["运行明细\nRunDetailsSection"]
    Home --> RB["角色只读横幅\nRoleReadonlyBanner"]

    style Home fill:#f7efe6
    style K fill:#f7efe6
    style SP fill:#f7efe6
    style AT fill:#f7efe6
    style ROI fill:#f7efe6
```

每个面板的数据都来自 `useHomeLiveData`，因此它们共享同一份快照：面板之间不会互相矛盾。

### 4.2 需关注面板与告警确认

「需关注」里的每一行都是一条派生告警。操作路径是：看到告警 → 判断是否需要处置 → 点击确认 → 若为 P0 级别必须填写确认说明 → 确认动作写库并落审计 → 面板上该告警转为已确认状态。

P0 必须写说明（`note`）是一条设计得很有意思的约束：**越是严重的事，越不能无痕地翻过去**。普通的确认只是点一下，高优先级的确认必须留下理由——事后翻审计记录时，这行说明就是「当时为什么认为可以放过」的答案。

### 4.3 成本卡片的降级显示

成本卡片仅当计量来源为 `usage-meters` 时展示金额，否则显示 `—`。`billingCostLocked` 返回空来源时，上层不渲染金额。

这是一条「不知道就说不知道」的规则：计量口径不存在时，显示一个 `—` 比显示 `¥0` 诚实得多——后者会被读成「没花钱」，而真实情况是「没数据」。

---

## 5. 接口与落库

### 5.1 接口清单

| 方法与路径 | 用途 | 写权限 |
| --- | --- | --- |
| `GET /api/operations/overview` | 总览聚合 | 只读 |
| `GET /api/home/kpis` | KPI 磁贴（总览投影） | 只读 |
| `GET /api/home/extra` | 协作动态 / 健康度 / 成本 | 只读 |
| `GET /api/home/events` | 团队动态 | 只读 |
| `GET /api/home/alerts` | 需关注告警列表 | 只读 |
| `GET /api/home/team` | 团队成员 | 只读 |
| `POST /api/home/alerts/{alertId}/acknowledge` | 确认告警 | 仅 admin；P0 必带 `note` |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
| --- | --- | --- |
| `HomeAlertAcks` | `home_alert_acks` | `platform.kv_documents`（在 `DurableCollections` 白名单内） |

其余读取源均为只读：`Employees` · `Tasks` · `Members` · `ChannelDLQ` · `UsageMeters` · `ReleaseApprovals` · `Backups` · `RoutingPolicies` · `KnowledgeExtra` · `WorkflowSkills` · `Billing` · `Sessions` · `Conversations`。审计事件写入 `audit.events`。

---

## 6. 关键机制详解

### 6.1 全程只读与锁契约

`opsOverviewLive` 在整个执行过程持有 `Store.RLock`。这一点值得说明：聚合要同时读九个集合，若中途不加读锁，可能读到一个「伙伴已经下线但任务还是活跃」的撕裂快照。

读锁的代价是并发读会互相阻塞，但这个代价换来的是**一次请求内读到的是一致的状态**，对运营仪表盘来说这个交换是划算的。

### 6.2 派生告警的稳定 id

`task-alert-<taskId>` 这个 id 形式有两个好处：

- **重启后 id 仍稳定**——因为它只由任务 id 决定，不含时间戳或随机数。确认状态因此可以在重启后恢复：重新渲染出的告警行还是同一行，上次确认的标记还在。
- **不需要对账**——告警和任务是一对一的派生关系，不存在「任务消失了但告警还挂着」的孤儿状态。

### 6.3 成本口径

成本来自 `UsageMeters` + `Billing` 两条线：`UsageMeters` 提供用量，`Billing` 提供金额归属。`billingCostLocked` 是成本计算的唯一出口，它在来源缺失时返回空，而不是补零。

再往上一层，运营总览只在计量来源为 `usage-meters` 时渲染金额。这条链把「有没有计量能力」「计量了没有」「金额能不能归属」三个问题分开回答，避免混成一句「成本是 0」。

---

## 7. 护栏与异常处理

### 7.1 确认动作的权限与必填项

| 约束 | 触发 | 错误 |
| --- | --- | --- |
| 只有 admin 能确认 | 非 admin 调用确认接口 | `E_ROLE_FORBIDDEN`（403） |
| P0 告警必须写说明 | P0 确认请求缺 `note` | `E_ACK_NOTE_REQUIRED`（400） |
| 告警必须存在 | 确认一个不存在的 alertId | `E_HOME_ALERT_NOT_FOUND` |

### 7.2 角色只读横幅

`RoleReadonlyBanner` 把「你现在只能看，不能改」这件事写在页面上，而不是等用户点了按钮再弹一个 403。可读性和可操作性分离，是平台在导航层就做出的区分。

### 7.3 数据缺失时的表现

| 情况 | 表现 |
| --- | --- |
| 计量来源缺失 | 成本卡片显示 `—`，不显示金额 |
| 某集合无数据 | 该指标按空集口径计算，不补演示数 |
| RAG sidecar 不可达 | 与运营总览无关（属于 M02 的降级路径） |

---

## 8. 量化指标

### 8.1 首页指标口径

| 指标 | 口径 | 来源 |
| --- | --- | --- |
| KPI 磁贴 | 从总览聚合投影的 6 个字段 | `opsOverviewLive` |
| 任务态分布 | done / doing / review / todo | `Tasks` |
| 活跃时段 | 12 小时桶 | `Tasks` |
| 伙伴健康度 | `healthScore` | `Employees` 运行态投影 |
| 协作数 | 会话与对话计数 | `Sessions` / `Conversations` |
| 成本 | 用量与金额 | `UsageMeters` + `Billing` |
| 待关注 | 任务派生的告警 | `Tasks`（open / risk / `sla.risk`） |

### 8.2 规模口径

| 项 | 口径 |
| --- | --- |
| 首页接口数 | 6 个读 + 1 个写 |
| 总览读取的集合数 | 9 个 |
| KPI 投影字段数 | 6 个 |
| 落库集合数 | 1 个（`home_alert_acks`） |
| 前端展示组件数 | 9 个（均在 `components/` 下） |

---

## 9. 与其它模块的关系

### 9.1 依赖矩阵

| 方向 | 模块 | 关系 |
| --- | --- | --- |
| 依赖 | M05 数字伙伴 | 在岗伙伴与运行态投影 |
| 依赖 | M03 任务中心 | 待办、任务态与风险 |
| 依赖 | M15 审计中心 | 合规摘要 |
| 依赖 | M11 消息渠道 | `ChannelDLQ` 死信量 |
| 依赖 | M07 / M08 / M06 | `RoutingPolicies`、`KnowledgeExtra["packages"]`、`WorkflowSkills` 的发布态统计 |
| 被依赖 | 全站 | 首页是运营口径的公共出口 |

### 9.2 数据流

```mermaid
flowchart LR
    E["Employees"] --> A["opsOverviewLive"]
    T["Tasks"] --> A
    C["ChannelDLQ"] --> A
    U["UsageMeters"] --> A
    R["ReleaseApprovals"] --> A
    B["Backups"] --> A
    P["RoutingPolicies"] --> A
    K["KnowledgeExtra"] --> A
    W["WorkflowSkills"] --> A
    A --> Kpi["KPI 磁贴 · 6 字段"]
    A --> Pnl["需关注面板"]
    T --> Pnl
    Pnl -->|"POST acknowledge"| Ack["home_alert_acks"]
    Ack --> Aud["audit.events"]

    style A fill:#f7efe6
    style Kpi fill:#f7efe6
    style Pnl fill:#f7efe6
    style Ack fill:#f7efe6
```

图里最关键的一段是最后两跳：**派生的告警行 → 确认动作 → 落库与审计**。首页因此不是一个纯粹的只读页面，它在「处置」这件事上留了唯一但完整的入口。

---

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做历史快照：页面每次现算，不存「昨天看到的数字」 | 无 | 现象消失后无法复现，复盘只能靠审计事件拼时间线 |
| 不做告警规则引擎：告警只从任务状态派生，没有阈值配置与静默期 | 无 | 想调整「什么算需关注」只能改任务态的定义 |
| 不做通知：告警停留在页面上，不主动找人 | M11 消息渠道 | 没人打开首页就等于没人知道 |
| 不做成本核算：只展示计量与归属的结果 | `UsageMeters` + `Billing` | 分摊口径一变，首页数字跟着变，页面不解释变化原因 |
| 不做权限判定：admin 结论是从别处拿来的 | M13 访问控制 | 页面的可见范围永远等于上游授权的范围，无法单独放宽 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 全程持读锁 | `opsOverviewLive` 一次读九个集合 | 集合越大首页越慢，且读锁会阻塞写入路径 |
| 确认记录以告警 id 为键 | 任务不存在时这条记录不被任何视图读到 | 残留行没有清理路径，长期运行会积累 |
| 成本卡片依赖计量来源 | 来源不是 `usage-meters` 时恒显 `—` | 页面能表达「没有数据」，不能表达「怎么才会有数据」 |
| 单次请求内一致 | 面板共享一个快照 | 刷新之前各面板不会各自更新，秒级变化看不到 |

两个「不做」值得单独说：没有历史快照，意味着这个页面回答的是「现在」，不是「昨天」；没有通知，意味着它假设有人会主动回来看。**这两条合起来，决定了它只能被当成一个需要养成的页面，而不是一个会自己找上门的系统。**

### 10.3 阅读导航

下一章进入 **模块 03 · 专家协作**，拆开流式回合、ReAct 内部、SSE 事件协议与断线恢复。本章讲的「派生告警」在那一章有更复杂的版本——协作回合同样会派生待审事件。

相关阅读：

- [企智搭 · 数字伙伴产品设计手记](/categories/digital-partner/)
- [业务 12 · 运营与成本](/2026/12/04/partner-12-operations-and-cost/)——成本口径与 ROI 视角
- [模块 01 · 总体架构](/2026/12/05/partner-14-overall-architecture/)——全局分层与统一入口

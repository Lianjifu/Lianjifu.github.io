# 模块 16 · 审计中心

> 审计中心把判定、写入与失败写成证据，并让审计员在不参与决策的前提下复原一条完整的链。

---

一次误删事故的复盘会上，运维能拿出很多日志：某时某分有人调了删除接口，某时某分策略闸放行，某时某分数据落库。但没人能把它们拼成一句话：是谁在什么时候、基于什么、批准了这次删除。日志按时间排开，事件之间没有关联，复盘只能靠当事人回忆。

日志不等于证据。证据要能回答「谁、基于什么、谁批的、做了什么」四个问题，并且四者能在同一条链上对上。审计中心做的事就是把这些事件收成可复原的链：一个统一的写入入口、一份权威的持久化表、一个只读的查询面，以及一条把导出行为本身也记下来的规则。

## 1. 问题：日志为什么不等于证据

### 1.1 审计是平台的只读面

审计中心是治理三件套的最后一环，提供两件事：授权范围内的只读追溯，与脱敏证据包导出。

它与执行面之间有一条硬边界。

| | 执行面 | 审计面 |
|---|---|---|
| 权限 | `access.write`、`release.approve`、各模块写权限 | `audit.read`、`audit.export` |
| 行为 | 改变状态 | 只读 |
| 角色 | admin、user | auditor（也可 admin） |
| 数据源 | 业务集合 | 审计集合与事件流 |

审计员能看到全部发生了什么，不能对发生过的任何事做出改变。这条分离让事后追责在技术上成立：审计员不可能是那个改过数据的人。

### 1.2 谁能读，谁不能

审计中心只有两个接口，权限也只剩两种。

| 角色 | `audit.read` | `audit.export` | 能做的事 |
| --- | --- | --- | --- |
| admin | 有 | 有 | 查询全部事件、登记导出 |
| auditor | 有 | 有 | 同上，且走独立路由 |
| user | 无 | 无 | 看不到审计面 |

user 在权限矩阵里没有任何 `audit.*` 权限。这不是疏漏：审计面回答的是谁在什么时候做了什么，把普通使用者放进来，等于让被审计者查看审计。入口按角色分开设计，不按页面合并。

### 1.3 缺了哪一环，证据就散了

四种缺失会让审计退化成日志。事件没有统一入口，各模块各写各的格式；事件没有关联标识，同一次请求产生的几条记录对不上；判定结果没写进来，只能看到「做了什么」，看不到「为什么被允许」；导出不可用，合规问询时拿不出完整的一份。

审计中心的设计基本就是围着这四件事展开的。

## 2. 数据模型

### 2.1 一条审计记录的字段

`Store.AppendAudit(workspaceID, actor, action, target, result, reason)` 生成一条记录，内存里生成的结构是：

| 字段 | 含义 |
|---|---|
| `id` | 事件标识 |
| `workspaceId` | 所属工作区 |
| `time` | 发生时间 |
| `actor` | 行动者 |
| `action` | 做了什么（`policy:` 前缀表示策略判定） |
| `target` | 对什么对象 |
| `result` | 结果（allow、deny、failed 等） |
| `reason` | 为什么 |
| `correlationId` | 关联标识，把同一次请求的多个事件串起来 |

`correlationId` 是这套设计里最实用的一列。一次用户动作往往产生多条事件：策略判定一次、写审计一次、零信任判定一次，有了关联标识才能把它们还原成「这是一件事」，而不是「这是几十件事」。

### 2.2 四条留存路径

| 路径 | 存什么 | 落地 | 性质 |
|---|---|---|---|
| `audit.events` | 全平台审计事件 | PG 专用表 | 持久化、权威 |
| `memory_audits` | 记忆治理流水 | `platform.kv_documents` | 旁路、持久化 |
| `channel_audit` | 渠道投递流水 | `platform.kv_documents` | 旁路、整表替换 |
| `ZTEvents` | 零信任判定事件 | 内存态 | 旁路、重启不保留 |

### 2.3 `audit.events` 的表结构

这是全平台审计的权威落地表，由迁移 `0001_init.sql:52` 建立。

| 列 | 说明 |
|---|---|
| `id` | 事件标识 |
| `workspace_id` | 工作区 |
| `actor_id` | 行动者 |
| `action` | 动作 |
| `resource_type` | 资源类型 |
| `resource_id` | 资源标识 |
| `correlation_id` | 关联标识 |
| `payload` | 负载 |
| `created_at` | 创建时间 |

它与 KV 通用表不同：不是 `(collection, workspace_id, id)` 的 JSONB 行，而是有明确列的专用表，因此可以直接按 `workspace_id` 与 `created_at` 建索引查询。

## 3. 调用链

### 3.1 审计写回只有一个入口

```text
业务代码 Store.AppendAudit(workspaceID, actor, action, target, result, reason)
  ├─ 内存：生成事件 → 前插 Store.Audits（store.go:318）
  └─ 触发 auditHook（server.go:1570 appendAuditSink）
       └─ infra.AuditSink.Append（internal/infra/auditpg.go:19）→ audit.events
```

前插而不是追加，意味着 `Store.Audits` 的头部永远是最新事件。审计中心查询内存源时不需要排序。

写审计的调用点遍布平台：策略判定（`policy:` 前缀）、租户配置变更、备份申请与审批、知识包发布、技能创建与上架、记忆写入、渠道部署与投递。平台没有「某个模块可以不留痕」的选项，入口是全局的 `Store` 方法：模块调它就留痕，不调就没有。真正的风险是某个模块忘了调。

### 3.2 事件查询三路合并

```text
GET /api/audit-center → auditCenter（handlers_a.go:770）
  → auth.Has(id, "audit.read")，否则 AuditReadForbidden
  → 三路取数，各取最近 200 条
      ① s.Search.SearchRecent(ctx, id.WorkspaceIDs, 200)   OpenSearch，可选
      ② s.AuditSink.ListRecent(ctx, id.WorkspaceIDs, 200)   PG audit.events
      ③ s.Store.Audits                                     内存，按 workspace 过滤
  → 按 id 去重
  → 再把 Store.ZTEvents 映射成行：
      decision = deny → result = failed
      action = "零信任：<decision>"
```

三路的角色各不相同：OpenSearch 是检索加速，PG 是权威留存，内存是最新态。取数后按 `id` 去重，是因为同一事件可能同时出现在 PG 与内存里。

### 3.3 证据包导出

```text
POST /api/audit-center/export → auditExport（handlers_a.go:835）
  → auth.Has(id, "audit.export")，否则 AuditExportForbidden
  → 统计当前 workspace 的 Store.Audits 条数
  → AppendAudit("登记导出脱敏审计证据")   导出行为本身记审计
  → 返回 { filename, recordCount, masked: true, registered: true, downloadAvailable: false }
```

返回值里有三个布尔量，每一个都是承诺：`masked` 表示证据包内容是脱敏的，`registered` 表示这次导出已被登记，`downloadAvailable: false` 表示当前不产出文件。

## 4. 界面与操作路径

### 4.1 审计页

界面是 `frontend/web/src/pages/AuditCenter.tsx`，路由 `/audit-center`。`App.tsx` 对 admin 重定向到 `/settings?tab=auditCenter`，auditor 直达。

事件列表以 15 秒轮询（`refetchInterval: 15_000`）刷新，导出是页面上的一个动作按钮。

### 4.2 同一个页面，两种入口

| 角色 | 入口 |
|---|---|
| auditor | 侧栏直达 `/audit-center` 与 `/zero-trust`，不进设置写面 |
| admin | 重定向到 `/settings?tab=auditCenter` 与 `/settings?tab=zeroTrust` |

auditor 走独立路由不进设置，是因为设置写面只有 admin 能进，把审计员放进去会造成「看得见但改不了」的困惑；把它们分开，角色边界在导航上就是可见的。

## 5. 接口与落库

### 5.1 接口清单

| 接口 | 权限 | 作用 |
|---|---|---|
| `GET /api/audit-center` | `audit.read` | 查最近事件（三路合并去重） |
| `POST /api/audit-center/export` | `audit.export` | 登记脱敏证据包导出 |

只有两个接口。审计中心是一个纯读加一个登记的模块，功能面窄得刻意。

### 5.2 落库总表

| 目标 | 表 | 说明 |
|---|---|---|
| 审计事件 | `audit.events` | 列：`id`、`workspace_id`、`actor_id`、`action`、`resource_type`、`resource_id`、`correlation_id`、`payload`、`created_at` |
| 记忆审计 | `platform.kv_documents` | collection `memory_audits` |
| 渠道审计 | `platform.kv_documents` | collection `channel_audit`（整表替换） |
| 零信任事件 | 内存态 | `Store.ZTEvents`，非 DurableCollections |
| 检索索引 | OpenSearch（可选） | `QZDA_OPENSEARCH_URL` 未配置时该路数据源缺席 |

## 6. 关键机制

### 6.1 三路合并为什么这样分

```mermaid
flowchart TB
    Q[GET /api/audit-center] --> S1["OpenSearch\n检索加速，可缺席"]
    Q --> S2["PG audit.events\n权威留存"]
    Q --> S3["内存 Store.Audits\n最新态"]
    S1 --> M[按 id 去重]
    S2 --> M
    S3 --> M
    M --> Z["ZTEvents 映射成行\ndeny 转 failed"]
    Z --> OUT[审计列表]

    style S2 fill:#f7efe6
    style Z fill:#f7efe6
```

三路的设计是为了同时满足快、全、新。只查 PG 能拿到完整历史，但多一次数据库往返；只查内存最快，但重启就空、且没有历史；OpenSearch 提供跨工作区的全文检索，是可选增强。

三路任缺其一，页面都仍然可用。OpenSearch 未配置时少一路来源，接口照常返回。降级是静默的，因此排查「为什么少了一些事件」时，要先确认 OpenSearch 是否配置。

### 6.2 旁路审计

有三条审计不走 `audit.events`，而是各写各的集合。

| 旁路 | 写入点 | 工程上的原因 |
|---|---|---|
| 记忆审计 | `internal/memory/helpers.go:133` | 记忆域高频写入，独立集合避免与全局事件混写 |
| 渠道审计 | `internal/server/handlers_channels.go:32` | 渠道投递量大，且该集合是整表替换 |
| 策略判定 | `internal/server/policy_write.go:42` | 每次判定都写，量最大，且需要独立的 `policy:` 前缀便于检索 |

策略判定的写入点值得注意：`evaluateWriteLocked` 里无论 allow 还是 deny 都写审计。一次被拒绝的请求与一次成功的请求，在审计里是同等分量的事件，「谁被拒绝了什么」恰恰是审计最想回答的问题之一。

审计中心在聚合时会把这些旁路读进来，包括把 `ZTEvents` 映射成行。

### 6.3 导出登记是一条自我指涉的审计

证据包导出有两处设计值得单独讲。

导出行为本身记审计。`auditExport` 在返回前调 `AppendAudit("登记导出脱敏审计证据")`：导出证据这个动作本身也留下了证据，谁在什么时候导出了什么，是可查的。

返回值把「没做成」说清楚。`registered: true` 与 `downloadAvailable: false` 并存，含义是这次导出已被登记并计入统计，但文件尚未产出。它没有返回 404 或一个空字段，而是给出了一个明确的「已登记但不可下载」状态。

这个做法把未完成的能力处理成明确状态，而不是沉默的失败。代价是使用者需要理解 `registered` 与 `downloadAvailable` 的区别；收益是不会有人以为导出成功了，然后在别处找不到文件。

### 6.4 留存期由谁定

平台的审计事件窗口是 200 条，这是界面视图的窗口，不是留存策略。企业面对的合规问询通常是「去年三月那次操作给我看看」，这靠界面查不到，要靠留存与导出。

| 要定的 | 归谁 | 说明 |
| --- | --- | --- |
| 留存期 | 企业 | 平台不自动删除，但也不替企业设默认期限 |
| 存储位置 | 企业 | PG 表或 OpenSearch 索引，取决于部署形态 |
| 导出责任 | 企业 | 导出动作留审计，但留存副本是企业的义务 |
| 脱敏规则 | 双方 | 平台提供脱敏导出，口径由企业定 |

平台不提供自动清理是有意的：清理策略属于数据治理范畴，平台的角色是保证该留的能留得住、该导的能导得出来。企业按自己的合规要求定留存期，再通过运维手段定期处理。

存储位置有一个实施上的坑：审计事件分散在 PG 与 OpenSearch 两处时，留存策略要覆盖两处。只处理 PG 而忘了索引里的副本，等于做了一半的清理，合规问询时两份数据对不上。

脱敏这一行也值得说清。平台在导出时按 `dataMaskingEnabled` 等机制处理敏感字段，但哪些字段算敏感由企业的数据分级决定。企业不定分级，平台只能按通用规则脱敏，既可能漏掉企业特有的敏感字段，也可能把不敏感字段一起遮掉，导致导出的证据不可用。

### 6.5 审计在企业里的三个用法

| 用法 | 谁在用 | 准备什么 |
| --- | --- | --- |
| 事故追溯 | 运营与安全 | `correlationId` 能串起一次请求的多条事件 |
| 合规问询 | 法务与合规 | 留存期足够、导出可用、脱敏规则确定 |
| 内部稽核 | 审计员 | 事件可读、导出登记可查 |

第三种最容易被忽略。审计员在需要第二签名时是一个有效的制衡位，这让审计员不只是事后看，还能参与事前把关。企业不把这条用起来，就浪费了平台提供的制衡结构。

三种用法的前提都是同一件事：事件与动作之间能对得上。会话、任务、流程、决策四类证据通过关联标识串起来，靠的是每条记录都带 `correlationId`。缺了这一环，审计就退化成一堆按时间排开的流水。

## 7. 护栏与异常

### 7.1 只读不等于不可签

审计员在权限矩阵里只有 `audit.read` 与 `audit.export`，不参与决策与执行。

但有一条例外必须知道：审计员签署位仍可按策略参与高风险会签（见访问控制模块的 `maybeHoldForCountersign`）。只读角色在需要第二签名时是有效的制衡位。

这不矛盾：审计员不决定这件事要不要做，但在「风险很高、必须有第二个人确认」的场景里，他是一个不参与利益、且以追溯为职责的人。

### 7.2 错误码

| 错误码 | 触发条件 |
|---|---|
| `apperr.AuditReadForbidden` | 没有 `audit.read` |
| `apperr.AuditExportForbidden` | 没有 `audit.export` |

## 8. 量化指标

### 8.1 留存口径

| 指标 | 口径 | 用途 |
|---|---|---|
| 事件窗口 | 三路各取最近 200 条 | 界面上的近期事件视图 |
| 导出计数 | `recordCount`，当前 workspace 的 `Store.Audits` 条数 | 证据包规模 |
| 策略判定事件 | `action` 以 `policy:` 开头 | 判定总量与倾向 |
| 关联标识 | `correlationId` | 把一次请求的多个事件串起来 |

每路 200 条这个窗口是刻意的小：审计中心首页是近期态势，不是全量检索。需要跨时间、跨工作区地查，走 OpenSearch 或直接查 `audit.events`。

### 8.2 三路覆盖对照

| 事件类型 | OpenSearch | PG | 内存 |
|---|---|---|---|
| 通用审计事件 | 有 | 有 | 有 |
| 策略判定 | 有 | 有 | 有 |
| 记忆审计 | 视配置 | 有 | 有 |
| 渠道审计 | 视配置 | 有 | 有 |
| 零信任事件 | 无 | 视是否写审计 | 有 |

这张表说明了为什么四路数据源里 PG 是唯一不可缺的：其余三路都可以缺席，PG 缺席则整个审计功能失效。

## 9. 与其他模块的关系

### 9.1 谁在写审计

审计的写入方几乎覆盖了所有有状态变化的模块。

```mermaid
flowchart LR
    AC["访问控制 M13\n授权与审批"] --> AU[审计中心 M15]
    ZT["持续验证 M14\n零信任判定"] --> AU
    KM["知识中心 M08\n包与文档"] --> AU
    SK["技能中心 M09\n技能与执行"] --> AU
    MM["记忆中心 M10\n记忆写入"] --> AU
    CH["消息渠道 M11\n投递与死信"] --> AU
    ST["平台设置 M12\n配置与备份"] --> AU
    PS["策略引擎\npolicy 前缀"] --> AU

    style AU fill:#f7efe6
```

策略判定本身也是审计的写入方。策略引擎在判定时调 `AppendAudit("policy:"+action, resource, result, reason)`，这让「谁被拒绝了什么」有了第一手记录。

### 9.2 审计如何被消费

| 消费方 | 怎么用 |
|---|---|
| 审计员 | 审计页只读查询；导出登记 |
| 治理视图 | 访问控制的治理面板与零信任概览各读自己的域 |
| 策略判定 | `policy:` 前缀事件作为判定历史 |

审计中心本身不向其他模块提供实时告警。它的定位是「需要时能查」，不是「出事了立刻喊」。

## 10. 落地反思

### 10.1 这套设计成立的前提

审计中心的能力边界由写入方决定：写入方留了什么，它就能查到什么。前提是所有有状态变化的模块都真的调了 `AppendAudit`，并且带上了 `correlationId`。漏调一个模块，那一类动作在审计里就是空白，而且不会报错。

第二个前提是企业自己定留存期与脱敏口径。平台不自动删除、也不替企业判断哪些字段敏感，这两件事不做，审计在合规问询时仍然拿不出可用的一份。

### 10.2 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不采集审计 | 各模块调 `AppendAudit` | 模块漏调就没有记录，补齐只能改调用方 |
| 不做策略判定 | 判定方 | 审计里的 allow 与 deny 是转述，判定口径变了，历史记录不变 |
| 不做实时告警 | 无 | 要靠人回来看，而不是系统找人 |
| 不产出文件 | 无 | 导出只登记意图，要带走证据得在平台外另存 |

### 10.3 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 三路各取 200 条 | 查询窗口固定 | 事件密集时这 200 条可能只覆盖几分钟，界面看不出被截断 |
| OpenSearch 可选 | 未配置时少一路来源 | 降级静默，事件缺失不会报错 |
| 零信任事件不持久 | `ZTEvents` 重启清空 | 只有已写回 `audit.events` 的那部分还能查到 |
| 旁路集合各自成型 | 记忆、渠道、零信任三套字段 | 聚合映射写在审计中心内部，新增旁路要改聚合代码 |

### 10.4 一次真实回看

回到那次误删。复盘最后能说清的只有「什么时间有人调了接口」，说不清「谁批的」，原因是删除动作的审批记录与会话记录没有落在同一个关联标识下。补上这一环不需要新功能，需要的是让发起、审批、执行三处都带上同一个 `correlationId`。

审计中心不是一个会主动发现问题的系统，是一个被问到时答得清楚的系统。这句话有两层含义：它不会替你发现异常，但只要你把证据留对了，它能把一次事故拆成一条完整的链。

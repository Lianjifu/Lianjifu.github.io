# 模块 13 · 平台设置

> 平台设置把组织档案、套餐用量、数据保留与开发集成收进一个壳；真正的难点不在收纳，在壳本身不能拥有任何治理能力。

---

不少内部平台都有过这样一个「设置」页：一开始只是改组织名、看套餐用量，后来为了省事，把改密码、配策略、查审计的入口也放了进去。半年后，这个页面变成了最大的后台。有人在这里给自己开了权限，有人绕过发布审批改了通知渠道，出问题时日志里只有一条「设置页更新」，看不出是哪个面板做的。

问题不在设置页，在它的定位。设置页天然是「什么都想放一点」的地方，而它一旦直接持有身份、策略与审计的能力，前面所有模块的门禁都会被同一个入口绕开。设置壳的难点在收东西的边界：哪些面板可以嵌进来，哪些能力只能以注入方式借用。

## 1. 问题：设置页最容易坏在哪

### 1.1 一个壳，八个 Tab

平台设置本身不生产业务能力，它是一层租户级的组织壳：把「这个组织是谁、用什么身份、留多少数据、用什么集成」这些横切配置聚在一处，同时把三件治理能力以嵌入式面板的方式收进来。

| Tab key | 中文 | 能力 |
|---|---|---|
| `tenant` | 组织信息 | 租户档案、席位与伙伴配额条、通知订阅开关 |
| `security` | 身份认证 | SSO / MFA / 会话说明卡与身份摘要条 |
| `backup` | 数据保留 | 备份列表、立即备份、恢复语义 |
| `apikeys` | 开发集成 | API Key、Webhook |
| `billing` | 套餐用量 | 方案、月费、Token 与席位、伙伴配额进度 |
| `access` | 访问控制 | 嵌入访问控制模块 |
| `zeroTrust` | 持续验证 | 嵌入持续验证模块 |
| `auditCenter` | 审计中心 | 嵌入审计中心模块 |

前五个是设置自己的面板，后三个是别人的面板被嵌了进来。这个安排让管理员在一个页面里完成「改配置加看治理」，而审计员走独立路由。

### 1.2 为什么不 import server

`internal/settings` 不 import `internal/server`。跨包能力全部经 `settings.Deps` 注入（`service.go:39`）：

| 注入项 | 用途 |
|---|---|
| `WorkspaceID` | 取当前工作区 |
| `IdentityFrom` | 取身份 |
| `DecodeMap` | 解析请求体 |
| `AppendAudit` | 写审计 |
| `PersistCollection` | 持久化集合 |
| `ActorIsAdmin` | 判断是否管理员 |
| `EvaluateWrite` | 走写路径策略闸 |

这是一条硬性架构纪律，也是这个模块最容易被做错的一条：设置模块能做的事，必须是别人授权它能做的事。它不能自己去查身份、不能自己去写审计、不能自己绕过策略闸，这些能力全部以函数字段的形式从外面递进来。

角色上也有分工：只有 admin 进入设置写面（`App.tsx` 路由守卫 `roles={['admin']}`）；auditor 使用独立的持续验证与审计路由，不进入设置配置。

## 2. 数据模型

### 2.1 配置项与持久化状态

| 配置域 | 存什么 | 是否持久化 |
|---|---|---|
| 租户档案 | 名称、区域、状态 | 内存态 |
| 套餐与用量 | 方案、月费、Token 与席位、伙伴配额 | 内存态 |
| API Key | 开发集成用的密钥清单 | 内存态 |
| Webhook 配置 | 出站 Webhook 的目标与开关 | 内存态 |
| 通知渠道 | 订阅开关与名称 | 内存态 |
| 备份 | 备份记录、审批与演练状态 | 持久化（`backups`） |

持久化边界是这一层最实际的一个事实：除备份外，设置项在重启后不保留。这既省掉了配置一致性的复杂度，也意味着「恢复一份设置」这件事并不存在，除了数据本身。

### 2.2 备份是一条状态链

备份不是一个布尔值，它是一条带审批与演练的状态链：

```text
（申请）→ pending_approval ──approve──► approved ──restore-drill──► 演练完成
                │
                └──reject──► rejected
```

每个转移都有独立的守卫：申请要 admin，审批要走双签（申请人不能自批），演练要求备份已经处于 `approved`。

### 2.3 三个嵌入式治理面板

访问控制、持续验证、审计中心在后端各有独立的路由族与独立的权限口径。它们被嵌进设置页的方式是前端路由与面板复用，不是后端接口混编：

| 面板 | 前端入口 | 后端前缀 | 所需权限 |
|---|---|---|---|
| 访问控制 | `/settings?tab=access`（`/governance` 重定向至此） | `/api/access/*`、`/api/release-approvals/*` | `access.read`、`access.write` |
| 持续验证 | `/settings?tab=zeroTrust`（`/zero-trust` 重定向至此） | `/api/zero-trust/*` | admin |
| 审计中心 | `/settings?tab=auditCenter`（`/audit-center` 重定向至此） | `/api/audit-center*` | `audit.read`、`audit.export` |

## 3. 调用链

### 3.1 租户档案

```text
GET   /api/tenant/profile  → GetTenantProfile   → handlers_tenant.go:15
PATCH /api/tenant/profile  → PatchTenantProfile → handlers_tenant.go:32 patchTenantProfile
```

写侧的校验只有一条：仅 admin，加上字段白名单，只接受 `name`、`region`、`status` 三个字段。`updatedAt` 与 `updatedBy` 由服务端补，不由客户端传。

落库写 `Store.TenantProfile`，随后 `appendAudit`（`settings/helpers.go:44`）。

### 3.2 套餐与用量

```text
GET /api/billing        → GetBilling      → handlers_billing.go:14
GET /api/billing/quota  → GetBillingQuota → handlers_billing.go:28
```

读权限是 `auth.Has(id, "billing.read")`。quota 的计算口径是 tokens 与 usd 两个 `ratio`，把用量折算成配额占比，界面上才能画出进度条。

### 3.3 备份与恢复演练

备份动作是设置模块里唯一带完整治理链的写路径：

```text
GET  /api/backups           → listBackups    仅 admin 或持 audit.read
POST /api/backups           → requestBackup  仅 admin，落 status = pending_approval
POST /api/backups/{id}/{approve|reject|restore-drill} → backupAction
      → evaluateWrite(r, "backup", action, policy.Input{ApproverID: id.ID})
      → 申请人自批被拒（SODSelfApproval）
      → restore-drill 要求备份状态已为 approved
```

落库走 `persistCollection("backups", …)` 落到 `platform.kv_documents`，同时 `appendAudit`。

### 3.4 集成配置

```text
GET   /api/notification-channels      → ListNotificationChannels
PATCH /api/notification-channels/{id} → PatchNotificationChannel（仅 admin，只允许改 enabled 与 name）
GET   /api/api-keys                   → ListAPIKeys
GET   /api/webhooks-config            → ListWebhooksConfig
```

通知渠道的写权限最窄：只有 admin，且只能改 `enabled` 与 `name` 两个字段。渠道的目标地址、密钥这类东西不在这里改。

## 4. 界面与操作路径

### 4.1 路由壳与 URL 持久化

`SettingsPage.tsx` 是一个纯路由壳，做两件事：Tab 切换与 URL 持久化。当前 Tab 写在 `?tab=<key>` 里，因此一个 Tab 可以被直接链接与分享，刷新页面不会丢失当前位置。

三个治理面板的独立路由（`/governance`、`/zero-trust`、`/audit-center`）在 `App.tsx` 里对 admin 重定向到对应的 `?tab=`，对 auditor 则直达独立路由。

### 4.2 五个面板与三个治理面板

五个 Tab 面板分别是 `SettingsTab.Tenant`、`SettingsTab.Security`、`SettingsTab.Backup` 等；三个嵌入式治理面板分别是访问控制、持续验证与审计中心的页面组件。

这个结构的好处是治理能力只有一份实现：访问控制在 `/governance` 与 `/settings?tab=access` 是同一套组件、同一份后端。嵌进设置页只是换了个外壳，不是复制了一份逻辑。

## 5. 接口与落库

### 5.1 接口清单

| 组 | 接口 | 读权限与写权限 |
|---|---|---|
| 租户 | `GET/PATCH /api/tenant/profile` | 读：admin；写：admin |
| 套餐 | `GET /api/billing`、`GET /api/billing/quota` | `billing.read` |
| 备份 | `GET /api/backups`、`POST /api/backups`、`POST /api/backups/{id}/{action}` | 读：admin 或 `audit.read`；申请：admin；审批：走双签闸 |
| 通知 | `GET /api/notification-channels`、`PATCH /api/notification-channels/{id}` | 写：admin，且字段限 `enabled`、`name` |
| 集成 | `GET /api/api-keys`、`GET /api/webhooks-config` | 只读 |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
|---|---|---|
| `Backups` | `backups` | `platform.kv_documents` |
| `TenantProfile`、`Billing`、`APIKeys`、`WebhooksConfig`、`NotificationChannels` | 无 | 内存态（不持久化） |

备份集合是 `DurableCollections` 白名单里的持久化集合，走默认的增量 upsert；其余五项只活在内存，重启后回到出厂状态。

## 6. 关键机制

### 6.1 字段白名单

设置模块的写操作普遍采用「只允许改这几个字段」，而不是「禁止改那几个字段」。

| 场景 | 白名单 |
|---|---|
| 租户档案 | `name`、`region`、`status` |
| 通知渠道 | `enabled`、`name` |
| 记忆策略 | 跳过 `workspaceId`、`usedCapacity` |

白名单比黑名单稳，因为它对新增字段同样安全：以后往结构里加一个字段，只要不进白名单就自动不可写。黑名单则相反，新加的字段会默认可写，直到有人想起来补一条禁止。

### 6.2 备份双签为什么最严

备份动作走完整的写路径策略闸，并且显式把当前用户填进 `ApproverID`：

```text
evaluateWrite(r, "backup", action, policy.Input{ApproverID: id.ID})
```

由此产生两个结果。申请人自批被拒（`apperr.SODSelfApproval`），发备份申请的人和批备份的人必须是两个人。`restore-drill` 有前置态要求，只有 `approved` 的备份才能演练恢复，否则返回「仅已批准备份可演练恢复」。

第二条经常被忽略，但它是恢复演练的语义正确性保证：对一份还没批过的备份做恢复演练，演练通过也不代表这份备份可用。

### 6.3 Deps 注入是设置模块的权限天花板

`settings.Deps` 的七个函数字段，实际上定义了设置模块权限的上限。它能做什么，取决于宿主注入了什么。

| 若宿主未注入 | 设置模块的后果 |
|---|---|
| `ActorIsAdmin` | 无法判断 admin，写操作失去角色门 |
| `EvaluateWrite` | 写路径不再经过策略闸，双签与 SoD 全部失效 |
| `AppendAudit` | 配置变更不留痕 |
| `PersistCollection` | 备份记录无法落库 |

这是一种把风险前置的架构选择：能力不放在模块内部，由组装层决定给不给。模块保持可测试，注入假实现即可跑单测；权限边界由组装处一次性审清。

### 6.4 设置模块是企业的运维入口

站在企业运维的角度，这个模块承担四件具体的事。

| 事项 | 用到的能力 | 企业要准备的 |
| --- | --- | --- |
| 租户档案 | 名称、地域、状态 | 地域怎么定、状态谁改 |
| 配额与用量 | Token、席位、伙伴配额 | 各配多少、超了怎么办 |
| 备份与恢复演练 | 申请、双签、演练 | 谁申请、谁批、演练在哪做 |
| 集成配置 | API Key、Webhook、通知渠道 | Key 怎么发、怎么轮换 |

四件事里，备份与恢复演练是唯一一件企业必须亲自做一遍的。配置能建起来不代表恢复能成功，演练要在一个隔离环境里真跑一次，跑不出来就说明备份本身有问题，而不是演练有问题。

演练之前企业要确认三件事。

| 要确认的 | 怎么确认 |
| --- | --- |
| 演练对象不是生产环境 | 在隔离环境里做，别在生产上试 |
| 恢复后数据是完整的 | 抽查若干条会话、任务、审计事件 |
| 演练结论进了审计 | 查 `restore-drill` 的审计记录 |

第三条容易被当成形式。实际上它是唯一能证明「我们演练过」的证据，演练没有记录，就无法在合规问询时证明恢复能力。

## 7. 护栏与异常

### 7.1 角色门

设置写面只有 admin 能进，前端路由守卫与后端逐接口各判一次。auditor 不进入设置配置，走独立的持续验证与审计路由。通知渠道写只有 admin，且字段受限。

前端路由守卫只是体验优化，不是安全边界，后端的每一处写操作都会再判一次角色与权限。

### 7.2 错误码

| 错误码 | 触发条件 |
|---|---|
| `apperr.AdminRequired` | 非 admin 执行 admin-only 操作（申请备份、通知渠道写、创建零信任策略类操作） |
| `apperr.RoleForbidden` | 策略闸判定拒绝 |
| `apperr.SODSelfApproval` | 备份申请人自批 |
| `apperr.BadRequest` | 恢复演练的备份不是 `approved` 态 |

## 8. 量化指标

### 8.1 配额口径

| 指标 | 口径 |
|---|---|
| Token 配额 | `ratio`，用量对配额的占比 |
| 费用配额 | `ratio`，usd 对配额的占比 |
| 席位与伙伴配额 | 租户 Tab 上的配额条 |
| 方案与月费 | `GET /api/billing` 返回 |

配额以 `ratio` 而非绝对值呈现，是为了把不同方案、不同规模统一到同一个进度条模型里。

### 8.2 备份状态口径

| 口径 | 取值 |
|---|---|
| 初始态 | `pending_approval` |
| 批准态 | `approved` |
| 驳回态 | `rejected` |
| 演练前置条件 | 备份必须处于 `approved` |
| 备份动作数 | 3 个：`approve`、`reject`、`restore-drill` |

备份是设置模块里唯一有完整状态机的对象，因此也是唯一「有进度」的对象。

## 9. 与其他模块的关系

### 9.1 与治理三件套

```mermaid
flowchart LR
    S[平台设置 M12\n组织壳与运营设置] --> A[访问控制 M13\n授权与发布审批]
    S --> Z[持续验证 M14\n零信任策略与临时授权]
    S --> U[审计中心 M15\n只读追溯与导出]
    A --> W[工作区 M04\n套餐配额]
    G[治理三件套] -.->|各自独立路由| AU[审计员直达]

    style S fill:#f7efe6
    style G fill:#f7efe6
```

这三件套在产品上是「可托付」的落点，在代码上是三个独立模块。设置页只是把它们摆在一起，没有把它们的逻辑揉进设置。

### 9.2 与工作区

工作区（`/workspaces`）负责业务域隔离、环境与配额；设置里的套餐用量是租户级的账，两者不是同一个维度。租户看的是这个组织买了多少、用得怎样，工作区看的是这个业务域里有谁、隔离在哪、配额分了多少。

## 10. 落地反思

### 10.1 这套设计成立的前提

设置壳成立的前提是组装层真的把能力注入进去，而不是让设置模块自己长出一套。`Deps` 少注入一个 `EvaluateWrite`，备份审批就会退化成一次普通的数据库写入，界面上看不出区别，审计里也查不出异常。

第二个前提是治理面板只有一份实现。如果访问控制在设置页里复制了一份，两份的权限口径迟早会分叉，最后没人说得清哪一份才是生效的。

### 10.2 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不生产业务能力 | 各治理模块 | 设置页里嵌的是别人的面板，功能改动要回原模块做 |
| 不实现身份认证 | 网关与身份提供方 | 身份认证页只是说明卡与摘要条，SSO 与 MFA 的配置在平台之外 |
| 不托管备份数据 | 存储层 | 备份记录只表达申请、审批与演练状态，数据快照不在这里 |
| 不做计费核算 | 外部结算 | 只展示配额占比，回答不了「这个月该收多少」 |
| 不管账号与组织树 | 账号管理命令与企业 IdP | 平台的作用域单位是工作区，部门结构由实施方映射 |
| 不管监控与灾备 | 企业可观测栈与基础设施层 | 平台只暴露 `/metrics`，跨机房高可用不在部署形态里 |

最后两行与 业务 13 的清单一致。设置模块是那份清单在产品上的落点：属于平台自己的收在一处，剩下的明确交出去。

### 10.3 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 备份只是一条状态链 | 记录申请、审批与演练状态 | 状态推进不等于数据真的可恢复，恢复能力不由这套记录证明 |
| 通知渠道只能改两个字段 | `enabled`、`name` | 目标地址或密钥要变，界面上没有对应入口 |
| 组织档案只有管理员能读 | `GET /api/tenant/profile` 的读权限也是 admin | 普通成员看不到组织名与区域，信息只能由管理员转述 |
| 配额以 `ratio` 呈现 | 相对值，不带绝对值 | 两个方案不同的租户，进度条相同不代表剩余量相同 |

### 10.4 一次真实回看

开头那个什么都往里放的设置页，真正的问题不是页面太杂，是它把「配置」和「治理」混成了同一件事：改配置的人顺手也能改策略，于是策略闸在这个页面上失效了。

企智搭的做法是把两者在结构上分开：设置只持有配置，治理能力以面板形式嵌入，走各自的路由与权限。代价是改一个治理规则要回原模块，收益是这个页面永远不会成为绕过门禁的后门。一个重启就回到默认的配置层，换来的是没有配置漂移，也没有第二个权限入口。

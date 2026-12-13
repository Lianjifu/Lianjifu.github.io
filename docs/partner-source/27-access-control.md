# 模块 14 · 访问控制

> 访问控制回答「谁被允许做什么」；难点不在列一张权限表，在授权会过期、会膨胀，还会被顺手加到自己头上。

---

一家公司做季度权限复核，打开授权表才发现两个问题：大部分授权没有有效期，建的时候就没打算撤；两名已经离职的员工，权限还挂在表里，因为没人走过撤销动作。更麻烦的是发布记录，能看出某个版本被批准了，却看不出提交人和审批人是不是同一个人。

访问控制要解决的不是「有没有权限表」，是把授权写成可查询、可校验、会过期的数据，并且让「谁批的」「谁不能批」在每一条写路径上都有答案。静态授权要处理的是四类对象、三道防线与一条发布审批链；它们在企业里最容易失控的位置，通常不在规则本身，在授权之后没人复核。

## 1. 问题：权限为什么会失控

### 1.1 静态授权与发布审批

访问控制是治理三件套的第一件，管的是平台上的静态授权关系。

| 能力 | 管什么 |
|---|---|
| 成员授权 | 谁能在哪些工作区、哪些环境里做什么 |
| 发布审批 | 谁能批准一个资源进入生产 |
| 职责分离（SoD） | 哪些角色不能出现在同一条链上 |

它的判定来源是策略引擎：每一次需要授权的写路径都会经过 `evaluateWriteLocked`，由引擎给出 allow 或 deny 与理由。

### 1.2 代码分在三处

访问控制的代码不在一个包里，排查时先看是哪一层。

| 层 | 位置 | 内容 |
| --- | --- | --- |
| HTTP 路由 | `internal/server/handlers_a.go` | 治理视图、授权动作、复核、发布审批 |
| 静态判定 | `internal/server/policy_write.go`、`internal/policy/remote.go` | 写路径闸与六条本地基线 |
| 复用件 | `internal/server/dual_approval.go`、`internal/auth/permissions.go` | 双签四函数与角色权限矩阵 |

双签与权限矩阵不在访问控制的 handler 里，而是以函数字段注入技能、协作、任务、伙伴四个模块。这套分布让「高风险要第二签名」只有一份实现，也让访问控制自己不再拥有一段一次性的审批逻辑。

### 1.3 为什么不能只做一张权限表

一张权限表能回答「谁有什么」，回答不了三个更要紧的问题：这条授权什么时候失效、这次提交和审批是不是同一个人、这个动作有没有经过运行时判定。

三个问题分别对应有效期、职责分离与零信任。少了任何一个，授权表就只是现状记录，不是治理机制。开头那次复核暴露的正是这一点：表里有授权，但没有一条能说明它该不该还在。

## 2. 数据模型

### 2.1 四类治理对象

| 对象 | collection | 装什么 |
|---|---|---|
| 授权（Grant） | `access_grants` | 主体、角色、工作区范围、环境范围、有效期 |
| 复核（Review） | `access_reviews` | 一轮授权复核的进度与结论 |
| 职责分离规则（SoD Rule） | `sod_rules` | 互斥角色组合 |
| 发布审批（Release Approval） | `release_approvals` | 待批、已批、已拒的生产发布请求 |

授权对象是四者里最结构化的：主体（`subjectName`）、角色（`role`）、工作区范围（`workspaceIds`）、环境范围（`environmentScopes`）、有效期（`expiresAt`）。两个范围字段必须同时非空，一条没有限定工作区或环境的授权，等于一条无限授权。

### 2.2 授权的状态

| 状态 | 何时进入 |
|---|---|
| `active` | 授予时；`extend` 延期后 |
| `expiring` | 授予时带了 `expiresAt` |
| `expired` | `revoke` 撤销后 |

`expiring` 与 `expired` 是一对：前者是即将到期但还有效，后者是已被撤销或已过期。治理视图会把即将到期的授权单独拎出来，这是续期巡检的入口。

### 2.3 角色到权限的矩阵

权限定义在 `internal/auth/permissions.go:8` 的 `RolePermissions`，判定函数是同文件 `:36` 的 `Has(id, "<resource>.<verb>")`。

| 权限 | admin | user | auditor |
|---|---|---|---|
| `access.read`、`access.write` | 有 | 无 | 无 |
| `release.approve` | 有 | 无 | 无 |
| `audit.read`、`audit.export` | 有 | 无 | 有 |

这张表是整个平台权限体系的骨架：user 在治理面上一无所有，auditor 只读加导出。

## 3. 调用链

### 3.1 授权治理视图

```text
GET /api/access/governance
  → accessGovernance（handlers_a.go:297）
  → auth.Has(id, "access.read")
  → 读 Store.AccessGrants · Store.AccessReviews · Store.SodRules
  → 扫出 auditor × 默认工作区的冲突项，一并返回
```

这个视图是给人看的合规面板，不是给人点的操作台。它一次性回答三个问题：谁拿到了什么授权、哪轮复核进行到哪、有哪些职责冲突待处理。

### 3.2 授予授权

```text
POST /api/access/grants
  → createGrant（handlers_a.go:334）
  → auth.Has(id, "access.write")
  → 校验：subjectName 与 role 非空
  → 校验：workspaceIds 与 environmentScopes 非空（否则 AccessGrantInvalid）
  → 带 expiresAt 则状态置 expiring
  → 写 Store.AccessGrants → AppendAudit → afterWriteLocked("access_grants")
```

`afterWriteLocked`（`internal/server/persist_write.go:23`）负责落库到 `platform.kv_documents`。写入前校验、写入后审计，顺序固定。

### 3.3 撤销与延期

```text
POST /api/access/grants/{id}/{revoke|extend}
  → grantAction（handlers_a.go:367）
  → auth.Has(id, "access.write")
  → 找不到 → AccessGrantNotFound
  → 自提升防护：grant["subjectId"] == id.ID → AccessSelfEscalation
  → revoke → status = expired
  → extend → status = active 并写入新的 expiresAt
```

自提升防护是这一节最关键的判断：任何人都不能给自己加权限，连 admin 也不行。这条规则防的不是恶意，是顺手操作——admin 给同事批量授权时误把自己也包含进去，是极常见的失误。

### 3.4 发布审批队列

这是访问控制里最完整的一条治理链，分提交与审批两段。

```mermaid
sequenceDiagram
    participant U as 提交人
    participant C as createRelease
    participant Z as evaluateZeroTrust
    participant R as ReleaseApprovals
    participant A as 审批人
    participant P as releaseAction

    U->>C: POST /api/release-approvals
    C->>C: auditor 禁提交
    C->>C: resourceName 与 resourceType 必填
    C->>C: requireWorkspaceAccess
    C->>Z: 零信任判定
    Z-->>C: deny 则 ZeroTrustDeny
    C->>R: 落 status 为 pending
    A->>P: POST /api/release-approvals/{id}/approve
    P->>P: auth.Has release.approve
    P->>P: evaluateWrite 带 ApproverID
    P->>P: 提交人等于审批人则 SODSelfApproval
    P->>R: 置 approved 或 rejected
```

提交侧与审批侧的校验是不同的一套：提交侧看你能不能提这个请求（角色、必填、工作区、零信任），审批侧看你能不能批这个请求（`release.approve` 权限、SoD、双签）。

### 3.5 复核完成

```text
POST /api/access/reviews/complete
  → completeReview（handlers_a.go:414）
  → auth.Has(id, "access.write")
  → 找不到复核单 → AccessReviewNotFound
  → 置 reviewed = total、status = completed
  → 写 Store.AccessReviews → access_reviews
```

`reviewed = total` 由接口一次写入：后端不记录逐项进度，也不校验是否真的逐条看过，「必须每一项都复核过」靠界面把关。

## 4. 界面与操作路径

### 4.1 治理页与两条入口

治理界面是 `frontend/web/src/pages/Governance.tsx`，路由 `/governance`。`App.tsx` 对 admin 重定向到 `/settings?tab=access`，审计员侧栏的入口就叫「访问控制」，直达独立路由。

这说明访问控制模块在产品上的位置：它不是设置页的一个 Tab，而是有自己的页面、有独立角色入口的治理工作台。

### 4.2 页面上的四块内容

| 区块 | 数据来源 |
|---|---|
| 授权列表与授予 | `GET /api/access/governance`、`POST /api/access/grants` |
| 授权动作 | `POST /api/access/grants/{id}/{revoke\|extend}`（后端已实现，前端尚未接线） |
| 复核进度 | `POST /api/access/reviews/complete` |
| 发布审批队列 | `GET /api/release-approvals`、`POST /api/release-approvals/{id}/{approve\|reject}`、提交 `POST /api/release-approvals` |

## 5. 接口与落库

### 5.1 接口清单

| 组 | 接口 | 权限 |
|---|---|---|
| 治理视图 | `GET /api/access/governance` | `access.read` |
| 授权 | `POST /api/access/grants`、`POST /api/access/grants/{id}/{revoke\|extend}` | `access.write` |
| 复核 | `POST /api/access/reviews/complete` | `access.write` |
| 发布审批 | `GET /api/release-approvals`、`POST /api/release-approvals`、`POST /api/release-approvals/{id}/{approve\|reject}` | 读：`release.approve` 或提交权限；提交：非 auditor |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
|---|---|---|
| `AccessGrants` | `access_grants` | `platform.kv_documents` |
| `AccessReviews` | `access_reviews` | `platform.kv_documents` |
| `SodRules` | `sod_rules` | `platform.kv_documents` |
| `ReleaseApprovals` | `release_approvals` | `platform.kv_documents` |

四个集合都在 `DurableCollections` 白名单里，走增量 upsert。删除授权走状态变更（`revoke` 到 `expired`）而不是硬删，这样授权历史仍然可查。

## 6. 关键机制

### 6.1 策略引擎的六条基线

所有写路径的判定都从这里出发：

```text
evaluateWriteLocked（policy_write.go:20）
  ├─ identityFrom(ctx) == nil → UnauthorizedErr「未登录」
  ├─ 填入 ActorID / ActorRole / WorkspaceID / Resource / Action
  ├─ 仅当 action == "approve" 才填 ApproverID = 当前用户
  ├─ decidePolicy → policy.Engine.Evaluate
  ├─ 无论 allow 还是 deny 都 AppendAudit("policy:"+action, …)
  └─ deny → apperr.Forbidden(RoleForbidden, reason)
```

本地规则有六条（`internal/policy/remote.go:33` 的 `evaluateLocal`）：

| PolicyID | 条件 | 结果 |
|---|---|---|
| `baseline.auditor_readonly` | auditor 且执行非读动作 | deny「审计角色只读」 |
| `baseline.restricted_egress` | `restricted` 数据加外部出口，且 resource 属于 model 或 channel | deny「受限数据禁止外部出口」 |
| `baseline.sod` | action 属于 approve、publish、release，且提交人等于审批人 | deny「职责分离：提交人不可自批」并 `RequireDualSign` |
| `baseline.release_admin` | action 属于 approve、publish、release，且角色非 admin | deny「发布与批准需要管理员」并 `RequireDualSign` |
| `baseline.published_binding` | resource 属于 employee_binding 或 capability，action 为 bind，且未绑定已发布版本 | deny「仅可绑定已发布能力版本」 |
| `baseline.default_allow` | 其余 | allow |

`baseline.published_binding` 值得单独看：「只引用已发布版本」这条产品原则是策略引擎的一条基线，不是靠各处自觉遵守的约定。

### 6.2 ApproverID 只在 approve 时填

`evaluateWriteLocked` 只在 `action == "approve"` 时才把当前用户填进 `ApproverID`。源码里对此专门留了注释：

> 若对 `submit` / `release` 也默认填，会与 `SubmitterID` 相同而误触发「提交人不可自批」。

这不是风格问题，是一个会被正常业务触发的 bug：一个管理员提交发布请求时，提交人是他自己；如果 ApproverID 也填了自己，SoD 规则会判定自批，审批流永远走不下去。

### 6.3 企业里的授权周期

平台提供授权对象与复核流程。企业要定的是周期与角色对应，这两件事决定治理是持续的还是一次性的。

| 要定的 | 为什么 | 常见做法 |
| --- | --- | --- |
| 授权有效期 | 永久授权等于没有回收机制 | 岗位类半年一轮，临时类按事件 |
| 复核周期 | 谁在什么时候回头看一遍授权 | 季度复核，配合 `expiring` 视图 |
| 角色到人的对应 | 谁能审、谁能批 | 角色跟随岗位，不跟随个人 |
| 离职与转岗的处理 | 人走了授权还在 | 随 IdP 生命周期撤销 |

第二行是 `expiring` 状态存在的理由：治理视图把即将到期的授权单独拎出来，续期巡检从这里开始。没有这一层，授权只会单向增长；每季度扫一眼到期列表，比每年做一次全面清理便宜得多。

第三行要具体到「哪个岗位能批哪类发布」。平台侧只有三个角色，落到企业里是角色加岗位的组合。角色跟着岗位走，人员流动时改的是人员与岗位的对应，不是授权本身。这与模块 06 里岗位与责任人分离是同一条原则。

第四行是平台管不到的部分。授权的生命周期挂在企业 IdP 与账号生命周期上，平台不会因为员工离职就自动撤销他名下的一切。企业要么在 IdP 侧停用账号，要么在平台的复核流程里显式撤销。这一条要写进企业的离职检查表，否则权限会跟着人离职留在原地。

### 6.4 权限膨胀的三个信号

授权治理最怕没人知道什么时候该撤。三个信号出现时，说明授权已经在膨胀。

| 信号 | 说明 | 检查方式 |
| --- | --- | --- |
| 授权总数只增不减 | 没有任何撤销记录 | 按创建时间分组看分布 |
| 大量授权没有有效期 | 建的时候就没打算撤 | 看 `expiresAt` 为空的条数 |
| 一个主体挂了很多角色 | 人被当成了权限集合 | 按主体聚合角色数 |

第二个信号最值得盯。有效期是空的授权，等于建的人当时没想到这件事，它的存在通常不是有意的。治理视图里这类条目应当被当作待处理项，而不是正常配置。

第三个信号指向另一个误区：把权限授给「张三」而不是「财务审批岗」。主体是人时，人一转岗、离职或换职责，权限就悬在那里；主体是岗位时，岗位的边界跟着配置走，人员变动不需要动授权。

平台在结构上支持后一种：授权对象的主体字段是主体名加角色，配合 `expiresAt` 组成。但字段怎么填是企业的约定，平台不会替企业把「张三」翻译成「财务审批岗」。

### 6.5 双签与职责分离的四个函数

`internal/server/dual_approval.go` 提供四个函数，被注入给 skills、copilot、tasks 等模块复用。

| 函数 | 行 | 语义 |
|---|---|---|
| `requiresPeerApprovalGate` | `:17` | 生产态且非 admin，需要他人会签 |
| `requireProductionDualApproval` | `:25` | 提交人等于审批人，报 `apperr.SODSelfApproval` |
| `highRiskNeedsCountersign` | `:47` | risk 或 dataClass 属于 high、restricted、confidential、secret，需第二签名人 |
| `maybeHoldForCountersign` | `:63` | 记录首签人并置 `pending_countersign`；同一人二次签报 `SODSelfApproval` |

它们在 `server.go:1578-1580`、`1713-1715`、`1782-1784`、`1858-1860` 以函数字段注入各模块的 `Deps`。各模块拿到的是同一套实现，不存在某个模块自己写了一套会签逻辑。

双签与 SoD 是一件事的两个面：SoD 管不能自己批自己，双签管高风险的事必须有第二个人。前者是禁止规则，后者是追加要求。

## 7. 护栏与异常

### 7.1 三道防线

访问控制在一条写路径上叠了三层。

| 层 | 例子 | 失败码 |
|---|---|---|
| 权限位 | `access.write`、`release.approve` | `AccessReadForbidden`、`AccessWriteForbidden`、`ReleaseApproveForbidden` |
| 静态策略 | 六条 baseline | `apperr.RoleForbidden` |
| 动态零信任 | `evaluateZeroTrust` | `apperr.ZeroTrustDeny` |

三层都要求放行，任何一层拒绝都会中止请求，并且拒绝同样写审计。

### 7.2 错误码

| 错误码 | 触发条件 |
|---|---|
| `AccessReadForbidden`、`AccessWriteForbidden` | 缺 `access.read`、`access.write` |
| `AccessGrantInvalid` | 主体、角色或两个范围字段不合法 |
| `AccessGrantNotFound` | 授权不存在 |
| `AccessSelfEscalation` | 给自己授权 |
| `AccessReviewNotFound` | 复核单不存在 |
| `ReleaseRequestForbidden` | auditor 提交发布请求 |
| `ReleaseRequestInvalid` | 资源名或类型缺失 |
| `ReleaseNotFound`、`ReleaseReadForbidden`、`ReleaseApproveForbidden` | 审批单与权限类错误 |
| `SODSelfApproval` | 提交人自批 |
| `ZeroTrustDeny` | 零信任拒绝 |

### 7.3 两个必须知道的边界

授权的 revoke 与 extend 后端已实现，前端尚未接线。界面上看不到这两个动作，但接口是可用的，这直接导致一个现实问题：巡检时发现该撤的授权，界面里撤不掉。

审计员签署位仍可按策略参与高风险会签，只读不等于不可签。审计员在矩阵里只持 `audit.read` 与 `audit.export`，但 `maybeHoldForCountersign` 的会签位对 auditor 是开放的。这是一个有意的设计：不参与决策，但可以在需要第二签名时提供制衡。

## 8. 量化指标

### 8.1 授权生命周期

| 指标 | 口径 | 用途 |
|---|---|---|
| 授权总数 | `access_grants` 条数 | 权限面盘点 |
| 即将到期 | 状态 `expiring` | 续期巡检 |
| 已撤销 | 状态 `expired` | 存量清理 |
| 复核进度 | `reviewed / total` | 复核完成度 |
| 冲突项 | 治理视图扫出的职责冲突条数 | 待处理清单 |

### 8.2 审批与基线

| 指标 | 口径 |
|---|---|
| 本地基线规则数 | 6 条 |
| 需第二签名人的风险等级 | high、restricted、confidential、secret 四档 |
| 策略判定副作用 | 每次判定写一条 `policy:{action}` 审计 |
| 远端引擎超时 | 2 秒 |

判定次数本身就是一个指标：策略引擎每放行或拒绝一次都留一条审计，因此 `policy:` 前缀的审计条数等于这段时间内被判定的写操作数量。

## 9. 与其他模块的关系

### 9.1 静态层与动态层

```mermaid
flowchart TB
    REQ[写路径请求] --> W[evaluateWriteLocked\n静态基线六条]
    REQ --> Z[EvaluateZeroTrust\n动态四决策]
    W --> A{两层都 allow？}
    Z --> A
    A -->|是| OK[执行]
    A -->|否| NO[拒绝并写审计]

    style W fill:#f7efe6
    style Z fill:#f7efe6
    style A fill:#f7efe6
```

两层互不替代。

| 层 | 位置 | 触发时机 |
|---|---|---|
| 静态基线 | `internal/policy/remote.go:33` | 每次写路径进 `evaluateWriteLocked` 时无条件评估 |
| 动态零信任 | `internal/server/handlers_a.go:538` | 由业务侧显式调用（记忆写入、技能运行、发布） |

任意一层说不，请求就停在那里。零信任放行从来不是一张免检通行证。

远端引擎是可选增强：设了 `QZDA_OPA_URL` 时改走 `POST {url}/v1/data/de/authz/result`，2 秒超时，失败静默回退本地规则。

### 9.2 被复用的四个双签函数

访问控制定义的四个双签函数不只服务自己，它们被注入到技能中心、专家协作、任务中心、数字伙伴四个模块的 `Deps` 里。这意味着「高风险需要第二签名」这条规则在平台上只有一份实现，不会出现某个模块自己写了个宽松版本。

## 10. 落地反思

### 10.1 这套设计成立的前提

访问控制成立的前提，是企业真的会走撤销与复核这两个动作。平台把授权、有效期与复核进度都做成了数据，但数据不会自己变干净：到期不续、离职不撤、冲突不看，授权表就会长成开头那个样子。

第二个前提是角色与岗位的对应要由企业来定。平台只有三个角色，落到「谁能批哪类发布」时，必须由企业把它映射到岗位上；映射不做，所有审批最后都会压到同一个管理员身上。

### 10.2 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做有效期自动续期 | 管理员 | `expiring` 只是状态标记，续期要显式 `extend`；到期后权限直接失效 |
| 不做审计留存 | 模块 15 审计中心 | 访问控制只负责调用 `AppendAudit`，查询与导出在别处 |
| 不做身份认证 | 网关与 `RequireAuth` | 认证方式一变，授权里的 `subjectName` 口径要跟着改 |
| 不替人解决冲突 | 管理员 | 治理视图只扫出冲突，冲突项会一直挂着直到有人处理 |
| 不做前端授权动作 | 无 | 界面只能授予与查看，撤销与延期要调接口，巡检时容易漏 |

### 10.3 已知限制

| 限制 | 表现 | 影响 |
|---|---|---|
| 复核只有整体完成 | `completeReview` 一次把 `reviewed` 置为 `total` | 分批复核不落库，逐项核对只在界面上成立 |
| 两个范围字段都必填 | `workspaceIds` 与 `environmentScopes` 缺一即 `AccessGrantInvalid` | 只想限环境不限工作区时，只能把全部工作区列进去 |
| 角色只有三档 | admin、user、auditor | 审批资格只落在 admin，部门内的分级授权做不出来 |

### 10.4 一次真实回看

那次季度复核最后做了三件事：给所有无有效期授权补上到期时间，把离职人员的授权逐条撤销，把发布审批的提交人与审批人拉出来对了一遍。三件事都不难，难的是在此之前没人知道该做。

访问控制把「谁被允许」写成可查询的数据，也把判断的边界留在了别的模块。静态授权管的是长期关系，它回答不了此刻是否安全，那个问题属于持续验证。分清这两层，权限治理才有起点：一层管关系，一层管每一次动作。

# 模块 14 · 访问控制

> 本章拆解访问控制：成员授权怎样被授予与撤销、生产发布怎样被审批，以及策略引擎与职责分离怎样共同决定「谁在什么条件下被允许做什么」。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 静态授权与发布审批；实现位置的分布 | 2 节 |
| 2 | 核心概念与数据模型 | 四类治理对象与角色权限矩阵 | 3 节 |
| 3 | 关键调用链 | 授权、撤销延期、复核、发布审批 | 4 节 |
| 4 | 界面与操作路径 | 治理页与两条入口 | 2 节 |
| 5 | 接口与落库 | 接口清单与落库集合总表 | 2 节 |
| 6 | 关键机制详解 | 策略引擎六条基线、双签与职责分离 | 3 节 |
| 7 | 护栏与异常处理 | 自提升防护、错误码与边界 | 2 节 |
| 8 | 量化指标 | 授权生命周期与复核口径 | 2 节 |
| 9 | 与其它模块的关系 | 静态层与动态层的关系 | 2 节 |
| 10 | 不做的事与已知限制 | 越界清单、已知限制与阅读导航 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart LR
    A["1 定位与边界"] --> B["2 概念与数据模型"]
    B --> C["3 关键调用链"]
    C --> D["4 界面与操作路径"]
    D --> E["5 接口与落库"]
    E --> F["6 关键机制详解"]
    F --> G["7 护栏与异常处理"]
    G --> H["8 量化指标"]
    H --> I["9 与其它模块的关系"]
    I --> J["10 不做的事与已知限制"]

    style A fill:#f7efe6
    style F fill:#f7efe6
    style J fill:#f7efe6
```

### 0.2 文档结构图

```mermaid
flowchart TB
    subgraph FE["前端"]
        F1["Governance.tsx 路由 /governance"]
        F2["admin 重定向 /settings?tab=access"]
    end
    subgraph API["internal/server/handlers_a.go"]
        A1["accessGovernance 治理视图"]
        A2["createGrant 与 grantAction"]
        A3["completeReview 复核完成"]
        A4["listReleases 与 createRelease 与 releaseAction"]
    end
    subgraph ENG["判定层"]
        E1["policy_write evaluateWriteLocked"]
        E2["policy/remote evaluateLocal 六条基线"]
        E3["dual_approval 四个双签函数"]
        E4["auth/permissions 角色矩阵"]
    end
    subgraph STORE["落库"]
        S1["access_grants"]
        S2["access_reviews"]
        S3["sod_rules"]
        S4["release_approvals"]
    end

    FE --> API
    API --> ENG
    API --> STORE
    E3 -.->|"以函数字段注入复用"| API
```

### 0.3 阅读路径建议

想知道「一个请求到底被哪几条规则挡住」，读第 6.1 节的六条基线；关心「为什么提交人不能自己批」，读第 3.4 节与第 6.2 节；要做授权治理巡检，读第 3.1 节与第 8 章。

## 1. 模块定位与边界

### 1.1 静态授权与发布审批

访问控制是治理三件套的第一件，它管的是**平台上的静态授权关系**：

| 能力 | 管什么 |
|---|---|
| 成员授权 | 谁能在哪些工作区、哪些环境里做什么 |
| 发布审批 | 谁能批准一个资源进入生产 |
| 职责分离（SoD） | 哪些角色不能出现在同一条链上 |

它的判定来源是**策略引擎**：每一次需要授权的写路径都会经过 `evaluateWriteLocked`，由引擎给出 allow / deny 与理由。

### 1.2 实现位置的分布

访问控制的代码分在三处，排查时先看是哪一层：

| 层 | 位置 | 内容 |
| --- | --- | --- |
| HTTP 路由 | `internal/server/handlers_a.go` | 治理视图、授权动作、复核、发布审批 |
| 静态判定 | `internal/server/policy_write.go` · `internal/policy/remote.go` | 写路径闸与六条本地基线 |
| 复用件 | `internal/server/dual_approval.go` · `internal/auth/permissions.go` | 双签四函数与角色权限矩阵 |

双签与权限矩阵不在访问控制的 handler 里，而是以函数字段注入技能、协作、任务、伙伴四个模块。**这套分布让「高风险要第二签名」只有一份实现，也让访问控制自己不再拥有一段一次性的审批逻辑。**

## 2. 核心概念与数据模型

### 2.1 四类治理对象

| 对象 | collection | 装什么 |
|---|---|---|
| 授权（Grant） | `access_grants` | 主体、角色、工作区范围、环境范围、有效期 |
| 复核（Review） | `access_reviews` | 一轮授权复核的进度与结论 |
| 职责分离规则（SoD Rule） | `sod_rules` | 互斥角色组合 |
| 发布审批（Release Approval） | `release_approvals` | 待批 / 已批 / 已拒的生产发布请求 |

授权对象是四者里最结构化的：**主体（subjectName）+ 角色（role）+ 工作区范围（workspaceIds）+ 环境范围（environmentScopes）+ 有效期（expiresAt）**。两个范围字段必须同时非空——一条没有限定工作区或环境的授权，等于一条无限授权。

### 2.2 授权的状态

授权有三个在用的状态，取值由写入动作决定：

| 状态 | 何时进入 |
|---|---|
| `active` | 授予时；`extend` 延期后 |
| `expiring` | 授予时带了 `expiresAt` |
| `expired` | `revoke` 撤销后 |

注意 `expiring` 与 `expired` 是一对：前者是「即将到期但还有效」，后者是「已被撤销或已过期」。治理视图会把即将到期的授权单独拎出来，这是续期巡检的入口。

### 2.3 角色到权限的矩阵

权限定义在 `internal/auth/permissions.go:8` 的 `RolePermissions`，判定函数是同文件 `:36` 的 `Has(id, "<resource>.<verb>")`。

| 权限 | admin | user | auditor |
|---|---|---|---|
| `access.read` / `access.write` | ✓ | — | — |
| `release.approve` | ✓ | — | — |
| `audit.read` / `audit.export` | ✓ | — | ✓ |

这张表是整个平台权限体系的骨架：**user 在治理面上一无所有，auditor 只读+导出**。

## 3. 关键调用链

### 3.1 授权治理视图

```text
GET /api/access/governance
  → accessGovernance（handlers_a.go:297）
  → auth.Has(id, "access.read")
  → 读 Store.AccessGrants · Store.AccessReviews · Store.SodRules
  → 扫出 auditor × 默认工作区的冲突项，一并返回
```

这个视图是**给人看的合规面板**，不是给人点的操作台。它一次性回答三个问题：谁拿到了什么授权、哪轮复核进行到哪、有哪些职责冲突待处理。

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

**自提升防护是这一节最关键的判断**：任何人都不能给自己加权限，连 admin 也不行。这条规则的价值在于它防的不是恶意，而是**顺手操作**——admin 给同事批量授权时误把自己也包含进去，是极常见的失误。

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

**提交侧与审批侧的校验是不同的一套**：提交侧看「你能不能提这个请求」（角色、必填、工作区、零信任），审批侧看「你能不能批这个请求」（`release.approve` 权限、SoD、双签）。

### 3.5 复核完成

```text
POST /api/access/reviews/complete
  → completeReview（handlers_a.go:414）
  → auth.Has(id, "access.write")
  → 找不到复核单 → AccessReviewNotFound
  → 置 reviewed = total、status = completed
  → 写 Store.AccessReviews → access_reviews
```

`reviewed = total` 由接口一次写入：**后端不记录逐项进度，也不校验是否真的逐条看过**；「必须每一项都复核过」靠界面把关。

## 4. 界面与操作路径

### 4.1 治理页与两条入口

治理界面是 `frontend/web/src/pages/Governance.tsx`，路由 `/governance`。`App.tsx` 对 admin 做重定向到 `/settings?tab=access`，**审计员侧栏的入口就叫「访问控制」，直达独立路由**。

这解释了访问控制模块在产品上的位置：它不是设置页的一个 Tab，而是**有自己的页面、有独立角色入口的治理工作台**。

### 4.2 页面上的四块内容

| 区块 | 数据来源 |
|---|---|
| 授权列表与授予 | `GET /api/access/governance` · `POST /api/access/grants` |
| 授权动作 | `POST /api/access/grants/{id}/{revoke\|extend}`（**后端已实现，前端尚未接线**） |
| 复核进度 | `POST /api/access/reviews/complete` |
| 发布审批队列 | `GET /api/release-approvals` · `POST /api/release-approvals/{id}/{approve\|reject}` · 提交 `POST /api/release-approvals` |

## 5. 接口与落库

### 5.1 接口清单

| 组 | 接口 | 权限 |
|---|---|---|
| 治理视图 | `GET /api/access/governance` | `access.read` |
| 授权 | `POST /api/access/grants` · `POST /api/access/grants/{id}/{revoke\|extend}` | `access.write` |
| 复核 | `POST /api/access/reviews/complete` | `access.write` |
| 发布审批 | `GET /api/release-approvals` · `POST /api/release-approvals` · `POST /api/release-approvals/{id}/{approve\|reject}` | 读：`release.approve` 或提交权限；提交：非 auditor |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
|---|---|---|
| `AccessGrants` | `access_grants` | `platform.kv_documents` |
| `AccessReviews` | `access_reviews` | `platform.kv_documents` |
| `SodRules` | `sod_rules` | `platform.kv_documents` |
| `ReleaseApprovals` | `release_approvals` | `platform.kv_documents` |

四个集合都在 `DurableCollections` 白名单里，走增量 upsert。**删除授权走状态变更（`revoke` → `expired`）而不是硬删**，这样授权历史仍然可查。

## 6. 关键机制详解

### 6.1 策略引擎：六条基线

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
| `baseline.restricted_egress` | `restricted` 数据 + 外部出口 + resource ∈ {model, channel} | deny「受限数据禁止外部出口」 |
| `baseline.sod` | action ∈ {approve, publish, release} 且提交人 = 审批人 | deny「职责分离：提交人不可自批」+ `RequireDualSign` |
| `baseline.release_admin` | action ∈ {approve, publish, release} 且角色非 admin | deny「发布/批准需要管理员」+ `RequireDualSign` |
| `baseline.published_binding` | resource ∈ {employee_binding, capability} 且 action = bind 且未绑定已发布版本 | deny「仅可绑定已发布能力版本」 |
| `baseline.default_allow` | 其余 | allow |

注意 `baseline.published_binding`——**「只引用已发布版本」这条产品原则是策略引擎的一条基线**，不是靠各处自觉遵守的约定。

### 6.2 ApproverID 的填写时机

`evaluateWriteLocked` 只在 `action == "approve"` 时才把当前用户填进 `ApproverID`。源码里对此专门留了注释：

> 若对 `submit` / `release` 也默认填，会与 `SubmitterID` 相同而误触发「提交人不可自批」。

这不是一个风格问题，而是一个**会被正常业务触发**的 bug：一个管理员提交发布请求时，提交人是他自己；如果 ApproverID 被他自己填了，SoD 规则会判定自批，审批流永远走不下去。

### 6.3 企业里的授权周期

平台提供的是授权对象与复核流程。企业要定的是**周期**与**角色对应**，这两件事决定了治理是持续的还是一次性的。

| 要定的 | 为什么 | 常见做法 |
| --- | --- | --- |
| 授权有效期 | 永久授权等于没有回收机制 | 岗位类半年一轮，临时类按事件 |
| 复核周期 | 谁在什么时候回头看一遍授权 | 季度复核，配合 `expiring` 视图 |
| 角色到人的对应 | 谁能审、谁能批 | 角色跟随岗位，不跟随个人 |
| 离职与转岗的处理 | 人走了授权还在 | 随 IdP 生命周期撤销 |

第二行是 `expiring` 状态存在的理由：治理视图把即将到期的授权单独拎出来，续期巡检从这里开始。没有这一层，授权只会单向增长——每季度扫一眼到期列表，比每年做一次全面清理便宜得多。

第三行要具体到「哪个岗位能批哪类发布」。平台侧只有三个角色，落到企业里是「角色 + 岗位」的组合。**角色跟着岗位走，人员流动时改的是人员与岗位的对应，不是授权本身。** 这与模块 06 里岗位与责任人分离是同一条原则。

第四行是平台管不到的部分。授权的生命周期挂在企业 IdP 与账号生命周期上，平台不会因为员工离职就自动撤销他名下的一切。企业要么在 IdP 侧停用账号，要么在平台的复核流程里显式撤销。**这一条要写进企业的离职 checklist，否则权限会跟着人离职留在原地。**

### 6.4 权限膨胀的三个早期信号

授权治理最怕的是没人知道什么时候该撤。三个信号出现时，说明授权已经在膨胀：

| 信号 | 说明 | 检查方式 |
| --- | --- | --- |
| 授权总数只增不减 | 没有任何撤销记录 | 按创建时间分组看分布 |
| 大量授权没有有效期 | 建的时候就没打算撤 | 看 `expiresAt` 为空的条数 |
| 一个主体挂了很多角色 | 人被当成了权限集合 | 按主体聚合角色数 |

第二个信号最值得盯。有效期是空的授权，等于「建的人当时没想到这件事」——它的存在通常不是有意的。治理视图里这类条目应当被当作待处理项，而不是正常配置。

第三个信号指向另一个常见误区：把权限授给「张三」而不是「财务审批岗」。主体是人时，人一转岗、离职或换职责，权限就悬在那里。主体是岗位时，岗位的边界跟着配置走，人员变动不需要动授权。

平台在结构上支持后一种：授权对象的主体字段是主体名加角色，配合 `expiresAt` 组成。但字段怎么填是企业的约定，平台不会替企业把「张三」翻译成「财务审批岗」。

访问控制的发布审批链正是这个坑的高发区：`submit` 与 `approve` 是两个动作，但它们在同一条链上。

### 6.5 双签与职责分离：四个函数

`internal/server/dual_approval.go` 提供四个函数，被注入给 skills / copilot / tasks 等模块复用：

| 函数 | 行 | 语义 |
|---|---|---|
| `requiresPeerApprovalGate` | `:17` | 生产态且非 admin → 需要他人会签 |
| `requireProductionDualApproval` | `:25` | 提交人 = 审批人 → `apperr.SODSelfApproval` |
| `highRiskNeedsCountersign` | `:47` | risk 或 dataClass ∈ {high, restricted, confidential, secret} → 需第二签名人 |
| `maybeHoldForCountersign` | `:63` | 记录首签人并置 `pending_countersign`；同一人二次签 → `SODSelfApproval` |

它们在 `server.go:1578-1580 / 1713-1715 / 1782-1784 / 1858-1860` 以**函数字段**注入各模块的 `Deps`。各模块拿到的是同一套实现，不存在「某个模块自己写了一套会签逻辑」。

**双签与 SoD 是一件事的两个面**：SoD 管「不能自己批自己」，双签管「高风险的事必须有第二个人」。前者是禁止规则，后者是追加要求。

## 7. 护栏与异常处理

### 7.1 三道防线

访问控制在一条写路径上叠了三层：

| 层 | 例子 | 失败码 |
|---|---|---|
| 权限位 | `access.write` / `release.approve` | `AccessReadForbidden` / `AccessWriteForbidden` / `ReleaseApproveForbidden` |
| 静态策略 | 六条 baseline | `apperr.RoleForbidden` |
| 动态零信任 | `evaluateZeroTrust` | `apperr.ZeroTrustDeny` |

三层都要求放行，任何一层拒绝都会中止请求，并且**拒绝同样写审计**。

### 7.2 错误码与已知边界

| 错误码 | 触发条件 |
|---|---|
| `AccessReadForbidden` / `AccessWriteForbidden` | 缺 `access.read` / `access.write` |
| `AccessGrantInvalid` | 主体、角色或两个范围字段不合法 |
| `AccessGrantNotFound` | 授权不存在 |
| `AccessSelfEscalation` | 给自己授权 |
| `AccessReviewNotFound` | 复核单不存在 |
| `ReleaseRequestForbidden` | auditor 提交发布请求 |
| `ReleaseRequestInvalid` | 资源名或类型缺失 |
| `ReleaseNotFound` / `ReleaseReadForbidden` / `ReleaseApproveForbidden` | 审批单与权限类错误 |
| `SODSelfApproval` | 提交人自批 |
| `ZeroTrustDeny` | 零信任拒绝 |

两个必须知道的边界：

- **授权的 revoke / extend 后端已实现，前端尚未接线。** 界面上看不到这两个动作，但接口是可用的。
- **审计员签署位仍可按策略参与高风险会签**——只读 ≠ 不可签。审计员角色在矩阵里只持 `audit.read` / `audit.export`，但 `maybeHoldForCountersign` 的会签位对 auditor 是开放的。这是一个有意的设计：**不参与决策，但可以在需要第二签名时提供制衡。**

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
| 需第二签名人的风险等级 | high / restricted / confidential / secret 四档 |
| 策略判定副作用 | 每次判定写一条 `policy:{action}` 审计 |
| 远端引擎超时 | 2 秒 |

**判定次数本身就是一个指标**：策略引擎每放行或拒绝一次都留一条审计，因此 `policy:` 前缀的审计条数等于这段时间内被判定的写操作数量。

## 9. 与其它模块的关系

### 9.1 静态层与动态层

```mermaid
flowchart TB
    REQ["写路径请求"] --> W["evaluateWriteLocked\n静态基线六条"]
    REQ --> Z["EvaluateZeroTrust\n动态四决策"]
    W --> A{"两层都 allow？"}
    Z --> A
    A -->|是| OK["执行"]
    A -->|否| NO["拒绝并写审计"]

    style W fill:#f7efe6
    style Z fill:#f7efe6
    style A fill:#f7efe6
```

两层互不替代：

| 层 | 位置 | 触发时机 |
|---|---|---|
| 静态基线 | `internal/policy/remote.go:33` | 每次写路径进 `evaluateWriteLocked` 时**无条件**评估 |
| 动态零信任 | `internal/server/handlers_a.go:538` | 由业务侧**显式**调用（记忆写入、技能运行、发布） |

任意一层说不，请求就停在那里——**「零信任放行」从来不是一张免检通行证。**

远端引擎是可选增强：设了 `QZDA_OPA_URL` 时改走 `POST {url}/v1/data/de/authz/result`，2 秒超时，**失败静默回退本地规则**。

### 9.2 被复用的四个双签函数

访问控制定义的四个双签函数不只服务自己——它们被注入到技能中心、专家协作、任务中心、数字伙伴四个模块的 `Deps` 里。这意味着「高风险需要第二签名」这条规则在平台上**只有一份实现**，不会出现某个模块自己写了个宽松版本。

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做有效期自动续期 | 管理员 | `expiring` 只是状态标记，续期要显式 `extend`；到期后权限直接失效 |
| 不做审计留存 | M15 审计中心 | 访问控制只负责调用 `AppendAudit`，查询与导出在别处 |
| 不做身份认证 | 网关与 `RequireAuth` | 认证方式一变，授权里的 `subjectName` 口径要跟着改 |
| 不替人解决冲突 | 管理员 | 治理视图只扫出冲突，冲突项会一直挂着直到有人处理 |
| 不做前端授权动作 | — | 界面只能授予与查看，撤销与延期要调接口，巡检时容易漏 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 复核只有整体完成 | `completeReview` 一次把 `reviewed` 置为 `total` | 分批复核不落库，逐项核对只在界面上成立 |
| 两个范围字段都必填 | `workspaceIds` 与 `environmentScopes` 缺一即 `AccessGrantInvalid` | 只想限环境不限工作区时，只能把全部工作区列进去 |
| 角色只有三档 | admin / user / auditor | 审批资格只落在 admin，部门内的分级授权做不出来 |

访问控制把「谁被允许」写成可查询的数据，也把判断的边界留在了别的模块。**静态授权管的是长期关系，它回答不了此刻是否安全——那个问题属于下一章。**

### 10.3 阅读导航

下一章进入 **模块 15 · 持续验证**，讲第二张网：每一次敏感动作前的动态判定。静态层回答「这个人平时能做什么」，动态层回答「此刻这件事能不能做」。

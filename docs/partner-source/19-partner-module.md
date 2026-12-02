# 模块 06 · 数字伙伴

> 本章拆解平台的核心产物：岗位数字伙伴的数据模型、能力装配为什么只认已发布版本、配置版本与上岗审批的两道签名，以及评测分数如何从写死改成按真实轨迹打分。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 伙伴是什么、实现分层、角色可见性 | 3 节 |
| 2 | 核心概念与数据模型 | 伙伴档案字段、边界与契约、派生与交接 | 3 节 |
| 3 | 关键调用链 | 草稿到上岗五步、能力目录聚合、运行证据 | 3 节 |
| 4 | 界面与操作路径 | 目录页与详情页、五个 Tab、上岗流程 | 3 节 |
| 5 | 接口与落库 | 接口清单、持久化集合 | 2 节 |
| 6 | 关键机制详解 | 只引用已发布、配置版本审批、轨迹评分 | 3 节 |
| 7 | 护栏与异常处理 | 上岗闸门、双签与会签、错误码 | 3 节 |
| 8 | 量化指标 | 伙伴级指标与规模口径 | 2 节 |
| 9 | 与其它模块的关系 | 依赖矩阵与生命周期状态机 | 2 节 |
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

这是整个系列里最核心的一篇。建议按 `2 数据模型 → 3 调用链 → 6 关键机制` 的顺序读；第 6.3 节的轨迹评分是平台「不编数字」原则的最好例证。

---

## 1. 模块定位与边界

### 1.1 伙伴是什么

数字伙伴（M05，路由 `/partners`）是平台交付给业务的东西，也是**唯一带岗位身份的对象**。它以岗位为边界，承载一整套生命周期：

```text
配置 → 能力装配 → 评测上岗 → 运行运营 → 证据
```

与普通「机器人配置」的区别有三点：**职责与禁区是显式字段**；**引用的能力是版本而非名字**；**上岗需要审批并留下证据**。

### 1.2 实现分层：façade 与校验分离

| 层 | 位置 | 规模与职责 |
| --- | --- | --- |
| HTTP façade | `internal/partners/`（`service.go` 的 `Deps` 门面、`handlers_contract.go`、`handlers.go`、`handlers_actions.go`、`capability_catalog.go`、`connect.go`、`util.go`） | 约 2.5 千行，只做协议转换 |
| 校验与运行期逻辑 | `internal/server/employee_validate.go` · `employee_runtime.go` · `employee_binding.go` · `dual_approval.go` | 发布闸门、运行态投影、绑定校验、双签 |

分工的原因和协作模块一样：**校验逻辑需要被多个模块复用**（协作页读运行态投影，流程读绑定），塞进 façade 会形成反向依赖。

### 1.3 角色可见性

| 角色 | 能做什么 |
| --- | --- |
| admin | 全量配置、评测、上岗审批；可自批 |
| user | 草稿与配置版本提交；**发布须他人会签** |
| auditor | 只读投影（partner Connect 服务只提供只读视图） |

---

## 2. 核心概念与数据模型

### 2.1 伙伴档案

伙伴在 store 里是一条记录，落在 `Employees` 集合：

| 字段 | 含义 |
| --- | --- |
| `id` · `name` · `role` · `department` · `owner` · `ownerId` | 岗位身份与责任人 |
| `version` · `environment` · `lifecycle` · `risk` | 版本、环境、生命周期状态、风险等级 |
| `responsibilities[]` | 职责清单 |
| `prohibitedActions[]` | 禁区清单 |
| `capabilities{model,knowledge[],skills[],tools[],workflows[],channels[]}` | 装配的能力**版本** |
| `boundaryPolicy.capabilityModes[]` | 逐能力的 `execute` / `recommend` / `approval_required` / `prohibited` |
| `memoryPolicy{shortTermHours,workingDays,longTermCadence,knowledgePromotion}` | 记忆分层与晋升策略 |
| `runtime{calls24h,successRate,p95Ms,costToday,handoffs24h,anomalies,replyMode,segmentPolicy}` | 运行证据投影 |
| `evaluation{status,score,lastRunAt}` | 评测门禁 |
| `release{status,releasedAt,requestedById,approverId}` | 上岗审批留痕 |

两条设计值得单独点出：

- **`capabilities` 存的是版本，不是名字。** 装配时写的是「模型 X 的第 2 版」「知识包 Y 的第 1 版」，所以回滚能力版本时伙伴不用重配。
- **`responsibilities` 与 `prohibitedActions` 并列。** 边界不只由「能做什么」定义，还由「明确不能做什么」定义；后者往往才是事故的来源。

### 2.2 边界模式与能力契约

| 层次 | 作用 |
| --- | --- |
| 边界模式 | 逐能力决定执行 / 建议 / 需审批 / 禁止 |
| 能力契约 | 装配的不只是名字，而是一份可校验的调用契约：入参 schema、产物类型、是否需要审批、执行模式 |

契约的三个落点：

| 落点 | 说明 |
| --- | --- |
| 伙伴载荷 `capabilityContracts` | 详情页可见每个已装配能力要什么参数 |
| 调用前校验 `ValidateContractArgs` | 挂在 `authorizeToolCall` 上：参数不合法**不执行**，回结构化错误让模型自纠（`Permission: contract_invalid`） |
| 上岗闸门 `EmployeeContractIssues` | 平台内置能力的疑似拼写错误（如 `knowlege.retrieve`）拒绝上岗，错误码 `E_CAPABILITY_CONTRACT_MISSING`；CMDB / 企业自带工具不拦 |

最后一条的取舍很明确：**平台内置能力按严格标准校，企业自带工具不拦**。因为平台知道自己的内置工具叫什么，企业工具的命名它无从判断。

### 2.3 派生策略与交接

伙伴档案新增 `delegationPolicy`（随配置版本走审批）：

```jsonc
{
  "enabled": false,            // 默认关闭：不配置就不许派生
  "maxDepth": 1,               // 嵌套深度上限 1
  "maxConcurrent": 3,
  "inheritCapabilities": [],   // 允许传给子伙伴的能力白名单
  "allowedTargets": []         // 允许派生到的目标伙伴 ID 白名单（为空则不跨伙伴）
}
```

运行期派生（`internal/copilot/copilot_delegate.go`）的约束：子伙伴**上下文隔离**（不继承主对话历史）、**能力白名单裁剪**、拿不到 `agent` 工具（深度封顶）、只把结论回灌主上下文。

交接触发条件：

| 触发 | 判定 |
| --- | --- |
| `prohibited_action` | 工具被边界策略拒绝 |
| `tool_failure` | 同一工具连续失败 ≥ 2 次 |
| `user_request` | 用户显式要求转人工 |
| `boundary_exceeded` | 超出岗位职责边界 |

命中后（`internal/server/escalation.go`）：接管人取 `escalationOwner`（上岗闸门强制必填）→ 写 `sess["handoff"]` → 写操作被拦截（`E_SESSION_HANDOFF`）→ 审计留痕并计入 `runtime.handoffs24h`。

---

## 3. 关键调用链

### 3.1 从草稿到上岗

```mermaid
flowchart TB
    A["POST /api/partners\n创建草稿"] --> B["装配能力\nPOST /api/partners/{id}/configuration"]
    B --> C["提交配置版本\nConfigDrafts"]
    C --> D["配置版本审批\nPOST .../configuration-versions/{vid}/approve"]
    D --> E["applyEmployeeConfig\nConfigVersions → current"]
    E --> F["评测\nPOST /api/partners/{id}/evaluate"]
    F --> G["提交上岗\nPOST .../submit"]
    G --> H["上岗审批\nPOST .../approve"]
    H --> I["active"]

    A -.->|"校验"| A1["lifecycle=draft\n名称非空\n工作区范围"]
    B -.->|"闸门"| B1["validatePublishedCapabilitiesImpl\n未发布能力 → 拒绝"]
    D -.->|"闸门"| D1["admin + SoD\n提交人 ≠ 审批人"]
    F -.->|"闸门"| F1["ValidateEmployeeReleaseGates\n完整性 + 轨迹评分"]
    H -.->|"闸门"| H1["双签 + 会签\n高风险 → pending_countersign"]

    style D fill:#f7efe6
    style F fill:#f7efe6
    style H fill:#f7efe6
    style I fill:#f7efe6
```

### 3.2 关键环节细节

| 环节 | 位置与要点 |
| --- | --- |
| 创建草稿 | `internal/partners/handlers_contract.go:79` `createEmployee`：工作区访问 → `authHas(id, "agent.write")` → `name` 非空 → `apperr.DigitalPartnerInvalid`；组装 `lifecycle:"draft"` → `copilot.EnsureEmployeeCognitiveSkills` → `store.ApplyDefaultReplyModeRuntime` → append `Store.Employees` → `AppendAudit` → `Deps.PersistEmployeesLocked()` |
| 能力装配 | `internal/partners/handlers.go` 的 `configuration` 分支：auditor 禁写 → `ValidateEmployeeConfigurationBody` → 发布闸门 `validatePublishedCapabilitiesImpl` → 未装配已发布模型直接 `apperr.BadReq(apperr.DigitalPartnerBinding)`；落 `Store.ConfigVersions` / `Store.ConfigDrafts` |
| 配置版本审批 | 要求 `id.Role == "admin"`；**SoD**：`submittedById != id.ID`，否则 `apperr.SODSelfApproval`；写 `ConfigVersions` 状态为 `current` → `applyEmployeeConfig` → `delete(Store.ConfigDrafts, sub)` → `PersistCollection("employees", …)` → `AppendAudit` |
| 评测与上岗 | `evaluate` → `Deps.EmployeeEvaluateIncomplete(emp)` 判完整性；`release` → `Deps.ValidateEmployeeReleaseGates(emp)` + `Deps.ValidatePublishedCapabilities(emp)` |
| 上岗动作 | `internal/partners/handlers_actions.go:17` `employeeAction`（`submit:47` · `approve:73` · `reject:120` · `pause:132`）：submit / approve 先 `ValidatePublishedCapabilities`；approve 走 `RequireProductionDualApprovalFn` + `MaybeHoldForCountersign`（高风险 → `pending_countersign` 等第二签名人）；reject 检查 `release.approve` 与 SoD |
| 运行管理 | `POST /api/partners/{id}/lifecycle`；`deleteUnreleasedEmployeeLocked`（`handlers.go:341`）处理未发布伙伴的删除 |
| 运行证据 | `GET /api/partners/{id}/evidence` → `RealEmployeeEvidenceLocked`：读会话 / 任务 / 审计三类记录，按 `correlationId` 关联 |
| 模板采纳 | `POST /api/partner-templates` → 复制模板生成员工 → append `Store.TemplateAdoptions`（status=draft, adoptedBy, partnerId, workspaceId） |
| 概览计数 | `GET /api/partners/overview` → `employeeOverviewAligned`：统计 total / active / pending / anomalies / costToday |

### 3.3 能力目录聚合

`GET /api/partner-capability-catalog` 由 `capabilityCatalogAligned`（`capability_catalog.go:20`）实现，做法是：

1. 读模型 / 知识 / 技能 / 工作流 / 渠道各自 store 分片；
2. `mergeCatalogOptions` 合并去重；
3. **Web 渠道恒定可装配**（`ch-web`）；
4. 另附 `platformTools` 与 `runtimeTools` 两组清单。

内置工具随运行时一起提供，不需要岗位包安装，所以在已启用清单里看不到它们。

### 3.4 企业批量建岗的实际路径

接口是按单个伙伴设计的。企业要建几十个岗位时，靠一个一个点是不现实的。实际路径分三步。

**第一步：建一个样板岗位。** 完整走完创建草稿、装配能力、提交配置版本、审批、评测、上岗。这一步花的时间最长，但它产出的是**一份可复用的配置**，不是一个孤立的伙伴。

**第二步：把配置沉淀成模板。** 岗位模板的采纳机制（`POST /api/partner-templates`）做的是复制：模板被采纳时生成一个新的员工草稿，同时追加一条 `status=draft`、`adoptedBy`、`partnerId`、`workspaceId` 的采纳记录。

这条记录有两层用：

| 用途 | 说明 |
| --- | --- |
| 追溯 | 谁在什么时候把它变成了草稿 |
| 统计 | 有多少岗位是从同一个模板长出来的 |

**采纳记录留的是草稿这件事，本身就说明模板不等于在岗。** 复制出来的伙伴必须重新走配置审批、评测与上岗——因为引用的是哪个版本的资产、边界配得对不对，都要重新确认一次。模板省掉的是重复录入，省不掉审批。

**第三步：按部门复制并调整三处。** 复制出来的伙伴要改的只有三处：知识绑定、禁区、审批人。技能与流程一般不动，因为流程描述的是步骤与顺序，差异在知识与授权。

三步之外有两处企业容易踩的坑：

| 坑 | 后果 | 处置 |
| --- | --- | --- |
| 两道签字用同一个人 | 配置审批要求 admin 且提交人 ≠ 审批人，上岗审批还要双签，两道加起来至少两个互不隶属的人 | 排期时先确认双人覆盖 |
| 复制后忘了改禁区 | 新岗位带着上一个部门的边界在跑 | 复制时把禁区列进必填清单 |

第二道坑的成因值得多说一句：禁区在配置里是四项必填之一，填过一次的配置复制过去时它**不是空的**。平台不会因为「这项有值」就认为它是对的。企业需要在流程上把「复核禁区」列为复制后的必做动作，而不是指望配置校验替它做。

---

## 4. 界面与操作路径

### 4.1 目录页与详情页

| 页面 | 组件 | 用途 |
| --- | --- | --- |
| 目录页 | `PartnersPage.tsx` | 伙伴列表，5 个 Tab |
| 创建页 | `PartnerCreatePage` | 新建岗位草稿 |
| 详情页 | `PartnerDetailPage` | 单个伙伴的完整视图 |

目录页同时调 `GET /api/partners`（列表）与 `GET /api/partners/overview`（计数），顶部的能力目录数据由 `hooks/usePartnerBuiltinToolNames.ts` 提供。

### 4.2 详情页的六个面板

`PartnersTab.{RoleSetup,Detail,Capability,Release,Operations,Onboarding}` 六个面板分工：

| 面板 | 承担 |
| --- | --- |
| RoleSetup | 岗位身份、职责与禁区 |
| Capability | 能力装配与能力契约 |
| Onboarding | 配置版本提交与审批 |
| Detail | 档案详情、运行轨迹 |
| Release | 上岗审批与版本 |
| Operations | 生命周期切换、运行管理 |

### 4.3 上岗流程

从界面看，一次上岗是：岗位设置 → 装配能力 → 提交配置版本 → 他人审批配置 → 评测 → 提交上岗 → 审批上岗 → 进入协作页可选。

发布弹窗在 `PartnersModals.publish.tsx`，未发布伙伴的删除在 `PartnersDelete.tsx`。

---

## 5. 接口与落库

### 5.1 接口清单

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/partners` | 伙伴列表 |
| `GET /api/partners/overview` | 计数投影（total / active / pending / anomalies / costToday） |
| `POST /api/partners` | 创建草稿 |
| `GET /api/partner-capability-catalog` | 能力目录聚合 |
| `POST /api/partners/{id}/configuration` | 能力装配 |
| `POST /api/partners/{id}/configuration-versions/{vid}/approve` | 配置版本审批 |
| `POST /api/partners/{id}/evaluate` | 评测 |
| `POST /api/partners/{id}/release` · `/release/withdraw` | 上岗 / 撤回 |
| `POST /api/partners/{id}/submit|approve|reject|pause` | 上岗审批动作 |
| `POST /api/partners/{id}/lifecycle` | 生命周期切换 |
| `GET /api/partners/{id}/evidence` | 运行证据 |
| `POST /api/partner-templates` | 模板采纳 |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
| --- | --- | --- |
| `Employees` | `employees` | `platform.kv_documents`（**串行化写**） |
| `TemplateAdoptions` | `template_adoptions` | `platform.kv_documents` |
| `ConfigVersions` | `config_versions` | `platform.kv_documents` |
| `EmployeeTemplates` | — | 内存种子 |
| `ConfigDrafts` | — | 内存草稿 |

`employees` 集合有专属串行化 hook（`internal/apprun/run.go:195`），所有写 `employees` 的 goroutine 共用一把 mutex，避免并发 DELETE-all + INSERT 把已删行复活。

---

## 6. 关键机制详解

### 6.1 能力只引用已发布版本

| 环节 | 表现 |
| --- | --- |
| 装配时 | `validatePublishedCapabilitiesImpl` 校验每个能力引用的版本状态；未装配已发布模型 → `apperr.BadReq(apperr.DigitalPartnerBinding)` |
| 提交上岗时 | `ValidatePublishedCapabilities(emp)` 再查一次 |
| 审批时 | submit / approve 前同样先过这一关 |
| 运行时 | 能力目录本身可能走 peer HTTP 聚合，但**引用**始终指向已发布版本 |

同一道校验在三个时点重复出现，是因为它校验的是**状态**而不是**事件**：从装配到上岗可能隔了很久，期间被引用的资产状态可能变了（被下线、被撤回）。

### 6.2 配置版本与 SoD 审批

配置不是直接改在伙伴身上的，而是走「草稿 → 版本 → 审批 → 生效」：

```text
配置提交 → ConfigDrafts（内存草稿）
审批通过 → ConfigVersions 状态置 current → applyEmployeeConfig → 删除草稿
```

审批的两个条件：必须是 `admin`；**提交人 ≠ 审批人**（SoD），否则 `E_SOD_SELF_APPROVAL`。

这套流程让「谁改了什么」有明确的责任人，也让 `delegationPolicy` 这类安全相关配置有独立的审批留痕。

### 6.3 轨迹评分取代写死分数

`evaluate` 不再写死 `score: 93.5 / 68.0`，改为按伙伴的**真实运行轨迹**评分：

```text
score = 100 − 15×工具失败 − 10×挂起审批 − 20×越界 − 1×超长路径   （通过线 85）
```

结果落 `evaluation.trajectory`（含 `turns` / `toolCalls` / `failures` / `awaiting` / `escalations` / `violations`），伙伴载荷的 `trajectory` 字段同步投影。

**没有真实回合就没有分数**：`status` 取 `unknown`，评测只保留结构性部分。

三个扣分项的量级差异也是有讲究的：越界扣 20 分（最重），工具失败扣 15 分，挂起审批扣 10 分，超长路径扣 1 分。挂起审批扣分意味着「频繁需要人批准」本身就是一个质量信号——伙伴不是不能用，而是还不够自治。

---

## 7. 护栏与异常处理

### 7.1 上岗闸门

| 闸门 | 检查 |
| --- | --- |
| 完整性 | `EmployeeEvaluateIncomplete` |
| 发布闸门 | `ValidateEmployeeReleaseGates` |
| 已发布能力 | `ValidatePublishedCapabilities` |
| 能力契约 | `EmployeeContractIssues`：内置能力拼写错误拒绝上岗（`E_CAPABILITY_CONTRACT_MISSING`） |
| 交接责任人 | `escalationOwner` 强制必填 |
| 派生策略 | `delegationPolicy` 随配置版本审批，默认关闭 |

### 7.2 双签与会签

| 机制 | 表现 |
| --- | --- |
| 双签 | `RequireProductionDualApprovalFn`：生产态提交人与审批人相同时拒绝 |
| 会签 | `MaybeHoldForCountersign`：高风险时状态置 `pending_countersign`，等第二签名人；同一人二次签 → `SODSelfApproval` |

`release` 字段本身就记录了上岗留痕：`status` / `releasedAt` / `requestedById` / `approverId`——谁提的、谁批的、什么时候上的岗，全部可查。

### 7.3 错误码

`E_DIGITAL_PARTNER_UNPUBLISHED_CAPABILITY` · `E_DIGITAL_PARTNER_CONFIGURATION_REQUIRED` · `E_DIGITAL_PARTNER_CAPABILITY_REQUIRED` · `E_DIGITAL_PARTNER_PUBLISH_FORBIDDEN` · `E_SOD_SELF_APPROVAL` · `E_COUNTERSIGN_REQUIRED` · `E_RELEASE_APPROVE_FORBIDDEN` · `E_DIGITAL_PARTNER_EVALUATION_REQUIRED` · `E_CAPABILITY_CONTRACT_MISSING` · `E_SESSION_HANDOFF` · `E_ROLE_FORBIDDEN` · `E_WORKSPACE_SCOPE` / `E_WORKSPACE_NOT_FOUND`。

---

## 8. 量化指标

### 8.1 伙伴级指标

| 指标 | 口径 |
| --- | --- |
| 伙伴计数 | total / active / pending / anomalies / costToday |
| 24 小时活动 | `runtime.calls24h` |
| 成功率 | `runtime.successRate` |
| 时延 | `runtime.p95Ms` |
| 今日成本 | `runtime.costToday` |
| 交接次数 | `runtime.handoffs24h`（命中边界或工具连续失败时计入） |
| 异常 | `runtime.anomalies` |
| 评测分 | `evaluation.score` 与 `evaluation.trajectory` |
| 上岗留痕 | `release.status` / `releasedAt` / `requestedById` / `approverId` |

### 8.2 规模口径

| 项 | 口径 |
| --- | --- |
| 后端 façade 规模 | `internal/partners/` 约 2.5 千行 |
| 档案字段组 | 11 组（身份 / 版本 / 职责 / 禁区 / 能力 / 边界 / 记忆策略 / 运行态 / 评测 / 上岗） |
| 能力目录分组 | 5 个能力域 + `platformTools` + `runtimeTools` + 常驻 `ch-web` 渠道 |
| 边界模式 | 4 种 |
| 契约字段 | 入参 schema · 产物类型 · 是否需审批 · 执行模式 |
| 派生上限 | 深度 1 · 并发 3 · 两级白名单 |
| 交接触发 | 4 种 |
| 轨迹评分项 | 4 项扣分因子 + 通过线 85 |
| 落库集合 | 3 个（另有 2 个内存态） |

---

## 9. 与其它模块的关系

### 9.1 依赖矩阵

| 方向 | 模块 | 关系 |
| --- | --- | --- |
| 依赖 | M07 / M08 / M09 / M10 / M11 | 只引用它们的已发布版本 |
| 依赖 | M13 访问控制 | 发布审批、SoD |
| 依赖 | M14 持续验证 | 运行期零信任与交接 |
| 依赖 | M15 审计中心 | 上线、下线、调用的留痕 |
| 被依赖 | M02 专家协作 | 协作页选用的在岗伙伴 |
| 被依赖 | M06 工作流程 | 流程装配伙伴能力 |
| 被依赖 | M01 运营总览 | 在岗 KPI 与运行态投影 |
| 被依赖 | M16 | 能力契约 / 派生 / 交接 / 轨迹评估 |

### 9.2 生命周期状态机

```mermaid
stateDiagram-v2
    [*] --> draft : 创建
    draft --> draft : 修改配置（写 ConfigDrafts）
    draft --> draft : 配置版本审批通过
    draft --> pending : submit 上岗申请
    pending --> pending_countersign : 高风险 · 等待第二签名人
    pending_countersign --> active : approve
    pending --> active : approve
    pending --> draft : reject
    active --> paused : pause
    paused --> active : 恢复
    active --> draft : release/withdraw 撤回
    draft --> [*] : 删除（未发布伙伴）

    note right of active
        只有 active 的伙伴
        才在协作页可见
    end note
```

---

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做能力实现：只引用已发布的模型、知识、技能、流程 | M07 / M08 / M09 / M06 | 能力下线后伙伴不自动降级，要等下一次装配或提交 |
| 不做运行期拦截：边界定义在档案里，拦不拦在执行层 | M16 深度智能体编排 | 档案写得再细，也挡不住执行层不查 |
| 不做审批实现：上岗、会签都复用同一份双签 | M13 访问控制 | 审批语义要改，改动落在别的模块 |
| 不做用量归集：调用次数与成本不从伙伴侧统计 | M01 运营总览 | 伙伴页看不到自己花多少钱，要回首页看 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 三处重复校验 | 装配、提交、审批各校验一次「已发布」 | 校验的是状态不是事件，中间被撤回也能通过已完成的步骤 |
| 目录聚合三层 | peer 聚合 + 本地兜底 + merge | split 部署下的排序与去重依赖三者口径一致 |
| 评测与上岗分离 | 分数过了通过线也不等于能上岗 | 缺留痕、缺契约同样会被闸门拒绝，两套判据要同时看 |
| 字段是投影 | `delegationPolicy`、`capabilityContracts` 在档案里只读 | 在伙伴详情页改不了定义，得去编排层 |

「三处重复校验」在别的系统里通常是坏味道，在这里是承认现实：能力可以在任何时刻被撤回，而校验只能发生在动作点上。**与其把校验集中成一处再担心它漏掉状态变化，不如在每次需要的地方都问一遍。**

### 10.3 阅读导航

下一章进入 **模块 07 · 工作流程**，讲确定性路径：模板体系、画布编排、试运行与发布为技能，以及流程与伙伴之间的分工边界。

相关阅读：

- [企智搭 · 数字伙伴产品设计手记](/categories/digital-partner/)
- [业务 06 · 岗位数字伙伴](/2026/12/03/partner-06-digital-partner/)——岗位边界与版本化的业务视角
- [模块 02 · 运营总览](/2026/12/05/partner-15-ops-overview/)——在岗伙伴在首页怎么被计量

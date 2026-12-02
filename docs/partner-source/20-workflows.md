# 模块 07 · 工作流程

> 本章拆解工作流程这条确定性路径：模板分几层、画布上的草稿与发布态怎么分、试运行时 sidecar 没起会怎样，以及流程怎么变成伙伴可以引用的技能。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 流程解决什么、两种执行形态、角色可见性 | 3 节 |
| 2 | 核心概念与数据模型 | 流程定义、模板三层体系、运行与技能 | 3 节 |
| 3 | 关键调用链 | 画布与校验、发布与试运行、发布为技能 | 3 节 |
| 4 | 界面与操作路径 | 五个 Tab、AI 辅助编排、流程路径 | 3 节 |
| 5 | 接口与落库 | 接口清单、持久化集合 | 2 节 |
| 6 | 关键机制详解 | 流程与 Agent 的分工、Temporal 可选、sidecar 探测 | 3 节 |
| 7 | 护栏与异常处理 | 发布护栏、版本与回滚、错误码 | 3 节 |
| 8 | 量化指标 | 流程级指标与规模口径 | 2 节 |
| 9 | 与其它模块的关系 | 依赖矩阵与生命周期 | 2 节 |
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

流程模块的复杂度不在画布，而在**三套状态之间的转换**：草稿 → 已发布 → 流程技能。第 3 章按这三次转换讲，第 6.1 节说明它和伙伴（Agent）的分工。

---

## 1. 模块定位与边界

### 1.1 流程解决什么问题

工作流程（M06，路由 `/workflows`）把**确定性路径**画出来，并沉淀为可被引用的流程技能。

| 场景特征 | 归属 |
| --- | --- |
| 步骤固定、判据明确、每一步都要留痕 | 流程 |
| 需要判断、探索、措辞要临场定 | 伙伴（Agent） |
| 两者都有 | 流程节点里调伙伴，伙伴在流程外自由对话 |

流程的价值在于**可复述**：同一个报销预检跑一百次，路径和留痕都一样；交给 Agent 每次都可能有微小的差别。

### 1.2 两种执行形态

| 形态 | 实现 | 适用 |
| --- | --- | --- |
| 进程内本地引擎 | `internal/qzdaworkflow/engine.go:63` `StartTrialLocal` | 默认形态；本机联调 / SME |
| Temporal | `internal/qzdaworkflow/temporal.go:17` `StartTrialTemporal` | 需要分布式持久化执行时按需接入 |

Temporal 是**可选依赖**。设置 `QZDA_TEMPORAL_HOST` 后走 Temporal；不可达时按 `temporalFailClosed()` 决定是失败还是回退本地。

需要强调一句：本地引擎**不是分布式持久化执行**。它能做本地编排，但没有 Temporal 的历史重放与故障恢复能力。

### 1.3 角色可见性

| 角色 | 能做什么 |
| --- | --- |
| admin | 建流程、编排画布、发布、发布为技能 |
| user | 建自己的流程与模板（`wft-user-*`） |
| auditor | 默认落在 **versions** Tab——只读核查视图，看版本 Diff |

把 `auditor` 默认落在版本 Diff 页而不是编辑页，是一个有意的默认值设计：审计员进来第一眼看到的是「改了什么」，而不是「能改什么」。

---

## 2. 核心概念与数据模型

### 2.1 流程定义与画布

一条流程记录由状态、版本与图组成：

| 字段 | 含义 |
| --- | --- |
| `status` | `draft` / `active` |
| `version` | 版本号，新建时为 `0.1.0` |
| `graph` | 画布内容：节点与边 |
| `lifecycleStatus` | 发布态标记（`published` 等） |

画布的编辑动作是 `PUT /api/workflows/{id}/draft`，做法是**浅合并 body 到既有流程，不覆盖只读字段**——只读字段由后端维护，前端不能通过提交整个对象改掉它们。

### 2.2 模板三层体系

平台出厂装载 21 个流程模板（`EnsureBuiltinWorkflowsReady`），分三层：

| 层 | 数量 | 标识 | 说明 |
| --- | --- | --- | --- |
| 办公通用 Certified | 11 | `wf.office.*` | 部门键 `office`；控制台默认筛这一层 |
| 部门 Certified | 9 | — | 部门级模板 |
| 高级库 | 1 | — | IT 高级库模板 |
| 个人创建 | 随用户增长 | `wft-user-*` | 用户自建模板，支持存为模板与删除 |

控制台「工作流程 → 流程模板」按**平台内置 / 个人创建**分栏，部门筛默认**办公通用**；选「全部」时统一平铺 + 分页。模板卡片上展示的配套知识 / 技能标签来自场景三联。

### 2.3 运行与技能

| 对象 | 含义 |
| --- | --- |
| `WorkflowRuns` | 每次试运行或执行的一条运行记录 |
| `WorkflowSkills` | 发布为技能后的流程能力，伙伴可以引用 |
| `WorkflowVersions` | 版本快照，供 Diff 与回滚 |
| `OrchestrationSessions` | AI 辅助编排会话（内存态） |

**流程与技能是两个对象**：流程是定义，技能是它的可引用形态。伙伴装配的是技能，不是流程本身。

### 2.4 模板在企业里怎么长

模板体系在企业里会经历一个可预测的生长过程，每个阶段的形态不同：

| 阶段 | 模板构成 | 典型问题 |
| --- | --- | --- |
| 试点 | 少量个人模板 + 少量部门模板 | 有人开始造重复的流程 |
| 部门落地 | 部门 Certified 模板增多，个人模板仍多 | 同一件事两三个版本并存 |
| 扩面 | 部门模板成为主力，个人模板被收编 | 谁该改、谁该批说不清 |
| 常态 | 模板按场景归档，有 owner 与版本 | 模板退役没人做 |

第二行是最容易出问题的阶段。个人模板与部门模板并存时，**同一件事有两条路径**，而两条路径的审批与留痕不一样。选错一条就会绕开该有的审批。

平台侧给的分层是一个约束：**部门 Certified 模板可以被别的岗位引用，个人模板只属于个人。** 这条约束的实际效果是把「能被别人用的流程」这件事变成一次显式的认证动作——要成为 Certified，就要有人对它负责。

第三行之后要做的事只有一件：**确定谁能改 Certified 模板。** 模板被多个岗位引用时，改它等于改所有引用者。这与 模块 06 里「复制之后要改三处」是同一件事的另一面——复制是分开改，模板是集中改。

企业要避免的最后一件事是**模板只增不减**。平台提供了版本快照与回滚，但没有提供「这个模板还有用吗」的判断。模板退役属于流程治理，和场景退役是一件事的两面（见 业务 07）。

---

## 3. 关键调用链

### 3.1 画布编排与校验

| 环节 | 位置 |
| --- | --- |
| 前端 | `useWorkflowsController.ts:178` → `PUT /api/workflows/{id}/draft` · `:164` → `POST /api/workflows/{id}/validate` |
| Handler | `internal/workflows/handlers.go:79` `workflowByID` 的 `draft` / `validate` 分支 |
| 校验 | `draft` 浅合并 body 到既有流程，不覆盖只读字段；`validate` 返回 `{ok:true, issues:[]}`，发布前的门禁在 publish 分支一并执行 |
| 落库 | 写 `Store.Workflows` → `PersistCollection("workflows", …)` |

`validate` 与 `publish` 的分工值得留意：校验是**即时的、无副作用的**，可以在画布上随手点；发布是**有门禁的**，走策略引擎。所以校验通过不代表能发布。

### 3.2 发布与试运行

| 环节 | 位置 |
| --- | --- |
| 前端 | `useWorkflowsController.ts:181` → `POST /api/workflows/{id}/publish`；`:171` → `POST /api/workflows/{id}/run`；`WorkflowsTab.Runs.tsx:38` → `POST /api/workflows/{id}/runs/{rid}/retry` |
| Handler | `internal/workflows/handlers.go:79` 的 `publish` 分支；`internal/workflows/handlers_runs.go:25` `runWorkflow` |
| 校验 | publish 走 `Deps.EvaluateWriteLocked(r, "workflow", "publish", policy.Input{…})`；run 要求 `auth.Has(id, "workflow.execute")` |
| 执行 | `Deps.StartTrial(ctx, runID, wfID)` → `internal/qzdaworkflow/engine.go:55`；本地 `StartTrialLocal` / Temporal `StartTrialTemporal` |
| 落库 | append `Store.WorkflowRuns` → 若 `publishSkill=true && status=succeeded` 则自动 `publishWorkflowAsSkillLocked`（`handlers_skills.go:261`）→ `Persist("workflow_runs")` + `Persist("workflow_skills")` + `Deps.PersistSkills()` → `AppendAudit` |

发布这一行的落库路径有点绕：`PersistCollection("policy_versions")` 类路径承载版本快照，`Store.WorkflowVersions` 是快照的实际存放处。它与模型服务的路由策略快照走的是同一类持久化通道——版本快照在平台里是一等公民，不是附属字段。

### 3.3 发布为流程技能

| 环节 | 位置 |
| --- | --- |
| 前端 | `useWorkflowsController.ts:225` → `POST /api/workflows/{id}/publish-as-skill`；`SkillsTab.Packages.tsx:263` → `POST /api/workflow-skills/{id}/publish` |
| Handler | `internal/workflows/handlers_skills.go:57` `publishWorkflowSkill` · `:134` `bindWorkflowCapability` |
| 校验 | `Deps.RequireSkillWrite` → 校验 workspace（`E_WORKSPACE_SCOPE`）→ 已发布直接返回 → 生产环境仅允许从 `pending_approval` 发布 → `Deps.RequireProductionDualApproval` → `Deps.MaybeHoldForCountersign`（→ `pending_countersign`） |
| 落库 | 置 `status=published` / `lifecycleStatus=enabled` → `enableWorkflowSkillCatalogLocked` → `Persist("workflow_skills")` + `Deps.ApplyWorkflowSkillCatalog` |

这条链路的关键在于它复用了**技能中心**（M09）的发布语义：流程技能和普通技能走同一套 `RequireSkillWrite`、同一套双签与 SoD。「流程可以被发布成技能」因此不是另开一条特权通道，而是流程接入技能中心这个已有体系。

### 3.4 版本与模板

| 能力 | 路径 | 落点 |
| --- | --- | --- |
| 版本列表 | `GET /api/workflows/{id}/versions` | `Store.WorkflowVersions` |
| 回滚 | `POST /api/workflows/{id}/rollback` | `Store.WorkflowVersions` → `PersistCollection("workflows")` |
| 版本 Diff | 前端计算 | `version-diff.ts` |
| 模板列表 / 创建 / 删除 | `GET/POST/DELETE /api/workflow-templates` | `handlers_templates.go:235` / `:301` / `:425`；`Store.WorkflowTpls` → `workflow_templates` |

---

## 4. 界面与操作路径

### 4.1 五个 Tab

| Tab key | 能力 |
| --- | --- |
| `templates` | **平台内置**（办公通用 `wf.office.*` + 部门模板）与**个人创建**（`wft-user-*`）；默认筛「办公通用」 |
| `canvas` | React Flow 画布编排 |
| `publishSkill` | 受控发布为流程技能，进入技能中心 |
| `history` | 运行记录 |
| `versions` | 版本 Diff（只读核查视图，`auditor` 默认落此） |

主数据层是 `useWorkflowsController.ts`；画布页是 `WorkflowStudioPage`（React Flow）；模板预览是 `WorkflowTemplatePreviewPage`。

### 4.2 AI 辅助编排会话

`WorkflowOrchestrationSessionPage` 提供一条「用自然语言生成流程」的入口，落到 `internal/workflows/orchestration.go:16` `orchestrationRoute`：

| 动作 | 落点 |
| --- | --- |
| 加文档 | `orchAddDocumentLocked`（`:181`） |
| 加消息 | `orchAddMessageLocked`（`:220`） |
| 生成 | `orchGenerateLocked`（`:250`） |
| 应用 | `orchApplyLocked`（`:283`） |
| 检索 | `orchRetrieveLocked`（`:327`） |
| 提议模板 | `orchProposeTemplateLocked`（`:358`） |

注意「生成」与「应用」是**两个动作**：AI 生成的结果不会直接覆盖画布，而是先落到会话里，用户确认后才 `apply` 到流程草稿上。生成记录落在 `Store.WorkflowGens`。

### 4.3 流程路径

```mermaid
flowchart TB
    A["模板 templates\n平台内置 / 个人创建"] --> B["画布 canvas\nPUT .../draft"]
    B --> C["校验 validate\n返回 issues"]
    C -->|"通过"| D["发布 publish\n走策略引擎"]
    C -->|"不通过"| B
    D --> E["试运行 run\nStartTrial"]
    E --> F{"publishSkill 且成功?"}
    F -->|"是"| G["发布为流程技能\nworkflow_skills"]
    F -->|"否"| H["运行记录 history"]
    E --> H
    G --> I["技能中心 M09"]
    I --> J["伙伴装配引用"]
    B --> K["版本快照\nversions"]

    style D fill:#f7efe6
    style G fill:#f7efe6
    style J fill:#f7efe6
```

---

## 5. 接口与落库

### 5.1 接口清单

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/workflows` · `GET /api/workflows/{id}` | 流程列表与详情 |
| `POST /api/workflows` | 创建流程（`status=draft` · `version=0.1.0`） |
| `PUT /api/workflows/{id}/draft` | 画布草稿保存 |
| `POST /api/workflows/{id}/validate` | 画布校验 |
| `POST /api/workflows/{id}/publish` | 发布流程 |
| `POST /api/workflows/{id}/run` | 试运行 |
| `POST /api/workflows/{id}/runs/{rid}/retry` | 重跑 |
| `GET /api/workflows/{id}/versions` · `POST .../rollback` | 版本与回滚 |
| `POST /api/workflows/{id}/publish-as-skill` · `POST /api/workflow-skills/{id}/publish` | 发布为技能 |
| `GET/POST/DELETE /api/workflow-templates` | 流程模板 |
| `/api/workflows/orchestration-sessions` | AI 辅助编排会话 |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
| --- | --- | --- |
| `Workflows` | `workflows` | `platform.kv_documents` |
| `WorkflowRuns` | `workflow_runs` | `platform.kv_documents` |
| `WorkflowSkills` | `workflow_skills` | `platform.kv_documents` |
| `WorkflowTpls` | `workflow_templates` | `platform.kv_documents` |
| `WorkflowVersions` | — | 随 `workflows` 快照 |
| `WorkflowGens` | — | 随生成记录 |
| `OrchestrationSessions` | — | 内存态 |

---

## 6. 关键机制详解

### 6.1 流程与 Agent 的分工

两者不是竞争关系，而是**同一件活的两种切法**：

| 判据 | 交给流程 | 交给 Agent |
| --- | --- | --- |
| 步骤是否固定 | 是 | 否 |
| 判据是否可写成规则 | 是 | 否 |
| 是否每次都要留痕 | 是 | 部分 |
| 措辞是否需要临场定 | 否 | 是 |
| 失败是否必须可重放 | 是 | 否 |

流程发布为技能后，伙伴在协作页调用它——伙伴负责判断「该不该用这条流程」，流程负责「按既定步骤做完」。

### 6.2 Temporal 可选与 fail-closed

| 情形 | 行为 |
| --- | --- |
| 未设 `QZDA_TEMPORAL_HOST` | 走进程内本地引擎 |
| 已设但不可达 | 由 `temporalFailClosed()` 决定失败或回退本地 |
| 本地引擎 | 能编排，但**不是分布式持久化执行** |

选择哪种引擎不是重点，**形态切换不改变接口**：同一个 `StartTrial` 入口，两种实现。切换执行引擎不应该让上游模块改代码。

### 6.3 试运行时的 sidecar 探测

`CallTrialActivities`（`internal/qzdaworkflow/activities.go:16`）在试运行时探测 `QZDA_AGENT_RUNTIME_URL` 与 `QZDA_RAG_URL` 的 `/healthz`，产出 `runtime_invoke` 步骤，状态取值为：

| 取值 | 含义 |
| --- | --- |
| `ok` | sidecar 可用并被调用 |
| `fallback` | 不可用但走了降级路径 |
| `skipped` | 该步骤不需要运行时 |

两个 sidecar 未起时**流程仍可跑**，只是相关步骤被标记为 `skipped`。这和 M02 的 RAG 降级是同一套思路：不因为可选依赖不可用就整条路径失败，但**降级这件事必须写在结果里**，不能默默当成成功。

---

## 7. 护栏与异常处理

### 7.1 发布护栏

| 护栏 | 表现 |
| --- | --- |
| 写路径策略闸 | `EvaluateWriteLocked(r, "workflow", "publish", …)`，走统一策略引擎 |
| 执行权限 | `workflow.execute` 才能试运行 |
| 技能写权限 | `RequireSkillWrite` 才能发布为技能 |
| 生产双签 | `RequireProductionDualApproval` + `MaybeHoldForCountersign` → `pending_countersign` |
| 发布来源限制 | 生产环境仅允许从 `pending_approval` 发布 |

### 7.2 版本与回滚

版本快照随流程一起持久化，回滚就是回到某个快照。Diff 在前端 `version-diff.ts` 计算——这意味着**服务端不需要为 Diff 单独维护一份结构**，只要保证快照完整，前端就能算出差异。

### 7.3 错误码

`E_RUNTIME_UNAVAILABLE`（执行面不可用）· `E_ROLE_FORBIDDEN`（缺技能写权限）· `E_WORKSPACE_SCOPE`（跨工作区）· 以及流程写路径通用的 `E_BAD_REQUEST` / `E_NOT_FOUND` / `E_CONFLICT`。

---

## 8. 量化指标

### 8.1 流程级指标

| 指标 | 口径 |
| --- | --- |
| 流程状态 | `draft` / `active` |
| 生命周期状态 | `lifecycleStatus=published` 等发布态标记 |
| 版本 | `version` 字段（新建为 `0.1.0`） |
| 运行结果 | `status=succeeded` 等，是自动发布为技能的触发条件 |
| 校验结果 | `{ok, issues[]}`，issues 为空才算通过 |
| 技能可引用性 | `workflow_skills` 的 `status=published` / `lifecycleStatus=enabled` |
| 运行时探测 | `runtime_invoke` 步骤的 `ok` / `fallback` / `skipped` |

### 8.2 规模口径

| 项 | 口径 |
| --- | --- |
| 出厂模板 | 21 个（办公通用 Certified 11 + 部门 Certified 9 + 高级库 1） |
| 流程 Tab | 5 个 |
| AI 编排动作 | 6 个 |
| 执行形态 | 2 种（本地引擎 / Temporal） |
| sidecar 探测目标 | 2 个（agent runtime / rag） |
| 探测状态取值 | 3 种（ok / fallback / skipped） |
| 落库集合 | 4 个（另有 3 个随快照或内存态） |

---

## 9. 与其它模块的关系

### 9.1 依赖矩阵

| 方向 | 模块 | 关系 |
| --- | --- | --- |
| 依赖 | M08 知识中心 | 流程内检索 |
| 依赖 | M07 模型服务 | 生成与推理 |
| 依赖 | M09 技能中心 | 发布为流程技能，进入技能商店 |
| 被依赖 | M05 数字伙伴 | 伙伴装配流程能力 |
| 被依赖 | M03 任务中心 | 流程实例产生任务 |
| 被依赖 | M02 专家协作 | 协作页可调用流程技能 |

### 9.2 生命周期

```mermaid
stateDiagram-v2
    [*] --> draft : 创建（version 0.1.0）
    draft --> draft : 保存草稿 / AI 应用
    draft --> active : publish（策略引擎放行）
    active --> active : 试运行（写 workflow_runs）
    active --> skill : publish-as-skill（双签通过）
    active --> draft : rollback 到旧快照
    skill --> skill : 伙伴引用后被调用
    draft --> [*] : 删除

    note right of skill
        流程与技能是两个对象
        伙伴引用的是技能
    end note
```

---

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做判断：流程只走确定性路径 | 伙伴与协作回合 | 需要临场判断的环节要么改写流程，要么整段交给伙伴 |
| 不做持久化执行（默认） | Temporal（可选） | 本地引擎跑完即止，进程崩溃后没有续跑 |
| 不做模型调用：步骤里要推理就往外调 | M07 模型服务 | 流程的耗时分布被推理调用主导，优化点不在流程本身 |
| 不做技能执行：发布成技能后仍由沙箱跑 | M09 技能中心 | 流程调试与技能调试是两套入口 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| Temporal 是可选依赖 | 没配置时静默走本地引擎 | 两种引擎共用同一个入口，排障前要先确认部署形态 |
| 试运行会静默降级 | sidecar 未起时步骤标记 `skipped` | 流程显示成功，但那一跳根本没跑 |
| 浅合并保存 | 只提交改动字段 | 保存草稿删不掉字段，要删只能改结构 |
| 生成与应用是两步 | AI 辅助编排先出结果再应用 | 生成完没点应用，等于什么都没发生 |

试运行的 `skipped` 是最容易被误读的一处：它和 `ok` 一样不阻断流程，只在步骤结果里留一个词。**一个「没跑但没失败」的步骤，比一个失败的步骤更需要被看见。**

### 10.3 阅读导航

下一章进入 **模块 08 · 模型服务**，讲五中心的第一个：供应商接入、路由发布与回滚、故障演练与模型审计。流程的每一步推理，最终都要落到这一层。

相关阅读：

- [企智搭 · 数字伙伴产品设计手记](/categories/digital-partner/)
- [业务 10 · 确定性路径](/2026/12/04/partner-10-deterministic-workflow/)——流程与 Agent 的分工的业务视角
- [模块 06 · 数字伙伴](/2026/12/06/partner-19-partner-module/)——伙伴如何引用流程技能

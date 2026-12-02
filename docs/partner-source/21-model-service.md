# 模块 08 · 模型服务

> 本章拆解五中心的第一个：供应商怎么接入、凭据怎么落库、路由策略怎么发布与回滚，以及故障切换演练如何在真出事之前先跑一遍。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 模型服务管什么、编号提示、角色可见性 | 3 节 |
| 2 | 核心概念与数据模型 | 供应商与模型、路由策略与版本、凭据与地域 | 3 节 |
| 3 | 关键调用链 | 供应商接入、路由策略、真实推理调用 | 3 节 |
| 4 | 界面与操作路径 | 三个 Tab、供应商表单、接入路径 | 3 节 |
| 5 | 接口与落库 | 接口清单、持久化集合 | 2 节 |
| 6 | 关键机制详解 | 路由发布与回滚、故障演练、SSRF 与凭据 | 3 节 |
| 7 | 护栏与异常处理 | 预算闸与限流、受限数据出口、错误码 | 3 节 |
| 8 | 量化指标 | 模型级指标与规模口径 | 2 节 |
| 9 | 与其它模块的关系 | 依赖矩阵与路由链路 | 2 节 |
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

模型服务在产品形态上像「配置页」，实际上它是**整个平台的推理出口**——所有伙伴、所有流程、所有协作回合的模型调用都从这里出去。本章第 3.3 节与第 7 章是重点。

---

## 1. 模块定位与边界

### 1.1 模型服务管什么

模型服务（M07，路由 `/models`）是五中心里最靠底层的一个，管五件事：

| 职责 | 落地 |
| --- | --- |
| 供应商接入 | 凭据引用、连通性校验、模型发现 |
| 路由策略 | 按策略把请求路由到具体模型，含版本与降级链 |
| 发布与回滚 | 策略草稿 → 校验 → 发布 → 回滚 |
| 故障演练 | 故障切换演练，验证降级链是否真的能接管 |
| 模型审计 | 接入、校验、发布、回滚、退役与演练结果的追溯 |

### 1.2 一个编号提示

`internal/models` 的包注释里仍写着「**M08 模型中心**」——这是 M07 / M08 换号前的历史遗留。**模块号以 `docs/` 目录与 `role-nav.ts` 为准**：

| 包 | 包注释写的 | 实际产品编号 |
| --- | --- | --- |
| `internal/models` | M08 模型中心 | **M07 模型服务** |
| `internal/knowledge` | M07 知识中心 | **M08 知识中心** |
| `internal/memory` | M07 记忆中心 | **M10 记忆中心** |
| `internal/skills` | M09 技能中心 | M09 技能中心 ✓ |

跨模块底座专门列了这条对照表。读代码时看到包注释与模块号对不上，先查这张表，别按包注释推断架构。

### 1.3 角色可见性

模型服务是 **admin 专属**模块：供应商接入、路由发布、凭据管理都属于平台级操作，普通 `user` 与 `auditor` 不进入这一层。

---

## 2. 核心概念与数据模型

### 2.1 供应商与模型

| 对象 | 含义 |
| --- | --- |
| 模型供应商 | 一个模型服务方：名称、接入地址、凭据、地域、状态 |
| 模型 | 供应商下的具体模型，有可用状态 |
| 路由 | 从请求到具体模型的映射（`ModelRoutes`，内存态） |

供应商被停用时（`disable`），供应商 `status="disabled"`，其下模型一并置 `status="unavailable"`——**状态向下传导**，避免路由到一台已经关掉的机器。

### 2.2 路由策略与版本

| 字段 | 含义 |
| --- | --- |
| 策略草稿 | `PATCH /api/model-routing/policies/{id}/draft` |
| 路由链 | 首选模型与降级链 |
| `dataScope` | 数据范围，含 `restricted` |
| `egressAllowed` | 是否允许外部出口 |
| 版本快照 | `PolicyVersions` → `policy_versions` |

策略有明确的状态机：草稿 → 校验 → 发布 → 停用 / 回滚。**已发布的策略受依赖保护**——有伙伴引用它时，不能随便停或回滚。

### 2.3 凭据与地域

| 维度 | 处理 |
| --- | --- |
| 凭据 | `modelprov.ExtractCredential` 提取 → `putProviderCredential` 写入 `Store.ModelSecrets`，对外只返回 `credentialRef` + 掩码 |
| 加密 | 生产态 AES-256-GCM（`QZDA_CREDENTIAL_KEY`）；配置 Vault 时优先写 Vault（`internal/vault`） |
| 地域 | `modelprov.DataResidencyFromRegion` 由地域推导数据驻留标记，进而影响 `dataScope` 与出口策略 |

**凭据从不以明文回到前端**——页面拿到的永远是引用加掩码。

---

## 3. 关键调用链

### 3.1 供应商接入

| 环节 | 位置 |
| --- | --- |
| 前端 | `useModelsController.ts:61` `GET /api/model-providers` · `:75` `POST /api/model-providers` |
| Handler | `internal/models/handlers.go:362`（list）· `:390` `CreateModelProvider` |
| 校验 | `requireModelWrite` → `EvaluateWrite(r, "model", "create", …)`（admin 豁免）→ name / model / 凭据非空 → `apperr.ProviderInvalid` |
| 落库 | `ExtractCredential` → `putProviderCredential`（写 `Store.ModelSecrets`，返回 `credentialRef` + masked）→ `DataResidencyFromRegion` → append `Store.ModelProviders` → `PersistCollection("model_providers", …)` → `appendModelAudit` + `AppendAudit` |

模型发现与连通性探活走另外两个接口：

| 环节 | 位置 |
| --- | --- |
| 前端 | `ModelsModals.ProviderForm.tsx:54` `POST /api/model-providers/discover-models` · `:57` `POST /api/model-providers/test-connection` |
| Handler | `internal/models/handlers.go:451` `DiscoverModels` · `:533` `TestModelConnection` |
| 校验 | `allowModelRate(ws+":discover\|probe", 30, time.Minute)` 限流 → `modelprov.ValidateBaseURL`（`internal/modelprov/ssrf.go:18`）**SSRF 校验** → 错误映射 `ProviderAuth` / `ProviderTimeout` / `EgressBlocked` / `ProviderUnreachable` → `appendModelAudit` |
| 落库 | 只读探活**不落库**；仅写审计 |

探活不落库是一条干净的边界：**探测行为本身没有业务状态**，但它有合规意义（谁在什么时候试过哪台供应商），所以写审计。

### 3.2 路由策略

| 环节 | 位置 |
| --- | --- |
| 前端 | `useModelsController.ts:62` `GET /api/model-routing/policies` · `:80` `POST` · `:81` `PATCH .../{id}/draft` · `:82-85` `POST .../{id}/validate\|publish\|unpublish\|rollback` · `:72` `GET .../{id}/versions` |
| Handler | `internal/models/handlers_routing.go:12` / `:45` / `≈:78` |
| 校验 | `requireModelWrite`；`dataScope=="restricted" && egressAllowed` → `apperr.EgressBlocked`；发布要求状态就绪 → `E_POLICY_NOT_READY`；已发布策略受依赖保护 → `E_POLICY_NOT_PUBLISHED` / `E_ROLLBACK_INVALID` |
| 落库 | 写 `Store.RoutingPolicies` → `PersistCollection("routing_policies")`；版本快照写 `Store.PolicyVersions` → `PersistCollection("policy_versions")` |

`restricted` + `egressAllowed` 的组合直接被拒——这正是跨模块底座里 `baseline.restricted_egress` 静态基线在模型层的落地：**受限数据不允许通过模型流到外部**。

### 3.3 真实推理调用

| 环节 | 位置 |
| --- | --- |
| 路由 | `POST /api/model-invoke` → `s.modelSvc.ModelInvoke`；`POST /api/model-invoke/stream` → `ModelInvokeStream` |
| Handler | `internal/models/handlers_invoke.go:537` · `internal/models/handlers_stream.go:20` |
| 校验 | `messages` / `content` 为空 → `apperr.BadRequest`；**预算闸** `CheckModelBudgetLocked`（`handlers.go:347`）→ `E_BUDGET_EXCEEDED`；150 秒超时 |
| 执行 | `s.streamLocalCandidates`（`handlers_invoke.go:335`）→ `modelprov.Client.CompleteChat`（`internal/modelprov/chat.go:62`）/ `StreamChat`（`:82`）按供应商凭据发真实 HTTP |
| 返回 | `{output, modelId, providerId, source}`；失败 `E_MODEL_UNAVAILABLE` |

返回体里的 `source` 字段标明这次结果来自哪条路径——本地候选流还是远端供应商。协作页与流程拿到的每一次推理结果都带着这个来源标记。

---

## 4. 界面与操作路径

### 4.1 三个 Tab

| Tab key | 能力 |
| --- | --- |
| `access` | 供应商接入、凭据引用（掩码）、连通性校验、模型发现 |
| `governance` | 运行健康、预算占用、地域分布；隔离范围验证已发布路由的降级链 |
| `audit` | 接入、校验、发布、回滚、退役与演练结果追溯 |

`governance` Tab 里的「隔离范围验证已发布路由的降级链」是三个 Tab 里最有价值的一处：**验证降级链**意味着在真出事之前先确认「首选模型挂了之后能不能接管」。

### 4.2 供应商表单与弹窗

| 组件 | 用途 |
| --- | --- |
| `ModelProviderCreatePage` | 新建供应商 |
| `ModelProviderDetailPage` | 供应商详情 |
| `ModelsModals.ProviderForm` | 表单（含发现 / 探活） |
| `ModelsModals.ProviderDetail` | 详情展示 |
| `ModelsModals.Confirm` | 危险动作确认 |
| `ModelsModals.Drill` | 故障演练弹窗 |
| `ModelsModals.Policy` | 路由策略弹窗 |

主数据层是 `useModelsController.ts`。

### 4.3 接入路径

```mermaid
flowchart TB
    A["新建供应商\nPOST /api/model-providers"] --> B["凭据提取与落库\nAES-256-GCM / Vault"]
    B --> C["地域推导\nDataResidencyFromRegion"]
    C --> D["模型发现\ndiscover-models"]
    D --> E["连通性探活\ntest-connection"]
    E --> F["路由策略\ndraft → validate → publish"]
    F --> G["推理调用\nmodel-invoke / stream"]
    G --> H["预算与用量\nUsageMeters"]
    F --> I["故障切换演练\nfailover-tests"]
    I --> J["模型审计\nmodel_audit"]

    style B fill:#f7efe6
    style F fill:#f7efe6
    style I fill:#f7efe6
    style J fill:#f7efe6
```

---

## 5. 接口与落库

### 5.1 接口清单

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/model-providers` · `POST` | 供应商列表与创建 |
| `POST /api/model-providers/discover-models` | 模型发现 |
| `POST /api/model-providers/test-connection` | 连通性探活 |
| `GET /api/model-providers/{id}/impact` | 影响面分析 |
| `POST /api/model-providers/{id}/test` · `/disable` · `DELETE` | 供应商动作 |
| `GET/POST /api/model-routing/policies` | 路由策略列表与创建 |
| `PATCH /api/model-routing/policies/{id}/draft` | 策略草稿 |
| `POST /api/model-routing/policies/{id}/validate\|publish\|unpublish\|rollback` | 策略生命周期 |
| `GET /api/model-routing/policies/{id}/versions` | 版本快照 |
| `POST /api/model-routing/failover-tests` | 故障切换演练 |
| `GET /api/model-governance/overview` | 治理总览 |
| `GET /api/model-audit` | 模型审计 |
| `POST /api/model-invoke` · `/api/model-invoke/stream` | 真实推理调用 |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
| --- | --- | --- |
| `ModelProviders` | `model_providers` | `platform.kv_documents` |
| `ModelSecrets` | `model_secrets` | `platform.kv_documents`（凭据密文） |
| `RoutingPolicies` | `routing_policies` | `platform.kv_documents` |
| `PolicyVersions` | `policy_versions` | `platform.kv_documents` |
| `ModelAudit` | `model_audit` | `platform.kv_documents` |
| `ModelBudgets` | `model_budgets` | `platform.kv_documents` |
| `ModelRoutes` | — | 内存态 |
| `UsageMeters` | — | **`platform.usage_meters`**（专用表） |

`UsageMeters` 是少数走**专用表**而不是 KV 通用表的集合——用量数据量大且需要按时间聚合查询，塞进 JSONB 通用表会很难查。

---

## 6. 关键机制详解

### 6.1 路由发布与回滚

路由策略的发布有四道约束：

| 约束 | 失败错误 |
| --- | --- |
| 写权限 `requireModelWrite` | `E_ROLE_FORBIDDEN` |
| `restricted` 数据不得开外部出口 | `EgressBlocked` |
| 发布时状态必须就绪 | `E_POLICY_NOT_READY` |
| 已发布策略受依赖保护 | `E_POLICY_NOT_PUBLISHED` / `E_ROLLBACK_INVALID` |

最后一条是回滚能力的核心：**策略被引用期间，它的降级链不可随意改动**。因为改一下降级链，等于在不知情的情况下改掉了某个伙伴的运行时行为。

版本快照写 `policy_versions`，与工作流程的版本快照走同一类通道——版本快照在平台里是跨模块的通用机制。

### 6.2 故障切换演练

| 环节 | 口径 |
| --- | --- |
| 接口 | `POST /api/model-routing/failover-tests` |
| 校验 | 演练范围合法性 → `E_DRILL_INVALID` / `E_DRILL_SCOPE_INVALID` / `E_FALLBACK_INVALID` |
| 落库 | 写 `Store.ModelAudit` → `PersistCollection("model_audit")` |

演练的价值在于**把「理论上能降级」变成「刚才验过能降级」**。演练结果和接入、发布、回滚、退役写在同一张审计表里，追溯时能看清模型这一层的历史。

### 6.3 SSRF 校验与凭据保护

| 防护 | 实现 |
| --- | --- |
| 出网地址校验 | `modelprov.ValidateBaseURL`（`internal/modelprov/ssrf.go:18`）——供应商 base URL 必须过 SSRF 校验 |
| 凭据加密 | AES-256-GCM，`QZDA_CREDENTIAL_KEY`；配置 Vault 时优先写 Vault |
| 凭据不回显 | 前端只拿 `credentialRef` + 掩码 |
| 凭据隔离 | 渠道凭据存 `vault://channel-deployments/{id}/credential`，不进 PG |
| 探活限流 | 每分钟 30 次，按 `ws + ":discover|probe"` 计 |

SSRF 校验放在**供应商接入**这一层，而不是放在真正发请求的那一层。这是对的：base URL 是管理员填的，但填错的后果（打内网）不应该等到真实推理时才拦截。

---

## 7. 护栏与异常处理

### 7.1 预算闸与限流

| 护栏 | 位置 | 失败错误 |
| --- | --- | --- |
| 模型预算闸 | `CheckModelBudgetLocked`（`handlers.go:347`），推理调用前 | `E_BUDGET_EXCEEDED` |
| 推理超时 | 150 秒 | `E_MODEL_UNAVAILABLE` |
| 发现 / 探活限流 | 每分钟 30 次 | 限流错误 |
| 请求参数 | `messages` / `content` 为空 | `E_BAD_REQUEST` |

预算闸在**每次真实推理调用**前执行，与协作回合里的预算检查是同一套机制（协作回合会调 `checkModelBudgetLocked`）。

### 7.2 受限数据与外部出口

| 层 | 机制 |
| --- | --- |
| 静态基线 | `baseline.restricted_egress`：受限数据 + 外部出口 + 资源属于 model / channel → deny |
| 模型层 | `dataScope=="restricted" && egressAllowed` → `EgressBlocked` |
| 地域维度 | `DataResidencyFromRegion` 由供应商地域推导数据驻留标记 |

同一个约束在三处落地：静态策略引擎管全局、模型层管自己、治理 Tab 把地域分布摆到台面上。三者共用同一个 `restricted` 概念，不各说各话。

### 7.3 企业选供应商时要问的六件事

模型服务在企业里的角色通常被误解成「选一个模型接进来」。平台侧的形态是：企业接供应商，平台管路由、数据边界与预算。企业要问的问题不在模型能力上，在下面这六件：

| 问题 | 平台的答案 | 企业要补的 |
| --- | --- | --- |
| 凭据存在哪 | 加密入库，优先写 Vault，伙伴拿到的是引用 | 密钥的轮换周期与责任人 |
| 数据出不出域 | `restricted` 数据 + 外部出口一律 deny | 哪些数据算 restricted，谁来定 |
| 供应商挂了怎么办 | 降级链在已发布路由上配置 | 降级目标是否合规、是否同一家 |
| 额度怎么算 | 预算闸在每次推理调用前 | 超预算后是停是放 |
| 推理慢或错 | 150 秒超时、模型级熔断 | 重试与人工兜底路径 |
| 证据留不留 | `model_audit` 记录接入、发布、演练 | 留存期与导出责任 |

第二行是最常被忽略的一行。「受限数据」的判定标准不在平台里，由企业定义——哪些字段算敏感、算不算 restricted、能不能出域，是企业的数据分级决定。平台只负责执行这套分级，并把它变成 `deny` 而不是「提醒」。

第三行的降级链容易被设成「换个便宜模型接着跑」。配置降级链时要同时看两件事：降级目标的供应商是否也在数据驻留范围内、故障时是否仍然满足响应时限。**降级是可用性手段，不是性能手段**，把高成本模型降到一个便宜模型通常省不下钱，因为失败重试的代价更高。

### 7.4 模型切换在企业里怎么排期

模型换代在企业里不是技术事件，是一次口径复核。

| 要复核的 | 为什么 | 谁做 |
| --- | --- | --- |
| 提示词与判据 | 换模型后同样的提示输出形态可能变了 | 场景责任人 |
| 评测集 | 老模型上过的分不代表新模型也过 | 评测负责人 |
| 边界判断 | 模型对「该不该做」的判断尺度可能不同 | 平台管理员 |
| 成本口径 | 单价与 token 消耗都会变 | 成本归口人 |

平台能做的部分是把换代做成**可发布、可回滚的路由版本**：新路由跑评测、灰度、看用量，出问题回滚旧版本。这让换模型变成一次受控发布，而不是一次全量替换。

平台不能做的是**替企业判断新模型的行为是否可接受**。评测集由企业出、判据由企业定，平台只负责让分数可复现。评测集不覆盖新模型的偏差，路由切换得再规范也拦不住。

### 7.5 错误码

`E_ROLE_FORBIDDEN` · `E_BAD_REQUEST` · `E_MODEL_UNAVAILABLE` · `E_BUDGET_EXCEEDED` · `E_POLICY_NOT_READY` · `E_POLICY_NOT_PUBLISHED` · `E_ROLLBACK_INVALID` · `E_DRILL_INVALID` · `E_DRILL_SCOPE_INVALID` · `E_FALLBACK_INVALID` · `EgressBlocked` · `ProviderInvalid` · `ProviderAuth` · `ProviderTimeout` · `ProviderUnreachable` · `ProviderInUse`。

---

## 8. 量化指标

### 8.1 模型级指标

| 指标 | 口径 |
| --- | --- |
| 供应商状态 | `active` / `disabled` |
| 模型可用性 | `unavailable`（供应商停用时向下传导） |
| 运行健康 | `governance` Tab 的运行健康视图 |
| 预算占用 | `ModelBudgets` 与 `UsageMeters` 的对比 |
| 地域分布 | `governance` Tab 的地域视图 |
| 降级链 | `governance` Tab 验证已发布路由的降级链 |
| 用量 | `UsageMeters` → `platform.usage_meters` |
| 审计 | `ModelAudit` → `model_audit`：接入、校验、发布、回滚、退役、演练结果 |

### 8.2 规模口径

| 项 | 口径 |
| --- | --- |
| Tab 数 | 3 个（access / governance / audit） |
| 供应商动作 | 4 个（impact / test / disable / delete） |
| 路由策略动作 | 5 个（draft / validate / publish / unpublish / rollback） |
| 探活类接口 | 2 个，合计限流 30 次 / 分钟 |
| 推理超时 | 150 秒 |
| 落库集合 | 6 个 KV 集合 + 1 个专用表（`platform.usage_meters`）+ 1 个内存态 |
| 供应商状态传播 | 停用 1 个供应商 → 其下模型全部置 `unavailable` |

---

## 9. 与其它模块的关系

### 9.1 依赖矩阵

| 方向 | 模块 | 关系 |
| --- | --- | --- |
| 依赖 | M13 访问控制 | 写路径策略闸、发布审批 |
| 依赖 | M15 审计中心 | 模型审计留痕 |
| 被依赖 | M02 专家协作 | 推理调用与路由 |
| 被依赖 | M06 工作流程 | 流程节点内的推理 |
| 被依赖 | M08 知识中心 | Embedding / LLM 调用 |
| 被依赖 | M01 运营总览 | 预算占用与成本 |

### 9.2 一次推理的链路

```mermaid
flowchart LR
    Caller["协作回合 / 流程节点"] --> Invoke["POST /api/model-invoke"]
    Invoke --> Budget["CheckModelBudgetLocked"]
    Budget -->|"超额"| Err["E_BUDGET_EXCEEDED"]
    Budget -->|"通过"| Stream["streamLocalCandidates"]
    Stream --> Policy["RoutingPolicies\n首选 → 降级链"]
    Policy --> Cred["resolveProviderCredential\nAES-256-GCM / Vault"]
    Cred --> Prov["供应商 HTTP"]
    Prov --> Out["{output, modelId, providerId, source}"]
    Out --> Meter["UsageMeters\nplatform.usage_meters"]

    style Budget fill:#f7efe6
    style Policy fill:#f7efe6
    style Meter fill:#f7efe6
```

图里最值得记住的是 `source` 这个返回字段：它让调用方能分清这次结果是**本地候选流**给出的，还是**远端供应商**给出的。故障排查时，这一个字段往往就是第一个线索。

---

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做提示词：它只决定用哪个模型 | 伙伴配置与协作层 | 同一个模型换个问法效果就变，问题却会被记在模型头上 |
| 不做内容安全：入口闸在协作回合 | M02 专家协作 | 绕过协作层直接调推理，就绕过了内容检查 |
| 不做金额结算：只上报用量与归属 | `Billing` 与外部结算 | 这里能算清 token，算不清一次任务该记谁的账 |
| 不做训练与微调：只接供应商的推理接口 | 供应商 | 需要私有模型时只能在接入层外面解决 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 探活限流 | 发现与探活每分钟 30 次 | 批量接入供应商时要排队，界面上只表现为「还没回来」 |
| 凭据不可自恢 | 加密依赖 `QZDA_CREDENTIAL_KEY` | 密钥丢失即全部凭据不可解，平台内没有恢复路径 |
| 注释与文档不一致 | 包注释里的 M 编号是历史遗留 | 按注释找模块会找错，只能以文档与 `role-nav.ts` 为准 |
| 已发布路由受依赖保护 | 改降级链要先解绑伙伴 | 解绑期间那些伙伴不可用，改动窗口被拉长 |

最后一条是发布治理的常见张力：保护依赖关系会让变更变慢，但不保护就会让「改一条路由」变成一次静默的运行时行为变更。**这里选了慢。**

### 10.3 阅读导航

下一章进入 **模块 09 · 知识中心**，讲五中心的第二个：资产怎么加工、检索与图谱怎么做、引用追踪如何避免重复灌库，以及办公开箱 10 包是怎么冷启动就位的。

相关阅读：

- [企智搭 · 数字伙伴产品设计手记](/categories/digital-partner/)
- [业务 08 · 五中心能力供给](/2026/12/03/partner-08-capability-supply/)——供给与引用分离的业务视角
- [模块 03 · 专家协作](/2026/12/05/partner-16-expert-copilot/)——推理调用在回合里的位置

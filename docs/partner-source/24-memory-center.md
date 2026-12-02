# 模块 11 · 记忆中心

> 本章拆解记忆中心：数字伙伴的运行记忆如何分成短时、工作与长期三层，又如何沿着一条受控的晋升链变成知识中心里的知识候选。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 记忆在五中心里的位置；记忆不是知识；角色与可见性 | 2 节 |
| 2 | 核心概念与数据模型 | 三层记忆、策略、候选与自进化候选 | 3 节 |
| 3 | 关键调用链 | 写入、召回、动作、审批、提炼 | 3 节 |
| 4 | 界面与操作路径 | 四个 Tab 与统一请求层 | 2 节 |
| 5 | 接口与落库 | 接口清单与落库集合总表 | 2 节 |
| 6 | 关键机制详解 | 容量与 TTL、晋升链、审批与职责分离 | 3 节 |
| 7 | 护栏与异常处理 | 双闸写路径、错误码与软删 | 2 节 |
| 8 | 量化指标 | 有效期、容量与召回口径 | 2 节 |
| 9 | 与其它模块的关系 | 记忆回流知识与运行时注入 | 2 节 |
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
    subgraph FE["前端 features/memory"]
        F1["MemoryPage 壳"]
        F2["Overview 与 Records"]
        F3["Candidates 与 Governance"]
        F4["MemoryDetail"]
    end
    subgraph API["后端 internal/memory"]
        A1["handlers 概览、列表、写入"]
        A2["handlers_candidates 候选审批"]
        A3["handlers_refinement 提炼压缩"]
        A4["vectorstore 与 identity"]
    end
    subgraph EV["自进化"]
        E1["internal/copilot/copilot_evolve"]
    end
    subgraph STORE["落库"]
        S1["memory_records"]
        S2["memory_candidates"]
        S3["evolve_candidates"]
        S4["memory_vectors pgvector"]
    end

    FE --> API
    API --> E1
    API --> STORE
```

### 0.3 阅读路径建议

先读第 1 章与第 2.1 节，把「三层记忆」和「晋升链」这两条主线握住；关心记忆会不会变成不可控的真相来源，读第 6.2 节与第 7 章；要做记忆治理策略配置，直接进第 3.5 节与第 5 章。

## 1. 模块定位与边界

### 1.1 记忆在五中心里的位置

记忆中心是五中心之一，负责**数字伙伴的运行记忆**的分层治理，并向知识中心输送候选。它提供的是「这个伙伴在运行中学到的东西」，而不是「这家公司的事实」。

这个区分是整个记忆模块的设计起点：

| 记忆 | 知识 |
| --- | --- |
| 运行期的观察与结论 | 企业的事实与制度 |
| 有时效，会过期 | 有出处，要审核 |
| 按层自动晋升 | 不自动晋升，必须过审核与评测 |
| 服务于这个伙伴的判断 | 服务于所有引用它的岗位 |

### 1.2 角色与可见性

记忆的读与写用的是两套判断，不是同一张权限表：

| 角色 | 能看什么 | 能写什么 |
|---|---|---|
| admin | 全部记忆 | 记录、策略、候选审批与提炼 |
| auditor | 全部记忆，只读 | 无 |
| user | 普通级记忆；`restricted` / `confidential` 仅限本人创建或拥有 | 短时与工作层记录；长期层默认需审批；只能改动本人创建或拥有的记录 |

读侧的规则在 `memoryCanRead`：admin 与 auditor 直接放行，user 对受限级记录只认 `ownerId` / `createdBy`。写侧分两层：记录按归属校验（`memoryCanChange`），治理动作另走 admin 角色加零信任的双闸。**可见性放宽、治理权收紧，这个不对称是记忆治理的起点。**

## 2. 核心概念与数据模型

### 2.1 三层记忆

记忆按生命周期分三层，层与层的差别体现在**容量、有效期与是否需要审批**上：

| 层 | 存什么 | 有效期口径 | 写入要求 |
|---|---|---|---|
| `short_term` | 本次会话与近期交互的原始痕迹 | 按**小时** TTL | 标题 / 内容 / 层非空 |
| `working` | 伙伴在工作中形成的中间结论 | 按**天** TTL | 同上 |
| `long_term` | 跨会话需要保留的稳定偏好与经验 | 策略指定 | 额外需要 `longTermWriteApproval` |

写长期记忆比写短时记忆多一道闸，这是有意的：越持久的东西越难回收，门槛应当随层数上升。

### 2.2 记录、策略与审计

| store 集合 | collection | 装什么 |
|---|---|---|
| `MemoryRecords` | `memory_records` | 三层记忆记录本体 |
| `MemoryCands` | `memory_candidates` | 待审的知识候选 |
| `EvolveCands` | `evolve_candidates` | 自进化候选 |
| `MemoryAudits` | `memory_audits` | 记忆治理审计流水 |
| `MemoryPolicies` | `memory_policies` | 分层策略，按 `workspaceId` 索引 |
| （向量） | — | `memory_vectors` 表，pgvector，独立于 KV 表 |

记忆记录本身有状态：正常、`expired`（过期）、`revoked`（撤销）。**删除走的是软删**——把状态置为 `revoked` 并同步删掉向量，而不是硬删记录行。

### 2.3 记忆策略的字段

策略是每个工作区一份的 `memory_policies` 文档。它至少决定三件事：

- **容量**：`longTermCapacity` 与运行中统计出来的 `usedCapacity`，后者在每次写入后由 `recountLongTermCapacityLocked` 重新统计。
- **有效期**：短时按小时、工作按天，由 `memoryPolicyFor` 计算出 `expiresAt`。
- **审批**：`longTermWriteApproval` 开关，决定写长期记忆是否需要额外授权。

策略合并时**跳过 `workspaceId` 与 `usedCapacity` 两个字段**——前者是索引键，后者是统计值，都不接受外部修改。

## 3. 关键调用链

### 3.1 写入一条记忆

```text
POST /api/memory/records
  → 校验一：title / content / layer 非空
  → 校验二：long_term 层须 longTermWriteApproval
  → 校验三：容量 usedCapacity >= longTermCapacity 则拒绝
  → 按 memoryPolicyFor 算 expiresAt（短时按小时、工作按天）
  → 写 Store.MemoryRecords
  → recountLongTermCapacityLocked 重新统计容量
  → appendMemoryAuditLocked → Store.MemoryAudits
  → go s.persistMemory()
```

容量校验放在写入前，因此不会出现「先写进去再发现超了」的事后修正。

### 3.2 列表与语义召回

`GET /api/memory/records` 不带 `?q=` 时是普通列表；带上 `?q=` 时先 `s.Embedder` 生成向量，再 `s.VectorSearch` 走 pgvector。

这里有一条容易忽略的设计：**召回失败静默回退 list-all，不报错**。向量库不可用时，接口仍返回记录列表，只是不做语义排序。这与知识中心的做法不同——知识中心会标 `degraded: true`，记忆中心直接回退。两种做法各有代价：前者要求读响应的人记得看标记，后者让调用方永远拿得到东西但可能误以为语义召回生效了。

### 3.3 记录动作

`POST /api/memory/records/{id}/expire`、`POST /api/memory/records/{id}/candidate`、`DELETE /api/memory/records/{id}` 三个动作走同一个入口 `MemoryRecordAction`，先校验工作区归属与 `memoryCanChange`：

- `expire` → 状态置 `expired`。
- `candidate` → **仅长期层可用**，写 `Store.MemoryCands`，状态 `pending_review`。
- `DELETE` → 状态置 `revoked`，并同步删除向量。

### 3.4 候选审批

```text
POST /api/memory/candidates/{id}/approve | reject
  → requireMemoryGovernance
      ├─ 先判 id.Role != "admin" → RoleForbidden
      └─ 再跑 EvaluateZeroTrust(id, "memory", "write")
           decision = deny → MemoryWriteForbidden
  → 置 Store.MemoryCands 状态
  → approve 时生成 kpv 知识包版本（knowledge_package id）供知识中心入库
```

**角色判断在零信任判断之前**，这是一个刻意的顺序：先确认「你有没有资格管这件事」，再问「此刻这个动作允不允许」。两者的语义不同——前者是长期的身份属性，后者是当下的环境与数据敏感度。

### 3.5 策略、提炼与自进化

- `GET/PATCH /api/memory/policy`：读与改分层策略，写侧走 `requireMemoryGovernance`。
- `POST /api/memory/refinement/run`：记忆提炼，产出**短时 → 工作、工作 → 长期**的晋升，并生成候选。
- `POST /api/evolve/dream/run`：自进化的批量处理，落 `Store.EvolveCands`。

Evolve 候选的动作分档：

| 动作 | 签名要求 | 生效范围 |
|---|---|---|
| `memory_promote` | 单签即可 | 工作记忆 |
| `skill_patch` | admin 首签 + auditor 会签 | draft |
| `routing_hint` | admin 首签 + auditor 会签 | draft |

## 4. 界面与操作路径

### 4.1 四个 Tab

`MemoryPage.tsx` 是壳，四个 Tab 分别是 `MemoryTab.Overview`、`MemoryTab.Records`、`MemoryTab.Candidates`、`MemoryTab.Governance`，详情看 `MemoryDetail.tsx`。

- **概览**：总量与策略摘要，接口 `GET /api/memory/overview`。
- **记录**：三层记忆列表，带 `?q=` 进入语义召回。
- **候选**：待审知识候选，审批入口。
- **治理**：策略配置、提炼与自进化。

### 4.2 统一请求层与工作区头

前端所有请求经 `frontend/web/src/services/query.ts` 的 `useApiQuery` 与 `useApiMutation` 发出，这一层自动注入 `currentWorkspaceId`（默认 `w1`）到 `x-workspace-id` 头。

**这是一个安全设计而不是便利设计**：工作区头由前端统一注入，后端 `requireWorkspaceAccess` 再校验它是否在身份的成员集合内。显式传入未授权工作区返回 403 `E_WORKSPACE_SCOPE`。手动改浏览器请求头改不出越权。

## 5. 接口与落库

### 5.1 接口清单

| 组 | 接口 |
|---|---|
| 概览与记录 | `GET /api/memory/overview` · `GET /api/memory/records` · `POST /api/memory/records` |
| 记录动作 | `POST /api/memory/records/{id}/expire` · `/candidate` · `DELETE /api/memory/records/{id}` |
| 候选 | `GET /api/memory/candidates` · `POST /api/memory/candidates/{id}/{approve\|reject\|promote}` |
| 策略 | `GET /api/memory/policy` · `PATCH /api/memory/policy` |
| 提炼与进化 | `POST /api/memory/refinement/run` · `POST /api/evolve/dream/run` · `GET /api/evolve/candidates` · `POST /api/evolve/candidates/{id}/{action}` |

### 5.2 落库集合

| store 集合 | collection | PG 表 | 用途 |
|---|---|---|---|
| `MemoryRecords` | `memory_records` | `platform.kv_documents` | 三层记忆记录 |
| `MemoryCands` | `memory_candidates` | `platform.kv_documents` | 待审知识候选 |
| `EvolveCands` | `evolve_candidates` | `platform.kv_documents` | 自进化候选 |
| `MemoryAudits` | `memory_audits` | `platform.kv_documents` | 记忆治理审计流水 |
| `MemoryPolicies` | `memory_policies` | `platform.kv_documents` | 分层策略，按工作区索引 |
| （向量） | — | `memory_vectors` | pgvector，语义召回 |

记忆审计是一条**旁路**：它不写 `audit.events`，而是写自己的 `memory_audits` 集合。审计中心聚合时会一并读取。

## 6. 关键机制详解

### 6.1 晋升链：三级台阶

记忆的晋升不是一步到位的：

```mermaid
flowchart LR
    S["short_term\n按小时 TTL"] -->|"提炼 run"| W["working\n按天 TTL"]
    W -->|"提炼 run"| L["long_term\n需 longTermWriteApproval"]
    L -->|"转候选 candidate\n仅 long_term 层"| C["知识候选\npending_review"]
    C -->|"管理员审批 + 零信任放行"| K["知识中心\nkpv 知识包版本"]
    K -->|"入库 + 评测 + 发布"| U["已发布知识\n可被伙伴引用"]

    style L fill:#f7efe6
    style C fill:#f7efe6
    style K fill:#f7efe6
```

台阶之间各有一道门：提炼要过治理审批，长期写入要过 `longTermWriteApproval`，转候选只对长期层开放，候选入库要过 admin + 零信任双闸，最后入库的知识还要过知识中心自己的召回率门禁才能发布。

**值得强调的是最后一跳**：记忆晋升成候选不等于变成知识，知识候选审批通过只是拿到入库资格。

### 6.2 容量、TTL 与淘汰

长期记忆有容量上限 `longTermCapacity`，运行中的实际占用由 `usedCapacity` 统计。容量打满时新建长期记忆被拒绝（`E_MEMORY_CAPACITY`），而不是静默淘汰。

TTL 由 `memoryPolicyFor` 按层计算：短时按小时、工作按天。过期不靠定时任务删，而是把状态置 `expired`；硬删另有专门路径并同步删向量。

**「容量打满就拒绝」是一个值得肯定的取舍**：自动淘汰意味着平台替用户决定「哪条记忆不重要」，而记忆的价值恰恰在于它是否被记住。

### 6.3 审批与会签的分工

Evolve 候选的三档签名要求，反映了三种不同的影响面：

- `memory_promote` 只改记忆层，影响面局限于这个伙伴的记忆，**单签即可**。
- `skill_patch` 与 `routing_hint` 会改变技能行为或路由行为，影响面越过伙伴边界，因此要 **admin 首签 + auditor 会签**。

`promote` 动作出现在记忆候选接口里，与 `approve` / `reject` 并列，但 `requireMemoryGovernance` 明确**只允许 approve 与 reject 两个动作**——`promote` 属于另一个语义（把候选提升为正式记忆），走的是不同的路径。

## 7. 护栏与异常处理

### 7.1 记录写入与治理写入

记忆中心把两类写分开对待：

- **记录写入**：`title` / `content` / `layer` 非空；长期层默认要求 `longTermWriteApproval`，容量满即拒绝；改动已有记录要过 `memoryCanChange`（admin，或本人创建 / 拥有）。
- **治理动作**（候选审批、策略修改、提炼与自进化）：必须是 admin，且 `EvaluateZeroTrust(id, "memory", "write")` 放行。

治理动作的两道闸是叠加的，不是二选一。零信任里有一条专门针对记忆：`user` 角色 + `memory` + `write` → `deny`（`zt-memory-governance`）。所以即便误配了访问控制的权限，普通用户也走不到治理动作。

### 7.2 错误码与软删

| 错误码 | 触发条件 |
|---|---|
| `E_MEMORY_INVALID` | 标题 / 内容为空 |
| `E_MEMORY_LAYER_INVALID` | 层取值非法 |
| `E_MEMORY_APPROVAL_REQUIRED` | 写长期记忆但未获 `longTermWriteApproval` |
| `E_MEMORY_CAPACITY` | 长期记忆容量已满 |
| `E_MEMORY_WRITE_FORBIDDEN` | 改动记忆时的权限拒绝（细分码见下两行） |
| `E_MEMORY_OWNER_SCOPE` | 操作了不属于当前作用域的记录 |
| `E_WORKSPACE_SCOPE` | 工作区越权 |
| `apperr.RoleForbidden` | 非 admin 执行候选审批 |

删除一律走软删（`status = revoked`）+ 删向量。这样做的代价是存储不会自动回收，收益是**记忆的删除本身可审计**——谁在什么时候抹掉了哪条记忆，能查到。

### 7.3 记忆在企业里的数据合规位置

记忆是三样东西的混合体，混在一起才容易出问题：

| 成分 | 它是什么 | 风险 |
| --- | --- | --- |
| 事实 | 抽取出来的稳定信息 | 低，但可能过期 |
| 偏好 | 使用者的习惯与口径 | 中，泄露即画像泄露 |
| 痕迹 | 对话与工具调用的残留 | 高，可能含敏感原文 |

第三类最需要警惕。**记忆中心存下来的东西，往往是原始对话里的片段。** 一句「客户张先生身份证是 xxx」被写进工作记忆，它就从一次对话变成了一条可召回的记录。

平台侧提供的边界有三条：写入长期层需要审批、长期层容量满即拒绝、记忆是软删可审计。企业要定的是另两条：

| 要定的 | 为什么 |
| --- | --- |
| 哪些内容不写进记忆 | 靠关键词或来源过滤，靠策略配置 |
| 记忆的留存上限 | 平台有 TTL 与容量，但业务敏感度由企业判断 |

第一行通常落在记忆策略上：把含敏感字段的来源排除在可写入范围之外，而不是靠事后检查召回结果。**过滤发生在写入前，检查发生在召回后——前者成本低得多。**

第二行要区分两层。**工作记忆是运行态，留存短；长期记忆是资产，留存长。** 企业如果只按统一期限处理，会出现两个方向的错：工作记忆留太久，短期上下文里堆着过期信息；长期记忆留太短，企业积累的经验没等用上就被淘汰。

还有一件事平台不做：**记忆不会自动变成企业的正式知识。** 长期记忆向知识中心输送的是候选，需要审核才能进入知识包（见 6.1 节的晋升链）。这条设计对企业很重要——自动晋升意味着伙伴的一次误判会成为企业的权威口径，而记忆与知识的审批人往往不是同一批人。

## 8. 量化指标

### 8.1 有效期与容量

| 指标 | 口径 | 来源 |
|---|---|---|
| 短时记忆 TTL | 按**小时** | `memoryPolicyFor` |
| 工作记忆 TTL | 按**天** | `memoryPolicyFor` |
| 长期记忆容量 | `longTermCapacity`，写前校验 | 策略与 `recountLongTermCapacityLocked` |
| 长期记忆审批 | `longTermWriteApproval` 开关 | 策略 |

### 8.2 召回口径

语义召回依赖 pgvector，`vectorstore.go` 的头注释里给了一条工程判断：**记录数小于 5k 时顺序扫描足够**。这条口径解释了为什么记忆中心没有引入更重的索引结构——在目标规模下，顺序扫描的性价比高于维护复杂度。

| 指标 | 含义 |
|---|---|
| 语义召回规模阈值 | 5k 条记录以下顺序扫描即可 |
| 向量表 | `memory_vectors`，独立于 KV 表 |

## 9. 与其它模块的关系

### 9.1 向知识中心回流

记忆中心与知识中心是单向回流的上下游。长期记忆 → 知识候选 → 审批 → `kpv` 知识包版本 → 知识中心入库 → 评测 → 发布 → 伙伴可引用。

这条链上记忆中心只负责**前半段**：把运行经验整理成候选。后半段由知识中心按它自己的门禁完成。**跨过候选这一步，记忆就不再是记忆，而是待审的知识材料。**

### 9.2 在协作链路上的注入

```mermaid
flowchart LR
    M["记忆中心 M10\n三层记忆 + 策略"] --> R["memory.recall 工具"]
    R --> C["专家协作 M02\n运行时注入"]
    C --> T["任务中心 M03"]
    P["数字伙伴 M05\nmemoryPolicy 策略来源"] --> M
    A["访问控制 M13\n候选审批"] --> M
    Z["持续验证 M14\n写路径零信任闸"] --> M

    style M fill:#f7efe6
```

三条关系值得单列：

- **策略来源是伙伴**。伙伴配置里的 `memoryPolicy` 决定这个岗位的记忆边界——不同的岗位该记不同的东西。
- **运行时注入是工具**。`memory.recall` 是协作时用的工具，与 `knowledge.retrieve` 并列，但取数源不同。
- **审批与放行在外部**。候选审批看访问控制，写入放行看持续验证，记忆中心自己不做这两个判断。

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做跨工作区共享 | 各工作区各自的策略与记录 | 同一个伙伴跨工作区不共享记忆，复制经验要另建记录 |
| 不做自进化决策 | 候选审批流 | Evolve 只出提案，提案没人审就一直挂着，记忆不会自己变好 |
| 不做权限体系 | M13 / M14 | 记忆中心只按 `memoryCanRead` / `memoryCanChange` 过滤，判定口径一变它跟着变 |
| 不做硬删除 | 软删 + 存储层清理 | `revoked` 记录长期占用存储，平台内没有回收路径 |
| 不做向量库实现 | pgvector | 索引质量不在治理范围内，召回好坏只能从结果上看 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 记录写入没有角色门 | 工作区成员都能写短时与工作层记忆 | 污染记忆库的成本很低，治理只能靠长期层审批与提炼门槛兜底 |
| 列表不按状态过滤 | `GET /api/memory/records` 返回含 `expired` / `revoked` 的全部记录 | 过期与撤销的记忆仍出现在列表里，过滤责任落在前端 |
| 容量只统计活跃长期记忆 | `recountLongTermCapacityLocked` 只计 `status == active` | 撤销的记录不占配额，但也不释放存储 |
| 提炼是显式触发的批处理 | `refinement/run` 要有人调 | 不跑提炼，记忆就停在原层，晋升链不会自己往前走 |
| 记忆审计走旁路 | 写 `memory_audits`，不写 `audit.events` | 审计中心聚合之前，这些流水不在统一时间线上 |

这几条指向同一个取向：记忆是可以过期、可以撤销、也可以不完整的东西。**平台把「这条记忆还算不算数」留给读的人判断，而不是替他做掉。**

### 10.3 阅读导航

下一章进入 **模块 12 · 消息渠道**，讲五中心里唯一对外的那个：渠道怎样接入、投递怎样降级、失败的消息停在哪里。前四个中心决定伙伴能想、能查、能做、能记，渠道决定它把话说到哪里。

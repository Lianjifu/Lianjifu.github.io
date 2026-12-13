# 模块 11 · 记忆中心

> 记忆中心要解决的不是「记得多」，是记住的东西什么时候该被忘掉、什么时候才配变成知识。

---

一次客服协作里，员工把客户身份证号念给了伙伴，伙伴把它写进了工作记忆。两周后另一个同事问起这位客户的订单，伙伴从记忆里召回那条记录，把身份证号原样带进了答复。

这次没有造成事故，因为同事之间本来就能看到彼此的工作记录。但它暴露了一个结构性问题：记忆把一次对话里的片段变成了可长期检索的记录，风险从「当时说漏了」变成「以后每次都能被翻出来」。

记忆中心的设计起点就在这里。它把运行记忆分成短时、工作、长期三层，给长期层设容量与审批，给经验设一条必须经过审核的晋升链，并让删除变成可审计的软删。分层、写入、召回与晋升四件事里，最容易省掉的是晋升前的审核，而省掉它的代价通常在半年后才显出来。

## 1. 记忆为什么会变成风险

### 1.1 记忆与知识

记忆中心是五中心之一，负责数字伙伴的运行记忆的分层治理，并向知识中心输送候选。它提供的是这个伙伴在运行中学到的东西，不是这家公司的事实。

这个区分是整个记忆模块的设计起点：

| 记忆 | 知识 |
| --- | --- |
| 运行期的观察与结论 | 企业的事实与制度 |
| 有时效，会过期 | 有出处，要审核 |
| 按层自动晋升 | 不自动晋升，必须过审核与评测 |
| 服务于这个伙伴的判断 | 服务于所有引用它的岗位 |

两者混在一起会出两类问题。把运行观察当成企业事实，一次误判就会变成权威口径；把敏感原文长期保留，记忆库就变成了一份不受知识发布流程约束的语料库。分层与晋升链，就是为挡住这两类问题设的。

### 1.2 角色与可见性

记忆的读与写用的是两套判断，不是同一张权限表。

| 角色 | 能看什么 | 能写什么 |
|---|---|---|
| admin | 全部记忆 | 记录、策略、候选审批与提炼 |
| auditor | 全部记忆，只读 | 无 |
| user | 普通级记忆；`restricted` 与 `confidential` 仅限本人创建或拥有 | 短时与工作层记录；长期层默认需审批；只能改动本人创建或拥有的记录 |

读侧规则在 `memoryCanRead`：admin 与 auditor 直接放行，user 对受限级记录只认 `ownerId` 与 `createdBy`。写侧分两层：记录按归属校验（`memoryCanChange`），治理动作另走 admin 角色加零信任的双闸。可见性放宽、治理权收紧，这个不对称是记忆治理的起点。

## 2. 三层记忆与数据模型

### 2.1 三层

记忆按生命周期分三层，层与层的差别体现在容量、有效期与是否需要审批上。

| 层 | 存什么 | 有效期口径 | 写入要求 |
|---|---|---|---|
| `short_term` | 本次会话与近期交互的原始痕迹 | 按小时 TTL | 标题、内容、层非空 |
| `working` | 伙伴在工作中形成的中间结论 | 按天 TTL | 同上 |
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
| 向量 | 无 | `memory_vectors` 表，pgvector，独立于 KV 表 |

记忆记录本身有状态：正常、`expired`（过期）、`revoked`（撤销）。删除走软删，把状态置为 `revoked` 并同步删掉向量，而不是硬删记录行。开头那条身份证记录如果被删，走的就是这条路：内容不再被召回，但删除动作留在审计里。

### 2.3 策略的字段

策略是每个工作区一份的 `memory_policies` 文档，至少决定三件事。

容量方面，`longTermCapacity` 与运行中统计出来的 `usedCapacity` 共同决定还能不能写；后者在每次写入后由 `recountLongTermCapacityLocked` 重新统计。有效期方面，短时按小时、工作按天，由 `memoryPolicyFor` 计算出 `expiresAt`。审批方面，`longTermWriteApproval` 开关决定写长期记忆是否需要额外授权。

策略合并时跳过 `workspaceId` 与 `usedCapacity` 两个字段：前者是索引键，后者是统计值，都不接受外部修改。

## 3. 写入、召回与晋升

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

`GET /api/memory/records` 不带 `?q=` 时是普通列表；带上 `?q=` 时先由 `s.Embedder` 生成向量，再 `s.VectorSearch` 走 pgvector。

这里有一条容易忽略的设计：召回失败静默回退 list-all，不报错。向量库不可用时，接口仍返回记录列表，只是不做语义排序。这与知识中心的做法不同，知识中心会标 `degraded: true`，记忆中心直接回退。两种做法各有代价：前者要求读响应的人记得看标记，后者让调用方永远拿得到东西，但可能误以为语义召回生效了。

### 3.3 记录动作

`POST /api/memory/records/{id}/expire`、`POST /api/memory/records/{id}/candidate`、`DELETE /api/memory/records/{id}` 三个动作走同一个入口 `MemoryRecordAction`，先校验工作区归属与 `memoryCanChange`。

`expire` 把状态置 `expired`。`candidate` 仅长期层可用，写 `Store.MemoryCands`，状态 `pending_review`。`DELETE` 把状态置 `revoked`，并同步删除向量。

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

角色判断在零信任判断之前，这是一个刻意的顺序：先确认你有没有资格管这件事，再问此刻这个动作允不允许。前者是长期的身份属性，后者是当下的环境与数据敏感度。

### 3.5 策略、提炼与自进化

`GET/PATCH /api/memory/policy` 读与改分层策略，写侧走 `requireMemoryGovernance`。`POST /api/memory/refinement/run` 做记忆提炼，产出短时到工作、工作到长期的晋升，并生成候选。`POST /api/evolve/dream/run` 做自进化的批量处理，落 `Store.EvolveCands`。

Evolve 候选的动作分档：

| 动作 | 签名要求 | 生效范围 |
|---|---|---|
| `memory_promote` | 单签即可 | 工作记忆 |
| `skill_patch` | admin 首签加 auditor 会签 | draft |
| `routing_hint` | admin 首签加 auditor 会签 | draft |

## 4. 界面与操作路径

### 4.1 四个 Tab

`MemoryPage.tsx` 是壳，四个 Tab 分别是 `MemoryTab.Overview`、`MemoryTab.Records`、`MemoryTab.Candidates`、`MemoryTab.Governance`，详情看 `MemoryDetail.tsx`。概览展示总量与策略摘要，接口 `GET /api/memory/overview`；记录页列三层记忆，带 `?q=` 进入语义召回；候选页是待审知识与审批入口；治理页配置策略、跑提炼与自进化。

### 4.2 统一请求层与工作区头

前端所有请求经 `frontend/web/src/services/query.ts` 的 `useApiQuery` 与 `useApiMutation` 发出，这一层自动把 `currentWorkspaceId`（默认 `w1`）注入 `x-workspace-id` 头。

这是安全设计而不是便利设计：工作区头由前端统一注入，后端 `requireWorkspaceAccess` 再校验它是否在身份的成员集合内。显式传入未授权工作区返回 403 `E_WORKSPACE_SCOPE`，手动改浏览器请求头改不出越权。

## 5. 接口与落库

### 5.1 接口清单

| 组 | 接口 |
|---|---|
| 概览与记录 | `GET /api/memory/overview`、`GET /api/memory/records`、`POST /api/memory/records` |
| 记录动作 | `POST /api/memory/records/{id}/expire`、`/candidate`、`DELETE /api/memory/records/{id}` |
| 候选 | `GET /api/memory/candidates`、`POST /api/memory/candidates/{id}/{approve\|reject\|promote}` |
| 策略 | `GET /api/memory/policy`、`PATCH /api/memory/policy` |
| 提炼与进化 | `POST /api/memory/refinement/run`、`POST /api/evolve/dream/run`、`GET /api/evolve/candidates`、`POST /api/evolve/candidates/{id}/{action}` |

### 5.2 落库集合

| store 集合 | collection | PG 表 | 用途 |
|---|---|---|---|
| `MemoryRecords` | `memory_records` | `platform.kv_documents` | 三层记忆记录 |
| `MemoryCands` | `memory_candidates` | `platform.kv_documents` | 待审知识候选 |
| `EvolveCands` | `evolve_candidates` | `platform.kv_documents` | 自进化候选 |
| `MemoryAudits` | `memory_audits` | `platform.kv_documents` | 记忆治理审计流水 |
| `MemoryPolicies` | `memory_policies` | `platform.kv_documents` | 分层策略，按工作区索引 |
| 向量 | 无 | `memory_vectors` | pgvector，语义召回 |

记忆审计是一条旁路：它不写 `audit.events`，而写自己的 `memory_audits` 集合。审计中心聚合时会一并读取，但在聚合之前，记忆的删除与审批不在统一时间线上。

## 6. 关键机制

### 6.1 晋升链：三级台阶

记忆的晋升不是一步到位的：

```mermaid
flowchart LR
    S["short_term\n按小时 TTL"] -->|提炼 run| W["working\n按天 TTL"]
    W -->|提炼 run| L["long_term\n需 longTermWriteApproval"]
    L -->|转候选 candidate\n仅 long_term 层| C["知识候选\npending_review"]
    C -->|管理员审批 + 零信任放行| K["知识中心\nkpv 知识包版本"]
    K -->|入库 + 评测 + 发布| U["已发布知识\n可被伙伴引用"]

    style L fill:#f7efe6
    style C fill:#f7efe6
    style K fill:#f7efe6
```

台阶之间各有一道门：提炼要过治理审批，长期写入要过 `longTermWriteApproval`，转候选只对长期层开放，候选入库要过 admin 与零信任双闸，最后入库的知识还要过知识中心自己的召回率门禁才能发布。

最后一跳最容易被误解：记忆晋升成候选不等于变成知识，知识候选审批通过只是拿到入库资格。中间还隔着知识中心的评测与发布，两边的审批人也往往不是同一批人。

### 6.2 容量、TTL 与淘汰

长期记忆有容量上限 `longTermCapacity`，运行中的实际占用由 `usedCapacity` 统计。容量打满时新建长期记忆被拒绝（`E_MEMORY_CAPACITY`），而不是静默淘汰。

TTL 由 `memoryPolicyFor` 按层计算：短时按小时、工作按天。过期不靠定时任务删，而是把状态置 `expired`；硬删另有专门路径并同步删向量。

容量打满就拒绝，是一个值得肯定的取舍。自动淘汰意味着平台替用户决定哪条记忆不重要，而记忆的价值恰恰在于它是否被记住。拒绝写入把选择权留给了人，代价是容量满了之后必须有人清理。

### 6.3 审批与会签的分工

Evolve 候选的三档签名要求，反映三种不同的影响面。`memory_promote` 只改记忆层，影响面局限于这个伙伴的记忆，单签即可。`skill_patch` 与 `routing_hint` 会改变技能行为或路由行为，影响面越过伙伴边界，因此要 admin 首签加 auditor 会签。

`promote` 动作出现在记忆候选接口里，与 `approve`、`reject` 并列，但 `requireMemoryGovernance` 明确只允许 approve 与 reject 两个动作。`promote` 属于另一个语义，把候选提升为正式记忆走的是不同路径。

### 6.4 记忆在企业合规里的位置

记忆是三样东西的混合体，混在一起才容易出问题。

| 成分 | 它是什么 | 风险 |
| --- | --- | --- |
| 事实 | 抽取出来的稳定信息 | 低，但可能过期 |
| 偏好 | 使用者的习惯与口径 | 中，泄露即画像泄露 |
| 痕迹 | 对话与工具调用的残留 | 高，可能含敏感原文 |

第三类最需要警惕。记忆中心存下来的东西，往往是原始对话里的片段。开头那句身份证号就是典型：它在对话里是一次性的，进了工作记忆就变成一条可召回的记录。

平台侧提供的边界有三条：写入长期层需要审批、长期层容量满即拒绝、记忆是软删可审计。企业要定的是另两条。

| 要定的 | 为什么 |
| --- | --- |
| 哪些内容不写进记忆 | 靠关键词或来源过滤，靠策略配置 |
| 记忆的留存上限 | 平台有 TTL 与容量，但业务敏感度由企业判断 |

第一行通常落在记忆策略上：把含敏感字段的来源排除在可写入范围之外，而不是靠事后检查召回结果。过滤发生在写入前，检查发生在召回后，前者成本低得多。

第二行要区分两层。工作记忆是运行态，留存短；长期记忆是资产，留存长。企业如果按统一期限处理，会出现两个方向的错：工作记忆留太久，短期上下文里堆着过期信息；长期记忆留太短，积累的经验没等用上就被淘汰。

还有一件事平台不做：记忆不会自动变成企业的正式知识。长期记忆向知识中心输送的是候选，需要审核才能进入知识包。这条设计对企业很重要，自动晋升意味着伙伴的一次误判会成为企业的权威口径。

## 7. 护栏与异常

### 7.1 记录写入与治理写入

记忆中心把两类写分开对待。

| 类型 | 要求 |
|---|---|
| 记录写入 | `title`、`content`、`layer` 非空；长期层默认要求 `longTermWriteApproval`；容量满即拒绝；改动已有记录要过 `memoryCanChange` |
| 治理动作 | 必须是 admin，且 `EvaluateZeroTrust(id, "memory", "write")` 放行 |

治理动作的两道闸是叠加的，不是二选一。零信任里有一条专门针对记忆：`user` 角色加 `memory` 加 `write` 判 `deny`（`zt-memory-governance`）。即便误配了访问控制的权限，普通用户也走不到治理动作。

### 7.2 错误码与软删

| 错误码 | 触发条件 |
|---|---|
| `E_MEMORY_INVALID` | 标题或内容为空 |
| `E_MEMORY_LAYER_INVALID` | 层取值非法 |
| `E_MEMORY_APPROVAL_REQUIRED` | 写长期记忆但未获 `longTermWriteApproval` |
| `E_MEMORY_CAPACITY` | 长期记忆容量已满 |
| `E_MEMORY_WRITE_FORBIDDEN` | 改动记忆时的权限拒绝 |
| `E_MEMORY_OWNER_SCOPE` | 操作了不属于当前作用域的记录 |
| `E_WORKSPACE_SCOPE` | 工作区越权 |
| `apperr.RoleForbidden` | 非 admin 执行候选审批 |

删除一律走软删（`status = revoked`）加删向量。代价是存储不会自动回收，收益是记忆的删除本身可审计：谁在什么时候抹掉了哪条记忆，能查到。

## 8. 指标

### 8.1 有效期与容量

| 指标 | 口径 | 来源 |
|---|---|---|
| 短时记忆 TTL | 按小时 | `memoryPolicyFor` |
| 工作记忆 TTL | 按天 | `memoryPolicyFor` |
| 长期记忆容量 | `longTermCapacity`，写前校验 | 策略与 `recountLongTermCapacityLocked` |
| 长期记忆审批 | `longTermWriteApproval` 开关 | 策略 |

### 8.2 召回口径

语义召回依赖 pgvector，`vectorstore.go` 的头注释给了一条工程判断：记录数小于 5k 时顺序扫描足够。这条口径解释了记忆中心为什么没有引入更重的索引结构，在目标规模下，顺序扫描的性价比高于维护复杂度。

| 指标 | 含义 |
|---|---|
| 语义召回规模阈值 | 5k 条记录以下顺序扫描即可 |
| 向量表 | `memory_vectors`，独立于 KV 表 |

## 9. 与其它模块的关系

### 9.1 向知识中心回流

记忆中心与知识中心是单向回流的上下游。长期记忆到知识候选，审批后生成 `kpv` 知识包版本，再由知识中心入库、评测、发布，最后被伙伴引用。

这条链上记忆中心只负责前半段：把运行经验整理成候选。后半段由知识中心按自己的门禁完成。跨过候选这一步，记忆就不再是记忆，而是待审的知识材料。

### 9.2 在协作链路上的注入

```mermaid
flowchart LR
    M["记忆中心 M10\n三层记忆 + 策略"] --> R[memory.recall 工具]
    R --> C["专家协作 M02\n运行时注入"]
    C --> T[任务中心 M03]
    P["数字伙伴 M05\nmemoryPolicy 策略来源"] --> M
    A["访问控制 M13\n候选审批"] --> M
    Z["持续验证 M14\n写路径零信任闸"] --> M

    style M fill:#f7efe6
```

三条关系值得单列。策略来源是伙伴，伙伴配置里的 `memoryPolicy` 决定这个岗位的记忆边界，不同的岗位该记不同的东西。运行时注入是工具，`memory.recall` 与 `knowledge.retrieve` 并列，但取数源不同。审批与放行在外部，候选审批看访问控制，写入放行看持续验证，记忆中心自己不做这两个判断。

## 10. 落地反思

### 10.1 这套设计成立的前提

记忆中心在三种条件下成立：企业明确哪些内容不该进记忆，有人定期跑提炼与清理，长期记忆的审批人真的会看内容。

第三条件最容易失守。审批页面上是一条条记录，审批人面对几十条候选时，通常只会看标题。记录本身写得含糊，审批就退化成盖章，晋升链上最关键的一道门也就形同虚设。

### 10.2 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做跨工作区共享 | 各工作区各自的策略与记录 | 同一个伙伴跨工作区不共享记忆，复制经验要另建记录 |
| 不做自进化决策 | 候选审批流 | Evolve 只出提案，提案没人审就一直挂着，记忆不会自己变好 |
| 不做权限体系 | M13 与 M14 | 记忆中心只按 `memoryCanRead` 与 `memoryCanChange` 过滤，判定口径一变它跟着变 |
| 不做硬删除 | 软删加存储层清理 | `revoked` 记录长期占用存储，平台内没有回收路径 |
| 不做向量库实现 | pgvector | 索引质量不在治理范围内，召回好坏只能从结果上看 |

### 10.3 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 记录写入没有角色门 | 工作区成员都能写短时与工作层记忆 | 污染记忆库的成本很低，治理只能靠长期层审批与提炼门槛兜底 |
| 列表不按状态过滤 | `GET /api/memory/records` 返回含 `expired` 与 `revoked` 的全部记录 | 过期与撤销的记忆仍出现在列表里，过滤责任落在前端 |
| 容量只统计活跃长期记忆 | `recountLongTermCapacityLocked` 只计 `status == active` | 撤销的记录不占配额，但也不释放存储 |
| 提炼是显式触发的批处理 | `refinement/run` 要有人调 | 不跑提炼，记忆就停在原层，晋升链不会自己往前走 |
| 记忆审计走旁路 | 写 `memory_audits`，不写 `audit.events` | 审计中心聚合之前，这些流水不在统一时间线上 |

这几条指向同一个取向：记忆是可以过期、可以撤销、也可以不完整的东西。平台把「这条记忆还算不算数」留给读的人判断，而不是替他做掉。

### 10.4 一次真实回看

回到开头那条身份证记录。它本可以在写入前被挡住：企业把含证件号的来源排除在可写范围之外；即使写进来了，长期层审批会让它停在候选；删除走软删，至少能查到是谁删的。

三件事都没有做，因为它进的是工作记忆——而工作记忆默认不设审批。记忆中心的分层不是为了好看，是为了让「该严的地方严」：短时与工作层追求可用，长期层与知识候选追求可控。企业要做的，是把敏感内容提前挡在第一层之外，而不是指望后三层兜底。

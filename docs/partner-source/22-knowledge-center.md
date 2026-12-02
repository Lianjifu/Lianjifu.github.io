# 模块 09 · 知识中心

> 本章拆解企智搭（QIZHIDA）的知识中心：企业知识资产如何以「知识包」为单位完成入库、加工、检索评测与发布，以及伙伴为什么只能引用已发布的知识版本。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 五中心里的知识供给位；编号与目录的错位 | 2 节 |
| 2 | 核心概念与数据模型 | 知识包生命周期、文档与加工任务、检索配置 | 3 节 |
| 3 | 关键调用链 | 建包发布、文档入库加工、检索的两条路径 | 3 节 |
| 4 | 界面与操作路径 | 目录页、工作台与六步向导 | 2 节 |
| 5 | 接口与落库 | 接口清单与落库集合总表 | 2 节 |
| 6 | 关键机制详解 | 召回率门禁、审批人分离、引用治理 | 3 节 |
| 7 | 护栏与异常处理 | 写权限、工作区边界与降级路径 | 2 节 |
| 8 | 量化指标 | 检索指标与发布门禁阈值 | 2 节 |
| 9 | 与其它模块的关系 | 供给链上的位置与记忆晋升回流 | 2 节 |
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
    subgraph FE["前端 features/knowledge"]
        F1["KnowledgePage 目录页"]
        F2["KnowledgePackagePage 包工作台"]
        F3["KnowledgeStudioRail 向导轨"]
        F4["PackageWorkbench 与 ProcessingWorkbench"]
    end
    subgraph API["后端前缀 /api/knowledge"]
        A1["handlers_packages 建包与包动作"]
        A2["handlers 文档与检索"]
        A3["handlers_jobs 加工、重建、重打分"]
        A4["handlers_eval 检索评测"]
        A5["handlers_sources 来源接入与同步"]
    end
    subgraph STORE["落库"]
        S1["knowledge_docs"]
        S2["knowledge_extra"]
        S3["rag_published_docs 向量侧"]
    end

    F1 --> F2 --> F3 --> F4
    F4 --> API
    API --> STORE
    A2 -.->|"检索优先走 sidecar"| S3
    A2 -.->|"sidecar 不可达则回退关键词"| S1
```

### 0.3 阅读路径建议

想快速了解知识中心怎么用，先看第 1 章与第 4 章；关心「为什么草稿态知识不能被伙伴引用」，直接跳到第 6 章的召回率门禁与审批分离；要做资产治理或接入新的知识来源，第 5 章的接口清单与第 7 章的边界说明是必读。

## 1. 模块定位与边界

### 1.1 它在五中心里的位置

数字伙伴平台的能力供给由五个中心承担：模型服务、知识中心、技能中心、记忆中心、消息渠道。知识中心负责其中**「企业知识」**这一类资产的接入、加工、检索评测、图谱与引用治理。

它与另外四个中心的分工是明确的：

| 能力域 | 知识中心的职责 | 不属于知识中心的部分 |
|---|---|---|
| 模型服务 | 不涉及 | 供应商接入、路由发布与回滚 |
| 知识中心 | 文档与来源接入、加工、检索与评测、知识包发布、引用治理 | 模型推理、路由选择 |
| 技能中心 | 不涉及 | Skill / MCP / Tool 的接入与沙箱执行 |
| 记忆中心 | 接收长期记忆晋升而来的**知识候选**并审核入库 | 三层记忆的读写与策略 |
| 消息渠道 | 不涉及 | 外部消息通道的投递与死信 |

组织单元是**知识包**。伙伴被装配时引用的是知识包的已发布版本，而不是散落的单篇文档。这个选择决定了后面所有治理动作都发生在「包」这一层：加工任务是包内的任务，召回率门禁是包级的门禁，引用治理追踪的是包与包之间的关系。

### 1.2 编号与目录的错位

`internal/knowledge` 的包注释里仍写着「M07 知识中心」，那是 M07 / M08 换号前的产物。**模块号以 `docs/` 分册与前端 `role-nav.ts` 为准：M07 是模型服务，M08 才是知识中心。**

同一套代码在三个地方露头，命名口径并不统一：

| 位置 | 标识 | 说明 |
|---|---|---|
| 后端包 | `internal/knowledge` | 包注释写 M07，实际是 M08 |
| 路由前缀 | `/api/knowledge` | 不含模块号 |
| 前端目录 | `features/knowledge` | 不含模块号 |

跨模块查代码时按路由前缀与分册编号对，不要按包注释推断架构。这类历史遗留不止一处，模型服务那一篇列了完整的编号对照表。

## 2. 核心概念与数据模型

### 2.1 知识包与六步生命周期

知识包有两条状态线：一条是向导步骤，一条是包状态机。

向导步骤由前端 `knowledge-ui.ts:115` 的 `PACKAGE_LIFECYCLE_STEPS` 定义，共六步：

| 步骤 | 名称 | 这一步在做什么 |
|---|---|---|
| 01 | 基本信息 | 命名、描述、可见范围 |
| 02 | 添加内容 | 上传文档或接入外部来源 |
| 03 | 加工处理 | 分块、写正文、建立索引任务 |
| 04 | 检索验证 | 用真实问题试检索，看召回与精度 |
| 05 | 知识图谱 | 看实体与关系，以及跨包引用 |
| 06 | 发布上线 | 版本置为已发布，供伙伴引用 |

包状态机定义在 `knowledge-ui.ts:100-113`：`draft → review（加工中）→ published（已发布）→ deprecated / archived`。状态迁移的守卫在第 6 章展开：**从 `review` 走到 `published` 这一步，同时要过治理审批与召回率门禁两道。**

### 2.2 文档与加工任务

文档是包的内容单元。每篇文档入库时写 `status: "indexing"` 并计算 `sizeKb`；正文不直接进数据库，而是写到本地 blob 目录并置 `blobPath`（`compat.go:26` 的 `writeKnowledgeBlob`），元数据才进 `knowledge_docs`。

加工任务挂在 `knowledge_extra["processingJobs"]` 上，入库时建成 `status: "queued"`，随后由后台 goroutine `RunKnowledgeJob` 推进；失败的任务停在 `failed` 态，只由前端显式重试。

| 对象 | 状态取值 | 落点 |
|---|---|---|
| 文档 | `indexing` 起，加工完成后可继续推进 | `knowledge_docs` + 本地 blob 目录 |
| 加工任务 | `queued` 起，到成功或失败 | `knowledge_extra["processingJobs"]` |
| 知识包 | `draft` / `review` / `published` / `deprecated` / `archived` | `knowledge_extra["packages"]` |

### 2.3 检索配置、评测与图谱视图

`knowledge_extra` 是一个多键集合，把十二类用途不同的数据放在同一份文档里：

- `packages` 知识包定义与状态 · `sources` 外部来源及同步状态
- `governance` 知识侧治理配置（含高风险变更审批开关）· `processingJobs` 加工任务队列
- `retrievalProfiles` 检索配置档案 · `evaluations` 评测记录 · `eval` 评测集与结果
- `graphEntities` 图谱实体 · `graphRelations` 图谱关系（**展示视图**）
- `bindings` 跨包引用绑定 · `citationTrace` 引用追踪链路
- `chunksTop` 重打分后的高分分块

真正需要向量检索的数据不在这里，而在 RAG sidecar 的 `rag_published_docs` 表（pgvector，迁移 `0004_pgvector.sql:8`）。控制面存的是**元数据与配置**，向量存的是**可检索的语料**——这条分界决定了无 sidecar 时的降级行为。

## 3. 关键调用链

### 3.1 建包、发布与包动作

包的创建与列目录走同一组路由：`GET /api/knowledge/packages` 走 `KnowledgeListFiltered(r, "packages")`，`POST /api/knowledge/packages` 走 `CreateKnowledgePackage`。包动作统一走一个入口，用 action 区分：

```text
POST /api/knowledge/packages/{id}/publish | process | attach | update | delete
  → KnowledgePackageAction
    → requireKnowledgeWrite          写权限校验
    → publish 分支读 governance.highRiskChangeApproval
    → EvaluateWrite(r, "knowledge", "publish", policyInput)
    → 召回率门禁：recall < 50 直接拒绝发布
```

三个动作的落库各不相同：`attach` 走 `attachDocsToPackageLocked` 把文档挂进包；`publish` 把版本状态置为已发布；最后统一写 `knowledge_extra["packages"]` 并 `persistKnowledgeExtra()`。

### 3.2 文档入库与加工流水线

入库这一步串起了校验、落盘、挂包与起任务四件事：

```mermaid
sequenceDiagram
    participant U as 前端 useKnowledgeController
    participant H as CreateKnowledgeDoc
    participant B as writeKnowledgeBlob
    participant S as Store
    participant J as RunKnowledgeJob

    U->>H: POST /api/knowledge/docs
    H->>H: requireKnowledgeWrite 与 title 非空
    H->>B: 写正文到本地 blob 目录
    B-->>H: blobPath
    H->>S: append KnowledgeDocs，status 为 indexing
    H->>S: appendKnowledgeAuditLocked
    H->>S: ensureDraftPackageLocked 或 packageExistsLocked
    H->>S: attachDocsToPackageLocked
    H->>S: processingJobs 建 queued 任务
    H->>S: Persist knowledge_docs 与 persistKnowledgeExtra
    H->>J: go RunKnowledgeJob
    J-->>S: 加工完成，更新索引与状态
```

文档的评审与删除是两条独立接口：`POST /api/knowledge/docs/review` 与 `POST /api/knowledge/docs/delete`。

### 3.3 检索：优先语义，回退关键词

检索是知识中心对外最常用的能力，入口只有一个：

```text
POST /api/knowledge/retrieve
  → requireKnowledgeRead
  → retrievePublishedNormalized
      ├─ RAGRetrieveForConnect（sidecar，QZDA_RAG_URL）
      │    └─ 命中后 filterRetrieveToPublished 过滤到已发布语料
      └─ sidecar 不可达 → 回退 Store.KnowledgeDocs 关键词匹配
                          （仅 status 为 published / ready）
  → RecordUsageWS(ws, "rag", 1, corr)
```

响应体的形状是固定的：`{ query, results, backend, correlationId, metrics{recall, precision, p95Latency, hitRate} }`，sidecar 缺失时额外标记 `degraded: true`。**这个字段是运维与业务共同看的信号**：只要它在，说明这次回答的知识部分来自关键词匹配，语义召回没有参与。

## 4. 界面与操作路径

### 4.1 目录页与包工作台

前端在 `features/knowledge/components/` 下分三层：`KnowledgePage.tsx` 是目录页，渲染 `KnowledgeTab.Packages`；`KnowledgePackagePage.tsx` 与 `KnowledgePackageCreatePage.tsx` 是包内工作台与建包入口；`KnowledgeDocPage.tsx`、`KnowledgeSourcePage.tsx`、`KnowledgeUploadPage.tsx` 分别对应文档页、来源页与上传页。`PackageWorkbench.tsx` 与 `ProcessingWorkbench.tsx` 承载包工作台与加工工作台，`KnowledgeStudioRail.tsx` 是六步向导轨，`KnowledgeModals.tsx` 收各类弹窗。数据层集中在 `useKnowledgeController.ts`，所有请求从这里发出。

### 4.2 六步向导与接口对应

向导的每一步都对应一组后端接口，串起来正好是「从原料到已发布」的全过程：

- **01 基本信息** → `POST /api/knowledge/packages`，包落在 `packages` 键，状态 `draft`。
- **02 添加内容** → `POST /api/knowledge/docs` 与 `POST /api/knowledge/sources`。
- **03 加工处理** → `POST /api/knowledge/processing-jobs/{id}/retry` 与 `POST /api/knowledge/reindex`。
- **04 检索验证** → `POST /api/knowledge/retrieve` 与 `POST /api/knowledge/evaluations/run`。
- **05 知识图谱** → `GET /api/knowledge/citation-trace` 与 `GET/PATCH /api/knowledge/governance`。
- **06 发布上线** → `POST /api/knowledge/packages/{id}/publish`，版本置 `published`。

另有两条不挂在向导上但常用的接口：`POST /api/knowledge/chunks/rescore`（重打分，结果写 `chunksTop`）与 `POST /api/knowledge/sources/{id}/sync`（来源同步）。

## 5. 接口与落库

### 5.1 接口清单

知识中心的接口按用途分五组：

| 组 | 接口 | 用途 |
|---|---|---|
| 包 | `GET/POST /api/knowledge/packages` · `POST /api/knowledge/packages/{id}/{action}` | 列包、建包、发布 / 加工 / 挂载 / 更新 / 删除 |
| 文档 | `POST /api/knowledge/docs` · `/docs/review` · `/docs/delete` | 入库、评审、删除 |
| 加工 | `POST /api/knowledge/processing-jobs/{id}/retry` · `/reindex` · `/chunks/rescore` | 重试、重建索引、重打分 |
| 检索与评测 | `POST /api/knowledge/retrieve` · `/evaluations/run` · `GET /api/knowledge/eval` · `GET /api/knowledge/chunks/top` | 检索、评测、查看高分分块 |
| 治理与来源 | `GET /api/knowledge/citation-trace` · `GET/PATCH /api/knowledge/governance` · `POST /api/knowledge/sources` · `/sources/{id}/sync` | 引用追踪、治理配置、来源接入 |

### 5.2 落库集合

| store 集合 / 键 | collection | PG 表 | 说明 |
|---|---|---|---|
| `KnowledgeDocs` | `knowledge_docs` | `platform.kv_documents` | 文档元数据；正文在本地 blob 目录 |
| `KnowledgeExtra` | `knowledge_extra` | `platform.kv_documents` | 十二个键的集合，详见 2.3 |
| `KBList` | — | 内存态 | 不持久化 |
| （RAG 侧车） | — | `rag_published_docs` | pgvector，存放可检索语料 |

控制面落 `platform.kv_documents` 这张通用 KV 表，主键是 `(collection, workspace_id, id)`，payload 是 JSONB。知识与工作区的绑定就落在 `workspace_id` 这一列上——**知识包天然是工作区隔离的资产**。

## 6. 关键机制详解

### 6.1 召回率门禁：发布不是保存

知识包从 `review` 到 `published` 有两道独立的闸。

第一道是**召回率门禁**：包的检索评测里 `recall` 低于 **50** 时直接拒绝发布。这条门禁把「知识不可用」挡在发布之前——如果一个包的问题检索不到，伙伴引用它只会在对话里给出更差的答案，而责任会落在协同层，排查成本极高。

第二道是**治理审批**：当 `knowledge_extra["governance"].highRiskChangeApproval` 打开时，发布动作进入 `EvaluateWrite(r, "knowledge", "publish", policyInput)`。策略判定为 `pending_approval` 时，**提交人与审批人必须分离**。

### 6.2 审批人分离：为什么提交时要小心

在 `pending_approval` 分支里，平台把 submitter 与 approver 拆开处理，目的是**避开职责分离（SoD）的误判**。如果把提交人同时填进两个字段，策略引擎会认为「提交人自批」，于是永远卡在待审。

这里有一个容易被忽略的细节：在写路径策略闸 `evaluateWriteLocked` 里，**只有 action 为 `approve` 时才会把当前用户填进 `ApproverID`**。把 `submit` / `release` 也当成审批动作去填，审批人就会等于提交人，误触发「提交人不可自批」。知识中心的发布恰好是这类「不是 approve 但需要审批」的动作，所以它必须走单独的分离逻辑。

### 6.3 引用治理与知识图谱

第 05 步的两组数据是同一件事的两面：

- **图谱**（`graphEntities` / `graphRelations`）：实体与关系，是加工产物上的展示视图，回答「这个包里讲的是哪些概念、它们怎么关联」。
- **引用追踪**（`citationTrace` / `bindings`）：跨包引用，回答「这份结论引用了哪个包的哪段语料」。

两者的分工是刻意的：**图谱帮助人理解知识，引用追踪帮助人审计知识。** 把它俩混为一谈，就会做出一个看起来很聪明但追不责的图谱。

### 6.4 知识的 owner 与更新周期

平台管的是知识包的加工、检索与发布。企业要管的是一件平台管不了的事：**谁负责让这个包保持有效。**

企业的知识有三种寿命，它们要求不同的处理：

| 寿命 | 例子 | 处理方式 |
| --- | --- | --- |
| 跟着制度走 | 报销标准、考勤规则 | 制度变更时重发一版 |
| 跟着周期走 | 排班表、值班表 | 按周期发布新版 |
| 跟着事件走 | 应急预案、组织架构 | 事件后更新，不必常态维护 |

第二种最容易被忽略。按周期走的知识如果没有发布节奏，就会一直挂着旧版本——而旧版本在检索里照样能被命中，答得也照样自信。

每类知识都要定三件事：

| 要定的 | 说明 |
| --- | --- |
| owner | 谁对内容负责，变更由谁发起 |
| 更新触发条件 | 什么事件算「该更新了」 |
| 过期处理 | 长期不更新的包怎么处理 |

第三行的处理方式有三种，平台不替企业选：到期下架、到期标注、到期自动重发旧版。**最差的一种是放任不管**——它让一个过期的包继续以正式资产的身份被引用。

owner 这一项在平台上的体现是发布审批人。`governance.highRiskChangeApproval` 打开时，发布进入审批流，提交人与审批人分离——**这个审批人最好是内容 owner 之外的人**，因为内容 owner 天然会认为自己的版本没问题。平台能保证两个人不同，不能保证两个人有独立的判断。

### 6.5 企业知识的三种来源

企业的知识通常来自三个地方，它们的加工方式不同：

| 来源 | 形态 | 加工要点 |
| --- | --- | --- |
| 文档 | 文件、网页、Wiki | 切分粒度决定召回质量 |
| 数据 | 表格、记录、导出 | 需要先有稳定的主键与更新方式 |
| 问答 | 历史工单、聊天记录 | 需要人工筛掉含个人信息的样本 |

第三种在企业里最常见，也最容易出事。历史工单是评测集的好来源（见 业务 07），但直接拿去建知识包会把处理过真实个人信息的文本带进知识库。

处理办法是先做一次脱敏筛选再入库，而不是等召回之后再看回答里有没有敏感信息。**知识包一旦发布，它的内容就会被引用，撤回的成本远高于入库前的检查成本。**

## 7. 护栏与异常处理

### 7.1 写权限与工作区边界

| 错误码 | 触发条件 |
|---|---|
| `E_KNOWLEDGE_WRITE_FORBIDDEN` | 没有知识写权限 |
| `E_WORKSPACE_SCOPE` | 显式传入未授权的工作区 |
| `E_BAD_REQUEST` | title 为空、content 与 snippet 同时为空、召回率不达标、重建索引失败 |

权限助手有两个：`requireKnowledgeRead`（`helpers.go:87`）与 `requireKnowledgeWrite`（`helpers.go:96`）。工作区边界由 `requireWorkspaceAccess` 统一把守——`x-workspace-id` 只能在身份已绑定的成员集合内选择，显式传入未授权工作区直接 403。

### 7.2 降级路径：不假装成功

知识中心对失败的处理有一条明确纪律：**降级要说出来。**

- **检索**：sidecar 不可达时回退关键词匹配，并在响应里标 `degraded: true`。
- **加工**：任务失败留在失败态，由前端显式重试，不静默重跑。
- **发布**：评测不达标就拒绝，**不做「先发布再说」**。

第三条尤其重要：知识资产一旦发布就会被伙伴引用，被引用的版本是发布态的快照，后面改包也不会自动更新已引用的伙伴。**在发布这一步含糊，等于把错误结论固化进线上岗位。**

## 8. 量化指标

### 8.1 检索侧指标

检索接口在响应里返回四个指标，构成检索质量的最小闭环：

| 指标 | 含义 | 用在哪 |
|---|---|---|
| `recall` | 召回率，目标语料被找回的比例 | 发布门禁（低于 50 拒绝） |
| `precision` | 精度，返回内容里相关内容的比例 | 调检索配置与分块策略 |
| `p95Latency` | 95 分位检索延迟 | 判断能否放进对话主链路 |
| `hitRate` | 命中率，有返回的比例 | 识别「检索不到」的对话 |

这四个指标是检索评测与运行时检索**共用**的同一套口径，所以第 04 步「检索验证」里看到的数，和线上对话里看到的数可以互相印证。

### 8.2 发布门禁与加工指标

发布侧只有一个硬阈值：**召回率下限 50**。其余可量化的口径分散在状态与配置里——重打分取样量是已就绪 / 已发布的前 10 条（写入 `chunksTop`），加工任务初始态为 `queued`，文档初始态为 `indexing`，包状态共 5 种，向导共 6 步。这些值都不是「性能指标」，而是**流程位置的刻度**：任何一个对象出现在非初始状态上，都说明它正在流水线里。

## 9. 与其它模块的关系

### 9.1 在供给链上的位置

知识中心是「供给—装配」这条链的第一环。伙伴引用知识的方式有硬约束：**只能引用已发布版本**。草稿态的包、`review` 状态下的包，模型服务与协作层都拿不到。

```mermaid
flowchart LR
    S1["知识中心 M08\n知识包已发布"] --> P["数字伙伴 M05\n绑定已发布版本"]
    S2["技能中心 M09\n技能已发布"] --> P
    S3["模型服务 M07\n路由已发布"] --> P
    P --> C["专家协作 M02\n知识检索工具"]
    M1["记忆中心 M10\n长期记忆"] -.->|"候选需审核"| S1

    style S1 fill:#f7efe6
    style P fill:#f7efe6
```

### 9.2 与记忆中心的回流关系

记忆中心和知识中心是**单向回流的上下游**：长期记忆在记忆中心只能形成**知识候选**，候选通过审批后生成一个 `kpv` 前缀的知识包版本（`knowledge_package` id），再进知识中心走正常的入库与发布流程。

这条链上有两个刻意的「不允许」：

1. **长期记忆不能直通权威知识。** 记忆是运行期的观察，权威知识要有出处与审核。
2. **知识候选不能自动发布。** 候选审批通过只是获得入库资格，入库后仍要过召回率门禁才能被伙伴引用。

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做向量检索：语义召回整体放在 `qzda-rag` sidecar | sidecar | sidecar 停摆时平台没有第二套向量实现，只能退回关键词匹配 |
| 不做内容生产：只接收上传与文档来源 | 内容团队与记忆中心 | 召回率不达标时平台给不出「该补什么」，只能把包打回 |
| 不做模型调用：检索只返回片段与指标 | 协作层与模型服务 | 片段有没有被用上、答得对不对，知识中心看不到 |
| 不做跨包去重：包是独立发布单元 | 建包的人 | 同一份制度被两个包各收一份，改一处不会同步另一处 |
| 不做图数据库：实体与关系落在 `knowledge_extra` 的 JSONB 键里 | 无 | 只能按包查看，做不了跨全部知识的图查询 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 正文存节点本地磁盘 | `writeKnowledgeBlob` 写 `data/knowledge-blobs/<ws>/<docId>.txt` | 换节点或容器重建后文件不在，`readKnowledgeBlob` 静默回落到内存 snippet |
| 加工任务由进程内 goroutine 推进 | `go RunKnowledgeJob`，重启后没有续跑 | 停在 `queued` / `running` 的任务要人工重试，状态不会自己前进 |
| 十二类数据共用一个文档 | `knowledge_extra` 是多键集合 | 改一个键要重写整份文档，并发写靠进程内锁排队 |
| 检索只覆盖已发布语料 | 回退路径匹配 `published` / `ready` | 草稿与加工中的文档既检索不到，也不会返回「还没准备好」 |
| 图谱实体按文档标题生成 | 加工任务为每篇文档建一个 `runbook` 实体 | 图谱只反映「有哪些文档」，不反映文档内部讲的关系 |

前两条属于同一类问题：知识中心的持久化边界画在「元数据进 PG、正文进本地盘、任务进内存」三处，任何一处换了运行环境，另外两处都不会跟着报错。**它保证流程能走下去，不保证数据永远都在。**

### 10.3 阅读导航

下一章进入 **模块 10 · 技能中心**，讲五中心的第三个：技能怎样被扫描、签名、安装，又怎样在沙箱里跑起来。知识包回答伙伴「知道什么」，技能回答它「能做什么」，两者在伙伴装配时一起被引用。

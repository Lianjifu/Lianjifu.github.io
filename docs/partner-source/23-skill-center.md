# 模块 10 · 技能中心

> 本章拆解技能中心：Skill、MCP 与 Tool 怎样被接入、扫描、签名、安装并在沙箱里执行，以及「平台工具」与「岗位包」为什么必须分开讲。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 技能中心的三张面孔；角色与权限面 | 2 节 |
| 2 | 核心概念与数据模型 | 技能、集成、目录、岗位包与平台工具 | 3 节 |
| 3 | 关键调用链 | 创建导入、执行沙箱、生命周期与升级 | 3 节 |
| 4 | 界面与操作路径 | 启用清单、运行治理、商店与岗位包 | 2 节 |
| 5 | 接口与落库 | 接口清单与落库集合总表 | 2 节 |
| 6 | 关键机制详解 | vetter 扫描、签名信任锚、平台工具与岗位包 | 3 节 |
| 7 | 护栏与异常处理 | fail-closed 纪律与错误码 | 2 节 |
| 8 | 量化指标 | 有效期、批次与健康信号 | 2 节 |
| 9 | 与其它模块的关系 | 供给链、沙箱与契约 | 2 节 |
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
    subgraph FE["前端 features/skills"]
        F1["SkillsPage 两个一级 Tab"]
        F2["Catalog 与 CatalogStore 技能商店"]
        F3["Integration 与 PlatformTools"]
        F4["Packages 岗位包"]
    end
    subgraph API["后端 internal/skills"]
        A1["handlers 清单与创建"]
        A2["handlers_catalog 上架与同步"]
        A3["handlers_detail_actions 动作族"]
        A4["handlers_execute 执行"]
        A5["handlers_governance 运行治理"]
        A6["vetter 与 manifest"]
    end
    subgraph OUT["外部依赖"]
        S1["qzda-sandbox 8093 沙箱"]
        S2["外部 MCP server"]
        S3["签名信任锚 workspace_publisher_keys"]
    end

    F1 --> F2 --> F3 --> F4
    FE --> API
    A4 --> S1
    A1 --> S3
    API -.-> S2
```

### 0.3 阅读路径建议

想知道一个技能从外面进来要过几道闸，读第 3.1 节与第 6 章；关心技能运行时到底跑在哪儿，读第 3.2 节与第 7 章；要把办公开箱的岗位包装进工作区，读第 6.3 节。

## 1. 模块定位与边界

### 1.1 技能中心的三张面孔

技能中心在界面上不是一个功能页，而是**三张并列的面孔**，分别回答三个不同的问题：

| 面孔 | 前端位置 | 回答的问题 |
|---|---|---|
| 启用清单 | `SkillsTab.Catalog` | 我这个工作区里现在能用什么技能 |
| 技能商店 | `SkillsTab.CatalogStore` | 组织里还有哪些技能可以上架给我 |
| 运行治理 | `SkillsTab.Governance` | 这些技能跑得怎么样、坏没坏、要不要先隔离 |

再加两个辅助视图：`SkillsTab.Packages` 管岗位包，`SkillsTab.Integration` 管 MCP / Tool 连接器。详情页 `SkillsDetailPage.tsx` 侧栏带 sparkline 与概览仪表盘，把单技能的调用趋势摆在一屏内。

### 1.2 角色与权限面

技能中心的权限位集中在 `internal/auth/permissions.go`，三个角色各持一份：

| 能力 | admin | user | auditor |
|---|---|---|---|
| 查看技能与集成（`skill.read`） | ✓ | ✓ | ✓ |
| 创建、导入、安装（`skill.write`） | ✓ | ✓ | — |
| 执行（`skill.execute`） | ✓ | ✓ | — |
| 绕过 vetter（`skill.vet.override`） | ✓ | — | — |
| 轮换发布者密钥（`publisher_key.rotate`） | ✓ | — | — |

权限位之外还有一道审批闸：非 admin 上架高风险或 global / org 可见技能时必须带 `approvalTicket`，否则返回 `E_RELEASE_REQUEST_REQUIRED`。**auditor 能看清单与健康，不能安装也不能执行**——审计视角看到的是「装了什么、跑得怎样」，不是「让它跑一次」。

## 2. 核心概念与数据模型

### 2.1 五种容易混淆的对象

技能中心的数据模型里有五个名词长得像，但生命周期完全不同：

| 对象 | 是什么 | 谁产生 |
|---|---|---|
| 技能（Skill） | 一个可被调用的能力单元，带名称、描述、风险等级与状态 | 人工创建、批量导入、包导入、流程发布 |
| 集成（Integration） | 技能与外部系统 / MCP server / 平台的连接配置 | 导入或手工登记 |
| 目录项（Catalog） | 技能在商店里的上架条目，同名同版本同范围下会替换 | 上架动作 |
| 岗位包（Pack） | 一组技能的打包分发单位，如 `office`、`general` | 平台内置或运营方制作 |
| 平台工具（platformTool） | Harness 内置工具，如 `knowledge.retrieve` | 代码内置，不可安装 |

### 2.2 技能的生命周期与风险等级

创建技能时走 `requireSkillWrite`，校验名称与描述非空，再用 `normalizeRiskLevel` 归一风险等级。**高风险技能的初始状态是 `status: "beta"` 且 `lifecycleStatus: "pending_approval"`**——新建即待审，不存在「先建出来再说」。

其余动作由生命周期端点推进：`preflight` 预检、`install` 安装、`uninstall` 卸载、`lifecycle` 改状态、`upgrade` 升级、`upgrade-plan` 先看升级计划。

| 端点 | 语义 | 落库 |
|---|---|---|
| `POST /api/skills/{id}/preflight` | 安装前体检 | 不落库 |
| `POST /api/skills/{id}/install` | 安装到当前工作区 | `Store.Skills` · `Store.SkillIntegrations` |
| `POST /api/skills/{id}/uninstall` | 卸载 | 同上 |
| `PATCH /api/skills/{id}/lifecycle` | 改生命周期状态 | `Store.Skills` |
| `POST /api/skills/{id}/upgrade` | 升级 | `Store.SkillExtra["versions"]` |
| `POST /api/skills/{id}/upgrade-plan` | 只算计划不落库 | 不落库 |

### 2.3 五个落库集合

| store 集合 | collection | 装什么 |
|---|---|---|
| `Skills` | `skills` | 技能定义、状态、风险等级 |
| `SkillCatalog` | `skill_catalog` | 商店上架条目，id 前缀 `sc` |
| `SkillHealth` | `skill_health` | 健康状态与调用统计 |
| `SkillIntegrations` | `skill_integrations` | 与外部系统的连接配置 |
| `SkillExtra` | `skill_extra` | `permissions` · `governance` · `runtime` · `versions` · `bindings` · `incidents` · `events` · `trends` · `policies` |

`SkillExtra` 是多键集合：权限与治理策略在 `permissions` 与 `governance`，运行态在 `runtime`，版本与绑定在 `versions` 与 `bindings`，运营侧的故障、事件与趋势在 `incidents`、`events`、`trends`。

## 3. 关键调用链

### 3.1 创建、导入与上架

三条入口写同一个集合，但门禁强度依次递增：

```text
POST /api/skills                  单个创建 → 高风险置 beta + pending_approval
POST /api/skills/import           批量导入 → 逐项建技能 + 集成
POST /api/skills/import-package   包导入   → vetter 扫描 → 签名校验 → 落盘
```

包导入是最严的一条，链路如下：

```mermaid
sequenceDiagram
    participant U as 前端 SkillsCreatePage
    participant H as importSkillPackage
    participant V as vetter.RunBytes
    participant K as verifyImportSignature
    participant S as Store

    U->>H: POST /api/skills/import-package
    H->>H: readSkillPackageUpload 与 parseSkillPackage
    H->>V: 扫描上传文件
    V-->>H: Deny 则 E_SKILL_VET_DENIED
    H->>K: 按 skillSignaturePolicy 校验签名
    K-->>H: 缺失 / 非法 / 未知公钥则报错
    H->>S: materializeSkillPackage 落盘
    H->>S: 写 Store.Skills
```

vetter 的 Deny 只有持 `skill.vet.override` 权限的人可以绕过，**绕过本身会记审计**。

上架是另一条独立路径：`POST /api/skills/catalog/publish` 要求 `requireSkillWrite`、skillId 必填、`skillSupplyChainGate(candidate)` 不为 blocked；高风险或 global / org 可见且操作者不是 admin 时必须带 `approvalTicket`，否则返回 `E_RELEASE_REQUEST_REQUIRED`。**非 admin 无权发布 global 或 org 可见的技能。**

### 3.2 执行：授权、令牌、沙箱

技能执行的完整链路是技能中心最需要讲清楚的一段：

```text
POST /api/skills/execute
  → auth.Has(id, "skill.execute")
  → 查 Store.Skills（无则 E_NOT_FOUND）
  → evaluateSkillSandboxPolicyLocked   拦截则 E_ZERO_TRUST_DENY 或 E_RATE_LIMITED
  → EvaluateZeroTrust(id, "skill", "run", "internal", …)
  → EvaluateWrite(r, "skill", "run")
  → auth.MintRunToken(skillID, ws, actorID, mergedEgress, 5min)
  → callSandbox → POST qzda-sandbox:8093 /v1/execute
  → maskSkillOutput（按 dataMaskingEnabled 脱敏）
  → recordSkillInvocationLocked → SkillHealth 与 SkillExtra 的 trends
```

注意顺序：**沙箱策略、零信任、静态写路径三道闸都在发令牌之前**。令牌只在全部放行后才铸造，且只活 5 分钟。

产物通过 `/api/skill-artifacts/` 提供下载与 inline 预览（`ServeSkillArtifact` 与其预览、幻灯片 PNG 两个变体）。

### 3.3 运行治理动作

`SkillsTab.Governance` 提供的读接口是 `governance/overview`、`/health`、`/incidents`、`/events`、`/trends`，写接口是 `POST /api/skills/{id}/revalidate`、`/isolate` 与 `POST /api/skills/governance/batch`。

批量动作走 `requireSkillWrite`，逐技能调 `ensureSkillHealthLocked` 确保有健康记录，再执行暂停或恢复，然后 `AppendAudit` 并 `persistSkills()`。

## 4. 界面与操作路径

### 4.1 两个一级 Tab

`SkillsPage.tsx` 只有两个一级 Tab，但信息密度很高：

- **启用清单**（key 为 `workspace`）：当前工作区已装的技能、商店目录、岗位包、平台工具、MCP 集成。
- **运行治理**（key 为 `governance`）：总览、健康、故障、事件、趋势，以及逐技能的复检与隔离。

详情页 `SkillsDetailPage.tsx` 把概览仪表盘、侧栏与 sparkline 放在一起，右侧动作区提供「测试」（走 `POST /api/skills/{id}/test`，实际执行一次）、卸载、生命周期、升级、权限与治理配置。

### 4.2 岗位包的安装路径

`GET /api/skills/packs` 按工作区返回 `installed`、`installedCount`、`missingSkills` 与 `platformTools` 清单。安装入口是 `POST /api/skills/apply-pack/{id}`，装入**当前工作区**。

| 包 | 冷启动行为 | 说明 |
|---|---|---|
| 平台工具 | 免安装 | Harness 内置，`installed` 列表里不出现，只在 `platformTools` 清单中 |
| 通用包 `general` | 自动装到各工作区 | 冷启动 `autoInstall` |
| 办公包 `office` | 自动装到各工作区 | summarize / docx / pdf / pptx / spreadsheets / diagram-maker 加 3 个通用推理助手 |
| 协作扩展 / 重依赖 / 全量 | 需 `apply-pack` | 重依赖须带审批单号 |

`GET /api/skills/dependency-matrix` 给出的依赖矩阵，就是判断「装这个包还缺什么」的依据。

## 5. 接口与落库

### 5.1 接口清单

| 组 | 接口 |
|---|---|
| 清单与创建 | `GET /api/skills` · `POST /api/skills` · `POST /api/skills/import` · `POST /api/skills/import-package` |
| 商店 | `GET /api/skills/catalog` · `POST /api/skills/catalog/sync` · `POST /api/skills/catalog/publish` |
| 详情动作 | `POST /api/skills/{id}/preflight` · `/install` · `/uninstall` · `POST /api/skills/{id}/test` · `PATCH /api/skills/{id}/lifecycle` · `PATCH /api/skills/{id}/governance` · `PATCH /api/skills/{id}/permissions` · `POST /api/skills/{id}/runtime` · `POST /api/skills/{id}/upgrade` · `/upgrade-plan` |
| 执行 | `POST /api/skills/execute` · `GET /api/skill-artifacts/…` |
| 运行治理 | `GET /api/skills/governance/overview` · `/health` · `/incidents` · `/events` · `/trends` · `POST /api/skills/{id}/revalidate` · `/isolate` · `POST /api/skills/governance/batch` |
| 岗位包与集成 | `GET /api/skills/packs` · `GET /api/skills/dependency-matrix` · `POST /api/skills/apply-pack/{id}` · `GET/POST /api/mcp-connections` · `/api/tools` · `/api/skill-integrations/*` |

### 5.2 落库集合

五个集合全部落在 `platform.kv_documents`，靠 `collection` 区分：

| store 集合 | collection | PG 表 |
|---|---|---|
| `Skills` | `skills` | `platform.kv_documents` |
| `SkillCatalog` | `skill_catalog` | `platform.kv_documents` |
| `SkillHealth` | `skill_health` | `platform.kv_documents` |
| `SkillIntegrations` | `skill_integrations` | `platform.kv_documents` |
| `SkillExtra` | `skill_extra` | `platform.kv_documents` |
| （签名信任锚） | `workspace_publisher_keys` | `platform.kv_documents` |

## 6. 关键机制详解

### 6.1 vetter：七类危险规则

包导入前的扫描由 `internal/skills/vetter/` 完成，共七类规则：

| 规则类 | 抓什么 |
|---|---|
| credential | 硬编码凭据 |
| destructive | 破坏性操作 |
| egress | 违规外部出口 |
| escalation | 权限提升 |
| persistence | 持久化驻留 |
| common | 通用不良实践 |

命中 Deny 时返回 `E_SKILL_VET_DENIED`。**唯一的绕过口子是 `skill.vet.override` 权限，而且绕过会留审计记录**——这意味着「谁放行了这个危险包」永远查得到。

### 6.2 签名：信任锚与策略分级

签名校验由 `verifyImportSignature` 完成，公钥经 `ResolvePublisherKey` 解析。策略由 `skillSignaturePolicy()` 分级：

| 模式 | 策略 | 含义 |
|---|---|---|
| dev | `PolicyAny` | 任意受信发布者密钥即可，**但仍然要求签名** |
| pro | `PolicyWorkspace` | 必须使用本工作区的发布者密钥 |

三种失败各有独立错误码：`E_SKILL_SIGNATURE_MISSING`（没签）、`E_SKILL_SIGNATURE_INVALID`（签名不符）、`E_SKILL_SIGNATURE_UNKNOWN_KEY`（公钥未知）。

dev 模式宽松但不豁免签名——这一点常被误解成「开发环境可以不签」，实际不是。宽松的是**谁能签**，不是**要不要签**。

### 6.3 平台工具与岗位包：为什么必须分开

这是技能中心最容易被误解的一处。平台工具（如 `knowledge.retrieve`）由 Go Harness 内置，**冷启动即用，无需岗位包安装**，因此不出现在 `installed` 列表里，只出现在 `platformTools` 清单中。

| 维度 | 平台工具 | 岗位包技能 |
|---|---|---|
| 来源 | 代码内置 | 上传 / 导入 / 流程发布 |
| 安装 | 不需要 | 冷启动 autoInstall 或 `apply-pack` |
| 出现在 `installed` | 否 | 是 |
| 是否过 vetter 与签名 | 否 | 是 |
| 能否被卸载 | 否 | 是 |

分开的理由是**信任等级不同**：内置工具随版本发布、由代码评审保证；岗位包技能是运行期引入的外部代码，必须过扫描与签名两道闸。

### 6.4 企业系统接进来的三条路

企业想接一个既有系统（工单、ERP、CMDB、OA），在技能中心里有三个落点。选哪条路，取决于要读还是写、动作能不能逐条判定、出错能不能回滚。

| 路径 | 形态 | 适合 | 要过的闸 |
| --- | --- | --- | --- |
| 技能包 | 上传带 manifest 的技能 | 有明确接口的系统动作 | vetter + 签名 + 沙箱 |
| MCP | 接入已有 MCP 工具 | 生态里现成的工具 | 工具定义 + 沙箱 + 能力契约 |
| 知识包 | 文档与只读数据 | 只需要引用、不需要动作 | 加工 + 召回评测 |

三条路的治理强度依次递减，但**动作能力也依次递减**。只读的东西走知识包最省事，一旦要写就必须落到技能或 MCP，因为只有它们能挂到沙箱、凭据与门禁上。

接入时最容易忽略的是**凭据的边界**。技能执行时拿到的是沙箱范围内的运行令牌（HMAC RunToken，5 分钟 TTL，绑定 skill / workspace / actor / egress），不是长期密钥。这条设计让「一个技能能用到哪个系统的哪个凭据」变得可查——企业审计时能直接回答，而不需要去翻技能代码。

三步走一条接一条接，不要一次接完：

| 阶段 | 接入什么 | 先验证什么 |
| --- | --- | --- |
| 一 | 只读技能或知识包 | 取回来的数据是不是企业以为的那份 |
| 二 | 写技能，先写无害的字段 | 写入的是不是正确的对象 |
| 三 | 写技能，涉及外部可见的动作 | 门禁与审批链是不是真的拦得住 |

每一阶段接完都要重跑评测。系统换了，场景的依据也跟着换了，评测集不跟着换，分数衡量的仍然是上一套依据。

## 7. 护栏与异常处理

### 7.1 沙箱的 fail-closed 纪律

`qzda-sandbox` 是独立进程（Python FastAPI，`:8093`），它有四条硬纪律：

| 约束 | 行为 |
|---|---|
| RunToken HMAC 密钥 | 三处查找：Docker secrets 挂载的环境变量文件 → 环境变量 → 硬编码默认值；**三处全缺启动即抛 RuntimeError** |
| 硬编码占位密钥 | `qzda-skill-run-dev` 在生产**拒收** |
| 包签名 | `QZDA_SANDBOX_TRUSTED_KEY_IDS` 未设 → 所有 `signed_by` 判失败 |
| 解释器白名单 | `.js` / `.mjs` / `.ts` **直接拒绝**并返回 `unsupported_interpreter`，**不回退到别的解释器** |

最后一条尤其值得记住：**不回退**意味着平台不会「聪明地」换一个解释器继续跑——语言不被允许就是不被允许。

### 7.2 错误码与失败语义

| 错误码 | 触发条件 | 含义 |
|---|---|---|
| `E_SKILL_VET_DENIED` | vetter 判 Deny | 包有危险规则 |
| `E_SKILL_SIGNATURE_MISSING` / `_INVALID` / `_UNKNOWN_KEY` | 签名缺失 / 不符 / 公钥未知 | 发布者不可信 |
| `E_ZERO_TRUST_DENY` | 沙箱策略拦截 | 运行时零信任拒绝 |
| `E_RATE_LIMITED` | 沙箱策略判定超限 | 触发限流 |
| `E_RUNTIME_UNAVAILABLE` | 沙箱不可达 | 执行环境不可用 |
| `E_RELEASE_REQUEST_REQUIRED` | 上架缺审批单 | 发布治理未满足 |
| `E_BAD_REQUEST` | 参数缺失或供应链闸 blocked | 请求本身不合法 |

这些错误码分属三层：**来源可信度**（vet / signature）、**运行时准入**（zero trust / rate limit / runtime）、**发布治理**（release request）。三层互不代偿——签过名的包仍可能被运行时拒绝，运行通过了也不代表能上架。

## 8. 量化指标

### 8.1 时效与批次

| 指标 | 口径 | 用途 |
|---|---|---|
| RunToken 有效期 | 5 分钟 | 限制令牌被盗用后的可用窗口 |
| vetter 规则类别数 | 7 类 | 扫描覆盖面 |
| 签名策略档位 | 2 档（`PolicyAny` / `PolicyWorkspace`） | 按运行模式分级 |
| 导入通道数 | 3 条（单个 / 批量 / 包） | 按可信度分流 |

### 8.2 健康与趋势信号

技能中心为每个技能维护 `SkillHealth` 与 `SkillExtra["trends"]`，由 `recordSkillInvocationLocked` 在每次执行后写入。运行治理页把这份数据聚合成四类可操作信号：

- **健康**：这个技能现在能不能用。
- **故障**（`incidents`）：什么时候坏过、坏在哪。
- **事件**（`events`）：故障与处置的时间线。
- **趋势**（`trends`）：调用量与失败率的走向，详情页的 sparkline 就是它的可视化。

治理动作 `revalidate` 与 `isolate` 就是围绕这四类信号设计的：**先复检，再隔离**。

## 9. 与其它模块的关系

### 9.1 供给链上的位置

技能中心与知识中心、模型服务并列，都是「已发布版本」的供给方。伙伴侧只引用已发布的技能，而技能中心的安装是**按工作区**发生的——同一个技能在 A 工作区装了、B 工作区没装，是正常状态。

```mermaid
flowchart LR
    K["技能中心 M09\n已发布技能"] --> P["数字伙伴 M05\n绑定已发布版本"]
    N["知识中心 M08\n已发布知识包"] --> P
    W["工作流程 M06\n发布为流程技能"] --> K
    K --> X["qzda-sandbox\n沙箱执行"]
    X --> O["产物 /api/skill-artifacts"]
```

### 9.2 与编排层的衔接

技能在深度智能体编排里不是「一个可以被随意调用的函数」，而是一份**能力契约**：名称、种类、输入 schema、执行模式（`execute` / `recommend` / `approval_required` / `prohibited`）、产物类型与是否需要审批。契约在工具调用前校验参数，校验失败就不执行工具，而是回一条结构化错误让模型自纠。

技能中心负责技能的**来源可信度与运行健康**，编排层负责技能的**调用契约与边界**。两层的分工决定了：技能可以被多个伙伴共用，但每个伙伴对它的调用模式可以不同。

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做执行环境：技能一律在 `qzda-sandbox` 里跑 | `qzda-sandbox:8093` | 沙箱不可达时技能整体不可用，控制面不做兜底执行 |
| 不做伙伴装配 | M05 数字伙伴 | 技能装进工作区之后被谁用了、用得多不多，技能中心答不上来 |
| 不做工作流编排 | M06 工作流程 | 流程发布成技能后，流程改了要重新发布，技能侧不会自动跟随 |
| 不生产平台工具 | Go Harness 代码内置 | 平台工具只能随版本升级，不能像岗位包那样单独装卸 |
| 不做签名密钥轮换 | 运营侧与 `workspace_publisher_keys` | 换钥后旧包要在新信任锚下重签，轮换不是原子的 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| vetter 是静态规则扫描 | 七类规则按内容模式匹配 | 规则没覆盖的危险写法照样过闸；签名只证明来源，不证明安全 |
| 安装按工作区生效 | `install` 只落当前工作区 | 同一技能在不同工作区是两份状态，健康与治理要逐工作区看 |
| 高风险判定依赖 `riskLevel` | 取值来自创建或归一化 | 风险低报的技能不会进 `pending_approval`，治理只剩事后隔离 |
| 依赖矩阵是静态清单 | `dependency-matrix` 只回答缺什么 | 依赖装上之后自己坏掉，矩阵看不出来，要看健康页 |

这几条限制大多来自同一个取舍：执行、密钥与依赖都在技能中心之外。它因此不为沙箱的行为负责，也因此在沙箱出问题时给不出第二种答案。**一个不执行代码的中心，能做的治理只有准入、观察与隔离。**

### 10.3 阅读导航

下一章进入 **模块 11 · 记忆中心**，讲五中心的第四个：运行记忆怎样分三层，又怎样沿着受控的路径晋升成知识候选。技能决定伙伴能做什么，记忆决定它做完之后留下什么。

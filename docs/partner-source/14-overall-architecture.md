# 模块 01 · 总体架构

> 本章给出企智搭（QIZHIDA）数字伙伴平台的总体架构：七条设计原则及其强制落点、四层功能分层、Go 与 Python 的双栈分工、统一入口下的部署拓扑，以及贯穿全平台的写路径规范与安全约束。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 架构设计原则 | 七条原则、原则如何被代码强制 | 3 节 |
| 2 | 功能架构总览 | 四个功能分层、十六个一级模块的职责边界 | 2 节 |
| 3 | 技术架构设计 | 双栈分工、部署拓扑、一次协同请求的数据流 | 3 节 |
| 4 | 模块详细设计 | 控制面与执行面的分界、三类存储目标 | 2 节 |
| 5 | 接口设计规范 | 统一入口与响应信封、写路径策略闸 | 2 节 |
| 6 | 量化指标体系 | 平台级指标口径、部署与规模口径 | 2 节 |
| 7 | 典型业务场景 | 制度问答、费用预检、告警初判 | 3 节 |
| 8 | 模块间依赖关系 | 依赖矩阵、数据依赖与回流 | 2 节 |
| 9 | 安全架构 | 身份与角色门、双签与零信任、沙箱与凭据 | 3 节 |
| 10 | 不做的事与已知限制 | 越界清单、已知限制与阅读导航 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart LR
    A["1 架构设计原则"] --> B["2 功能架构总览"]
    B --> C["3 技术架构设计"]
    C --> D["4 模块详细设计"]
    D --> E["5 接口设计规范"]
    E --> F["6 量化指标体系"]
    F --> G["7 典型业务场景"]
    G --> H["8 模块间依赖关系"]
    H --> I["9 安全架构"]
    I --> J["10 不做的事与已知限制"]
```

### 0.2 阅读路径建议

本系列模块篇按「架构 → 逐模块」推进。本篇是总入口，读完可以直接跳到关心的模块；但如果时间有限，建议先读第 1 章与第 5 章——前者给出原则与强制点，后者给出所有模块共用的接口与写路径约定，后面七章都是在这套约定上展开的具体实现。

---

## 1. 架构设计原则

### 1.1 从「能干活」到「可托付」

平台要解决的核心矛盾不是「模型能不能回答问题」，而是**一次协同能不能被托付**。这两件事的技术要求完全不同：前者只需要一条链路，后者需要回答四个问题——这个伙伴的职责边界是什么、它引用的是哪个版本的模型与知识、它做过的事能不能追溯、出了事谁担责。

架构上的全部取舍都是围绕后四个问题展开的。这也解释了为什么平台把**控制面**和**执行面**分开：推理与工具调用属于执行面，可以随需求演进；身份、策略、审计与资源编排属于控制面，必须稳定、必须能被独立审计。

### 1.2 七条架构原则

| 原则 | 含义 |
| --- | --- |
| 粗粒度部署 | 默认 monolith（`qzda-app` 单进程 + 可选 sidecar） |
| 双栈分工 | Go：身份、策略、审计、资源编排；Python：Agent / RAG / Skill 沙箱 |
| 网关统一入口 | 浏览器只认 `:8089`；Vite 开发态同源 `/api` 代理到网关 |
| 工作区硬隔离 | 请求带 `x-workspace-id`；跨工作区引用拒绝 |
| 执行面不混部 | sandbox 必须独立；agent / rag 按需 |
| 能力只引用已发布 | 伙伴装配模型 / 知识 / 技能 / 渠道的已发布版本 |
| 可观测默认开 | 各服务 `/metrics`（含 `service` label） |

这七条不是并列的口号，而是互相咬合的一组约束。例如「粗粒度部署」决定了「执行面不混部」只能在沙箱这一层生效——因为控制面已经折叠进单进程，再拆控制面服务只会把分布式复杂度提前引入一个还没验证过形态的阶段。

### 1.3 原则如何被强制

一条原则只有在**某段代码路径会拒绝它**的时候才算成立。平台的原则落点如下：

| 原则 | 强制机制 | 违反时的错误 |
| --- | --- | --- |
| 能力只引用已发布 | `validatePublishedCapabilitiesImpl` 校验伙伴装配的每个能力版本 | `E_DIGITAL_PARTNER_UNPUBLISHED_CAPABILITY` |
| 工作区硬隔离 | `requireWorkspaceAccess` 在各模块写路径与资源引用处生效 | `E_WORKSPACE_SCOPE`（403） |
| 只读审计员 | `baseline.auditor_readonly` 静态基线 + `AuditorWriteGate` | `E_ROLE_FORBIDDEN`（403） |
| 职责分离 | `baseline.sod` + `requireProductionDualApproval` | `E_SOD_SELF_APPROVAL` |
| 受限数据不出境 | `baseline.restricted_egress`：受限数据 + 外部出口 + 资源属于 model / channel | deny「受限数据禁止外部出口」 |
| 执行面不混部 | 沙箱独立进程 + RunToken HMAC 签名 + 解释器白名单 | `unsupported_interpreter` / 启动即抛错 |
| 可观测默认开 | 各服务暴露 `/metrics`，带 `service` label | — |

最后两行值得单独看一眼：解释器白名单是**拒绝而不是降级**——`.js` / `.mjs` / `.ts` 直接返回 `unsupported_interpreter`，不会回退到别的解释器；沙箱的 RunToken 密钥三处查找全缺时**启动即抛 RuntimeError**，而不是带着默认密钥跑起来。这两条体现的是同一个取向：**安全边界上的失败方向是拒绝对应 fail-closed**。

---

## 2. 功能架构总览

### 2.1 四个功能分层

业务 01 已经用一张图交代过平台的产品架构总览，这里不再重复画同一张，而是把每个分层拆成「放什么、对外承诺什么、与相邻层的契约是什么」。

| 分层 | 成员 | 对外承诺 | 与相邻层的契约 |
| --- | --- | --- | --- |
| 能力供给 | 模型服务、知识中心、技能中心、记忆中心、消息渠道 | 提供**已发布版本**的可引用资产 | 只出已发布版本；草稿态不可被引用 |
| 编排 | 数字伙伴、工作流程、深度智能体编排 | 把资产装配成岗位与确定性路径 | 只引用已发布版本；不直接改写资产内容 |
| 协作 | 专家协作、任务中心 | 人与在岗伙伴协同处置，事件任务化 | 走零信任决策与人工审核门禁 |
| 治理与度量 | 运营总览、工作区、平台设置、访问控制、持续验证、审计中心 | 边界、证据与成本可见 | 对所有层的写路径施加约束并回写证据 |

四条契约连起来就是平台的主干：**发布 → 引用 → 上岗 → 协同 → 留痕**。其中任何一环失守，编排层都会退化成一个多用户共用的模型入口。

### 2.2 十六个一级模块的职责边界

侧栏按**用户工作顺序**组织，而不是按技术分层组织；底层 Agent 只作执行内核，不作一级入口。

| ID | 模块 | 路由 | 分组 | 一句话职责 |
| --- | --- | --- | --- | --- |
| M01 | 运营总览 | `/home` | 运营 | 直播 KPI、需关注、投入产出、工作记录 |
| M02 | 专家协作 | `/copilot` | 协作 | 与在岗伙伴会话；研判 / 执行、审核、交接 |
| M03 | 任务中心 | `/tasks` | 协作 | 任务生命周期、复核与 SLA |
| M04 | 工作区 | `/workspaces` | 账号 | 业务域隔离、环境与配额 |
| M05 | 数字伙伴 | `/partners` | 编排 | 岗位装配与上岗；含 `de-office` |
| M06 | 工作流程 | `/workflows` | 编排 | 办公开箱 / 部门 / 个人模板；画布与发布 |
| M07 | 模型服务 | `/models` | 能力 | 供应商、路由发布 / 回滚、治理审计 |
| M08 | 知识中心 | `/knowledge` | 能力 | 资产与知识包；含办公开箱 10 包 |
| M09 | 技能中心 | `/skills` | 能力 | 清单 / 商店 / 岗位包（含 `office`）/ 流程技能 |
| M10 | 记忆中心 | `/memory` | 能力 | 三层记忆、晋升候选 |
| M11 | 消息渠道 | `/channels` | 能力 | 飞书 / 钉钉 / 企微等接入与投递 |
| M12 | 平台设置 | `/settings` | 账号 | 组织壳与运营设置 |
| M13 | 访问控制 | settings / 独立 | 治理 | 授权、发布审批、SoD |
| M14 | 持续验证 | settings / 独立 | 治理 | 零信任策略与临时授权 |
| M15 | 审计中心 | settings / 独立 | 治理 | 只读追溯与脱敏导出 |
| M16 | 深度智能体编排 | 复用 `/copilot` | 编排 | 结构化工具调用、上下文工程、挂起续跑、轨迹评估 |

角色可见性按三档划分：`admin` 全量；`user` 侧重协作与已授权伙伴；`auditor` 侧重审计只读。M16 没有独立路由——它复用 `/copilot` 的会话流，是同一段执行链路的能力升级，而不是新入口。

---

## 3. 技术架构设计

### 3.1 双栈分工与技术栈

| 层 | 技术 | 职责 |
| --- | --- | --- |
| 前端 | React 18、TypeScript、Vite 5、pnpm Workspace、TanStack Query、Zustand、React Flow | 控制台 IA、联调与治理交互 |
| 控制面 | Go 1.24、Connect/Protobuf、PostgreSQL 16、Redis、`ServiceMode` | 身份、工作区、策略、审计、CRUD、运营聚合 |
| 执行面 | Python FastAPI；monolith 默认进程内 Harness | Agent 编排、RAG、Skill 沙箱 |
| 网关 / 基建 | Python 反向代理；可选 OPA、OpenSearch、Temporal | 入口、策略引擎、检索、编排 |

分栈的依据是**变更频率与失效代价不同**：控制面承载身份与策略，改动需要评审与审计；执行面承载推理与工具，改动频繁但影响面被沙箱边界圈住。两者混在一门语言里会让治理逻辑跟着实验代码一起漂。

### 3.2 部署拓扑

本地 / SME 默认 **monolith**：`qzda-gateway:8089` → `qzda-app:8100`（sys + collab + cap + workflow 全域）+ `qzda-sandbox:8093`（必须独立）。浏览器只认网关 `:8089`。

```mermaid
flowchart TB
    subgraph Client["客户端"]
        Browser["浏览器 · Vite :8010"]
    end
    subgraph Edge["入口层"]
        GW["qzda-gateway :8089\nPython 反向代理"]
    end
    subgraph Control["控制面 · Go 单进程"]
        APP["qzda-app :8100\nsys + collab + cap + workflow"]
    end
    subgraph Exec["执行面"]
        SK["qzda-sandbox :8093\n必须独立"]
        AG["qzda-agent :8091\n按需"]
        RAG["qzda-rag :8092\n按需"]
    end
    subgraph Data["数据与缓存"]
        PG[("qzda-postgres :5432\nPostgres 16")]
        RD[("qzda-redis :6379")]
    end

    Browser -->|"同源 /api"| GW
    GW --> APP
    APP --> SK
    APP -.-> AG & RAG
    APP --> PG
    APP --> RD

    style Client fill:#f7efe6
    style Edge fill:#f7efe6
    style Control fill:#f7efe6
    style Exec fill:#f7efe6
    style Data fill:#f7efe6
```

| 单元 | 端口 | 说明 |
| --- | --- | --- |
| qzda-gateway | 8089 | 统一 API 入口；健康检查 `/healthz` |
| qzda-app | 8100 | monolith 默认：sys + collab + cap + workflow，可选内嵌 Temporal worker |
| qzda-sandbox | 8093 | 技能沙箱（必须独立） |
| agent / rag | 8091 / 8092 | 按需（Python sidecar） |
| Vite | 8010 | 前端开发服务器 |

已退役的部署单元：`qzda-core:8080`、`qzda-sys:8100` / `qzda-collab:8101` / `qzda-cap:8102` / `qzda-workflow:8103`——能力已折叠进 `qzda-app`。这段历史留在架构里是有意义的：它记录了「先按域拆服务、验证后再折叠」这条路走过的弯路。

### 3.3 一次协同请求的数据流

下图是专家协作发一条消息时的完整数据流（monolith 形态）。高风险写操作会在控制面插入人工审核门禁后再执行工具。

```mermaid
sequenceDiagram
    autonumber
    participant UI as 控制台
    participant GW as qzda-gateway
    participant APP as qzda-app
    participant PG as PostgreSQL / Redis
    participant LLM as 模型供应商
    participant SK as qzda-sandbox
    participant WF as Temporal worker
    participant AUD as 审计 / 用量

    UI->>GW: HTTPS / SSE · /api · x-workspace-id
    GW->>APP: 鉴权路由 → monolith

    Note over APP: 控制面（会话 · 策略 · 伙伴 · 能力引用）
    APP->>PG: 读/写 Session · TaskCard · ContextSnapshot
    APP->>APP: PolicyDecision（allow / mask / approval / deny）
    alt 需人工审核
        APP-->>UI: 待审事件（SSE / 轮询）
        UI->>APP: 批准 / 驳回
    end
    APP->>APP: 解析已发布能力

    Note over APP,SK: 执行面（Harness · 检索 · 沙箱）
    APP->>PG: 知识检索 / 记忆召回
    APP->>LLM: 模型推理（流式）
    LLM-->>APP: token / tool_call
    opt 调用技能 / MCP / 平台工具
        APP->>SK: 沙箱执行 SkillRequest
        SK-->>APP: SkillResult · 制品
    end
    opt 确定性流程
        APP->>WF: 启动 / 推进 WorkflowRun
        WF-->>APP: 节点状态 · 人工节点回写
    end

    APP->>PG: 回写证据 · 消息时间线 · 任务态
    APP-->>UI: SSE 流式增量 → done
    APP--)AUD: 异步 AuditEvent · UsageMeter
```

三段读法：**控制面**先判策略再解析能力，**执行面**才有东西可跑，**收尾**统一回写证据与用量。审计与用量是异步旁路——它们不参与本次决策，但保证每一次决策事后可查。

### 3.4 企业部署的两种形态与选择依据

拓扑图上画的是 monolith。平台实际提供两种形态，企业要自己挑一种：

| 形态 | 组成 | 适用 |
| --- | --- | --- |
| monolith（默认） | 网关 + 应用 + 沙箱（± agent / rag） | 本地联调、中小企业、单租户 |
| 全 Docker | 上述单元全部容器化 | 生产与预发 |

两种形态的差别不在功能，在**谁负责哪一段运维**：

| 事项 | monolith | 全 Docker |
| --- | --- | --- |
| 进程管理 | 宿主机进程或系统服务 | 容器编排 |
| 依赖（PG / Redis） | 宿主机或容器 | 容器 |
| 配置注入 | 环境变量 + 配置文件 | 环境变量 + Secret |
| 升级方式 | 重编 + 重启 | 重建镜像 + 滚动 |
| 隔离强度 | 靠进程与用户边界 | 靠容器与网络边界 |

**沙箱必须独立**是两种形态共同的硬约束，不能因为部署方便把沙箱和控制面塞进同一个进程或同一个容器。理由在 9.3 节：控制面持有身份与策略，沙箱跑的是外部技能代码，两者的信任级别不同，混部之后技能扫描与签名机制就失去了意义。

企业要自己拍板的四件事：

| 决策 | 选项 | 影响 |
| --- | --- | --- |
| 数据放在哪 | 自建机房 / 云上托管 / 混合 | 决定数据出域与合规口径 |
| 谁做高可用 | 企业基础设施层 / 依赖平台形态 | 平台当前不提供跨机房拓扑 |
| 升级节奏 | 跟随发布 / 滞后一批 | 滞后要接受已知限制滞后生效 |
| 监控接哪 | 企业现有 Prometheus / 自建 | 平台只暴露 `/metrics` 端点 |

第二行值得强调一次：平台能做的是把部署单元与端口固定下来，把 `/metrics` 暴露出来，把备份与恢复演练做成带审批链的流程。**跨机房高可用不在当前形态里**，它属于企业的基础设施层。评估时若把这件事算在平台头上，是范围错位。

第四行也常被忽略。平台自带的是业务侧的实时聚合（运营总览的 KPI、成本卡片），不是技术侧的监控栈。企业需要自己接 Prometheus 与 Grafana，或者用自己的可观测平台接 `/metrics`。

---

## 4. 模块详细设计

### 4.1 控制面与执行面的分界

| 关注点 | 控制面（Go） | 执行面（Python） |
| --- | --- | --- |
| 进程形态 | `qzda-app` 单进程 monolith | `qzda-sandbox` 独立；agent / rag 按需 |
| 持有状态 | 工作区、身份、策略、伙伴、任务、审计事件 | 工具进程、会话内临时状态 |
| 对外接口 | 网关 `/api` 下的 196 条路径 | `/v1/execute`、`/v1/artifacts/{name}` |
| 失效影响 | 全平台不可用 | 仅技能执行降级 |
| 调用凭据 | HMAC RunToken（5 分钟 TTL），绑定 skill / ws / actor / egress | 校验签名后执行 |

分界的判据只有一条：**能不能让一次工具执行失败而不影响治理**。技能沙箱崩了，协作会话里的策略判定与审计留痕不应该跟着失效——所以沙箱必须独立，而控制面内部不再拆分。

### 4.2 三类存储目标

| 目标 | 写入入口 | 表 | 结构 |
| --- | --- | --- | --- |
| KV 通用表 | `infra.KVStore.UpsertMany` / `ReplaceCollection` / `DeleteMany` | `platform.kv_documents` | `(collection, workspace_id, id, payload JSONB, updated_at)`，PK 前三列 |
| Kernel 表 | `infra.KernelStore.UpsertCollection` / `DeleteMany` | `collab.sessions` · `collab.messages` · `collab.context_snapshots` · `cap.channel_inbound` | 由 `kernel.Owns(collection)` 判定 |
| 专用表 | 各自 sink | `platform.workspaces` · `platform.memberships` · `policy.decisions` · `audit.events` · `platform.usage_meters` · `rag_published_docs` · `memory_vectors` · `platform.auth_accounts` | 迁移 `0001`–`0006` |

写策略上有三条需要记住的例外：

| 集合类型 | 行为 | 原因 |
| --- | --- | --- |
| 默认 | 增量 upsert | 只改内存切片再 Persist **不会**删掉 PG 旧行 |
| `replaceOnPersist` | 整表替换（目前只有 `channel_dlq`、`channel_audit`） | 体积小、删除频繁 |
| `employees` | 专用串行化 hook | 避免并发 DELETE-all + INSERT 把已删行复活 |

持久化白名单 `DurableCollections` 列出 51 个集合；**不在白名单的集合只活在内存**（如 `zt_events`、`audits`）。硬删除必须走 `PersistDelete` / `PersistDeleteSync`，kernel 表走 `KernelStore.DeleteMany`——记忆记录是例外，当前为软删（`status=revoked`）。

---

## 5. 接口设计规范

### 5.1 统一入口与响应信封

一次调用的链路是固定的：

```text
浏览器
  │  Authorization: Bearer <token>
  │  x-workspace-id: <ws>
  ▼
qzda-gateway :8089        Python 反向代理，统一入口
  ▼
qzda-app :8100
  │  auth.Middleware.RequireAuth      认证 + 角色写门
  │  server.route() 的 switch 分发     255 分支 / 196 路径
  ▼
internal/<模块>/           各模块 Service 门面（Store + Deps 函数字段）
  │  写路径：evaluateWriteLocked → policy.Engine.Evaluate
  ▼
store.Store                内存集合 + RWMutex
  │  PersistCollection / PersistDelete
  ▼
Postgres 16
```

响应信封只有两种形状：成功 `{ok:true, data}`，失败 `{ok:false, error:{code, message}}`。错误码由 `backend/pkg/errors/errors.go` 统一定义，共 107 个 `E_*` 常量。

模块之间的共享能力通过 **Deps 函数字段**注入，而不是互相 import。身份、策略、审计、双签这四套实现（`server.go` 中以函数字段注入给 skills / copilot / tasks / partners 等模块）保证了同一条策略在四个模块里行为一致——这是「治理只有一个实现」的技术前提。

### 5.2 写路径策略闸

所有写操作在落库前都经过 `evaluateWriteLocked(r, resource, action, extra)`：

1. 从上下文取身份，缺失即未登录。
2. 填入 ActorID / ActorRole / WorkspaceID / Resource / Action。
3. **仅当 action == "approve" 才填 ApproverID**——若对 submit / release 也填，会与 SubmitterID 相同，误触发「提交人不可自批」。
4. 交给策略引擎 `decidePolicy → policy.Engine.Evaluate`。
5. 无论 allow 还是 deny 都写审计（`policy:<action>`）；deny 抛 403。

静态基线有六条：

| PolicyID | 条件 | 结果 |
| --- | --- | --- |
| `baseline.auditor_readonly` | auditor 且非读动作 | deny「审计角色只读」 |
| `baseline.restricted_egress` | `restricted` 数据 + 外部出口 + 资源属于 model / channel | deny「受限数据禁止外部出口」 |
| `baseline.sod` | action 属于 approve / publish / release 且提交人 == 审批人 | deny「职责分离：提交人不可自批」 |
| `baseline.release_admin` | action 属于 approve / publish / release 且角色非 admin | deny「发布/批准需要管理员」 |
| `baseline.published_binding` | 资源属于 employee_binding / capability 且 action=bind 但未绑定已发布版本 | deny「仅可绑定已发布能力版本」 |
| `baseline.default_allow` | 其余 | allow |

远端引擎属于可选增强：配了地址才走远端，超时回退本地基线。这是刻意的取舍：远端策略引擎不可用时，系统退回到已被验证的本地基线，而不是让整条写路径失败——策略引擎的不可用不应该阻断业务，但**降级这件事本身要留痕**。

---

## 6. 量化指标体系

### 6.1 平台级指标口径

平台不编造演示数字，所有指标来自实体集合的实时聚合（live-aggregate）。

| 指标 | 口径 | 数据来源 |
| --- | --- | --- |
| 在岗伙伴与异常 | `runtime.anomalies` | `Employees` |
| 伙伴健康度 | `healthScore` | `Employees` 运行态投影 |
| 24 小时调用与交接 | `calls24h` · `handoffs24h` | `runtime` 投影 |
| 成功率与时延 | `successRate` · `p95Ms` | `runtime` 投影 |
| 今日成本 | `costToday` | `UsageMeters`（仅当计量来源为 `usage-meters` 时显示金额，否则显示 `—`） |
| 任务态与风险 | done / doing / review / todo · `sla.risk` | `Tasks` |
| 渠道健康 | 死信量 | `ChannelDLQ` |
| 预算与成本卡片 | 用量与金额 | `UsageMeters` + `Billing` |

KPI 磁贴与总览面板**同源**：KPI 直接复用总览聚合结果，只投影六个 KPI 字段，避免两处各算各的。

### 6.2 部署与规模口径

| 项 | 口径 |
| --- | --- |
| 一级模块 | 16 个（M01–M16） |
| 能力中心 | 5 个（模型 / 知识 / 技能 / 记忆 / 渠道） |
| 持久化集合白名单 | 51 个 |
| 冷启动出厂资产 | 知识包 10 个（人事 3 / 行政 4 / 销售 2 / 市场 1）· 流程模板 21 个（办公通用 Certified 11 + 部门 Certified 9 + 高级库 1）· 办公岗位包 9 个技能 · 出厂伙伴 `de-office` × 1 |
| 路由规模 | 196 条路径 / 255 个 switch 分支 |
| 错误码 | 107 个 `E_*` 常量 |
| ReAct 步数上限 | 10 步（到达上限再喂一次系统提醒逼出最终回答） |
| 工具观察注入上限 | 800 runes |
| 会话压缩触发 | 历史消息超过 48 条时压成摘要，原始消息一条不删 |
| 模型推理超时 | 150 秒 |
| 供应商发现 / 探活限流 | 每分钟 30 次 |
| 远端 OPA 超时 | 2 秒 |
| 沙箱 RunToken TTL | 5 分钟 |
| 上岗轨迹评分 | `100 − 15×工具失败 − 10×挂起审批 − 20×越界 − 1×超长路径`，通过线 85 |

---

## 7. 典型业务场景

### 7.1 场景一：办公制度问答

业务人员在协作页选中出厂伙伴 `de-office`，问一句「年假怎么算」。链路是：会话创建 → 首轮自动 `knowledge.retrieve` 检索已发布的办公知识包 → 模型带出处作答 → 助手消息与证据回写 `collab.messages` 与 `audit.events`。

这个场景之所以能在冷启动第一天跑通，是因为办公开箱三件套已经预置：**10 包知识 × 9 个办公岗位技能 × 21 个流程模板 + 1 个办公伙伴**，无需先手工灌库。

### 7.2 场景二：费用报销预检

用户在工作流程页选模板 `wf.office.expense_precheck`，卡片上直接展示配套的知识 / 技能标签（来自场景三联）。试运行走确定性路径：节点逐个推进，命中人工节点时挂起等人回写，结果落 `workflow_runs`。

流程的价值在这里和 Agent 分工明确：**格式固定、判据明确、每一步都要留痕的路径写进流程**；需要判断和探索的部分交给伙伴在流程节点里调用。

### 7.3 场景三：告警初判与人工接管

运维值守场景。伙伴在会话里初判告警 → 结论任务化，进入任务中心 → 涉及不可逆变更的动作被零信任决策拦为 `approval` → 待审事件推到前端 → 人工批准后落地 → 证据回写审计中心。

这条链上串起了四个模块：协作（M02）产出结论、任务中心（M03）承接、持续验证（M14）拦门、审计中心（M15）留证。运营总览（M01）随后把这批任务与交接计入 KPI。

---

## 8. 模块间依赖关系

### 8.1 依赖矩阵

| 模块 | 直接依赖 | 被谁依赖 |
| --- | --- | --- |
| M05 数字伙伴 | M07 / M08 / M09 / M10 / M11（已发布版本）、M13（发布审批） | M02（选用在岗伙伴）、M06（流程装配） |
| M02 专家协作 | M05、M07（路由与推理）、M08（检索）、M09（技能）、M10（记忆）、M14（零信任） | M03（会话转任务）、M15（证据回写）、M01（live-aggregate） |
| M03 任务中心 | M02、M06、M11、M15、M10 | M01（任务态与风险） |
| M06 工作流程 | M08（流程内检索）、M07、M09（发布为流程技能） | M05（被装配）、M03（流程实例） |
| M07 模型服务 | M13（发布策略）、M15（审计） | M02、M06、M08（Embedding / LLM） |
| M01 运营总览 | M02 / M03 / M05 / M15 | — |
| M04 工作区 | M12（套餐配额）、M13（成员授权） | M05 / M02 / M08（作用域 `x-workspace-id`） |

矩阵里最值得留意的是**依赖方向的单一性**：五中心不反向依赖任何编排与协作模块；协作层只消费能力、不修改能力。这是「供给与引用分离」在依赖图上的体现，也是平台能安全地做能力回滚的前提。

### 8.2 数据依赖与回流

```mermaid
flowchart LR
    A["五中心\n发布版本"] --> B["M05 数字伙伴\n岗位装配"]
    B --> C["M02 专家协作\n受控协同"]
    C --> D["M03 任务中心\n任务化"]
    C --> E["M06 工作流程\n确定性路径"]
    C & D & E --> F["M15 审计中心\n证据回写"]
    C & D & B --> G["M01 运营总览\nlive-aggregate"]
    C & D --> H["M10 记忆中心\n三层记忆"]
    H -->|"晋升候选 · 须审核"| I["M08 知识中心"]
    I --> A

    style A fill:#f7efe6
    style B fill:#f7efe6
    style C fill:#f7efe6
    style D fill:#f7efe6
    style E fill:#f7efe6
    style F fill:#f7efe6
    style G fill:#f7efe6
    style H fill:#f7efe6
    style I fill:#f7efe6
```

最后那条回流线是全平台唯一的逆向数据流：**记忆中心的长期记忆经审核后晋升为知识候选，再由知识中心发布，才会重新被伙伴引用**。晋升必须经审核，是因为记忆里混着模型自己的推断——不设闸，它就会以「知识」的名义绕过发布流程回流到能力供给侧。

---

## 9. 安全架构

### 9.1 身份与角色门

| 环节 | 行为 |
| --- | --- |
| 免鉴权路径 | 健康检查、登录、分享链接、渠道 webhook——无 Identity 放行 |
| 缺凭证 | `Authorization` 头缺失 → 401 |
| mock 头拒绝 | 生产态出现 `x-mock-*` 头或 `mock-` 前缀 token → 401 |
| auditor 写门 | 角色为 auditor 且方法非 GET / HEAD / OPTIONS → 403 |
| user 写门 | 角色为 user → 403 |
| 产物下载特例 | `/api/skill-artifacts/*` 的 GET / HEAD：有 Authorization 则解析 identity 供网关审计；没有不算 401，由网关策略 `QZDA_ARTIFACT_REQUIRE_AUTH` 决定 |

最后一行是唯一的宽松口子，而且它是**显式授权的**：产物下载是否需要认证由环境变量控制，不是一个默认放行的漏洞。

### 9.2 双签与职责分离

| 函数 | 语义 |
| --- | --- |
| `requiresPeerApprovalGate` | 生产态且非 admin → 需要他人会签 |
| `requireProductionDualApproval` | 提交人 == 审批人 → `E_SOD_SELF_APPROVAL` |
| `highRiskNeedsCountersign` | risk 或 dataClass 属于 high / restricted / confidential / secret → 需第二签名人 |
| `maybeHoldForCountersign` | 记录首签人并置 `pending_countersign`；同一人二次签 → `E_SOD_SELF_APPROVAL` |

这套机制是静态策略闸之外的**第二层**。第一层（静态基线）判的是「这个人有没有权限做这件事」，第二层（动态零信任）判的是「在当前上下文、当前数据、当前风险下这件事该不该放行」。两层互不替代，都要求 `Allow` 才继续。

### 9.3 沙箱与凭据的 fail-closed

| 场景 | 约束 |
| --- | --- |
| RunToken HMAC 密钥 | 三处查找（Docker secrets 文件 → env → 硬编码默认值）；全缺则启动即抛 RuntimeError；硬编码占位密钥 `qzda-skill-run-dev` 在生产拒收 |
| 包签名 | `QZDA_SANDBOX_TRUSTED_KEY_IDS` 未设 → 全部 `signed_by` 判失败 |
| 解释器白名单 | `.js` / `.mjs` / `.ts` 直接拒绝，不回退到别的解释器 |
| 产物 | 经 `/api/skill-artifacts/` 落库并可前端 inline 预览；输出按 `dataMaskingEnabled` 脱敏 |
| 供应商凭据 | AES-256-GCM 加密入库（`QZDA_CREDENTIAL_KEY`）；配置 Vault 时优先写 Vault |
| 渠道凭据 | 存 `vault://channel-deployments/{id}/credential`，不进 PG |
| 沙箱 RunToken | HMAC 签名，5 分钟 TTL |

---

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不承载执行：控制面不做长时间工具执行，也不亲自起进程 | Python 执行面与 `qzda-sandbox` | 每次跨语言调用多一跳，排障要点开两个服务的日志 |
| 不做多租户计费：租户边界只用来隔离数据与配额 | 外部结算系统 | 平台能说清「谁用了多少」，说不清「该收多少」 |
| 不做分布式事务：跨集合写入靠进程内锁与异步落库 | 无 | 崩溃窗口内内存状态比 PG 新，靠重启后的补齐逻辑收敛 |
| 不做宽表与预聚合：所有运营数字都是请求时现算 | 各模块的聚合函数 | 集合变大后首页变慢，没有可降级的缓存层 |
| 不做流程引擎：确定性编排是独立模块 | M06 工作流程 | 架构图上多一个入口，理解成本落在「入口在哪」 |

### 10.2 已知限制

| 限制 | 表现 | 影响面 |
| --- | --- | --- |
| 单体部署 | 所有控制面模块同进程，`Store.mu` 不可重入 | 锁契约只能靠 `…Locked` 命名约定约束，没有编译期检查 |
| 异步持久化 | `go Store.Persist(...)` 不等待落库 | 进程被杀时最后一批变更可能只剩内存 |
| 白名单人工维护 | 51 个持久化集合是手工登记的 | 新集合漏登记不会报错，重启后数据静默消失 |
| 双栈两套语义 | Go 控制面与 Python 执行面各有一套错误码与日志格式 | 一次失败的端到端归因要在两种表达之间对齐 |

这张表里没有一条能靠「再加一个模块」修掉：它们都是换来别的东西的取舍，而不是遗漏。**部署形态决定了哪些问题根本不该在这里解决。**

### 10.3 阅读导航

下一章进入 **模块 02 · 运营总览**，拆开 live-aggregate 这套「不做 PPT」的首页是怎么从实体集合里算出 KPI、需关注、在岗伙伴与成本卡片的。本章给出的是骨架，从下一章开始逐个模块进入细节。

相关阅读：

- [企智搭 · 数字伙伴产品设计手记](/categories/digital-partner/)
- [业务 01 · 产品定位](/2026/12/02/partner-01-product-positioning/)——产品架构总览与价值流转链
- [业务 08 · 五中心能力供给](/2026/12/03/partner-08-capability-supply/)——供给与引用分离的详细口径

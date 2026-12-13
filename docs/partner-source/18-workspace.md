# 模块 05 · 工作区

> 工作区管的是作用域：哪些资源属于它、请求怎样证明自己在哪个工作区，以及跨域引用为什么一律拒绝。

---

一次重启之后，某部门的伙伴列表空了一半。排查了两小时，最后发现不是数据丢了：登录态里固定着默认工作区 `w1`，而库里的 `w1` 在某次清理中被删掉了，列表接口按这个不存在的域过滤，自然什么也返回不了。

这类故障的共同点是，它不出现在任何业务代码里，而出现在一条没被写下来的假设上：某个工作区必须始终存在。工作区模块要处理的正是这一类问题——把「数据属于哪个域」变成一个显式、可校验、不可伪造的维度，而不是散落在每个模块里的一句约定。

作用域一旦独立，后面每个模块的资源归属、可见范围与审计归属都有了同一个入口；代价是凡是不带作用域、或带错作用域的请求，都必须被直接拒绝，而不是回落到某个默认值。

## 1. 作用域为什么必须独立

### 1.1 工作区是什么

工作区（M04，路由 `/workspaces`）是业务域的控制面容器。一个工作区对应一个业务域，域内各自拥有伙伴、知识、技能、任务与成员。

| 它负责 | 它不负责 |
| --- | --- |
| 业务域的创建与成员构成 | 权限规则本身（在 M13 访问控制） |
| 域内的资源归属与配额 | 运行时零信任判定（在 M14 持续验证） |
| 工作区的生命周期（冻结、归档、移交） | 审计证据的汇聚与导出（在 M15 审计中心） |
| 域级发布签名密钥 | 组织壳与套餐（在 M12 平台设置） |

### 1.2 作用域不等于授权

M04 的边界写得很明确：不重复建设权限、零信任、审计面。工作区只提供作用域这个维度，具体怎么授权、怎么判、怎么留痕都交给各自的模块。

这是一条重要的架构纪律。作用域回答「这条数据属于哪个域」，授权回答「这个人能不能动这条数据」。把两者揉在一起，就会出现「切换工作区等于换了一套权限」的混乱：同一个账号在两个域里的权限本该由授权表决定，却被域的身份顺手改掉了。

### 1.3 一个必须成立的假设：`w1`

工作区列表按 `tenantId` 加角色过滤：admin 看到全量，普通身份按 `WorkspaceIDs` 与 `ownerId` 过滤。

除此之外还有一条硬约束：稳定壳工作区 `w1` 必须始终存在。即便库里已经有自建工作区（例如 `workspace-1`），启动时仍然补齐 `w1`，并按 owner 与成员重建内存访问授权。原因是 JWT 里可能固定了 `w1`–`w4` 这类工作区 ID，`w1` 缺失会导致重启后列表被滤空——开头那次故障就是它。

这条约束的代价在于它不可见：界面上没有「这是系统依赖的工作区，请勿删除」的标记，只能靠文档与启动逻辑兜住。

## 2. 核心概念与数据模型

### 2.1 工作区记录与子资源

一条工作区记录包含标识与归属（`id`、`name`、`tenantId`）、责任人 `ownerId`、状态（`active`、`frozen`、`archived`）、域内环境 `environments` 与工作区级策略 `policy`。

工作区下挂着若干子资源，通过 `GET /api/workspaces/{ws}/{resource}` 统一访问：

| 子资源 | 来源 | 说明 |
| --- | --- | --- |
| `members` | `Store.Members[ws]` | 成员与角色 |
| `quota` | `Store.Quotas[ws]` | 配额与成本上限 |
| `bindings` | `Store.Bindings` | 伙伴与能力绑定 |
| `environments` | `Store.Environments` | 环境清单 |
| `policy` | `Store.WorkspacePolicy[ws]` | 域内策略 |
| `audit` | `Store.Audits` | 域内审计 |
| `report`、`impact` | 无独立存储 | 报表与影响面；工作区不存在时报 `E_WORKSPACE_NOT_FOUND` |

### 2.2 成员是绑定，不是角色

成员是工作区与身份之间的绑定，不是全局角色。`Store.Members[ws]` 记录域内成员，`Store.ActorExtraWorkspaces[id.ID]` 记录某个身份额外获得的工作区。

可见性判定由 `visibleWorkspaces` 完成：先按 `tenantId` 切，再按 admin 全量、`WorkspaceIDs`、`ownerId` 三条路径收窄。三个条件里只要有一条成立，这个域就出现在列表里；三条都不成立，域存在也与这个人无关。

### 2.3 配额与发布签名密钥

| 对象 | 落点 | 用途 |
| --- | --- | --- |
| 配额 `Quotas[ws]` | 内存态 | 创建工作区时由 `buildWorkspaceQuota` 构造，带限额 |
| 发布签名密钥 `WorkspacePublisherKeys` | `workspace_publisher_keys` | 技能包签名；创建、查询、轮换、吊销 |

密钥没有独立页面，只通过接口暴露。它服务的对象是技能包，不是终端用户——企业管理员不需要每天看它，但技能导入失败时第一个要查的就是它。

## 3. 关键调用链

### 3.1 列表与自愈

| 环节 | 位置 |
| --- | --- |
| 前端 | `Workspaces.tsx:29` 调 `GET /api/workspaces`；`AppLayout.tsx:69` 同源 |
| 路由 | `server.go:765` 到 `s.listWorkspaces` |
| Handler | `internal/server/handlers_a.go:17` `listWorkspaces` |
| 校验 | `visibleWorkspaces`（`:37`）按 `tenantId` 与 admin、`WorkspaceIDs`、`ownerId` 过滤 |
| 自愈 | 列表为空时 `Store.EnsureDefaultWorkspace()`、`RebuildWorkspaceAccessGrants()`、`Persist("workspaces")` |

自愈不是出错时的兜底，是每次列表为空都会执行的正常逻辑。平台不假设数据库里一定有 `w1`，而是每次都检查一次。这个选择的代价是一次多余查询，换来的是「误删之后还能起来」。

### 3.2 创建

| 环节 | 位置 |
| --- | --- |
| 前端 | `Workspaces.tsx:257` 调 `POST /api/workspaces`，带 quota 限额 |
| Handler | `internal/server/handlers_a.go:56` `createWorkspace` |
| 校验 | `workspace.write` 否则 `E_WORKSPACE_WRITE_FORBIDDEN`；`name` 非空否则 `E_WORKSPACE_NAME_REQUIRED` |
| 落库 | 写 `Store.Workspaces`（`:75`）、`Store.Members[wsID]`（`:76`）、`Store.Quotas[wsID] = buildWorkspaceQuota`（`:79`）、`Store.ActorExtraWorkspaces[id.ID]`（`:80`），更新 `id.WorkspaceIDs`，再 `AppendAudit("创建工作区")`、`PersistCollection("workspaces", …)`（`:83`） |

创建动作一次性落下五样东西：工作区本体、成员表、配额、创建者的额外工作区授权、创建者的 `WorkspaceIDs` 更新。创建者自动成为该工作区的可见成员，省掉了「建完还要加人」的额外动作。

### 3.3 冻结、归档、移交

| 环节 | 位置 |
| --- | --- |
| 前端 | `Workspaces.tsx:36` 调 `POST /api/workspaces/{ws}/freeze`，`:37` 调 `POST /api/workspaces/{ws}/transfer` |
| Handler | `internal/server/handlers_a.go:236` `workspaceAction` |
| 校验 | `requireWorkspaceAccess`；非 `workspace.write` 且 action 不是 report 或 impact 时报 `E_WORKSPACE_WRITE_FORBIDDEN`；`freeze` 与 `archive` 先查 `Store.Bindings` 中 status=active，命中报 `E_WORKSPACE_IN_USE`（除非 `body.force == true`）；`transfer` 要求 `ownerId`，缺失报 `E_WORKSPACE_OWNER_REQUIRED` |
| 落库 | 改 `ws["status"]` 为 frozen 或 archived，或移交 ownerId，再 `AppendAudit`、`PersistCollection("workspaces", Store.Workspaces)`（`:275`、`:283`） |

`runtime` 分支是个例外：它只生成治理事件与审计，不改工作区。对某个工作区跑一次运行时治理检查，因此是一次不改变工作区状态的动作。

## 4. 界面与操作路径

### 4.1 页面与顶栏切换器

工作区管理页是 `frontend/web/src/pages/Workspaces.tsx`（路由 `App.tsx:80`，限 admin）。顶栏组件 `layouts/AppLayout.tsx:69` 也会调 `GET /api/workspaces`，为的是给用户提供一个工作区切换器。

同一个接口服务两种人：admin 用它管理域，普通用户用它切换自己的域。接口返回的是同一份可见性过滤结果，只是两侧渲染方式不同。

### 4.2 子资源面板

子资源通过统一路径读取，前端按 `members`、`agents`、`tools`、`environments`、`quota` 分别渲染。`agents` 与 `tools` 两个子资源走通用子资源分支，未做伙伴与工具专属投影——返回的是域内的原始绑定记录，不是列表页那种带运行态的投影视图。

### 4.3 操作路径

```mermaid
flowchart TB
    A["顶栏切换器\nGET /api/workspaces"] --> B["选择当前工作区"]
    B --> C["写入 x-workspace-id\n后续请求自动携带"]
    C --> D["各模块按作用域过滤"]
    B --> E["admin 进入工作区管理页"]
    E --> F["创建工作区\nPOST /api/workspaces"]
    F --> G["成员 · 配额 · 额外授权"]
    E --> H["子资源面板\nmembers / quota / environments …"]
    E --> I["动作\nfreeze / archive / transfer"]
    I --> J["在用检查\nbindings 中有 active?"]
    J -->|"是"| K["E_WORKSPACE_IN_USE\n除非 force=true"]

    style B fill:#f7efe6
    style C fill:#f7efe6
    style I fill:#f7efe6
```

## 5. 接口与落库

### 5.1 接口清单

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/workspaces` | 工作区列表（顶栏切换器与管理页共用） |
| `POST /api/workspaces` | 创建工作区（含配额限额） |
| `GET /api/workspaces/{ws}/{resource}` | 子资源：members、agents、tools、environments、quota、bindings、policy、audit、report、impact |
| `POST /api/workspaces/{ws}/freeze` | 冻结 |
| `POST /api/workspaces/{ws}/transfer` | 移交责任人 |
| `GET /api/workspace-switch-history` | 工作区切换历史 |
| `GET/POST /api/workspaces/{ws}/publisher-key*` | 发布签名密钥：查询、创建、轮换、吊销 |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
| --- | --- | --- |
| `Workspaces` | `workspaces` | `platform.kv_documents`（迁移另有 `platform.workspaces` 与 `platform.memberships`，当前运行时走 kv_documents） |
| `WorkspacePublisherKeys` | `workspace_publisher_keys` | `platform.kv_documents` |
| `Members`、`Quotas`、`Bindings`、`Environments`、`WorkspacePolicy`、`ActorExtraWorkspaces` | 无 | 内存态 |
| `Audits` | 无 | `audit.events` |

配额与成员是内存态：它们随工作区创建时被重算，跨进程重启后由 `RebuildWorkspaceAccessGrants` 之类的重建逻辑恢复。

## 6. 关键机制详解

### 6.1 `x-workspace-id` 为什么不可伪造

这是整个平台作用域模型的支点。

| 规则 | 行为 |
| --- | --- |
| 选取范围 | 只能在身份已绑定的成员集合内选择 |
| 显式传入未授权工作区 | 返回 403 `E_WORKSPACE_SCOPE` |
| 空 Header | 回落默认或首选工作区 |
| 跨工作区引用 | 一律拒绝 |

实现落在 `internal/server/context.go:201` 的 `requireWorkspaceAccess`，在各模块写路径与资源引用处生效。前端请求层（`frontend/web/src/services/query.ts`）自动注入 `currentWorkspaceId`（默认 `w1`）到 `x-workspace-id`。

关键在于服务端不信任 Header 里的值，只把它当作「申请进入哪个域」的请求，然后拿申请去和成员集合求交。伪造 Header 得到的是一个 403，不是一次越权访问。

### 6.2 稳定壳与自愈

| 机制 | 行为 |
| --- | --- |
| 启动时 | 即使库里已有自建工作区，仍补齐 `w1`（名称「默认工作区」） |
| 授权重建 | 按 owner 与成员重建内存访问授权，避免重启后列表被 JWT 固定的 `w1`–`w4` 滤空 |
| 列表为空时 | `EnsureDefaultWorkspace()`、`RebuildWorkspaceAccessGrants()`、`Persist("workspaces")` |

`w1` 是整套机制的锚点。前端请求层默认注入它，很多业务逻辑也以它为默认落点；一旦它不存在，报错会出现在无数不相干的地方。

### 6.3 企业怎么划分工作区

工作区是平台的作用域单位，企业要拿它对应自己的组织现实。这里没有唯一正确答案，但有三条经验。

| 划法 | 工作区切分 | 适合 | 代价 |
| --- | --- | --- | --- |
| 按部门 | 一个部门一个工作区 | 部门口径差异大、责任人清晰 | 跨部门协作要跨工作区，会被拒绝 |
| 按业务域 | 一条业务线一个工作区 | 跨部门协作多 | 域内口径差异要靠命名与标签区分 |
| 按租户 | 整个企业一个工作区 | 试点期、单一场景 | 隔离形同虚设，治理粒度太粗 |

试点期用第三种最省事：一个工作区先把一个场景跑通，验证价值之后再拆。在还没有稳定场景之前按部门切，会切出一堆空工作区。

划完之后有三条纪律要守住。

| 纪律 | 原因 |
| --- | --- |
| 一个工作区只有一个部门做 owner | 配额、成本与责任都要有唯一归属 |
| 场景包不跨工作区引用 | 跨域的口径与权限混在一起，出事说不清 |
| 拆工作区要迁移引用关系 | 伙伴引用技能、技能引用流程，拆一半会留下悬空引用 |

第三条最容易在扩面时被忽略。工作区拆分或合并时，伙伴、模板、任务、审计事件的归属都要跟着动。先做引用关系清单再动手，否则拆分后会出现一批引不到资产的伙伴——它们仍能被选用，运行时才报错。

还有一个容易被忽略的事实：平台的组织维度就是工作区，没有部门树。企业想按公司、事业部、部门、小组这样的层级管理，短期内做不到。`department` 字段可以填在伙伴档案上用于统计与归属，但它不是一棵可遍历的树，也不参与权限判定。把它当标签用，不要当组织架构用。

### 6.4 冻结前的在用检查

冻结或归档前要检查 `Store.Bindings` 里有没有 `status=active` 的绑定，有则返回 `E_WORKSPACE_IN_USE`。

除非请求带 `body.force == true` 才会跳过检查。强制路径存在，但需要显式声明：默认安全，例外必须写在请求里，而不是藏在代码里。

## 7. 护栏与异常处理

### 7.1 错误码

| 错误码 | 触发场景 |
| --- | --- |
| `E_WORKSPACE_WRITE_FORBIDDEN` | 缺 `workspace.write` 权限 |
| `E_WORKSPACE_NAME_REQUIRED` | 创建时 `name` 为空 |
| `E_WORKSPACE_OWNER_REQUIRED` | `transfer` 未给 `ownerId` |
| `E_WORKSPACE_IN_USE` | 冻结或归档时域内仍有 active 绑定 |
| `E_WORKSPACE_NOT_FOUND` | 访问不存在的子资源（report、impact） |
| `E_WORKSPACE_SCOPE` | 越权的工作区范围（403） |
| `E_ROLE_FORBIDDEN` | publisher key 动作缺 `skill.write` |
| `E_NOT_FOUND` | 未知子资源 |

### 7.2 发布签名密钥的四个动作

| 动作 | 校验 | 说明 |
| --- | --- | --- |
| 查询 | `requireSkillWrite` 加 `requireWorkspaceAccess` | 无独立页面 |
| 创建 | 同上；已有 active key 时返回 409 | 409 的错误码是手写字符串 `E_CONFLICT`，未定义在 `pkg/errors` |
| 轮换 | 同上 | 生成新密钥，旧密钥按需吊销 |
| 吊销 | 同上 | 吊销后签名不再被信任 |

`E_CONFLICT` 没有进 `pkg/errors` 的统一错误码表，是一处已知的不一致：它不会出现在错误码清单的自动生成里。

## 8. 量化指标

### 8.1 工作区级指标

| 指标 | 口径 |
| --- | --- |
| 工作区状态 | `active`、`frozen`、`archived` |
| 成员规模 | `Members[ws]` 条数 |
| 绑定在用数 | `Bindings` 中 `status=active` 的条数，冻结检查依据 |
| 配额占用 | `Quotas[ws]` 与实际用量的对比 |
| 切换频次 | `GET /api/workspace-switch-history` 提供切换历史 |
| 环境数 | `Environments` 条目数 |

### 8.2 规模口径

| 项 | 口径 |
| --- | --- |
| 子资源种类 | 10 个（members、quota、bindings、environments、policy、audit、report、impact、agents、tools） |
| 工作区动作 | 3 类（freeze、archive、transfer）加 runtime 治理分支 |
| 持久化集合 | 2 个（`workspaces`、`workspace_publisher_keys`） |
| 内存态集合 | 6 个 |
| 稳定壳工作区 | 1 个（`w1`） |
| 发布密钥动作 | 4 个（get、create、rotate、revoke） |

## 9. 与其它模块的关系

### 9.1 依赖矩阵

| 方向 | 模块 | 关系 |
| --- | --- | --- |
| 依赖 | M13 访问控制 | 成员授权 |
| 依赖 | M12 平台设置 | 套餐配额 |
| 依赖 | M09 技能中心 | publisher key 用于技能包签名 |
| 被依赖 | M05、M02、M08 | 作用域 `x-workspace-id` |
| 被依赖 | 全部模块 | `requireWorkspaceAccess` 在各模块写路径生效 |

### 9.2 作用域链路

```mermaid
flowchart LR
    U["浏览器"] -->|"Authorization + x-workspace-id"| GW["qzda-gateway"]
    GW --> APP["qzda-app"]
    APP --> Auth["RequireAuth\n身份与角色"]
    Auth --> Req["requireWorkspaceAccess\n申请 ∩ 成员集合"]
    Req -->|"交集为空"| E["403 E_WORKSPACE_SCOPE"]
    Req -->|"命中"| Mod["各模块 Service\n按 workspaceId 过滤"]
    Mod --> Store["store.Store\n集合按 workspace_id 分区"]

    style Req fill:#f7efe6
    style Mod fill:#f7efe6
    style E fill:#f7efe6
```

这条链路上只有一处做判定：`requireWorkspaceAccess`。它一旦通过，后面所有模块都可以信任 `workspaceId` 这个值。

## 10. 落地反思

### 10.1 这套设计成立的前提

工作区模型成立，靠三个前提：企业愿意把「域」的边界写下来，而不是靠命名约定；每个域有唯一 owner，配额与成本才有归属；跨域协作能被显式建模成两个域之间的交互，而不是偷偷共享一份资源。

第一个前提最容易被跳过。很多企业上线时只建一个工作区，所有部门共用，隔离形同虚设；等到要拆时，发现引用关系已经长成一团，拆一次比建一次还贵。

### 10.2 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做权限：成员关系只回答「能不能进来」 | M13 访问控制 | 有成员身份不等于有操作权，两层都要过 |
| 不做零信任：跨域拒绝发生在策略层 | M14 持续验证 | 工作区只提供作用域维度，拦不拦由判定决定 |
| 不做审计写入：变更要留痕，但写入口是全局的 | M15 审计中心 | 工作区的操作记录和别的模块混在同一张事件表里 |
| 不做计费：配额只做上限校验 | 外部结算 | 配额满了会拒绝，但页面不告诉你是谁用超的 |

### 10.3 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 子资源无专属投影 | `agents`、`tools` 走通用子资源分支 | 前端拿到的是通用结构，字段要靠自己解释 |
| 强制路径跳过检查 | `force=true` 时不看 active 绑定 | 冻结或归档可能切断正在用的会话，现场不会自动保留 |
| 错误码不统一 | publisher key 的 409 手写 `E_CONFLICT` | 按 `pkg/errors` 统一处理的客户端会漏掉这一处 |
| 隐含依赖 `w1` | 稳定壳工作区必须始终存在 | 误删后平台起不来，界面上没有保护标记 |

### 10.4 一次真实回看

回到开头那次列表变空。真正的教训不是「记得备份 `w1`」，而是隐式契约的代价：一条约束如果没法被界面表达，就只能靠人记住；靠人记住的约束，迟早会在某次清理里被删掉。

后来可以补的动作有三件：在管理页把稳定壳标成不可删除；在删除工作区时检查是否有 JWT 固定引用它；把「列表为空即自愈」的逻辑写进启动检查，而不是等用户发现。三件事都不复杂，难的是先承认这条约束存在。

# 模块 15 · 持续验证

> 本章拆解持续验证（零信任）：平台如何在每一次敏感动作前重新判定「这个人、这个环境、这份数据此刻能不能做这件事」，以及被拒绝时到底发生了什么。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 模块定位与边界 | 持续验证与静态授权的分工；判定函数的两个调用面 | 2 节 |
| 2 | 核心概念与数据模型 | 四个决策、策略、临时授权、事件 | 3 节 |
| 3 | 关键调用链 | 概览、策略管理、运行时判定、临时授权 | 4 节 |
| 4 | 界面与操作路径 | 零信任页与事件轮询 | 2 节 |
| 5 | 接口与落库 | 接口清单与落库集合总表 | 2 节 |
| 6 | 关键机制详解 | 五步判定顺序、静态与动态两层、临时授权时效 | 3 节 |
| 7 | 护栏与异常处理 | fail-closed、基线锁定与错误码 | 2 节 |
| 8 | 量化指标 | 概览计数口径与事件流 | 2 节 |
| 9 | 与其它模块的关系 | 谁在调用零信任 | 2 节 |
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
        F1["ZeroTrust.tsx 路由 /zero-trust"]
        F2["admin 重定向 /settings?tab=zeroTrust"]
    end
    subgraph API["handlers_a.go zero-trust 路由族"]
        A1["ztOverview 概览"]
        A2["ztPolicies 与 create 与 patch"]
        A3["ztEvaluate 运行时判定"]
        A4["ztEvents 事件流"]
        A5["listTempAuth 与 create 与 revoke"]
    end
    subgraph STORE["落库"]
        S1["zt_policies"]
        S2["temp_auths"]
        S3["ZTEvents 内存态"]
    end
    subgraph CALLER["调用方"]
        C1["记忆写入"]
        C2["技能运行"]
        C3["发布动作"]
    end

    FE --> API
    A3 --> CALLER
    API --> STORE
```

### 0.3 阅读路径建议

想知道一次请求被拒的完整过程，读第 3.3 节与第 6.1 节；关心「临时授权能不能长期挂着」，读第 3.4 节与第 6.3 节；要理解零信任与静态策略为什么都要存在，读第 6.2 节。

## 1. 模块定位与边界

### 1.1 持续验证管什么

访问控制给的是**长期不变的授权关系**：某人某角色某范围。持续验证给的是**每一次动作当下的判定**：这个人、这个环境、这份数据，此刻能不能做这件事。

| 维度 | 访问控制（静态） | 持续验证（动态） |
|---|---|---|
| 判定时机 | 授权时 | 每次敏感动作前 |
| 输入 | 主体、角色、范围、有效期 | 角色、环境、数据分级、临时授权 |
| 触发方式 | 写路径无条件评估 | 业务侧显式调用 |
| 产出 | allow / deny | allow / mask / approval_required / deny |

两者叠加，**都要求放行**。静态层放行不代表动态层放行，反之亦然。

### 1.2 一个判定函数，两个调用面

零信任的判定只有一个实现：`Server.evaluateZeroTrust`（`handlers_a.go:538`）。它以两种形式存在：

| 调用面 | 形式 | 谁在用 |
| --- | --- | --- |
| HTTP | `POST /api/zero-trust/evaluate` → `ztEvaluate` | 供业务侧显式发一次判定，也可用于联调 |
| 函数 | 直接调 `evaluateZeroTrust` | 记忆写入、技能运行、发布动作 |

两种形式走同一段代码、写同一份 `ZTEvents`，所以联调时看到的决策与线上一致。**判定不是中间件**：框架不会自动给每条写路径加一次，只有显式调用的动作才有这一层。

## 2. 核心概念与数据模型

### 2.1 四个决策

零信任的判定结果只有四种：

| 决策 | 含义 | 平台行为 |
|---|---|---|
| `allow` | 放行 | 请求继续 |
| `mask` | 放行但脱敏 | 内容按掩码规则处理后继续 |
| `approval_required` | 需要人工审批 | 动作挂起，进入审批流 |
| `deny` | 拒绝 | 请求中止 |

这四个值不是同义词，它们对应四种截然不同的处理路径。`mask` 的存在尤其重要：**在敏感数据与外部出口同时出现时，「不给看」比「不给走」更合用**——业务仍能继续，密级却被挡住。

### 2.2 零信任策略

策略对象描述「对什么资源、执行什么动作、给出什么决策」：

| 字段 | 作用 |
|---|---|
| `name` | 策略名 |
| `resource` | 作用对象，如 `session` |
| `action` | 动作，如 `write` |
| `decision` | 决策值，取上面四个之一 |
| `enabled` | 是否生效 |
| `baseline` | 是否为基线策略（新建时恒为 `false`） |
| `version` | 版本号（新建时为 1） |

**基线策略被锁定**：`baseline == true && enabled == false` 会被拒绝。这防止有人把一条基线规则停用来绕过平台的安全假设。

### 2.3 临时授权与事件

临时授权（`temp_auths`）是零信任提供的**唯一例外通道**，它把一次性的越权需求变成一条有时效、有理由、有范围的记录：

| 字段 | 说明 |
|---|---|
| `subjectName` | 被授权主体 |
| `workspaceId` | 工作区 |
| `environment` | 环境；取 `production` 时触发双人审批要求 |
| `resource` / `action` | 作用范围 |
| `reason` | 授权理由（必填） |
| `expiresAt` | 失效时间，TTL 必须大于当前时间且不超过 24 小时 |
| `status` | `active` / `revoked` |

事件（`ZTEvents`）记录每一次判定：决策、命中的策略 ID、行动者、时间。

## 3. 关键调用链

### 3.1 验证概览

```text
GET /api/zero-trust/overview → ztOverview（handlers_a.go:434）
  ├─ 统计 Store.ZTPolicies 中 enabled == true 的策略数
  ├─ 统计 Store.ZTEvents 中按 decision 的计数（deny / approval_required / mask）
  └─ 统计 Store.TempAuths 中 status == "active" 的临时授权数
```

概览只有三组数字，但每一组都对应一个运营问题：**开了多少策略、最近的判定倾向如何、有多少临时授权正挂着**。

### 3.2 策略的创建与修改

```text
GET   /api/zero-trust/policies       → ztPolicies
POST  /api/zero-trust/policies       → createZTPolicy
PATCH /api/zero-trust/policies/{id}  → patchZTPolicy
```

写侧三道校验：仅 admin（否则 `AdminRequired`）；`name` / `resource` / `action` / `decision` 必填（否则 `ZeroTrustPolicyInvalid`）；**基线策略锁定**（`baseline == true && enabled == false` → `ZeroTrustBaselineLocked`）。

新建策略时 `baseline` 恒为 `false`、`version` 为 1。落库走 `afterWriteLocked("zt_policies")`。

### 3.3 运行时判定

零信任没有一个「用户主动点一下」的入口。它由业务侧在敏感动作前显式调用：

```text
POST /api/zero-trust/evaluate → ztEvaluate → evaluateZeroTrust（handlers_a.go:538）
  ① user 角色 + action = publish        → approval_required（zt-user-production）
  ② classification = restricted 且（外部出口 或 model + run）→ deny（zt-restricted-egress）
  ③ user + memory + write               → deny（zt-memory-governance）
  ④ 遍历 ZTPolicies：resource = session 且 action = write 且 decision = deny 且 enabled → deny
  ⑤ 遍历 TempAuths：未过期且 active 且 resource 与 action 匹配 → allow
  → 每次判定都写 Store.ZTEvents（decision、policyId、actor、时间）
```

**顺序是重要的**：前三条是平台内建的硬规则，第四条是管理员配的策略，第五条是例外通道。例外放在最后，意味着**临时授权只能覆盖前面没拒绝的请求**。

### 3.4 临时授权的授予与回收

```text
GET  /api/zero-trust/authorizations        → listTempAuth
POST /api/zero-trust/authorizations        → createTempAuth
POST /api/zero-trust/authorizations/{id}/revoke → revokeTempAuth
```

`createTempAuth` 的校验有六项，缺一不可：

| 校验 | 失败码 |
|---|---|
| 仅 admin | `AdminRequired` |
| 主体 / 工作区 / 环境 / 资源 / 动作 / 理由 / 失效时间七项必填 | `TemporaryAuthInvalid` |
| `environment = production` | `TemporaryAuthProdDual`（生产须双人审批） |
| TTL 必须大于当前时间且不超过 24 小时 | `TemporaryAuthTTLInvalid` |
| 工作区访问权 | `E_WORKSPACE_SCOPE` |

回收把状态置为 `revoked`，找不到则 `TemporaryAuthNotFound`。

## 4. 界面与操作路径

### 4.1 零信任页

界面是 `frontend/web/src/pages/ZeroTrust.tsx`，路由 `/zero-trust`。`App.tsx` 对 admin 重定向到 `/settings?tab=zeroTrust`，**auditor 直达**——审计员能看零信任事件，但不能改策略。

页面上有三块：概览数字、访问策略列表与编辑、临时授权的授予与回收。

### 4.2 事件流的实时性

```text
GET /api/zero-trust/events → ztEvents（handlers_a.go:596）
```

前端以 **15 秒轮询**拉取事件。这个节奏说明事件的定位是「近期态势感知」而不是「完整历史回放」——真正的历史追溯要去审计中心。

## 5. 接口与落库

### 5.1 接口清单

| 组 | 接口 | 权限 |
|---|---|---|
| 概览 | `GET /api/zero-trust/overview` | admin 或 auditor |
| 策略 | `GET /api/zero-trust/policies` · `POST /api/zero-trust/policies` · `PATCH /api/zero-trust/policies/{id}` | 写：仅 admin |
| 判定 | `POST /api/zero-trust/evaluate` | 供业务侧内部调用 |
| 事件 | `GET /api/zero-trust/events` | admin 或 auditor |
| 临时授权 | `GET /api/zero-trust/authorizations` · `POST /api/zero-trust/authorizations` · `POST /api/zero-trust/authorizations/{id}/revoke` | 写：仅 admin |

### 5.2 落库集合

| store 集合 | collection | PG 表 |
|---|---|---|
| `ZTPolicies` | `zt_policies` | `platform.kv_documents` |
| `TempAuths` | `temp_auths` | `platform.kv_documents` |
| `ZTEvents` | — | **内存态**（审计中心聚合读取） |

**`ZTEvents` 不在 `DurableCollections` 白名单里**，因此重启后事件流不保留。部分判定事件因为走了策略审计旁路，仍然能在 `audit.events` 里查到——这是两条留存路径的分工。

## 6. 关键机制详解

### 6.1 判定顺序：硬规则、配置规则、例外通道

五步判定顺序不是随便排的，它是一条**优先级递减**的链：

```mermaid
flowchart TB
    R["业务侧调用 EvaluateZeroTrust"] --> S1{"① user + publish？"}
    S1 -->|是| A["approval_required"]
    S1 -->|否| S2{"② restricted 数据走外部出口？"}
    S2 -->|是| D1["deny"]
    S2 -->|否| S3{"③ user + memory + write？"}
    S3 -->|是| D2["deny"]
    S3 -->|否| S4{"④ 管理员策略命中 deny？"}
    S4 -->|是| D3["deny"]
    S4 -->|否| S5{"⑤ 有匹配的临时授权？"}
    S5 -->|是| AL["allow"]
    S5 -->|否| FIN["按业务默认继续"]

    style A fill:#f7efe6
    style D1 fill:#f7efe6
    style D2 fill:#f7efe6
    style D3 fill:#f7efe6
    style AL fill:#f7efe6
```

三条内建硬规则（①②③）排在管理员策略前面，意味着**管理员配的规则不能放松内建规则**；临时授权排在最后，意味着**例外只能豁免未被内建规则拒绝的请求**。

`zt-memory-governance` 这条尤其能说明问题：它把「普通用户不能写记忆」直接刻在零信任层，因此即便有人误配了访问控制里的权限，记忆的治理闸仍然关着。

### 6.2 静态层与动态层：两张网

零信任不是唯一的判定层。全平台有两张网：

| 层 | 位置 | 触发时机 | 决策集 |
|---|---|---|---|
| 静态基线 | `internal/policy/remote.go:33` | 每次写路径进 `evaluateWriteLocked` 时**无条件**评估 | allow / deny |
| 动态零信任 | `internal/server/handlers_a.go:538` | 由业务侧**显式**调用 | allow / mask / approval_required / deny |

两层的**决策集不同**：静态层只能放行或拒绝，动态层还有脱敏与转审批。这意味着「把一个动作挂起等审批」这件事只有动态层能做，静态层做不到。

静态层还多一条能力：设了 `QZDA_OPA_URL` 时改走远端 OPA（`POST {url}/v1/data/de/authz/result`，2 秒超时），**失败静默回退本地规则**。这条回退保证远端引擎不可用时平台不会瘫痪，但代价是故障期间用的是较粗的本地规则。

### 6.3 临时授权：时效即安全边界

临时授权的设计里有三条约束，共同构成一个安全边界：

1. **TTL 上限 24 小时。** 没有「永久临时授权」这种东西。
2. **生产环境必须双人审批。** `environment = production` 直接返回 `TemporaryAuthProdDual`。
3. **必须写理由。** `reason` 是必填字段，不是可选备注。

第三条常被当成形式，实际上它是**事后审计的关键**：一条「张三在 2026-12-06 临时获得了生产环境的会话写权限，理由是排查跨夜任务」比一条没有理由的授权有用得多——它能回答「当时为什么需要」。

而在判定顺序里，临时授权排在最后一步（第 ⑤ 步），**它只能在前面都没拒绝时生效**。这一条保证了「给了一个临时授权，于是 restricted 数据也能外发」这种事不会发生。

### 6.4 临时授权在企业里怎么用

三条约束是底线。企业真正要定的是**谁有权批、批多久、批什么**。

| 要定的 | 平台给的 | 企业要定的 |
| --- | --- | --- |
| 审批人 | 生产环境强制双人 | 第二个签名人是谁 |
| 授权范围 | 七项必填，含主体、范围、动作 | 允许放开到哪一层 |
| 有效期 | TTL 上限 24 小时 | 常见场景该给几小时 |
| 回收 | 到期自动失效，可主动回收 | 离岗时是否立即回收 |

第一行和最后一行的组合是企业最容易忽略的。**双人审批解决的是「谁在批」，回收解决的是「批完之后还开着的那些」。** 授权按 TTL 到期是一个自动动作，但遇到人员离岗、事件中止、系统异常这些情况，等 24 小时自然过期就太慢了。

实践中值得建立的一条纪律：**临时授权登记时写清回收条件，而不只是回收时间。** 时间到了自动收；条件满足了（事情查清了、变更回滚了）要提前收。平台给了主动回收的接口，剩下的纪律靠人执行。

第三行也有个实践问题：24 小时是上限，不是建议值。排查一个跨夜任务给 4 小时，做一次生产变更给 1 小时，比统一给 24 小时安全得多——**时长的选择本身就是风险判断。**

第四行还有一个容易被忽略的边界：临时授权放开的是**判定**上的例外，不是权限本身。它不会给一个原本没有权限的人发权限，只能让原本有权的人在这一次动作上越过某条策略。理解这一点，临时授权才不会被当成万能钥匙。

## 7. 护栏与异常处理

### 7.1 fail-closed

零信任的判定是**默认拒绝倾向**的：命中 deny 就中止，命中 approval_required 就挂起，临时授权在最后才被考虑。平台内建规则与管理员策略都不存在「忘记配置 = 放行」的路径。

与之配套的还有基线锁定：基线策略不允许被停用，防止有人通过关闭一条安全规则来获得放行。

### 7.2 错误码

| 错误码 | 触发条件 |
|---|---|
| `apperr.AdminRequired` | 非 admin 修改策略或创建 / 回收临时授权 |
| `apperr.ZeroTrustPolicyInvalid` | 策略四个必填字段缺失 |
| `apperr.ZeroTrustBaselineLocked` | 试图停用一条基线策略 |
| `apperr.TemporaryAuthInvalid` | 临时授权七项必填缺失 |
| `apperr.TemporaryAuthProdDual` | 生产环境的临时授权需双人审批 |
| `apperr.TemporaryAuthTTLInvalid` | TTL 非正或超过 24 小时 |
| `apperr.TemporaryAuthNotFound` | 回收的临时授权不存在 |
| `E_WORKSPACE_SCOPE` | 工作区越权 |

## 8. 量化指标

### 8.1 概览计数口径

概览页的每个数字都有确定的定义：

| 指标 | 口径 |
|---|---|
| 启用策略数 | `ZTPolicies` 中 `enabled == true` 的条数 |
| 判定倾向 | `ZTEvents` 按 decision 分组计数，重点看 `deny` / `approval_required` / `mask` |
| 活跃临时授权 | `TempAuths` 中 `status == "active"` 的条数 |

**`approval_required` 的持续偏高是值得关注的信号**：它说明大量动作卡在等审批，而不是被直接拒绝——瓶颈在人这一侧。

### 8.2 时效与留存

| 指标 | 口径 |
|---|---|
| 临时授权 TTL 上限 | 24 小时 |
| 事件流刷新节奏 | 前端 15 秒轮询 |
| 事件留存 | 内存态，重启不保留 |
| 策略版本 | 新建为 1，`PATCH` 后递增 |

## 9. 与其它模块的关系

### 9.1 谁在调用零信任

```mermaid
flowchart LR
    Z["持续验证 M14\nEvaluateZeroTrust"] --> M["记忆中心 M10\n记忆写入"]
    Z --> S["技能中心 M09\n技能运行"]
    Z --> P["数字伙伴 M05\n发布动作"]
    Z --> C["专家协作 M02\n写操作"]
    A["访问控制 M13\n静态授权"] -.->|"两层都要求 allow"| Z
    Z -.->|"事件留痕"| AU["审计中心 M15"]

    style Z fill:#f7efe6
```

零信任是**被调用方**，不是入口。这决定了它的接口形态：没有面向用户的「申请零信任通过」页面，只有面向业务侧的 `EvaluateZeroTrust` 与面向管理员的策略 / 临时授权管理。

### 9.2 与审计中心的分工

零信任事件（`ZTEvents`）与审计事件（`audit.events`）是两条并行的留存路径：

| 路径 | 存什么 | 留存 |
|---|---|---|
| `ZTEvents` | 零信任判定事件 | 内存态，重启不保留 |
| `audit.events` | 全平台审计，含部分策略判定（`policy:` 前缀） | 持久化 |

审计中心在聚合三路数据源时，会把 `ZTEvents` 映射成行：`decision = deny` → `result = failed`，`action` 写成「零信任：\<decision\>」。

## 10. 不做的事与已知限制

### 10.1 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做长期授权 | M13 访问控制 | 临时授权到期即失效，长期需求要在两个模块之间来回 |
| 不做身份认证 | 网关 | 零信任拿到的是别人给的身份，身份错了它拦不住 |
| 不做审计导出 | M15 审计中心 | 事件要拼成证据链只能去审计中心 |
| 不做策略语言 | 配置项 + 代码内硬规则 | 策略只能叠加与锁定，表达不出的规则要改版本 |
| 不做告警 | 无 | 判定异常只在概览数字里体现，没人看就没人知道 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 三条硬规则在代码里 | 内建判定不可配置 | 想调整「普通用户不能写记忆」这类规则，只能改版本发布 |
| 管理员策略只覆盖会话写入 | 判定第 ④ 步只遍历 `resource = session` 且 `action = write` 的策略 | 策略页看上去是通用规则，实际只影响一个资源的一种动作 |
| 判定持写锁执行 | `evaluateZeroTrust` 全程 `Store.Lock` | 判定与其它写路径排队，调用方越多等待越明显 |
| 事件不持久化 | `ZTEvents` 不在 `DurableCollections` | 重启后态势清零，复盘只能用 `audit.events` 里的那部分 |
| 事件靠 15 秒轮询 | 前端定时拉取 | 两次拉取之间发生的事件不会实时出现 |

零信任的判定模型很小：三条硬规则、一层会话写入策略、一个例外通道。**它保证的是「被拒绝的路径一定有记录」，而不是「所有不安全的路径都会被拒绝」。**

### 10.3 阅读导航

下一章进入 **模块 16 · 审计中心**，讲两张网判过之后留下了什么：一次请求的判定、写入与失败怎样被写成可追溯的证据。

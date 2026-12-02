# 业务 11 · 信任治理

> 能干活和可托付之间隔着的不是模型能力，而是一整套判定：谁能做、这次能不能做、做完谁签字、出事能不能查回来。

---

## 1. 能干活与可托付

### 1.1 两个问题的区别

| 问题 | 答案 |
| --- | --- |
| 它能不能干活 | 模型能力 + 装配质量 + 工具可用性 |
| 它能不能被托付 | 边界、门禁、签署、证据、追责 |

第一类问题靠工程能力提升，第二类问题靠治理机制保证。两者不能互相替代：一个能准确写对的模型，如果写操作不受控，比一个写不准但每步都要人签字的模型更危险。

### 1.2 治理的五个支点

| 支点 | 回答的问题 |
| --- | --- |
| 访问控制 | 谁有权做这件事 |
| 写路径策略闸 | 这次写入合不合规 |
| 零信任决策 | 按上下文，这次该不该放行 |
| 双签与职责分离 | 关键动作有没有第二双眼睛 |
| 审计与证据 | 做过的事能不能查回来 |

五个支点都在**写路径**上，而不是在界面上。界面上少一个按钮没有意义，写路径上少一次判定才有意义。

### 1.3 一个请求的完整旅程

```mermaid
flowchart TB
    A["浏览器<br/>Authorization + x-workspace-id"] --> B["qzda-gateway :8089<br/>统一入口"]
    B --> C["qzda-app :8100<br/>RequireAuth"]
    C --> D{"角色写门"}
    D -->|"auditor 写 / user 写"| X["403 拒绝"]
    D -->|"通过"| E["模块 Service"]
    E --> F["evaluateWriteLocked<br/>写路径策略闸"]
    F --> G{"allow？"}
    G -->|"deny"| Y["403 并写审计"]
    G -->|"allow"| H["业务侧 EvaluateZeroTrust<br/>动态零信任"]
    H --> I{"放行？"}
    I -->|"deny"| Y
    I -->|"approval"| J["挂起待审"]
    I -->|"allow"| K["落库"]
    K --> L["AppendAudit → audit.events"]

    style A fill:#f7efe6
    style X fill:#f7efe6
    style Y fill:#f7efe6
    style J fill:#f7efe6
    style L fill:#f7efe6
```

这张图有三个「拒绝」出口，每一个都写审计。**没有静默失败**是这一层最重要的性质。

### 1.4 治理不是加一层审批

审批是治理的一种手段，不是治理本身。治理的目标是让每一次越界都有确定的行为：要么被拦下，要么被人签掉，要么被留痕。

## 2. 访问控制

### 2.1 RBAC 的三个角色

| 角色 | 能做什么 | 不能做什么 |
| --- | --- | --- |
| `admin` | 全量写权限，上架与上岗可自批 | — |
| `user` | 协作与任务 | 写操作须管理员审批 |
| `auditor` | 治理与审计只读 | 不参与决策与执行 |

`auditor` 有一处例外值得记住：**只读 ≠ 不可签**。签署位仍可按策略参与高风险会签。

### 2.2 权限矩阵

| 权限 | admin | user | auditor |
| --- | --- | --- | --- |
| `access.read` / `access.write` | 有 | 无 | 无 |
| `release.approve` | 有 | 无 | 无 |
| `audit.read` / `audit.export` | 有 | 无 | 有 |

矩阵之外还有模块级的细粒度权限（`agent.write` `workflow.execute` `skill.execute` `channel.write` 等），由各模块自建读写助手校验，越权抛对应的 `E_*_FORBIDDEN`。

### 2.3 授权与复核

授权不是「给角色」那么简单，它绑定了工作区集合与环境范围。

| 动作 | 接口 | 校验 |
| --- | --- | --- |
| 授予 | `POST /api/access/grants` | `access.write`；主体 / 角色 / 工作区 / 环境范围必填；带 `expiresAt` 则状态置 `expiring` |
| 撤销 | 授权动作 `revoke` | **自提升防护**：给自己授权 → `AccessSelfEscalation` |
| 延期 | 授权动作 `extend` | 置 `active` + 新的 `expiresAt` |
| 复核完成 | `POST /api/access/reviews/complete` | 复核单置 `reviewed = total`，状态 `completed` |

自提升防护是一道很小但很关键的闸：没有它，一个能写授权表的人可以给自己提权。

### 2.4 冲突检测

授权治理视图会扫出冲突项并一并返回，例如某个 auditor 同时被授予了某个工作区的写权限。冲突不自动处理，而是呈报出来——因为自动消解冲突需要业务判断。

### 2.5 发布审批队列

| 环节 | 校验 |
| --- | --- |
| 提交 | auditor 禁提交（`ReleaseRequestForbidden`）；资源名 / 类型必填；工作区校验；再跑一次零信任，deny 则 `ZeroTrustDeny` |
| 审批 | `release.approve` 权限；走写路径策略；职责分离（提交人 ≠ 审批人），违反报 `SODSelfApproval` |

## 3. 写路径策略闸

### 3.1 统一入口

所有写操作都走同一个入口 `evaluateWriteLocked(r, resource, action, extra)`，没有旁路。

```text
evaluateWriteLocked
  ├─ identityFrom(ctx) == nil → 未登录
  ├─ 填入 ActorID / ActorRole / WorkspaceID / Resource / Action
  ├─ 仅当 action == "approve" 才填 ApproverID
  ├─ decidePolicy → policy.Engine.Evaluate
  ├─ 无论 allow / deny 都 AppendAudit("policy:"+action, …)
  └─ deny → Forbidden(RoleForbidden, reason)
```

### 3.2 六条静态基线

| PolicyID | 条件 | 结果 |
| --- | --- | --- |
| `baseline.auditor_readonly` | auditor 且非读动作 | deny「审计角色只读」 |
| `baseline.restricted_egress` | restricted 数据 + 外部出口 + 资源属模型或渠道 | deny「受限数据禁止外部出口」 |
| `baseline.sod` | 动作属批准 / 发布 / 上岗，且提交人 = 审批人 | deny「职责分离」+ 需双签 |
| `baseline.release_admin` | 动作属批准 / 发布 / 上岗，且角色非 admin | deny「发布需要管理员」+ 需双签 |
| `baseline.published_binding` | 绑定资源且目标不是已发布版本 | deny「仅可绑定已发布能力版本」 |
| `baseline.default_allow` | 其余 | allow |

六条基线里只有一条是放行，五条是拒绝。这是有意的比例：默认收紧、例外明确。

### 3.3 那个容易踩的细节

`ApproverID` **只在动作是 `approve` 时**才填。如果对 `submit` 与 `release` 也填，它会与 `SubmitterID` 相同，于是「提交人不可自批」这条规则会被误触发。

这是一个典型的「看起来是 bug 其实是设计」的细节，但它也说明策略闸的正确性依赖入参填得准。

### 3.4 远端 OPA

接入远端策略引擎后，判定改为一次远端请求，超时即回退本地基线（细节见「参考 02 · 零信任决策模型」）。

回退不是降级为放行，而是降级为本地六条基线——本地基线更严格还是更宽松取决于具体策略，但至少不会变成「没人管」。

## 4. 持续验证与零信任决策

### 4.1 两种决策

| 决策 | 含义 |
| --- | --- |
| `allow` | 放行 |
| `mask` | 放行但对敏感字段脱敏 |
| `approval_required` | 挂起，等人工批准 |
| `deny` | 拒绝 |

四个值构成零信任的全部输出。`mask` 是其中最特别的一个：它承认这次操作该做，但要求先把不该外泄的部分遮掉。

### 4.2 两层策略

| 层 | 触发时机 | 特点 |
| --- | --- | --- |
| 静态基线 | 每次写路径进闸时**无条件**评估 | 覆盖广、规则写死 |
| 动态零信任 | 由业务侧**显式**调用 | 按上下文细判 |

两层互不替代：任一层的拒绝都成立，放行必须两层一致。**两者都要求放行才算放行**。

### 4.3 动态零信任的判定顺序

```mermaid
flowchart TB
    A["EvaluateZeroTrust<br/>身份 + 资源 + 动作 + 上下文"] --> B{"user 角色<br/>且 action=publish？"}
    B -->|"是"| C["approval_required<br/>zt-user-production"]
    B -->|"否"| D{"classification=restricted<br/>且外部出口或 model+run？"}
    D -->|"是"| E["deny<br/>zt-restricted-egress"]
    D -->|"否"| F{"user 角色<br/>memory + write？"}
    F -->|"是"| G["deny<br/>zt-memory-governance"]
    F -->|"否"| H{"存在启用的<br/>session+write+deny 策略？"}
    H -->|"是"| I["deny"]
    H -->|"否"| J{"存在未过期且匹配的<br/>临时授权？"}
    J -->|"是"| K["allow"]
    J -->|"否"| L["按默认判定"]

    style A fill:#f7efe6
    style C fill:#f7efe6
    style E fill:#f7efe6
    style G fill:#f7efe6
    style I fill:#f7efe6
    style K fill:#f7efe6
```

顺序本身就是策略：先处理角色与数据的硬约束，再看自定义策略，最后才看临时授权。临时授权放在最后，意味着它**只能放行不能收紧**。

### 4.4 策略本身也受管

零信任策略的创建与修改只有 admin 能做，且必填 name / resource / action / decision。

| 约束 | 错误 |
| --- | --- |
| 基线策略被停用 | `ZeroTrustBaselineLocked` |
| 字段缺失 | `ZeroTrustPolicyInvalid` |
| 非 admin | `AdminRequired` |

基线策略锁定这一条很关键：如果零信任策略可以被关掉，那它就不是一个安全机制而是一个开关。

### 4.5 事件的持久性

零信任事件写 `Store.ZTEvents`，它是**内存态**，不在持久化集合白名单里。重启后零信任事件流不保留，但其中一部分仍会通过审计写回落进 `audit.events`。

这是一个已知边界：长期追溯要靠审计那一路，不能只靠零信任事件流。

## 5. 临时授权

### 5.1 临时授权是什么

一条有明确主体、明确资源、明确动作、明确到期时间的短期放行。

| 字段 | 作用 |
| --- | --- |
| `subjectName` | 授权给谁 |
| `workspaceId` | 在哪个工作区 |
| `environment` | 哪个环境 |
| `resource` / `action` | 放行什么操作 |
| `reason` | 为什么放行 |
| `expiresAt` | 到期时间 |

### 5.2 三条硬约束

| 约束 | 规则 | 错误 |
| --- | --- | --- |
| 签发权限 | 仅 admin | `AdminRequired` |
| 生产环境 | 必须双人审批 | `TemporaryAuthProdDual` |
| 有效期 | 必须大于当前时间且不超过 24 小时 | `TemporaryAuthTTLInvalid` |

24 小时的上限是硬编码的。这条限制让「临时」真的是临时的——一个有效期几个月的临时授权，实际上就是永久授权换了个名字。

### 5.3 回收

回收走 `POST /api/zero-trust/authorizations/{id}/revoke`，状态置 `revoked`，找不到报 `TemporaryAuthNotFound`。

临时授权的回收动作同样写审计——授权被撤销这件事本身是需要追溯的。

### 5.4 临时授权与零信任事件

临时授权在判定顺序里排最后。后果是：一条有效的临时授权可以把一次本该 `deny` 的判定变成 `allow`——前提是它匹配资源与动作。

```text
受控环境：零信任 deny → 临时授权 allow（有审计）
生产环境：临时授权需双人审批，且 24 小时到期
```

## 6. 双签与职责分离

### 6.1 四个函数

| 函数 | 语义 |
| --- | --- |
| `requiresPeerApprovalGate` | 生产态且非 admin → 需要他人会签 |
| `requireProductionDualApproval` | 提交人 = 审批人 → `SODSelfApproval` |
| `highRiskNeedsCountersign` | risk / dataClass 属高危集合 → 需第二签名人 |
| `maybeHoldForCountersign` | 记录首签人并置 `pending_countersign`；同一人二次签 → `SODSelfApproval` |

这四个函数以函数字段注入给技能、协作、任务、伙伴等模块复用——各模块拿到的是同一套实现，不会各自长出不同的判定。

### 6.2 双签的时序

```mermaid
sequenceDiagram
    autonumber
    participant S as 提交人
    participant P as 策略闸
    participant F as 首签人
    participant S2 as 第二签名人
    participant W as 被批准的动作

    S->>P: 提交（submit）
    P->>P: baseline.sod / baseline.release_admin
    alt 生产态且非 admin，或高风险
        P-->>F: 挂起 pending_countersign
        F->>P: 首签
        P->>P: 记录首签人
        P-->>S2: 需要第二签名
        S2->>P: 会签
        alt 同一人二次签
            P-->>F: E_SOD_SELF_APPROVAL
        else 不同人
            P->>W: 放行执行
        end
    else admin 自批
        P->>W: 放行执行
    end
```

### 6.3 谁需要会签

| 场景 | 是否需要第二签名 |
| --- | --- |
| admin 提交并审批 | 否（角色豁免） |
| user 提交 | 是 |
| 高风险（risk 或 dataClass ∈ {high, restricted, confidential, secret}） | 是 |
| auditor 提交 | 禁止提交 |

### 6.4 职责分离与自提升防护

两处「不能自己给自己批」的机制，作用面不同。

| 机制 | 作用对象 | 错误 |
| --- | --- | --- |
| 职责分离 SoD | 发布 / 批准 / 上岗类动作 | `SODSelfApproval` |
| 自提升防护 | 授权表给自己加权限 | `AccessSelfEscalation` |

前者管的是「审批的独立性」，后者管的是「权限来源的独立性」。两者合起来堵住了「自己给自己开的后门」。

### 6.5 职责分离在企业里的落法

平台只提供机制：**同一个人不能同时是提交人和审批人**。哪些动作要双人签字，取决于企业的分工表，而分工表是企业的组织现实。

| 动作 | 常见的企业分工 | 谁提交 | 谁审批 |
| --- | --- | --- | --- |
| 知识包发布 | 制度 owner 与知识管理员分离 | 知识管理员 | 制度 owner |
| 伙伴上岗 | 建岗位的人与批岗位的人分离 | 场景责任人 | 平台管理员 |
| 高风险写操作 | 发起人与主管分离 | 业务使用者 | 业务主管 |
| 备份与恢复演练 | 申请人不得自批 | 平台管理员 | 另一名管理员 |
| 策略变更 | 策略作者与批准者分离 | 管理员 | 第二签名人 |

第二行要特别注意。管理员可以自批伙伴上岗——技术上允许——但**业务口径的签字不能省**。管理员过的是技术门槛：这件事在系统里跑不跑得起来、边界配得对不对；业务方过的是业务门槛：做出来的东西对不对业务有意义。两种确认合成一个人，治理就只剩形式。

第四行是平台里最严的一条：备份申请人自批会被直接拒（`SODSelfApproval`），而且只有已批准的备份才能做恢复演练。备份内容可能包含敏感数据，申请人自批等于没有审批。

最后一件企业要自己准备的事是**双人覆盖**。当一个岗位只有一个人有审批权限时，这条机制实际上无法执行——他既是唯一的管理员，也是唯一的审批人。平台管不了编制，但会在只有一名管理员时让「双人审批」这件事事实上落空。实施方在验收时应检查：每个需要双人签字的动作，是否至少有两个互不隶属的人能做第二个签名。

## 7. 审计中心与证据回写

### 7.1 一个统一入口

所有模块的审计走同一个函数：`AppendAudit(workspaceID, actor, action, target, result, reason)`。

```text
业务代码 Store.AppendAudit(ws, actor, action, target, result, reason)
  ├─ 内存：前插 Store.Audits
  └─ 触发 auditHook → infra.AuditSink.Append → audit.events
```

旁路审计另有三条：记忆 → `Store.MemoryAudits`；渠道 → `Store.ChannelAudit`；策略判定 → `Store.AppendAudit("policy:"+action, …)`。

### 7.2 证据回写的四类来源

| 来源 | 典型动作 |
| --- | --- |
| 会话 | 谁问了什么、调了哪些能力 |
| 任务 | 建单、流转、审批、接管、重试 |
| 流程 | 节点状态、运行结果、人工回写 |
| 决策 | 零信任判定、策略闸判定、双签签署 |

四类都带 `correlationId`，所以一次协同的四类证据能串成一条链。

### 7.3 审计事件表的字段

| 列 | 含义 |
| --- | --- |
| `id` · `workspace_id` · `actor_id` | 谁在哪个工作区做的 |
| `action` · `resource_type` · `resource_id` | 做了什么、对什么做的 |
| `correlation_id` | 与会话 / 任务 / 流程关联 |
| `payload` · `created_at` | 细节与时间 |

### 7.4 审计中心的视图

审计员拿到的是一个**不参与决策的只读视图**。

| 能力 | 权限 |
| --- | --- |
| 查询 | `audit.read` |
| 导出 | `audit.export` |

查询会合并三路数据源并按 ID 去重：OpenSearch（可选）、PG `audit.events`、内存 `Store.Audits`；零信任事件也会被映射成行（`decision=deny` 映射为 `result=failed`，动作显示为「零信任：<decision>」）。

### 7.5 脱敏导出与它的边界

证据包导出接口返回的是**登记意图**，当前不产出实际文件（`downloadAvailable: false`）。导出行为本身会写一条审计。

| 现状 | 影响 |
| --- | --- |
| 导出只登记意图 | 拿不到实际 zip |
| 零信任事件不持久 | 事件流重启不保留 |
| OpenSearch 可选 | 未配置时少一路来源 |

这三条是当前审计能力的真实边界。审计中心能查、能追溯、能登记，但不能一键导出成文件包。

## 8. 工作区硬隔离

### 8.1 隔离怎么落地

| 环节 | 做法 |
| --- | --- |
| 请求头 | `x-workspace-id` |
| 校验 | `requireWorkspaceAccess`，身份已绑定成员集合外 → 403 `E_WORKSPACE_SCOPE` |
| 回落 | 空 Header 回落默认或首选工作区 |
| 伪造 | Header 不可伪造——只能选已授权的工作区 |

### 8.2 隔离的覆盖面

隔离不是只挡住列表接口，它贯穿在伙伴、任务、流程、模型、知识、技能、渠道各个模块的写路径与资源引用上。

| 资源 | 隔离表现 |
| --- | --- |
| 伙伴 | 列表按 `workspaceId` 过滤，越权报 `E_WORKSPACE_SCOPE` |
| 任务 | 列表按工作区过滤，`user` 角色再过一层可见性 |
| 技能 | 安装、卸载、按需装包都作用于当前工作区 |
| 渠道 | 凭据与部署按工作区隔离 |
| 记忆 | 策略按工作区索引 |

### 8.3 跨工作区引用一律拒绝

即便两个工作区都属于同一个租户，跨工作区的资源引用也会被拒绝。这条纪律的价值在于：租户内的部门隔离是真实的，不是靠 UI 藏起来的。

### 8.4 稳定壳工作区

冷启动时会确保 `w1`（默认工作区）存在，即使库里已经有自建工作区也会补齐，并按 owner / 成员关系重建内存访问授权。

这个自愈动作解决的是一个真实的坑：JWT 里固定着初始工作区 ID，重启后如果这些工作区不在库里，用户的列表会被滤空。

## 9. 凭据与密钥

### 9.1 凭据的四种存放方式

| 场景 | 存放 | 说明 |
| --- | --- | --- |
| 供应商凭据（模型） | `Store.ModelSecrets` + Vault 优先 | AES-256-GCM 加密，密钥来自 `QZDA_CREDENTIAL_KEY` |
| 渠道凭据 | Vault `vault://channel-deployments/{id}/credential` | 不进 PG |
| 技能注册表凭据 | 引用式 `vault://registries/import-reader` | 不落密文 |
| 工作区签名密钥 | `workspace_publisher_keys` 集合 | 创建 / 查询 / 轮换 / 吊销 |

### 9.2 凭据引用而非密文

界面拿到的是掩码值与一个 `credentialRef`，不是明文。真正执行时再由服务端解析凭据发请求。

| 界面看到 | 实际存取 |
| --- | --- |
| 掩码后的凭据 | Vault 或加密字段 |
| `credentialRef` | 引用式凭据登记 |

### 9.3 沙箱 RunToken

技能执行时签发一个 HMAC 签名的 RunToken，有效期 5 分钟，绑定技能 ID、工作区、执行人 ID 与出口范围。

| 属性 | 值 |
| --- | --- |
| 签名 | HMAC |
| TTL | 5 分钟 |
| 绑定 | 技能 ID · 工作区 · 执行人 · 出口范围 |

绑定出口范围这一条限制了令牌能做什么：签给内部出口的令牌不能拿去访问外部地址。

### 9.4 生产态禁 mock

生产态出现 `x-mock-*` 头直接 401（`E_IDENTITY_MOCK_FORBIDDEN`），`mock-` 前缀令牌同理。

这条规则常被误解成「开发方便、生产不便」，实际上它堵的是一条真实的攻击路径：伪造身份头就能拿到管理员权限。

## 10. 失败模式与 fail-closed

### 10.1 沙箱的四条 fail-closed

| 约束 | 实现 |
| --- | --- |
| RunToken HMAC 密钥 | 三处查找：Docker secrets mount → env → 硬编码默认值；**全缺则启动即抛 RuntimeError** |
| 硬编码占位密钥 | `qzda-skill-run-dev` 在生产**拒收** |
| 包签名 | `QZDA_SANDBOX_TRUSTED_KEY_IDS` 未设 → 全部 `signed_by` 判失败 |
| 解释器白名单 | `.js` / `.mjs` / `.ts` **直接拒绝**（`unsupported_interpreter`），不回退到别的解释器 |

四条规则的共同点是：**条件不满足时拒绝，而不是降级放行**。

### 10.2 解释器白名单为什么是硬拒绝

一条「不支持的解释器」错误如果回退到别的解释器，等于用另一种语言跑了一段没被审过的代码。直接拒绝是唯一安全的选项。

同一份清单里还有一条相关纪律：`disabledSkills` 里列着 `pptx` 与 `spreadsheets`，原因是沙箱解释器白名单收缩到 `.py` / `.sh` 之后，Node.js 实现暂不支持——**宁可不提供这个技能，也不提供一份行为不确定的实现**。

### 10.3 模式拼错也 fail-closed

`QZDA_MODE` 的解析逻辑是：空或 `dev` → 开发模式，其他一切值 → 生产模式。**拼错的值也 fail-closed 到 pro**。

这条设计的价值在于：配置写错时，系统会进入更严的那一侧，而不是更松的那一侧。

### 10.4 其余的 fail-closed 点

| 点 | 行为 |
| --- | --- |
| Temporal 不可达 | 按 `temporalFailClosed()` 决定失败或回退本地 |
| OPA 不可达 | 回退本地六条基线 |
| RAG sidecar 不可达 | 降级为关键词匹配并标 `degraded` |
| 沙箱不可达 | `E_RUNTIME_UNAVAILABLE` |

四个 fail-closed 方向一致：拿不到判定依据时，宁可拒绝，也不要凭空放行。

## 11. 治理的边界

### 11.1 已成立

| 能力 | 状态 |
| --- | --- |
| RBAC + 权限矩阵 | 已成立 |
| 写路径统一策略闸 | 已成立 |
| 六条静态基线 | 已成立 |
| 动态零信任四决策 | 已成立 |
| 临时授权（≤24h，生产双人审批） | 已成立 |
| 双签与会签 | 已成立 |
| 审计写回与只读中心 | 已成立 |
| 工作区硬隔离 | 已成立 |
| 凭据加密与 Vault 引用 | 已成立 |

### 11.2 已知边界

| 边界 | 影响 |
| --- | --- |
| 审计导出只登记意图 | 拿不到实际证据包文件 |
| 零信任事件不持久 | 事件流重启不保留 |
| 授权撤销 / 延期的前端未接线 | 后端可用，界面操作还没通 |
| 策略规则写死在代码里 | 改规则要改代码发版 |
| 本地引擎非分布式 | 流程运行记录不等于分布式执行凭证 |

### 11.3 责任归属

最后要说的是边界之外的那件事：**平台不转移责任**。

| 平台提供 | 人提供 |
| --- | --- |
| 边界、门禁、签署、证据 | 判断、签字、承担后果 |

平台把「谁在岗、能否托付、如何协同」变成可配置、可审批、可审计的对象，但签字的始终是人，出事时承担责任的还是人和组织。

### 11.4 治理不是把能力关起来

信任治理这一章可以用一句话收口：**治理不是把能力关起来，而是把能力放开的同时把边界、责任和证据一起做实。**

能干活是能力问题，可托付是机制问题。机制做好了，能力才能被真正用起来——这正是「安全零信任」这条产品支柱的落点。

---

**下一篇**：业务 12 · 运营与成本 —— 运营总览怎么实时聚合、成本怎么归到岗位与业务线、预算怎么当闸门用。

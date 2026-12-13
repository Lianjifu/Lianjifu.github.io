# 模块 12 · 消息渠道

> 渠道是伙伴唯一对外的面：进来要验签，出去要过出口策略，失败要进死信；它要保证的不是一定送达，是每一件收发都能对上记录。

---

一个伙伴上线两周后，工单系统里多出几十条来源不明的建单。追查发现，来源是渠道的公开入站端点：部署时只填了厂商信息，没有配签名密钥，任何人只要知道 `deploymentId`，就能往平台里写一条看起来来自 IM 的事件。

同一套部署里还有另一个问题。出站消息只调了厂商 SDK，失败就抛错，没有降级链也没有死信；某天主渠道限流，一整批审批通知静默丢失，直到业务方来问「怎么没收到」才被发现。

消息渠道是五中心里唯一对外的能力中心，这两个问题也正好对应它要解决的两件事：进来的要可信，出去的要可追。四件事各自有一条失败路径：适配面漏验签，入站就能伪造；降级链配错，消息会静默丢在死信里。

## 1. 渠道为什么是唯一对外的面

### 1.1 对外的手脚

五中心里前四个都是向内的：模型服务提供推理、知识中心提供语料、技能中心提供动作、记忆中心提供经验。消息渠道是唯一一个对外的能力中心，它决定伙伴能把话说出去、能从哪儿收回指令。

渠道因此是可被冒用的面。模型可以被提示注入、知识可以被检索到、技能执行要走沙箱，而渠道是外部系统直接打进来的入口。渠道模块的设计重心不在投递得多快，在接入时是否可信、投递失败时是否可追。

常见的做法是把 webhook 直接接进业务 handler，出站直接调厂商 SDK。它跑得通，缺的是三样：入站没有真实性校验，出站没有降级与死信，收发没有统一流水。三样缺一样，开头那两个问题就会出现，而且都不会立刻报错。

### 1.2 角色与权限面

渠道的权限只有两个位：`channel.read` 与 `channel.write`。

| 角色 | 读 | 写 | 入站 webhook |
|---|---|---|---|
| admin | 有 | 有 | 免鉴权 |
| auditor | 有 | 无 | 免鉴权 |
| user | 无 | 无 | 免鉴权 |

普通 user 在权限矩阵里没有 `channel.*`，渠道配置对它不可见；入站回调走公开端点，与角色无关。渠道模块有一半的动作根本不经过身份系统，这是它与其他能力中心最不一样的地方，也是它必须靠签名与出口策略补信任的原因。

## 2. 统一适配面与对象

### 2.1 Adapter 面

渠道模块的核心抽象是 `internal/channel/adapter.go` 里的 Adapter 面。任何一家厂商都要实现同一组方法。

| 方法 | 语义 |
|---|---|
| `Kind` | 这是哪种渠道 |
| `Probe` | 探活：凭据有效吗、通道通吗 |
| `SendText` | 发文本 |
| `Verify` | 校验入站请求的签名 |
| `ParseInbound` | 把厂商事件归一化成平台事件 |

`registry.go` 是注册表，`mock.go:118` 的 `NewDefaultRegistry` 在 `server.go:312` 处装配。厂商 SDK 分四个包：飞书是 `internal/feishu/client.go` 与 `feishu/webhook.go`，企业微信是 `internal/wecom/client.go`，钉钉是 `internal/dingtalk/client.go`，微信是 `internal/weixin/client.go`。

Adapter 面存在的意义是：上层只认「渠道」，不认「飞书」。新增一家厂商要写的是一个新 Adapter，不是改一串 if-else。

### 2.2 部署与投递策略

部署（Deployment）是一个渠道在某个工作区里的一份接入实例，状态机有四种：

```text
draft ──verify 通过──► active ──探活失败──► offline
  │                                          ▲
  └──────────── disable ────► disabled ────┘
```

部署上挂三样东西：厂商凭据（Vault 里）、可见范围（工作区）、以及被哪些已发布投递策略引用。

投递策略（Delivery Policy）描述这条消息走哪个渠道、失败了退到哪里。它有版本：发布时写快照到 `DeliveryPolicyVersions`，因此运行中的投递行为始终对应一个明确的策略版本，而不是一份随时可能被改的草稿。

### 2.3 模板、黑名单、死信与审计

| 对象 | 作用 |
|---|---|
| 渠道模板（`channel_templates`） | 消息体模板，供渲染复用 |
| 渠道黑名单（`channel_blacklist`） | 拦截名单，命中的目标不投递 |
| 死信（`channel_dlq`） | 出站失败的消息暂存，等人工重放 |
| 渠道审计（`channel_audit`） | 投递与失败的全量流水 |

死信与审计是两个不同命运的集合：死信是待办，审计是事实。死信可以被重放消除，审计只增不改。

## 3. 接入、投递与入站

### 3.1 接入一个渠道

```mermaid
sequenceDiagram
    participant U as 前端 DeploymentsCreateModal
    participant H as channelControlCreateDeploy
    participant C as buildChannelCredential
    participant V as Vault
    participant S as Store

    U->>H: POST /api/channel-control/deployments
    H->>H: requireChannelWrite 校验 channel.write
    H->>C: 按 kind 分派厂商凭据解析
    C->>C: 掩码后返回引用
    H->>V: 写入 vault://channel-deployments/{id}/credential
    H->>S: 写 ChannelDeploys，status 为 draft
    H->>S: appendChannelAuditLocked
    H->>S: persistChannel
```

关键在 `buildChannelCredential`：它按渠道类型分派到不同的厂商凭据解析器，返回的是掩码后的引用而不是明文。凭据全程不进数据库。

### 3.2 校验、停用与删除

`PATCH /api/channel-control/deployments/{id}` 改配置，`POST .../verify` 做探活，`POST .../disable` 停用，`DELETE ...` 删除。

探活按 kind 调对应厂商的 `Probe`：飞书走 `feishu.Client.Probe`，企微走 `wecom.Client.Probe`，微信走 `weixin.Client.Probe`。探活失败走 `failChannelVerify`（`handlers_channels.go:911`），把部署置为 `offline`。

删除前必须先查 `publishedDeploymentRefsLocked`（`:146`）确认这个部署没有被已发布的投递策略引用。被引用时返回 `E_CHANNEL_IN_USE`，删不掉。

### 3.3 出站投递与死信

```text
POST /api/channels/outbound（server.go:1290 → s.channelOutbound）
  → 按降级链选主渠道
  → 投递
      ├─ 成功 → 写 ChannelAudit
      └─ 失败 → 写 ChannelDLQ（status = dead_letter）→ 写 ChannelAudit
```

成功与失败都写审计，这是渠道审计的第一原则：审计要能回答有没有发出去，而不只是发成功了几条。开头那批静默丢失的审批通知，如果走了这条链，至少会在死信里留下记录。

死信可以人工重放：`POST /api/channel-control/dead-letters/{id}/replay`。

### 3.4 入站 webhook

入站是厂商回调进来的方向，路由是公开端点：

```text
POST /api/channel/feishu/events/{deploymentId}
POST /api/channel/wecom/events/{deploymentId}
POST /api/channel/dingtalk/events/{deploymentId}
```

处理链路：按 `deploymentId` 查 `Store.ChannelDeploys`，`Vault.Resolve` 取凭据，`feishu.VerifySignature`（配了 EncryptKey 时），`feishu.ParseAndNormalize` 归一化，写入 `Store.ChannelInbound`。

归一化事件落在 kernel 表 `cap.channel_inbound`，不走 `platform.kv_documents`，它属于高频写入的会话域数据。

### 3.5 投递策略的校验与发布

```text
POST /api/channel-control/policies/{id}/validate    校验
POST /api/channel-control/policies/{id}/publish     发布
POST /api/channel-control/policies/{id}/simulate    模拟
```

`validateDeliveryPolicyLocked` 检查三件事：降级链里有没有重复渠道、主渠道当前是否可用、restricted 数据是否被投递给 webhook。第三条是数据分级与出口的交叉检查。

`publish` 要求策略状态为 `ready`，否则返回 `E_DELIVERY_POLICY_NOT_READY`。`simulate` 返回 `passed` 或 `blocked`，它不真正投递，只回答这条消息按当前策略会走通吗。

## 4. 界面与操作路径

### 4.1 六个 Tab

`ChannelsPage.tsx` 是壳，六个 Tab 分别是：

| Tab | 看什么 |
|---|---|
| 部署（Deployments） | 已接入的渠道实例、状态、凭据掩码 |
| 模板（Templates） | 消息体模板的增删查 |
| 路由（Routing） | 投递策略、降级链、版本与模拟 |
| 健康（Health） | 探活结果与渠道可用性 |
| 失败（Failures） | 死信队列与重放 |
| 审计（Audit） | 投递与失败流水 |

抽屉 `ChannelsTab.DeploymentsDrawer` 承载部署详情，`ChannelsTab.DeploymentsCreateModal` 是接入入口。

### 4.2 从接入到可用

操作路径是固定的四步，每一步的产物决定下一步能否进行。

| 步骤 | 动作 | 产物 |
|---|---|---|
| 一 | 创建部署（`POST /api/channel-control/deployments`） | 状态 `draft`，凭据入 Vault |
| 二 | 探活校验（`POST .../verify`） | 通过则 `active`，失败则 `offline` 并可排查凭据 |
| 三 | 配策略（`POST .../policies/{id}/validate` 与 `/simulate`） | 确认降级链通、数据分级不违规 |
| 四 | 发布策略（`POST .../policies/{id}/publish`） | 写版本快照，进入运行态 |

## 5. 接口与落库

### 5.1 接口清单

| 组 | 接口 |
|---|---|
| 读模型 | `GET /api/channel-control/deployments`、`/policies`、`/overview`、`/dead-letters`、`/audit`、`/health`、`GET /api/channel-control/inbound`、`GET /api/channels`、`GET /api/channels/deployments`、`GET /api/channels/dlq` |
| 部署写 | `POST /api/channel-control/deployments`、`PATCH /api/channel-control/deployments/{id}`、`POST .../verify`、`POST .../disable`、`DELETE /api/channel-control/deployments/{id}` |
| 策略 | `GET /api/channel-control/policies/{id}/versions`、`POST .../validate`、`/publish`、`/simulate` |
| 投递与死信 | `POST /api/channels/outbound`、`POST /api/channel-control/deliveries`、`POST /api/channel-control/dead-letters/{id}/replay`、`POST /api/channels/dlq/{id}/replay` |
| 模板与黑名单 | `GET/POST /api/channel-templates`、`GET/POST /api/channel-blacklist` |
| 入站 webhook | `POST /api/channel/feishu/events/{deploymentId}`、`/wecom/events/{deploymentId}`、`/dingtalk/events/{deploymentId}` |

读模型统一走 `requireChannelRead`（`auth.Has(id, "channel.read")`），写操作走 `requireChannelWrite`（`channel.write`）。

### 5.2 落库集合

| store 集合 | collection | PG 表 |
|---|---|---|
| `ChannelDeploys` | `channel_deploys` | `platform.kv_documents` |
| `DeliveryPolicies` | `delivery_policies` | `platform.kv_documents` |
| `DeliveryPolicyVersions` | `delivery_policy_versions` | `platform.kv_documents` |
| `ChannelTemplates` | `channel_templates` | `platform.kv_documents` |
| `ChannelBlacklist` | `channel_blacklist` | `platform.kv_documents` |
| `ChannelAudit` | `channel_audit` | `platform.kv_documents`，整表替换 |
| `ChannelDLQ` | `channel_dlq` | `platform.kv_documents`，整表替换 |
| `ChannelInbound` | `channel_inbound` | `cap.channel_inbound`，kernel 表 |

凭据不进 PG，统一存 Vault，路径形如 `vault://channel-deployments/{id}/credential`。

## 6. 关键机制

### 6.1 降级链

投递策略的降级链是一条有序的渠道序列，运行时按顺序取第一个可用渠道。这条链在发布前就会被校验。

| 校验项 | 不通过的错误码 |
|---|---|
| 降级链里有重复渠道 | `E_DELIVERY_FALLBACK_INVALID` |
| 主渠道当前不可用 | `E_DELIVERY_PRIMARY_UNAVAILABLE` |
| restricted 数据被投递给 webhook | `E_DELIVERY_CLASSIFICATION_BLOCKED` |
| 策略本身不存在 | `E_DELIVERY_POLICY_NOT_FOUND` |
| 状态不是 `ready` 就发布 | `E_DELIVERY_POLICY_NOT_READY` |

第三条最值得注意。数据分级是平台的内部标签，而 webhook 是一条对外的链路；restricted 级数据走 webhook，等于把内部密级直接暴露给外部系统。这条规则把数据敏感度与出口类型两个维度交叉起来检查，而不是各自独立判断。

### 6.2 三类凭据三种存法

平台里凭据不是一种东西，存法也不同。

| 场景 | 存储方式 |
|---|---|
| 渠道凭据 | Vault，`vault://channel-deployments/{id}/credential`，不进 PG |
| 技能注册表凭据 | `credentialRef: "vault://registries/import-reader"`，引用式，不落密文 |
| 供应商凭据（模型） | `Store.ModelSecrets` 加 Vault 优先，AES-256-GCM 加密，密钥来自 `QZDA_CREDENTIAL_KEY` |

渠道凭据这一层做的是掩码加引用：界面上永远只看到掩码值，平台里存的也只是 Vault 路径。

### 6.3 入站是公开端点

入站 webhook 是免鉴权路径之一（`bypassPaths()`），没有 Identity 也放行，因为它是厂商服务器回调来的，没有用户令牌。

免鉴权不等于不校验。链路上的信任来自三处：路由里带 `deploymentId`，凭它定位部署与凭据，不知道 id 的调用拿不到任何配置；签名校验（`VerifySignature`）在有 EncryptKey 时必须通过；归一化（`ParseAndNormalize`）把厂商私有结构转成平台事件，下游只认平台事件。

三个环节缺一不可：路由参数是定位，签名是真实性，归一化是可处理性。开头那批来源不明的建单，缺的正是第二环。

### 6.4 企业选渠道的三个判断

四个渠道在这里被抹平成同一套适配面，换厂商不用改上层逻辑。企业选哪家，看起来是生态问题，其实是三个判断。

| 判断 | 问题 | 影响 |
| --- | --- | --- |
| 入口 | 员工实际在哪个 IM 里提需求 | 伙伴摆在没人打开的 IM 里，等于没有入口 |
| 出口 | 结果发回去之后，流程在哪个系统里继续 | 出口和后续系统不一致，等于多一次人工转录 |
| 身份 | IM 的用户怎么映射到平台身份 | 映射不上，人还是要自己登录一遍 |

第三个判断最容易被跳过。IM 里的用户与平台里的用户是两套身份，它们要通过渠道部署的配置关联起来。关联之后，「谁能用这个岗位」「谁批这个动作」才有确定的答案；关联不上，权限就只能退回到「所有能进这个群的人都能用」。

个人微信这一类渠道要单独评估。它没有官方开放接口，接入通常靠非官方手段，可用性与合规性都由企业自己承担。它适合放在对外场景，不适合承接带写操作的内部岗位。

### 6.5 入站端点的安全责任

入站 webhook 是平台少数几个对外暴露的公开端点。企业把它放到自己的网络边界上时，有三件事必须落实。

| 要落实的 | 为什么 |
| --- | --- |
| 只暴露部署 id 路由，不暴露其它路径 | 不知道 id 的调用拿不到任何配置 |
| 签名校验必须开着 | 免鉴权路径的唯一真实性来源 |
| 出站内容受出口策略约束 | restricted 数据命中 webhook 出口会被拦下 |

第二条不能因为「先跑通再补」而延后。入站端点一旦上线，它就是公网上一个能写入平台事件流的入口。签名没配的端点等于给平台开了一个匿名写入口，而这层防护是平台给的，不要为了省事关掉。

第三条容易被忽略：出站方向的 restricted 判定同样作用在渠道上。企业定义的数据分级里，如果某个字段算受限，那么通过 IM 渠道把它发出去会被直接拦下，包括发给机器人自己所在的群。渠道是数据出口，不是纯通知管道。

## 7. 护栏与异常

### 7.1 错误码

| 错误码 | 触发条件 |
|---|---|
| `apperr.ChannelWriteForbidden` | 没有 `channel.write` 权限 |
| `E_CHANNEL_DEPLOYMENT_INVALID` | 部署参数不合法 |
| `E_CHANNEL_CREDENTIAL` | 厂商凭据解析失败 |
| `E_CHANNEL_VERIFY_FAILED` | 探活失败 |
| `E_CHANNEL_DEPLOYMENT_NOT_FOUND` | 部署不存在 |
| `E_CHANNEL_IN_USE` | 部署被已发布策略引用，删不掉 |
| `E_DELIVERY_CLASSIFICATION_BLOCKED` | restricted 数据命中 webhook 出口 |
| `E_DELIVERY_PRIMARY_UNAVAILABLE`、`E_DELIVERY_FALLBACK_INVALID` | 降级链不合法 |

### 7.2 整表替换的两个集合

`channel_dlq` 与 `channel_audit` 在 `store/persist.go:16` 里被列为 `replaceOnPersist` 集合，持久化时整表替换而不是增量 upsert。

理由写在实现里：这两个集合体积小、删除频繁，增量 upsert 的收益抵不上复杂度。代价是写入时要把整表读出来再写回去。

其余集合是默认的增量 upsert。这里有一个必须记住的纪律：增量 upsert 的集合，只改内存切片再 Persist 不会删掉 PG 里的旧行，硬删必须走 `PersistDelete` 或 `PersistDeleteSync`。渠道侧的 `channel_inbound` 是 kernel 表，删除走 `KernelStore.DeleteMany`。

## 8. 指标

### 8.1 部署状态与渠道可用性

| 口径 | 取值 | 用在哪 |
|---|---|---|
| 部署状态 | 4 种：`draft`、`active`、`offline`、`disabled` | 健康页与策略校验 |
| 凭据健康 | 掩码值加最近探活结果 | 排查凭据过期 |
| 死信条目数 | `channel_dlq` 中 `status = dead_letter` 的条数 | 待办积压 |
| 渠道审计条目数 | `channel_audit` 全量流水 | 事后追溯 |

### 8.2 策略版本与队列

| 口径 | 说明 |
|---|---|
| 策略版本 | 每次发布写一条 `delivery_policy_versions` 快照 |
| 策略就绪态 | 发布前置条件是状态为 `ready` |
| 降级链长度 | 由策略配置决定，校验拒绝重复渠道 |
| 重放入口 | 每条死信一次 `POST /api/channel-control/dead-letters/{id}/replay` |

死信条数是渠道模块最直接的服务水平信号：死信持续增长说明主渠道在持续失败，而降级链没有兜住。反过来，死信为零也可能是没人看，需要和审计流水一起判断。

## 9. 与其它模块的关系

### 9.1 入站到协作

```mermaid
flowchart LR
    V[厂商 IM 服务器] -->|公开 webhook| W["消息渠道 M11\nVerify 与归一化"]
    W --> E[cap.channel_inbound]
    E --> C["专家协作 M02\n入站会话"]
    C --> T["任务中心 M03\n事件建单"]
    W -->|出站投递| V2[厂商 IM 服务器]
    D[死信 channel_dlq] -->|人工重放| W

    style W fill:#f7efe6
```

入站事件的完整旅程是：厂商回调、签名校验、归一化、落 kernel 表、建会话、建任务。渠道只负责前三步，后两步是协作与任务中心的事。

### 9.2 渠道与其他模块

| 模块 | 关系 |
|---|---|
| 数字伙伴 M05 | 伙伴装配时可绑定渠道 |
| 任务中心 M03 | 事件建单；渠道出站常用于任务结果通知 |
| 专家协作 M02 | 入站会话的来源 |
| 平台设置 M12 | 通知与告警渠道在设置里统一管理订阅 |
| 审计中心 M15 | 渠道审计作为独立旁路集合被聚合 |

渠道审计不写 `audit.events`，它写自己的 `channel_audit` 集合。审计中心在聚合时会把这条旁路读进来。这一点与记忆审计的处理方式一致：高频、独立的域自己留流水，再由审计中心统一聚合。

## 10. 落地反思

### 10.1 这套设计成立的前提

消息渠道在三种条件下成立：每个部署都配了签名密钥，投递策略有真实的降级链，死信有人定期处理。

第一条件是硬门槛，靠流程与验收保证；第二条件取决于企业接了几家渠道，只接一家时降级链是空的，主渠道失败就没有退路；第三条件最容易被忽略，死信是待办，不看就不会消失，而它的增长往往先于业务方的投诉。

### 10.2 有意不做的事

| 不做什么 | 由谁接 | 代价 |
| --- | --- | --- |
| 不做消息理解 | M02 专家协作 | 入站只做归一化，渠道不知道内容是否合规，拦截只能在下游做 |
| 不做审计文件 | M15 审计中心 | 渠道只留流水，跨域证据要另去审计中心拼 |
| 不托管凭据明文 | Vault | Vault 不可用时渠道整体不可用，平台内没有备用存法 |
| 不做自动重试 | 人工重放 | 死信不会自己重发，积压只能靠人盯 |

### 10.3 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 入站信任取决于配置 | 未配 EncryptKey 跳过签名；未配 VerificationToken 不校验 token | 配置不全的部署，公开端点只靠 `deploymentId` 定位 |
| 两个集合整表替换 | `channel_dlq`、`channel_audit` 持久化时全量读写出 | 条目变多后每次持久化的开销随之上升 |
| 删除受已发布策略牵制 | 命中 `publishedDeploymentRefsLocked` 即 `E_CHANNEL_IN_USE` | 下线渠道要先改策略再删部署，顺序反了就卡住 |
| 探活只证明凭据有效 | `Probe` 是一次厂商侧调用 | 目标群不可写、机器人被移出这类权限问题，要到真正发送时才暴露 |
| 入站落在 kernel 表 | `cap.channel_inbound` 与其余集合不同库 | 删除与备份口径另算一套（`KernelStore.DeleteMany`） |

渠道把不可信当成默认前提：端点公开、凭据外置、失败进死信、成功也留审计。这套前提让配置项比别处多，换来的是每一件发出去和收进来的事都能对上一条记录。它保证的是「发过什么、成没成功」有据可查，不是「一定送达」。

### 10.4 一次真实回看

回到开头那批来源不明的建单。它本可以在三个位置被挡住：部署校验时要求签名密钥必填；入站链路里签名不通过直接拒绝；异常来源的建单在任务中心被标记为可疑。

三处都没有拦住，因为部署时把签名当成了可选项。消息渠道的边界也在这里：**它能把公开端点收紧到只剩一个带签名的入口，但前提是部署的人真的把签名配上了。**

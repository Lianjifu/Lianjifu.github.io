# 模块 11 · 运营支持

> 运营支持域 `/support` 里有三张表：公告负责把话说出去，工单负责把事办完，站内通知负责把各域发生的事收进成员收件箱；站内记录必生成，邮件与 Webhook 等外部渠道只是附加投递，整批投递受五秒总预算约束。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域在链路上管哪一段 | 域的边界、从哪些域取数往哪些域写、一次发布的完整动作 | 3 节 |
| 2 | 数据模型：三张表，各自记什么 | 公告、工单、站内通知的字段、索引与关系 | 3 节 |
| 3 | 字段与取值：枚举、默认值与自由值 | 后端只认哪几个取值、哪些字段是自由字符串、默认值定的是流程起点 | 3 节 |
| 4 | 写入侧规则：唯一性、校验与状态流转 | 唯一性强度、公告发布、工单三条路径、通知写入与投递状态 | 4 节 |
| 5 | 对外接口：端点与变更管控落点 | 十七个端点、列表与搜索约定、变更管控在本域的落点 | 3 节 |
| 6 | 权限：权限点码与角色覆盖 | 五个权限点、五个内置角色各拿到多少、超管旁路 | 2 节 |
| 7 | 控制台：这个域长什么样 | 三个页面、表单里的特殊字段与四个行内动作 | 2 节 |
| 8 | 跨域耦合：外键、配置快照与版本号 | 四条外键与四条软引用、本域不在配置快照里 | 2 节 |
| 9 | 边界：刻意不管什么、已知限制与反直觉之处 | 移出清单、已知限制、代码里几处不显然的事实 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  C0["0 目录"] --> C1["1 链路上管哪一段"]
  C1 --> C2["2 三张表记什么"]
  C2 --> C3["3 字段取值与默认值"]
  C3 --> C4["4 写入侧规则"]
  C4 --> C5["5 端点与变更管控"]
  C5 --> C6["6 权限点与角色"]
  C6 --> C7["7 控制台页面"]
  C7 --> C8["8 跨域耦合"]
  C8 --> C9["9 边界与限制"]
```

## 1. 这个域在链路上管哪一段

### 1.1 域的边界：两本面向人的台账，加一个面向事件的收件箱

运营支持域只占三张表：`announcements`、`tickets`、`notifications`。这三张表承担两类职责。

| 表 | 记的是什么 | 谁在用 | 一条记录的生命周期 |
| --- | --- | --- | --- |
| `announcements` | 平台或组织对外发布的一条公告 | 客服与运营人员 | 起草为草稿，点一次发布变成已发布 |
| `tickets` | 用户提的一个问题，处理过程与结论留在单上 | 客服受理、指派、解决 | 建单为未处理，指派后处理中，解决后已解决 |
| `notifications` | 别的域产生的一件事在成员侧的通知行 | 所有成员读 | 别的域写入，本域不改不删 |

前两张表是服务台账：一条公告要经过起草与发布，一张工单要经过指派与解决，两张表都留下「谁在什么时候把它办掉了」的痕迹。第三张表是事件落地口——它不发起任何业务，别的域发生了一件事，就把这件事写成一行塞进来。

这个分工直接决定了权限点的形状：公告读写一组、工单读写一组、通知只读一组，一共五个码（6.1）。通知没有写权限点，写入权在各个产生事件的域手里；控制台上没有「新建通知」，也没有「删除通知」。

本域不碰流量、计费与模型配置。答不了的问题有三个：这次调用花了多少钱（[模块 05 · 观测与成本](/2026/12/26/hub-16-observability/)）、告警为什么没响（[模块 06 · 概览与告警](/2026/12/27/hub-17-overview-and-alerts/)）、这条公告该发给谁（本域只能推给全组织，见 4.2）。

### 1.2 它从哪些域取数，往哪些域写

本域读的是别的域的表，用的是外键与软引用两种方式；写出去的东西只有一处是本域自己的动作。

| 方向 | 对手方 | 落到哪 | 拿走什么 |
| --- | --- | --- | --- |
| 入向取数 | 组织与账户域 | `members` 表 | 成员 ID、显示名、是否活跃 |
| 入向取数 | 平台设置域 | `notify_channels` 表 | 该组织的活跃渠道及其 `config` |
| 入向事件 | 概览与告警域 | 告警命中后调 `notify` | 告警的严重级别与指标值 |
| 入向事件 | 组织与账户域 | 订阅到期或临近到期 | 订阅 ID 与到期天数 |
| 入向事件 | 安全合规域 | 审核结果命中拦截或高风险 | 审核记录 ID |
| 出向写 | 本域 | `notifications` 表 | 每个收件人一行 |
| 出向写 | 本域 | 外部渠道 | 按事件投递一封邮件或一次 Webhook |
| 出向留痕 | 变更与审计域 | `audit_logs` 表 | 写操作成功后由中间件落一行 |

告警、订阅、审核这三个来源的判定规则分别在 [模块 06 · 概览与告警](/2026/12/27/hub-17-overview-and-alerts/)、[模块 09 · 组织与账户](/2026/12/27/hub-20-organization-and-account/) 与 [模块 07 · 安全合规](/2026/12/27/hub-18-security/) 里，本篇只写它们落到收件箱这一段的事。审计那一条不由本域代码执行，中间件在写请求返回 2xx 之后才落行，机制在 [模块 08 · 变更与审计](/2026/12/27/hub-19-audit/)。

本域**不**往数据面写任何东西。三张表都不在配置快照里（8.2）。

### 1.3 一次典型操作：客服点下「发布」之后发生了什么

发布公告是本域最长的一条链：它跨两个事务、两次落库，还带着一批外部投递。

```mermaid
sequenceDiagram
  participant CS as 客服
  participant API as /support/announcements/{id}/publish
  participant DB as announcements
  participant NS as NotificationService
  participant NB as notifications
  participant CH as notify_channels
  participant EXT as 邮件 / Webhook
  CS->>API: POST 发布
  API->>DB: 事务一 status=published publish_at 补齐 author_id 补齐
  API->>DB: 提交
  API->>NS: notify(category=announcement)
  loop 每个收件人
    NS->>NB: 单开一个事务写一行
  end
  NS->>CH: 取该组织的活跃渠道
  alt 没有渠道
    NS->>NB: delivery_status 保持 pending
  else 有渠道
    NS->>EXT: 按剩余预算逐个渠道投递
    NS->>NB: 回写 delivered_channels 与 delivery_status
  end
```

这条链上有两处会让人误判的地方。公告状态与通知行**不在同一个事务里**：前三个字段提交之后才发通知，所以通知发失败时公告已经是已发布状态，收件箱里却没有对应记录（4.2）。收件人也不是公告自己定的：发布不带 `member_ids`，通知服务按缺省规则取该组织的全部活跃成员（4.4）。工单的三步更短，也更不一致：通用更新接口能绕过指派与解决直接改状态（4.3）。

## 2. 数据模型：三张表，各自记什么

### 2.1 announcements：一条对外公告

`announcements` 有十个自有字段，外加继承来的 `id`、`organization_id`、`created_at`、`updated_at` 与软删标记 `is_deleted`。

| 字段 | 类型 | 默认 | 谁写 | 说明 |
| --- | --- | --- | --- | --- |
| `title` | String(255)，非空 | — | 创建者 | 公告标题，列表关键字搜索的就是它 |
| `content` | Text，非空 | — | 创建者 | 公告正文 |
| `publish_type` | String(16) | `notice` | 创建者 | 发布形式的标签 |
| `target_scope` | JSON，可空 | — | 创建者 | 目标范围，只进通知的 `payload` |
| `publish_at` | DateTime，可空 | — | 创建者或发布时补 | 生效时间 |
| `expire_at` | DateTime，可空 | — | 创建者 | 失效时间，没有代码读它 |
| `status` | String(16) | `draft` | 创建者或发布 | 草稿与已发布两态 |
| `author_id` | String(36)，外键 → `members` | — | 创建者或发布时补 | 作者 |
| `view_count` | Integer | `0` | 无人写 | 阅读量 |

`organization_id` 继承自租户基类，可空并带索引。仓储层在创建时总是把它填成操作者所在组织，公告因此天然是组织级的；平台级公告只能靠把这一列留空来造，接口造不出来。这张表上没有任何唯一约束，两条同名公告可以并存。

### 2.2 tickets：一张工单

`tickets` 有十二个自有字段，是三张表里字段最多的一张。状态与优先级走 `app/common/enums.py` 里的两个枚举。

| 字段 | 类型 | 默认 | 取值 |
| --- | --- | --- | --- |
| `ticket_no` | String(32)，**唯一约束** | 服务层生成 | `TK` + 八位日期 + 六位十六进制 |
| `title` | String(255)，非空 | — | 自由文本 |
| `description` | Text，可空 | — | 自由文本 |
| `category` | String(64)，可空 | — | 自由文本，控制台举例「账单 / 可用性 / 账号」 |
| `priority` | String(16) | `medium` | `low` / `medium` / `high` / `urgent` |
| `status` | String(16) | `open` | `open` / `pending` / `processing` / `resolved` / `closed` |
| `requester_id` | String(36)，外键 → `members` | — | 提交人 |
| `assignee_id` | String(36)，外键 → `members` | — | 处理人 |
| `channel` | String(16) | `web` | 控制台给 `web` / `email` / `phone` / `api` |
| `resolution` | Text，可空 | — | 处理结论 |
| `resolved_at` | DateTime，可空 | — | 解决时刻 |

状态枚举有五个取值，服务层自己会写的只有三个：建单时是 `open`，指派时可能改成 `processing`，解决时改成 `resolved`。`pending` 与 `closed` 只能从通用更新接口进去（4.3）。

`ticket_no` 上的唯一约束是数据库级的。服务层生成工单号时不预查重，撞号会撞在数据库上（4.1）。

`requester_id` 与 `assignee_id` 都是外键，但代码不校验它们指向的成员是否存在、是否同组织。给一张工单填一个不存在的成员 ID，接口照收。

### 2.3 notifications：成员收件箱里的一行

`notifications` 有十五个自有字段。

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `member_id` | String(36)，外键 → `members`，可空 | — | 收件人；模型注释说为空表示面向全员 |
| `category` | String(32)，非空 | — | 事件类别 |
| `level` | String(16) | `info` | 级别，实际取值 `info` / `warning` / `critical` |
| `title` | String(255)，非空 | — | 通知标题 |
| `content` | Text，可空 | — | 通知正文 |
| `source_type` | String(64)，可空 | — | 来源类型，四个实际写入值 `alert` / `announcement` / `subscription` / `content_review` |
| `source_id` | String(36)，可空 | — | 来源对象 ID，没有外键约束 |
| `payload` | JSON，可空 | — | 结构化附加数据 |
| `is_read` | Boolean | `False` | 已读标记 |
| `read_at` | DateTime，可空 | — | 首次标记已读的时刻 |
| `delivery_status` | String(16) | `pending` | 外部投递结果 |
| `delivered_channels` | JSON，可空 | — | 投递成功的渠道名列表 |
| `delivery_error` | Text，可空 | — | 失败原因，多个渠道的错误用分号连起来 |

表上有两个索引。

| 索引 | 列 | 服务哪条查询 |
| --- | --- | --- |
| `ix_notifications_org_member` | `organization_id`、`member_id` | 收件箱列表按组织与收件人过滤 |
| `ix_notifications_unread` | `organization_id`、`is_read` | 未读数统计 |

两个索引都以 `organization_id` 打头，与收件箱查询的过滤条件一致：先按组织圈定，再在组织内按收件人与已读状态筛。收件箱查询是本域唯一一处手写 SQL 的地方，它不走通用仓储（5.2）。

`source_type` 与 `category` 不是一一对应：内容审核待办的 `category` 是 `security`，`source_type` 却是 `content_review`。按 `source_type` 回查来源对象才准。

## 3. 字段与取值：枚举、默认值与自由值

### 3.1 后端只认两列枚举

| 字段 | 代码默认值 | 后端是否有枚举约束 | 后端实际写入的取值 |
| --- | --- | --- | --- |
| `tickets.status` | `open` | 有，`TicketStatus`，但只在校验更新入参时 | `open`、`processing`、`resolved` |
| `tickets.priority` | `medium` | 有，`TicketPriority` | 五个可选值都由用户给 |
| `announcements.status` | `draft` | 无 | `draft`、`published` |
| `notifications.category` | 无 | 无 | `alert`、`announcement`、`subscription`、`security` |
| `notifications.level` | `info` | 无 | `info`、`warning`、`critical` |
| `notifications.delivery_status` | `pending` | 无 | `pending`、`sent`、`partial`、`failed` |

工单的 `status` 是本域唯一一列「枚举写在入参上、模型上却是裸字符串」的字段：模型声明的是 `String(16)`，枚举约束来自 `TicketUpdate` 的入参类型。创建接口根本没有 `status` 这个字段，新建工单只能是 `open`；能改状态的地方只有更新接口，而它会被枚举挡一道。

前端的字典比后端宽。公告状态字典给了 `draft` / `published` / `scheduled` / `withdrawn` 四个取值，后端只写前两个，写进去的 `scheduled` 与 `withdrawn` 没有对应的发布或撤回动作。通知分类字典给了六个取值，后端只有四个写入路径，`billing` 与 `system` 两类没有写入者（9.3）。

### 3.2 自由字符串：谁解释它

| 字段 | 默认值 | 取值表在哪 | 谁来解释 |
| --- | --- | --- | --- |
| `announcements.publish_type` | `notice` | 控制台三个选项：站内公告 / 邮件 / 短信 | 只有标签语义，投递渠道不看它 |
| `tickets.channel` | `web` | 控制台四个选项：网页 / 邮件 / 电话 / 工单 API | 只记来源，不驱动任何流程 |
| `tickets.category` | 无 | 控制台提示语举例三个词 | 纯人工识别 |
| `notifications.source_type` | 无 | 四个写入方各自固定 | 回查来源对象时用 |

这四个字段的共同点是**解释权不在本域**。选「邮件」形式的公告，不会因此多走一条邮件通道；投递走哪条路由，取决于该组织配了哪些活跃渠道，与 `publish_type` 无关（9.3）。

`publish_type` 的三个选项里「短信」没有实现。投递端只认邮件与四种类 Webhook 渠道，其余类型在投递时抛错；控制台照样给这个选项，选了也不报错（3.3、9.2）。

`tickets.channel` 只能建单时给：更新入参里没有它，创建之后改不了来源渠道。

### 3.3 默认值定的是流程起点

| 表 | 字段 | 默认值 | 这个默认值管住了什么 |
| --- | --- | --- | --- |
| `announcements` | `status` | `draft` | 新公告天然是草稿，进入列表但不进任何人的收件箱 |
| `announcements` | `publish_type` | `notice` | 不选就是站内公告 |
| `announcements` | `view_count` | `0` | 没有任何写入路径改它 |
| `tickets` | `status` | `open` | 指派动作「只把 `open` 改成 `processing`」才有触发点 |
| `tickets` | `priority` | `medium` | 新单排在高低优先级中间 |
| `tickets` | `channel` | `web` | 建单就是网页来源 |
| `notifications` | `level` | `info` | 生产方不指定时是提示级 |
| `notifications` | `is_read` | `False` | 写进来就是未读 |
| `notifications` | `delivery_status` | `pending` | 外部投递还没发生时先落这个值 |

`delivery_status` 的默认值最容易被读错。`pending` 在这一列表示「外部渠道还没有投出去」，而在这个域里它同时承担了另一个含义——该组织没有配置活跃渠道时，投递流程会提前返回，让所有通知停在 `pending`（4.4）。看这一列分不出「还没投」与「没渠道可投」。

`announcements.status` 的默认值把「建了就发」这个念头挡在外面：状态唯一能变的入口是发布接口（4.2）。`tickets.status` 的默认值则相反，它是让指派动作有意义的支点——工单不是 `open` 时，指派不会顺手推进状态。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 唯一性只有工单号一处

| 资源 | 唯一性落在哪 | 撞上时的结果 | 并发下的表现 |
| --- | --- | --- | --- |
| `tickets.ticket_no` | 数据库唯一约束 | 500，错误来自数据库 | 数据库挡住重复插入 |
| `announcements` | 无 | 建出第二条同名公告 | 两条并存 |
| `tickets` 的其它字段 | 无 | 建出第二张同标题工单 | 两条并存 |
| `notifications` | 无 | 同一条公告发两遍就多两行 | 收件箱出现重复条目 |

工单号由服务层在写入前拼好：

```python
data["ticket_no"] = f"TK{datetime.now(UTC):%Y%m%d}{uuid4().hex[:6].upper()}"
```

三段共十六个字符：前缀、UTC 日期八位、UUID 前六位十六进制大写。同一秒内建两张单，日期段相同，靠后面六位区分。服务层不预查重，唯一性完全交给数据库，所以撞号的表现是整个创建请求打成 500，而不是一条「工单号已存在」的业务错误。

其余两张表连一个唯一约束都没有。重复发布的防护也不在数据层，而在控制台把「发布」按钮在已发布状态下藏起来；接口本身不读当前状态（4.2）。

### 4.2 公告：发布是唯一的状态入口

创建请求体 `AnnouncementCreate` 里没有 `status`，更新请求体 `AnnouncementUpdate` 里也没有。状态只有发布接口能改。创建时 `publish_at` 由创建者自己填，`author_id` 由仓储层按操作者所在组织自动写入。

`publish` 做四件事。

| 顺序 | 动作 | 事务位置 |
| --- | --- | --- |
| 1 | `status = "published"` | 事务一 |
| 2 | `publish_at = publish_at or now` | 事务一 |
| 3 | `author_id` 缺省时补当前操作者 | 事务一 |
| 4 | 调通知服务发站内通知 | 事务一提交之后 |

第 3 步是「原来没有才补」，不覆盖创建时填的作者。

前三个动作在第一个事务里提交，第四个动作在其后发生。两种失败模式因此长得不一样：前三个动作失败时公告停在草稿；第四个动作失败时公告已经是已发布状态，收件箱里没有对应通知，也没有任何接口能重发这一次通知。

发布接口不检查当前状态。对同一条公告点两次「发布」，会发出两轮站内通知，收件箱里出现两条内容相同的记录。控制台的「发布」行内动作在 `status === "published"` 时隐藏，接口层面没有这层保护。

平台级公告（`organization_id` 为空）发布时不产生任何通知：缺省收件人规则要按组织取活跃成员，组织为空时返回空列表，没有收件人也就没有通知行。

`target_scope` 是 JSON 列，控制台用文本框维护，提示语写着「留空表示面向全组织」，并举例 `{"department_ids":["部门ID"]}`。它在发布时被原样放进通知的 `payload`，不参与收件人选取。

### 4.3 工单：三条路径写同一张表

| 路径 | 入口 | 状态怎么走 | 写不写 `resolved_at` |
| --- | --- | --- | --- |
| 指派 | `POST /tickets/{id}/assign` | 当前状态恰为 `open` 时改成 `processing`，其余原样保留 | 不写 |
| 解决 | `POST /tickets/{id}/resolve` | 固定改成 `resolved` | 写 |
| 通用更新 | `PUT /tickets/{id}` | 入参写什么就是什么，受枚举约束 | 不写 |

```mermaid
flowchart TD
  A["建单 POST /tickets"] --> B["status = open"]
  B --> C{"指派 /assign"}
  C -->|"当前状态是 open"| D["status = processing"]
  C -->|"其它状态"| E["状态不变 只换处理人"]
  B --> F{"解决 /resolve"}
  F --> G["status = resolved 并写 resolved_at"]
  B --> H{"通用更新 PUT /tickets/{id}"}
  H --> I["status 可直接置为 pending 或 closed"]
  H --> J["resolution 仍可为空"]
```

指派请求体只有 `assignee_id` 一个字段，是普通字符串。代码不校验成员是否存在，也不校验处理人是否同组织。状态推进的条件是精确等值判断：一张 `pending` 的工单被指派出去，状态还是 `pending`；一张已 `resolved` 的工单再次指派，状态仍是 `resolved`，只是处理人被换掉了。

解决请求体是 `resolution`，至少一个字符。它写三样东西：结论、`status = "resolved"`、`resolved_at = now`。同样没有起始状态校验，对一张已解决的工单再调一次解决接口，`resolved_at` 会被刷新成新的时间，原始结论被覆盖。

第三条路径改出来的状态与前两条之间没有任何一致性约束。`resolved` 与 `closed` 可以互相替换，`resolution` 可以是空的，`resolved_at` 仍然是空的。这张表上没有状态机，只有三个各自写字段的动作。

### 4.4 通知：写入只有一条路，投递状态有四个取值

通知服务里的 `notify` 是本域唯一的通知写入口，分两段。

| 段 | 做什么 | 失败时 |
| --- | --- | --- |
| 建站内记录 | 为每个收件人写一行 `notifications` | 抛异常，整批中断 |
| 投外部渠道 | 把事件投给该组织的活跃渠道 | 记 `delivery_error`，不抛 |

第一段逐个收件人开事务：一个收件人一次 `async with transaction(...)`，写完提交，再写下一个。N 个收件人产生 N 次提交，不是一次。进程在中途退出时，前若干个收件人已经有通知，后面的没有。

第二段在全部站内记录写完之后才发生，失败时站内记录照样在库里，投递结果落在三个字段上。

| `delivery_status` | 什么情况 | `delivered_channels` | `delivery_error` |
| --- | --- | --- | --- |
| `pending` | 该组织没有活跃渠道 | 空 | 空 |
| `sent` | 全部渠道成功 | 全部渠道名 | 空 |
| `partial` | 有成功也有失败 | 成功的那些 | 失败的那些 |
| `failed` | 所有渠道失败 | 空 | 有内容 |

没有渠道时停在 `pending` 而不是 `failed`：这一列描述的是「外部投递到了什么程度」，而 `pending` 在本域被复用成「没渠道可投」。

收件人有三种来源：公告发布不传名单，走缺省规则取该组织的全部活跃成员；告警、订阅、审核待办按权限点选；显式名单这条路上目前没有调用方。

权限点这一路的查询只按权限点编码与成员状态过滤，不带组织条件。选出来的收件人可能来自别的租户，后果在 9.3。告警那一路还有一层兜底：权限点选出来的人为空时，改用该组织的全部活跃成员。

## 5. 对外接口：端点与变更管控落点

### 5.1 端点清单

运营支持域对外暴露十七个端点：公告六个、工单七个、通知四个，前缀统一是 `/api/v1/support`。架构底稿的端点数一栏记作 9，那是按表格行数算的，一组 CRUD 只算一条。

| 方法 | 路径 | 权限点 | 行为 |
| --- | --- | --- | --- |
| GET | `/announcements` | `support:announcement:read` | 分页列表，`keyword` 搜标题 |
| POST | `/announcements` | `support:announcement:write` | 创建，状态恒为草稿 |
| GET | `/announcements/{id}` | `support:announcement:read` | 详情 |
| PUT | `/announcements/{id}` | `support:announcement:write` | 更新，入参不含 `status` |
| DELETE | `/announcements/{id}` | `support:announcement:write` | 软删 |
| POST | `/announcements/{id}/publish` | `support:announcement:write` | 发布并发站内通知 |
| GET | `/tickets` | `support:ticket:read` | 分页列表，`keyword` 搜工单号与标题 |
| POST | `/tickets` | `support:ticket:write` | 创建，工单号自动生成 |
| GET | `/tickets/{id}` | `support:ticket:read` | 详情 |
| PUT | `/tickets/{id}` | `support:ticket:write` | 更新，可直接改 `status` |
| DELETE | `/tickets/{id}` | `support:ticket:write` | 软删 |
| POST | `/tickets/{id}/assign` | `support:ticket:write` | 指派并推进状态 |
| POST | `/tickets/{id}/resolve` | `support:ticket:write` | 写结论、改状态、写解决时刻 |
| GET | `/notifications` | `support:notification:read` | 我的收件箱 |
| GET | `/notifications/unread-count` | `support:notification:read` | 未读数 |
| POST | `/notifications/{id}/read` | `support:notification:read` | 标记单条已读 |
| POST | `/notifications/read-all` | `support:notification:read` | 全部标记已读 |

公告与工单各占五个通用端点加两个专属动作，通知占四个手写端点。通知没有创建、更新与删除端点，控制台上也没有「新建通知」这个按钮。

列表、详情、创建、更新、删除这五个通用端点由 `build_crud_router` 按一份描述符生成：路径前缀、读权限点、写权限点、输入输出 Schema 声明清楚。`publish`、`assign`、`resolve` 三个域特有动作手写在 `app/api/v1/support.py` 里。

### 5.2 列表、搜索与分页的约定

分页参数全站一致：`page` 默认 1，`page_size` 默认 20（取值 1 到 200），`keyword` 做模糊匹配，`sort` 格式是 `字段:asc|desc`，不写时按 `created_at` 倒序。排序字段必须在模型上真实存在，写错会得到一条「不支持的排序字段」校验错误，而不是静默忽略。

三张表的列表由两条路径给出，差别在搜索字段与排序上。

| 资源 | 走哪条路径 | `keyword` 匹配的字段 | 排序 |
| --- | --- | --- | --- |
| 公告 | 通用仓储 | `title` | `sort` 可用，默认创建时间倒序 |
| 工单 | 通用仓储 | `ticket_no` 与 `title`，是「或」的关系 | `sort` 可用，默认创建时间倒序 |
| 站内通知 | 通知服务自己的 `list_for_member` | 只有 `title` | 固定按 `created_at` 倒序，`sort` 不生效 |

收件箱的过滤条件有三条：`organization_id` 等于当前登录人所在组织、`is_deleted` 为假、`member_id` 等于本人或为空。第三条对应模型注释里的「面向组织全员的通知」，当前四个生产方选收件人时都会给出具体成员 ID，这一分支留着是为组织级广播预留的位置。

站内通知的服务类声明了 `search_fields = ("title", "category")`，但收件箱查询不走通用仓储，这行声明不生效：在收件箱里搜 `alert` 搜不到告警通知。

未读数走独立的计数查询，过滤条件与列表一致再加一条未读，所以未读数与列表第一页的条数不会对不上。

### 5.3 变更管控在本域没有落点

变更管控的关卡挂在通用 CRUD 生成器的更新与删除两个动作上，资源清单由配置项 `change_approval_resources` 决定，默认覆盖路由、额度、厂商凭证与开放平台密钥。

本域的两份 CRUD 描述符都没有设置 `change_type`，所以关卡在这两个资源上直接返回。公告与工单的修改、删除都不需要走变更申请。

| 动作 | 是否受变更管控 | 说明 |
| --- | --- | --- |
| 改公告、删公告 | 不受 | 描述符没有 `change_type` |
| 改工单、删工单 | 不受 | 同上 |
| 发布公告、指派工单、解决工单 | 不受 | 手写端点，不经过生成器的关卡 |
| 改通知 | 不存在这个动作 | 没有写端点 |

即使把 `announcement` 或 `ticket` 塞进配置清单，发布、指派、解决这三个动作仍会放行——关卡只在生成器里被调用，手写端点要自己调才会被拦。

留痕仍然有。写请求成功返回后，审计中间件按路径拼出资源类型与动作，落一行 `audit_logs`；路径第 3 段长度是 36 时才算作资源 ID，所以 `/support/announcements/{id}/publish` 也会记下公告 ID。这一行里没有请求体，公告内容与工单结论都不进审计。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的五个权限点

| 权限点码 | 覆盖的动作 | 备注 |
| --- | --- | --- |
| `support:announcement:read` | 公告列表与详情 | |
| `support:announcement:write` | 公告的创建、更新、删除、发布 | 发布与改用同一个码 |
| `support:ticket:read` | 工单列表与详情 | |
| `support:ticket:write` | 工单的创建、更新、删除、指派、解决 | 指派与解决用同一个码 |
| `support:notification:read` | 收件箱、未读数、标记已读、全部已读 | 通知没有写码 |

编码规则是 `support:<资源>:<动作>`，三段分别是域、资源与动作。工单与通知的读写码是分开的两个码，但两个域的写码都同时覆盖了删除。

通知这一行的读码干了两件性质不同的事：读收件箱，和改已读状态。标记已读会写 `is_read` 与 `read_at` 两列，用的仍是读码。控制台上的「标记已读」按钮因此不需要单独的写权限。

### 6.2 角色覆盖与超管旁路

| 角色 | 权限范围 | 本域的权限点 |
| --- | --- | --- |
| 平台超管 `platform_admin` | 全部权限点 | 5 条 |
| 组织管理员 `org_admin` | 除 `org:organization:write` 外的全部 | 5 条 |
| 运营 `operator` | `overview:` / `catalog:` / `routing:` / `traffic:` / `observability:` 五个前缀展开 | 0 条 |
| 审计员 `auditor` | `security:` / `audit:` / `observability:` 展开并剔除全部 `:write` | 0 条 |
| 普通成员 `member` | `overview:read`、`system:apikey:read`、`support:notification:read` | 1 条 |

本域五个码全部落在 `support:` 前缀下，覆盖这个前缀的两个角色（超管、组织管理员）拿到完整的五条，其余三个角色一个都拿不到。

两行放在一起有一个直接后果：`operator` 拥有 `overview:alert:ack`，告警通知会把它选进收件人；但它没有 `support:notification:read`，打开站内通知页面会被权限校验挡住。普通成员的情况相反——它能打开收件箱，却永远收不到告警通知，因为告警收件人按 `overview:alert:ack` 选，而它没有这个码。

超管成员（`members.is_super_admin`）绕过所有权限点校验，同时绕过租户过滤：通用仓储与通知服务在构造时都接受 `cross_tenant` 参数。超管读工单能看到别的组织的单，但本域的收件箱接口仍按当前登录人所在组织过滤 `organization_id`，跨组织的通知行照样看不到（9.3）。

## 7. 控制台：这个域长什么样

### 7.1 三个页面

菜单里运营支持是一个带三个子项的分组，图标是 `Service`。

| 路由 | 页面 | 权限点 | 渲染方式 | 页头描述 |
| --- | --- | --- | --- | --- |
| `/support/announcements` | 公告 | `support:announcement:read` | 通用 `CrudPage` 加一个弹窗 | 起草并发布组织级公告，发布后进入成员站内通知 |
| `/support/tickets` | 工单 | `support:ticket:read` | 通用 `CrudPage` 加两个弹窗 | 受理用户提交的问题，分派处理人并记录处理结果 |
| `/support/notifications` | 站内通知 | `support:notification:read` | 手写页面 | 告警、公告、订阅与账单事件的个人收件箱 |

公告页与工单页走资源描述符：列、表单字段、权限点、专属动作都写在 `frontend/src/resources/support.ts` 里，页面组件只负责把描述符交给 `CrudPage` 渲染，再挂上弹窗组件。

三张表的列分别是：

| 页面 | 列 |
| --- | --- |
| 公告 | 公告标题、发布形式、状态、目标范围、发布时间、失效时间、阅读量、创建时间 |
| 工单 | 工单号、工单标题、分类、优先级、状态、处理人 ID、提交人 ID、来源、创建时间 |
| 站内通知 | 分类、级别、通知标题、通知内容、阅读状态、收到时间 |

工单表里两列直接显示成员 ID，没有做名字解析，也没有换成成员显示名。分类那一列是自由文本。

通知页不显示 `source_type` 与 `source_id`，从通知行点不回对应的告警、公告或订阅；`payload` 也不展示，告警的指标值与阈值在收件箱里看不到。

### 7.2 表单里的特殊字段与行内动作

四个行内动作对应四个弹窗或确认框。

| 页面 | 动作 | 权限 | 什么时候隐藏 | 做什么 |
| --- | --- | --- | --- | --- |
| 公告 | 发布 | `support:announcement:write` | 状态已经是 `published` | POST 发布接口，带二次确认 |
| 公告 | 目标范围 | `support:announcement:write` | 不隐藏 | 弹窗里以 JSON 文本维护 `target_scope`，PUT 回更新接口 |
| 工单 | 分派 | `support:ticket:write` | 不隐藏 | 弹窗选处理人，POST 指派接口 |
| 工单 | 解决 | `support:ticket:write` | 状态是 `resolved` 或 `closed` | 弹窗填处理结果，POST 解决接口 |

发布按钮的二次确认文案写着「发布后公告会推送到目标成员的站内通知，且立即对外可见」。前半句里的「目标成员」与实际收件人规则对不上：发布推给的是该组织的全部活跃成员，`target_scope` 不参与选取。

工单表单里有三个字段是特殊处理的。

| 字段 | 处理方式 | 原因 |
| --- | --- | --- |
| `status` | `editOnly`，创建时不给选 | 状态本该由指派与解决推进，表单却能直接改（4.3） |
| `channel` | `createOnly`，默认值 `web` | 更新入参里没有这个字段 |
| `target_scope`（公告） | 表单里是 `createOnly`，编辑时走弹窗 | JSON 对象塞进文本框会显示成 `[object Object]` |

分派弹窗的控件会退化：当前用户有 `org:member:read` 时，候选来自 `GET /org/members?page=1&page_size=200`，最多取两百人，标签是「显示名（用户名）」；没有这个权限时弹窗不拉列表，退化成让客服手填成员 ID。

通知页的四个界面元素各自对应一个后端调用：页头的「未读 N 条」标签读 `/support/notifications/unread-count`，未读行加浅色底与加粗字，未读的行显示「标记已读」按钮，已读的行显示一条横线，页头的「全部标记已读」按钮在未读数为零时禁用，点了有二次确认。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 出向与入向的外键

三张表里一共有四条真正的数据库外键，全部指向 `members`。除此之外，本域没有一条外键指向别的域的表。

| 方向 | 表 | 字段 | 指向 | 约束强度 |
| --- | --- | --- | --- | --- |
| 出向 | `announcements` | `author_id` | `members.id` | 数据库外键 |
| 出向 | `tickets` | `requester_id` | `members.id` | 数据库外键 |
| 出向 | `tickets` | `assignee_id` | `members.id` | 数据库外键 |
| 出向 | `notifications` | `member_id` | `members.id` | 数据库外键 |

事件来源走的是软引用：`notifications.source_id` 是一列 `String(36)`，没有外键约束，存的是告警 ID、公告 ID、订阅 ID 或审核记录 ID。指向的对象被删掉之后，通知行仍然在库，`source_id` 指向一个不存在的 ID。

跨域的耦合集中在通知这一侧。

```mermaid
flowchart LR
  AL["概览与告警域\n告警求值"] -->|"notify category=alert"| NS["通知服务\nNotificationService"]
  ORG["组织与账户域\n订阅巡检"] -->|"notify category=subscription"| NS
  SEC["安全合规域\n内容审核待办"] -->|"notify category=security"| NS
  SUP["运营支持域\n公告发布"] -->|"notify category=announcement"| NS
  NS -->|"每个收件人一行"| NB["notifications 表"]
  NS -->|"按事件投递一次"| CH["notify_channels\n平台设置域"]
  NB -->|"软引用 source_id"| SRC["告警 / 公告 / 订阅 / 审核记录"]
```

两条通道上的收件人归属不同，这是本域最容易踩坑的地方。通知行写入时带的是**来源组织**的 `organization_id`，收件箱查询过滤的是**当前登录人所在组织**的 `organization_id`。两者对不上时，跨组织收件人打开收件箱看不到这条通知：四个生产方里只有公告发布这一路的收件人一定看得见，告警、订阅、审核待办这三路按权限点选人，选中的可能都是别的租户的成员。

外部渠道那条路按来源组织取渠道，收件人是配在渠道里的邮件组或群机器人。跨组织收件人既不在自己收件箱里，也不在任何渠道的名单上，除非他自己也在那个组织级邮件组里。

本域从平台设置域拿到的唯一一样东西是渠道表。渠道的配置、密钥与健康检查都在 [模块 10 · 平台设置](/2026/12/27/hub-21-platform-settings/) 里，本域只按 `organization_id` 与 `status = "active"` 挑出渠道来投递。

### 8.2 配置快照里的位置与版本号：本域不参与

配置快照由数据面向 `GET /internal/gateway-config` 拉取，里面固定装六张表：路由、虚拟模型、限流规则、额度、护栏规则与兜底策略。本域的三张表一张都不在其中，公告、工单、站内通知都不下发给数据面。

配置版本号的算法是取这六张表里 `updated_at` 的最大值转成时间戳整数。本域改任何一行都不会推高这个版本号，也就不会让数据面重新拉配置。发一条公告、改一张工单、标记一条通知已读，数据面一概不知道。

这符合本域的位置：它处理的是人之间的事，数据面处理的是调用之间的事。站内通知落在控制面自己的库里，外部渠道投递直接从控制面出网，中间不经过网关进程。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 公告的定时发布与到期下架 | 外部调度器与运营手工 | 维护窗口类公告要自己盯着发布时间 |
| 工单的 SLA 计时与优先级自动升级 | 外部工单系统与值班表 | 紧急单不会自己往前排 |
| 工单与告警、订阅的关联 | 人工在工单正文里写引用 | 一件事散在几处时没有统一编号可查 |
| 通知的按人订阅与免打扰规则 | 通知渠道的组织级配置 | 收件人只能按权限点粗粒度选，没有个人偏好 |
| 外部渠道的送达回执与已读率分析 | 渠道服务商自己的后台 | 无法回答「这封告警邮件有没有人看到」 |
| 站内通知的归档与保留策略 | 数据库容量规划 | 收件箱随事件量线性增长，没有清理入口 |
| 公告的阅读统计 | 无 | 阅读量字段恒为 0，读了与没读无法区分 |

### 9.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 不支持的渠道类型在投递时才报错 | `channel_type` 无枚举约束 | 配错类型要等第一次投递才暴露 |
| 没有渠道时状态停在 `pending` | `pending` 同时表示未投与未配渠道 | 看状态列分不出「还在投」与「没渠道」 |
| 发布公告没有状态门槛 | 对已发布公告再调一次会再发一轮 | 收件箱出现重复条目 |
| 平台级公告没有收件人 | `organization_id` 为空时活跃成员列表为空 | 平台级公告不产生任何通知 |
| `target_scope` 不参与选取 | 定向公告实际推给全组织 | 部门级公告会打扰到不相关的成员 |
| 状态可被通用更新接口改写 | `PUT /tickets/{id}` 能直接置 `status` | 状态机有旁路，`pending` 与 `closed` 无过程可查 |
| 解决接口不校验起始状态 | 重复解决会刷新 `resolved_at` | 原始解决时刻被覆盖 |
| 工单号的唯一性靠数据库兜 | 服务层不预查重 | 撞号会打成 500 而不是业务错误 |
| 通知没有批量清理入口 | 只有软删，没有归档任务 | 收件箱随时间变长，列表查询随之变慢 |
| 收件箱搜不到分类 | 声明的搜索字段含 `category`，实际只查 `title` | 按 `alert`、`security` 搜不出对应通知 |
| 短信形式没有投递实现 | 控制台给三个选项，投递端只认五种渠道类型 | 选「短信」的公告仍然只走站内与已配渠道 |

### 9.3 代码里那些不显然的事实

**跨组织收件人拿到的是看不见的通知。** 权限点选收件人时不按组织过滤，通知行又按来源组织归属，收件箱按自己的组织过滤。三个条件叠在一起，这条通知在库里，却不在任何人的收件箱里，也不在任何渠道的名单里。唯一能看到它的入口是数据库。

**投递按事件，不按收件人。** 外部渠道一次事件的投递量与收件人数量无关。一百个收件人对应一条通知记录时，邮件仍然只发一封，收件人是配在渠道里的那个邮件组。投递用的消息样本是这批通知里的第一条，所以所有渠道收到的标题、正文与第一条完全一致。站内通知保留了这个信息（每行一个 `member_id`），外部投递没有。

**存而不读的字段。** 这个域里有几个字段控制台上有、后端不读。

| 字段 | 表 | 表面含义 | 实际 |
| --- | --- | --- | --- |
| `target_scope` | `announcements` | 定向到某些部门 | 只进 `payload`，收件人按组织活跃成员全量选 |
| `expire_at` | `announcements` | 到期自动失效 | 没有失效逻辑，公告不会自动下架 |
| `view_count` | `announcements` | 阅读量 | 没有写入路径，恒为 0 |
| `publish_type` | `announcements` | 发布形式（站内 / 邮件 / 短信） | 只是标签，不决定投递渠道 |
| `category` 取 `billing` 与 `system` | `notifications` | 账单与系统类通知 | 后端没有写入路径 |

`publish_type` 这一条最容易误判。控制台把「发布形式」做成下拉框，选「邮件」看上去意味着走邮件通道，实际选什么都不影响投递——只要该组织配了活跃渠道，公告就会同时进站内通知并投一遍所有渠道。

**预算与线程的两处边界。** 五秒总预算与五秒单渠道超时取同一个值，副作用是第一个渠道能吃掉整份预算，排在后面的渠道一个都试不到，最终状态是 `partial` 或 `failed`。该组织没有活跃渠道时，`dispatch` 直接把所有通知的 `delivery_status` 置成 `pending` 提交，不去建渠道连接，于是「没有渠道」与「渠道都超时」在状态列上长得一样。邮件渠道走的是 `asyncio.to_thread`，把阻塞的 `smtplib` 调用放到线程池里；`asyncio.wait_for` 超时取消的是等待，不是线程——那封邮件的 SMTP 会话仍会在后台继续跑完。预算的量纲是 `time.monotonic()` 取的单调时钟，不是墙钟。

**两处口径不齐。** 架构底稿把通知类别写成五个（`alert` / `announcement` / `subscription` / `security` / `billing`），前端字典给六个（多一个 `system`），后端实际写入的只有四个。公告状态字典给四个取值，后端只写两个。

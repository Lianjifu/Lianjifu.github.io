# 模块 11 · 运营支持

> 运营支持域是平台对外沟通与服务处理的落点：公告负责把话说出去，工单负责把事办完，站内通知负责把各域发生的事收进成员收件箱；站内记录必生成，邮件与 Webhook 等外部渠道只是附加投递，整批投递受五秒总预算约束。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 三张表的两类职责、四个生产方、写路径分工 | 3 节 |
| 2 | 三张表的数据模型 | 字段清单、枚举取值、索引取舍 | 3 节 |
| 3 | 公告：从草稿到发布 | 发布四步、字段参与度、重复发布的后果 | 3 节 |
| 4 | 工单：编号、指派与解决 | 工单号生成、状态推进、改状态的旁路 | 3 节 |
| 5 | 站内通知：一个跨域事件的统一落点 | 五种类别、三种收件人选取、收件箱口径 | 3 节 |
| 6 | 投递语义：站内必达、外部附加 | 两段式写入、五秒预算、投递状态四值 | 3 节 |
| 7 | 接口清单与权限点 | 十一个端点、五个权限点、角色可见性 | 3 节 |
| 8 | 控制台页面与交互 | 三个页面、三个行内动作、收件箱 | 4 节 |
| 9 | 代码里那些不显然的事实 | 跨组织收件人、按事件投递、存而不读的字段 | 4 节 |
| 10 | 不做的事与已知限制 | 刻意不管什么、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart LR
  A[域边界] --> B[数据模型]
  B --> C[公告]
  C --> D[工单]
  B --> E[站内通知]
  E --> F[投递语义]
  D --> G[接口与权限]
  E --> G
  F --> H[控制台]
  G --> H
  H --> I[不显然的事实]
  I --> J[边界与限制]
```

## 1. 这个域管什么

### 1.1 三张表，两类职责

运营支持域是十一个业务域里表最少的一个，只有三张表：`announcements`、`tickets`、`notifications`。这三张表承担的是两类互不相同的职责。

| 表 | 职责 | 谁是使用者 |
| --- | --- | --- |
| `announcements` | 平台或组织对外发布的一条公告 | 客服与运营人员起草、发布 |
| `tickets` | 用户提的一个问题，处理过程与结论留在工单上 | 客服受理、指派、解决 |
| `notifications` | 各个域产生的事件在成员侧的收件箱 | 所有成员读，只有生成方写 |

前两张表是**面向人的服务台账**：一条公告要经过起草与发布，一张工单要经过指派与解决，两者都留下「谁在什么时候把它办掉了」的痕迹。第三张表是**面向事件的落地口**：它不发起任何业务，别的域发生了一件事，就把这件事写成一行记录塞进这里。

这个分工解释了为什么三张表住在同一个域而权限点却分成三组：公告读写、工单读写、通知只读，一共五个权限点。通知只有只读权限——它不是 anybody 能往里写东西的公共留言板，写入权在各个产生事件的域手里。

### 1.2 四个生产方往这里塞东西

站内通知这张表有四个写入方，每个都在自己的域里产生事件，顺手调用通知服务。

| 生产方 | 所在域 | 触发时机 | 通知类别 | 收件人怎么选 |
| --- | --- | --- | --- | --- |
| 告警求值 | 概览 `/overview` | 规则命中且指纹未去重 | `alert` | 拥有 `overview:alert:ack` 的活跃成员；为空时退回该组织全部活跃成员 |
| 公告发布 | 运营支持 `/support` | 客服点「发布」 | `announcement` | 该组织全部活跃成员 |
| 订阅巡检 | 组织与账户 `/org` | 订阅到期或临近到期 | `subscription` | 拥有 `org:billing:write` 的活跃成员 |
| 内容审核待办 | 安全合规 `/security` | 审核结果命中拦截或高风险 | `security` | 拥有 `security:review:read` 的活跃成员 |

四个生产方里，只有公告发布这一个是本域自己产生的，其余三个都是别的域把事件投递过来。这张表也是理解本域边界的关键：站内通知是**终点**，不是起点。它自己不判断什么该通知、什么不该通知。

告警那一行的判定细节在模块 06，本篇不重复；订阅巡检与内容审核待办的触发条件分别在模块 09 与模块 07 展开。

### 1.3 写路径分成两种

这个域的写入有两套机制，用途不同。

| 机制 | 覆盖范围 | 事务边界 | 代码位置 |
| --- | --- | --- | --- |
| 通用 CRUD 生成器 | 公告与工单的增删改查 | `CrudService` 统一开事务 | `app/api/v1/crud.py` |
| 域服务方法 | 发布、指派、解决、生成通知 | 各方法自己开事务 | `app/services/support.py`、`app/services/notification.py` |

公告与工单的标准接口是 `build_crud_router` 用一份 `CrudSpec` 描述符生成的：路径前缀、读权限点、写权限点、输入输出 Schema 声明清楚，列表、详情、创建、更新、删除五个端点就齐了。域特有动作（`publish`、`assign`、`resolve`）手写在 `app/api/v1/support.py` 里。

站内通知连 CRUD 都没有。它的读接口是手写的四个端点，写接口一个也没有——通知只能由通知服务生成，控制台上没有「新建通知」这个按钮，也没有「删除通知」。这一条设计把「谁都能往收件箱里塞东西」这条路堵死了。

## 2. 三张表的数据模型

### 2.1 公告

`announcements` 有十个自有字段，外加继承来的 `id`、`organization_id`、`created_at`、`updated_at` 与软删标记。

| 字段 | 类型 | 默认 | 谁写 | 说明 |
| --- | --- | --- | --- | --- |
| `title` | String(255)，非空 | — | 创建者 | 公告标题，列表关键字搜索的就是它 |
| `content` | Text，非空 | — | 创建者 | 公告正文 |
| `publish_type` | String(16) | `notice` | 创建者 | 发布形式的标签 |
| `target_scope` | JSON，可空 | — | 创建者 | 目标范围 |
| `publish_at` | DateTime，可空 | — | 创建者或发布时补 | 生效时间 |
| `expire_at` | DateTime，可空 | — | 创建者 | 失效时间 |
| `status` | String(16) | `draft` | 创建者或发布 | 草稿与已发布两态 |
| `author_id` | FK → `members`，可空 | — | 创建者或发布时补 | 作者 |
| `view_count` | Integer | `0` | 无人写 | 阅读量 |

`publish_type` 在控制台上有三个选项：站内公告、邮件、短信。三个都只是标签，决定通知往哪儿发的是别的东西。

`view_count` 是全代码库里没有写入路径的字段。它出现在模型里、出现在读 Schema 里、出现在控制台表格里，值恒为 0。

### 2.2 工单

`tickets` 有十二个自有字段。状态与优先级走的是 `app/common/enums.py` 里的两个枚举。

| 字段 | 类型 | 默认 | 取值 |
| --- | --- | --- | --- |
| `ticket_no` | String(32)，唯一 | 服务层生成 | `TK` + `YYYYMMDD` + 6 位十六进制 |
| `title` | String(255)，非空 | — | 自由文本 |
| `description` | Text，可空 | — | 自由文本 |
| `category` | String(64)，可空 | — | 自由文本，控制台提示语举例「账单 / 可用性 / 账号」 |
| `priority` | String(16) | `medium` | `low` / `medium` / `high` / `urgent` |
| `status` | String(16) | `open` | `open` / `pending` / `processing` / `resolved` / `closed` |
| `requester_id` | FK → `members`，可空 | — | 提交人 |
| `assignee_id` | FK → `members`，可空 | — | 处理人 |
| `channel` | String(16) | `web` | 控制台给 `web` / `email` / `phone` / `api` |
| `resolution` | Text，可空 | — | 处理结论 |
| `resolved_at` | DateTime，可空 | — | 解决时刻 |

状态枚举有五个取值，服务层真正会写的只有三个：`open` 是创建时的初始值，指派时可能被改成 `processing`，解决时改成 `resolved`。`pending` 与 `closed` 两个取值只能通过通用更新接口直接改 `status` 字段进入。

`ticket_no` 上的唯一约束是数据库级的。服务层生成工单号时不查重，撞号会撞在数据库上。

### 2.3 站内通知

`notifications` 有十五个自有字段，是三张表里字段最多的一张。

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `member_id` | FK → `members`，可空 | — | 收件人；模型注释说为空表示面向全员 |
| `category` | String(32)，非空 | — | 事件类别 |
| `level` | String(16) | `info` | 级别，实际取值 `info` / `warning` / `critical` |
| `title` | String(255)，非空 | — | 通知标题 |
| `content` | Text，可空 | — | 通知正文 |
| `source_type` | String(64)，可空 | — | 来源类型，如 `alert` / `announcement` / `subscription` / `content_review` |
| `source_id` | String(36)，可空 | — | 来源对象 ID |
| `payload` | JSON，可空 | — | 结构化附加数据 |
| `is_read` | Boolean | `False` | 已读标记 |
| `read_at` | DateTime，可空 | — | 首次标记已读的时刻 |
| `delivery_status` | String(16) | `pending` | 外部投递结果 |
| `delivered_channels` | JSON，可空 | — | 投递成功的渠道名列表 |
| `delivery_error` | Text，可空 | — | 失败原因，失败时把多个渠道的错误用分号连起来 |

表上有两个索引。

| 索引 | 列 | 服务哪条查询 |
| --- | --- | --- |
| `ix_notifications_org_member` | `organization_id`、`member_id` | 收件箱列表按组织与收件人过滤 |
| `ix_notifications_unread` | `organization_id`、`is_read` | 未读数统计 |

两个索引都以 `organization_id` 打头，这与收件箱查询的过滤条件一致：收件箱先按组织圈定，再在组织内按收件人与已读状态筛。

## 3. 公告：从草稿到发布

### 3.1 创建即草稿

公告走的是通用 CRUD 生成器，创建请求体是 `AnnouncementCreate`，里面没有 `status` 字段。所以新建出来的公告状态恒为 `draft`，`publish_at` 由创建者自己填，`author_id` 由仓储层按操作者所在组织自动写入。

`AnnouncementUpdate` 同样不含 `status`。这条约束把公告状态的唯一入口锁定在发布接口上——控制台表单里根本没有状态字段，通用更新接口也改不了它。

目标范围 `target_scope` 是一个 JSON 列，控制台用 JSON 文本框维护，提示语写着「留空表示面向全组织」，并举例 `{"department_ids":["部门ID"]}`。它在发布时被原样放进通知的 `payload` 里，但不参与收件人选取，详见第 5 章。

### 3.2 发布的四个动作

`POST /api/v1/support/announcements/{id}/publish` 走 `AnnouncementService.publish`，它做四件事。

| 顺序 | 动作 | 代码含义 |
| --- | --- | --- |
| 1 | `status = "published"` | 状态从草稿改为已发布 |
| 2 | `publish_at = publish_at or now` | 原来没填发布时间就补当前时刻（UTC） |
| 3 | `author_id` 缺省时补当前操作者 | 只在原来没有作者时补，不覆盖 |
| 4 | 调 `NotificationService.notify` 发站内通知 | `category="announcement"`，`payload` 带 `publish_type` |

前三个动作在第一个事务里提交，第四个动作在提交之后发生。这意味着两种失败模式的表现不一样：前三个动作失败时公告停在草稿；第四个动作失败时公告已经是已发布状态，但收件箱里没有对应的通知。

第四步没有传 `member_ids`，通知服务按缺省规则处理，收件人就是该组织的全部活跃成员。

### 3.3 重复发布没有门槛

发布接口不检查当前状态。`publish` 只写状态，不读状态，所以对同一条公告点两次「发布」会发出两轮站内通知，收件箱里出现两条内容相同的记录。

控制台上「发布」这个行内动作在 `status === "published"` 时是隐藏的，界面上挡住了重复点击，但接口层面没有这层保护。请求本身是幂等的——第二次调用不会改坏公告数据——只是会多发一轮通知。

同一套机制还有一处后果：平台级公告（`organization_id` 为空）发布时不产生任何通知。通知服务的缺省收件人规则要按组织取活跃成员，组织为空时返回空列表，没有收件人也就没有通知行。

## 4. 工单：编号、指派与解决

### 4.1 工单号怎么来

`TicketService` 覆盖了 `create_entity`，在写入前先把 `ticket_no` 填上：

```python
data["ticket_no"] = f"TK{datetime.now(UTC):%Y%m%d}{uuid4().hex[:6].upper()}"
```

三段拼成十六个字符：`TK` 前缀、UTC 日期八位、UUID 前六位十六进制大写。同一秒内建两张单，日期段相同，靠后面的六位十六进制区分。

`ticket_no` 是 `String(32)` 上的唯一约束，冲突由数据库拦。服务层不预查重，所以理论上存在撞号把整个创建请求打成 500 的可能。

工单号也是列表页的关键字搜索字段之一（另一个是 `title`），控制台的搜索框提示语写着「搜索工单号或标题」。

### 4.2 指派会推进状态

`POST /api/v1/support/tickets/{id}/assign` 的请求体只有一个字段 `assignee_id`，类型是普通字符串。

| 项 | 规则 |
| --- | --- |
| 必填 | 是，Schema 里没有默认值 |
| 校验成员是否存在 | 不校验，也不校验处理人是否同组织 |
| 写入 | `assignee_id` 置为传入值 |
| 状态 | 当前状态是 `open` 时改成 `processing`；其余状态原样保留 |

状态推进的条件是精确等值判断，只在 `open` 上生效。一张 `pending` 的工单被指派出去，状态还是 `pending`。一张已经 `resolved` 的工单再次指派，状态仍然是 `resolved`，只是处理人被换掉了。

### 4.3 解决写两样东西

`POST /api/v1/support/tickets/{id}/resolve` 的请求体是 `resolution`，长度至少一个字符。

| 项 | 规则 |
| --- | --- |
| 写入 `resolution` | 处理结论，会成为工单正文的一部分 |
| 写入 `status` | 固定改成 `resolved` |
| 写入 `resolved_at` | 当前时刻（UTC） |
| 起始状态校验 | 无 |

同样没有起始状态校验。对一张已解决的工单再调一次解决接口，`resolved_at` 会被刷新成新的时间，结论被覆盖。控制台的「解决」按钮在 `resolved` 与 `closed` 状态下隐藏，接口不设同样的关卡。

`pending` 与 `closed` 这两个状态只能从通用更新接口进：`TicketUpdate` 里带 `status` 字段，取值受 `TicketStatus` 枚举约束，所以控制台上可以把一张 `open` 的工单直接改成 `closed`，跳过指派与解决。状态机因此有三条并行路径——

| 路径 | 入口 | 会写 `resolved_at` 吗 |
| --- | --- | --- |
| 指派 | `/assign` | 不会 |
| 解决 | `/resolve` | 会 |
| 通用更新 | `PUT /tickets/{id}` | 不会 |

第三条路径改出来的状态与前两条之间没有任何一致性约束，`resolved` 与 `closed` 可以互相替换，`resolution` 也可以是空的。

## 5. 站内通知：一个跨域事件的统一落点

### 5.1 五种类别

`category` 是通知的分类字段，后端实际写入的有四个取值，前端字典里有六个。

| `category` | 谁产生 | `level` 取值 | `source_type` |
| --- | --- | --- | --- |
| `alert` | 告警求值 | 告警的 `severity` | `alert` |
| `announcement` | 公告发布 | `info` | `announcement` |
| `subscription` | 订阅巡检 | `warning` 或 `info` | `subscription` |
| `security` | 内容审核待办 | `critical` 或 `warning` | `content_review` |
| `billing` | 无写入路径 | — | — |
| `system` | 无写入路径 | — | — |

`billing` 与 `system` 两个取值只存在于前端的中文映射表里。后端没有任何一处用它们创建通知，而站内通知页的副标题写着「告警、公告、订阅与账单事件的个人收件箱」——账单事件目前在控制台上是一个永远为空的分类。

`payload` 里放的是结构化附加数据，各生产方写法不同：告警放 `alert_type`、`metric_value`、`threshold`、`fingerprint` 四个键，公告放一个 `publish_type`，订阅与内容审核不放。

四个生产方与两个出口的关系如下，站内通知处在所有箭头的中间。

```mermaid
flowchart LR
  A[告警求值\ncategory=alert] --> N[站内通知\nnotifications]
  B[公告发布\ncategory=announcement] --> N
  C[订阅巡检\ncategory=subscription] --> N
  D[内容审核待办\ncategory=security] --> N
  N --> E[成员收件箱\n/support/notifications]
  N --> F[外部渠道投递\n邮件 / Webhook / 群机器人]
```

### 5.2 收件人有三种选法

通知服务的 `notify` 有一个可选参数 `member_ids`。传了就用传的，没传就按组织取活跃成员。而调用方传进来的人员集合又是两种来源。

| 选法 | 谁用 | 怎么选 | 组织范围 |
| --- | --- | --- | --- |
| 缺省 | 公告发布 | 取该组织 `status = "active"` 且未软删的成员 | 限本组织 |
| 权限点 | 告警、订阅、内容审核 | 取拥有指定权限点的活跃成员 | 不限组织 |
| 显式列表 | 暂无调用方 | 调用方自己算好传进来 | 由调用方决定 |

权限点这一路的查询只按权限点编码与成员状态过滤，不带组织条件。结果是选出来的收件人可能跨组织：另一个租户里恰好有人拥有 `overview:alert:ack`，本组织的告警就会给他也生成一条通知记录。

告警那一路还有一层兜底：权限点选出来的人为空时，改用该组织的全部活跃成员。

### 5.3 收件箱按什么口径查

读接口 `GET /api/v1/support/notifications` 不走通用仓储，而是通知服务自己的 `list_for_member`。它有三个过滤条件。

| 条件 | 含义 |
| --- | --- |
| `organization_id` 等于当前登录人所在组织 | 收件箱不跨组织 |
| `is_deleted` 为假 | 软删的通知不可见 |
| `member_id` 等于本人，或 `member_id` 为空 | 本人的通知加上面向全员的通知 |

关键词搜索只作用在 `title` 一列上，不搜 `category` 与 `content`。

`member_id` 为空这个分支对应模型注释里的「面向组织全员的通知」，但当前四个生产方选收件人时都会给出具体的成员 ID，没有任何一处会写入空的 `member_id`。这条分支留着，是为组织级广播预留的位置。

未读数走 `unread_count`，过滤条件与列表一致，只是多一个 `is_read` 为假，因此未读数与列表第一页的条数不会对不上。

## 6. 投递语义：站内必达、外部附加

### 6.1 两段式写入

通知服务的 `notify` 分两段。

| 段 | 做什么 | 失败时 |
| --- | --- | --- |
| 建站内记录 | 为每个收件人写一行 `notifications` | 抛异常，整批中断 |
| 投外部渠道 | 把事件投给该组织的通知渠道 | 记 `delivery_error`，不抛 |

第一段是逐个收件人开的事务：一个收件人一次 `async with transaction(...)`，写完提交，再写下一个。所以 N 个收件人会产生 N 次提交，不是一次。进程在中途退出时，前若干个收件人已经有通知，后面的没有。

第二段在全部站内记录写完之后才发生。外部渠道投递失败时，站内记录照样在库里，`delivery_status` 记成失败，`delivery_error` 写明原因。

这个顺序是「站内必达、外部附加」的落地方式：站内通知是这件事发生过的凭据，外部渠道只是把凭据送到人眼前。渠道挂掉不影响凭据存在。

### 6.2 五秒总预算

投递链上有两个常量：

```python
DELIVERY_TIMEOUT_SECONDS = 5.0    # 单个渠道的投递超时
DISPATCH_BUDGET_SECONDS = 5.0     # 一次事件投递的总预算
```

`dispatch` 在开始时记下截止时刻，遍历渠道时逐个算剩余预算，单个渠道的超时取「剩余预算」与「五秒」两者的较小值。

```mermaid
sequenceDiagram
  participant SVC as 业务服务
  participant NS as NotificationService
  participant DB as notifications
  participant CH as notify_channels
  participant EXT as 邮件 / Webhook
  SVC->>NS: notify(category, title, member_ids)
  loop 每个收件人
    NS->>DB: 单开一个事务，写一行站内通知
  end
  NS->>CH: 取该组织的活跃渠道
  alt 没有渠道
    NS->>DB: delivery_status 保持 pending
  else 有渠道
    loop 每个渠道
      NS->>EXT: wait_for 投递，超时取剩余预算与 5 秒的较小值
      alt 投递成功
        EXT-->>NS: 渠道名记入 delivered
      else 抛错或预算耗尽
        EXT-->>NS: 记入 errors，继续下一个渠道
      end
    end
    NS->>DB: 回写 delivered_channels / delivery_status / delivery_error
  end
```

预算耗尽时的表现是记一条 `渠道名: 投递预算用尽，未尝试`，然后继续下一个渠道（下一个渠道也会因为剩余预算为零而同样被跳过）。

两个常量取同一个值 5.0，带来的后果是第一个渠道最多能吃掉整份预算：它卡满五秒，后面的渠道一个都试不了。渠道多的时候，实际被尝试的可能只有第一个。

预算的量纲是墙钟时间，用 `time.monotonic()` 取，不是墙钟时钟。

### 6.3 投递状态四个取值

投递结束后，每条通知的三个字段一起被回写。

| `delivery_status` | 什么情况 | 其他两个字段 |
| --- | --- | --- |
| `pending` | 该组织没有活跃渠道 | `delivered_channels` 为空，`delivery_error` 为空 |
| `sent` | 全部渠道都成功 | `delivered_channels` 是全部渠道名 |
| `partial` | 有成功的也有失败的 | 两个字段分别记成功与失败 |
| `failed` | 所有渠道都失败 | `delivered_channels` 为空，`delivery_error` 有内容 |

没有渠道时停在 `pending`，不是 `failed`。这一列的语义是「外部投递到了什么程度」，`pending` 在这里表示「没有渠道可投」，而不是「还在投」。

渠道是组织级的运维通道：一个邮件组、一个 Webhook 地址、一个群机器人。投递是**按事件**做的，同一个事件对每个渠道只投一次，用的是这批通知里的第一条作为消息样本。这条规则写在 `dispatch` 的文档字符串里：按收件人逐条重发既会刷屏，也会把不可达渠道的等待时间乘以收件人数量。

投递端支持五种渠道类型。

| `channel_type` | 怎么发 | 超时从哪来 |
| --- | --- | --- |
| `email` | `smtplib.SMTP`，放到线程里跑 | 连接与发送都用 5 秒 |
| `webhook` | `httpx.AsyncClient` POST 一个 JSON | 客户端超时 5 秒 |
| `dingtalk` | 同上 | 同上 |
| `feishu` | 同上 | 同上 |
| `wecom` | 同上 | 同上 |

其余类型在投递时抛 `BusinessError`，错误信息形如「不支持的通知渠道类型：xxx」，这次投递记为失败。渠道表上的 `channel_type` 只是一个长度为 1 到 32 的字符串，没有枚举约束，配置时写错类型要到投递时才发现。

邮件渠道的配置项至少有 SMTP 主机与收件人列表，缺一个就抛错；口令取配置里的 `password`，没有就用渠道记录上的 `secret`。

## 7. 接口清单与权限点

### 7.1 十一个端点

运营支持域对外暴露十一个端点，前缀统一是 `/api/v1/support`。

| 方法 | 路径 | 权限点 | 行为 |
| --- | --- | --- | --- |
| GET | `/announcements` | `support:announcement:read` | 分页列表，`keyword` 搜标题 |
| POST | `/announcements` | `support:announcement:write` | 创建，状态恒为草稿 |
| GET | `/announcements/{id}` | `support:announcement:read` | 详情 |
| PUT | `/announcements/{id}` | `support:announcement:write` | 更新，不含 `status` |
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

公告与工单各占五个标准端点加两个专属动作，通知占四个只读端点。表里没有通知的创建、更新与删除——这三类接口在这个域里不存在。

### 7.2 五个权限点

| 权限点 | 含义 |
| --- | --- |
| `support:announcement:read` | 看公告列表与详情 |
| `support:announcement:write` | 建、改、删、发布公告 |
| `support:ticket:read` | 看工单列表与详情 |
| `support:ticket:write` | 建、改、删、指派、解决工单 |
| `support:notification:read` | 看自己的收件箱、标记已读 |

工单与通知的读权限点与写权限点是分开的两个码，但两个域的写权限点都同时覆盖了删除。

### 7.3 角色可见性

五个内置角色里，运营支持域的分布很不平均。

| 角色 | 公告 | 工单 | 通知收件箱 |
| --- | --- | --- | --- |
| `platform_admin` 平台超管 | 读写 | 读写 | 有 |
| `org_admin` 组织管理员 | 读写 | 读写 | 有 |
| `operator` 运营 | 无 | 无 | 无 |
| `auditor` 审计员 | 无 | 无 | 无 |
| `member` 普通成员 | 无 | 无 | 只读 |

`operator` 角色的权限是 `overview:`、`catalog:`、`routing:`、`traffic:`、`observability:` 五个前缀的展开，里面没有任何 `support:` 开头的码。`member` 角色的三个权限点里有一个是 `support:notification:read`。

这两行放在一起有一个直接后果：`operator` 拥有 `overview:alert:ack`，告警通知因此会把它选进收件人；但它没有 `support:notification:read`，打开站内通知页面会被权限校验挡住。

## 8. 控制台页面与交互

### 8.1 三个页面

菜单里运营支持是一个带三个子项的分组，图标是 `Service`。

| 路由 | 页面 | 权限点 | 渲染方式 |
| --- | --- | --- | --- |
| `/support/announcements` | 公告 | `support:announcement:read` | 通用 `CrudPage` 加一个自定义弹窗 |
| `/support/tickets` | 工单 | `support:ticket:read` | 通用 `CrudPage` 加两个自定义弹窗 |
| `/support/notifications` | 站内通知 | `support:notification:read` | 自定义页面，不用通用组件 |

公告页与工单页走的是资源描述符：列、表单字段、权限点、专属动作都写在 `frontend/src/resources/support.ts` 里，页面组件只负责把描述符交给 `CrudPage` 渲染，再挂上弹窗组件。

### 8.2 公告页

公告页的行内动作有两个。

| 动作 | 权限 | 什么时候隐藏 | 做什么 |
| --- | --- | --- | --- |
| 发布 | `support:announcement:write` | 状态已经是 `published` | POST 发布接口，带二次确认 |
| 目标范围 | `support:announcement:write` | 不隐藏 | 打开弹窗以 JSON 文本维护 `target_scope` |

发布按钮的二次确认文案写着「发布后公告会推送到目标成员的站内通知，且立即对外可见」。前半句里的「目标成员」与实际收件人规则对不上——发布时推给的是该组织的全部活跃成员，`target_scope` 不参与选取。

目标范围弹窗只有一格 JSON 文本框，保存时 PUT 到公告的更新接口。`target_scope` 在创建表单里是 `createOnly` 的字段，编辑时只能从这个弹窗进。

表格里有一列「阅读量」，展示的是恒为 0 的 `view_count`。

### 8.3 工单页

工单页的两个行内动作各自对应一个弹窗。

| 动作 | 弹窗控件 | 提交 |
| --- | --- | --- |
| 分派 | 有成员查看权限时是成员下拉，否则退化成文本框填成员 ID | POST `/tickets/{id}/assign` |
| 解决 | 多行文本，必填 | POST `/tickets/{id}/resolve` |

成员下拉的候选来自 `GET /org/members?page=1&page_size=200`，最多取两百人，标签是「显示名（用户名）」。当前用户没有 `org:member:read` 时不拉这个列表，弹窗退化成让客服手填成员 ID。

工单表格的「处理人」与「提交人」两列直接显示成员 ID，没有做名字解析，也没有把 ID 换成成员显示名。分类 `category` 一列也是自由文本。

工单表单里的 `status` 是 `editOnly` 字段，创建时不给选，创建之后可以直接在编辑弹窗里改。

### 8.4 站内通知页

通知页是三个页面里唯一手写表格的，列有五列：分类、级别、标题、内容、阅读状态。

| 界面元素 | 行为 |
| --- | --- |
| 未读角标 | 页头一个标签，显示「未读 N 条」，数据来自 `/support/notifications/unread-count` |
| 未读高亮 | 未读行加浅色底与加粗字 |
| 单条已读 | 未读的行显示「标记已读」按钮，已读的行显示横线 |
| 全部已读 | 页头按钮，未读数为零时禁用，点了有二次确认 |
| 搜索 | 按标题模糊匹配，与后端一致 |

表格不显示 `source_type` 与 `source_id`，所以从通知行点不回它对应的告警、公告或订阅。`payload` 也不展示，告警的指标值与阈值在收件箱里看不到。

页面副标题写的是「告警、公告、订阅与账单事件的个人收件箱」，空状态提示写的是「新的告警、公告与账单事件会出现在这里」。

## 9. 代码里那些不显然的事实

### 9.1 跨组织收件人拿到的是看不见的通知

权限点选收件人时不按组织过滤，这一条在模块 06 里已经提过一次。完整的后果在这里才能看清，因为它牵涉通知行的归属。

通知行写入时带的是**来源组织**的 `organization_id`，不是收件人所在组织的。收件箱查询过滤的是**当前登录人所在组织**的 `organization_id`。两个条件对不上时，跨组织收件人打开收件箱看不到这条通知。

| 场景 | 通知行的 `organization_id` | 收件人所在组织 | 收件箱可见 |
| --- | --- | --- | --- |
| 公告发布 | 公告所属组织 | 同一组织 | 可见 |
| 告警通知 | 告警所属组织 | 可能是别的组织 | 不可见 |
| 订阅到期提醒 | 订阅所属组织 | 可能是别的组织 | 不可见 |
| 内容审核待办 | 审核记录所属组织 | 可能是别的组织 | 不可见 |

外部渠道投递走的是另一条路：渠道按来源组织取，消息发给组织级的邮件组或群机器人。所以跨组织收件人既看不到自己的收件箱，也不在任何渠道的收件人名单里——除非他自己也在那个组织级邮件组里。

唯一能看到这类通知的入口是数据库。

### 9.2 投递按事件，不按收件人

外部渠道一次事件的投递量与收件人数量无关。一百个收件人对应一条通知记录时，邮件仍然只发一封，收件人是配置在渠道里的那个邮件组。

这样设计的直接后果是：外部渠道里的收件人拿到的不是「发给我的消息」，而是「这个组织发生了这件事」。收件人集合的信息在渠道这一层丢失了。站内通知保留了这个信息（每行一个 `member_id`），外部投递没有。

投递用的消息样本是这批通知里的第一条，所以所有渠道收到的标题、正文与第一条完全一致。

### 9.3 存而不读的字段

这个域里有几个字段控制台上有、后端不读，读起来像是能用的配置，实际上一行代码都不看。

| 字段 | 表 | 表面含义 | 实际 |
| --- | --- | --- | --- |
| `target_scope` | `announcements` | 定向到某些部门 | 只进 `payload`，收件人按组织活跃成员全量选 |
| `expire_at` | `announcements` | 到期自动失效 | 无失效逻辑，公告不会自动下架 |
| `view_count` | `announcements` | 阅读量 | 无写入路径，恒为 0 |
| `publish_type` | `announcements` | 发布形式（站内 / 邮件 / 短信） | 只是标签，不决定投递渠道；投递渠道由组织渠道配置决定 |
| `category` 取 `billing` 与 `system` | `notifications` | 账单与系统类通知 | 后端没有写入路径 |

`publish_type` 这一条最容易误判。控制台把「发布形式」做成下拉框，选「邮件」看上去意味着走邮件通道，实际选什么都不影响投递——只要该组织配了活跃渠道，公告就会同时进站内通知并投一遍所有渠道。

### 9.4 预算与线程的两处边界

五秒总预算与五秒单渠道超时取同一个值，副作用是第一个渠道能吃掉整份预算，排在后面的渠道一个都试不到，最终状态是 `partial` 或 `failed`。

邮件渠道走的是 `asyncio.to_thread`，把阻塞的 `smtplib` 调用放到线程池里。`asyncio.wait_for` 超时取消的是等待，不是线程——那封邮件的 SMTP 会话仍会在后台继续跑完，只是控制台这边不再等它了。

`dispatch` 里还有一个提前返回的分支：该组织没有活跃渠道时，所有通知的 `delivery_status` 保持 `pending`，直接提交，不会去建渠道连接。

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 公告的定时发布与到期下架 | 外部调度器与运营手工 | 维护窗口类公告要自己盯着发布时间 |
| 工单的 SLA 计时与优先级自动升级 | 外部工单系统与值班表 | 紧急单不会自己往前排 |
| 工单与告警、订阅的关联 | 人工在工单正文里写引用 | 一件事散在几处时没有统一编号可查 |
| 通知的按人订阅与免打扰规则 | 通知渠道的组织级配置 | 收件人只能按权限点粗粒度选，没有个人偏好 |
| 外部渠道的送达回执与已读率分析 | 渠道服务商自己的后台 | 无法回答「这封告警邮件有没有人看到」 |
| 站内通知的归档与保留策略 | 数据库容量规划 | 收件箱随事件量线性增长，没有清理入口 |
| 公告的阅读统计 | 无 | 阅读量字段恒为 0，读了与没读无法区分 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 收件人不按组织过滤 | 权限点命中的是全平台成员集合 | 收件人可能来自别的租户 |
| 通知行按来源组织归属 | 跨组织收件人的收件箱按自己组织过滤 | 跨组织收件人看不到通知，站内通道对他是断的 |
| 五秒预算与五秒单渠道超时同值 | 首个慢渠道吃完整份预算 | 排在后面的渠道记「预算用尽，未尝试」 |
| 超时只中断等待 | 邮件投递跑在线程里，取消不了 | 超时后邮件仍可能发出去，结果不进 `delivery_status` |
| 外部投递按事件一次 | 消息里没有收件人信息 | 渠道侧只能看到事件，看不到这件事跟谁有关 |
| 不支持的渠道类型在投递时才报错 | `channel_type` 无枚举约束 | 配错类型要等第一次投递才暴露 |
| 没有渠道时状态停在 `pending` | `pending` 同时表示未投与未配渠道 | 看状态列分不出「还在投」与「没渠道」 |
| 发布公告没有状态门槛 | 对已发布公告再调一次会再发一轮 | 收件箱出现重复条目 |
| 平台级公告没有收件人 | `organization_id` 为空时活跃成员列表为空 | 平台级公告不产生任何通知 |
| `target_scope` 不参与选取 | 定向公告实际推给全组织 | 部门级公告会打扰到不相关的成员 |
| 状态可被通用更新接口改写 | `PUT /tickets/{id}` 能直接置 `status` | 状态机有旁路，`pending` 与 `closed` 无过程可查 |
| 解决接口不校验起始状态 | 重复解决会刷新 `resolved_at` | 原始解决时刻被覆盖 |
| 工单号的唯一性靠数据库兜 | 服务层不预查重 | 撞号会打成 500 而不是业务错误 |
| 通知没有批量清理入口 | 只有软删，没有归档任务 | 收件箱随时间变长，列表查询随之变慢 |

# 模块 07 · 安全合规

> 安全合规这个域由四张表组成：护栏规则往数据面发一道关卡声明，内容审核把数据面判定的结论收回来交给人工复核，数据合规策略登记脱敏与留存要求，风险报告登记一次评估结论。四张表里只有前两张连着真实链路，后两张停在控制面里。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域在链路上管哪一段 | 四类数据的走向、跨域连接、一次完整动作 | 3 节 |
| 2 | 数据模型：四张表各自记什么 | 护栏规则、内容审核、数据策略、风险报告 | 4 节 |
| 3 | 字段与取值：枚举、默认值与自由值 | 自由字符串、受限枚举与默认值 | 3 节 |
| 4 | 写入侧规则：唯一性、校验与状态流转 | 唯一性、校验、状态流转、回传去重 | 4 节 |
| 5 | 对外接口：端点与变更管控落点 | 端点清单、搜索与分页、变更管控落点 | 3 节 |
| 6 | 权限：权限点码与角色覆盖 | 八个权限点码与五个内置角色的覆盖 | 2 节 |
| 7 | 控制台：这个域长什么样 | 四个页面、三个自定义弹窗、字典标签 | 3 节 |
| 8 | 跨域耦合：外键、配置快照与版本号 | 外键、配置快照与版本号 | 2 节 |
| 9 | 边界：刻意不管什么、已知限制与反直觉之处 | 刻意不管什么、已知限制、反直觉之处 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  A["1 链路位置与跨域连接"] --> B["2 四张表记什么"]
  B --> C["3 字段取值与默认值"]
  C --> D["4 写入侧规则"]
  D --> E["5 端点与变更管控落点"]
  E --> F["6 权限点与角色"]
  F --> G["7 控制台页面与弹窗"]
  G --> H["8 外键与配置快照"]
  H --> I["9 边界与不显然的事实"]
```

## 1. 这个域在链路上管哪一段

### 1.1 域的边界：往下发一道关卡，往上收一条结论

这个域里的事情可以按「谁执行」分成两半。一半有执行方，一半只有登记。

| 动作 | 谁发起 | 落在哪 | 谁执行 |
| --- | --- | --- | --- |
| 声明关卡 | 管理员在控制台填规则 | `guardrail_rules` | 数据面读到快照后判定 |
| 记录判定结论 | 数据面判定之后回传 | `content_reviews` | 数据面 |
| 给出人工结论 | 安全负责人在控制台复核 | `content_reviews` 的状态字段 | 控制面 |
| 登记合规要求 | 合规负责人手工录入 | `data_policies` | 没有执行方 |
| 登记评估报告 | 安全负责人手工录入 | `risk_reports` | 没有生成方 |

前两行动作构成一对往返：规则沿配置快照向下走，判定结论沿内部接口向上回。中间那一步是纯控制面操作，改的是数据面早已写好的那一行。最后两行读写都发生在控制面内部，谁去落实、什么时候落实，代码里没有对应的东西。

判断这个域管到哪儿，看一件事就够：控制面里没有任何一处代码拿一次调用去比对规则。护栏规则的判定发生在数据面进程内，控制面负责把规则写清楚再送过去。

### 1.2 它从哪些域取数，往哪些域写

这个域只有五处具体的连接。

| 连接 | 方向 | 具体形态 |
| --- | --- | --- |
| 虚拟模型挂护栏规则 | 本域 → 模型资源域 | `virtual_models.guardrail_rule_id` 指向 `guardrail_rules.id` |
| 审核记录指向厂商与模型 | 模型资源域 → 本域 | `content_reviews.provider_id` 与 `content_reviews.model_id` |
| 复核人指向成员 | 组织与账户域 → 本域 | `content_reviews.reviewer_id` |
| 命中转站内通知 | 本域 → 运营支持域 | `notifications` 落库，`category` 为 `security`，`source_type` 为 `content_review` |
| 护栏规则进配置快照 | 本域 → 数据面 | `/internal/gateway-config` 的 `organizations[].guardrail_rules` |

数据面回传的用量链路不经过这个域。用量与成本走 `/internal/usage`，落到观测与成本域的账本表上。护栏命中不产生用量行，被它拦下的那次调用在用量侧是另一条独立的事实在记账。

护栏规则与虚拟模型之间的引用是单向的。`virtual_models` 知道自己带哪道关卡，护栏规则这一侧不知道自己被哪些虚拟模型用了。

### 1.3 一次典型操作在这个域里经过什么

从管理员填一条规则到人工给出结论，中间跨过控制面与数据面两个进程，六步。

```mermaid
flowchart LR
  A["管理员建规则\nguardrail_rules"] --> B["快照版本号前进\n六张表 max updated_at"]
  B --> C["数据面拉取\nGET /internal/gateway-config"]
  C --> D["数据面判定\n输入与输出两侧"]
  D --> E["结论回传\nPOST /internal/content-reviews"]
  E --> F["落 content_reviews\npending 或 auto"]
  F --> G["人工复核\napproved 或 rejected"]
```

第 2 步里版本号不是自增计数器，而是六张参与下发表的表取 `updated_at` 的最大值算出来的。护栏规则是这六张之一，所以改一条规则就会推进版本号；`data_policies` 不在这六张里，改策略不会让数据面重新拉取。

第 4 步的判定口径完全由数据面决定，控制面既不参与匹配，也拿不到命中了多少次的统计。要回答「这条规则拦了多少次」，只能反过来数回传进来的审核记录。

第 6 步只有 `pending` 状态的记录能处理。数据面判定为自动放行的记录写的是 `auto`，控制台上看得到，但处理按钮对它无效。

## 2. 数据模型：四张表各自记什么

### 2.1 护栏规则：一份要被下发的关卡声明

`guardrail_rules` 记的是「遇到什么、按什么方式处理」，不记命中结果。

| 字段 | 类型 | 约束与默认值 | 记的是什么 |
| --- | --- | --- | --- |
| `id` | String(36) | UUID 主键 | 规则标识 |
| `organization_id` | String(36) | 可空，带索引 | 租户键 |
| `name` | String(128) | 非空 | 人看的名字 |
| `code` | String(128) | 非空 | 机器读的编码 |
| `rule_type` | String(32) | 非空，自由字符串 | 规则类别 |
| `scope` | String(16) | 非空，默认 `both` | 作用在输入侧还是输出侧 |
| `pattern` | JSON | 可空，字典 | 匹配形状 |
| `action` | String(16) | 非空，默认 `warn` | 命中之后做什么 |
| `severity` | String(16) | 非空，默认 `warning` | 严重级别 |
| `priority` | Integer | 非空，默认 `0` | 预留的排序位 |
| `status` | String(16) | 非空，默认 `active` | 规则状态 |
| `description` | Text | 可空 | 说明 |

写它的只有控制台，权限点是 `security:guardrail:write`。表里没有命中次数、没有命中时间、没有被哪次调用触发过——命中记录落在另一张表上。

### 2.2 内容审核：一条判定结论加一个人的结论

`content_reviews` 一行里装着两段信息：数据面判出来的结果，和控制面后来补的人工结论。

| 字段 | 类型 | 约束与默认值 | 谁写它 |
| --- | --- | --- | --- |
| `id` | String(36) | UUID 主键 | 系统 |
| `organization_id` | String(36) | 可空，带索引 | 数据面 |
| `source_type` | String(32) | 非空，默认 `prompt` | 数据面 |
| `source_id` | String(64) | 可空 | 数据面 |
| `request_id` | String(64) | 可空，带索引 | 数据面 |
| `stage` | String(16) | 非空，默认 `pre` | 数据面 |
| `provider_id` | String(36) | 指向 `providers.id`，可空 | 数据面 |
| `model_id` | String(36) | 指向 `models.id`，可空 | 数据面 |
| `risk_category` | String(64) | 可空，自由字符串 | 数据面 |
| `risk_level` | String(16) | 非空，默认 `low` | 数据面 |
| `matched_rules` | JSON | 可空，列表 | 数据面 |
| `action` | String(16) | 非空，默认 `pass` | 数据面 |
| `review_status` | String(16) | 非空，默认 `auto` | 数据面定 `pending` 或 `auto`，人工改 `approved` 或 `rejected` |
| `reviewer_id` | String(36) | 指向 `members.id`，可空 | 人工复核 |
| `reviewed_at` | DateTime(tz) | 可空 | 人工复核 |

表里没有被审核的内容本身。输入原文与输出原文都不入库，留下的只有判定结论与命中规则，争议时无法回看原文。

### 2.3 数据合规策略：一份要求的登记

`data_policies` 的字段读起来像一套可执行策略：脱敏字段、留存天数、备份开关与 cron、加密算法与密钥 ID。

| 字段 | 类型 | 约束与默认值 |
| --- | --- | --- |
| `name` | String(128) | 非空 |
| `policy_type` | String(32) | 非空，自由字符串 |
| `scope` | JSON | 可空，字典 |
| `mask_fields` | JSON | 可空，列表 |
| `retention_days` | Integer | 可空 |
| `backup_enabled` | Boolean | 非空，默认 `False` |
| `backup_cron` | String(64) | 可空 |
| `encryption_algorithm` | String(32) | 可空 |
| `encryption_key_id` | String(64) | 可空 |
| `status` | String(16) | 非空，默认 `active` |
| `description` | Text | 可空 |

这些字段没有执行方。`mask_fields`、`retention_days`、`backup_cron` 在后端代码里找不到业务使用点，`DataPolicy` 也不在配置快照里，不出现在任何一个 `/internal` 接口的返回中。写一条「个人信息脱敏策略」不会让任何一次调用被脱敏，也不会让任何一条日志在若干天后消失。

### 2.4 风险报告：一份待发布的结论

`risk_reports` 记的是一次评估的产出物。

| 字段 | 类型 | 约束与默认值 |
| --- | --- | --- |
| `report_name` | String(255) | 非空 |
| `report_type` | String(32) | 非空，自由字符串 |
| `period_start` | DateTime(tz) | 非空 |
| `period_end` | DateTime(tz) | 非空 |
| `risk_level` | String(16) | 非空，默认 `low` |
| `summary` | Text | 可空 |
| `findings` | JSON | 可空，列表 |
| `metrics` | JSON | 可空，字典 |
| `generated_by` | String(32) | 非空，默认 `system` |
| `status` | String(16) | 非空，默认 `draft` |
| `published_at` | DateTime(tz) | 可空 |
| `file_url` | String(512) | 可空 |

`findings` 与 `metrics` 是自由 JSON，平台不校验里面的形状，也不去核对 `metrics` 里的数字与用量账本是否对得上。`file_url` 指向一份已经存在的文件，平台不生成也不托管这份文件，它只是一个外链。

## 3. 字段与取值：枚举、默认值与自由值

### 3.1 护栏规则：三个自由字段、两个默认值、一个没人读的整数

控制面在这张表上只设了两道闸，其余字段写什么都能存。

| 字段 | 有无枚举约束 | 默认值 | 控制面在这一列上做什么 |
| --- | --- | --- | --- |
| `rule_type` | 无，自由字符串 | 无 | 不校验，随行下发 |
| `action` | 无，自由字符串 | `warn` | 不校验，随行下发 |
| `severity` | 无，自由字符串 | `warning` | 不校验，随行下发 |
| `scope` | 无 | `both` | 不校验，随行下发 |
| `pattern` | JSON 字典，无形状校验 | 无 | 不解析 |
| `priority` | 整数列 | `0` | 没有判定分支 |
| `status` | 更新时走 `ResourceStatus` 枚举 | `active` | 只校验取值 |
| `code` | 无 | 无 | 不查重 |

`ResourceStatus` 的五个取值是 `active`、`inactive`、`disabled`、`pending`、`archived`，校验只发生在更新接口上。创建接口不收 `status`，新规则一律落成 `active`。

`priority` 这一列值得单独说：它有类型、有默认值、有索引之外的普通整数身份，但代码里没有任何一处按它排序或比大小。同类规则冲突时先命中哪条，取决于数据面自己的实现。

### 3.2 内容审核：取值集中在两个字段，「高」是两个值的集合

| 字段 | 取值从哪来 | 默认值 |
| --- | --- | --- |
| `source_type` | 自由字符串，预置数据全是 `prompt` | `prompt` |
| `stage` | 自由字符串，预置数据有 `pre` 与 `post` | `pre` |
| `risk_level` | 自由字符串，界面字典给 `low` / `medium` / `high` / `critical` | `low` |
| `action` | 自由字符串，界面字典给 `pass` / `warn` / `block` / `mask` / `replace` | `pass` |
| `review_status` | 代码里写入 `pending` / `auto` / `approved` / `rejected` | `auto` |
| `risk_category` | 自由字符串 | 无 |
| `matched_rules` | JSON 列表 | 无 |

「高风险」不是 `risk_level` 的某一个取值，而是两个值的集合：`high` 与 `critical`。界面上有四档风险等级，`medium` 落在待人工之外，`critical` 落在之内。`action` 为 `block` 时，风险等级再低也转人工。这一条直接决定一条回传要不要惊动人。

`stage` 与 `source_type` 看着像枚举，其实不是，而且它们是回传去重键的组成部分。取值不统一会直接改变去重结果，见 4.4。

### 3.3 数据策略与风险报告：取值靠界面字典兜着

这两张表的取值自由，但界面上的下拉选项与预置数据用的是两组不同的词。

| 字段 | 界面提示的取值 | 预置数据里的取值 | 后端是否校验 |
| --- | --- | --- | --- |
| `data_policies.policy_type` | `masking` / `retention` / `backup` / `encryption` / `anonymization` | `masking` 与 `retention` | 不校验 |
| `risk_reports.report_type` | `compliance` / `security` / `risk` | `compliance` 与 `weekly` | 不校验 |
| `risk_reports.risk_level` | `low` / `medium` / `high` / `critical` | 无 | 不校验，默认 `low` |

两张表各有一个由动作驱动的字段：`data_policies.policy_type` 只在创建时给；`risk_reports.status` 的发布入口是 `publish` 动作，置 `published` 并写 `published_at`，发布前不校验当前状态。`risk_reports.generated_by` 的默认值是 `system`，而创建接口的入参里根本没有这个字段，所以这一列的实际取值只有一种。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 唯一性：四张表除了主键没有第二把锁

| 表 | 常被当成标识的字段 | 数据库里有没有唯一约束 |
| --- | --- | --- |
| `guardrail_rules` | `code` | 没有。表单上写着「全局唯一」，建表时没加约束 |
| `content_reviews` | `request_id` | 没有。它只是回传时的去重键之一 |
| `data_policies` | `name` | 没有 |
| `risk_reports` | `report_name` | 没有 |

护栏规则这条影响最直接。按 `code` 检索规则会拿到多条同名结果，数据面拿到的快照里这些规则各占一行，谁也不覆盖谁。`virtual_models.guardrail_rule_id` 指向的是行 ID 而不是 `code`，所以重复的 `code` 不会让外键指错对象。

内容审核那一行的 `request_id` 看上去像主键，其实不唯一。回传去重靠的是三个字段的组合，不是单字段。

### 4.2 校验：控制面在两个字段上设了闸

做过的校验只有这些：

| 校验 | 落点 | 覆盖范围 |
| --- | --- | --- |
| 非空与长度 | 数据库列约束 | 四张表的必填列与字符串上限 |
| 状态枚举 | `GuardrailRuleUpdate.status` | 仅护栏规则的更新接口，五个取值 |
| 不可改字段 | `DataPolicyUpdate` 不含 `policy_type` | 数据策略的更新接口 |
| 只读资源 | `content_reviews` 的 `CrudSpec` 只传读 schema | 不生成创建与更新路由 |

没有做的校验集中在护栏规则这条写入路径上：

| 没做的事 | 代码事实 |
| --- | --- |
| 不校验取值 | `rule_type`、`action`、`severity` 是自由字符串，写 `blockk` 也存得进去 |
| 不解析 `pattern` | 预置数据里的三种形状互不相同，后端不解释任何一种 |
| 不按 `priority` 排序 | 这列没有判定分支 |

### 4.3 状态流转：三条互不相干的状态机

| 资源 | 状态取值 | 谁能改 | 前置校验 |
| --- | --- | --- | --- |
| `guardrail_rules.status` | 五个 `ResourceStatus` 取值 | 控制台更新接口 | 有枚举校验 |
| `content_reviews.review_status` | `pending` / `auto` / `approved` / `rejected` | 数据面定前两个，人工定后两个 | 人工只能处理 `pending` |
| `risk_reports.status` | `draft` / `published` | 只有发布动作改 | 没有 |
| `data_policies.status` | 自由字符串 | 控制台更新接口 | 没有 |

人工复核写三列：`review_status` 改成结论、`reviewer_id` 记当前成员、`reviewed_at` 记当前 UTC 时间。请求体里的 `comment` 不进服务层签名，库里没有这一列。界面上复核弹窗有一个「处理备注」输入框，填了会随请求发出去，到服务层被丢掉。

`risk_reports` 的发布接口只做两件事：`status` 置为 `published`，`published_at` 记当前 UTC 时间。它没有状态前置校验，已经发布过的报告可以再发布一次，`published_at` 被覆盖成新的时间。

### 4.4 内容审核的写入路径：只有数据面能写

数据面把一批判定结果 POST 到 `/internal/content-reviews`，请求体是一个 `items` 数组，每项带 `organization_id`、`source_type`、`source_id`、`request_id`、`stage`、`provider_id`、`model_id`、`risk_category`、`risk_level`、`matched_rules`、`action`。

去重键是 `request_id` + `stage` + `source_type` 三个字段的组合，查询时附加未软删条件。`request_id` 为空时不去重：查重以空值匹配，命中的通常是自己刚写的那一行，所以代码在这个情况下跳过查重，每条都新增。一条不带请求 ID 的回传会留下一行重复记录。

转人工的判定只有一行：

```python
needs_review = action == "block" or risk_level in ("high", "critical")
review_status = "pending" if needs_review else "auto"
```

```mermaid
sequenceDiagram
  participant DP as 数据面
  participant API as "POST /internal/content-reviews"
  participant SVC as "ContentReviewService.ingest"
  participant DB as content_reviews
  participant NT as notifications
  DP->>API: 批量回传判定结果
  API->>SVC: items 数组
  SVC->>DB: 按 request_id 与 stage 与 source_type 查重
  alt 已存在
    SVC-->>API: duplicated 加一
  else 新记录
    SVC->>DB: 写入 review_status 与判定字段
    alt action 为 block 或 risk_level 属于 high 与 critical
      SVC->>NT: 通知持有 security:review:read 的成员
    end
  end
  API-->>DP: accepted 与 duplicated
```

命中后落一条站内通知：`category` 为 `security`，风险等级是 `critical` 时通知级别为 `critical`，其余为 `warning`，标题固定为「内容审核需要人工处理」，`source_type` 为 `content_review`，`source_id` 指向这条审核记录。收件人是所有持有 `security:review:read` 的活跃成员。

## 5. 对外接口：端点与变更管控落点

### 5.1 端点清单

`/api/v1/security` 下面有四个子路由，前缀统一是 `/security`。

| 方法 | 路径 | 权限点 | 说明 |
| --- | --- | --- | --- |
| GET | `/security/guardrail-rules` | `security:guardrail:read` | 列表，分页 |
| POST | `/security/guardrail-rules` | `security:guardrail:write` | 创建，返回 201 |
| PUT | `/security/guardrail-rules/{id}` | `security:guardrail:write` | 更新 |
| DELETE | `/security/guardrail-rules/{id}` | `security:guardrail:write` | 软删 |
| GET | `/security/content-reviews` | `security:review:read` | 列表，分页 |
| GET | `/security/content-reviews/{id}` | `security:review:read` | 详情 |
| DELETE | `/security/content-reviews/{id}` | `security:review:write` | 软删 |
| POST | `/security/content-reviews/{id}/review` | `security:review:write` | 人工复核 |
| GET | `/security/data-policies` | `security:data:read` | 列表，分页 |
| POST | `/security/data-policies` | `security:data:write` | 创建，返回 201 |
| PUT | `/security/data-policies/{id}` | `security:data:write` | 更新 |
| DELETE | `/security/data-policies/{id}` | `security:data:write` | 软删 |
| GET | `/security/risk-reports` | `security:risk:read` | 列表，分页 |
| POST | `/security/risk-reports` | `security:risk:write` | 创建，返回 201 |
| PUT | `/security/risk-reports/{id}` | `security:risk:write` | 更新 |
| DELETE | `/security/risk-reports/{id}` | `security:risk:write` | 软删 |
| POST | `/security/risk-reports/{id}/publish` | `security:risk:write` | 发布 |

内容审核只有读、删与复核三个动作。它的路由规格只传了读 schema，生成器因此不产出创建与更新路由——记录由数据面写进来，控制台这边只能看、只能判、只能删。架构文档把它写成 CRUD，与代码不符。

另外两个接口挂在内网前缀下，用 `X-Gateway-Token` 单独鉴权，不出现在对外 OpenAPI 文档里：

| 方法 | 路径 | 与本域的关系 |
| --- | --- | --- |
| POST | `/internal/content-reviews` | 接收数据面回传的判定结果，返回去重计数 |
| GET | `/internal/gateway-config?version=` | 下发 `organizations[].guardrail_rules` |

### 5.2 列表、搜索与分页的约定

四个资源的列表端点共用一套分页与排序参数：`page` 默认 1，`page_size` 默认 20，取值范围 1 到 200；`keyword` 对各资源的搜索字段做大小写不敏感的包含式模糊匹配；`sort` 写成 `字段:asc` 或 `字段:desc`，排序字段必须真实存在，否则报「不支持的排序字段」。响应体是 `items` / `total` / `page` / `page_size` 四项。

四个资源的搜索字段不一样，能过滤的东西也不同：

| 资源 | 搜索字段 | 按什么过滤 |
| --- | --- | --- |
| 护栏规则 | `name`、`code` | 名称与编码，多字段或 |
| 内容审核 | `request_id`、`risk_category` | 请求 ID 与风险类别，多字段或 |
| 数据合规策略 | `name` | 名称 |
| 风险报告 | `report_name` | 报告名 |

内容审核按 `risk_category` 过滤只能做子串匹配。风险类别是自由字符串，写法不统一就会漏：`pii` 与 `PII` 能互相命中，`personal_info` 则与前两者毫不相干。按类别统计命中量时，直接拉全量再在外部归组比在界面上筛更可靠。

### 5.3 变更管控在本域没有落点

四个资源的路由规格都没有设 `change_type`，因此它们不在默认的管控名单里。默认名单是 `route`、`quota`、`credential`、`apikey` 四项，路由规则与算力额度的修改与删除会被拦下来，要走「变更申请 → 审批 → 执行」，机制在[模块 08 · 变更与审计](/2026/12/27/hub-19-audit/)里。

这个域的护栏规则、数据策略、风险报告都能直接改。改完一条护栏规则，它会在下一次快照下发时生效——所以「撤回」不是撤销一次改动，而是再改一次。

这一域的写操作同样进审计轨迹，规则是写方法、状态码小于 400、路径以 `/api/v1` 开头。`/internal/content-reviews` 的路径不以 `/api/v1` 开头，数据面回传了多少条命中，控制台的审计日志里查不到。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的权限点

八条，四种资源各两条。

| 权限点 | 中文名 | 覆盖的动作 |
| --- | --- | --- |
| `security:guardrail:read` | 查看护栏规则 | 列表与详情 |
| `security:guardrail:write` | 编辑护栏规则 | 建、改、删 |
| `security:review:read` | 查看内容审核 | 列表与详情 |
| `security:review:write` | 处理内容审核 | 复核、删除审核记录 |
| `security:data:read` | 查看数据合规策略 | 列表与详情 |
| `security:data:write` | 编辑数据合规策略 | 建、改、删 |
| `security:risk:read` | 查看风险报告 | 列表与详情 |
| `security:risk:write` | 编辑风险报告 | 建、改、删、发布 |

删除与编辑共用一个 `write` 码。删一条审核记录要的是 `security:review:write`，而看审核列表要的是 `security:review:read`——内容审核这一行的权限划分因此和另外三个资源不同：能看的人不一定能删，能删的人一定也能看。

### 6.2 角色覆盖与超管旁路

| 角色 | 在本域的权限 | 来源 |
| --- | --- | --- |
| `platform_admin` 平台超管 | 全部八条，另外绕过权限校验 | 平台级角色直接放行 |
| `org_admin` 组织管理员 | 全部八条 | 展开全部权限点，只剔除 `org:organization:write` |
| `auditor` 审计员 | 四条 `read` | 先展开 `security:`、`audit:`、`observability:`，再剔除所有 `:write` 结尾的码 |
| `operator` 运营 | 无 | 展开的前缀里没有 `security:` |
| `member` 普通成员 | 无 | 只有 `overview:read`、`system:apikey:read`、`support:notification:read` |

运营角色看不到护栏规则，也看不到审核记录。这一条在跨域上还有连带影响：命中产生的站内通知收件人是全体持有 `security:review:read` 的活跃成员，运营不在其中，所以一条被拦下的调用不会自动流到运营手里。

## 7. 控制台：这个域长什么样

### 7.1 四个页面

菜单里「安全合规」这一组有四个子项。

| 菜单项 | 路由 | 页面组件 | 读权限 |
| --- | --- | --- | --- |
| 护栏规则 | `/security/guardrails` | `GuardrailsView.vue` | `security:guardrail:read` |
| 内容审核 | `/security/content-reviews` | `ContentReviewsView.vue` | `security:review:read` |
| 数据合规策略 | `/security/data-policies` | `DataPoliciesView.vue` | `security:data:read` |
| 风险报告 | `/security/risk-reports` | `RiskReportsView.vue` | `security:risk:read` |

菜单项按读权限显示，写权限的判断在页面内部完成。护栏规则页的「新建护栏规则」按钮由 `security:guardrail:write` 控制显隐，内容审核页的「处理」行内按钮带同一个 `security:review:write` 的判断。风险报告页的「发布」行内按钮另有一层条件：只在 `status` 等于 `draft` 时出现。

### 7.2 表单弹窗：JSON 字段怎么编辑

通用表单弹窗处理不了 JSON 对象字段，这个域有三个页面各写了一套弹窗。

| 页面 | 弹窗 | 为什么不用通用表单 |
| --- | --- | --- |
| 护栏规则 | `ResourceFormDialog` | `pattern` 是 JSON 对象，编辑时要序列化成多行文本 |
| 数据合规策略 | `ResourceFormDialog` | `scope` 与 `mask_fields` 是 JSON |
| 内容审核 | `el-dialog` 自绘 | 复核要带上下文，不是表单提交 |

`ResourceFormDialog` 在通用 `FormDialog` 之上多做两件事：编辑态把 JSON 值序列化成带缩进的文本放进 textarea，提交时再交回 `FormDialog` 解析成对象。护栏规则页与数据策略页把通用表单的新建与编辑入口关掉（`creatable: false`、`editable: false`），改走页头按钮与行内「编辑」按钮。

内容审核的复核弹窗用 `el-descriptions` 展示四项上下文：请求 ID、风险类别、风险等级、命中规则。`matched_rules` 是列表，界面上用顿号连起来展示。结论是单选，只有「通过」与「驳回」两档。这个弹窗里的「处理备注」文本框提交时确实会带上 `comment` 字段，后端不收也不存。

### 7.3 字典给出的标签

前端的标签来自 `frontend/src/utils/dict.ts` 的几个字典，后端不返回中文标签。

| 字典 | 覆盖取值 | 用在哪一列 |
| --- | --- | --- |
| `GUARDRAIL_SCOPE_DICT` | `both`、`input`、`output`、`prompt`、`response` | 护栏规则的作用范围 |
| `SEVERITY_DICT` | `info`、`warning`、`critical` | 护栏规则的严重级别 |
| `RISK_LEVEL_DICT` | `low`、`medium`、`high`、`critical` | 内容审核与风险报告的风险等级 |
| `REVIEW_STATUS_DICT` | `pending`、`auto`、`approved`、`rejected` | 内容审核的审核状态 |
| `STATUS_DICT` | 通用状态机取值，含 `active`、`draft`、`published`、`block`、`warn`、`pass`、`mask`、`replace` | 命中动作、处置动作与资源状态 |

命中动作与处置动作共用 `STATUS_DICT`，没有各配一份字典。字典里没有的取值会原样显示，所以一条 `rule_type` 写成 `promt_injection` 的规则，列表里的规则类型列显示的就是 `promt_injection` 这串字符，不会变成中文。

`GUARDRAIL_SCOPE_DICT` 里 `prompt` 与 `response` 被映射成「仅输入」与「仅输出」，和 `input` / `output` 指向同义标签，但它们是四个不同的键，后端也不校验。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 出向与入向的外键

| 位置 | 方向 | 目标 |
| --- | --- | --- |
| `virtual_models.guardrail_rule_id` | 出向 | `guardrail_rules.id` |
| `content_reviews.provider_id` | 入向 | `providers.id` |
| `content_reviews.model_id` | 入向 | `models.id` |
| `content_reviews.reviewer_id` | 入向 | `members.id` |
| `notifications.source_type` 为 `content_review` | 出向 | `content_reviews.id` |

前三条决定了审核记录在界面上能显示什么：厂商与模型的名字靠这两个外键取回，没有它们就只有一串 ID。虚拟模型挂护栏规则的细节在[模块 02 · 模型资源](/2026/12/26/hub-13-catalog/)。

`notifications` 那一行不是数据库外键，是字符串约定加 `source_id` 的组合。通知挂在发起组织的 `organization_id` 下，收件人却是全局范围的——收件人查询只按权限点与成员状态过滤，没有组织条件，别的租户的成员也会收到，通知内容里带着请求 ID 与命中说明。

### 8.2 配置快照里的位置与版本号

护栏规则在配置快照里占一个位置：`GET /internal/gateway-config?version=` 返回的结构中，每个组织下面有一个 `guardrail_rules` 数组，元素是这张表的完整行序列化。

版本号取六张参与下发表的表（`routes`、`virtual_models`、`rate_limit_rules`、`quotas`、`guardrail_rules`、`fallback_policies`）的 `updated_at` 最大值，算出来的是一个时间戳而不是自增计数器。护栏规则在其中，所以改一条规则就会让版本号前进；`data_policies` 不在其中，改一条数据策略，版本号不动，数据面也不会重新拉取。

控制面没有第二条通往数据面的路。规则要生效，只能靠快照下发这一条，这决定了护栏规则的修改是立即生效的：保存之后下一次拉取就带上新规则，没有灰度期，也没有回滚动作。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 判定一次调用是否命中规则 | 数据面网关引擎 | 控制面回答不了「这条规则拦了多少次」，命中统计只能从回传记录反推 |
| 执行脱敏、留存与备份 | 业务系统与数据库作业 | 平台无法证明合规要求已落实，策略页只是一份登记 |
| 生成风险报告 | 外部安全平台或人工 | 报告里的 `metrics` 与 `findings` 靠人填，与用量账本没有强绑定 |
| 保存被审核的原文 | 无人 | 审核记录只留结论与命中规则，争议时无法回看原文 |
| 校验规则的语义 | 数据面 | 写错的字段值不报错，要到数据面不认时才暴露 |

### 9.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 护栏字段无枚举校验 | `rule_type`、`action`、`severity` 可写入任意字符串 | 错值能存进库并下发，数据面不认时没有任何提示 |
| `priority` 没有消费方 | 规则顺序不由控制面决定 | 同类规则冲突时先命中哪条，看数据面实现 |
| 审核记录不能编辑 | 只有读、删与复核三个动作 | 元数据填错只能删除重建，没有订正入口 |
| 复核备注不落库 | `comment` 被服务层丢弃 | 复核依据不留痕，事后只看到结论与处理人 |
| 请求 ID 为空不去重 | 每条回传都新增一行 | 缺 `request_id` 的数据源会产生重复记录 |
| 通知收件人不按组织过滤 | 收件人来自全局权限点查询 | 跨组织的成员会收到别的租户的审核通知 |
| 报告发布无状态校验 | 已发布报告可重复发布 | `published_at` 会被覆盖，发布时间不可靠 |
| 数据策略不参与任何执行 | 字段无使用点、不在快照里 | 控制台上的合规承诺与线上行为可能长期不一致 |
| `generated_by` 无写入路径 | 该列实际取值只有 `system` | 无法区分报告由谁产出 |
| 本域不受变更管控 | 四个资源的更新与删除无审批关卡 | 改护栏规则立即进入下次下发，撤回要靠再改一次 |
| 内部回传不在审计轨迹 | `/internal/*` 路径不落审计行 | 数据面回传了多少命中，审计日志里查不到 |

### 9.3 代码里那些不显然的事实

架构文档在几个字段上写了括号枚举，代码与界面都不认这套值：

| 字段 | 文档写的 | 代码与界面的实际取值 |
| --- | --- | --- |
| `content_reviews.source_type` | `request` / `response` / `tool` | 默认 `prompt`，预置数据全是 `prompt`，自由字符串 |
| `content_reviews.stage` | `input` / `output` | `pre` 与 `post`，默认 `pre` |
| `content_reviews.risk_level` | `low` / `medium` / `high` | 默认 `low`，判为高的集合是 `high` 与 `critical` |
| `content_reviews.action` | `block` / `warn` / `review` / `pass` | `pass` / `warn` / `block` / `mask` / `replace`，没有 `review` |

前两项是去重键的组成部分，取值换了会直接改变去重结果：一条 `stage` 为 `input` 的回传与一条 `stage` 为 `pre` 的回传不会被判成重复，两条都入库。护栏规则与两张登记表的报告类型也有同样的偏差，文档里的 `topic`、`mask`、`backup`、`retention`、`anonymize`、`periodic`、`incident` 这些码在代码里一个都不存在。

租户边界在这条链路上有两处没有兜住：

| 位置 | 代码事实 | 后果 |
| --- | --- | --- |
| 内容审核入库 | 组织 ID 直接取回传项里的值，控制面不按调用方覆盖 | 数据面可以为任意组织写入审核记录 |
| 通知收件人查询 | 只按权限点与成员状态过滤，没有组织条件 | 收件人列表里可能有其他组织的成员 |

还有三处看着像有约束、实际没有：

| 地方 | 界面或文档的说法 | 代码事实 |
| --- | --- | --- |
| 护栏规则的 `code` | 表单提示写「全局唯一」 | 建表没有唯一约束，重复的 `code` 可以同时存在 |
| `pattern` 的形状 | 表单提示举例 `{"type":"regex","value":"^ignore previous"}` | 预置的三条规则用的是 `keywords`、`fields`、`tools` 三种键，没有正则 |
| `matched_rules` 的元素类型 | 回传入参声明为字典列表 | 列是 JSON 列表，预置数据写的是字符串列表 |

`pattern` 这一条值得记一笔：控制面不解析它，后端也没有任何代码按 `rule_type` 去选择匹配器，规则到底怎么命中完全由数据面决定。控制面这边即使存下一条 `action` 为 `block` 的规则，也无法确认数据面是否真的拦了。这套护栏为什么这样设计，另见[业务 10 · 安全合规与内容治理](/2026/12/25/hub-10-security-and-compliance/)。

# 模块 07 · 安全合规

> 安全合规域由四张表组成：护栏规则声明输入输出两侧的关卡，内容审核记录数据面回传的命中与人工复核结论，数据合规策略登记脱敏与留存要求，风险报告登记周期性的安全评估。这四类东西在控制面里都只做登记与流转，真正判定风险的是数据面，真正执行脱敏与留存的是业务系统。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 四个动作的落点、与相邻域的连接方式、读法 | 3 节 |
| 2 | 四张表的数据模型 | 字段、默认值、枚举约束、搜索字段 | 3 节 |
| 3 | 护栏规则 | 声明与下发的链路、控制面不做的三件事、pattern 的实际形状 | 3 节 |
| 4 | 内容审核 | 回传契约与去重键、转人工的判定、人工复核的语义 | 3 节 |
| 5 | 数据策略与风险报告 | 登记即止步的策略、报告的创建路径、发布动作 | 3 节 |
| 6 | 接口清单 | 业务端点、内部端点、快照里的护栏规则 | 2 节 |
| 7 | 权限点 | 八个权限点、五个内置角色的覆盖 | 2 节 |
| 8 | 控制台页面与交互 | 四个页面、三个自定义弹窗、字典与后端枚举 | 3 节 |
| 9 | 代码里那些不显然的事实 | 文档枚举偏差、跨租户的两处口子、外观约束 | 3 节 |
| 10 | 不做的事与已知限制 | 刻意不管什么、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  S1["1 域的落点\n四个动作分别写在哪张表"] --> S2["2 四张表\n字段与默认值"]
  S2 --> S3["3 护栏规则\n声明与下发"]
  S2 --> S4["4 内容审核\n回传与复核"]
  S2 --> S5["5 数据策略与风险报告\n登记与发布"]
  S3 --> S6["6 接口清单"]
  S4 --> S6
  S5 --> S6
  S6 --> S7["7 权限点"]
  S7 --> S8["8 控制台页面"]
  S8 --> S9["9 不显然的事实"]
  S9 --> S10["10 不做的事与限制"]
```

## 1. 这个域管什么

### 1.1 四个动作，四种落点

安全合规域不是一个「会拦请求」的模块。把它拆成四个动作，能看清每一步到底落在哪张表上、由谁执行。

| 动作 | 谁发起 | 落在哪 | 执行方 |
| --- | --- | --- | --- |
| 声明关卡 | 管理员在控制台填写规则 | `guardrail_rules` | 数据面读快照后判定 |
| 记录命中 | 数据面判定后回传 | `content_reviews` | 数据面 |
| 复核结论 | 安全负责人在控制台处理 | `content_reviews` 状态字段 | 控制面 |
| 登记要求与报告 | 合规或安全负责人手工录入 | `data_policies`、`risk_reports` | 无人执行 |

前两行动作在数据面和控制面之间形成一对：规则向下走，结论向上回。第三行动作完全在控制面内闭环。第四行动作没有任何执行方——`data_policies` 里的脱敏字段与留存天数不会被任何代码读取，`risk_reports` 也没有生成动作。

### 1.2 与相邻域的三处连接

这个域和别的域之间只有三处具体的连接，不是四条。

| 连接 | 方向 | 具体形态 |
| --- | --- | --- |
| 虚拟模型挂护栏规则 | 本域 → 模型资源域 | `virtual_models.guardrail_rule_id` 外键指向 `guardrail_rules.id` |
| 命中结论转站内通知 | 本域 → 运营支持域 | `notifications` 落库，`category` 为 `security`，`source_type` 为 `content_review` |
| 护栏规则进配置快照 | 本域 → 数据面 | `/internal/gateway-config` 的 `organizations[].guardrail_rules` |

数据面回传的用量链路不经过这个域的表。护栏命中不产生用量行，拦截掉的那次调用在用量侧是另一条独立的事实在记账。

### 1.3 顺着一条数据流读

```mermaid
flowchart LR
  A["管理员填规则\nguardrail_rules"] --> B["快照下发\nguardrail_rules"]
  B --> C["数据面判定\n输入与输出两侧"]
  C --> D["命中结论回传\nPOST /internal/content-reviews"]
  D --> E["content_reviews\npending 或 auto"]
  E --> F["人工复核\napproved 或 rejected"]
  G["合规手工登记\ndata_policies"] -.不参与判定.-> C
  H["安全手工登记\nrisk_reports"] -.不参与判定.-> C
```

虚线两条是登记类数据：它们与护栏判定之间没有代码路径。控制台上的策略页与报告页填得再细，也不会改变数据面的任何一次判断。

## 2. 四张表的数据模型

### 2.1 护栏规则与内容审核

两张表都是 `String` 自由文本撑起来的，没有一张用枚举列。

`guardrail_rules`：

| 字段 | 类型 | 约束与默认值 |
| --- | --- | --- |
| `id` | String(36) | UUID 主键 |
| `organization_id` | String(36) | 可空，带索引，租户键 |
| `name` | String(128) | 非空 |
| `code` | String(128) | 非空 |
| `rule_type` | String(32) | 非空，自由字符串 |
| `scope` | String(16) | 非空，默认 `both` |
| `pattern` | JSON | 可空，字典 |
| `action` | String(16) | 非空，默认 `warn` |
| `severity` | String(16) | 非空，默认 `warning` |
| `priority` | Integer | 非空，默认 `0` |
| `status` | String(16) | 非空，默认 `active` |
| `description` | Text | 可空 |

`content_reviews`：

| 字段 | 类型 | 约束与默认值 |
| --- | --- | --- |
| `id` | String(36) | UUID 主键 |
| `organization_id` | String(36) | 可空，带索引 |
| `source_type` | String(32) | 非空，代码默认 `prompt` |
| `source_id` | String(64) | 可空 |
| `request_id` | String(64) | 可空，带索引，去重键之一 |
| `stage` | String(16) | 非空，默认 `pre`，去重键之一 |
| `provider_id` | String(36) | 外键指向 `providers.id`，可空 |
| `model_id` | String(36) | 外键指向 `models.id`，可空 |
| `risk_category` | String(64) | 可空，自由字符串 |
| `risk_level` | String(16) | 非空，默认 `low` |
| `matched_rules` | JSON | 可空，列表 |
| `action` | String(16) | 非空，默认 `pass` |
| `review_status` | String(16) | 非空，默认 `auto` |
| `reviewer_id` | String(36) | 外键指向 `members.id`，可空 |
| `reviewed_at` | DateTime(tz) | 可空 |

两张表都继承 `UUIDMixin`、`TimestampMixin`、`TenantMixin`，并统一带 `is_deleted` 软删标记。

### 2.2 数据策略与风险报告

`data_policies`：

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

`risk_reports`：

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

`risk_reports` 的 `file_url` 指向一份已经存在的文件，平台不生成也不托管这份文件。

### 2.3 约束落在哪一层

字段的取值约束分三层，各层覆盖的字段不一样。

| 层 | 覆盖字段 | 约束方式 |
| --- | --- | --- |
| 数据库列 | 长度、可空性、布尔与整数类型 | Alembic 建表时定义，无 `CHECK` 约束，无枚举列 |
| Pydantic 入参 | `guardrail_rules.status` | `ResourceStatus` 枚举，取值 `active` / `inactive` / `disabled` / `pending` / `archived` |
| 不做校验 | `rule_type`、`action`、`severity`、`policy_type`、`report_type`、`content_reviews` 的全部状态字段 | 任意字符串都能写入 |

`GuardrailRuleCreate` 不收 `status`，只能创建时落默认的 `active`；`GuardrailRuleUpdate` 才带 `status` 且做枚举校验。`DataPolicyUpdate.status` 是普通字符串，不走 `ResourceStatus`。`RiskReportUpdate` 完全不含 `status`，报告状态只能由发布动作改写。

四个资源的搜索字段决定了控制台列表框能按什么过滤：

| 资源 | 搜索字段 |
| --- | --- |
| 护栏规则 | `name`、`code` |
| 内容审核 | `request_id`、`risk_category` |
| 数据合规策略 | `name` |
| 风险报告 | `report_name` |

内容审核的搜索走 `request_id` 与 `risk_category` 两个自由文本字段，意味着按风险类别筛选只能做前缀模糊匹配，类别拼写不统一就搜不到。

## 3. 护栏规则：声明了但不在这里执行

### 3.1 从控制台到数据面的这一段

规则写进库之后唯一的去向是配置快照。`GET /internal/gateway-config?version=` 返回的结构里，每个组织下面有一个 `guardrail_rules` 数组，元素是这张表的完整行序列化。

配置版本号由六张参与下发的表取 `updated_at` 最大值算出，护栏规则是其中之一。所以改一条护栏规则会推进版本号，数据面下次拉取会拿到新规则。`data_policies` 不在这六张表里，改策略不会触发数据面重新拉取。

这个设计的落点是：控制面没有第二条通往数据面的路。规则要生效，只能靠快照下发这一条。

### 3.2 控制面不做的三件事

护栏规则的写入路径上，代码没有对规则内容做任何判断。

| 不做的事 | 代码事实 |
| --- | --- |
| 不校验枚举 | `rule_type`、`action`、`severity` 都是自由字符串，写 `blockk` 也能存进去 |
| 不解析 `pattern` | `pattern` 是 JSON 列，存什么形状都不检查，种子里的三种形状互不相同 |
| 不按 `priority` 排序 | `priority` 是普通整数字段，代码里没有读它做判定的分支 |

规则是否命中、命中后做什么，全部由数据面根据自己理解的字段含义判断。控制面这边即使存了一条 `action` 为 `block` 的规则，也无法确认数据面是否真的拦了。

护栏规则与数据面的另一层关系是单向引用：`virtual_models.guardrail_rule_id` 指向一条护栏规则，说明这个对外服务名默认带这道关卡。引用也是单向的，护栏规则这一侧不知道自己被哪些虚拟模型使用。

### 3.3 pattern 的三种实际形状

仓库里预置的三条护栏规则给出了 `pattern` 的实际形状，每条一种，都不是正则。

| 规则 | `rule_type` | `pattern` | `action` | `scope` |
| --- | --- | --- | --- | --- |
| 敏感词拦截 | `keyword` | `{"keywords": ["身份证号", "银行卡密码", "内部密钥"]}` | `block` | `both` |
| PII 脱敏 | `pii` | `{"fields": ["email", "phone", "id_card"]}` | `mask` | `input` |
| 越权工具拦截 | `tool` | `{"tools": ["shell.exec", "file.write"]}` | `warn` | `both` |

三条规则的 `rule_type` 取值互不相同，也与控制台表单提示里写的 `prompt_injection` / `jailbreak` / `sensitive_word` / `pii` 不重合。控制台提示的是「常见取值」，预置数据用的是另一组词汇，两边都能存进同一个字段。

同一张表里 `scope` 的取值有五类：`both`、`input`、`output`，以及前端字典里另配的 `prompt` 与 `response` 两个同义标签。后两个是纯前端标签，落到库里就是 `prompt` 与 `response` 两个字符串，数据面是否认这两个值，控制面无从判断。

## 4. 内容审核：从数据面回传到人工复核

### 4.1 回传契约与去重键

数据面把一批审核结果 POST 到 `/internal/content-reviews`，请求体是一个 `items` 数组。每项的字段有 `organization_id`、`source_type`（默认 `prompt`）、`source_id`、`request_id`、`stage`（默认 `pre`）、`provider_id`、`model_id`、`risk_category`、`risk_level`（默认 `low`）、`matched_rules`、`action`（默认 `pass`）。

控制面返回 `{accepted, duplicated}` 两个计数。去重键是 `request_id + stage + source_type` 三个字段的组合，查询时附加 `is_deleted` 为假。

`request_id` 为空的记录不去重：去重查询以 `request_id` 等于空值匹配，命中的通常是自己刚写的那一行，代码因此在 `request_id` 为空时跳过查重，每条都新增。所以一条不带请求 ID 的回传会留下一行重复记录。

去重键的三个部分各管一件事：`request_id` 定位一次调用，`stage` 区分同一次调用的输入侧与输出侧，`source_type` 区分同一阶段的不同来源。

### 4.2 什么情况下转人工

```mermaid
sequenceDiagram
  participant DP as 数据面
  participant API as "POST /internal/content-reviews"
  participant SVC as ContentReviewService.ingest
  participant DB as content_reviews
  participant NT as notifications
  DP->>API: 批量回传审核结果
  API->>SVC: items
  SVC->>DB: 按 request_id + stage + source_type 查重
  alt 已存在
    SVC-->>API: duplicated 加一
  else 新记录
    SVC->>DB: 写入 review_status
    alt action 为 block 或 risk_level 属于 high 与 critical
      SVC->>NT: 通知持有 security:review:read 的成员
      NT-->>DP: 站内通知加渠道投递
    end
  end
  API-->>DP: accepted 与 duplicated
```

判定只有一行：

```python
needs_review = action == "block" or risk_level in ("high", "critical")
review_status = "pending" if needs_review else "auto"
```

被识别为「高」的集合是 `high` 与 `critical` 两个值。控制台的风险等级字典里有 `low` / `medium` / `high` / `critical` 四档，`medium` 落在待人工之外，`critical` 落在之内。

命中后生成一条站内通知：`category` 为 `security`，`risk_level` 是 `critical` 时通知级别为 `critical`，其余为 `warning`，标题固定为「内容审核需要人工处理」，`source_type` 为 `content_review`，`source_id` 指向这条审核记录。收件人是所有持有 `security:review:read` 权限点的成员。

通知只在记录有 `organization_id` 时发出。回传没有带组织 ID 的记录会入库，但不会惊动任何人。

### 4.3 人工复核的语义

复核动作是 `POST /security/content-reviews/{review_id}/review`，请求体是 `decision`（正则限定为 `approved` 或 `rejected`）加一个可选的 `comment`。

服务层的处理顺序：

| 步骤 | 行为 |
| --- | --- |
| 前置校验 | `review_status` 不是 `pending` 就抛 `BusinessError`，消息是「该记录不在待审核状态」 |
| 写结论 | `review_status` 改成 `decision` 的值 |
| 写处理人 | `reviewer_id` 记为当前成员 |
| 写时间 | `reviewed_at` 记为当前 UTC 时间 |
| 丢备注 | `comment` 不进签名，也不进库 |

备注被丢弃这一条影响两个界面。控制台的复核弹窗里有一个「处理备注」文本框，提交时确实会带上 `comment` 字段，但服务层不接这个参数，所以库里没有对应列，界面上也读不回处理说明。复核人写下的判断依据不留痕，留下的只有结论、处理人与时间。

状态只能从 `pending` 走到 `approved` 或 `rejected`，没有回退动作。误判一条记录，处理方式只能是改不了、删掉重收。

## 5. 数据策略与风险报告：登记与发布

### 5.1 数据合规策略停在登记

`data_policies` 的字段读起来像一套可执行的策略：`mask_fields` 列要脱敏的字段，`retention_days` 写留存天数，`backup_enabled` 与 `backup_cron` 配备份，`encryption_algorithm` 与 `encryption_key_id` 指定加密方式与密钥。

这些字段没有任何执行方。`mask_fields`、`retention_days`、`backup_cron` 在 `app/` 目录下没有任何业务使用点，`DataPolicy` 也不在配置快照里，不出现在任何一个 `/internal` 接口的返回中。

写一条「个人信息脱敏策略」不会让任何一次调用被脱敏，不会让任何一条日志在 180 天后消失，也不会让任何一份数据被备份。这些要求要靠业务系统、数据库作业或调度平台自己去落实，平台这边只留一份登记。

`policy_type` 在创建后不能改：`DataPolicyUpdate` 不含这个字段，前端表单也标成仅创建时可填。取值本身是自由字符串，前端提示 `masking` / `retention` / `backup` / `encryption` / `anonymization`，预置数据用了 `masking` 与 `retention`。

### 5.2 风险报告的创建路径

风险报告只能手工创建。`RiskReportCreate` 的入参是 `report_name`、`report_type`、`period_start`、`period_end`、`risk_level`、`summary`、`findings`、`metrics`、`file_url`，没有 `generated_by`，也没有 `status`。

`generated_by` 落在数据库默认值 `system` 上。控制面 API 创建的报告无法指定生成方，代码里也没有任何路径把某个成员写进这个字段，所以这个列的实际取值只有 `system` 一种。

`report_type` 同样只能创建时填，前端提示 `compliance` / `security` / `risk`，预置数据里出现的是 `compliance` 与 `weekly`。

报告内容由调用方填。`findings` 是列表，`metrics` 是字典，`summary` 是文本，都是 JSON 列里的自由结构，平台不校验里面的形状，也不去核对 `metrics` 里的数字与用量记录是否对得上。

### 5.3 发布动作

`POST /security/risk-reports/{report_id}/publish` 只做两件事：`status` 置为 `published`，`published_at` 记当前 UTC 时间。

没有前置状态校验。已经发布过的报告可以再次调用这个接口，`published_at` 被覆盖成新的时间，状态仍然是 `published`。唯一的门禁在前端：行内「发布」按钮的显示条件是 `status` 等于 `draft`，不是 `draft` 的报告看不到这个按钮。

接口本身没有生成报告的能力，`metrics` 里的数只能由人填或者由外部系统算好之后调创建接口写进来。

## 6. 接口清单

### 6.1 业务端点

`/api/v1/security` 下有四个子路由，前缀统一是 `/security`。

| 方法 | 路径 | 权限 | 说明 |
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

内容审核只有读、删与复核三个动作，没有创建也没有更新。它的 `CrudSpec` 只传了 `read_schema`，路由生成器因此不产出 POST 与 PUT 路由——记录由数据面写进来，控制台这边只能看、只能判、只能删。

四个资源都没有配 `change_type`，所以它们的 PUT 与 DELETE 不走变更管控的审批关卡。这个域的写操作在审计轨迹里是一行记录，没有事前审批。

### 6.2 内部端点与快照里的护栏规则

| 接口 | 鉴权 | 与本域的关系 |
| --- | --- | --- |
| `POST /internal/content-reviews` | `X-Gateway-Token` | 回传审核结果，幂等去重 |
| `GET /internal/gateway-config?version=` | `X-Gateway-Token` | 下发 `organizations[].guardrail_rules` |

内部接口的路由用 `include_in_schema=False` 挂载，不出现在对外 OpenAPI 文档里。`POST /internal/content-reviews` 的路径以 `/internal` 开头，不在审计留痕中间件的记录范围内——数据面回传了多少条命中，控制台的审计日志里查不到。

## 7. 权限点

### 7.1 八个权限点

安全合规域有八个权限点，四种资源各两个。

| 权限点 | 中文名 | 管什么 |
| --- | --- | --- |
| `security:guardrail:read` | 查看护栏规则 | 读护栏规则列表与详情 |
| `security:guardrail:write` | 编辑护栏规则 | 建、改、删护栏规则 |
| `security:review:read` | 查看内容审核 | 读审核记录列表与详情 |
| `security:review:write` | 处理内容审核 | 复核动作、删除审核记录 |
| `security:data:read` | 查看数据合规策略 | 读策略列表与详情 |
| `security:data:write` | 编辑数据合规策略 | 建、改、删策略 |
| `security:risk:read` | 查看风险报告 | 读报告列表与详情 |
| `security:risk:write` | 编辑风险报告 | 建、改、删报告，发布报告 |

删除操作的权限码与写操作共用一个 `write`。这一条让内容审核这一行的权限划分与其它三个资源不一样：删一条审核记录需要的是 `security:review:write`，而看列表需要 `security:review:read`。

### 7.2 五个内置角色里的覆盖

| 角色 | 在本域的权限 |
| --- | --- |
| `platform_admin` 平台超管 | 全部八个，另外绕过权限校验 |
| `org_admin` 组织管理员 | 全部八个 |
| `auditor` 审计员 | 四个 `read`，`write` 被过滤掉 |
| `operator` 运营 | 无 |
| `member` 普通成员 | 无 |

审计员角色先展开 `security:`、`audit:`、`observability:` 三个前缀，再剔除所有以 `:write` 结尾的码，结果对本域只剩四个只读码。运营角色展开的前缀里没有 `security:`，所以运营看不到护栏规则与审核记录。

## 8. 控制台页面与交互

### 8.1 四个页面

菜单里「安全合规」这一组有四个子项，路径与前端资源描述符里的 `path` 一致。

| 菜单项 | 路由 | 页面组件 | 读权限 |
| --- | --- | --- | --- |
| 护栏规则 | `/security/guardrails` | `GuardrailsView.vue` | `security:guardrail:read` |
| 内容审核 | `/security/content-reviews` | `ContentReviewsView.vue` | `security:review:read` |
| 数据合规策略 | `/security/data-policies` | `DataPoliciesView.vue` | `security:data:read` |
| 风险报告 | `/security/risk-reports` | `RiskReportsView.vue` | `security:risk:read` |

菜单项本身按读权限显示。写权限的判断在页内完成：护栏规则页的「新建护栏规则」按钮用 `hasPermission('security:guardrail:write')` 控制显隐，内容审核页的「处理」行内按钮带 `security:review:write` 权限声明。

### 8.2 三个自定义弹窗

通用表单弹窗处理不了 JSON 对象字段，所以这一域有三个页面各写了一套弹窗。

| 页面 | 弹窗 | 为什么不用通用表单 |
| --- | --- | --- |
| 护栏规则 | `ResourceFormDialog` | `pattern` 是 JSON 对象，编辑态要序列化成多行文本 |
| 数据合规策略 | `ResourceFormDialog` | `scope` 与 `mask_fields` 是 JSON |
| 内容审核 | `el-dialog` 自绘 | 复核要带上下文，不是表单提交 |

`ResourceFormDialog` 在通用 `FormDialog` 之上做两件事：编辑态把 JSON 值序列化成带缩进的文本放进 textarea，提交时再交回 `FormDialog` 解析成对象。护栏规则页与数据策略页都关掉了通用表单的新建与编辑入口（`creatable: false`、`editable: false`），改走页头按钮与行内「编辑」按钮。

内容审核的复核弹窗用 `el-descriptions` 展示四项上下文：请求 ID、风险类别、风险等级、命中规则。`matched_rules` 是列表，界面上用顿号连接后展示。结论用单选，只有「通过」与「驳回」两档。

复核弹窗里的「处理备注」文本框是这一域最典型的界面与后端不一致处：前端提交时带上 `comment`，后端不收也不存。

### 8.3 字典与后端枚举的关系

前端的标签来自 `frontend/src/utils/dict.ts` 的几个字典，后端不返回中文标签。

| 前端字典 | 覆盖取值 | 用在哪个列 |
| --- | --- | --- |
| `GUARDRAIL_SCOPE_DICT` | `both`、`input`、`output`、`prompt`、`response` | 护栏规则的作用范围 |
| `SEVERITY_DICT` | `info`、`warning`、`critical` | 护栏规则的严重级别 |
| `RISK_LEVEL_DICT` | `low`、`medium`、`high`、`critical` | 护栏规则之外的通用风险等级字典，用于内容审核的风险等级与风险报告的风险等级 |
| `REVIEW_STATUS_DICT` | `pending`、`auto`、`approved`、`rejected` | 内容审核的审核状态 |
| `STATUS_DICT` | 通用状态机取值，含 `active`、`draft`、`published`、`block`、`warn`、`pass`、`mask`、`replace` 等 | 命中动作、处置动作、资源状态 |

命中动作与处置动作都挂在 `STATUS_DICT` 上，而不是各自一份字典。`dictItem` 遇到字典里没有的取值会原样显示字符串，所以一条 `rule_type` 写成 `promt_injection` 的规则，在列表里的规则类型列就显示 `promt_injection` 而不是中文。

`GUARDRAIL_SCOPE_DICT` 是这一域唯一自带的字典。`prompt` 与 `response` 在里面被映射成「仅输入」与「仅输出」，与 `input` / `output` 指向同义标签，但它们是四个不同的键。

## 9. 代码里那些不显然的事实

### 9.1 文档里的括号枚举与代码不一致

架构文档在 `content_reviews` 的四个字段上写了括号枚举，代码与前端都不认这套值。

| 字段 | 文档写的 | 代码与前端的实际取值 |
| --- | --- | --- |
| `source_type` | `request` / `response` / `tool` | `prompt` 为默认值，预置数据全为 `prompt`，是自由字符串 |
| `stage` | `input` / `output` | `pre` 与 `post`，默认 `pre` |
| `risk_level` | `low` / `medium` / `high` | `low` 为默认值，判定为高的集合是 `high` 与 `critical` |
| `action` | `block` / `warn` / `review` / `pass` | `pass` / `warn` / `block` / `mask` / `replace`，没有 `review` |

四组取值都不能按文档读。`source_type` 与 `stage` 是去重键的一部分，取值不同会直接改变去重结果：一条 `stage` 为 `input` 的回传与一条 `stage` 为 `pre` 的回传不会被判成重复。

护栏规则与数据策略的报告类型也有同样的偏差，文档写的 `topic`、`mask`、`backup`、`retention`、`anonymize`、`periodic`、`incident` 这些码在代码里都不存在。

### 9.2 跨租户的两处口子

回传与通知这两条路径上，租户边界都不是由控制面兜住的。

| 位置 | 代码事实 | 后果 |
| --- | --- | --- |
| `ContentReviewService.ingest` | 组织 ID 直接取回传项里的 `organization_id`，控制面不按调用方的组织覆盖 | 数据面可以为任意组织写入审核记录 |
| `NotificationService.member_ids_with_permission` | 查询只按权限点与成员状态过滤，没有 `organization_id` 条件 | 收件人列表可能包含其他组织的成员 |

第二条的影响面更直接：一条命中拦截的审核记录会向所有持有 `security:review:read` 的活跃成员发通知，跨组织的成员也会收到，通知里带着请求 ID 与命中说明。站内通知行本身挂在发起组织的 `organization_id` 下，收件人却是全局范围的。

这两处口子与「数据面不得直连业务数据库」那条约束不冲突——数据面仍然只通过 `/internal` 接口写，而接口本身没有替它做租户校验。

### 9.3 三处看起来有约束、实际没有

| 地方 | 界面或文档的说法 | 代码事实 |
| --- | --- | --- |
| 护栏规则的 `code` | 表单提示写「全局唯一」 | 建表没有唯一约束，重复的 `code` 可以同时存在 |
| `pattern` 的形状 | 表单提示举例 `{"type":"regex","value":"^ignore previous"}` | 预置的三条规则用的是 `keywords`、`fields`、`tools` 三种键，没有正则 |
| `matched_rules` 的元素类型 | 回传入参声明为 `list[dict]` | 列是 JSON，存的是列表；预置数据写的是字符串列表，不是字典 |

`code` 这条影响不小。`virtual_models.guardrail_rule_id` 指向的是行 ID 而不是 `code`，所以重复的 `code` 不会让外键指错对象；但按 `code` 检索规则的人会拿到多条同名结果，而数据面拿到的快照里每条规则都是独立的一行。

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 判定请求是否命中规则 | 数据面网关引擎 | 控制面无法回答「这条规则拦了多少次」，命中统计要靠回传记录反推 |
| 执行脱敏、留存与备份 | 业务系统与数据库作业 | 平台无法证明合规要求已落实，策略页只是一份登记 |
| 生成风险报告 | 外部安全平台或人工 | 报告里的 `metrics` 与 `findings` 靠人填，与用量账本无强绑定 |
| 保存被审核的原文 | 无 | 审核记录只留判定结论与命中规则，不留内容本身，争议时无法回看原文 |
| 规则的语义校验 | 数据面 | 写错的字段值不会报错，要到数据面不认时才暴露 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 护栏字段无枚举校验 | `rule_type`、`action`、`severity` 可写入任意字符串 | 错值能存进库并下发，数据面不认时不会有任何提示 |
| `priority` 无消费方 | 规则顺序不由控制面决定 | 同类规则冲突时先命中哪条，看数据面实现 |
| 审核记录不能编辑 | 只有读、删与复核三个动作 | 元数据填错只能删除重建，没有订正入口 |
| 复核备注不落库 | `comment` 被服务层丢弃 | 复核依据不留痕，事后只能看到结论与处理人 |
| 请求 ID 为空不去重 | 每条回传都新增一行 | 缺 `request_id` 的数据源会产生重复记录 |
| 通知收件人不按组织过滤 | 收件人来自全局权限点查询 | 跨组织成员会收到别的租户的审核通知 |
| 报告发布无状态校验 | 已发布报告可重复发布 | `published_at` 会被覆盖，发布时间不可靠 |
| 数据策略不参与任何执行 | 字段无使用点、不在快照里 | 控制台上的合规承诺与线上行为可能长期不一致 |
| `generated_by` 无写入路径 | 该列实际取值只有 `system` | 无法区分报告由谁产出 |
| 安全域不受变更管控 | 四个资源的 PUT 与 DELETE 无审批关卡 | 改护栏规则立即进入下次下发，撤回要靠再改一次 |
| 内部回传不在审计轨迹 | `/internal/*` 路径不落审计行 | 数据面回传了多少命中，审计日志里查不到 |

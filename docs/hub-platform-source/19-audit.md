# 模块 08 · 变更与审计

> 变更与审计域只有两张表。`audit_logs` 记下每个写操作由谁发起、落在哪个资源上；`change_requests` 承接被关卡拒掉的改法，把登记、审批、执行与回滚串成一条链。前者由中间件在响应返回之后落行，后者靠申请单上的前后快照把改动写回目标表。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域在链路上管哪一段 | 事前关卡与事后留痕各自的位置、十个域怎样经过它 | 3 节 |
| 2 | 数据模型：两张表，各自记什么 | `audit_logs` 与 `change_requests` 的字段与写入者 | 3 节 |
| 3 | 字段与取值：枚举、默认值与自由值 | 状态字面量、变更类型、中间件推出来的字段 | 4 节 |
| 4 | 写入侧规则：唯一性、校验与状态流转 | 状态机的五个动作、快照落库的几道规则 | 4 节 |
| 5 | 对外接口：端点与变更管控落点 | 九个端点、分页约定、关卡的判断函数与三处调用点 | 3 节 |
| 6 | 权限：权限点码与角色覆盖 | 五个权限点与五个内置角色的分布 | 2 节 |
| 7 | 控制台：这个域长什么样 | 两个页面、行内动作与表单的创建态字段 | 3 节 |
| 8 | 跨域耦合：外键、配置快照与版本号 | 两个外键、多态目标指针、快照版本号的传导 | 3 节 |
| 9 | 边界：刻意不管什么、已知限制与反直觉之处 | 七项不做的事、八条限制、四处不显然的事实 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  R[模块 08 变更与审计] --> K0[0 目录]
  R --> K1[1 链路上管哪一段]
  R --> K2[2 数据模型]
  R --> K3[3 字段与取值]
  R --> K4[4 写入侧规则]
  R --> K5[5 对外接口]
  R --> K6[6 权限]
  R --> K7[7 控制台]
  R --> K8[8 跨域耦合]
  R --> K9[9 边界与限制]
  K1 --> K11[1.1 域的边界]
  K1 --> K12[1.2 从哪些域取数]
  K1 --> K13[1.3 一次典型操作]
  K2 --> K21[2.1 audit_logs]
  K2 --> K22[2.2 change_requests]
  K2 --> K23[2.3 取用约定]
  K3 --> K31[3.1 status 的六个字面量]
  K3 --> K32[3.2 change_type 的取值]
  K3 --> K33[3.3 中间件推出的字段]
  K3 --> K34[3.4 恒为空的四列]
  K4 --> K41[4.1 状态机]
  K4 --> K42[4.2 动作的前置条件]
  K4 --> K43[4.3 快照落库]
  K4 --> K44[4.4 目标行与审计行]
  K5 --> K51[5.1 九个端点]
  K5 --> K52[5.2 检索与分页]
  K5 --> K53[5.3 关卡的三处调用点]
  K6 --> K61[6.1 五个权限点]
  K6 --> K62[6.2 角色覆盖]
  K7 --> K71[7.1 两个页面]
  K7 --> K72[7.2 行内动作]
  K7 --> K73[7.3 表单约定]
  K8 --> K81[8.1 外键]
  K8 --> K82[8.2 配置快照与版本号]
  K8 --> K83[8.3 两条链没有关联]
  K9 --> K91[9.1 刻意不管]
  K9 --> K92[9.2 已知限制]
  K9 --> K93[9.3 不显然的事实]
```

## 1. 这个域在链路上管哪一段

### 1.1 域的边界

一次写请求进到控制面，会经过两个与本域有关的位置：业务代码之前有一道关卡，业务代码之后有一行留痕。

| 机制 | 落在哪段代码 | 能不能关掉 | 产物 |
| --- | --- | --- | --- |
| 变更管控关卡 | `app/api/v1/crud.py` 里的 `assert_not_under_change_control` | 能，`CHANGE_APPROVAL_RESOURCES` 置空即整体关闭 | 一条业务错误，不落库 |
| 变更申请流程 | `app/api/v1/audit.py` 下的一组端点 | 不能 | 申请单、状态流转、前后快照 |
| 审计留痕 | `app/middleware/audit.py` 里的 `AuditTrailMiddleware` | 不能 | 每个成功写操作一行 `audit_logs` |

关卡处理的是还没落库的改动，留痕处理的是已经完成的写操作。两者只有一处相连：关卡拒绝的那些请求状态码是 400，审计中间件不写状态码不小于 400 的请求，所以被拒的修改不会在审计日志里留下行。想查「谁试过改这条路由」，得去应用日志里找。

被拒的改法也不会自动变成申请单。开发者要自己到变更申请页登记一条，填上目标对象与前后快照，再走审批。申请单里的快照有两个用处：执行时按 `after_snapshot` 覆盖目标行的字段，回滚时按 `before_snapshot` 写回去。它不是备注，回滚这条路只认这份快照。

### 1.2 它从哪些域取数，往哪些域写

本域不持有任何业务配置。两张表里的行都由别处的动作产生。

| 方向 | 从哪来 | 到哪去 |
| --- | --- | --- |
| 入向 · 留痕 | 十个业务域所有 `POST` / `PUT` / `PATCH` / `DELETE`，成功响应返回后由中间件写一行 | 本域的 `audit_logs` |
| 入向 · 登记 | 使用者在变更申请端点上提交申请 | 本域的 `change_requests` |
| 出向 · 执行 | `apply` 与 `revert` 按 `change_type` 改别的域的表 | `routes` / `quotas` / `api_keys` / `provider_credentials` / `plans` |
| 出向 · 引用 | `applicant_id` 与 `approver_id` 指向成员表 | `members` |

变更申请能自动执行的目标共五个，分属五个模块：

| `change_type` | 目标表 | 归属模块 |
| --- | --- | --- |
| `route` | `routes` | [模块 03 · 路由策略](/2026/12/26/hub-14-routing/) |
| `quota` | `quotas` | [模块 04 · 流量管控](/2026/12/26/hub-15-traffic/) |
| `apikey` | `api_keys` | [模块 10 · 平台设置](/2026/12/27/hub-21-platform-settings/) |
| `credential` | `provider_credentials` | [模块 02 · 模型资源](/2026/12/26/hub-13-catalog/) |
| `plan` | `plans` | [模块 09 · 组织与账户](/2026/12/27/hub-20-organization-and-account/) |

写目标行的事务边界落在服务层，本域只提供流程与快照，不复制各域的字段规则。快照里能写哪些字段不由本域决定，由目标表的列决定，第 4 章会讲清这条边界具体怎么走。

### 1.3 一次典型操作在这个域里经过什么

以「改一条路由规则的流量权重」为例：

```mermaid
sequenceDiagram
  participant U as 平台管理员
  participant R as 路由策略域
  participant G as 变更管控关卡
  participant A as 变更与审计域
  participant C as 配置快照接口
  participant S as 数据面
  U->>R: PUT /api/v1/routing/routes/{id}
  R->>G: 查 change_type 是否在管控名单
  G-->>U: HTTP 400 受变更管控
  U->>A: POST /api/v1/audit/change-requests
  A-->>U: 201 status=pending
  U->>A: POST /api/v1/audit/change-requests/{id}/approve
  A->>A: status=approved 记 approver_id
  U->>A: POST /api/v1/audit/change-requests/{id}/apply
  A->>R: 按 after_snapshot 覆盖目标行字段
  A->>A: status=applied 记 applied_at
  S->>C: GET /internal/gateway-config
  C-->>S: 含新 routes 的配置快照
```

这条链上有三处值得记住。关卡只在改与删时出现，创建一条路由不经过它；执行动作写的是控制面的数据库行，配置快照是数据面另外拉取的，两者之间有一段延迟；申请单上的 `applicant_id` 与 `approver_id` 只存在于 `change_requests`，审计日志里没有这两列。

审批与执行可以是两个人，也可以是同一个人——代码不检查提交人是不是审批人。这一层的取舍留给业务篇的[业务 11 · 变更管控与审计追溯](/2026/12/25/hub-11-change-control-and-audit/)去讲。

## 2. 数据模型：两张表，各自记什么

### 2.1 `audit_logs`：写操作发生过的事实

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | String(36) | UUID4 主键 |
| `organization_id` | String(36) 可空 | 租户隔离键，索引 |
| `actor_type` | String(32) 非空 | 运行时只有 `member` 与 `anonymous` |
| `actor_id` | String(36) 可空 | 操作者成员 ID |
| `action` | String(64) 非空，索引 | 资源类型加动词拼出 |
| `resource_type` | String(64) 非空 | 资源类型，取自路径第二段 |
| `resource_id` | String(36) 可空 | 目标对象 ID，取自路径第三段 |
| `method` | String(16) 可空 | HTTP 方法 |
| `path` | String(512) 可空 | 完整请求路径 |
| `ip` | String(64) 可空 | 来源 IP |
| `user_agent` | String(512) 可空 | 浏览器标识 |
| `request_id` | String(64) 可空，索引 | 与访问日志、响应体里的同一个值 |
| `before` | JSON 可空 | 变更前值，运行时恒为 `NULL` |
| `after` | JSON 可空 | 变更后值，运行时恒为 `NULL` |
| `result` | String(16) 非空，默认 `success` | 运行时只有 `success` |
| `error_message` | Text 可空 | 运行时恒为 `NULL` |

表继承 UUID 主键、时间戳与租户键三组混入，另外从声明式基类继承统一的软删标记 `is_deleted`。这张表没有对外的写入口：审计日志只有列表端点，中间件写行时调的 `record` 方法没有路由挂载。

这张表能回答的问题是「谁在什么时候对哪个资源做了什么操作」：操作人、取哪个路径、方法、来源 IP、目标对象 ID 都在。回答不了的是「改之前那行的值是什么」与「这次为什么失败」——对应的两列在运行时始终是空的，第 3 章会给出原因。

### 2.2 `change_requests`：一次改动申请

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | String(36) | UUID4 主键 |
| `organization_id` | String(36) 可空 | 租户隔离键，索引 |
| `change_type` | String(32) 非空 | 目标类型，决定执行时写哪张表 |
| `title` | String(255) 非空 | 申请标题 |
| `reason` | Text 可空 | 变更原因，同时承载审批与驳回意见 |
| `resource_type` | String(64) 可空 | 给人看的资源描述，不参与执行判定 |
| `resource_id` | String(36) 可空 | 变更目标的对象 ID |
| `before_snapshot` | JSON 可空 | 变更前快照，回滚时写回 |
| `after_snapshot` | JSON 可空 | 变更后快照，执行时写回 |
| `status` | String(16) 非空，默认 `draft` | 状态流转字段 |
| `applicant_id` | String(36) 非空，外键 `members.id` | 申请人 |
| `approver_id` | String(36) 可空，外键 `members.id` | 审批人 |
| `applied_at` | DateTime(tz) 可空 | 执行时间 |
| `reverted_at` | DateTime(tz) 可空 | 回滚时间 |

`applicant_id` 来自服务端的会话，不接受请求体传入：`ChangeRequestCreate` 里没有这个字段，提交时由服务层补上。

`resource_type` 与 `resource_id` 里只有后者参与执行判定。改哪张表由 `change_type` 决定，改哪一行由 `resource_id` 决定，`resource_type` 是填给人看的。填错 `resource_type` 不会让执行失败，但会让列表页上的资源类型列与实际目标对不上。

审批意见与驳回意见都拼进 `reason` 列，格式是原文后面接一行「审批意见：…」或「驳回意见：…」。表里没有单独的审批意见列。

### 2.3 两表共用的取用约定

| 约定 | `audit_logs` | `change_requests` |
| --- | --- | --- |
| 检索字段 | `action` / `resource_type` / `resource_id` | `title` / `change_type` |
| 关键字匹配 | 三列任意一列命中 `ilike %kw%` 即可 | 两列任意一列命中即可 |
| 默认排序 | `created_at` 倒序 | `created_at` 倒序 |
| 分页 | `page` / `page_size` / `keyword` / `sort` | 同左 |
| 软删 | 继承 `is_deleted`，查询时过滤 | 同左 |
| 租户过滤 | 按会话里的组织过滤，超管可跨租户 | 同左 |

两个列表的检索字段不同，控制台上两个页面的搜索框占位文字也各不相同：审计日志页写「搜索操作 / 资源类型」，变更申请页写「搜索标题 / 变更类型」。想按目标对象 ID 找一条变更申请，搜索框帮不上忙，只能按标题或变更类型筛。

## 3. 字段与取值：枚举、默认值与自由值

### 3.1 `status` 的六个字面量与五个可达状态

`change_requests.status` 的取值来自 `app/common/enums.py` 的 `ChangeRequestStatus`：`draft`、`pending`、`approved`、`rejected`、`applied`、`reverted`，共六个字面量。

| 字面量 | 含义 | 能不能到达 |
| --- | --- | --- |
| `draft` | 草稿 | 到不了，服务层建单时直接写 `pending` |
| `pending` | 待审批 | 能，`submit` 写入 |
| `approved` | 已审批 | 能，`approve` 写入 |
| `rejected` | 已驳回 | 能，`reject` 写入 |
| `applied` | 已执行 | 能，`apply` 写入 |
| `reverted` | 已回滚 | 能，`revert` 写入 |

字段声明的默认值是 `draft`，`submit` 的实现是 `repo.create(**data, applicant_id=applicant_id, status="pending")`，状态在建单时就被写死。`draft` 这个字面量在库里不会自然出现，除非有人绕过服务层直接写库。

`audit_logs` 侧没有状态字段。它的 `result` 列有默认值 `success`，中间件也是硬编码写 `success`，所以这一列没有第二种取值。

### 3.2 `change_type` 的取值与可执行目标

后端不校验这个字段。`ChangeRequestCreate.change_type` 是长度为 1 到 32 的自由字符串，前端下拉给的六项里有五项能被自动执行：

| 取值 | 前端标签 | 自动执行 | 目标表 |
| --- | --- | --- | --- |
| `route` | 路由规则 | 能 | `routes` |
| `quota` | 算力额度 | 能 | `quotas` |
| `apikey` | 访问密钥 | 能 | `api_keys` |
| `credential` | 厂商凭证 | 能 | `provider_credentials` |
| `plan` | 套餐 | 能 | `plans` |
| `other` | 其他（仅登记，需人工处理） | 不能 | 无 |

`other` 登记时不报错。执行到 `apply` 才抛业务错误「该变更类型不支持自动执行，请人工处理」，业务码 10002、HTTP 400。

`change_type` 与关卡配置项 `CHANGE_APPROVAL_RESOURCES` 是两份独立的名单。前者五个值是「哪些目标能被自动执行」，后者四个值是「哪些资源的改与删会被拦」。`plan` 在前者里却不在后者里，改套餐不需要申请，但套餐能通过变更申请被自动改——两份名单由两处代码维护，改一处不会同步另一处。

### 3.3 中间件推出来的字段

`AuditTrailMiddleware` 写一行审计记录要三个条件同时成立：

| 条件 | 判定 | 切掉了什么 |
| --- | --- | --- |
| 写方法 | `POST` / `PUT` / `PATCH` / `DELETE` | 全部读请求 |
| 成功 | 响应状态码小于 400 | 状态码 400 及以上的写请求 |
| 业务路径 | 请求路径以 `/api/v1` 开头 | `/internal/*` 与公开只读路径 |

中间件不读业务数据，所有字段都从请求本身推出来：

| 字段 | 推导规则 | 运行时取值 |
| --- | --- | --- |
| `resource_type` | 去掉 `/api/v1` 后按斜杠切分，取第二段 | `guardrail-rules`、`quotas`、`change-requests`、`api-keys` 等 |
| `action` | `resource_type` 加动词 | `guardrail-rules.create`、`quotas.update`、`change-requests.create` |
| `resource_id` | 路径第三段长度恰好 36 时才取 | 目标对象 ID，否则为空 |
| `actor_type` | 会话里有成员 ID 写 `member`，否则 `anonymous` | 二者之一 |
| `actor_id` | 会话里的成员 ID | 成员 ID 或空 |
| `method` / `path` | 直接取自请求 | 请求原值 |
| `ip` / `user_agent` | 请求的客户端地址与浏览器标识 | 请求原值 |
| `request_id` | 请求 ID 中间件写在请求状态上的值 | 与访问日志同一个值 |
| `organization_id` | 会话里的组织 ID | 未登录的写请求为空 |

动词映射固定成四对三：`POST` 对应 `create`，`PUT` 与 `PATCH` 对应 `update`，`DELETE` 对应 `delete`。

`resource_id` 的判定条件是长度硬编码 36，正好是 UUID 字符串的长度。路径第三段不是这个长度时这一列留空，审计行照样存在，只是少了指向具体对象的能力。

### 3.4 恒为空的四列

| 列 | 表里的类型 | 运行时 | 原因 |
| --- | --- | --- | --- |
| `before` | JSON 可空 | 恒为 `NULL` | 中间件不采集变更前的值 |
| `after` | JSON 可空 | 恒为 `NULL` | 中间件不采集变更后的值 |
| `result` | String(16) 非空 | 恒为 `success` | 中间件硬编码这个值 |
| `error_message` | Text 可空 | 恒为 `NULL` | 失败的请求压根不落行 |

上游 README 写的是「审计日志记录每一次变更的申请人、审批人、前后值与来源」。前三句不成立：申请人与审批人在 `change_requests` 上，不进审计日志；前后值两列没有采集代码。「来源」只剩来源 IP 与 User-Agent 两列。

`result` 只有一种取值还有一个副作用：控制台的审计日志页给这一列配了 `success` 与 `failure` 两个标签，`failure` 那个字典项永远不会被用到。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 状态机

```mermaid
stateDiagram-v2
    [*] --> pending: submit
    pending --> approved: approve
    pending --> rejected: reject
    approved --> applied: apply
    applied --> reverted: revert
    rejected --> [*]
    reverted --> [*]
```

流转是单向的，没有从 `rejected` 重新打开申请的路径，也没有从 `reverted` 回到 `approved` 的路径。一条申请被驳回，它的历史就停在那里；要再改一次，重新登记一条。

同一个目标可以连续登记多条申请，代码不检查有没有同类型同目标的待办申请在流转中。审核人看到的待办列表里可能躺着三条指向同一行路由的申请。

### 4.2 动作的前置条件与错误文案

| 动作 | 前置状态 | 写入的字段 | 前置不满足时的消息 |
| --- | --- | --- | --- |
| `submit` | 无 | 申请内容、`applicant_id`、`status=pending` | — |
| `approve` | `pending` | `status`、`approver_id`、`reason` | 仅待审批状态的申请可以审批 |
| `reject` | `pending` | `status`、`approver_id`、`reason` | 仅待审批状态的申请可以驳回 |
| `apply` | `approved` | 目标行字段、`status`、`applied_at` | 仅已审批的申请可以执行 |
| `revert` | `applied` | 目标行字段、`status`、`reverted_at` | 仅已执行的申请可以回滚 |

前四条消息都来自同一个异常类型 `BusinessError`，业务码 10002、HTTP 400。

执行阶段另有两条与状态无关的失败路径。`change_type` 不在可执行集合里、或者 `resource_id` 为空，抛「该变更类型不支持自动执行，请人工处理」；按 `resource_id` 找不到目标行，抛 `NotFoundError`「变更目标不存在」，业务码 10400、HTTP 404。

三个人在这条链上的分工：

| 角色 | 落在哪一列 | 来源 | 需要的权限点 |
| --- | --- | --- | --- |
| 申请人 | `applicant_id` | 服务端会话的成员 ID | `audit:change:write` |
| 审批人 | `approver_id` | 审批或驳回时写入 | `audit:change:approve` |
| 执行者 | 不记录 | — | `audit:change:apply` |

执行动作没有留下执行人的痕迹。能查到的是 `audit_logs` 里那条写操作行，它的 `actor_type` 是发起执行那个 HTTP 请求的人的成员身份，而这个人是谁要从审计日志的 `actor_id` 列反查。

### 4.3 快照落库

快照是一个 JSON 对象，键是目标表的列名。执行时逐个写到目标行上，回滚时把前快照逐个写回去。这是字段级覆盖，不是整行替换：快照里没有的列，目标行保持原值。

写入前有两道过滤。第一道是禁写清单，这几个键无论快照里写什么都不会落下去：

```python
_FORBIDDEN_FIELDS = frozenset(
    {"id", "organization_id", "is_deleted", "created_at", "updated_at", "secret_cipher"}
)
```

主键、租户键、软删标记与两个时间戳由平台自己管，快照无权覆盖。`secret_cipher` 在清单里，是因为凭证的密钥要走单独的加密通道。

第二道过滤是属性判定：快照的键必须在目标模型上真实存在，用的是 `hasattr`，不是列白名单。模型继承来的属性同样能通过判定，所以往快照里塞一个非列的属性名会被当成普通属性赋值上去。

厂商凭证的密钥是特例。代码给 `ProviderCredential` 单开一条分支：快照里若带 `secret` 键，就把这份明文重新加密写进 `secret_cipher`，同时用脱敏函数算出展示串写进 `key_prefix`。

```python
if isinstance(target, ProviderCredential) and "secret" in snapshot:
    plain = snapshot["secret"]
    target.secret_cipher = encrypt(plain)
    target.key_prefix = mask(plain, 4)
```

脱敏函数保留末尾四位。写进名为 `key_prefix` 的列里的内容是明文的末四位，不是前缀，列名与内容方向相反，看日志时容易读反。凭证模型本身没有 `secret` 列，明文密钥只存在于申请快照与用户的输入框里。

### 4.4 目标行与审计行的写入

执行与回滚共用一段写入逻辑：

| 环节 | 做法 | 后果 |
| --- | --- | --- |
| 取目标模型 | 由 `change_type` 在 `_TARGETS` 里查表 | 不在表里就报「不支持自动执行」 |
| 取目标行 | `session.get(model, resource_id)`，按主键直取 | 不叠加组织过滤条件，也不看软删标记 |
| 写字段 | 逐个 `setattr`，末了 `flush()` | 提交由 `apply` / `revert` 各自完成 |
| 空快照 | 直接 `return`，一个字段都不写 | 调用方照常推进状态、记时间戳 |

目标行按主键直取是本域与其它域在数据访问上的分界处。仓储层的常规读法会带上 `organization_id` 过滤与软删过滤，这里两样都没有，所以一个跨租户的 `resource_id` 也能命中目标行。

空快照的静默跳过值得单独记：状态会变成 `applied`，`applied_at` 会被记上，目标行一个字段都没变。排查「执行了却没生效」时，先看申请单里的 `after_snapshot` 是不是空对象。

审计行的写入走另一条路径：

| 环节 | 做法 |
| --- | --- |
| 会话 | 生产路径开独立会话，与业务事务解耦；测试里 `get_db` 被覆盖时复用请求会话 |
| 事务 | 写完单独 `commit` |
| 失败 | 捕获异常，只写日志，不阻断业务响应 |

独立会话的含义是业务事务回滚不回滚审计行。但因为失败请求不落行，这句话只对一半：成功的事务无论提交还是回滚，行都在；失败的事务压根没有行。写审计失败只记日志是有意的取舍，审计留痕不能反过来变成业务不可用的原因。

两张表都没有业务唯一约束。`audit_logs.request_id` 只是索引，同一个请求写两行不会报错；`change_requests` 没有幂等键，同一个人重复点「提交」会生成两条互相独立的申请。

## 5. 对外接口：端点与变更管控落点

### 5.1 九个端点

| 方法 | 路径 | 权限点 | 行为 |
| --- | --- | --- | --- |
| GET | `/api/v1/audit/logs` | `audit:log:read` | 分页审计日志，检索 `action` / `resource_type` / `resource_id` |
| GET | `/api/v1/audit/change-requests` | `audit:change:read` | 分页申请列表，检索 `title` / `change_type` |
| GET | `/api/v1/audit/change-requests/{change_id}` | `audit:change:read` | 申请详情 |
| POST | `/api/v1/audit/change-requests` | `audit:change:write` | 发起申请，201 返回，强制 `status="pending"` |
| PUT | `/api/v1/audit/change-requests/{change_id}` | `audit:change:write` | 改 `title` / `reason` / 两个快照 |
| POST | `/api/v1/audit/change-requests/{change_id}/approve` | `audit:change:approve` | 审批通过 |
| POST | `/api/v1/audit/change-requests/{change_id}/reject` | `audit:change:approve` | 驳回 |
| POST | `/api/v1/audit/change-requests/{change_id}/apply` | `audit:change:apply` | 执行，写目标行 |
| POST | `/api/v1/audit/change-requests/{change_id}/revert` | `audit:change:apply` | 回滚，写目标行 |

端点集合里有两处空缺：没有 `GET /api/v1/audit/logs/{id}`，审计日志只有列表，没有单条详情；也没有变更申请的删除端点，登记错的申请只能驳回。

`PUT` 更新不校验状态，已执行的申请也能改 `before_snapshot` 与 `after_snapshot`。改完之后再执行或回滚，写回目标行的内容可能与当初审批通过的不一致。

### 5.2 检索与分页的约定

| 参数 | 取值 | 说明 |
| --- | --- | --- |
| `page` | 从 1 起 | 页码 |
| `page_size` | 默认 20，范围 1 到 200 | 每页条数 |
| `keyword` | 字符串 | 命中检索字段任意一列 |
| `sort` | `字段:asc` 或 `字段:desc` | 排序字段必须是表上真实存在的列，否则报「不支持的排序字段：…」 |

两个列表的默认排序都是 `created_at` 倒序，最近发生的排在最前面。

### 5.3 变更管控落在哪几处

关卡的全部判断集中在一个函数里，`action` 取 `update` 或 `delete`：

```python
def assert_not_under_change_control(spec: CrudSpec, action: str = "update") -> None:
    if not spec.change_type or spec.change_type not in settings.change_approval_resources:
        return
    if action == "delete" and not spec.govern_delete:
        return
    verb = "修改" if action == "update" else "删除"
    raise BusinessError(f"{spec.summary}受变更管控，{verb}请通过「变更申请 → 审批 → 执行」流程完成")
```

三条判断依次是：资源声明了 `change_type` 才进关卡；`change_type` 命中配置名单才拦；删除动作再看 `govern_delete` 是否被豁免。三条都通过就抛业务错误，消息形如「路由规则受变更管控，修改请通过「变更申请 → 审批 → 执行」流程完成」。

调用点只有三处：

| 调用点 | 触发方法 | 覆盖范围 |
| --- | --- | --- |
| 生成器产出的 PUT handler | `PUT` | 全部走生成器且声明了 `change_type` 的资源 |
| 生成器产出的 DELETE handler | `DELETE` | 同上，删除分支受 `govern_delete` 影响 |
| 手写的 `PUT /api/v1/system/api-keys/{key_id}` | `PUT` | 开放平台密钥的更新 |

生成器的 create handler 里没有关卡调用，新建一条路由、额度、凭证或密钥始终放行。

配置项在 `app/core/config.py`，环境变量名 `CHANGE_APPROVAL_RESOURCES`，默认值四个类型全开：

```python
change_approval_resources: list[str] = ["route", "quota", "credential", "apikey"]
```

置成空数组即整体关闭管控，所有资源恢复直接修改。四类资源在代码里的声明与生效情况：

| 资源 | `change_type` | `govern_delete` | PUT | DELETE | 报错文案里的名字 |
| --- | --- | --- | --- | --- | --- |
| 路由规则 | `route` | 默认 `True` | 拦截 | 拦截 | 路由规则 |
| 算力额度 | `quota` | 默认 `True` | 拦截 | 拦截 | 算力额度 |
| 厂商凭证 | `credential` | `False` | 拦截 | 放行 | 厂商凭证 |
| 开放平台密钥 | `apikey` | `False` | 拦截 | 放行 | 开放平台密钥 |

`govern_delete` 默认是 `True`，只有两类凭据资源把它设成 `False`，理由写在生成器的字段注释里：吊销泄露的密钥是应急止血动作，不能被审批流程挡住。

套餐 `plans` 的 `CrudSpec` 没有声明 `change_type`，所以它的修改与删除都不受关卡约束，而它又能通过变更申请被自动执行。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的权限点

| 权限点 | 含义 | 挂在哪些端点上 |
| --- | --- | --- |
| `audit:log:read` | 查看审计日志 | `GET /audit/logs` |
| `audit:change:read` | 查看变更申请 | 列表与详情两个 GET |
| `audit:change:write` | 发起变更申请 | `POST /audit/change-requests` 与 `PUT /audit/change-requests/{id}` |
| `audit:change:approve` | 审批变更申请 | `approve` 与 `reject` 两个 POST |
| `audit:change:apply` | 执行变更申请 | `apply` 与 `revert` 两个 POST |

五个权限点落在十个业务域的六十八个权限点码里，分工是清楚的：`read` 看，`write` 登记，`approve` 定，`apply` 落。登记与定可以分开给两个人，定与落也可以分开，也可以都压在一个人身上。

### 6.2 角色覆盖与超管旁路

| 角色 | log:read | change:read | change:write | change:approve | change:apply |
| --- | --- | --- | --- | --- | --- |
| `platform_admin` 平台超管 | 有 | 有 | 有 | 有 | 有 |
| `org_admin` 组织管理员 | 有 | 有 | 有 | 有 | 有 |
| `auditor` 审计员 | 有 | 有 | 无 | 无 | 无 |
| `operator` 运营 | 无 | 无 | 无 | 无 | 无 |
| `member` 普通成员 | 无 | 无 | 无 | 无 | 无 |

`auditor` 的展开方式是先把 `security:`、`audit:`、`observability:` 三个前缀下的权限全部展开，再过滤掉所有以 `:write` 结尾的码，另外剔除 `audit:change:approve` 与 `audit:change:apply`。结果是在本域只剩两个只读码。`operator` 的展开前缀里没有 `audit:`，运营角色在本域连列表都看不到。

平台超管走 `is_super_admin` 短路，绕过全部权限校验，同时在数据访问层放开租户过滤，可以在审计列表里看到所有组织的行。

## 7. 控制台：这个域长什么样

### 7.1 两个页面

| 页面 | 路由 | 组件 | 渲染方式 | 访问权限 |
| --- | --- | --- | --- | --- |
| 审计日志 | `/audit/logs` | `AuditLogsView` | `ResourceTable`，只读表格 | `audit:log:read` |
| 变更申请 | `/audit/change-requests` | `ChangeRequestsView` | `CrudPage`，带表单与行内动作 | `audit:change:read` |

审计日志页刻意不走 `CrudPage`：资源描述符里 `creatable`、`editable`、`deletable` 三个开关全关，页面只渲染表格。审计行由中间件产生，人工补一条没有意义。

审计日志表的列把中间件能产出的字段都摆了出来：发生时间、操作人类型、操作人 ID、操作、资源类型、资源 ID、方法、请求路径、来源 IP、结果、错误信息、变更前、变更后、请求 ID。其中「变更前」「变更后」「错误信息」三列在运行时永远是空的。

变更申请页的列是标题、变更类型、资源类型、资源 ID、状态、申请人 ID、审批人 ID、变更原因、变更前快照、变更后快照、创建时间、执行时间、回滚时间。

### 7.2 行内动作

变更申请行的四个动作按当前状态显隐，各自带二次确认：

| 动作 | 可见条件 | 权限点 | 确认方式 |
| --- | --- | --- | --- |
| 审批通过 | `status = pending` | `audit:change:approve` | 弹输入框填审批意见，500 字上限 |
| 驳回 | `status = pending` | `audit:change:approve` | 弹输入框填驳回原因，500 字上限 |
| 执行 | `status = approved` | `audit:change:apply` | 确认框提示「执行后变更内容将立即写入线上配置并生效」 |
| 回滚 | `status = applied` | `audit:change:apply` | 确认框提示「回滚会按「变更前快照」重写线上配置，影响正在生效的线上配置与业务流量，且不可再次执行」 |

审批意见与驳回意见填在同一个输入框里，提交后被拼进 `reason` 列。

受管控资源的页面有另一种行内动作。路由规则页与算力额度页把新建按钮留着，把编辑与删除按钮去掉，换成一个「变更管控」动作，点击后弹一条统一提示：「该资源受变更管控，修改需通过「变更申请 → 审批 → 执行」流程完成」。开放平台密钥页另有「轮换」与「吊销」两个动作，吊销的确认文案强调这是密钥泄露后的应急止血通道。

### 7.3 表单约定

| 字段 | 新建 | 编辑 | 说明 |
| --- | --- | --- | --- |
| `change_type` | 可填 | 不可填 | 六个选项，其中「其他」登记后无法执行 |
| `resource_type` | 可填 | 不可填 | 给人看的描述 |
| `resource_id` | 可填 | 不可填 | 变更目标对象 ID |
| `before_snapshot` | 可填 | 不可填 | JSON 对象，留空则回滚时没有内容可写 |
| `after_snapshot` | 可填 | 不可填 | JSON 对象，执行时按它写入 |
| `title` | 可填 | 可填 | 必填 |
| `reason` | 可填 | 可填 | 变更原因 |

`createOnly` 的四个字段在后端的更新 schema 里不存在，`PUT` 提交了也会被丢掉。所以改不了变更类型，一条登记错的申请没法就地改正，只能驳回重提。

状态列用的是平台通用的状态字典，`pending` 在字典里的标签是「待处理」，不是「待审批」。控制台上一条 `pending` 的申请显示成「待处理」，与工单的「未处理」共用一个词。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 出向与入向的外键

| 位置 | 字段 | 指向 | 约束强度 |
| --- | --- | --- | --- |
| `change_requests` | `applicant_id` | `members.id` | 数据库外键，非空 |
| `change_requests` | `approver_id` | `members.id` | 数据库外键，可空 |
| `change_requests` | `resource_id` | 五个目标表的主键之一 | 无外键，靠 `change_type` 决定指向哪张表 |
| `audit_logs` | 无 | 无 | 表里没有任何外键 |

`resource_id` 是一个多态指针。同一列在不同申请单里可能指向 `routes` 的一行或 `quotas` 的一行，类型信息只存在于 `change_type` 那一列。数据库层面没有约束能保证 `change_type` 与 `resource_id` 指向的行对得上，写错了要等到 `apply` 时报「变更目标不存在」才发现。

`audit_logs` 里没有外键，`actor_id` 只是一个字符串列。审计行不参与引用完整性，成员被删掉之后审计行照旧存在。

### 8.2 配置快照里的位置与版本号

两张表都不在数据面的配置快照里。下发配置快照的六张表是 `routes`、`virtual_models`、`rate_limit_rules`、`quotas`、`guardrail_rules`、`fallback_policies`，审计与变更申请不在其中。

但变更申请的执行会改到其中两张：`routes` 与 `quotas`。这两张表参与快照，版本号取六张表 `updated_at` 的最大值，所以一次变更申请执行完，下一次数据面拉取配置时版本号会变。

时间差是这么构成的：执行写的是控制面的数据库行，数据面要等下一次拉取才知道。控制面不会主动推给数据面，配置快照是被动拉取的。

`apikey` 与 `credential` 两类目标不在配置快照的六张表里。`credential` 的密钥明文会出现在 `/internal/gateway-config` 的响应里——快照带的是解密后的密钥；改凭证之后数据面要等下一次拉取才拿到新密钥，但 `credential` 不推进 `config_version`，不保证触发下一次拉取。`apikey` 存的是 SHA-256 摘要，明文只在创建与轮换的响应里出现一次，`api_keys` 不在快照载荷里；执行后控制面行已变，数据面何时看到取决于它下一次拉取。

### 8.3 两条链之间没有关联

审计日志与变更申请之间没有任何外键或 ID 字段。一条申请被执行了，审计日志里会出现一行 `change-requests.create`，这一行的 `resource_id` 是申请的 ID，不是目标行的 ID。

审批、执行、回滚三个动作在审计里长得一模一样：它们的 HTTP 方法都是 `POST`，路径的第三段都是申请 ID，动词映射表把 `POST` 翻成 `create`，所以三行的 `action` 都是 `change-requests.create`。要分清是哪一步，只能看同一行的 `path` 末段是 `approve`、`reject`、`apply` 还是 `revert`。

一次完整改动在审计里留下的痕迹因此是分散的：申请单在 `change_requests` 上留了状态与快照，执行那一行在 `audit_logs` 上留了路径与操作人，两边靠申请 ID 人工对照。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 多角色会签与多级审批链 | 外部内控流程 | 一条申请只有通过与驳回两种结果 |
| 禁止申请人自己审批 | 外部内控流程 | 同一个人可以自提自批 |
| 审计行与变更申请的自动关联 | 人工对照 | 追溯一次改动要跨两张表 |
| 审计写入的失败补偿与重投 | 无 | 审计行可能缺失，且不留缺口标记 |
| 数据面回传的留痕 | 不覆盖 `/internal/*` | 数据面回传内容审核本身不在审计轨迹里 |
| 变更申请的删除与撤回 | 无 | 登记错的申请只能驳回 |
| 审批意见的独立列 | 拼进 `reason` | 申请理由与审批意见混在同一列 |

这几项取舍方向一致：本域只提供单级审批与只读留痕，更复杂的内控需求留给外部流程。

### 9.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 已执行的申请还能改 | `PUT` 不校验状态，快照可以改 | 回滚写回的内容可能与审批通过的不一致 |
| 登记为「其他」的申请无法执行 | 执行时报「该变更类型不支持自动执行，请人工处理」 | 这类申请只能人工在业务系统里改 |
| 凭证快照写进 `key_prefix` 的是末四位 | 脱敏函数保留末尾四位 | 列名与内容方向相反，看日志容易读反 |
| 审批与执行在审计里分不开 | 三者都是 `change-requests.create` | 只能靠 `path` 末段区分 |
| 匿名写请求落下的审计行没有组织标识 | 组织键取自会话，未登录时为空 | 组织管理员在自己的审计列表里看不到这些行 |
| 套餐不在管控名单却能被自动执行 | `plans` 未声明 `change_type`，`_TARGETS` 里却有 `plan` | 管控名单与执行名单由两处代码维护 |
| 空快照执行后状态照推进 | 快照为空直接跳过写入 | 状态变成 `applied` 而目标行没变 |
| 失败尝试不进审计轨迹 | 状态码 400 及以上的写请求不落行 | 失败尝试要从应用日志里找 |

### 9.3 代码里那些不显然的事实

中间件的注册顺序与执行顺序相反。`app/main.py` 里依次注册 CORS、审计留痕、访问日志、请求 ID，Starlette 后注册的在外层，所以实际执行顺序是请求 ID → 访问日志 → 审计留痕 → CORS → 路由处理。请求 ID 在最外层，审计行里的 `request_id` 与访问日志、响应体里的 `request_id` 是同一个值，三处可以互相定位到同一次请求。

豁免删除有两套实现。开放平台密钥的删除路由是手写的 `DELETE /api/v1/system/api-keys/{key_id}`，函数体里没有关卡调用；厂商凭证的删除路由由生成器产出，走 `govern_delete=False` 的判定分支。密钥的 `CrudSpec` 上也挂着 `govern_delete=False`，但那个字段在它那条路径上不起作用。同一条业务规则，两处代码用两种方式实现。

前后端不一致的地方有三处。厂商凭证页留着编辑按钮，后端 `PUT` 会被关卡拒掉；同一页留着删除按钮，后端的 `DELETE` 恰好放行，点击会软删该行；密钥页的做法相反，编辑与删除入口都去掉，吊销另开一个带确认的动作。「其他」这个变更类型在前端是正常下拉项，登记时不报错，只有执行那一步才会失败。

判断一次改动有没有真正落地，要同时看三处：`change_requests` 的 `status` 是不是 `applied`、`applied_at` 有没有被记上、目标行的字段有没有真的变。中间任何一环缺了，都可能是「状态推进了但没生效」——空快照会走完前两环，缺第三环。

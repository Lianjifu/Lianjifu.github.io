# 模块 08 · 变更与审计

> 变更与审计域只有两张表：一张 `audit_logs` 记下每个域发生的写操作，一张 `change_requests` 承接被拦下的改动申请与审批流转。域内代码分两处落点：事前关卡写死在通用 CRUD 路由生成器里，一处判断覆盖全部受管控资源；事后留痕由 `AuditTrailMiddleware` 在响应返回后写一行。本篇拆开这两个落点的字段、状态与边界。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 事前关卡与事后留痕的分层、跨域写目标 | 2 节 |
| 2 | 两张表的数据模型 | `audit_logs` 与 `change_requests` 的字段与取用约定 | 3 节 |
| 3 | 变更管控关卡 | 关卡函数、三处调用点、配置项与受管控资源 | 3 节 |
| 4 | 变更申请的状态机 | 六个状态、每个动作的前置条件与错误文案 | 3 节 |
| 5 | 快照落库与回滚 | 字段级覆盖、禁写清单、凭证加密通道、目标行取法 | 3 节 |
| 6 | 审计中间件 | 三个触发条件、字段推导规则、独立会话与失败处理 | 3 节 |
| 7 | 接口清单与权限点 | 九个端点、五个权限点、角色展开与检索分页 | 3 节 |
| 8 | 控制台页面与交互 | 两个页面的渲染方式、行内动作与表单约定 | 3 节 |
| 9 | 代码里那些不显然的事实 | 中间件顺序、豁免的两条实现路径、前后端不一致处 | 3 节 |
| 10 | 不做的事与已知限制 | 刻意不管什么、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  C[调用方\nPUT / DELETE] --> G{关卡判断\nchange_type 命中名单?}
  G -->|命中且非豁免| E[拒绝\nHTTP 400]
  G -->|放行| S[业务服务写库]
  E --> CR[变更申请\nchange_requests]
  CR --> AP[审批 → 执行 → 回滚]
  AP --> T[目标行\nroutes / quotas / api_keys…]
  S --> MW[审计中间件\n响应返回后写一行]
  MW --> AL[审计日志\naudit_logs]
```

## 1. 这个域管什么

### 1.1 事前一道关卡，事后一条留痕

`/audit` 这个域做两件事，落在请求生命周期的两个位置上。

| 机制 | 落点 | 能否关闭 | 产物 |
| --- | --- | --- | --- |
| 变更管控关卡 | 通用 CRUD 路由生成器里的 PUT 与 DELETE handler | 能，`CHANGE_APPROVAL_RESOURCES` 置空即整体关闭 | 一条被拒绝的业务错误，不落库 |
| 变更申请流程 | `POST /api/v1/audit/change-requests` 起的一组端点 | 不能 | 申请单、状态流转、前后快照 |
| 审计留痕 | `AuditTrailMiddleware`，响应返回之后 | 不能 | 每个写操作一行 `audit_logs` |
| 快照回滚 | `POST .../apply` 与 `POST .../revert` | 不能 | 把快照字段写回目标行 |

关卡与留痕的关系不是「同一件事的两种记法」。关卡在业务代码之前执行，它拦住的是**尚未发生**的改动；留痕在业务代码之后执行，它记的是**已经发生**的写操作。关卡可关、留痕常开，这个差别决定了后面几章要讲的两类能力边界：一个是配置项，一个是中间件的固定行为。

变更申请则是关卡的替代路径。关卡拒绝一次修改之后，调用方若确实要改，就去登记一条申请，走完审批再由平台代为写入目标行。申请单里的快照不是附注，而是回滚动作的唯一依据。

### 1.2 与其它域的关系

本域不持有业务配置，它的写动作落在别的域的表上。

| 方向 | 关系 |
| --- | --- |
| 入向 | 所有域的写操作经中间件在本域留下 `audit_logs` 一行 |
| 出向 | 变更申请执行时，按 `change_type` 写其它域的目标行 |
| 授权 | 本域的五个权限点被组织与账户域的角色引用 |

变更申请能自动执行的目标共五类，对应五个域：

| `change_type` | 目标表 | 归属域 |
| --- | --- | --- |
| `route` | `routes` | 路由策略 |
| `quota` | `quotas` | 流量管控 |
| `apikey` | `api_keys` | 平台设置 |
| `credential` | `provider_credentials` | 模型资源 |
| `plan` | `plans` | 组织与账户 |

写目标行的动作发生在服务层，事务边界也在服务层；本域只提供流程与快照，不复制各域的字段规则。因此「快照里能写哪些字段」这个问题不由本域回答，由目标表的列决定，第 5 章会讲清这条边界。

## 2. 两张表的数据模型

### 2.1 `audit_logs`：写操作发生过的事实

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | String(36) | UUID4 主键 |
| `organization_id` | String(36) 可空 | 租户隔离键，索引 |
| `actor_type` | String(32) 非空 | 运行时只出现 `member` 与 `anonymous` |
| `actor_id` | String(36) 可空 | 操作者成员 ID |
| `action` | String(64) 非空，索引 | 由资源类型与方法拼出 |
| `resource_type` | String(64) 非空 | 资源类型，来自路径 |
| `resource_id` | String(36) 可空 | 目标对象 ID，取自路径 |
| `method` | String(16) 可空 | HTTP 方法 |
| `path` | String(512) 可空 | 完整请求路径 |
| `ip` | String(64) 可空 | 来源 IP |
| `user_agent` | String(512) 可空 | 浏览器标识 |
| `request_id` | String(64) 可空，索引 | 与访问日志、响应体里的同一个值 |
| `before` | JSON 可空 | 变更前值，运行时恒为 `NULL` |
| `after` | JSON 可空 | 变更后值，运行时恒为 `NULL` |
| `result` | String(16) 非空 | 运行时恒为 `success` |
| `error_message` | Text 可空 | 运行时恒为 `NULL` |

表继承三组混入：UUID 主键、时间戳与租户键，另外从声明式基类继承统一的软删标记 `is_deleted`。检索字段是三列：`action`、`resource_type`、`resource_id`，关键字命中任意一列即算匹配。

三列恒定值值得单独点出。`before` 与 `after` 两列在表结构里存在，但中间件从不往里写东西，所以运行时读出来永远是空；`result` 只有 `success` 一个取值，`error_message` 同理。这四列是留给未来扩展的占位，本篇后面会说明文档口径为什么在这几列上与代码不符。

### 2.2 `change_requests`：一次改动申请

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | String(36) | UUID4 主键 |
| `organization_id` | String(36) 可空 | 租户隔离键，索引 |
| `change_type` | String(32) 非空 | 目标类型，决定自动执行写哪张表 |
| `title` | String(255) 非空 | 申请标题 |
| `reason` | Text 可空 | 变更原因，同时承载审批意见 |
| `resource_type` | String(64) 可空 | 资源类型描述，不参与执行判定 |
| `resource_id` | String(36) 可空 | 变更目标的对象 ID |
| `before_snapshot` | JSON 可空 | 变更前快照，回滚时写回 |
| `after_snapshot` | JSON 可空 | 变更后快照，执行时写回 |
| `status` | String(16) 非空，默认 `draft` | 状态流转字段 |
| `applicant_id` | String(36) 非空，外键 `members.id` | 申请人 |
| `approver_id` | String(36) 可空，外键 `members.id` | 审批人 |
| `applied_at` | DateTime(tz) 可空 | 执行时间 |
| `reverted_at` | DateTime(tz) 可空 | 回滚时间 |

状态取值来自 `app/common/enums.py` 的 `ChangeRequestStatus`：`draft`、`pending`、`approved`、`rejected`、`applied`、`reverted`，共六个字面量。字段声明的默认值是 `draft`，但 `submit` 写入时强制指定 `pending`，因此 `draft` 在流程里到不了，详见 4.1。

申请人字段来自服务端会话，不接受请求体传入：`ChangeRequestCreate` 里没有这个字段，提交时由服务层补上。

`resource_type` 与 `resource_id` 这两列里，只有 `resource_id` 参与执行判定——它告诉平台要改哪一行；`resource_type` 是给人看的描述。改哪张表由 `change_type` 决定，与 `resource_type` 无关。

### 2.3 两表共用的取用约定

| 约定 | 内容 |
| --- | --- |
| 只读 | `audit_logs` 只有列表端点，没有任何写入或修改入口 |
| 分页 | 两个列表都用统一的 `page` / `page_size` / `keyword` / `sort` 参数 |
| 默认排序 | `created_at` 倒序 |
| 软删 | 两张表都带 `is_deleted`，仓储层读时过滤 |
| 租户过滤 | 列表按会话里的组织过滤，超管可跨租户 |

`change_requests` 的检索字段是 `title` 与 `change_type` 两列，与 `audit_logs` 的三列不同。控制台两个页面的搜索框占位文字与这两组字段是对应的。

## 3. 变更管控关卡

### 3.1 判断函数与三处调用点

关卡的全部判断集中在一个函数里，签名是 `assert_not_under_change_control(spec, action)`，`action` 取 `update` 或 `delete`：

```python
def assert_not_under_change_control(spec: CrudSpec, action: str = "update") -> None:
    if not spec.change_type or spec.change_type not in settings.change_approval_resources:
        return
    if action == "delete" and not spec.govern_delete:
        return
    verb = "修改" if action == "update" else "删除"
    raise BusinessError(f"{spec.summary}受变更管控，{verb}请通过「变更申请 → 审批 → 执行」流程完成")
```

三条路径依次判断：资源声明了 `change_type` 才进入关卡；`change_type` 命中配置名单才拦；删除动作还要看 `govern_delete` 是否被豁免。三条都通过就抛 `BusinessError`，业务码 10002、HTTP 400，消息形如「路由规则受变更管控，修改请通过「变更申请 → 审批 → 执行」流程完成」。

调用点只有三处：

| 调用点 | 触发方法 | 覆盖范围 |
| --- | --- | --- |
| 生成器产出的 PUT handler | `PUT` | 全部走生成器且声明了 `change_type` 的资源 |
| 生成器产出的 DELETE handler | `DELETE` | 同上，删除分支受 `govern_delete` 影响 |
| 手写的 `PUT /api/v1/system/api-keys/{key_id}` | `PUT` | 开放平台密钥的更新 |

生成器的 create handler 里没有关卡调用，所以**新建始终放行**：新建一条路由、额度、凭证或密钥不经过任何检查。关卡只针对改与删。

### 3.2 配置项与受管控资源

配置项是 `app/core/config.py` 里的 `change_approval_resources`，环境变量名 `CHANGE_APPROVAL_RESOURCES`，默认值四个类型全开：

```python
change_approval_resources: list[str] = ["route", "quota", "credential", "apikey"]
```

置成空数组即整体关闭管控，此时所有资源恢复直接修改。四类资源在代码里的声明与生效情况：

| 资源 | `change_type` | `govern_delete` | PUT | DELETE |
| --- | --- | --- | --- | --- |
| 路由规则 | `route` | 默认 `True` | 拦截 | 拦截 |
| 算力额度 | `quota` | 默认 `True` | 拦截 | 拦截 |
| 厂商凭证 | `credential` | `False` | 拦截 | 放行 |
| 开放平台密钥 | `apikey` | `False` | 拦截 | 放行 |

`govern_delete` 默认是 `True`，只有两类凭据资源把它设成 `False`。理由写在生成器的字段注释里：吊销泄露的密钥是应急止血动作，不能被审批流程挡住。

套餐 `plans` 不在这份名单里——它的 `CrudSpec` 没有声明 `change_type`，所以修改与删除都不受关卡约束。

### 3.3 为什么创建不受管控

创建不受管控不是遗漏，是关卡的作用域限定。关卡要保护的是**已经生效的配置**：一条路由、一份额度一旦被数据面读到，改与删都直接影响线上流量；而一条新建的记录还没进过任何数据面的配置快照，改错的风险只是多一条无用记录。

关卡的落点也在生成器里看得更清楚：create handler 与 update handler 是同一段模板里的两个分支，只有后者插了关卡调用。

## 4. 变更申请的状态机

### 4.1 六个状态与实际可达的五个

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

六个枚举字面量里，`draft` 在代码里没有写入路径。`submit` 的实现是 `repo.create(**data, applicant_id=applicant_id, status="pending")`，状态在创建时就被写死成 `pending`；`draft` 只是模型字段的声明默认值。控制台的状态字典里也留着 `draft` 这个选项标签，与「待审批」并列。

流转是单向的，没有从 `reverted` 回到 `approved` 的路径，也没有从 `rejected` 重新打开申请的路径。一条申请被驳回之后，它的历史就停在那里。

### 4.2 每个动作的前置条件

| 动作 | 前置状态 | 写入的字段 | 前置不满足时的消息 |
| --- | --- | --- | --- |
| `submit` | — | `applicant_id`、`status=pending` 及申请内容 | — |
| `approve` | `pending` | `status`、`approver_id` | 仅待审批状态的申请可以审批 |
| `reject` | `pending` | `status`、`approver_id` | 仅待审批状态的申请可以驳回 |
| `apply` | `approved` | 目标行字段、`status`、`applied_at` | 仅已审批的申请可以执行 |
| `revert` | `applied` | 目标行字段、`status`、`reverted_at` | 仅已执行的申请可以回滚 |

这四条消息都来自同一个异常类型 `BusinessError`，业务码 10002、HTTP 400。

执行阶段还有两条与状态无关的失败路径。`change_type` 不在可执行集合内、或者 `resource_id` 为空，抛「该变更类型不支持自动执行，请人工处理」；按 `resource_id` 找不到目标行，抛 `NotFoundError`「变更目标不存在」，业务码 10400、HTTP 404。

### 4.3 发起者与批准者

| 角色 | 字段 | 来源 | 权限点 |
| --- | --- | --- | --- |
| 申请人 | `applicant_id` | 服务端会话的成员 ID | `audit:change:write` |
| 审批人 | `approver_id` | 审批或驳回时写入 | `audit:change:approve` |
| 执行者 | — | 不记录 | `audit:change:apply` |

审批与执行是两个不同的权限点，可以分给不同的人，也可以落在同一个角色身上——内置角色里 `org_admin` 同时持有这两个码。执行动作不记录是谁执行的，`audit_logs` 里那条写操作行是唯一的执行痕迹。

## 5. 快照落库与回滚

### 5.1 字段级覆盖

快照是一个 JSON 对象，键是目标表的列名。执行时把它逐个写到目标行上，回滚时把前快照逐个写回去。这不是整行替换——快照里没有的列，目标行保持原值。

写入前有两道过滤。第一道是禁写清单，这几个键无论快照里写什么都不会落下去：

```python
_FORBIDDEN_FIELDS = frozenset(
    {"id", "organization_id", "is_deleted", "created_at", "updated_at", "secret_cipher"}
)
```

主键、租户键、软删标记与两个时间戳由平台自己管，快照无权覆盖。`secret_cipher` 也在清单里，它由加密通道单独处理。

第二道过滤是属性判定：快照的键必须在目标模型上真实存在才写。这条判定用的是 `hasattr`，不是列白名单，因此模型继承来的属性同样能通过判定——快照里写一个非列的属性名，会被当成一个普通属性赋值上去。

字段值写完只 `flush`，真正的提交由 `apply` 与 `revert` 各自完成，事务边界落在服务层。

### 5.2 凭证密钥的加密通道

厂商凭证的密文列 `secret_cipher` 落在禁写清单里，明文不能直接覆盖它。代码给凭证单开一条分支：快照里若带 `secret` 键且目标是 `ProviderCredential`，就把这份明文重新加密后写进 `secret_cipher`，同时用脱敏函数算出展示串写进 `key_prefix`。

凭证模型本身没有 `secret` 列，只有 `secret_cipher`；明文密钥只存在于申请快照与用户输入框里。

脱敏函数保留末尾四位。写进名为 `key_prefix` 的列的是明文的末四位，不是前缀。字段名与内容方向相反这一点在排查时容易读反。

### 5.3 目标行怎么取

执行与回滚共用一段写入逻辑，目标是同一个：

| 环节 | 取值方式 |
| --- | --- |
| 目标模型 | 由 `change_type` 在可执行集合里查表 |
| 目标行 | 用 `resource_id` 按主键取 |
| 写入方式 | 逐字段赋值，末了 `flush` |
| 提交 | `apply` / `revert` 各自 `commit` |

目标行是按主键直取的，没有经过仓储层，因此这一条路径上不叠加组织的过滤条件，也不看软删标记。取值方式与仓储层的常规读法不同，是本域与其它域在数据访问上的分界处。

空快照会被直接跳过：写入逻辑在快照为空时原样返回，一个字段都不写，但调用方随后照常把状态推进、把时间戳记上。状态因此会前进，目标行不会变。

快照只影响控制面的数据库行。数据面靠拉取配置快照生效，所以一次执行落到生效之间存在延迟窗口。

## 6. 审计中间件

### 6.1 三个触发条件

`AuditTrailMiddleware` 写一行审计记录，需要三个条件同时成立：

| 条件 | 判定 |
| --- | --- |
| 写方法 | `POST` / `PUT` / `PATCH` / `DELETE` |
| 成功 | 响应状态码小于 400 |
| 业务路径 | 请求路径以 `/api/v1` 开头 |

三个条件各切掉一批请求。读方法不写审计；失败的写请求不写审计——状态码达到 400 时那行根本不存在；数据面回传的 `/internal` 路径不以 `/api/v1` 开头，同样不写。

### 6.2 字段怎么推出来

中间件不读业务数据，全部字段从请求本身推导：

| 字段 | 推导规则 | 运行时取值 |
| --- | --- | --- |
| `resource_type` | 去掉 `/api/v1` 前缀后按斜杠切分，取第二段 | `guardrail-rules`、`quotas`、`change-requests`、`api-keys` 等 |
| `action` | `resource_type` 加动词，动词由方法映射 | `guardrail-rules.create`、`quotas.update`、`change-requests.create` |
| `resource_id` | 路径第三段长度恰好 36 时才取 | 目标对象 ID，否则为空 |
| `actor_type` | 会话里有成员 ID 写 `member`，否则 `anonymous` | 二者之一 |
| `actor_id` | 会话里的成员 ID | 成员 ID 或空 |
| `method` / `path` | 直接取自请求 | 请求原值 |
| `ip` / `user_agent` | 请求的客户端地址与浏览器标识 | 请求原值 |
| `request_id` | 请求 ID 中间件写在请求状态上的值 | 与访问日志同一个值 |
| `before` / `after` | 不采集 | 恒为 `NULL` |
| `result` | 硬编码 | 恒为 `success` |
| `error_message` | 不写入 | 恒为 `NULL` |

动词映射是固定的四对一：`POST` 对应 `create`，`PUT` 与 `PATCH` 对应 `update`，`DELETE` 对应 `delete`。

`resource_id` 的判定条件是长度硬编码 36，正好是 UUID 字符串的长度。路径第三段不是这个长度时这一列留空，审计行仍然存在，只是少了指向具体对象的能力。

### 6.3 落库方式与失败处理

| 环节 | 做法 |
| --- | --- |
| 会话 | 生产路径开独立会话，与业务事务解耦 |
| 事务 | 写完单独 `commit` |
| 失败 | 捕获异常，只写日志，不阻断业务响应 |
| 测试 | `get_db` 被覆盖时复用请求会话 |

独立会话的含义是业务事务回滚不回滚审计行——审计写的是「发生过」。但因为失败请求不落行，这句话只对一半：成功的事务无论提交还是回滚，行都在；失败的事务压根没有行。

写审计失败只记日志，这是有意的取舍：审计留痕不能反过来变成业务不可用的原因。

行上的组织标识取自会话。匿名写请求（登录、刷新令牌）落下的行没有组织归属，详见 10.2。

## 7. 接口清单与权限点

### 7.1 九个端点

| 方法 | 路径 | 权限点 | 行为 |
| --- | --- | --- | --- |
| GET | `/api/v1/audit/logs` | `audit:log:read` | 分页审计日志，检索 `action` / `resource_type` / `resource_id` |
| GET | `/api/v1/audit/change-requests` | `audit:change:read` | 分页申请列表，检索 `title` / `change_type` |
| GET | `/api/v1/audit/change-requests/{change_id}` | `audit:change:read` | 申请详情 |
| POST | `/api/v1/audit/change-requests` | `audit:change:write` | 发起申请，201 返回 |
| PUT | `/api/v1/audit/change-requests/{change_id}` | `audit:change:write` | 更新申请内容 |
| POST | `/api/v1/audit/change-requests/{change_id}/approve` | `audit:change:approve` | 审批通过 |
| POST | `/api/v1/audit/change-requests/{change_id}/reject` | `audit:change:approve` | 驳回 |
| POST | `/api/v1/audit/change-requests/{change_id}/apply` | `audit:change:apply` | 执行，写目标行 |
| POST | `/api/v1/audit/change-requests/{change_id}/revert` | `audit:change:apply` | 回滚，写目标行 |

端点集合里没有两处：没有 `GET /api/v1/audit/logs/{id}`，审计日志只有列表，没有单条详情；也没有变更申请的删除端点。

`PUT` 更新与 `POST` 提交的返回体都是申请详情的完整结构，状态字段在响应里一并返回，前端刷新列表时不用再查一次详情。

### 7.2 五个权限点与角色展开

| 权限点 | 含义 |
| --- | --- |
| `audit:log:read` | 查看审计日志 |
| `audit:change:read` | 查看变更申请 |
| `audit:change:write` | 发起变更申请 |
| `audit:change:approve` | 审批变更申请 |
| `audit:change:apply` | 执行变更申请 |

五个权限点在五个内置角色里的分布：

| 角色 | log:read | change:read | change:write | change:approve | change:apply |
| --- | --- | --- | --- | --- | --- |
| `platform_admin` | 有 | 有 | 有 | 有 | 有 |
| `org_admin` | 有 | 有 | 有 | 有 | 有 |
| `auditor` | 有 | 有 | 无 | 无 | 无 |
| `operator` | 无 | 无 | 无 | 无 | 无 |
| `member` | 无 | 无 | 无 | 无 | 无 |

`auditor` 的展开方式值得说清：角色先把 `security:`、`audit:`、`observability:` 三个前缀下的权限全部展开，再过滤掉所有以 `:write` 结尾的码，并额外剔除 `audit:change:approve` 与 `audit:change:apply`。结果是审计员在本域只剩两个只读码。

`operator` 的展开前缀里根本没有 `audit:`，所以运营角色在本域连列表都看不到。平台超管走 `is_super_admin` 短路，绕过全部校验。

### 7.3 检索与分页

| 参数 | 取值 | 说明 |
| --- | --- | --- |
| `page` | 从 1 起 | 页码 |
| `page_size` | 默认 20，上限 200 | 每页条数 |
| `keyword` | 字符串 | 命中检索字段任意一列 |
| `sort` | `字段:asc\|desc` | 排序字段与方向 |

两个列表的默认排序都是 `created_at` 倒序，也就是最近发生的排在最前面。排序字段会被校验必须是表上真实存在的列，避免把非法字段名直接拼进查询。

## 8. 控制台页面与交互

### 8.1 两个页面

| 页面 | 路由 | 组件 | 渲染方式 | 访问权限 |
| --- | --- | --- | --- | --- |
| 审计日志 | `/audit/logs` | `AuditLogsView` | `ResourceTable`，只读表格 | `audit:log:read` |
| 变更申请 | `/audit/change-requests` | `ChangeRequestsView` | `CrudPage`，带表单与行内动作 | `audit:change:read` |

审计日志页刻意不走 `CrudPage`：资源描述符里 `creatable`、`editable`、`deletable` 三个开关全关，页面只渲染表格。审计行由中间件产生，人工新增或修改一条审计行没有意义。

变更申请页走完整的 `CrudPage`，有新建与编辑按钮。页面描述写的是「事前关卡：发起 → 审批 → 执行 → 回滚，执行会写回线上配置」。

审计日志表的列把中间件能产出的字段都列了出来：发生时间、操作人类型与 ID、操作、资源类型与资源 ID、方法、请求路径、来源 IP、结果、错误信息、变更前、变更后、请求 ID。其中「变更前」「变更后」「错误信息」三列在运行时永远是空的。

### 8.2 行内动作与受管控资源的提示

变更申请行的四个动作按当前状态显隐，各自带二次确认：

| 动作 | 可见条件 | 权限点 | 确认方式 |
| --- | --- | --- | --- |
| 审批通过 | `status = pending` | `audit:change:approve` | 弹输入框填审批意见 |
| 驳回 | `status = pending` | `audit:change:approve` | 弹输入框填驳回原因 |
| 执行 | `status = approved` | `audit:change:apply` | 确认文案提示立即写回线上配置 |
| 回滚 | `status = applied` | `audit:change:apply` | 确认文案提示影响正在生效的配置 |

审批与驳回共用的输入框带 500 字上限校验。

受管控资源的页面有另一种行内动作。路由规则与算力额度两页把新建按钮留着，把编辑与删除按钮去掉，换成一个「变更管控」动作，点击后弹一条统一提示：「该资源受变更管控，修改需通过「变更申请 → 审批 → 执行」流程完成」。开放平台密钥页另有「轮换」与「吊销」两个动作，吊销的确认文案强调这是密钥泄露后的应急止血通道。

### 8.3 表单约定

变更申请表单的字段按新建与编辑分开：

| 字段 | 约定 |
| --- | --- |
| `change_type` | 仅新建，选值来自后端可自动执行的目标集合加一项「其他」 |
| `resource_type` | 仅新建 |
| `resource_id` | 仅新建 |
| `before_snapshot` | 仅新建，JSON 对象，留空则回滚时没有内容可写 |
| `after_snapshot` | 仅新建，JSON 对象，执行时按它写入 |
| `title` | 新建与编辑都可改 |
| `reason` | 新建与编辑都可改 |

`change_type` 的下拉选项是六个：路由规则、算力额度、访问密钥、厂商凭证、套餐，以及一项「其他（仅登记，需人工处理）」。前五项对应第 1 章那张目标表；「其他」这一项在后端没有对应的目标模型，登记之后无法自动执行。

## 9. 代码里那些不显然的事实

### 9.1 中间件注册顺序与执行顺序相反

`app/main.py` 里依次注册了四个中间件：CORS、审计留痕、访问日志、请求 ID。Starlette 的规则是后注册的在外层，所以实际执行顺序是请求 ID → 访问日志 → 审计留痕 → CORS → 路由处理。

审计中间件在 CORS 的外层，意味着跨域预检的处理结果也会经过它的判断。预检用 `OPTIONS` 方法，不是写方法，因此不落审计行。

请求 ID 在最外层这一层决定了一个细节：审计行里的 `request_id` 与访问日志里的 `request_id`、响应体里的 `request_id` 是同一个值，三处可以互相定位到同一次请求。

### 9.2 豁免的两条实现路径

开放平台密钥的删除被放行，有两条不同的实现路径：

| 资源 | DELETE 路由来源 | 豁免方式 |
| --- | --- | --- |
| 开放平台密钥 | 手写路由 | 路由里根本没有关卡调用 |
| 厂商凭证 | 生成器产出 | 生成器里靠 `govern_delete=False` 判定放行 |

密钥的删除路由是手写的 `DELETE /api/v1/system/api-keys/{key_id}`，函数体里只调服务层的吊销方法，没有关卡调用；它的 `CrudSpec` 上仍然挂着 `govern_delete=False`，但那个字段在这条路径上不起作用。凭据的删除路由由生成器产出，走的是 `govern_delete` 的判定分支。

同一条业务规则，两处代码用两种方式实现。

### 9.3 前后端不一致的三处

| 位置 | 事实 |
| --- | --- |
| 厂商凭证页面的编辑按钮 | 前端没有关掉编辑入口，后端 PUT 会被关卡拒绝 |
| 厂商凭证页面的删除按钮 | 前端没有关掉删除入口，后端的 DELETE 恰好放行，点击会软删该行 |
| `change_type` 的选项集合 | 前端多一项「其他」，后端可执行集合里没有对应目标模型 |

凭证页面的编辑与删除入口都留着，用户点下去的结果却与别的受管控资源不同：编辑被后端拒掉，删除会真的生效。密钥页面的做法相反——编辑与删除入口都去掉，吊销另开一个带确认的动作。

「其他」这个选项在前端是一个正常的下拉项，登记时不报错，只有执行那一步才会失败。

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 多角色会签与多级审批链 | 暂不实现，由外部内控流程承接 | 一条申请只有通过与驳回两种结果 |
| 禁止申请人自己审批 | 暂不实现 | 同一个人可以自提自批 |
| 审计行与变更申请的自动关联 | 暂不实现 | 追溯一次改动的来龙去脉要靠人工对照 |
| 审计写入的失败补偿与重投 | 暂不实现，只记日志 | 审计行可能缺失 |
| 数据面回传的留痕 | 不在审计中间件覆盖范围 | `/internal` 的调用不进审计轨迹 |
| 变更申请的删除与撤回 | 不提供删除端点 | 登记错的申请只能驳回 |
| 审批意见的独立列 | 意见写进 `reason` 列 | 申请理由与审批意见混在同一列 |

这几项的取舍方向一致：本域只提供最小可用的单级审批与只读留痕，把更复杂的内控需求留给外部流程。

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 申请内容在执行后仍可修改 | `PUT /api/v1/audit/change-requests/{change_id}` 不校验状态，已执行的申请也能改前后快照 | 回滚写回的内容可能与当初审批通过的不一致 |
| 变更类型登记为「其他」的申请无法自动执行 | 执行时报「该变更类型不支持自动执行，请人工处理」 | 这类申请只能人工在业务系统里改 |
| 凭证快照写进 `key_prefix` 的是明文末四位 | 脱敏函数保留末尾四位 | 列名与内容方向相反，看日志时容易读反 |
| 审计的 `action` 只按 HTTP 方法粗分 | 审批、执行、回滚都是 POST | 三者在审计里都是 `change-requests.create`，分不出审批与执行 |
| 匿名写请求落下的审计行没有组织标识 | 组织键取自会话，未登录的写请求为空 | 组织管理员在审计列表里看不到这些行 |
| 套餐不在管控名单却能被自动执行 | `plans` 的 `CrudSpec` 未声明 `change_type`，可执行集合里却有 `plan` | 管控名单与执行名单不是同一份 |
| 状态流转是单向的 | `reverted` 之后没有回到 `approved` 的路径 | 回滚之后不能再执行同一份申请 |
| 失败尝试不进审计轨迹 | 状态码达到 400 的写请求不落行 | 失败尝试要从应用日志里找 |

前五条里，前三条发生在变更申请这条链上，中间一条落在审计链上，最后一条是两条链共有的边界。管控名单与执行名单不同步这一条尤其值得留意：套餐被排除在关卡之外，却又能通过变更申请被自动执行，两处配置由两处代码维护，改一处不会同步另一处。

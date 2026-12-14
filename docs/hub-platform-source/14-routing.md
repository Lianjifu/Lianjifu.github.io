# 模块 03 · 路由策略

两位平台管理员在同一分钟里新建了一条路由，编码都填了 `chat-default`。两边的表单都提示成功，列表里出现两行同名同编码的记录。一周后，一位运营在变更申请里引用这条路由，审批人看到两个一模一样的名字，只能凭创建时间猜。另一条路由更安静：创建人把 `target_type` 填成了 `credential`——文档里确实出现过这个取值——控制面照单全收，数据面按自己的理解处理，直到一次调用落到错误的后端，才有人回头翻这条记录。

这两件事都不是操作失误。路由策略域的三张表，控制面只负责把它们存下来、序列化进配置快照、交给数据面；它不解析 `match_conditions`，不校验 `target_type`，也不在数据库上给 `code` 加唯一约束。控制台显示的是规则作者填进去的值，不是执行结果。

> 路由策略域管的是三张表：一次调用落到哪些后端、上游异常时怎么退、一部分流量怎么切给新模型。控制面把这三张表写清楚并下发，执行发生在数据面；字段、取值与写入规则决定了哪些问题控制面能答、哪些必须去数据看。

---

## 1. 这个域在链路上管哪一段

### 1.1 域的边界：一次调用落哪、失败怎么退、一部分流量先走新

一次调用从进入网关到落到某个上游模型，中间要回答三个问题：这次调用该去哪些后端、按什么方式分；上游超时或报错时怎么退；一部分流量要不要先切给新模型。三个问题分别由 `routes`、`fallback_policies`、`gray_releases` 三张表承载，各自的字段、约束与变更时机都不一样。

三张表靠外键连成一条链。`routes` 挂一条 `fallback_policies`，`gray_releases` 依附某条 `routes` 并指向模型目录里的一个模型（外键全貌见 8.1）。生效时机也不同：路由与降级是一次性配置、长期生效，灰度要按比例、按维度、按时间段反复调整。

这个域回答不了另外四件事。上游此刻通不通，数据面在真实调用时验证，控制面不探活；这次调用落到哪条链路、失败怎么兜，数据面执行本域下发的配置，控制面不解释 `strategy` 与 `weights`；限流与算力额度够不够，由流量管控域的 `rate_limit_rules` 与 `quotas` 承接——前者按 `dimension`、`limit_value`、`window_seconds` 描述限流维度、阈值与时间窗，控制面只存规则；后者按组织、成员或密钥维护 `quota_type`、`limit_value`、`used_value` 与 `reset_cycle`，控制面只累加已用量、不比较上限，真正的拒绝发生在数据面；这次调用花了多少，由观测与成本域的三本账承接：`request_logs` 一次调用记一行，`usage_records` 按天与小时记 token 用量，`cost_records` 按模型目录的两档单价把用量算成成本。

把执行留在数据面是有代价的。控制台上看到「路由规则已启用」，推不出「这条链路现在有流量」；看到「降级策略是 active」，也推不出「上游超时时会退到哪儿」。这两条推论都不成立，原因在 1.2 与 2.2。

### 1.2 控制面写配置，数据面做执行

控制面在这条链路上只做一件事：把策略存下来，然后交给数据面。

```mermaid
flowchart LR
  C["控制面\nCRUD + 权限 + 变更管控 + 审计"] --> DB[("routes\nfallback_policies\ngray_releases")]
  DB --> CFG["配置快照\n按组织打包"]
  CFG --> DP["数据面\n按版本号增量拉取"]
  DP --> EX["执行\n匹配 / 加权 / 重试 / 熔断"]
  DP --> US["用量回传\nPOST /internal/usage"]
```

控制面仓库里没有任何一段代码会去读 `routes.strategy`、`routes.weights`、`routes.priority`、`routes.match_conditions`、`routes.target_ids`、`fallback_policies.breaker_state`，然后据此改变行为。这六个字段在控制面里的全部作用，是被原样序列化进配置快照，交给数据面去解释：`strategy` 决定分发方式，`weights` 决定分流比例，`priority` 决定匹配顺序，`match_conditions` 决定这次调用匹不匹配，`target_ids` 决定候选后端，`breaker_state` 决定熔断器开合。

这不是缺陷，而是这个架构的分工。真正跑在请求路径上的逻辑必须跟着流量伸缩，放在一个低频的策略中心里既拖慢转发，也把信任边界搅在一起。控制面追求的是口径一致与可追溯，不是执行速度。数据面的内部接口契约共六个，全部挂 `/internal` 前缀并走 `X-Gateway-Token` 头鉴权，不出现在对外 OpenAPI 文档里：`GET /internal/gateway-config?version=&organization_id=` 按版本增量拉取配置快照（含厂商凭证明文）；`POST /internal/usage` 批量回传用量并做幂等去重、成本计算与额度扣减；`POST /internal/content-reviews` 批量回传内容审核结果；`POST /internal/alert-evaluation?organization_id=` 触发告警求值；`POST /internal/subscription-check` 做订阅生命周期巡检；`POST /internal/gateway-instances/{instance_id}/heartbeat` 上报实例心跳，实例不存在时自动创建。

### 1.3 谁会来改这三张表

按「变更原因 + 权限边界」的域划分判据，路由策略域的变更原因是流量调度策略调整，操作者是平台管理员。落到具体角色上，能写这三张表的是 `operator`（运营）与 `org_admin`（组织管理员），`auditor`（审计员）与 `member`（普通成员）一个写权限都没有。

这里有一个例外，它是整个域最特别的一处设计：`routes` 的修改与删除被变更管控拦住，5.3 会展开这条流程。路由规则实际上只有「新建」这一条常规操作路径，改它必须走变更申请。

## 2. 数据模型：三张表，各自记什么

### 2.1 routes 路由规则

| 字段 | 类型与约束 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `id` | String(36) 主键 | UUID4 | `UUIDMixin` |
| `organization_id` | String(36)，可空，带索引 | 操作者所在组织 | `TenantMixin` |
| `name` | String(128)，非空 | — | 路由名称 |
| `code` | String(128)，非空 | — | 路由编码，唯一性只在服务层检查 |
| `priority` | Integer，非空 | 0 | 数值越小越靠前，前端提示如此 |
| `match_conditions` | JSON，可空 | 无 | 匹配条件对象 |
| `target_type` | String(32)，非空 | `"model"` | 目标类型，自由字符串 |
| `target_ids` | JSON 数组，可空 | 无 | 目标后端 ID 列表 |
| `strategy` | String(32)，非空 | `"weighted"` | 分发策略，后端有枚举约束 |
| `weights` | JSON 对象，可空 | 无 | 各目标的权重 |
| `fallback_policy_id` | String(36)，可空，外键指向 `fallback_policies.id` | 无 | 挂哪条降级策略 |
| `status` | String(16)，非空 | `"enabled"` | 路由状态 |
| `description` | Text，可空 | 无 | 描述 |

三张表都继承 `UUIDMixin`、`TimestampMixin`、`TenantMixin` 三组混入，外加基类上的 `is_deleted` 软删标记。`created_at` 与 `updated_at` 是 timezone-aware 的时间戳。

`routes` 有三处与另外两张表不同。第一，`code` 没有数据库级唯一约束，唯一性靠服务层预检查（见 4.1）。第二，`strategy` 是本域唯一有后端枚举约束的字段。第三，`code` 与 `status` 都不在创建入参里——`RouteCreate` 没有这两个字段，`RouteUpdate` 里才有 `status`，`code` 两边都没有。

### 2.2 fallback_policies 重试降级与熔断策略

| 字段 | 类型与约束 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `id` | String(36) 主键 | UUID4 | |
| `organization_id` | String(36)，可空 | 操作者所在组织 | |
| `name` | String(128)，非空 | — | 策略名称 |
| `code` | String(128)，非空 | — | 策略编码，服务层检查唯一 |
| `max_retries` | Integer，非空 | 1 | 最大重试次数 |
| `retry_status_codes` | JSON 数组，可空 | 无 | 哪些状态码触发重试 |
| `timeout_ms` | Integer，非空 | 30000 | 超时毫秒 |
| `backoff_strategy` | String(16)，非空 | `"fixed"` | 退避方式，自由字符串 |
| `backoff_ms` | Integer，非空 | 500 | 退避间隔毫秒 |
| `breaker_threshold` | Integer，非空 | 5 | 熔断阈值 |
| `breaker_cooldown_ms` | Integer，非空 | 30000 | 熔断冷却毫秒 |
| `breaker_state` | String(16)，非空 | `"closed"` | 熔断器状态，存而不算 |
| `order_index` | Integer，非空 | 0 | 降级顺序 |
| `status` | String(16)，非空 | `"active"` | 策略状态 |

`breaker_state` 是这张表里最容易被误读的字段。它的默认值是 `closed`（正常），另有 `open`（已熔断）与 `half_open`（半开试探）两种取值；这三种取值只存在于控制台的字典表里，控制面不计算、不推进、不校验这个字段的流转。`status` 与 `breaker_state` 都不在 `FallbackPolicyCreate` 里，两者只能在更新时写。

### 2.3 gray_releases 灰度发布

| 字段 | 类型与约束 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `id` | String(36) 主键 | UUID4 | |
| `organization_id` | String(36)，可空 | 操作者所在组织 | |
| `name` | String(128)，非空 | — | 灰度名称 |
| `route_id` | String(36)，非空，外键指向 `routes.id` | — | 依附的路由规则 |
| `target_model_id` | String(36)，非空，外键指向 `models.id` | — | 灰度目标模型 |
| `traffic_percent` | Integer，非空 | 0 | 流量比例，创建与更新入参都限制 0–100 |
| `dimension` | JSON 对象，可空 | 无 | 灰度维度 |
| `start_at` | DateTime，可空 | 无 | 开始时间 |
| `end_at` | DateTime，可空 | 无 | 结束时间 |
| `status` | String(16)，非空 | `"planned"` | 灰度状态 |
| `description` | Text，可空 | 无 | 描述 |

这张表没有 `code` 字段。路由规则与降级策略都有编码、都有唯一性检查，灰度发布两样都没有，它靠 `name` 和外键定位。

`traffic_percent` 是本域唯一带取值范围校验的字段：`GrayReleaseCreate` 与 `GrayReleaseUpdate` 里的声明都是 `ge=0, le=100`。其它数字字段（超时、阈值、冷却、重试次数）都不校验上下限。

## 3. 字段与取值：枚举、默认值与自由值

### 3.1 strategy 是本域唯一有后端枚举的字段

`RouteStrategy` 枚举定义在 `app/common/enums.py`，五个取值：加权 `weighted`、轮询 `round_robin`、故障转移 `failover`、最低成本 `least_cost`、最低延迟 `lowest_latency`。创建与更新两个入参 schema 都用它做类型校验，传了枚举外的值会得到 10001 参数校验错误。

本域其它所有看起来像枚举的字段，后端都没有约束。`routes.status` 默认 `"enabled"`，取值来自前端下拉；`routes.target_type` 默认 `"model"`，取值来自前端输入提示「如 model / virtual_model」；`fallback_policies.status` 默认 `"active"`、`backoff_strategy` 默认 `"fixed"`、`breaker_state` 默认 `"closed"`，三者都只靠前端下拉收敛；`gray_releases.status` 默认 `"planned"`，唯一的约束点落在状态子端点的入参正则里。走 API 直接写库时，`routes.status` 写 `"active"` 或 `"disabled"` 都能存进去。

### 3.2 文档与代码不一致的几处

仓库里的 `docs/架构方案.md` 在这一域写得比代码更完整。差异集中在一批带括号的枚举说明上，写的时候一律以代码为准。

| 字段 | 文档声称 | 代码实际 | 前端提供 |
| --- | --- | --- | --- |
| `routes.target_type` | model / credential | 默认 `"model"`，无枚举 | 输入提示「如 model / virtual_model」 |
| `routes.status` | enabled / disabled | 默认 `"enabled"`，无枚举 | enabled / disabled |
| `fallback_policies.backoff_strategy` | fixed / exponential | 默认 `"fixed"`，无枚举 | fixed / linear / exponential |
| `fallback_policies.breaker_state` | closed / open / half_open | 默认 `"closed"`，无枚举 | closed / open / half_open |
| `gray_releases.status` | planned / running / paused / finished / rolled_back | 默认 `"planned"`，约束只出现在状态子端点的入参正则里 | 同文档五值 |
| `routes.code` | 租户内唯一 | 服务层预检查，无数据库约束 | 输入提示「全局唯一，如 chat-default」 |
| `routes.match_conditions` | JSON：model / tags / params / client_type | 无解析器，自由 JSON | 输入提示「如 `{"tenant": "org-1"}`」 |

`routes.code` 那一行值得单独留意：文档与前端提示都说唯一，但仓库里没有数据库级的唯一约束，唯一性是服务层在创建时查一次得到的。

### 3.3 JSON 列里放的是什么

三张表里一共有五个 JSON 列，控制面对它们一视同仁：存进去、原样取出，不解析、不校验结构。`routes.match_conditions` 声明为 `dict | None`，前端示例是 `{"tenant": "org-1"}`；`routes.target_ids` 声明为 `list | None`，示例是一组模型 ID；`routes.weights` 声明为 `dict | None`，示例是 `{"模型A的ID": 80, "模型B的ID": 20}`；`fallback_policies.retry_status_codes` 声明为 `list | None`，示例是 `[500, 502, 503]`；`gray_releases.dimension` 声明为 `dict | None`，示例是 `{"user_id": "u-1"}`。

`weights` 的键与 `target_ids` 的元素之间的对应关系，控制面不检查。写一份 `target_ids` 里没有的权重，或者写出总和不是 100 的权重，都不会报错。`dimension` 里的键是什么维度、值怎么比，同样由数据面决定。

`retry_status_codes` 是唯一有元素类型约束的 JSON 列：`FallbackPolicyCreate` 与 `FallbackPolicyUpdate` 都声明为 `list[int]`，塞进字符串会得到参数校验错误。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 唯一性检查：两个服务有，一个没有

`app/services/routing.py` 里三个服务类都继承 `CrudService`，但只有 `RouteService` 与 `FallbackPolicyService` 覆写了 `create_entity`。前两个在创建时查 `code` 是否重复，冲突时分别抛「路由编码已存在」与「策略编码已存在」；`GrayReleaseService` 没有覆写，创建时不查任何唯一性。

前两个服务的检查方式是 `repo.exists(code=...)`，仓储层在非超管场景下自动附加 `organization_id == org_id` 条件，所以查重范围是操作者所在租户。两个租户可以用同一个 `code` 建路由。

这个检查只在创建时跑一次，且发生在事务开启之前。数据库里没有 `routes.code` 的唯一约束兜底，两个并发的创建请求有机会同时通过检查、写进两行同编码的路由。

### 4.2 灰度状态没有状态机

`GrayReleaseService.change_status` 的全部实现是三行：取出对象、把 `status` 赋值成传入值、提交。

```python
async def change_status(self, entity_id: str, status: str) -> GrayRelease:
    release = await self.get(entity_id)
    release.status = status
    await self.session.commit()
    return release
```

没有前置状态校验，没有合法迁移表。`finished` 回到 `running` 合法，`planned` 直接跳到 `finished` 合法，从 `rolled_back` 跳到 `running` 也合法。唯一的约束在请求体上：`GrayReleaseStatusUpdate.status` 用正则 `^(planned|running|paused|finished|rolled_back)$` 圈定了五个合法取值。

这带来一个具体后果：一个已经 `finished` 的灰度发布可以被改回 `running`，控制面不会提示任何异常。它也不会因此自动生效——数据面拿不到灰度配置（见 9.3），所以状态改回去只是把控制台上的标签换了个样子。

### 4.3 事务边界、软删与租户过滤

三个服务都沿用 `CrudService` 的通用做法：事务边界在 service 层，`services/base.py` 的 `transaction(session)` 上下文管理器负责正常提交与异常回滚，仓储层只 `flush` 不 `commit`；软删只置 `db/base.py` 里 `Base.is_deleted` 标记，仓储层过滤读取；租户条件由 `repositories/base.py` 的 `scope()` 在仓储构造时注入。

这三件事对本域的直接后果是：删除一条路由规则之后它从列表里消失，库里那行还在；换一个租户的成员来读这条路由，拿到的是 404 而不是 403。关键词搜索的字段范围由各服务自己声明，三个服务声明得不一样，见 5.2。

## 5. 对外接口：端点与变更管控落点

### 5.1 端点清单

三个资源都由 `build_crud_router` 生成器产出端点，形态完全一致，只是路径、权限点与 schema 不同。

| 资源 | 端点 | 权限 |
| --- | --- | --- |
| 路由规则 | `GET` / `POST` `/api/v1/routing/routes`；`GET` / `PUT` / `DELETE` `/api/v1/routing/routes/{item_id}` | `routing:route:read` / `routing:route:write` |
| 降级策略 | `GET` / `POST` `/api/v1/routing/fallback-policies`；`GET` / `PUT` / `DELETE` `/api/v1/routing/fallback-policies/{item_id}` | `routing:fallback:read` / `routing:fallback:write` |
| 灰度发布 | `GET` / `POST` `/api/v1/routing/gray-releases`；`GET` / `PUT` / `DELETE` `/api/v1/routing/gray-releases/{item_id}` | `routing:gray:read` / `routing:gray:write` |

创建返回 201。灰度状态另有一个手写端点 `POST /api/v1/routing/gray-releases/{release_id}/status`，请求体是 `{"status": "planned|running|paused|finished|rolled_back"}`，复用 `routing:gray:write`，没有独立的权限点。它挂在灰度资源自己的路由上，所以路径与 `PUT /api/v1/routing/gray-releases/{item_id}` 是两个不同的端点；响应体是变更后的灰度发布完整对象，包在统一的 `ApiResponse` 里。

### 5.2 列表、搜索与分页的约定

列表端点接受 `page`、`page_size`、`keyword`、`sort` 四个查询参数，`page_size` 上限 200，`sort` 格式是 `字段:asc|desc`。排序字段必须是模型上真实存在的列，传错列名会得到 10001 校验错误而不是 500。

关键词搜索按各服务声明的 `search_fields` 做多字段 OR。路由规则与降级策略都是 `("name", "code")`，名称与编码都能命中；灰度发布只有 `("name",)`，在灰度发布页按路由 ID 或目标模型搜索，什么都搜不出来。

### 5.3 变更管控落在哪几处

关卡在通用 CRUD 路由生成器里，一处代码覆盖所有走生成器的受管控资源。判断依据是 `CrudSpec` 上的 `change_type` 字段命中配置项 `CHANGE_APPROVAL_RESOURCES`，默认 `route`、`quota`、`credential`、`apikey` 四类全开。

本域只有 `routes` 设了 `change_type="route"`，PUT 与 DELETE 都被拒绝；`fallback_policies` 与 `gray_releases` 没有设 `change_type`，两个方向都放行。被拦时的报错信息是「路由规则受变更管控，修改请通过『变更申请 → 审批 → 执行』流程完成」，删除时把「修改」换成「删除」；异常类型是 `BusinessError`，code 10002，HTTP 400。

`routes` 没有把 `govern_delete` 设为 `False`，所以删除同样走审批。降级策略与灰度发布不在 `CHANGE_APPROVAL_RESOURCES` 的可选值里，配置项也改不到它们。变更申请的执行过程在控制面完成：变更申请由 `change_requests` 表承载，申请人填写变更类型 `route`、目标路由 ID、变更前快照 `before_snapshot` 与变更后快照 `after_snapshot`，状态从 `pending` 经审批变为 `approved`（驳回为 `rejected`）；执行 `apply` 时按 `after_snapshot` 字段级覆盖目标 `routes` 行并置为 `applied`，回滚 `revert` 时按 `before_snapshot` 写回并置为 `reverted`。`ChangeRequestService` 的 `_TARGETS` 里含 `"route": Route`，因此路由规则能被自动执行与自动回滚；前端可自动执行的目标共五类：路由规则、算力额度、访问密钥、厂商凭证、套餐。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的权限点

本域共 6 个权限点，编码规则是 `routing:资源:动作`：

| 权限点码 | 名称 | 覆盖的操作 |
| --- | --- | --- |
| `routing:route:read` | 查看路由规则 | 路由规则的列表与详情 |
| `routing:route:write` | 编辑路由规则 | 路由规则的创建、变更申请与删除 |
| `routing:fallback:read` | 查看降级策略 | 降级策略的列表与详情 |
| `routing:fallback:write` | 编辑降级策略 | 降级策略的增删改 |
| `routing:gray:read` | 查看灰度发布 | 灰度发布的列表与详情 |
| `routing:gray:write` | 编辑灰度发布 | 灰度发布的增删改与状态变更 |

读权限挂在列表与详情端点上，写权限挂在创建、更新、删除端点上。灰度状态子端点复用 `routing:gray:write`，没有独立的码。

### 6.2 角色覆盖与超管旁路

内置角色通过前缀展开来覆盖权限点。`platform_admin` 平台超管、`org_admin` 组织管理员与 `operator` 运营都拿到本域全部 6 个码：前两者展开所有域，组织管理员只缺 `org:organization:write`；运营展开 `overview:`、`catalog:`、`routing:`、`traffic:`、`observability:` 五个前缀。`auditor` 审计员与 `member` 普通成员一个都没有：审计员只展开 `security:`、`audit:`、`observability:`，普通成员固定三个点。

`operator` 的展开前缀里有 `routing:`，所以它读与写都齐，能新建路由规则，但改不了既有路由——那一步受变更管控约束。

超管成员走 `is_super_admin` 标记，鉴权依赖直接放行，同时仓储层的租户过滤也会被旁路，可以跨租户读取路由数据。

## 7. 控制台：这个域长什么样

### 7.1 三个页面与各自的字段

控制台里「路由策略」是一个菜单组，图标 `Share`，下挂三个页面。路由规则页的路径是 `/routing/routes`，主要字段有匹配条件、目标列表、分发策略、权重、降级策略 ID 与优先级；重试降级与熔断页的前端路径是 `/routing/fallbacks`，调用的资源路径是 `/routing/fallback-policies`，主要字段有重试次数、触发重试状态码、超时、退避策略与间隔、熔断阈值与冷却、熔断状态、降级顺序；灰度发布页的路径是 `/routing/gray-releases`，主要字段有依附路由、目标模型、流量比例、灰度维度、开始与结束时间。

三个页面的副标题分别是：路由规则「维护一次调用应落到哪些后端模型及其分发策略。该资源受变更管控，修改需通过『变更申请 → 审批 → 执行』流程完成」；重试降级与熔断「配置重试次数、退避间隔、超时时间与熔断阈值，决定上游异常时的兜底行为」；灰度发布「把部分流量按比例切到新模型，支持按维度灰度并随时暂停或回滚」。

降级策略的菜单路径 `/routing/fallbacks` 与它调用的资源路径 `/routing/fallback-policies` 不一致，路径以后者为准。

### 7.2 表单里的特殊字段与行内动作

`code` 在路由规则与降级策略表单里只在创建时可填，创建后不可改；`status` 与 `breaker_state` 在降级策略表单里只在编辑时可写。路由规则页的可操作项只剩「新建」，没有编辑与删除；行内那个叫「变更管控」的动作点下去只弹一行灰色提示，不出表单。灰度发布页有一个自定义弹窗「变更灰度状态」，选目标状态下拉，提交到状态子端点。

路由规则的表单字段有十个：路由名称、路由编码（仅创建时可填）、优先级、分发策略、目标类型、目标 ID 列表、权重配置、降级策略 ID、匹配条件、描述。表单里没有状态字段——`routes.status` 在控制台上没有可改的地方。页面顶部还有一条黄色警示条：「路由规则已纳入变更管控」，副文案写着直接编辑或删除会被后端拒绝，要在变更申请流程里发起。改一条既有路由规则的入口在「变更与审计 → 变更申请」那边，不在这个页面上。

灰度状态弹窗显示当前灰度的名称、当前状态标签与目标状态下拉，选完提交到状态子端点，成功后提示「灰度状态已更新」并刷新列表。这条路径绕开了标准表单，所以不经过 `GrayReleaseUpdate` 的字段白名单。

三张表在控制台上一共有四套字典：分发策略 `weighted` / `round_robin` / `failover` / `least_cost` / `lowest_latency`，路由状态 `enabled` / `disabled`，熔断状态 `closed` / `open` / `half_open`，退避策略 `fixed` / `linear` / `exponential`。灰度状态的下拉与后端正则一致，五个值。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 出向与入向的外键

本域跨出三根外键，也被别的域指着三根。出向的两根在域内：`routes.fallback_policy_id` 指向 `fallback_policies.id`，`gray_releases.route_id` 指向 `routes.id`；第三根指向模型资源域，`gray_releases.target_model_id` 指向 `models.id`。

入向的三根分别来自虚拟模型与限流规则：`virtual_models.default_route_id` 指向 `routes.id`，`virtual_models.fallback_policy_id` 指向 `fallback_policies.id`，`rate_limit_rules.route_id` 指向 `routes.id`。前两根意味着本域改一条路由或降级策略，可能直接影响某个已发布虚拟模型的对外行为；后一根说明限流规则也能挂到路由上，它本身不参与本域的任何逻辑，只借一个 `route_id` 指过来。虚拟模型一侧的结构是 `virtual_models` 表：`default_route_id` 与 `fallback_policy_id` 都是可空外键，发布动作要求 `default_route_id` 非空，`status` 受 `draft` / `published` / `disabled` 约束；限流规则一侧的结构是 `rate_limit_rules` 表：`route_id` 可空，其余字段 `scope`、`limit_value`、`window_seconds`、`dimension`、`priority`、`status` 描述限流维度与阈值，控制面只保存规则，不参与本域路由逻辑。

变更与审计域对路由规则有反向依赖：`ChangeRequestService` 的自动执行目标表 `_TARGETS` 里含 `"route": Route`，所以路由规则的变更申请能被自动执行与自动回滚。前端变更类型的下拉也只有这五类可自动执行：路由规则、算力额度、访问密钥、厂商凭证、套餐。

### 8.2 配置快照里的位置与版本号

配置快照由 `GET /internal/gateway-config` 按组织打包。`routes` 与 `fallback_policies` 两张表整表在快照里，行字段原样序列化，也都参与版本号计算；`gray_releases` 整张表不在快照里，也不参与版本号计算。

版本号取参与下发的那几张表 `updated_at` 的最大值。改一条路由规则或一条降级策略会推进版本号，数据面下次拉取时就能拿到新配置。灰度发布不在快照里，这件事的后果比「少一张表」要大一些，见 9.3。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 路由匹配与目标选择的执行 | 数据面网关 | 控制面改完配置到线上生效之间有下发延迟 |
| 权重、优先级、匹配条件的解释 | 数据面网关 | 配置写得对不对，控制面无法校验，只能等线上表现 |
| 熔断器的开合与半开试探 | 数据面网关 | `breaker_state` 是人工写进去的值，不反映真实熔断状态 |
| 灰度流量的实际切分 | 数据面网关 | 灰度发布目前不产生任何线上效果 |
| 路由与降级策略的自动校验 | 暂不实现 | `weights` 与 `target_ids` 对不上、维度键写错，都要到运行时才暴露 |

### 9.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 灰度发布不在配置快照里 | 改灰度不推进版本号，数据面收不到 | 灰度发布目前只是一个带状态的记录 |
| 灰度状态没有状态机 | 任意合法取值之间可自由跳转 | `finished` 可退回 `running`，控制面不提示异常 |
| 灰度的依附路由不可改 | `GrayReleaseUpdate` 不含 `route_id` | 换依附路由只能重建，旧记录靠删除清理 |
| 编码唯一性无数据库约束 | 仅服务层创建时查一次，查询在事务外 | 并发创建可能写入同编码的两行 |
| 状态类字段无枚举约束 | 除 `strategy` 外都可写入任意字符串 | 拼写错误不会被发现，只能靠前端下拉兜住 |
| JSON 列无结构校验 | 五个 JSON 列只存不解析 | 权重与目标对不上、维度键写错不会被拦下 |
| 路由规则只能新建 | PUT 与 DELETE 均被变更管控拦住 | 改配置要走变更申请，多一道流程 |
| `routes.status` 无控制台入口 | 表单里没有状态字段 | 启停路由只能从变更申请或 API 走 |
| 降级策略与灰度不受变更管控 | `change_type` 未设，PUT 与 DELETE 都放行 | 影响线上兜底行为的改动不受审批约束 |

### 9.3 代码里那些不显然的事实

| 事实 | 表现 | 容易搞反的地方 |
| --- | --- | --- |
| 三个字段没有常规修改路径 | `routes.status` 只能走变更申请，`gray_releases.status` 只能走状态子端点，`gray_releases.route_id` 只能重建一条灰度 | 以为更新接口能改这三个字段 |
| 灰度的依附路由写死了 | `gray_releases.route_id` 只在 `GrayReleaseCreate` 里出现，更新入参不含它 | 以为能把一段灰度流量从路由 A 挪到路由 B |
| 编码唯一性只到服务层 | 一次 `exists` 查询，在事务开启之前 | 以为数据库会挡住同编码的两行 |
| 编码的唯一范围是租户内 | `exists` 走仓储层的租户作用域 | 以为 `code` 全局唯一，前端提示「全局唯一」也不准确 |
| 灰度整表不进配置快照 | 不在快照打包清单里，也不在参与版本号计算的六张表里 | 以为改灰度能让数据面换配置 |
| 灰度状态改回去没有效果 | `change_status` 只改控制台上的标签 | 以为状态回滚能让灰度重新生效 |
| 搜索字段只有名称 | `GrayReleaseService.search_fields` 只有 `name` | 以为能按路由 ID 或目标模型搜灰度 |

这些不是实现缺失的疏漏，而是灰度能力尚未接到数据面契约上——控制面这一侧先立好了表、接口与权限，执行侧还没接。控制台的灰度发布页面上「随时暂停或回滚」这句话，在当前代码下描述的是一种数据面之外的、纯记录性的操作。

## 10. 落地反思

### 10.1 这一域换来了什么

路由策略域把一次调用的走向拆成了三份可以分别修改的声明：走哪些后端、出事怎么退、一部分流量怎么切。三份声明各自有表、有端点、有权限点、有变更路径，改一份不必动另外两份。控制面负责把声明写清楚并下发，数据面负责按声明执行；这条分工让控制面可以低频改、慢慢审，数据面可以按流量扩、就近部署。

权限与变更管控把「谁能改」也钉住了。本域六个权限点覆盖三张表的读写，运营与组织管理员拿到全部六个，审计员与普通成员一个都没有；路由规则的修改与删除还要再过一道变更申请。对一次排障来说，这套结构至少能回答两个问题：这次调用按哪份声明走，这份声明是谁改的。

### 10.2 代价与适用边界

代价集中在「控制面不替你做主」这件事上。`match_conditions`、`target_type`、`weights`、`dimension` 都是自由 JSON 或自由字符串，控制面只存不解析，写错了不会当场报错，要等数据面的真实调用暴露；`code` 的唯一性只到服务层，并发创建可能留下同编码的两行；状态类字段除了 `strategy` 都没有枚举约束，拼写错误只能靠前端下拉兜住；灰度发布整表不进快照，改比例、改状态都只是控制台上的记录，不影响线上流量。

这套模型适合「策略低频调整、执行交给独立数据面、改动需要留痕」的场景。如果团队只有一条固定链路、没有灰度与降级需求，三张表与一套变更管控带来的配置成本会高于收益；如果要求控制面实时知道每条链路的执行结果，这套「声明与执行分离」的结构也答不上来。判断要不要用这套模型，有一个直接的问题：改一条路由之后，你能不能在调用明细里验证它真的按新配置走了，而不是只看控制台的启用状态。

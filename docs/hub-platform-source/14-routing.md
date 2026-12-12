# 模块 03 · 路由策略

> 路由策略域管着三张表：一张决定一次调用该落到哪些后端，一张写清上游异常时怎么退，一张把一部分流量切给新模型。本篇逐字段拆解这三张表的模型、取值、服务层规则、接口与权限，并说明一件容易被误解的事——控制面只负责把这些配置写好下发，执行路由的是数据面。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 三张表各管一段链路、控制面与数据面的分工、谁来改这些配置 | 3 节 |
| 2 | 三张表的数据模型 | `routes`、`fallback_policies`、`gray_releases` 的字段与约束 | 3 节 |
| 3 | 关键字段与实际取值 | 唯一有枚举约束的字段、只有默认值的自由字符串、JSON 列放什么 | 3 节 |
| 4 | 服务层规则与状态流转 | 唯一性检查的缺口、灰度状态没有状态机、事务与租户边界 | 3 节 |
| 5 | 接口清单 | 三组标准 CRUD、灰度状态子端点、变更管控关卡落点 | 3 节 |
| 6 | 权限点 | 六个权限点、内置角色的覆盖方式、超管旁路 | 2 节 |
| 7 | 控制台页面与交互 | 三个页面的字段构成、路由规则页只剩新建、灰度状态弹窗 | 3 节 |
| 8 | 与其它域的耦合 | 出向与入向的外键、配置快照里的位置与版本号 | 2 节 |
| 9 | 代码里那些不显然的事实 | 改不动的字段、唯一性只到服务层、灰度整表不进快照 | 4 节 |
| 10 | 不做的事与已知限制 | 刻意不管的部分、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart LR
  U["控制台操作"] --> A["/api/v1/routing"]
  A --> R["routes\n路由规则"]
  A --> F["fallback_policies\n降级策略"]
  A --> G["gray_releases\n灰度发布"]
  R --> S["配置快照\nGET /internal/gateway-config"]
  F --> S
  S --> D["数据面网关\n执行匹配、分发、重试、熔断"]
  G -.未进入快照.-> D
  CC["变更管控关卡\nroute"] --> A
```

## 1. 这个域管什么

### 1.1 三张表管三段不同的链路

一次调用从进入网关到落到某个上游模型，中间要回答三个问题。这三个问题分别由三张表承载，各自的字段、约束与变更时机都不一样。

| 表 | 回答的问题 | 主要字段 | 典型变更原因 |
| --- | --- | --- | --- |
| `routes` | 这次调用该去哪些后端、按什么方式分 | `match_conditions`、`target_ids`、`strategy`、`weights`、`priority` | 换上游、切分流比例 |
| `fallback_policies` | 上游超时或报错时怎么退 | `max_retries`、`retry_status_codes`、`timeout_ms`、`backoff_*`、`breaker_*` | 调整容错参数 |
| `gray_releases` | 一部分流量先走新模型 | `route_id`、`target_model_id`、`traffic_percent`、`dimension` | 模型换代灰度 |

`routes` 与 `fallback_policies` 通过外键 `routes.fallback_policy_id` 连在一起：一条路由规则可以挂一条降级策略，不挂就意味着这条链路上没有兜底配置。`gray_releases` 则通过 `route_id` 依附到某条路由规则，通过 `target_model_id` 指向模型目录里的一个模型。

这三张表加起来描述的是一条完整的调用链策略，但它们的生效时机不同：路由与降级是一次性配置、长期生效，灰度则要按比例、按维度、按时间段反复调整。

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

关键在于：控制面仓库里没有任何一段代码会去读 `routes.strategy`、`routes.weights`、`routes.priority`、`routes.match_conditions`、`routes.target_ids`、`fallback_policies.breaker_state` 然后据此改变行为。这些字段在控制面里的全部作用，是被原样序列化进配置快照，交给数据面去解释。

| 字段 | 控制面做什么 | 谁解释它 |
| --- | --- | --- |
| `strategy` | 存进快照 | 数据面选分发方式 |
| `weights` | 存进快照 | 数据面算分流比例 |
| `priority` | 存进快照 | 数据面排匹配顺序 |
| `match_conditions` | 存进快照 | 数据面判断这次调用匹不匹配 |
| `target_ids` | 存进快照 | 数据面选目标后端 |
| `breaker_state` | 存进快照 | 数据面判断熔断器开合 |

这不是缺陷，而是这个架构的分工：真正跑在请求路径上的逻辑必须跟着流量伸缩，放在一个低频的策略中心里既拖慢转发，也把信任边界搅在一起。控制面追求的是口径一致与可追溯，不是执行速度。

### 1.3 谁会来改这三张表

按「变更原因 + 权限边界」的域划分判据，路由策略域的变更原因是流量调度策略调整，操作者是平台管理员。落到具体角色上，能写这三张表的是 `operator`（运营）与 `org_admin`（组织管理员），`auditor`（审计员）与 `member`（普通成员）一个写权限都没有。

这里有一个例外，它是整个域最特别的一处设计：`routes` 的修改与删除被变更管控拦住，详见 5.3。路由规则实际上只有「新建」这一条常规操作路径，改它必须走变更申请。

## 2. 三张表的数据模型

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

`breaker_state` 是这张表里最容易被误读的字段。它的默认值是 `closed`（正常），另有 `open`（已熔断）与 `half_open`（半开试探）两种取值——这三种取值只存在于控制台的字典表里，控制面不计算、不推进、不校验这个字段的流转。

`status` 与 `breaker_state` 都不在 `FallbackPolicyCreate` 里，两者只能在更新时写。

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

这张表没有 `code` 字段。路由规则与降级策略都有编码、都有唯一性检查，灰度发布两样都没有——它靠 `name` 和外键定位。

`traffic_percent` 是本域唯一带取值范围校验的字段：`GrayReleaseCreate` 与 `GrayReleaseUpdate` 里的声明都是 `ge=0, le=100`。其它数字字段（超时、阈值、冷却、重试次数）都不校验上下限。

## 3. 关键字段与实际取值

### 3.1 strategy 是本域唯一有后端枚举的字段

`RouteStrategy` 枚举定义在 `app/common/enums.py`，五个取值：加权 `weighted`、轮询 `round_robin`、故障转移 `failover`、最低成本 `least_cost`、最低延迟 `lowest_latency`。创建与更新两个入参 schema 都用它做类型校验，传了枚举外的值会得到 10001 参数校验错误。

本域其它所有看起来像枚举的字段，后端都没有约束：

| 字段 | 后端约束 | 取值来源 |
| --- | --- | --- |
| `strategy` | `RouteStrategy` 枚举，5 个取值 | 后端校验 |
| `routes.status` | 无，默认 `"enabled"` | 前端下拉 |
| `routes.target_type` | 无，默认 `"model"` | 前端输入提示 |
| `fallback_policies.status` | 无，默认 `"active"` | 前端下拉 |
| `fallback_policies.backoff_strategy` | 无，默认 `"fixed"` | 前端下拉 |
| `fallback_policies.breaker_state` | 无，默认 `"closed"` | 前端下拉 |
| `gray_releases.status` | 无，默认 `"planned"` | 状态子端点的正则 |

后端只认五种 `strategy`，其余取值靠前端下拉框收敛，服务层不校验、仓储层不约束。走 API 直接写库时，`routes.status` 写 `"active"` 或 `"disabled"` 都能存进去。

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

三张表里一共有五个 JSON 列，控制面对它们一视同仁——存进去、原样取出，不解析、不校验结构。

| 列 | 所属表 | 声明类型 | 前端给的示例 |
| --- | --- | --- | --- |
| `match_conditions` | `routes` | `dict \| None` | `{"tenant": "org-1"}` |
| `target_ids` | `routes` | `list \| None` | `["模型A的ID","模型B的ID"]` |
| `weights` | `routes` | `dict \| None` | `{"模型A的ID": 80, "模型B的ID": 20}` |
| `retry_status_codes` | `fallback_policies` | `list \| None` | `[500, 502, 503]` |
| `dimension` | `gray_releases` | `dict \| None` | `{"user_id": "u-1"}` |

`weights` 的键与 `target_ids` 的元素之间的对应关系，控制面不检查。写一份 `target_ids` 里没有的权重，或者写出总和不是 100 的权重，都不会报错。`dimension` 里的键是什么维度、值怎么比，同样由数据面决定。

`retry_status_codes` 是唯一有元素类型约束的 JSON 列：`FallbackPolicyCreate` 与 `FallbackPolicyUpdate` 都声明为 `list[int]`，塞进字符串会得到参数校验错误。

## 4. 服务层规则与状态流转

### 4.1 唯一性检查：两个服务有，一个没有

`app/services/routing.py` 里三个服务类都继承 `CrudService`，但只有两个覆写了 `create_entity`。

| 服务类 | 覆写 `create_entity` | 创建时校验 | 冲突提示 |
| --- | --- | --- | --- |
| `RouteService` | 是 | `code` 不重复 | `路由编码已存在` |
| `FallbackPolicyService` | 是 | `code` 不重复 | `策略编码已存在` |
| `GrayReleaseService` | 否 | 无 | — |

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

没有前置状态校验，没有合法迁移表。`finished` 回到 `running` 合法，`planned` 直接跳到 `finished` 合法，从 `rolled_back` 跳到 `running` 也合法。唯一的约束在请求体上——`GrayReleaseStatusUpdate.status` 用正则 `^(planned|running|paused|finished|rolled_back)$` 圈定了五个合法取值。

这带来一个具体后果：一个已经 `finished` 的灰度发布可以被改回 `running`，控制面不会提示任何异常。它也不会因此自动生效——数据面拿不到灰度配置（见 9.3），所以状态改回去只是把控制台上的标签换了个样子。

### 4.3 事务边界、软删与租户过滤

三个服务都沿用 `CrudService` 的通用做法：事务边界在 service 层，仓储层只 `flush` 不 `commit`；软删只置 `is_deleted` 标记，仓储层过滤读取；租户条件由 `BaseRepository` 构造时注入。

| 机制 | 落点 | 对本域的影响 |
| --- | --- | --- |
| 事务 | `services/base.py` 的 `transaction(session)` 上下文管理器 | 正常提交、异常回滚 |
| 软删 | `db/base.py` 的 `Base.is_deleted` | 删除后列表查不到，历史行仍在 |
| 租户过滤 | `repositories/base.py` 的 `scope()` | 跨租户读取返回 404 而不是 403 |
| 关键词搜索 | `_apply_keyword` 对 `search_fields` 做多字段 OR | 三个服务的搜索字段各不相同 |

搜索字段这一项在控制台上的差异是能看出来的：路由规则与降级策略按 `name` 与 `code` 两个字段模糊匹配，灰度发布只按 `name` 匹配。在灰度发布页按路由 ID 或目标模型搜索，什么都搜不出来。

## 5. 接口清单

### 5.1 三组标准 CRUD

三个资源都由 `build_crud_router` 生成器产出端点，形态完全一致，只是路径、权限点与 schema 不同。

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/v1/routing/routes` | `routing:route:read` | 列表，分页 |
| GET | `/api/v1/routing/routes/{item_id}` | `routing:route:read` | 详情 |
| POST | `/api/v1/routing/routes` | `routing:route:write` | 创建，返回 201 |
| PUT | `/api/v1/routing/routes/{item_id}` | `routing:route:write` | 更新，被变更管控拦住 |
| DELETE | `/api/v1/routing/routes/{item_id}` | `routing:route:write` | 删除，被变更管控拦住 |
| GET | `/api/v1/routing/fallback-policies` | `routing:fallback:read` | 列表 |
| GET | `/api/v1/routing/fallback-policies/{item_id}` | `routing:fallback:read` | 详情 |
| POST | `/api/v1/routing/fallback-policies` | `routing:fallback:write` | 创建，返回 201 |
| PUT | `/api/v1/routing/fallback-policies/{item_id}` | `routing:fallback:write` | 更新 |
| DELETE | `/api/v1/routing/fallback-policies/{item_id}` | `routing:fallback:write` | 删除 |
| GET | `/api/v1/routing/gray-releases` | `routing:gray:read` | 列表 |
| GET | `/api/v1/routing/gray-releases/{item_id}` | `routing:gray:read` | 详情 |
| POST | `/api/v1/routing/gray-releases` | `routing:gray:write` | 创建，返回 201 |
| PUT | `/api/v1/routing/gray-releases/{item_id}` | `routing:gray:write` | 更新 |
| DELETE | `/api/v1/routing/gray-releases/{item_id}` | `routing:gray:write` | 删除 |

列表端点接受 `page`、`page_size`、`keyword`、`sort` 四个查询参数，`page_size` 上限 200，`sort` 格式是 `字段:asc|desc`。排序字段必须是模型上真实存在的列，传错列名会得到 10001 校验错误而不是 500。

### 5.2 灰度状态子端点

`gray_releases` 有一个手写端点，不走生成器：

| 方法 | 路径 | 权限 | 请求体 |
| --- | --- | --- | --- |
| POST | `/api/v1/routing/gray-releases/{release_id}/status` | `routing:gray:write` | `{"status": "planned\|running\|paused\|finished\|rolled_back"}` |

它挂在灰度资源自己的路由上，所以路径与 `PUT /api/v1/routing/gray-releases/{item_id}` 是两个不同的端点。响应体是变更后的灰度发布完整对象，包在统一的 `ApiResponse` 里。

这个端点没有单独的权限点——改状态和改灰度发布其它字段共用 `routing:gray:write`。

### 5.3 变更管控关卡落在哪两处

关卡在通用 CRUD 路由生成器里，一处代码覆盖所有走生成器的受管控资源。判断依据是 `CrudSpec` 上的 `change_type` 字段命中配置项 `CHANGE_APPROVAL_RESOURCES`（默认 `route`、`quota`、`credential`、`apikey` 四类全开）。

本域只有 `routes` 设了 `change_type="route"`：

| 资源 | `change_type` | PUT | DELETE |
| --- | --- | --- | --- |
| `routes` | `"route"` | 拒绝 | 拒绝 |
| `fallback_policies` | 无 | 放行 | 放行 |
| `gray_releases` | 无 | 放行 | 放行 |

被拦时的报错信息是 `路由规则受变更管控，修改请通过「变更申请 → 审批 → 执行」流程完成`，删除时把「修改」换成「删除」。异常类型是 `BusinessError`，code 10002，HTTP 400。

`routes` 没有把 `govern_delete` 设为 `False`，所以删除同样走审批。降级策略与灰度发布没有设 `change_type`，两个方向都放行——它们不在 `CHANGE_APPROVAL_RESOURCES` 的可选值里，配置项也改不到它们。

## 6. 权限点

### 6.1 六个权限点的分工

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

内置角色通过前缀展开来覆盖权限点：

| 角色 | 对本域的覆盖 | 来源 |
| --- | --- | --- |
| `platform_admin` 平台超管 | 全部 6 个 | 展开所有域 |
| `org_admin` 组织管理员 | 全部 6 个 | 展开所有域，除 `org:organization:write` |
| `operator` 运营 | 全部 6 个 | 展开 `overview:` `catalog:` `routing:` `traffic:` `observability:` |
| `auditor` 审计员 | 无 | 只展开 `security:` `audit:` `observability:` |
| `member` 普通成员 | 无 | 固定三个点 |

`operator` 的展开前缀里有 `routing:`，所以它拿到的是本域全部 6 个码——读与写都齐，能改路由规则的新建但改不了既有路由（受变更管控约束）。

超管成员走 `is_super_admin` 标记，鉴权依赖直接放行，同时仓储层的租户过滤也会被旁路，可以跨租户读取路由数据。

## 7. 控制台页面与交互

### 7.1 三个页面与各自的字段

控制台里「路由策略」是一个菜单组，图标 `Share`，下挂三个页面：

| 菜单标题 | 前端路由 | 资源路径 | 主要字段 |
| --- | --- | --- | --- |
| 路由规则 | `/routing/routes` | `/routing/routes` | 匹配条件、目标列表、分发策略、权重、降级策略 ID、优先级 |
| 重试降级与熔断 | `/routing/fallbacks` | `/routing/fallback-policies` | 重试次数、触发重试状态码、超时、退避策略与间隔、熔断阈值与冷却、熔断状态、降级顺序 |
| 灰度发布 | `/routing/gray-releases` | `/routing/gray-releases` | 依附路由、目标模型、流量比例、灰度维度、开始与结束时间 |

三个页面的副标题分别是：

- 路由规则：「维护一次调用应落到哪些后端模型及其分发策略。该资源受变更管控，修改需通过「变更申请 → 审批 → 执行」流程完成」
- 重试降级与熔断：「配置重试次数、退避间隔、超时时间与熔断阈值，决定上游异常时的兜底行为」
- 灰度发布：「把部分流量按比例切到新模型，支持按维度灰度并随时暂停或回滚」

降级策略的菜单路径 `/routing/fallbacks` 与它调用的资源路径 `/routing/fallback-policies` 不一致，路径以后者为准。

### 7.2 路由规则页只剩新建

`routesResource` 的描述符里 `creatable: true, editable: false, deletable: false`。加上后端的关卡，路由规则页在控制台上的可操作项只剩「新建」。

页面顶部还有一条黄色警示条：「路由规则已纳入变更管控」，副文案写着直接编辑或删除会被后端拒绝，要在变更申请流程里发起。

表格的行内操作只有一项，叫「变更管控」，点击后弹出一行灰色提示，内容与警示条一致，并不出任何表单。改一条既有路由规则的入口在「变更与审计 → 变更申请」那边，不在这个页面上。

路由规则的表单字段有十个：路由名称、路由编码（仅创建时可填）、优先级、分发策略、目标类型、目标 ID 列表、权重配置、降级策略 ID、匹配条件、描述。表单里没有状态字段——`routes.status` 在控制台上没有可改的地方。

### 7.3 灰度状态弹窗与几套字典

灰度发布页多了一个自定义弹窗「变更灰度状态」，里面显示当前灰度的名称、当前状态标签与目标状态下拉，选完提交到状态子端点，成功后提示「灰度状态已更新」并刷新列表。这条路径绕开了标准表单，所以不经过 `GrayReleaseUpdate` 的字段白名单。

三张表在控制台上一共有四套字典：分发策略 `weighted` / `round_robin` / `failover` / `least_cost` / `lowest_latency`，路由状态 `enabled` / `disabled`，熔断状态 `closed` / `open` / `half_open`，退避策略 `fixed` / `linear` / `exponential`。灰度状态的下拉与后端正则一致，五个值。

路由规则的 `code` 字段在表单上是仅创建时可填，降级策略的 `code` 与 `breaker_state`、`status` 同样分别标了仅创建与仅编辑。

## 8. 与其它域的耦合

### 8.1 出向与入向的外键

本域跨出三根外键，也被别的域指着三根。

| 方向 | 外键 | 指向 | 性质 |
| --- | --- | --- | --- |
| 出向 | `routes.fallback_policy_id` | `fallback_policies.id` | 域内 |
| 出向 | `gray_releases.route_id` | `routes.id` | 域内 |
| 出向 | `gray_releases.target_model_id` | `models.id` | 指向模型资源域 |
| 入向 | `virtual_models.default_route_id` | `routes.id` | 虚拟模型绑定默认路由 |
| 入向 | `virtual_models.fallback_policy_id` | `fallback_policies.id` | 虚拟模型绑定降级策略 |
| 入向 | `rate_limit_rules.route_id` | `routes.id` | 限流规则挂在路由上 |

`virtual_models` 的这两根反向外键意味着：本域改一条路由或降级策略，可能直接影响某个已发布虚拟模型的对外行为。反过来，流量管控域的限流规则也能挂到路由上——限流规则本身不参与本域的任何逻辑，只借一个 `route_id` 指过来。

变更与审计域对路由规则有反向依赖：`ChangeRequestService` 的自动执行目标表 `_TARGETS` 里含 `"route": Route`，所以路由规则的变更申请能被自动执行与自动回滚。前端变更类型的下拉也只有这五类可自动执行：路由规则、算力额度、访问密钥、厂商凭证、套餐。

### 8.2 配置快照里的位置与版本号

配置快照由 `GET /internal/gateway-config` 按组织打包。`routes` 与 `fallback_policies` 两张表整表在快照里，行字段原样序列化。

| 表 | 在快照里 | 参与版本号计算 |
| --- | --- | --- |
| `routes` | 是 | 是 |
| `fallback_policies` | 是 | 是 |
| `gray_releases` | 否 | 否 |

版本号取参与下发的那几张表 `updated_at` 的最大值。改一条路由规则或一条降级策略会推进版本号，数据面下次拉取时就能拿到新配置。

灰度发布整张表不在快照里，这件事的后果比「少一张表」要大一些，展开在下一章。

## 9. 代码里那些不显然的事实

### 9.1 三个字段没有常规修改路径

| 字段 | 想改它只能走 | 为什么 |
| --- | --- | --- |
| `routes.status` | 变更申请 | 唯一能写它的端点是 PUT，PUT 被变更管控拦住 |
| `gray_releases.status` | 状态子端点 | `GrayReleaseUpdate` 里没有 `status` 字段 |
| `gray_releases.route_id` | 重建一条灰度 | `GrayReleaseUpdate` 里没有 `route_id` 字段 |

第三条常被忽略：`gray_releases.route_id` 只在 `GrayReleaseCreate` 里出现，更新入参不含它。灰度发布一旦建好，依附的路由规则就定死了。要把一段灰度流量从路由 A 挪到路由 B，只能新建一条灰度发布，然后按 4.2 的说法——旧的改状态改不掉，只能删。

### 9.2 编码唯一性只到服务层为止

`routes.code` 与 `fallback_policies.code` 的唯一性来自服务层创建时的一次 `exists` 查询，数据库没有唯一约束兜底，查询还发生在事务开启之前。并发创建同名路由存在同时通过检查的可能。

另外，`exists` 查询走的是仓储层的租户作用域，非超管场景下只查自己组织，所以 `code` 的实际唯一范围是租户内。文档里「租户内唯一」这个说法与代码行为一致，前端输入提示里的「全局唯一」则不准确。

### 9.3 灰度发布整表不进配置快照

配置快照的打包代码里逐张列出了要下发的表：虚拟模型、路由规则、降级策略、限流规则、缓存策略、算力额度、护栏规则、厂商、模型、凭证。灰度发布不在其中，`_CONFIG_MODELS` 参与版本号计算的六张表里也没有它。

三个后果叠在一起：

| 后果 | 表现 |
| --- | --- |
| 数据面拿不到灰度配置 | `traffic_percent` 与 `dimension` 没有送达方 |
| 改灰度不推进版本号 | 数据面不会因为灰度变更而重新拉取配置 |
| 状态流转没有实际效果 | `change_status` 改的是控制台上的标签 |

控制台的灰度发布页面上「随时暂停或回滚」这句话，在当前代码下描述的是一种数据面之外的、纯记录性的操作。这不是实现缺失的疏漏，而是灰度能力尚未接到数据面契约上——控制面这一侧先立好了表、接口与权限，执行侧还没接。

### 9.4 搜索字段三者不同

| 服务 | `search_fields` | 关键词能命中什么 |
| --- | --- | --- |
| `RouteService` | `("name", "code")` | 名称、编码 |
| `FallbackPolicyService` | `("name", "code")` | 名称、编码 |
| `GrayReleaseService` | `("name",)` | 只有名称 |

灰度发布页的搜索框按名称模糊匹配。按路由 ID、目标模型 ID 或描述搜索都搜不到结果——这三个字段在搜索路径上完全不参与。

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 路由匹配与目标选择的执行 | 数据面网关 | 控制面改完配置到线上生效之间有下发延迟 |
| 权重、优先级、匹配条件的解释 | 数据面网关 | 配置写得对不对，控制面无法校验，只能等线上表现 |
| 熔断器的开合与半开试探 | 数据面网关 | `breaker_state` 是人工写进去的值，不反映真实熔断状态 |
| 灰度流量的实际切分 | 数据面网关 | 灰度发布目前不产生任何线上效果 |
| 路由与降级策略的自动校验 | 暂不实现 | `weights` 与 `target_ids` 对不上、维度键写错，都要到运行时才暴露 |

### 10.2 已知限制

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

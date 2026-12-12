# 模块 04 · 流量管控

> 流量管控域管四样东西：限流规则、算力额度、缓存策略与网关实例注册表；控制面负责把规则存下来、把用量累加上去，拦截与执行由数据面完成。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 四张表的分工、控制面在这条链上的位置、一次调用命中哪些额度 | 3 节 |
| 2 | 四张表的数据模型 | 逐表列字段、约束与默认值 | 4 节 |
| 3 | 关键字段与实际取值 | 带类型约束的字段、默认值清单、JSON 列的形状 | 3 节 |
| 4 | 服务层规则与额度扣减 | 基类默认行为、三归属扣减、重置周期、使用率口径 | 4 节 |
| 5 | 接口清单 | 五个资源的端点、额度用量查询、数据面心跳 | 3 节 |
| 6 | 权限点 | 七个权限点码、写权限的复用、变更管控的适用范围 | 3 节 |
| 7 | 控制台页面与交互 | 四个菜单页、额度页的三个百分比、页面文案与实际能力的落差 | 3 节 |
| 8 | 与其它域的耦合 | 外键、配置快照下发、心跳自动注册 | 3 节 |
| 9 | 代码里那些不显然的事实 | 文档、代码与前端的三套词汇、几条反直觉的规则 | 2 节 |
| 10 | 不做的事与已知限制 | 刻意不管的部分、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  A["限流规则\nrate_limit_rules"] --> D["配置快照\nGET /internal/gateway-config"]
  B["缓存策略\ncache_policies"] --> D
  C["算力额度\nquotas"] --> D
  D --> E["数据面网关实例\n执行限流 / 缓存 / 额度判定"]
  F["网关实例注册表\ngateway_instances"] -->|心跳| G["控制面\n自动登记实例"]
  E -->|POST /internal/usage| H["用量入库\nservices/usage.py"]
  H -->|累加 used_value| C
  H --> I["调用明细 / 用量记录 / 成本记录"]
```

## 1. 这个域管什么

### 1.1 四张表，两种性质

流量管控是十个业务域里的第四个，路由前缀 `/api/v1/traffic`，Tag 为「流量管控」。域里有四张表，性质分两种：配置与登记类有三张，运行时状态类有一张。

| 表 | 装什么 | 谁写 | 谁读 |
| --- | --- | --- | --- |
| `rate_limit_rules` | 限流规则：作用域、阈值、时间窗 | 容量负责人在控制台改 | 数据面随配置快照取 |
| `cache_policies` | 缓存策略：模式、过期时间、绕过条件 | 控制台改 | 数据面随配置快照取 |
| `gateway_instances` | 数据面网关实例注册表 | 数据面心跳自动写 | 控制台列表页 |
| `quotas` | 算力额度：上限、已用、重置周期 | 人工改上限，用量入库自动累加已用 | 控制台自己累加，数据面随快照取 |

`quotas` 与另外三张的差别在于它有两个来源在写同一行：人写 `limit_value`，机器写 `used_value`。这一行既是配置也是计数器，所以它也是四张表里唯一一张在每次调用后都会变动的表。

### 1.2 控制面在这条链上的位置

这个域最容易被误读的地方，是「限流」和「额度」这两个词暗示了拦截。代码里没有这条链路：控制面只计数，不设闸门。

```mermaid
flowchart LR
  subgraph CP["控制面 · 管理中枢"]
    Q["quotas.used_value\n只累加"]
    R["rate_limit_rules\n只存储"]
    C["cache_policies\n只存储"]
  end
  subgraph DP["数据面 · 网关引擎"]
    G["判定与拦截\n按快照执行"]
  end
  U["POST /internal/usage\n用量回传"] --> Q
  R -->|配置快照| G
  C -->|配置快照| G
  Q -->|配置快照| G
  G -->|超额 / 超限的拒绝| X["业务调用方"]
```

两条线各走各的：

| 线 | 控制面做的事 | 数据面的事 |
| --- | --- | --- |
| 额度 | 收到用量后累加 `used_value` | 拿 `limit_value` 判断要不要放行 |
| 限流 | 存下规则，不解析、不执行 | 按规则判窗口内是否超阈值 |
| 缓存 | 存下策略，不算命中率 | 按模式命中或绕过 |

控制面这一侧的额度累加函数从不读取 `limit_value` 做比较，也从不读取 `overage_policy` 做分支。`overage_policy` 这个字段在代码库里出现在模型定义、Pydantic 契约、种子数据与前端字典四处，没有任何一处把它读进判断里。

限流规则与缓存策略也一样：控制面没有解析 `scope` 语义、没有滑动窗口计算、没有缓存键构造。它做的事止于「把这些行放进配置快照」。

### 1.3 一次调用会命中哪些额度

额度扣减的入口是 `POST /internal/usage`，触发点在用量入库事务的最后一段。候选额度由三个归属条件拼成，任何一个成立就算命中：

```text
target_type = "organization" AND target_id = 本次调用的 organization_id
target_type = "member"       AND target_id = 本次调用的 member_id
target_type = "api_key"      AND target_id = 本次调用的 api_key_id
```

三个条件是「或」的关系，一条调用可以同时命中三条额度行并分别累加。`member_id` 与 `api_key_id` 为空时对应的条件不参与匹配。

除了归属条件，候选集还固定带三个过滤：`Quota.organization_id` 等于本次调用的组织、`Quota.status` 等于 `"active"`、`is_deleted` 为假。停用与软删的额度不参与累加。

没有组织归属的调用不扣任何额度：`item.organization_id` 为空时整个累加流程直接返回，因为三条归属条件都建立在一个组织 ID 上。

## 2. 四张表的数据模型

### 2.1 `rate_limit_rules` 限流规则

| 字段 | 类型 | 约束与默认值 | 说明 |
| --- | --- | --- | --- |
| `name` | String(128) | — | 规则名 |
| `scope` | String(32) | 非空、无默认 | 作用域标记，代码不解析它的语义 |
| `limit_value` | Integer | 非空 | 阈值 |
| `window_seconds` | Integer | 默认 60 | 时间窗长度（秒） |
| `dimension` | JSON | ORM 声明为 dict | 限流维度参数 |
| `route_id` | String(36)? | 外键 → `routes.id` | 关联路由，空表示不限路由 |
| `priority` | Integer | 默认 0 | 优先级整数 |
| `status` | String(16) | 默认 `"active"` | 裸字符串，无枚举 |
| `description` | Text? | — | 描述 |

除 `id`、`organization_id`、`created_at`、`updated_at`、`is_deleted` 这几个通用列外，`scope` 与 `limit_value` 是仅有的两个必填字段。

### 2.2 `quotas` 算力额度

| 字段 | 类型 | 约束与默认值 | 说明 |
| --- | --- | --- | --- |
| `target_type` | String(32) | 非空 | 归属类型 |
| `target_id` | String(36)? | 无外键 | 归属对象 ID，数据库不校验其指向 |
| `quota_type` | String(32) | 非空 | 额度计量单位 |
| `limit_value` | Float | 非空 | 额度上限 |
| `used_value` | Float | 默认 0.0 | 已用量 |
| `reset_cycle` | String(16) | 默认 `"monthly"` | 重置周期 |
| `reset_at` | DateTime(tz)? | — | 下次重置时间 |
| `overage_policy` | String(16) | 默认 `"notify"` | 超额策略，代码从不读取 |
| `status` | String(16) | 默认 `"active"` | 裸字符串，无枚举 |

`target_id` 没有外键约束。它存的是 `members.id` 或 `api_keys.id` 这类字符串，删掉一个成员不会连带删掉指向它的额度行，指向失效的额度也只是静默地不再命中。

### 2.3 `cache_policies` 缓存策略

| 字段 | 类型 | 约束与默认值 | 说明 |
| --- | --- | --- | --- |
| `name` | String(128) | — | 策略名 |
| `mode` | String(16) | 默认 `"exact"` | 命中模式 |
| `enabled` | Boolean | 默认 True | 启用开关 |
| `ttl_seconds` | Integer | 默认 300 | 过期时间（秒） |
| `similarity_threshold` | Float? | — | 语义相似度阈值 |
| `scope` | JSON | — | 作用范围 |
| `bypass_conditions` | JSON | — | 绕过条件 |
| `status` | String(16) | 默认 `"active"` | 唯一带类型约束的流量域字段 |

`mode` 的两个取值由前端下拉给出：`exact` 与 `semantic`。控制面不判断两者差别，`similarity_threshold` 只是随行存放的一个浮点数，没有「设了 semantic 就必须有 threshold」这类校验。

### 2.4 `gateway_instances` 网关实例注册表

| 字段 | 类型 | 约束与默认值 | 说明 |
| --- | --- | --- | --- |
| `instance_id` | String(64) | 数据库唯一约束 | 实例标识，由数据面自带 |
| `name` | String(128) | — | 实例显示名 |
| `version` | String(32)? | — | 网关版本 |
| `endpoint` | String(512)? | — | 接入地址 |
| `status` | String(16) | 默认 `"healthy"` | 健康状态，裸字符串 |
| `config_version` | Integer | 默认 0 | 该实例已应用的配置版本 |
| `last_heartbeat_at` | DateTime(tz)? | — | 最近心跳时间 |
| `instance_meta` | JSON | — | 实例自报信息 |

两处容易记错的地方：JSON 列的实际名字是 `instance_meta`，不是 `metadata`；`instance_id` 带数据库级唯一约束，所以同一实例重复上报不会产生第二行。控制面没有「下线实例」这个动作，也没有自动清理僵尸实例的逻辑。

## 3. 关键字段与实际取值

### 3.1 唯一带类型约束的字段

流量管控域四个服务类共用的字段里，只有一个走 Pydantic 枚举：`CachePolicyUpdate.status` 的类型是 `ResourceStatus | None`。其余的 `status` 列全是裸字符串——`rate_limit_rules.status`、`quotas.status`、`gateway_instances.status` 都没有取值集合，填什么都存得进去。

| 字段 | 有无枚举约束 | 约束位置 |
| --- | --- | --- |
| `cache_policies.status` | 有 | `CachePolicyUpdate.status` |
| `rate_limit_rules.status` | 无 | 裸 String |
| `quotas.status` | 无 | 裸 String |
| `gateway_instances.status` | 无 | 裸 String |
| `rate_limit_rules.scope` | 无 | 裸 String |
| `quotas.target_type` / `quota_type` / `reset_cycle` / `overage_policy` | 无 | 裸 String |
| `cache_policies.mode` | 无 | 裸 String |

落到行为上：`status` 填 `"actve"`（拼错）不会被拦，但按 `"active"` 过滤的额度累加逻辑会跳过这一行；`gateway_instances.status` 填任意值都不会影响心跳写入。

### 3.2 默认值与必填项清单

| 表 | 必填字段 | 有默认值的字段 | 默认值 |
| --- | --- | --- | --- |
| `rate_limit_rules` | `scope`、`limit_value` | `window_seconds`、`priority`、`status` | 60、0、`"active"` |
| `quotas` | `target_type`、`quota_type`、`limit_value` | `used_value`、`reset_cycle`、`overage_policy`、`status` | 0.0、`"monthly"`、`"notify"`、`"active"` |
| `cache_policies` | 无 | `mode`、`enabled`、`ttl_seconds`、`status` | `"exact"`、True、300、`"active"` |
| `gateway_instances` | 无 | `status`、`config_version` | `"healthy"`、0 |

`quotas.reset_cycle` 的默认值 `"monthly"` 有实际后果：新建一条额度不填重置周期，它会按 30 天为一轮重置，而不是不重置。

### 3.3 JSON 列的形状

流量域有四个 JSON 列，两个声明了形状，两个没有。

| 列 | 声明形状 | 写入方 | 有无校验 |
| --- | --- | --- | --- |
| `rate_limit_rules.dimension` | dict | 控制台表单 | 无 |
| `cache_policies.scope` | 未声明 | 控制台表单 | 无 |
| `cache_policies.bypass_conditions` | 未声明 | 控制台表单 | 无 |
| `gateway_instances.instance_meta` | 未声明 | 数据面心跳 | 无 |

这三个表单字段由前端自由填写，提交什么结构都接受。`dimension` 的 ORM 声明是 `dict | None`，提交一个数组进去也不会在写库时失败，但后续任何按字典取值的读取代码都会拿到 `None` 或抛错——控制面没有这样的读取代码，所以问题只会在数据面消费这行数据时暴露。

## 4. 服务层规则与额度扣减

### 4.1 四个服务类都走基类默认

`RateLimitRuleService`、`QuotaService`、`CachePolicyService`、`GatewayInstanceService` 都没有覆写 `create_entity`。这意味着四条规则在本域全部缺席：编码唯一性预检查、重复值冲突提示、额外业务校验、创建时的派生字段。

代价最直接的是唯一性：三张配置表都没有 `code` 列，域里也没有别的唯一键需要预检查——`quotas` 尤其彻底，整张表只有归属、类型、上限与状态这几类字段。唯一带唯一性的是 `gateway_instances.instance_id`，由数据库约束兜住，服务层同样不做预检查。

搜索字段是四个服务类唯一各自不同的配置：

| 服务类 | 搜索字段 | 关键词搜得到什么 |
| --- | --- | --- |
| 限流规则 | `("name",)` | 只匹配规则名 |
| 算力额度 | `()` | 什么都搜不到 |
| 缓存策略 | `("name",)` | 只匹配策略名 |
| 网关实例 | `("name", "instance_id")` | 匹配实例名或实例 ID |

额度服务的 `search_fields` 是空元组，`_apply_keyword` 拿它拼不出任何 `ilike` 条件，传入的 `keyword` 参数被静默忽略。

### 4.2 用量入库时的扣减

扣减发生在用量入库事务的第四步，与落库、算成本在同一个事务里。命中额度后按 `quota_type` 决定累加什么：

| `quota_type` | 累加量 |
| --- | --- |
| `tokens` | `used_value += total_tokens` |
| `requests` | `used_value += 1` |
| `amount` | `used_value += amount` |
| 其它任意值 | 不累加，静默跳过 |

`amount` 这个额度单位加的是本次调用的金额，与成本记录里的金额同源。

除了单位，代码里还有两处不做的事：不与 `limit_value` 比较，`used_value` 可以无限越过上限；不读 `overage_policy`，没有任何按策略分支的代码。

### 4.3 重置周期的实现范围

重置判断在每次累加前做一次：`reset_at` 非空且早于当前时间，就把 `used_value` 归零，并把 `reset_at` 推到下一轮。

推进规则只实现了两种：

| `reset_cycle` | 下一个 `reset_at` |
| --- | --- |
| `daily` | 当前时间 + 1 天 |
| `monthly` | 当前时间 + 30 天 |
| 其它任意值 | 空 |

返回空之后的含义是「不再重置」：`reset_at` 置空，下一轮判断因为 `reset_at` 为空而直接跳过，这条额度的 `used_value` 从此单调增长。

`monthly` 用的是固定 30 天而不是自然月，所以一条在 1 月 31 日创建的 monthly 额度，第二次重置落在 3 月 2 日。

### 4.4 使用率的口径

额度详情之外还有一条只读端点，它给出这条额度当前的四个原值，外加一个算出来的比率：

| 字段 | 计算 |
| --- | --- |
| `quota_id` | 原样 |
| `limit_value` | 原样 |
| `used_value` | 原样 |
| `usage_ratio` | `limit_value <= 0` 时为 `0.0`，否则 `min(used_value / limit_value, 1.0)`，四舍五入到 4 位 |
| `reset_at` | 原样 |

两个边界要记住：上限为 0 的额度使用率报 `0.0` 而不是无穷大；超过上限的比例被裁剪到 `1.0`，所以超额额度在使用率这一栏看不出超额，只看 `used_value` 与 `limit_value` 两个数才能发现。

## 5. 接口清单

### 5.1 五个资源的端点

域内五个资源，四个走通用 CRUD 路由生成器，一个是手写端点。

| 方法 | 路径 | 权限点 | 说明 |
| --- | --- | --- | --- |
| GET / POST / PUT / DELETE | `/api/v1/traffic/rate-limit-rules` | `traffic:ratelimit:read` / `traffic:ratelimit:write` | 限流规则 |
| GET / POST / PUT / DELETE | `/api/v1/traffic/quotas` | `traffic:quota:read` / `traffic:quota:write` | 算力额度 |
| GET | `/api/v1/traffic/quotas/{id}/usage` | `traffic:quota:read` | 单条额度的用量与使用率 |
| GET / POST / PUT / DELETE | `/api/v1/traffic/cache-policies` | `traffic:cache:read` / `traffic:cache:write` | 缓存策略 |
| GET / POST / PUT / DELETE | `/api/v1/traffic/gateway-instances` | 读与写都是 `traffic:instance:read` | 网关实例 |

列表端点支持 `page`、`page_size`、`keyword`、`sort` 四个通用参数，`sort` 格式为 `字段:asc|desc`，字段名必须真实存在。

### 5.2 额度用量查询端点

这条端点在 `traffic:quota:read` 上，与额度列表同一个权限点。它读的是额度行的当前值，不回查用量记录表，也不重算一次历史。

它与列表接口返回的字段是同一份 `used_value`，差别在于列表接口不返回 `usage_ratio`，也不返回 `reset_at`。

### 5.3 数据面心跳端点

`POST /internal/gateway-instances/{instance_id}/heartbeat` 是数据面专用端点，走 `X-Gateway-Token` 鉴权，不出现在对外 OpenAPI 文档里。请求体包含 `version`、`status`（默认 `healthy`）、`config_version`（默认 0）与 `metadata` 四个字段。

心跳的写入顺序是先查实例、不存在就建，再把四个字段与心跳时间写进去。详细行为见 8.3。

## 6. 权限点

### 6.1 七个权限点码

流量管控域在 `app/core/permissions.py` 里登记七个权限点：

| 权限点 | 描述 | 覆盖的操作 |
| --- | --- | --- |
| `traffic:ratelimit:read` | 查看限流规则 | 列表、详情 |
| `traffic:ratelimit:write` | 编辑限流规则 | 创建、更新、删除 |
| `traffic:cache:read` | 查看缓存策略 | 列表、详情 |
| `traffic:cache:write` | 编辑缓存策略 | 创建、更新、删除 |
| `traffic:quota:read` | 查看算力额度 | 列表、详情、用量查询 |
| `traffic:quota:write` | 编辑算力额度 | 创建、更新、删除 |
| `traffic:instance:read` | 查看网关实例 | 列表、详情，以及全部写操作 |

前六个权限点成对出现，读写分离。第七个没有配对的写权限点。

### 6.2 网关实例的写权限沿用读权限点

网关实例是唯一没有独立写权限点的资源。它的创建、更新、删除都挂在 `traffic:instance:read` 上。

这个安排在权限模型里留下一个口子：任何被授予「查看网关实例」的成员都能改网关实例的名称、版本、接入地址与健康状态。角色展开时，`operator` 按 `traffic:` 前缀拿到全部七个权限点，`auditor` 拿到的是 `security:`、`audit:`、`observability:` 三组，`traffic:` 一条都不给——但如果有人手工把 `traffic:instance:read` 塞进角色，写权限会跟着一起过来，因为剔除逻辑按 `:write` 后缀匹配，这一条本来就叫 `:read`，剔不掉。

代码里没有为这个缺口留注释，前端资源描述符里写了一句注释说明这是有意为之。

### 6.3 变更管控只覆盖额度

变更管控的配置项 `CHANGE_APPROVAL_RESOURCES` 默认含四类：`route`、`quota`、`credential`、`apikey`。流量域只有 `quotas` 命中：

| 资源 | `change_type` | PUT | DELETE |
| --- | --- | --- | --- |
| `quotas` | `quota` | 被拦 | 被拦 |
| `rate_limit_rules` | 无 | 放行 | 放行 |
| `cache_policies` | 无 | 放行 | 放行 |
| `gateway_instances` | 无 | 放行 | 放行 |

额度受管控的理由是它影响容量与成本口径，限流规则与缓存策略在控制面只存不下发，改了不会立刻影响线上。

## 7. 控制台页面与交互

### 7.1 四个菜单页与一处路径不一致

控制台侧栏的「流量管控」分组用 `DataLine` 图标，下面四个页面：

| 菜单标题 | 路由 | 管理的字段 | 与 API 路径的差异 |
| --- | --- | --- | --- |
| 限流规则 | `/traffic/rate-limits` | 限流维度、阈值、时间窗口（秒）、关联路由 ID、限流维度参数、优先级 | 菜单是 `rate-limits`，资源路径是 `rate-limit-rules` |
| 算力额度 | `/traffic/quotas` | 归属类型与对象、额度类型、额度上限、已用额度、使用率、重置周期、下次重置、超额策略 | 一致 |
| 缓存策略 | `/traffic/caches` | 缓存模式、启用开关、过期时间（秒）、相似度阈值、作用范围、绕过条件 | 菜单是 `caches`，资源路径是 `cache-policies` |
| 网关实例 | `/traffic/instances` | 实例 ID、名称、版本、接入地址、健康状态、配置版本、最近心跳、实例信息 | 一致 |

两个菜单名与资源路径对不上，这是前端菜单的历史命名，功能不受影响。

### 7.2 额度页上的两处百分比

额度列表页把同一件事算了两遍，来源还不一样：

| 位置 | 计算方 | 公式 | 显示上限 |
| --- | --- | --- | --- |
| 列表里的百分比列 | 前端自算 | `((used / limit) * 100).toFixed(2)%` | 无，会超过 100 |
| 「查看用量」抽屉里的进度条 | 后端返回的 `usage_ratio` | `Math.min(Math.round(ratio * 100), 100)` | 100 |

额度上限为 0 时，列表那一列显示 `-`，后端给的比率是 `0.0`，抽屉里的进度条是空的。超额时前端那一列会显示 120.34% 这样的值，后端那个永远是 100%。

额度页顶部有一条提示条，说明该资源已纳入变更管控。额度资源描述符里 `editable` 与 `deletable` 都设为 `false`，行内只剩「查看用量」与「变更管控」两个动作，后者点击后弹出一句引导，说明修改要走「变更申请 → 审批 → 执行」流程。

### 7.3 页面副标题与实际能力

四个页面的副标题是一手产品文案，但文案里的动词在控制面没有对应实现：

| 页面 | 副标题原文 | 文案里的动作 | 控制面的实际情况 |
| --- | --- | --- | --- |
| 限流规则 | 按组织、成员、API Key、路由或模型等维度限制调用频次，超出阈值直接拒绝 | 拒绝 | 存规则，不解析维度，不拒绝 |
| 算力额度 | 为组织、部门、成员或虚拟模型分配算力额度并跟踪使用情况。该资源受变更管控，修改需通过「变更申请 → 审批 → 执行」流程完成 | 分配并跟踪 | 跟踪成立；部门与虚拟模型两种归属不参与扣减 |
| 缓存策略 | 配置网关侧的响应缓存：精确匹配或语义相似匹配、过期时间与绕过条件 | 配置 | 存策略，不匹配、不计命中 |
| 网关实例 | 数据面网关实例注册表：实例由心跳自动注册，可在此维护名称、版本与接入地址 | 维护 | 成立 |

前三条副标题描述的是数据面在拿到配置之后的行为，控制面只负责前半句。

## 8. 与其它域的耦合

### 8.1 外键方向

流量域主动引用的外键只有一条：`rate_limit_rules.route_id` 指向路由策略域的 `routes.id`。它是可空的，为空表示这条限流规则不绑定具体路由。

被动被引用的有两条，都在模型资源域的 `virtual_models` 上：`virtual_models.ratelimit_rule_id` 指向 `rate_limit_rules.id`，`virtual_models.quota_id` 指向 `quotas.id`。

这两个外键形成一条链：虚拟模型对外提供服务时可以绑一条限流规则和一条额度，数据面按虚拟模型被调用时套用这两份配置。

### 8.2 配置快照的下发与版本号

流量域的三张配置表都进配置快照。快照接口是 `GET /internal/gateway-config`，按组织打包后返回，其中流量域的部分是 `rate_limit_rules`、`cache_policies`、`quotas` 三段。

版本号的计算只覆盖六张表：路由、虚拟模型、限流规则、额度、护栏规则、降级策略，取它们 `updated_at` 的最大值作为 `config_version`。

这里有一处直接影响流量域的行为：**改缓存策略不推进版本号**。数据面按版本号增量拉取，缓存策略变了但版本号没动，数据面不会为这个改动重新拉配置，缓存策略要等下一次由那六张表之一触发的版本推进才会生效。改厂商凭证与模型目录同理。

### 8.3 心跳自动注册实例

`gateway_instances` 的行不是人在控制台建出来的，是数据面心跳建的。心跳接口的处理顺序是：

| 步骤 | 动作 |
| --- | --- |
| 1 | 按路径里的 `instance_id` 查实例 |
| 2 | 查不到就创建一行，`instance_id` 取路径值，`name` 也取 `instance_id` |
| 3 | 写入 `version`、`status`、`config_version`、`instance_meta` |
| 4 | 写 `last_heartbeat_at` |

第 2 步创建的实例，名称就是实例 ID，因为心跳请求里不带名称。名称要人工在控制台改。

请求体里的 `metadata` 字段落到列上时叫 `instance_meta`，两处名字不同但内容一一对应。

## 9. 代码里那些不显然的事实

### 9.1 三套词汇

同一个字段，文档、后端、前端各用一套取值。其中大部分不一致的地方不影响功能，但会直接影响控制台里新建的数据能不能被后端识别。

| 字段 | 文档写的 | 后端实际 | 前端下拉 | 后果 |
| --- | --- | --- | --- | --- |
| `rate_limit_rules.scope` | `rpm` / `tpm` / `concurrent` / `daily_tokens` | 自由字符串，无默认值、必填 | `organization` / `tenant` / `department` / `member` / `api_key` / `route` / `model` / `virtual_model` | 文档那套 rpm/tpm 语义在代码里完全不存在 |
| `quotas.quota_type` | `tokens` / `requests` / `amount` / `concurrency` | 扣减只认 `tokens` / `requests` / `amount` | `token` / `request` / `cost` / `gpu` | 控制台建的额度不被扣减 |
| `quotas.target_type` | `organization` / `member` / `department` | 扣减只认 `organization` / `member` / `api_key` | `organization` / `tenant` / `department` / `member` / `api_key` / `virtual_model` | 前端多出的四种归属不参与累加 |
| `quotas.reset_cycle` | `daily` / `monthly` / `never` | 只实现 `daily` 与 `monthly` | `daily` / `weekly` / `monthly` / `quarterly` / `yearly` | 选了 `weekly` 的额度不再重置 |
| `quotas.overage_policy` | `block` / `allow` / `notify` | 默认 `notify`，无任何行为实现 | `notify` / `throttle` / `reject` | 三套值互不相同，且都不生效 |
| `gateway_instances.status` | `healthy` / `degraded` / `down` | 默认 `healthy`，无枚举 | `healthy` / `draining` / `unhealthy` / `offline` | 文档那套值写进去也不影响心跳写入 |

`quota_type` 与 `target_type` 两行的后果最实际：前端给的 `token`（单数）不是后端认的 `tokens`（复数），`cost` 也不是 `amount`，`gpu` 没有任何对应实现。用户在控制台新建一条 `token` 类型的额度，它会出现在列表里、会显示使用率，但用量回传时不会被累加。

### 9.2 几条反直觉的规则

| 事实 | 代码依据 | 直觉上会以为 |
| --- | --- | --- |
| 网关实例的写操作沿用读权限点 | CRUD 路由生成器的读与写权限都传 `traffic:instance:read` | 能看不能改 |
| 网关实例表跨租户可见 | `GatewayInstanceService.force_cross_tenant = True` | 租户之间互相隔离 |
| 额度列表不支持关键词搜索 | `QuotaService.search_fields = ()` | 至少能按归属对象搜 |
| 网关实例由心跳自动注册 | 心跳接口在实例不存在时创建行 | 控制台里手工登记 |
| 控制面不设额度闸门 | 累加函数不比较 `limit_value`，不读 `overage_policy` | 超了会被拦下来 |
| 缓存策略改动不推进配置版本 | 版本号只取六张表的 `max(updated_at)` | 改了就生效 |

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 额度超限后的拦截动作 | 数据面网关引擎 | 控制台看不到「已被拒绝」这件事，超额只体现为 `used_value` 越过 `limit_value` |
| 额度预警与配额建议 | 概览域的 `quota` 指标与告警规则 | 流量域不产出容量预测，水位要靠人工看 |
| 层级配额的逐级扣减 | 数据面 | 一次调用同时命中组织、成员、密钥三条额度，三者之间没有父子关系 |
| 限流规则的窗口算法与可执行性校验 | 数据面 | 规则能不能真正限住流量，控制台无从判断 |
| 缓存命中率的记账与归属 | 观测与成本域 | 缓存策略改了之后没有回执，改前改后的收益在流量域看不到 |
| 网关实例的注销与排空 | 数据面自身的心跳状态 | 实例下线要人工改状态，没有自动回收僵尸实例的动作 |
| 额度变更的预算审批流 | 变更管控域的通用流程 | 额度走的是单级审批，没有预算科目这一层 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 超额不触发任何动作 | `used_value` 越过 `limit_value` 后继续累加 | 控制台看不出「已经超了」，除非自己比对两个数 |
| `overage_policy` 无实现 | 填 `block`、`throttle` 或 `reject` 都不改变任何行为 | 这个字段给使用者一种「超了会怎样」的错觉，实际行为全在数据面 |
| 重置周期只实现两种 | 选 `weekly` / `quarterly` / `yearly` 的额度首次重置后 `reset_at` 变空 | 该额度从此不再重置，用量单调增长直到人工改回 `daily` 或 `monthly` |
| `quota_type` 认三个值 | 前端建的 `token` / `request` / `cost` / `gpu` 额度不累加 | 用量看板上的额度水位可能长期停在 0 |
| `target_type` 认三个值 | 部门与虚拟模型两种归属不参与扣减 | 按部门切预算的额度没有效果 |
| 额度列表不能按关键词搜 | `keyword` 参数被静默忽略 | 归属对象多时只能靠翻页找 |
| 网关实例表跨租户 | 所有租户能看到全部实例 | 租户之间在实例名、版本、接入地址上互相可见 |
| 网关实例写权限复用读权限 | 有 `:read` 权限即可改实例 | 审计角色也能改实例元数据 |
| 使用率裁剪在 1.0 | 超额额度显示 100% | 超额幅度只能从 `used_value` 与 `limit_value` 两个原始值上读 |
| 上限为 0 的额度使用率为 0 | `limit_value <= 0` 时 `usage_ratio` 返回 `0.0` | 「不限量」的额度在列表里显示为 0%，不是「无限制」 |
| 缓存策略改动不推进配置版本 | 版本号只由六张表决定 | 缓存策略要等下一次版本推进才对数据面生效 |

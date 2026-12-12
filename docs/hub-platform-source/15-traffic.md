# 模块 04 · 流量管控

> 流量管控域管四样东西：限流规则、算力额度、缓存策略与网关实例注册表。控制面负责把规则存下来、把用量累加上去了，判定与拦截交给数据面；限流口径、超额动作与缓存命中都发生在控制面之外。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域在链路上管哪一段 | 域的边界、控制面与数据面的分工、一次调用命中哪些额度 | 3 节 |
| 2 | 数据模型：四张表，各自记什么 | 四张表逐张拆字段、约束与外键 | 4 节 |
| 3 | 字段与取值：枚举、默认值与自由值 | 唯一带枚举约束的字段、必填与默认清单、JSON 列的形状 | 3 节 |
| 4 | 写入侧规则：唯一性、校验与状态流转 | 基类默认带来的后果、额度扣减、重置周期、使用率口径 | 4 节 |
| 5 | 对外接口：端点与变更管控落点 | 端点清单、分页与搜索约定、变更管控卡住哪些资源 | 3 节 |
| 6 | 权限：权限点码与角色覆盖 | 七个权限点、五个内置角色的覆盖范围、变更管控与权限无关 | 3 节 |
| 7 | 控制台：这个域长什么样 | 四个页面的字段、副标题与实际能力的落差、行内动作 | 2 节 |
| 8 | 跨域耦合：外键、配置快照与版本号 | 出向与入向的外键、快照装了什么、版本号算在谁头上 | 2 节 |
| 9 | 边界：刻意不管什么、已知限制与反直觉之处 | 移出清单、已知限制、代码里不显然的事实 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  C0["0 目录"] --> C1["1 链路上管哪一段"]
  C1 --> C2["2 四张表记什么"]
  C2 --> C3["3 字段取值与默认值"]
  C3 --> C4["4 写入侧规则"]
  C4 --> C5["5 端点与变更管控"]
  C5 --> C6["6 权限点与角色"]
  C6 --> C7["7 控制台页面"]
  C7 --> C8["8 跨域耦合"]
  C8 --> C9["9 边界与限制"]
```

## 1. 这个域在链路上管哪一段

### 1.1 域的边界：把「一次调用能用掉多少」变成可维护的数据

流量管控是十个业务域里的第四个，路由前缀 `/api/v1/traffic`，Tag 为「流量管控」。域里有四张表，性质分两种：配置与登记类有三张，运行时状态类有一张。

| 表 | 装什么 | 谁写 | 谁读 |
| --- | --- | --- | --- |
| `rate_limit_rules` | 限流规则：作用域、阈值、时间窗 | 容量负责人在控制台改 | 数据面随配置快照取 |
| `cache_policies` | 缓存策略：模式、过期时间、绕过条件 | 控制台改 | 数据面随配置快照取 |
| `gateway_instances` | 数据面网关实例注册表 | 数据面心跳自动写 | 控制台列表页 |
| `quotas` | 算力额度：上限、已用、重置周期 | 人工改上限，用量入库自动累加已用 | 控制台自己累加，数据面随快照取 |

`quotas` 与另外三张的差别在于它有两个来源在写同一行：人写 `limit_value`，机器写 `used_value`。这一行既是配置也是计数器，也是四张表里唯一一张在每次调用后都会变动的表。

这个域管的是链路后半段的「量」与「配置下发」：一次调用被允许用掉多少额度，一份限流或缓存策略该按什么口径执行，数据面一共有几个实例在跑。答不了的问题有四个：

| 答不了的问题 | 去哪问 |
| --- | --- |
| 这次调用落到哪个上游、失败怎么兜 | [模块 03 · 路由策略](/2026/12/26/hub-14-routing/) |
| 虚拟模型对外叫什么、绑着哪套策略 | [模块 02 · 模型资源](/2026/12/26/hub-13-catalog/) |
| 这次调用花了多少钱、账单怎么出 | [模块 05 · 观测与成本](/2026/12/26/hub-16-observability/) |
| 限流规则能不能真的限住、缓存命中没有 | 数据面，本仓库里没有这两段执行代码 |

最后一条值得单独说明：本仓库没有限流执行代码，也没有缓存执行代码。`rate_limit_rules` 与 `cache_policies` 里的字段止于被序列化进配置快照。控制台能改一条限流规则，不代表有流量会被拦住。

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

三个归属条件之间没有父子关系：组织额度与成员额度各自独立计数，谁都不继承谁。额度被绑到一条虚拟模型上时，那条额度也是平铺的一行，靠 `target_type` 与 `target_id` 指认归属对象。

## 2. 数据模型：四张表，各自记什么

四张表里有三张最终会进配置快照，一张只留在控制台。逐张拆字段与约束。

### 2.1 `rate_limit_rules`：限流规则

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

这张表描述的是一条规则要「限住什么、限在多少、多长时间算一轮」。窗口怎么滑、维度怎么展开成键、控制面都不参与。`route_id` 可空意味着规则可以不绑路由，也可以绑在一条具体的路由上。

### 2.2 `quotas`：算力额度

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

一张额度行把三件事放在了一起：上限由人定，已用量由机器累加，重置节奏由 `reset_cycle` 与 `reset_at` 表达。这三件事在本域分别由三个不同的写入路径负责，任何一条路径都看不到其余两条。

### 2.3 `cache_policies`：缓存策略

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

`enabled` 字段同样不驱动任何动作：本仓库没有缓存执行代码，启用开关只是随行存放的一个布尔值。

### 2.4 `gateway_instances`：网关实例注册表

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

这张表是四张里唯一不入配置快照的：它记的是数据面自己的存在状态，方向与前三张相反——前三张由控制面下发给数据面，这一张由数据面上报给控制面。

## 3. 字段与取值：枚举、默认值与自由值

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

四个 `status` 列在本域里也不构成状态机。改一条额度的 `status`、改一条限流规则的 `status`，走的是同一个更新接口，没有「只有 active 能改」这类前置判断，也没有改完之后自动推进某个字段的连带动作。

### 3.2 必填项与默认值清单

| 表 | 必填字段 | 有默认值的字段 | 默认值 |
| --- | --- | --- | --- |
| `rate_limit_rules` | `scope`、`limit_value` | `window_seconds`、`priority`、`status` | 60、0、`"active"` |
| `quotas` | `target_type`、`quota_type`、`limit_value` | `used_value`、`reset_cycle`、`overage_policy`、`status` | 0.0、`"monthly"`、`"notify"`、`"active"` |
| `cache_policies` | 无 | `mode`、`enabled`、`ttl_seconds`、`status` | `"exact"`、True、300、`"active"` |
| `gateway_instances` | 无 | `status`、`config_version` | `"healthy"`、0 |

默认值里有三处会改变行为，其余的只是省一次填写：

| 默认值 | 带来的后果 |
| --- | --- |
| `quotas.reset_cycle = "monthly"` | 新建一条额度不填重置周期，它会按 30 天为一轮重置，而不是不重置 |
| `quotas.used_value = 0.0` | 额度行一建出来就已用量为零，`usage_ratio` 有分母可除 |
| `cache_policies.ttl_seconds = 300` | 策略不填过期时间时，下发的是五分钟 |

`quotas` 的三个必填字段里没有 `target_id`。一条额度可以不指定归属对象就建出来，它会出现在列表里，只是永远匹配不到调用。

### 3.3 JSON 列的形状

流量域有四个 JSON 列，两个声明了形状，两个没有。

| 列 | 声明形状 | 写入方 | 有无校验 |
| --- | --- | --- | --- |
| `rate_limit_rules.dimension` | dict | 控制台表单 | 无 |
| `cache_policies.scope` | 未声明 | 控制台表单 | 无 |
| `cache_policies.bypass_conditions` | 未声明 | 控制台表单 | 无 |
| `gateway_instances.instance_meta` | 未声明 | 数据面心跳 | 无 |

这三个表单字段由前端自由填写，提交什么结构都接受。`dimension` 的 ORM 声明是 `dict | None`，提交一个数组进去也不会在写库时失败，但后续任何按字典取值的读取代码都会拿到 `None` 或抛错——控制面没有这样的读取代码，所以问题只会在数据面消费这行数据时暴露。

`instance_meta` 的写入方不是人。数据面心跳带什么上来就存什么，字段名由数据面自己定，控制面不比对形状。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 四个服务类都走基类默认

`RateLimitRuleService`、`QuotaService`、`CachePolicyService`、`GatewayInstanceService` 都没有覆写 `create_entity`。这意味着四条规则在本域全部缺席：编码唯一性预检查、重复值冲突提示、额外业务校验、创建时的派生字段。

代价最直接的是唯一性：三张配置表都没有 `code` 列，域里也没有别的唯一键需要预检查——`quotas` 尤其彻底，整张表只有归属、类型、上限与状态这几类字段。唯一带唯一性的是 `gateway_instances.instance_id`，由数据库约束兜住，服务层同样不做预检查。

创建路径上没有任何额外校验。额度指向一个已经删掉的成员，接口照收，这条额度行从此永远命中不了调用。

### 4.2 用量入库时的扣减

扣减发生在用量入库事务的第四步，与落库、算成本在同一个事务里。命中额度后按 `quota_type` 决定累加什么：

| `quota_type` | 累加量 |
| --- | --- |
| `tokens` | `used_value += total_tokens` |
| `requests` | `used_value += 1` |
| `amount` | `used_value += amount` |
| 其它任意值 | 不累加，静默跳过 |

`amount` 这个额度单位加的是本次调用的金额，与成本记录里的金额同源。

除了单位，代码里还有两处不做的事：不与 `limit_value` 比较，`used_value` 可以无限越过上限；不读 `overage_policy`，没有任何按策略分支的代码。累加本身也不检查这条额度是不是已经过期或停用，那两项过滤发生在选中候选额度的时候。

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

重置判断只在累加路径上跑。控制台里手工把 `used_value` 改小、或者把 `reset_at` 改到过去，都不会触发一次清零——清零发生在下一次用量回传进来时。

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

这条端点给的是额度行上的当前值。它不回查用量记录表，也不重算一次历史，所以额度行被手工改过之后，端点给出的就是改过之后的数字。

## 5. 对外接口：端点与变更管控落点

### 5.1 端点清单

域内五个资源，四个走通用 CRUD 路由生成器，一个是手写端点。

| 方法 | 路径 | 权限点 | 说明 |
| --- | --- | --- | --- |
| GET / POST / PUT / DELETE | `/api/v1/traffic/rate-limit-rules` | `traffic:ratelimit:read` / `traffic:ratelimit:write` | 限流规则 |
| GET / POST / PUT / DELETE | `/api/v1/traffic/quotas` | `traffic:quota:read` / `traffic:quota:write` | 算力额度 |
| GET | `/api/v1/traffic/quotas/{id}/usage` | `traffic:quota:read` | 单条额度的用量与使用率 |
| GET / POST / PUT / DELETE | `/api/v1/traffic/cache-policies` | `traffic:cache:read` / `traffic:cache:write` | 缓存策略 |
| GET / POST / PUT / DELETE | `/api/v1/traffic/gateway-instances` | 读与写都是 `traffic:instance:read` | 网关实例 |

`POST /internal/gateway-instances/{instance_id}/heartbeat` 是数据面专用端点，走 `X-Gateway-Token` 鉴权，不出现在对外 OpenAPI 文档里。请求体包含 `version`、`status`（默认 `healthy`）、`config_version`（默认 0）与 `metadata` 四个字段。

心跳的写入顺序是先查实例、不存在就建，再把四个字段与心跳时间写进去：

| 步骤 | 动作 |
| --- | --- |
| 1 | 按路径里的 `instance_id` 查实例 |
| 2 | 查不到就创建一行，`instance_id` 取路径值，`name` 也取 `instance_id` |
| 3 | 写入 `version`、`status`、`config_version`、`instance_meta` |
| 4 | 写 `last_heartbeat_at` |

第 2 步创建的实例，名称就是实例 ID，因为心跳请求里不带名称。名称要人工在控制台改。请求体里的 `metadata` 字段落到列上时叫 `instance_meta`，两处名字不同但内容一一对应。

### 5.2 列表、搜索与分页的约定

列表端点支持 `page`、`page_size`、`keyword`、`sort` 四个通用参数，`sort` 格式为 `字段:asc|desc`，字段名必须真实存在。

`keyword` 在四个资源上覆盖的字段不一样，这是四个服务类各自唯一不同的配置：

| 服务类 | 搜索字段 | 关键词搜得到什么 |
| --- | --- | --- |
| 限流规则 | `("name",)` | 只匹配规则名 |
| 算力额度 | `()` | 什么都搜不到 |
| 缓存策略 | `("name",)` | 只匹配策略名 |
| 网关实例 | `("name", "instance_id")` | 匹配实例名或实例 ID |

额度服务的 `search_fields` 是空元组，`_apply_keyword` 拿它拼不出任何 `ilike` 条件，传入的 `keyword` 参数被静默忽略。额度列表要按归属对象找，只能翻页。

网关实例列表不受租户过滤：服务类上设了 `force_cross_tenant = True`，所有租户看到的都是同一份实例全集。

### 5.3 变更管控落在哪几处

变更管控的配置项 `CHANGE_APPROVAL_RESOURCES` 默认含四类：`route`、`quota`、`credential`、`apikey`。流量域只有 `quotas` 命中：

| 资源 | `change_type` | PUT | DELETE |
| --- | --- | --- | --- |
| `quotas` | `quota` | 被拦 | 被拦 |
| `rate_limit_rules` | 无 | 放行 | 放行 |
| `cache_policies` | 无 | 放行 | 放行 |
| `gateway_instances` | 无 | 放行 | 放行 |

额度受管控的理由是它影响容量与成本口径，限流规则与缓存策略在控制面只存不下发，改了不会立刻影响线上。

**创建永远不受管控**。额度的新建直接放行，落一条审计行就生效。受管控的只有改与删两个动作。

被拦下的请求不会退回一条错误就完事，它在变更与审计域留下一份申请单，流程是「变更申请 → 审批 → 执行」，详见 [模块 08 · 变更与审计](/2026/12/27/hub-19-audit/)。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的权限点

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

### 6.2 角色覆盖与超管旁路

| 角色 | 权限范围 | 本域的权限点 |
| --- | --- | --- |
| 平台超管 `platform_admin` | 全部 68 条 | 7 条 |
| 组织管理员 `org_admin` | 除 `org:organization:write` 外的全部 | 7 条 |
| 运营 `operator` | `overview:` / `catalog:` / `routing:` / `traffic:` / `observability:` 前缀展开 | 7 条 |
| 审计员 `auditor` | `security:` / `audit:` / `observability:` 展开，剔除全部 `:write` | 0 条 |
| 普通成员 `member` | `overview:read`、`system:apikey:read`、`support:notification:read` | 0 条 |

本域七个码全部落在 `traffic:` 前缀下，覆盖这个前缀的运营角色拿到完整的七个。审计员与普通成员一个都拿不到：审计员连额度列表都打不开，日志里记着「谁改了一条额度的上限」，他们却查不到那条额度现在长什么样。

超管成员（`members.is_super_admin`）在控制面一律放行，租户过滤也一并跳过。平台管理员与组织管理员在本域看不出差别，两边都拿到完整的七个码。

网关实例是唯一没有独立写权限点的资源。它的创建、更新、删除都挂在 `traffic:instance:read` 上。这个安排在权限模型里留下一个口子：任何被授予「查看网关实例」的成员都能改网关实例的名称、版本、接入地址与健康状态。

角色展开时，审计员那一档是按 `:write` 后缀剔除写权限的，`traffic:instance:read` 这一条本来就叫 `:read`，剔不掉。手工把这条码塞进任何角色，写权限会跟着一起过来。代码里没有为这个缺口留注释，前端资源描述符里写了一句注释说明这是有意为之。

### 6.3 变更管控覆盖到哪

变更管控不是权限点。它不挂在 `traffic:quota:write` 这类码上，而是在 API 层按资源名判断，所以它与角色覆盖是两条独立的线：

| 组合 | 结果 |
| --- | --- |
| 有 `traffic:quota:write`，改额度 | 被变更管控拦下，走申请流程 |
| 有 `traffic:quota:write`，新建额度 | 放行 |
| 没有 `traffic:quota:write`，改额度 | 权限校验先拒，与变更管控无关 |
| 改限流规则或缓存策略 | 放行，本域只有额度在管控清单里 |

额度页的行内按钮只有「查看用量」与「变更管控」两个，没有编辑与删除，也是同一件事在界面上的表现：额度要改，得先提申请。变更管控的申请、审批与执行落在 [模块 08 · 变更与审计](/2026/12/27/hub-19-audit/)，本域只负责在资源上挂一个 `change_type`。

## 7. 控制台：这个域长什么样

### 7.1 四个页面与它们的字段

控制台侧栏的「流量管控」分组用 `DataLine` 图标，下面四个页面：

| 菜单标题 | 路由 | 管理的字段 | 与 API 路径的差异 |
| --- | --- | --- | --- |
| 限流规则 | `/traffic/rate-limits` | 限流维度、阈值、时间窗口（秒）、关联路由 ID、限流维度参数、优先级 | 菜单是 `rate-limits`，资源路径是 `rate-limit-rules` |
| 算力额度 | `/traffic/quotas` | 归属类型与对象、额度类型、额度上限、已用额度、使用率、重置周期、下次重置、超额策略 | 一致 |
| 缓存策略 | `/traffic/caches` | 缓存模式、启用开关、过期时间（秒）、相似度阈值、作用范围、绕过条件 | 菜单是 `caches`，资源路径是 `cache-policies` |
| 网关实例 | `/traffic/instances` | 实例 ID、名称、版本、接入地址、健康状态、配置版本、最近心跳、实例信息 | 一致 |

两个菜单名与资源路径对不上，这是前端菜单的历史命名，功能不受影响。

四个页面的副标题是一手产品文案，但文案里的动词在控制面没有对应实现：

| 页面 | 副标题原文 | 文案里的动作 | 控制面的实际情况 |
| --- | --- | --- | --- |
| 限流规则 | 按组织、成员、API Key、路由或模型等维度限制调用频次，超出阈值直接拒绝 | 拒绝 | 存规则，不解析维度，不拒绝 |
| 算力额度 | 为组织、部门、成员或虚拟模型分配算力额度并跟踪使用情况。该资源受变更管控，修改需通过「变更申请 → 审批 → 执行」流程完成 | 分配并跟踪 | 跟踪成立；部门与虚拟模型两种归属不参与扣减 |
| 缓存策略 | 配置网关侧的响应缓存：精确匹配或语义相似匹配、过期时间与绕过条件 | 配置 | 存策略，不匹配、不计命中 |
| 网关实例 | 数据面网关实例注册表：实例由心跳自动注册，可在此维护名称、版本与接入地址 | 维护 | 成立 |

前三条副标题描述的是数据面在拿到配置之后的行为，控制面只负责前半句。额度的副标题里提到部门与虚拟模型两种归属，这两种在扣减逻辑里不参与（4.2）。

### 7.2 表单里的特殊字段与行内动作

| 字段或动作 | 位置 | 规则 |
| --- | --- | --- |
| `instance_id` | 网关实例表单 | 只能创建时填，已有实例改不了 |
| `status` | 网关实例表单 | 只能在编辑时填，新建时不出现 |
| 额度列表的百分比列 | 额度列表 | 前端自算 `((used / limit) * 100).toFixed(2)%`，上限为 0 时显示 `-`，超过 100% 不裁剪 |
| 「查看用量」 | 额度行内动作 | 拉 `GET /traffic/quotas/{id}/usage`，抽屉里画后端返回的 `usage_ratio`，进度条 `Math.min(Math.round(ratio * 100), 100)` |
| 「变更管控」 | 额度行内动作 | 弹一句引导，说明修改要走「变更申请 → 审批 → 执行」流程 |
| 顶部提示条 | 额度页 | 一条固定文案，写明该资源已纳入变更管控 |

额度列表页把同一件事算了两遍，来源还不一样：

| 位置 | 计算方 | 公式 | 显示上限 |
| --- | --- | --- | --- |
| 列表里的百分比列 | 前端自算 | `((used / limit) * 100).toFixed(2)%` | 无，会超过 100 |
| 「查看用量」抽屉里的进度条 | 后端返回的 `usage_ratio` | `Math.min(Math.round(ratio * 100), 100)` | 100 |

上限为 0 时，列表那一列显示 `-`，后端给的比率是 `0.0`，抽屉里的进度条是空的。超额时前端那一列会显示 120.34% 这样的值，后端那个永远是 100%。

额度资源描述符里 `editable` 与 `deletable` 都设为 `false`，所以额度行内只剩「查看用量」与「变更管控」两个动作，没有改与删。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 出向与入向的外键

| 外键字段 | 指向 | 方向 | 目标域 |
| --- | --- | --- | --- |
| `rate_limit_rules.route_id` | `routes.id` | 出向 | [模块 03 · 路由策略](/2026/12/26/hub-14-routing/) |
| `virtual_models.ratelimit_rule_id` | `rate_limit_rules.id` | 入向 | [模块 02 · 模型资源](/2026/12/26/hub-13-catalog/) |
| `virtual_models.quota_id` | `quotas.id` | 入向 | [模块 02 · 模型资源](/2026/12/26/hub-13-catalog/) |

出向的一条挂在限流规则上：规则可以绑一条路由，也可以不绑。不绑意味着这条规则不限定在某条路由上。

入向的两条挂在模型资源域的虚拟模型上。虚拟模型对外提供服务时可以绑一条限流规则和一条额度，数据面按虚拟模型被调用时套用这两份配置。本域的限流规则与额度，是通过别人的外键被用上的。

`quotas.target_id` 不在这张表里：它是裸字符串，存的是成员或密钥的 ID，数据库不校验指向。删掉一个成员，那条指向他的额度行还在，只是永远命中不了。

### 8.2 配置快照里的位置与版本号

流量域的三张配置表都进配置快照。快照接口是 `GET /internal/gateway-config`，按组织打包后返回，落到本域的是 `rate_limit_rules`、`cache_policies`、`quotas` 三段。`gateway_instances` 不在快照里——它是数据面自己上报的状态，不需要下发回去。

版本号的计算只覆盖六张表：路由、虚拟模型、限流规则、额度、护栏规则、降级策略，取它们 `updated_at` 的最大值作为 `config_version`。

| 本域的改动 | 会不会推进 `config_version` |
| --- | --- |
| 改一条限流规则的阈值 | 会 |
| 改一条额度的上限 | 会 |
| 改一条缓存策略 | 不会 |
| 改网关实例的名称或健康状态 | 不会 |

**改缓存策略不推进版本号**。数据面按版本号增量拉取，缓存策略变了但版本号没动，数据面不会为这个改动重新拉配置，缓存策略要等下一次由那六张表之一触发的版本推进才会生效。改厂商凭证与模型目录同理。

心跳的另一个作用是回写版本：数据面在心跳里报上自己的 `config_version`，控制面把它写进 `gateway_instances.config_version`。这一列记的是「这个实例已经应用到哪一版配置」，它由数据面上报，不是控制面推算的。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 额度超限后的拦截动作 | 数据面网关引擎 | 控制台看不到「已被拒绝」这件事，超额只体现为 `used_value` 越过 `limit_value` |
| 额度预警与配额建议 | 概览域的 `quota` 指标与告警规则 | 流量域不产出容量预测，水位要靠人工看 |
| 层级配额的逐级扣减 | 数据面 | 一次调用同时命中组织、成员、密钥三条额度，三者之间没有父子关系 |
| 限流规则的窗口算法与可执行性校验 | 数据面 | 规则能不能真正限住流量，控制台无从判断 |
| 缓存命中率的记账与归属 | 观测与成本域 | 缓存策略改了之后没有回执，改前改后的收益在流量域看不到 |
| 网关实例的注销与排空 | 数据面自身的心跳状态 | 实例下线要人工改状态，没有自动回收僵尸实例的动作 |
| 额度变更的预算审批流 | 变更管控域的通用流程 | 额度走的是单级审批，没有预算科目这一层 |

### 9.2 已知限制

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

### 9.3 代码里那些不显然的事实

同一个字段，文档、后端、前端各用一套取值。其中大部分不一致的地方不影响功能，但会直接影响控制台里新建的数据能不能被后端识别。

| 字段 | 文档写的 | 后端实际 | 前端下拉 | 后果 |
| --- | --- | --- | --- | --- |
| `rate_limit_rules.scope` | `rpm` / `tpm` / `concurrent` / `daily_tokens` | 自由字符串，无默认值、必填 | `organization` / `tenant` / `department` / `member` / `api_key` / `route` / `model` / `virtual_model` | 文档那套 rpm/tpm 语义在代码里完全不存在 |
| `quotas.quota_type` | `tokens` / `requests` / `amount` / `concurrency` | 扣减只认 `tokens` / `requests` / `amount` | `token` / `request` / `cost` / `gpu` | 控制台建的额度不被扣减 |
| `quotas.target_type` | `organization` / `member` / `department` | 扣减只认 `organization` / `member` / `api_key` | `organization` / `tenant` / `department` / `member` / `api_key` / `virtual_model` | 前端多出的四种归属不参与累加 |
| `quotas.reset_cycle` | `daily` / `monthly` / `never` | 只实现 `daily` 与 `monthly` | `daily` / `weekly` / `monthly` / `quarterly` / `yearly` | 选了 `weekly` 的额度不再重置 |
| `quotas.overage_policy` | `block` / `allow` / `notify` | 默认 `notify`，无任何行为实现 | `notify` / `throttle` / `reject` | 三套值互不相同，且都不生效 |
| `gateway_instances.status` | `healthy` / `degraded` / `down` | 默认 `healthy`，无枚举 | `healthy` / `draining` / `unhealthy` / `offline` | 文档那套值写进去也不影响心跳写入 |

`quota_type` 与 `target_type` 两行的后果最实际：前端给的 `token`（单数）不是后端认的 `tokens`（复数），`cost` 也不是 `amount`。用户在控制台新建一条 `token` 类型的额度，它会出现在列表里、会显示使用率，但用量回传时不会被累加。

另有几处读代码时容易搞反的事实：

| 事实 | 表现 | 容易搞反的地方 |
| --- | --- | --- |
| 网关实例由心跳创建，不是人在控制台建的 | 心跳请求不带名称，新实例的 `name` 直接等于 `instance_id` | 以为控制台里手工登记过 |
| 心跳请求体叫 `metadata`，列名叫 `instance_meta` | 两处名字不同，内容一一对应 | 以为列名是 `metadata` |
| `quotas.target_id` 没有外键 | 删成员不删额度行，失效额度只是不再命中 | 以为数据库会挡住悬空指向 |
| 三个归属条件是「或」 | 一条调用可同时累加三条额度行 | 以为额度之间有父子层级 |
| `monthly` 是固定 30 天 | 1 月 31 日建的额度第二次重置落在 3 月 2 日 | 以为按自然月对齐 |
| `config_version` 只看六张表 | 缓存策略改动不推进版本 | 以为改了就生效 |

对照上游文档写代码时以代码为准。上面六行里的限流口径、额度单位、归属类型、重置周期、超额策略、实例状态，没有一处与代码一致。

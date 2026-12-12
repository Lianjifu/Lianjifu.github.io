# 模块 05 · 观测与成本

> 观测与成本域管三张账本表：`request_logs` 记一次调用，`usage_records` 记 token 口径的用量，`cost_records` 记钱口径的成本；数据面把用量批量回传到 `POST /internal/usage`，控制面在一个事务里完成去重、落账、算金额与扣额度，控制台再用四个只读指标接口把调用量、延迟、成功率与成本聚合出来。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域在链路上管哪一段 | 域的边界、读写方向、一次回传在域里经过什么 | 3 节 |
| 2 | 数据模型：三张账本，各自记什么 | 三张表的字段、索引与写入方 | 4 节 |
| 3 | 字段与取值：枚举、默认值与自由值 | 哪些取值被写死、哪些是自由字符串、哪些有默认值 | 3 节 |
| 4 | 写入侧规则：唯一性、校验与状态流转 | 批次入口与事务边界、去重、落两行、算钱与扣额度 | 4 节 |
| 5 | 对外接口：端点与变更管控落点 | 七个端点、四个指标接口的聚合口径、管控落点 | 3 节 |
| 6 | 权限：权限点码与角色覆盖 | 四个权限点、五个内置角色、超管旁路 | 2 节 |
| 7 | 控制台：这个域长什么样 | 四个页面、三只读资源、指标页与成本门控 | 2 节 |
| 8 | 跨域耦合：外键、配置快照与版本号 | 出向入向的外键、本域与配置版本号的关系 | 2 节 |
| 9 | 边界：刻意不管什么、已知限制与反直觉之处 | 不做的事、已知限制、代码里说不通的地方 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  C0["0 目录"] --> C1["1 链路上管哪一段"]
  C1 --> C2["2 三张账本记什么"]
  C2 --> C3["3 字段取值与默认值"]
  C3 --> C4["4 写入侧规则"]
  C4 --> C5["5 端点与变更管控"]
  C5 --> C6["6 权限点与角色"]
  C6 --> C7["7 控制台页面"]
  C7 --> C8["8 跨域耦合"]
  C8 --> C9["9 边界与限制"]
  W["数据面 POST /internal/usage"] --> C4
  R["控制台 GET /observability/*"] --> C5
```

## 1. 这个域在链路上管哪一段

### 1.1 域的边界：只读的账本，写入只有一条路

观测与成本域的路由前缀是 `/observability`，体量是三张表、七个对外端点、四个权限点。它在链路上占的是「调用发生之后」这一段：上游的每一次模型调用走完，账才被记下来。

这个域对外**一个写端点都没有**，七个端点全是 GET。数据往里进只有一条路：数据面把一批调用回传到 `POST /internal/usage`，控制面的用量入库服务再把它摊成三张表上的行。

| 方向 | 路径 | 谁发起 | 鉴权方式 | 写什么或读什么 |
| --- | --- | --- | --- | --- |
| 写入 | `POST /internal/usage` | 数据面 | 内部令牌 `X-Gateway-Token` | 三张账本表的行，外加额度扣减与密钥的最后使用信息 |
| 读取 | `GET /api/v1/observability/*` | 控制台用户 | 成员 JWT 加权限点 | 三个列表接口与四个指标接口 |

两套鉴权互不通用。数据面拿不到读取接口的权限，控制台成员也拿不到写入接口的权限——内部路由在代码里与业务路由物理隔离，不出现在对外 OpenAPI 文档中。

域里要回答的问题有三个，粒度各不相同：

| 问题 | 靠哪张表回答 | 回答它的时间窗口 |
| --- | --- | --- |
| 这次调用是什么、成没成功、慢不慢 | `request_logs` | 一次调用 |
| 这段时间用了多少 token | `usage_records` | 一天或一小时 |
| 这段时间花了多少钱 | `cost_records` | 一天 |

一次调用落一行明细，用量与成本在查询侧聚合——这个分工决定了后面每张表的粒度，也决定了指标接口为什么都要做一遍聚合而不是直接读现成的汇总。

### 1.2 它从哪些域取数，往哪些域写

本域**读**的三类数据里，有两类来自别的域：

| 取数对象 | 来自哪个域 | 什么时候读 | 用来做什么 |
| --- | --- | --- | --- |
| `models` 的两档单价与币种 | [模块 02 · 模型资源](/2026/12/26/hub-13-catalog/) | 入库时按 `model_id` 取一次 | 算金额、填币种 |
| `members` 的活跃成员数 | [模块 09 · 组织与账户](/2026/12/27/hub-20-organization-and-account/) | 概览页取数时 | 统计活跃成员 |
| 本域三张表自己的行 | 本域 | 查询侧 | 四个指标接口的聚合 |

本域**写**到别的域的有两处，都由用量入库服务顺手完成，不走那些域的接口：

| 写到哪 | 哪个域 | 写什么 | 什么条件下不发生 |
| --- | --- | --- | --- |
| `quotas.used_value` | [模块 04 · 流量管控](/2026/12/26/hub-15-traffic/) | 按 `quota_type` 累加 token 数、请求数或金额 | `organization_id` 为空时整段跳过 |
| `api_keys.last_used_at` / `last_used_ip` | [模块 10 · 平台设置](/2026/12/27/hub-21-platform-settings/) | 业务发生时间与调用来源 IP | `api_key_id` 为空或密钥不存在时跳过 |

反向的耦合只有一处：[模块 09 · 组织与账户](/2026/12/27/hub-20-organization-and-account/)出账时把 `cost_records` 的 `billing_status` 从 `unbilled` 改成 `billed`，并回填 `invoice_id`。那是本域的数据被别的域改写，改写逻辑在那个域里。

### 1.3 一次典型操作在这个域里经过什么

数据面回传一批用量条目之后，这批条目在域里依次走过查重、落两行、算金额、扣额度、更新密钥这几步，最后一次提交：

```mermaid
sequenceDiagram
  participant DP as 数据面
  participant API as POST /internal/usage
  participant SVC as 用量入库服务
  participant DB as 三张账本表
  participant Q as quotas
  participant K as api_keys
  DP->>API: 一批用量条目
  API->>SVC: 逐条处理
  SVC->>DB: 查已存在的 request_id 集合
  SVC->>DB: 写 request_logs 一行
  SVC->>DB: 写 usage_records 一行
  SVC->>DB: 金额大于 0 时写 cost_records 一行
  SVC->>Q: 扣减命中的额度行
  SVC->>K: 更新最后使用时间与来源 IP
  SVC->>DB: 整批一次提交
```

这条链上有两处不能想当然。**去重查的是上一批已经落库的 `request_id`**，同一批内部的重复不在它的能力范围内，会一路走到唯一约束上，整批回滚，接口以 500 结束（4.2）。**额度只计数不拦截**：`used_value` 加到多少算多少，控制面不会因为它超过 `limit_value` 而拒绝什么，闸门在数据面（4.4）。
## 2. 数据模型：三张账本，各自记什么

### 2.1 `request_logs`：一次调用一行

调用明细是最细的一层，一行对应一次调用，成功的失败的都留一行。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `request_id` | String(64) | 唯一且非空，数据库级的幂等键 |
| `trace_id` | String(64) | 建索引，串起分布式链路 |
| `api_key_id` / `member_id` | 外键 | 归属主体，都可空 |
| `provider_id` / `model_id` | 外键 | 厂商与模型，都可空 |
| `route_id` / `virtual_model_id` | 外键 | 命中的路由与虚拟模型，都可空 |
| `upstream_model` / `upstream_endpoint` | String(128) / String(512) | 实际打到上游的模型名与地址 |
| `status_code` | Integer | 非空 |
| `latency_ms` / `ttft_ms` | Integer | 延迟与首字延迟，`ttft_ms` 可空 |
| `prompt_tokens` / `completion_tokens` / `total_tokens` | Integer | 三个 token 数 |
| `is_cached` | Boolean | 命中缓存标记 |
| `error_type` / `error_message` | String(64) / Text | 失败原因 |
| `request_payload_masked` / `response_payload_masked` | Text | 入库链路从不写入 |
| `client_ip` | String(64) | 调用来源地址 |

索引有两条：`ix_request_logs_org_created(organization_id, created_at)` 支撑按租户与时间取明细，`ix_request_logs_model_created(model_id, created_at)` 支撑按模型取明细。

写入方只有一个：数据面回传经用量入库服务落行。表里没有缓存 token 数这一列，只有一个 `is_cached` 布尔位；想知道缓存命中了多少 token，得去 `usage_records.cached_tokens` 看，而那一列的记账方式另有讲究（9.3）。

### 2.2 `usage_records`：按天与小时

用量记录是 token 口径的账。每条被接受的调用在这里留一行，行内带 `stat_date` 与 `stat_hour` 两个时间。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `api_key_id` / `member_id` / `provider_id` / `model_id` / `route_id` | 外键 | 归属维度，都可空 |
| `request_count` | Integer | 入库时恒为 1 |
| `prompt_tokens` / `completion_tokens` / `total_tokens` | Integer | token 三元组 |
| `cached_tokens` | Integer | 缓存 token 数 |
| `billed_amount` | Float | 该条用量对应的金额 |
| `currency` | String(8) | 入库时取自模型目录 |
| `stat_date` | Date | 非空，取业务发生时间的日期 |
| `stat_hour` | Integer | 可空，取业务发生时间的小时 |

索引两条：`ix_usage_records_org_date(organization_id, stat_date)` 按租户与日期，`ix_usage_records_member_date(member_id, stat_date)` 按成员取数。

表名叫「用量记录」，粒度看上去是聚合，写入侧却不做聚合：每次调用写一行，`request_count` 记 1，聚合只发生在查询侧的 `group_by`。表的行数因此等于调用次数。

### 2.3 `cost_records`：按量与单价

成本记录是钱口径的账，一行记「多少量、什么单价、多少钱」。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `usage_record_id` | 外键 | 全代码库没有任何写入路径，恒为 `NULL` |
| `cost_type` | String(32) | 代码只写 `"token"` 这一个值 |
| `model_id` | 外键 | 计价模型 |
| `quantity` | Float | 计量的量，入库时是 `total_tokens` |
| `unit` | String(32) | 写 `"token"` |
| `unit_price` | Float | 单价 |
| `amount` | Float | 金额 |
| `currency` | String(8) | 取自模型目录 |
| `stat_date` | Date | 非空 |
| `billing_status` | String(16) | 入库写 `"unbilled"`，出账改成 `"billed"` |
| `invoice_id` | 外键 | 指向发票，另带一条索引 |

索引有一条复合索引 `ix_cost_records_org_date(organization_id, stat_date)`，外加 `invoice_id` 的单列索引；没有按模型或按账务状态再分一路。

写入方有两个：用量入库服务在金额大于 0 时落行；组织与账户域出账时改 `billing_status` 与 `invoice_id`。

`usage_record_id` 恒为 `NULL` 是一处结构性的断链：成本记录与用量记录之间没有外键连起来。想知道某一行成本由哪一行用量算出来的，只能靠 `stat_date` 加 `model_id` 去猜。

### 2.4 三张表之间的关系

| 关系 | 成立吗 | 依据 |
| --- | --- | --- |
| 明细 → 用量 | 成立 | 同一个 `request_id` 的一次调用同时落两行，时间戳相同 |
| 用量 → 成本 | 不成立 | `cost_records.usage_record_id` 恒为 `NULL` |
| 成本 → 发票 | 成立 | `invoice_id` 指向发票 |
| 三表金额相等 | 不必然 | 成本记录只在金额大于 0 时写入，用量记录每条都写 |

「三层同源」这个说法要打个折扣：明细与用量是逐条对齐的，用量与成本之间隔了一层没有外键的对应关系，成本与发票之间反而是干净的。

## 3. 字段与取值：枚举、默认值与自由值

### 3.1 被写死的取值：三个字面量，两档账务状态

本域三张表**没有任何一列受后端枚举校验**——不像[模块 02 · 模型资源](/2026/12/26/hub-13-catalog/)域的 `virtual_models.status` 有 `VirtualModelStatus` 兜着。这里的取值之所以看起来受限，靠的是写入路径只产生那几个值。

| 字段 | 代码里出现的取值 | 谁写 | 有没有别的取值可能 |
| --- | --- | --- | --- |
| `cost_records.cost_type` | `"token"` | 用量入库服务 | 字段注释里提过的 `extra_fee`、`storage` 没有任何写入路径 |
| `cost_records.unit` | `"token"` | 用量入库服务 | 同上，恒为 token |
| `cost_records.billing_status` | `"unbilled"` → `"billed"` | 入库写前者，[模块 09 · 组织与账户](/2026/12/27/hub-20-organization-and-account/)出账写后者 | `"settled"` 在注释与前端字典里都有，没有写入路径 |
| `request_logs.is_cached` | 布尔 | 数据面回传 | — |

`billing_status` 的两个值分属两个域：本域只负责写 `unbilled`，改成 `billed` 是组织与账户域出账时的动作。前端字典里给 `settled` 备了「已结算」的样式，界面上永远不会出现。

### 3.2 自由字符串：存下来，但没人解释

| 字段 | 谁写 | 值域由谁定 |
| --- | --- | --- |
| `request_logs.upstream_model` | 数据面 | 上游的真实模型名，控制面不校验也不解释 |
| `request_logs.upstream_endpoint` | 数据面 | 上游地址 |
| `request_logs.error_type` | 数据面 | 失败原因的分类，代码里没有取值表 |
| `request_logs.error_message` | 数据面 | 原始错误文本 |
| `request_logs.trace_id` | 数据面 | 链路标识 |
| `request_logs.client_ip` | 数据面 | 调用来源地址 |
| `usage_records.currency` / `cost_records.currency` | 模型目录 | 取自 `models.currency`，那本身是自由字符串 |

这批字段的共同点是解释权不在本域。`upstream_model` 写 `gpt-4o` 还是写 `GPT-4O-mini`，控制台原样显示，不做归一；`error_type` 写什么，前端的错误类型列就显示什么。

`currency` 是个特例：它默认 `CNY`，但入库时取的是模型目录里的值。指标接口返回的 `currency` 字段则被硬编码成 `"CNY"`，与库里这一列并不校对（5.2）。

### 3.3 有默认值的字段

| 表 | 字段 | 默认值 | 备注 |
| --- | --- | --- | --- |
| `request_logs` | `latency_ms` | `0` | 非空 |
| `request_logs` | `prompt_tokens` / `completion_tokens` / `total_tokens` | `0` | 非空 |
| `request_logs` | `is_cached` | `False` | 非空 |
| `request_logs` | `ttft_ms` | 无默认，可空 | 没有首字延迟的调用留空 |
| `usage_records` | `request_count` | `0` | 入库时恒写 1，默认值用不上 |
| `usage_records` | 四个 token 列与 `billed_amount` | `0` / `0.0` | `cached_tokens`、`billed_amount` 同 |
| `usage_records` | `currency` | `"CNY"` | 入库时被模型目录的值覆盖 |
| `usage_records` | `stat_date` | 无默认，非空 | 取业务发生时间 |
| `cost_records` | `quantity` / `unit_price` / `amount` | `0.0` | 非空 |
| `cost_records` | `cost_type` / `unit` / `currency` | `"token"` / `"token"` / `"CNY"` | 入库时显式赋值 |
| `cost_records` | `billing_status` | `"unbilled"` | 非空 |
| `cost_records` | `usage_record_id` / `invoice_id` | 无默认，可空 | 前者恒空，后者出账时回填 |

这些默认值在这条写入路径上几乎用不上——入库服务把每个字段都显式赋了值。它们的实际意义是这张表的契约：任何绕过入库服务直接写这三张表的代码，缺字段时会落到零而不是空。

入参那一侧还有一层范围约束。数据面回传的条目在 schema 上就被卡住：`status_code` 取 0 到 599，`latency_ms` 与三个 token 数都不能为负，负数会被直接拒绝（4.1）。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 批次入口与事务边界

写入的入口是内部接口 `POST /internal/usage`，请求体是一个条目数组，鉴权走内部令牌 `X-Gateway-Token`。它与业务路由物理隔离，不出现在对外 OpenAPI 文档里。

每个条目的字段与 `request_logs`、`usage_records` 上那些可空的列一一对应，另有一个 `occurred_at`——它不落成独立的一列，而是决定明细行与用量行的 `created_at`、`stat_date` 与 `stat_hour`（4.3）。条目上的校验只有范围与长度两档：

| 字段 | 约束 | 撞上之后 |
| --- | --- | --- |
| `request_id` | 最长 64 字符，非空 | 请求被拒，批次不落库 |
| `status_code` | 0 到 599 | 请求被拒 |
| `latency_ms` | 不小于 0 | 请求被拒 |
| `ttft_ms` | 不小于 0，可空 | 请求被拒 |
| `prompt_tokens` / `completion_tokens` / `total_tokens` | 不小于 0 | 请求被拒 |

负的 token 与负的延迟会被拒掉，因为负数会让额度扣减被反向抵消，等于绕过配额。除此之外没有别的内容校验：`model_id` 指向一个不存在的模型不会被拒，`upstream_endpoint` 写什么都会被收下。

事务边界落在批次末尾：逐条 flush，逐条不提交，批次里所有条目处理完才 `commit` 一次。批次里任何一条出问题，整批回滚，不会留下「一半入账、一半没入账」的状态。

这是控制面里少见的重路径——一次写入要动三张表、一次查重、若干额度行。批次越大，这段事务越长。

### 4.2 按 `request_id` 去重

去重分两段做。

**先查一次。** 服务把批次里所有 `request_id` 收成数组，去 `request_logs` 里查已存在的，装成一个集合。批次为空时跳过这步。

**再逐条判定。** 条目的 `request_id` 命中集合就算重复，计数加一，跳过——不写任何表，也不扣额度。没命中就进入后面的步骤。

```mermaid
flowchart TD
  A["批次里的条目"] --> B{"request_id 在已存在集合里?"}
  B -->|是| C["duplicated 加一 跳过写入"]
  B -->|否| D["查模型单价"]
  D --> E["写 request_logs 与 usage_records"]
  E --> F["金额大于 0 时写 cost_records"]
  F --> G["扣额度并更新密钥"]
```

去重有一个缺口：**那个已存在集合在循环过程中从不更新。** 同一批次里出现两条相同的 `request_id` 时，两条都会走进写入路径，第二次落 `request_logs` 时撞上 `request_id` 的唯一约束，整批事务回滚，接口以 500 结束。

跨批次重复不会出事——前一批已经落库的 `request_id` 在下一批查重时会被查到。问题只出在同一批内部，而且这一批的重复条目不会被计入重复计数：表面上是一次成功的写入，底下是一次全量回滚。

### 4.3 落明细与用量

每条被接受的条目写两行。

**调用明细行**写入前面列出的全部字段，其中 `created_at` 直接取业务发生时间。数据面没带 `occurred_at` 时，服务端用当前 UTC 时间补上。两个 payload 字段不在写入范围内，永远是空。

**用量记录行**的字段来自这条调用：`request_count` 记 1，三个 token 数取自条目，`cached_tokens` 取 `is_cached` 为真时的 `total_tokens`，`billed_amount` 记下一步算出的金额，`currency` 取自模型目录，`stat_date` 取业务发生时间的日期，`stat_hour` 取小时。

两次调用落两行，不做预聚合。代价是表的行数等于调用次数——一次调用一天能写几十万行。

### 4.4 算金额、扣额度、触碰密钥

**单价从模型目录取。** 服务按 `model_id` 取一次 `models` 行，拿三个值：`input_price_per_1k`、`output_price_per_1k` 与 `currency`。同一批里相同模型的单价只取一次。取价不区分公共目录与租户目录，按 `model_id` 取到什么就是什么。

**金额按 token 分量分别乘单价再相加：**

```text
amount = round((prompt_tokens / 1000) * input_price_per_1k
              + (completion_tokens / 1000) * output_price_per_1k, 6)
```

两个单价都是「每 1k token」的单位，除以 1000 就是每 token 价。金额保留 6 位小数。

成本记录上还有一列 `unit_price`，算法与金额不同：

```text
unit_price = round((input_price_per_1k * prompt_tokens
                    + output_price_per_1k * completion_tokens) / total_tokens, 8)
```

它把两档单价的「每 1k token」口径原样带了下来，除的是 token 数不是 1000，所以量纲仍是每千 token，保留 8 位小数。用上面的实测数字算出来是 0.01333333，而 `quantity` 是 1500 个 token——两者相乘是 20，正好是 `amount` 的 1000 倍（9.3）。

**模型找不到时按零价静默计。** 查不到模型，服务不报错，把价格当成 `(0.0, 0.0, "CNY")` 继续往下走。于是这条调用照常落明细与用量记录，金额算出来是 0，**成本记录不写**——成本记录只在金额大于 0 时才落。查成本表看不到它，查明细表能看到它。

**额度候选集由三个分支组成：**组织级额度（`target_type` 为 `organization` 且 `target_id` 等于本条调用的组织）、成员级额度（`target_type` 为 `member` 且 `target_id` 等于本条调用的成员）、密钥级额度（`target_type` 为 `api_key` 且 `target_id` 等于本条调用的密钥）。后两个分支要求对应的 ID 非空才会参与。

**命中条件**除了候选集，还要求额度本身 `organization_id` 等于本条调用的组织、`status` 为 `active`、未被软删。`organization_id` 为空时直接返回，这条调用不扣任何额度。

**命中后先做重置判断：**读额度行的 `reset_at`，如果它不为空且已经早于当前时间，就把 `used_value` 归零，并把 `reset_at` 推到下一个重置点。

| `reset_cycle` | 下一次重置时间 |
| --- | --- |
| `daily` | 当前时间加 1 天 |
| `monthly` | 当前时间加 30 天 |
| 其他任何取值 | `None`，不再重置 |

`monthly` 是加 30 天，不是按自然月对齐，二月与三月的边界上重置点会逐月漂移。重置判断读回来的 `reset_at` 在 SQLite 下是 naive 的 UTC 墙钟时间，比较前要用 `core/time.py` 的 `as_utc()` 补上时区，否则和 aware 的当前时间比较会抛 `TypeError`。

**扣减多少取决于额度的 `quota_type`：**

| `quota_type` | 扣减量 |
| --- | --- |
| `tokens` | 加上本条的 `total_tokens` |
| `requests` | 加 1 |
| `amount` | 加上本条算出的金额 |
| 其他取值 | 不扣减，静默跳过 |

**密钥更新**写两个字段：`last_used_at` 取业务发生时间，`last_used_ip` 取本条调用的 `client_ip`，且只在 `client_ip` 非空时覆盖原值。这一步不校验密钥的状态与有效期——已吊销的密钥只要还在回传，最后使用时间就照样被刷新。

两个要紧的地方。**`used_value` 不与 `limit_value` 比较**，扣减就是加法，超出上限也只是 `used_value` 大于 `limit_value`。**`overage_policy` 从未被读取**，它在模型定义、校验 schema、种子数据和前端字典里都有，没有一个分支去读它，也没有 notify、throttle 或 reject 的实现。控制面在这条链路上只做计数，闸门在数据面。

实测数字可以对照着看：单价取 0.01 与 0.02，输入 1000 token、输出 500 token 时，成本记录的金额是 0.02；同一批调用在 token 维度的额度上，`used_value` 变成 1500。

## 5. 对外接口：端点与变更管控落点

### 5.1 端点清单

| 方法 | 路径 | 权限点 | 参数 | 返回 |
| --- | --- | --- | --- | --- |
| GET | `/api/v1/observability/request-logs` | `observability:logs:read` | `model_id`、`provider_id`、`member_id`、`status_code`、`since`、`until`，加通用分页参数 | 明细分页列表 |
| GET | `/api/v1/observability/usage-records` | `observability:usage:read` | 通用分页参数 | 用量分页列表 |
| GET | `/api/v1/observability/cost-records` | `observability:cost:read` | 通用分页参数 | 成本分页列表 |
| GET | `/api/v1/observability/metrics/calls` | `observability:metrics:read` | `days` | 调用量、token 构成、日序列 |
| GET | `/api/v1/observability/metrics/latency` | `observability:metrics:read` | `days` | 平均值与 P50 / P95 / P99、平均首字延迟 |
| GET | `/api/v1/observability/metrics/success-rate` | `observability:metrics:read` | `days` | 总数、成功数、失败数、成功率 |
| GET | `/api/v1/observability/metrics/cost` | `observability:cost:read` | `days` | 总金额、总量、按模型与按成员的拆分 |

四个指标接口的 `days` 取值范围是 1 到 90，默认 1，换算成一个起始时间点 `since`——起点是「现在往前推 `days - 1` 天」。`days=1` 时起点就是此刻，窗口里理论上没有已经发生的调用。三个列表接口没有 `days`，走通用的分页参数：

| 参数 | 默认 | 取值范围 | 说明 |
| --- | --- | --- | --- |
| `page` | 1 | — | 页码 |
| `page_size` | 20 | 1 到 200 | 每页条数 |
| `keyword` | 空 | — | 关键字 |
| `sort` | 见下 | `字段:asc` 或 `字段:desc` | 排序 |

**用量与成本两个列表的 `keyword` 实际不生效。** 它们走通用仓储的搜索，而这两个服务声明的搜索字段是空集，关键词被直接跳过；调用明细的端点自己实现搜索，只覆盖 `request_id` 与 `upstream_model` 两列，两者都是模糊匹配——服务上声明的第三列 `error_type` 搜不到。排序方面，调用明细把 `created_at` 降序写死在端点里，不接受 `sort` 参数；用量与成本两个列表接受 `sort`，但排序字段必须真实存在于表上，否则接口直接返回校验错误。

调用明细的六个过滤参数——`model_id`、`provider_id`、`member_id`、`status_code`、`since`、`until`——只在接口上存在。控制台那一页没有对应的筛选控件，页面上能用的过滤只有搜索框与分页。

### 5.2 指标接口的聚合口径

四个指标接口共享一套作用域：只看 `organization_id` 等于当前租户、且 `is_deleted` 为假的行。返回的都是聚合结果，不是分页列表。

**`calls`：调用量与 token 构成。** 一次查四样东西：明细行数、`prompt_tokens` 之和、`completion_tokens` 之和、`total_tokens` 之和。缓存 token 单独查一次，来自 `usage_records` 里 `cached_tokens` 的和，过滤条件是 `stat_date >= since.date()`——这个过滤按天粒度，不是按时间戳。同一接口里，token 总量来自明细表按时间戳切，缓存 token 来自用量表按天切。返回里还带一条日序列：按 `date(created_at)` 分组，`metric` 为 `calls` 时取每组的请求数，否则取每组的 token 数，输出 `[{date, value}]` 的形状。日序列的天数由 `since` 反推，取 `max((now - since).days + 1, 1)`，与请求的 `days` 对得上。**缺失的日期不补零**，某一天没有调用，那一天就不出现在序列里。这条差异在有调用与无调用交替的时段最明显：折线会跳段，而不是落到 0。

**`latency`：延迟分位与首字延迟。** 取样本的方式是这一段里最容易被忽略的地方：

```python
select(latency_ms, ttft_ms).order_by(latency_ms).limit(LATENCY_SAMPLE_LIMIT)
```

`LATENCY_SAMPLE_LIMIT` 是 5000。排序键是 `latency_ms` 升序，`limit` 取前 5000 条——**取的是延迟最小的 5000 条**，不是随机的 5000 条，也不是最近的 5000 条。

排序之后，剩下的事交给 `app/core/stats.py` 里的 `percentile`：

```python
def percentile(sorted_values: list[int | float], ratio: float) -> float:
    if not sorted_values:
        return 0.0
    index = min(int(round((len(sorted_values) - 1) * ratio)), len(sorted_values) - 1)
    return float(sorted_values[index])
```

入参要求已经升序；取的是最近秩，四舍五入到相邻名次，不做插值。空列表返回 `0.0`。

分位数算在这 5000 条的最小值上，分母是 5000 而不是全量。后果是 P95 与 P99 系统性偏低：真正的慢请求排在后面，从来没进过样本。返回里还有 `avg_ms`、`p50_ms` 与 `avg_ttft_ms`，没有 TTFT 样本时后者是 `None`。

**`success_rate`：成功数与失败数。** 查两列：明细行数，以及 `status_code < 400` 的行数。失败数是两者相减，成功率是 `round(succeeded / total, 4)`，总行数为 0 时返回 `0.0`。

**`cost`：金额、量与两套拆分。** 聚合分散在三张表上：

| 返回项 | 取自哪张表 | 怎么算 |
| --- | --- | --- |
| `total_amount` | `cost_records` | `sum(amount)`，过滤 `stat_date >= since.date()` |
| `quantity` | `cost_records` | `sum(quantity)`，同样的过滤 |
| `by_model` | `cost_records` | 按 `model_id` 分组求金额 |
| `by_member` | `usage_records` | 按 `member_id` 分组求 `sum(billed_amount)` |
| `currency` | 硬编码 | 固定 `"CNY"` |

**总金额与按成员金额来自两张表。** 总金额是成本记录的金额之和，按成员金额是用量记录的 `billed_amount` 之和，两者由两次独立求和得到，不是同一批行的两种视图。成本记录只在金额大于 0 时写入，用量记录每条都写，所以按成员的拆分里会出现金额为 0 的成员，而总金额里没有与之对应的行。`currency` 被硬编码成 `"CNY"`，即使用量记录里的 `currency` 取自模型目录，两者也不做校对。

### 5.3 变更管控落在哪几处

本域**没有任何变更管控落点**，原因是它没有写端点。变更管控的关卡卡在更新与删除上，本域七个端点全是 GET，管控资源清单里的 `route`、`quota`、`credential`、`apikey` 四类也没有一类住在观测与成本域。

审计留痕同样落不到这里。审计中间件只对 `POST`、`PUT`、`PATCH`、`DELETE` 且状态码小于 400 的请求写一行 `audit_logs`，本域的读请求一个都不满足条件。

真正写三张账本的 `POST /internal/usage` 也不在审计范围内——中间件只处理路径以 `/api/v1` 开头的请求，内部接口的路径是 `/internal/usage`。所以每一次用量入库，在审计日志里找不到对应的一行。

这留下一个排查上的空洞：账本上多了一行还是少了一行，审计日志帮不上忙，只能回查数据面那一侧的回传记录。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的权限点

观测与成本域一共四个权限点，权限码按「域:对象:动作」的三段式编码。

| 权限点 | 覆盖的端点 | 语义 |
| --- | --- | --- |
| `observability:logs:read` | 调用明细列表 | 看调用 |
| `observability:usage:read` | 用量记录列表 | 看用量 |
| `observability:cost:read` | 成本记录列表、成本指标 | 看钱 |
| `observability:metrics:read` | 调用量、延迟、成功率三个指标 | 看运行状况 |

四个码都是读权限，没有一个写权限——这个域本来就没有写端点。

有一处错位：**`metrics/cost` 端点要的权限是 `observability:cost:read`，不是 `observability:metrics:read`。** 三个指标接口用同一个权限点，成本指标单独换了一个。读接口清单时容易按组想，以为四个指标接口同属一组。

对应的前端行为是：指标页的成本卡片与两张成本图，只在持有 `observability:cost:read` 时渲染。一个只有 `observability:metrics:read` 的角色能看到调用量、延迟与成功率，但成本区块整块不出现。

这个错位是自洽的——成本与调用量是两种敏感度不同的信息，分开授权能只给运营看运行状况而不给看钱。

### 6.2 角色覆盖与超管旁路

内置角色对本域的覆盖方式不同。

| 角色 | 权限范围 | 对本域的权限 |
| --- | --- | --- |
| `platform_admin` | 全部 68 条 | 全部四个 |
| `org_admin` | 除 `org:organization:write` 外的全部 | 全部四个 |
| `operator` | `overview:`、`catalog:`、`routing:`、`traffic:`、`observability:` 五个前缀展开 | 全部四个 |
| `auditor` | `security:`、`audit:`、`observability:` 展开，再剔除所有 `*:write` 以及 `audit:change:approve`、`audit:change:apply` | 全部四个 |
| `member` | `overview:read`、`system:apikey:read`、`support:notification:read` 三条 | 无 |

`operator` 的权限来自五个前缀的展开，因此本域的四个码它都带；`auditor` 展开三个前缀再剔除写权限，剩下的仍然包含本域四个码。本域的四个码全部落在 `observability:` 前缀下，所以凡是覆盖这个前缀的角色都拿到完整的四个。

`member` 角色看不到本域的任何数据。这与成本归因链的起点一致：普通成员在账本上没有位置，成本是从密钥与成员往上归因的。

**超管有两层旁路，但跨租户只覆盖两个端点。** 成员记录带 `is_super_admin` 标记的，绕过所有权限点校验；三个列表接口也把它传给了仓储的 `cross_tenant=True`，不追加 `organization_id` 过滤条件。但三个列表里只有两个真的放开了租户隔离：

| 端点 | 超管能否看到别家租户 | 原因 |
| --- | --- | --- |
| `/observability/usage-records` | 能 | 走通用仓储的 `list`，`scope()` 认 `cross_tenant` |
| `/observability/cost-records` | 能 | 同上 |
| `/observability/request-logs` | **不能** | 端点走自己写的 `list_filtered`，查询条件里硬写了 `organization_id == 当前租户`，不看 `cross_tenant` |
| 四个 `metrics/*` 端点 | **不能** | 指标服务只拿当前租户的 id 构造，作用域里恒有 `organization_id` 等值条件 |

于是超管在本域能跨租户读到用量与成本记录，却读不到别家租户的调用明细——而调用明细里才有状态码、延迟与错误信息。想让超管看别家租户的调用，只能逐条查那家租户自己的账号。

普通成员与普通角色无论带什么筛选参数，都读不到别的租户的数据。

## 7. 控制台：这个域长什么样

### 7.1 页面与字段

控制台侧边栏里本域有四个菜单项，挂在「观测与成本」这一组下：

| 菜单 | 路径 | 页面 | 权限点 |
| --- | --- | --- | --- |
| 调用明细 | `/observability/request-logs` | 只读资源表 | `observability:logs:read` |
| 用量记录 | `/observability/usage-records` | 只读资源表 | `observability:usage:read` |
| 成本记录 | `/observability/cost-records` | 只读资源表 | `observability:cost:read` |
| 调用指标 | `/observability/metrics` | 指标看板 | `observability:metrics:read` |

前三个页面共用 `ResourceTable.vue`，由资源描述符驱动渲染，描述符路径与后端端点一一对应。三个描述符全部把 `creatable`、`editable`、`deletable` 置为 `false`——表格里的行只能看，改不了也删不了。看板上的数字是查询结果，不是可维护的业务对象。

`ResourceTable` 默认带一个搜索框，三个页面都开着。但只有调用明细的搜索有效果，用量与成本两个列表把关键词传过去也不会筛掉任何行（5.1）。

各页显示的列：

| 页面 | 列 |
| --- | --- |
| 调用明细 | 调用时间、请求 ID、链路 ID、上游模型、状态码、耗时、首字延迟、总 Token、缓存命中、错误类型、客户端 IP |
| 用量记录 | 统计日期、统计小时、模型 ID、成员 ID、请求数、输入 Token、输出 Token、总 Token、缓存 Token、计费金额、币种 |
| 成本记录 | 统计日期、成本类型、模型 ID、数量、单位、单价、金额、币种、出账状态、所属发票 ID、创建时间 |

指标看板并行拉取四个指标接口，然后按六个角度画图：

| 图 | 数据来源 | 形状 |
| --- | --- | --- |
| 调用趋势 | `metrics/calls` 的日序列 | 折线 |
| Token 构成 | `metrics/calls` 的输入、输出、缓存三段 | 饼图 |
| 延迟分布 | `metrics/latency` 的平均值、P50、P95、P99 与平均首字延迟 | 柱状图 |
| 成功率 | `metrics/success-rate` | 饼图 |
| 模型成本构成 | `metrics/cost` 的 `by_model`，取前 10 | 饼图 |
| 成员成本排行 | `metrics/cost` 的 `by_member`，取前 10 | 横向条形图 |

调用趋势图的横轴是日序列里实际有的日期，缺失的日期不占位，折线在无调用日会直接跳过。

### 7.2 表单里的特殊字段与行内动作

本域**没有任何表单，也没有任何行内动作**——三个列表页的创建、编辑、删除入口全部关闭，页面上不会出现「新建」「编辑」「删除」按钮。可交互的地方只有两处：

| 位置 | 控件 | 行为 |
| --- | --- | --- |
| 指标页页头 | 时间范围下拉 | 四个选项：近 1 天、近 7 天、近 30 天、近 90 天；切换后重新拉四个接口 |
| 指标页页头 | 刷新按钮 | 重新拉取，不改时间范围 |

成本区块受 `hasPermission('observability:cost:read')` 控制，权限不足时整块不渲染，而不是渲染成空图。这样处理让权限边界在视觉上与数据边界一致：看不到成本的角色连成本区块的位置都找不到，不会以为这个平台没有成本数据。代价是同一个页面在不同角色下长得不一样，截图与文档对不上。

另外一个细节：成本接口在权限不足时前端**根本不发请求**，直接以空值代替。所以网络面板里看不到这个接口的 403，只看到它没出现。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 出向与入向的外键

本域三张表上的外键全部指向本域之外，方向是单向的：

| 外键字段 | 指向 | 目标域 | 说明 |
| --- | --- | --- | --- |
| `request_logs.api_key_id` | `api_keys.id` | 平台设置 | 都可空 |
| `request_logs.member_id` | `members.id` | 组织与账户 | 都可空 |
| `request_logs.provider_id` | `providers.id` | 模型资源 | 都可空 |
| `request_logs.model_id` | `models.id` | 模型资源 | 都可空 |
| `request_logs.route_id` | `routes.id` | 路由策略 | 都可空 |
| `request_logs.virtual_model_id` | `virtual_models.id` | 模型资源 | 都可空 |
| `usage_records.api_key_id` / `member_id` / `provider_id` / `model_id` / `route_id` | 同上五个 | 跨四个域 | 都可空 |
| `cost_records.model_id` | `models.id` | 模型资源 | 可空 |
| `cost_records.invoice_id` | `invoices.id` | 组织与账户 | 可空，出账时回填 |

**入向的外键一个都没有。** 代码库里没有第二张表以外键指向 `request_logs`、`usage_records` 或 `cost_records`——唯一指向本域的 `cost_records.usage_record_id` 是本域内部的，而且恒为 `NULL`。别的域要用本域的数据，走的是读接口或直接读表，不是外键。

反过来，本域**读**的外部表里有一张值得单独提：`models` 的两档单价与币种是成本计算的唯一依据，取价发生在入库那一刻（4.4）。模型目录里改了单价，不影响已经落库的历史金额——入库时单价被快照进了 `unit_price` 与 `amount`。另外本域还读 `members` 数活跃成员，那一列只供概览域的总览页用。

入向的连接还有一条不靠外键的路：数据面回传的 `api_key_id`、`member_id` 这些归属信息，**不做存在性校验**就直接写进外键列。密钥不存在时，只影响最后那一步更新密钥的动作（服务发现密钥不存在就直接返回），明细与用量两行照常落库。

### 8.2 配置快照里的位置与版本号

本域的三张表**不在配置快照里**。数据面通过 `GET /internal/gateway-config` 拉的快照包含十段：虚拟模型、路由规则、降级策略、限流规则、缓存策略、算力额度、护栏规则、厂商、模型目录、厂商凭证。三张账本一张都不在其中——账本的方向与快照相反，快照是控制面往下发，账本是数据面往上回。

配置版本号 `config_version` 取六张参与下发表的 `max(updated_at)`，这六张表是路由规则、虚拟模型、限流规则、算力额度、护栏规则、降级策略。本域三张表都不在其中，所以**用量入库本身不会推进配置版本号**。

但有一条间接通路：入库时扣减额度要改 `quotas.used_value`，而算力额度是六张表之一。这行一改，它的 `updated_at` 就被刷新，`max(updated_at)` 随之变大，配置版本号跟着前进。

```mermaid
flowchart LR
  U["数据面回传用量"] --> Q["改 quotas.used_value"]
  Q --> T["quotas.updated_at 刷新"]
  T --> V["config_version 前进"]
  V --> G["数据面下一次拉配置"]
  U --> L["写 request_logs 等三张表"]
  L --> N["三张表不参与版本号计算"]
```

结果是：只要有用量在回传并命中了额度、且额度类型是那三个会被累加的取值，这一行就必然被 UPDATE，`updated_at` 随之刷新，`max(updated_at)` 变大，配置版本号跟着前进。数据面按版本号判断是否需要重新拉取，于是这条通路会让它在配置一个字没改的情况下反复重新拉配置。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 故意不管什么 | 交给谁 | 代价是什么 |
| --- | --- | --- |
| 出账与发票生成 | [模块 09 · 组织与账户](/2026/12/27/hub-20-organization-and-account/)，由 `services/org.py` 把 `unbilled` 的成本记录汇成发票草稿 | 本域只保证成本记录算得准，账期边界不在这里定 |
| 额度放行与否 | 数据面 | 额度超限只体现在 `used_value` 超过 `limit_value`，控制面不会拒绝 |
| 告警产生与通知 | [模块 06 · 概览与告警](/2026/12/27/hub-17-overview-and-alerts/)，由 `/internal/alert-evaluation` 触发求值 | 本域只提供指标，阈值与通知规则不在这里 |
| 用量重算与历史回填 | 不做 | 计价口径改了，旧数据不会按新口径重算 |
| 成本记录的人工修正 | 不做 | 金额算错了，控制面没有改写入口 |
| 请求与响应报文留存 | 不做 | 两个 payload 字段永远为空，排障要回数据面那一侧找 |

### 9.2 已知限制

| 已知限制 | 表现 | 影响 |
| --- | --- | --- |
| 成本记录不可修正 | 域内七个端点全是 GET，没有更新或删除入口 | 计价错误只能由数据侧改数据，控制面没有回改路径 |
| 缓存命中与普通调用同价 | 金额公式只读输入与输出两个 token 数，`is_cached` 与 `cached_tokens` 不进入计算 | 命中缓存的调用仍按全额计入成本 |
| 时间过滤粒度不统一 | 明细与调用量按 `created_at` 时间戳切，成本按 `stat_date` 天切，缓存 token 也按天切 | 同一段窗口内，明细数与成本数对应的不是同一批调用 |
| 分位样本有上限 | 延迟样本取排序后的前 5000 条 | P95 与 P99 系统性低于真实分布，样本量越大偏得越多 |
| 同批次重复会整批失败 | 去重集合在批次内不更新 | 一次回传里出现重复 `request_id`，这一批用量全部丢失 |
| 缺失日期不补零 | 日序列只返回有数据的日期 | 折线与柱状图在无调用日跳段，需要读图的人自己补 |
| 列表搜索形同虚设 | 用量与成本列表的搜索字段为空集，明细列表只搜两列 | 输入关键词得不到预期结果，得靠时间与状态码过滤 |
| 无导出与订阅接口 | 三个列表接口只支持分页查询 | 对账要自己按页翻，或另写脚本 |
| 跨表汇总不做校验 | 成本指标的总金额与按成员金额分别来自两张表 | 两个数字是两次独立求和，对不上时没有第三处可以裁定 |
| 用量入库不留痕 | 内部接口路径不在审计中间件的覆盖范围 | 账本有出入时，审计日志里没有对应的一行 |

### 9.3 代码里那些不显然的事实

| 事实 | 表现 | 读代码时容易搞反的地方 |
| --- | --- | --- |
| 缓存列记的是「整条调用」 | `cached_tokens` 取 `is_cached` 为真时的全部 `total_tokens`，命中缓存的调用里被缓存的部分与没被缓存的部分不再区分 | 以为它记的是命中缓存的那部分 token 数 |
| 两条金额字段量纲不同 | `cost_records.unit_price` 记的是每千 token 的加权均价（单价是「每 1k token」，除以 `total_tokens` 后量纲没变），而 `quantity` 记的是 token 数，所以 `quantity × unit_price` 是 `amount` 的 1000 倍 | 以为这一列是每 token 价，直接乘数量就是金额 |
| 零价调用不留成本行 | 金额算出来是 0 时，成本记录根本不写，明细与用量照写 | 以为查不到成本就说明这条调用没发生 |
| 成本与用量之间没有外键 | `cost_records.usage_record_id` 恒为 `NULL`，对应关系只能靠 `stat_date` 加 `model_id` 去猜 | 以为两表逐行对得上 |
| 账务状态少一档 | `billing_status` 只出现 `unbilled` 与 `billed`，`settled` 有注释有前端样式，没有写入路径 | 以为账能走到结算态 |
| 页面副标题写了「已结算」 | 成本记录页的说明文字写着「未出账 / 已出账 / 已结算」 | 以为界面上能筛出结算态的行 |
| 用量行与聚合行同名 | `usage_records` 一次调用写一行，`request_count` 恒为 1 | 以为表里存的是聚合结果 |
| 成本类型只有一个值 | `cost_type` 的代码路径只写 `"token"` | 以为能区分 token 成本与附加费 |
| 报文字段恒为空 | `request_payload_masked` 与 `response_payload_masked` 从不写入 | 以为控制台能看到脱敏后的请求内容 |
| 超管的跨租户只覆盖两个端点 | 用量与成本列表放开租户过滤，调用明细与四个指标端点仍按当前租户过滤 | 以为超管在本域能看到全部租户的调用 |

这十处的成因分两类。字段先落地、写入路径后来加的那几处——`usage_record_id` 与两个报文字段就是永远不补的那一类；另几处是写入路径与读接口各写各的，账务状态少一档、页面副标题写了「已结算」都属于后者：写的那侧永远不产生这个值，读的那侧却已经把它列进了说明文字。

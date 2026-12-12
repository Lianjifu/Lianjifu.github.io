# 模块 05 · 观测与成本

> 观测与成本域管三张账本表：一次调用留下的一行调用明细、按天与小时落下的用量记录、按量与单价算出的成本记录；数据面把用量批量回传到内部接口，控制面在一次事务里完成去重、落账、算钱与扣额度，控制台则用四个只读指标接口把调用量、延迟、成功率与成本实时聚合出来。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 域的读写边界、要回答的三个问题、前端只读资源的形态 | 3 节 |
| 2 | 三张账本的数据模型 | 三张表各有哪些字段、索引与字段级的事实 | 4 节 |
| 3 | 写入侧：用量入库的四步 | 批次入口、去重判定、落两行明细、写成本与扣额度 | 4 节 |
| 4 | 计价规则与额度扣减 | 金额公式、零价处理、额度候选集与重置周期 | 4 节 |
| 5 | 读取侧：四个指标接口的聚合算法 | 统一作用域、调用量与日序列、延迟分位、成功率与成本 | 4 节 |
| 6 | 接口清单 | 七个端点的参数、过滤与排序规则 | 3 节 |
| 7 | 权限点 | 四个权限点的分工、角色展开与端点对应 | 3 节 |
| 8 | 控制台页面与图表 | 菜单结构、资源描述符、指标页的六张图与门控 | 3 节 |
| 9 | 代码里那些不显然的事实 | 缓存记账、两条金额字段、表与接口之间的空隙 | 3 节 |
| 10 | 不做的事与已知限制 | 刻意不管什么、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  C1["1 · 这个域管什么"] --> C2["2 · 三张账本的数据模型"]
  C2 --> C3["3 · 写入侧：用量入库的四步"]
  C3 --> C4["4 · 计价规则与额度扣减"]
  C4 --> C5["5 · 读取侧：四个指标接口"]
  C5 --> C6["6 · 接口清单"]
  C6 --> C7["7 · 权限点"]
  C7 --> C8["8 · 控制台页面与图表"]
  C8 --> C9["9 · 不显然的事实"]
  C9 --> C10["10 · 不做的事与已知限制"]
  W["写入侧：/internal/usage"] --> C3
  W --> C4
  R["读取侧：GET /observability/*"] --> C5
  R --> C6
```

## 1. 这个域管什么

### 1.1 域的位置与读写边界

观测与成本域的路由前缀是 `/observability`，它管三张表：`request_logs`、`usage_records`、`cost_records`。这个域的特殊之处在于**它的接口全部是只读的**——域里没有一个 POST、PUT 或 DELETE 端点。

数据往这个域里落，只有一条路：数据面把一次调用回传到 `POST /internal/usage`，控制面的用量入库服务再把它摊成三张表上的行。

| 方向 | 路径 | 谁发起 | 写什么 |
| --- | --- | --- | --- |
| 写入 | `POST /internal/usage` | 数据面 | 三张账本表的行，外加额度扣减与密钥的最后使用信息 |
| 读取 | `GET /api/v1/observability/*` | 控制台用户 | 三个列表接口与四个指标接口 |

写入侧走的是内部令牌鉴权，读取侧走成员 JWT 与权限点，两者互不通用。数据面拿不到读取接口的权限，控制台成员也拿不到写入接口的权限。

### 1.2 要回答的三个问题

这个域存在的意义，可以拆成三个互相独立的问题。

| 问题 | 靠哪张表回答 | 典型使用者 |
| --- | --- | --- |
| 这次调用是什么、成没成功、慢不慢 | `request_logs` | 排障的人 |
| 这段时间用了多少 token | `usage_records` | 容量与财务 |
| 这段时间花了多少钱 | `cost_records` | 财务 |

三个问题的粒度不同，回答它们的时间窗口也不同：排障看的是一次调用，用量看的是一天或一小时，钱看的是一天。这决定了后面三张表在写入时的分工——每次调用落一行明细，用量与成本在查询侧聚合，字段级细节放在第 2 章。

### 1.3 前端的只读资源

控制台把这三张表做成三个资源描述符，路径与后端端点一一对应：`requestLogsResource` 指向 `/observability/request-logs`，`usageRecordsResource` 与 `costRecordsResource` 分别指向 `/observability/usage-records` 与 `/observability/cost-records`。

三个描述符全部把 `creatable`、`editable`、`deletable` 置为 `false`。这与后端没有写端点是一件事的两面：表格里的行只能看，改不了也删不了。看板上的数字是查询结果，不是可维护的业务对象。

## 2. 三张账本的数据模型

### 2.1 `request_logs`：一次调用一行

调用明细是最细的一层，一行对应一次调用，不管这次调用成功还是失败。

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
| `prompt_tokens` / `completion_tokens` / `total_tokens` | Integer | 三个 token 数，默认 0 |
| `is_cached` | Boolean | 命中缓存标记，默认 `False` |
| `error_type` / `error_message` | String(64) / Text | 失败原因 |
| `request_payload_masked` / `response_payload_masked` | Text | 入库链路从不写入 |
| `client_ip` | String(64) | 调用来源地址 |

索引有两条：`ix_request_logs_org_created(organization_id, created_at)` 支撑按租户与时间取明细，`ix_request_logs_model_created(model_id, created_at)` 支撑按模型取明细。

表里没有缓存 token 数这一列，只有 `is_cached` 一个布尔位。想知道缓存到底省了多少 token，只能去 `usage_records` 里看 `cached_tokens`，而那一列的记账方式另有讲究，见第 9.1 节。

### 2.2 `usage_records`：按天与小时

用量记录是 token 口径的账。每条入库的调用都在这里留一行，行内带 `stat_date` 与 `stat_hour` 两个时间戳。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `api_key_id` / `member_id` / `provider_id` / `model_id` / `route_id` | 外键 | 归属维度，都可空 |
| `request_count` | Integer | 入库时恒为 1 |
| `prompt_tokens` / `completion_tokens` / `total_tokens` | Integer | token 三元组 |
| `cached_tokens` | Integer | 缓存 token 数，默认 0 |
| `billed_amount` | Float | 该条用量对应的金额，默认 `0.0` |
| `currency` | String(8) | 默认 `"CNY"`，入库时取自模型目录 |
| `stat_date` | Date | 非空，入库时取业务发生时间的日期 |
| `stat_hour` | Integer | 可空，入库时取业务发生时间的小时 |

这一张按租户与日期建了一条复合索引：`ix_usage_records_org_date(organization_id, stat_date)`，另有一条 `ix_usage_records_member_date(member_id, stat_date)` 支撑按成员取数。

表名叫「用量记录」，粒度看上去是聚合，但写入侧并不做聚合：每次调用写一行，`request_count` 记 1，聚合只发生在查询侧的 `group_by`。这一点是理解后面所有指标接口的前提。

### 2.3 `cost_records`：按量与单价

成本记录是钱口径的账，一行记「多少量、什么单价、多少钱」。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `usage_record_id` | 外键 | 全代码库没有任何写入路径，恒为 `NULL` |
| `cost_type` | String(32) | 默认 `"token"`，代码只写这一个值 |
| `model_id` | 外键 | 计价模型 |
| `quantity` | Float | 计量的量，入库时是 `total_tokens` |
| `unit` | String(32) | 默认 `"token"` |
| `unit_price` | Float | 单价，默认 `0.0` |
| `amount` | Float | 金额，默认 `0.0` |
| `currency` | String(8) | 默认 `"CNY"` |
| `stat_date` | Date | 非空 |
| `billing_status` | String(16) | 默认 `"unbilled"` |
| `invoice_id` | 外键 | 指向发票 |

这一张只建了一条复合索引 `ix_cost_records_org_date(organization_id, stat_date)`，没有按模型或按账务状态再分一路。

`usage_record_id` 恒为 `NULL` 是一处结构性的断链：成本记录与用量记录之间没有外键连起来。想知道某一行成本由哪一行用量算出来的，只能靠 `stat_date` 加 `model_id` 去猜。第 9.3 节会把这个空隙和其他几处一并列出。

`billing_status` 在代码里只出现两个值：入库时写 `"unbilled"`，组织与账户域出账时改成 `"billed"`。`"settled"` 在字段注释里出现过，但没有任何写入路径。

### 2.4 三张表之间的关系

| 关系 | 成立吗 | 依据 |
| --- | --- | --- |
| 明细 → 用量 | 成立 | 同一个 `request_id` 的一次调用同时落两行，时间戳相同 |
| 用量 → 成本 | 不成立 | `cost_records.usage_record_id` 恒为 `NULL` |
| 成本 → 发票 | 成立 | `invoice_id` 指向发票 |
| 三表金额相等 | 不必然 | 成本记录只在金额大于 0 时写入，用量记录每条都写 |

所以「三层同源」这个说法要打个折扣：明细与用量是逐条对齐的，用量与成本之间隔了一层没有外键的对应关系，成本与发票之间反而是干净的。

## 3. 写入侧：用量入库的四步

### 3.1 批次入口与事务边界

写入的入口是内部接口 `POST /internal/usage`，一次请求携带一批用量条目。整批的处理在一次事务里完成。

```text
POST /internal/usage  →  批量条目
  步骤一  查已存在的 request_id，判定重复
  步骤二  落 request_logs 一行与 usage_records 一行
  步骤三  按模型目录的单价算金额，落 cost_records 一行
  步骤四  扣减命中的额度，更新密钥的最后使用时间与来源 IP
  提交    整批一次 commit
```

事务边界落在批次末尾：逐条 flush，逐条不提交。批次里任何一条出问题，整批回滚，不会出现「一半入账、一半没入账」的状态。

这是控制面里少见的重路径——写入一次要动三张表、一次查重、若干额度行。批次越大，这段事务越长。

### 3.2 步骤一：按 `request_id` 去重

去重分两段做。

**先查一次。** 服务把批次里所有 `request_id` 收成数组，去 `request_logs` 里查已存在的，装成一个集合。批次为空时跳过这步。

**再逐条判定。** 条目的 `request_id` 命中集合就算重复，计数加一，跳过——不写任何表，也不扣额度。没命中就进入后面的步骤。

```mermaid
sequenceDiagram
  participant DP as 数据面
  participant API as POST /internal/usage
  participant SVC as 用量入库服务
  participant DB as 三张账本表
  DP->>API: 一批用量条目
  API->>SVC: 逐条处理
  SVC->>DB: 查已存在的 request_id 集合
  SVC->>DB: 写 request_logs 一行
  SVC->>DB: 写 usage_records 一行
  SVC->>DB: 金额大于 0 时写 cost_records 一行
  SVC->>DB: 扣减命中的额度行
  SVC->>DB: 更新密钥的最后使用时间与来源 IP
  SVC->>DB: 整批一次提交
```

去重有一个缺口：**那个已存在集合在循环过程中从不更新。** 于是同一批次里出现两条相同的 `request_id` 时，两条都会走进写入路径，第二次落 `request_logs` 时撞上 `request_id` 的唯一约束，整批事务回滚，接口以 500 结束。

跨批次重复不会出事——前一批已经落库的 `request_id` 在下一批查重时会被查到。问题只出在同一批内部，而且这一批的重复条目不会被计入重复计数，表面上是一次成功的写入，底下是一次全量回滚。

### 3.3 步骤二：落调用明细与用量记录

每条被接受的条目会写两行。

**调用明细行**写入前面列出的全部字段，其中 `created_at` 直接取业务发生时间。数据面没带 `occurred_at` 时，服务端用当前 UTC 时间补上。两个 payload 字段不在写入范围内。

**用量记录行**的字段来自这条调用：`request_count` 记 1，三个 token 数取自条目，`cached_tokens` 取 `is_cached` 为真时的 `total_tokens`，`billed_amount` 记步骤三算出的金额，`currency` 取自模型目录，`stat_date` 取业务发生时间的日期，`stat_hour` 取小时。

两次调用落两行，不做预聚合。这套设计把「聚合」这件事完全推给查询侧，代价是表的行数等于调用次数。

### 3.4 步骤四：扣额度与触碰密钥

额度扣减与密钥更新是这批写入的最后一环。

**额度候选集**由三个分支组成：组织级额度（`target_type` 为 `organization` 且 `target_id` 等于本条调用的组织）、成员级额度（`target_type` 为 `member` 且 `target_id` 等于本条调用的成员）、密钥级额度（`target_type` 为 `api_key` 且 `target_id` 等于本条调用的密钥）。后两个分支要求对应的 ID 非空才会参与。

**命中条件**除了上面的候选集，还要求额度本身 `organization_id` 等于本条调用的组织、`status` 为 `active`、未被软删。

**组织归属为空时直接返回**，这条调用不扣任何额度。

**密钥更新**写两个字段：`last_used_at` 取业务发生时间，`last_used_ip` 取本条调用的 `client_ip`，且只在 `client_ip` 非空时覆盖原值。这一步不校验密钥的状态与有效期。

扣减量的口径与重置判断放在第 4 章。

## 4. 计价规则与额度扣减

### 4.1 金额公式与取价来源

单价来自模型目录的 `models` 表。服务按 `model_id` 取一次 `session.get(ModelEntry, model_id)`，拿到三个值：`input_price_per_1k`、`output_price_per_1k` 与 `currency`。

金额按 token 分量分别乘单价再相加：

```text
amount = round((prompt_tokens / 1000) * input_price_per_1k
              + (completion_tokens / 1000) * output_price_per_1k, 6)
```

两个单价都是「每 1k token」的单位，除以 1000 就是每 token 价。金额保留 6 位小数。

取价不区分公共目录与租户目录，按 `model_id` 取到什么就是什么。

### 4.2 模型找不到时按零价静默计

`session.get` 查不到模型时，服务不会报错，而是把价格当成 `(0.0, 0.0, "CNY")` 继续往下走。

于是这条调用会照常落明细与用量记录，金额算出来是 0，**成本记录不写**——成本记录只在金额大于 0 时才落。额度那边如果按金额维度扣减，扣掉的也是 0。

这条路径的后果是：一条调用成功走了全链路，却没有任何成本记录。查成本表看不到它，查明细表能看到它。

### 4.3 额度候选集与命中条件

上一章列了候选集，这里补上命中之后的处理。

命中之后先做重置判断：读额度行的 `reset_at`，如果它不为空且已经早于当前时间，就把 `used_value` 归零，并把 `reset_at` 推到下一个重置点。

| `reset_cycle` | 下一次重置时间 |
| --- | --- |
| `daily` | 当前时间加 1 天 |
| `monthly` | 当前时间加 30 天 |
| 其他任何取值 | `None`，不再重置 |

注意 `monthly` 是加 30 天，不是按自然月对齐。二月与三月的边界上，重置点会逐月漂移。

重置判断读回来的 `reset_at` 在 SQLite 下是 naive 的 UTC 墙钟时间，比较前要用 `core/time.py` 的 `as_utc()` 补上时区，否则和 aware 的当前时间比较会抛 `TypeError`。

### 4.4 扣减量纲与「只计数不拦截」

扣减多少，取决于额度的 `quota_type`：

| `quota_type` | 扣减量 |
| --- | --- |
| `tokens` | 加上本条的 `total_tokens` |
| `requests` | 加 1 |
| `amount` | 加上本条算出的金额 |
| 其他取值 | 不扣减，静默跳过 |

两个要紧的地方。

**`used_value` 不与 `limit_value` 比较。** 扣减就是加法，加到多少算多少，超出上限也只是 `used_value` 大于 `limit_value`，控制面不会因此拒绝什么。

**`overage_policy` 从未被读取。** 这个字段在模型定义、校验 schema、种子数据和前端字典里都有，取值说法还不统一，但代码里没有任何分支去读它，也没有 block、allow 或 notify 的实现。控制面在这条链路上只做计数，闸门在数据面。

实测数字可以对照着看：单价取 0.01 与 0.02，输入 1000 token、输出 500 token 时，成本记录的金额是 0.02；同一批调用在 token 维度的额度上，`used_value` 变成 1500。

## 5. 读取侧：四个指标接口的聚合算法

### 5.1 统一作用域与公共参数

四个指标接口共享一套作用域：只看 `organization_id` 等于当前租户、且 `is_deleted` 为假的行。

公共参数只有一个 `days`，取值范围 1 到 90，默认 1。它换算成一个起始时间点 `since`，后面每个指标各自解释这个时间点。

四个接口的返回都是聚合结果，不是分页列表。

### 5.2 `calls`：调用量与 token 构成

`calls` 一次查四样东西：明细行数、`prompt_tokens` 之和、`completion_tokens` 之和、`total_tokens` 之和。

缓存 token 单独查一次：`usage_records` 里 `cached_tokens` 的和，过滤条件是 `stat_date >= since.date()`。这个过滤按天粒度，不是按时间戳——同一接口里，token 总量来自明细表按时间戳切，缓存 token 来自用量表按天切。

返回里还带一条日序列：`daily_series(days, "calls")`，`days` 取 `max((now - since).days + 1, 1)`。

`daily_series` 的做法是按 `date(request_logs.created_at)` 分组，`metric` 为 `calls` 时取每组的请求数，否则取每组的 token 数，输出 `[{"date": ..., "value": ...}]` 的形状。

**缺失的日期不补零。** 某一天没有调用，那一天就不出现在序列里，前端拿到的是一段不连续的日期。这条差异在有调用与无调用交替的时段最明显：折线会跳段，而不是落到 0。

### 5.3 `latency`：延迟分位与首字延迟

`latency` 取样本的方式是这一段里最容易被忽略的地方：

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

### 5.4 `success_rate` 与 `cost`

`success_rate` 查两列：明细行数，以及 `status_code < 400` 的行数。失败数是两者相减，成功率是 `round(succeeded / total, 4)`，总行数为 0 时返回 `0.0`。

`cost` 的聚合分散在三张表上：

| 返回项 | 取自哪张表 | 怎么算 |
| --- | --- | --- |
| `total_amount` | `cost_records` | `sum(amount)`，过滤 `stat_date >= since.date()` |
| `total_quantity` | `cost_records` | `sum(quantity)`，同样的过滤 |
| `by_model` | `cost_records` | 按 `model_id` 分组 |
| `by_member` | `usage_records` | 按 `member_id` 分组，求 `sum(billed_amount)` |
| `currency` | 硬编码 | 固定 `"CNY"` |

**总金额与按成员金额来自两张表。** 总金额是成本记录的金额之和，按成员金额是用量记录的 `billed_amount` 之和，两者由两次独立求和得到，不是同一批行的两种视图。成本记录只在金额大于 0 时写入，用量记录每条都写，所以按成员的拆分里会出现金额为 0 的成员，而总金额里没有与之对应的行。

`currency` 字段被硬编码成 `"CNY"`，即使用量记录里的 `currency` 取自模型目录，两者也不做校对。

## 6. 接口清单

### 6.1 七个端点

| 方法 | 路径 | 权限点 | 参数 | 返回 |
| --- | --- | --- | --- | --- |
| GET | `/api/v1/observability/request-logs` | `observability:logs:read` | `model_id`、`provider_id`、`member_id`、`status_code`、`since`、`until`，加通用分页参数 | 明细分页列表 |
| GET | `/api/v1/observability/usage-records` | `observability:usage:read` | 通用分页参数 | 用量分页列表 |
| GET | `/api/v1/observability/cost-records` | `observability:cost:read` | 通用分页参数 | 成本分页列表 |
| GET | `/api/v1/observability/metrics/calls` | `observability:metrics:read` | `days` | 调用量、token 构成、日序列 |
| GET | `/api/v1/observability/metrics/latency` | `observability:metrics:read` | `days` | 平均值与 P50 / P95 / P99、平均首字延迟 |
| GET | `/api/v1/observability/metrics/success-rate` | `observability:metrics:read` | `days` | 总数、成功数、失败数、成功率 |
| GET | `/api/v1/observability/metrics/cost` | `observability:cost:read` | `days` | 总金额、总量、按模型与按成员的拆分 |

四个指标接口的 `days` 取值范围是 1 到 90，默认 1。三个列表接口没有 `days`，走通用的分页参数。

### 6.2 通用分页参数与过滤规则

| 参数 | 默认 | 取值范围 | 说明 |
| --- | --- | --- | --- |
| `page` | 1 | — | 页码 |
| `page_size` | 20 | 1 到 200 | 每页条数 |
| `keyword` | 空 | — | 关键字 |
| `sort` | 见下 | `字段:asc` 或 `字段:desc` | 排序 |

`request-logs` 的关键字实现只覆盖两列：`request_id` 与 `upstream_model`，两列都是模糊匹配。排序固定为 `created_at` 降序，写死在端点里，不接受 `sort` 参数。

### 6.3 超管跨租户

平台超管的成员记录带 `is_super_admin` 标记。带这个标记的查询走 `cross_tenant=True`，不追加 `organization_id` 过滤条件，因此一次能看到所有租户的调用明细、用量与成本。

这是唯一一条不按租户隔离的读路径，只对超管可达。普通成员与普通角色无论带什么筛选参数，都读不到别的租户的数据。

## 7. 权限点

### 7.1 四个权限点的分工

观测与成本域一共四个权限点，权限码按「域:对象:动作」的三段式编码。

| 权限点 | 覆盖的端点 | 语义 |
| --- | --- | --- |
| `observability:logs:read` | 调用明细列表 | 看调用 |
| `observability:usage:read` | 用量记录列表 | 看用量 |
| `observability:cost:read` | 成本记录列表、成本指标 | 看钱 |
| `observability:metrics:read` | 调用量、延迟、成功率三个指标 | 看运行状况 |

四个码都是读权限，没有一个写权限——这个域本来就没有写端点。

### 7.2 角色展开

内置角色对本域的覆盖方式不同。

| 角色 | 对本域的权限 |
| --- | --- |
| `platform_admin` | 全部四个 |
| `org_admin` | 全部四个 |
| `operator` | 全部四个 |
| `auditor` | 全部四个的读权限 |
| `member` | 无 |

`operator` 的权限来自 `overview:`、`catalog:`、`routing:`、`traffic:`、`observability:` 五个前缀的展开，因此本域的四个码它都带。`auditor` 展开 `security:`、`audit:`、`observability:` 三个前缀，再剔除所有 `*:write` 以及 `audit:change:approve`、`audit:change:apply`，剩下的仍然包含本域四个码。

`member` 角色的权限只有 `overview:read`、`system:apikey:read` 与 `support:notification:read` 三条，看不到本域的任何数据。这与成本归因链的起点一致：普通成员在账本上没有位置，成本是从密钥与成员往上归因的。

### 7.3 权限点与端点的对应里有一处错位

`metrics/cost` 端点要的权限是 `observability:cost:read`，不是 `observability:metrics:read`。三个指标接口用同一个权限点，成本指标单独换了一个。

对应的前端行为是：指标页的成本卡片与两张成本图，只在持有 `observability:cost:read` 时渲染。一个只有 `observability:metrics:read` 的角色能看到调用量、延迟与成功率，但成本区块整块不出现。

这个错位是自洽的——成本与调用量是两种敏感度不同的信息，分开授权能只给运营看运行状况而不给看钱。但它与「四个指标接口同属一组」的直觉不一致，读接口清单时容易按组想。

## 8. 控制台页面与图表

### 8.1 菜单与四个页面

控制台侧边栏里本域有四个菜单项：

| 菜单 | 路径 | 页面 |
| --- | --- | --- |
| 调用明细 | `/observability/request-logs` | 三个只读资源之一 |
| 用量记录 | `/observability/usage-records` | 三个只读资源之一 |
| 成本记录 | `/observability/cost-records` | 三个只读资源之一 |
| 指标 | `/observability/metrics` | 指标看板 |

前三个页面共用 `CrudPage.vue`，由资源描述符驱动渲染；第四个是独立视图。

### 8.2 指标页的六张图

指标页并行拉取四个指标接口，然后按六个角度画图。

| 图 | 数据来源 | 形状 |
| --- | --- | --- |
| 调用趋势 | `metrics/calls` 的日序列 | 折线 |
| Token 构成 | `metrics/calls` 的输入、输出、缓存三段 | 饼图 |
| 延迟分布 | `metrics/latency` 的平均值、P50、P95、P99 与平均首字延迟 | 柱状图 |
| 成功率 | `metrics/success-rate` | 饼图 |
| 模型成本 TOP10 | `metrics/cost` 的 `by_model` | 饼图 |
| 成员成本 TOP10 | `metrics/cost` 的 `by_member` | 横向条形图 |

调用趋势图的横轴是日序列里实际有的日期，缺失的日期不占位，折线在无调用日会直接跳过。

### 8.3 成本区块的门控

指标页的成本卡片与两张成本图受 `hasPermission('observability:cost:read')` 控制，权限不足时整块不渲染，而不是渲染成空图。

这样处理的好处是权限边界在视觉上与数据边界一致：看不到成本的角色连成本区块的位置都找不到，不会以为这个平台没有成本数据。反过来，代价是同一个页面在不同角色下长得不一样，截图与文档对不上。

## 9. 代码里那些不显然的事实

### 9.1 缓存 token 的记账方式

`usage_records.cached_tokens` 的取值规则是：`is_cached` 为真时，把整条调用的 `total_tokens` 都记进缓存列；为假时记 0。

这一列记的不是「命中缓存的那部分 token」，而是「这条调用是不是命中了缓存」。命中缓存的调用里，被缓存的部分与没被缓存的部分不再区分。

`request_logs` 表里没有缓存 token 列，只有一个 `is_cached` 布尔位。缓存这一维度的信息因此只有两处：明细上的布尔位与用量表上的整条 token 数。

### 9.2 两条金额字段与两种量纲

`usage_records.billed_amount` 与 `cost_records.amount` 在入库时是同一个数：金额算出来之后，一份写进用量记录，一份在金额大于 0 时写进成本记录。

`cost_records.unit_price` 是另一回事。它的算法是

```text
unit_price = round((input_price_per_1k * prompt_tokens
                   + output_price_per_1k * completion_tokens) / total_tokens, 8)
```

这是**每个 token 的加权均价**，保留 8 位小数。而模型目录里声明的是「每 1k token 的单价」，量纲差 1000 倍。同一张表里 `quantity` 记的是 token 数，`unit_price` 记的是每 token 价，乘起来才是金额。

### 9.3 表与接口之间的几处空隙

| 空隙 | 表现 |
| --- | --- |
| 成本与用量之间无外键 | `cost_records.usage_record_id` 恒为 `NULL`，没有写入路径 |
| 明细里的报文恒为空 | `request_payload_masked` 与 `response_payload_masked` 从不写入 |
| 成本类型只有一个值 | `cost_type` 的代码路径只写 `"token"` |
| 账务状态少一个档 | `billing_status` 只出现 `unbilled` 与 `billed`，没有 `settled` |
| 用量行与聚合行同名 | `usage_records` 一次调用写一行，`request_count` 恒为 1 |

这五处共同的成因是字段先落地、写入路径后来加。字段在迁移里先存在，值可以后补，也可以永远不补——`usage_record_id` 与两个 payload 字段就是永远不补的那一类。

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 故意不管什么 | 交给谁 | 代价是什么 |
| --- | --- | --- |
| 出账与发票生成 | 组织与账户域，由 `services/org.py` 把 `unbilled` 的成本记录汇成发票草稿 | 本域只保证成本记录算得准，账期边界不在这里定 |
| 额度放行与否 | 数据面 | 额度超限只体现在 `used_value` 超过 `limit_value`，控制面不会拒绝 |
| 告警产生与通知 | 概览与告警域，由 `/internal/alert-evaluation` 触发求值 | 本域只提供指标，阈值与通知规则不在这里 |
| 用量重算与历史回填 | 不做 | 计价口径改了，旧数据不会按新口径重算 |
| 成本记录的人工修正 | 不做 | 金额算错了，控制面没有改写入口 |

### 10.2 已知限制

| 已知限制 | 表现 | 影响 |
| --- | --- | --- |
| 成本记录不可修正 | 域内七个端点全是 GET，没有更新或删除入口 | 计价错误只能由数据侧改数据，控制面没有回改路径 |
| 缓存命中与普通调用同价 | 金额公式只读输入与输出两个 token 数，`is_cached` 与 `cached_tokens` 不进入计算 | 命中缓存的调用仍按全额计入成本 |
| 时间过滤粒度不统一 | 明细与调用量按 `created_at` 时间戳切，成本按 `stat_date` 天切，缓存 token 也按天切 | 同一段窗口内，明细数与成本数对应的不是同一批调用 |
| 分位样本有上限 | 延迟样本取排序后的前 5000 条 | P95 与 P99 系统性低于真实分布，样本量越大偏得越多 |
| 同批次重复会整批失败 | 去重集合在批次内不更新 | 一次回传里出现重复 `request_id`，这一批用量全部丢失 |
| 缺失日期不补零 | 日序列只返回有数据的日期 | 折线与柱状图在无调用日跳段，需要读图的人自己补 |
| 无导出与订阅接口 | 三个列表接口只支持分页查询 | 对账要自己按页翻，或另写脚本 |
| 跨表汇总不做校验 | 成本指标的总金额与按成员金额分别来自两张表 | 两个数字是两次独立求和，对不上时没有第三处可以裁定 |

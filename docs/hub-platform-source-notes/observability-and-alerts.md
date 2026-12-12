# 域底稿 · 观测与成本 / 概览与告警 / 用量入库

> 上游项目：[`Lianjifu/QiZhiDaHubPlatform`](https://github.com/Lianjifu/QiZhiDaHubPlatform)，本机克隆在 `/Users/lian/QiZhiDaHubPlatform`。文中的 `app/…`、`frontend/…` 路径都相对该仓库根目录。
> 这份底稿是「企智搭 · 管理中枢产品设计手记」专题的取材依据：**表结构、端点与权限点码查 [architecture-facts.md](./architecture-facts.md)，文档与代码的出入查 [doc-code-divergences.md](./doc-code-divergences.md)**，本文件存该域的机制细节与「不显然的事实」。


来源仓库：`/Users/lian/QiZhiDaHubPlatform`

关键文件：`app/api/v1/observability.py`、`app/api/v1/overview.py`、`app/services/observability.py`、`app/services/overview.py`、`app/services/usage.py`、`app/services/alerts.py`、`app/models/observability.py`、`app/models/overview.py`、`app/core/stats.py`、`app/core/time.py`、`app/api/internal.py`

## 1. 观测与成本域 `/observability`

### 1.1 表与字段 — `app/models/observability.py`

**`request_logs`**（索引 `ix_request_logs_org_created(organization_id, created_at)`、`ix_request_logs_model_created(model_id, created_at)`）
- `request_id` String(64) **unique=True, not null** → 幂等去重键（数据库级唯一约束）
- `trace_id` String(64) index / `api_key_id` FK→api_keys / `member_id` FK→members / `provider_id` FK→providers / `model_id` FK→models / `route_id` FK→routes / `virtual_model_id` FK→virtual_models（均 nullable）
- `upstream_model` String(128) / `upstream_endpoint` String(512)
- `status_code` Integer not null / `latency_ms` Integer default 0 / `ttft_ms` Integer nullable
- `prompt_tokens` / `completion_tokens` / `total_tokens` Integer default 0
- `is_cached` Boolean default False / `error_type` String(64) / `error_message` Text
- `request_payload_masked` / `response_payload_masked` Text（**入库链路从不写入**）
- `client_ip` String(64)

**`usage_records`**（索引 `ix_usage_records_org_date(organization_id, stat_date)`、`ix_usage_records_member_date(member_id, stat_date)`）
- `api_key_id` / `member_id` / `provider_id` / `model_id` / `route_id` FKs（nullable）
- `request_count` Integer default 0 / `prompt_tokens` / `completion_tokens` / `total_tokens` / `cached_tokens` Integer default 0
- `billed_amount` Float default 0.0 / `currency` String(8) default `"CNY"`
- `stat_date` Date not null / `stat_hour` Integer nullable

**`cost_records`**（索引 `ix_cost_records_org_date(organization_id, stat_date)`）
- `usage_record_id` FK→usage_records（**全代码库无任何写入路径，恒为 NULL**）
- `cost_type` String(32) default `"token"`（代码只写这一个值）/ `model_id` FK→models
- `quantity` Float default 0.0 / `unit` String(32) default `"token"` / `unit_price` Float default 0.0 / `amount` Float default 0.0 / `currency` String(8) default `"CNY"`
- `stat_date` Date not null / `billing_status` String(16) default `"unbilled"` / `invoice_id` FK→invoices

`billing_status` 实际只出现 `"unbilled"`（入库）与 `"billed"`（`services/org.py` 出账），**代码从不写 `"settled"`**。

### 1.2 API

| 方法 | 路径 | 权限点 | 行为 |
|---|---|---|---|
| GET | `/api/v1/observability/request-logs` | `observability:logs:read` | 分页 + 过滤 |
| GET | `/api/v1/observability/usage-records` | `observability:usage:read` | 分页 |
| GET | `/api/v1/observability/cost-records` | `observability:cost:read` | 分页 |
| GET | `/api/v1/observability/metrics/calls` | `observability:metrics:read` | `days` ∈ [1,90]，默认 1 |
| GET | `/api/v1/observability/metrics/latency` | `observability:metrics:read` | 同上 |
| GET | `/api/v1/observability/metrics/success-rate` | `observability:metrics:read` | 同上 |
| GET | `/api/v1/observability/metrics/cost` | `observability:cost:read`（**注意是 cost 权限，不是 metrics**） | 同上 |

- 通用查询参数（`core/pagination.py`）：`page` 默认 1、`page_size` 默认 20（1..200）、`keyword`、`sort` 格式 `字段:asc|desc`。
- `request-logs` 额外参数：`model_id`、`provider_id`、`member_id`、`status_code`、`since`、`until`。
- `request-logs` 的 keyword 实现：`request_id.ilike %kw% | upstream_model.ilike %kw%`；排序固定 `created_at DESC`。
- 超管（`is_super_admin`）→ `cross_tenant=True`，不加 `organization_id` 过滤。
- **该域完全只读**：无 POST/PUT/DELETE 入口；前端三个 resource 均 `creatable/editable/deletable: false`。

### 1.3 指标聚合算法 — `app/services/observability.py`

统一作用域 = `organization_id == 当前租户` AND `is_deleted == False`。

- `calls(since)`：`count(id)`、`sum(prompt_tokens)`、`sum(completion_tokens)`、`sum(total_tokens)`；**另一次独立查询** `sum(usage_records.cached_tokens)`，过滤 `usage_records.stat_date >= since.date()`（**按天粒度，不是按时间戳**）；另带 `series = daily_series(days, "calls")`，`days = max((now - since).days + 1, 1)`。
- `latency(since)`：`select(latency_ms, ttft_ms).order_by(latency_ms).limit(LATENCY_SAMPLE_LIMIT)`，`LATENCY_SAMPLE_LIMIT = 5000`。返回 `avg_ms`、`p50_ms`、`p95_ms`、`p99_ms`、`avg_ttft_ms`（无 TTFT 样本为 None）。
  ⚠️ **偏差**：`order_by(latency_ms).limit(5000)` 取的是**延迟最小的 5000 条**，不是随机或最近 5000 条，P95/P99 系统性偏低。同一模式也在 `alerts.py:141 _latency_p95`。
- `success_rate(since)`：`count(id)` 与 `sum(cast(status_code < 400, Integer))`；`failed = total - succeeded`；`success_rate = round(succeeded/total, 4)`，total=0 返回 `0.0`。
- `cost(since)`：`sum(cost_records.amount)` + `sum(cost_records.quantity)`（过滤 `cost_records.stat_date >= since.date()`）；`by_model` = `group_by(cost_records.model_id)`；`by_member` = `group_by(usage_records.member_id)` 上的 **`sum(usage_records.billed_amount)`**（与 total_amount 取自不同表）；`currency` **硬编码 `"CNY"`**。
- `daily_series(days, metric)`：`func.date(request_logs.created_at)` 分组，输出 `[{"date": str, "value": float}]`；`metric == "calls"` → 请求数，否则 → token 数。**缺失日期不补零**。
- `active_member_count()`：`count(members.id)`，`status == "active"` AND `is_deleted == False`。

分位工具 `app/core/stats.py`（全文 9 行）：
```python
def percentile(sorted_values: list[int | float], ratio: float) -> float:
    if not sorted_values: return 0.0
    index = min(int(round((len(sorted_values) - 1) * ratio)), len(sorted_values) - 1)
    return float(sorted_values[index])
```
要求入参**已升序**；四舍五入取最近秩，无插值。

### 1.4 前端

`frontend/src/resources/observability.ts`：三个只读 resource —— `requestLogsResource`(`/observability/request-logs`)、`usageRecordsResource`、`costRecordsResource`。搜索占位文案「搜索请求 ID / 上游模型」。

`frontend/src/views/observability/MetricsView.vue`：并行拉 4 个指标接口；成本卡片与两个成本图**受 `hasPermission('observability:cost:read')` 控制**。图表：调用趋势折线、Token 构成饼图（输入/输出/缓存）、延迟柱状图（平均/P50/P95/P99 + 平均首字）、成功率饼图、模型成本饼图 TOP10、成员成本横向条形 TOP10。

菜单 4 项（`frontend/src/router/menu.ts`）：`/observability/request-logs`、`/usage-records`、`/cost-records`、`/metrics`。

## 2. 概览域 `/overview`

### 2.1 表 — `app/models/overview.py`

**`alerts`**（索引 `ix_alerts_org_status(organization_id, status)`、`ix_alerts_triggered_at(triggered_at)`）
- `rule_id` FK→alert_rules（nullable）
- `alert_type` String(32) not null / `severity` String(16) default `"warning"` / `title` String(255) / `description` String(1024)
- `status` String(16) default `"open"` / `fingerprint` String(128) index / `resource_type` String(64) / `resource_id` String(36)
- `metric_value` Float / `threshold` Float / `triggered_at` DateTime(tz) not null
- `acked_by` FK→members / `acked_at` / `silenced_until` / `resolved_at`

枚举（`app/common/enums.py`，只用于 schema 校验）：`AlertSeverity` = info/warning/critical；`AlertStatus` = open/acked/resolved/silenced。

告警规则表 `alert_rules` 属于**平台设置域（`/system`）**，不在概览域。概览域表数 = 1。

**`alert_rules`**（`app/models/system.py`）：`name`、`metric` String(32)、`comparator` String(8) default `"gt"`、`threshold` Float default 0.0、`duration_seconds` Integer default 60、`severity` String(16) default `"warning"`、`scope` JSON、`channel_ids` JSON、`notify_target` JSON、`enabled` Boolean default True、`silence_window_minutes` Integer default 30、`description` Text。

### 2.2 API

| 方法 | 路径 | 权限点 | 行为 |
|---|---|---|---|
| GET | `/api/v1/overview/dashboard` | `overview:read` | 运营总览（当日口径） |
| GET | `/api/v1/overview/trend?metric=&days=` | `overview:read` | `metric` 默认 `"calls"`；`days` 默认 7，范围 1..90 |
| GET | `/api/v1/overview/alerts` | `overview:read` | 分页（`search_fields = ("title","alert_type")`，默认排序 `created_at`） |
| POST | `/api/v1/overview/alerts/{id}/ack` | `overview:alert:ack` | body `AlertAckRequest{comment?: str}` → status `"acked"` |
| POST | `/api/v1/overview/alerts/{id}/silence` | `overview:alert:ack` | body `AlertSilenceRequest{minutes: int = 30, ge=1, le=1440}` → status `"silenced"` |

### 2.3 概览聚合 — `app/services/overview.py`

`dashboard()`：
- `since = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)` → **当日 0 点（UTC）起**，非本地日。
- 取 `calls()`、`latency()`、`success_rate()`、`cost()` 四个聚合结果。
- `active_alerts` = `count(alerts.id)`，`status IN ("open","acked")`。
- `active_virtual_models` = `count(virtual_models.id)`，`status == "published"`。
- `active_members` = `observability.active_member_count()`。
- `quota_usage_ratio` = `min(sum(used_value)/sum(limit_value), 1.0)`，round 4 位；**分母为 0 → 0.0**；对**该组织全部 quota**（不限 `status`/`is_deleted`）求和。
- 输出键：`total_requests`、`success_rate`、`avg_latency_ms`、`p95_latency_ms`、`total_tokens`、`total_cost`、`currency`、`active_alerts`、`active_virtual_models`、`active_members`、`quota_usage_ratio`。

`trend(metric, days)` → 委托 `observability.daily_series(days, metric)`；`metric != "calls"` 一律按 token 数出。

`ack(entity_id, member_id)`：起始状态允许 `"open"` 或 `"silenced"`，否则 `BusinessError("该告警不处于可确认状态")`；置 `status="acked"`、`acked_by`、`acked_at`。⚠️ **`AlertAckRequest.comment` 被完全忽略**。

`silence(entity_id, minutes)`：`status == "resolved"` → `BusinessError("已关闭的告警不能静默")`；**其他状态（含 `"acked"`）都允许静默**；置 `status="silenced"`、`silenced_until = now + minutes`。
⚠️ **静默不阻止告警再产生**（求值去重只排除 open/acked，silenced 不参与）。
⚠️ **`AlertRule.silence_window_minutes` 在求值逻辑中从未被使用**；静默时长只来自请求体 `minutes`（前端固定传 30）。

### 2.4 前端概览

`frontend/src/resources/overview.ts`：`alertsResource`（path `/overview/alerts`，`permission.read = 'overview:read'`，只读），行内操作「确认」「静默」均需 `overview:alert:ack`，分别 POST `{comment: null}` 与 `{minutes: 30}`。

`frontend/src/views/overview/DashboardView.vue`：一次并发拉 `/overview/dashboard`、`/overview/trend?metric=calls`、`/overview/trend?metric=tokens`、`/overview/alerts?page=1&page_size=200`。
- 「单次调用平均 Token」= 前端自算 `round(tokens / calls)`，按天。
- 「告警级别分布」只基于**当前拉取的 200 条**在前端聚合，页面明示「级别与状态筛选仅作用于当前页」。

`frontend/src/views/overview/AlertsView.vue`：级别/状态筛选**仅在当前页前端过滤**（代码注释明说「后端列表接口暂无状态过滤参数，仅作用于当前页」）；列表请求带 `sort: 'triggered_at:desc'`。

`ALERT_TYPE_LABELS` 中文映射：`error_rate→错误率`、`latency→响应延迟`、`p95_latency→P95 延迟`、`cost→成本`、`token_usage→Token 用量`、`quota→额度`。
⚠️ **与后端不一致**：后端只会产生 `error_rate`/`latency_p95`/`ttft`/`usage`/`cost`/`quota`。前端表里的 `latency`、`p95_latency`、`token_usage` 后端永不产生（会原样显示英文 key）；后端的 `latency_p95`、`ttft`、`usage` 前端无中文映射（显示原样）。

## 3. 用量入库算法 — `app/services/usage.py`

### 3.1 四步顺序（代码实际执行顺序）

**步骤 0（前置）— 批量去重查询**
```python
request_ids = [item.request_id for item in items]
rows = select(RequestLog.request_id).where(RequestLog.request_id.in_(request_ids))
existing = set(rows)
```
`request_ids` 为空时跳过。**只查 `request_logs` 一张表。**

**步骤 1 — 去重判定**：逐条 item，`request_id in existing` → `duplicated += 1`，`continue`（**不写任何表、不扣额度**）；否则进入步骤 2/3/4，`accepted += 1`。
⚠️ **`existing` 集合在循环中从不更新** —— 同一批次内出现两条相同 `request_id` 时两条都会进入写入路径 → 第二次 flush 触发 `request_logs.request_id` 唯一约束冲突 → 整批 500。批次内重复**不会**被计入 `duplicated`。

**步骤 2 — 落 `request_logs` + `usage_records`**
- `occurred_at = item.occurred_at or datetime.now(UTC)`（数据面未带时间就用服务端时间）。
- `RequestLog` 写全部字段，`created_at = occurred_at`；两个 payload 字段不写。
- `UsageRecord`：`request_count=1`、token 三个字段来自 item、`cached_tokens = item.total_tokens if item.is_cached else 0`（**整条调用量都算缓存，不是缓存命中部分**）、`billed_amount = amount`、`currency` 来自模型目录、`stat_date = occurred_at.date()`、`stat_hour = occurred_at.hour`。
- **每次调用写一行**（不预聚合，聚合只体现在查询侧 `group_by`）。

**步骤 3 — 成本计算与 `cost_records`**
- 价格取自 `models` 表：`session.get(ModelEntry, model_id)` → `(input_price_per_1k, output_price_per_1k, currency)`。**找不到模型 → `(0.0, 0.0, "CNY")`**（不报错，静默按零价计）。取价不区分公共/租户目录。
- 金额公式：`amount = round((prompt_tokens/1000)*input_price + (completion_tokens/1000)*output_price, 6)`
- **`CostRecord` 仅在 `amount > 0` 时写入**；`cost_type="token"`、`quantity=total_tokens`、`unit="token"`、`billing_status="unbilled"`、**`usage_record_id` 不写（恒 NULL）**。
- `unit_price` = `round((input_price*prompt_tokens + output_price*completion_tokens) / total_tokens, 8)`，即每 token 加权均价（与目录里「每 1k token 单价」量纲不同）。

**步骤 4 — 扣减额度 + 更新密钥**（`_apply_quota` / `_touch_api_key`）
- `item.organization_id` 为空 → 直接 return（**无组织归属的调用不扣任何额度**）。
- 候选集三个 OR 条件：`target_type == "organization"` 且 `target_id == item.organization_id`；`"member"` + `item.member_id`（非空才加）；`"api_key"` + `item.api_key_id`（非空才加）。
- 查询固定条件：`Quota.organization_id == item.organization_id` AND `Quota.status == "active"` AND `Quota.is_deleted.is_(False)` AND 上述 OR。
- 命中后：重置判断 `reset_at = as_utc(quota.reset_at)`，非空且 `<= now` → `used_value = 0.0`、`reset_at = _next_reset(reset_cycle, now)`。`as_utc`（`core/time.py`）给 SQLite 读回的 naive datetime 补 UTC 时区。
- `_next_reset`：`"daily"` → +1 天；`"monthly"` → +30 天；**其他任何值 → `None`**（不再重置）。
- 扣减量：`"tokens"` → `+= total_tokens`；`"requests"` → `+= 1`；`"amount"` → `+= amount`；**其他 `quota_type` 值不扣减**（静默跳过）。
- ⚠️ **不与 `limit_value` 比较**：`used_value` 可以无限超过上限。
- ⚠️ **`overage_policy` 完全未被读取**：代码库里只出现在模型定义、schema、种子数据、前端字典四处，**没有任何分支实现 block/allow/notify**。控制面只做**计数**，不做**闸门**；额度拦截由数据面负责。
- `_touch_api_key`：`last_used_at = occurred_at`（数据面回传的业务发生时间，不是服务端当前时间）；`last_used_ip = item.client_ip`（**仅当 client_ip 非空时覆盖**）。不校验 `status` / `expires_at`。

**事务边界**：整批在末尾 `await self.session.commit()` 一次提交；逐条 flush 但不逐条提交 —— 批次内任一条失败整批回滚。

## 4. 告警求值 — `app/services/alerts.py`

### 4.1 入口

`POST /internal/alert-evaluation` → `AlertEvaluationService.evaluate_all(organization_id)`。
查 `alert_rules` 中 `enabled == True` 且 `is_deleted == False`；`organization_id` 为空 → **跨全部租户**求值。逐条 `evaluate(rule)`，最后一次 commit。控制面**不自带调度器**。

### 4.2 窗口语义

```python
window = max(rule.duration_seconds or MIN_WINDOW_SECONDS, MIN_WINDOW_SECONDS)   # MIN_WINDOW_SECONDS = 60
now = datetime.now(UTC); since = now - timedelta(seconds=window)
```
`duration_seconds` 是**滚动窗口秒数**，被强制抬到**至少 60 秒**（配 0 或负值也按 60 秒算）。窗口是「最近 N 秒」的滚动区间，**不是对齐的固定桶**。

### 4.3 六类指标

| `metric` | 计算口径 | 无数据时 |
|---|---|---|
| `"error_rate"` | `count(status_code >= 400) / count(*)`，round 4 位 | total=0 → None |
| `"latency_p95"` | `select(latency_ms).order_by(latency_ms).limit(5000)` → `percentile(sorted, 0.95)`；`LATENCY_SAMPLE_LIMIT = 5000` | 无行 → None |
| `"ttft"` | `avg(ttft_ms)`（非 NULL），round 2 位 | NULL → None |
| `"usage"` | `sum(request_logs.total_tokens)`，coalesce 0 | 返回 `0.0` |
| `"cost"` | `sum(cost_records.amount)`，过滤 **`cost_records.stat_date >= since.date()`**，round 6 位 | 返回 `0.0` |
| `"quota"` | 该组织全部 active 未删 quota，算 `min(used/limit, 1.0)`，取 **max**，round 4 位；`limit<=0` 跳过 | 无有效 quota → None |

⚠️ 三处语义偏差：
1. **`cost` 按「天」过滤**（`stat_date >= since.date()`），`duration_seconds` 对它无效 —— 60 秒窗口实际统计的是**当天整天的成本**。
2. **`quota` 完全忽略 `since`/`window`** —— 永远看当前水位。
3. **`latency_p95` 取的是延迟最小的 5000 条**，P95 偏低。

其余指标按 `RequestLog.organization_id == organization_id` + `is_deleted == False` + `created_at >= since` 过滤。

### 4.4 比较器

```
gt: value > threshold   gte: value >= threshold   lt: value < threshold
lte: value <= threshold eq: abs(value - threshold) < 1e-9
_: False
```
其他值一律判 False（不告警）。`comparator` Schema 不校验取值，可存任意字符串，只是求值时永不命中。`metric` 同样无枚举校验；未识别的 metric → None → 不告警。

### 4.5 指纹与去重

```python
fingerprint = f"{rule.id}:{rule.metric}:{int(now.timestamp()) // window}"
```
格式 **规则ID:指标名:时间桶序号**，桶序号 = UNIX 秒整除 window 的对齐桶（桶宽 = window 秒）。
去重查询：`Alert.fingerprint == fingerprint` AND `Alert.status.in_(("open","acked"))`，命中则不新建不通知。
⚠️ **只有 open 与 acked 参与去重**；silenced 与 resolved 的同指纹告警不阻止新告警。
⚠️ 指纹不含 `organization_id`，但含 `rule.id`（UUID），跨租户不会误判。
⚠️ 是**查询去重，非唯一索引**，并发下存在竞态。

### 4.6 告警实例字段与通知

新建告警：`organization_id = rule.organization_id`、`rule_id = rule.id`、`alert_type = rule.metric`（直接复用规则指标名）、`severity = rule.severity`、`title = rule.name`、`description = rule.description`、`status = "open"`、`fingerprint`、`metric_value = value`、`threshold = rule.threshold`、`triggered_at = now`。
`resource_type` / `resource_id` **不写**（保持 NULL）。
⚠️ **`resolved_at` 在告警链路中从不被写入** —— 没有任何自动关闭逻辑；`"resolved"` 状态只出现在种子数据里。

通知 `_notify(alert)`：
1. `recipients = member_ids_with_permission("overview:alert:ack")`。
2. 若为空 → `active_member_ids(alert.organization_id)`（该组织全部活跃成员）。
3. `notify(category="alert", level=severity, source_type="alert", source_id=alert.id, payload={alert_type, metric_value, threshold, fingerprint})`。
4. 站内通知先建，随后 `dispatch(created)` 投外部渠道。

⚠️ **`member_ids_with_permission` 不按组织过滤** → 收件人可能跨租户。
⚠️ **`AlertRule.channel_ids` 与 `notify_target` 从未被求值逻辑使用**；外部渠道投递由 `NotificationService.dispatch` 按自身规则决定。

## 5. 权限点码（`app/core/permissions.py`，共 68 条）

```
overview:read
overview:alert:ack
observability:logs:read
observability:usage:read
observability:cost:read
observability:metrics:read
system:alert:read
system:alert:write
```

角色展开：`platform_admin` = 全部 68 条；`org_admin` = 除 `org:organization:write` 外的全部；`operator` = `overview:`+`catalog:`+`routing:`+`traffic:`+`observability:` 前缀展开；`auditor` = `security:`+`audit:`+`observability:` 展开，再剔除所有 `*:write` 以及 `audit:change:approve`/`audit:change:apply`；`member` = `["overview:read","system:apikey:read","support:notification:read"]`。

`require_permission` 失败抛 `PermissionDeniedError(f"缺少权限：{permission}")`；超管绕过。

## 6. 文档与代码的差异 / 不要当事实引用

这一节的清单已合并到 [doc-code-divergences.md](./doc-code-divergences.md)，那里逐条写明「文档怎么说 / 代码实际怎么做 / 正文按哪个写」，并含「明确不要写进正文的六条」。**写这一域之前先查那份清单。**

## 7. 可直接引用的实测数字（来自代码/测试）

- `tests/test_workflows.py:26`：单价 0.01 / 0.02，prompt=1000、completion=500 → `cost_records.amount == 0.02`；`quota.used_value == 1500`（tokens 维度）。
- `tests/test_workflows.py:85`：1 条 status_code=500 + 规则 error_rate/gt/0.5/duration_seconds=300/severity=critical → `created == 1`，`alert_type == "error_rate"`，`severity == "critical"`；**同桶再次求值 `created == 0`**。
- `tests/test_negative_regression.py`：负 `total_tokens` / 负 `latency_ms` 被 `UsageItem` 的 `ge=0` 拒绝。
- `tests/test_crud_errors.py:485`：非 open/silenced 状态 ack 报错。
- 常量：`LATENCY_SAMPLE_LIMIT = 5000`（`services/observability.py` 与 `services/alerts.py`）、`MIN_WINDOW_SECONDS = 60`（`services/alerts.py`）。
- `app/core/time.py`：SQLite DATETIME 不带时区，库里存 UTC 墙钟时间，比较前用 `as_utc()` 补 UTC。

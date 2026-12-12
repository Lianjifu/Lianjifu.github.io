# 架构事实底稿 · 企智搭 · 管理中枢（DaHub）

> 上游项目：[`Lianjifu/QiZhiDaHubPlatform`](https://github.com/Lianjifu/QiZhiDaHubPlatform)（本机克隆在 `/Users/lian/QiZhiDaHubPlatform`）。
> 本文件是**查表结构、查端点、查权限点的入口**：十个业务域、38 张表、字段与枚举字面量、对外端点、68 个权限点码。
> 每个域的机制细节与「不显然的事实」在同目录的域底稿里；**文档与代码有出入的地方见 [doc-code-divergences.md](./doc-code-divergences.md)，以那份清单为准。**

## 一、全局约定

| 事项 | 事实 |
| --- | --- |
| API 前缀 | `app/core/config.py` → `api_prefix = "/api/v1"`，`main.py` 挂 `include_router(api_router, prefix=settings.api_prefix)` |
| 路由生成器 | `app/api/v1/crud.py` 的 `build_crud_router(CrudSpec)`。每个资源统一产出 `GET ""` 列表（分页）、`GET /{item_id}` 详情、`POST ""` 创建（201）、`PUT /{item_id}` 更新、`DELETE /{item_id}` 删除。域特有操作（verify / publish / status / usage / apply / rotate）单独手写 |
| 权限挂载 | 读接口挂 `spec.read_permission`，写接口挂 `spec.write_permission`；`is_super_admin` 绕过 |
| 响应包络 | `ApiResponse[...]`；列表体 `PageData[ReadSchema]`，字段 `items / total / page / page_size` |
| 分页与搜索 | `PageParams`（`page` 默认 1、`page_size` 默认 20（1..200）、`keyword`、`sort` 格式 `字段:asc|desc`）；`repositories/base.py` `_apply_keyword` 对 `search_fields` 做 `ilike %kw%` 多字段 OR；排序字段必须真实存在，否则 `ValidationError("不支持的排序字段：…")` |
| 租户隔离 | `repositories/base.py` `scope()`：非超管时强制 `organization_id == org_id`；`PublicScopedRepository` 额外 `or_(organization_id == org, organization_id IS NULL)`（平台公共行对所有租户可见） |
| 软删 | `db/base.py` `Base.is_deleted`；`BaseRepository.delete` 只置 `is_deleted=True`，不物理删；列表与查询自动过滤 |
| 事务 | `services/base.py` `transaction(session)` 上下文管理器：正常 commit，异常 rollback |
| 变更管控关卡 | `api/v1/crud.py` `assert_not_under_change_control()`；`spec.change_type` 命中 `settings.change_approval_resources`（默认 `["route","quota","credential","apikey"]`）时 PUT 被拒；DELETE 当 `govern_delete=False` 时放行 |
| 审计留痕 | `AuditTrailMiddleware` 对所有 POST/PUT/PATCH/DELETE 成功后写 `audit_logs` |
| 通用混入 | `UUIDMixin`（36 位 UUID4 字符串）、`TimestampMixin`（timezone-aware）、`TenantMixin`（`organization_id`）；软删标记直接声明在声明式基类上 |
| 时间与时区 | SQLite 的 `DATETIME` 不保存时区信息，写入按 UTC 墙钟时间落库，读回是 naive 值；比较前用 `core/time.py` 的 `as_utc()` 补 UTC 时区 |

## 二、十个业务域总表

| # | 域 | 路由前缀 | 变更原因 / 操作者 | 表数 | 端点数 | 权限点数 | 域底稿 |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 1 | 概览 | `/overview` | 跨域只读聚合 | 1 | 5 | 2 | [observability-and-alerts.md](./observability-and-alerts.md) |
| 2 | 模型资源 | `/catalog` | 接入新厂商 / 新模型上线 → 平台管理员 | 4 | 7 | 10 | [catalog-routing-traffic.md](./catalog-routing-traffic.md) |
| 3 | 路由策略 | `/routing` | 流量调度策略调整 → 平台管理员 | 3 | 6 | 6 | [catalog-routing-traffic.md](./catalog-routing-traffic.md) |
| 4 | 流量管控 | `/traffic` | 容量与成本控制 → 容量 / 财务负责人 | 4 | 6 | 7 | [catalog-routing-traffic.md](./catalog-routing-traffic.md) |
| 5 | 观测与成本 | `/observability` | 观测口径 / 计费口径调整 | 3 | 7 | 4 | [observability-and-alerts.md](./observability-and-alerts.md) |
| 6 | 安全合规 | `/security` | 安全策略与合规要求变化 → 安全负责人 | 4 | 9 | 8 | [security-and-audit.md](./security-and-audit.md) |
| 7 | 变更与审计 | `/audit` | 操作管控与追溯要求 → 安全 / 内控 | 2 | 9 | 5 | [security-and-audit.md](./security-and-audit.md) |
| 8 | 组织与账户 | `/org` | 组织结构与商务条款 | 10 | 19 | 12 | [org-system-support.md](./org-system-support.md) |
| 9 | 平台设置 | `/system` | 平台级外观与通知配置 → 平台管理员 | 4 | 10 | 9 | [org-system-support.md](./org-system-support.md) |
| 10 | 运营支持 | `/support` | 对外沟通与服务处理 → 客服 | 3 | 9 | 5 | [org-system-support.md](./org-system-support.md) |
| | **合计** | | | **38** | | **68** | |

## 三、38 张表清单

### 概览（1）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `alerts` | 告警实例 | `alert_type`、`severity`(info/warning/critical)、`status`(open/acked/resolved/silenced)、`fingerprint`、`metric_value`、`threshold`、`triggered_at`、`acked_by`、`silenced_until`、`resolved_at` |

### 模型资源（4）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `providers` | 模型厂商 | `code`（**数据库级唯一**）、`provider_type`（自由字符串）、`protocol`（默认 `openai-compatible`）、`base_url`、`is_public`、`status`（默认 `active`） |
| `provider_credentials` | 厂商凭证 | `credential_type`（默认 `api_key`）、`secret_cipher`（密文）、`key_prefix`（脱敏，保留末 4 位）、`weight`（默认 100）、`priority`、`status`（默认 `active`）、`expires_at`、`last_verified_at` |
| `models` | 模型目录 | `model_code`、`display_name`、`capabilities`（JSON dict）、`tags`（JSON list）、`context_length`、`max_output_tokens`、`input_price_per_1k`、`output_price_per_1k`、`currency`（默认 `CNY`） |
| `virtual_models` | 对外服务契约 | `code`（租户内唯一）、`status`（draft/published/disabled）、`guardrail_rule_id`、`default_route_id`、`fallback_policy_id`、`ratelimit_rule_id`、`quota_id`、`published_at` |

### 路由策略（3）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `routes` | 路由规则 | `code`（租户内唯一）、`priority`、`match_conditions`（JSON dict）、`target_type`（默认 `model`）、`target_ids`（JSON list）、`strategy`（weighted/round_robin/failover/least_cost/lowest_latency）、`weights`（JSON dict）、`status`（默认 `enabled`） |
| `fallback_policies` | 重试降级与熔断策略 | `code`、`max_retries`（默认 1）、`retry_status_codes`（JSON list）、`timeout_ms`（默认 30000）、`backoff_strategy`（默认 `fixed`）、`backoff_ms`（默认 500）、`breaker_threshold`（默认 5）、`breaker_cooldown_ms`（默认 30000）、`breaker_state`（默认 `closed`）、`order_index`、`status`（默认 `active`） |
| `gray_releases` | 灰度发布 | `route_id`、`target_model_id`、`traffic_percent`（默认 0）、`dimension`（JSON dict）、`start_at`、`end_at`、`status`（planned/running/paused/finished/rolled_back） |

### 流量管控（4）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `rate_limit_rules` | 限流规则 | `scope`（**自由字符串**，前端给的是 organization/tenant/department/member/api_key/route/model/virtual_model）、`limit_value`、`window_seconds`（默认 60）、`dimension`（JSON dict）、`route_id`、`priority`、`status`（默认 `active`） |
| `quotas` | 算力额度 | `target_type`（**自由字符串**，扣减只认 organization/member/api_key）、`target_id`（无 FK）、`quota_type`（**扣减只认** tokens/requests/amount）、`limit_value`、`used_value`、`reset_cycle`（**重置只实现** daily/monthly）、`reset_at`、`overage_policy`（默认 `notify`，**代码从不读取**）、`status`（默认 `active`） |
| `cache_policies` | 缓存策略 | `mode`（默认 `exact`）、`enabled`（默认 True）、`ttl_seconds`（默认 300）、`similarity_threshold`、`scope`（JSON）、`bypass_conditions`（JSON）、`status`（默认 `active`） |
| `gateway_instances` | 数据面实例注册表 | `instance_id`（**数据库级唯一**）、`version`、`endpoint`、`status`（默认 `healthy`）、`config_version`（默认 0）、`last_heartbeat_at`、`instance_meta`（JSON，**列名是 `instance_meta` 不是 `metadata`**） |

### 观测与成本（3）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `request_logs` | 调用明细 | `request_id`（**数据库级唯一，幂等去重键**）、`trace_id`、`api_key_id`、`member_id`、`provider_id`、`model_id`、`route_id`、`virtual_model_id`、`upstream_model`、`status_code`、`latency_ms`、`ttft_ms`、`prompt_tokens`、`completion_tokens`、`total_tokens`、`is_cached`、`error_type`、`request_payload_masked`（**入库从不写**）、`client_ip` |
| `usage_records` | 用量记录 | `request_count`、`prompt_tokens`、`completion_tokens`、`total_tokens`、`cached_tokens`、`billed_amount`、`currency`、`stat_date`、`stat_hour` |
| `cost_records` | 成本记录 | `usage_record_id`（**无写入路径，恒为 NULL**）、`cost_type`（**只写** `token`）、`quantity`、`unit`（默认 `token`）、`unit_price`、`amount`、`stat_date`、`billing_status`（`unbilled` → `billed`，**`settled` 无写入路径**）、`invoice_id` |

### 安全合规（4）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `guardrail_rules` | 护栏规则 | `code`、`rule_type`（**自由字符串**）、`scope`（默认 `both`，另含 input/output）、`pattern`（JSON dict）、`action`（默认 `warn`，取值 pass/warn/block/mask/replace）、`severity`（默认 `warning`）、`priority`（默认 0，**无判定逻辑**）、`status`（默认 `active`） |
| `content_reviews` | 内容审核记录 | `source_type`（默认 `prompt`）、`source_id`、`request_id`、`stage`（默认 `pre`，另有 `post`）、`risk_category`、`risk_level`（默认 `low`，**高风险集合是 high 与 critical**）、`matched_rules`（JSON list）、`action`（默认 `pass`）、`review_status`（auto/pending/approved/rejected）、`reviewer_id`、`reviewed_at` |
| `data_policies` | 数据合规策略 | `policy_type`（前端给 masking/retention/backup/encryption/anonymization）、`scope`（JSON）、`mask_fields`（JSON list）、`retention_days`、`backup_enabled`（默认 False）、`backup_cron`、`encryption_algorithm`、`encryption_key_id`、`status`（默认 `active`）—— **纯登记元数据，不执行** |
| `risk_reports` | 风险评估报告 | `report_name`、`report_type`（自由字符串）、`period_start`、`period_end`、`risk_level`（默认 `low`）、`summary`、`findings`（JSON list）、`metrics`（JSON dict）、`generated_by`（默认 `system`）、`status`（默认 `draft`）、`published_at`、`file_url` —— **没有生成动作** |

### 变更与审计（2）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `audit_logs` | 审计日志 | `actor_type`（**只产生** member 与 anonymous）、`action`、`resource_type`、`resource_id`、`method`、`path`、`ip`、`user_agent`、`request_id`、`before`（**恒为 NULL**）、`after`（**恒为 NULL**）、`result`（**只写** `success`）、`error_message`（**恒为 NULL**） |
| `change_requests` | 变更申请与审批 | `change_type`（route/quota/apikey/credential/plan/other）、`title`、`reason`、`resource_type`、`resource_id`、`before_snapshot`、`after_snapshot`、`status`（draft/pending/approved/rejected/applied/reverted，**`draft` 无写入路径**）、`applicant_id`、`approver_id`、`applied_at`、`reverted_at` |

### 组织与账户（10）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `organizations` | 组织（租户根表） | `name`、`code`（**数据库级唯一**）、`description`、`status`（默认 `active`）、`owner_member_id`、`contact_name`、`contact_email`、`settings`（JSON） |
| `departments` | 部门 | `parent_id`、`name`、`code`、`path`（物化路径，形如 `/1/7/`）、`level`（默认 1）、`leader_member_id`、`sort_order`、`status`（默认 `active`） |
| `members` | 成员 | `username`（**数据库级唯一**）、`email`、`password_hash`、`display_name`、`department_id`、`job_title`、`status`（默认 `active`）、`is_super_admin`、`last_login_at`、`login_fail_count`、`token_version` |
| `roles` | 角色 | `code`、`name`、`scope`（默认 `org`）、`is_system` |
| `permissions` | 权限点码表 | `code`（**数据库级唯一**）、`name`、`module`、`description` |
| `role_permissions` | 角色权限关联 | `role_id`、`permission_id`（唯一约束 `(role_id, permission_id)`） |
| `member_roles` | 成员角色关联 | `member_id`、`role_id`（唯一约束 `(member_id, role_id)`） |
| `plans` | 套餐 | `code`（**数据库级唯一**）、`price_monthly`、`price_yearly`、`currency`（默认 `CNY`）、`included_tokens`、`included_requests`、`features`（JSON）、`is_default`、`sort_order`、`status`（默认 `active`） |
| `subscriptions` | 订阅 | `plan_id`、`status`（默认 `pending`）、`billing_cycle`（默认 `monthly`）、`start_at`、`end_at`、`auto_renew`（默认 True）、`renew_remind_days`（默认 7） |
| `invoices` | 发票 | `subscription_id`、`invoice_no`（**数据库级唯一**）、`amount`、`tax_amount`、`total_amount`、`currency`（默认 `CNY`）、`status`（默认 `draft`）、`period_start`、`period_end`、`issued_at`、`paid_at`、`pdf_url` |

### 平台设置（4）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `brand_settings` | 品牌与界面定制（组织级单例） | `logo_url`、`favicon_url`、`primary_color`、`login_bg_url`、`custom_css`、`custom_js`、`footer_text`、`theme`（默认 `auto`）、`extra`（JSON） |
| `notify_channels` | 通知与告警渠道 | `name`、`channel_type`（email/sms/webhook/dingtalk/feishu/wecom）、`config`（JSON）、`secret`（**明文存库**）、`status`（默认 `active`）、`is_default`、`last_test_at` |
| `alert_rules` | 异常告警规则 | `name`、`metric`（error_rate/latency_p95/ttft/usage/cost/quota）、`comparator`（默认 `gt`）、`threshold`、`duration_seconds`（默认 60）、`severity`（默认 `warning`）、`scope`（JSON）、`channel_ids`（JSON，**无读者**）、`notify_target`（JSON，**无读者**）、`enabled`（默认 True）、`silence_window_minutes`（默认 30，**无读者**） |
| `api_keys` | 开放平台密钥 | `name`、`key_prefix`（**明文前 11 位**，含 `dh_`）、`key_hash`（**SHA-256 哈希**）、`scopes`（JSON）、`quota_id`、`rate_limit_rule_id`、`status`（默认 `active`）、`expires_at`、`last_used_at`、`last_used_ip`、`created_by` |

### 运营支持（3）

| 表 | 装什么 | 关键字段与枚举字面量 |
| --- | --- | --- |
| `announcements` | 公告与消息推送 | `title`、`content`、`publish_type`（默认 `notice`）、`target_scope`（JSON）、`publish_at`、`expire_at`、`status`（默认 `draft`）、`author_id`、`view_count` |
| `tickets` | 工单 | `ticket_no`（**数据库级唯一**，自动生成 `TK` + 年月日 + 6 位十六进制）、`title`、`category`、`priority`（默认 `medium`）、`status`（默认 `open`）、`requester_id`、`assignee_id`、`channel`（默认 `web`）、`resolution`、`resolved_at` |
| `notifications` | 站内通知（跨域事件收件箱） | `member_id`（**为空表示全组织广播**）、`category`（alert/announcement/subscription/security/billing）、`level`（默认 `info`）、`title`、`content`、`source_type`、`source_id`、`payload`（JSON）、`is_read`、`read_at`、`delivery_status`（默认 `pending`）、`delivered_channels`（JSON）、`delivery_error` |

## 四、对外端点清单

### 概览 `/api/v1/overview`

| 方法 | 路径 | 权限点 | 说明 |
| --- | --- | --- | --- |
| GET | `/overview/dashboard` | `overview:read` | 运营总览，**当日口径是 UTC 当日 0 点起** |
| GET | `/overview/trend?metric=&days=` | `overview:read` | `metric` 默认 `calls`；`days` 默认 7，范围 1..90 |
| GET | `/overview/alerts` | `overview:read` | 分页，搜索字段 `title` / `alert_type` |
| POST | `/overview/alerts/{id}/ack` | `overview:alert:ack` | body `AlertAckRequest{comment?: str}` → `acked`；**comment 被丢弃** |
| POST | `/overview/alerts/{id}/silence` | `overview:alert:ack` | body `AlertSilenceRequest{minutes: int = 30, ge=1, le=1440}` → `silenced` |

### 模型资源 `/api/v1/catalog`

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| CRUD | `/catalog/providers` | `catalog:provider:read` / `catalog:provider:write` |
| CRUD | `/catalog/provider-credentials` | `catalog:credential:read` / `catalog:credential:write` |
| POST | `/catalog/provider-credentials/{id}/verify` | `catalog:credential:verify` |
| CRUD | `/catalog/models` | `catalog:model:read` / `catalog:model:write` |
| CRUD | `/catalog/virtual-models` | `catalog:virtual:read` / `catalog:virtual:write` |
| POST | `/catalog/virtual-models/{id}/publish` | `catalog:virtual:publish` |

### 路由策略 `/api/v1/routing`

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| CRUD | `/routing/routes` | `routing:route:read` / `routing:route:write`（**PUT 与 DELETE 都受变更管控**） |
| CRUD | `/routing/fallback-policies` | `routing:fallback:read` / `routing:fallback:write` |
| CRUD | `/routing/gray-releases` | `routing:gray:read` / `routing:gray:write` |
| POST | `/routing/gray-releases/{id}/status` | `routing:gray:write`（**无状态机校验**） |

### 流量管控 `/api/v1/traffic`

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| CRUD | `/traffic/rate-limit-rules` | `traffic:ratelimit:read` / `traffic:ratelimit:write` |
| CRUD | `/traffic/quotas` | `traffic:quota:read` / `traffic:quota:write`（**PUT 与 DELETE 都受变更管控**） |
| GET | `/traffic/quotas/{id}/usage` | `traffic:quota:read` |
| CRUD | `/traffic/cache-policies` | `traffic:cache:read` / `traffic:cache:write` |
| CRUD | `/traffic/gateway-instances` | 读与写**都是** `traffic:instance:read` |

### 观测与成本 `/api/v1/observability`（全域只读）

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| GET | `/observability/request-logs` | `observability:logs:read` |
| GET | `/observability/usage-records` | `observability:usage:read` |
| GET | `/observability/cost-records` | `observability:cost:read` |
| GET | `/observability/metrics/calls` | `observability:metrics:read` |
| GET | `/observability/metrics/latency` | `observability:metrics:read` |
| GET | `/observability/metrics/success-rate` | `observability:metrics:read` |
| GET | `/observability/metrics/cost` | `observability:cost:read`（**是 cost 权限，不是 metrics**） |

### 安全合规 `/api/v1/security`

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| CRUD | `/security/guardrail-rules` | `security:guardrail:read` / `security:guardrail:write` |
| GET | `/security/content-reviews` | `security:review:read` |
| GET | `/security/content-reviews/{id}` | `security:review:read` |
| DELETE | `/security/content-reviews/{id}` | `security:review:write` |
| POST | `/security/content-reviews/{id}/review` | `security:review:write` |
| CRUD | `/security/data-policies` | `security:data:read` / `security:data:write` |
| CRUD | `/security/risk-reports` | `security:risk:read` / `security:risk:write` |
| POST | `/security/risk-reports/{id}/publish` | `security:risk:write` |

`content-reviews` **没有创建与更新接口**（`CrudSpec` 只传了读 schema）。

### 变更与审计 `/api/v1/audit`

| 方法 | 路径 | 权限点 | 说明 |
| --- | --- | --- | --- |
| GET | `/audit/logs` | `audit:log:read` | 分页，搜索字段 `action` / `resource_type` / `resource_id` |
| GET | `/audit/change-requests` | `audit:change:read` | 分页，搜索字段 `title` / `change_type` |
| GET | `/audit/change-requests/{id}` | `audit:change:read` | 详情 |
| POST | `/audit/change-requests` | `audit:change:write` | 发起，201；强制 `status="pending"` |
| PUT | `/audit/change-requests/{id}` | `audit:change:write` | 仅可改 `title` / `reason` / 两个快照 |
| POST | `/audit/change-requests/{id}/approve` | `audit:change:approve` | 仅 pending → `approved` |
| POST | `/audit/change-requests/{id}/reject` | `audit:change:approve` | 仅 pending → `rejected` |
| POST | `/audit/change-requests/{id}/apply` | `audit:change:apply` | 仅 approved → 写 `after_snapshot` → `applied` |
| POST | `/audit/change-requests/{id}/revert` | `audit:change:apply` | 仅 applied → 写 `before_snapshot` → `reverted` |

### 组织与账户 `/api/v1/org`

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| CRUD | `/org/organizations` | `org:organization:read` / `org:organization:write` |
| CRUD | `/org/departments` | `org:department:read` / `org:department:write` |
| CRUD | `/org/members` | `org:member:read` / `org:member:write` |
| POST | `/org/members/invite` | `org:member:invite` |
| POST | `/org/members/batch-import` | `org:member:import` |
| POST | `/org/members/{id}/disable` | `org:member:write` |
| POST | `/org/members/{id}/enable` | `org:member:write` |
| POST | `/org/members/{id}/reset-password` | `org:member:write` |
| CRUD | `/org/roles` | `org:role:read` / `org:role:write` |
| GET / PUT | `/org/roles/{id}/permissions` | `org:role:read` / `org:role:write` |
| GET | `/org/permissions`（权限点码表） | `org:role:read` |
| CRUD | `/org/plans` | `org:billing:read` / `org:billing:write` |
| CRUD | `/org/subscriptions` | `org:billing:read` / `org:billing:write` |
| POST | `/org/subscriptions/{id}/renew` | `org:billing:write` |
| CRUD | `/org/invoices` | `org:billing:read` / `org:billing:write` |
| POST | `/org/invoices/{id}/issue` | `org:billing:write` |
| POST | `/org/invoices/{id}/void` | `org:billing:write` |
| POST | `/org/invoices/generate-from-usage` | `org:billing:write` |

### 平台设置 `/api/v1/system`

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| GET / PUT | `/system/brand-settings` | `system:brand:read` / `system:brand:write` |
| CRUD | `/system/notify-channels` | `system:channel:read` / `system:channel:write` |
| POST | `/system/notify-channels/{id}/test` | `system:channel:write` |
| CRUD | `/system/alert-rules` | `system:alert:read` / `system:alert:write` |
| GET | `/system/api-keys` | `system:apikey:read` |
| GET | `/system/api-keys/{id}` | `system:apikey:read` |
| POST | `/system/api-keys` | `system:apikey:write`（**明文仅返回一次**） |
| PUT | `/system/api-keys/{id}` | `system:apikey:write`（**受变更管控**） |
| POST | `/system/api-keys/{id}/rotate` | `system:apikey:rotate` |
| DELETE | `/system/api-keys/{id}`（吊销） | `system:apikey:write`（**不受变更管控**） |

### 运营支持 `/api/v1/support`

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| CRUD | `/support/announcements` | `support:announcement:read` / `support:announcement:write` |
| POST | `/support/announcements/{id}/publish` | `support:announcement:write` |
| CRUD | `/support/tickets` | `support:ticket:read` / `support:ticket:write` |
| POST | `/support/tickets/{id}/assign` | `support:ticket:write` |
| POST | `/support/tickets/{id}/resolve` | `support:ticket:write` |
| GET / POST | `/support/notifications` | `support:notification:read` |
| GET | `/support/notifications/unread-count` | `support:notification:read` |
| POST | `/support/notifications/{id}/read` | `support:notification:read` |
| POST | `/support/notifications/read-all` | `support:notification:read` |

### 公开只读 `/api/v1/public`（无鉴权）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/public/brand` | 登录页用的品牌信息：`logo_url` / `favicon_url` / `primary_color` / `login_bg_url` / `footer_text`。**`custom_css` / `custom_js` / `extra` 不在公开契约里** |
| GET | `/public/demo-accounts` | 演示账号（仅开发环境），不含口令；生产环境返回 404 |

## 五、68 个权限点码

来自 `app/core/permissions.py` 的 `_PERMISSION_ROWS`。

| 域 | 权限点码 |
| --- | --- |
| 概览（2） | `overview:read`、`overview:alert:ack` |
| 模型资源（10） | `catalog:provider:read`、`catalog:provider:write`、`catalog:credential:read`、`catalog:credential:write`、`catalog:credential:verify`、`catalog:model:read`、`catalog:model:write`、`catalog:virtual:read`、`catalog:virtual:write`、`catalog:virtual:publish` |
| 路由策略（6） | `routing:route:read`、`routing:route:write`、`routing:fallback:read`、`routing:fallback:write`、`routing:gray:read`、`routing:gray:write` |
| 流量管控（7） | `traffic:ratelimit:read`、`traffic:ratelimit:write`、`traffic:quota:read`、`traffic:quota:write`、`traffic:cache:read`、`traffic:cache:write`、`traffic:instance:read` |
| 观测与成本（4） | `observability:logs:read`、`observability:usage:read`、`observability:cost:read`、`observability:metrics:read` |
| 安全合规（8） | `security:guardrail:read`、`security:guardrail:write`、`security:review:read`、`security:review:write`、`security:data:read`、`security:data:write`、`security:risk:read`、`security:risk:write` |
| 变更与审计（5） | `audit:log:read`、`audit:change:read`、`audit:change:write`、`audit:change:approve`、`audit:change:apply` |
| 组织与账户（12） | `org:organization:read`、`org:organization:write`、`org:department:read`、`org:department:write`、`org:member:read`、`org:member:write`、`org:member:invite`、`org:member:import`、`org:role:read`、`org:role:write`、`org:billing:read`、`org:billing:write` |
| 平台设置（9） | `system:brand:read`、`system:brand:write`、`system:channel:read`、`system:channel:write`、`system:alert:read`、`system:alert:write`、`system:apikey:read`、`system:apikey:write`、`system:apikey:rotate` |
| 运营支持（5） | `support:announcement:read`、`support:announcement:write`、`support:ticket:read`、`support:ticket:write`、`support:notification:read` |

### 内置角色

| 角色 | scope | 权限范围 |
| --- | --- | --- |
| `platform_admin` 平台超管 | platform | 全部 68 条 |
| `org_admin` 组织管理员 | org | 除 `org:organization:write` 外的全部 |
| `operator` 运营 | org | `overview:` + `catalog:` + `routing:` + `traffic:` + `observability:` 前缀展开；**不含 `security:` 与 `audit:` 任一权限点** |
| `auditor` 审计员 | org | `security:` + `audit:` + `observability:` 展开，再剔除所有 `:write` 结尾以及 `audit:change:approve` / `audit:change:apply` → 两域纯只读 |
| `member` 普通成员 | org | `overview:read`、`system:apikey:read`、`support:notification:read` |

## 六、数据面内部接口 `/internal`

独立鉴权（`X-Gateway-Token`），不出现在对外 OpenAPI 文档里，与业务路由物理隔离。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/internal/gateway-config?version=&organization_id=` | 增量拉取配置快照。含厂商凭证**解密后的明文密钥**；版本号取六张参与下发表（`routes` / `virtual_models` / `rate_limit_rules` / `quotas` / `guardrail_rules` / `fallback_policies`）的 `max(updated_at)` |
| POST | `/internal/usage` | 批量回传用量，幂等去重 + 成本计算 + 额度扣减。返回 `{accepted, duplicated}` |
| POST | `/internal/content-reviews` | 批量回传内容审核结果，去重键 `request_id + stage + source_type`。返回 `{accepted, duplicated}` |
| POST | `/internal/alert-evaluation?organization_id=` | 触发告警求值，返回 `{created, alerts}` |
| POST | `/internal/subscription-check` | 订阅生命周期巡检 |
| POST | `/internal/gateway-instances/{instance_id}/heartbeat` | 实例心跳，实例不存在则自动创建 |

控制面**不自带调度器**，定时任务类接口由外部调度器调用。

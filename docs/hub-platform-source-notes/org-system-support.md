# 域底稿 · 组织与账户 / 平台设置 / 运营支持

> 上游项目：[`Lianjifu/QiZhiDaHubPlatform`](https://github.com/Lianjifu/QiZhiDaHubPlatform)，本机克隆在 `/Users/lian/QiZhiDaHubPlatform`。文中的 `app/…`、`frontend/…` 路径都相对该仓库根目录。
> 这份底稿是「企智搭 · 管理中枢产品设计手记」专题的取材依据：**表结构、端点与权限点码查 [architecture-facts.md](./architecture-facts.md)，文档与代码的出入查 [doc-code-divergences.md](./doc-code-divergences.md)**，本文件存该域的机制细节与「不显然的事实」。


来源仓库：`/Users/lian/QiZhiDaHubPlatform`（以下路径相对仓库根）

关键文件：`app/api/v1/org.py`、`app/api/v1/system.py`、`app/api/v1/support.py`、`app/services/org.py`、`app/services/system.py`、`app/services/support.py`、`app/services/notification.py`、`app/models/org.py`、`app/models/system.py`、`app/models/support.py`、`app/api/public.py`

## 1. 组织与账户 `/org`（10 张表）

### 1.1 表与字段 — `app/models/org.py`

**`organizations`**：`name` String(128) / `code` String(64) **unique** / `description` Text? / `status` String(16) 默认 `"active"` / `owner_member_id` String(36)? / `contact_name` String(64)? / `contact_email` String(128)? / `settings` JSON? / 时间戳。
（`organizations` 表本身没有 `organization_id`——它是租户根表。）

**`departments`**：`parent_id` String(36)? FK→departments / `name` String(128) / `code` String(64) / `path` String(512)? / `level` Integer 默认 1 / `leader_member_id` String(36)? / `sort_order` Integer 默认 0 / `status` String(16) 默认 `"active"`。

**`members`**：`username` String(64) **unique** / `email` String(255) / `phone` String(32)? / `password_hash` String(255) / `display_name` String(64) / `avatar_url` String(512)? / `department_id` String(36)? FK / `job_title` String(64)? / `status` String(16) 默认 `"active"` / `is_super_admin` Boolean 默认 False / `last_login_at` DateTime(tz)? / `login_fail_count` Integer 默认 0 / `token_version` Integer 默认 0 / 时间戳。

**`roles`**：`code` String(64) / `name` String(64) / `description` Text? / `scope` String(16) 默认 `"org"` / `is_system` Boolean 默认 False。
**`permissions`**：`code` String(64) **unique** / `name` String(64) / `module` String(32) / `description` Text?。
**`role_permissions`**：`role_id` FK→roles / `permission_id` FK→permissions（唯一约束 `(role_id, permission_id)`）。
**`member_roles`**：`member_id` FK→members / `role_id` FK→roles。

**`plans`**：`code` String(64) **unique** / `name` String(64) / `description` Text? / `price_monthly` Float 默认 0.0 / `price_yearly` Float 默认 0.0 / `currency` String(8) 默认 `"CNY"` / `included_tokens` Integer 默认 0 / `included_requests` Integer 默认 0 / `features` JSON? / `is_default` Boolean 默认 False / `sort_order` Integer 默认 0 / `status` String(16) 默认 `"active"`。

**`subscriptions`**：`plan_id` FK→plans / `status` String(16) 默认 `"pending"` / `billing_cycle` String(16) 默认 `"monthly"` / `start_at` `end_at` DateTime(tz) / `auto_renew` Boolean 默认 True / `renew_remind_days` Integer 默认 7。

**`invoices`**：`subscription_id` FK→subscriptions / `invoice_no` String(64) **unique** / `amount` Float 默认 0.0 / `tax_amount` Float 默认 0.0 / `total_amount` Float 默认 0.0 / `currency` String(8) 默认 `"CNY"` / `status` String(16) 默认 `"draft"` / `period_start` `period_end` DateTime(tz) / `issued_at`? / `paid_at`? / `pdf_url` String(512)? / 时间戳。

### 1.2 API 端点（`app/api/v1/org.py`，前缀 `/api/v1/org`）

| 方法 | 路径 | 权限点 |
|---|---|---|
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

### 1.3 服务层规则 — `app/services/org.py`

- **组织唯一性**：`OrganizationService.create_entity` → `ConflictError("组织编码已存在")`。
- **部门物化路径**：`DepartmentService.create_entity` 校验父部门存在（否则 `NotFoundError("上级部门不存在")`），`level = parent.level + 1`；`_refresh_path` 把 `path` 写成 `f"{base}{entity.id}/"`，根部门 base 为 `"/"`。更新父部门时校验 `parent.path.startswith(entity.path)` → `BusinessError("不能将部门移动到自己的子部门下")`，并重算 level 与整棵子树的 path。
- **成员唯一性**：`username` 与 `email` 各自前置查重 → `ConflictError("用户名已存在")` / `ConflictError("邮箱已被占用")`。
- **邀请**：`MemberService.invite` 生成随机口令 `secrets.token_urlsafe(12)`，**明文只在这一次返回中出现一次，平台不保存明文**，由管理员线下转交；未指定用户名时从邮箱前缀生成候选并最多试 10 次，仍冲突则 `ConflictError("无法生成唯一用户名")`。
- **批量导入**：`batch_import` 逐条调用 `create_entity`，没有整体事务包裹。
- **角色**：`RoleService.create_entity` → `ConflictError("角色编码已存在")`；`set_permissions` 对内置角色抛 `BusinessError("内置角色不允许修改权限")`；`list_roles` 返回「组织自有角色 + 平台内置角色」。
- **套餐**：`PlanService.create_entity` → `ConflictError(f"套餐编码 {code} 已存在")`。
- **订阅巡检** `SubscriptionService.check_renewals`：取 `status == "active"` 的订阅；`end_at <= now` → 置 `expired` 并发 `category="subscription"` 通知（收件人按 `org:billing:write` 权限）；未到期且 `days_left <= renew_remind_days` → 发续费提醒，靠「该组织 category=subscription 且 source_id=订阅 id 的通知是否已存在」来去重，同一订阅不重复提醒。返回 `{"expired": n, "reminded": n}`。
- **续费** `renew(months=None)`：`months` 缺省时按计费周期取 12（年付）或 1（月付）；`end_at += 30 * months 天`；`status = "active"`。
- **发票生成** `generate_from_usage(organization_id, period_start, period_end, tax_rate=0.0)`：取该组织按 `end_at` 倒序的第一条订阅，没有则 `BusinessError("组织没有订阅记录，无法生成发票")`；汇总期间内 `billing_status == "unbilled"` 的 `cost_records`，没有则 `BusinessError("所选期间没有未出账的成本记录")`；`amount = round(sum, 2)`、`tax_amount = round(amount * tax_rate, 2)`、币种固定 `"CNY"`、状态 `"draft"`；然后**把这些成本记录标记为 `billed` 并回写 `invoice_id`**。发票金额来自实算成本，不人工填写。
- **发票开具** `issue`：仅 `"draft"` 可开具 → `"issued"` + `issued_at`；否则 `BusinessError("仅草稿状态的发票可以开具")`。
- **发票作废** `void`：`"paid"` 不可作废 → `BusinessError("已支付发票不能作废")`；否则置 `"void"`。

## 2. 平台设置 `/system`（4 张表）

### 2.1 表与字段 — `app/models/system.py`

**`brand_settings`**（组织级单例）：`logo_url` String(512)? / `favicon_url` String(512)? / `primary_color` String(32)? / `login_bg_url` String(512)? / `custom_css` Text? / `custom_js` Text? / `footer_text` String(255)? / `theme` String(16) 默认 `"auto"` / `extra` JSON?。
**`notify_channels`**：`name` String(128) / `channel_type` String(32) / `config` JSON? / `secret` String(255)? / `status` String(16) 默认 `"active"` / `is_default` Boolean 默认 False / `last_test_at` DateTime(tz)?。
**`alert_rules`**：`name` String(128) / `metric` String(32) / `comparator` String(8) 默认 `"gt"` / `threshold` Float 默认 0.0 / `duration_seconds` Integer 默认 60 / `severity` String(16) 默认 `"warning"` / `scope` JSON? / `channel_ids` JSON? / `notify_target` JSON? / `enabled` Boolean 默认 True / `silence_window_minutes` Integer 默认 30 / `description` Text?。
**`api_keys`**：`name` String(128) / `key_prefix` String(16) **index** / `key_hash` String(128) / `scopes` JSON? / `quota_id` FK→quotas? / `rate_limit_rule_id` FK→rate_limit_rules? / `status` String(16) 默认 `"active"` / `expires_at`? / `last_used_at`? / `last_used_ip` String(64)? / `created_by` FK→members?。

### 2.2 API 端点（`app/api/v1/system.py`）

| 方法 | 路径 | 权限点 |
|---|---|---|
| GET / PUT | `/system/brand-settings` | `system:brand:read` / `system:brand:write` |
| CRUD | `/system/notify-channels` | `system:channel:read` / `system:channel:write` |
| POST | `/system/notify-channels/{id}/test` | `system:channel:write` |
| CRUD | `/system/alert-rules` | `system:alert:read` / `system:alert:write` |
| GET | `/system/api-keys` | `system:apikey:read` |
| GET | `/system/api-keys/{id}` | `system:apikey:read` |
| POST | `/system/api-keys` | `system:apikey:write` |
| PUT | `/system/api-keys/{id}` | `system:apikey:write`（**受变更管控**） |
| POST | `/system/api-keys/{id}/rotate` | `system:apikey:rotate` |
| DELETE | `/system/api-keys/{id}`（吊销） | `system:apikey:write`（**不受变更管控**） |

公开只读接口 `app/api/public.py`：`GET /public/brand` 返回登录页用的品牌字段（`logo_url` / `favicon_url` / `primary_color` / `login_bg_url` / `footer_text`）；`custom_css` / `custom_js` / `extra` 属可执行内容，**不在公开契约里暴露**。`GET /public/demo-accounts` 仅开发环境返回演示账号（不含口令），生产环境返回 404。

### 2.3 服务层规则 — `app/services/system.py`

- **密钥生成**：`raw_key = "dh_" + secrets.token_urlsafe(32)`；库里存 `key_prefix = raw_key[:11]` 与 `key_hash = sha256(raw_key).hexdigest()`；**明文只在创建与轮换时返回一次**（`ApiKeyCreated` 带 `key` 字段）。
- **轮换**：重新生成 raw_key、覆盖 `key_prefix` 与 `key_hash`、`status = "active"`；旧明文立刻失效。
- **吊销**：`status = "revoked"`；代码注释明写「吊销是密钥泄露后的应急止血动作，不受变更管控约束」。
- **品牌**：`get_current` 取列表第一条（没有就建一条）；`get_public` 取**平台级**那条（`organization_id` 为空），没有平台级记录时退回任意一条，保证登录页总能渲染出默认品牌；`update_current` 在事务里更新。
- **渠道测试** `test_channel`：只登记测试时间与配置有效性，实际投递由通知模块实现。
- **告警规则**属平台设置域，但**求值逻辑在概览域的告警服务里**；`silence_window_minutes` 字段在求值逻辑中从未被使用。

## 3. 运营支持 `/support`（3 张表）

### 3.1 表与字段 — `app/models/support.py`

**`announcements`**：`title` String(255) / `content` Text / `publish_type` String(16) 默认 `"notice"` / `target_scope` JSON? / `publish_at`? / `expire_at`? / `status` String(16) 默认 `"draft"` / `author_id` FK→members? / `view_count` Integer 默认 0 / 时间戳。
**`tickets`**：`ticket_no` String(32) **unique** / `title` String(255) / `description` Text? / `category` String(64)? / `priority` String(16) 默认 `"medium"` / `status` String(16) 默认 `"open"` / `requester_id` FK? / `assignee_id` FK? / `channel` String(16) 默认 `"web"` / `resolution` Text? / `resolved_at`? / 时间戳。
**`notifications`**（站内通知，跨域事件收件箱）：`member_id` FK→members?（为空表示面向全组织广播）/ `category` String(32) / `level` String(16) 默认 `"info"` / `title` String(255) / `content` Text? / `source_type` String(64)? / `source_id` String(36)? / `payload` JSON? / `is_read` Boolean 默认 False / `read_at`? / `delivery_status` String(16) 默认 `"pending"` / `delivered_channels` JSON? / `delivery_error` Text? / 时间戳。

### 3.2 API 端点（`app/api/v1/support.py`）

| 方法 | 路径 | 权限点 |
|---|---|---|
| CRUD | `/support/announcements` | `support:announcement:read` / `support:announcement:write` |
| POST | `/support/announcements/{id}/publish` | `support:announcement:write` |
| CRUD | `/support/tickets` | `support:ticket:read` / `support:ticket:write` |
| POST | `/support/tickets/{id}/assign` | `support:ticket:write` |
| POST | `/support/tickets/{id}/resolve` | `support:ticket:write` |
| GET / POST | `/support/notifications` | `support:notification:read` |
| GET | `/support/notifications/unread-count` | `support:notification:read` |
| POST | `/support/notifications/{id}/read` | `support:notification:read` |
| POST | `/support/notifications/read-all` | `support:notification:read` |

### 3.3 服务层规则 — `app/services/support.py`

- **公告发布** `publish`：置 `status = "published"`、`publish_at` 缺省时补当前时间、补 `author_id`（原来没有的话），然后调 `NotificationService.notify` 发站内通知（category `"announcement"`，payload 带 `publish_type`）。
- **工单号** `create_entity` 自动生成 `ticket_no = f"TK{datetime.now(UTC):%Y%m%d}{uuid4().hex[:6].upper()}"`。
- **工单指派** `assign`：写 `assignee_id`；若当前状态是 `"open"` 则改为 `"processing"`。
- **工单解决** `resolve`：写 `resolution`、`status = "resolved"`、`resolved_at`。

### 3.4 通知投递 — `app/services/notification.py`

- 常量：`DELIVERY_TIMEOUT_SECONDS = 5.0`、`DISPATCH_BUDGET_SECONDS = 5.0`。
- `notify(...)` 为每个收件人建站内通知（`async with transaction(...)`），随后 `dispatch(created)` 投外部渠道。**站内记录必生成，外部渠道是附加投递**。
- `dispatch`：以 `time.monotonic() + DISPATCH_BUDGET_SECONDS` 为截止时间，单次投递超时取 `min(remaining, DELIVERY_TIMEOUT_SECONDS)`；**整批投递有 5 秒总预算**，投递失败只记录 `delivery_error`，不阻断。
- 渠道类型：`email` / `sms` / `webhook` / `dingtalk` / `feishu` / `wecom`；邮件用 `smtplib.SMTP`，Webhook 等用 `httpx.AsyncClient(timeout=DELIVERY_TIMEOUT_SECONDS)`。
- `member_ids_with_permission(permission_code)`：**只按权限点 + 成员 status 过滤，没有组织条件** → 收件人列表可能跨组织。
- `active_member_ids(organization_id)` 按组织取活跃成员。
- 通知类别：`alert` / `announcement` / `subscription` / `security` / `billing`。

## 4. 权限点分布补充

组织与账户 12 个：
```
org:organization:read / org:organization:write
org:department:read / org:department:write
org:member:read / org:member:write / org:member:invite / org:member:import
org:role:read / org:role:write
org:billing:read / org:billing:write
```
平台设置 9 个：
```
system:brand:read / system:brand:write
system:channel:read / system:channel:write
system:alert:read / system:alert:write
system:apikey:read / system:apikey:write / system:apikey:rotate
```
运营支持 5 个：
```
support:announcement:read / support:announcement:write
support:ticket:read / support:ticket:write
support:notification:read
```

## 5. 文档与代码不一致（写文章时以代码为准）

这一节的清单已合并到 [doc-code-divergences.md](./doc-code-divergences.md)，那里逐条写明「文档怎么说 / 代码实际怎么做 / 正文按哪个写」。**写这一域之前先查那份清单。**

## 6. 「不显然」的事实

1. 公开品牌接口只暴露展示字段，`custom_css` / `custom_js` 属可执行内容被挡在外面。
2. 品牌配置取的是**平台级**那条（组织 ID 为空），没有时退回任意一条——保证登录页总能渲染。
3. 开放平台密钥与厂商凭证的机密存储方式不同：前者是 SHA-256 哈希（不可逆），后者是 Fernet 密文（可解密下发数据面）。
4. 密钥前缀固定取明文前 11 位（含 `dh_` 前缀）。
5. 通知收件人按权限点选取时不按组织过滤。
6. 整批通知投递有 5 秒总预算，单个渠道投递超时也是 5 秒。
7. 批量导入成员没有整体事务。
8. 邀请成员的初始口令只返回一次，平台不保存明文。
9. 续费按 30 天一个月累加，年付订阅续 12 个月即 360 天。
10. 发票金额由未出账成本记录汇总而来，出账后成本记录被标记为 `billed` 并回写发票 ID。
11. 渠道的「测试」接口只登记测试时间与配置有效性，不真的投递。
12. 公告发布顺带发站内通知，是站内通知的三个来源之一（另两个是告警与订阅巡检）。

# 域底稿 · 模型资源 / 路由策略 / 流量管控

> 上游项目：[`Lianjifu/QiZhiDaHubPlatform`](https://github.com/Lianjifu/QiZhiDaHubPlatform)，本机克隆在 `/Users/lian/QiZhiDaHubPlatform`。文中的 `app/…`、`frontend/…` 路径都相对该仓库根目录。
> 这份底稿是「企智搭 · 管理中枢产品设计手记」专题的取材依据：**表结构、端点与权限点码查 [architecture-facts.md](./architecture-facts.md)，文档与代码的出入查 [doc-code-divergences.md](./doc-code-divergences.md)**，本文件存该域的机制细节与「不显然的事实」。


来源仓库：`/Users/lian/QiZhiDaHubPlatform`

## 0. 三域通用约定

| 事项 | 代码事实 |
|---|---|
| API 前缀 | `core/config.py` → `api_prefix = "/api/v1"`，`main.py` 挂 `include_router(api_router, prefix=settings.api_prefix)` |
| 路由生成器 | `app/api/v1/crud.py` 的 `build_crud_router(CrudSpec)`，每个资源统一产出：`GET ""` 列表（分页）、`GET /{item_id}` 详情、`POST ""` 创建（201）、`PUT /{item_id}` 更新、`DELETE /{item_id}` 删除。域特有操作（verify / publish / status / usage）单独手写 |
| 权限挂载 | 读接口挂 `spec.read_permission`，写接口挂 `spec.write_permission`；`is_super_admin` 绕过 |
| 响应包络 | `ApiResponse[...]`；列表体 `PageData[ReadSchema]`，字段 `items / total / page / page_size` |
| 分页与搜索 | `PageParams`（`page`、`page_size`、`keyword`、`sort`）；`repositories/base.py` `_apply_keyword` 对 `search_fields` 做 `ilike %kw%` 多字段 OR；排序字段必须真实存在，否则 `ValidationError("不支持的排序字段：...")` |
| 租户隔离 | `repositories/base.py` `scope()`：非超管时强制 `organization_id == org_id`；`PublicScopedRepository` 额外 `or_(organization_id == org, organization_id IS NULL)`（平台公共行对所有租户可见） |
| 软删 | `db/base.py` `Base.is_deleted`；`BaseRepository.delete` 只置 `is_deleted=True` |
| 事务 | `services/base.py` `transaction(session)` 上下文管理器：正常 commit，异常 rollback |
| 变更管控关卡 | `api/v1/crud.py` `assert_not_under_change_control()`，`spec.change_type` 命中 `settings.change_approval_resources`（默认 `["route","quota","credential","apikey"]`）时 PUT 被拒；DELETE 当 `govern_delete=False` 时放行 |
| 审计 | `AuditTrailMiddleware` 对所有 POST/PUT/PATCH/DELETE 成功后写 `audit_logs` |

## 1. 模型资源 `/catalog`（tag `"模型资源"`）

### 1.1 实体（4 表）— `app/models/catalog.py`

**`providers`** 模型厂商
- `id` / `organization_id`（nullable，index，NULL=平台公共）/ `created_at` / `updated_at` / `is_deleted`
- `code` String(64) **unique=True**（数据库级唯一约束）
- `name` String(128) / `provider_type` String(32)（**自由字符串，无枚举约束**）/ `protocol` String(32) 默认 `"openai-compatible"` / `base_url` String(512) / `api_version` String(64)?
- `is_public` Boolean 默认 False / `status` String(16) 默认 `"active"` / `description` Text?

**`provider_credentials`** 厂商凭证
- `provider_id` String(36) FK→`providers.id` / `name` String(128)
- `credential_type` String(32) 默认 `"api_key"`
- `secret_cipher` Text（**密文**）/ `key_prefix` String(16)?（**脱敏展示**）
- `endpoint_url` String(512)? / `weight` Integer 默认 100 / `priority` Integer 默认 0
- `status` String(16) 默认 `"active"` / `expires_at` DateTime(tz)? / `last_verified_at` DateTime(tz)?

**`models`** 模型目录
- `provider_id` String(36) FK→`providers.id` / `model_code` String(128) / `display_name` String(128)
- `capabilities` **JSON（ORM 声明为 `dict | None`）** / `tags` **JSON（`list | None`）**
- `context_length` Integer? / `max_output_tokens` Integer?
- `input_price_per_1k` Float 默认 0.0 / `output_price_per_1k` Float 默认 0.0 / `currency` String(8) 默认 `"CNY"`
- `status` String(16) 默认 `"active"` / `description` Text?
- ⚠️ `docs/架构方案.md` 说有唯一约束 `(provider_id, model_code)` —— **数据库没有这个约束**，只有服务层 SELECT 预检查，存在并发竞态窗口。

**`virtual_models`** 虚拟模型（对外服务契约）
- `code` String(128) / `display_name` String(128) / `description` Text? / `status` String(16) 默认 `"draft"` / `tags` JSON(list) / `published_at` DateTime(tz)?
- 五个跨域外键（均可空）：`guardrail_rule_id`→`guardrail_rules.id`、`default_route_id`→`routes.id`、`fallback_policy_id`→`fallback_policies.id`、`ratelimit_rule_id`→`rate_limit_rules.id`、`quota_id`→`quotas.id`
- 状态枚举 `VirtualModelStatus` = `draft` / `published` / `disabled`，**仅**用于 `VirtualModelUpdate.status` 入参校验

### 1.2 枚举取值

- 后端有类型约束的只有 `VirtualModelStatus`。其余 `status` 全是裸 String，靠前端下拉或默认值：
  - `providers.status` / `provider_credentials.status` / `models.status` 默认 `"active"`
  - `virtual_models.status` 默认 `"draft"`
  - 前端 `STATUS_OPTIONS` = active(启用) / inactive(停用) / disabled(禁用) / pending(待处理) / archived(已归档)
  - 前端 `PROTOCOL_OPTIONS` = openai-compatible(OpenAI 兼容) / anthropic(Anthropic 原生) / custom(自定义)

### 1.3 API 端点（`app/api/v1/catalog.py`）

| 方法 | 路径 | 权限 |
|---|---|---|
| CRUD | `/api/v1/catalog/providers` | `catalog:provider:read` / `catalog:provider:write` |
| CRUD | `/api/v1/catalog/provider-credentials` | `catalog:credential:read` / `catalog:credential:write` |
| POST | `/api/v1/catalog/provider-credentials/{id}/verify` | `catalog:credential:verify` |
| CRUD | `/api/v1/catalog/models` | `catalog:model:read` / `catalog:model:write` |
| CRUD | `/api/v1/catalog/virtual-models` | `catalog:virtual:read` / `catalog:virtual:write` |
| POST | `/api/v1/catalog/virtual-models/{id}/publish` | `catalog:virtual:publish` |

变更管控：仅 `provider-credentials` 设 `change_type="credential"` 且 `govern_delete=False`（PUT 受管控、DELETE 放行）。providers / models / virtual-models **不受**管控。

### 1.4 服务层规则（`app/services/catalog.py`）

- **厂商唯一性**：`create_entity` 先 `repo.exists(code=...)`，命中抛 `ConflictError("厂商编码已存在")`。`repo_class = PublicScopedRepository`（公共厂商对所有租户可见）。搜索字段 `("name","code","provider_type")`。
- **凭证加密**：取出 `secret` 明文，校验 provider 存在（否则 `BusinessError("模型厂商不存在")`），`data["secret_cipher"] = encrypt(secret)`、`data["key_prefix"] = mask(secret, 4)`。
- **凭证更新**：`secret` 为空则不动密文；非空则重新 encrypt + mask。`secret` 从不写回明文列。
- **脱敏算法**：`core/crypto.py` `mask(plaintext, keep=4)` —— 保留**末尾 4 位**，前面补 `*`；长度 ≤ 4 时全 `*`。
- **加密算法**：Fernet 对称加密，主密钥 = `SHA-256(SECRET_KEY)` → urlsafe-b64；`decrypt` 失败抛 `ValueError("密文无法解密，可能主密钥已变更")`。
- **凭证校验** `verify_credential`：仅解密校验（失败转 `BusinessError`），成功后写 `last_verified_at = now(UTC)`，返回 `{"verified": bool, "key_prefix": ..., "checked_at": ...}`。**不向上游发请求**（docstring 明说「上游连通性由数据面在真实调用时验证，控制面只做凭证自身校验」）。
- **模型唯一性**：`select(ModelEntry).where(provider_id == ..., model_code == ...)` 命中抛 `ConflictError("该厂商下已存在同名模型")`。**服务层预检查，非数据库约束。**
- **虚拟模型唯一性**：`repo.exists(code=...)` → `ConflictError("虚拟模型编码已存在")`。
- **发布**：`publish` 必须有 `default_route_id`，否则 `BusinessError("虚拟模型必须绑定默认路由后才能发布")`；然后置 `status="published"`、`published_at=now(UTC)`。**不校验当前状态**（可重复发布、可从 disabled 直接 publish）。
- 搜索字段：凭证 `("name")`；模型 `("model_code","display_name")`；虚拟模型 `("code","display_name")`。
- 不可改字段：`ProviderCreate/Update` 无 `code`/`provider_type`；`ProviderCreate` **无 `is_public`**、`ProviderUpdate` 也无 → **API 无法把厂商设为公共**；`ModelUpdate` 无 `provider_id`/`model_code`；`VirtualModelUpdate` 无 `code`。
- ⚠️ `VirtualModelUpdate.status` 直接允许写 `"published"`，可**绕过 publish 的「必须绑定默认路由」校验**。

### 1.5 权限点码（`app/core/permissions.py`，逐字）

```
catalog:provider:read      查看模型厂商
catalog:provider:write     编辑模型厂商
catalog:credential:read    查看厂商凭证
catalog:credential:write   编辑厂商凭证
catalog:credential:verify  验证厂商凭证
catalog:model:read         查看模型目录
catalog:model:write        编辑模型目录
catalog:virtual:read       查看虚拟模型
catalog:virtual:write      编辑虚拟模型
catalog:virtual:publish    发布虚拟模型
```
（10 个）

### 1.6 前端页面（`frontend/src/router/menu.ts`）

菜单组 **模型资源**（icon `Cpu`）：

| 菜单标题 | 路由 | 管理内容 |
|---|---|---|
| 模型厂商 | `/catalog/providers` | 厂商编码 / 名称 / 类型 / 协议 / 接入地址 / API 版本 / 状态 / 描述 |
| 厂商凭证 | `/catalog/credentials` | 凭证名称、密钥明文（password 框，仅创建）、类型、接入地址、权重、优先级、过期时间、状态；列表只显示密钥前缀 |
| 模型目录 | `/catalog/models` | 模型编码、显示名、能力标签、上下文长度、最大输出长度、输入/输出单价每千 token、币种、标签、状态 |
| 虚拟模型 | `/catalog/virtual-models` | 默认路由 / 降级策略 / 护栏规则 / 限流规则 / 额度 ID 的绑定 |

页面副标题原文：
- 模型厂商：「维护接入的模型厂商与协议、接入地址」
- 厂商凭证：「上游厂商的调用密钥，密文存储、列表只显示前缀；该资源受变更管控，修改需走变更申请」
- 模型目录：「上游模型的目录与计价单价，计价按 token 线性计算」
- 虚拟模型：「对业务方暴露的服务入口，模型换代时只改路由不改调用方」

行内操作：厂商凭证「验证」；虚拟模型「发布」（二次确认「发布后该虚拟模型将对外提供服务，确认发布吗？」）。
`credentialsResource.fields` 里 `secret` 是 `type: 'password'` + `createOnly: true` + `required: true`。

### 1.7 跨域耦合

- `virtual_models` 五个 FK 指向安全合规域、路由域、流量域。
- `models.provider_id`→`providers`；`provider_credentials.provider_id`→`providers`。
- `gray_releases.target_model_id`→`models`（路由域反向依赖模型资源域）。
- 配置快照 `_CONFIG_MODELS = (Route, VirtualModel, RateLimitRule, Quota, GuardrailRule, FallbackPolicy)` —— 快照与版本号只覆盖这 6 张表。

## 2. 路由策略 `/routing`（tag `"路由策略"`）

### 2.1 实体（3 表）— `app/models/routing.py`

**`routes`** 路由规则
- `name` String(128) / `code` String(128) / `priority` Integer 默认 0
- `match_conditions` **JSON(dict)** / `target_ids` **JSON(list)** / `weights` **JSON(dict)**
- `target_type` String(32) 默认 `"model"` / `strategy` String(32) 默认 `"weighted"`
- `fallback_policy_id` String(36)? FK→`fallback_policies.id`
- `status` String(16) 默认 `"enabled"` / `description` Text?

**`fallback_policies`** 重试、降级与熔断策略
- `name` / `code` / `max_retries` Integer 默认 1 / `retry_status_codes` **JSON(list)** / `timeout_ms` Integer 默认 30000
- `backoff_strategy` String(16) 默认 `"fixed"` / `backoff_ms` Integer 默认 500
- `breaker_threshold` Integer 默认 5 / `breaker_cooldown_ms` Integer 默认 30000 / `breaker_state` String(16) 默认 `"closed"`
- `order_index` Integer 默认 0 / `status` String(16) 默认 `"active"`

**`gray_releases`** 灰度发布
- `name` / `route_id` String(36) FK→`routes.id`（非空）/ `target_model_id` String(36) FK→`models.id`（非空）
- `traffic_percent` Integer 默认 0 / `dimension` **JSON(dict)**
- `start_at` / `end_at` DateTime(tz)? / `status` String(16) 默认 `"planned"` / `description` Text?

### 2.2 枚举取值

- `RouteStrategy`（**唯一**有后端枚举约束的路由字段，Create/Update 都用）：`weighted` 加权 / `round_robin` 轮询 / `failover` 故障转移 / `least_cost` 最低成本 / `lowest_latency` 最低延迟。
- 熔断状态：默认 `"closed"`，后端无枚举；前端 `BREAKER_STATE_OPTIONS` = closed(正常) / open(已熔断) / half_open(半开试探)。
- 退避策略：默认 `"fixed"`，后端无约束；前端 `BACKOFF_OPTIONS` = fixed / linear / exponential。
- 灰度状态：后端唯一约束点在状态子端点入参 `GrayReleaseStatusUpdate.status` 正则 `^(planned|running|paused|finished|rolled_back)$`。前端 `GRAY_STATUS_OPTIONS` 同。
- 路由状态：默认 `"enabled"`；前端 `ROUTE_STATUS_OPTIONS` = enabled / disabled。

### 2.3 API 端点（`app/api/v1/routing.py`）

| 方法 | 路径 | 权限 |
|---|---|---|
| CRUD | `/api/v1/routing/routes` | `routing:route:read` / `routing:route:write` |
| CRUD | `/api/v1/routing/fallback-policies` | `routing:fallback:read` / `routing:fallback:write` |
| CRUD | `/api/v1/routing/gray-releases` | `routing:gray:read` / `routing:gray:write` |
| POST | `/api/v1/routing/gray-releases/{id}/status` | `routing:gray:write` |

变更管控：`routes` 设 `change_type="route"` → **PUT 与 DELETE 都被拦**。fallback-policies 与 gray-releases 不受管控。

### 2.4 服务层规则（`app/services/routing.py`）

- **路由编码唯一**：`repo.exists(code=...)` → `ConflictError("路由编码已存在")`；搜索字段 `("name","code")`。
- **策略编码唯一**：`repo.exists(code=...)` → `ConflictError("策略编码已存在")`；搜索字段 `("name","code")`。
- **灰度**：`GrayReleaseService` **不覆写 `create_entity`** → 无唯一性检查；搜索字段 `("name",)`。
- **灰度状态变更** `change_status`：直接 `release.status = status` 后 commit，**没有状态机校验** —— 从 `finished` 回到 `running` 合法，置 `planned` 也合法。唯一约束是请求体正则。
- **权重/优先级语义**：本仓库**没有任何代码消费** `routes.priority`、`routes.weights`、`routes.strategy`、`routes.match_conditions`、`routes.target_ids`、`gray_releases.traffic_percent`、`gray_releases.dimension`、`provider_credentials.weight/priority`、`fallback_policies.breaker_state`。它们只是被序列化进配置快照交给数据面（全仓 grep 零命中）。
- **熔断状态**只是存储字段，控制面不计算、不推进。

### 2.5 权限点码（逐字）

```
routing:route:read      查看路由规则
routing:route:write     编辑路由规则
routing:fallback:read   查看降级策略
routing:fallback:write  编辑降级策略
routing:gray:read       查看灰度发布
routing:gray:write      编辑灰度发布
```
（6 个）

### 2.6 前端页面

菜单组 **路由策略**（icon `Share`）：

| 菜单标题 | 路由 | 管理内容 |
|---|---|---|
| 路由规则 | `/routing/routes` | 匹配条件、目标列表、分发策略、权重、降级策略 ID、优先级 |
| 重试降级与熔断 | `/routing/fallbacks` | 重试次数、触发重试状态码、超时、退避策略与间隔、熔断阈值与冷却、熔断状态、降级顺序 |
| 灰度发布 | `/routing/gray-releases` | 依附路由、目标模型、流量比例 %、灰度维度、开始/结束时间 |

页面副标题原文：
- 路由规则：「维护一次调用应落到哪些后端模型及其分发策略。该资源受变更管控，修改需通过「变更申请 → 审批 → 执行」流程完成」
- 重试降级与熔断：「配置重试次数、退避间隔、超时时间与熔断阈值，决定上游异常时的兜底行为」
- 灰度发布：「把部分流量按比例切到新模型，支持按维度灰度并随时暂停或回滚」

UI 行为：`RoutesView.vue` 顶部 `el-alert`「路由规则已纳入变更管控…审批通过后由执行流程落地」；`routesResource` 设 `creatable: true, editable: false, deletable: false`；行操作只有「变更管控」，点击提示「该资源受变更管控，修改需通过「变更申请 → 审批 → 执行」流程完成」。`GrayReleasesView.vue` 有自定义弹窗「变更灰度状态」，下拉选目标状态后 `POST /routing/gray-releases/{id}/status`，成功提示「灰度状态已更新」。

菜单路径与 API 路径不同：菜单 `/routing/fallbacks`，资源 path `/routing/fallback-policies`。

### 2.7 跨域耦合

- `routes.fallback_policy_id` → `fallback_policies.id`
- `gray_releases.route_id` → `routes.id`；`gray_releases.target_model_id` → `models.id`（模型资源域）
- `virtual_models.default_route_id` / `fallback_policy_id` → 本域两表（反向依赖）
- `rate_limit_rules.route_id` → `routes.id`（流量域反向依赖本域）
- 变更申请快照 `_TARGETS` 含 `"route": Route`

## 3. 流量管控 `/traffic`（tag `"流量管控"`）

### 3.1 实体（4 表）— `app/models/traffic.py`

**`rate_limit_rules`** 限流规则
- `name` / `scope` String(32) 非空 / `limit_value` Integer 非空 / `window_seconds` Integer 默认 60
- `dimension` **JSON(dict)** / `route_id` String(36)? FK→`routes.id`
- `priority` Integer 默认 0 / `status` String(16) 默认 `"active"` / `description` Text?

**`quotas`** 算力额度
- `target_type` String(32) 非空 / `target_id` String(36)?（**无 FK**，纯字符串）
- `quota_type` String(32) 非空 / `limit_value` Float 非空 / `used_value` Float 默认 0.0
- `reset_cycle` String(16) 默认 `"monthly"` / `reset_at` DateTime(tz)? / `overage_policy` String(16) 默认 `"notify"`
- `status` String(16) 默认 `"active"`

**`cache_policies`** 缓存策略
- `name` / `mode` String(16) 默认 `"exact"` / `enabled` Boolean 默认 True / `ttl_seconds` Integer 默认 300
- `similarity_threshold` Float? / `scope` **JSON** / `bypass_conditions` **JSON**
- `status` String(16) 默认 `"active"`

**`gateway_instances`** 数据面网关实例注册表
- `instance_id` String(64) **unique=True** / `name` String(128) / `version` String(32)? / `endpoint` String(512)?
- `status` String(16) 默认 `"healthy"` / `config_version` Integer 默认 0 / `last_heartbeat_at` DateTime(tz)?
- `instance_meta` **JSON**（⚠️ 文档写 `metadata`，实际列名是 `instance_meta`）

### 3.2 枚举取值

后端唯一有类型约束的：`CachePolicyUpdate.status: ResourceStatus | None`。其余全是自由字符串：

| 字段 | 代码默认 | 前端下拉 |
|---|---|---|
| `rate_limit_rules.scope` | 无默认，必填 | `RATE_LIMIT_SCOPE_OPTIONS`：organization / tenant / department / member / api_key / route / model / virtual_model |
| `quotas.target_type` | 必填 | `QUOTA_TARGET_OPTIONS`：organization / tenant / department / member / api_key / virtual_model |
| `quotas.quota_type` | 必填 | `QUOTA_TYPE_OPTIONS`：token / request / cost / gpu |
| `quotas.reset_cycle` | `"monthly"` | `RESET_CYCLE_OPTIONS`：daily / weekly / monthly / quarterly / yearly |
| `quotas.overage_policy` | `"notify"` | `OVERAGE_POLICY_OPTIONS`：notify / throttle / reject |
| `cache_policies.mode` | `"exact"` | `CACHE_MODE_OPTIONS`：exact / semantic |
| `gateway_instances.status` | `"healthy"` | `INSTANCE_STATUS_OPTIONS`：healthy / draining / unhealthy / offline |

### 3.3 API 端点（`app/api/v1/traffic.py`）

| 方法 | 路径 | 权限 |
|---|---|---|
| CRUD | `/api/v1/traffic/rate-limit-rules` | `traffic:ratelimit:read` / `traffic:ratelimit:write` |
| CRUD | `/api/v1/traffic/quotas` | `traffic:quota:read` / `traffic:quota:write` |
| GET | `/api/v1/traffic/quotas/{id}/usage` | `traffic:quota:read` |
| CRUD | `/api/v1/traffic/cache-policies` | `traffic:cache:read` / `traffic:cache:write` |
| CRUD | `/api/v1/traffic/gateway-instances` | 读与写**都是** `traffic:instance:read` |

变更管控：`quotas` 设 `change_type="quota"` → PUT 与 DELETE 都被拦。rate-limit-rules、cache-policies、gateway-instances 不受管控。

### 3.4 服务层规则（`app/services/traffic.py`）

四个服务类**均未覆写 `create_entity`** → **没有唯一性预检查、没有额外校验**，全部走 `CrudService` 基类默认。

- **额度使用率** `usage_ratio`：`ratio = 0.0 if limit <= 0 else min(used_value / limit, 1.0)`，返回 `{quota_id, limit_value, used_value, usage_ratio（round 4 位）, reset_at}`。**使用率上限被裁剪为 1.0**，超额也只显示 100%。
- 搜索字段：限流规则 `("name")`；**额度 `()` —— 不支持关键词搜索**；缓存策略 `("name")`；网关实例 `("name","instance_id")`。
- **网关实例跨租户**：`GatewayInstanceService.force_cross_tenant = True` → 所有租户都能看到全部实例；且无独立写权限点。
- **缓存策略语义**：本仓库**无任何缓存执行代码**，`mode`/`similarity_threshold`/`ttl_seconds`/`scope`/`bypass_conditions` 只存不下发。
- **限流语义**：本仓库**无任何限流执行代码**，`scope`/`limit_value`/`window_seconds` 只存不下发。
- **超额策略语义**：`overage_policy` 仅存储，控制面**不实现** notify/throttle/reject 任何一种行为。

### 3.5 额度真实扣减（`app/services/usage.py` `_apply_quota()`，由 `POST /internal/usage` 触发）

- 只认三种归属：`target_type == "organization"` 且 `target_id == item.organization_id`；`"member"` + `member_id`；`"api_key"` + `api_key_id`。
- 过滤条件：`Quota.organization_id == item.organization_id` 且 `Quota.status == "active"` 且 `is_deleted == False`。
- 累加规则：`quota_type == "tokens"` → `used_value += total_tokens`；`"requests"` → `+= 1`；`"amount"` → `+= amount`。其他（`gpu`、`concurrency`）**不累加**。
- 重置：`reset_at <= now` 时 `used_value = 0.0`，`reset_at = _next_reset(reset_cycle, now)`；`_next_reset` **只实现** `"daily"` → +1 天、`"monthly"` → +30 天，其余（weekly/quarterly/yearly/never）**返回 None**（`reset_at` 置空、不再重置）。

### 3.6 权限点码（逐字）

```
traffic:ratelimit:read   查看限流规则
traffic:ratelimit:write  编辑限流规则
traffic:quota:read       查看算力额度
traffic:quota:write      编辑算力额度
traffic:cache:read       查看缓存策略
traffic:cache:write      编辑缓存策略
traffic:instance:read    查看网关实例
```
（7 个。**没有** `traffic:instance:write` —— 网关实例的写操作复用读权限点，前端注释也明说这一点。）

### 3.7 前端页面

菜单组 **流量管控**（icon `DataLine`）：

| 菜单标题 | 路由 | 管理内容 |
|---|---|---|
| 限流规则 | `/traffic/rate-limits` | 限流维度、阈值、时间窗口(秒)、关联路由 ID、限流维度参数、优先级 |
| 算力额度 | `/traffic/quotas` | 归属类型/对象、额度类型、额度上限、已用额度、使用率、重置周期、下次重置、超额策略 |
| 缓存策略 | `/traffic/caches` | 缓存模式、启用开关、过期时间(秒)、相似度阈值、作用范围、绕过条件 |
| 网关实例 | `/traffic/instances` | 实例 ID、名称、版本、接入地址、健康状态、配置版本、最近心跳、实例信息 |

页面副标题原文：
- 限流规则：「按组织、成员、API Key、路由或模型等维度限制调用频次，超出阈值直接拒绝」
- 算力额度：「为组织、部门、成员或虚拟模型分配算力额度并跟踪使用情况。该资源受变更管控，修改需通过「变更申请 → 审批 → 执行」流程完成」
- 缓存策略：「配置网关侧的响应缓存：精确匹配或语义相似匹配、过期时间与绕过条件」
- 网关实例：「数据面网关实例注册表：实例由心跳自动注册，可在此维护名称、版本与接入地址」

UI 行为：`QuotasView.vue` 顶部 `el-alert`「算力额度已纳入变更管控」；`quotasResource` 设 `creatable: true, editable: false, deletable: false`；行操作「查看用量」→ `GET /traffic/quotas/{id}/usage`，`el-drawer`（420px）展示，进度条 `Math.min(Math.round(ratio*100),100)`；另有「变更管控」行操作提示；列表还有一列前端自算百分比 `((used/limit)*100).toFixed(2)%`，`limit` 为 0 显示 `-`。菜单 `/traffic/rate-limits` vs API `/traffic/rate-limit-rules`。`InstancesView.vue` 的 `instance_id` 是 `createOnly`，`status` 是 `editOnly`。

### 3.8 跨域耦合

- `rate_limit_rules.route_id` → `routes.id`
- `virtual_models.quota_id` → `quotas.id`；`virtual_models.ratelimit_rule_id` → `rate_limit_rules.id`
- **网关实例心跳**：`POST /internal/gateway-instances/{instance_id}/heartbeat`，body `HeartbeatPayload`（`version`、`status` 默认 healthy、`config_version` 默认 0、`metadata`）。实例不存在则**自动创建** `GatewayInstance(instance_id=..., name=instance_id)`，然后写 `version`/`status`/`config_version`/`instance_meta`/`last_heartbeat_at`。
- **配置快照** `GET /internal/gateway-config`：按组织打包 `virtual_models / routes / fallback_policies / rate_limit_rules / cache_policies / quotas / guardrail_rules / providers / models / credentials`；`credentials` 段**解密后下发明文 secret**（`secret_cipher` 被排除，失败时给 `secret=""` + `secret_error="主密钥不匹配，无法解密"`）；`config_version` 取六张 `_CONFIG_MODELS` 的 `max(updated_at)`。

## 4. 文档 / README 与代码的差异

这一节的清单已合并到 [doc-code-divergences.md](./doc-code-divergences.md)，那里逐条写明「文档怎么说 / 代码实际怎么做 / 正文按哪个写」，并按主题分组（枚举字面量、文档声称有代码没有的约束、README 的措辞、数字类、领域语义）。**写这一域之前先查那份清单。**

### D. 值得写进文章的「非显然」事实

1. `traffic:instance:read` 同时充当网关实例的读与写权限点。
2. `GatewayInstanceService.force_cross_tenant = True` → 网关实例表对所有租户可见。
3. `QuotaService.search_fields = ()` → 算力额度列表不支持关键词搜索。
4. `GrayReleaseService.change_status` 无状态机，任何合法枚举值都能任意跳转。
5. `VirtualModelUpdate.status` 可绕过 `publish` 的「必须绑定默认路由」校验。
6. `config_version` 只由六张表的 `max(updated_at)` 决定 —— 改模型目录、厂商凭证、缓存策略**不会**推进配置版本。
7. 配置快照会把厂商凭证**明文解密后下发**给数据面。
8. 软删贯穿所有查询，「删除后不可见但数据仍在」。

# 域底稿 · 安全合规 / 变更与审计 / 事前关卡

> 上游项目：[`Lianjifu/QiZhiDaHubPlatform`](https://github.com/Lianjifu/QiZhiDaHubPlatform)，本机克隆在 `/Users/lian/QiZhiDaHubPlatform`。文中的 `app/…`、`frontend/…` 路径都相对该仓库根目录。
> 这份底稿是「企智搭 · 管理中枢产品设计手记」专题的取材依据：**表结构、端点与权限点码查 [architecture-facts.md](./architecture-facts.md)，文档与代码的出入查 [doc-code-divergences.md](./doc-code-divergences.md)**，本文件存该域的机制细节与「不显然的事实」。


来源仓库：`/Users/lian/QiZhiDaHubPlatform`

## 1. 实体（表）与字段 / 枚举字面量

### 1.1 安全合规 4 表 — `app/models/security.py`

**`guardrail_rules`**

| 字段 | 说明 |
|---|---|
| `id` | String(36) UUID |
| `organization_id` | String(36) nullable, index |
| `name` | String(128) not null |
| `code` | String(128) not null（前端标注「全局唯一」，代码无唯一约束） |
| `rule_type` | String(32) not null，**无枚举校验**（自由字符串） |
| `scope` | String(16) not null，默认 `"both"` |
| `pattern` | JSON nullable（dict） |
| `action` | String(16) not null，默认 `"warn"` |
| `severity` | String(16) not null，默认 `"warning"` |
| `priority` | Integer not null，默认 `0`（**代码里没有任何按 priority 判定的逻辑**） |
| `status` | String(16) not null，默认 `"active"` |
| `description` | Text nullable |

取值（后端不校验，全部来自前端字典或种子数据）：
- `rule_type`：前端 tip `prompt_injection` / `jailbreak` / `sensitive_word` / `pii`；种子实际写入 `keyword`、`pii`、`tool`。`docs/架构方案.md` 写的 `topic` 在代码里不存在。
- `scope`：`both`（输入与输出）/ `input` / `output`；前端字典另含 `prompt` / `response` 两个同义标签。
- `action`：`pass` / `warn` / `block` / `mask` / `replace`（前端 `ACTION_OPTIONS`）。
- `severity`：`info` / `warning` / `critical`。
- `status`：`GuardrailRuleUpdate.status` 用 `ResourceStatus` 枚举校验 = `active`/`inactive`/`disabled`/`pending`/`archived`。

`pattern` 的实际形状（种子三种）：`{"keywords": ["身份证号","银行卡密码","内部密钥"]}`（rule_type=`keyword`）、`{"fields": ["email","phone","id_card"]}`（`pii`）、`{"tools": ["shell.exec","file.write"]}`（`tool`）。**代码不解析、不校验 pattern**，它只是随配置快照下发给数据面。

护栏规则的「命中」完全由外部数据面判定，控制面不执行任何匹配逻辑。护栏规则在 `/internal/gateway-config` 快照里以 `guardrail_rules` 键下发。

**`content_reviews`**

| 字段 | 说明 |
|---|---|
| `id` | String(36) UUID |
| `organization_id` | String(36) nullable, index |
| `source_type` | String(32) not null，**代码默认 `"prompt"`**；种子全为 `"prompt"` |
| `source_id` | String(64) nullable |
| `request_id` | String(64) nullable, index |
| `stage` | String(16) not null，默认 `"pre"`；种子用 `pre` / `post` |
| `provider_id` / `model_id` | FK → `providers.id` / `models.id`，nullable |
| `risk_category` | String(64) nullable，自由字符串 |
| `risk_level` | String(16) not null，默认 `"low"`；被识别为「高」的集合是 `("high","critical")` |
| `matched_rules` | JSON nullable（list） |
| `action` | String(16) not null，默认 `"pass"`；取值同 `ACTION_OPTIONS` |
| `review_status` | String(16) not null，默认 `"auto"`；实际写入 `pending` / `auto` / `approved` / `rejected` |
| `reviewer_id` | FK → `members.id`，nullable |
| `reviewed_at` | DateTime(tz) nullable |

`docs/架构方案.md` 写的 `source_type(request/response/tool)`、`stage(input/output)`、`risk_level(low/medium/high)`、`action(block/warn/review/pass)` **与代码全部不符**，不要引用这四个括号枚举。

**`data_policies`**

`id` / `organization_id` / `name` String(128) not null / `policy_type` String(32) not null / `scope` JSON / `mask_fields` JSON(list) / `retention_days` Integer nullable / `backup_enabled` Boolean 默认 False / `backup_cron` String(64) nullable / `encryption_algorithm` String(32) nullable / `encryption_key_id` String(64) nullable / `status` String(16) 默认 `"active"` / `description` Text / 时间戳。

- `policy_type`：前端 tip `masking`（脱敏）/ `retention`（留存）/ `backup`（备份）/ `encryption`（加密）/ `anonymization`（匿名化）；种子实际写入 `masking`、`retention`。`docs/架构方案.md` 写的 `mask/backup/retention/anonymize` 与代码、前端都不一致。
- `DataPolicyUpdate` **不能改 `policy_type`**（createOnly）。
- **代码不做任何执行**：`mask_fields` / `retention_days` / `backup_cron` 在 `app/` 下无业务使用；`DataPolicy` 不在配置快照里，也不在任何 `/internal` 接口中下发。→ **数据策略目前是纯登记元数据，不会自动脱敏、不会自动备份、不会自动过期删除。**

**`risk_reports`**

`id` / `organization_id` / `report_name` String(255) not null / `report_type` String(32) not null / `period_start` `period_end` DateTime(tz) not null / `risk_level` String(16) 默认 `"low"`（前端选项 low/medium/high/critical）/ `summary` Text / `findings` JSON(list) / `metrics` JSON(dict) / `generated_by` String(32) 默认 `"system"` / `status` String(16) 默认 `"draft"` / `published_at` / `file_url` String(512) / 时间戳。

- `report_type`：前端 tip `compliance` / `security` / `risk`；种子出现 `compliance`、`weekly`。`docs/架构方案.md` 写的 `periodic/incident/compliance` 三方不一致。
- **没有 "generate" 动作**。`RiskReportCreate` schema 不含 `generated_by`，所以控制面 API 创建的报告无法指定生成方，种子显式写 `"system"`。风险报告只能手工 POST 创建。

## 2. API 端点

### 2.1 `/api/v1/security`（`app/api/v1/security.py`，tag `"安全合规"`）

4 个子路由由 `build_crud_router` 生成，前缀 `/security`：

| 方法 | 路径 | 权限 |
|---|---|---|
| GET/POST/PUT/DELETE | `/security/guardrail-rules` | `security:guardrail:read` / `security:guardrail:write` |
| GET | `/security/content-reviews` | `security:review:read` |
| GET | `/security/content-reviews/{id}` | `security:review:read` |
| DELETE | `/security/content-reviews/{id}` | `security:review:write` |
| POST | `/security/content-reviews/{id}/review` | `security:review:write` |
| GET/POST/PUT/DELETE | `/security/data-policies` | `security:data:read` / `security:data:write` |
| GET/POST/PUT/DELETE | `/security/risk-reports` | `security:risk:read` / `security:risk:write` |
| POST | `/security/risk-reports/{id}/publish` | `security:risk:write` |

**`content-reviews` 没有 POST / PUT**：`CrudSpec` 只传了 `read_schema`，生成器因此不生成创建/更新路由。`docs/架构方案.md` 把它写成「CRUD」不准确。

`review` 语义（`ContentReviewService.decide`）：仅 `review_status == "pending"` 可处理，否则抛 `BusinessError`（code 10002 / HTTP 400）；写 `review_status = decision`（approved / rejected）、`reviewer_id`、`reviewed_at`。**`comment` 字段被丢弃** —— schema 里有，service 签名不收，前端仍让用户填「处理备注」。

`publish` 语义（`RiskReportService.publish`）：`status = "published"` + `published_at = now(UTC)`。**无状态前置校验**，可直接重复调用；前端按钮的 `status !== 'draft'` 隐藏是唯一门禁。

### 2.2 `/api/v1/audit`（`app/api/v1/audit.py`，tag `"变更与审计"`）

| 方法 | 路径 | 权限 | 行为 |
|---|---|---|---|
| GET | `/audit/logs` | `audit:log:read` | 分页审计日志，搜索字段 `action` / `resource_type` / `resource_id` |
| GET | `/audit/change-requests` | `audit:change:read` | 分页列表，搜索字段 `title` / `change_type` |
| GET | `/audit/change-requests/{id}` | `audit:change:read` | 详情 |
| POST | `/audit/change-requests` | `audit:change:write` | 发起，201；service 强制 `status="pending"` |
| PUT | `/audit/change-requests/{id}` | `audit:change:write` | 更新（仅 title / reason / before_snapshot / after_snapshot） |
| POST | `/audit/change-requests/{id}/approve` | `audit:change:approve` | 审批通过：仅 pending → `approved`，写 `approver_id`，comment 追加进 `reason` |
| POST | `/audit/change-requests/{id}/reject` | `audit:change:approve` | 驳回：仅 pending → `rejected` |
| POST | `/audit/change-requests/{id}/apply` | `audit:change:apply` | 执行：仅 approved → 写 `after_snapshot` 到目标行 → `applied`，记 `applied_at` |
| POST | `/audit/change-requests/{id}/revert` | `audit:change:apply` | 回滚：仅 applied → 写 `before_snapshot` → `reverted`，记 `reverted_at` |

状态机错误文案：「仅待审批状态的申请可以审批」/「仅待审批状态的申请可以驳回」/「仅已审批的申请可以执行」/「仅已执行的申请可以回滚」/「该变更类型不支持自动执行，请人工处理」/「变更目标不存在」（NotFoundError，code 10400 / HTTP 404）。

`draft` 状态在代码里**没有任何写入路径**：`submit()` 直接建 `status="pending"`。

审计日志只读：只有 GET，`AuditLogService` 无对外写方法，前端用 `ResourceTable` 而不是 `CrudPage`。

## 3. 变更管控关卡（事前关卡）

### 3.1 拦截点：`app/api/v1/crud.py`

`CrudSpec` 两个字段：
- `change_type`：设置后，该资源在 `CHANGE_APPROVAL_RESOURCES` 名单内时修改只能走审批流程。
- `govern_delete`：默认 `True`；对凭据类资源设为 `False`，因为「吊销泄露的密钥是应急止血动作，不能被审批流程挡住」。

关卡函数全文：
```python
def assert_not_under_change_control(spec: CrudSpec, action: str = "update") -> None:
    if not spec.change_type or spec.change_type not in settings.change_approval_resources:
        return
    if action == "delete" and not spec.govern_delete:
        return
    verb = "修改" if action == "update" else "删除"
    raise BusinessError(f"{spec.summary}受变更管控，{verb}请通过「变更申请 → 审批 → 执行」流程完成")
```

调用点只有 3 处：生成的 PUT handler、生成的 DELETE handler、手写的 `PUT /api/v1/system/api-keys/{key_id}`。

**POST（创建）不受管控** —— create handler 里没有关卡调用。新建一条路由 / 额度 / 凭证 / 密钥始终允许，只有改与删被拦。

### 3.2 配置项

`app/core/config.py`：`change_approval_resources: list[str] = ["route", "quota", "credential", "apikey"]`，环境变量名 `CHANGE_APPROVAL_RESOURCES`。空数组 = 整体关闭管控。

### 3.3 被保护资源对照表

| 资源 | `change_type` | `govern_delete` | PUT | DELETE |
|---|---|---|---|---|
| 路由规则 | `route` | True | 拦截 | 拦截 |
| 算力额度 | `quota` | True | 拦截 | 拦截 |
| 厂商凭证 | `credential` | **False** | 拦截 | 豁免（吊销放行） |
| 开放平台密钥 | `apikey` | **False** | 拦截 | 豁免（吊销放行） |

`plan`（套餐）不在默认管控名单，且没有任何 `CrudSpec` 设 `change_type="plan"`。

错误：`BusinessError`，code 10002，HTTP 400，message 形如「路由规则受变更管控，修改请通过「变更申请 → 审批 → 执行」流程完成」。

### 3.4 快照落库与回滚（`app/services/audit.py`）

可自动执行的目标：
```python
_TARGETS = {
    "route": Route, "quota": Quota, "apikey": ApiKey,
    "credential": ProviderCredential, "plan": Plan,
}
_FORBIDDEN_FIELDS = frozenset({"id", "organization_id", "is_deleted", "created_at", "updated_at", "secret_cipher"})
```

- `apply` 写 `after_snapshot`，`revert` 写 `before_snapshot`，是同一套字段级覆盖。
- 字段过滤双重条件：不在 `_FORBIDDEN_FIELDS` 且模型真有该属性（`hasattr`）。
- 凭证密钥走加密通道：快照里的 `secret` 明文 → `encrypt(plain)` 写 `secret_cipher`，`mask(plain, 4)` 写 `key_prefix`（`core/crypto.py` 的 `mask` 保留**末 4 位**）。
- 快照为空 dict → 直接 return，**不报错**，状态仍会变成 `applied`。
- `change_type` 不在 `_TARGETS`（如前端选项 `"other"`）或 `resource_id` 为空 → `BusinessError("该变更类型不支持自动执行，请人工处理")`。
- 目标行按主键取：`self.session.get(model, request.resource_id)` —— **不带 `organization_id` 过滤**。
- 只 `flush()`，真正提交在 `apply` / `revert` 里。
- 执行只改控制面数据库行；数据面靠拉配置快照生效。

前端 `CHANGE_TYPE_OPTIONS`：`route` / `quota` / `apikey` / `credential` / `plan` / `other`（"其他（仅登记，需人工处理）"）。`other` 登记后无法执行。

## 4. 审计留痕中间件（`app/middleware/audit.py`）

触发条件三个同时成立：**写方法（POST/PUT/PATCH/DELETE）+ 状态码 < 400 + 路径以 `/api/v1` 开头**。

- 失败请求（≥400）不落审计行 → `result` 永远是 `"success"`，`error_message` 永远是 `None`。
- `/internal/*` 与非 `/api/v1` 路径不审计。

记录内容：
- `action` 命名约定 `f"{resource_type}.{verb}"`，verb ∈ create/update/delete。真实值取二级路径段：护栏规则是 `guardrail-rules.create`、额度是 `quotas.update`、变更是 `change-requests.create`、密钥是 `api-keys.create`。
- `resource_type` 抽取：去掉 api_prefix 后按 `/` 切分，取 `parts[1]`。
- `resource_id` 抽取：仅当 `len(parts) > 2` 且 `len(parts[2]) == 36`（UUID 长度硬编码判断）才取。
- `actor_type`：有 member_id 写 `"member"`，否则写 `"anonymous"`。`docs/架构方案.md` 写的 `system` / `api_key` 代码中从不产生。
- **`before` / `after` 中间件完全不采集** → 运行时两列恒为 `NULL`。
- `result` 硬编码 `"success"`。
- 独立会话：生产路径 `async with session_factory() as session`，与业务事务解耦；测试里 `app.dependency_overrides[get_db]` 存在时复用请求会话。
- **审计写失败只记日志、不抛错**（best-effort）：`except Exception: logger.exception("写入审计日志失败")`。

中间件注册顺序：`AuditTrailMiddleware` → `AccessLogMiddleware` → `RequestIDMiddleware`（Starlette 后加的在外层，实际执行序 RequestID → AccessLog → Audit → CORS）。

## 5. 内容审核流程

### 5.1 数据面回传与去重

`POST /internal/content-reviews` → `ContentReviewService.ingest()`：

去重键 **`request_id + stage + source_type`**（且未软删）。`request_id` 为空时**不去重**，每次都新增。返回 `(accepted, duplicated)`。

### 5.2 拦截项如何变成待人工审核

```
needs_review = action == "block" or risk_level in ("high", "critical")
review_status = "pending" if needs_review else "auto"
```

命中后调 `notifications.notify`：category `"security"`，level 为 `critical`（risk_level=critical）否则 `warning`，标题「内容审核需要人工处理」，`source_type="content_review"`，收件人 = `member_ids_with_permission("security:review:read")`。

⚠️ `member_ids_with_permission` 的 SQL **只按权限点 + Member.status='active' 过滤，没有 `organization_id` 条件** → 收件人列表可能跨组织。

### 5.3 人工处理

`POST /security/content-reviews/{review_id}/review`：仅 `pending` 可处理；写 `review_status` / `reviewer_id` / `reviewed_at`。**comment 不落库。**

## 6. 权限点码（逐字，`app/core/permissions.py`）

```
security:guardrail:read    查看护栏规则
security:guardrail:write   编辑护栏规则
security:review:read       查看内容审核
security:review:write      处理内容审核
security:data:read         查看数据合规策略
security:data:write        编辑数据合规策略
security:risk:read         查看风险报告
security:risk:write        编辑风险报告

audit:log:read             查看审计日志
audit:change:read          查看变更申请
audit:change:write         发起变更申请
audit:change:approve       审批变更申请
audit:change:apply         执行变更申请
```

角色：`auditor` 初始展开 `security:` / `audit:` / `observability:`，随后被过滤掉所有 `:write` 结尾以及 `audit:change:approve`、`audit:change:apply` → 审计员对两域纯只读。`org_admin` 含全部 `security:` / `audit:`（仅剔除 `org:organization:write`）。`operator` **不含** `security:` / `audit:` 任一权限点。`member` 只有 `overview:read`、`system:apikey:read`、`support:notification:read`。超管 `is_super_admin` 绕过。

## 7. 文档 vs 代码 —— 不要当成事实的差异

这一节的清单已合并到 [doc-code-divergences.md](./doc-code-divergences.md)，那里逐条写明「文档怎么说 / 代码实际怎么做 / 正文按哪个写」。**写这一域之前先查那份清单。**

## 8. 其他代码级事实

- `change_requests` 的 `draft` 状态无写入路径。
- `ContentReview.ingest` 里 `data["organization_id"] = item.get("organization_id")` —— 数据面可任意指定组织，跨租户写入审核记录。
- `_write_snapshot` 的目标查询不带租户条件。
- 护栏规则的「命中」完全由外部数据面判定；控制面不校验 `rule_type`/`action`/`severity`，也不解释 `pattern`。
- 审计中间件不记录 `/internal/*` 请求，数据面回传内容审核本身不在审计轨迹里。

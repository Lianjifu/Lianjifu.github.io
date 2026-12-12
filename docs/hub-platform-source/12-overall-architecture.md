# 模块 01 · 总体架构

> 管理中枢的代码长什么样：控制面与数据面怎么切、分层与依赖规则怎么定、十个业务域怎么划分、三十八张表各归哪个域、对外接口与错误码怎么约定、数据面通过什么契约拿配置回传用量。本篇是模块段的总纲，后面十篇逐域拆解。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 平台定位与边界 | 一句话定位、控制面与数据面的分工、明确移出的能力 | 3 节 |
| 2 | 控制面与数据面 | 两面各做什么、契约的两条硬约束、为什么不并进来 | 3 节 |
| 3 | 分层架构与依赖规则 | 四层结构、六条强制依赖规则、横切层职责 | 3 节 |
| 4 | 目录结构 | 后端目录与前端目录各承担什么 | 2 节 |
| 5 | 十个业务域 | 划分标准、域总表、域间依赖 | 3 节 |
| 6 | 三十八张表 | 通用混入、各域表清单、时间与时区约定 | 3 节 |
| 7 | API 规范与错误码 | 前缀与命名、分页、响应体、错误码体系 | 4 节 |
| 8 | 横切能力 | 异常、鉴权、权限点、多租户、中间件、变更管控 | 6 节 |
| 9 | 数据面契约 | 六个内部接口、幂等规则、物理隔离 | 3 节 |
| 10 | 不做的事与已知限制 | 刻意不管什么、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  API["api<br/>路由与鉴权声明"] --> SVC["service<br/>编排与事务边界"]
  SVC --> REPO["repository<br/>数据访问与租户隔离"]
  REPO --> MODEL["model<br/>38 张表"]
  SCHEMA["schemas<br/>输入输出契约"] --> SVC
  CORE["core<br/>零内部依赖"] -.-> API
  CORE -.-> SVC
  API --> INT["internal<br/>数据面专用"]
  API --> PUB["public<br/>登录页品牌"]
  MW["middleware<br/>请求 ID / 访问日志 / 审计"] --> API
```

## 1. 平台定位与边界

### 1.1 一句话定位

**DaHub 是企智搭全家族的 AI 网关控制面与统一治理底座**：对外收敛「所有 AI 能力调用」，对内统一治理组织、权限、额度、成本与合规。

这句话里有两个动作值得分开看。「对外收敛」说的是流量方向——所有模型调用都从这条通道走，别的入口一律不走。「对内统一治理」说的是配置方向——权限、额度、成本、合规的口径只有一份，不在各业务系统里各写一套。

### 1.2 控制面与数据面

| 面 | 职责 | 本仓库 |
| --- | --- | --- |
| 控制面 Control Plane | 管配置、策略、权限、额度、计量、审计、账单；产出配置快照 | 全部实现 |
| 数据面 Data Plane | 真实转发 token：路由、重试、降级、熔断、限流、缓存、护栏 | 独立仓库 |

两边之间只有一条契约：**控制面是策略的唯一写源，数据面只读配置快照、只写用量**。这条契约的措辞很讲究——它规定的是写权限的方向，不是数据流动的方向。数据面能把用量写回控制面，但它改不了任何一条策略。

### 1.3 明确移出的能力

有几类东西不归控制面管，而且是有意不归：

| 移出项 | 归属 |
| --- | --- |
| 智能体模板 / 组件库 | 应用构建平台 |
| 知识库建设（接入、清洗） | 知识库平台 |
| 插件与工具接入 | 工具 / 插件平台 |
| 应用市场（上下架、版本管理） | 应用市场 |
| 应用实体本身 | 中枢不感知应用 |
| 知识库实体本身 | 中枢不感知知识库 |
| 提示词模板存储 | 中枢最多保存「模板引用 ID」，不存模板内容 |

不移出会有两个连锁后果。**成本归因链因此是三级**（`API Key → 成员 → 组织`），中间没有应用这一层。**可路由的后端类型因此只有模型厂商一类**（`providers` 加 `provider_credentials`），向量库与知识库不在路由目标里，要接就得先在别的平台包成一个上游服务。

## 2. 控制面与数据面

### 2.1 两面各做什么

数据面做的是「快」的事：它要在毫秒级完成一次转发判断，所以那些需要在请求路径上做的规则——路由匹配、重试、熔断、限流、缓存、护栏——都长在数据面。

控制面做的是「准」的事：那些不需要在单次请求里完成、但必须保持口径一致的事——谁能调、调多少、单价多少、这次改动是谁批的——都长在控制面。

| 面 | 请求路径上做的事 | 不在请求路径上做的事 |
| --- | --- | --- |
| 数据面 | 匹配路由、重试降级、熔断、限流、缓存命中、护栏判定 | 记账、审批、告警求值、订阅巡检 |
| 控制面 | 权限校验、配置下发 | 路由策略配置、计价、额度扣减、审计、账单、告警 |

### 2.2 契约的两条硬约束

| 约束 | 内容 | 怎么落地 |
| --- | --- | --- |
| 数据面不得直连业务数据库 | 所有用量经 `/internal/usage` 回传 | 控制面是唯一写入方 |
| 内部接口物理隔离 | `/internal` 与业务路由分开鉴权 | 独立令牌，不出现在对外 OpenAPI 文档 |

第二条靠接口形态就能看出来：`/internal` 的路由用 `include_in_schema=False` 挂载，鉴权走单独的令牌头，与走 JWT 的业务路由是两条独立的链路。

### 2.3 为什么不并进来

| 账 | 具体表现 |
| --- | --- |
| 伸缩账 | 数据面要贴着业务流量伸缩，控制面不需要 |
| 故障账 | 数据面抖动会拖慢策略读取，策略读取又挡着恢复动作 |
| 安全账 | 数据面持有上游密钥并接收业务请求，控制面要被内网审计，信任边界不同 |

## 3. 分层架构与依赖规则

### 3.1 四层结构

```text
        ┌──────────────┐
        │     api      │  路由 / 参数解析 / HTTP 语义 / 鉴权声明
        └──────┬───────┘
               ↓
        ┌──────────────┐
        │   service    │  业务编排 / 事务边界 / 领域规则
        └──────┬───────┘
               ↓
        ┌──────────────┐
        │ repository   │  数据访问 / 查询封装 / 租户隔离
        └──────┬───────┘
               ↓
        ┌──────────────┐
        │    model     │  ORM 实体 / 表结构
        └──────┬───────┘
               ↓
        ┌──────────────┐
        │   schemas    │  横切契约（api 与 service 共用）
        └──────────────┘
```

### 3.2 六条强制依赖规则

| # | 规则 | 挡住了什么 |
| --- | --- | --- |
| 1 | 依赖方向严格单向向下，禁止反向 import | `models` 不得 import `service` |
| 2 | 事务边界在 service 层，repository 只 flush 不 commit | 半个事务提交 |
| 3 | 异常在 core 层统一定义，api 层不写业务 try/except | 同一类错误在不同端点返回不同形状 |
| 4 | 租户隔离在 repository 层，api 层不接受客户端传入组织 ID | 调用方自带组织 ID 越权 |
| 5 | model 层不写业务逻辑，只声明字段、约束、索引、关系 | 实体里长出查询逻辑 |
| 6 | 不跨域直接访问他域 repository，需协作走 service 间调用 | 域边界被穿透成隐式依赖 |

第 2 条是整个代码库能保持一致的关键。事务边界在 service，意味着一个业务动作涉及几张表就是几个 service 方法在同一个 `async with session.begin()` 里；而 repository 只 flush 不 commit，意味着 repository 永远不会「偷偷」提交半个业务动作。

### 3.3 横切层职责

| 目录 | 内容 | 允许依赖 |
| --- | --- | --- |
| `core/` | config / logging / exceptions / responses / pagination / security / permissions | 仅标准库 + 第三方，零内部依赖 |
| `db/` | base（混入）/ session / seed | models、core |
| `models/` | ORM 实体 | core 常量、db.base |
| `schemas/` | Pydantic 契约 | core 响应基类 |
| `repositories/` | 泛型 CRUD + 域仓储 | models、db.session |
| `services/` | 业务逻辑 | repositories、schemas、models |
| `api/` | 路由 + 依赖 | services、schemas、core |
| `middleware/` | 请求 ID、访问日志、审计留痕 | core |
| `common/` | 各实体的状态枚举 | 无 |

`core/` 保持零内部依赖是有意的：它让鉴权、加密、异常这类基础能力可以被单独测试，也能在别的项目里直接复用。鉴权依赖放在 `api/deps.py` 而不是 `core/`，正是为了守住这条线。

## 4. 目录结构

### 4.1 后端

| 目录 | 职责 |
| --- | --- |
| `app/api` | 路由、参数解析、鉴权声明（`v1/` 业务路由、`public.py` 公开只读接口、`internal.py` 数据面接口） |
| `app/services` | 业务编排、事务边界、领域规则 |
| `app/repositories` | 数据访问、租户隔离 |
| `app/models` | ORM 实体（38 张表，统一软删） |
| `app/schemas` | Pydantic 输入输出契约 |
| `app/core` | 配置、日志、异常、响应、分页、安全、权限、加密、时间、统计 |
| `app/db` | 基类与会话、种子数据 |
| `app/middleware` | 请求 ID、访问日志、审计留痕 |
| `app/common` | 各实体的状态枚举 |

`app/api/v1/crud.py` 是这里最特别的一个文件：它是一个**路由生成器**，标准资源不需要逐个手写 CRUD 路由，写一份 `CrudSpec` 描述符就能生成一整套端点。前端的资源描述符与它一一对应。

### 4.2 前端

```text
frontend/src/
├── api/        # axios 客户端（令牌存储、静默请求）+ 资源与公开接口封装
├── resources/  # ResourceDef 描述符：列、表单字段、权限点、专属动作
├── views/      # 38 个页面
├── components/ # CrudPage / ResourceTable / FormDialog / EmptyState / BrandMark…
├── layouts/    # DefaultLayout：玻璃顶栏 + 折叠侧边栏 + 账号菜单
├── stores/     # Pinia：auth / app（主题与折叠状态）
└── styles/     # 设计令牌与全局样式
```

前端的核心约定是：**新增一个标准资源只写一份 `ResourceDef` 描述符**，`CrudPage.vue` 负责渲染。这条约定对应后端的 `build_crud_router` 生成器——两端各有一份描述符，中间是标准 REST。

另一条约定是前端不重复后端规则：状态机、计价、限额、审批流转一律以后端返回为准。前端只负责把状态显示出来，不自己算「这笔能不能批」。

## 5. 十个业务域

### 5.1 划分标准

不用「功能罗列」式切分，判据是**变更原因 + 权限边界**：

> 域的边界不按功能清单划，按「谁会改它、为什么改」划。

按功能清单切会把「同一个动作的三个页面」切成三个域；按变更原因切会把「不同角色改的同一件事」混在一起。前者让权限配置碎，后者让责任不清。

### 5.2 域总表

| # | 域 | 路由前缀 | 变更原因 / 操作者 | 实体数 |
| --- | --- | --- | --- | --- |
| 1 | 概览 | `/overview` | 跨域只读聚合 | 1 |
| 2 | 模型资源 | `/catalog` | 接入新厂商 / 新模型上线 → 平台管理员 | 4 |
| 3 | 路由策略 | `/routing` | 流量调度策略调整 → 平台管理员 | 3 |
| 4 | 流量管控 | `/traffic` | 容量与成本控制 → 容量 / 财务负责人 | 4 |
| 5 | 观测与成本 | `/observability` | 观测口径 / 计费口径调整 | 3 |
| 6 | 安全合规 | `/security` | 安全策略与合规要求变化 → 安全负责人 | 4 |
| 7 | 变更与审计 | `/audit` | 操作管控与追溯要求 → 安全 / 内控 | 2 |
| 8 | 组织与账户 | `/org` | 组织结构与商务条款 | 10 |
| 9 | 平台设置 | `/system` | 平台级外观与通知配置 → 平台管理员 | 4 |
| 10 | 运营支持 | `/support` | 对外沟通与服务处理 → 客服 | 3 |
| | **合计** | | | **38** |

### 5.3 域间依赖

| 依赖 | 类型 | 说明 |
| --- | --- | --- |
| 模型资源 → 路由策略 → 流量管控 → 观测与成本 | 主链 | 能力供给到度量落账 |
| 安全合规 → 观测与成本 | 旁路 | 拦截结果进入用量链路 |
| 所有域 → 变更与审计 | 横切 | 写操作埋点 |
| 组织与账户 → 所有域 | 横切 | RBAC 鉴权 |
| 平台设置 → 概览 | 配置 | 告警规则与通知渠道 |

依赖关系无环，因此「谁可以调用谁」可以被静态检查。两个横切域都不产生反向依赖：变更与审计是记录方，组织与账户是授权方。概览只做跨域只读聚合，不写业务表。

## 6. 三十八张表

### 6.1 通用混入

所有业务表继承三组混入：

| 混入 | 字段 | 说明 |
| --- | --- | --- |
| `UUIDMixin` | `id: str` | UUID4 字符串（36 位），PG 与 SQLite 通用 |
| `TimestampMixin` | `created_at`、`updated_at` | timezone-aware |
| `TenantMixin` | `organization_id: str?` | 租户隔离键，平台级表为空 |

软删标记 `is_deleted` 直接声明在声明式基类上，所有表统一具备，仓储层据此过滤读取、以置位方式删除。

### 6.2 各域表清单

| 域 | 表 |
| --- | --- |
| 概览 | `alerts` |
| 模型资源 | `providers`、`provider_credentials`、`models`、`virtual_models` |
| 路由策略 | `routes`、`fallback_policies`、`gray_releases` |
| 流量管控 | `rate_limit_rules`、`quotas`、`cache_policies`、`gateway_instances` |
| 观测与成本 | `request_logs`、`usage_records`、`cost_records` |
| 安全合规 | `guardrail_rules`、`content_reviews`、`data_policies`、`risk_reports` |
| 变更与审计 | `audit_logs`、`change_requests` |
| 组织与账户 | `organizations`、`departments`、`members`、`roles`、`permissions`、`role_permissions`、`member_roles`、`plans`、`subscriptions`、`invoices` |
| 平台设置 | `brand_settings`、`notify_channels`、`alert_rules`、`api_keys` |
| 运营支持 | `announcements`、`tickets`、`notifications` |

### 6.3 时间与时区约定

SQLite 的 `DATETIME` 列不保存时区信息，写入时按 UTC 墙钟时间落库，读回来是 naive 的 `datetime`。所以应用层统一用 `datetime.now(UTC)` 生成时间，比较前用 `core/time.py` 的 `as_utc()` 把库里的 naive 值补上 UTC 时区。

直接拿 naive 值和 aware 值比较会抛 `TypeError`。额度重置判断与订阅到期判断都踩过这个坑，所以约定被写在架构文档里，而不是散落在每个调用点。

## 7. API 规范与错误码

### 7.1 前缀与命名

| 项 | 约定 |
| --- | --- |
| 前缀 | `/api/v1` |
| 资源名 | kebab-case |
| 组织 ID | 恒由服务端从会话推导，不出现在路径与请求体中 |
| 列表分页 | `?page=1&page_size=20&keyword=&sort=created_at:desc` |
| 创建 | 返回 `201` |
| 删除 | `DELETE` 置软删标记 |

### 7.2 统一响应体

```json
{ "code": 0, "message": "ok", "data": {}, "request_id": "b7f3..." }
```

```json
{ "code": 10400, "message": "路由规则不存在", "data": null, "request_id": "b7f3..." }
```

分页时 `data` 是 `{ "items": [], "total": 128, "page": 1, "page_size": 20 }`。`request_id` 出现在每一个响应里，排查问题时可以直接拿它去关联访问日志。

### 7.3 错误码体系

| 异常 | code | HTTP | 用途 |
| --- | --- | --- | --- |
| `ValidationError` | 10001 | 422 | 参数校验失败 |
| `BusinessError` | 10002 | 400 | 业务规则不满足 |
| `NotFoundError` | 10400 | 404 | 资源不存在（含跨租户访问） |
| `ConflictError` | 10409 | 409 | 资源状态冲突 |
| `RateLimitError` | 10429 | 429 | 请求过于频繁 |
| `ServiceUnavailableError` | 10503 | 503 | 服务暂不可用 |
| `UnauthorizedError` | 49001 | 401 | 未认证或凭证失效 |
| `PermissionDeniedError` | 49002 | 403 | 权限不足 |
| 其他未捕获异常 | 10000 | 500 | 服务内部错误（对外脱敏） |

错误码与 HTTP 状态码一一对应，定义在 `core/exceptions.py` 的异常类上。业务代码只抛异常，不直接写数字。

### 7.4 两处值得注意的处理

**唯一约束冲突被拦两次。** 常见唯一键（成员账号、套餐编码、路由名、密钥前缀）在 service 层前置查重并抛 `ConflictError`；即便漏查，落到 `IntegrityError` 的全局 handler 也是 409 而不是 500。

**跨租户访问返回 404 而不是 403。** 404 不泄露资源是否存在，403 会告诉调用方「这个东西存在，只是你没权限」。这个差别在多租户 SaaS 里是安全边界的一部分。

## 8. 横切能力

### 8.1 异常体系

`AppError(code, message, status_code, details)` 是所有业务异常的基类。`main.py` 统一注册 handler：`AppError` 走业务码；`RequestValidationError` 转 10001 并附带字段明细；`IntegrityError` 转 10409；未捕获异常转 10000 并对外脱敏。

api 层不写业务分支的 `try/except`，由全局 handler 统一转换。

### 8.2 鉴权链路

```text
login → JWT(HS256) {sub: member_id, org_id, jti, type: access|refresh}
     → deps.get_current_user  解析 + 查 member + 查角色 → 权限点集合
     → deps.require_permission("routing:route:write")  校验
```

`api_keys` 用于数据面与服务端调用网关，`members` 用于人操作平台，两者权限体系独立。`is_super_admin` 成员绕过权限校验。

### 8.3 权限点码表

权限点按业务域编码，一个动作一个码：

| 域 | 权限点数量 | 样例 |
| --- | --- | --- |
| 概览 | 2 | `overview:read`、`overview:alert:ack` |
| 模型资源 | 10 | `catalog:virtual:publish` |
| 路由策略 | 6 | `routing:route:write` |
| 流量管控 | 7 | `traffic:quota:write` |
| 观测与成本 | 4 | `observability:cost:read` |
| 安全合规 | 8 | `security:review:write` |
| 变更与审计 | 5 | `audit:change:approve` |
| 组织与账户 | 12 | `org:member:import` |
| 平台设置 | 9 | `system:apikey:rotate` |
| 运营支持 | 5 | `support:notification:read` |

合计 68 个权限点。角色是权限点的集合，五个内置角色覆盖不同职责：

| 角色 | scope | 权限范围 |
| --- | --- | --- |
| `platform_admin` 平台超管 | platform | 全部 |
| `org_admin` 组织管理员 | org | 除 `org:organization:*` 外全部 |
| `operator` 运营 | org | 概览 + 模型资源 + 路由策略 + 流量管控 + 观测 |
| `auditor` 审计员 | org | 安全合规（只读）+ 变更与审计（只读）+ 观测（只读） |
| `member` 普通成员 | org | `overview:read` + 自己的密钥管理 |

### 8.4 多租户隔离

`organization_id` 存在于除 `organizations`、`permissions` 与平台公共 `providers` / `models` 外的所有表。`BaseRepository` 构造时接收 `org_id`，`list` / `get` / `update` / `delete` 自动追加 `organization_id == org_id` 条件。

平台超管可以用 `org_id=None` 跨租户查询，这条路径只有超管可达。`providers` / `models` 的 `organization_id` 为空的行表示平台公共资源，所有租户可见。

### 8.5 中间件与日志

中间件的执行顺序是请求 ID → 访问日志 → 审计留痕 → CORS → 异常兜底。日志是 JSON 行格式，字段为 `ts / level / logger / msg / request_id / method / path / status_code / duration_ms / user_id`。

审计留痕由 `AuditTrailMiddleware` 负责：对所有业务写操作（POST / PUT / PATCH / DELETE）在成功后写一条 `audit_logs`。`action` 形如 `guardrail-rules.create`，由路径与 HTTP 方法推导；`resource_id` 取路径中的 36 位 UUID 段。

审计使用独立会话，业务事务回滚不影响审计记录的落库。中间件只记录状态码小于 400 的请求，失败的写操作不落行；前后值两列运行时也是空的。

### 8.6 变更管控

高危资源的修改可能直接影响线上流量，因此支持开启变更管控：

| 项 | 规则 |
| --- | --- |
| 配置项 | `CHANGE_APPROVAL_RESOURCES`，可取值 `route` / `quota` / `credential` / `apikey` |
| 默认值 | 四类全开，置空数组整体关闭 |
| 拦截范围 | 改与删被拒绝；新建始终允许 |
| 吊销豁免 | 凭证与密钥的删除不受管控 |

拦截点在通用 CRUD 路由生成器里，一处关卡覆盖所有走生成器的受管控资源。

## 9. 数据面契约

### 9.1 六个内部接口

| 接口 | 说明 |
| --- | --- |
| `GET /internal/gateway-config?version=` | 增量拉取配置快照（含上游密钥，仅内网可达） |
| `POST /internal/gateway-instances/{id}/heartbeat` | 实例心跳 |
| `POST /internal/usage` | 批量回传用量，幂等去重 |
| `POST /internal/content-reviews` | 批量回传内容审核结果，幂等去重 |
| `POST /internal/alert-evaluation` | 触发告警求值 |
| `POST /internal/subscription-check` | 订阅生命周期巡检 |

内部接口使用 `X-Gateway-Token` 头鉴权，不出现在对外 OpenAPI 文档中。定时任务类接口由调度器调用，控制面不自带调度器。

### 9.2 幂等规则

| 回传类型 | 去重键 |
| --- | --- |
| 用量 | `request_id` |
| 内容审核 | `request_id + stage + source_type` |

去重键的差异源于两者的粒度不同：用量是一次调用一行，审核是一次调用可能在输入与输出两侧各判一次，所以要再加上阶段与来源。

### 9.3 配置下行的模型

配置快照按组织打包，数据面按版本号增量拉取。快照里包含虚拟模型、路由、降级策略、限流规则、缓存策略、额度、护栏规则、厂商、模型与厂商凭证——厂商凭证这一段是**解密后的明文密钥**，靠内网可达与令牌头两道保护兜住。

版本号由六张参与下发的表（路由、虚拟模型、限流规则、额度、护栏规则、降级策略）的最后更新时间取最大值算出来。改模型目录、改厂商凭证、改缓存策略都不会推进版本号——数据面不会因为这些改动重新拉取。

这条链路的设计要点是**数据面永远不主动要全量**。全量拉取意味着每次策略变更都要把整套路由与额度推给所有实例，而增量拉取只推变化的部分。

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 应用与知识库的实体 | 应用构建平台、知识库平台 | 成本归因停在组织与成员两级 |
| 数据面的转发实现 | 独立的网关引擎仓库 | 配置下发有延迟窗口 |
| 阶梯价与缓存命中折扣 | 暂不实现 | 账目与量价脱钩，规则简单可验 |
| 多级会签审批 | 暂不实现 | 变更流程只有单级审批 |
| 指标汇总表与物化视图 | 暂不建立 | 数据量上去后聚合成本线性增长 |
| 提示词模板内容 | 应用平台或业务代码 | 中枢只存引用 ID |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 审计只覆盖成功的写操作 | 失败的写操作不落审计行 | 失败尝试要从应用日志查 |
| 审计不采集前后值 | `before` / `after` 两列运行时为空 | 变更前后对比要看变更申请表 |
| 变更申请不支持多级会签 | 审批只有通过与驳回两个结果 | 复杂的内控流程需要外部承接 |
| 计价只有线性规则 | 缓存命中与普通请求同价 | 无法反映量价关系 |
| 指标实时聚合 | 不建汇总表 | 数据量增大后查询变慢 |
| 竞品对标未完成 | 领域划分基于通行工程实践 | 字段表达能力粒度可能需要校准 |

# 模块 01 · 总体架构

> 管理中枢的代码长什么样：控制面与数据面在哪一刀切开、四层依赖各守什么规矩、十个业务域与三十八张表怎么归位、对外接口与错误码按什么约定发出去、数据面通过哪六个内部接口拉配置、回传用量。本篇是模块段的入口，后面十篇逐域拆开。

---

## 0. 目录

### 0.1 章节导航

| 序号 | 章节 | 这一章能拿来做什么 | 节数 |
| --- | --- | --- | ---: |
| 1 | 平台定位与边界 | 判断一个功能该不该放进中枢 | 3 |
| 2 | 控制面与数据面 | 看清哪一侧改配置、哪一侧跑流量 | 4 |
| 3 | 分层架构与依赖规则 | 改代码前知道能往哪一层写 | 3 |
| 4 | 目录结构 | 在陌生目录里定位一个功能 | 3 |
| 5 | 十个业务域 | 找到某个功能归属的域与对应篇目 | 4 |
| 6 | 三十八张表 | 查表名、查唯一约束、查租户列 | 4 |
| 7 | API 规范与错误码 | 对接接口时按同一份约定写 | 4 |
| 8 | 横切能力 | 排查鉴权、隔离、审计、变更管控 | 6 |
| 9 | 数据面契约 | 排查策略没生效、账没对上 | 4 |
| 10 | 不做的事与已知限制 | 判断当前实现能不能满足要求 | 3 |

```mermaid
flowchart TD
  M12["模块 01\n总体架构"]
  M12 --> CAP["能力与成本链路"]
  M12 --> GOV["治理与支撑链路"]
  CAP --> M13["模块 02\n模型资源"]
  CAP --> M14["模块 03\n路由策略"]
  CAP --> M15["模块 04\n流量管控"]
  CAP --> M16["模块 05\n观测与成本"]
  CAP --> M17["模块 06\n概览与告警"]
  GOV --> M18["模块 07\n安全合规"]
  GOV --> M19["模块 08\n变更与审计"]
  GOV --> M20["模块 09\n组织与账户"]
  GOV --> M21["模块 10\n平台设置"]
  GOV --> M22["模块 11\n运营支持"]
```

### 0.2 模块段的十篇怎么读

上面这张图把十篇分成两组。左半组是一条从接入到出账的链路：厂商与模型进来（13），调用落到哪条后端（14），流量怎么被限、被放、被缓存（15），调用怎么变成账（16），异常怎么变成告警（17）。右半组是横切在链路上的治理与支撑：内容与数据合规（18）、改动的前置关卡与事后留痕（19）、人和组织（20）、界面与凭据（21）、对外沟通与工单（22）。

排查线上问题时，先判断故障落在哪一组：调用没走到、走到了但路由错了、路由对了但被拦了、账对不上，往左半组查；改不动配置、看不到操作记录、权限不够，往右半组查。只读本篇能拿到全局地图，但每个域的字段与端点细节在各自那一篇，本篇不重复。

---

## 1. 平台定位与边界

### 1.1 这个平台在企业技术栈里的位置

管理中枢是 AI 网关的控制面。业务系统要调模型厂商，不再各自持有厂商密钥、自己写选路逻辑、自己记 token 数，而是把调用交给中枢的一条通道，由中枢决定这条调用走哪个后端、算谁的账、留谁的痕。

它在技术栈里占的那一层是这样的：

| 上游 | 中枢 | 下游 |
| --- | --- | --- |
| 业务系统与开发者（持 `api_keys`） | 路由、权限、额度、计量、审计 | 模型厂商（持 `provider_credentials`） |

判断一个功能该不该放进中枢，看它是否需要跨组织统一口径。「只对本组织有效、且口径只需要自己定」的东西留在业务侧；「换个组织就要重做一遍、且两边的算法必须一致」的东西才搬进来。权限点、单价算法、额度算法、成本归因都属于后者，界面配色不属于。

### 1.2 边界上被移走的东西

有几类能力是有意不放进中枢的：

| 移出项 | 归属方 | 中枢这边留什么 |
| --- | --- | --- |
| 智能体模板与组件库 | 应用构建平台 | 不感知 |
| 知识库的接入、清洗 | 知识库平台 | 不感知 |
| 插件与工具接入 | 工具 / 插件平台 | 不感知 |
| 应用市场的上下架与版本 | 应用市场 | 不感知 |
| 应用实体本身 | 应用构建平台 | 不感知 |
| 知识库实体本身 | 知识库平台 | 不感知 |
| 提示词模板内容 | 应用平台或业务代码 | 最多存一个模板引用 ID |

删掉提示词模板内容这一行时留下的痕迹值得留意：中枢里任何一张表都没有存放提示词正文的字段。业务侧要复用提示词，得自己在别处保存，中枢只负责记住「这次调用用的是哪个模板」的标识。

### 1.3 边界带来的两个连锁后果

移出应用与知识库，直接改掉了两件事。

成本归因链只有三级：`API Key → 成员 → 组织`。`request_logs` 表上有 `api_key_id`、`member_id`、`organization_id` 三个字段，中间没有应用这一层。想把成本归到某个应用上，得由业务侧自己按自己的调用约定打标，再在下游做归集。

可路由的后端类型只有模型厂商一类。路由目标落在 `routes.target_ids` 上，而 `target_ids` 指向的是 `models` 里的模型；向量库与知识库不在路由目标里，要接它们，得先在别的平台把它包成一个上游服务，再当作厂商登记进来。

这两条后果决定了后面十篇的能力上限：它们都能被追溯到这条边界，而不是实现取舍。

---

## 2. 控制面与数据面

### 2.1 两面各承担哪一段

数据面负责请求路径上的判断，控制面负责口径必须一致但不必在单次请求内完成的判断。

| 面 | 请求路径上做的事 | 请求路径之外做的事 |
| --- | --- | --- |
| 数据面 | 匹配路由、重试与降级、熔断、限流、缓存命中、护栏判定 | 记账、审批、告警求值、订阅巡检 |
| 控制面 | 权限校验、配置下发 | 路由策略配置、单价维护、额度扣减、审计留痕、账单出具、告警生成 |

分界线落在「快」与「准」上：一次转发要在毫秒级完成判断，所以规则得住在数据面；谁能调、调多少、单价多少、这次改动谁批的，这些不需要赶时间，但两套系统各算一套就会对不上，所以住在控制面。

### 2.2 契约只有一条

控制面是策略的唯一写源，数据面只读配置快照、只写用量。这句话规定的是写权限的方向，不是数据流动的方向。

| 谁 | 能写什么 | 不能写什么 |
| --- | --- | --- |
| 控制面 | 策略配置、用量记录、成本记录、告警、审计、变更申请 | — |
| 数据面 | 用量回传、内容审核结果回传、实例心跳 | 任何一条策略、任何一条账目 |

落到接口上有两条硬约束。数据面不得直连业务数据库，所有用量经 `POST /internal/usage` 回传，控制面是账目唯一的写入方。内部接口与业务路由物理隔离：`/internal` 用 `include_in_schema=False` 挂载，鉴权走独立的 `X-Gateway-Token` 头，不出现在对外 OpenAPI 文档里。

`/internal` 的六个接口与 `/api/v1` 的业务接口不共用鉴权链路——业务侧走 JWT，`/internal` 走令牌头，两条链路互不信任。

### 2.3 为什么不并进来

| 账 | 具体表现 |
| --- | --- |
| 伸缩账 | 数据面要贴着业务流量伸缩，控制面不需要跟着扩 |
| 故障账 | 数据面抖动会拖慢策略读取，策略读取又挡着恢复动作 |
| 安全账 | 数据面持有上游明文密钥并接收业务请求，控制面要被内网审计，信任边界不同 |

第三行是这道接口划分的真正理由。`GET /internal/gateway-config` 会把厂商凭证解密成明文下发，这个响应只该出现在内网。如果数据面和控制面是同一个进程、同一套鉴权，那份明文密钥的暴露面就跟着控制面的全部入口一起扩大。

### 2.4 一次完整握手长什么样

```mermaid
sequenceDiagram
  participant GW as 数据面实例
  participant CP as 控制面
  GW->>CP: GET /internal/gateway-config?version=42
  CP-->>GW: 该组织的路由、额度、限流、护栏与厂商明文密钥
  GW->>CP: POST /internal/usage（批量回传 token 与耗时）
  CP-->>GW: accepted 与 duplicated 计数
  GW->>CP: POST /internal/gateway-instances/{id}/heartbeat
  CP-->>GW: 实例已登记
  CP->>CP: 外部调度器触发 /internal/alert-evaluation
```

图里第二行是关键：数据面拿到的是解密后的明文密钥，不是一个可以自己去厂商换取令牌的引用。这也是为什么 `/internal` 的鉴权令牌和可达性都按内网级要求对待。

---

## 3. 分层架构与依赖规则

### 3.1 四层结构

```mermaid
flowchart TD
  API["api\n路由与参数解析"]
  SVC["service\n业务编排与事务边界"]
  REPO["repository\n数据访问与租户隔离"]
  MODEL["model\n38 张表"]
  SCH["schemas\n输入输出契约"]
  CORE["core\n零内部依赖"]
  API --> SVC
  SVC --> REPO
  REPO --> MODEL
  SCH --> API
  SCH --> SVC
  CORE -.-> API
  CORE -.-> SVC
```

一次请求从 `api` 进：`api` 层只负责解析参数、挂权限声明、拼 HTTP 语义，不写业务分支；`service` 层拿到的是已经校验过的入参，负责编排与开事务；`repository` 层负责拼查询与租户条件；`model` 层只声明字段与关系。

### 3.2 六条强制依赖规则

| # | 规则 | 挡住的情况 |
| --- | --- | --- |
| 1 | 依赖方向严格单向向下，禁止反向 import | `models` 里 import `service` |
| 2 | 事务边界在 service，repository 只 flush 不 commit | repository 偷偷提交半个业务动作 |
| 3 | 异常在 core 定义，api 层不写业务 try/except | 同一类错误在不同端点返回不同形状 |
| 4 | 租户隔离在 repository，api 层不接受客户端传入的组织 ID | 调用方自带组织 ID 越权 |
| 5 | model 层只声明字段、约束、索引与关系 | 实体里长出查询逻辑 |
| 6 | 不跨域直接访问他域 repository，协作走 service 间调用 | 域边界被穿透成隐式依赖 |

第 2 条是整库口径一致的关键。一个业务动作涉及几张表，就是几个 service 方法在同一个 `async with session.begin()` 里；repository 只 flush 不 commit，所以永远不会出现「前两张表已经落库、第三张表回滚了」这种状态。

第 4 条决定了越权请求长什么样：客户端传什么组织 ID 都没有用，条件是在 repository 拼查询时按会话里的 `org_id` 追加的。带组织 ID 的请求体字段会被忽略或拒绝。

### 3.3 横切目录各能依赖什么

| 目录 | 内容 | 允许依赖 |
| --- | --- | --- |
| `core/` | config、logging、exceptions、responses、pagination、security、permissions、crypto、time、stats | 仅标准库与第三方，零内部依赖 |
| `db/` | base（混入）、session、seed | models、core |
| `models/` | ORM 实体 | core 常量、`db.base` |
| `schemas/` | Pydantic 契约 | core 的响应基类 |
| `repositories/` | 泛型 CRUD 与域仓储 | models、`db.session` |
| `services/` | 业务逻辑 | repositories、schemas、models |
| `api/` | 路由与依赖注入 | services、schemas、core |
| `middleware/` | 请求 ID、访问日志、审计留痕 | core |
| `common/` | 各实体的状态枚举 | 无 |

`core/` 保持零内部依赖是有意的设计：它让鉴权、加密、异常这些基础能力能被单独测试，也能被别的项目直接搬走。鉴权相关的依赖注入放在 `api/deps.py` 而不是 `core/`，正是为了守住这条线——一旦 `core` 依赖上 `api`，整个分层就塌成一张网。

---

## 4. 目录结构

### 4.1 后端十个目录

| 目录 | 职责 |
| --- | --- |
| `app/api` | 路由、参数解析、鉴权声明；`v1/` 业务路由、`public.py` 公开只读、`internal.py` 数据面接口 |
| `app/services` | 业务编排、事务边界、领域规则 |
| `app/repositories` | 数据访问、租户隔离、关键词与排序 |
| `app/models` | ORM 实体，38 张表，统一软删 |
| `app/schemas` | Pydantic 输入输出契约 |
| `app/core` | 配置、日志、异常、响应、分页、安全、权限、加密、时间、统计 |
| `app/db` | 基类混入、会话、种子数据 |
| `app/middleware` | 请求 ID、访问日志、审计留痕 |
| `app/common` | 各实体的状态枚举 |
| `app/main.py` | 应用装配：中间件、异常 handler、路由注册、生命周期 |

`app/api/v1/` 下按域分成 11 个文件（`overview`、`catalog`、`routing`、`traffic`、`observability`、`security`、`audit`、`org`、`system`、`support` 加 `auth`），另有一份 `crud.py` 提供生成器。`router.py` 负责把各域路由汇总进一个 `api_router`，`main.py` 再用 `prefix=settings.api_prefix` 挂到 `/api/v1` 上。

### 4.2 `crud.py` 这个路由生成器

标准资源不需要逐个手写 CRUD 路由。写一份 `CrudSpec` 描述符，生成器统一产出五个端点：

| 方法 | 路径 | 挂的权限 |
| --- | --- | --- |
| GET | `""` | `spec.read_permission` |
| GET | `/{item_id}` | `spec.read_permission` |
| POST | `""` | `spec.write_permission`，返回 201 |
| PUT | `/{item_id}` | `spec.write_permission` |
| DELETE | `/{item_id}` | `spec.write_permission` |

域特有操作不走生成器，手写路由：厂商凭证的 `verify`、虚拟模型的 `publish`、灰度发布的 `status`、额度的 `usage`、成员的四类动作、密钥的 `rotate`、工单的 `assign` 与 `resolve`、发票的 `issue` 与 `void`、告警的 `ack` 与 `silence`、变更申请的四个流转动作。

这个生成器顺带承载了两件全局的事：读接口挂读权限点、写接口挂写权限点，`is_super_admin` 的旁路在这里生效；变更管控的关卡也在这里，一处判断覆盖所有走生成器的受管控资源。新增一个标准资源只需要补一份 `CrudSpec`，不必再写五个函数。

### 4.3 前端：一份描述符管一个资源

```text
frontend/src/
├── api/        # axios 客户端（令牌存储、静默请求）、资源与公开接口封装
├── resources/  # ResourceDef 描述符：列、表单字段、权限点、专属动作
├── views/      # 页面
├── components/ # CrudPage / ResourceTable / FormDialog / EmptyState / BrandMark…
├── layouts/    # DefaultLayout：玻璃顶栏 + 折叠侧边栏 + 账号菜单
├── stores/     # Pinia：auth / app（主题与折叠状态）
└── styles/     # 设计令牌与全局样式
```

`views/` 下有 39 个非组件 `.vue`，其中 38 个是控制台页面，第 39 个是登录页。页面按域分目录，与后端的十个域一一对应：`catalog/` 四个、`routing/` 三个、`traffic/` 四个、`observability/` 四个、`security/` 四个、`audit/` 两个、`org/` 八个、`system/` 四个、`support/` 三个、`overview/` 两个。

前端的核心约定：新增一个标准资源只写一份 `ResourceDef` 描述符，页面由 `CrudPage.vue` 渲染。这条约定与后端的 `build_crud_router` 是对称的——两端各有一份描述符，中间是标准 REST。

另一条约定是前端不重复后端规则。状态机、计价、限额、审批流转一律以后端返回为准；前端把状态显示出来，不自己判断「这笔能不能批」。改状态机的代码因此只需要改后端一处。

---

## 5. 十个业务域

### 5.1 划分判据

域的边界按「谁会改它、为什么改」划，不按功能清单划。按功能清单切，同一个动作会散在三个页面里；按变更原因切，不同角色改的同一件事会落进同一个域，责任就清楚了。判据落在两处：变更原因（谁改）与权限边界（这个域配哪一组权限点）。

[业务 01 · 管理中枢的定位](/2026/12/23/hub-01-product-positioning/)第 6 章给的是这套判据本身，以及十个域的总览表；那一章回答「十个域为什么这样切」。本节给的是完整总表——每个域的路由前缀、表数、权限点数与它对应的模块篇目，是查表用的。

### 5.2 域总表

| # | 域 | 路由前缀 | 变更原因与操作者 | 表数 | 权限点数 |
| --- | --- | --- | --- | ---: | ---: |
| 1 | 概览 | `/overview` | 跨域只读聚合 | 1 | 2 |
| 2 | 模型资源 | `/catalog` | 接入新厂商、新模型上线，平台管理员 | 4 | 10 |
| 3 | 路由策略 | `/routing` | 流量调度策略调整，平台管理员 | 3 | 6 |
| 4 | 流量管控 | `/traffic` | 容量与成本控制，容量与财务负责人 | 4 | 7 |
| 5 | 观测与成本 | `/observability` | 观测口径与计费口径调整 | 3 | 4 |
| 6 | 安全合规 | `/security` | 安全策略与合规要求变化，安全负责人 | 4 | 8 |
| 7 | 变更与审计 | `/audit` | 操作管控与追溯要求，安全与内控 | 2 | 5 |
| 8 | 组织与账户 | `/org` | 组织结构与商务条款 | 10 | 12 |
| 9 | 平台设置 | `/system` | 平台级外观与通知配置，平台管理员 | 4 | 9 |
| 10 | 运营支持 | `/support` | 对外沟通与服务处理，客服 | 3 | 5 |
| | **合计** | | | **38** | **68** |

权限点数合计 68，是 `app/core/permissions.py` 里 `_PERMISSION_ROWS` 的条数，也是 `permissions` 表的种子条数。表数合计 38，与下一章的清单一一对应。

### 5.3 域之间谁调谁

| 依赖 | 类型 | 说明 |
| --- | --- | --- |
| 模型资源 → 路由策略 → 流量管控 → 观测与成本 | 主链 | 能力供给到度量落账 |
| 安全合规 → 观测与成本 | 旁路 | 拦截结果进入用量链路 |
| 所有域 → 变更与审计 | 横切 | 写操作埋点 |
| 组织与账户 → 所有域 | 横切 | RBAC 鉴权 |
| 平台设置 → 概览 | 配置 | 告警规则与通知渠道 |

这五条构成了全部的跨域调用方向，图是无环的，所以「谁可以调用谁」可以被静态检查。两个横切域都不产生反向依赖：变更与审计是记录方，组织与账户是授权方。概览只做跨域只读聚合，除了 `alerts` 表上的确认与静默状态之外不写任何业务表。

### 5.4 每个域对应模块段的哪一篇

| 域 | 模块篇 | 那一篇讲什么 |
| --- | --- | --- |
| 模型资源 | [模块 02 · 模型资源](/2026/12/26/hub-13-catalog/) | 厂商、凭证、模型目录、虚拟模型四张表 |
| 路由策略 | [模块 03 · 路由策略](/2026/12/26/hub-14-routing/) | 路由规则、降级策略、灰度发布三张表 |
| 流量管控 | [模块 04 · 流量管控](/2026/12/26/hub-15-traffic/) | 限流规则、算力额度、缓存策略、网关实例四张表 |
| 观测与成本 | [模块 05 · 观测与成本](/2026/12/26/hub-16-observability/) | 调用明细、用量记录、成本记录三张账本 |
| 概览 | [模块 06 · 概览与告警](/2026/12/27/hub-17-overview-and-alerts/) | 告警实例与跨域聚合面板 |
| 安全合规 | [模块 07 · 安全合规](/2026/12/27/hub-18-security/) | 护栏规则、内容审核、数据策略、风险报告 |
| 变更与审计 | [模块 08 · 变更与审计](/2026/12/27/hub-19-audit/) | 审计日志与变更申请 |
| 组织与账户 | [模块 09 · 组织与账户](/2026/12/27/hub-20-organization-and-account/) | 组织、部门、成员、角色、权限、套餐、订阅、发票 |
| 平台设置 | [模块 10 · 平台设置](/2026/12/27/hub-21-platform-settings/) | 品牌定制、通知渠道、告警规则、开放平台密钥 |
| 运营支持 | [模块 11 · 运营支持](/2026/12/27/hub-22-operations-support/) | 公告、工单、站内通知 |

十个域对应模块 02 到 11，一篇一个域，没有多余的域，也没有哪个域拆成两篇。

---

## 6. 三十八张表

### 6.1 三组混入与软删

所有业务表都继承三组混入：

| 混入 | 字段 | 说明 |
| --- | --- | --- |
| `UUIDMixin` | `id: str` | UUID4 字符串，36 位 |
| `TimestampMixin` | `created_at`、`updated_at` | timezone-aware |
| `TenantMixin` | `organization_id: str?` | 租户隔离键，平台级表为空 |

软删标记 `is_deleted` 直接声明在声明式基类上，所有表统一具备。删除操作只把它置为 `True`，不物理删；列表与查询自动过滤掉已置位的行。

### 6.2 表清单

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

`organizations` 是租户根表，`permissions` 是权限点码表，两者没有租户列——它们是全域共享的字典表。

### 6.3 数据库级唯一的字段

有九个字段带数据库级唯一约束，是并发写入时真正兜得住的那一层：

| 表 | 字段 | 作用 |
| --- | --- | --- |
| `providers` | `code` | 厂商编码 |
| `organizations` | `code` | 组织编码 |
| `members` | `username` | 登录账号 |
| `permissions` | `code` | 权限点码 |
| `plans` | `code` | 套餐编码 |
| `invoices` | `invoice_no` | 发票号 |
| `tickets` | `ticket_no` | 工单号，`TK` + 年月日 + 6 位十六进制 |
| `gateway_instances` | `instance_id` | 数据面实例标识 |
| `request_logs` | `request_id` | 幂等去重键 |

`request_logs.request_id` 是唯一约束，不只是索引。数据面回传用量时，跨批次重复的 `request_id` 会被去重并计入 `duplicated`；同一批次里出现两条相同 `request_id`，会撞唯一约束导致整批失败。批量回传的实现细节见[模块 05 · 观测与成本](/2026/12/26/hub-16-observability/)。

### 6.4 时间与时区

SQLite 的 `DATETIME` 列不保存时区信息。写入时按 UTC 墙钟时间落库，读回来是 naive 的 `datetime`。应用层统一用 `datetime.now(UTC)` 生成时间，比较前用 `core/time.py` 的 `as_utc()` 给库里的 naive 值补上 UTC 时区。

直接拿 naive 值和 aware 值比较会抛 `TypeError`。额度重置判断与订阅到期判断都踩过这个坑，所以约定写在 `core/time.py` 一处，而不是散落在每个调用点。

---

## 7. API 规范与错误码

### 7.1 前缀、命名与端点形状

| 项 | 约定 |
| --- | --- |
| 前缀 | `/api/v1` |
| 资源名 | kebab-case |
| 组织 ID | 恒由服务端从会话推导，不出现在路径与请求体里 |
| 列表参数 | `page=1`、`page_size=20`、`keyword=`、`sort=created_at:desc` |
| 创建返回 | 201 |
| 删除 | `DELETE` 置软删标记，不物理删 |
| 健康检查 | `GET /health`，返回统一包络 |

`/api/v1/public/brand` 与 `/api/v1/public/demo-accounts` 不需要鉴权，前者给登录页取品牌信息，后者只在开发环境返回演示账号列表。

### 7.2 分页、搜索与排序

列表端点的分页参数由 `PageParams` 统一约束：`page` 从 1 起，`page_size` 默认 20、上限 200，`keyword` 可空，`sort` 格式为 `字段:asc|desc`。

搜索走 repository 层的 `_apply_keyword`：只对资源自己声明的 `search_fields` 做 `ilike %kw%` 的多字段 OR。写一个字段名进去就能被搜到，不需要额外实现。排序字段必须真实存在，否则抛 `ValidationError("不支持的排序字段：…")`，而不是静默忽略。

有一处例外要知道：算力额度不支持关键词搜索，`QuotaService.search_fields` 是空元组。列表能翻页能排序，但搜不了。

### 7.3 响应包络

```json
{ "code": 0, "message": "ok", "data": {}, "request_id": "b7f3..." }
```

分页时 `data` 是 `{"items": [], "total": 128, "page": 1, "page_size": 20}`。`request_id` 出现在每一个响应里，包括错误响应；拿它去关联访问日志，能把一次请求的完整链路串起来。

### 7.4 错误码

| 异常 | code | HTTP | 用途 |
| --- | --- | --- | --- |
| 未捕获异常 | 10000 | 500 | 服务内部错误，对外脱敏 |
| `ValidationError` | 10001 | 422 | 参数校验失败 |
| `BusinessError` | 10002 | 400 | 业务规则不满足 |
| `NotFoundError` | 10400 | 404 | 资源不存在，含跨租户访问 |
| `ConflictError` | 10409 | 409 | 资源状态冲突 |
| `RateLimitError` | 10429 | 429 | 请求过于频繁 |
| `ServiceUnavailableError` | 10503 | 503 | 服务暂不可用 |
| `UnauthorizedError` | 49001 | 401 | 未认证或凭证失效 |
| `PermissionDeniedError` | 49002 | 403 | 权限不足 |

路由级 HTTP 异常也走同一套包络，`main.py` 里有一张映射表：`400→10002`、`401→49001`、`403→49002`、`404→10400`、`405→10405`、`409→10409`、`429→10429`、`503→10503`。框架默认的 `{"detail": ...}` 被换掉，前端按统一结构解析时不会拿到空文案。

错误码与 HTTP 状态码一一对应，定义在 `core/exceptions.py` 的异常类上。业务代码只抛异常，不直接写数字。

---

## 8. 横切能力

### 8.1 异常与全局 handler

`AppError(code, message, status_code, details)` 是所有业务异常的基类。`main.py` 注册了五个 handler：`AppError` 走业务码；`RequestValidationError` 转 10001 并附带字段明细；`IntegrityError` 转 10409；Starlette 的 HTTP 异常按映射表转码；未捕获异常转 10000，对外只回一句「服务内部错误」。

api 层不写业务分支的 `try/except`，由全局 handler 统一转换。

### 8.2 鉴权链路

```text
login → JWT(HS256) {sub: member_id, org_id, jti, type: access|refresh}
     → deps.get_current_user  解析令牌 + 查成员 + 展开角色
     → deps.require_permission("routing:route:write")  校验权限点
```

访问令牌默认 60 分钟过期，刷新令牌默认 7 天，两者靠 `type` 字段区分，`decode_token` 会校验期望的 `type`。

两套身份互不相通：`members` 供人登录控制台，`api_keys` 供业务系统与数据面调用通道。密钥表里 `key_hash` 存 SHA-256 哈希，`key_prefix` 存明文前 11 位（含 `dh_`），明文本身只在创建与轮换时返回一次。`is_super_admin` 成员绕过权限校验。

### 8.3 权限点与内置角色

权限点按业务域编码，一个动作一个码，格式是 `域:对象:动作`，动作只有 `read` 与 `write` 两类，另有少量专属动作码（`catalog:credential:verify`、`catalog:virtual:publish`、`audit:change:approve`、`audit:change:apply`、`system:apikey:rotate`、`org:member:invite`、`org:member:import`、`overview:alert:ack`）。

五个内置角色是权限点的不同打包方式：

| 角色 | scope | 权限范围 |
| --- | --- | --- |
| `platform_admin` 平台超管 | platform | 全部 68 条 |
| `org_admin` 组织管理员 | org | 除 `org:organization:write` 外的全部 |
| `operator` 运营 | org | `overview:`、`catalog:`、`routing:`、`traffic:`、`observability:` 前缀展开；不含 `security:` 与 `audit:` 任一权限点 |
| `auditor` 审计员 | org | `security:`、`audit:`、`observability:` 展开，再剔除所有 `:write` 结尾以及 `audit:change:approve`、`audit:change:apply` |
| `member` 普通成员 | org | `overview:read`、`system:apikey:read`、`support:notification:read` |

运营角色拿不到 `security:` 和 `audit:` 是有意的：它能改路由和额度，但改不了合规策略，也读不到审计日志。审计员反过来，跨 `security:` 与 `audit:` 两域但只读。角色为什么切在 `security:` 与 `audit:` 之间，要看权限点的编码方式与展开规则，那部分在 [业务 04 · 租户与权限模型](/2026/12/23/hub-04-tenancy-and-rbac/) 里。

### 8.4 租户隔离

`organization_id` 存在于除 `organizations`、`permissions` 与平台公共的 `providers` / `models` 之外的所有表。`BaseRepository` 构造时接收 `org_id`，`list` / `get` / `update` / `delete` 自动追加 `organization_id == org_id`。

`PublicScopedRepository` 在此之上多一个 `or_(organization_id == org, organization_id IS NULL)`，让 `organization_id` 为空的平台公共行对所有租户可见。这类公共行只能由种子产生——没有任何 API 能创建它，`BaseRepository.create` 总是填入操作者所属的组织。

超管可以用 `org_id=None` 跨租户查询，这条路径只有超管可达。跨租户访问返回 404 而不是 403：404 不泄露资源是否存在，403 会告诉调用方「这个东西在，只是你没权限」。代价是排查时得知道资源确实存在，才能想到去查租户。

### 8.5 中间件与审计留痕

中间件的注册顺序与执行顺序相反，最外层是 `RequestIDMiddleware`，往里是 `AccessLogMiddleware`，再往里是 `AuditTrailMiddleware`，CORS 由框架的 `CORSMiddleware` 处理。访问日志是 JSON 行格式，字段有 `ts`、`level`、`logger`、`msg`、`request_id`、`method`、`path`、`status_code`、`duration_ms`、`user_id`。

`AuditTrailMiddleware` 对所有 POST / PUT / PATCH / DELETE 请求在成功后写一条 `audit_logs`。`action` 由路径与 HTTP 方法推导，形如 `guardrail-rules.create`；`resource_id` 取路径里的 36 位 UUID 段。

三件事要知道：审计只覆盖状态码小于 400 的请求，失败的写操作不落行；`before` 与 `after` 两列运行时恒为 `NULL`；审计使用独立会话，业务事务回滚不影响落库，写审计失败也只记日志不抛错。审计的完整边界见[模块 08 · 变更与审计](/2026/12/27/hub-19-audit/)。

### 8.6 变更管控

四类资源默认受管控，改动要先过申请：

| 项 | 规则 |
| --- | --- |
| 配置项 | `CHANGE_APPROVAL_RESOURCES`，取值 `route` / `quota` / `credential` / `apikey` |
| 默认值 | 四类全开，置成空数组整体关闭 |
| 拦截范围 | 改与删被拒绝；新建始终允许 |
| 删除豁免 | 厂商凭证与开放平台密钥的删除（吊销）不受管控 |

拦截点在通用 CRUD 路由生成器里，一处关卡覆盖所有走生成器的受管控资源。`route` 与 `quota` 的删除也受管控，凭证与密钥的删除只放行这两类例外。审批流程与快照回滚见[业务 11 · 变更管控与审计追溯](/2026/12/25/hub-11-change-control-and-audit/)。

---

## 9. 数据面契约

### 9.1 六个内部接口

| 接口 | 说明 |
| --- | --- |
| `GET /internal/gateway-config?version=&organization_id=` | 增量拉取配置快照，含厂商凭证解密后的明文密钥 |
| `POST /internal/usage` | 批量回传用量，做幂等去重、成本计算与额度扣减，返回 `{accepted, duplicated}` |
| `POST /internal/content-reviews` | 批量回传内容审核结果，去重键 `request_id + stage + source_type` |
| `POST /internal/alert-evaluation?organization_id=` | 触发告警求值，返回 `{created, alerts}` |
| `POST /internal/subscription-check` | 订阅生命周期巡检 |
| `POST /internal/gateway-instances/{instance_id}/heartbeat` | 实例心跳，实例不存在时自动创建 |

六个接口全部走 `X-Gateway-Token` 头鉴权，不出现在对外 OpenAPI 文档里。控制面不自带调度器，`alert-evaluation` 与 `subscription-check` 这类定时任务由外部调度器调用。

### 9.2 配置快照与版本号

快照按组织打包，数据面按版本号增量拉取。版本号取六张参与下发表的 `max(updated_at)`：路由、虚拟模型、限流规则、算力额度、护栏规则、降级策略。

这个口径有一条容易被忽略的后果：改模型目录、改厂商凭证、改缓存策略都不会推进版本号，数据面不会因为这些改动重新拉取配置。凭证改了而版本号没动，数据面就一直用旧密钥调用上游，直到下一次这六张表里有东西被改。

快照内容包含厂商、模型、厂商凭证、虚拟模型、路由、降级策略、限流规则、缓存策略、额度与护栏规则。厂商凭证这一段是解密后的明文。

### 9.3 幂等规则

| 回传类型 | 去重键 | 重复投递的处理 |
| --- | --- | --- |
| 用量 | `request_id` | 跨批次重复会被去重，计入 `duplicated` |
| 内容审核 | `request_id + stage + source_type` | 同上 |

用量去重键只有 `request_id`，因为一次调用一行。审核要多带阶段与来源，因为同一次调用可能在输入与输出两侧各判一次。跨批次幂等成立，同一批次内出现重复 `request_id` 会撞唯一约束导致整批 500。

### 9.4 数据面能做什么、不能做什么

| 数据面可以 | 数据面不可以 |
| --- | --- |
| 拉配置快照，按版本号增量 | 改路由、改额度、改限流、改护栏 |
| 回传用量与耗时 | 写成本记录、写告警、写审计 |
| 回传内容审核判定结果 | 审批变更申请 |
| 登记心跳、维护自身实例状态 | 决定某条额度要不要放行 |

一句话判断排查方向：策略类问题先查控制面配置与版本号，流量与账目类问题先查数据面的回传内容与时序。

---

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 应用与知识库的实体 | 应用构建平台、知识库平台 | 成本归因停在组织与成员两级 |
| 数据面的转发实现 | 独立的网关引擎 | 配置下发存在延迟窗口 |
| 阶梯价与缓存命中折扣 | 暂不实现 | 账目与量价脱钩，规则简单可验 |
| 多级会签审批 | 暂不实现 | 变更流程只有单级审批 |
| 指标汇总表与物化视图 | 暂不建立 | 数据量上去后聚合成本线性增长 |
| 提示词模板内容 | 应用平台或业务代码 | 中枢只存引用 ID |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 审计只覆盖成功的写操作 | 失败的写操作不落审计行 | 失败尝试要从应用日志查 |
| 审计不采集前后值 | `before` / `after` 运行时为空 | 变更前后对比要看变更申请表 |
| 变更申请不支持多级会签 | 审批只有通过与驳回两个结果 | 复杂内控流程需要外部承接 |
| 计价只有线性规则 | 缓存命中与普通请求同价 | 无法反映量价关系 |
| 指标实时聚合 | 不建汇总表 | 数据量增大后查询变慢 |
| 竞品对标未完成 | 领域划分基于通行工程实践 | 字段表达能力粒度可能需要校准 |

### 10.3 几处反直觉的实现

控制面里有几处「看起来管着、实际不执行」的地方，接需求时要按实际行为对齐：

| 看起来的能力 | 实际行为 |
| --- | --- |
| 算力额度拦超限 | 控制面只累加 `used_value`，从不比较 `limit_value`，`used_value` 可以无限超过上限；拦截在数据面 |
| 护栏规则拦风险 | 判定完全在数据面，控制面连 `rule_type`、`action`、`severity` 的合法性都不校验 |
| 数据合规策略执行脱敏与留存 | 纯登记元数据，不自动脱敏、不自动备份、不自动过期删除，也不在配置快照里 |
| 风险报告自动生成 | 没有生成动作，只能手工创建，`generated_by` 只能取 `system` |
| 变更管控拦下高危改动 | 只拦改与删，创建始终放行 |
| 告警自动恢复 | `resolved_at` 在告警链路中从不写入 |
| 静默期内不再重复告警 | 只按指纹去重，且 `silenced` 状态不参与去重 |

这七条在各自的模块篇里都有完整说明，本篇只做索引。选型时按上表的实际行为判断能不能满足合规与内控要求，别按上游 README 的措辞估工作量。

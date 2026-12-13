# 模块 13 · 身份链路实现

> 身份链路要保证三件事：请求带着什么身份进来、这个身份限定了哪些数据、凭据错了在哪一步被挡住。这一篇讲认证中间件、租户守卫与 JWT / 接口密钥三条路径，以及隔离为什么要在 ORM 层强制执行。

---

## 1. 引言：一次工具调用的身份从哪来

### 1.1 三个必须先答的问题

智能体调一次工具，审计流水里至少要能填出三栏：谁发起的、作用在哪个工作区的数据上、成本记给谁。任何一栏空着，事后追查就断在同一个地方。

登录只回答了第一栏的一半。用户登录之后，平台还要知道这次动作属于哪个租户、哪个工作区，以及这个用户在那个工作区里是什么角色。这三件事不解决，工具调用要么没法授权，要么授权了也没法追责。

### 1.2 凭据错了不能等到查库才发现

最省事的写法是在每个仓储方法里检查一次租户。看起来直接，实际把安全判断散进了几十个方法：新增一个查询忘记加条件，跨租户数据就漏出去；某个后台任务没有请求上下文，条件又该不该加，每个方法都要重新想一遍。

身份链路的第一个目标是把判断收在入口。请求进来时解析一次，后面所有代码从上下文取，不再各自校验。

### 1.3 上下文变量会跨请求串

异步服务里，上下文变量跟着任务走。一个请求结束后不复位，下一个请求可能读到上一个请求的租户标识。这类串租户不会稳定复现，往往在并发升高后才出现，排查时看到的是「偶尔查到别人的数据」。

链路要处理的第三个问题是复位。绑定和复位必须成对出现，并且复位要放在异常也会经过的位置。引言留下的问题是：这三件事分别落在哪几个文件上，隔离靠什么机制做到「不靠人记」？

## 2. 方案瓶颈：三种常见写法各自的漏洞

### 2.1 每个仓储手写租户条件

手写条件的可靠性取决于写代码的人当天是否记得。代码评审能拦住大部分遗漏，拦不住三类情况：老代码改造时漏改、新同事不熟悉约定、后台任务与请求路径共用仓储。

更麻烦的是，手写条件无法表达「这条查询本来就不该带租户」。有些系统级查询需要跨租户，这时又要加一个例外分支。例外一多，条件本身的可信度就没了。

### 2.2 租户标识从请求头取

客户端在请求头里带 `X-Tenant-Id`，服务端照着查库，看起来比解析令牌简单。问题在于请求头是客户端可控的：任何人把这一栏改成别的租户，服务端就替他去查别人的数据。

租户与工作区必须来自服务端签发的令牌声明。请求头可以用来传追踪标识这类无权限含义的值，不能用来传身份。

### 2.3 无身份时直接拒绝所有请求

另一种极端是中间件遇到无效令牌就返回 401。健康检查、登录接口这些公开端点也要经过中间件，为了放行它们，中间件里得维护一份公开端点清单，每加一个端点改一次中间件。

把「解析身份」和「要求身份」混在中间件里，还会让鉴权位置变得模糊：有的路由在中间件拦，有的在依赖里拦，排查一次 401 要读两处代码。

## 3. 架构破局：入口解析一次，隔离下沉到 ORM

### 3.1 中间件只做三件事

认证中间件在 `backend/libs/auth/src/qzdap_auth/middleware.py`，是一个纯 ASGI 中间件，实现 `scope`、`receive`、`send` 三参数约定。它在一个请求里做三件事：

| 动作 | 落点 |
| --- | --- |
| 绑定追踪标识 | 上下文变量 `bind_trace_id_token`，请求头没有就用生成的 |
| 校验令牌并取主体 | `get_principal(self.verifier, auth)` |
| 把租户与工作区绑到会话 | `bind_tenant_to_session(ap.tenant_id)` |

校验通过后，主体信息、租户标识、工作区标识、追踪标识一起写进请求状态对象。后面所有能力域从状态里取，不再各自解析令牌。

```mermaid
flowchart LR
    REQ["请求进入"] --> MW["认证中间件"]
    MW --> V["校验令牌"]
    V -->|有效| BIND["绑定租户 / 工作区 / 追踪标识"]
    V -->|无效| PASS["放行 · 交给路由决定"]
    BIND --> SCOPE["ORM 自动过滤租户条件"]
    PASS --> ROUTE["路由依赖判 401"]
    ROUTE -.->|"不会走到这一步"| SCOPE
    SCOPE --> BIZ["能力域 · 从上下文取身份"]
```

两条路径在进入业务之前就分开：有效的那条带上租户条件，无效的那条在路由依赖处被挡住。虚线表示无效请求不会误伤租户过滤——没有绑定租户时过滤条件不成立，请求也走不到查库那一步。

### 3.2 无效令牌放行，由路由决定要不要身份

中间件对无效令牌的处理是放行，不返回 401：

```python
except AuthenticationError:
    # No valid JWT — let the route decide (public healthz
    # endpoints stay reachable; protected routes will raise
    # 401 via `require_authenticated`).
    tenant_token = None
```

这样做有三层理由。

健康检查等公开端点要能通。中间件一律拒绝的话，公开端点清单就得写在中间件里，每加一个端点改一次。鉴权位置要单一：中间件只解析身份，要不要身份由路由上的 `require_authenticated` 依赖决定。租户过滤不能在没有身份时误伤：令牌无效时 `tenant_token` 为空，ORM 过滤不生效，请求会在路由依赖处被 401 掉。

### 3.3 上下文变量是租户隔离的唯一入口

租户隔离集中在 `backend/libs/persistence/src/qzdap_persistence/tenant_guard.py`。文件头写明它是「永不出现跨租户查询」的唯一执行点。

核心是一个上下文变量：

```python
tenant_id_var: ContextVar[UUID | None] = ContextVar("qzdap_tenant_id", default=None)
```

配套三个函数：绑定、复位、显式断言。业务代码不直接读写这个变量，只通过这三个函数。

### 3.4 ORM 钩子在 SQL 编译前追加条件

过滤不靠每个查询手写，靠 SQLAlchemy 的 `with_loader_criteria`。实现方式是给 ORM 类加一个标记基类 `TenantScopedLoader`，把过滤条件挂在 SQL 编译前的钩子上；ORM 类通过继承 `qzdap_persistence.base` 里的 `TenantScopedMixin` 启用。

凡是继承了这个混入的表，任何查询都会自动带上租户条件。写查询时不需要想这件事，也就不可能忘记。这比在每个仓储方法里手写条件可靠，后者依赖人不忘，前者依赖框架。

### 3.5 显式断言补上自动过滤够不着的地方

有些场合知道目标租户标识，比如跨租户的管理操作，或者调用方指定租户的入口。这时用一个显式断言：

```python
def assert_tenant_scope(tenant_id: UUID) -> None:
    bound = current_tenant_id()
    if bound is not None and bound != tenant_id:
        raise ForbiddenError("cross-tenant access attempted",
                             code=ErrorCode.TENANT_DENIED.value)
```

判断里的 `bound is not None` 是有意的：没有绑定租户时不报错。部分后台任务不在请求上下文里运行，没有请求级租户，隔离靠别的方式保证。

## 4. 拆解：令牌、密钥与请求头

### 4.1 签发与校验分两个类

令牌实现分两个类：`JWTIssuer` 负责签发，`JWTVerifier` 负责校验。默认算法 HS256，对称签名，签发方与校验方共享同一个密钥。载荷带租户标识、工作区标识、主体标识与过期时间。

过期令牌被翻译成一个带错误码的认证异常：

```python
except ExpiredSignatureError:
    raise AuthenticationError("token expired", code=ErrorCode.TOKEN_EXPIRED.value)
```

### 4.2 开发密钥不能配非对称算法

`JWTConfig` 的初始化里有一条校验：

```python
if self.algorithm != "HS256" and self.secret.startswith("dev-"):
    raise ...("Refusing to use a dev-prefixed secret with a non-HS256 algorithm.")
```

带 `dev-` 前缀的是仓库里的开发默认值。这条校验防一个具体的配置事故：有人把算法改成 RS256 或 EdDSA，密钥没换，签名方式与预期不符，令牌要么验不过、要么能被伪造。

### 4.3 接口密钥只存自描述摘要

接口密钥走 argon2id，存储格式是一个自描述的字符串：

```text
argon2id$v=19$m=...,t=...,p=...$<salt>$<hash>
```

实现类是 `ApiKeyHasher`，默认参数是时间成本 3、内存成本 64 MB、并行度 4。

自描述格式让参数可以随记录演进：将来把内存成本提到 128 MB，老记录里存着旧参数，校验时按记录里的参数走，不需要迁移。校验用 argon2 的常量时间比较，摘要不匹配与其它异常都返回 `False`，不向外泄露是哪一步失败。明文只在签发的那一次响应里返回，库里没有。

### 4.4 请求头只读两项，租户来自令牌

中间件的文件头注释列了四个请求头：

```text
Authorization: Bearer <jwt>
X-Tenant-Id:    <uuid>
X-Workspace-Id: <uuid>  (optional)
X-Trace-Id:     <id>     (optional — falls back to generated)
```

实现里只从请求头读 `authorization` 与 `x-trace-id`。租户与工作区来自令牌里的声明，不来自请求头。请求头是客户端可控的，令牌声明是服务端签发的；租户如果来自请求头，任何人都能声称自己是别的租户。工作区同理，客户端不能在请求里改。

```mermaid
flowchart LR
    H["请求头 · authorization / x-trace-id"] --> MW["认证中间件"]
    T["令牌声明 · tenant / workspace / subject"] --> MW
    MW --> CTX["请求状态 · 主体 / 租户 / 工作区 / 追踪标识"]
    CTX --> ORM["ORM 租户过滤"]
```

### 4.5 上下文在 finally 里复位

绑定用的是上下文变量，重置放在 `finally`：

```python
finally:
    if tenant_token is not None:
        reset_tenant_to_session(tenant_token)
    reset_trace_id(trace_token)
```

复位放在 `finally` 而不是正常路径末尾，意味着请求抛异常时也会复位。上下文变量跨请求泄漏的后果是下一个请求读到上一个请求的租户标识，这类错误在低并发时几乎不出现。

## 5. 拆解：身份域的数据与端点

### 5.1 七张表

| 表 | 职责 | 关键列 |
| --- | --- | --- |
| `tenants` | 租户 | id / name / status |
| `workspaces` | 工作区 | id / tenant_id / name / status |
| `users` | 用户 | id / tenant_id / email / password_hash / metadata(JSONB) / status |
| `user_workspaces` | 成员关系 | user_id / workspace_id / role |
| `api_keys` | 接口密钥 | user_id / key_hash / revoked_at |
| `workspace_invitations` | 成员邀请 | workspace_id / token / status |
| `identity_control_audit` | 控制面审计 | actor_id / action / payload |

`user_workspaces` 承载角色标注，是「一个人在不同工作区有不同角色」的数据基础。

### 5.2 四个聚合根都不可变

领域层有四个聚合根：`Tenant`、`Workspace`、`User`、`APIKey`。都是不可变数据类，带状态迁移方法；迁移返回新对象，而不是原地修改。这样「对象在某一时刻是什么」可以被确定地表达，审计记录指向的状态不会在事后被改掉。

模块门面是 `IdentityService`，聚合建租户、注册用户、建工作区、签发与吊销密钥、登录这些用例。

### 5.3 组织属性收敛成一个端口

用户记录上的 `metadata` 字段里放着部门、标签、角色。`adapter/persistence` 里的 `IdentityUserDirectory` 把这些自由格式字段收敛成一个 `UserAttributes` 端口。

收敛的意义是让上层不依赖存储形状。以后部门信息换成独立表，`UserAttributes` 的形状不变，上层不动。收敛本身不解决按部门过滤的问题——过滤仍然发生在应用层，读出来的数据量没有减少。

### 5.4 端点分成领域接口与产品接口

| 前缀 | 用途 |
| --- | --- |
| `/v1/identity/*` | 登录、建租户、注册、当前用户、密钥签发与吊销、工作区查询 |
| `/api/*` | 账号设置读写、工作区成员与邀请、首页洞察、控制面审计 |

前一组是身份域自己的接口，后一组是挂在平台路由上的对外接口。两组走同一个门面，路由前缀不同：前者是领域接口，后者是产品接口。

## 6. 落地反思：隔离成立了，边界还有缝

### 6.1 三处待收口

**成员关系读取取首条。** `adapter/persistence/repositories.py:154` 留有一个待办：同一用户匹配多条成员关系时取第一条，而不是报错。读路径没有做防御。

**首页洞察跨模块直查。** `GET /api/home/insights` 直接查了对话运行时的 `session_turns` 表（`adapter/http/account_router.py:419`）。这是模块间只走事件与端口的约定被打破的地方。只读，影响面小，但它说明约定在实现便利面前会被绕开。

**路由里的权限辅助是占位。** `adapter/http/router.py:54-58` 的 `_require_actor` 与 `_require_admin` 是占位实现，靠组合根的依赖覆盖替换成真正的实现。

### 6.2 标记基类的陷阱写进代码而不是脑子

`TenantScopedLoader` 的文档字符串里有一段专门的说明：

> Intentionally has no class attributes: subclasses supply their own `tenant_id` mapped column (via `TenantScopedMixin`), and a class-level `tenant_id: UUID | None = None` here would collide with SQLAlchemy's mapper and silently shadow the real column.

如果标记基类上写一个 `tenant_id = None` 的类属性，SQLAlchemy 的映射器会把它当成一个已映射的列，真实的那一列被静默遮蔽。查询拿 `None` 去比对，所有行都匹配不上，而且不报错。这类坑的说明只能写进代码，靠代码审查记住不现实。

### 6.3 这条链路真正守住的东西

身份链路的价值不在「能登录」，在**把隔离变成默认行为**。租户条件由 ORM 钩子追加，业务代码没有机会忘记；身份只在入口解析一次，后面取的是同一份上下文；凭据只存摘要，数据库被读走也拿不到可直接使用的密钥。

代价是链路变长，排查时要多读一层。某个请求莫名 401，可能来自中间件放行后的路由依赖；某条查询返回空，可能是租户上下文没有绑定。这些都不是缺陷，是隔离下沉之后必须理解的路径。

模型凭据的加密与主密钥解析在模块 14，智能体工厂的发布门禁在模块 15。

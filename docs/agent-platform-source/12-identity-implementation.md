# 模块 12 · 身份链路实现

> 身份链路要保证三件事：请求带着什么身份进来、这个身份限定了哪些数据、进来的凭据对不对。这一篇讲这三件事分别落在哪几个文件上，以及隔离是怎么在 ORM 层被强制执行的。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 请求进入时 | 认证中间件做的三件事 · 无效凭据为什么不当场拒绝 · 上下文的复位 | 3 节 |
| 2 | 租户隔离 | 上下文变量 · ORM 层自动过滤 · 标记类的陷阱 · 显式断言 | 4 节 |
| 3 | 令牌与密钥 | 签发校验 · 开发密钥与算法的约束 · 接口密钥的摘要格式 | 3 节 |
| 4 | 身份域的数据 | 七张表 · 聚合根与状态迁移 · 组织属性的收敛 | 3 节 |
| 5 | 已知问题 | 三处待收口的地方 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart LR
    A["1 请求进入时"] --> B["2 租户隔离"]
    B --> C["3 令牌与密钥"]
    C --> D["4 身份域的数据"]
    D --> E["5 已知问题"]
```

---

## 1. 请求进入时

### 1.1 中间件做三件事

认证中间件在 `backend/libs/auth/src/qzdap_auth/middleware.py`，是一个纯 ASGI 中间件，实现 ASGI 的三参数调用约定（`scope`、`receive`、`send`）。

它在一个请求里做三件事：

| 动作 | 落点 |
| --- | --- |
| 绑定追踪标识 | 上下文变量 `bind_trace_id_token`，请求头没有就用生成的 |
| 校验令牌并取主体 | `get_principal(self.verifier, auth)` |
| 把租户与工作区绑到会话 | `bind_tenant_to_session(ap.tenant_id)` |

校验通过之后，主体信息、租户标识、工作区标识、追踪标识一起写进请求状态对象。后面所有能力域从状态里取，不再各自解析令牌。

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

两条路径都通向业务之前就分开了：有效的那条带上租户条件，无效的那条在路由依赖处被挡住。中间那段虚线是「无效凭据不会误伤租户过滤」的原因——没有绑定租户时，过滤条件不成立，但请求也走不到查库那一步。


### 1.2 无效凭据不直接拒绝

中间件对无效令牌的处理是**放行**，而不是返回 401：

```python
except AuthenticationError:
    # No valid JWT — let the route decide (public healthz
    # endpoints stay reachable; protected routes will raise
    # 401 via `require_authenticated`).
    tenant_token = None
```

这么处理有三层理由。

**第一，健康检查等公开端点要能通。** 中间件如果一律拒绝，就得在中间件里维护一份公开端点清单，每加一个公开端点就要改中间件。

**第二，鉴权位置要单一。** 中间件只负责解析身份，要不要身份由路由决定。路由上挂 `require_authenticated` 依赖，就是需要身份的地方。

**第三，租户过滤不能在没有身份时误伤。** 令牌无效时 `tenant_token` 保持为空，ORM 层的租户过滤不生效。这看着像个漏洞，实际上请求会在路由依赖处被 401 掉，走不到查库那一步。

### 1.3 上下文在 finally 里复位

绑定用的是上下文变量，重置放在 `finally` 里：

```python
finally:
    if tenant_token is not None:
        reset_tenant_to_session(tenant_token)
    reset_trace_id(trace_token)
```

这一段的作用是防止**上下文变量跨请求泄漏**。上下文变量在异步任务里跟着任务走，一个请求结束后如果不复位，下一个请求可能读到上一个请求的租户标识。

复位放在 `finally` 而不是正常路径末尾，意味着请求抛异常时也会复位。

### 1.4 请求头与令牌的关系

中间件的文件头注释列了四个请求头：

```
Authorization: Bearer <jwt>
X-Tenant-Id:    <uuid>
X-Workspace-Id: <uuid>  (optional)
X-Trace-Id:     <id>     (optional — falls back to generated)
```

但实现里，中间件只从请求头读 `authorization` 与 `x-trace-id` 两项。**租户与工作区来自令牌里的声明**，不是来自请求头。

这是安全上的关键差别：请求头是客户端可控的，令牌里的声明是服务端签发的。租户如果来自请求头，任何人都能声称自己是别的租户。

工作区标识同理——它由令牌携带，客户端不能在请求里改。

## 2. 租户隔离

### 2.1 上下文变量是唯一入口

租户隔离的实现集中在 `backend/libs/persistence/src/qzdap_persistence/tenant_guard.py`。文件头写明它是「永不出现跨租户查询」的唯一执行点。

核心是一个上下文变量：

```python
tenant_id_var: ContextVar[UUID | None] = ContextVar("qzdap_tenant_id", default=None)
```

配套三个函数：绑定、复位、显式断言。

### 2.2 ORM 层自动追加过滤

过滤不靠每个查询手写条件，靠 SQLAlchemy 的机制。

实现方式是给 ORM 类加一个**标记基类** `TenantScopedLoader`，再通过 `with_loader_criteria` 把过滤条件挂上去，钩子在 SQL 编译前触发。ORM 类通过继承 `qzdap_persistence.base` 里的 `TenantScopedMixin` 来启用。

效果是：凡是继承了这个混入的表，**任何查询**都会自动带上租户条件。写查询时不需要想这件事，也就不可能忘记。

这比在每个仓储方法里手写租户条件可靠得多——后者依赖人不忘，前者依赖框架。

### 2.3 标记类为什么不能有类属性

`TenantScopedLoader` 的文档字符串里有一段专门的说明：

> Intentionally has no class attributes: subclasses supply their own `tenant_id` mapped column (via `TenantScopedMixin`), and a class-level `tenant_id: UUID | None = None` here would collide with SQLAlchemy's mapper and silently shadow the real column.

这句话的意思是：如果这个标记基类上写一个 `tenant_id = None` 的类属性，SQLAlchemy 的映射器会把它当成一个已映射的列，**真实的那一列被静默遮蔽**。查询会拿 `None` 去比对，所有行都匹配不上。

这个坑的特点是**不报错**。所以这里选择把说明写进代码，而不是靠代码审查记住。

### 2.4 显式断言

除了自动过滤，还有一个显式断言函数：

```python
def assert_tenant_scope(tenant_id: UUID) -> None:
    bound = current_tenant_id()
    if bound is not None and bound != tenant_id:
        raise ForbiddenError("cross-tenant access attempted",
                             code=ErrorCode.TENANT_DENIED.value)
```

它用在**知道目标租户标识**的场合，比如跨租户的管理操作，或者由调用方指定租户的入口。

判断里的 `bound is not None` 值得注意：没有绑定租户时不报错。这是有意的——有些后台任务不在请求上下文里运行，它们没有请求级租户，隔离靠别的方式保证。

## 3. 令牌与密钥

### 3.1 签发与校验

令牌的实现分两个类：`JWTIssuer` 负责签发，`JWTVerifier` 负责校验。

默认算法是 HS256，对称签名——签发方与校验方共享同一个密钥。载荷里带租户标识、工作区标识、主体标识与过期时间。

过期令牌被翻译成一个带错误码的认证异常：

```python
except ExpiredSignatureError:
    raise AuthenticationError("token expired", code=ErrorCode.TOKEN_EXPIRED.value)
```

### 3.2 开发密钥与算法的约束

`JWTConfig` 的初始化里有一条校验：

```python
if self.algorithm != "HS256" and self.secret.startswith("dev-"):
    raise ...("Refusing to use a dev-prefixed secret with a non-HS256 algorithm.")
```

带 `dev-` 前缀的密钥是仓库里的开发默认值。配置校验拒绝把它用在非 HS256 算法上。

这条校验防的是一个具体的配置事故：有人把算法改成 RS256 或者 EdDSA，密钥没换，签名方式与预期不符，令牌要么验不过、要么能被伪造。

### 3.3 接口密钥的摘要格式

接口密钥走 argon2id，存储格式是一个自描述的字符串：

```text
argon2id$v=19$m=...,t=...,p=...$<salt>$<hash>
```

实现类是 `ApiKeyHasher`，默认参数是时间成本 3、内存成本 64 MB、并行度 4。

自描述格式的好处是**参数可以随记录一起演进**：将来把内存成本从 64 MB 提到 128 MB，老记录里存着旧参数，校验时按记录里的参数走，不需要迁移。

校验走 argon2 的常量时间比较。摘要不匹配与其它异常都返回 `False`，不向外泄露是哪一步失败。

明文只在签发的那一次响应里返回一次，库里没有。

## 4. 身份域的数据

### 4.1 七张表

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

### 4.2 聚合根与状态迁移

领域层有四个聚合根：`Tenant`、`Workspace`、`User`、`APIKey`。都是不可变数据类，带状态迁移方法。

模块门面是 `IdentityService`，聚合各个用例。用例包括建租户、注册用户、建工作区、签发与吊销密钥、登录。

聚合根不可变这一点和业务篇讲的一致：状态迁移返回新对象，而不是原地修改。这让「对象在某一时刻是什么」可以被确定地表达。

### 4.3 组织属性收敛成一个端口

用户记录上的 `metadata` 字段里放着部门、标签、角色。`adapter/persistence` 里有一个 `IdentityUserDirectory`，把这些自由格式的字段**收敛成一个 `UserAttributes` 端口**。

收敛的意义是让上层不依赖存储形状。以后部门信息换成独立表，`UserAttributes` 的形状不变，上层不动。

但收敛本身不解决按部门过滤的问题——过滤仍然发生在应用层，读出来的数据量没有减少。

### 4.4 端点分布

身份相关的端点分两组：

| 前缀 | 用途 |
| --- | --- |
| `/v1/identity/*` | 登录、建租户、注册、当前用户、密钥签发与吊销、工作区查询 |
| `/api/*` | 账号设置读写、工作区成员与邀请、首页洞察、控制面审计 |

前一组是身份域自己的接口，后一组是挂在平台路由上的对外接口。两者走同一个门面，但路由前缀不同——前者是领域接口，后者是产品接口。

## 5. 已知问题

### 5.1 三处待收口

**成员关系读取取首条。** `adapter/persistence/repositories.py:154` 留有一个待办：同一用户匹配多条成员关系时取第一条，而不是报错。读路径遇到多条匹配时直接取第一条，没有做校验。

**首页洞察跨模块直查。** `GET /api/home/insights` 直接查了对话运行时的 `session_turns` 表（`adapter/http/account_router.py:419`）。这是模块间只走事件与端口的约定被打破的地方，属于越层依赖。只读，影响面小，但它说明这条约定在实现便利面前会被绕开。

**路由里的权限辅助是占位。** `adapter/http/router.py:54-58` 的 `_require_actor` 与 `_require_admin` 是占位实现，靠组合根的依赖覆盖替换成真正的实现。

### 5.2 没覆盖的部分

这一篇只讲身份链路。令牌里工作区声明的完整载荷、邀请记录的状态机、成员列表接口的返回结构，需要直接读对应文件。

模型凭据的加密与主密钥解析在模块 13，智能体工厂的发布门禁在模块 14。

# 模块 09 · 组织与账户

> 组织与账户域管的是控制面里离「人」最近的一段：十张表分成组织结构、人员、授权、商务四组，部门靠物化路径成树，成员靠一次性初始口令入场，角色由权限点拼成，套餐订阅与发票三张表则把服务期与账期接到观测与成本域的账本上。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 十张表的四组划分、域的两个读写入口、控制台的八个页面 | 3 节 |
| 2 | 十张表的数据模型 | 三组表各自的字段、租户边界与状态枚举 | 3 节 |
| 3 | 组织与部门：物化路径怎么维护 | path 的形状与层数上限、建部门、移动部门 | 3 节 |
| 4 | 成员、邀请与批量导入 | 跨租户的唯一性、只返回一次的口令、没有整体事务的导入 | 4 节 |
| 5 | 角色与权限点 | 三张授权表、关联表、内置角色与权限点的展开方式 | 3 节 |
| 6 | 套餐、订阅与续费巡检 | 平台级套餐、订阅字段、巡检的两条分支、续费的算式 | 4 节 |
| 7 | 发票：金额从哪来 | 三个状态与两条动作、按用量汇总的五个步骤 | 3 节 |
| 8 | 接口清单与权限点 | 七个通用资源与十二个专属端点、十二个权限点 | 3 节 |
| 9 | 代码里那些不显然的事实 | 五处读代码才会知道的写法 | 5 节 |
| 10 | 不做的事与已知限制 | 刻意不管什么、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  C1["1 · 这个域管什么"] --> C2["2 · 十张表的数据模型"]
  C2 --> C3["3 · 物化路径怎么维护"]
  C3 --> C4["4 · 成员、邀请与批量导入"]
  C4 --> C5["5 · 角色与权限点"]
  C5 --> C6["6 · 套餐、订阅与续费巡检"]
  C6 --> C7["7 · 发票：金额从哪来"]
  C7 --> C8["8 · 接口清单与权限点"]
  C8 --> C9["9 · 不显然的事实"]
  C9 --> C10["10 · 不做的事与已知限制"]
  S["POST /internal/subscription-check"] --> C6
  S --> C7
  R["GET /api/v1/org/*"] --> C8
```

## 1. 这个域管什么

### 1.1 十张表分成四组

十张表按用途分成四组，每组回答一个不同层面的问题。

| 组 | 表 | 这组回答什么 |
| --- | --- | --- |
| 组织结构 | `organizations`、`departments` | 这个租户是谁，下面挂着哪些部门 |
| 人员 | `members` | 谁在控制台里操作 |
| 授权 | `roles`、`permissions`、`role_permissions`、`member_roles` | 每个人能做什么 |
| 商务 | `plans`、`subscriptions`、`invoices` | 这个租户订了什么、服务到什么时候、这段时间多少钱 |

四组之间靠外键相连：成员挂在部门上（`members.department_id` 指向 `departments.id`），成员经 `member_roles` 取到角色，角色经 `role_permissions` 取到权限点，订阅挂在套餐上（`subscriptions.plan_id` 指向 `plans.id`），发票挂在订阅上（`invoices.subscription_id` 指向 `subscriptions.id`）。

`organizations` 的位置与其它表相反——它不指向别的表，而是被别的表指向。租户根表只有一张。

### 1.2 域的两个读写入口

| 入口 | 形态 | 鉴权 | 谁来调 |
| --- | --- | --- | --- |
| `/api/v1/org/*` | 业务路由 | 成员 JWT + 权限点 | 控制台用户 |
| `POST /internal/subscription-check` | 内部路由 | `X-Gateway-Token` 头 | 外部调度器 |

域里只有这一个内部端点。订阅巡检挂在 `/internal` 而不是 `/api/v1/org/subscriptions` 下，原因在触发方式上：一次巡检要扫全部组织的订阅，它不是某个租户管理员对自己订阅的操作，而是平台级的定时动作。控制面自己不带调度器，端点由外部按周期调用。

除此之外，域里的每一次读写都来自控制台用户。

### 1.3 控制台的八个页面

前端在 `frontend/src/resources/org.ts` 里登记了八个资源描述符，每个描述符对应一个页面。

| 页面 | 资源路径 | 描述符 | 页面级动作 |
| --- | --- | --- | --- |
| 组织 | `/org/organizations` | `organizationsResource` | 无 |
| 部门 | `/org/departments` | `departmentsResource` | 无 |
| 成员 | `/org/members` | `membersResource` | 邀请成员、批量导入、禁用、启用、重置口令 |
| 角色 | `/org/roles` | `rolesResource` | 设置权限 |
| 权限点 | `/org/permissions` | `permissionsResource` | 只读 |
| 套餐 | `/org/plans` | `plansResource` | 无 |
| 订阅 | `/org/subscriptions` | `subscriptionsResource` | 续费 |
| 发票 | `/org/invoices` | `invoicesResource` | 按用量出账、开具、作废 |

描述符只声明「做什么」，弹窗长什么样由页面自己注册回调（`setOrgViewHooks`），描述符不反向依赖视图。两处按行隐藏：角色页对 `is_system` 为真的内置角色不显示「设置权限」，成员页对超管不显示「重置口令」。

## 2. 十张表的数据模型

### 2.1 租户根表与部门表

`organizations` 是租户根表，它自己没有 `organization_id` 列。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | String(128) | 组织名称 |
| `code` | String(64) | 组织编码，库级唯一 |
| `description` | Text? | 描述 |
| `status` | String(16) | 默认 `"active"` |
| `owner_member_id` | String(36)? | 拥有者的成员标识 |
| `contact_name` / `contact_email` | String(64)? / String(128)? | 联系人 |
| `settings` | JSON? | 扩展配置 |

`departments` 是租户内的结构表，字段少而关系密。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `parent_id` | String(36)? | 自引用外键，空表示顶级部门 |
| `name` / `code` | String(128) / String(64) | 名称与编码，编码没有唯一约束 |
| `path` | String(512)? | 物化路径，第 3 章展开 |
| `level` | Integer | 层级，顶级为 1 |
| `leader_member_id` | String(36)? | 负责人 |
| `sort_order` | Integer | 同级排序，默认 0 |
| `status` | String(16) | 默认 `"active"` |

十张表里有三张不带 `organization_id` 列：`organizations` 是租户根，`permissions` 是平台级的权限点码表，`plans` 是平台级的商品目录。仓储层判断要不要注入租户条件，看的就是模型上有没有这一列，因此这三张表本来就不参与过滤。

### 2.2 成员表与授权的三张表

`members` 是控制台的登录主体。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `username` | String(64) | 用户名，库级唯一 |
| `email` | String(255) | 邮箱 |
| `phone` | String(32)? | 手机号 |
| `password_hash` | String(255) | bcrypt 哈希，不是可解密的密文 |
| `display_name` | String(64) | 姓名 |
| `avatar_url` | String(512)? | 头像 |
| `department_id` | String(36)? | 所属部门 |
| `job_title` | String(64)? | 职位 |
| `status` | String(16) | 默认 `"active"` |
| `is_super_admin` | Boolean | 默认 `False` |
| `last_login_at` | DateTime(tz)? | 最近登录时间 |
| `login_fail_count` | Integer | 登录失败计数，默认 0 |
| `token_version` | Integer | 令牌版本，默认 0 |

授权这一组是三张表加两张关联表。`roles` 声明角色：`code`、`name`、`description`、`scope`（默认 `"org"`）与 `is_system`（默认 `False`），`organization_id` 为空表示平台内置角色。`permissions` 声明权限点：`code` 库级唯一，`name`、`module`（域前缀）、`description`。`role_permissions` 与 `member_roles` 是纯关联表，前者连接角色与权限点并带联合唯一约束 `uq_role_permission`，后者连接成员与角色并带 `uq_member_role`。

### 2.3 商务三张表

`plans` 登记平台在售的档位：`code` 库级唯一、`name`、`price_monthly` 与 `price_yearly`（默认 `0.0`）、`currency`（默认 `"CNY"`）、`included_tokens` 与 `included_requests`、`features`（JSON）、`is_default`、`sort_order`、`status`。

`subscriptions` 记录某个组织订了哪个档、服务到什么时候：`plan_id` 外键、`status`（默认 `"pending"`）、`billing_cycle`（默认 `"monthly"`）、`start_at` 与 `end_at`（都非空）、`auto_renew`（默认 `True`）、`renew_remind_days`（默认 `7`）。

`invoices` 是钱的那张表：`subscription_id` 外键、`invoice_no` 库级唯一、`amount` / `tax_amount` / `total_amount`（默认 `0.0`）、`currency`（默认 `"CNY"`）、`status`（默认 `"draft"`）、`period_start` 与 `period_end`、`issued_at`?、`paid_at`?、`pdf_url`?

状态字段的取值散在四个枚举类里，定义在 `app/common/enums.py`：组织是 `active` / `suspended` / `closed`，成员是 `active` / `disabled` / `pending`，订阅是 `pending` / `active` / `expired` / `canceled`，发票是 `draft` / `issued` / `paid` / `void` / `refunded`。模型层只存字符串，Schema 层用这些枚举做入参校验。`billing_cycle` 是个例外——它不是枚举，只是一个字符串字段，前端字典里给了「按月」与「按年」两项。

## 3. 组织与部门：物化路径怎么维护

### 3.1 path 的形状

物化路径把从根到自己的整条祖先链写成一个字符串，每个部门因此只存一行就能算出自己的位置。

```mermaid
flowchart TD
  ROOT["总部 · level 1\npath = /A/"] --> TECH["技术部 · level 2\npath = /A/B/"]
  ROOT --> MKT["市场部 · level 2\npath = /A/C/"]
  TECH --> FE["前端组 · level 3\npath = /A/B/D/"]
```

图里的 `A`、`B`、`C`、`D` 是各部门的标识，格式是 36 位的 UUID 字符串。路径以斜杠开头、以斜杠结尾，顶级部门的路径是 `/` 加上自己的标识。

字符串长度能算出层级上限：根路径 38 个字符，每深一层多 37 个，`String(512)` 装得下 13 层。层级再深就会被数据库截断，而服务层没有对 `path` 做长度校验。

`level` 与 `path` 是两份冗余信息：创建时 `level` 取父级加一，移动时也会重算，但 `path` 才是查子树时真正用得上的那一列——按前缀匹配一次就能取到整棵子树。

### 3.2 建部门

`DepartmentService.create_entity` 的顺序有四步。

| 步骤 | 动作 | 失败时 |
| --- | --- | --- |
| 1 | 有 `parent_id` 就取父部门 | 取不到抛 `NotFoundError("上级部门不存在")` |
| 2 | `level` 取父级 level 加一，无父级时为 1 | — |
| 3 | 事务内插入部门行 | — |
| 4 | 事务外调 `_refresh_path` 算路径并单独提交 | — |

第 4 步的实现在 `_refresh_path`：

```python
base = parent.path if parent and parent.path else "/"
entity.path = f"{base}{entity.id}/"
```

父部门的路径为空时按根处理，用 `/` 兜底。新部门先以空路径入库，再在事务外刷一次路径——两次提交之间存在一个短暂的空路径窗口，同时也会看到一次「部门已存在但没有 path」的中间态。

### 3.3 移动部门

`update_entity` 只在 `parent_id` 真的变了时才走移动这套逻辑。

| 步骤 | 动作 | 失败时 |
| --- | --- | --- |
| 1 | 取新的父部门 | 取不到抛 `NotFoundError("上级部门不存在")` |
| 2 | 环检测：新父级的 path 以本部门 path 开头 | 抛 `BusinessError("不能将部门移动到自己的子部门下")` |
| 3 | `level` 改成新父级的 level 加一 | — |
| 4 | 事务内更新行，事务外重写本部门的 path | — |

环检测用前缀比较而不是祖先集合：新父级的路径以本部门路径开头，就说明新父级落在本部门的子树里。这条判断有两个前提——新父级的 path 与本部门的 path 都非空，两个条件都满足才会执行比较。

重算的范围只有被移动的这一个部门。`_refresh_path` 只改 `entity.path` 这一列，服务里没有遍历子树的分支；除模型、Schema 与本服务之外，全仓库没有第二处改写部门路径的地方。因此子部门保留旧的路径前缀，移动之后按 path 前缀查子树会漏掉它们。

## 4. 成员、邀请与批量导入

### 4.1 用户名与邮箱的全局唯一

`members.username` 在库级已经是 unique，服务层还做了一次前置查重。

| 检查 | 条件 | 撞上时 |
| --- | --- | --- |
| `_username_taken` | `Member.username == username` | `ConflictError("用户名已存在")` |
| `_email_taken` | `Member.email == email`，更新时排除自身 | `ConflictError("邮箱已被占用")` |

两条检查都不带组织条件。`members` 表有 `organization_id` 列，仓储层会自动注入租户过滤，但这两处查重是服务层直接写的查询，绕过了仓储层。

全局唯一不是为了数据整洁。登录时 `_find_member` 用 `(Member.username == account) | (Member.email == account)` 全表查找，既不带组织条件也不带租户过滤，取第一条匹配。登录入口本身没有租户这一层，所以登录名必须在全平台范围内不重。

### 4.2 邀请：口令只返回一次

`POST /api/v1/org/members/invite` 要 `org:member:invite` 权限，成功返回 201。

| 步骤 | 动作 |
| --- | --- |
| 1 | `secrets.token_urlsafe(12)` 生成初始口令 |
| 2 | 用户名：请求体给了就用，没给就从邮箱前缀生成 |
| 3 | 走 `create_entity` 建账号，口令经 bcrypt 存成哈希 |
| 4 | 响应里带上成员信息与一个 `initial_password` 字段 |

明文口令只出现在这一次响应里。库里只有 bcrypt 哈希，平台没有重发机制，也没有「第一次登录强制改密」这一层，管理员拿到后要线下转交。

自动生成用户名的算法是：

```python
base = re.sub(r"[^a-zA-Z0-9_.-]", "", email.split("@")[0])[:24] or "member"
for _ in range(10):
    candidate = f"{base}{secrets.token_hex(3)}"
```

邮箱前缀里的非字母数字字符被剔除，截到 24 位；后缀是三个字节的十六进制，也就是 6 个字符。最多试十次，每次都撞上就抛 `ConflictError("无法生成唯一用户名")`。

### 4.3 批量导入：逐条提交

批量导入这条路的权限点是 `org:member:import`，请求体是一个 `members` 数组，每一项都按 `MemberCreate` 校验——用户名、邮箱、口令、姓名四项必填，口令长度 8 到 128。

`batch_import` 的实现是一个循环：

```python
for payload in members:
    created.append(await self.create_entity(payload))
```

每一项的 `create_entity` 自带 `async with transaction(self.session)`，也就是每一项单独提交一次，整批没有包在一个事务里。

后果有两个方向。第三项撞上用户名冲突时，前两项已经落库，接口以 409 结束，库里却留下了两行；反过来，响应体也不标注哪几项成功——抛异常时只有一条错误信息，成功时返回全部成员列表，调用方拿不到逐项的结果。

### 4.4 禁用、启用与重置口令

三个动作都是 `POST /api/v1/org/members/{id}/...`，权限点都是 `org:member:write`。

| 动作 | 端点后缀 | 改什么 |
| --- | --- | --- |
| 禁用 | `/disable` | `status` 置 `"disabled"` |
| 启用 | `/enable` | `status` 置 `"active"` |
| 重置口令 | `/reset-password` | `password_hash` 换成新口令的 bcrypt 哈希 |

禁用即时生效，不需要等已签发的令牌过期。`get_current_user` 每次请求都重新查成员行，看到 `status` 不是 `"active"` 就返回「账号不可用」。重置口令走的是另一条路：它替换哈希，但不改 `token_version`，所以改密之后此前签发的访问令牌仍然有效，直到令牌自然过期或成员登出。

## 5. 角色与权限点

### 5.1 授权链的四张表

授权这条链是四张表首尾相接：`permissions` 是码表，`roles` 是权限点的集合，`member_roles` 把成员挂到角色上，`role_permissions` 把角色挂到权限点上。

权限点表的内容来自 `app/core/permissions.py` 的 `PERMISSION_DEFINITIONS`，种子数据写库时逐条落表。每条权限点带一个 `module` 字段，值是域前缀（`org`、`routing`、`observability` 等），这个字段同时是前端分组的依据。

权限的解析发生在登录之后：`load_permissions(member_id)` 把 `Permission.code` 与 `MemberRole`、`RolePermission` 连起来查一遍，再 `distinct()` 去重，返回一个权限码集合。解析查询不带组织条件，也不看 `role.is_system`——内置角色与组织自有角色在解析时是同一种东西。

### 5.2 内置角色不可改权限

`set_permissions` 的第一件事是看角色是不是内置的：

```python
if role.is_system:
    raise BusinessError("内置角色不允许修改权限")
```

内置角色由种子数据写入，`is_system` 为真，`organization_id` 为空。平台一共五个：`platform_admin`（平台超管）、`org_admin`（组织管理员）、`operator`（运营）、`auditor`（审计员）、`member`（普通成员）。

角色列表 `list_roles` 返回本组织自有角色加上平台内置角色，判据是 `Role.organization_id == self.organization_id` 或者这一列为空。创建角色时可以在请求里带 `permission_ids`，`create_entity` 先查编码是否重复（撞上抛 `ConflictError("角色编码已存在")`），再在同一个事务里写角色行与它的关联行。

权限点的回显走 `role_permission_ids`，这个查询按 `Permission.module` 再按 `Permission.code` 排序；`list_permissions` 返回全量码表时用的是同一个排序。前端勾选列表的顺序与码表顺序因此一致，用户在弹窗里看到的排列和后端存下来的顺序对得上。

### 5.3 内置角色在本域的覆盖

内置角色的权限集合在 `app/core/permissions.py` 里按前缀展开，不是逐条列举。

| 角色 | 展开方式 | 本域 12 个权限点 |
| --- | --- | --- |
| `platform_admin` | 全部权限码 | 12 |
| `org_admin` | 展开十个域前缀，再剔除 `org:organization:write` | 11 |
| `operator` | 展开 `overview:`、`catalog:`、`routing:`、`traffic:`、`observability:` | 0 |
| `auditor` | 展开 `security:`、`audit:`、`observability:`，再剔除所有 `*:write` | 0 |
| `member` | 三条写死的码 | 0 |

`org_admin` 差的那一个权限点是 `org:organization:write`：它能读组织、能改部门与成员，但改不了组织本身。`auditor` 的剔除规则还会额外去掉 `audit:change:approve` 与 `audit:change:apply`，让它连审批都做不了。

## 6. 套餐、订阅与续费巡检

### 6.1 套餐是平台级数据

`plans` 表没有 `organization_id` 列，它登记的是平台在售的档位，价格与含多少 token、含多少次调用都写在行上。`PlanService` 把 `force_cross_tenant` 置为真，因此套餐的读写不受租户隔离约束。

套餐编码在库级唯一，服务层创建时还查一次重，撞上抛 `ConflictError(f"套餐编码 {code} 已存在")`。

### 6.2 订阅记录的字段

订阅是组织与套餐之间的那一层合同，记录服务期。

| 字段 | 取值 |
| --- | --- |
| `plan_id` | 指向 `plans.id` |
| `status` | `pending` / `active` / `expired` / `canceled`，默认 `pending` |
| `billing_cycle` | 默认 `"monthly"`，另一个取值是 `"yearly"` |
| `start_at` / `end_at` | 起止时间，都非空 |
| `auto_renew` | 默认 `True` |
| `renew_remind_days` | 提前多少天发提醒，默认 `7` |

### 6.3 巡检的两条分支

`POST /internal/subscription-check` 触发 `SubscriptionService.check_renewals`。它先取全部 `status == "active"` 且未软删的订阅，查询不带组织条件，一次覆盖所有租户。

对每一条订阅有两条分支。

| 条件 | 动作 | 通知 |
| --- | --- | --- |
| `end_at <= now` | `status` 置 `"expired"` | 一条 `category="subscription"`、`level="warning"` 的站内通知 |
| `days_left <= renew_remind_days` 且未到期 | 不改状态 | 一条 `category="subscription"`、`level="info"` 的续费提醒 |

`days_left` 是 `(end_at - now).days`，取整后与 `renew_remind_days` 比较。比较之前 `end_at` 要先经 `as_utc()` 补上时区——库里读回来的是 naive 的 UTC 墙钟时间，直接和 aware 的当前时间比会抛 `TypeError`。

提醒的去重靠一次计数查询：条件是这个组织、`category` 为 `"subscription"`、`source_id` 等于这条订阅的标识、未软删。查到了就跳过这条订阅。收件人由 `member_ids_with_permission("org:billing:write")` 选出，巡检结束返回 `{"expired": n, "reminded": n}`。

### 6.4 续费只动两个时间

`renew(entity_id, months=None)` 的算式很短。

| 步骤 | 动作 | 取不到时 |
| --- | --- | --- |
| 1 | 取订阅 | `NotFoundError("订阅不存在")` |
| 2 | 取订阅对应的套餐 | `NotFoundError("套餐不存在")` |
| 3 | `months` 缺省时按 `billing_cycle` 取 12（`yearly`）或 1 | — |
| 4 | `end_at` 加上 `timedelta(days=30 * months)` | — |
| 5 | `start_at` 为空时补当前时间 | — |
| 6 | `status` 置 `"active"` | — |

一个月按 30 天折算，年付的十二个月就是 360 天。累加的基准是订阅原来的 `end_at`，不是发起续费的时刻。

## 7. 发票：金额从哪来

### 7.1 三个被写入的状态与两条动作

发票状态枚举有五个取值，服务层只写其中三个。

| 状态 | 谁写 | 怎么来的 |
| --- | --- | --- |
| `draft` | 创建 | `create_entity` 落行，按用量生成的路径也显式传 `"draft"` |
| `issued` | `issue` | 只有草稿能开具，同时写 `issued_at` |
| `void` | `void` | 已支付的不能作废，其余一律置作废 |

两条动作各有各的拒绝条件。`issue` 遇到非草稿状态抛 `BusinessError("仅草稿状态的发票可以开具")`；`void` 遇到 `paid` 抛 `BusinessError("已支付发票不能作废")`，其余状态包括已开具的都能作废。

发票号由服务层生成，格式是 `INV` 加日期加一段随机标识：

```python
data["invoice_no"] = f"INV{datetime.now(UTC):%Y%m%d}{uuid4().hex[:8].upper()}"
data["total_amount"] = round(amount + tax_amount, 2)
```

### 7.2 按用量生成发票的五步

`POST /api/v1/org/invoices/generate-from-usage` 要 `org:billing:write` 权限。请求体是三个字段：账期起止两个日期，加一个 `tax_rate`（限定 0 到 1，默认 0）。

| 步骤 | 取数 | 失败时 |
| --- | --- | --- |
| 1 | 该组织未删除的订阅，按 `end_at` 倒序取第一条 | `BusinessError("组织没有订阅记录，无法生成发票")` |
| 2 | 同组织、期间之内、`billing_status == "unbilled"`、未软删的成本记录 | `BusinessError("所选期间没有未出账的成本记录")` |
| 3 | 金额逐条相加后四舍五入到两位，税额是金额乘税率 | — |
| 4 | 写一行发票：币种 `"CNY"`，状态 `"draft"`，账期起点取当天零点、终点取当天最后一刻 | — |
| 5 | 这批成本记录逐条置 `"billed"` 并回写 `invoice_id` | — |

金额里没有套餐价格。`plans.price_monthly` 与 `price_yearly` 不参与计算，账单的每一个数字都来自成本记录。组织参数也不在请求体里，取的是会话上的 `user.organization_id`。

### 7.3 出账的时序

```mermaid
sequenceDiagram
  participant U as 控制台用户
  participant API as POST /org/invoices/generate-from-usage
  participant SVC as InvoiceService
  participant SUB as subscriptions
  participant COST as cost_records
  participant INV as invoices
  U->>API: period_start / period_end / tax_rate
  API->>SVC: generate_from_usage(organization_id, 期间, 税率)
  SVC->>SUB: 按 end_at 倒序取第一条未删除订阅
  alt 没有订阅
    SVC-->>U: 报错：组织没有订阅记录
  end
  SVC->>COST: 取期间内 billing_status 为 unbilled 的成本记录
  alt 没有未出账记录
    SVC-->>U: 报错：所选期间没有未出账的成本记录
  end
  SVC->>INV: 写发票草稿（金额、税额、币种、账期）
  SVC->>COST: 逐条置 billed 并回写 invoice_id
  SVC-->>U: 发票草稿
```

销账是最后一步，也是唯一一步让账本状态发生变化的动作：成本记录的 `billing_status` 从 `"unbilled"` 变成 `"billed"`，同一段成本不会被第二张账单再算一次。

## 8. 接口清单与权限点

### 8.1 七个通用资源与十二个专属端点

域里的端点分两类。七个标准资源走 `build_crud_router` 生成器，每个生成五个端点——列表、详情、创建、更新、删除，共三十五个。

| 资源 | 前缀 | 读权限 | 写权限 |
| --- | --- | --- | --- |
| 组织 | `/org/organizations` | `org:organization:read` | `org:organization:write` |
| 部门 | `/org/departments` | `org:department:read` | `org:department:write` |
| 成员 | `/org/members` | `org:member:read` | `org:member:write` |
| 角色 | `/org/roles` | `org:role:read` | `org:role:write` |
| 套餐 | `/org/plans` | `org:billing:read` | `org:billing:write` |
| 订阅 | `/org/subscriptions` | `org:billing:read` | `org:billing:write` |
| 发票 | `/org/invoices` | `org:billing:read` | `org:billing:write` |

十二个专属端点写在 `app/api/v1/org.py` 里。

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| POST | `/org/members/invite` | `org:member:invite` |
| POST | `/org/members/batch-import` | `org:member:import` |
| POST | `/org/members/{id}/disable` | `org:member:write` |
| POST | `/org/members/{id}/enable` | `org:member:write` |
| POST | `/org/members/{id}/reset-password` | `org:member:write` |
| GET | `/org/roles/{id}/permissions` | `org:role:read` |
| PUT | `/org/roles/{id}/permissions` | `org:role:write` |
| GET | `/org/permissions` | `org:role:read` |
| POST | `/org/subscriptions/{id}/renew` | `org:billing:write` |
| POST | `/org/invoices/{id}/issue` | `org:billing:write` |
| POST | `/org/invoices/{id}/void` | `org:billing:write` |
| POST | `/org/invoices/generate-from-usage` | `org:billing:write` |

域里一共有四十七个对外端点，加上一个走内部令牌的巡检端点。

### 8.2 十二个权限点

权限码按「域:对象:动作」三段式编码，本域的十二个码分属五组。

| 权限码 | 名称 | 覆盖的端点 |
| --- | --- | --- |
| `org:organization:read` | 查看组织 | 组织列表与详情 |
| `org:organization:write` | 编辑组织 | 组织的创建、更新、删除 |
| `org:department:read` | 查看部门 | 部门列表与详情 |
| `org:department:write` | 编辑部门 | 部门的创建、更新、删除 |
| `org:member:read` | 查看成员 | 成员列表与详情 |
| `org:member:write` | 编辑成员 | 成员增删改、禁用、启用、重置口令 |
| `org:member:invite` | 邀请成员 | 邀请端点 |
| `org:member:import` | 批量导入成员 | 批量导入端点 |
| `org:role:read` | 查看角色 | 角色列表与详情、权限点码表、角色已分配权限 |
| `org:role:write` | 编辑角色 | 角色增删改、设置角色权限 |
| `org:billing:read` | 查看账单 | 套餐、订阅、发票的列表与详情 |
| `org:billing:write` | 编辑账单 | 套餐、订阅、发票的增删改、续费、开具、作废、出账 |

组内有一个例外。成员这一组是四个码而不是两个：邀请与批量导入各有各的权限点，拿到 `org:member:write` 并不等于能邀请别人。

### 8.3 权限点怎么落到页面上

前端资源描述符为每个页面声明一对读写权限，行级动作再单独声明自己的权限点。

| 页面 | 读权限 | 写权限 | 额外按钮权限 |
| --- | --- | --- | --- |
| 组织 | `org:organization:read` | `org:organization:write` | — |
| 部门 | `org:department:read` | `org:department:write` | — |
| 成员 | `org:member:read` | `org:member:write` | `org:member:invite`、`org:member:import` |
| 角色 | `org:role:read` | `org:role:write` | — |
| 权限点 | `org:role:read` | — | — |
| 套餐 | `org:billing:read` | `org:billing:write` | — |
| 订阅 | `org:billing:read` | `org:billing:write` | — |
| 发票 | `org:billing:read` | `org:billing:write` | — |

权限不足时按钮不渲染，页面不会先渲染再报错。后端仍然独立校验一次，前端的隐藏只是体验上的处理，不构成边界。

## 9. 代码里那些不显然的事实

### 9.1 两张关联表的 organization_id 从不回填

`role_permissions` 与 `member_roles` 都带 `TenantMixin`，因此模型上有 `organization_id` 这一列。但写关联行的代码是服务层直接 `session.add`：

```python
self.session.add(MemberRole(member_id=member_id, role_id=role_id))
```

它没有走仓储层的 `create`，也就绕过了那里「新建数据回填操作者所在组织」的处理。两张关联表的所有行，`organization_id` 一直是空值。

权限解析不受影响：`load_permissions` 与 `load_roles` 走的是不带组织条件的直查。影响在于，任何用带租户过滤的仓储去查这两张表的地方，都会得到空结果。

### 9.2 两个列表接口不分页

`RoleService.list` 覆写了基类实现：先把本组织角色与内置角色全部查出来，再用 Python 的 `in` 过滤关键字，返回的 `total` 是过滤后的条数。分页参数在这里不生效。

`list_permissions` 是同一类写法——权限点码表一次返回全部条目，顺序按 `module` 与 `code`。前端为此单独写了页面，不套用通用的分页表格：注释里写得很直白，后端返回的是全量数组而不是分页结构，页面自行拉取并做前端过滤。

### 9.3 邀请接口没有用户名入参

`MemberInviteRequest` 只有四个字段：`email`、`display_name`、`department_id`、`role_ids`。服务层的 `invite` 里有一句 `data.get("username")`，但请求体里从来没有这个字段，走 HTTP 时这一支恒为假，用户名总是自动生成。

要指定用户名，只能用通用的成员创建端点，那条路要自己给出口令。

### 9.4 提醒的去重键比想象中宽

同一条订阅在整个生命周期里只会收到一条订阅类通知，它通常是那条到期警告。这条通知占住了去重的名额，于是订阅过期之后又被续费、重新变成 `active`，再进入提醒区间时收不到新的提醒。

### 9.5 三处只写不读的字段

有几列字段在表里存在，但代码里找不到对应的读取分支。

| 字段 | 表 | 情况 |
| --- | --- | --- |
| `auto_renew` | `subscriptions` | 声明了自动续费，服务层没有任何按它分支的代码 |
| `login_fail_count` | `members` | 只在登录成功时被清零，没有任何地方给它加一 |
| `paid_at` | `invoices` | 列在表里，没有任何接口写入它 |

同样地，`InvoiceStatus` 里的 `paid` 与 `refunded` 两个取值没有写入路径，`void` 的保护条件读的是一个到不了的取值。

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 故意不管什么 | 交给谁 | 代价是什么 |
| --- | --- | --- |
| 认证、会话签发与令牌失效 | 认证服务 `app/services/auth.py` | 本域只管账号生命周期，登录策略不在这里 |
| 忘记口令的自助找回 | 管理员重置口令 | 唯一的恢复入口在管理员手里，没有自助通道 |
| 部门树的前端交互与架构图 | 前端页面 | 后端只给 `path` 与 `level`，树的渲染与拖拽全在前端 |
| 套餐定价与商务折扣 | 商务与运营 | 套餐表只有月价与年价两个数，没有折扣、阶梯价与合同价 |
| 税率与电子发票合规 | 财务系统 | 发票只登记金额、税额与状态，`pdf_url` 没有写入路径 |
| 成本重算与历史账目修正 | 不做 | 计价口径改了，已出账的旧账不会按新口径重算 |
| 通知的外部渠道投递 | 运营支持域 | 本域发出的到期与提醒只落在站内通知，投递细节见 [模块 11 · 运营支持](/2026/12/27/hub-22-operations-support/) |
| 成员在组织外的身份 | 不做 | 成员数据只在控制台里维护，没有工号与 HR 同步 |

### 10.2 已知限制

| 已知限制 | 表现 | 影响 |
| --- | --- | --- |
| 移动部门不重算子树 | 只刷新被移动部门自身的 `path` 与 `level` | 子孙部门的路径仍指向旧祖先链，按路径前缀查子树会漏 |
| 批量导入没有整体事务 | 逐条调用 `create_entity`，逐条提交 | 中途冲突时前面的行已经入库，需要人工清理 |
| 用户名与邮箱跨租户唯一 | 查重不带组织条件 | 两个租户不能有同名用户，也不能共用一个邮箱 |
| 角色与权限码表不分页 | 列表接口一次返回全部条目 | 角色与权限点数量增长后，响应体与查询都会变重 |
| 套餐与组织是平台级可写数据 | 两个服务类都把 `force_cross_tenant` 置为真 | 持有 `org:billing:write` 的租户管理员能改全平台套餐，也能看到全部组织 |
| 发票金额仍可修改 | 更新端点接受 `amount` 与 `tax_amount` | 已开具的发票金额也能改，账与票可以不一致 |
| 出账按会话组织 | `generate-from-usage` 取 `user.organization_id` | 超管无法为别的租户出账，只能让该租户自己发起 |
| 续费从原到期日累加 | `end_at` 加 30 乘月数，不取当前时间 | 过期很久的订阅续费后到期时间仍在过去，下一轮巡检会再置一次过期 |
| 发票不含套餐价格 | 金额只汇总成本记录 | 订的是套餐、付的是实算成本，两个数对不上是常态 |
| 已支付状态无法产生 | 没有任何接口把发票置为 `paid` | 「已支付不能作废」这条保护在接口层拦不到东西 |
| 部门编码没有唯一约束 | 只有 `organizations.code` 与 `plans.code` 在库级唯一 | 同一个租户里可以出现编码相同的多个部门 |

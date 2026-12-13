# 模块 09 · 组织与账户

一家公司把研发部拆成两个部门。管理员在控制台把研发部拖到一个新的上级下面，页面提示保存成功。第二天做权限核对时，他按部门路径查子树，发现原研发部下面的三个小组还挂在旧路径上；再查成员，几个人的部门归属也没有跟着移动。同一周，另一位管理员删掉了一个离职成员，想用同一个用户名重新建号，接口报「用户名已存在」——软删的那一行还占着数据库的唯一约束。

月底财务来对账，发现订阅已经显示到期，额度却还在照常扣；发票停在草稿状态，没有人说得清服务到底停没停。组织管理员想注销本组织，接口回了一句「缺少权限」，可他的角色清单看起来什么都有。

这些都不是操作失误，是组织与账户域在真实操作里露出的接缝：部门树的写入只改被移动的那一行，软删与唯一约束并存，订阅状态与额度扣减各走各的路，内置角色被刻意削掉了一个权限点。十张表各自能建、能改、能删，合起来却有几处「看起来管着、实际不管」的地方。

> 组织与账户域把「人」和「账」收进十张表：组织划边界，部门用物化路径成树，成员与角色分开授权，套餐、订阅与发票把服务期与账期接起来。它的边界不在功能多少，而在哪些动作控制面只登记、哪些动作要等数据面或外部系统确认。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域在链路上管哪一段 | 域的边界、取数与写入的方向、一次出账走过的路 | 3 节 |
| 2 | 数据模型：十张表，各自记什么 | 租户根表、部门树、成员与授权三张表、商务三张表 | 4 节 |
| 3 | 字段与取值：枚举、默认值与自由值 | 四组状态枚举、枚举管不到的几列、带默认值的列 | 3 节 |
| 4 | 写入侧规则：唯一性、校验与状态流转 | 唯一性的三档强度、物化路径、成员与授权写入、商务写入 | 5 节 |
| 5 | 对外接口：端点与变更管控落点 | 十九组端点、列表与分页约定、关卡在本域的落点 | 3 节 |
| 6 | 权限：权限点码与角色覆盖 | 十二个权限点、五个内置角色的展开方式、超管旁路 | 2 节 |
| 7 | 控制台：这个域长什么样 | 八个页面、表单里的特殊字段与行内动作 | 2 节 |
| 8 | 跨域耦合：外键、配置快照与版本号 | 出向与入向的外键、租户键缺席的两张关联表 | 2 节 |
| 9 | 边界：刻意不管什么、已知限制与反直觉之处 | 八项不做的事、十三条限制、几处反直觉的写法 | 3 节 |
| 10 | 总结：这一域换来了什么、代价在哪 | 人与账的边界、三处接缝与适用规模 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  R[模块 09 组织与账户] --> K0[0 目录]
  R --> K1[1 链路上管哪一段]
  R --> K2[2 数据模型]
  R --> K3[3 字段与取值]
  R --> K4[4 写入侧规则]
  R --> K5[5 对外接口]
  R --> K6[6 权限]
  R --> K7[7 控制台]
  R --> K8[8 跨域耦合]
  R --> K9[9 边界与限制]
  R --> K10[10 总结]
  K4 --> K41[4.1 唯一性]
  K4 --> K42[4.2 部门写入]
  K4 --> K43[4.3 成员写入]
  K4 --> K44[4.4 授权写入]
  K4 --> K45[4.5 商务写入]
  K9 --> K91[9.1 刻意不管]
  K9 --> K92[9.2 已知限制]
  K9 --> K93[9.3 不显然的事实]
```

## 1. 这个域在链路上管哪一段

控制面里有五个问题落在本域：登录的人是谁、人挂在哪个租户与哪个部门、他能做哪些动作、这个租户订了什么档位与服务到什么时候、这段时间的钱怎么算。五个问题里，前四个是控制面内部的账，最后一个要把观测与成本域的账本接过来。

### 1.1 域的边界

第一件事是「谁在控制台里操作」，落在 `members`；口令校验、令牌签发与失效不在这里，归认证服务 `app/services/auth.py`。第二件事是「人属于哪个租户与部门」，落在 `organizations` 与 `departments`；部门树在前端怎么渲染、怎么拖拽，归前端页面。第三件事是「每个人能做哪些动作」，落在 `roles`、`permissions` 与两张关联表；权限点在页面上怎么显隐，归前端资源描述符。第四件事是「订了什么、服务到什么时候」，落在 `plans` 与 `subscriptions`；一次调用花了多少钱，归观测与成本域（[模块 05 · 观测与成本](/2026/12/26/hub-16-observability/)）。第五件事是「这段时间的钱怎么算」，落在 `invoices`；税务合规与电子发票签发，归财务系统。

本域不产生用量数据。发票上的每一个数字都来自观测与成本域写下的 `cost_records`，本域只负责把其中的未出账部分汇总成一张发票。控制面其余部分处理的是「配置」，本域处理的是「人」与「账」。

十张表里有三张不带 `organization_id` 列：`organizations` 是租户根表本身，`permissions` 是平台级的权限点码表，`plans` 是平台级的商品目录。仓储层判断要不要注入租户条件，看的就是模型上有没有这一列。

### 1.2 它从哪些域取数，往哪些域写

入向有三条。成本数据来自观测与成本域的 `cost_records`，出账时按组织与账期取 `billing_status == "unbilled"` 的记录汇总；权限点码表来自 `app/core/permissions.py` 的种子，平台启动时把六十八个权限码写进 `permissions`；巡检由外部调度器触发，定时调用 `POST /internal/subscription-check`，控制面自己不带调度器。

出向也有三条。订阅到期与续费提醒各写一条站内通知，落在运营支持域的 `notifications`（[模块 11 · 运营支持](/2026/12/27/hub-22-operations-support/)）；收件人按权限点 `org:billing:write` 反查 `members`，选出的人不带组织条件；变更与审计域的 `change_requests` 用申请人、审批人两列指向 `members.id`（[模块 08 · 变更与审计](/2026/12/27/hub-19-audit/)）。

`plans` 是本域的表，同时是变更申请流程的一个执行目标。`change_type` 取 `plan` 时，审批通过的申请单会直接改写套餐行——申请单的字段规则由变更与审计域定义，落地时被改的是本域的表。

### 1.3 一次典型操作在这个域里经过什么

「给这个租户出一张账」是本域唯一一条要跨出本域的操作：金额来自别的域的账本，通知又写回别的域的收件箱。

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

组织参数不在请求体里，取的是会话上的 `user.organization_id`，所以超管无法替别的租户出账。发票金额里没有套餐价格，订的是套餐、付的是实算成本，两个数对不上是常态。销账是链上唯一一步改账本状态的动作，成本记录的 `billing_status` 从 `unbilled` 变成 `billed`，同一段成本不会被第二张账单再算一次。

## 2. 数据模型：十张表，各自记什么

十张表分成四组：租户根表、组织结构、人员与授权、商务。组与组之间的边界不按表数划，按「谁写它、谁读它、它跟着谁的生命周期走」划。

### 2.1 `organizations`：租户根表

`organizations` 不指向别的表，它被别的表指向。库里只有这一张租户根表。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` / `code` | String(128) / String(64) | 名称与编码，编码库级唯一 |
| `description` | Text 可空 | 描述 |
| `status` | String(16)，默认 `active` | 组织状态 |
| `owner_member_id` | String(36) 可空 | 拥有者的成员标识，这一列没有外键 |
| `contact_name` / `contact_email` | String(64) / String(128) 可空 | 联系人 |
| `settings` | JSON 可空 | 扩展配置 |

这个服务类把 `force_cross_tenant` 置为真，读写都不加租户条件。差别在写入上：任何拿到 `org:organization:write` 的人，建出来的组织对所有租户可见。

### 2.2 `departments`：一棵树存在两列冗余里

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `parent_id` | String(36) 可空，外键指向 `departments.id` | 自引用，空表示顶级部门 |
| `name` / `code` | String(128) / String(64) | 名称与编码，编码没有唯一约束 |
| `path` | String(512) 可空 | 物化路径 |
| `level` | Integer，默认 1 | 层级，顶级为 1 |
| `leader_member_id` | String(36) 可空 | 负责人，这一列没有外键 |
| `sort_order` / `status` | Integer 默认 0 / String(16) 默认 `active` | 同级排序与状态 |

树形结构被拆进两列：`level` 记深度，`path` 记从根到自己的整条祖先链。查子树时真正用得上的只有 `path`——按前缀匹配一次就能取到整棵子树。`leader_member_id` 与 `organizations.owner_member_id` 都只是 36 位字符串，没有数据库外键约束，填一个不存在的成员 ID 数据库不会拦。

### 2.3 `members` 与授权的三张表

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `username` | String(64)，库级唯一 | 用户名 |
| `email` | String(255) | 邮箱，数据库层没有唯一约束 |
| `password_hash` | String(255) | bcrypt 哈希，不是可解密的密文 |
| `display_name` / `phone` / `avatar_url` / `job_title` | String(64) / String(32) / String(512) / String(64)，均可空 | 姓名、手机号、头像与职位 |
| `department_id` | String(36) 可空，外键指向 `departments.id` | 所属部门 |
| `status` / `is_super_admin` | String(16) 默认 `active` / Boolean 默认 `False` | 成员状态与是否平台超管 |
| `last_login_at` | DateTime(tz) 可空 | 最近登录时间 |
| `login_fail_count` / `token_version` | Integer，默认 0 | 登录失败计数与令牌版本 |

`members` 是控制台的登录主体。授权这一组是三张表加两张关联表：`roles` 声明角色（`code`、`name`、`description`、`scope` 默认 `org`、`is_system` 默认 `False`，`organization_id` 为空表示平台内置角色），`permissions` 声明权限点（`code` 库级唯一、`name`、`module` 域前缀、`description`），`role_permissions` 连接角色与权限点并带联合唯一约束 `uq_role_permission`，`member_roles` 连接成员与角色并带 `uq_member_role`。两张关联表各自只有主键、两个外键、两个时间戳和一个软删标记，没有租户键。

### 2.4 `plans`、`subscriptions`、`invoices`：三张商务表

`plans` 是平台级商品目录，关键字段有：`code` 库级唯一；两个价格默认 `0.0`；`currency` 默认 `"CNY"`；两个额度默认 `0`；`features` JSON 可空；`is_default` 默认 `False`；`sort_order` 默认 `0`；`status` 默认 `"active"`。

`subscriptions` 与 `invoices` 都是租户级的，各带一个 `organization_id`。订阅的 `plan_id` 外键指向 `plans.id`，`billing_cycle` 有 `"monthly"` 与 `"yearly"` 两个取值，`start_at` 与 `end_at` 都非空。发票的 `subscription_id` 指向 `subscriptions.id`，`invoice_no` 库级唯一、由服务层生成，`period_start` 与 `period_end` 都非空，`issued_at`、`paid_at`、`pdf_url` 三个都可空。

平台超管看套餐时看到的是全平台的档位，看订阅时看到的还是某一个租户的订阅——同一次会话里两种口径并存。

## 3. 字段与取值：枚举、默认值与自由值

### 3.1 四组状态枚举

状态字段的取值散在四个枚举类里，定义在 `app/common/enums.py`。

| 枚举类 | 取值 | 落在哪张表 | 谁校验 |
| --- | --- | --- | --- |
| `OrgStatus` | `active` / `suspended` / `closed` | `organizations.status` | `OrganizationUpdate` 的入参 |
| `MemberStatus` | `active` / `disabled` / `pending` | `members.status` | `MemberUpdate` 的入参 |
| `SubscriptionStatus` | `pending` / `active` / `expired` / `canceled` | `subscriptions.status` | `SubscriptionUpdate` 的入参 |
| `InvoiceStatus` | `draft` / `issued` / `paid` / `void` / `refunded` | `invoices.status` | 不校验 |

枚举只在 Schema 层生效，模型层存的是普通字符串。校验发生在更新路径上，创建路径不校验：四个 Create schema 里都没有 `status` 字段，创建时的状态一律取模型上的默认值。四个枚举里有两个带字面量到不了：`MemberStatus.pending` 没有写入路径，邀请出来的成员直接是 `active`；`InvoiceStatus.paid` 与 `refunded` 也没有写入路径。

### 3.2 枚举管不到的几列

`departments.status` 与 `roles.status` 都是可空的普通字符串（`str`），后端没有校验，前端给的是通用状态字典，含 `active` / `inactive` / `disabled` 等。`subscriptions.billing_cycle` 也是字符串，前端只有「按月」与「按年」两项。`permissions.module` 是 `String(32)`，值是种子写入的域前缀，它既是分组的依据，也是前端权限点页面上的「所属模块」列；它没有枚举约束，别名与大小写笔误都不会被拦。`plans.currency` 与 `invoices.currency` 都是 `String(8)`，默认 `"CNY"`，表单里是自由输入。

写一个 `"weekly"` 进 `billing_cycle` 不会报错。续费时只有一处判断它：`months` 缺省时看它是不是等于 `"yearly"`，不是就按 1 个月算，所以一个写成 `"yearly "`（带空格）的计费周期在续费时按月付处理。

### 3.3 有默认值的列

走服务层建行时，这些列基本都不在请求体里，默认值是它们的主要来源。组织只有 `status` 默认 `"active"`。部门是 `level` 默认 `1`、`sort_order` 默认 `0`、`status` 默认 `"active"`。成员是 `status` 默认 `"active"`、`is_super_admin` 默认 `False`、`login_fail_count` 与 `token_version` 默认 `0`。角色是 `scope` 默认 `"org"`、`is_system` 默认 `False`。套餐的默认值最多：两个价格 `0.0`、`currency` 为 `"CNY"`、两个额度 `0`、`is_default` 为 `False`、`sort_order` 为 `0`、`status` 为 `"active"`。订阅是 `status` 默认 `"pending"`、`billing_cycle` 默认 `"monthly"`、`auto_renew` 默认 `True`、`renew_remind_days` 默认 `7`。发票是三个金额 `0.0`、`currency` 为 `"CNY"`、`status` 默认 `"draft"`。

有两个例外。`invoices.total_amount` 的默认值是 `0.0`，但它由服务层在创建时算出来——`create_entity` 把它覆写成 `round(amount + tax_amount, 2)`。`subscriptions.start_at` 与 `end_at` 没有默认值，两列都非空，创建订阅时必须给全。

参数长度限制也是 Schema 层的：用户名最多 64 位、邮箱最多 255 位、初始口令长度在 8 到 128 之间、发票的 `tax_rate` 限定在 0 到 1。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 唯一性的三档强度

| 对象 | 约束位置 | 强度 | 撞上时的消息 |
| --- | --- | --- | --- |
| `organizations.code` | 数据库 unique + 服务层 `repo.exists` | 库级唯一 | 组织编码已存在 |
| `plans.code` | 数据库 unique + 服务层查重 | 库级唯一 | 套餐编码 {code} 已存在 |
| `members.username` | 数据库 unique + 服务层 `_username_taken` | 库级唯一 | 用户名已存在 |
| `members.email` | 只有服务层 `_email_taken` | 跨租户唯一 | 邮箱已被占用 |
| `roles.code` | 只有服务层查重 | 跨租户唯一 | 角色编码已存在 |
| `invoices.invoice_no` / `permissions.code` | 数据库 unique | 库级唯一 | — |
| `role_permissions` / `member_roles` | 联合唯一约束 | 行内唯一 | — |
| `departments.code` | 无 | 不唯一 | — |

服务层那几处前置查重都不带组织条件：`_username_taken` 与 `_email_taken` 是直接写在服务层的查询，绕过了仓储层，租户过滤不生效；角色编码的查重也是一句不带组织条件的 `select`。结果是两个租户不能有同名用户，不能共用一个邮箱，也不能各自建一个编码相同的角色。

全局唯一不是为了数据整洁。登录时 `_find_member` 用 `(Member.username == account) | (Member.email == account)` 全表查找，既不带组织条件也不带租户过滤，取第一条匹配。登录入口本身没有租户这一层，登录名必须在全平台范围内不重。

唯一约束与软删的冲突在三个编码上都会出现：删除只是把 `is_deleted` 置真，行还在，unique 约束照样生效。删掉一个组织之后，同一个编码建不出来——服务层的存在性检查会把软删的行过滤掉，冲突改由数据库的唯一约束报出来。

### 4.2 部门写入：物化路径的两段提交

`DepartmentService.create_entity` 的顺序有四步：有 `parent_id` 就取父部门，取不到抛 `NotFoundError("上级部门不存在")`；`level` 取父级 level 加一，无父级时为 1；事务内插入部门行；事务外调 `_refresh_path` 算路径并单独提交。

```python
base = parent.path if parent and parent.path else "/"
entity.path = f"{base}{entity.id}/"
```

父部门的路径为空时按根处理，用 `/` 兜底。新部门先以空路径入库，再在事务外刷一次路径——两次提交之间存在一个短暂的空路径窗口，同时也会看到一次「部门已存在但没有 path」的中间态。

路径的形状是从根到自己的整条祖先链，顶级部门的路径是 `/` 加上自己的标识，每深一层多一段。字符串长度能算出层级上限：根路径 38 个字符，每深一层多 37 个，`String(512)` 装得下 13 层。层级再深就会被数据库截断，而服务层没有对 `path` 做长度校验。

`update_entity` 只在 `parent_id` 真的变了时才走移动这套逻辑：取新的父部门，取不到抛 `NotFoundError("上级部门不存在")`；做环检测，新父级的 path 以本部门 path 开头就抛 `BusinessError("不能将部门移动到自己的子部门下")`；`level` 改成新父级的 level 加一；事务内更新行，事务外重写本部门的 path。

环检测用前缀比较而不是祖先集合，这条判断有两个前提——新父级的 path 与本部门的 path 都非空，两个条件都满足才会执行比较。重算的范围只有被移动的这一个部门：`_refresh_path` 只改 `entity.path` 这一列，服务里没有遍历子树的分支；除模型、Schema 与本服务之外，全仓库没有第二处改写部门路径的地方。因此子部门保留旧的路径前缀，移动之后按 path 前缀查子树会漏掉它们。

### 4.3 成员写入：邀请、批量导入与三个动作

邀请端点 `POST /api/v1/org/members/invite` 要 `org:member:invite` 权限，成功返回 201。它生成一个 `secrets.token_urlsafe(12)` 的初始口令，走通用的建号路径存成 bcrypt 哈希，响应里带上成员信息与一个 `initial_password` 字段。

明文口令只出现在这一次响应里。库里只有 bcrypt 哈希，平台没有重发机制，也没有「第一次登录强制改密」这一层，管理员拿到后要线下转交。用户名没给时从邮箱前缀生成：

```python
base = re.sub(r"[^a-zA-Z0-9_.-]", "", email.split("@")[0])[:24] or "member"
for _ in range(10):
    candidate = f"{base}{secrets.token_hex(3)}"
```

邮箱前缀里的非字母数字字符被剔除，截到 24 位；后缀是三个字节的十六进制，也就是 6 个字符。最多试十次，每次都撞上就抛 `ConflictError("无法生成唯一用户名")`。

批量导入这条路的权限点是 `org:member:import`，请求体是一个 `members` 数组，每一项都按 `MemberCreate` 校验——用户名、邮箱、口令、姓名四项必填，口令长度 8 到 128。实现是一个循环，每一项的 `create_entity` 自带 `async with transaction(self.session)`，整批没有包在一个事务里。

```python
for payload in members:
    created.append(await self.create_entity(payload))
```

第三项撞上用户名冲突时，前两项已经落库，接口以 409 结束，库里却留下了两行；反过来，响应体也不标注哪几项成功——抛异常时只有一条错误信息，成功时返回全部成员列表，调用方拿不到逐项的结果。

禁用、启用与重置口令是三个 `POST /api/v1/org/members/{id}/...`，权限点都是 `org:member:write`：`/disable` 把 `status` 置 `"disabled"`，`/enable` 置 `"active"`，`/reset-password` 把 `password_hash` 换成新口令的 bcrypt 哈希。

禁用即时生效，不需要等已签发的令牌过期。`get_current_user` 每次请求都重新查成员行，看到 `status` 不是 `"active"` 就返回「账号不可用」。重置口令走的是另一条路：它替换哈希，但不改 `token_version`，所以改密之后此前签发的访问令牌仍然有效，直到令牌自然过期或成员登出——登出与用户自己改密都会递增 `token_version`，管理员重置口令不会。

### 4.4 授权写入：权限覆盖的两步

角色的权限和成员的角色都是「全量替换」语义，服务层先删旧关联行，再按传入的 ID 列表逐条新建。

`RoleService.create_entity` 先确认角色编码不重复，再写角色行与 `role_permissions` 关联行，冲突时抛 `ConflictError("角色编码已存在")`。`RoleService.set_permissions` 先检查角色不是内置的，再做 `role_permissions` 全量替换，碰到内置角色抛 `BusinessError("内置角色不允许修改权限")`。`MemberService.create_entity` 先确认用户名与邮箱都不重复，再写成员行与 `member_roles` 关联行；`MemberService.update_entity` 先确认邮箱不重复，再写成员行并全量替换 `member_roles`，冲突时抛 `ConflictError("邮箱已被占用")`。

角色与成员的角色都在同一个事务里提交：角色行和它的关联行要么一起成功，要么一起回滚。传一个不存在的权限 ID 或角色 ID，`_sync_permissions` 与 `_sync_roles` 会先删掉旧关联行，再抛 `NotFoundError`——异常让事务回滚，删除也跟着回滚。

`set_permissions` 的第一件事是看角色是不是内置的：

```python
if role.is_system:
    raise BusinessError("内置角色不允许修改权限")
```

内置角色由种子数据写入，`is_system` 为真，`organization_id` 为空。平台一共五个：`platform_admin`（平台超管）、`org_admin`（组织管理员）、`operator`（运营）、`auditor`（审计员）、`member`（普通成员）。

关联行的写法是服务层直接 `session.add(MemberRole(member_id=member_id, role_id=role_id))`，没有走仓储层的 `create`，因此绕过了那里「新建数据回填操作者所在组织」的处理。

### 4.5 商务写入：订阅巡检、续费与发票三段

订阅巡检由 `POST /internal/subscription-check` 触发 `SubscriptionService.check_renewals`。它先取全部 `status == "active"` 且未软删的订阅，查询不带组织条件，一次覆盖所有租户。对每一条订阅有两条分支：`end_at <= now` 时把 `status` 置 `"expired"`，并发一条 `category="subscription"`、`level="warning"` 的站内通知；`days_left <= renew_remind_days` 且未到期时不改状态，只发一条 `category="subscription"`、`level="info"` 的续费提醒。

`days_left` 是 `(end_at - now).days`，取整后与 `renew_remind_days` 比较。比较之前 `end_at` 要先经 `as_utc()` 补上时区——库里读回来的是 naive 的 UTC 墙钟时间，直接和 aware 的当前时间比会抛 `TypeError`。续费提醒的去重靠一次计数查询：这个组织、`category` 为 `"subscription"`、`source_id` 等于这条订阅的标识、未软删，查到了就跳过。收件人由 `member_ids_with_permission("org:billing:write")` 选出，巡检结束返回 `{"expired": n, "reminded": n}`。

续费 `renew(entity_id, months=None)` 先取订阅，取不到抛 `NotFoundError("订阅不存在")`；再取对应的套餐，取不到抛 `NotFoundError("套餐不存在")`；`months` 缺省时按 `billing_cycle` 取 12（`yearly`）或 1；`end_at` 加上 `timedelta(days=30 * months)`；`start_at` 为空时补当前时间；最后 `status` 置 `"active"`。

一个月按 30 天折算，年付的十二个月就是 360 天。累加的基准是订阅原来的 `end_at`，不是发起续费的时刻——过期很久的订阅续费后，到期时间仍然在过去，下一轮巡检会再置一次过期。

发票的写入规则分三段。创建时服务层算价税合计并生成发票号：

```python
data["invoice_no"] = f"INV{datetime.now(UTC):%Y%m%d}{uuid4().hex[:8].upper()}"
data["total_amount"] = round(amount + tax_amount, 2)
```

开具与作废各有各的拒绝条件。`issue` 遇到非草稿状态抛 `BusinessError("仅草稿状态的发票可以开具")`，同时写 `issued_at`；`void` 遇到 `paid` 抛 `BusinessError("已支付发票不能作废")`，其余状态包括已开具的都能作废。

按用量出账这条路的请求体是三个字段：账期起止两个日期，加一个 `tax_rate`（限定 0 到 1，默认 0）。它先取该组织未删除的订阅，按 `end_at` 倒序取第一条，没有就抛 `BusinessError("组织没有订阅记录，无法生成发票")`；再取同组织、期间之内、`billing_status == "unbilled"`、未软删的成本记录，没有就抛 `BusinessError("所选期间没有未出账的成本记录")`；金额逐条相加后四舍五入到两位，税额是金额乘税率；写一行发票，币种 `"CNY"`，状态 `"draft"`，账期起点取当天零点、终点取当天最后一刻；最后把这批成本记录逐条置 `"billed"` 并回写 `invoice_id`。

销账与写票不在同一个事务里：发票行先提交，成本记录的更新再单独提交。第 4 步落库之后、第 5 步完成之前，成本记录仍算未出账，同一批数据再出一次账会生成第二张发票。

## 5. 对外接口：端点与变更管控落点

### 5.1 端点清单

域里的端点分两类。七个标准资源走 `build_crud_router` 生成器，每个生成五个端点——列表、详情、创建、更新、删除，共三十五个：组织 `/org/organizations`、部门 `/org/departments`、成员 `/org/members`、角色 `/org/roles`、套餐 `/org/plans`、订阅 `/org/subscriptions`、发票 `/org/invoices`。它们各自挂的读写权限点见第 6 章。

十二个专属端点写在 `app/api/v1/org.py` 里。

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| POST | `/org/members/invite` | `org:member:invite` |
| POST | `/org/members/batch-import` | `org:member:import` |
| POST | `/org/members/{id}/disable` | `org:member:write` |
| POST | `/org/members/{id}/enable` | `org:member:write` |
| POST | `/org/members/{id}/reset-password` | `org:member:write` |
| GET / PUT | `/org/roles/{id}/permissions` | `org:role:read` / `org:role:write` |
| GET | `/org/permissions` | `org:role:read` |
| POST | `/org/subscriptions/{id}/renew` | `org:billing:write` |
| POST | `/org/invoices/{id}/issue` | `org:billing:write` |
| POST | `/org/invoices/{id}/void` | `org:billing:write` |
| POST | `/org/invoices/generate-from-usage` | `org:billing:write` |

按资源算共十九组，展开成四十七个具体路由。域里另有一个走内部令牌的端点：`POST /internal/subscription-check`，鉴权用 `X-Gateway-Token` 头，不出现在对外 OpenAPI 文档里。巡检挂在 `/internal` 而不是 `/api/v1/org/subscriptions` 下，原因在触发方式上：一次巡检要扫全部组织的订阅，它是平台级的定时动作，不是某个租户管理员对自己订阅的操作。控制面自己不带调度器，端点由外部按周期调用。

### 5.2 列表、搜索与分页的约定

七个列表端点的分页参数是同一套：`page` 从 1 起，`page_size` 默认 20、范围 1 到 200，`keyword` 命中检索字段任意一列，`sort` 的格式是 `字段:asc` 或 `字段:desc`，排序字段必须是表上真实存在的列，否则报「不支持的排序字段：…」。

检索字段按资源分：组织与部门都是 `name` 与 `code`，成员是 `username`、`email` 与 `display_name`，角色是 `code` 与 `name`，套餐是 `code` 与 `name`，发票是 `invoice_no`。权限点端点不分页，也没有检索字段；订阅的检索字段是空元组，搜索框只提示「订阅暂不支持关键字搜索」。

匹配方式是各列 `ilike %kw%` 的或。两个列表不按分页来：`RoleService.list` 覆写了基类实现，先把本组织角色与内置角色全部查出来，再用 Python 的 `in` 过滤关键字，返回的 `total` 是过滤后的条数，分页参数在这里不生效；`list_permissions` 是同一类写法——权限点码表一次返回全部条目，顺序按 `module` 与 `code`。前端为此单独写了权限点页面，不套用通用的分页表格，注释里写明后端返回的是全量数组而不是分页结构，页面自行拉取并做前端过滤。

### 5.3 变更管控落在哪几处

本域七个 `CrudSpec` 都没有声明 `change_type`，因此 `assert_not_under_change_control` 对本域整体放行：改套餐、删成员、改发票都不需要先走变更申请。删除是软删，只把 `is_deleted` 置真。

但套餐能被变更申请改。变更与审计域的执行目标表里有 `plans`，`change_type` 取 `plan` 时，审批通过的申请单会按快照覆写套餐行。一份管控名单由两处代码维护：关卡看 `CHANGE_APPROVAL_RESOURCES` 的四个值，执行看变更与审计域的 `_TARGETS` 五个值。套餐在前者里不在，在后者里在。

审计留痕覆盖本域全部写操作：`AuditTrailMiddleware` 对所有以 `/api/v1` 开头的 `POST` / `PUT` / `PATCH` / `DELETE` 成功响应写一行 `audit_logs`。`POST /internal/subscription-check` 的路径不匹配这个前缀，订阅巡检改状态、发通知这两件事都不在审计轨迹里。审计行记的是路径与方法，不记改前改后的值——那两列在运行时恒为 `NULL`，原因在变更与审计域那一篇。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的权限点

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
| `org:billing:write` | 编辑账单 | 三个资源的增删改、续费、开具、作废、出账 |

成员这一组是四个码而不是两个：邀请与批量导入各有各的权限点，拿到 `org:member:write` 并不等于能邀请别人。

十二个码分成五组，但资源只有七个：套餐、订阅、发票三个资源共用 `org:billing:read` 与 `org:billing:write` 两个码，一个能改发票的人也能改套餐。权限点码表的读取端点 `GET /org/permissions` 挂的是 `org:role:read`，查角色权限的人因此能读到全部六十八个权限码，包括别的域的。

### 6.2 角色覆盖与超管旁路

内置角色的权限集合在 `app/core/permissions.py` 里按前缀展开，不是逐条列举。

| 角色 | 展开方式 | 本域 12 个权限点 |
| --- | --- | --- |
| `platform_admin` | 全部六十八个权限码 | 12 |
| `org_admin` | 展开十个域前缀，再剔除 `org:organization:write` | 11 |
| `operator` | 展开 `overview:`、`catalog:`、`routing:`、`traffic:`、`observability:` | 0 |
| `auditor` | 展开 `security:`、`audit:`、`observability:`，再剔除所有 `*:write` | 0 |
| `member` | 三条写死的码 | 0 |

`org_admin` 展开的十个前缀是 `overview`、`catalog`、`routing`、`traffic`、`observability`、`security`、`audit`、`org`、`system`、`support`，几乎覆盖全平台。差的那一个权限点是 `org:organization:write`：它能读组织、能改部门与成员，但改不了组织本身。开头那位注销不了本组织的管理员，卡的就是这一个点。

权限的解析发生在登录之后：`load_permissions(member_id)` 把 `Permission.code` 与 `MemberRole`、`RolePermission` 连起来查一遍，再 `distinct()` 去重，返回一个权限码集合。解析查询不带组织条件，也不看 `role.is_system`——内置角色与组织自有角色在解析时是同一种东西。

平台超管走 `is_super_admin` 短路。`CurrentUser.has` 的判断是 `self.is_super_admin or permission in self.permissions`，只要成员那一列是 `True`，全部权限校验都跳过；同时仓储层的 `cross_tenant` 被置真，读取不再加租户过滤。于是超管在成员页能看到所有组织的成员，在套餐页能看到全平台的档位，在组织页能列出全部组织——但他的组织仍是会话里的那一个，出账时取的也是那一个。

## 7. 控制台：这个域长什么样

### 7.1 页面与字段

前端在 `frontend/src/resources/org.ts` 里登记了八个资源描述符，每个描述符对应一个页面：组织 `/org/organizations`（`organizationsResource`，8 列）、部门 `/org/departments`（`departmentsResource`，9 列）、成员 `/org/members`（`membersResource`，10 列）、角色 `/org/roles`（`rolesResource`，6 列）、权限点 `/org/permissions`（`permissionsResource`，4 列）、套餐 `/org/plans`（`plansResource`，11 列）、订阅 `/org/subscriptions`（`subscriptionsResource`，8 列）、发票 `/org/invoices`（`invoicesResource`，12 列）。页面级动作只有四处：成员页的邀请与批量导入、角色页的设置权限、订阅页的续费、发票页的按用量出账。

描述符只声明「做什么」，弹窗长什么样由页面自己注册回调（`setOrgViewHooks`），描述符不反向依赖视图。八个页面共用一个钩子注册入口，同一时刻只有一个页面在用它——邀请成员、批量导入、重置口令、设置权限、按用量出账这五个弹窗的打开动作都在各自页面的 `setup` 里注册。

表格把后端给的字段几乎原样摆出来。部门页把 `path` 与 `level` 都列成可见列，物化路径能直接看到 `/A/B/` 这样的字符串；成员页把「部门 ID」和「职位」并排列出，没有把它们换成部门名与职位字典；发票页十二列里包含价税合计、开具时间与支付时间，支付时间一列在运行时永远是空的。权限点页的四列是权限码、权限名称、所属模块与描述，这个描述符把 `creatable`、`editable`、`deletable` 三个开关全关掉，只渲染表格。

### 7.2 表单里的特殊字段与行内动作

表单里有几个字段的行为与普通字段不同。`code` 在组织、部门、角色与套餐四个表单里都是 `createOnly`，建完改不了，只有组织那一处提示「全局唯一」；`username` 与 `password` 也是 `createOnly`，前者提示「全局唯一」，后者是密码框、提示「至少 8 位」。`role_ids` 是 JSON 数组文本框，提示「编辑时留空表示不调整」；`permission_ids` 是 `createOnly`，提示「更推荐创建后用『设置权限』可视化勾选」。`parent_id` 留空表示顶级部门，没有部门选择器；`settings` 与 `features` 是 JSON 对象文本框；`status` 在六个资源里都是 `editOnly`，新建时不能选；价税合计在发票表单里没有这一项，由后端算。

| 动作 | 页面 | 可见条件 | 权限点 |
| --- | --- | --- | --- |
| 禁用 | 成员 | 行状态不是 `active` | `org:member:write` |
| 启用 | 成员 | 行状态是 `active` | `org:member:write` |
| 重置口令 | 成员 | 该行不是超管 | `org:member:write` |
| 设置权限 | 角色 | 该行不是内置角色 | `org:role:write` |
| 续费 | 订阅 | 无条件 | `org:billing:write` |
| 开具 | 发票 | 行状态是 `draft` | `org:billing:write` |
| 作废 | 发票 | 行状态既不是 `paid` 也不是 `void` | `org:billing:write` |

两处按行隐藏的判断里，有一处与后端规则不一致。成员页对超管不显示「重置口令」，后端没有这条限制，重置一个超管的口令是允许的。发票页的两个动作与后端一致：只有草稿能开具，已开具的发票也能作废。

权限不足时按钮不渲染，页面不会先渲染再报错。后端仍然独立校验一次，前端的隐藏只是体验上的处理，不构成边界。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 出向与入向的外键

| 位置 | 字段 | 指向 | 约束强度 |
| --- | --- | --- | --- |
| `departments` | `parent_id` | `departments.id` | 数据库外键，可空 |
| `members` | `department_id` | `departments.id` | 数据库外键，可空 |
| `member_roles` | `member_id` / `role_id` | `members.id` / `roles.id` | 数据库外键，非空 |
| `role_permissions` | `role_id` / `permission_id` | `roles.id` / `permissions.id` | 数据库外键，非空 |
| `subscriptions` | `plan_id` | `plans.id` | 数据库外键，非空 |
| `invoices` | `subscription_id` | `subscriptions.id` | 数据库外键，非空 |
| `cost_records` | `invoice_id` | `invoices.id` | 数据库外键，可空，观测与成本域的表 |
| `change_requests` | `applicant_id` / `approver_id` | `members.id` | 数据库外键，变更与审计域的表 |
| `notifications` | `member_id` | `members.id` | 数据库外键，可空，运营支持域的表 |
| `api_keys` | `created_by` | `members.id` | 数据库外键，可空，平台设置域的表 |
| `request_logs` | `member_id` | `members.id` | 数据库外键，可空，观测与成本域的表 |

本域被别的域引用了六次，`members.id` 是其中五处的目标。删成员是软删，所以这些引用不会因为删人而断掉，但被删的成员仍然出现在调用日志里。

两张关联表是本域唯一不带租户键的表。`role_permissions` 与 `member_roles` 的模型只混入了主键与时间戳两组，初始化的表结构里也没有 `organization_id` 这一列——不是写了没回填，而是根本没有这一列。它们的隔离靠外键指向带租户键的行来实现：`member_roles` 经 `member_id` 落到某个租户的成员身上，`role_permissions` 经 `role_id` 落到某个角色上。直接查这两张表时无法按租户过滤，只能顺着外键绕回去。

### 8.2 配置快照里的位置与版本号

参与下发的六张表是 `routes`、`virtual_models`、`rate_limit_rules`、`quotas`、`guardrail_rules` 与 `fallback_policies`，快照的版本号取它们 `updated_at` 的最大值。本域的十张表一张都不在里面。

因此本域的任何一次写入都不会改变数据面拿到的配置版本号：改一个部门、给一个人换角色、续一次费、出一张账，数据面下一次拉取配置时看到的版本号不变。数据面也不知道谁拥有哪个套餐、订阅到哪天为止——这些信息只在控制面里。

本域与数据面的真实通路在另一个方向：成本记录是数据面回传用量时写下的，出账只是把其中未出账的部分汇总起来。本域是账单的出口，不是账单的源头。订阅到期这件事也只有控制面自己知道：巡检端点挂在 `/internal` 下，由外部调度器调用，订阅置为 `expired` 之后额度与限流都不受影响——额度扣减在 `/internal/usage` 里按 `quotas` 表算，与订阅状态无关。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 故意不管什么 | 交给谁 | 代价是什么 |
| --- | --- | --- |
| 认证、会话签发与令牌失效 | 认证服务 | 本域只管账号生命周期 |
| 忘记口令的自助找回 | 管理员重置口令 | 恢复入口在管理员手里 |
| 部门树的前端交互与架构图 | 前端页面 | 后端只给 `path` 与 `level` |
| 套餐定价与商务折扣 | 商务与运营 | 只有月价与年价两个数 |
| 税率与电子发票合规 | 财务系统 | 发票只登记金额、税额与状态 |
| 成本重算与历史账目修正 | 不做 | 口径改了，已出账的旧账不重算 |
| 通知的外部渠道投递 | 运营支持域 | 只落在站内通知，见 [模块 11 · 运营支持](/2026/12/27/hub-22-operations-support/) |
| 成员在组织外的身份 | 不做 | 没有工号与 HR 同步 |

### 9.2 已知限制

| 已知限制 | 表现 | 影响 |
| --- | --- | --- |
| 移动部门不重算子树 | 只刷新被移动部门自身的 `path` 与 `level` | 按路径前缀查子树会漏掉子孙 |
| 批量导入没有整体事务 | 逐条调用 `create_entity`，逐条提交 | 中途冲突时前面的行已经入库 |
| 出账的销账与写票分两次提交 | 发票先落库，成本记录再置 `billed` | 两步之间重跑会多出一张发票 |
| 用户名与邮箱跨租户唯一 | 查重不带组织条件 | 两个租户不能有同名用户或共用邮箱 |
| 角色编码跨租户唯一 | 查重不带组织条件 | 两个租户不能建同名编码的角色 |
| 角色与权限码表不分页 | 列表一次返回全部条目 | 条数增长后响应体与查询都变重 |
| 套餐与组织是平台级可写数据 | 两个服务类都把 `force_cross_tenant` 置为真 | 租户管理员能改全平台套餐、看到全部组织 |
| 发票金额仍可修改 | 更新端点接受 `amount` 与 `tax_amount` | 已开具的发票金额也能改 |
| 出账按会话组织 | `generate-from-usage` 取 `user.organization_id` | 超管无法为别的租户出账 |
| 续费从原到期日累加 | `end_at` 加 30 乘月数，不取当前时间 | 过期很久的订阅续费后到期时间仍在过去 |
| 发票不含套餐价格 | 金额只汇总成本记录 | 订的是套餐、付的是实算成本 |
| 已支付状态无法产生 | 没有接口把发票置为 `paid` | 「已支付不能作废」拦不到东西 |
| 部门编码没有唯一约束 | 只有 `organizations.code` 与 `plans.code` 库级唯一 | 同一租户可出现编码相同的多个部门 |

### 9.3 代码里那些不显然的事实

邀请接口没有用户名入参。`MemberInviteRequest` 只有四个字段：`email`、`display_name`、`department_id`、`role_ids`。服务层的 `invite` 里有一句 `data.get("username")`，但请求体里从来没有这个字段，走 HTTP 时这一支恒为假，用户名总是自动生成。要指定用户名，只能用通用的成员创建端点，那条路要自己给出口令。

提醒的去重键比想象中宽。判定条件是这个组织、`category` 为 `subscription`、`source_id` 等于这条订阅的标识，它不区分通知的级别。订阅到期时发的那条 `warning` 通知占住了去重的名额，于是订阅过期之后被续费、重新变成 `active`，再进入提醒区间时收不到新的提醒。

三处只写不读的字段。`subscriptions.auto_renew` 声明了自动续费，服务层没有任何按它分支的代码；`members.login_fail_count` 只在登录成功时被清零，没有任何地方给它加一；`invoices.paid_at` 列在表里，没有任何接口写入它。`InvoiceStatus` 里的 `paid` 与 `refunded` 同样没有写入路径，`void` 的保护条件读的是一个到不了的取值。

改发票金额不重算价税合计。价税合计是在 `create_entity` 里算的，走通用更新路径的那一列不会被重新计算，改完金额，列表页上的「价税合计」仍是创建时的那个数。

更新路径清不掉字段。仓储层的 `update` 对每个键判断 `value is not None`，传 `null` 等于不传。想要清空一个可空字段，得直接写库。

收件人可能来自别的租户。`member_ids_with_permission` 按权限点与成员状态过滤，没有组织条件，所以一条订阅到期通知可能发给另一个租户里持有 `org:billing:write` 的成员，而通知行上的组织键仍然是订阅所属的那个组织。

## 10. 总结

### 10.1 这一域换来了什么

组织与账户域把控制面里最靠近人的那一段收进了十张表。组织决定数据属于谁，部门决定人在组织内挂在哪，成员与角色决定一个动作能不能做，套餐、订阅与发票决定服务卖到哪一天、这段时间的钱怎么算。四组表各自有写入路径、权限点与状态，改其中一组不必动另外三组。

它换来的是一条可以逐级追问的归属链：一次操作可以追到成员，成员挂在一个部门与一个组织下，动作由角色展开的权限点约束，服务的期限与账期由订阅和发票接住。这条链让「谁能看」「谁能改」「这笔钱算谁的」三个问题各自有落点，而不是停在「管理员」这个统称上。

### 10.2 代价与适用边界

代价集中在三处接缝。部门树只重算被移动的那一行，子树会保留旧路径；批量导入与出账都不是整体事务，中途失败会留下半批数据；用户名、邮箱与角色编码跨租户唯一，两个租户不能各自建同名账号或同名角色。还有几处是刻意的：套餐与组织是平台级可写数据，发票金额在开具后仍可修改，订阅到期不影响额度扣减，已支付状态没有写入路径。

这套模型适合组织边界需要被严肃对待、成员与角色不止一类、服务要按月或按年出账的场景。只有一个人、一个组织、一把密钥的时候，十张表与六十八个权限点带来的配置成本高于收益；订阅不进入财务流程、组织之间不需要互相隔离时，套餐、订阅与发票三张表也可以先不启用。

判断要不要继续用这套模型，有一个直接的问题：把「这个人属于哪个组织」「这个动作谁能做」「这笔钱该记在谁头上」三个答案分别数出来。三个答案都能落到具体一行，这套表就有存在的必要；有一个只能回答「管理员」，缺的那一段就是接下来要补的边界。

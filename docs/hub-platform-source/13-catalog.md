# 模块 02 · 模型资源

> 模型资源域 `/catalog` 里有四张表：`providers` 记接哪一家上游，`provider_credentials` 记拿哪把钥匙去连，`models` 记连上之后有什么模型、每千 token 卖多少钱，`virtual_models` 记业务方按哪个名字来调。本篇把这四张表的字段约束、写入校验、端点与权限点逐层拆开，也标出几处照文档实现会做不出来的地方。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域在链路上管哪一段 | 域的边界、取数与写出的方向、一次接入的完整动作 | 3 节 |
| 2 | 数据模型：几张表，各自记什么 | 厂商、凭证、模型目录、虚拟模型的字段与关系 | 4 节 |
| 3 | 字段与取值：枚举、默认值与自由值 | 状态列、自由字符串、JSON 列与计价数值 | 3 节 |
| 4 | 写入侧规则：唯一性、校验与状态流转 | 唯一性强度、加密与脱敏、状态怎么走、校验没做什么 | 4 节 |
| 5 | 对外接口：端点与变更管控落点 | 端点清单、分页与搜索约定、变更管控卡在哪几个资源上 | 3 节 |
| 6 | 权限：权限点码与角色覆盖 | 十个权限点、五个内置角色各自拿到多少、超管旁路 | 2 节 |
| 7 | 控制台：这个域长什么样 | 四个页面、表单里的特殊字段、两个行内动作 | 2 节 |
| 8 | 跨域耦合：外键、配置快照与版本号 | 出向与入向的外键、配置快照装了什么、版本号算在谁头上 | 2 节 |
| 9 | 边界：刻意不管什么、已知限制与反直觉之处 | 移出清单、九条已知限制、几处反直觉的代码行为 | 3 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  C0["0 目录"] --> C1["1 链路上管哪一段"]
  C1 --> C2["2 四张表记什么"]
  C2 --> C3["3 字段取值与默认值"]
  C3 --> C4["4 写入侧规则"]
  C4 --> C5["5 端点与变更管控"]
  C5 --> C6["6 权限点与角色"]
  C6 --> C7["7 控制台页面"]
  C7 --> C8["8 跨域耦合"]
  C8 --> C9["9 边界与限制"]
```

## 1. 这个域在链路上管哪一段

### 1.1 域的边界：把「调哪个模型」固定成可维护的数据

一次模型调用要穿过四个对象：连的是哪一家上游、用哪把密钥去连、上游有哪个模型、这次调用对外叫什么名字。这四个对象各自对应一张表，四张表都在 `/catalog` 这个前缀下：

| 表 | 回答的问题 | 写它的人 |
| --- | --- | --- |
| `providers` | 连的是哪一家上游、走什么协议 | 平台管理员，接一家新厂商时建一行 |
| `provider_credentials` | 用哪把钥匙、连到哪个地址 | 平台管理员，密钥到期或轮换时改 |
| `models` | 这家上游有哪些模型、每千 token 多少钱 | 平台管理员，上游上新模型或调价时改 |
| `virtual_models` | 业务方按哪个名字来调、背后绑哪套策略 | 平台管理员与运营，发布前反复调 |

这四张表回答的是一个范围有限的问题：**调用方能请求哪些名字，这些名字背后配了什么策略，每个名字按什么价记账**。这个域回答不了的三个问题是：

| 答不了的问题 | 去哪问 |
| --- | --- |
| 这家上游此刻通不通 | 数据面在真实调用时验证，控制面不探活 |
| 这次调用落到哪条链路、失败怎么兜 | [模块 03 · 路由策略](/2026/12/26/hub-14-routing/) |
| 这次调用花了多少、账单怎么出 | [模块 05 · 观测与成本](/2026/12/26/hub-16-observability/) |

把这三件事分出去是有代价的：控制台上看到「厂商凭证已验证」不能推出「这家厂商现在可用」，看到「模型目录里单价是 3 元」也不能推出「这个月账单会按 3 元算」。这两条推论都不成立，原因分别在 4.4 与 3.3。

### 1.2 取数方向与写出去的方向

本域几乎不读别的域的业务表。跨域的数据流只有两种形态：

| 方向 | 谁发起 | 落到哪 | 什么情况下不发生 |
| --- | --- | --- | --- |
| 入向引用 | 路由策略域的 `gray_releases` | `gray_releases.target_model_id` 指向 `models.id` | 灰度发布不建时没有这条引用 |
| 入向引用 | 流量管控域的 `rate_limit_rules` | `rate_limit_rules.route_id` 指向 `routes.id` | 本域不参与，路由域与流量域之间的事 |
| 出向下发 | 数据面拉配置快照 | `GET /internal/gateway-config` 读本域四张表，组装成下发包 | 网关不拉配置时 |
| 出向留痕 | 任何成功的写操作 | `audit_logs` 增一行 | 请求状态码大于等于 400 时不写行 |

本域往别处写的东西只有两处，都不由本域的代码直接执行：一处是审计中间件在请求成功后落一行 `audit_logs`；另一处是数据面通过内部接口拉配置快照时，把厂商凭证解密成明文带走。审计与配置下发的机制在 [模块 01 · 总体架构](/2026/12/25/hub-12-overall-architecture/) 与 [模块 08 · 变更与审计](/2026/12/27/hub-19-audit/) 里展开，这里只标出它们对本域的影响。

反过来，本域写出去的东西被挡住时，改动不会落到 `change_requests` 上。凭证的更新被变更管控拦下后，拦截点在 API 层，落到变更与审计域去的是一份申请单，而不是一条被改过的凭证。

### 1.3 一次典型操作：接一家厂商到发布一个对外服务名

```mermaid
sequenceDiagram
  participant A as 平台管理员
  participant C as 控制面 /catalog
  participant P as providers
  participant K as provider_credentials
  participant M as models
  participant V as virtual_models
  participant D as 数据面
  A->>C: 创建厂商 填 code 与 base_url
  C->>P: 预检查 code 后写入
  A->>C: 创建凭证 填 secret
  C->>K: 加密后写密文与脱敏串
  A->>C: 点验证
  C->>K: 解密成功 写 last_verified_at
  A->>C: 登记模型与每千 token 单价
  C->>M: 预检查 provider_id + model_code 后写入
  A->>C: 建虚拟模型 绑默认路由
  C->>V: 写入 draft
  A->>C: 点发布
  C->>V: 校验 default_route_id 置 published
  D->>C: GET /internal/gateway-config
  C-->>D: providers / models / credentials 含明文 secret / virtual_models
```

这条链上有两处值得记住的空洞。**从建凭证到发布虚拟模型，中间没有任何一步验证过这家上游接不接受这把密钥**：点一次「验证」只验解密能不能解开（4.4）。**从改模型单价到数据面用上新单价，中间隔着一次配置版本推进**：改 `models` 不会推进 `config_version`（8.2）。

## 2. 数据模型：几张表，各自记什么

### 2.1 providers：厂商登记处

| 字段 | 类型 | 约束与默认值 | 备注 |
| --- | --- | --- | --- |
| `id` | String(36) | UUID4 主键 | 通用混入 |
| `organization_id` | String(36)? | 可空、带索引 | 置空表示平台公共行 |
| `code` | String(64) | **数据库级唯一约束** | 创建后不可改 |
| `name` | String(128) | 厂商名称 | 参与关键词搜索 |
| `provider_type` | String(32) | 自由字符串，无枚举约束 | 前端是文本框 |
| `protocol` | String(32) | 默认 `openai-compatible` | 无枚举约束 |
| `base_url` | String(512) | 接入地址 | 不校验可达性 |
| `api_version` | String(64)? | 可空 | |
| `is_public` | Boolean | 默认 `False` | 创建与更新的入参都没有它 |
| `status` | String(16) | 默认 `active` | 裸字符串 |
| `description` | Text? | 可空 | |
| `created_at` / `updated_at` | DateTime | 带时区 | |
| `is_deleted` | Boolean | 软删标记 | 删除只置位 |

这张表用的是 `PublicScopedRepository`，查询条件是「组织等于本组织，或组织为空」。效果是平台公共厂商对所有租户可见，其余租户自建的厂商只在自己组织内可见。

两处需要注意的落差：`organization_id` 允许为空、`is_public` 这个字段存在，但**没有任何接口能把厂商设为公共**——`ProviderCreate` 与 `ProviderUpdate` 两个入参都没有 `is_public`，而创建时仓储总是填上操作者所在组织。所以「平台公共厂商」这个状态只能由种子数据产生，接口造不出来。

`code` 上有数据库级唯一约束，同时 `code` 与 `provider_type` 都被创建与更新的入参排除在外。厂商的身份在创建那一刻就定死了：`code` 换不了，厂商类型也换不了。

### 2.2 provider_credentials：钥匙库

| 字段 | 类型 | 约束与默认值 | 备注 |
| --- | --- | --- | --- |
| `provider_id` | String(36) | 外键指向 `providers.id` | 与厂商是同一组织范围 |
| `name` | String(128) | 凭证名称 | 唯一性不检查 |
| `credential_type` | String(32) | 默认 `api_key` | 无枚举约束 |
| `secret_cipher` | Text | **密文**，Fernet 加密结果 | 明文从不落库 |
| `key_prefix` | String(16)? | 脱敏串，保留明文**末 4 位** | 列表页只显示它 |
| `endpoint_url` | String(512)? | 可空的独立接入地址 | 覆盖厂商上的 `base_url` 用 |
| `weight` | Integer | 默认 `100` | 本仓库无读者 |
| `priority` | Integer | 默认 `0` | 本仓库无读者 |
| `status` | String(16) | 默认 `active` | 裸字符串 |
| `expires_at` | DateTime(tz)? | 可空 | 不驱动任何状态流转 |
| `last_verified_at` | DateTime(tz)? | 可空 | 校验动作写它 |

这张表同时握着两件事：**怎么连上去**（`credential_type`、`endpoint_url`）与 **连上去能拿多少**（`weight`、`priority`）。后两个字段在本仓库找不到读者，它们只是被序列化进配置快照交给数据面。

`secret_cipher` 是这张表存在的原因。明文密钥只在请求进来的那一刻存在，落库之前就被加密；更新接口里的 `secret` 也不会写回任何明文列。

同一厂商下可以挂多把同名同类型的钥匙，控制台与接口都不拦。列表页看到两条一模一样的凭证名时，无法判断哪一把是当前在用的。

### 2.3 models：上游模型目录与计价依据

| 字段 | 类型 | 约束与默认值 | 备注 |
| --- | --- | --- | --- |
| `provider_id` | String(36) | 外键指向 `providers.id` | 更新时不可改 |
| `model_code` | String(128) | 上游侧的模型名 | 更新时不可改 |
| `display_name` | String(128) | 展示名 | 参与关键词搜索 |
| `capabilities` | JSON | ORM 声明为 `dict \| None` | 种子写 `{"chat": true}` 形态 |
| `tags` | JSON | ORM 声明为 `list \| None` | 标签数组 |
| `context_length` | Integer? | 可空 | 空表示未登记 |
| `max_output_tokens` | Integer? | 可空 | 空表示未登记 |
| `input_price_per_1k` | Float | 默认 `0.0` | 每千 token 输入单价 |
| `output_price_per_1k` | Float | 默认 `0.0` | 每千 token 输出单价 |
| `currency` | String(8) | 默认 `CNY` | 自由字符串 |
| `status` | String(16) | 默认 `active` | 裸字符串 |
| `description` | Text? | 可空 | |

这四个计价字段是整个平台算钱的唯一依据：两档单价加一个币种。**两档单价的默认值都是 `0.0`**。新建一条模型记录而不填单价，它会带着零价进目录。计价链路上模型找不到时按零价算并且不报错（[模块 05 · 观测与成本](/2026/12/26/hub-16-observability/)），后果是账单一路正常出账，数字全是 0 —— 排查这种账单要先回到本域看单价。

`capabilities` 是本域唯一一处「声明与提示打架」的列：ORM 与 schema 都声明为字典，种子数据写的是 `{"chat": true, ...}`，前端表单提示却是数组写法。按提示填一个数组会被后端拒。

`context_length` 与 `max_output_tokens` 都可空，空值表示没有登记。控制台不会因为模型实际上下文比登记值小而报错，两边对不上的时候要靠人核对厂商文档。这两个字段只作登记，不参与任何判断。

### 2.4 virtual_models：对外服务契约

| 字段 | 类型 | 指向或约束 | 备注 |
| --- | --- | --- | --- |
| `code` | String(128) | 对外服务名，唯一性靠服务层预检查 | 更新时不可改 |
| `display_name` | String(128) | 展示名 | 参与关键词搜索 |
| `description` | Text? | 可空 | |
| `status` | String(16) | 默认 `draft`，取值受 `VirtualModelStatus` 约束 | 唯一有后端枚举的状态列 |
| `tags` | JSON | `list \| None` | 标签数组 |
| `published_at` | DateTime(tz)? | 可空 | 只有发布动作会写 |
| `default_route_id` | String(36)? | `routes.id` | 发布时必填 |
| `fallback_policy_id` | String(36)? | `fallback_policies.id` | 绑不绑都不影响发布 |
| `guardrail_rule_id` | String(36)? | `guardrail_rules.id` | 同上 |
| `ratelimit_rule_id` | String(36)? | `rate_limit_rules.id` | 同上 |
| `quota_id` | String(36)? | `quotas.id` | 同上 |

这张表是本域唯一对外承诺东西的地方：业务方拿到的服务名在这里，改换代时只改绑在它上面的路由，调用方不用动。

它**没有厂商外键**，也没有模型外键。厂商与模型的关系要绕一圈才看得到：`virtual_models.default_route_id` 指向 `routes`，由路由规则的目标列表再指到模型（[模块 03 · 路由策略](/2026/12/26/hub-14-routing/)）。想从一条虚拟模型查出它背后哪家厂商的哪个模型，得先过路由这一跳。

五个跨域外键全部可空，所以一条什么都不绑的虚拟模型照样能建出来，能挂在 `draft` 状态上等人来配。发布动作只对 `default_route_id` 有要求。

`status` 的取值是本域唯一一个受后端枚举约束的字段：`VirtualModelStatus` 取 `draft` / `published` / `disabled`，而且这个枚举**只用在 `VirtualModelUpdate.status` 的入参校验上**，模型的创建入参与其它三张表的状态列都不受它约束。

## 3. 字段与取值：枚举、默认值与自由值

### 3.1 四个 status 列，后端只认三个字

| 字段 | 代码默认值 | 后端是否有枚举约束 | 前端下拉给的取值 |
| --- | --- | --- | --- |
| `providers.status` | `active` | 无 | active / inactive / disabled / pending / archived |
| `provider_credentials.status` | `active` | 无 | 同上 |
| `models.status` | `active` | 无 | 同上 |
| `virtual_models.status` | `draft` | 有，仅 `VirtualModelStatus` | 同上，另受枚举约束 |

前端那五个取值是下拉框里的选项，后端并不知道这份清单的存在。往 `models.status` 写一个 `archived`，接口照收不误。写进 `virtual_models.status` 的值会被枚举挡一道，`draft`、`published`、`disabled` 之外的值会被拒。

`provider_credentials.status` 没有 `expired` 这个取值，尽管字段里有 `expires_at`。凭证过期了，`status` 还是 `active`，没有任何代码把这两件事联系起来。

### 3.2 四个自由字符串：后端只负责存

| 字段 | 默认值 | 有没有取值表 | 谁来解释 |
| --- | --- | --- | --- |
| `providers.protocol` | `openai-compatible` | 没有；前端给 openai-compatible / anthropic / custom | 数据面按协议分发 |
| `providers.provider_type` | 无 | 没有；前端是自由文本框 | 报表与人工识别 |
| `provider_credentials.credential_type` | `api_key` | 没有 | 数据面 |
| `models.currency` | `CNY` | 没有 | 计价链路的默认币种 |

这四个字段的共同点不是「宽松」，而是**解释权不在本域**。厂商类型写 `qwen` 还是写 `qwen-2`，控制面存下来的结果没有区别；协议写 `anthropic` 还是 `anthropic-native`，控制面也不校验，只把它下发下去。

`protocol` 的默认值 `openai-compatible` 是唯一有约定意味的一个取值——它意味着默认按 OpenAI 兼容格式与上游对话。改成别的值需要数据面那边有对应的适配代码，本域不管。

### 3.3 JSON 列与计价数值

| 列 | 声明类型 | 种子数据形态 | 结构是否校验 |
| --- | --- | --- | --- |
| `models.capabilities` | `dict \| None` | `{"chat": true, ...}` | 不校验，塞什么存什么 |
| `models.tags` | `list \| None` | 标签数组 | 不校验 |
| `virtual_models.tags` | `list \| None` | 标签数组 | 不校验 |

JSON 列一律不做结构校验，也不解释。`capabilities` 里放 `{"chat": true}` 还是放 `{"mode": "chat"}`，控制面读不出来。真正读这些列的是下游：数据面按自己的约定取 `capabilities` 判断模型支持哪些调用方式，控制台按 `tags` 渲染标签。

计价这一侧是四个字段的组合：两档单价、一档币种。单价是 `Float` 类型，默认 `0.0`。两个长度上限字段的类型是 `Integer?`，留空时不带限制含义。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 唯一性有三种强度

| 资源 | 唯一性落在哪 | 撞上时的错误 | 并发下的表现 |
| --- | --- | --- | --- |
| `providers.code` | 数据库唯一约束 + 服务层预检查 | `ConflictError("厂商编码已存在")` | 数据库挡住重复插入 |
| `virtual_models.code` | 只有服务层预检查 | `ConflictError("虚拟模型编码已存在")` | 两个并发请求可能都通过预检查 |
| `models` 的 (`provider_id`, `model_code`) | 只有服务层预检查 | `ConflictError("该厂商下已存在同名模型")` | 同上，数据库不兜底 |
| `provider_credentials` | 没有 | 无 | 同名同类型可以重复添加 |

虚拟模型与模型目录的检查都是一次 `select` 加一次判断。厂商那一档之所以稳，是因为 `providers.code` 上确实有数据库级的唯一约束。

上游的架构方案里写着 `models` 表有 `(provider_id, model_code)` 唯一约束，代码里没有这个约束，只有服务层的预检查。照文档理解会以为数据库会挡住并发写入，实际不会。

### 4.2 加密与脱敏

凭证的创建与更新走同一套处理：先确认厂商存在，不存在则抛 `BusinessError("模型厂商不存在")`；然后把明文加密写入 `secret_cipher`，把脱敏串写入 `key_prefix`。

| 环节 | 实现 | 细节 |
| --- | --- | --- |
| 加密 | Fernet 对称加密 | 主密钥由 `SHA-256(SECRET_KEY)` 转 urlsafe-b64 得出 |
| 解密失败 | 抛 `ValueError("密文无法解密，可能主密钥已变更")` | 主密钥换掉之后，旧密文全部作废 |
| 脱敏 | `mask(plaintext, keep=4)` | **保留末尾 4 位**，前面补 `*`；长度不超过 4 位时整串打码 |

更新时 `secret` 传空表示不动密文，密文与脱敏串保持原值；传了非空值才重新加密并重算脱敏串。`secret` 从不写回任何明文列，也没有一个接口能把密文读回明文。

脱敏串保留的是末尾 4 位。上游文档写的是「展示后 6 位」，代码是 `keep=4`。长度不超过 4 位的密钥会被整串打成 `*`，两把这样的密钥在列表里长得一模一样。

### 4.3 状态怎么流转

| 资源 | 状态列 | 谁推进 | 有没有状态机 |
| --- | --- | --- | --- |
| `providers` | `status`，默认 `active` | 任何人直接写 | 没有 |
| `provider_credentials` | `status`，默认 `active` | 任何人直接写 | 没有 |
| `models` | `status`，默认 `active` | 任何人直接写 | 没有 |
| `virtual_models` | `status`，默认 `draft` | 发布动作，或直接更新 | 没有 |

前三张表的状态列就是普通字段，改成什么就是什么。虚拟模型有两个入口可以改变它的状态：

```mermaid
flowchart TD
  A["PUT /catalog/virtual-models/{id}"] --> B{"status 写成 published?"}
  B -->|否| C["走普通更新"]
  B -->|是| D["直接置为 published"]
  D --> E["不查 default_route_id"]
  E --> F["不写 published_at"]
  G["POST /catalog/virtual-models/{id}/publish"] --> H{"default_route_id 非空?"}
  H -->|否| I["BusinessError 虚拟模型必须绑定默认路由后才能发布"]
  H -->|是| J["status 置 published 并写 published_at"]
```

发布动作做两件事：检查有没有绑默认路由，然后置状态与时间戳。它**不检查当前状态**，所以对一条 `disabled` 的虚拟模型调用发布接口，同样会把它置成 `published`。对一条已经 `published` 的再发布一次，也不会报错，`published_at` 会被刷新。

走更新接口写 `status` 是另一条路，绕开了默认路由的检查，也不写 `published_at`。这条路的细节放到 9.3。

删除一律是软删：`is_deleted` 置位，数据还在库里，查询自动过滤。凭证的删除又特殊一层——变更管控只挡更新不挡删除（5.3）。

### 4.4 校验做了什么，没做什么

| 写入动作 | 代码里的校验 | 没校验的东西 |
| --- | --- | --- |
| 建厂商 | 预检查 `code` 是否重复 | `base_url` 是否可达、`protocol` 是否被支持、`provider_type` 是否合理 |
| 建凭证 | 确认厂商存在，否则 `BusinessError("模型厂商不存在")` | 密钥是否非空之外的任何事、上游是否接受这把钥匙、同一厂商下是否已有同名凭证 |
| 改凭证 | `secret` 为空则保持原密文 | 新旧密钥是否重复、是否已过期 |
| 建模型 | 预检查 (`provider_id`, `model_code`) 是否重复 | 单价是否填了、`capabilities` 结构是否合法、上下文长度是否符合厂商规格 |
| 改模型 | 入参不含 `provider_id` 与 `model_code` | 单价改动是否需要审批 |
| 建虚拟模型 | 预检查 `code` 是否重复 | 是否绑了路由、是否绑了护栏与额度 |
| 改虚拟模型 | 入参不含 `code` | `status` 写成 `published` 时不查默认路由 |

最容易被误解的一条是凭证校验。`POST /api/v1/catalog/provider-credentials/{id}/verify` 只做解密校验：解密成功就把 `last_verified_at` 写成当前时刻，返回 `{"verified": bool, "key_prefix": ..., "checked_at": ...}`；解密失败转成 `BusinessError`。

它不向上游厂商发任何请求。代码里的说明写得很直接：上游连通性由数据面在真实调用时验证，控制面只做凭证自身校验。控制台上点一次「验证」，验的是这把密钥能不能被解开，不是这家厂商此刻通不通。

## 5. 对外接口：端点与变更管控落点

### 5.1 端点清单

| 方法 | 路径 | 读权限 | 写权限 |
| --- | --- | --- | --- |
| CRUD | `/api/v1/catalog/providers` | `catalog:provider:read` | `catalog:provider:write` |
| CRUD | `/api/v1/catalog/provider-credentials` | `catalog:credential:read` | `catalog:credential:write` |
| POST | `/api/v1/catalog/provider-credentials/{id}/verify` | — | `catalog:credential:verify` |
| CRUD | `/api/v1/catalog/models` | `catalog:model:read` | `catalog:model:write` |
| CRUD | `/api/v1/catalog/virtual-models` | `catalog:virtual:read` | `catalog:virtual:write` |
| POST | `/api/v1/catalog/virtual-models/{id}/publish` | — | `catalog:virtual:publish` |

四个 CRUD 资源组由通用路由生成器产出，每个资源固定五个动作：列表、详情、创建、更新、删除。校验凭证与发布虚拟模型这两个域特有动作手写端点，各挂一个专门的权限点。

写操作成功之后，审计中间件给这次请求留一行 `audit_logs`。这条留痕覆盖本域的全部六组端点，包括凭证的删除。

### 5.2 列表、搜索与分页的约定

分页参数在本域四个资源上完全一致：`page` 默认 1，`page_size` 默认 20（取值 1 到 200），`keyword` 做多字段模糊匹配，`sort` 的格式是 `字段:asc|desc`。

| 资源 | `keyword` 匹配的字段 | 排序字段不存在时 |
| --- | --- | --- |
| 厂商 | `name` / `code` / `provider_type` | `ValidationError("不支持的排序字段：…")` |
| 厂商凭证 | `name` | 同上 |
| 模型目录 | `model_code` / `display_name` | 同上 |
| 虚拟模型 | `code` / `display_name` | 同上 |

`keyword` 在多个字段之间是「或」的关系：厂商列表里搜 `openai` 会同时命中名称、编码与厂商类型含这个词的行。`sort` 指定的字段必须在模型上真实存在，否则直接抛校验错误，不会静默忽略。

租户过滤上有一处分叉：厂商用 `PublicScopedRepository`，条件是「组织等于本组织，或组织为空」；厂商凭证、模型目录与虚拟模型按本组织严格过滤。公共厂商对所有租户可见，其余三张表里的行不出本组织。

### 5.3 变更管控卡在哪个资源上

变更管控的资源清单由配置项 `change_approval_resources` 决定，默认是 `["route", "quota", "credential", "apikey"]`。本域只有一类资源在清单里：

| 资源 | 创建 | 更新 | 删除 |
| --- | --- | --- | --- |
| 厂商凭证 | 放行 | **被拦**，要求走变更申请 | 放行（吊销要立刻生效） |
| 厂商 | 放行 | 放行 | 放行 |
| 模型目录 | 放行 | 放行 | 放行 |
| 虚拟模型 | 放行 | 放行 | 放行 |

凭证的更新被拦之后，接口返回拒绝，具体流程见 [模块 08 · 变更与审计](/2026/12/27/hub-19-audit/) 与 [业务 11 · 变更管控与审计追溯](/2026/12/25/hub-11-change-control-and-audit/)。

厂商、模型目录、虚拟模型三个资源不受管控。改厂商的接入地址、改模型的单价、改虚拟模型的绑定，这些改动直接生效，落一条审计行。

**创建永远不受管控**。这一条不只对本域成立，但本域受影响的资源多：新厂商、新凭证、新模型、新虚拟模型都是建完即生效。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的十个权限点

| 权限点码 | 描述 | 覆盖的动作 |
| --- | --- | --- |
| `catalog:provider:read` | 查看模型厂商 | 厂商列表与详情 |
| `catalog:provider:write` | 编辑模型厂商 | 厂商的创建、更新、删除 |
| `catalog:credential:read` | 查看厂商凭证 | 凭证列表与详情 |
| `catalog:credential:write` | 编辑厂商凭证 | 凭证的创建、更新、删除 |
| `catalog:credential:verify` | 验证厂商凭证 | 只有一个 `/verify` 端点 |
| `catalog:model:read` | 查看模型目录 | 模型列表与详情 |
| `catalog:model:write` | 编辑模型目录 | 模型的创建、更新、删除 |
| `catalog:virtual:read` | 查看虚拟模型 | 虚拟模型列表与详情 |
| `catalog:virtual:write` | 编辑虚拟模型 | 虚拟模型的创建、更新、删除 |
| `catalog:virtual:publish` | 发布虚拟模型 | 只有一个 `/publish` 端点 |

编码规则是 `catalog:<资源>:<动作>`，四类资源的名字是 `provider`、`credential`、`model`、`virtual`，与前端资源描述符里的名字一一对应。域特有动作各占一个码，不与读写码混用。

### 6.2 五个内置角色各拿到多少

| 角色 | 权限范围 | 本域的权限点 |
| --- | --- | --- |
| 平台超管 `platform_admin` | 全部 68 条 | 10 条 |
| 组织管理员 `org_admin` | 除 `org:organization:write` 外的全部 | 10 条 |
| 运营 `operator` | `overview:` / `catalog:` / `routing:` / `traffic:` / `observability:` 前缀展开 | 10 条 |
| 审计员 `auditor` | `security:` / `audit:` / `observability:` 展开，剔除全部 `:write` | 0 条 |
| 普通成员 `member` | `overview:read`、`system:apikey:read`、`support:notification:read` | 0 条 |

本域的十个码全部落在 `catalog:` 前缀下，所以覆盖这个前缀的三个角色（超管、组织管理员、运营）都拿到完整的十个，审计员与普通成员一个都拿不到。审计员读不到审计日志以外的东西——他们能读日志，但读不到厂商与模型目录；日志里记着「谁改了 `models` 的一条记录」，他们却查不到那条记录现在长什么样。

超管成员（`members.is_super_admin`）绕过所有权限点校验，同时绕过租户过滤。平台管理员与组织管理员的差别在别的域（`org:organization:write`），本域看不出来。

## 7. 控制台：这个域长什么样

### 7.1 四个页面

| 菜单标题 | 路由 | 管理内容 | 页面副标题 |
| --- | --- | --- | --- |
| 模型厂商 | `/catalog/providers` | 厂商编码、名称、类型、协议、接入地址、API 版本、状态、描述 | 维护接入的模型厂商与协议、接入地址 |
| 厂商凭证 | `/catalog/credentials` | 凭证名称、密钥明文、类型、接入地址、权重、优先级、过期时间、状态 | 上游厂商的调用密钥，密文存储、列表只显示前缀；该资源受变更管控，修改需走变更申请 |
| 模型目录 | `/catalog/models` | 模型编码、显示名、能力标签、上下文长度、最大输出长度、输入输出单价每千 token、币种、标签、状态 | 上游模型的目录与计价单价，计价按 token 线性计算 |
| 虚拟模型 | `/catalog/virtual-models` | 默认路由、降级策略、护栏规则、限流规则、额度 ID 的绑定 | 对业务方暴露的服务入口，模型换代时只改路由不改调用方 |

这四页挂在「模型资源」菜单组下，图标是 `Cpu`。菜单路径与接口路径有一处不一致：菜单写 `/catalog/credentials`，接口是 `/api/v1/catalog/provider-credentials`。这个不一致只影响收藏与手输地址，页面自身跳转会走到正确的地方。

### 7.2 表单里的特殊字段与两个行内动作

| 字段或动作 | 位置 | 规则 |
| --- | --- | --- |
| `secret` | 厂商凭证表单 | 密码框，只在创建时可填且必填；列表页只显示 `key_prefix` |
| `code` / `provider_type` | 厂商表单 | 创建与更新都不接受，只能在创建时定下 |
| `is_public` | 厂商表单 | 表单里没有，接口也不接受 |
| 验证 | 厂商凭证行内动作 | 调 `/verify`，回填校验时间与脱敏串 |
| 发布 | 虚拟模型行内动作 | 二次确认「发布后该虚拟模型将对外提供服务，确认发布吗？」，再调 `/publish` |

`secret` 上的 `createOnly` 标记决定了它只在新建时出现；已建好的凭证没有地方能重新填一遍密钥，只能走更新接口。

发布前的确认框只有那一句提示。它不检查当前状态，也不提示这条虚拟模型还没绑默认路由。点了确认之后，若真的没绑路由，接口会回一条 `BusinessError("虚拟模型必须绑定默认路由后才能发布")`。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 出向与入向的外键

| 外键字段 | 指向 | 方向 | 目标域 |
| --- | --- | --- | --- |
| `provider_credentials.provider_id` | `providers.id` | 本域内部 | 模型资源 |
| `models.provider_id` | `providers.id` | 本域内部 | 模型资源 |
| `virtual_models.default_route_id` | `routes.id` | 出向 | 路由策略 |
| `virtual_models.fallback_policy_id` | `fallback_policies.id` | 出向 | 路由策略 |
| `virtual_models.guardrail_rule_id` | `guardrail_rules.id` | 出向 | 安全合规 |
| `virtual_models.ratelimit_rule_id` | `rate_limit_rules.id` | 出向 | 流量管控 |
| `virtual_models.quota_id` | `quotas.id` | 出向 | 流量管控 |
| `gray_releases.target_model_id` | `models.id` | 入向 | 路由策略 |

入向的那一条是唯一一条从别的域指向本域的外键。灰度发布要指定一个新模型作为切流目标，所以它得能引用 `models.id`。

出向的五条全挂在 `virtual_models` 上，而且都可空。**这五条外键是本域与另外三个域的接线点**：模型换代时改的是 `default_route_id`，护栏与额度策略跟着变的是另外两条，调用方始终只认那个服务名。策略本身的语义分别在 [模块 03 · 路由策略](/2026/12/26/hub-14-routing/)、[模块 04 · 流量管控](/2026/12/26/hub-15-traffic/) 与 [模块 07 · 安全合规](/2026/12/27/hub-18-security/) 里。

### 8.2 配置快照装了什么，版本号算在谁头上

数据面通过 `GET /internal/gateway-config` 拉配置快照，按组织打包。落到本域的有四段：

| 下发段 | 内容 | 备注 |
| --- | --- | --- |
| `providers` | 厂商行 | 接入地址与协议 |
| `models` | 模型目录行 | 含两档单价 |
| `credentials` | 厂商凭证 | **解密后的明文密钥**；解密失败时给空串并带 `secret_error` |
| `virtual_models` | 虚拟模型行 | 含五个跨域外键的 id |

`credentials` 段下发的是明文，这是数据面拿钥匙调上游的前提。密文只存在控制面的库里，出库那一刻解密。

配置版本号 `config_version` 不是自增计数器，而是六张表的最后更新时间取最大值算出来的。这六张表是：路由规则、虚拟模型、限流规则、算力额度、护栏规则、降级策略。

| 本域的改动 | 会不会推进 `config_version` |
| --- | --- |
| 改 `virtual_models` 的绑定 | 会 |
| 改 `providers.base_url` | 不会 |
| 改 `provider_credentials` 的密钥 | 不会 |
| 改 `models` 的单价 | 不会 |

本域四张表里只有 `virtual_models` 在那六张之中。**改厂商接入地址、轮换密钥、改模型单价，都不会让数据面重新拉配置**。数据面要等到那六张表里任意一张被改，才会把新的厂商地址、新的密钥、新的单价一起带回去。

模型换代为什么通常能生效：换代要改的是绑在虚拟模型上的路由规则，路由规则在那六张表里。靠改模型目录里的字段来让数据面换配置，这条路走不通。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价是什么 |
| --- | --- | --- |
| 上游连通性探测 | 数据面在真实调用时验证 | 控制面看不出某家厂商此刻是否可用 |
| 密钥轮转与上游配额策略 | 厂商侧与使用方 | `expires_at` 只是记录字段，不驱动任何轮转动作 |
| 模型能力的权威定义 | 厂商文档与实测 | 目录里登记的上下文长度与能力标签可能与实际不符 |
| 阶梯价与缓存命中折扣 | 计价侧（当前未实现） | 单价是手工维护的静态值 |
| 各家协议的差异化适配 | 数据面把协议归一到 OpenAI 兼容 | 非兼容协议要在数据面补适配层，本域只存 `protocol` 字符串 |
| 平台公共厂商的创建 | 种子脚本与运维 | 接口造不出公共厂商行 |
| 虚拟模型的版本与灰度 | 路由域的灰度发布 | 虚拟模型只有发布态与未发布态，没有版本号 |
| 厂商能力的准入评审 | 人的判断 | 目录里可以有协议不兼容、规格对不上的模型 |

### 9.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 模型唯一性只靠服务层预检查 | 数据库无唯一约束 | 并发下可能出现同厂商同名模型两条记录 |
| 凭证没有唯一性检查 | 同一厂商可挂多把同名密钥 | 挑不出哪一把是当前生效的那把 |
| `capabilities` 声明是字典，前端提示是数组 | 按提示填数组会被后端拒 | 这列只能靠手改字典，填不了标签数组 |
| 厂商无法通过接口设为公共 | `is_public` 恒为 `False` | 公共资源只能由种子脚本产生 |
| 凭证过期不自动流转状态 | `expires_at` 过期后 `status` 仍是 `active` | 过期凭证要靠人去改状态 |
| 发布不校验当前状态 | 可重复发布，也能从 `disabled` 直接发布 | 停用的虚拟模型可能被误操作重新启用 |
| 短密钥脱敏后完全看不出区别 | 长度不超过 4 位时整串打码 | 多把短密钥在列表里长得一样 |
| 配置版本号不覆盖本域四张表 | 见 8.2 | 改厂商、凭证、模型目录要等下一次版本推进才下发 |
| 凭证权重与优先级没有消费方 | `weight` 与 `priority` 会随快照下发，控制面没有消费方 | 同厂商多把钥匙之间分不出优先级 |

### 9.3 代码里那些不显然的事实

| 事实 | 表现 | 读代码时容易搞反的地方 |
| --- | --- | --- |
| 虚拟模型可以被绕过发布 | `PUT` 把 `status` 直接写成 `published`，不查默认路由，也不写 `published_at` | 以为更新接口会拦住未绑路由的虚拟模型 |
| 公共厂商造不出来 | `organization_id` 可空、`is_public` 字段都在，但没有接口能写这两个值 | 以为可以自己建一个平台公共厂商给所有租户用 |
| 凭证明文会出库 | 配置快照的 `credentials` 段解密后下发 | 以为密文能一路护到数据面 |
| 改单价不下发 | 单价在 `models` 上，`models` 不参与 `config_version` | 以为改完单价账单口径立刻变 |
| 验证按钮不验上游 | 只解密，不发请求 | 以为「已验证」等于「厂商可用」 |
| 厂商类型可以随手写 | `provider_type` 是自由字符串 | 以为写错会有校验报错 |
| 协议值没有取值表 | `protocol` 只存不下发解释 | 以为写 `anthropic-native` 会被拒 |

对照上游文档写代码时以代码为准。这张表里的每一行，都对应一处照文档实现会做不出来的地方：文档里的唯一约束、`is_public` 的用法、`key_prefix` 的位数、`protocol` 的取值集合、模型能力的数组语义，都与代码不同。

# 模块 02 · 模型资源

> 模型资源域是管理中枢里离上游最近的一块：四张表把「有哪些厂商、拿哪把钥匙、能调哪些模型、对业务方叫什么」固定下来，凭据的加密与脱敏、虚拟模型的发布规则、对外的接口与权限点都落在这里。本篇逐层拆开这张目录，也标出几处文档与代码对不上的地方。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 域的边界、四张表的分工与变更节奏 | 3 节 |
| 2 | 四张表的数据模型 | 厂商、凭证、模型目录、虚拟模型的字段与关系 | 3 节 |
| 3 | 关键字段与实际取值 | 状态、协议、JSON 列与计价数值 | 3 节 |
| 4 | 服务层规则 | 唯一性检查、加密与脱敏、发布前置条件 | 4 节 |
| 5 | 接口清单 | 六个端点组、搜索字段与变更管控关卡 | 2 节 |
| 6 | 权限点 | 十个权限点码与它们覆盖的动作 | 2 节 |
| 7 | 控制台页面与交互 | 四个页面、表单字段语义、两个行内动作 | 3 节 |
| 8 | 与其它域的耦合 | 五个跨域外键、灰度反向依赖、配置快照 | 3 节 |
| 9 | 代码里那些不显然的事实 | 可绕过的校验、约束强度分档、文档与代码的差 | 3 节 |
| 10 | 不做的事与已知限制 | 刻意不管什么、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  A["1 域的边界与分工"] --> B["2 四张表的字段"]
  B --> C["3 关键字段的取值"]
  C --> D["4 服务层规则"]
  D --> E["5 接口清单"]
  E --> F["6 权限点"]
  F --> G["7 控制台交互"]
  G --> H["8 跨域耦合"]
  H --> I["9 代码里不显然的事实"]
  I --> J["10 不做的事与限制"]
```

## 1. 这个域管什么

### 1.1 域的边界：把上游能力固定成一张目录

模型资源域的路由前缀是 `/catalog`，它只做一件事：把「有哪些模型能力可用」这件事变成控制面里可维护、可审计、可下发的数据。

这个域里有四张表，它们分别回答四个不同的问题。

| 表 | 回答的问题 | 一句话定位 |
| --- | --- | --- |
| `providers` | 接的是哪一家上游？ | 厂商登记处 |
| `provider_credentials` | 用哪把钥匙调这家上游？ | 密文密钥库 |
| `models` | 这家上游有哪些模型、卖多少钱？ | 计价依据 |
| `virtual_models` | 业务方按哪个名字来调？ | 对外服务契约 |

四张表串成一条从上游到调用方的链：厂商说明连的是谁，凭证说明拿什么去连，模型目录说明连上之后有什么、什么价，虚拟模型说明调用方看见的是什么。

这个域不管连通性。`verify_credential` 只解密校验，不向上游发请求；4.4 展开这条边界。

### 1.2 四张表之间的四条关系

```mermaid
flowchart LR
  P["providers\n模型厂商"] --> C["provider_credentials\n厂商凭证"]
  P --> M["models\n模型目录"]
  M --> V["virtual_models\n虚拟模型"]
  V -.默认路由.-> R["routes 路由规则"]
  V -.降级策略.-> F["fallback_policies 降级策略"]
  V -.护栏规则.-> G["guardrail_rules 护栏规则"]
  V -.限流规则.-> L["rate_limit_rules 限流规则"]
  V -.算力额度.-> Q["quotas 算力额度"]
```

真实的外键方向有四条：`provider_credentials.provider_id` 与 `models.provider_id` 都指向 `providers.id`。`virtual_models` 自己没有厂商外键，它靠 `default_route_id` 指向路由规则，再由路由规则指向具体的模型目标。

### 1.3 四张表的变更节奏不同

同一域内的四张表由同一批角色操作，但改动频率差得很远，这决定了控制台上的操作重心落在哪张表上。

| 表 | 什么时候变 | 典型动作 |
| --- | --- | --- |
| `providers` | 接一家新厂商时 | 一次性登记，之后很少动 |
| `provider_credentials` | 密钥到期、轮换、被吊销时 | 周期性改，且受变更管控 |
| `models` | 上游上新模型、调价时 | 增量添加，单价偶尔改 |
| `virtual_models` | 业务方要换服务名或换默认路由时 | 少建多改，改动直接波及调用方 |

`providers.code` 上有数据库级唯一约束，换厂商等于换一家厂商，所以这个字段在创建与更新两个入参里都被拿掉了。

## 2. 四张表的数据模型

### 2.1 providers：厂商是平台公共资源

| 字段 | 类型 | 约束与默认值 |
| --- | --- | --- |
| `id` | String(36) | UUID4 主键 |
| `organization_id` | String(36)? | 可空、带索引；为空表示平台公共资源 |
| `code` | String(64) | **数据库级唯一约束** |
| `name` | String(128) | 厂商名称 |
| `provider_type` | String(32) | 自由字符串，无枚举约束 |
| `protocol` | String(32) | 默认 `"openai-compatible"` |
| `base_url` | String(512) | 接入地址 |
| `api_version` | String(64)? | 可空 |
| `is_public` | Boolean | 默认 `False` |
| `status` | String(16) | 默认 `"active"` |
| `description` | Text? | 可空 |
| `created_at` / `updated_at` | DateTime | 带时区 |
| `is_deleted` | Boolean | 软删标记 |

这张表用的是 `PublicScopedRepository`，查询条件是「组织等于本组织，或组织为空」，所以平台公共厂商对所有租户可见，其余租户自建的厂商只在自己组织内可见。

### 2.2 provider_credentials：密钥只以密文形态存在

| 字段 | 类型 | 约束与默认值 |
| --- | --- | --- |
| `provider_id` | String(36) | 外键指向 `providers.id` |
| `name` | String(128) | 凭证名称 |
| `credential_type` | String(32) | 默认 `"api_key"` |
| `secret_cipher` | Text | **密文**，Fernet 加密后的结果 |
| `key_prefix` | String(16)? | 脱敏展示串，明文密钥的末尾 4 位 |
| `endpoint_url` | String(512)? | 可空的独立接入地址 |
| `weight` | Integer | 默认 `100` |
| `priority` | Integer | 默认 `0` |
| `status` | String(16) | 默认 `"active"` |
| `expires_at` | DateTime(tz)? | 可空，凭证过期时间 |
| `last_verified_at` | DateTime(tz)? | 可空，最近一次校验时间 |

`secret_cipher` 是这张表的关键：明文密钥只在请求进来的时候存在，落库之前就被加密，更新接口里的 `secret` 也不再回写任何明文列。

同一张表里的 `weight` 与 `priority` 目前没有消费方。它们被序列化进配置快照交给数据面，本仓库不读这两个值。

### 2.3 models 与 virtual_models：目录与对外契约

`models` 登记上游模型与对外计价的单价。

| 字段 | 类型 | 约束与默认值 |
| --- | --- | --- |
| `provider_id` | String(36) | 外键指向 `providers.id` |
| `model_code` | String(128) | 上游侧的模型名 |
| `display_name` | String(128) | 展示名 |
| `capabilities` | JSON | ORM 声明为 `dict \| None` |
| `tags` | JSON | ORM 声明为 `list \| None` |
| `context_length` | Integer? | 可空 |
| `max_output_tokens` | Integer? | 可空 |
| `input_price_per_1k` | Float | 默认 `0.0` |
| `output_price_per_1k` | Float | 默认 `0.0` |
| `currency` | String(8) | 默认 `"CNY"` |
| `status` | String(16) | 默认 `"active"` |
| `description` | Text? | 可空 |

`virtual_models` 是对业务方暴露的服务名，它不带厂商外键，靠五个可空的跨域外键把策略绑在一起。

| 字段 | 类型 | 指向 |
| --- | --- | --- |
| `code` | String(128) | 对外服务名 |
| `display_name` | String(128) | 展示名 |
| `status` | String(16) | 默认 `"draft"` |
| `tags` | JSON | `list \| None` |
| `published_at` | DateTime(tz)? | 发布时刻 |
| `default_route_id` | String(36)? | `routes.id` |
| `fallback_policy_id` | String(36)? | `fallback_policies.id` |
| `guardrail_rule_id` | String(36)? | `guardrail_rules.id` |
| `ratelimit_rule_id` | String(36)? | `rate_limit_rules.id` |
| `quota_id` | String(36)? | `quotas.id` |

`virtual_models.status` 是这个域里唯一有后端枚举约束的字段：`VirtualModelStatus` 取 `draft` / `published` / `disabled`。这个枚举只用在 `VirtualModelUpdate.status` 的入参校验上，模型目录与厂商凭证的 `status` 都没有类似约束。

## 3. 关键字段与实际取值

### 3.1 状态字段：后端是裸字符串，取值靠默认值与前端下拉

| 字段 | 代码默认值 | 前端下拉取值 |
| --- | --- | --- |
| `providers.status` | `"active"` | active(启用) / inactive(停用) / disabled(禁用) / pending(待处理) / archived(已归档) |
| `provider_credentials.status` | `"active"` | 同上 |
| `models.status` | `"active"` | 同上 |
| `virtual_models.status` | `"draft"` | 同上，另受 `VirtualModelStatus` 约束 |

后端除了 `virtual_models` 之外没有对 `status` 做枚举校验，写进什么就存什么。前端那五个取值是下拉里给出的选项，后端并不知道这份清单的存在。存进库里一个 `archived`，接口照收不误。

### 3.2 三个自由字符串字段

| 字段 | 取值来源 | 说明 |
| --- | --- | --- |
| `providers.protocol` | 默认 `"openai-compatible"`，无枚举 | 前端下拉给 openai-compatible(OpenAI 兼容) / anthropic(Anthropic 原生) / custom(自定义) |
| `providers.provider_type` | 完全自由 | 前端是自由文本输入框，代码里没有取值表 |
| `provider_credentials.credential_type` | 默认 `"api_key"`，无枚举 | 前端下拉给出若干类型 |

这三个字段的共同点是：后端只负责存下来，怎么解释由数据面与前端决定。厂商类型写 `qwen` 还是写 `qwen-2`，对控制面没有区别。

### 3.3 JSON 列与计价数值

| 列 | 声明类型 | 种子数据形态 | 前端表单提示 |
| --- | --- | --- | --- |
| `models.capabilities` | `dict \| None` | `{"chat": True, ...}` | `如 ["chat","tool_call"]`（数组写法） |
| `models.tags` | `list \| None` | 标签数组 | 标签数组 |
| `virtual_models.tags` | `list \| None` | 标签数组 | 标签数组 |

`capabilities` 是这个域里唯一一个「声明是对象、提示是数组」的列，两边对不上。

计价数值在 `models` 表上是四个字段：`input_price_per_1k` 与 `output_price_per_1k` 两档单价，`currency` 默认 `"CNY"`，两档单价的默认值都是 `0.0`。单价为 `0.0` 意味着这条模型不参与计价。

上下文长度与最大输出长度 `context_length` / `max_output_tokens` 都可空，空值表示不限或未登记。

## 4. 服务层规则：唯一性、加密与脱敏、发布

### 4.1 三处唯一性检查，强度各不相同

| 资源 | 检查方式 | 触发时的错误 |
| --- | --- | --- |
| 厂商 `code` | 数据库唯一约束 + 服务层预检查 | `ConflictError("厂商编码已存在")` |
| 模型 `(provider_id, model_code)` | **只有服务层预检查**，数据库没有这个约束 | `ConflictError("该厂商下已存在同名模型")` |
| 虚拟模型 `code` | 服务层预检查 | `ConflictError("虚拟模型编码已存在")` |
| 厂商凭证 | **没有唯一性检查** | 无 |

厂商凭证这一格是空的：同一厂商下可以挂多把同名同类型的密钥，控制台与接口都不拦。

模型的检查是一次 `select` 加一次判断，两个并发请求可能同时通过预检查，各自插入一条同名模型。

### 4.2 加密与脱敏

凭证创建与更新走同一套处理：先校验厂商存在，不存在则抛 `BusinessError("模型厂商不存在")`；然后把明文密钥加密后写入 `secret_cipher`，把脱敏串写入 `key_prefix`。

| 环节 | 实现 | 细节 |
| --- | --- | --- |
| 加密 | Fernet 对称加密 | 主密钥由 `SHA-256(SECRET_KEY)` 转 urlsafe-b64 得出 |
| 解密失败 | 抛 `ValueError("密文无法解密，可能主密钥已变更")` | 主密钥轮换之后，旧密文即失效 |
| 脱敏 | `mask(plaintext, keep=4)` | **保留末尾 4 位**，前面补 `*`；长度不超过 4 位时整串打码 |

更新时 `secret` 传空表示不动密文，密文与脱敏串保持原值；传了非空值才重新加密并重算脱敏串。

### 4.3 发布虚拟模型

```mermaid
flowchart TD
  A["POST /catalog/virtual-models/{id}/publish"] --> B{"default_route_id 非空?"}
  B -->|否| C["BusinessError\n虚拟模型必须绑定默认路由后才能发布"]
  B -->|是| D["status 置为 published"]
  D --> E["published_at 记为当前 UTC 时刻"]
  E --> F["返回发布结果"]
```

发布只做两件事：检查有没有绑默认路由，然后置状态与时间戳。它不检查当前状态，所以对一条 `disabled` 的虚拟模型调用发布接口，同样会把它置成 `published`。

### 4.4 凭证校验做什么、不做什么

`POST /catalog/provider-credentials/{id}/verify` 只做解密校验：解密成功就把 `last_verified_at` 写成当前时刻，返回 `{"verified": bool, "key_prefix": ..., "checked_at": ...}`；解密失败转成 `BusinessError`。

它不向上游厂商发任何请求。代码里的说明写得很直接：上游连通性由数据面在真实调用时验证，控制面只做凭证自身校验。控制台点一次「验证」，验的是这把密钥能不能被解开，不是这家厂商此刻通不通。

## 5. 接口清单

### 5.1 六个端点组

| 方法 | 路径 | 读权限 | 写权限 |
| --- | --- | --- | --- |
| CRUD | `/api/v1/catalog/providers` | `catalog:provider:read` | `catalog:provider:write` |
| CRUD | `/api/v1/catalog/provider-credentials` | `catalog:credential:read` | `catalog:credential:write` |
| POST | `/api/v1/catalog/provider-credentials/{id}/verify` | — | `catalog:credential:verify` |
| CRUD | `/api/v1/catalog/models` | `catalog:model:read` | `catalog:model:write` |
| CRUD | `/api/v1/catalog/virtual-models` | `catalog:virtual:read` | `catalog:virtual:write` |
| POST | `/api/v1/catalog/virtual-models/{id}/publish` | — | `catalog:virtual:publish` |

CRUD 组由通用路由生成器产出，固定五个动作：列表、详情、创建、更新、删除。两个域特有动作手写端点，各自挂一个专门的权限点。

### 5.2 列表的搜索字段与变更管控关卡

| 资源 | 关键词搜索字段 | 变更管控 |
| --- | --- | --- |
| 厂商 | `name` / `code` / `provider_type` | 无 |
| 厂商凭证 | `name` | **PUT 受管控，DELETE 放行** |
| 模型目录 | `model_code` / `display_name` | 无 |
| 虚拟模型 | `code` / `display_name` | 无 |

凭证是这个域里唯一被变更管控罩住的资源，管控类型是 `credential`。更新被拦下来，要求走变更申请；删除（吊销）始终放行。

分页参数统一是 `page` / `page_size` / `keyword` / `sort`。厂商与虚拟模型按「组织等于本组织，或组织为空」过滤，厂商凭证与模型目录按本组织严格过滤。

## 6. 权限点

### 6.1 十个权限点

| 权限点码 | 描述 |
| --- | --- |
| `catalog:provider:read` | 查看模型厂商 |
| `catalog:provider:write` | 编辑模型厂商 |
| `catalog:credential:read` | 查看厂商凭证 |
| `catalog:credential:write` | 编辑厂商凭证 |
| `catalog:credential:verify` | 验证厂商凭证 |
| `catalog:model:read` | 查看模型目录 |
| `catalog:model:write` | 编辑模型目录 |
| `catalog:virtual:read` | 查看虚拟模型 |
| `catalog:virtual:write` | 编辑虚拟模型 |
| `catalog:virtual:publish` | 发布虚拟模型 |

### 6.2 一个动作一个码，读与写分开

十个码覆盖四类资源，每类资源一个读码、一个写码，域特有动作另给码。

| 类别 | 码 | 挂在哪 |
| --- | --- | --- |
| 标准读写 | `catalog:<资源>:read` / `catalog:<资源>:write` | 列表与详情挂读码，创建、更新、删除挂写码 |
| 凭证校验 | `catalog:credential:verify` | 只挂在 `/verify` 一个端点上 |
| 虚拟模型发布 | `catalog:virtual:publish` | 只挂在 `/publish` 一个端点上 |

四类资源的名字分别是 `provider`、`credential`、`model`、`virtual`，与前端资源描述符里的名字一一对应。`is_super_admin` 的成员绕过这十个码的校验。

## 7. 控制台页面与交互

### 7.1 四个页面

| 菜单标题 | 路由 | 管理内容 | 页面副标题 |
| --- | --- | --- | --- |
| 模型厂商 | `/catalog/providers` | 厂商编码、名称、类型、协议、接入地址、API 版本、状态、描述 | 维护接入的模型厂商与协议、接入地址 |
| 厂商凭证 | `/catalog/credentials` | 凭证名称、密钥明文、类型、接入地址、权重、优先级、过期时间、状态 | 上游厂商的调用密钥，密文存储、列表只显示前缀；该资源受变更管控，修改需走变更申请 |
| 模型目录 | `/catalog/models` | 模型编码、显示名、能力标签、上下文长度、最大输出长度、输入输出单价每千 token、币种、标签、状态 | 上游模型的目录与计价单价，计价按 token 线性计算 |
| 虚拟模型 | `/catalog/virtual-models` | 默认路由、降级策略、护栏规则、限流规则、额度 ID 的绑定 | 对业务方暴露的服务入口，模型换代时只改路由不改调用方 |

菜单路径与接口路径有一处不一致：菜单写 `/catalog/credentials`，接口是 `/catalog/provider-credentials`。这组页面挂在「模型资源」菜单组下，图标是 `Cpu`。

### 7.2 表单里三个特殊字段

| 字段 | 位置 | 规则 |
| --- | --- | --- |
| `secret` | 厂商凭证表单 | 类型是密码框，只在创建时可填且必填；列表里只显示 `key_prefix` |
| `code` / `provider_type` | 厂商表单 | 创建与更新都不接受，只能在创建时定下 |
| `is_public` | 厂商表单 | 表单里没有这个字段，接口也不接受，厂商无法通过接口设成公共 |

`secret` 的 `createOnly` 标记决定了它只在新建时出现。厂商的编码与类型被拿掉之后，厂商的身份就固定在创建那一刻，改不动。

### 7.3 两个行内动作

| 动作 | 位置 | 交互 |
| --- | --- | --- |
| 验证 | 厂商凭证行 | 调 `/verify`，回填校验时间与脱敏串 |
| 发布 | 虚拟模型行 | 二次确认「发布后该虚拟模型将对外提供服务，确认发布吗？」，再调 `/publish` |

发布前的确认框只有一句提示，不检查当前状态，也不提示未绑定默认路由的情况。

## 8. 与其它域的耦合

### 8.1 虚拟模型的五个跨域外键

`virtual_models` 上有五个可空外键，分别指向三个业务域。

| 外键字段 | 目标表 | 目标域 |
| --- | --- | --- |
| `default_route_id` | `routes` | 路由策略 |
| `fallback_policy_id` | `fallback_policies` | 路由策略 |
| `guardrail_rule_id` | `guardrail_rules` | 安全合规 |
| `ratelimit_rule_id` | `rate_limit_rules` | 流量管控 |
| `quota_id` | `quotas` | 流量管控 |

五个外键全部可空，所以一条虚拟模型可以在什么策略都不绑的状态下建出来。发布这一动作只对 `default_route_id` 有要求，其余四个绑不绑都不影响发布。

### 8.2 一处反向依赖

`gray_releases.target_model_id` 指向 `models.id`，这是路由策略域对模型资源域的引用，也是「模型资源 → 路由策略」这条主链之外唯一一条反向边。

其余方向都从模型资源域出去：`models.provider_id` 与 `provider_credentials.provider_id` 指向本域的 `providers`，`virtual_models` 的五个外键指向三个别的域。

### 8.3 配置快照与版本号

数据面拉取的配置快照里包含模型资源域的四张表：厂商、厂商凭证、模型目录、虚拟模型。凭证那一段是解密后的明文密钥。

配置版本号由六张表的最后更新时间算出：路由规则、虚拟模型、限流规则、算力额度、护栏规则、降级策略。厂商、厂商凭证、模型目录、缓存策略都不在这六张表里。

后果是：改模型目录里的单价、改厂商的接入地址、轮换一把厂商密钥，都不会推进 `config_version`，数据面不会因为这些改动重新拉取配置。模型换代要生效，靠的是改绑定在虚拟模型上的路由规则，而那六张表里有路由规则。

## 9. 代码里那些不显然的事实

### 9.1 有两条路能绕过发布校验

| 路径 | 做法 | 结果 |
| --- | --- | --- |
| `POST /catalog/virtual-models/{id}/publish` | 走发布端点 | 没有 `default_route_id` 时被 `BusinessError` 拒绝 |
| `PUT /catalog/virtual-models/{id}` | 把 `status` 直接写成 `"published"` | 校验被绕开，状态直接变成已发布 |

`VirtualModelUpdate.status` 接受 `VirtualModelStatus` 的三个取值，其中就包含 `published`。走更新接口写这个值，不检查默认路由，也不写 `published_at`。

### 9.2 约束强度分三档

| 资源 | 约束落在哪 | 并发下的表现 |
| --- | --- | --- |
| 厂商 `code` | 数据库唯一约束 | 数据库挡住重复插入，接口返回 409 |
| 虚拟模型 `code` | 服务层预检查 | 两个并发请求可能都通过预检查 |
| 模型 `(provider_id, model_code)` | 服务层预检查 | 同样有窗口，数据库不兜底 |
| 厂商凭证 | 无 | 同名同类型可以重复添加 |

厂商那一档之所以稳，是因为 `providers.code` 上有数据库级的唯一约束。虚拟模型与模型只有一次 `select`，并发窗口真实存在。

### 9.3 文档与代码对不上的取值

| 字段 | 文档里的说法 | 代码里的实际 |
| --- | --- | --- |
| `provider_credentials.key_prefix` | 脱敏后展示 6 位 | `mask(secret, 4)`，保留末尾 4 位 |
| `providers.protocol` | openai-compatible / anthropic-native 两值 | 无枚举，默认 `openai-compatible` |
| `providers.provider_type` | openai / anthropic / qwen / deepseek / glm / ollama / custom | 自由字符串，无枚举约束 |
| `models.capabilities` | 数组语义，形如 chat / embedding | ORM 声明为 dict，种子写 `{"chat": True, ...}` |
| `models` 唯一约束 | 有 `(provider_id, model_code)` | 数据库没有这个约束 |
| `provider_credentials.status` | 有 `expired` 取值 | 无枚举，也不自动流转 |
| 平台公共厂商 | `organization_id` 为空即公共 | 没有接口能造出这种行 |

对照文档写代码时以代码为准。这张表里的每一行，都对应一处「照文档实现会做不出来」的地方。

## 10. 不做的事与已知限制

### 10.1 刻意不管什么

| 不做什么 | 交给谁 | 代价是什么 |
| --- | --- | --- |
| 上游连通性探测 | 数据面在真实调用时验证 | 控制面看不出某家厂商此刻是否可用 |
| 密钥轮转与上游配额策略 | 厂商侧与使用方 | `expires_at` 只是记录字段，不驱动任何轮转动作 |
| 模型能力的权威定义 | 厂商文档与实测 | 目录里声明的上下文长度与能力标签可能与实际不符 |
| 阶梯价与缓存命中折扣 | 计价域（暂不实现） | 单价是手工维护的静态值 |
| 各家协议的差异化适配 | 网关引擎把协议归一到 OpenAI 兼容 | 非兼容协议要在引擎侧补适配层，控制面只存 `protocol` 字符串 |
| 平台公共厂商的创建 | 种子脚本与运维 | 接口造不出公共厂商行 |
| 虚拟模型的版本与灰度 | 路由域的灰度发布 | 虚拟模型只有「已发布 / 未发布」两态，没有版本 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 模型唯一性只靠服务层预检查 | 数据库无唯一约束 | 并发下可能出现同名模型两条记录 |
| 凭证没有唯一性检查 | 同一厂商可挂多把同名密钥 | 挑不出哪一把是当前生效的那把 |
| `capabilities` 声明是 dict，前端提示是数组 | 按提示填数组会被后端拒 | 这列只能靠手改字典，填不了标签数组 |
| 厂商无法通过接口设为公共 | `is_public` 恒为 `False` | 公共资源只能由种子脚本产生 |
| 凭证过期不自动流转状态 | `expires_at` 过期后 `status` 仍是 `active` | 过期凭证要靠人去改状态 |
| 发布不校验当前状态 | 可重复发布，也能从 `disabled` 直接发布 | 停用的虚拟模型可能被误操作重新启用 |
| 短密钥脱敏后完全看不出区别 | 长度不超过 4 位时整串打码 | 多把短密钥在列表里长得一样 |
| 配置版本号不覆盖本域四张表 | 改厂商、凭证、模型目录不推进 `config_version` | 数据面要等下一次版本推进才拿到这些改动 |
| 凭证权重与优先级没有消费方 | `weight` / `priority` 只存不下发 | 同厂商多把密钥之间暂时分不出优先级 |

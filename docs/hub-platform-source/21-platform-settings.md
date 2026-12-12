# 模块 10 · 平台设置

> 平台设置域管四张表：品牌与界面定制、通知与告警渠道、异常告警规则、开放平台密钥；前三张决定登录页与控制台长什么样、告警怎么触发，第四张决定业务系统拿什么凭据来调通道。本篇逐表拆字段、拆端点、拆权限点，并把几处「声明了却没人读」的地方标出来。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 四张表的分工、三个使用面、与其它域的耦合方向 | 3 节 |
| 2 | 四张表的数据模型 | 逐表列字段、类型、默认值与约束 | 4 节 |
| 3 | 品牌与界面：为什么登录页要一个公开接口 | 令牌之前的渲染、平台级记录的选择、公开契约的字段边界 | 3 节 |
| 4 | 通知渠道 | 类型集合、配置与密钥字段、测试接口登记了什么 | 3 节 |
| 5 | 告警规则：声明在平台设置，求值在概览域 | 规则字段、求值链路、哪些字段没有读者 | 3 节 |
| 6 | 开放平台密钥：哈希、轮换与吊销 | 生成与存储、两种生命周期、与厂商凭证的存储差异 | 3 节 |
| 7 | 接口清单与权限点 | 十九个业务端点、两个公开端点、九个权限点 | 3 节 |
| 8 | 控制台页面与交互 | 四个菜单页、JSON 参数弹窗、密钥页的动作与提示语 | 3 节 |
| 9 | 代码里那些不显然的事实 | 存着没人读的字段、前后端口径出入、读契约与写契约的差别 | 3 节 |
| 10 | 不做的事与已知限制 | 刻意不管的部分、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  C1["1 · 这个域管什么"] --> C2["2 · 四张表的数据模型"]
  C2 --> C3["3 · 品牌与界面"]
  C3 --> C4["4 · 通知渠道"]
  C4 --> C5["5 · 告警规则"]
  C5 --> C6["6 · 开放平台密钥"]
  C6 --> C7["7 · 接口清单与权限点"]
  C7 --> C8["8 · 控制台页面与交互"]
  C8 --> C9["9 · 不显然的事实"]
  C9 --> C10["10 · 不做的事与已知限制"]
  B["品牌与界面定制\nbrand_settings"] --> LOGIN["登录页\nGET /api/v1/public/brand"]
  N["通知与告警渠道\nnotify_channels"] --> DISP["通知服务投递\n站内 + 外部渠道"]
  R["异常告警规则\nalert_rules"] --> EVAL["规则求值\nPOST /internal/alert-evaluation"]
  K["开放平台密钥\napi_keys"] --> CALL["业务系统调用\n持密钥"]
```

## 1. 这个域管什么

### 1.1 四张表的分工

平台设置域的路由前缀是 `/system`，包含四张表。它们互不相干，改动原因各不相同。

| 表 | 装什么 | 谁改 | 改动的后果落在哪 |
| --- | --- | --- | --- |
| `brand_settings` | 登录页与控制台的外观 | 平台管理员 | 未认证访客看到的登录页 |
| `notify_channels` | 告警与站内通知的外部投递目标 | 平台管理员、值班人员 | 通知发出时真正走的那条出口 |
| `alert_rules` | 什么指标、多大阈值算异常 | 平台管理员、值班人员 | 概览域求值时产生不产生告警 |
| `api_keys` | 业务系统调用通道的凭据 | 平台管理员、接入方 | 网关侧放不放行这一次调用 |

四张表放在一起的理由不是功能相近，而是它们都由平台管理员这一类角色在同一个控制台里维护，改动节奏一样。把它们放在同一个域里，权限点也就自然形成四组读写加一组轮换。

### 1.2 三个使用面

这个域的数据流向三个互不相同的面。

```mermaid
flowchart LR
  CONSOLE["控制台\n已登录成员"] --> B["brand_settings"]
  CONSOLE --> N["notify_channels"]
  CONSOLE --> R["alert_rules"]
  CONSOLE --> K["api_keys"]
  ANON["登录页访客\n未认证"] --> PB["GET /api/v1/public/brand"]
  PB --> B
  APP["业务系统\n持开放平台密钥"] --> K
  N --> DISP["通知服务投递"]
  R --> EVAL["告警求值\n概览域"]
```

| 使用面 | 读什么 | 鉴权方式 |
| --- | --- | --- |
| 登录页 | `brand_settings` 的展示字段 | 无鉴权，走 `/public` 前缀的独立路由 |
| 控制台 | 四张表的全量字段 | 成员 JWT 加权限点 |
| 业务系统 | `api_keys` 的凭据 | 密钥本身，网关侧校验 |

一个未认证的访客能读到的只有品牌展示字段。渠道、规则、密钥这三张表的全部内容都要经过权限点。

### 1.3 与其它域的耦合方向

平台设置是配置方，不是执行方。这个域把声明写进库，真正的执行在别的域里。

| 声明在这里 | 执行在别处 | 耦合方式 |
| --- | --- | --- |
| 告警规则 | 概览域的告警求值服务 | 规则表被求值逻辑读取 |
| 通知渠道 | 运营支持域的通知服务 | 渠道表被投递逻辑读取 |
| 开放平台密钥 | 数据面网关引擎 | 密钥随用量回传被记账，凭据校验在网关侧 |

依赖方向是从本域指向这些域，没有反向依赖：本域不读它们的表，也不写它们的行。

## 2. 四张表的数据模型

### 2.1 `brand_settings`：品牌与界面定制

表注释写的是「组织级单例」，但表上没有任何唯一约束——它只有通用混入带来的字段。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `logo_url` | String(512)? | 标识图地址 |
| `favicon_url` | String(512)? | 站点图标地址 |
| `primary_color` | String(32)? | 主色 |
| `login_bg_url` | String(512)? | 登录页背景图地址 |
| `custom_css` | Text? | 自定义样式 |
| `custom_js` | Text? | 自定义脚本 |
| `footer_text` | String(255)? | 页脚文字 |
| `theme` | String(16) | 默认 `"auto"` |
| `extra` | JSON? | 扩展配置 |

`theme` 的取值由前端给出：`auto`（跟随系统）、`light`、`dark`。后端只存字符串，不校验。

### 2.2 `notify_channels`：通知与告警渠道

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | String(128) | 渠道名称 |
| `channel_type` | String(32) | 渠道类型，自由字符串 |
| `config` | JSON? | 渠道参数 |
| `secret` | String(255)? | 密钥或口令，明文入库 |
| `status` | String(16) | 默认 `"active"` |
| `is_default` | Boolean | 默认 `False` |
| `last_test_at` | DateTime(tz)? | 最近一次测试时间 |

`status` 的取值集合是 `ResourceStatus`：`active`、`inactive`、`disabled`、`pending`、`archived`。只有 `active` 的渠道会被投递逻辑选中。

### 2.3 `alert_rules`：异常告警规则

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | String(128) | 规则名称 |
| `metric` | String(32) | 监控指标，自由字符串 |
| `comparator` | String(8) | 比较符，默认 `"gt"` |
| `threshold` | Float | 阈值，默认 `0.0` |
| `duration_seconds` | Integer | 统计窗口秒数，默认 `60` |
| `severity` | String(16) | 默认 `"warning"`，取值 `info` / `warning` / `critical` |
| `scope` | JSON? | 适用范围 |
| `channel_ids` | JSON? | 通知渠道 ID 列表 |
| `notify_target` | JSON? | 通知对象 |
| `enabled` | Boolean | 默认 `True` |
| `silence_window_minutes` | Integer | 静默窗口分钟数，默认 `30` |
| `description` | Text? | 说明 |

`severity` 由 `AlertSeverity` 枚举在 Schema 层校验，另外两个字段不是：`metric` 与 `comparator` 都是自由字符串，写错不报错。

### 2.4 `api_keys`：开放平台密钥

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | String(128) | 密钥名称 |
| `key_prefix` | String(16) | 明文前缀，建索引 |
| `key_hash` | String(128) | SHA-256 十六进制摘要 |
| `scopes` | JSON? | 授权范围 |
| `quota_id` | String(36)? | 外键指向 `quotas` |
| `rate_limit_rule_id` | String(36)? | 外键指向 `rate_limit_rules` |
| `status` | String(16) | 默认 `"active"` |
| `expires_at` | DateTime(tz)? | 过期时间 |
| `last_used_at` | DateTime(tz)? | 最近使用时间 |
| `last_used_ip` | String(64)? | 最近来源 IP |
| `created_by` | String(36)? | 外键指向 `members` |

两个外键指向流量管控域的表，但绑定动作本身发生在流量管控那一侧（额度按密钥归属扣减），密钥这一侧存的是引用的反方向。

## 3. 品牌与界面：为什么登录页要一个公开接口

### 3.1 令牌之前的渲染

登录页要在用户提交口令之前就显示标识、主色、背景与页脚，而此刻还没有令牌，没有成员身份，也没有权限点可用。所以品牌信息不能走 `/api/v1/system/brand-settings`——那个端点要 `system:brand:read`。

平台的做法是另开一个无鉴权的只读路由组：

```text
GET /api/v1/public/brand      登录页要的展示字段
GET /api/v1/public/demo-accounts   演示账号，仅开发环境
```

`public` 路由挂在与业务路由同一个 API 前缀下，但物理分组独立，便于审计时把「对外暴露了什么」和「内部接口做了什么」分开看。前端拉取这两个接口都做了容错：品牌拉不到就回落内置默认，演示账号拉不到就不显示那个区块，登录本身不受影响。

### 3.2 选哪一条记录

品牌表里可以有多行，取哪一行由两条路径分别决定。

| 路径 | 候选范围 | 选取规则 |
| --- | --- | --- |
| `GET /public/brand` | `organization_id` 为空的行 | 优先平台级那行，没有就退回候选里的第一行 |
| `GET /system/brand-settings` | 当前会话可见的行 | 同一条优先规则，列表按 `created_at` 倒序取第一页一条 |

平台级的意思是 `organization_id` 为空——这行不属于任何租户。

两条路径取的行可能不同：公开接口固定读平台级那行，控制台的读写接口读的是当前组织可见的行（超管跨租户时读全库最新的一行）。组织管理员在控制台里改完品牌，登录页未必跟着变——改的是控制台那条记录，读的是平台级那条记录。

### 3.3 公开契约只暴露展示字段

公开接口的响应模型是独立的 `PublicBrandRead`，只有五个字段：

| 字段 | 登录页用途 |
| --- | --- |
| `logo_url` | 左上角标识 |
| `favicon_url` | 浏览器标签图标 |
| `primary_color` | 主色 |
| `login_bg_url` | 登录页背景 |
| `footer_text` | 页脚文字 |

`custom_css`、`custom_js`、`extra` 不在公开契约里。这三个字段的内容是可执行的——样式与脚本一旦由未认证访客能取到的接口下发，等于把一段代码注入到登录页上。控制台的 `BrandSettingRead` 仍然返回它们，所以管理员在控制台里能看到自己填了什么。

`GET /api/v1/public/demo-accounts` 在生产环境返回 404。开发环境里它从 `code` 为 `demo` 的组织里取活跃成员，连上角色名，最多返回八条，只给用户名、显示名与角色标签，不含口令。

## 4. 通知渠道

### 4.1 类型集合

`channel_type` 是自由字符串，但投递实现认识的只有五种：

| 类型 | 投递方式 | `config` 里要有的东西 |
| --- | --- | --- |
| `email` | SMTP | `host`、`port`（默认 25）、`to` 列表、`username` |
| `webhook` | HTTP POST | `url` |
| `dingtalk` | HTTP POST | `url` |
| `feishu` | HTTP POST | `url` |
| `wecom` | HTTP POST | `url` |

四种群机器人走同一段代码，区别只在 `config` 里填的地址指向哪个平台。`config.headers` 可以给 Webhook 请求带上自定义头。

控制台的下拉与后端一致，也是这五种。写成别的值，保存不会拦，等到真有事件要投递时才会在通知服务里抛「不支持的通知渠道类型」。

### 4.2 配置与密钥字段

`config` 装渠道参数，`secret` 装口令。两者的分工是：能公开的参数放 `config`，需要保密的那部分放 `secret`。

邮件渠道的取口令顺序是 `config.password` 优先、`secret` 兜底。发信地址 `config.from` 不填时用 `dahun@localhost`。

`secret` 是明文入库的。这一列在库里存的是能直接用的口令，不做加密，与厂商凭证的处理方式相反（第 6.3 节对比这两者）。渠道的读取响应模型也不回显 `secret`——`NotifyChannelRead` 里没有这一列，控制台要用时只能重新填。

### 4.3 「测试」接口登记了什么

`POST /system/notify-channels/{id}/test` 是一次连通性登记，不是真的发一条消息。

| 步骤 | 行为 |
| --- | --- |
| 读渠道 | 渠道不存在返回 404 |
| 检查配置 | `config` 为空返回「渠道尚未配置参数，无法测试」 |
| 写时间 | 把 `last_test_at` 置为当前时间 |
| 返回 | `channel_id`、`channel_type`、`tested_at`、`config_valid: true` |

`config_valid` 恒为 `true`——这个字段表达的是「配置非空」，不是「通道可达」。控制台拿到这个结果会弹一个框显示「配置校验：通过」，所以它证明的是参数填了，证明不了消息能收到。

## 5. 告警规则：声明在平台设置，求值在概览域

### 5.1 规则字段与默认值

规则表 `alert_rules` 属于平台设置域，但产生告警的代码在概览域的告警服务里。表本身只存声明。

| 字段 | 默认值 | 声明的是什么 |
| --- | --- | --- |
| `metric` | 无 | 盯哪个指标 |
| `comparator` | `"gt"` | 大于还是小于 |
| `threshold` | `0.0` | 阈值 |
| `duration_seconds` | `60` | 统计窗口 |
| `severity` | `"warning"` | 命中后的级别 |
| `enabled` | `True` | 是否参与求值 |
| `scope` | 空 | 适用范围 |
| `channel_ids` | 空 | 命中后通知哪几个渠道 |
| `notify_target` | 空 | 命中后通知谁 |
| `silence_window_minutes` | `30` | 静默多久 |

求值的入口是内部接口 `POST /internal/alert-evaluation`，由定时任务调用。控制面不自带调度器。

### 5.2 求值链路读了哪些字段

求值逻辑真正读取的字段是一小撮：

| 读到的字段 | 用途 |
| --- | --- |
| `enabled` | 决定这条规则是否参与本轮求值 |
| `metric` | 决定统计哪个指标 |
| `comparator` + `threshold` | 决定命中条件 |
| `duration_seconds` | 决定统计窗口长度，被强制抬到至少 60 秒 |
| `severity` | 写进新建的告警实例 |
| `name` + `description` | 写进告警实例的标题与描述 |
| `id` | 拼进告警指纹，做同一时间桶内的去重 |

指标的六种口径、比较符的匹配规则、指纹的去重方式都在概览域那一侧展开，本篇不重复，只说明这些字段从哪来。

### 5.3 哪些字段没有读者

四个字段进了表、进了 Schema、也在控制台的表单里能填，但求值逻辑一次都没有读过它们。

| 字段 | 控制台上的说法 | 实际发生的事 |
| --- | --- | --- |
| `channel_ids` | 命中后通知哪几个渠道 | 求值不读；投递由通知服务按自己的规则选渠道 |
| `notify_target` | 命中后通知谁 | 求值不读；收件人由权限点 `overview:alert:ack` 选出 |
| `silence_window_minutes` | 静默多久 | 求值不读；静默时长来自确认告警时的请求参数 |
| `scope` | 适用范围 | 求值不读；规则的组织归属由 `organization_id` 决定 |

这一组字段不是设计成「预留」——它们有完整的字段定义、有 Schema 校验、有前端的维护弹窗，只是在求值的那段代码里没有出现。填写它们不会报错，保存后也没有任何行为变化。

## 6. 开放平台密钥：哈希、轮换与吊销

### 6.1 生成与存储

创建一把密钥时，服务端生成明文、算两次、存两次。

```text
raw_key  = "dh_" + secrets.token_urlsafe(32)
key_prefix = raw_key[:11]           前 11 位，含 dh_ 前缀
key_hash   = sha256(raw_key).hexdigest()
```

| 存什么 | 形态 | 用途 |
| --- | --- | --- |
| `key_prefix` | 明文前 11 位 | 列表里给人认哪一把密钥；建了索引 |
| `key_hash` | SHA-256 十六进制，64 个字符 | 网关侧比对用 |

明文只在创建与轮换的响应里返回一次，响应模型 `ApiKeyCreated` 比普通的读取模型多一个 `key` 字段。库里没有它，之后也没有任何接口能再取回来。

### 6.2 轮换与吊销

| 动作 | 端点 | 权限点 | 库里的变化 |
| --- | --- | --- | --- |
| 创建 | `POST /system/api-keys` | `system:apikey:write` | 插入一行，明文随响应返回一次 |
| 轮换 | `POST /system/api-keys/{id}/rotate` | `system:apikey:rotate` | 覆盖 `key_prefix` 与 `key_hash`，`status` 回到 `active`，返回新明文 |
| 吊销 | `DELETE /system/api-keys/{id}` | `system:apikey:write` | `status` 置 `revoked` |
| 修改 | `PUT /system/api-keys/{id}` | `system:apikey:write` | 受变更管控，默认被拒 |

轮换是覆盖式的：旧前缀与旧摘要被新值替换，旧明文立刻失效，调用方必须同步换密钥。

吊销走的是 `DELETE` 路径，但服务层做的是把 `status` 置为 `revoked`，不是软删标记置位——这一行的历史仍在库里。

修改与吊销的差别由变更管控决定。`CHANGE_APPROVAL_RESOURCES` 默认含 `apikey`，所以 `PUT` 会被拒并提示走「变更申请 → 审批 → 执行」；吊销始终放行，理由写在代码注释里：吊销是密钥泄露后的应急止血动作，不受变更管控约束。轮换也不受管控。

### 6.3 与厂商凭证的两种机密存储

平台上有两处存着「不能公开的凭据」，做法完全相反。

| 维度 | 厂商凭证 `provider_credentials` | 开放平台密钥 `api_keys` |
| --- | --- | --- |
| 存的内容 | Fernet 密文 | SHA-256 摘要 |
| 能不能还原 | 能，解密得到明文 | 不能，摘要不可逆 |
| 明文出现的位置 | 创建时返回一次；随配置快照下发到数据面 | 创建与轮换时返回一次 |
| 存在的理由 | 数据面要拿上游密钥去调厂商，所以必须能还原 | 网关只需要判断「这次调用带来的明文是不是这一把」，比对摘要就够 |
| 保管方式 | 依赖主密钥，主密钥变了旧密文解不开 | 不依赖主密钥 |

摘要不可逆在这里不是缺陷。密钥的用途是证明调用方身份，证明方向只需要单向函数；厂商密钥的用途是把调用转出去，转发方向需要可逆。

## 7. 接口清单与权限点

### 7.1 十九个业务端点

| 方法 | 路径 | 权限点 |
| --- | --- | --- |
| GET | `/system/brand-settings` | `system:brand:read` |
| PUT | `/system/brand-settings` | `system:brand:write` |
| GET | `/system/notify-channels` | `system:channel:read` |
| GET | `/system/notify-channels/{id}` | `system:channel:read` |
| POST | `/system/notify-channels` | `system:channel:write` |
| PUT | `/system/notify-channels/{id}` | `system:channel:write` |
| DELETE | `/system/notify-channels/{id}` | `system:channel:write` |
| POST | `/system/notify-channels/{id}/test` | `system:channel:write` |
| GET | `/system/alert-rules` | `system:alert:read` |
| GET | `/system/alert-rules/{id}` | `system:alert:read` |
| POST | `/system/alert-rules` | `system:alert:write` |
| PUT | `/system/alert-rules/{id}` | `system:alert:write` |
| DELETE | `/system/alert-rules/{id}` | `system:alert:write` |
| GET | `/system/api-keys` | `system:apikey:read` |
| GET | `/system/api-keys/{id}` | `system:apikey:read` |
| POST | `/system/api-keys` | `system:apikey:write` |
| PUT | `/system/api-keys/{id}` | `system:apikey:write`（受变更管控） |
| POST | `/system/api-keys/{id}/rotate` | `system:apikey:rotate` |
| DELETE | `/system/api-keys/{id}` | `system:apikey:write`（吊销，不受变更管控） |

渠道与规则走的是通用 CRUD 路由生成器，所以端点集合是标准的五件套；品牌只有读与写两个手写端点；密钥六个端点全部手写，因为轮换与吊销的语义塞不进标准 CRUD。

### 7.2 公开端点与内部触发点

| 端点 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/v1/public/brand` | 无 | 登录页展示字段，白名单五个 |
| `GET /api/v1/public/demo-accounts` | 无 | 生产环境 404，开发环境返回演示账号 |

求值告警规则的入口不在这张表里——它是内部接口 `POST /internal/alert-evaluation`，走独立的内部令牌，不出现在对外的接口文档中。

### 7.3 九个权限点

| 权限点 | 含义 | 覆盖的端点 |
| --- | --- | --- |
| `system:brand:read` | 查看品牌定制 | 1 个 |
| `system:brand:write` | 编辑品牌定制 | 1 个 |
| `system:channel:read` | 查看通知渠道 | 2 个 |
| `system:channel:write` | 编辑通知渠道 | 5 个 |
| `system:alert:read` | 查看告警规则 | 2 个 |
| `system:alert:write` | 编辑告警规则 | 5 个 |
| `system:apikey:read` | 查看密钥 | 2 个 |
| `system:apikey:write` | 管理密钥 | 3 个（创建、修改、吊销） |
| `system:apikey:rotate` | 轮换密钥 | 1 个 |

按前缀展开到内置角色：

| 角色 | 拿到的平台设置权限 |
| --- | --- |
| `platform_admin` 平台超管 | 全部 9 个 |
| `org_admin` 组织管理员 | 全部 9 个 |
| `operator` 运营 | 无 |
| `auditor` 审计员 | 无 |
| `member` 普通成员 | 只有 `system:apikey:read` |

普通成员能读到自己那一把密钥的前缀与使用记录，读不到哈希。

## 8. 控制台页面与交互

### 8.1 四个菜单页

| 菜单路径 | 页面 | 形态 |
| --- | --- | --- |
| `/system/brand` | 品牌与界面定制 | 自定义表单页，不是通用 CRUD 页 |
| `/system/channels` | 通知渠道 | 通用 CRUD 页 |
| `/system/alert-rules` | 告警规则 | 通用 CRUD 页 |
| `/system/api-keys` | 开放平台密钥 | 通用 CRUD 页 |

品牌页是自己写的表单：一次 GET 拿到当前配置，改完整条 PUT 回去。它没有新增与删除按钮——品牌配置是单例，编辑即覆盖。空字符串在提交前统一转成 `null`，避免把空串写进库。`extra` 字段要求能解析成 JSON 对象，数组与非法 JSON 都会被前端拦下。

### 8.2 JSON 参数弹窗

渠道的 `config`、规则的 `scope` / `channel_ids` / `notify_target` 都是 JSON 列。放在主表单里不合适：编辑时后端回填的是对象，直接塞进文本框会显示成 `[object Object]`。所以这些字段改成在编辑时走一个专门的弹窗。

| 弹窗 | 维护的字段 | 提示里给的例子 |
| --- | --- | --- |
| 配置渠道参数 | `config` | `{"url":"https://example.com/hook"}`；邮件渠道需配 `host` / `port` / `to` |
| 规则参数 | `scope`、`channel_ids`、`notify_target` | `{"organization_id":"xxx"}`；`["渠道ID1"]`；`{"member_ids":["成员ID"]}` |

弹窗里统一先把值转成 JSON 文本，提交时再发回去。主表单与弹窗的分工是：新建时随主表单一次填完，编辑时按字段逐个维护。

### 8.3 密钥页的动作

密钥页只有两个行内动作，没有编辑按钮，也没有删除按钮。

| 动作 | 端点 | 二次确认文案要点 |
| --- | --- | --- |
| 轮换 | `POST /system/api-keys/{id}/rotate` | 旧密钥立即作废，调用方必须同步更新 |
| 吊销 | `DELETE /system/api-keys/{id}` | 吊销后立即失效、无法恢复，是泄露后的应急通道 |

不提供编辑按钮的原因在资源描述符的注释里：密钥的修改受变更管控，后端会拒绝直接更新，所以名称与授权范围的调整要走变更申请流程；不提供删除按钮是因为删除语义在这个域里是吊销，需要明确提示。

页面顶部挂了一条提示条，把这四件事说清楚：明文只在创建与轮换时返回一次、修改走审批流程、轮换与吊销不受该流程限制。

创建与轮换成功后，响应里的明文由一个弹窗承接。这个弹窗是整条链上唯一能显示明文的地方，错过就只能再轮换一次。

## 9. 代码里那些不显然的事实

### 9.1 存着没人读的字段

第 5.3 节列了告警规则里的四个空字段。本域还有几处同类情况，散落在另外两张表上。

| 字段 | 声明的含义 | 实际情况 |
| --- | --- | --- |
| `notify_channels.is_default` | 哪个渠道是默认渠道 | 投递逻辑按 `status` 选全部可用渠道，不区分默认 |
| `api_keys.scopes` | 这把密钥能调哪些接口 | 控制面没有任何一处读它做判定 |
| `api_keys.quota_id` | 这把密钥绑哪条额度 | 额度的归属是额度那边按密钥 ID 反向记的 |
| `api_keys.rate_limit_rule_id` | 这把密钥绑哪条限流规则 | 限流在数据面执行，控制面不据此判断 |

这些字段都有完整的定义、迁移记录与前端表单位。填了不会报错，也不会改变任何行为。

### 9.2 前后端口径的两处出入

| 位置 | 写的 | 后端实际 |
| --- | --- | --- |
| 告警规则的指标提示 | `error_rate` / `latency` / `qps` / `cost` | 求值认识的是 `error_rate`、`latency_p95`、`ttft`、`usage`、`cost`、`quota`；提示里的 `latency` 与 `qps` 求值时返回空值，不会产生告警 |
| 密钥状态字典 | `active` / `revoked` / `expired` / `disabled` | 服务层只会写 `active` 与 `revoked` 两种 |

第一处比第二处更值得留意：按提示填出来的 `latency` 规则能保存、能出现在列表里，但永远不会触发。

### 9.3 读契约与写契约的差别

密钥的三个读接口与两个写接口用的响应模型不一样。

| 端点 | 响应模型 | 多出来的字段 |
| --- | --- | --- |
| 列表、详情 | `ApiKeyRead` | 无 |
| 创建、轮换 | `ApiKeyCreated`（继承 `ApiKeyRead`） | `key`：明文，一次性 |

读模型里没有 `key_hash` 这一列，也没有明文。摘要只在库与摘要比对那一侧出现，控制台永远看不到它。

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 登录页的品牌版本管理 | 无 | 品牌只有一行记录，改完就是新的，没有回退到旧版本的入口 |
| 渠道健康巡检与自动切换 | 值班人员人工盯 | 渠道挂了要人工发现，`last_test_at` 只是登记时间不是健康结论 |
| 告警升级与值班排班 | 外部值班系统 | 通知到了收件人就结束，没有「十分钟没人认就升级」这一层 |
| 密钥到期提醒 | 接入方自己看 `expires_at` | 到期的密钥不会收到任何通知 |
| 登录方式的扩展 | 平台自身的账号体系 | 本域不涉及多因子与单点登录，只管界面外观 |
| 渠道消息模板与富文本 | 通知服务的载荷格式 | 渠道只负责把载荷原样发出去，文案不在这里配 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 过期时间不自动生效 | `expires_at` 没有任何任务去检查，状态也不会自动变成过期 | 过期密钥在库里仍显示为有效，要靠人工吊销 |
| 密钥状态取值受限 | 服务层只写 `active` 与 `revoked`，前端字典里的 `expired` / `disabled` 不会出现 | 想临时停用一把密钥，只能吊销后重建 |
| 渠道配置缺项只在投递时暴露 | 保存时不校验 `url`、`host`、`to` 这些必填项 | 配置填错不会当场发现，第一次真发通知时报错 |
| 密钥前缀没有唯一约束 | `key_prefix` 只是普通索引，创建时也不查重 | 靠 32 字节随机源保证几乎不撞，撞了也不会被拦住 |
| 密钥最近使用时间记的是业务时间 | `last_used_at` 取数据面回传的业务发生时间，不是服务端当前时间 | 排查「最近用过没有」时看到的时间与调用方时钟相关 |
| 品牌地址不做可达性检查 | `logo_url`、`favicon_url`、`login_bg_url` 只存字符串，不验证图片能不能取到 | 填错地址时登录页显示空白图标或空白背景 |

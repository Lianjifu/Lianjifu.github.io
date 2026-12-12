# 模块 10 · 平台设置

> 平台设置域管四张表：`brand_settings` 记登录页与控制台的外观，`notify_channels` 记通知往哪几个出口投，`alert_rules` 记什么指标多大阈值算异常，`api_keys` 记业务系统拿什么凭据来调通道。前三张是给人看的配置，第四张是给程序用的凭据；本篇逐表拆字段、拆端点、拆权限点，也标出几处「配置填了却没人读」和「两处读的不是同一行」的地方。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域在链路上管哪一段 | 域边界、取数与写出的方向、一次告警从声明到投递 | 3 节 |
| 2 | 数据模型：四张表，各自记什么 | 四张表的字段、谁写它们 | 4 节 |
| 3 | 字段与取值：枚举、默认值与自由值 | 枚举只覆盖两个字段、自由字符串、默认值 | 3 节 |
| 4 | 写入侧规则：唯一性、校验与状态流转 | 四段资源各自的唯一性、校验边界与状态变化 | 4 节 |
| 5 | 对外接口：端点与变更管控落点 | 十九个业务端点、两个公开端点、分页约定、管控落点 | 3 节 |
| 6 | 权限：权限点码与角色覆盖 | 九个权限点、五个内置角色、超管旁路 | 2 节 |
| 7 | 控制台：这个域长什么样 | 四个菜单页、JSON 参数弹窗、密钥页的动作 | 2 节 |
| 8 | 跨域耦合：外键、配置快照与版本号 | 出向入向的外键、本域为何不在快照里 | 2 节 |
| 9 | 边界：刻意不管什么、已知限制与反直觉之处 | 六件不做的事、七条限制、几处反直觉的代码行为 | 3 节 |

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
  C2 --> T1["brand_settings"]
  C2 --> T2["notify_channels"]
  C2 --> T3["alert_rules"]
  C2 --> T4["api_keys"]
```

## 1. 这个域在链路上管哪一段

### 1.1 域的边界

平台设置域的路由前缀是 `/system`，底下四张表、十九个业务端点、九个权限点码。这个域不做转发、不算钱、不落用量日志，它只写声明：长什么样、往哪通知、什么算异常、拿哪把钥匙。声明写完之后，执行分散在别的域里。

| 表 | 装什么 | 谁改 | 改动之后的后果落在哪 |
| --- | --- | --- | --- |
| `brand_settings` | 登录页与控制台的外观 | 平台管理员、组织管理员 | 未认证访客看到的登录页 |
| `notify_channels` | 通知与站内消息的外部投递出口 | 平台管理员、组织管理员 | 通知真正发出去时走的那几条路 |
| `alert_rules` | 哪个指标、多大阈值算异常 | 平台管理员、组织管理员 | [模块 06 · 概览与告警](/2026/12/27/hub-17-overview-and-alerts/)求值时产不产生告警 |
| `api_keys` | 业务系统调用通道的凭据 | 平台管理员、接入方 | 网关侧放不放行这一次调用 |

四张表放在一起的理由不是功能相近，而是维护节奏相近：都由管理员在同一套控制台菜单里改，改动频率都是「按需改一次，长期不动」。权限点因此自然分成四组读写，再加一组轮换。这个域自己不带任何调度器——告警求值的入口 `POST /internal/alert-evaluation` 由外部调度器敲，控制面不主动定时扫规则。

### 1.2 它从哪些域取数，往哪些域写

本域的表被三类外部动作写过，其中两类不在控制台里。

| 方向 | 从哪来或到哪去 | 写或读什么 |
| --- | --- | --- |
| 入向 · 控制台 | 四个菜单页的表单 | `brand_settings` 整条覆盖；`notify_channels` 与 `alert_rules` 增删改；`api_keys` 的创建、轮换、吊销 |
| 入向 · 数据面回传 | `POST /internal/usage` | 命中密钥时改 `api_keys.last_used_at` 与 `last_used_ip` |
| 入向 · 变更执行 | 变更申请的执行动作，目标类型 `apikey` | 按快照覆盖 `api_keys` 的一批字段 |
| 出向 · 被读 | [模块 06 · 概览与告警](/2026/12/27/hub-17-overview-and-alerts/)的求值 | 读 `alert_rules` 的十个字段决定要不要产生告警 |
| 出向 · 被读 | [模块 11 · 运营支持](/2026/12/27/hub-22-operations-support/)的通知投递 | 读 `notify_channels` 里 `status = "active"` 的行 |
| 出向 · 被引用 | 数据面网关与用量入库 | 按 `api_keys.id` 关联密钥，比对摘要 |

用量回传这一条容易被忽略：密钥的「最近使用时间」不是网关写在密钥表上的，而是数据面把每次调用回传上来、控制面在入库时顺手更新这一个字段。回传里不带 `api_key_id` 的调用不会更新任何一行密钥；带了 ID 但那把密钥已被吊销，回传照样会把 `last_used_at` 刷新，因为更新时不看状态也不看过期时间。

出向三条里没有一条是本域主动写的，依赖方向全部指向外。

### 1.3 一次典型操作在这个域里经过什么

以「把一条告警规则的阈值调低，结果它真触发了」为例，这条链上本域出现两次：声明一次，投递一次。

```mermaid
sequenceDiagram
  participant ADM as 管理员
  participant SYS as 平台设置域
  participant SCH as 外部调度器
  participant OVS as 概览域求值
  participant NTF as 通知服务
  participant CH as notify_channels
  ADM->>SYS: PUT /api/v1/system/alert-rules/{id}
  SYS->>SYS: 写 alert_rules
  SCH->>OVS: POST /internal/alert-evaluation
  OVS->>SYS: 读 enabled 与 metric 等字段
  OVS->>OVS: 按窗口算指标值并比阈值
  OVS->>NTF: 建站内通知并投外部渠道
  NTF->>CH: 取该组织 status=active 的渠道
  NTF-->>NTF: 按渠道类型逐个投递
```

四个细节值得记住。第一，规则表上的 `scope`、`channel_ids`、`notify_target`、`silence_window_minutes` 一次都没被求值读过，所以「填了就能生效」在这四个字段上不成立。第二，投递选渠道不看 `is_default`，只看 `status`；默认渠道这个字段没有读者。第三，一次事件对每个渠道只投一遍，不是每个收件人投一遍。第四，通知收件人是按权限点 `overview:alert:ack` 选出来的，选取时不按组织过滤。规则的 `organization_id` 决定它归谁；不填 `scope` 并不等于「全组织」，只是那条字段没人读。

## 2. 数据模型：四张表，各自记什么

四张表共用同一组公共列：UUID 主键 `id`、租户键 `organization_id`、两个时间戳，以及挂在基类上的软删标记 `is_deleted`。表体上各自再挂自己的字段。

### 2.1 `brand_settings`：品牌与界面定制

表注释写的是「组织级单例」，但表上没有任何唯一约束，也没有任何一列能把这行认成「那一行」。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `logo_url` | String(512)? | 标识图地址 |
| `favicon_url` | String(512)? | 站点图标地址 |
| `primary_color` | String(32)? | 主色 |
| `login_bg_url` | String(512)? | 登录页背景图地址 |
| `custom_css` | Text? | 自定义样式 |
| `custom_js` | Text? | 自定义脚本 |
| `footer_text` | String(255)? | 页脚文字 |
| `theme` | String(16)，默认 `"auto"` | 界面主题 |
| `extra` | JSON? | 扩展配置 |

后三列 `custom_css`、`custom_js`、`extra` 装的是可执行内容。它们在控制台的读取模型里返回，在公开接口的返回里被挡掉，理由在 5.1。这张表没有 `name` 列，没有创建者列，也没有版本号——控制台把它当单例来编辑，但库里的形态是「同一个租户下可以有多行」。

### 2.2 `notify_channels`：通知与告警渠道

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | String(128) 非空 | 渠道名称 |
| `channel_type` | String(32) 非空 | 渠道类型 |
| `config` | JSON? | 渠道参数，如 SMTP 主机、Webhook 地址 |
| `secret` | String(255)? | 密钥或口令，明文入库 |
| `status` | String(16)，默认 `"active"` | 渠道状态 |
| `is_default` | Boolean，默认 `False` | 是否默认渠道 |
| `last_test_at` | DateTime(tz)? | 最近一次「测试」登记的时间 |

`secret` 这一列存的是能直接用的口令，不加密。这与厂商凭证的处理正好相反，两者的对比在 4.4。`is_default` 没有决定任何行为：投递按 `status` 选全部可用渠道，不区分默认。`last_test_at` 是「测试」接口写的时间戳，控制台列表会把它显示出来，但它记的是登记时间，不是通道可达的结论。
### 2.3 `alert_rules`：异常告警规则

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | String(128) 非空 | 规则名称 |
| `metric` | String(32) 非空 | 监控指标 |
| `comparator` | String(8)，默认 `"gt"` | 比较符 |
| `threshold` | Float，默认 `0.0` | 阈值 |
| `duration_seconds` | Integer，默认 `60` | 统计窗口秒数 |
| `severity` | String(16)，默认 `"warning"` | 命中后的级别 |
| `scope` | JSON? | 适用范围 |
| `channel_ids` | JSON? | 通知渠道 ID 列表 |
| `notify_target` | JSON? | 通知对象 |
| `enabled` | Boolean，默认 `True` | 是否参与求值 |
| `silence_window_minutes` | Integer，默认 `30` | 静默窗口分钟数 |
| `description` | Text? | 说明 |

十二个字段里求值只读十个：`enabled`、`metric`、`comparator`、`threshold`、`duration_seconds`、`severity` 参与判定，`name` 与 `description` 被复制进告警实例，`id` 参与拼指纹，`organization_id` 决定统计哪一摊数据。剩下四个存着没人读，第 4.3 节展开。规则表住在平台设置域，产生告警的代码住在概览域，表本身只存声明。

### 2.4 `api_keys`：开放平台密钥

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | String(128) 非空 | 密钥名称 |
| `key_prefix` | String(16) 非空，带索引 | 明文前 11 位，含 `dh_` 前缀 |
| `key_hash` | String(128) 非空 | SHA-256 十六进制摘要 |
| `scopes` | JSON? | 授权范围 |
| `quota_id` | String(36)?，外键 → `quotas.id` | 绑定的额度 |
| `rate_limit_rule_id` | String(36)?，外键 → `rate_limit_rules.id` | 绑定的限流规则 |
| `status` | String(16)，默认 `"active"` | 密钥状态 |
| `expires_at` | DateTime(tz)? | 过期时间 |
| `last_used_at` | DateTime(tz)? | 最近使用时间 |
| `last_used_ip` | String(64)? | 最近来源 IP |
| `created_by` | String(36)?，外键 → `members.id` | 创建者 |

这张表是四张里唯一带真外键的。`quota_id` 与 `rate_limit_rule_id` 指向[模块 04 · 流量管控](/2026/12/26/hub-15-traffic/)的表，但额度扣减与限流都不按这两列走：额度是按 `quotas.target_type = "api_key"` 与 `target_id` 反向认领的，限流在数据面执行。这两列存着没人读。

`key_prefix` 带索引但不是唯一索引，创建时也不查重。唯一性靠 32 字节随机源，几乎不撞；撞了也不会被拦住。

## 3. 字段与取值：枚举、默认值与自由值

### 3.1 枚举约束只覆盖两个字段

后端一共只有两个字段用枚举做入参校验，枚举定义在 `app/common/enums.py`。

| 字段 | 枚举 | 取值 | 校验出现在哪 |
| --- | --- | --- | --- |
| `alert_rules.severity` | `AlertSeverity` | `info`、`warning`、`critical` | 创建与更新两个入参模型都校验 |
| `notify_channels.status` | `ResourceStatus` | `active`、`inactive`、`disabled`、`pending`、`archived` | 只在更新入参模型里校验 |

`notify_channels.status` 的校验只挂在更新路径上——创建渠道的入参模型里根本没有 `status` 这一列，新建的渠道一律是默认的 `active`。`api_keys.status` 没有任何枚举约束：更新入参模型把它声明成普通字符串。密钥状态的实际取值空间只有 `active` 与 `revoked` 两个，那是服务层自己只写这两个值造成的，不是校验的结果。

### 3.2 自由字符串：后端只负责存

下列字段写什么都能存进去，写错不报错。

| 字段 | 实际会被写进的值 | 谁来解释 |
| --- | --- | --- |
| `notify_channels.channel_type` | `email`、`webhook`、`dingtalk`、`feishu`、`wecom` | 通知服务的投递实现 |
| `alert_rules.metric` | `error_rate`、`latency_p95`、`ttft`、`usage`、`cost`、`quota` | 概览域的求值逻辑 |
| `alert_rules.comparator` | `gt`、`gte`、`lt`、`lte`、`eq` | 概览域的比较函数 |
| `brand_settings.theme` | `auto`、`light`、`dark` | 控制台前端 |
| `brand_settings.primary_color` | 任意颜色串 | 控制台前端 |

`channel_type` 与 `metric` 这两个字段写错的后果是静默的：渠道类型写成别的值，保存不拦，等到真有事件要投递时通知服务才抛「不支持的通知渠道类型」；指标名写成求值不认识的六类之外的值，指标值算成空，这一轮不告警，也没有报错。`theme` 的三个取值同样由前端下拉给出，后端不校验也不解释。

### 3.3 默认值与 JSON 列

默认值在表定义与入参模型两处都写着，取数时可以直接依赖。十个字段有默认值：`brand_settings.theme` 是 `"auto"`，`notify_channels.status` 是 `"active"`、`is_default` 是 `False`，`alert_rules.comparator` 是 `"gt"`、`threshold` 是 `0.0`、`duration_seconds` 是 `60`、`severity` 是 `"warning"`、`enabled` 是 `True`、`silence_window_minutes` 是 `30`，`api_keys.status` 是 `"active"`。

其中两个默认值的可改时机有限。`alert_rules.enabled` 在创建入参里不存在，新建的规则一定是启用的，要停用得单独发一次更新。`api_keys.status` 由服务层在创建时显式写，不由列默认兜底。

JSON 列共六个，结构一律不校验：品牌表的 `extra` 声明为字典，渠道表的 `config` 声明为字典，规则表的 `scope` 与 `notify_target` 声明为字典、`channel_ids` 声明为字符串数组，密钥表的 `scopes` 声明为字符串数组。往里塞什么形状的对象都存得下来，读出来的形状就是写进去的形状。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 品牌与界面：单例靠取用规则维持，不靠约束

| 环节 | 做法 | 后果 |
| --- | --- | --- |
| 唯一性 | 表上无唯一约束 | 同一租户下可以存在多行品牌记录 |
| 候选集 | 仓储按组织过滤 | 控制台接口的候选是当前组织那几行；公开接口不传组织，租户条件落成「组织 ID 为空」，只看得到平台级那几行 |
| 取用 | 取候选集里 `created_at` 最新的一行 | 组织管理员看到本组织最新那行，超管看到全库最新那行 |
| 兜底 | 一行都没有时新建一行 | 第一次打开品牌页就会建出一行 |
| 写入 | 整条 `PUT`，只写请求体里出现且值非空的字段 | 改一个字段不影响其余字段 |

「单例」这件事由三处代码共同维持：取用时挑一行、读不到就建一行、写入时改同一行。表上没有任何一列能标识「这就是那一行」，所以同一租户下如果历史上建过两行，控制台改的永远是最近创建的那行，另一行原样留在库里。挑选依据是创建时间，不是更新时间——一条三年前建、半小时前刚改过的品牌记录，在排序上仍排在两周前新建的那条后面。

清空字段这件事容易踩。更新走的是通用仓储，仓储对 `None` 值直接跳过——所以把 `logo_url` 传成 `null`，字段不会被清成空，旧值留在原处；而传空字符串会被写进去，因为空字符串不是 `None`。控制台前端把空输入统一转成 `null` 提交，所以在控制台里清空 Logo，库里的 Logo 还在。

### 4.2 通知渠道：写入侧只查一条

| 环节 | 做法 | 后果 |
| --- | --- | --- |
| 唯一性 | 无 | 可以建出两条同名的渠道 |
| 创建校验 | `name` 长度 1–128，`channel_type` 长度 1–32 | 除此之外什么都不查 |
| 类型可改性 | 更新入参里没有 `channel_type` | 建完之后类型改不了 |
| 状态 | 更新时按 `ResourceStatus` 校验 | 五个取值之外的值会被拒 |
| 删除 | 走通用 CRUD 的 `DELETE` | 是软删，`is_deleted` 置位，行还在库里 |

「测试」这一处值得单说。`POST /system/notify-channels/{id}/test` 的完整行为是：渠道不存在返回 404；`config` 为空返回「渠道尚未配置参数，无法测试」；否则把 `last_test_at` 写成当前时刻，返回 `channel_id`、`channel_type`、`tested_at` 与一个恒为 `true` 的 `config_valid`。它不发任何请求。控制台拿到这个结果会弹一个框显示「配置校验：通过」，所以它证明的是参数填了，证明不了消息能收到。

投递端真正会失败的是另一批东西：邮件渠道缺 `host` 报「邮件渠道未配置 SMTP 主机」，缺收件人报「邮件渠道未配置收件人」，Webhook 类渠道缺 `url` 报「渠道未配置 URL」。这些错误只在投递那一刻出现，保存时一个都不拦。

### 4.3 告警规则：写入的字段与被读的字段不是同一批

| 环节 | 做法 | 后果 |
| --- | --- | --- |
| 唯一性 | 无 | 可以建出多条同名规则 |
| 创建校验 | `name` 1–128，`metric` 1–32，`severity` 走枚举 | 其余字段不校验 |
| 指标可改性 | 更新入参里没有 `metric` | 建完之后指标名改不了 |
| 数值范围 | `threshold` 与 `duration_seconds` 无上下界 | 窗口配 0 或负数也照存，求值时被抬到 60 秒 |
| 开关 | `enabled` 只在更新入参里 | 新建规则一定启用 |
| 删除 | 通用 CRUD 的 `DELETE` | 软删，求值时按 `is_deleted` 过滤掉 |

规则表十二个字段，求值逻辑读十个。四个没被读的字段都有完整的定义、入参校验与前端表单：

| 字段 | 控制台上的说法 | 实际发生的事 |
| --- | --- | --- |
| `channel_ids` | 命中后通知哪几个渠道 | 求值不读；投递由通知服务按自己的规则选渠道 |
| `notify_target` | 命中后通知谁 | 求值不读；收件人按权限点 `overview:alert:ack` 选 |
| `silence_window_minutes` | 静默多久 | 求值不读；静默时长来自确认告警时请求体里的分钟数 |
| `scope` | 适用范围 | 求值不读；规则的组织归属由 `organization_id` 决定 |

这一组不是设计成「预留」——它们有字段定义、有 Schema 校验、有前端的维护弹窗，只是在求值那段代码里没有出现。填它们不会报错，保存之后也没有任何行为变化。`metric` 与 `comparator` 同样接受任意字符串，写错的后果是这条规则永远不命中，也不报错。
### 4.4 开放平台密钥：明文一次性，状态两态

| 动作 | 端点 | 权限点 | 库里的变化 |
| --- | --- | --- | --- |
| 创建 | `POST /system/api-keys` | `system:apikey:write` | 插入一行，明文随响应返回一次 |
| 轮换 | `POST /system/api-keys/{id}/rotate` | `system:apikey:rotate` | 覆盖 `key_prefix` 与 `key_hash`，`status` 回到 `active` |
| 修改 | `PUT /system/api-keys/{id}` | `system:apikey:write` | 受变更管控，默认被拒 |
| 吊销 | `DELETE /system/api-keys/{id}` | `system:apikey:write` | `status` 置 `revoked`，不受变更管控 |

生成与存储是这样的：

```text
raw_key    = "dh_" + secrets.token_urlsafe(32)
key_prefix = raw_key[:11]                  前 11 位，含 dh_ 前缀
key_hash   = sha256(raw_key).hexdigest()  64 个十六进制字符
```

明文只在创建与轮换的响应里返回一次，响应模型 `ApiKeyCreated` 比普通读取模型多一个 `key` 字段。库里没有它，之后也没有任何接口能再取回来。

轮换是覆盖式的：旧前缀与旧摘要被新值替换，旧明文立刻失效，调用方必须同步换密钥。这条链路上没有「两把密钥同时有效」的过渡期。

吊销走的是 `DELETE` 路径，服务层做的是把 `status` 置成 `revoked`，不是软删标记置位——这一行的历史仍在库里，也仍能在列表里看到。状态这一列实际只有两个取值：服务层只写 `active`（创建与轮换时）和 `revoked`（吊销时）。控制台的状态字典给出四个值（有效、已吊销、已过期、已禁用），后两个不会出现。`expires_at` 没有任何任务去检查，状态也不会因为过期自动变。

平台上存着「不能公开的凭据」的地方有两处，做法正好相反：厂商凭证存 Fernet 密文，能解密还原、依赖主密钥；开放平台密钥存 SHA-256 摘要，不能还原、不依赖主密钥。明文出现的位置也不同——厂商密钥创建时返回一次，随后随配置快照解密下发到数据面；开放平台密钥只在创建与轮换时返回一次。

摘要不可逆在这里不是缺陷。密钥的用途是证明调用方身份，证明方向只需要单向函数；厂商密钥的用途是把调用转出去，转发方向需要可逆。厂商凭证那一侧在[模块 02 · 模型资源](/2026/12/26/hub-13-catalog/)里展开。

## 5. 对外接口：端点与变更管控落点

### 5.1 端点清单

业务端点一共十九个，挂在 `/api/v1/system` 前缀下，用 JWT 鉴权。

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

渠道与规则走的是通用 CRUD 路由生成器，端点集合是标准的五件套：列表、详情、创建、更新、删除。品牌只有读与写两个手写端点。密钥六个端点全部手写，因为轮换与吊销的语义塞不进标准 CRUD。

另有两条无鉴权的公开只读端点，挂在 `/api/v1/public` 前缀下：`GET /api/v1/public/brand` 返回登录页要的五个字段（`logo_url`、`favicon_url`、`primary_color`、`login_bg_url`、`footer_text`），`GET /api/v1/public/demo-accounts` 返回开发环境的演示账号，生产环境返回 404。

公开接口的返回模型 `PublicBrandRead` 与控制台的 `BrandSettingRead` 是两个模型。`custom_css`、`custom_js`、`extra` 不在公开契约里——这三个字段的内容是可执行的，样式与脚本一旦由未认证访客能取到的接口下发，等于把一段代码注入到登录页上。`public` 前缀与业务路由共用同一个 API 前缀，但物理分组独立，便于审计时把「对外暴露了什么」和「内部接口做了什么」分开看。演示账号那个端点在开发环境从 `code` 为 `demo` 的组织里取活跃成员并连上角色名，查询最多取 20 条、最终返回前 8 条，只给用户名、显示名与角色标签，不含口令。

求值告警规则的入口不在这张表里：它是内部接口 `POST /internal/alert-evaluation`，走独立的内部令牌，不出现在对外的接口文档中。

### 5.2 列表、搜索与分页的约定

三个通用资源列表沿用同一套分页参数。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `page` | 1 | 页码，从 1 起 |
| `page_size` | 20 | 每页条数，取值 1 到 200 |
| `keyword` | 无 | 在检索字段上做 `ilike %kw%` 的多字段 OR |
| `sort` | `created_at` 倒序 | 格式 `字段:asc` 或 `字段:desc`，排序字段必须真实存在，否则报「不支持的排序字段：…」 |

三个资源的检索字段不一样，所以三个页面的搜索框能搜到的东西也不一样。

| 资源 | 检索字段 | 控制台搜索框提示 |
| --- | --- | --- |
| `notify_channels` | `name` | 搜索渠道名称 |
| `alert_rules` | `name`、`metric` | 搜索规则名称或指标 |
| `api_keys` | `name`、`key_prefix` | 搜索密钥名称或前缀 |

按渠道 ID 或规则 ID 找一条记录，搜索框帮不上忙，只能按名字或类型筛。密钥那一列比较特别：`key_prefix` 能搜，所以拿到明文前缀 `dh_` 开头的那一段就能定位到对应的行。

品牌没有列表端点。`GET /system/brand-settings` 直接返回一行对象，取用规则见 4.1。

### 5.3 变更管控落在哪几处

本域只有一个资源在管控名单里：开放平台密钥。它的 `PUT` 会被关卡拦下，返回一条业务错误，提示走「变更申请 → 审批 → 执行」；`DELETE`（吊销）与 `POST .../rotate` 不拦。

| 资源 | 声明的 `change_type` | `PUT` | `DELETE` |
| --- | --- | --- | --- |
| 品牌与界面 | 无 | 放行 | 无删除端点 |
| 通知渠道 | 无 | 放行 | 放行 |
| 告警规则 | 无 | 放行 | 放行 |
| 开放平台密钥 | `apikey` | 拦截 | 放行（吊销） |

关卡的名单由配置项 `CHANGE_APPROVAL_RESOURCES` 决定，默认四项全开：`route`、`quota`、`credential`、`apikey`。把它改成空数组，整个管控关卡关闭，本域的密钥 `PUT` 也就直接放行了。

同一条业务规则在这里有两处实现。密钥的 `CrudSpec` 上挂着 `govern_delete=False`，但密钥的 `DELETE` 是手写路由，函数体里根本没有关卡调用，这个标志在那条路径上不起作用。

管控之外还有一条反向的路：变更申请的执行动作可以按快照覆盖 `api_keys` 的一批字段，目标类型就是 `apikey`。密钥的改因此可以绕开 `PUT` 走审批流程完成。这一段的机制，模块 08 一篇讲得最细：[变更与审计](/2026/12/27/hub-19-audit/)。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的权限点

本域九个权限点码，分四组读写加一组轮换。

| 权限点 | 含义 | 覆盖的动作 |
| --- | --- | --- |
| `system:brand:read` | 查看品牌定制 | 读品牌 |
| `system:brand:write` | 编辑品牌定制 | 改品牌 |
| `system:channel:read` | 查看通知渠道 | 读渠道 |
| `system:channel:write` | 编辑通知渠道 | 增删改渠道、测试 |
| `system:alert:read` | 查看告警规则 | 读规则 |
| `system:alert:write` | 编辑告警规则 | 增删改规则 |
| `system:apikey:read` | 查看密钥 | 读密钥 |
| `system:apikey:write` | 管理密钥 | 创建、修改、吊销 |
| `system:apikey:rotate` | 轮换密钥 | 轮换 |

九码覆盖十九个端点，加起来正好是 5.1 那张表。`system:apikey:write` 与 `system:apikey:rotate` 分开是两个动作两把钥匙：轮换会让调用方立刻全部失效，属于会影响线上流量的操作，所以单独一个码。`system:channel:write` 覆盖的四个动作里包含「测试」——测试虽然只登记一个时间戳，但它归在写权限下。

### 6.2 角色覆盖与超管旁路

| 角色 | 本域拿到的权限 |
| --- | --- |
| `platform_admin` 平台超管 | 全部 9 个 |
| `org_admin` 组织管理员 | 全部 9 个 |
| `operator` 运营 | 无 |
| `auditor` 审计员 | 无 |
| `member` 普通成员 | 只有 `system:apikey:read` |

运营角色的权限范围是 `overview:`、`catalog:`、`routing:`、`traffic:`、`observability:` 五个前缀的展开，里面没有 `system:`。审计员是 `security:`、`audit:`、`observability:` 三段展开，同样不含 `system:`。这两个角色在本域连列表都看不到。

普通成员只拿到 `system:apikey:read`。这一条码让他们能读到密钥的前缀、名称、授权范围与最近使用记录，读不到 `key_hash`——读取模型里根本没有这一列，摘要只在库里与网关比对那一侧出现。

超管有两处旁路。权限校验那层走 `is_super_admin` 短路，直接放行；数据访问那层放开租户过滤，仓储不追加 `organization_id` 条件。品牌这一处的后果最明显：超管打开品牌页读到的是全库最新的一行，而不一定是平台级那一行。

## 7. 控制台：这个域长什么样

### 7.1 页面与字段

控制台菜单里有四个页面挂在这个域下。

| 菜单路径 | 页面 | 形态 |
| --- | --- | --- |
| `/system/brand` | 品牌与界面 | 自定义表单页，右边一块实时预览 |
| `/system/channels` | 通知渠道 | 通用 CRUD 页 |
| `/system/alert-rules` | 告警规则 | 通用 CRUD 页 |
| `/system/api-keys` | 开放平台密钥 | 通用 CRUD 页 |

品牌页是手写的表单：一次 GET 拿到当前配置，改完整条 PUT 回去。它没有新增与删除按钮——编辑即覆盖。表单字段是三个地址（`logo_url`、`favicon_url`、`login_bg_url`）、一个颜色选择器加文本框（`primary_color`）、一个主题下拉、一个页脚文案输入框，加上 `custom_css`、`custom_js` 与 `extra` 三块文本域。预览卡片实时显示标识、主色条与页脚，页脚下面写着「预览仅用于确认配置内容，实际生效需刷新页面」。

三个通用 CRUD 页的列各自是：渠道页有渠道名称、渠道类型、配置参数、状态、默认渠道、最近测试、创建时间；规则页有规则名称、监控指标、比较符、阈值、持续时长、告警级别、是否启用、通知渠道、静默窗口、创建时间；密钥页有密钥名称、密钥前缀、授权范围、状态、过期时间、最近使用、最近来源 IP、创建时间。密钥页顶部挂了一条黄色提示条，把三件事说清楚：密钥修改受变更管控，名称与授权范围的调整要走「变更申请 → 审批 → 执行」；轮换与吊销不受该流程限制；吊销是密钥泄露后的应急止血通道。

### 7.2 表单里的特殊字段与行内动作

| 字段或动作 | 位置 | 规则 |
| --- | --- | --- |
| `channel_type` | 渠道表单 | 创建时必填且下拉只有五个选项，建完不可改 |
| `config` | 渠道表单 | 主表单里是 JSON 文本框，且只在新建时出现 |
| `secret` | 渠道表单 | 密码框，明文不参与回显 |
| `is_default` | 渠道表单 | 开关，默认关；投递不认这个值 |
| `status` | 渠道表单 | 只在编辑时出现 |
| `metric` | 规则表单 | 创建时必填的自由文本，提示举例 `error_rate / latency / qps / cost`，建完不可改 |
| `scope` / `channel_ids` / `notify_target` | 规则表单 | JSON 字段，只在新建时出现，编辑走弹窗 |
| `enabled` | 规则表单 | 开关，只在编辑时出现 |
| `scopes` | 密钥表单 | JSON 数组，只在新建时出现 |
| 测试 | 渠道行内动作 | 调 `/test`，回显渠道类型、配置校验与测试时间 |
| 配置参数 | 渠道行内动作 | 打开 JSON 参数弹窗，只维护 `config` |
| 规则参数 | 规则行内动作 | 打开 JSON 参数弹窗，一次维护三个 JSON 字段 |
| 轮换 | 密钥行内动作 | 二次确认「轮换会立即作废当前密钥并生成新密钥，调用方必须同步更新密钥」 |
| 吊销 | 密钥行内动作 | 二次确认「吊销后该密钥立即失效，调用方会全部收到鉴权失败，且无法恢复」 |

JSON 字段为什么走弹窗：编辑时后端回填的是对象，直接塞进文本框会显示成 `[object Object]`。弹窗里统一先把值转成 JSON 文本，提交时再发回去。分工是「新建时随主表单一次填完，编辑时按字段逐个维护」。

密钥页没有编辑按钮，也没有删除按钮。资源描述符里把 `editable` 与 `deletable` 两个开关都关了，理由写在注释里：修改受变更管控，后端会拒绝直接更新，所以名称与授权范围的调整要走变更申请；删除语义在这个域里是吊销，需要明确提示，所以另开一个带确认的动作。

创建与轮换成功后，响应里的明文由一个弹窗承接。这个弹窗是整条链上唯一能显示明文的地方，错过就只能再轮换一次。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 出向与入向的外键

| 方向 | 字段 | 指向 | 说明 |
| --- | --- | --- | --- |
| 出向 | `api_keys.quota_id` | `quotas.id` | 模块 04 · 流量管控；额度扣减不按这列走 |
| 出向 | `api_keys.rate_limit_rule_id` | `rate_limit_rules.id` | 模块 04 · 流量管控；限流在数据面执行 |
| 出向 | `api_keys.created_by` | `members.id` | 模块 09 · 组织与账户 |
| 入向 | `request_logs.api_key_id` | `api_keys.id` | 模块 05 · 观测与成本的调用明细 |
| 入向 | `usage_records.api_key_id` | `api_keys.id` | 模块 05 · 观测与成本的用量账 |
| 入向 | `alerts.rule_id` | `alert_rules.id` | 模块 06 · 概览与告警的告警实例 |

本域四张表里只有 `api_keys` 有外键：两条出向指向流量管控的额度与限流规则，一条出向指向组织与账户的成员；三条入向都指向本域的表，两条来自[模块 05 · 观测与成本](/2026/12/26/hub-16-observability/)的两张账本，一条来自[模块 06 · 概览与告警](/2026/12/27/hub-17-overview-and-alerts/)的告警实例。品牌表、渠道表、规则表都没有任何外键。

`api_keys.quota_id` 这条外键值得单说：它指向 `quotas.id`，但额度扣减实际认的是 `quotas.target_type = "api_key"` 加上 `target_id` 等于密钥 ID。反向记的额度不需要在密钥这边挂引用，两种写法指向同一件事。库里挂着的这条外键没有消费方。告警实例上的 `rule_id` 是可空外键，规则被删后实例留在库里，这个字段变成悬空引用。

### 8.2 本域不在配置快照里

数据面通过 `GET /internal/gateway-config` 拉配置快照，版本号取六张参与下发表的 `max(updated_at)`——路由规则、虚拟模型、限流规则、算力额度、护栏规则、降级策略，详见[模块 01 · 总体架构](/2026/12/25/hub-12-overall-architecture/)。

平台设置的四张表一张都不在这六张里，因此本域的任何改动都不推进 `config_version`，数据面也不会因为改了品牌或告警规则而重新拉配置。

这不构成问题，原因是这四张表的使用方都不在数据面上：品牌给浏览器渲染，告警规则由控制面内部的求值服务读，通知渠道由控制面内部的通知服务读，密钥是调用方自己持有的凭据。唯一一条间接的关联是 `api_keys.quota_id` 与 `api_keys.rate_limit_rule_id` 指向的两张表都在快照里——改额度或改限流规则会推进版本号，改密钥本身不会。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 登录页的品牌版本管理 | 无 | 品牌改完就是新的，没有回退到旧版本的入口 |
| 渠道健康巡检与自动切换 | 值班人员人工盯 | 渠道挂了要人工发现，`last_test_at` 只是登记时间不是健康结论 |
| 告警升级与值班排班 | 外部值班系统 | 通知到了收件人就结束，没有「十分钟没人认就升级」这一层 |
| 密钥到期提醒 | 接入方自己看 `expires_at` | 到期的密钥不会收到任何通知 |
| 登录方式的扩展 | 平台自身的账号体系 | 本域不涉及多因子与单点登录，只管界面外观 |
| 渠道消息模板与富文本 | 通知服务的载荷格式 | 渠道只负责把载荷原样发出去，文案不在这里配 |

这六项的方向一致：本域只提供「声明」，执行、升级、巡检、提醒都留给别处或留给人。

### 9.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| 过期时间不自动生效 | `expires_at` 没有任何任务去检查，状态也不会自动变成过期 | 过期密钥在库里仍显示为有效，要靠人工吊销 |
| 密钥状态取值受限 | 服务层只写 `active` 与 `revoked`，前端字典里的 `expired` / `disabled` 不会出现 | 想临时停用一把密钥，只能吊销后重建 |
| 渠道配置缺项只在投递时暴露 | 保存时不校验 `url`、`host`、`to` 这些必填项 | 配置填错不会当场发现，第一次真发通知时报错 |
| 密钥前缀没有唯一约束 | `key_prefix` 只是普通索引，创建时也不查重 | 靠 32 字节随机源保证几乎不撞，撞了也不会被拦住 |
| 密钥最近使用时间记的是业务时间 | `last_used_at` 取数据面回传的业务发生时间，不是服务端当前时间 | 排查「最近用过没有」时看到的时间与调用方时钟相关 |
| 品牌地址不做可达性检查 | `logo_url`、`favicon_url`、`login_bg_url` 只存字符串，不验证图片能不能取到 | 填错地址时登录页显示空白图标或空白背景 |
| 清空品牌字段不生效 | 仓储跳过 `None` 值，`null` 不会覆盖旧值 | 控制台清空 Logo 后库里原值还在 |

### 9.3 代码里那些不显然的事实

**八列填了不改变行为。** 规则表十二个字段里，求值那段代码只认十个，多出来的四个在 4.3 节列过。渠道表的 `is_default` 也没有读者，投递只看 `status`。密钥表的 `scopes`、`quota_id`、`rate_limit_rule_id` 同样没有读者，控制面没有任何一处拿它们做判定。这八列都有完整的字段定义、迁移记录与前端表单位，控制台上看得到它们、填得进去，填了不报错，存下来也不改变任何行为。

**前后端口径对不上的两处。** 规则表单的指标提示写的是 `error_rate` / `latency` / `qps` / `cost`，求值认识的六类是 `error_rate`、`latency_p95`、`ttft`、`usage`、`cost`、`quota`；按提示填出来的 `latency` 规则能保存、能出现在列表里，但永远不会触发。密钥状态字典给出四个取值，服务层只写 `active` 与 `revoked` 两个，`expired` 与 `disabled` 不由服务层产生。

**读契约与写契约不是一套。** 密钥的三个读接口与两个写接口用的响应模型不一样：列表与详情返回 `ApiKeyRead`，创建与轮换返回继承自它的 `ApiKeyCreated`，多一个 `key` 字段装一次性明文。读模型里没有 `key_hash`，也没有明文——摘要只在库与网关比对那一侧出现，控制台永远看不到它。

**品牌页和登录页读的不是同一行。** 公开接口的候选集只有平台级那几行——它的仓储按「组织 ID 为空」过滤，所以组织级那几行它一行也看不到；控制台接口的候选集是当前组织的几行，超管才是全库。两边的候选集基本不重叠：种子数据写的是平台级那一行，所以默认部署下登录页有品牌，而任何组织的管理员打开品牌页看到的是另一行（没有就新建一行），改它登录页不会跟着变。超管更极端——它的候选集是全库，`PUT` 改的是全库里 `created_at` 最新那一行，这一行属于哪个组织与改的人是哪个组织无关。

**吊销密钥走的是 `DELETE`。** 路径是删除，动作是置 `status = "revoked"`，不是软删标记置位。这一行的历史仍在库里，列表里也仍看得见。

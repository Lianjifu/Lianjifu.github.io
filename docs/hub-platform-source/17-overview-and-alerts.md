# 模块 06 · 概览与告警

周一早上接班，值班的人打开概览页，告警列表里躺着 137 条。同一条额度告警在过去六小时里重复出现了二十多次，最早那条还停在「已确认」；昨天静默过的一条路由告警，今天又在列表里出现了一次。总览卡片显示本组织配额使用率 30%，告警页却刚刚提示某条额度已经用到 95%。他点开其中一条，想写一句处置备注，发现确认弹窗里根本没有输入框；再点静默，分钟数固定 30，改不了。处理完这一批，他仍然不知道这些告警里哪些是同一个故障引起的，也不知道已经确认的那几条什么时候才算真正结束。

这些都不是操作失误。概览域把观测与成本域算好的指标汇成一屏，把规则命中落成一条条告警实例；它不保存指标，不执行求值，也不替值班人判断故障是否恢复。页面上看到的每一个数字、每一条状态，背后都有一条明确的写入路径，或者一条明确的「没有人写」。读这一域，先分清哪些字段是活的、哪些只是占位，比记住页面长什么样更重要。

> 概览域只做两件事：把别域算好的数聚合上一屏，把规则命中落成可确认、可静默的告警实例。它不产生指标，不自动关闭告警，也不自带调度器；页面上那些「看起来会自动好」的状态，都不会自己变。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域在链路上管哪一段 | 域边界、从哪些域取数往哪些域写、一次求值经过什么 | 3 节 |
| 2 | 数据模型：一张表，各自记什么 | `alerts` 的字段与约束、三组写入方、三个索引 | 3 节 |
| 3 | 字段与取值：枚举、默认值与自由值 | 哪些取值受限、哪些是自由字符串、哪些有默认值 | 3 节 |
| 4 | 写入侧规则：唯一性、校验与状态流转 | 指纹去重、两个动作的校验边界、四个状态的真实流转 | 4 节 |
| 5 | 对外接口：端点与变更管控落点 | 六个端点、列表与分页约定、审计留痕落点 | 3 节 |
| 6 | 权限：权限点码与角色覆盖 | 两个权限点、五个内置角色的覆盖情况、超管旁路 | 2 节 |
| 7 | 控制台：这个域长什么样 | 总览页九张卡片、告警页的列与行内动作 | 2 节 |
| 8 | 跨域耦合：外键、配置快照与版本号 | 出向入向的外键、概览域在配置快照之外 | 2 节 |
| 9 | 边界：刻意不管什么、已知限制与反直觉之处 | 不做的事、已知限制、代码里几个说不通的地方 | 3 节 |
| 10 | 总结：这一域换来了什么、代价在哪 | 一屏与一组实例的价值、四处接缝与适用边界 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart TD
  A["1 · 这个域在链路上管哪一段"] --> B["2 · 数据模型"]
  B --> C["3 · 字段与取值"]
  C --> D["4 · 写入侧规则"]
  D --> E["5 · 对外接口"]
  E --> F["6 · 权限"]
  F --> G["7 · 控制台"]
  G --> H["8 · 跨域耦合"]
  H --> I["9 · 边界与限制"]
  I --> J["10 · 总结"]
```

## 1. 这个域在链路上管哪一段

### 1.1 域的边界：聚合加状态，别的事都归别人

概览域挂在 `/overview` 前缀下，一共 1 张表、5 个对外端点、2 个权限点，是十个域里体量最小的一个。它的动作只有三类。第一类是聚合读取，控制台打开总览页时，它从调用明细、用量记录、成本记录、额度、虚拟模型、成员与告警七处取数，拼成一屏指标。第二类是读取规则，外部调度器触发求值时，它读平台设置域里的告警规则。第三类是状态写入，值班人点确认或静默时，它只改告警实例的 `status`、`acked_by`、`acked_at` 与 `silenced_until` 四个字段。

写入面窄到可以逐字段列出来，因为告警实例是系统生成的。人能改的只有它的处理状态，阈值、指标值与产生原因都改不了。改阈值要去平台设置域改规则，那套权限点与变更管控在[模块 10 · 平台设置](/2026/12/27/hub-21-platform-settings/)里讲。

这个边界带来一个直接后果：概览域不持有任何配置。想让它多显示一张卡片，得先确认别处已经把数算出来；想让它多报一类问题，得先去别处加一条规则。它自己既不算指标，也不判断指标该不该报警。

### 1.2 它从哪些域取数，往哪些域写

`dashboard()` 一次聚合要跨六个域取数，取数范围由「面板上要显示什么」决定，与各域的实体数量无关。调用量、成功率、平均延迟、P95 延迟与 Token 消耗来自观测与成本域的 `request_logs`；成本与 Token 的另一部分来自 `usage_records` 与 `cost_records`；配额使用率来自流量管控域的 `quotas`；已发布虚拟模型数来自模型资源域的 `virtual_models`；活跃成员数来自组织与账户域的 `members`；活跃告警数来自概览域自己的 `alerts`；告警实例的 `rule_id` 再指向平台设置域的 `alert_rules`。

指标口径本身不在这个域。`success_rate` 怎么算、P95 取哪一批样本、延迟是按延迟升序截断还是随机抽样，全部写在[模块 05 · 观测与成本](/2026/12/26/hub-16-observability/)的聚合实现里。概览域只是把那些函数的结果搬上一屏，所以观测与成本域改了算法，这一屏的数字跟着变，这里不用改代码。

反向看，概览域不写任何别的域的表，也没有别的域往它的表里写。唯一跨域的外键是 `alerts.rule_id` 指向平台设置域的 `alert_rules`，单向往外。概览域读别域的表不靠外键，靠聚合查询里的 `organization_id` 条件，这些表和 `alerts` 之间没有结构上的联系。

### 1.3 一次典型操作在这个域里经过什么

告警从产生到被人处理，走的是两条互不相同的链路。

```mermaid
sequenceDiagram
  participant SCHED as 外部调度器
  participant API as POST /internal/alert-evaluation
  participant EVAL as AlertEvaluationService
  participant RULE as alert_rules
  participant ALERT as alerts
  participant NOTIFY as NotificationService
  participant USER as 值班人
  SCHED->>API: 触发求值，可带 organization_id
  API->>EVAL: evaluate_all(organization_id)
  EVAL->>RULE: 取 enabled 且未软删的规则
  EVAL->>EVAL: 按 metric 取窗口内指标值并与阈值比较
  EVAL->>ALERT: 按指纹与状态查重
  alt 已有 open 或 acked 的同指纹告警
    EVAL-->>EVAL: 跳过，不新建不通知
  else 没有
    EVAL->>ALERT: 写入 status=open 的告警
    EVAL->>NOTIFY: 选收件人，建站内通知，投外部渠道
  end
  EVAL->>EVAL: 全部规则处理完，统一 commit 一次
  USER->>ALERT: GET /overview/alerts 后 POST /alerts/{id}/ack
```

前半段是机器写的：外部调度器敲内部接口，求值服务逐条读规则、算指标、比阈值、查指纹、落告警、发通知，最后统一提交一次。后半段是人写的：值班人在告警页看到那条实例，点确认或点静默，后端改四个字段里的两三个。

两段之间没有回调。指标回落到阈值以下时，没有任何代码会去改那条已经 `acked` 的告警，它会一直留在列表里。值班人判断「这事还在不在」，得自己去看调用明细，不能指望告警状态。

## 2. 数据模型：一张表，各自记什么

### 2.1 `alerts` 表记的是一次触发

概览域只有这一张表。它记的不是「某个指标现在是多少」，而是「某条规则在某个时刻命中了一次，命中时的值是多少、阈值是多少」。

| 字段 | 类型 | 约束与默认值 |
| --- | --- | --- |
| `rule_id` | FK → `alert_rules` | 可空 |
| `alert_type` | String(32) | 非空 |
| `severity` | String(16) | 默认 `warning` |
| `title` | String(255) | |
| `description` | String(1024) | 可空 |
| `status` | String(16) | 默认 `open` |
| `fingerprint` | String(128) | 带索引 |
| `resource_type` | String(64) | 可空 |
| `resource_id` | String(36) | 可空 |
| `metric_value` | Float | 可空 |
| `threshold` | Float | 可空 |
| `triggered_at` | DateTime(tz) | 非空 |
| `acked_by` | FK → `members` | 可空 |
| `acked_at` | DateTime | 可空 |
| `silenced_until` | DateTime | 可空 |
| `resolved_at` | DateTime | 可空 |
| `organization_id` | 租户键 | 可空 |

数据库层没有给这行加任何唯一约束，也没有给 `severity` 与 `status` 加枚举约束。枚举校验只存在于 schema 层，写入路径绕得过去。

### 2.2 三组写入方，一组没人写

把字段按运行时谁来写分组，能立刻看出哪些列是活的。

求值服务一次写入 `rule_id`、`alert_type`、`severity`、`title`、`description`、`status`、`fingerprint`、`metric_value`、`threshold`、`triggered_at` 与 `organization_id`。其中 `alert_type` 直接取规则的 `metric`，`title` 取规则名，`severity` 取规则级别，`status` 恒为 `open`。确认接口写 `status`、`acked_by` 与 `acked_at`，把状态置为 `acked`，记下当前成员与当前时刻。静默接口写 `status` 与 `silenced_until`，把状态置为 `silenced`，到期时刻等于当前时刻加请求里的分钟数。

剩下的 `resource_type`、`resource_id` 与 `resolved_at` 没有任何运行时写入方，永远是 `NULL`。前两列本来用于标注这条告警指向哪个模型或哪条路由，但求值时一条规则并不绑定具体资源，告警只能指向规则，定位职责落在 `rule_id` 上。`resolved_at` 为空是因为整条告警链路里没有任何自动关闭动作。

`alert_type` 复用规则的 `metric` 值，省掉一层类型映射，代价是告警类型这个词在后端没有独立含义：它的取值空间就是六类指标的取值空间。

### 2.3 三个索引各服务一个查询

表上有一个单列索引和两个复合索引。`fingerprint` 上的单列索引服务求值时的按指纹查重；`ix_alerts_org_status` 是 `organization_id` 与 `status` 的复合索引，服务总览页数活跃告警，条件是 `status` 属于 `open` 与 `acked`；`ix_alerts_triggered_at` 是 `triggered_at` 上的索引，服务告警列表按触发时间倒序。

`fingerprint` 那一列虽然建了索引，用途却是查重而不是防重：去重靠服务层查询，不是数据库约束。这条差别在 4.1 展开。

## 3. 字段与取值：枚举、默认值与自由值

### 3.1 受限取值只有两个字段

枚举定义在 `app/common/enums.py`，只用于 schema 校验。

| 枚举 | 取值 | 默认值 | 谁会写进这个字段 |
| --- | --- | --- | --- |
| `AlertSeverity` | `info`、`warning`、`critical` | `warning` | 求值时从规则的 `severity` 复制 |
| `AlertStatus` | `open`、`acked`、`resolved`、`silenced` | `open` | 求值写 `open`，确认写 `acked`，静默写 `silenced` |

`resolved` 在枚举里，却没有写入路径。它出现在控制台的状态筛选下拉里，也出现在「已关闭的告警不能静默」这句错误提示里，代码里找不到任何一处把 `status` 设成 `resolved`。

### 3.2 自由字符串有一串

比枚举更麻烦的是自由字符串。下列字段后端不校验取值，写什么都能存进库。

| 字段 | 所在表 | 实际会被写进的值 | 说明 |
| --- | --- | --- | --- |
| `alert_type` | `alerts` | 六类指标名 | 取值空间等于规则的 `metric` |
| `resource_type` | `alerts` | 无 | 恒空 |
| `metric` | `alert_rules` | 六类指标名 | 存了别的值就永远不命中 |
| `comparator` | `alert_rules` | `gt`、`gte`、`lt`、`lte`、`eq` | 存了别的值就永远不命中 |

前两行的自由是设计使然，后两行是隐患。控制台的规则表单里，监控指标是一个自由文本框，提示语举例 `error_rate / latency / qps`，其中 `latency` 与 `qps` 都不是后端认识的指标名。填进去的规则永远不命中，也不会有任何报错。

### 3.3 默认值与恒空

默认值在表定义与 schema 两处都写死了，取数时可以直接依赖。`severity` 默认 `warning`，规则没填级别就用这个；`status` 默认 `open`，求值路径会显式写 `open`，默认值只在别处兜底；`metric_value`、`threshold` 与 `rule_id` 都可空，其中 `threshold` 是规则阈值的副本，不是一份配置快照，规则改了阈值，已经产生的告警仍记着旧阈值；`resource_type` 与 `resource_id` 运行时恒空。

`threshold` 这一格值得留个心。它跟着告警实例走，不跟着规则走。规则后来把阈值从 80 调到 90，昨天那条告警仍然写着 80，事后复盘时不能拿它当规则当前的口径。

## 4. 写入侧规则：唯一性、校验与状态流转

### 4.1 唯一性：指纹是查询去重，不是唯一约束

指纹的算法是三段拼接：

```python
fingerprint = f"{rule.id}:{rule.metric}:{int(now.timestamp()) // window}"
```

第一段是 `rule.id`，换一条规则就变；第二段是 `rule.metric`，同一条规则换指标就变；第三段是 `int(now.timestamp()) // window`，桶宽等于窗口秒数，按 Unix 秒对齐。三段拼起来，同一个规则、同一个指标、同一个时间桶里的命中会得到同一个指纹。

去重查询是服务层的一次 SELECT，条件是指纹相同且状态属于 `open` 与 `acked`。命中就不新建、不通知。

这个机制有两个后果。`silenced` 与 `resolved` 不参与去重，所以一条被静默过的告警，同一个桶里再来一次求值会再生成一条新的 `open` 告警并再推一次通知；跨桶也不拦截，桶序号一变指纹就变，哪怕前一条还开着，两条会并排躺在列表里。

另外，指纹里没有 `organization_id`，隔离靠规则 ID 是 UUID 来保证。规则被复制到多个组织时，各组织算各自的桶序号的规则副本，两边不会互相误判，但也谈不上合并。去重不是数据库唯一约束，两个求值进程同时落库时可能各写一条同指纹的告警。

### 4.2 校验：两个动作各有一道门槛，其余基本不校验

确认动作允许的起始状态是 `open` 与 `silenced`，其余状态会被拒绝，报错是「该告警不处于可确认状态」，写入 `status="acked"`、`acked_by` 与 `acked_at`。静默动作允许除 `resolved` 外的全部状态，包括 `acked`，拒绝时的报错是「已关闭的告警不能静默」，写入 `status="silenced"` 与 `silenced_until`。

两道门槛都只管起始状态，不看别的。确认请求体里的 `comment` 字段既不存也不校验，后端把它定义成一个可空字符串之后就丢掉了。处置结论在这套系统里没有专门的位置可写，只能落在告警自带的 `description`，而那是从规则描述复制来的，或者落在审计日志里。

静默请求体的 `minutes` 取值 1 到 1440，默认 30。规则表上的 `silence_window_minutes` 默认也是 30，但求值逻辑从不读它，静默时长只来自请求体，控制台的行内动作固定传 30 分钟。规则侧的校验同样薄：`metric` 与 `comparator` 都不校验取值，未识别的 `metric` 会让指标值算成 `None`，不参与比较，也就不告警。

### 4.3 状态流转：四条边，没有自动关闭

```mermaid
stateDiagram
  [*] --> open: 规则命中
  open --> acked: 确认
  open --> silenced: 静默
  silenced --> acked: 确认
  acked --> silenced: 静默
  acked --> [*]
  silenced --> [*]
```

四条边全部由值班人手动触发，没有一条由系统触发。`open` 可以去 `acked` 或 `silenced`，`silenced` 可以再被确认，`acked` 可以再被静默，`resolved` 没有任何写入路径。

确认与静默不是互斥的终态。一个 `acked` 的告警可以被静默掉，一个 `silenced` 的告警也可以再被确认，最后一次操作决定当前状态。静默到期也没有恢复动作：`silenced_until` 只是一个被记下来的时间戳，没有任何任务在到期时把状态改回去，告警会一直停在 `silenced`。控制台那句二次确认文案写的是「静默后该告警在 30 分钟内不再提醒」，实际生效的只有列表里那一条的状态标记。

### 4.4 求值窗口：滚动的，且有 60 秒下限

```python
window = max(rule.duration_seconds or MIN_WINDOW_SECONDS, MIN_WINDOW_SECONDS)   # MIN_WINDOW_SECONDS = 60
now = datetime.now(UTC)
since = now - timedelta(seconds=window)
```

窗口是「最近 N 秒」的滚动区间，起止随每次求值移动，不对齐时间栅格。调度器每 30 秒敲一次、窗口配 300 秒，相邻两次覆盖的区间重叠 270 秒；调度器每 10 分钟敲一次、窗口配 300 秒，中间有 5 分钟的数据完全没被统计过。`duration_seconds` 配 0、负值或空，一律按 60 秒算，想要 10 秒窗口的规则得不到 10 秒窗口。

六类指标里有三类的窗口语义与字段名暗示的不一致。

| 指标 | 口径 | 无数据时 | 与窗口的关系 |
| --- | --- | --- | --- |
| `error_rate` | `status_code >= 400` 的占比，保留 4 位 | 返回 `None`，不告警 | 按窗口 |
| `latency_p95` | 延迟升序取前 5000 条的 95 分位 | 返回 `None` | 按窗口 |
| `ttft` | `ttft_ms` 平均值，保留 2 位，排除空值 | 返回 `None` | 按窗口 |
| `usage` | `total_tokens` 求和 | 返回 `0.0` | 按窗口 |
| `cost` | `cost_records.amount` 求和，保留 6 位 | 返回 `0.0` | 按天过滤，`stat_date >= since.date()` |
| `quota` | 该组织额度 `used/limit` 的最大值，保留 4 位 | 返回 `None` | 不看窗口，永远取当前水位 |

`None` 与 `0.0` 的差别有实际后果：`None` 的指标被跳过，不参与比较；`0.0` 的照常比较。所以「窗口内一条调用都没有」对 `usage` 是一条值为 0 的真实指标，对 `error_rate` 是不告警。

`cost` 按天过滤意味着 `duration_seconds` 对它无效，60 秒窗口统计的是当天整天的成本，凌晨第一次求值就会拿当日累计成本比阈值。`quota` 忽略窗口，额度一旦越线，之后每个时间桶都会重复命中。`latency_p95` 取的是延迟最小的 5000 条，分位数系统性偏低，高延迟尖峰排在样本之外。

## 5. 对外接口：端点与变更管控落点

### 5.1 端点清单

| 方法 | 路径 | 权限点 | 行为 |
| --- | --- | --- | --- |
| GET | `/api/v1/overview/dashboard` | `overview:read` | 运营总览，UTC 当日口径 |
| GET | `/api/v1/overview/trend?metric=&days=` | `overview:read` | `metric` 默认 `calls`，`days` 默认 7，取值 1..90 |
| GET | `/api/v1/overview/alerts` | `overview:read` | 分页列表 |
| POST | `/api/v1/overview/alerts/{id}/ack` | `overview:alert:ack` | 置为 `acked` |
| POST | `/api/v1/overview/alerts/{id}/silence` | `overview:alert:ack` | 置为 `silenced` |
| POST | `/internal/alert-evaluation` | `X-Gateway-Token` | 触发规则求值，返回 `{created, alerts}` |

对外的五个端点挂在 `/api/v1/overview` 前缀下，用 JWT 鉴权，走通用的 `ApiResponse` 包络，列表体是 `PageData[ReadSchema]`。

`/internal/alert-evaluation` 是另一套东西：独立鉴权，路由以 `include_in_schema=False` 挂载，不出现在对外 OpenAPI 文档里。它带的 `organization_id` 是可选的，缺省时对全部租户的启用规则逐条求值。控制面不自带调度器，这个接口没有人敲，规则配得再准也不会产生告警。

### 5.2 列表、搜索与分页的约定

告警列表沿用通用分页参数：`page` 默认 1；`page_size` 默认 20，取值 1 到 200；`keyword` 默认无，在 `title` 与 `alert_type` 两列上做 `ilike %kw%` 的多字段 OR；`sort` 默认 `created_at`，格式是 `字段:asc|desc`，排序字段必须真实存在。

搜索字段只有 `title` 与 `alert_type` 两列，所以按规则名搜不到，按成员名、指纹、模型名也都搜不到。要找「这条告警是哪个规则触发的」，得用 `keyword` 搜规则名，因为 `title` 就是规则名的副本。

`trend` 的两个参数值得单列。`metric` 除 `calls` 外的任何取值都会按 token 数出曲线——`metric != "calls"` 一律走 token 分支，所以 `metric=cost` 拿到的不是成本曲线而是 token 曲线。`days` 取值 1 到 90。

### 5.3 变更管控落点：不在这里，但审计在这里

概览域的两个写动作都不受变更管控。管控关卡拦的是改与删受管控资源的请求，受管控资源默认是 `route`、`quota`、`credential`、`apikey` 四类；确认与静默既不改这四类资源，也不是改删请求。

审计留痕却会覆盖到。审计中间件对所有 POST、PUT、PATCH、DELETE 成功之后的请求写一行 `audit_logs`，确认与静默都是 POST，所以值班人每一次点确认、每一次点静默，都会在审计日志里留下一行，落在[模块 08 · 变更与审计](/2026/12/27/hub-19-audit/)里。

这意味着「谁处理了哪条告警」这件事有两个来源：告警表里的 `acked_by` 与 `acked_at`，以及审计日志里的那两行。`comment` 被丢弃之后，后者成了处置过程的唯一去处。

## 6. 权限：权限点码与角色覆盖

### 6.1 本域的两个权限点

| 权限点 | 覆盖的动作 | 出现在哪些端点 |
| --- | --- | --- |
| `overview:read` | 看总览、看趋势、看告警列表 | `/overview/dashboard`、`/overview/trend`、`/overview/alerts` |
| `overview:alert:ack` | 确认告警、静默告警 | `/overview/alerts/{id}/ack`、`/overview/alerts/{id}/silence` |

读与处理分成两个码，是这一域唯一的权限设计。列一条告警和处置一条告警是两件事，前者几乎人人都要，后者是值班动作。

### 6.2 五个内置角色怎么覆盖

| 角色 | `overview:read` | `overview:alert:ack` | 说明 |
| --- | --- | --- | --- |
| `platform_admin` | 有 | 有 | 全部 68 条权限点 |
| `org_admin` | 有 | 有 | 除 `org:organization:write` 外的全部 |
| `operator` | 有 | 有 | `overview:`、`catalog:`、`routing:`、`traffic:`、`observability:` 前缀展开 |
| `auditor` | 无 | 无 | 权限范围是 `security:`、`audit:`、`observability:` 三段展开 |
| `member` | 有 | 无 | 只有 `overview:read`、`system:apikey:read`、`support:notification:read` |

审计员看不到概览域，它的权限范围里没有 `overview:` 前缀。它能读观测与成本的数据、能读审计日志，读不到总览页与告警列表。普通成员能读告警列表，但既没有确认权限，也收不到告警通知——通知收件人是按 `overview:alert:ack` 选出来的，成员不在这个集合里。

超管有两处旁路：权限校验直接绕过；仓储层对超管不加 `organization_id` 过滤，告警列表在超管账号下是跨租户的。

## 7. 控制台：这个域长什么样

### 7.1 总览页与告警页

总览页一次并发拉四个接口：`/overview/dashboard`、`/overview/trend?metric=calls`、`/overview/trend?metric=tokens` 与 `/overview/alerts?page=1&page_size=200`。

九张指标卡的口径如下。今日调用量取 `dashboard.total_requests`，从 UTC 当日 0 点起累计；调用成功率取 `dashboard.success_rate`，是 `status_code < 400` 的占比，保留 4 位；平均延迟取 `dashboard.avg_latency_ms`，与 P95 同源，取延迟升序前 5000 条；今日 Token 消耗取 `dashboard.total_tokens`，输入与输出合计；今日成本取 `dashboard.total_cost`，是 `cost_records.amount` 求和，币种硬编码 `CNY`；活跃成员取 `dashboard.active_members`，是 `members` 中 `status = "active"` 且未软删的行数；已发布虚拟模型取 `dashboard.active_virtual_models`，是 `virtual_models` 中 `status = "published"` 的行数；活跃告警取 `dashboard.active_alerts`，是 `alerts` 中 `status` 属于 `open` 与 `acked` 的行数；配额使用率取 `dashboard.quota_usage_ratio`，是该组织全部额度的加权比值，保留 4 位。

「今日」是 UTC 当日 0 点起算，不是本地日。`dashboard()` 把同一个 `since` 传给四个聚合函数，调用量、成功率、延迟、Token、成本五张卡片都以 UTC 零点为界，而同一页的趋势图按 `func.date(created_at)` 分组，日界可能与卡片差八小时。

配额使用率的分母是「该组织全部额度」的 `limit_value` 之和，不限 `status`、不限 `is_deleted`；分子分母都为 0 时返回 `0.0`。它与告警侧的额度口径不同，详见第 9 章。

告警页是一张普通列表，列有级别、类型、标题、状态、指标值、阈值、触发时间、对象类型、对象标识与操作按钮。列表请求固定带 `sort: 'triggered_at:desc'`。

### 7.2 行内动作与只作用当前页的筛选

行内两个动作共用一个权限点 `overview:alert:ack`。确认请求体是 `{comment: null}`，状态为 `acked` 或 `resolved` 时按钮隐藏；静默请求体是 `{minutes: 30}`，状态为 `resolved` 时按钮隐藏。两个动作都有二次确认弹窗。确认的备注框在前端就不存在，注释永远传 `null`；静默的分钟数固定 30 分钟，输入框不可改。

级别筛选与状态筛选都只在前端过滤当前页，代码注释里写明了原因：后端列表接口没有级别与状态过滤参数。总览页的告警级别分布也一样，只基于当次拉取的 200 条在前端聚合。翻到第二页时筛选条件还在，但只在这一页的条里筛。

前端有一张告警类型的中文映射表，键与后端实际产出的对不上。

| 后端产出的 `alert_type` | 前端显示 | 有没有中文 |
| --- | --- | --- |
| `error_rate` | 错误率 | 有 |
| `cost` | 成本 | 有 |
| `quota` | 额度 | 有 |
| `latency_p95` | `latency_p95` | 无，原样显示 |
| `ttft` | `ttft` | 无，原样显示 |
| `usage` | `usage` | 无，原样显示 |

| 前端映射的键 | 前端显示 | 后端是否产生 |
| --- | --- | --- |
| `latency` | 响应延迟 | 不产生 |
| `p95_latency` | P95 延迟 | 不产生 |
| `token_usage` | Token 用量 | 不产生 |

两边各错三个：后端能产出的三种类型在控制台上显示英文，后端不产出的三种类型在映射表里占着位置。

## 8. 跨域耦合：外键、配置快照与版本号

### 8.1 外键的出向与入向

本域的外键只有出向，没有入向。`alerts.rule_id` 指向平台设置域的 `alert_rules.id`，是本域唯一的跨域外键；`alerts.acked_by` 指向 `members.id`，记录确认人；`alerts.organization_id` 指向组织根表，是租户键。别的域不往 `alerts` 写。

`rule_id` 是可空外键，删规则时实例留在库里，`rule_id` 变成悬空引用。告警列表没有规则名以外的关联展示，所以悬空引用不影响页面，但按规则追溯历史告警时会发现对不上。

### 8.2 概览域在配置快照之外

数据面通过 `/internal/gateway-config` 拉配置快照，版本号取六张参与下发表的 `max(updated_at)`。

| 参与下发的表 | 所属域 |
| --- | --- |
| `routes` | 路由策略 |
| `virtual_models` | 模型资源 |
| `rate_limit_rules` | 流量管控 |
| `quotas` | 流量管控 |
| `guardrail_rules` | 安全合规 |
| `fallback_policies` | 路由策略 |

`alert_rules` 不在这六张表里，告警配置不进快照，也不推进版本号。数据面看不到告警规则，也不需要看到——求值发生在控制面内部，指标数据由数据面回传。

这条边界带来一个运维上的后果：改一条告警规则之后，控制面这边立即生效，不需要等数据面拉新配置；但告警本身能不能产生，取决于有没有调度器在敲 `/internal/alert-evaluation`，跟配置下发无关。

## 9. 边界：刻意不管什么、已知限制与反直觉之处

### 9.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 告警的自动恢复与自动关闭 | 值班人手工确认与静默 | `resolved` 没有写入路径，实例只会累积 |
| 告警的定向投递 | 通知模块按组织级渠道自行决定 | 规则上的 `channel_ids` 与 `notify_target` 存而不生效，想只发给某个人得在通知侧另配规则 |
| 收件人的组织隔离 | 通知服务按权限点选取 | 收件人集合跨租户，别家组织的成员可能收到本组织的告警 |
| 求值的内置调度 | 外部调度器调 `/internal/alert-evaluation` | 部署清单漏掉调度器，告警链整条静止 |
| 同根因告警的聚合与抑制 | 无 | 一个故障触发五条规则就是五条独立告警，各自独立去重 |
| 窗口对齐与指标分桶存储 | 请求明细的实时聚合 | 同一个统计区间不可复算，同一分钟两次求值给的是两个区间 |
| 规则与实例的同域管理 | 平台设置域管规则，概览域管实例 | 改阈值要跳到另一个域、换一套权限点 |
| 告警处置的备注留痕 | 审计日志 | 确认时写的 `comment` 被丢弃 |

### 9.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| `cost` 指标按天过滤 | 60 秒窗口统计当天整天的成本 | 凌晨一次求值就能触发当日成本告警，日内反复触发 |
| `quota` 指标忽略窗口 | 每次求值都取当前水位 | 额度越线后每个时间桶重复命中 |
| `latency_p95` 取最小 5000 条 | 分位数系统性偏低 | 高延迟尖峰排在样本之外，毛刺类告警难以触发 |
| 去重是查询而非唯一约束 | 并发求值可能写入两条同指纹告警 | 同一问题收到两条通知 |
| 指纹不含租户键 | 靠规则 UUID 隔离租户 | 规则被复制到多个组织时各算各的 |
| `resolved_at` 无写入路径 | 列在表里，运行时恒空 | 「什么时候好的」只能回去查调用明细 |
| 静默不参与去重 | 静默中的告警同桶可再产生一条 | 静默只改列表显示，不减少通知量 |
| 静默无到期恢复 | `silenced_until` 只是一个时间戳 | 告警永久停在「已静默」 |
| 确认备注被丢弃 | `comment` 字段无写入路径 | 处置结论无处可写 |
| 收件人不按组织过滤 | 权限点命中的是全平台集合 | 跨租户收到告警内容 |
| 规则的四个字段未被求值 | `scope`、`channel_ids`、`notify_target`、`silence_window_minutes` 存而不读 | 控制台上的配置项与实际行为不符 |
| 级别与状态筛选只作用当前页 | 筛选在浏览器里做 | 翻页后筛选结果不反映全部告警 |
| 前端类型映射错位 | 三种后端取值显示英文，三种前端键后端不产生 | 告警类型列有三种看不明白 |
| 无内置调度器 | 控制面不产生告警 | 部署漏调度器时规则形同虚设 |

### 9.3 代码里那些不显然的事实

**同一个额度在两处的口径不同。** 总览的 `quota_usage_ratio` 是加权汇总，取该组织全部额度的 `sum(used)/sum(limit)`，上限截到 1.0；告警的 `quota` 指标是逐条算 `min(used/limit, 1.0)` 取最大值，且只算 `status = "active"` 且未软删的额度。总览显示 30% 而告警已经触发是可能的：一条额度用到 95%、另一条完全没用，加权后落在 30% 左右，告警看的是 95%。反过来总览显示 100% 而告警不触发也可能：越线的那条额度已经不是 `active` 或被软删了，却仍然计入总览的分子分母。

**告警通知的收件人比能读列表的人少，还可能跨租户。** 收件人集合是「拥有 `overview:alert:ack` 的全部活跃成员」，取的时候只按权限点与成员状态过滤，没有组织条件。别家组织里恰好有人被授予了这个权限点，就会收到本组织的告警内容。

**告警规则有十三个字段，求值只读九个。** 读的是 `name`、`metric`、`comparator`、`threshold`、`duration_seconds`、`severity`、`description`、`enabled` 与继承来的 `organization_id`；`scope`、`channel_ids`、`notify_target`、`silence_window_minutes` 存着不读。控制台上它们都有正经的输入框和提示语，看上去像是能用的配置。

**告警实例没有「指向哪个资源」的概念。** `resource_type` 与 `resource_id` 恒空，定位职责全落在 `rule_id` 上。列表里那两列永远是空的，不是数据缺失。

**确认不是关闭。** 确认只把状态从「等人处理」挪到「有人处理过」，`metric_value` 与 `threshold` 原样留着，`resolved_at` 依旧为空。一条确认过的告警会永远停在 `acked`，除非有人再点一次静默把它改掉。

## 10. 总结

### 10.1 这一域换来了什么

概览域交付的是两样东西：一屏能在十秒内看完的运营指标，和一组能落到具体处理人的告警实例。指标来自六个域的聚合，本身不算数，所以口径永远跟着各自的域走；告警实例只记一次触发，不记指标当前值，所以它能回答「谁在什么时候处理过」，回答不了「问题现在好没好」。

这套设计把「看」与「处置」分开了。`overview:read` 决定谁能看，`overview:alert:ack` 决定谁能处理；告警列表几乎全平台可见，确认与静默只落在值班角色手里。值班人不需要理解指标怎么算，只需要知道哪条告警需要他点一下，处理痕迹落在告警表与审计日志两处。

### 10.2 代价与适用边界

代价集中在「它不会自己好」这件事上。没有自动恢复，没有到期解除静默，没有同根因聚合，也没有内置调度器；`resolved` 是一个只存在于枚举里的状态，`resolved_at` 永远为空。指标口径还有三处明显的偏差：成本按天过滤、额度忽略窗口、P95 取延迟最小的 5000 条；前端类型映射与后端产出各错三个，筛选只作用当前页。

它适合已经有一个能在请求路径上产生指标的数据面、并且有人按班次盯着告警的组织。没有数据面回传，概览页只能显示零；没有值班人，告警只会从一条堆成一百条；没有外部调度器，规则配得再准也不会产生实例。只有一个团队、调用量很小、问题靠看日志就能发现时，外部监控系统加一条通知渠道比这一域更直接。判断要不要保留这一域，有一个简单的问题：下一次故障发生时，有没有人会在十分钟内打开这一页，并从告警列表里找到该处理的那一条。找不到，先补值班流程，比先加卡片更有效。

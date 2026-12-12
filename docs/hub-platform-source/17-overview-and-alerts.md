# 模块 06 · 概览与告警

> 概览域把十个子域的运行状况汇成一块运营面板，并把「指标越线」这件事变成可确认、可静默的告警实例；告警规则本身住在平台设置域，求值由外部调度器触发，控制面自己不跑定时任务。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
| --- | --- | --- | --- |
| 1 | 这个域管什么 | 域边界、跨域取数范围、唯一的写路径 | 3 节 |
| 2 | 告警实例的数据模型 | `alerts` 字段与写入方、四个状态、索引取舍 | 3 节 |
| 3 | 告警规则在哪、怎么配 | `alert_rules` 的归属、字段参与度、控制台配置 | 3 节 |
| 4 | 求值链路与窗口语义 | 触发方式、五步流程、滚动窗口与 60 秒下限 | 3 节 |
| 5 | 六类指标与比较器 | 六类指标口径、三处语义偏差、比较器宽容度 | 4 节 |
| 6 | 指纹与去重 | 指纹三段、去重查询的判定范围 | 2 节 |
| 7 | 确认与静默 | 两个动作的状态门槛、被忽略的入参、静默的实效 | 3 节 |
| 8 | 接口清单与权限点 | 五个对外端点、一个内部端点、角色可见性 | 2 节 |
| 9 | 控制台总览与告警页 | 卡片口径、趋势与分布图、前后端类型映射错位 | 3 节 |
| 10 | 不做的事与已知限制 | 刻意不管什么、已知限制与影响 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart LR
  A[域边界] --> B[数据模型]
  B --> C[规则归属]
  C --> D[求值链路]
  D --> E[指标与比较器]
  E --> F[指纹去重]
  F --> G[确认与静默]
  G --> H[接口与权限]
  H --> I[控制台页面]
  I --> J[边界与限制]
```

## 1. 这个域管什么

### 1.1 三类动作里只有一类带写

概览域是十个域里唯一不持有业务写路径的域。它的动作可以分成三类，边界很窄。

| 动作 | 数据来源或目标 | 说明 |
| --- | --- | --- |
| 聚合读取 | 调用明细、用量记录、成本记录、算力额度、虚拟模型、成员、告警 | 跨域取数，取完即走 |
| 状态写入 | `alerts` 的 `status`、`acked_by`、`acked_at`、`silenced_until` | 全域唯一的写路径 |
| 规则写入 | 无 | 规则不归这个域管 |

写路径只覆盖告警实例的四个字段，是因为告警实例本身是「被动运营对象」——它由系统产生，人能对它做的只有两件事：确认与静默。这两个动作改变的也只是处理状态，不触碰任何配置。改一条告警规则的阈值、去关掉一条规则，都改变不了概览域里的任何一行业务表。

### 1.2 它从哪些域取数

`dashboard()` 一次聚合要跨六个域取数，取数范围与「一个业务域的实体数」无关，只与「这个面板上要显示什么」有关。

| 来源域 | 表 | 供哪个指标 |
| --- | --- | --- |
| 观测与成本 | `request_logs` | 调用量、成功率、平均延迟、P95、Token 消耗 |
| 观测与成本 | `usage_records`、`cost_records` | 成本、Token |
| 流量管控 | `quotas` | 配额使用率 |
| 模型资源 | `virtual_models` | 已发布虚拟模型数 |
| 组织与账户 | `members` | 活跃成员数 |
| 平台设置 | `alert_rules` | 告警实例的 `rule_id` 外键指向 |
| 概览自身 | `alerts` | 活跃告警数 |

这张表说明了两件事。第一，概览域不拥有指标，它只是把别处算出来的结果搬到一屏上；指标口径的改动会直接反映到这个面板，而改动发生在观测与成本域。第二，域之间是单向的：概览读别域，别域不读概览，所以概览域升级不会牵动上游。

### 1.3 当日的口径是 UTC 当日

总览页的每张卡片都写着「今日」，但这个「今日」不是本地日。

```python
since = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
```

起点是 **UTC 当日 0 点**。运营团队在 UTC+8 的下午三点打开面板，看到的「今日调用量」是从当天早上八点开始累计的量，不是从本地午夜开始的量。一天里有八个小时，这张卡片在本地早上八点之前是空的，之后会突然跳到接近全天的量。

这不是显示层的小瑕疵。`dashboard()` 把 `since` 同时传给四个聚合函数，所以调用量、成功率、延迟、Token、成本五张卡片全部以 UTC 零点为界；而趋势图 `/overview/trend` 走的是另一条路径，按 `func.date(request_logs.created_at)` 分组，不受这个零点影响。同一页面上，两组数字的日界可能差八小时。

## 2. 告警实例的数据模型

### 2.1 字段与写入方

`alerts` 是概览域唯一的一张表，字段按「谁写」分成四组，看一遍就知道哪些字段是活的。

| 字段 | 类型 | 写入方 | 写什么 |
| --- | --- | --- | --- |
| `rule_id` | FK → `alert_rules`，可空 | 求值 | 命中规则的 ID |
| `alert_type` | String(32)，非空 | 求值 | 直接取规则的 `metric` |
| `severity` | String(16)，默认 `warning` | 求值 | 取规则的 `severity` |
| `title` | String(255)，非空 | 求值 | 取规则的 `name` |
| `description` | String(1024)，可空 | 求值 | 取规则的 `description` |
| `status` | String(16)，默认 `open` | 求值写 `open`，确认写 `acked`，静默写 `silenced` | 三种取值都有人写 |
| `fingerprint` | String(128)，带索引 | 求值 | 三段式指纹 |
| `metric_value` | Float，可空 | 求值 | 命中时的指标值 |
| `threshold` | Float，可空 | 求值 | 规则的阈值 |
| `triggered_at` | DateTime，非空 | 求值 | 求值时刻 |
| `acked_by` | FK → `members`，可空 | 确认 | 确认人的成员 ID |
| `acked_at` | DateTime，可空 | 确认 | 确认时刻 |
| `silenced_until` | DateTime，可空 | 静默 | 静默到期时刻 |
| `resource_type` | String(64)，可空 | 无 | 恒为空 |
| `resource_id` | String(36)，可空 | 无 | 恒为空 |
| `resolved_at` | DateTime，可空 | 无 | 恒为空 |
| `organization_id` | 租户键，可空 | 求值 | 取规则的 `organization_id` |

三处「恒为空」值得单独看一眼。`resource_type` 与 `resource_id` 本来是给「这条告警指向哪个模型、哪条路由」用的，但求值时规则本身没有指向具体资源的概念，所以告警只能指向规则，`rule_id` 承担了定位职责。`resolved_at` 恒为空则是因为告警链路里没有任何自动关闭逻辑——没有人在指标回落时去写这一列。

`alert_type` 复用规则的 `metric` 值，这个设计省掉了一层映射，也让前端能直接按指标名过滤，但代价是告警类型这个词在后端没有独立语义。

### 2.2 四个状态与真实流转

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

`AlertStatus` 枚举有四个取值，实际流转只用到三个。

| 状态 | 含义 | 谁会置入 | 有没有离开它的路径 |
| --- | --- | --- | --- |
| `open` | 新产生，未处理 | 求值服务 | 有，指向 `acked` 或 `silenced` |
| `acked` | 有人确认过 | 确认接口 | 有，可再被静默改成 `silenced` |
| `silenced` | 有人静默过 | 静默接口 | 无自动路径 |
| `resolved` | 已关闭 | 无写入路径，只在种子数据里 | 无 |

`resolved` 是一个只有入口没有出口的状态。它出现在枚举里、出现在前端的状态筛选下拉里，也出现在「已关闭的告警不能静默」这句错误提示里，但代码里没有任何地方会写它。这意味着告警实例一旦产生就不会自动结束——一条 `acked` 的告警会永远停在 `acked`，除非有人手工把它改掉，而接口里也没有这个动作。

### 2.3 索引与去重的取舍

表上只有两个索引：`ix_alerts_org_status(organization_id, status)` 与 `ix_alerts_triggered_at(triggered_at)`，加一个 `fingerprint` 单列索引。

| 查询 | 走哪个索引 |
| --- | --- |
| 按组织与状态统计活跃告警 | `ix_alerts_org_status` |
| 告警列表按触发时间倒序 | `ix_alerts_triggered_at` |
| 求值时按指纹查重 | `fingerprint` 索引 |

去重没有用唯一约束，模型注释里写明了原因：同一指纹的未关闭告警去重由服务层查询保证，不额外建计数表。代价是并发场景下两个求值进程可能同时查不到、同时写入，于是同一问题出现两条告警。这条约束留到第 6 章讲指纹时再说。

## 3. 告警规则在哪、怎么配

### 3.1 规则表属于平台设置域

`alert_rules` 表在**平台设置域（`/system`）**，不在概览域。它的 CRUD 路由挂在 `/api/v1/system/alert-rules`，读写权限点是 `system:alert:read` 与 `system:alert:write`。

| 对比项 | 告警规则 `alert_rules` | 告警实例 `alerts` |
| --- | --- | --- |
| 所在域 | 平台设置 `/system` | 概览 `/overview` |
| 权限点 | `system:alert:read` / `system:alert:write` | `overview:read` / `overview:alert:ack` |
| 谁能改 | 平台管理员 | 任何有确认权限的人（只能改处理状态） |
| 产生方式 | 人工创建 | 规则命中时由系统写入 |

规则与实例被拆到两个域，理由是变更原因不同：改一条阈值是平台级配置调整，需要走平台设置域的权限与变更留痕；确认一条告警是值班动作，是处理流程。把这两种动作放进同一个权限边界里，任何一个值班的人都能改全平台的告警阈值。

实例的 `rule_id` 指向规则，规则那边不持有实例列表——单向外键，删规则时实例留在库里，`rule_id` 变成悬空引用。

### 3.2 哪些字段真的参与求值

规则表有十三个字段，参与求值的只有七个。

| 字段 | 默认值 | 求值时是否读 | 读它做什么 |
| --- | --- | --- | --- |
| `name` | 必填 | 是 | 写进告警的 `title` |
| `metric` | 必填 | 是 | 决定算哪一类指标 |
| `comparator` | `gt` | 是 | 决定命中条件 |
| `threshold` | `0.0` | 是 | 比较的另一个操作数 |
| `duration_seconds` | `60` | 是 | 决定统计窗口长度 |
| `severity` | `warning` | 是 | 写进告警的 `severity` |
| `description` | 无 | 是 | 写进告警的 `description` |
| `enabled` | `True` | 是 | 只有启用的规则参与求值 |
| `scope` | `null` | 否 | 存着，不生效 |
| `channel_ids` | `null` | 否 | 存着，不生效 |
| `notify_target` | `null` | 否 | 存着，不生效 |
| `silence_window_minutes` | `30` | 否 | 存着，不生效 |
| 继承来的 `organization_id` | — | 是 | 决定告警落在哪个租户 |

后四个字段是这块表最容易让人误判的地方。控制台上它们都有正经的输入框和提示语，看上去像是能用的配置，实际上一行代码都不读。`scope` 的提示语写「留空表示全组织」，但求值根本不看它；`channel_ids` 写「留空则走默认渠道」，而渠道选择是通知模块按自己的规则做的；`notify_target` 写「通知对象」，收件人实际上按权限点选取；`silence_window_minutes` 写「静默窗口」，静默时长来自请求体。

### 3.3 控制台上怎么配规则

规则页在 `/system/alert-rules`，用通用资源描述符渲染，字段与后端列一一对应。

| 表单项 | 控件 | 约束 |
| --- | --- | --- |
| 规则名称 | 文本 | 必填 |
| 监控指标 | 文本 | 必填，创建后不可改；提示语举例 `error_rate / latency / qps / cost` |
| 比较符 | 下拉 | 五个选项：大于、大于等于、小于、小于等于、等于 |
| 阈值 | 数字 | 默认 0 |
| 持续时长（秒） | 数字 | 默认 60 |
| 告警级别 | 下拉 | 提示、警告、严重 |
| 适用范围 | JSON 文本 | 创建后不可改 |
| 通知渠道 ID | JSON 文本 | 创建后不可改 |
| 通知对象 | JSON 文本 | 创建后不可改 |
| 静默窗口（分钟） | 数字 | 默认 30 |
| 是否启用 | 开关 | 只能编辑时改，创建时恒为启用 |
| 说明 | 多行文本 | 可空 |

两处值得记下来。**「监控指标」是自由文本框而不是下拉**，提示语举的 `latency` 与 `qps` 都不是后端认识的指标（后端只有六类，见第 5 章），填进去这条规则就永远不会命中。**「是否启用」只能编辑**，新建规则没有关闭开关可用，新建出来一定是启用状态。

## 4. 求值链路与窗口语义

### 4.1 触发方式是外部调度器调用

控制面不自带调度器。求值入口是内部接口：

```text
POST /internal/alert-evaluation[?organization_id=...]
```

| 项 | 内容 |
| --- | --- |
| 鉴权 | `X-Gateway-Token` 头，与业务路由的 JWT 是两条独立链路 |
| 对外可见性 | 路由以 `include_in_schema=False` 挂载，不出现在对外 OpenAPI 文档 |
| 租户参数 | `organization_id` 可选；缺省时对**全部租户**的启用规则逐条求值 |
| 返回体 | `{"created": 新建条数, "alerts": [告警 ID 列表]}` |

这意味着控制面部署完之后，告警链是静止的，直到某个外部调度器（系统 cron、Kubernetes CronJob、运维平台的任务）按分钟或按小时来敲这个接口。部署清单里漏掉调度器，规则配得再准也不会有告警产生。

### 4.2 一次求值走五步

```mermaid
sequenceDiagram
  participant SCHED as 外部调度器
  participant API as POST /internal/alert-evaluation
  participant EVAL as AlertEvaluationService
  participant RULE as alert_rules
  participant METRIC as request_logs / cost_records / quotas
  participant ALERT as alerts
  participant NOTIFY as NotificationService
  SCHED->>API: 触发求值，可带 organization_id
  API->>EVAL: evaluate_all(organization_id)
  EVAL->>RULE: 取 enabled 且未软删的规则
  loop 每条规则
    EVAL->>METRIC: 按 metric 取窗口内指标值
    METRIC-->>EVAL: value 或 None
    EVAL->>ALERT: 按指纹与状态查重
    alt 命中且状态为 open 或 acked
      EVAL-->>EVAL: 跳过，不新建不通知
    else 未命中
      EVAL->>ALERT: 写入 status=open 的告警
      EVAL->>NOTIFY: 选收件人，建站内通知，投外部渠道
    end
  end
  EVAL->>EVAL: 全部规则处理完，统一 commit 一次
```

五步里有两个容易忽略的顺序问题。

**比较发生在查重之前。** 值算出来先跟阈值比，不满足就直接返回 `None`，指纹都不会算。所以一条不命中的规则不会在 `alerts` 表留下任何痕迹，`fingerprint` 索引里也不会多一条记录。

**通知发生在写入之后、提交之前。** 告警先 `flush()` 进会话，通知随即发出，最后所有规则处理完统一 `commit()` 一次。所以通知可能已经发出去而事务还没提交；一旦最后 commit 失败（比如批次里另一条规则写入冲突），已经发出的通知不会回滚。

### 4.3 窗口是滚动区间，不是固定桶

```python
window = max(rule.duration_seconds or MIN_WINDOW_SECONDS, MIN_WINDOW_SECONDS)   # MIN_WINDOW_SECONDS = 60
now = datetime.now(UTC)
since = now - timedelta(seconds=window)
```

窗口有两个性质。

| 性质 | 表现 |
| --- | --- |
| 滚动 | 区间是「最近 N 秒」，起止随每次求值移动，不对齐到任何时间栅格 |
| 下限 60 秒 | `duration_seconds` 配 0、负值或空，一律按 60 秒算 |

滚动窗口意味着同一规则的两次求值，统计区间可能重叠也可能留缝。调度器每 30 秒敲一次、窗口配 300 秒，那么连续两次求值覆盖的是两段重叠 270 秒的区间；调度器每 10 分钟敲一次、窗口配 300 秒，那两次之间有 5 分钟的数据完全没被统计过。

「桶」这个词在这套代码里只出现在指纹里，用途是去重而不是切窗口——同一个桶内的重复命中会被去掉，跨桶的同一条规则会当成新问题重新告警。这两件事在第 6 章分开讲。

## 5. 六类指标与比较器

### 5.1 六类指标各算什么

规则表上的 `metric` 字段只有六个取值会被求值逻辑认识，其余一律返回 `None`。

| `metric` | 算什么 | 取数范围 | 无数据时 |
| --- | --- | --- | --- |
| `error_rate` | `status_code >= 400` 的占比，保留 4 位 | 窗口内的 `request_logs` | 返回 `None`，不告警 |
| `latency_p95` | 延迟升序取前 5000 条的 95 分位 | 窗口内的 `request_logs` | 返回 `None` |
| `ttft` | `ttft_ms` 的平均值，保留 2 位（排除空值） | 窗口内的 `request_logs` | 返回 `None` |
| `usage` | `total_tokens` 求和 | 窗口内的 `request_logs` | 返回 `0.0` |
| `cost` | `amount` 求和，保留 6 位 | 按 `stat_date >= since.date()` 过滤的 `cost_records` | 返回 `0.0` |
| `quota` | 该组织额度里 `used/limit` 的最大值，保留 4 位 | 当前水位，与窗口无关 | 返回 `None` |

除 `cost` 与 `quota` 外，四类指标都按 `RequestLog.organization_id` 等于租户、`is_deleted` 为假、`created_at >= since` 三个条件过滤。

`None` 与 `0.0` 的差别是实质性的：返回 `None` 的指标一律跳过，不参与比较；返回 `0.0` 的会照常参与比较，于是「窗口内一条调用都没有」对 `usage` 是一条值为 0 的真实指标，对 `error_rate` 则是不告警。

### 5.2 三处语义偏差

三个指标的取值范围和字段名暗示的口径不一致。

| 指标 | 偏差 | 后果 |
| --- | --- | --- |
| `cost` | 按天过滤（`stat_date >= since.date()`），`duration_seconds` 对它无效 | 60 秒窗口统计的是当天整天的成本。凌晨第一次求值就会把当日累计成本拿去比阈值 |
| `quota` | 完全不看 `since` 与 `window` | 永远看当前水位。额度一旦越线，之后每个时间桶都会重复命中 |
| `latency_p95` | 取的是延迟**最小**的 5000 条（`order_by(latency_ms).limit(5000)`） | 分位数系统性偏低，高延迟尖峰排在样本之外 |

`cost` 这条最容易在配置时踩到。规则名叫「日成本超过 500 元告警」，看起来配一个 60 秒窗口很合理，实际行为是每次求值都拿当日累计成本比一次——凌晨就可能触发一次，日内每分钟再触发一次（除非指纹去重恰好拦住）。

`latency_p95` 这条与观测与成本域的延迟接口是同一个模式，两处给出的 P95 都偏低。样本量超过 5000 条时，取到的是「最快的那 5000 条」的 95 分位，而不是全体的 95 分位；这会让「延迟毛刺」类的告警很难触发。

### 5.3 比较器与取值的宽容度

```text
gt:  value > threshold      gte: value >= threshold     lt:  value < threshold
lte: value <= threshold     eq: abs(value - threshold) < 1e-9
其他取值：判 False
```

| 情况 | 结果 |
| --- | --- |
| 已知比较符 | 按上表判断 |
| 未知比较符 | 一律判 `False`，永不告警 |
| `metric` 是未识别的值 | 指标值为 `None`，跳过，不告警 |
| `eq` 的相等判定 | 浮点差小于 `1e-9` 即算相等 |
| 阈值与指标都是浮点 | 不做单位换算，`error_rate` 的阈值是小数，`latency_p95` 的阈值是毫秒数 |

比较器与指标这两个字段在 schema 层都不做枚举校验，写什么都能存进库、都能在控制台上显示出来，只是求值时永不命中。控制台把比较符做成了下拉框，指标做成了自由文本框——前者挡住了误配，后者没有。

### 5.4 同一个额度在两处的口径不同

额度在总览与告警两处都被算了比例，算法不一样。

| 位置 | 取哪些额度 | 怎么算 | 分母为 0 |
| --- | --- | --- | --- |
| 总览 `quota_usage_ratio` | 该组织**全部**额度，不限 `status`、不限 `is_deleted` | `min(sum(used) / sum(limit), 1.0)`，保留 4 位 | 返回 `0.0` |
| 告警 `metric=quota` | 该组织 `status = "active"` 且未软删的额度 | 逐条算 `min(used/limit, 1.0)`，**取最大值**，保留 4 位 | 全部跳过时返回 `None` |

一处是加权汇总，一处是取最差的一条。总览显示 30% 而告警已经触发是可能的：一条额度用到 95%、另一条完全没用，总览算出来是加权后的 30% 左右，告警看的是 95%。反过来，总览显示 100% 而告警不触发也可能：越线的那条额度已经 `status` 不是 `active` 或者被软删了，但仍然计入总览的分子分母。

## 6. 指纹与去重

### 6.1 指纹的三个段

```python
fingerprint = f"{rule.id}:{rule.metric}:{int(now.timestamp()) // window}"
```

| 段 | 内容 | 起什么作用 |
| --- | --- | --- |
| 规则 ID | `rule.id`，UUID | 换一条规则就是换一个指纹 |
| 指标名 | `rule.metric` | 同一条规则换指标也是另一个指纹 |
| 时间桶序号 | `int(now.timestamp()) // window` | 桶宽等于窗口秒数，按 Unix 秒对齐 |

桶序号的算法是整数除法，桶边界与 Unix 纪元对齐，和滚动窗口的起点无关。窗口配 60 秒，桶边界就落在每个整分钟的整秒上；配 300 秒，落在每个五分钟整秒上。

指纹里不含 `organization_id`，但含规则 ID，而规则 ID 是 UUID，跨租户不会撞车。

### 6.2 去重查的是什么

```python
select(Alert).where(
    Alert.fingerprint == fingerprint,
    Alert.status.in_(("open", "acked")),
)
```

| 判定 | 结果 |
| --- | --- |
| 命中且状态为 `open` | 不新建，不通知 |
| 命中且状态为 `acked` | 不新建，不通知 |
| 命中但状态为 `silenced` | **新建一条新告警** |
| 命中但状态为 `resolved` | 新建一条新告警 |
| 未命中 | 新建并通知 |

去重的判定范围只有 `open` 与 `acked` 两个状态。这带来两个后果。

**确认过的告警会挡住重复，静默过的不会。** 前者符合直觉——人已经看过了，不用再推。后者不符合直觉：人把告警静默了，意思是「这段时间别烦我」，而静默恰好让去重失效，同一个桶里再来一次求值就会重新生成一条 `open` 的告警并再次推送。

**跨桶不拦截。** 桶序号一变，指纹就变，哪怕前一条告警还开着，下一个桶里同一个规则再命中一次也会新建一条。第一条 `open` 告警不会被关掉，两条会并排躺在列表里。

这是查询去重，不是唯一约束。两个求值进程同时跑到同一桶、同时查到空，都会各自写入一条。

## 7. 确认与静默

### 7.1 确认

```text
POST /api/v1/overview/alerts/{alert_id}/ack
body: {"comment": "..."}   字段可选
```

| 项 | 规则 |
| --- | --- |
| 权限点 | `overview:alert:ack` |
| 允许的起始状态 | `open`、`silenced` |
| 其余状态 | 抛 `BusinessError`，消息「该告警不处于可确认状态」 |
| 写入 | `status = "acked"`、`acked_by = 当前成员 ID`、`acked_at = 当前时刻` |

确认不是关闭告警，是把它从一个「等人处理」的状态挪到「有人处理过」的状态。`metric_value` 与 `threshold` 原样留着，`resolved_at` 依旧为空。

请求体里的 `comment` 字段**被完全忽略**。后端既不存它也不校验它，`AlertAckRequest` 只是把它定义成一个可空字符串。控制台的行内动作固定传 `{comment: null}`。所以「这条告警是怎么处理的」这句话在这套系统里无处可写——处置过程只能落在告警自带的 `description`（那是从规则描述复制来的）或落到审计日志里。

### 7.2 静默

```text
POST /api/v1/overview/alerts/{alert_id}/silence
body: {"minutes": 30}     取值 1..1440，默认 30
```

| 项 | 规则 |
| --- | --- |
| 权限点 | `overview:alert:ack`（与确认同一个权限点） |
| 禁止的起始状态 | 只有 `resolved` 被拒绝，消息「已关闭的告警不能静默」 |
| 其余状态 | 全部允许，包括 `acked` |
| 写入 | `status = "silenced"`、`silenced_until = 当前时刻 + minutes` |

两条边界值得注意。**`acked` 的告警可以被静默**，确认与静默不是互斥的终态，只是最后一次操作决定当前状态。**`minutes` 只来自请求体**，规则上的 `silence_window_minutes` 从头到尾没有参与计算；控制台行内动作固定传 30 分钟。

静默时长一到，`silenced_until` 只是一个记录，没有任何任务会在到期时把状态改回去。告警会一直停在 `silenced`。

### 7.3 静默的实际效果

控制台行内动作的二次确认文案写的是「静默后该告警在 30 分钟内不再提醒」。这句话与实际行为不符。

| 环节 | 静默是否起作用 |
| --- | --- |
| 把列表里那条告警标成「已静默」 | 生效 |
| 阻止同指纹的新告警在同桶内产生 | 不生效，去重只看 `open` 与 `acked` |
| 阻止新的通知发出 | 不生效，新告警会重新走一遍通知 |
| 到期后自动恢复 | 无此逻辑，状态停在 `silenced` |

所以静默的真实语义是「把这一条标记成我不想再看」，而不是「这个方向安静三十分钟」。它减少的是列表里的视觉噪音，不是通知量。要真正少收通知，只能靠把规则 `enabled` 关掉，或者靠调度器的调用频率。

## 8. 接口清单与权限点

### 8.1 端点清单

| 方法 | 路径 | 权限点 | 行为 |
| --- | --- | --- | --- |
| GET | `/api/v1/overview/dashboard` | `overview:read` | 运营总览，UTC 当日口径 |
| GET | `/api/v1/overview/trend?metric=&days=` | `overview:read` | `metric` 默认 `calls`，`days` 默认 7，取值 1..90 |
| GET | `/api/v1/overview/alerts` | `overview:read` | 分页列表 |
| POST | `/api/v1/overview/alerts/{id}/ack` | `overview:alert:ack` | 置为 `acked` |
| POST | `/api/v1/overview/alerts/{id}/silence` | `overview:alert:ack` | 置为 `silenced` |
| POST | `/internal/alert-evaluation` | 内部令牌 | 触发全量规则求值 |

列表接口的查询参数沿用通用分页：`page` 默认 1、`page_size` 默认 20（取值 1..200）、`keyword`、`sort` 格式 `字段:asc|desc`。告警列表的 `keyword` 在 `title` 与 `alert_type` 两列上做模糊匹配，默认排序是 `created_at`。

`/internal/alert-evaluation` 与上面五个端点不是一套东西：它用 `X-Gateway-Token` 鉴权，不出现在对外 OpenAPI 文档里，参数只有可选的 `organization_id`。

### 8.2 权限点与角色可见性

概览域只有两个权限点。

| 权限点 | 含义 | `member` | `operator` | `auditor` | `org_admin` | `platform_admin` |
| --- | --- | --- | --- | --- | --- | --- |
| `overview:read` | 读总览与告警列表 | 有 | 有 | 无 | 有 | 有 |
| `overview:alert:ack` | 确认与静默 | 无 | 有 | 无 | 有 | 有 |

两处不对称值得留意。

**审计员看不到概览。** 审计角色的权限是安全合规、变更与审计、观测与成本三块的前缀展开，不含 `overview:`。审计员能看到观测数据与审计日志，看不到运营总览与告警列表。

**通知收件人与列表可见者不是同一批人。** 告警通知的收件人是「拥有 `overview:alert:ack` 的全部活跃成员」，选出来的人比能读列表的人少。普通成员能读列表，但收不到告警通知——他们既不会被通知，也没有确认权限。收件人集合里还混着其他组织的成员（取权限点时没有按组织过滤），详见第 10 章。

## 9. 控制台总览与告警页

### 9.1 运营总览页

页面一次并发拉四个接口：`/overview/dashboard`、`/overview/trend?metric=calls`、`/overview/trend?metric=tokens`、`/overview/alerts?page=1&page_size=200`。

九张指标卡的口径如下。

| 卡片 | 数据来源 | 口径 |
| --- | --- | --- |
| 今日调用量 | `dashboard.total_requests` | UTC 当日 0 点起累计 |
| 调用成功率 | `dashboard.success_rate` | `status_code < 400` 的占比，保留 4 位 |
| 平均延迟 | `dashboard.avg_latency_ms` | P95 与之同源，取升序前 5000 条 |
| 今日 Token 消耗 | `dashboard.total_tokens` | 输入与输出合计 |
| 今日成本 | `dashboard.total_cost` | `cost_records.amount` 求和，币种硬编码 `CNY` |
| 活跃成员 | `dashboard.active_members` | `members` 中 `status = "active"` 且未软删 |
| 已发布虚拟模型 | `dashboard.active_virtual_models` | `virtual_models` 中 `status = "published"` |
| 活跃告警 | `dashboard.active_alerts` | `alerts` 中 `status` 属于 `open` 与 `acked` |
| 配额使用率 | `dashboard.quota_usage_ratio` | 全部额度的加权比值 |

「活跃告警」只数 `open` 与 `acked`，静默掉的告警不计入。所以一条被静默的告警在总览上消失、在告警页里还在。

三张图里有两张是前端自己算的。

| 图 | 口径 | 谁算 |
| --- | --- | --- |
| 调用量与 Token 消耗趋势 | 后端 `daily_series` 按 `func.date(created_at)` 分组，缺失日期不补零 | 后端出数，前端把两条曲线的日期取并集对齐 |
| 配额使用率仪表盘 | 总览返回的 `quota_usage_ratio` | 后端算，前端画 |
| 告警级别分布 | 只基于当次拉取的 200 条在前端聚合 | 前端算，页面上标着「级别与状态筛选仅作用于当前页」 |
| 单次调用平均 Token | 按天 `round(tokens / calls)` | 前端算 |

「单次调用平均 Token」是这页唯一带业务判断的图：它把 Token 趋势除以调用趋势，遇到调用量为 0 的天就置空跳过。

### 9.2 告警页

列表请求固定带 `sort: 'triggered_at:desc'`，页码与每页条数可调，`keyword` 搜标题与类型。

| 界面元素 | 实际行为 |
| --- | --- |
| 级别筛选 | 前端过滤当前页，后端列表接口没有级别参数 |
| 状态筛选 | 前端过滤当前页，同上 |
| 确认按钮 | 权限 `overview:alert:ack`，状态为 `acked` 或 `resolved` 时隐藏 |
| 静默按钮 | 权限 `overview:alert:ack`，状态为 `resolved` 时隐藏 |
| 操作前确认 | 两个动作都有二次确认弹窗 |

筛选只作用当前页这件事在代码注释里写明了原因：后端列表接口暂无状态过滤参数。效果是，翻到第二页时筛选条件仍然在，但只在这一页的 20 条里筛，翻页会看到没筛过的数据。默认排序用 `triggered_at` 而不是 `created_at`，两者在告警上基本相同，因为告警是先生成再落库。

表格里还有两列是空的：对象类型与对象标识恒为空，原因见第 2 章。

### 9.3 前端类型映射与后端取值错位

前端有一张告警类型的中文映射表，覆盖的键与后端实际产出的键对不上。

| 后端产出的 `alert_type` | 前端显示 | 有没有中文 |
| --- | --- | --- |
| `error_rate` | 错误率 | 有 |
| `cost` | 成本 | 有 |
| `quota` | 额度 | 有 |
| `latency_p95` | `latency_p95` | 无，原样显示 |
| `ttft` | `ttft` | 无，原样显示 |
| `usage` | `usage` | 无，原样显示 |

映射表里有三个键后端永远不产生。

| 前端映射的键 | 前端显示 | 后端是否产生 |
| --- | --- | --- |
| `latency` | 响应延迟 | 不产生 |
| `p95_latency` | P95 延迟 | 不产生 |
| `token_usage` | Token 用量 | 不产生 |

两边各错三个。后端能产出的三种类型在控制台上显示英文，后端不产出的三种类型在映射表里占着位置。控制台上的「监控指标」提示语举的例子（`latency`、`qps`）恰好也都是后端不认识的，填进去的规则永远不命中。

## 10. 不做的事与已知限制

### 10.1 刻意不管的部分

| 不做什么 | 交给谁 | 代价 |
| --- | --- | --- |
| 告警的自动恢复与自动关闭 | 值班人手工确认与静默 | `resolved` 状态没有写入路径，告警实例只会累积 |
| 告警的定向投递 | 通知模块按组织级渠道自行决定 | 规则上的 `channel_ids` 与 `notify_target` 存着不生效，想只发给某个人得在通知侧另配规则 |
| 收件人的组织隔离 | 通知服务按权限点选取 | 收件人集合跨租户，别家组织的成员可能收到本组织的告警 |
| 求值的内置调度 | 外部调度器调 `/internal/alert-evaluation` | 部署清单漏掉调度器，告警链整条静止 |
| 同根因告警的聚合与抑制 | 无 | 一个故障触发五条规则就是五条独立告警，各自独立去重 |
| 窗口对齐与指标分桶存储 | 请求明细的实时聚合 | 同一个统计区间不可复算，同一分钟两次求值给的是两个区间 |
| 规则与实例的同域管理 | 平台设置域管规则，概览域管实例 | 改阈值要跳到另一个域、换一套权限点 |
| 告警处置的备注留痕 | 审计日志 | 确认时写的 `comment` 被丢弃，处置过程没有专门的地方可写 |

### 10.2 已知限制

| 限制 | 表现 | 影响 |
| --- | --- | --- |
| `cost` 指标按天过滤 | 60 秒窗口统计当天整天的成本 | 凌晨一次求值就能触发当日成本告警，日内反复触发 |
| `quota` 指标忽略窗口 | 每次求值都取当前水位 | 额度越线后每个时间桶重复命中 |
| `latency_p95` 取最小 5000 条 | 分位数系统性偏低 | 高延迟尖峰排在样本之外，毛刺类告警难以触发 |
| 去重是查询而非唯一约束 | 并发求值可能写入两条同指纹告警 | 同一问题收到两条通知 |
| 指纹不含租户键 | 靠规则 UUID 隔离租户 | 规则被复制到多个组织时会变成两条不同指纹，各算各的 |
| `resolved_at` 无写入路径 | 列在表里，运行时恒空 | 「什么时候好的」只能回去查调用明细 |
| 静默不参与去重 | 静默中的告警同桶可再产生一条 | 静默只改列表显示，不减少通知量 |
| 静默无到期恢复 | `silenced_until` 只是一个时间戳 | 告警永久停在「已静默」 |
| 确认备注被丢弃 | `comment` 字段无写入路径 | 处置结论无处可写 |
| 收件人不按组织过滤 | 权限点命中的是全平台集合 | 跨租户收到告警内容 |
| 规则的四个字段未被求值 | `scope`、`channel_ids`、`notify_target`、`silence_window_minutes` 存而不读 | 控制台上的配置项与实际行为不符 |
| 级别与状态筛选只作用当前页 | 筛选在浏览器里做 | 翻页后筛选结果不反映全部告警 |
| 前端类型映射错位 | 三种后端取值显示英文，三种前端键后端不产生 | 告警类型列有三种看不明白 |
| 无内置调度器 | 控制面不产生告警 | 部署漏调度器时规则形同虚设 |

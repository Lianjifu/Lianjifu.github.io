---
title: 长任务、调度与目标
desc: DeepSeek Harness 源码手记第 13 篇：七种重复规则各自能表达什么、漏掉的触发怎么追赶、后台作业的结果如何回到会话、跨进程重启的长目标如何记轮次——这一篇拆开这三套机制，给出每处代价与验证方法。
date: 2026-12-22
section: 源码手记
slug: long-running
---

> **接哪条线**：第 12 篇讲的是一次执行内部的编排。这一篇讲跨时间的编排——触发、等待、继续。人嘴里说的「长任务」混着三件不同的事：一件挂在日历上，一件挂在进程里，还有一件挂在同一个会话里。源码把它们分成了三个互不相干的包组。第 05 篇给这三样各留了一行，这一篇按包拆开：定时任务分成时间求值、投递运行时、持久存储与管理工具；后台作业分成抽象缝、本地实现、输出环与模型工具；目标分成目标域、轮次驱动、模型工具与人命令。三者共用第 04 篇那副骨架——目标的一轮就是一个 turn，定时任务的一次投递是一次 `followup` 消息（`packages/schedule/schedule/src/runtime.ts:389`）——一个在 turn 里面，一个在 turn 外面。
>
> **读完能回答**：定时任务、后台作业、跨轮次目标这三种时间尺度各管什么，为什么持久位置不同就不能揉进一张表；七种重复规则差在哪个锚点上，漏掉的触发是怎么被追赶的；后台作业的输出环怎么让结果回到会话，长目标在跨进程重启之后靠什么记住自己已经跑了几轮。
>
> **下一篇**：第 14 篇讲上下文预算与压缩，第三辑的第一篇。目标每一轮都要把整个会话历史重读一遍，作业的输出环占着模型的注意力，定时任务的投递又往收件箱里塞新消息——这几样加在一起，才是 256 轮这个数字真正的含义。第二辑到这一篇结束，接下来一辑讲的是请求之外留下来的东西。

## 一、这一层解决什么问题：三种时间尺度，不是一种「任务」

人嘴里的「长任务」至少有三件事：「每天早上跑一次」「让这个命令在后台跑」「把这个目标做完」。它们在源码里分属三个包组，彼此不共享代码：`packages/schedule` 管定时，`packages/jobs` 管后台作业，`packages/goal` 管目标。

这三套机制各自要回答「结果回到哪儿」，但给的答案不一样。定时任务的结果回到一个**会话的收件箱**，形式是一条用户消息。后台作业的结果回到**拥有作业的那个会话的模型上下文**，形式是模型主动读，或一条完成通知。目标的结果回到**同一个会话的下一轮**，形式是一条带轮次编号的用户消息。

把这些揉进一张 `tasks` 表、用一个 `status` 字段统一管理，是常见做法。这套源码没这么做，原因是三者的持久位置根本不同：

| 机制 | 触发源 | 结果回到哪儿 |
| --- | --- | --- |
| 定时任务 | 宿主时钟到点 | 目标会话的收件箱，一条用户消息 |
| 后台作业 | 生产方自己启动 | 拥有者的模型上下文，模型读或收到通知 |
| 跨轮次目标 | 目标驱动在会话空闲时排下一轮 | 同一个会话的下一轮 |

定时任务存在宿主的存储域里，进程重启后还在（`packages/schedule/schedule/src/storage.ts:136`）。后台作业只活在进程内存的 `Map` 里（`packages/jobs/jobs-local/src/index.ts:172`），进程一退就没了。目标存在会话日志里，是事件溯源出来的（`packages/goal/goal/src/types.ts:107`），会话不删它就在。

代价是：同一件「等它跑完」的事，在这里有三条不同的等待路径。模型不能用一种方式同时等这三样东西。

## 二、词汇：三个包组各管什么

### 2.1 Schedule：宿主级的，任务不属于会话

`ctx.schedule` 是宿主级服务（`packages/schedule/schedule/src/index.ts:230`）。它有一条贯穿全局的规矩：**读和管理写入都不激活任何 Session，只有投递会**（`packages/schedule/schedule/src/index.ts:454`）。列任务、查历史、看某个任务此刻的状态，都不会把目标会话叫醒。

目标有三种形态（`packages/schedule/schedule/src/types.ts:353`）。`session` 投递到一个已有会话；`new_once` 第一次投递时创建会话，之后复用；`new` 每次投递都新建会话。默认是 `new_once`（`packages/schedule/schedule/src/index.ts:432`）。

这条边界带来一个具体后果：定时任务是宿主级的资源，不是某个会话的私有物。所以归档一个会话时，指向它的活动任务会挡住归档；反过来归档成功，那些任务会被删掉（`packages/schedule/schedule/src/index.ts:359`）。定时任务的生命周期挂在会话的生死上，但所有权不在会话手里。

### 2.2 Jobs：进程内的，作业属于拥有它的会话

`ctx.jobs` 是一条抽象缝，只规定语义不给实现（`packages/jobs/jobs/src/index.ts:89`），进程内的实现是 `LocalJobRegistry`（`packages/jobs/jobs-local/src/index.ts:140`）。

访问靠会话 id 划界：有主的作业只有拥有者会话能读能杀，别的会话碰它就抛 `JOB_FOREIGN_SESSION`（`packages/jobs/jobs-local/src/index.ts:425`）。id 本身是可预测的，所以这里靠的是授权，不是保密（`packages/jobs/jobs/src/index.ts:61`）。

拥有者的 Agent 被销毁时，它名下的作业会被取消并等到结算（`packages/jobs/jobs-local/src/index.ts:672`）。结算的 `cause` 记成 `teardown`——因为读者已经没了，报一个「完成」没有意义（`packages/jobs/jobs-local/src/index.ts:717`）。

### 2.3 Goal：同会话的，目标只有一个

`ctx.goals` 完全由会话日志支撑，不另设存储（`packages/goal/goal/src/index.ts:237`）。目标有四个阶段：`active`、`paused`、`blocked`、`complete`（`packages/goal/goal/src/types.ts:45`）。`blocked` 是唯一表示「因问题停下」的持久状态，必须带一个机器可路由的原因码（`packages/goal/goal/src/index.ts:220`）。

一个会话同时只有一个当前目标。`create` 只允许替换一个已经 `complete` 的目标，其它阶段一律拒绝（`packages/goal/goal/src/index.ts:310`）。

:::key
持久位置决定寿命：**定时任务活过进程重启，后台作业活到进程退出，目标活过会话的持久化但活不过会话本身**。要判断一个东西重启后会怎样，先看它写在哪儿。
:::


Schedule、Jobs、Goals 分属三层，寿命各不相同；[术语表](/categories/deepseek-harness/glossary/)给的是通用定义，这里只说它们在这个宿主里的边界。

## 三、它怎么工作：锚点、追赶、输出环与轮次

### 3.1 重复规则：七种输入表达的是七种锚点

七种规则不是七个同义词。它们的差别在**锚点**——规则把时点钉在什么地方，这个锚点决定了漏掉触发之后会补几次。

- `after`：一次性延迟，目标等于接受时刻加上延迟（`packages/schedule/schedule/src/domain.ts:840`）。
- `at`：一次性绝对时刻，必须严格在未来（`packages/schedule/schedule/src/domain.ts:311`）。
- `every`：固定间隔，锚点是**接受的那一刻**，不是整点（`packages/schedule/schedule/src/domain.ts:959`）。最小 60 秒，小于这个数报 `frequency_too_high`（`packages/schedule/schedule/src/domain.ts:43`）。
- `daily`：本地墙钟时间加显式时区（`packages/schedule/schedule/src/domain.ts:979`）。
- `weekly`：`daily` 加一组 ISO 星期号，周一是 1、周日是 7（`packages/schedule/schedule/src/domain.ts:1032`）。
- `cron`：五字段表达式加显式时区（`packages/schedule/schedule/src/domain.ts:1066`）。
- `rrule`：`DTSTART` 一行加 `RRULE` 一行（`packages/schedule/schedule/src/domain.ts:1223`）。

下面这个交互台把这六种（`after` 因为只有一次性延迟，不参与比较）的锚点画在一根时间轴上。**点一条规则，左边换成它创建时的实现**。

<div class="dsh-lab" id="dsh-lab-recurrence">
<div class="dsh-lab-head"><b>六种重复规则的锚点</b><span>点一条，左边换成它的实现</span></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="at">
<div class="dsh-code-head"><span>at · 一次性绝对时刻</span><em>domain.ts:875</em></div>
<pre><code>// packages/schedule/schedule/src/domain.ts:875
export function createAtScheduleRecord(
  id, prompt, at, now, title,
): AtScheduleRecord {
  const normalizedPrompt = prompt.trim()
  if (normalizedPrompt.length === 0) {
    throw new ScheduleInputError('invalid_prompt',
      'prompt must be non-empty after trimming.')
  }
  return Object.freeze({
    id, kind: 'at', title: scheduleTitle(title),
    prompt: normalizedPrompt,
    scheduledAt: futureInstant(parseAtInput(at), now),
  })
}</code></pre>
<p class="dsh-code-note">锚点是那一个绝对时刻。只投一次，不投第二次。</p>
</div>
<div class="dsh-code-panel" data-code="every">
<div class="dsh-code-head"><span>every · 固定间隔</span><em>domain.ts:938</em></div>
<pre><code>// packages/schedule/schedule/src/domain.ts:938
export function createEveryScheduleRecord(
  id, prompt, everySeconds, now, title,
): EveryScheduleRecord {
  ...
  if (everySeconds &lt; MIN_EVERY_INTERVAL_SECONDS) {
    throw new ScheduleInputError(
      'frequency_too_high',
      `every_seconds must be at least ${MIN_EVERY_INTERVAL_SECONDS}.`,
    )
  }
  const target = now + interval
  return Object.freeze({
    id, kind: 'every', title: scheduleTitle(title),
    prompt: normalizedPrompt, everySeconds,
    scheduledAt: futureInstant(target, now),
  })
}</code></pre>
<p class="dsh-code-note">锚点是接受的那一刻。改标题不动锚点，改间隔就换锚点。</p>
</div>
<div class="dsh-code-panel" data-code="daily">
<div class="dsh-code-head"><span>daily · 每日墙钟</span><em>domain.ts:979</em></div>
<pre><code>// packages/schedule/schedule/src/domain.ts:979
export function createDailyScheduleRecord(
  id, prompt, daily, now, title,
): DailyScheduleRecord {
  const { time, timeZone } = parseDailyInput(daily)
  const scheduledAt = nextDailyTarget(
    dailyTime(time), timeZone, now,
  )
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('time_out_of_range',
      'No future daily occurrence is representable ...')
  }
  return Object.freeze({
    id, kind: 'daily', title: scheduleTitle(title),
    prompt: normalizedPrompt, time, timeZone, scheduledAt,
  })
}</code></pre>
<p class="dsh-code-note">锚点是每天那一个墙钟时刻，夏令时缺口那天直接跳过。</p>
</div>
<div class="dsh-code-panel" data-code="weekly">
<div class="dsh-code-head"><span>weekly · 每周墙钟</span><em>domain.ts:1032</em></div>
<pre><code>// packages/schedule/schedule/src/domain.ts:1032
export function createWeeklyScheduleRecord(
  id, prompt, weekly, now, title,
): WeeklyScheduleRecord {
  const { time, timeZone, weekdays } = parseWeeklyInput(weekly)
  const scheduledAt = nextWeeklyTarget(
    weeklyTime(time), timeZone, weekdays, now,
  )
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('time_out_of_range',
      'No future weekly occurrence is representable ...')
  }
  return Object.freeze({
    id, kind: 'weekly', title: scheduleTitle(title),
    prompt: normalizedPrompt, time, timeZone, weekdays,
    scheduledAt,
  })
}</code></pre>
<p class="dsh-code-note">锚点是一组星期上的同一个时刻，星期号必须唯一且升序。</p>
</div>
<div class="dsh-code-panel" data-code="cron">
<div class="dsh-code-head"><span>cron · 五字段表达式</span><em>domain.ts:1066</em></div>
<pre><code>// packages/schedule/schedule/src/domain.ts:1066
export function createCronScheduleRecord(
  id, prompt, cron, now, title,
): CronScheduleRecord {
  const { expression, timeZone } = parseCronInput(cron)
  const scheduledAt = readRecurrence(
    Cron.parse(expression, timeZone),
  ).next(now)
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('time_out_of_range',
      'No future cron occurrence is representable ...')
  }
  return Object.freeze({
    id, kind: 'cron', title: scheduleTitle(title),
    prompt: normalizedPrompt, expression, timeZone,
    scheduledAt,
  })
}</code></pre>
<p class="dsh-code-note">锚点是表达式加时区。记录把两件事分开存，不折成一段文本。</p>
</div>
<div class="dsh-code-panel" data-code="rrule">
<div class="dsh-code-head"><span>rrule · RFC 5545 子集</span><em>domain.ts:1223</em></div>
<pre><code>// packages/schedule/schedule/src/domain.ts:1223
export function createRRuleScheduleRecord(
  id, title, prompt, rrule, now,
): RRuleScheduleRecord {
  const normalizedTitle = scheduleTitle(title)
  const normalizedPrompt = prompt.trim()
  if (normalizedPrompt.length === 0) {
    throw new ScheduleInputError('invalid_prompt',
      'prompt must be non-empty after trimming.')
  }
  const prepared = readRecurrence(
    RRule.parse(rrule, { rejectIneffectiveSetPositions: true }),
  )
  return firstRecord(id, normalizedTitle, normalizedPrompt,
    prepared, now)
}</code></pre>
<p class="dsh-code-note">锚点是 DTSTART 那一行，RRULE 只描述往后怎么走。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<div class="dsh-arch-3d">
<div class="dsh-arch-stack">
<button class="dsh-arch-layer" type="button" data-pick="at" style="--z:0px"><span class="dsh-arch-name">at</span><span class="dsh-arch-sub">一个绝对时刻 · 投一次</span><span class="dsh-arch-meta">domain.ts:875</span></button>
<button class="dsh-arch-layer" type="button" data-pick="every" style="--z:-16px"><span class="dsh-arch-name">every</span><span class="dsh-arch-sub">锚在创建那一刻 · 不对齐整点</span><span class="dsh-arch-meta">domain.ts:938</span></button>
<button class="dsh-arch-layer" type="button" data-pick="daily" style="--z:-32px"><span class="dsh-arch-name">daily</span><span class="dsh-arch-sub">每天一个墙钟时刻</span><span class="dsh-arch-meta">domain.ts:979</span></button>
<button class="dsh-arch-layer" type="button" data-pick="weekly" style="--z:-48px"><span class="dsh-arch-name">weekly</span><span class="dsh-arch-sub">一组星期上的同一时刻</span><span class="dsh-arch-meta">domain.ts:1032</span></button>
<button class="dsh-arch-layer" type="button" data-pick="cron" style="--z:-64px"><span class="dsh-arch-name">cron</span><span class="dsh-arch-sub">表达式加时区 · 表达力最强</span><span class="dsh-arch-meta">domain.ts:1066</span></button>
<button class="dsh-arch-layer" type="button" data-pick="rrule" style="--z:-80px"><span class="dsh-arch-name">rrule</span><span class="dsh-arch-sub">起始点加重复规则</span><span class="dsh-arch-meta">domain.ts:1223</span></button>
</div>
</div>
</div>
</div>
<p class="dsh-lab-note">七种规则里，模型能用的只有 rrule 一种。管理 API 才能写其余六种。</p>
</div>

#### 墙钟规则与固定间隔的分野

墙钟类的规则绑定在**日历**上。`daily` 与 `weekly` 的时点是本地时间加显式时区，本地日历上不存在的墙钟时刻（夏令时往前跳的那一小时）会被跳过（`packages/schedule/schedule/src/domain.ts:690`）。重叠的两个时刻取较早的那个。

`every` 绑定在**时长**上。它的锚点是提交那一刻，往后每 `everySeconds` 一次。改标题、改进指令都不动锚点；改间隔会在编辑被接受时另立锚点（`packages/schedule/schedule/src/update.ts:78`）。所以「每 10 分钟」在早上 9:07 建的任务，永远是 9:07、9:17、9:27，不是整点。

`cron` 与 `rrule` 各有各的权威来源。cron 的记录把 `expression` 与 `timeZone` 分开存在自己身上（`packages/schedule/schedule/src/types.ts:101`），不折成一段 RRULE 文本；`rrule` 的记录把整段 `DTSTART` 加 `RRULE` 存下来（`packages/schedule/schedule/src/types.ts:317`）。重启、描述性编辑、重新指定目标都只动记录里的字段，不碰表达方式。

#### 面向模型只暴露一种

模型侧的 `schedule_create` 只接受 `rrule` 一个参数（`packages/schedule/tool-schedule/src/index.ts:390`）。其余六种规则只有共享管理 API 能写（`packages/schedule/schedule/src/types.ts:335`）。

这是一处刻意的收窄。七种规则意味着七套校验、七个错误码；模型写错一个 cron 表达式，报出来的错还得翻译成人话。收窄到 rrule 之后，模型面对的是一个有明确子集的格式，工具描述里把子集的边界都写清楚了（`packages/schedule/tool-schedule/src/index.ts:218`）。

代价：模型不能直接说「每 90 秒一次」也不能说「每周一三五」。它得自己把需求折成 RRULE 文本，而 `MINUTELY` 与 `HOURLY` 不接受任何 `BY` 部分（`packages/schedule/tool-schedule/src/index.ts:227`），能表达的形状比管理 API 窄。

![七种重复规则把时点钉在不同的地方](figs/dsh-long-recurrence.svg)

### 3.2 追赶：只追最后一次

#### 追赶的算法与边界

每次到期决策只返回两个时点：最新的一次到期时点，和它之后的第一个未来时点（`packages/schedule/schedule/src/domain.ts:88`）。积压的中间那几次**不会被补投**。

`every` 的追赶是纯算术。步数是 `floor((acceptedAt - target) / interval)`，落在 `target + steps * interval` 上（`packages/schedule/schedule/src/domain.ts:641`）。停机三小时、间隔十分钟，唤醒之后只投一次，投在那最后一个到期点上。

墙钟类的追赶不枚举积压。`latestDueOccurrence` 从决策那一天往前一天一天地找，找到第一个不超过决策时刻的候选就停（`packages/schedule/schedule/src/domain.ts:699`）。它还用已提交的目标当下界：`Math.max(candidate, savedTarget)`（`packages/schedule/schedule/src/domain.ts:713`）。这一句保证时钟回拨不会把规则推到已提交目标之前。

规则耗尽时，任务落成 `ended` 状态留在目录里，不再排下一次（`packages/schedule/schedule/src/runtime.ts:446`）。

![停机窗口里只追最后一次](figs/dsh-long-catchup.svg)

#### 投递地板

补上的那次触发不能立刻投。同一个任务两次投递之间有最小间隔，默认 60 秒（`packages/schedule/schedule/src/runtime.ts:33`）。地板的锚点算得很细：如果已存的下一次时点减去上一次到期时点已经不小于间隔，说明这次投递不会推迟下一次，于是锚点取上一次**到期**时点；否则取上次**确认**时刻（`packages/schedule/schedule/src/runtime.ts:328`）。

这样做的目的是让确认延迟不累积。一次投递晚了 30 秒，不会让后面每一次都跟着晚 30 秒。

`new` 目标的间隔可以调高，最长一周（`packages/schedule/schedule/src/index.ts:236`），因为它每次都新建会话，开销比复用大。

#### 失败路径

投递失败时，会话收件箱没有确认，这次投递不算完成。任务保留它的定时义务，日志记一条 `schedule: reminders [...] were not acknowledged`（`packages/schedule/schedule/src/runtime.ts:315`），定时器继续等下一轮（`packages/schedule/schedule/src/runtime.ts:250`）。

有一处刻意的重复风险：会话收件箱先落盘，任务回执后落盘。两者之间崩溃，重启后这条提醒会再投一遍（`packages/schedule/schedule/src/runtime.ts:385`）。这条代价被写进了面向模型的工具描述里：「Delivery can repeat after a crash」（`packages/schedule/tool-schedule/src/index.ts:206`）。之所以不修，是因为修它需要跨两份存储做事务，代价远大于多收一条提醒。

重启之后，运行时还会试着把上次那投递捞回来：如果上次的消息还挂在目标会话的收件箱里，它按 messageId 找，找到就把同一条消息重新排到队尾，id 不变（`packages/schedule/schedule/src/runtime.ts:342`）。

### 3.3 后台作业的输出环：结果怎么回到会话

#### 一个有界的字节环

每个作业有一个自己的环，chunk 带绝对字节偏移（`packages/jobs/jobs-local/src/ring.ts:55`）。偏移一旦分配就不再变，淘汰只丢头部，`earliest` 单调往前（`packages/jobs/jobs-local/src/ring.ts:92`）。

环上跑两套读法。模型的 `read` 从注册表保管的游标开始读，读完把游标推到当前末尾（`packages/jobs/jobs-local/src/index.ts:486`）；观察者的 `readAt` 从任意绝对偏移读，不动模型游标（`packages/jobs/jobs/src/index.ts:152`）。两套读法读的是同一批字节，互不干扰。

保留量有上限。运行期默认 262144 字节，结算之后降到 16384（`packages/jobs/jobs-local/src/index.ts:38`）。单个 chunk 超限时保留 UTF-8 安全的尾巴，并打上 `gapBefore` 标记（`packages/jobs/jobs-local/src/ring.ts:84`）。

![输出环：模型游标与观察者偏移读同一批字节](figs/dsh-long-ring.svg)

#### 泵

拉取源不由生产方自己往环里塞。注册表按自己的节奏泵它们，默认 150 毫秒一次（`packages/jobs/jobs-local/src/index.ts:44`），并在结算封环之前再排干一次（`packages/jobs/jobs-local/src/pump.ts:103`）。这样生产方不必把残余输出折进 `done` 里。

泵有一个顺序上的妥协：多个源按数组顺序排干，两个源在同一个轮询窗内写下的内容，落进环里的先后由**源的位置**决定，不由写入时刻决定（`packages/jobs/jobs-local/src/pump.ts:63`）。错位幅度被一个轮询周期框住。

#### 三条回来的路

作业跑完之后，结果有三条路回到会话。

**第一条是模型自己读。** `job_output` 从模型游标读增量；结算之后的第一次读会额外带上生产方交回来的 `result`（`packages/jobs/jobs-local/src/index.ts:489`）。这个 result 只交一次。

**第二条是完成通知。** 结算事件来了，如果没有任何调用方已经收走这条结算，`tool-jobs` 就投递一条通知（`packages/jobs/tool-jobs/src/index.ts:372`）。通知的落点取决于拥有者忙不忙：忙就 `inject`，进下一步，不打断当前回合（`packages/jobs/tool-jobs/src/index.ts:412`）；闲就 `followup`，开一个新回合把模型叫醒（`packages/jobs/tool-jobs/src/index.ts:400`）。

**第三条是已经收走就不再说一遍。** 模型自己调 `job_kill` 杀掉的那个作业，结算通知不再投，因为 kill 的结果已经告诉模型了；一个被 `wait` 释放的结算也算收走，事件里 `awaited` 为真（`packages/jobs/tool-jobs/src/index.ts:426`）。

#### 环的代价

模型读得比生产慢，字节就丢了。丢了不是报错，是 `lossy` 标志加一句「some output was dropped from memory; full output: …」（`packages/jobs/tool-jobs/src/render.ts:82`）。完整流如果生产方留了 spill 文件，路径会一起给出来。

通知里内联的输出另有上限，默认 2048 字节（`packages/jobs/tool-jobs/src/index.ts:74`）。超限的输出不内联，留给 `job_output` 自己去取。

`wakeup` 这一档是一把双刃。它能把完成结果送到模型面前——否则一个空闲的会话永远不知道作业结束了；它也能自己把自己唤醒成一个环：一个回合里启动的作业，完成通知又把会话叫醒。`maxConsecutiveWakes` 就是为这条链设的上限（`packages/jobs/tool-jobs/src/index.ts:52`）。

### 3.4 长目标：跨进程重启怎么记轮次

#### 轮次不是存出来的，是推出来的

目标本身不存「现在第几轮」。轮次数是从会话日志推导出来的：只有源是 goal 的 `user/message` 才推进 `roundsStarted`（`packages/goal/goal/src/fold.ts:323`）。

这个推导的校验很严。当前目标必须存在、阶段是 `active`、`goalId` 对得上、`revision` 对得上、轮次号恰好是 `roundsStarted + 1`、而且不超过轮次上限。有一条不满足，回放直接失败（`packages/goal/goal/src/fold.ts:326`）。

好处是重启不需要恢复任何运行期状态。重放日志得到的轮次数，和重启前一样。

#### 谁排下一轮

`goal-round-driver` 在 agent 空闲时排下一轮（`packages/goal/goal-round-driver/src/index.ts:146`）。排之前要过三道闸：目标仍然 armed（`packages/goal/goal-round-driver/src/index.ts:106`）、子智能体的活已经干完（`packages/goal/goal-round-driver/src/index.ts:179`）、轮次预算还没用完（`packages/goal/goal-round-driver/src/index.ts:182`）。

排进去的消息带一个明确的归属：`source` 里有 `goalId`、`revision` 和 `round`（`packages/goal/goal-round-driver/src/index.ts:194`）。pre-step 会再校验一次这个保留是不是还成立——revision 变了、目标被人暂停了、轮次对不上，都要把这一步拒掉，把消息撤回，重新排（`packages/goal/goal-round-driver/src/index.ts:406`）。校验通过则这一步标记为 `startsRequestSeries`，接上第 04 篇讲的那个回合链（`packages/goal/goal-round-driver/src/index.ts:451`）。

#### 256 这个数字意味着什么

轮次上限默认 256（`packages/goal/goal/src/index.ts:241`）。它是**轮次**上限，不是时间上限，也不是 token 上限。

每一轮是一个完整的模型回合，要读一遍整个会话历史，还要带上工作区与工具结果的当前状态。轮次数量的真实约束不是轮数，是上下文预算——第 14 篇会算这笔账。

预算用完不会静默停下。驱动会把这个目标置为 `blocked`，原因码 `round-limit`（`packages/goal/goal-round-driver/src/index.ts:183`）。想接着跑，得先改上限：`resume` 在预算耗尽时直接抛 `GOAL_INVALID_TRANSITION`，提示先调大 `maxGoalRounds`（`packages/goal/goal/src/index.ts:378`）。

模型自己报告 `blocked` 有另一道闸：同一个阻塞条件至少连续出现 3 轮才允许（`packages/goal/tool-goal/src/index.ts:41`），不到轮数直接拒绝（`packages/goal/tool-goal/src/index.ts:301`）。这条规则挡的是模型一轮就撂挑子。

#### 失败路径

排队失败就把目标 block 掉，码 `queue-failed`（`packages/goal/goal-round-driver/src/index.ts:215`）。pre-step 被下游拒绝，码 `prompt-rejected`（`packages/goal/goal-round-driver/src/index.ts:431`）。回合因为达到 token 上限而结束时，驱动只是 disarm，不改持久阶段（`packages/goal/goal-round-driver/src/index.ts:349`）。

还有一条容易漏的：durable 的阶段和进程内的 armed 标志是**分开**的。驱动一装载，就把所有已有目标的 armed 去掉（`packages/goal/goal-round-driver/src/index.ts:456`）。所以进程重启之后，目标还是 `active`，但它不会自己跑起来，得有人显式 `resume` 重新 arm。

![轮次从日志推导，预算耗尽就阻塞](figs/dsh-long-rounds.svg)


## 四、哪些地方故意不降级：预算耗尽就阻塞

长任务这一层最容易出的错，是让一个跑不下去的东西看起来还在跑。下面几处都是「停下来并说清楚为什么」，而不是继续跑出一个看起来正常的结果。

**轮次预算耗尽就阻塞。** 驱动把目标置为 `blocked`，原因码 `round-limit`（`packages/goal/goal-round-driver/src/index.ts:183`），而不是让目标停在 `active` 里干等。要接着跑，`resume` 会先拦一道：预算用光时它抛 `GOAL_INVALID_TRANSITION`（`packages/goal/goal/src/index.ts:378`），让人先把上限调大。

**模型不能一轮就撂挑子。** 连续三轮报同一个阻塞条件，工具才放行（`packages/goal/tool-goal/src/index.ts:41`）；轮数不够，直接拒绝。

**排队失败就阻塞。** 排不进下一轮，目标直接落到 `blocked`，原因码 `queue-failed`（`packages/goal/goal-round-driver/src/index.ts:215`）；pre-step 那一步被下游挡下来时，换一个原因码 `prompt-rejected`（`packages/goal/goal-round-driver/src/index.ts:431`）。两种情况都不让目标停在「看起来还在跑」的状态上。

**投递失败保留定时义务。** 会话收件箱没有确认，这次投递不算完成，任务保留它的定时义务，日志记一条 `schedule: reminders [...] were not acknowledged`（`packages/schedule/schedule/src/runtime.ts:315`）。

**规则耗尽就落 `ended`。** 任务留在目录里，不再排下一次（`packages/schedule/schedule/src/runtime.ts:446`），而不是安静地停在某个永远不会再到的时刻上。

**墙上不存在的时刻被跳过。** 夏令时往前跳的那一小时，本地日历上根本没有这个时刻，那天没有投递，下一次落在下一个存在的本地时刻（`packages/schedule/schedule/src/domain.ts:690`）。

**丢掉的字节要明说。** 模型读得比生产慢，环上超量的字节被淘汰，读取结果带一个 `lossy` 标志和一句说明（`packages/jobs/tool-jobs/src/render.ts:82`），不会假装自己读到了完整输出。

有一处是明面上的重复风险，不是缺陷：**收件箱先落盘，任务回执后落盘**，两者之间崩溃，重启后这条提醒会再投一遍（`packages/schedule/schedule/src/runtime.ts:385`）。给模型看的工具描述里把这件事明写了出来：崩溃之后提醒可能重投（`packages/schedule/tool-schedule/src/index.ts:206`）。修它要跨两份存储做事务，代价远大于多收一条提醒，所以这里选择把重复写出来，而不是假装它不存在。

## 五、代价：长任务的账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 七种规则七套校验 | 模型工具只吃 rrule，管理 API 才吃全部 | 模型想写「每 90 秒」时 |
| 追赶只追最后一次 | 停机三小时只收到一条提醒 | 宿主重启跨过多个时点 |
| 投递地板 60 秒 | 手动触发后紧接的定时投递被推迟 | 同一任务两种触发撞在一起 |
| 收件箱先写、回执后写 | 同一条提醒可能收到两遍 | 崩溃落在两次写之间 |
| 环有上限 | 输出被丢，末尾带一句 dropped 提示 | 模型读得比生产慢 |
| wakeup 会自激 | 完成通知把会话一次次叫醒 | 一个回合里启动的作业 |
| 轮次是消息数预算 | 256 轮真正撞的是上下文 | 长任务跑久了 |
| durable 与 armed 分离 | 重启后目标还在，但不会自己跑 | 进程重启 |
| 计划模式是软指引 | 模型可以绕过评审 | 需要强制审批的时候 |

**七种规则换来的是表达力，收窄到 rrule 换来的是可控。** 模型面对的格式越宽，校验错误就越难翻译成人话。代价落在模型身上：它不能直接说「每 90 秒」，也不能说「每周一三五」。

**追赶策略省掉了重放，代价是中间那几次永远不补。** 一条每十分钟一次的提醒，停机三小时之后只投一条——投在最后那个到期点上。这对「查一下最新状态」这类任务是对的，对「累计计数」这类任务是错的，而源码不区分这两类任务。

**两处重复风险是明面上的。** 投递那处，两份存储之间崩溃就会重投一遍。完成通知那处，已经被收走的结算不重复投，`awaited` 这个标志就是为此存在的。两条都不追求「恰好一次」，追求的是「至少一次且不吓人」。

**轮次上限 256 是一笔上下文预算伪装成的次数预算。** 它防住了无限续跑，但给使用者的直觉是错的：读到「256 轮」的人会以为那是时间或工作量。真正的约束是每一轮都要重读整个会话历史，长任务越往后越贵。

**durable 与 armed 分离是这套设计里最容易被忽略的一条边界。** 目标的状态在日志里，续跑的权力在进程里。重启之后目标看起来还活着，实际上是一具等待人唤醒的躯壳。

**计划模式不设防。** 它是提示词，不是关卡。要让人点头才算数的机制，得建在工具执行路径上，而不是建在提示词上。

## 六、怎么验证：长任务的性质

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 规则保持自己的形态 | 用管理 API 建一个 cron 任务，再 `schedule_view` | `kind` 还是 `cron`，`expression` 与 `timeZone` 原样，没有变成 RRULE |
| 墙钟缺口被跳过 | 把 `daily` 的时区设成有夏令时跳变的地方，时间落在缺口那一小时 | 那天没有投递，下一次落在下一个存在的本地时刻 |
| 追赶只追最后一次 | 把时钟往前推三小时，再触发一次到期扫描 | 只有一条投递，`occurrence_at` 是最后一个到期时点 |
| 投递地板生效 | 手动触发一次，紧接着等下一个定时点 | 任务状态里有 `deliveryFloorEndsAt`，定时投递被推到它之后 |
| 崩溃导致重复投递 | 在「收件箱已写、回执未写」之间杀掉进程 | 重启后收件箱里有两条同源提醒 |
| 恢复不产生第二条 | 让上次投递还挂在收件箱里就重启 | 日志出现 `could not restore the last delivery's Session`，消息被重新排到队尾且 id 不变 |
| 游标互不干扰 | 一个观察者持续读，同时让模型调 `job_output` | 观察者读到完整流，模型读到的是增量 |
| 环会淘汰 | 让作业输出超过 262144 字节而模型不读 | 模型的读带 lossy 标记，末尾点名 spill 文件路径 |
| 完成通知不重复 | 让模型先用 `job_output` 的 wait 收走结算 | 之后没有第二条完成通知 |
| 轮次从日志推导 | 会话跑到一半重启宿主 | 重放后的 `roundsStarted` 与重启前一致 |
| 预算耗尽会阻塞 | 把目标上限设成 2，让它跑第三轮 | 目标变成 `blocked`，原因码 `round-limit` |
| 模型不能一轮就放弃 | 让模型在第一轮就报告 blocked | 工具报 `GOAL_TOOL_BLOCK_THRESHOLD`，目标仍是 active |

最后四条最值得单独记。

**追赶要做出对比才看得见。** 只看一次正常投递，看到「收到一条提醒」说明不了任何事；把时钟推过三个时点，看到只有一条、且落在最后一个到期点上，才证明「只追最后一次」这条规则真的在跑。

**游标互不干扰需要两个读者同时在。** 只让模型读，看到的只是一段正常输出；观察者同时读同一批字节，两边都不少，才证明注册表保管的两套偏移是分开的。

**轮次的持久性只在重启后才显形。** 在同一个进程里看，`roundsStarted` 只是个投影字段。杀掉进程再起来，日志重放出来的数字和之前一样，才证明轮次真的在日志里而不在内存里。

**验证要看状态，不要看日志。** 定时任务有 `status`、`deliveryFloorEndsAt`、`lastDelivery` 这些可读字段；目标有 `phase`、`roundsStarted`、`activation`（`packages/goal/goal/src/types.ts:90`）；作业有 `status`、`progress`（`packages/jobs/jobs/src/view.ts:80`）与 `output.total`、`output.earliest`（`packages/jobs/jobs/src/view.ts:100`）。日志是给人读的，状态是给测试读的。

## 七、还能接什么：计划模式与任务清单

### 7.1 计划模式、任务清单与三者的关系

计划模式回答的是「执行前要不要人点头」。它记录一个 `plan/mode` 会话事件，投影从日志折叠出来（`packages/plan/plan-mode/src/index.ts:140`），所以恢复与 fork 都能还原。

计划先审批再执行，是通过 `exit_plan_mode` 这个工具做到的：模型交出一份以 `#` 标题开头的完整 markdown 计划（`packages/plan/plan-mode/src/index.ts:343`），工具把评审交给用户（`packages/plan/plan-mode/src/index.ts:334`）。批准之后记一条**静默**的待生效退出，由下一个被接受的轮内 pre-step 才真正落进日志（`packages/plan/plan-mode/src/index.ts:402`）。用户选「继续规划」，工具就以 `PLAN_REVISION_REQUESTED` 失败，并把反馈带回去（`packages/plan/plan-mode/src/index.ts:396`）。

清单跨轮次存活，靠的是同一件事：**状态写在日志里，不写在内存里**。计划模式的状态是 `plan/mode` 事件；目标的轮次数是从 `goal/change` 与 goal 源消息推导出来的（`packages/goal/goal/src/fold.ts:315`）。两处都不需要额外的持久层。

三者的分工可以这样摆：计划模式管**一次执行前要不要人过目**；目标管**这次执行要持续多久、能续几轮**；定时任务管**这件事在不在未来的日程上**。三者可以叠在一起——一个每天早上的定时任务投递到会话，会话里有个目标在跑，模型在计划模式里先出方案。

代价有几处。计划模式是**软指引**，模型可以不走 `exit_plan_mode` 就动手——它只提供一段提示词（`packages/plan/plan-mode/src/index.ts:202`）。要强制，得靠沙箱和审批（第 08、09 篇）。待生效的选择存在进程内存里（`packages/plan/plan-mode/src/index.ts:192`），进程在下一个被接受的 pre-step 之前退出，这个选择就丢了。工具的披露是渐进的：计划模式第一次生效才把 `exit_plan_mode` 加进工具表，之后即使退出计划模式，工具也留在会话里（`packages/plan/plan-mode/src/index.ts:425`）。


## 自检清单

- [ ] 你的长任务属于哪一类——宿主定时、后台作业、还是跨轮次目标？三者的持久位置不同，你写清楚了吗？
- [ ] 你的重复规则锚在哪里？漏掉一次触发之后，你补的是全部还是最后一次？
- [ ] 你的规则输入有几种形状？如果有多种，模型那一侧看到的是哪一种？
- [ ] 投递完成与执行完成是一回事吗？如果不是，你写在哪个字段里？
- [ ] 同一个任务的两次投递之间有最小间隔吗？手动触发会推迟定时触发吗？
- [ ] 投递与回执落在同一份存储里吗？如果不是，崩溃时你会收到重复还是丢失？
- [ ] 后台作业的输出有上限吗？超限之后读者拿到的是错误标志还是一段提示？
- [ ] 完成通知会不会自己把自己唤醒成一条链？这条链有上限吗？
- [ ] 你的跨轮次目标把轮次存在哪儿？进程重启之后它还能不能接着跑？
- [ ] 轮次上限是次数预算还是别的什么？你按哪种来估算它够不够用？
- [ ] 需要人点头的环节，是建在提示词上还是建在工具执行路径上？
- [ ] 目标状态在日志里、续跑权力在进程里——这两半在重启之后还合得上吗？

## 小结

这一篇做了三件事：**把长任务拆成定时、后台作业、跨轮次目标三套机制**，说明它们的触发源、持久位置和结果回路根本不同；**把七种重复规则的锚点、追赶边界和投递地板逐条落到源码**，给出每一处的算术；**把后台作业的输出环和目标的轮次推导各写清楚一遍**，说明它们分别靠什么在重启之后活下来。

最值得学的地方是**只追最后一次**。它让停机恢复的复杂度从「重放一段历史」降到「算一个下界」，代价是放弃逐次补投——而这个取舍在源码里是显式的，不是省事省出来的。

最贵的地方是**持久位置与执行权分离**。目标的状态写在日志里，续跑的权力握在进程的手心，重启之后两者对不上。这条边界制造了「看起来还活着」的僵尸状态，任何人第一次用都会踩。

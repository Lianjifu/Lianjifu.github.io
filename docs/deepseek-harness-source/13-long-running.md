---
title: 长任务、调度与目标
desc: DeepSeek Harness 源码手记第 13 篇：定时任务、后台作业与跨轮次目标分属三种时间尺度；从一次定时投递追到后台作业的输出环与目标的轮次推导，给出锚点、追赶、重复投递与预算阻塞各自的代价和故障注入方法。
date: 2026-12-22
section: 源码手记
slug: long-running
---

定时、后台作业、跨轮次目标经常被笼统地叫成「长任务」，但在源码里它们是三件不同的事。定时任务挂在宿主的日历上，后台作业挂在进程里，长目标挂在同一个会话的日志里。三者的触发源、持久位置和结果回路都不一样，混成一张 `tasks` 表会让「重启之后还剩什么」这个问题失去答案。

`packages/schedule` 管定时，`packages/jobs` 管后台作业，`packages/goal` 管目标，三个包组不共享代码。它们借的是第 04 篇那副 turn/step 骨架：目标的一轮就是一个完整的 turn；定时任务的一次投递是一条 `followup` 消息（`packages/schedule/schedule/src/runtime.ts:389`）。一个发生在 turn 里，一个发生在 turn 外。

这一篇追一条从触发到回流的线：一次定时任务从锚点计算开始，经过追赶、投递地板、收件箱回执，变成唤醒会话的用户消息；如果这个 turn 启动了后台作业，就沿输出环看结果怎么回到模型；如果它武装了一个目标，就跟着轮次跨过一次进程重启。三条支线在同一个投递点上分叉。

判断这三套机制，有一条共用的线索：持久位置决定寿命。定时任务写在宿主存储里（`packages/schedule/schedule/src/storage.ts:136`），后台作业只在进程内存的 `Map` 里（`packages/jobs/jobs-local/src/index.ts:172`），目标由会话日志事件溯源出来（`packages/goal/goal/src/types.ts:107`）。先看它写在哪儿，再谈重启后还能不能用。

## 一、三种时间尺度各管什么

三套机制各自要回答「结果回到哪儿」，答案并不一样。

| 机制 | 触发源 | 结果回到哪儿 |
| --- | --- | --- |
| 定时任务 | 宿主时钟到点 | 目标会话的收件箱，一条用户消息 |
| 后台作业 | 生产方自己启动 | 拥有者的模型上下文，模型读或收到通知 |
| 跨轮次目标 | 目标驱动在会话空闲时排下一轮 | 同一个会话的下一轮 |

把这些揉进一张 `tasks` 表、用一个 `status` 字段统一管理，是常见做法。这套源码没这么做，原因是三者的持久位置根本不同，寿命也不同。定时任务活过进程重启，后台作业活到进程退出，目标活过会话的持久化，但活不过会话本身。

`ctx.schedule` 是宿主级服务（`packages/schedule/schedule/src/index.ts:230`）。它有一条贯穿全局的规矩：读和管理写入都不激活任何 Session，只有投递会（`packages/schedule/schedule/src/index.ts:454`）。列任务、查历史、看某个任务此刻的状态，都不会把目标会话叫醒。目标有三种形态（`packages/schedule/schedule/src/types.ts:353`）：`session` 投递到已有会话，`new_once` 第一次投递时创建会话之后复用，`new` 每次投递都新建；默认是 `new_once`（`packages/schedule/schedule/src/index.ts:432`）。

这条边界带来一个具体后果：定时任务是宿主级资源，不是某个会话的私有物。归档一个会话时，指向它的活动任务会挡住归档；归档成功，那些任务会被删掉（`packages/schedule/schedule/src/index.ts:359`）。任务的生命周期挂在会话的生死上，所有权却不在会话手里。

`ctx.jobs` 是一条抽象缝，只规定语义不给实现（`packages/jobs/jobs/src/index.ts:89`），进程内的实现是 `LocalJobRegistry`（`packages/jobs/jobs-local/src/index.ts:140`）。访问靠会话 id 划界：有主的作业只有拥有者会话能读能杀，别的会话碰它就抛 `JOB_FOREIGN_SESSION`（`packages/jobs/jobs-local/src/index.ts:425`）。id 本身可预测，所以这里靠的是授权，不是保密（`packages/jobs/jobs/src/index.ts:61`）。拥有者的 Agent 被销毁时，它名下的作业会被取消并等到结算（`packages/jobs/jobs-local/src/index.ts:672`），结算的 `cause` 记成 `teardown`（`packages/jobs/jobs-local/src/index.ts:717`）。

`ctx.goals` 完全由会话日志支撑，不另设存储（`packages/goal/goal/src/index.ts:237`）。目标有四个阶段：`active`、`paused`、`blocked`、`complete`（`packages/goal/goal/src/types.ts:45`）。`blocked` 是唯一表示「因问题停下」的持久状态，必须带一个机器可路由的原因码（`packages/goal/goal/src/index.ts:220`）。一个会话同时只有一个当前目标，`create` 只允许替换一个已经 `complete` 的目标（`packages/goal/goal/src/index.ts:310`）。

:::key
读这一层先问一句：它写在宿主存储、进程内存，还是会话日志？三个答案对应三种寿命，也对应三种重启后的收拾方式。
:::

## 二、一次定时触发从锚点算到收件箱

假设通过管理 API 建了一个每天 09:00、时区 `Asia/Shanghai`、目标是已有会话的定时任务。记录在创建时就把 `time`、`timeZone` 和 `scheduledAt` 算好存下（`packages/schedule/schedule/src/domain.ts:979`）。这一步只做时间求值，不碰会话，也不启动任何插件。

到点之后，运行时做一次「到期决策」。它不枚举所有积压时点，只返回两个值：最新的一次到期时点，和它之后的第一个未来时点（`packages/schedule/schedule/src/domain.ts:88`）。如果宿主在停机期间跨过了三次 09:00，醒来只处理最后一次。这个决策的输入是记录里的 `scheduledAt` 和当前时刻，输出是下一次要等的时点。

投递之前还要过一道地板。同一个任务两次投递之间有最小间隔，默认 60 秒（`packages/schedule/schedule/src/runtime.ts:33`）。如果上一次投递刚发生不久，这一次会被推到地板结束之后。地板的锚点怎么选在下一节拆，这里只要记住：追赶补上的那一次不能立刻投。

然后运行时把提醒送进目标会话的收件箱，落成一条 `followup` 用户消息（`packages/schedule/schedule/src/runtime.ts:389`）。收件箱写下去之后，投递还要等一个确认。没有确认，这次投递不算完成，任务保留它的定时义务，日志记一条 `schedule: reminders [...] were not acknowledged`（`packages/schedule/schedule/src/runtime.ts:315`），定时器继续等下一轮（`packages/schedule/schedule/src/runtime.ts:250`）。

失败和重启各有各的走法。投递的两份写入不在同一个事务里：收件箱先落盘，任务回执后落盘，两者之间崩溃，重启后这条提醒会再投一遍（`packages/schedule/schedule/src/runtime.ts:385`）。面向模型的工具描述把这件事写了出来：「Delivery can repeat after a crash」（`packages/schedule/tool-schedule/src/index.ts:206`）。如果上次的消息还挂在收件箱里，重启后的运行时会按 messageId 找到它，把同一条消息重新排到队尾，id 不变（`packages/schedule/schedule/src/runtime.ts:342`）。规则耗尽时，任务落成 `ended` 留在目录里，不再排下一次（`packages/schedule/schedule/src/runtime.ts:446`）。

消息进了收件箱，下一步就是唤醒会话。这个 `followup` 会开一个新 turn；turn 里模型可以调工具、起后台作业，也可以把当前会话的目标往前推一轮。定时任务只负责把「该干活了」送到门口，至于这次 turn 里长出的是作业还是目标，它不关心。作业和目标各自的回路，要从这两个对象自己的存储讲起。

## 三、锚点、输出环、轮次与预算

这条线上有四个决定成败的机制：规则把时点钉在哪，输出环怎么闭合，轮次从哪来，预算耗尽时停在哪。它们各自拦一类失败，也各自留下代价。

### 3.1 重复规则差在锚点上

七种规则不是七个同义词。差别在锚点：规则把时点钉在什么地方，这个锚点决定漏掉触发之后补几次、补在哪。

- `after`：一次性延迟，目标等于接受时刻加延迟（`packages/schedule/schedule/src/domain.ts:840`）。
- `at`：一次性绝对时刻，必须严格在未来（`packages/schedule/schedule/src/domain.ts:311`）。
- `every`：固定间隔，锚点是接受的那一刻，不是整点（`packages/schedule/schedule/src/domain.ts:959`）。最小 60 秒，小于这个数报 `frequency_too_high`（`packages/schedule/schedule/src/domain.ts:43`）。
- `daily`：本地墙钟时间加显式时区（`packages/schedule/schedule/src/domain.ts:979`）。
- `weekly`：`daily` 加一组 ISO 星期号，周一是 1、周日是 7（`packages/schedule/schedule/src/domain.ts:1032`）。
- `cron`：五字段表达式加显式时区（`packages/schedule/schedule/src/domain.ts:1066`）。
- `rrule`：`DTSTART` 一行加 `RRULE` 一行（`packages/schedule/schedule/src/domain.ts:1223`）。

下面这个交互台把六种（`after` 只有一次性延迟，不参与比较）的锚点摆在一起。点一条规则，左边换成它创建时的实现。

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

墙钟类的规则绑定在日历上。`daily` 与 `weekly` 的时点是本地时间加显式时区，本地日历上不存在的墙钟时刻会被跳过（`packages/schedule/schedule/src/domain.ts:690`），重叠的两个时刻取较早的那个。`every` 绑定在时长上，锚点是提交那一刻，往后每 `everySeconds` 一次；改标题、改进指令都不动锚点，改间隔会在编辑被接受时另立锚点（`packages/schedule/schedule/src/update.ts:78`）。所以早上 9:07 建的「每 10 分钟」，永远是 9:07、9:17、9:27。

`cron` 与 `rrule` 各有各的存法。cron 的记录把 `expression` 与 `timeZone` 分开存在自己身上（`packages/schedule/schedule/src/types.ts:101`），不折成一段 RRULE 文本；rrule 的记录把整段 `DTSTART` 加 `RRULE` 存下来（`packages/schedule/schedule/src/types.ts:317`）。重启、描述性编辑、重新指定目标都只动记录里的字段，不碰表达方式。

模型侧只暴露一种。`schedule_create` 只接受 `rrule` 一个参数（`packages/schedule/tool-schedule/src/index.ts:390`），其余六种规则只有共享管理 API 能写（`packages/schedule/schedule/src/types.ts:335`）。这是一处刻意的收窄：七种规则意味着七套校验、七个错误码，模型写错一个 cron 表达式，报出来的错还得翻译成人话。收窄到 rrule 之后，工具描述里把子集的边界写清楚了（`packages/schedule/tool-schedule/src/index.ts:218`）。代价是模型不能直接说「每 90 秒一次」，也不能说「每周一三五」，得自己折成 RRULE 文本；而 `MINUTELY` 与 `HOURLY` 不接受任何 `BY` 部分（`packages/schedule/tool-schedule/src/index.ts:227`），能表达的形状比管理 API 窄。

![七种重复规则把时点钉在不同的地方](figs/dsh-long-recurrence.svg)

追赶只追最后一次。`every` 的追赶是纯算术：步数是 `floor((acceptedAt - target) / interval)`，落在 `target + steps * interval` 上（`packages/schedule/schedule/src/domain.ts:641`）。停机三小时、间隔十分钟，唤醒之后只投一次，投在那最后一个到期点上。墙钟类不枚举积压，`latestDueOccurrence` 从决策那一天往前一天一天地找，找到第一个不超过决策时刻的候选就停（`packages/schedule/schedule/src/domain.ts:699`），并用已提交的目标当下界：`Math.max(candidate, savedTarget)`（`packages/schedule/schedule/src/domain.ts:713`）。这句保证时钟回拨不会把规则推到已提交目标之前。

投递地板的锚点算得更细。如果已存的下一次时点减去上一次到期时点已经不小于间隔，说明这次投递不会推迟下一次，锚点取上一次到期时点；否则取上次确认时刻（`packages/schedule/schedule/src/runtime.ts:328`）。这样确认延迟不会累积：一次投递晚了 30 秒，不会让后面每一次都跟着晚 30 秒。`new` 目标的间隔可以调高，最长一周（`packages/schedule/schedule/src/index.ts:236`），因为它每次都新建会话，开销比复用大。

![停机窗口里只追最后一次](figs/dsh-long-catchup.svg)

### 3.2 输出环怎么把结果送回会话

后台作业的输出不直接写进会话，而是先进一个每个作业自己的有界字节环。chunk 带绝对字节偏移（`packages/jobs/jobs-local/src/ring.ts:55`），偏移一旦分配就不再变，淘汰只丢头部，`earliest` 单调往前（`packages/jobs/jobs-local/src/ring.ts:92`）。环上跑两套读法：模型的 `read` 从注册表保管的游标开始，读完把游标推到当前末尾（`packages/jobs/jobs-local/src/index.ts:486`）；观察者的 `readAt` 从任意绝对偏移读，不动模型游标（`packages/jobs/jobs/src/index.ts:152`）。两套读法读同一批字节，互不干扰。

保留量有上限。运行期默认 262144 字节，结算之后降到 16384（`packages/jobs/jobs-local/src/index.ts:38`）。单个 chunk 超限时保留 UTF-8 安全的尾巴，并打上 `gapBefore` 标记（`packages/jobs/jobs-local/src/ring.ts:84`）。

拉取源不由生产方自己往环里塞。注册表按自己的节奏泵它们，默认 150 毫秒一次（`packages/jobs/jobs-local/src/index.ts:44`），并在结算封环之前再排干一次（`packages/jobs/jobs-local/src/pump.ts:103`）。生产方因此不必把残余输出折进 `done` 里。泵有一个顺序上的妥协：多个源按数组顺序排干，两个源在同一个轮询窗内写下的内容，落进环里的先后由源的位置决定，不由写入时刻决定（`packages/jobs/jobs-local/src/pump.ts:63`）；错位幅度被一个轮询周期框住。

作业跑完之后，结果有三条路回到会话。第一条是模型自己读：`job_output` 从模型游标读增量，结算之后的第一次读还会额外带上生产方交回来的 `result`（`packages/jobs/jobs-local/src/index.ts:489`），这个 result 只交一次。第二条是完成通知：结算事件来了，如果没有任何调用方已经收走这条结算，`tool-jobs` 就投递一条通知（`packages/jobs/tool-jobs/src/index.ts:372`）；落点取决于拥有者忙不忙，忙就 `inject` 进下一步（`packages/jobs/tool-jobs/src/index.ts:412`），闲就 `followup` 开一个新回合（`packages/jobs/tool-jobs/src/index.ts:400`）。第三条是已经收走就不再说一遍：模型自己调 `job_kill` 杀掉的作业不再投结算通知；被 `wait` 释放的结算也算收走，事件里 `awaited` 为真（`packages/jobs/tool-jobs/src/index.ts:426`）。

环的代价是丢字节。模型读得比生产慢，超量的字节被淘汰，读取结果带 `lossy` 标志和一句「some output was dropped from memory; full output: …」（`packages/jobs/tool-jobs/src/render.ts:82`）；完整流如果生产方留了 spill 文件，路径会一起给出来。通知里内联的输出另有上限，默认 2048 字节（`packages/jobs/tool-jobs/src/index.ts:74`），超限的输出不内联，留给 `job_output` 自己取。`wakeup` 是一把双刃：它能把完成结果送到模型面前，也能把空闲会话自己唤醒成一条链；`maxConsecutiveWakes` 就是为这条链设的上限（`packages/jobs/tool-jobs/src/index.ts:52`）。

![输出环：模型游标与观察者偏移读同一批字节](figs/dsh-long-ring.svg)

### 3.3 轮次从日志推导，不从内存恢复

目标本身不存「现在第几轮」。轮次数从会话日志推导：只有源是 goal 的 `user/message` 才推进 `roundsStarted`（`packages/goal/goal/src/fold.ts:323`）。推导的校验很严：当前目标必须存在、阶段是 `active`、`goalId` 对得上、`revision` 对得上、轮次号恰好是 `roundsStarted + 1`、而且不超过轮次上限；有一条不满足，回放直接失败（`packages/goal/goal/src/fold.ts:326`）。好处是重启不需要恢复任何运行期状态，重放日志得到的轮次数和重启前一样。

`goal-round-driver` 在 agent 空闲时排下一轮（`packages/goal/goal-round-driver/src/index.ts:146`）。排之前要过三道闸：目标仍然 armed（`packages/goal/goal-round-driver/src/index.ts:106`）、子智能体的活已经干完（`packages/goal/goal-round-driver/src/index.ts:179`）、轮次预算还没用完（`packages/goal/goal-round-driver/src/index.ts:182`）。排进去的消息带明确的归属：`source` 里有 `goalId`、`revision` 和 `round`（`packages/goal/goal-round-driver/src/index.ts:194`）。pre-step 会再校验一次这个保留是不是还成立，revision 变了、目标被暂停了、轮次对不上，都要把这一步拒掉、把消息撤回、重新排（`packages/goal/goal-round-driver/src/index.ts:406`）；校验通过则标记为 `startsRequestSeries`，接上第 04 篇的回合链（`packages/goal/goal-round-driver/src/index.ts:451`）。

durable 的阶段和进程内的 armed 标志是分开的。驱动一装载，就把所有已有目标的 armed 去掉（`packages/goal/goal-round-driver/src/index.ts:456`）。所以进程重启之后，目标还是 `active`，但它不会自己跑起来，得有人显式 `resume` 重新 arm。这是这套设计里最容易被忽略的一条边界：状态在日志里，续跑的权力在进程里。

失败路径都落到持久状态上。排队失败就把目标 block 掉，码 `queue-failed`（`packages/goal/goal-round-driver/src/index.ts:215`）；pre-step 被下游拒绝，码 `prompt-rejected`（`packages/goal/goal-round-driver/src/index.ts:431`）；回合因为达到 token 上限而结束时，驱动只是 disarm，不改持久阶段（`packages/goal/goal-round-driver/src/index.ts:349`）。

![轮次从日志推导，预算耗尽就阻塞](figs/dsh-long-rounds.svg)

### 3.4 预算耗尽就阻塞

轮次上限默认 256（`packages/goal/goal/src/index.ts:241`）。它是轮次上限，不是时间上限，也不是 token 上限。每一轮是一个完整的模型回合，要读一遍整个会话历史，还要带上工作区与工具结果的当前状态。轮次数量的真实约束不是轮数，是上下文预算；第 14 篇会算这笔账。

预算用完不会静默停下。驱动把目标置为 `blocked`，原因码 `round-limit`（`packages/goal/goal-round-driver/src/index.ts:183`）。想接着跑，得先改上限：`resume` 在预算耗尽时直接抛 `GOAL_INVALID_TRANSITION`，提示先调大 `maxGoalRounds`（`packages/goal/goal/src/index.ts:378`）。

模型自己报告 `blocked` 有另一道闸：同一个阻塞条件至少连续出现 3 轮才允许（`packages/goal/tool-goal/src/index.ts:41`），不到轮数直接拒绝（`packages/goal/tool-goal/src/index.ts:301`）。这条规则挡的是模型一轮就撂挑子。它把「停下来」从一个可以随手调用的工具，变成一个需要连续证据的判断。

## 四、重复、丢失与僵尸目标

这一层有几处宁可停住也不猜的选择，也有几笔一直要付的账。表里每一行都能落到一个具体症状。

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

追赶只追最后一次，对「查一下最新状态」这类任务是对的，对「累计计数」这类任务是错的，而源码不区分这两类。一条每十分钟一次的提醒，停机三小时之后只投一条，投在最后那个到期点上。这个取舍把停机恢复的复杂度从「重放一段历史」降到「算一个下界」，代价是中间那几次永远不补。

两处重复风险是明面上的。投递那处，两份存储之间崩溃就会重投一遍；完成通知那处，已经被收走的结算不重复投，`awaited` 这个标志就是为此存在。两条都不追求「恰好一次」，追求的是「至少一次且不吓人」。修第一条要跨两份存储做事务，代价远大于多收一条提醒，所以工具描述里把重复写了出来，而不是假装它不存在。

256 是一笔上下文预算伪装成的次数预算。它防住了无限续跑，但给使用者的直觉是错的：读到「256 轮」的人会以为那是时间或工作量。真正的约束是每一轮都要重读整个会话历史，长任务越往后越贵。

计划模式回答的是「执行前要不要人点头」，它记录一个 `plan/mode` 会话事件，投影从日志折叠出来（`packages/plan/plan-mode/src/index.ts:140`），恢复与 fork 都能还原。审批通过 `exit_plan_mode` 这个工具完成：模型交出一份以 `#` 标题开头的完整 markdown 计划（`packages/plan/plan-mode/src/index.ts:343`），工具把评审交给用户（`packages/plan/plan-mode/src/index.ts:334`）；批准之后记一条静默的待生效退出，由下一个被接受的轮内 pre-step 才真正落进日志（`packages/plan/plan-mode/src/index.ts:402`）；用户选「继续规划」，工具就以 `PLAN_REVISION_REQUESTED` 失败，并把反馈带回去（`packages/plan/plan-mode/src/index.ts:396`）。计划模式的状态是 `plan/mode` 事件，目标的轮次数是从 `goal/change` 与 goal 源消息推导出来的（`packages/goal/goal/src/fold.ts:315`）。两处都不需要额外的持久层。

计划模式是软指引，不是关卡。模型可以不走 `exit_plan_mode` 就动手，它只提供一段提示词（`packages/plan/plan-mode/src/index.ts:202`）；要强制，得靠沙箱和审批（第 08、09 篇）。待生效的选择存在进程内存里（`packages/plan/plan-mode/src/index.ts:192`），进程在下一个被接受的 pre-step 之前退出，这个选择就丢了。工具的披露是渐进的：计划模式第一次生效才把 `exit_plan_mode` 加进工具表，之后即使退出计划模式，工具也留在会话里（`packages/plan/plan-mode/src/index.ts:425`）。这些状态要么写在日志里，要么写在进程里，前者能重放，后者不能。三者也能叠在一起：一个每天早上的定时任务投递到会话，会话里有个目标在跑，模型在计划模式里先出方案。

有几处是刻意不降级。轮次预算耗尽就阻塞，不让目标停在 `active` 里干等；模型不能一轮就撂挑子；排队失败直接落到 `blocked`；投递没有确认就保留定时义务；规则耗尽落 `ended`；夏令时缺口那天不补投；环里丢掉的字节要带 `lossy` 说明。它们共同的判断是：拿不到保证时停下来，而不是猜一个看起来能用的默认值。

## 五、改哪几处，注入什么故障

换到自己的项目，先按持久位置把三类东西分开。定时任务需要一个宿主级的存储域和一个明确的确认；后台作业需要一个有界环和两套读游标；目标需要把轮次从日志推导出来，而不是在进程里维护一个计数器。三处的入口分别是定时运行的到期决策、作业注册表的游标、目标折叠与轮次驱动。

第一件，把投递写成「写收件箱 + 等确认」两段，并接受重复。不要用一次写入假装完成；确认没回来，任务就要保留定时义务。抄的时候改的是投递路径：收件箱的 messageId 要能被重启后的恢复逻辑找到，恢复时复用同一个 id，而不是新造一条。

第二件，追赶只算下界，不重放积压。到期决策返回「最后一次到期」和「下一次未来」，中间那几次丢掉；投递地板按上次到期或上次确认来锚定，避免确认延迟累积。抄的时候改的是到期决策与投递之间的那个函数，测试要覆盖「停机跨过多个时点」和「手动触发撞上定时点」两种情况。

第三件，把轮次做成日志的投影，并把 durable 阶段与运行权分开。目标保存 `goalId`、`revision`、`round`，每轮 pre-step 重新校验；启动时不要自动 arm 所有 active 目标，要求显式 `resume`。抄的时候改的是目标折叠和驱动装载两处，前者决定轮次怎么算，后者决定重启后会不会自己跑。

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

验证顺序建议跟着执行流走：先验锚点与追赶，再验投递与回执，最后验作业环与目标轮次。前三类失败是时序问题，后两类是持久性问题，排查路径不同。

看状态，不要只看日志。定时任务有 `status`、`deliveryFloorEndsAt`、`lastDelivery` 这些可读字段；目标有 `phase`、`roundsStarted`、`activation`（`packages/goal/goal/src/types.ts:90`）；作业有 `status`、`progress`（`packages/jobs/jobs/src/view.ts:80`）与 `output.total`、`output.earliest`（`packages/jobs/jobs/src/view.ts:100`）。日志面向人，状态面向测试。

有四个验证要做出对比才看得见。追赶要把时钟推过三个时点，只收到一条且落在最后一个到期点，才证明「只追最后一次」在跑；游标要两个读者同时在，观察者读到完整流、模型读到增量，才证明两套偏移是分开的；轮次要在重启后看，重放出的 `roundsStarted` 与重启前一致，才证明它真的在日志里；预算耗尽要把上限设成 2 跑第三轮，看到 `blocked` 和 `round-limit`，才证明它没有被静默续跑。

## 六、结语：按持久位置决定寿命

这三套机制收束成一条规则：先看结果回到哪儿，再看它写在哪儿。定时任务回到收件箱，作业回到模型上下文，目标回到同一个会话的下一轮；三者的寿命由存储位置决定，不由「任务」这个词决定。

长任务的取舍是能不存就不存。轮次不存，从日志推；依赖不写顺序，从声明推；预算耗尽就阻塞，不猜一个还能跑的结果；重复投递不假装不存在，把它写进工具描述。代价是排障要同时看日志、状态和进程内的 armed 标志，三者对不上时，现象就是「目标还活着，但不动了」。

如果你的运行时里也有跨进程重启的长任务，有一个问题值得先回答：重启之后，轮次是从一个存下来的计数器恢复，还是从日志重放出来？计数器简单，但它和执行权一旦分居两处，就会出现「状态说还在跑、进程里没人推」的僵尸目标。你们现在把这两半放在哪儿？

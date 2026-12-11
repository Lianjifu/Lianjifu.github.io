---
title: 会话检索与反馈
desc: DeepSeek Harness 源码手记第 18 篇：日志怎么找回来——逻辑记录、提供方无关的过滤器、搜索结果页与谱系，反馈的权威与并发，以及读侧的账单。
date: 2026-12-27
section: 源码手记
slug: session-query
---

> **接哪条线**：第三辑五篇到这里收尾。前四篇处理的都是「跨请求存活」的东西，这一篇处理最后一件：**过去发生的事怎么找回来**。它从第 03 篇那条线的另一头接上——那一篇讲会话日志怎么写进去，这一篇讲写进去之后怎么找回来。找回来的不只是对话，还有会话之间的血缘、事件之间的引用关系，以及人留下的评价。
>
> **读完能回答**：为什么检索要在「逻辑记录」这一层做，而不是直接给数据库写查询；两个源上的同一会话不一致时该报错还是该挑一个；过滤器为什么在宿主里执行，而全文索引落在提供方；一次搜索之前为什么要先对账；谱系断链为什么是一个明确的事实而不是错误；反馈为什么只能是 log-only 的，它的权威与并发怎么定。
>
> **下一篇**：第 19 篇开始第四辑 · 类型。前三辑讲的是运行时里有什么、怎么走、留下什么；第四辑讲这一切的类型契约怎么在编译期固化下来——从 TypeScript 类型到 Zod，再到调用描述符。

## 一、这一层解决什么问题：日志写进去容易，找回来难

写日志这件事，接口窄，边界清楚：追加一条事件，拿一个序号。难的是另一头。

会话日志在第 03 篇里被定成唯一事实源：模型看见的东西、界面显示的东西、崩溃后重建的东西，全是它的投影。那条不变式立住了，重放、fork、转录、遥测都省了各自的实现。但它只说了「写」这一侧怎么保证，**没有回答「读」这一侧要长什么样**。

读这一侧的难处有三层。

**第一层，同一个会话在两个地方存在。** 正在跑的会话在内存里，落盘的会话在持久化后端里。用户说「我刚才那个会话」，指的是哪一个？两边的内容可能一致，也可能不一致——内存里那份多了几轮还没 flush 的对话。

**第二层，同一份日志有好几层。** 原始日志是一条按 seq 排的时间线，模型上下文是它的一个投影，界面看到的是另一个投影。同一句「用户问了什么」在三层里是三个对象：一条 `user/message` 事件、一个 `Message`、一行文本。想找「那条回复」，得先说清找的是哪一层。

**第三层，人的评价不属于任何一层。** 用户给一条回复点了差评，这句话是人写的。把它放进模型上下文，等于让模型读自己的评价——行为立刻变了，而这次变化对模型来说不可解释。不放进去，它又得有个地方待着，还能被找回来。

常见的做法是绕过这三层：直接给数据库写查询。代价立刻就来。查询逻辑绑死存储后端；内存里正在跑的会话查不到；fork 出来的会话带一段继承前缀，这段前缀算不算这个会话，每次都要重新决定；压缩过的历史里，被替换掉的旧消息和当前消息长得几乎一样，按正文搜会搜出两遍。

![两条源合成一条逻辑语料库](figs/dsh-query-corpus.svg)

这套代码的解法是把读侧拆成两半：**先定义一份与存储无关的「逻辑记录」，再定义一套与提供方无关的谓词**。谓词在宿主里执行，存储后端只负责把已经抽好的语义文本变成可检索的东西。全文搜索是这个契约的一个具体实现，不是契约本身。

代价先摆在这里：**读侧不是免费的抽象，它比写侧多出两个必须回答的问题——「哪个源说了算」和「同一份日志按哪种投影读」**。这两个问题没有默认值，选错了不会报错，只会返回一份看起来合理的错数据。

## 二、词汇：读侧这一层反复出现的五个词

读侧的五个词在这几章里反复出现：逻辑记录、语料库、语义文档、谱系、反馈——[术语表](/categories/deepseek-harness/glossary/)里各有一条，这里按读路径的先后排。

| 词 | 一句话 |
| --- | --- |
| 逻辑记录 | 一次会话在语料库里长成的那条记录；检索在这一层做 |
| 语料库 | 两条源合成的全体会话列表；live 覆盖 persisted |
| 语义文档 | 从一条事件抽出来的第一方文本；过滤扫的是它，不是原始事件 |
| 观察 | 一次可释放的读租约，拿到它的那一刻被冻结 |
| 谱系 | 会话之间的父子血缘：祖先链与后代森林 |


## 三、它怎么工作：从逻辑记录到搜索结果页

### 3.1 逻辑记录：一个会话在语料库里长什么样

`SessionRecord` 是全语料库列表返回的那一条（`packages/session-query/session-query/src/types.ts:42`）。四个字段，每个都在回答一个具体的争议。

```ts
export interface SessionRecord {
  header: SessionHeader
  live: boolean
  persisted: boolean
  formatStatus?: 'current' | 'migration-required'
}
```

**`live` 表示这个 id 现在挂在 `ctx.sessions` 里。** **`persisted` 表示活动持久化后端当前列得出这个 id**，包含「已创建但还没物化」的会话。两个标志分开的意义在于：一个会话可以同时是 live 且 persisted，也可以只 live（刚起的），也可以只 persisted（关掉之后存着的）。

**`formatStatus` 解决「磁盘上那份还能不能直接用」。** live 会话恒为 `current`；持久化那边格式不对时标 `migration-required`。界面靠它区分「能打开」和「要先迁移」。

合成这两条源的是 `SessionCorpus`（`packages/session-query/session-query/src/corpus.ts:62`）。列全量语料库时，它先向持久化后端要一份列表，再遍历 `ctx.sessions.list()`，用 live 的记录覆盖同 id 的持久化记录。**live 优先**。排序是创建时间倒序、id 兜底（`packages/session-query/session-query/src/corpus.ts:313`），保证同一个语料库每次列出来顺序一样。

单条读取走 `load`（`packages/session-query/session-query/src/corpus.ts:98`）。这里有一条被注释写明的取舍：**已知的 live 目标根本不查持久化**。后端此刻坏了、列表接口超时了，都不影响内存里的会话被读出来。反过来，live 没命中的 id 才走持久化，找不到就报 `SESSION_QUERY_SESSION_NOT_FOUND`。

同一 id 在两个源上出现而 header 对不上，必须报错而不是随便选一个。`assertSessionHeadersCompatible`（`packages/session-query/session-query/src/corpus.ts:78`）逐项比 id、创建时间、cwd、父会话、是否 seeded、委派深度，任何一项不同就抛 `SESSION_QUERY_SOURCE_CONFLICT`。这个错误码的意义是：**「磁盘上的那份和内存里的那份不是同一个会话」这件事，调用方有权知道**。

#### 观察：一个可释放的一次性切片

精确读取还有一条更细的路：`observeSession`（`packages/session-query/session-query/src/observation.ts:108`）。它给出的不是一份数据，是一个**租约**——`SessionObservation` 同时实现 `Disposable`，用完要释放。

租约的意义在冷读上。冷读的结果按「持久化实例身份 + stat 看到的 revision」缓存（`packages/session-query/session-query/src/observation.ts:214`），revision 没变就复用已打开的数据。缓存容量默认 5 条（`packages/session-query/session-query/src/config.ts:12`）。但被活跃租约 pin 住的条目不参与淘汰（`packages/session-query/session-query/src/observation.ts:243`）——**一个租约拿到的切片，在它活着期间一直是有效的，哪怕磁盘上的会话已经被改过**。

这是这套设计里少见的「快照语义」：普通读取读到的是「现在」，观察读到的是「拿到租约的那一刻」。代价是租约会漏——忘记释放，条目永远不被淘汰，缓存里塞满旧切片。

#### 标题：为什么它是日志里的一个事件

会话标题值得单独说。它在界面上是一行字，在存储上却是**日志里的一个事件**加**一个投影**。

读标题的入口是 `readTitle`（`packages/session-query/session-query/src/index.ts:239`），它 fold 的是标题事件，返回的快照里带着这个标题是第几个事件、什么时候写的。批量读走 `readTitleSnapshots`（`packages/session-query/session-query/src/index.ts:270`），每个 id 一个结果：单个 id 的失败只影响它自己，取消则让整批拒绝。

做成事件而不是会话表的一列，换来三样东西：**标题有来源**（内置回退、某个提供方生成的，还是用户自己改的），**标题有出处**（用了哪几条用户消息推出来的），**标题有历史**（改过几次、什么时候改的）。用户手动改名会把标题钉住，之后自动生成不再排期。

代价是延迟。自动标题是异步的，生成之前 `readTitle` 返回 `undefined`，列表里那一格就是空的——`list_session` 工具为此专门留了 `null` 这个取值（`packages/session-query/tool-session-list/src/list.ts:127`）。

:::key
标题这件事说明了一个通用做法：**凡是「人看到的名字」，权威都放在日志里，界面读的是投影。** 一旦标题变成表的一列，它就有了第二份状态，于是要处理「日志说 A、表说 B」这种没有正确答案的冲突。
:::

### 3.2 与提供方无关的过滤器与语义文档

过滤器分两级，各有自己的词汇。

会话级的 `SessionResultFilter`（`packages/session-query/session-query/src/types.ts:220`）有五种子句：按 id、按工作目录、按创建时间区间、按父会话、按可用性。事件级的 `SessionEventResultFilter`（`packages/session-query/session-query/src/types.ts:231`）有五种：按 seq 区间、按时间区间、按事件类型、按 surface 分类、按文本。

组合规则只有一条：**数组之间是与，单个子句里的多个值是或，区间两端都含**（`packages/session-query/session-query/src/filters.ts:228`）。子句里的值可以是 `null`，表示「这个字段没有值」，比如 `cwd` 为 `null` 的会话和 `cwd` 等于某个路径的会话，用同一个 `cwd` 子句一次都能选中。

过滤器的值来自调用方，会在异步边界上跨越。所以每个过滤器数组在用之前都要**物化**一遍——复制一份并校验（`packages/session-query/session-query/src/filters.ts:45`、`packages/session-query/session-query/src/filters.ts:75`）。这不是洁癖：调用方在 `await` 期间改了数组，读到的就不是他请求的那份东西。

#### 文本过滤：把用户输入当数据

文本子句是这套过滤器里最需要小心的一种。它的实现是编译一个正则（`packages/session-query/session-query/src/filters.ts:105`）：

```ts
const pattern = trimmed
  .split(/\s+/u)
  .map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
  .join('\\s+')
return new RegExp(pattern, 'iu')
```

按空白切开，每段把正则元字符转义，再用 `\s+` 连起来，加上 `u` 与 `i` 标志。结果是：**字面量匹配、不区分大小写、空白处任意长**。用户搜 `a.b` 不会匹配到 `axb`。

同一件事在全文搜索那一侧还有第二个实现。SQLite 提供方把整个查询包成一个 FTS5 短语，内部引号翻倍（`packages/session-query/session-query-sqlite/src/query.ts:223`）。两处实现不同，遵守的是同一条约定：**查询文本是数据，永远不是可执行的查询语法**。

#### 语义文档：哪些事件算「有内容」

`filterEvents` 不扫原始事件，它扫的是**语义文档**——每条事件抽出来的第一方文本（`packages/session-query/session-query/src/extraction.ts:15`）。

抽取规则写在一个 switch 里（`packages/session-query/session-query/src/extraction.ts:16`）：

| 事件 | 抽出来的文本 |
| --- | --- |
| `user/message` | 内容块里的文字 |
| `assistant/message` | 内容块里的文字 |
| `tool/call` | 工具名 + 参数 |
| `tool/result` | 返回内容 + 错误名 + 错误码 |
| `todo/write` | 每条待办的状态与内容 |
| `turn/end` | 结束原因（错误信息、被中断、撞上限） |
| `turn/start`、`step/*`、`assistant/attempt`、`request/header` | 空 |

两条边界规则在同一个 switch 里。**推理块不进文本**（`packages/session-query/session-query/src/extraction.ts:74`）——模型的内心戏不是人写的内容，搜进去只会把结果搅浑。**未知事件不进文本**（`packages/session-query/session-query/src/extraction.ts:41`）——`SessionEventMap` 是可以被插件用 TypeScript 声明合并扩展的，一个新插件注册的事件类型，在有人给它定语义之前就是不可检索的。

这两条规则的方向一致：**宁可少搜，不要搜出噪音**。代价是新插件想让自己的事件被搜到，得去改 `extractSessionEventText`——那个函数在 `session-query` 包里，不是插件自己的。

:::note
`turn/end` 的抽取是分情况的（`packages/session-query/session-query/src/extraction.ts:46`）。`completed` 这种正常结束贡献空文本，`error` 贡献错误消息，`aborted`、`interrupted`、`max-tokens` 贡献各自的结局词。正常结束的回合不进索引，出错的回合进——**搜「error」能搜出所有翻过车的回合**。
:::

#### 「与提供方无关」到底指什么

这四个字在代码里有具体所指。

![读侧的分层：宿主管谓词，提供方管索引](figs/dsh-query-seam.svg)

**谓词在宿主里。** `filterSessionResults` 与 `filterSessionEventDocuments` 是两个纯函数（`packages/session-query/session-query/src/filters.ts:18`、`packages/session-query/session-query/src/filters.ts:32`），输入记录和谓词，输出记录。存储后端不参与。

**语义文本在宿主里。** 后端拿到的是抽好文本的文档（`packages/session-query/session-query/src/index.ts:319`），不是原始事件。

**提供方的元数据过滤器里没有 text。** `SessionEventMetadataFilter` 就是把 `text` 那一支从事件过滤器里挖掉（`packages/session-query/session-query/src/types.ts:239`），物化的时候遇到 `text` 直接抛 `SESSION_QUERY_INVALID_FILTER`（`packages/session-query/session-query-sqlite/src/query.ts:346`）。原因写在注释里：提供方的元数据过滤器有意不包含事件文本扫描。**文本扫描只有一套实现**，就是宿主里那个正则。

代价：全文搜索提供方不能自己定义「什么算文本」。想换一种检索方式，就得另开一个 seam，而不是给现有的加一个选项。

### 3.3 全文搜索结果页

`ctx.sessionQuery` 是一个抽象类（`packages/session-query/session-query/src/index.ts:102`）。基类把精确读、过滤、追踪全部实现成具体行为，**只有两个方法是抽象的**：`searchSessions`（`packages/session-query/session-query/src/index.ts:172`）与 `searchEvents`（`packages/session-query/session-query/src/index.ts:183`）。

注释写得很清楚：后端要负责全文观测、对账、排序、游标代与查询执行，而这一切都在同一个 `ctx.sessionQuery` 服务上。

具体的提供方是 `SqliteSessionQueryEngine`（`packages/session-query/session-query-sqlite/src/index.ts:203`），用 SQLite 的 FTS5 做索引。

#### 派生索引：可以随时扔掉的读模型

索引是一个独立的 SQLite 文件，路径由启动方给。打开时先看 `application_id`（`packages/session-query/session-query-sqlite/src/schema.ts:11`）：不是这个应用写的文件直接拒绝打开，是这个应用写的但表不认识也拒绝。schema 版本对不上就地重置（`packages/session-query/session-query-sqlite/src/schema.ts:66`）。

**这套索引是派生数据，丢了重建就行。** 它不是事实源，日志才是。这个定位决定了整套实现可以放心地做各种优化。

库里有两套表。持久化的会话落在 `persisted_sessions` 与 `persisted_docs`（`packages/session-query/session-query-sqlite/src/schema.ts:113`、`packages/session-query/session-query-sqlite/src/schema.ts:127`）；live 会话落在 `temp.live_sessions` 与 `temp.live_docs`（`packages/session-query/session-query-sqlite/src/schema.ts:143`、`packages/session-query/session-query-sqlite/src/schema.ts:158`）。live 的两张表是 **TEMP 表**，进程退出就没了，不用维护持久化的删除逻辑。查询时把两边 UNION ALL 起来，持久化那一支排除已经有 live 的会话（`packages/session-query/session-query-sqlite/src/index.ts:822`）。这就是 live 优先在 SQL 里的形状。

#### 每次搜索之前先对账

![一次搜索要走完的五步](figs/dsh-query-search.svg)

`_reconcile`（`packages/session-query/session-query-sqlite/src/index.ts:408`）在每次搜索前跑一遍：把索引里的行与当前语料库比一遍，变了就重写对应行，然后推进代号。

「变了」的判定分两层。持久化那边看 revision——`stat` 报告的版本没变就不用重读日志。live 那边看指纹，指纹是 header、继承事件数与全部事件的 SHA-256（`packages/session-query/session-query-sqlite/src/index.ts:888`）。

对账本身要求观察是**稳定的**。`_observeStable`（`packages/session-query/session-query-sqlite/src/index.ts:496`）把持久化列表取两次，比 revision 与 header 是否一致（`packages/session-query/session-query-sqlite/src/index.ts:532`）；live 集合取前后两次，比 id 集合是否一致（`packages/session-query/session-query-sqlite/src/index.ts:556`）。任何一处不一致就重来一次，**只给一次重试**（`packages/session-query/session-query-sqlite/src/index.ts:86`）。还不稳就报 `SESSION_QUERY_PERSISTENCE_FAILED`（`packages/session-query/session-query-sqlite/src/index.ts:559`）。

语料库正在剧烈变动时，它不猜，宁可失败。代价是**每次搜索都要扫一遍全量持久化列表**：这不是实时索引，是每次查询时对齐一次。

#### 排序与游标

会话级搜索用窗口函数分组（`packages/session-query/session-query-sqlite/src/index.ts:672`）：按 session 分区，组内按命中次数降序、文档长度升序、时间降序、seq 降序排，取第一名作为这个会话的最佳命中；会话之间按同样顺序排。

命中次数从 `highlight()` 的标记里算：标记文本的字节数减去去掉标记后的字节数，除以单个标记的字节数（`packages/session-query/session-query-sqlite/src/index.ts:849`）。摘要裁到指定长度（默认 240 个码点，`packages/session-query/session-query-sqlite/src/index.ts:83`），并保证命中那一段落在窗口里。

游标是 base64url 的一段 JSON（`packages/session-query/session-query-sqlite/src/index.ts:976`），装了三样决定它还能不能用东西：**进程实例 id**、**请求指纹**、**语料库代号**。请求指纹是归一化请求的 JSON（`packages/session-query/session-query-sqlite/src/query.ts:244`），过滤器的值会被排序后再序列化，所以同一个语义的过滤器数组不管顺序如何都算出同一个指纹。

解码时（`packages/session-query/session-query-sqlite/src/index.ts:980`）逐一核对：实例不符、范围不符、指纹不符，一律 `SESSION_QUERY_INVALID_CURSOR`；指纹对得上但**代号变了**，是 `SESSION_QUERY_STALE_CURSOR`——语料库在翻页之间动过了，旧游标指向的排序不再有意义。

两个错误码分开是有用的：前者是调用方的错，后者是系统的错。

#### 两个硬预算

SQLite 有自己的限制，这套代码把限制翻译成了两个错误：

**可移植变量上限 32766**（`packages/session-query/session-query-sqlite/src/query.ts:27`）。过滤器的值都是绑定参数，一个 `IN` 列表有几百个值就可能撞上限。超了报 `SESSION_QUERY_INVALID_FILTER`（`packages/session-query/session-query-sqlite/src/query.ts:36`）。

**FTS5 外层谓词预算 14**（`packages/session-query/session-query-sqlite/src/query.ts:30`）。`MATCH` 外面挂的谓词太多会影响 SQLite 的查询计划，超了报同一个错误码（`packages/session-query/session-query-sqlite/src/query.ts:49`）。

代价是过滤器不是无限的：一个「提到过某个词、类型是 tool/result、surface 是 current、时间在某区间」的请求，多加几个子句就可能报错。

#### 关掉搜索

`openAt` 有三个取值：`startup`、`first-search`、`never`（`packages/session-query/session-query-sqlite/src/index.ts:89`）。

`never` 的行为值得单独记（`packages/session-query/session-query-sqlite/src/index.ts:339`）：搜索调用立刻抛 `SESSION_QUERY_SEARCH_DISABLED`，**`node:sqlite` 一次都没有被 import，索引一次都没有被打开**。检查发生在任何请求归一化与 SQLite 操作之前。

关掉搜索之后，精确读、过滤、追踪、谱系照常可用——它们是基类的具体行为，不依赖索引。

### 3.4 会话谱系

![谱系：祖先链与后代森林](figs/dsh-query-lineage.svg)

会话之间有父子关系：fork 出来的会话记录了源会话，子智能体子会话记录了父会话。第 11 篇讲过子智能体怎么委派，第 03 篇讲过 fork 怎么打血缘标记。这里讲的是**怎么把这段血缘读出来**。

`traceSession`（`packages/session-query/session-query/src/tracing.ts:120`）返回三样：`ancestors` 是从直接父往远的祖先链，`descendants` 是以目标为根的后代森林，`target` 是目标本身。

祖先链一路上溯 `parentSession`。**上溯过程中检测环**：见过这个 id 就说明血缘成环，抛 `SESSION_QUERY_INVALID_LINEAGE`（`packages/session-query/session-query/src/tracing.ts:137`）。日志是只追加的，成环只可能是数据被外部改坏，所以这里报错而不是截断。

后代森林靠一张 `parentSession → 子会话列表` 的索引递归生成（`packages/session-query/session-query/src/tracing.ts:227`），同一父下的兄弟按创建时间再按 id 排序，顺序稳定。

结果的形状是一个判别式（`packages/session-query/session-query/src/types.ts:98`）：

| 情况 | 字段 | 含义 |
| --- | --- | --- |
| 父链完整 | `complete: true` + `root` | 根会话已知 |
| 父链断了 | `complete: false` + `unresolvedParentId` | 第一个不在语料库里的父 id |

**已知 root 与缺失 parent 互斥**，两个字段不会同时出现。断链不是错误，是一个明确的事实：父会话可能被删了、被归档了，或者只是不在当前可见的语料库里。调用方拿到 `complete: false` 就知道**这条谱系只能看这么多**。

代价：谱系是语料库快照的谱系。语料库多大，列举就多贵——`traceSession` 的第一步是列出整个语料库。

### 3.5 有界事件读取与事件关系

界面经常要做一件事：用户点了某一条工具调用，界面要显示它前后各几条。日志可能有几万条事件，全读出来不行。

`readEvent`（`packages/session-query/session-query/src/index.ts:374`）的请求是「目标 seq + 前面几条 + 后面几条」。窗口有上限，默认 50（`packages/session-query/session-query/src/config.ts:6`），越界抛 `SESSION_QUERY_INVALID_WINDOW`（`packages/session-query/session-query/src/index.ts:415`）。窗口在日志两端会被裁到实际范围（`packages/session-query/session-query/src/index.ts:398`），目标不存在抛 `SESSION_QUERY_EVENT_NOT_FOUND`（`packages/session-query/session-query/src/index.ts:393`）。

返回的东西里有一处不对称：**`SessionEventWindow` 带的是 `SessionHeader`，不是可用性标志**，而 `SessionRecord` 带的是 `live` 与 `persisted`。区别在语义：列举时调用方想知道「这个会话在哪」，读取时目标已经确定，只想拿内容——一个已知的 live 目标应该独立于持久化的健康状况被读出来。

#### 事件关系：一条事件和别的事件是什么关系

![surface 三分类与替换链](figs/dsh-query-surface.svg)

`traceEvent`（`packages/session-query/session-query/src/tracing.ts:72`）回答「这条事件在日志里的位置关系」。它先做一件事：**把整份日志 fold 一次 surface**（`packages/session-query/session-query/src/tracing.ts:182`），把每条事件分进三类。

| 分类 | 含义 |
| --- | --- |
| `current` | 现在还在模型上下文里 |
| `shadowed` | 曾经在上下文里，被后来的事件在同一个位置上替换掉了 |
| `log-only` | 只在日志里，从来没进过上下文 |

这三类是「同一份日志的两种读法」在事件级的落法。第 03 篇说日志是模型可见即已记录；这一篇补上另一半——**记下来的东西比模型看见的多**，多出来的正是 `shadowed` 与 `log-only`。

fold 出来的替换关系给出四个列表：

- **`replacedBy`**：谁在位置上替换了我。
- **`replacementChain`**：从直接替换者一路跟到最终替换者（`packages/session-query/session-query/src/tracing.ts:90`）。上下文被压缩两次，这条链就是两跳。
- **`replacedEventSeqs`**：我替换掉了哪些 surface 节点。
- **`sourceEventSeqs` 与 `derivedEventSeqs`**：我引用了哪些更早的事件，哪些更晚的事件引用了我（`packages/session-query/session-query/src/tracing.ts:97`）。

除了 `replacementChain`，其他列表只含直接链接。要看全链得自己顺着走。

代价：**每次追踪一条事件的关系，都要把整份日志 fold 一遍**，一次 O(n) 操作，没有索引。日志一千条时无所谓，五万条时点一下要等。

### 3.6 反馈与标题：人写的东西落在哪里

第 03 篇讲的是日志怎么写，这篇讲的是怎么找回来。反馈是这条线上最特别的一种东西：**它是人写的，必须能找回来，但绝不能进模型上下文**。

三种反馈事件，落在三个包里。

**`feedback/record`** 是会话级的备注，用 `FeedbackCategory` 分类（`packages/feedback/command-feedback/src/types.ts:13`）：任务结果、指令遵循、产品交互、服务稳定性、资源成本、安全隐私权限、其他。备注文本可以为空，也可以只有分类——两者都没有的一条记录仍然有效，它表达的是「人要求这个会话被复核」，这正是允许日志外发的授权信号。

**`feedback/message-put`** 与 **`feedback/message-delete`** 是针对单条 assistant 消息的评分（`packages/feedback/message-feedback/src/types.ts:56`、`packages/feedback/message-feedback/src/types.ts:58`）。评分是正或负，可带备注，可带分类。

三个事件都由会话日志拥有，**都是只写日志的事件，绝不进入模型上下文**。

#### 权威在 live 会话的日志里

`MessageFeedbackService` 的每个操作都先把 wire 上的 `sessionId` 解析成一个活的会话（`packages/feedback/message-feedback/src/index.ts:207`）。解析有两条路：挂载着的会话直接返回；否则交给可选的 `sessionController`，把普通的存储会话恢复出来（`packages/feedback/message-feedback/src/index.ts:210`）。

为什么不用 Typert 那套会话查找？注释给了答案：**那个查找是 Agent 绑定的，按设计拒绝子智能体子会话**。反馈只需要 id 背后的那个会话，不需要它的 Agent。所以这里自己解析，运行中或挂起但可续接的子会话照样能读能评。解析不了的 id 会让调用以会话控制器的错误码 reject，而不是返回一条业务失败结果。

变更追加到 live 会话的日志上，然后等 `sessions.flush`（`packages/feedback/message-feedback/src/index.ts:240`）。**没有监听器参加这次 flush，调用失败**（`packages/feedback/message-feedback/src/index.ts:241`）。服务自己不打开持久化句柄，也不回读存储核对写入，所以一条「返回成功但实际没落盘」的监听器不会被察觉——持久性是 `session/flush` 监听器的契约，不是这个包保证的。

`feedback/record` 的约定不一样：追加是**急切的但没有 flush**（`packages/feedback/command-feedback/src/index.ts:6`）。`/feedback` 命令的确认文本说的是「已记录」，不是「已落盘」。

#### 并发：版本即令牌

乐观并发靠一个不可比较的版本令牌（`packages/feedback/message-feedback/src/types.ts:14`）。`put` 请求带上观察到的 `ifVersion`，服务端拿它跟当前版本比：

- 相等：写入，版本换成新值（新值是一个随机 UUID，`packages/feedback/message-feedback/src/index.ts:165`）。
- 不等：返回 `version-conflict`，**并把权威的当前条目一起带回来**（`packages/feedback/message-feedback/src/types.ts:121`）。调用方不必再读一次就能对账。

这个设计的省事之处在于：冲突响应自带了正确答案。前端收到冲突，直接用响应里的当前值刷新界面，不用再读一轮。

版本只能比较相等，不能排序，也不能自己造，所以它是一个纯 CAS 令牌。另外两条规则：

**无变更的 put 不追加事件。** 重复提交同一个评分，版本检查仍然要做（否则并发会被绕过），但通过之后不再写日志（`packages/feedback/message-feedback/src/index.ts:154`）。

**删除一个不存在的条目也成功。** 返回 `{ absent: true }` 这个稳定后置条件，重试多少次都一样（`packages/feedback/message-feedback/src/index.ts:190`）。

操作在进程内按会话串行：每个会话一条队列，前一个操作完成才排下一个（`packages/feedback/message-feedback/src/index.ts:263`）。**跨进程的并发不在这里解决**——那由会话所有权负责。代价是多进程部署下，两个进程同时评分同一条消息，后写的覆盖先写的，而版本检查在两个进程各自的文件系统视角下都可能通过。

#### 投影：只认 append-origin 的消息

反馈的当前状态由一个会话投影折叠出来（`packages/feedback/message-feedback/src/message-feedback-projection.ts:55`）。它同时维护两样东西：当前条目，和**这条日志提供过哪些可评分的 assistant 消息**（`packages/feedback/message-feedback/src/message-feedback-projection.ts:39`）。

可评分目标只认 append-origin 的助手消息。替换产生的消息、只带 usage 的空记录、不是助手的消息，都不是目标（`packages/feedback/message-feedback/src/message-feedback-projection.ts:71`）。

投影里有一条容易被忽略的规则：`feedback/message-put` 的 payload 里的 `sessionId` 必须等于投影自己的 owner，否则状态原样返回（`packages/feedback/message-feedback/src/message-feedback-projection.ts:78`）。这条规则处理的是 fork：**fork 种子可以带着父会话的反馈事件，但 payload 保留父级 sessionId，那些反馈不会变成子会话的当前反馈**。子会话继承的是历史，不是评价。

![反馈的写入路径：版本检查、投影、只写日志](figs/dsh-query-feedback.svg)

:::warn
反馈是 log-only 的，带来一个结构性的后果：**它不会被模型看见，也不会被上下文压缩带走。** 想用反馈改进模型行为，只能走离线流程——从导出的日志里聚合出正负样本，再喂给训练或者评测。运行时里没有任何一条路径把反馈送回模型。
:::

#### 导出日志里的反馈

`/export` 命令与两个 GET 路由把会话日志导出去（`packages/session-query/session-log-export/src/routes.ts:8`）。ZIP 里的日志是**规范的 JSONL**：一行 header，然后一行一个事件（`packages/session-query/session-log-export/src/archive.ts:110`）。反馈就在这些行里。

| 事件 | `data` 里的东西 |
| --- | --- |
| `feedback/record` | `text?`、`category?` |
| `feedback/message-put` | `sessionId`，以及含 `messageId`、`rating`、`note?`、`category?`、`version`、`createdAt`、`updatedAt` 的 `item` |
| `feedback/message-delete` | `sessionId`、`messageId` |

导出前会先 flush live 会话（`packages/session-query/session-log-export/src/index.ts:204`），再从存储读。Markdown 那条路由走 `sessionQuery.readSession`（`packages/session-query/session-log-export/src/index.ts:144`），从同一份事件快照里读标题格式化正文。

导出还能带上子智能体后代。谱系用 `traceSession` 拿（`packages/session-query/session-log-export/src/archive.ts:389`），只收 `origin` 是 `subagent` 的那些（`packages/session-query/session-log-export/src/archive.ts:373`）——普通 fork 或者保留了源 id 的旁路对话是另一场对话。

从导出日志里推导反馈的规则不复杂，但有一条容易踩：**被评价的那条回复，在 seeded 会话里可能位于继承前缀中**。找它要按 `data.message.id` 匹配 `data.item.messageId`，而不是在自有事件里找。


## 四、哪些地方故意不降级：读侧的六条硬边界

读侧有六处宁可拒绝也不含糊。它们各挡一类具体的错数据。

**两个源对不上就报错。** 同一个 id 在内存与磁盘上的 header 不一致，抛 `SESSION_QUERY_SOURCE_CONFLICT`（`packages/session-query/session-query/src/corpus.ts:78`）。随便挑一个，会得到一份看起来合理的错数据。

**live 命中就不查持久化。** 存储后端此刻是坏的、列表接口在超时，都不碍着内存里那份会话被读出来（`packages/session-query/session-query/src/corpus.ts:98`）。

**不认识的事件不进索引。** `SessionEventMap` 可以被插件用声明合并扩展，一个新事件类型在有人给它定语义之前就是不可检索的（`packages/session-query/session-query/src/extraction.ts:41`）。

**推理内容一律不进文本索引。** 那是模型自己想的部分，不是人写的，混进去只会把检索结果搅浑（`packages/session-query/session-query/src/extraction.ts:74`）。

**语料库正在剧烈变动时不猜。** 观察不稳定就重来一次，只给一次重试；还不稳就报 `SESSION_QUERY_PERSISTENCE_FAILED`（`packages/session-query/session-query-sqlite/src/index.ts:559`）。

**谓词有硬预算，超了宁可拒绝。** 可移植变量上限 32766、FTS5 外层谓词预算 14，撞上限就报 `SESSION_QUERY_INVALID_FILTER`（`packages/session-query/session-query-sqlite/src/query.ts:27`）。复杂查询宁可被拒也不放行——放任它跑，SQLite 的计划器会被带到不可预测的状态。

还有一条是给内容划的边界：**反馈只写日志，绝不进模型上下文**。它是人写的评价，放进上下文等于让模型读自己的评价，行为的变化对模型自己没有解释。

## 五、代价：读侧这一层的表面症状

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 每次搜索前全量对账 | 搜索延迟随语料库规模线性增长 | 会话数上千 |
| 事件关系是 O(n) | 点一条消息等很久 | 日志五万条 |
| 冷读缓存只有 5 条 | 连续读十个会话命中率低 | 批量读冷会话 |
| 谓词有硬预算 | 过滤器一多就报 `INVALID_FILTER` | 组合查询 |
| 反馈队列只在进程内 | 两个进程同时评分，后写覆盖先写 | 多进程部署 |
| flush 无人参与就失败 | 评分功能在裸部署下报错 | 持久化插件没装 |
| 派生索引需要重建 | 换机器后第一次搜索慢 | 索引文件丢失 |
| 租约漏释放 | 冷读缓存被旧切片占满 | 忘了 dispose |

**每次搜索前全量对账。** 这套实现不是增量索引，是每次查询时对齐一次。语料库大到几千个会话时，每次搜索都要扫一遍持久化列表并比 revision，这是搜索延迟的主要来源。

**事件关系是线性扫描。** `traceEvent` 要对整份日志 fold 一遍 surface，没有缓存也没有索引，而它恰好用在一件延迟敏感的事上——用户点一条消息。

**跨进程并发没有解。** 反馈的操作队列按会话串行，但只在进程内有效。两个进程同时给一条消息评分，两个版本检查都可能通过，后写的赢。这不是 bug，是划定的边界：跨进程的唯一性由会话所有权保证。

**谓词不是无限的。** 两个硬预算（32766 个绑定参数、14 个外层谓词）加上一个故意不给提供方的 text 子句，让「什么都能筛」做不到。取舍是明确的：宁可拒绝复杂查询，也不要让某个查询把 SQLite 的计划器带到不可预测的状态。

**索引是派生的，因此要重建。** 索引文件可以随便删，代价是第一次搜索要重建全部文档，重建要读全部冷日志。**租约会漏。** 冷读切片靠显式释放来解锁缓存淘汰，忘记释放，缓存里就永远留着没人要的旧切片。

## 六、怎么验证：读侧的每条不变量都要能注入

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| live 优先于持久化 | 同一个 id 同时在内存和磁盘上，内存那份多几轮 | 读出来的是内存那份 |
| 存储坏了不影响 live 读 | 让持久化后端的 list 抛错 | 读 live 会话照样成功 |
| 来源冲突会报错 | 让两个源的同一 id 的 cwd 不一致 | `SESSION_QUERY_SOURCE_CONFLICT` |
| 文本过滤按字面量 | 用 `a.b` 做文本过滤 | 不会匹配 `axb` |
| 未知事件不 searchable | 塞一条插件声明合并的新事件 | 搜不到它 |
| 反馈不进模型上下文 | 评分之后读模型历史 | 历史里没有反馈事件 |
| 版本冲突带权威值 | 两个客户端同时 put 同一条消息 | 后一个拿到 `version-conflict`，`current` 是前一个的值 |
| 无变更的 put 不写日志 | 重复 put 同一个评分 | 日志事件数不变 |
| 删除不存在条目成功 | delete 一条没评过的消息 | 返回 `absent: true` |
| 没有 flush 监听器时评分失败 | 卸掉持久化插件再 put | 报「no durability listener participated」 |
| fork 后父反馈不生效 | fork 之后在子会话里 list | 是空的 |
| 谱系断链是明确事实 | 删掉父会话再 trace | `complete: false` 加 `unresolvedParentId` |
| 游标在语料库变化后失效 | 翻一页，往会话里追加一条，再用同一个游标 | `SESSION_QUERY_STALE_CURSOR` |
| 关闭搜索不碰 SQLite | `openAt: 'never'` 下调用搜索 | `SESSION_QUERY_SEARCH_DISABLED`，且 `node:sqlite` 没被 import |
| 替换链能追到底 | 压缩一次上下文再 trace | `replacementChain` 给出完整的一串 |
| 反馈随导出日志带出去 | 导出 ZIP 看 JSONL | 里有 `feedback/message-put` 行 |

其中三条最值得自动化。**「反馈不进模型上下文」最容易悄悄破**：破的时候不报错，只是模型的行为变了，而且没人知道为什么。**「版本冲突带权威值」决定并发对账能不能省一次请求**：冲突响应里少了当前值，前端就得再读一轮，多读一轮在多标签页场景下会形成新的竞态。**「游标在语料库变化后失效」决定分页会不会给出错的结果**：语料库变了却继续用旧游标，用户会看到重复或者跳过的条目，这最容易被当成「搜索不准」。

## 七、还能接什么：谁在消费这些能力

这套读侧能力有三个现成的消费方。

**`tool-session-list` 把会话列表挂成模型可调的工具。** 它只读 header，不打开冷日志（`packages/session-query/tool-session-list/src/list.ts:88`）——列一批会话的开销就是一次持久化列表加一次内存遍历。分页 1 到 100（`packages/session-query/tool-session-list/src/list.ts:41`）。子智能体会话被排除（`packages/session-query/tool-session-list/src/list.ts:109`）。

排序按「最近一次人类提问的时间」，没有就退回创建时间（`packages/session-query/tool-session-list/src/list.ts:116`）。这个时间来自 `sessionListMetadata` 投影（`packages/session-query/session-query/src/index.ts:141`）——它只 fold 两件事：这个会话有没有 turn、最近一次人类提问是什么时候。标题从投影缓存里读（`packages/session-query/tool-session-list/src/list.ts:127`），冷会话靠 `sessionProjectionCache` 提供。

**`session-log-export` 把会话日志导成 ZIP 或 Markdown。** ZIP 是流式生成的，宿主不会把整个归档读进内存；生产端在响应队列到高水位时等消费端拉（`packages/session-query/session-log-export/src/archive.ts:637`）。附件按内容寻址去重，一张图在一个归档里只出现一次。

**宿主内部**用 `readSession`、`readEvent`、`traceEvent`、`traceSession`、`filterEvents` 拼各种界面。

这里有一条值得记的边界：**模型能列会话名，不能读会话内容**。`list_session` 给了模型会话 id、标题、时间，但没有工具让模型把某个会话的正文拉进上下文。这个缺口是刻意的——模型自己读历史会直接烧掉上下文预算，那是第 14 篇算的账。

## 自检清单

- [ ] 你的会话在内存和磁盘上各有一份时，**读出来的是哪一份**？这个决定写在代码里还是靠运气？
- [ ] 同一个 id 在两个源上的元数据对不上时，你是报错还是随便挑一个？
- [ ] 读侧能不能**不依赖存储后端**地表达查询条件？换后端要不要改调用点？
- [ ] 用户输入的搜索词有没有可能被当成**可执行的查询语法**？两个入口（扫描与全文）都检查过吗？
- [ ] 哪些事件算「有语义内容」？新增事件类型默认进不进索引？
- [ ] 人的评价进了模型上下文吗？如果进了，模型的行为变化能解释吗？
- [ ] 并发写入同一条评价时，冲突响应**带不带权威的当前值**？不带就得再读一轮。
- [ ] 「删除一个不存在的条目」在你的实现里是成功还是失败？重试逻辑依赖这个答案。
- [ ] 反馈的持久性是谁的契约？是你的包保证的，还是监听器保证的？
- [ ] 会话列表里空标题是正常状态吗？界面能显示 `null` 吗？
- [ ] fork 出来的子会话会继承父会话的评价吗？**该继承还是不该继承**？
- [ ] 翻页的游标在数据变化之后会失效吗？失效时给的是「请求错了」还是「数据变了」这两个不同的错误？

## 小结

这一篇的机制可以压成一句：**读侧不是另建一套数据，而是同一份日志的第三种读法**。为了守住这一句，代码里做了三件事——一份与存储无关的逻辑记录、一套在宿主里执行的谓词、一个把语义文本变成索引的派生层。

它最值得学的是**把「记下来」和「找得回来」当成同一件事的两半**。第 03 篇定的「模型可见即已记录」只管写；这一篇补上的读侧让那份记录真的可用。反馈那块尤其值得抄：**人是评价的主体，评价是 log-only 的，评价带 CAS 版本，冲突响应自带正确答案**。

它最贵的地方是**每次查询都要对齐一次**。全文搜索不是增量索引，是每次搜索前扫一遍语料库；事件关系没有索引，是一次线性扫描；谓词有硬预算。语料库一大，这些就从细节变成主要成本。

第三辑到这里走完一遍：上下文预算（14）决定什么留什么丢，工作区与交付物（15）决定产出落在哪，存储与后端（16）决定落在介质上的东西怎么活过崩溃，前端网关（17）决定谁能看见，这一篇（18）决定怎么找回来、评价怎么回流。五篇处理的都是**一次请求之外的东西**，共同的难处是写下去容易，之后找回来或解释清楚难。

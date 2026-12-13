---
title: 存储与后端
desc: DeepSeek Harness 源码手记第 16 篇：从一次写入、一次会话打开与一次批量删除出发，拆开 ctx.storage 的名字表、领域的版本与写链、会话日志的句柄与租约，以及换后端要过的同一批契约。
date: 2026-12-25
section: 源码手记
slug: persistence-backends
---

持久化在这个运行时里不是一个接口，而是两条。会话日志走 `ctx.sessionPersistence`，其余一切走 `ctx.storage`。两条都叫持久化，形状却相反：一条只追加事件，另一条要能改、能查、能按版本读。把它们塞进同一个抽象，第一个说不清的问题就是「谁负责耐久」。

`ctx.storage` 不是数据库，它是一张名字到后端的表，外加一张可扩展的数据形式表。真正碰介质的是后端，真正定义语义的是领域。会话日志那边则是另一个 seam：句柄是唯一入口，租约把守跨进程写权。读这一篇之前，只需要记得第 03 篇的结论：日志是模型所见的唯一事实源，投影可以重建。

难点不在「把数据写下去」，在三件容易混在一起的事。版本：同一份数据可能混着几代记录，读的时候要能接受，写的时候不能改写没碰过的记录。所有权：两个进程同时打开同一个会话，谁有写权，卡死的持有者要不要被抢占。批量删除：一批记录删到一半，后端自己也不知道成没成，这时候该报什么。

这篇追一次写入，从 `ctx.storage` 的属性读取进去，经过领域的写链和后端的 `open`，停在介质上；再追一次会话打开，从 `open(id, 'write')` 到句柄与租约；最后追一次批量删除，看它在三种结局里怎么选。中途会经过冷归档、schema 迁移和契约测试，它们都挂在这条链的某个判断点上。

下一篇转到前端网关。存下来的东西总要有办法送出去，而送出去的第一步是判断谁有资格调它。

## 一、两个 seam，一个碰表一个碰 IO

两条持久化路径的分工可以摆成一张表。

| | 会话日志 | 其他一切 |
| --- | --- | --- |
| 服务 | `ctx.sessionPersistence` | `ctx.storage` |
| 契约 | `SessionHandle` | `StorageBackend` + `StorageForms` |
| 交付的后端 | JSONL（产品自带）、SQLite | JSON、SQLite |
| 形状 | 只追加的事件日志 | 键值 / 领域表 |

会话日志有自己的 seam。它暴露 `create` / `open` / `stat` / `list`，没有平行的持久化事件类型——存下去的还是那些 `SessionEvent`，不另造一套。其余数据走存储 seam，`ctx.storage` 持久保存一切不属于会话事件日志的数据。

这条区分决定了写入路径的形状。日志可以只追加、不覆盖、可回放，所以它的写入路径能压得很窄；工作区记录、投影缓存、设置、会话列表要能改、能查、能按版本读，写入路径必须通用。把两者合进一个接口，要么日志被通用写路径拖慢，要么通用数据被只追加的约束卡死。

这一层反复出现五个词。后端拥有介质，提供可选的操作组；数据形式声明一类数据的领域语义与版本，自己不碰 IO；领域是数据形式的具体声明，给出身份、版本与记录布局；句柄是通向已存储会话的一条打开通道；租约是跨进程的单写者凭据。五个词各管一段，混用就会把「谁该负责耐久」推来推去。

`Storage`（`packages/storage/storage/src/index.ts:47`）是汇合点，不是存储本体。它做两件事：维护一张名字到后端的表，挂一张可扩展的数据形式表。

`ctx.storage.backend` 里，多个后端并排挂着。哪个后端服务哪个消费方，由消费方自己的配置决定，不是枢纽全局选一个。`BackendRegistry.register(name, backend)`（`packages/storage/storage/src/registry.ts:25`）返回 disposer；重复名字、查找未知名字都抛 `StorageError`。dispose 只注销名字，拥有它的插件在注销之后自行关闭后端。这个分工保证「谁开的谁关」，不会出现一个后端被两个插件抢着关。

数据形式以一张可合并扩展的键 map 挂载：`interface StorageForms {}`（`packages/storage/storage/src/index.ts:41`）。各包通过声明合并往这张 map 上加自己的形式。领域层合入 `domain: DomainFacility`，于是 `ctx.storage.domain` 与 `ctx.storageDomain` 是同一个对象。别的包想加自己的形式，同样声明合并一个键，然后在 `apply` 里 `mount` 上去。枢纽自己不知道有哪些数据形式，它只知道「有一张可扩展的表，键由各包声明合并进来」。要加一种新形式，就写一个新包，让它声明合并一个键并挂载；枢纽的代码一行不动。

`mount(form, facility)` 是一个 effect，disposer 负责卸载；同一键第二次挂载抛 `duplicate-mount`。`form(form)` 解析已挂载的 facility，拥有插件还没加载就抛 `form-not-mounted`。注释给了组合方一条明确指令：据此安排插件顺序，而不是静默推迟。静默推迟会让错误在很远的地方才暴露，最后表现成「某个消费方读到 undefined」，与真正的装配错误隔着好几层。

每个后端插件还发布一个仅用于生命周期的服务键：`storageBackendServiceKey(name)`（`packages/storage/storage/src/index.ts:26`）。数据形式提供方注入它，自身的激活就不会与后端的注册发生竞态。没有这个键，「数据形式加载时后端还没注册好」是一个必然出现的时序问题；给它一个可依赖的服务键，问题从竞态变成依赖。

![枢纽、数据形式、后端：三个角色分开](figs/dsh-storage-hub.svg)

后端约定在 `StorageBackend`（`packages/storage/storage/src/backend.ts:17`）里。一个后端拥有恰好一个介质，并在所有 facet 之间共享它的生命周期；facet 是可选成员，不能服务某类数据的后端直接省略它，解析会大声失败。`KvFacet`（`packages/storage/storage/src/backend.ts:30`）是当前唯一交付的操作组，只有一个方法 `open(descriptor)`（`packages/storage/storage/src/backend.ts:43`），打开一个具名的 unit。

`KvUnitDescriptor`（`packages/storage/storage/src/backend.ts:47`）携带名字、当前格式版本、可选兼容版本、表名清单，以及是否存在全局单例 slot。unit 名与表名必须匹配 `UNIT_NAME_RE`。这个正则同时要能当文件名用、当 SQL 标识符片段用；一个正则约束两件事，比两套规则少一处漂移。

打开后的 unit 提供 `loadAll`、`putRecord`、`deleteRecord`、`deleteRecords`、`setGlobal`、`close`。unit 不对并发写入做串行化，顺序由调用方负责。这是一条省事但诚实的约定：存储层不替应用层做排序决策。整文档与行存储调用在介质上是原子的，逐记录批次在完成前中断时可能只应用一部分。单个 `putRecord` 不会写一半，一批 `deleteRecords` 会。这条不对称会在批量删除那一节变成三种结局。

当前有两个存储后端。`JsonStorageBackend`（`packages/storage/storage-json/src/index.ts:39`）为每个 unit 原子地重新发布一份人类可读文件（`writeAtomic`，`packages/storage/storage-json/src/atomic.ts:24`）。`SqliteStorageBackend`（`packages/storage/storage-sqlite/src/index.ts:57`）在单个数据库里每行存一份文档，unit 实现是 `SqliteKvUnit`（`packages/storage/storage-sqlite/src/unit.ts:28`）。

分工很清楚：要人看、要能直接编辑、要能进 git 的用 JSON；要频繁改、要素引的用 SQLite。两个后端连契约测试都是同一份（`packages/storage/storage/tests/contract.ts`）。后端之间允许有差别的地方只有介质的形状，其余每一条——版本不匹配怎么拒、批量删除的语义、`unknown-state` 之后的行为——都必须逐字一致。

## 二、一次写入与一次打开：从 ctx.storage 到后端，再到句柄

一次写入的起点不是后端，是消费方手里那个类型化的 `ctx.storage.domain`。领域是后端约定的唯一 Consumer，也是其他一切使用的类型化 API；产品包绝不直接触碰后端。这个边界决定了写入要经过哪几层，也决定了出问题时要先看哪一层。

领域运行时的写序写在模块头（`packages/storage/storage-domain/src/domain.ts:1`）：读是从内存同步读的；每一次写都排在每域一条写链上，先等后端耐久，再改内存，然后发 `domain/changed`。这个次序挡的是一个具体的分叉风险。先改内存再等耐久，后端拒绝时内存已经变了，读到的状态和介质上的状态就对不上。现在后端拒绝了内存就原样不动，读与介质不分叉。

写链的实现只有十几行，但里面有两个决定：

```ts
// packages/storage/storage-domain/src/domain.ts:287
private enqueue<T>(job: () => Promise<T>): Promise<T> {
  if (this.disposing) {
    return Promise.reject(new DomainError('closed', `domain '${this.name}' is closed`))
  }
  const run = async (): Promise<T> => {
    if (this.failure !== undefined) throw this.failure
    try {
      return await job()
    } catch (error: unknown) {
      if (error instanceof StorageError && error.code === 'unknown-state') this.failure = error
      throw error
    }
  }
  const result = this.chain.then(run)
  this.chain = result.then(noop, noop)
  return result
}
```

第一，链尾用 `noop` 兜住。`this.chain = result.then(noop, noop)`，失败的那一环不会把后面的环带崩。一次写失败，后面排队的写照常跑。第二，隔离是向前传播的。`this.failure` 一旦被记上，连在它之前排队的任务也会被拒（`run` 的第一行就查 `this.failure`）。理由很实在：后端说「我不知道介质上是什么」，那么在它之后跑的写就无从判断该不该继续。既然状态不可知，再写一次只会更糟。这不是「重试三次」能解决的故障，它是一个明确的终止状态。

写链往下走，落到后端的 `open(descriptor)`。描述符带着 unit 名、当前版本、兼容版本和表名；后端按自己的介质打开它。数据形式决定布局：`single` 是整个 unit 存成一份文档，`per-record` 是每条记录一份独立文档，用于记录大、稀疏、或可以单独丢弃的 unit。投影缓存就是后者的典型。

布局不是纯性能选项。逐记录布局做逐记录版本检查；行存储对两种布局都保留 unit 级的版本。这个差别会在版本策略里变成两种不同的读法：一种按 unit 拒绝，一种按记录读作不存在。

写成功后，领域通过 `domain/changed`（`packages/storage/storage-domain/src/events.ts:46`）通知，载荷是 `DomainChanged`（`packages/storage/storage-domain/src/events.ts:11`）。订阅方拿到的是「这个域变了」，不是「哪一条记录变了」；要精确知道变了什么，得回到域自己的记录布局。事件只负责把人叫醒，不负责把变化说全。

会话日志的打开走另一条 seam。`SqliteSessionPersistence`（`packages/session/session-persistence-sqlite/src/persistence.ts:47`）实现持久化服务，`create`（`packages/session/session-persistence-sqlite/src/persistence.ts:192`）与 `open`（`packages/session/session-persistence-sqlite/src/persistence.ts:202`）是两个入口。

一次 `open(id, 'write')` 先过进程内的单写者检查。已有活跃持有者时，第二次打开以 `SessionAlreadyOwnedError` 拒绝。跨进程那一层交给写租约；拿到租约之后返回一个 `SessionHandle`。句柄是通向已存储会话的唯一打开通道，日志读写都经由它流动，绝不经过按 id 寻址的服务方法。理由很直接：如果存在一条按 id 寻址的旁路，那条旁路就绕过了所有权检查。

打开一个长会话时，事件流里可能有一段已经被搬走。`EVENT_CODEC_COLD = 254`（`packages/session/session-persistence-sqlite/src/cold.ts:19`）标记这一段。`readArchive(directory, locator, signal)`（`packages/session/session-persistence-sqlite/src/cold.ts:103`）把它读回来。归档记录本身很小：一个 uuid（`archive`）、一个 sha256、一个字节数（`ColdArchive`，`packages/session/session-persistence-sqlite/src/cold.ts:34`）。内容不进库，进的是一个指针加一个校验和。

归档文件是压缩过的整段 JSONL。`archiveSession`（`packages/session/session-persistence-sqlite/src/cold.ts:52`）把 header 与事件流拼成一个 JSONL 文本，用 Zstandard 压成 `.jsonl.zst`，写的时候先写 `.tmp` 再发布成正式文件。

压缩不是可选项。`MAX_ARCHIVE_BYTES = 256 * 1024 * 1024`（`packages/session/session-persistence-sqlite/src/cold.ts:22`），压缩后还留 1 MiB 余量给帧头。超了就不归档，函数返回 `undefined`，调用方保留原来的数据而不是截断。事件数也要对得上：`count !== eventCount` 就返回 `undefined`。宁可这一段不搬走，也不要搬走一份条数对不上的档案。读回来时按 sha256 校验（数据库在放掉内联载荷之前就把校验和钉住了），解压时带同样的字节上限，防止一个坏包撑爆内存。

日志无限增长是这个机制存在的理由：主库只留活跃的部分，冷的部分搬到便宜的地方，事件流里留一个「这里有归档」的标记。归档的代价是两段路径：读一段被搬走的事件，要多一次文件 IO 和解压；换来的是主库不会被长会话撑大。

![冷归档：日志搬出主库](figs/dsh-storage-cold.svg)

schema 版本是 `SCHEMA_VERSION = 3`（`packages/session/session-persistence-sqlite/src/schema.ts:8`）。这是一个会变的数字，所以必然有迁移。`LegacySessionMigration`（`packages/session/session-persistence-sqlite/src/migration.ts:14`）负责从旧的 JSONL 形态迁过来。它暴露的 `JsonlBackend` 只挑了旧后端的一小部分能力（`stat`、`hasStoredJsonl`、`prepare`、`list`），迁移只需要读，不需要能写。这个收窄很重要：迁移代码拿不到写入口，就不会在迁移过程中顺手改掉旧数据。

已创建的会话自 `create` 完成之刻起就能在本进程内被观察到，而后端可以把物理实体化推迟到第一次 `append` 或 `flush`。其他进程只能看到已实体化的会话。一个在崩溃前从未实体化的会话等于从未存在。这一句把「创建」和「持久」区分开：创建是内存事实，持久是介质事实。

一次批量删除从同一张 unit 出发。`deleteRecords` 的结局有三种：整批应用、整批未应用、以及后端自己也不知道。逐记录布局的批次在中断时可能只应用一部分，`single` 布局则可能在原子替换之后、目录 fsync 之前失败，新文件已经落在介质上，而调用方看到的是拒绝。三种结局怎么收场，放在 3.4 展开。

## 三、表、域、句柄与批量删除：四种语义各自守住什么

三个机制要在同一条执行流里看，才看得出它们各自挡的是哪一类故障。表语义挡的是「谁该删」，域与版本挡的是「读不懂的记录怎么办」，句柄与租约挡的是「谁有写权」，批量删除挡的是「不知道成没成时说什么」。

### 3.1 表语义与后端：名字是查找用的，身份是注销用的

`register` 返回的 disposer 里有一处容易被忽略的守卫：

```ts
// packages/storage/storage/src/registry.ts:25
register(name: string, backend: StorageBackend): () => void {
  if (this.backends.has(name)) {
    throw new StorageError('duplicate-backend', `storage backend '${name}' is already registered`)
  }
  this.backends.set(name, backend)
  return () => {
    // Remove only this registration's contribution: after dispose + re-register,
    // a stale disposer firing again must not remove the successor.
    if (this.backends.get(name) === backend) {
      this.backends.delete(name)
    }
  }
}
```

那个 `if` 不是多余的。插件的 disposer 可能被调用两次，也可能在注销之后名字又被新插件注册了；不比较身份的话，一个迟到的 disposer 会把后来者从表里删掉。`Storage.mount`（`packages/storage/storage/src/index.ts:60`）里也是这个形状。注册表里存的是身份，不是名字：名字是查找用的，身份是注销用的。只存名字，「谁该把这一条删掉」就答不出来，于是所有人都能删，所有人也会误删。

拿掉这个守卫，故障会漂到很远的地方。后注册的插件还在运行，它依赖的后端却已经从表里消失；第一个发现问题的通常是某个消费方的 `form-not-mounted`，而真正的肇事者是一次迟到的卸载。身份比较把「删错了」挡在注销那一刻，代价是每个注册点都要保存一份后端引用，disposer 不能只带一个名字。

后端 facet 的可选性是同一条纪律的另一面。不能服务某类数据的后端直接省略那个 facet，解析会大声失败。让它返回一个空实现看起来更友好，实际会把「这个后端不支持」推迟成「读出来是空的」，两种故障的排查路径完全不同。空实现还容易被误当成「这个域本来就是空的」，把一次装配错误藏成一次业务空结果。

这张表也有代价。想知道一份数据存在哪，得跨三个包：先在领域里找到它声明的 unit 名，再看消费方配置选了哪个后端，最后去后端的介质里找。这个链路在第一次排查存储问题时会显得很长，但它是「枢纽不做 IO」换来的。枢纽如果知道介质，它就得知道 JSON 和 SQLite 的差别，换后端也就不会再是只动配置的事。

### 3.2 域与版本：三个数字管三件事

`DomainSpec`（`packages/storage/storage-domain/src/spec.ts:35`）是一个领域的声明：身份、版本、记录布局。schema 用 zod 写，`z.infer` 让消费方的类型不用重复声明一遍。`domainTable`（`packages/storage/storage-domain/src/spec.ts:91`）把一个 zod schema 包成表规格。

声明本身也要体检，而且体检发生在模块加载时，不是第一次打开时：

```ts
// packages/storage/storage-domain/src/spec.ts:107
export function defineDomain<S extends DomainSpec>(spec: S): S {
  if (!UNIT_NAME_RE.test(spec.name)) {
    throw new Error(`domain name '${spec.name}' must match ${UNIT_NAME_RE}`)
  }
  if (!Number.isInteger(spec.version) || spec.version < 0) {
    throw new Error(`domain '${spec.name}' version must be a non-negative integer, got ${spec.version}`)
  }
  for (const compat of spec.compatibleVersions ?? []) {
    if (!Number.isInteger(compat) || compat < 0 || compat >= spec.version) {
      throw new Error(
        `domain '${spec.name}' compatibleVersions entries must be non-negative integers below version ${spec.version}, got ${compat}`,
      )
    }
  }
  ...
}
```

两条约束值得单独记。兼容版本必须严格小于当前版本，否则「兼容」没有意义。全局单例的 schema 不许接受 `null`。后者看起来奇怪，原因在后端：后端把全局单例存成不透明的 JSON，用 `null` 当「从来没写过」的哨兵。一个允许 `null` 的全局单例，在重新打开时会被悄悄退回 `initial`，存进去的 `null` 和没存过看起来一模一样。

版本相关的字段有三个，管的是三件不同的事。

`version` 是当前格式版本，读的时候按所选布局强制检查。

`compatibleVersions` 列出一批旧版本号，它们的存储记录当前的记录 schema 也接受。这个保证由声明领域的所有者背书，典型做法是把旧记录缺的字段声明成可选。读的时候直接接受这些版本，不改写已存数据；写的时候盖上当前版本号，不动没碰过的记录。所以当前 schema 必须能接受混代记录，即使 unit 上盖着当前版本的戳。这是这条策略的真实代价：升级版本不会重写全库，但读路径要一直扛着旧记录的缺字段。

逐记录版本是第三个数字。`per-record` 文档的版本在接受集合之外时，读作不存在。这个选择和 `single` 布局不同：`single` 布局的介质版本不在当前版本与已声明兼容版本内时，拒绝并报 `version-mismatch`；`per-record` 则是读不到就当没有。为什么不同？因为 `per-record` 的单元定义就是「每条记录可以单独丢弃」。一条版本不对的记录，语义上就是不存在。

领域声明里还有一个字段决定 `open` 遇到不合 schema 的已存表记录时怎么办。缺省是整个 open 拒绝，报 `invalid-record`。这是权威数据的正确选择。`'backup-and-skip'` 给那些「一条坏记录不该拖垮整个域」的域用。这是一个逐领域的选择，不是全局策略。选错边，要么一条坏记录拖垮整个域，要么权威数据被悄悄丢掉。

![版本策略：三个数字管三件事](figs/dsh-storage-version.svg)

版本策略没有免费的统一答案。权威域宁可不打开，缓存域宁可跳过坏记录；两种选择都在把「读不懂」翻译成一个明确的动作，而不是让它变成一条看起来正常的空记录。

### 3.3 句柄与租约：日志的另一半

句柄有四条性质。`read` 从不回退，它不会观察到比之前一次读更旧的状态。写句柄读得到自己的追加。`close()` 是唯一的拆除，幂等、异步、刻意不可取消，`Symbol.asyncDispose` 委托给它。已关闭句柄上的任何操作都以 `SessionHandleClosedError` 拒绝。

一种句柄类型同时服务读与写。在读句柄上做修改是运行时的 `SessionReadOnlyError`，而不是类型层面的拆分。这个选择省掉了整套泛型与双类型，代价是错误从编译期挪到了运行期。调用方要知道自己拿的是哪种句柄，编译器不再替它检查。

`append` 与 `flush` 的差别是持久化里最要紧的一条语义。`append` 是尽力而为：resolve 意味着这一批已被接受、已排序、并且在本后端实例上对读可见，但不承诺扛得住崩溃。后端可以在 append 背后缓冲或批量写物理。`flush` 是耐久屏障：resolve 意味着每一个被确认过的 append 都已持久化，并且这个会话对其他进程已经实体化。必须扛住崩溃的地方就 flush；如果后端的 `append` 本身在 resolve 时就已经落盘，`flush` 就退化成「需要时才实体化」。`append` 的 resolve 不是崩溃安全承诺，调用方要自己决定在哪里 flush。

跨进程的写权靠租约。`SessionWriteLease`（`packages/session/session-persistence-sqlite/src/lease.ts:60`）是这个包的实现；租约失效时内核会释放锁。

锁是内核对象，不是文件锁。POSIX 上是非阻塞的 `flock(2)`，锁在日志旁边的 `session.lock` 上（`LEASE_FILENAME`，`packages/session/session-persistence-sqlite/src/lease.ts:42`）；Windows 上是一个由该路径派生的命名内核信号量，不是文件句柄。后者的好处很实在：读者、搜索、删目录在锁持有期间照常进行。如果锁的是一个普通文件句柄，删目录会被挡住，读者也可能被迫排队。

POSIX 上锁的是 inode，不是路径。拿到锁之后还要回头核对锁住的那个 inode 是不是锁路径上的那个文件；不是就重来（`packages/session/session-persistence-sqlite/src/lease.ts:113`）。锁文件被删掉又重建过的话，新文件带的是新 inode，锁住一个已被 unlink 的孤儿 inode 证明不了任何事。这个核对把「路径还在」和「锁的是当前那个文件」分开，少了它，两个进程可能各自拿着一把看起来有效的锁。

还有一条刻意不做的事：没有过期时间。一个活着但卡死的持有者会一直持锁，直到它的进程退出。一个卡住的写者恢复之后如果被抢占了，它的续写会把日志写花。宁可阻塞，也不允许被抢占。锁文件永远不删。每个拿到的锁都属于一个已实体化或即将实体化的会话，留下的文件保持着后来者要核对的那个稳定 inode。「清理临时文件」这个直觉在这套实现里是错的。

一次 `append` 或 `flush` 在写句柄上 resolve 之后，在这之后开始的每一次读——无论在哪个句柄上，也无论通过 `stat` / `list`——都至少能看到那个前缀。与变更并发的读，除了「有效的连续前缀」之外没有任何顺序承诺。这条保证把「写完了」和「别人看得见」绑在一起，但不承诺并发读能看到一个完整的最新视图。

![句柄：append 与 flush 的差别](figs/dsh-storage-handle.svg)

租约的代价是可用性。一个卡死的写者会让同一个会话的后来者一直等，直到进程退出；没有超时，没有抢占。这个选择挡的是日志被写花，代价是运维要多一条「杀掉卡死进程」的路径。读句柄的只读错误从编译期挪到运行期，也是同一类取舍：少一层类型，换一次运行期拒绝。

### 3.4 批量删除的三种结局：不知道就说不知道

`deleteRecords` 是最能看出这套约定细致程度的地方。

正常结局：所有列出的记录都从可读状态消失，后端接受这一批之后才 resolve。拒绝时通常整批未应用。

不确定结局：无法建立或恢复批次状态的批量删除，以 `unknown-state` 拒绝。之后该 unit 的所有操作都以同一错误拒绝，直到 `close()` 释放它；关闭后的调用以 `closed` 拒绝。批量删除要么全成，要么全不成；但如果后端自己也不知道成没成，它不会假装知道，而是进入一个「这个 unit 现在不可用」的状态。

已落盘但调用方看到拒绝：`single` 布局在原子替换之后失败（比如目录 fsync 出错）时，新文件可能已经落在介质上，而调用方看到的是拒绝。这类情况的处理写得很具体：必须关闭后端及其领域，再重新打开以检查已存状态，然后决定是否重试。不能靠重试本身解决，因为可能已经删掉了。

![批量删除的三种结局](figs/dsh-storage-batch.svg)

三种结局里，最容易被写坏的是第三种。调用方看到拒绝，第一反应是重试；如果失败发生在原子替换之后，重试会面对一个已经变了的介质。这套实现把「重新打开检查」写进处理路径，而不是让调用方猜。代价是一次失败要多走一遍关闭与打开，恢复时间比一次重试长。

第一种和第二种的边界也值得说清楚。正常结局里，拒绝通常意味着整批未应用，调用方可以安全地重新提交。不确定结局里，后端连「整批未应用」都不敢保证，于是整个 unit 被隔离。这条隔离不是惩罚调用方，是在保护介质：状态不可知时继续写，可能把一份还能恢复的数据写得更坏。

## 四、不知道就报不知道

存储这一层的表面症状可以列成一张表。

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 三层分工 | 想知道「数据存在哪」要跨三个包 | 第一次排查存储问题 |
| append 不保证耐久 | 崩了丢最后一段 | 没 flush 就重启 |
| 批量删除可能半途 | 一批记录删了一半 | 逐记录布局的批次被中断 |
| unknown-state 之后 unit 不可用 | 一个坏批次让整个 unit 停摆 | 介质故障 |
| 换后端要重跑契约 | 新后端的坑在测试里才暴露 | 接入第三个后端 |
| 混代记录 | 老记录缺字段，读的时候要兜 | 升级领域版本 |
| 冷归档两段路径 | 归档后的事件要多走一次 IO | 长会话读取 |
| 租约跨进程 | 另一个进程抢不到写权 | 两个进程开同一个会话 |

其中「append 不保证耐久」是最容易被误用的一条。它看起来像普通的异步写接口，但它的 resolve 不承诺崩溃安全。代码里少一次 flush，就是一次潜在的丢日志。这条代价不会在日常运行里出现，只在一次断电或 kill 之后现形。

三处「不知道就承认不知道」的设计要记下来。批量删到一半，后端说得出成没成就整批处理，说不出就报 `unknown-state`，并把整个 unit 隔离。冷归档超限，不截断，直接不归档，返回 `undefined`。写租约卡死，没有过期时间，宁可一直阻塞也不抢占。三处的共同点是不用「看起来成功」的状态覆盖真实的不确定。

自己实现的时候最容易走的弯路恰恰相反：超时了给个空结果，失败了标记成完成，对方活着就一直等。这类系统在顺利时看不出差别，出事时才发现自己已经撒了三个不同的谎。

边界也要说清楚。这套机制适合「写下去之后还要能解释清楚」的数据：会话日志、工作区记录、设置。对于可以随时重建的投影缓存，逐记录布局和 `backup-and-skip` 是出口；对于根本不需要跨进程写权的数据，句柄与租约是纯成本。把租约套到一份缓存上，得到的不是安全，是一个卡死之后没人敢杀的锁。

还有一条边界是排障。三层分工让「数据存在哪」要跨三个包回答；冷归档让一段事件要多走一次 IO；换后端要重跑契约。这些代价在系统顺利时都看不见，只有在第一次排查存储问题、第一次读长会话、第一次接第三个后端时才咬人。

## 五、换后端要过同一批契约：三处扩展与一张故障注入表

「换后端不动调用方」不是靠约定，是靠同一批测试逼着两个实现对齐。JSON 与 SQLite 两个后端共用 `packages/storage/storage/tests/contract.ts`。写第三个后端时，先跑这批测试，你会立刻知道自己漏了哪几条：版本不匹配怎么拒、批量删除的语义、`unknown-state` 之后的行为，逐条都要对齐。后端之间允许有差别的地方只有介质的形状。

三个地方可以往外接，枢纽都不用动。

接一种新介质。照着契约条款做，先跑测试再接调用方。测试不过，说明你对某条语义的理解和后端约定不一致，这时候改实现比改调用方便宜。

接一种新数据形式。声明合并一个键，在 `apply` 里 `mount` 上去，`ctx.storage.<键>` 就有了。对枢纽来说，它只认「有一张可扩展的表，键由各包声明合并进来」这条规则，具体有哪些形式不在它的视野里，因此枢纽的代码一行都不用改。

接一种新领域。`defineDomain` 声明身份、版本与记录布局（`packages/storage/storage-domain/src/spec.ts:107`）。声明在模块加载时就体检，不合规当场抛错，而不是等到第一次打开才发现。

换到自己的项目，有三处要改。

把名字、语义、介质分开。名字层只做查找与注销，语义层只做领域声明与版本，介质层只做读写。三件事混在一个接口里，第一次换后端就会发现调用方到处都在假设介质。

把耐久做成显式入口。`append` 与 `flush` 分开，不要让 `append` 的 resolve 看起来像崩溃安全。每个必须扛住崩溃的写入点都要能指出它在哪里 flush。

把所有权收成单写者。句柄是唯一入口，租约把守跨进程写权。锁用内核对象，锁 inode 而不是路径，锁文件不删，不设过期。抄的时候要改的是打开入口与关闭入口，所有日志读写都必须经过句柄。

这一层的性质适合用故障注入来验，读代码只能确认一半。

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 句柄是唯一入口 | 绕过句柄直接按 id 写 | 没有这样的 API；所有路径都经句柄 |
| 单写者所有权 | 同一 id 打开第二个写句柄 | `SessionAlreadyOwnedError` |
| 读句柄不能写 | 在读句柄上 append | `SessionReadOnlyError` |
| append 不等于耐久 | append 后直接杀进程，不 flush | 最后一段可能丢，之前的在 |
| flush 之后一定在 | flush 后杀进程 | 全部在 |
| 跨句柄新鲜度 | 写句柄 append 后另开读句柄 | 读得到那个前缀 |
| 读不回退 | 同一个句柄连续读 | 后一次不早于前一次 |
| 批量删除全成全不成 | 批处理中途断电 | 整批应用或整批未应用 |
| unknown-state 隔离 | 制造一次无法恢复的批量删除 | 该 unit 之后所有操作同错，`close()` 后释放 |
| 版本策略 | 造一份旧版本记录再读 | 兼容版本读得出且不改写；不在集合里读作不存在 |
| 权威域拒绝坏记录 | 域里塞一条不合 schema 的记录 | 整个 open 以 `invalid-record` 拒绝 |
| 冷归档可读回 | 归档一段再读 | 内容一致，校验和能验 |

验证顺序也有讲究：先验耐久语义（append 与 flush 的差别），再验所有权（句柄与租约），最后验版本与降级。耐久语义错了会丢数据，其余错了最多是读不出来。两条建议做成自动化回归：append 后直接杀进程（不 flush），最后一段可能丢、之前的必须在；unknown-state 之后 unit 不可用，制造一次无法恢复的批量删除，确认该 unit 之后所有操作同错、`close()` 之后释放。第一条不自动化，就只能靠人肉记得「哪些地方必须 flush」，而这类知识在人脑子里活不过一次重构。

## 六、结语：不猜介质上发生了什么

这一层把「名字」「语义」「介质」分成三个角色，再把「耐久」从写入接口里单独拎出来。`ctx.storage` 只是一张名字到后端的表加一张可扩展的形式表，它不认识 JSON，也不认识 SQLite。所有介质知识留在后端，所有领域知识留在数据形式里。换后端因此变成一件只动配置的事。

存储层的取舍是不知道就报不知道。批量删除不知道成没成，就报 `unknown-state` 并隔离整个 unit；冷归档超限，就不归档，保留原数据；写租约卡死，就阻塞，不抢占。这些选择在顺利时完全看不出来，只有在一次断电、一次介质故障、一次进程卡死之后才现形。现形的时候，丢的已经是一段日志了。

如果你的存储层也在处理批量失败，有一个问题值得先回答：删除失败时，你报的是部分成功还是整体回滚？更进一步，你能区分「确定没做」和「不知道做没做」吗？这两种状态如果都表达成一个错误码，调用方就只能猜，而猜错的那一次，介质上已经少了一批记录。

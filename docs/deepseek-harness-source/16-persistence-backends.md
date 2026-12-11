---
title: 存储与后端
desc: DeepSeek Harness 源码手记第 16 篇：会话日志之外的持久化怎么组织——枢纽只管名字、数据形式只管语义、后端只管介质，以及句柄、租约与冷归档各自解决什么。
date: 2026-12-25
section: 源码手记
slug: persistence-backends
---

> **接哪条线**：第 03 篇讲会话日志，讲的是「事件怎么写进 JSONL」，那一侧是这套系统里最像教科书的机制：只追加、事件三域、成功与失败分开记。这一篇讲它的另一半：会话日志之外还有一堆东西要持久化——工作区记录、投影缓存、设置、会话列表——它们走的是另一条路。这条路的设计有一个很反直觉的地方：**枢纽不做 IO，数据形式不做介质，后端不做语义**。三个角色分得干干净净，分开之后才知道谁该负责什么、出了错该找谁。
>
> **读完能回答**：会话日志与其它持久化为什么是两条 seam；`ctx.storage` 为什么只是一张名字到后端的表；数据形式怎么在不改枢纽代码的前提下加新的一类；后端的三种结局里哪些是「不知道就承认不知道」；`append` 与 `flush` 的差别为什么决定了崩溃之后丢不丢日志；跨进程的单写者靠什么保证。
>
> **下一篇**：第 17 篇讲前端网关与信任边界。存下来的东西总要有办法送出去——这一篇讲浏览器怎么调到运行时，以及当运行时就跑在本机上时，谁有资格调它。

## 一、这一层解决什么问题：存储有两个 seam，不要混

第一件事是分清两条路。它们经常被混为一谈，因为都是「持久化」，但形状完全不同。

| | 会话日志 | 其他一切 |
| --- | --- | --- |
| 服务 | `ctx.sessionPersistence` | `ctx.storage` |
| 契约 | `SessionHandle` | `StorageBackend` + `StorageForms` |
| 交付的后端 | JSONL（产品自带）、SQLite | JSON、SQLite |
| 形状 | 只追加的事件日志 | 键值 / 领域表 |

**会话日志有自己的 seam**。它暴露 `create` / `open` / `stat` / `list`，**没有平行的持久化事件类型**——存下去的还是那些 `SessionEvent`，不另造一套。

**其余数据走存储 seam**。存储子系统持久保存一切不属于会话事件日志的数据。

这条区分不是洁癖。它决定了两件事：会话日志的写入路径可以极度优化（只追加、不覆盖、可回放），而其他数据的写入路径要通用（要能改、要能查、要能按版本读）。

## 二、词汇：存储这一层反复出现的五个词

存储这一层有五个词，各管一段（[术语表](/categories/deepseek-harness/glossary/)）。下面每条压成一句话，够用即可。

| 词 | 一句话 |
| --- | --- |
| 后端 | 拥有介质、提供可选操作组的一端 |
| 数据形式 | 一类数据的领域语义与版本声明；它自己不碰 IO |
| 领域 | 一个数据形式的声明：身份、版本、记录布局 |
| 句柄 | 通向已存储会话的一条打开通道，写租约把守的唯一入口 |
| 租约 | 跨进程的单写者凭据；锁住的是 inode，锁文件永不删 |


## 三、它怎么工作：从枢纽到后端，再到句柄

### 3.1 枢纽 ctx.storage：一张名字到后端的表

`Storage`（`packages/storage/storage/src/index.ts:47`）是汇合点，不是存储本体。

它做两件事。

#### 后端是一张表

`ctx.storage.backend` 是一张**名字 → 后端**的表。多个后端并排挂着，**哪个后端服务哪个消费方，由消费方自己的配置决定**（领域层的路由表），绝不是枢纽全局选一个。

`BackendRegistry.register(name, backend)`（`packages/storage/storage/src/registry.ts:25`）返回 disposer。重复名字、查找未知名字都抛 `StorageError`。

dispose 只注销名字——**拥有它的插件在注销之后自行关闭后端**。这个分工保证了「谁开的谁关」，不会出现一个后端被两个插件抢着关。

register 返回的 disposer 里有一处容易被忽略的守卫：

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

那个 `if` 不是多余的。插件的 disposer 可能被调用两次，也可能在注销之后名字又被新插件注册了；不比较身份的话，一个迟到的 disposer 会把**后来者**从表里删掉。挂载与卸载都带同样的守卫——`Storage.mount`（`packages/storage/storage/src/index.ts:60`）里也是这个形状。

:::key
**注册表里存的是身份，不是名字。**

名字是查找用的，身份是注销用的。这一层如果只存名字，「谁该把这一条删掉」就答不出来，于是所有人都能删，所有人也会误删。
:::

#### 数据形式挂在枢纽上

数据形式以一张**可合并扩展的键 map**挂载：`interface StorageForms {}`（`packages/storage/storage/src/index.ts:41`）。各包通过声明合并往这张 map 上加自己的形式。

这张 map 的关键是**它是可以被别的包声明合并的**。领域层往里合入 `domain: DomainFacility`，于是有了 `ctx.storage.domain`；别的包想加自己的形式，同样声明合并一个键，然后在 `apply` 里 `mount` 上去。

这条设计的价值在于**扩展不需要改枢纽**。枢纽自己不知道有哪些数据形式，它只知道「有一张可扩展的表，键由各包声明合并进来」。要加一种新形式，就写一个新包，让它声明合并一个键并挂载；枢纽的代码一行不动。

`mount(form, facility)` 是一个 effect，disposer 负责卸载；同一键第二次挂载抛 `duplicate-mount`。`form(form)` 解析已挂载的 facility，**拥有插件还没加载就抛 `form-not-mounted`**。

注释给了组合方一条明确指令：**据此安排插件顺序，而不是静默推迟**。静默推迟会让错误在很远的地方才暴露出来。

#### 一个防竞态的小设计

每个后端插件还发布一个**仅用于生命周期的服务键**：`storageBackendServiceKey(name)`（`packages/storage/storage/src/index.ts:26`）。数据形式提供方注入它，于是**自身的激活不会与后端的注册发生竞态**。

没有这个键，「数据形式加载时后端还没注册好」就是一个必然出现的时序问题。给它一个可依赖的服务键，问题从竞态变成依赖。

![枢纽、数据形式、后端：三个角色分开](figs/dsh-storage-hub.svg)

### 3.2 后端约定：拥有介质，提供可选的操作组

`StorageBackend`（`packages/storage/storage/src/backend.ts:17`）的注释很短，但每个字都是约束：

> 一个后端拥有恰好一个介质，并在所有 facet 之间共享它的生命周期；facet 是可选成员——**不能服务某类数据的后端直接省略它，解析会大声失败**。

`KvFacet`（`packages/storage/storage/src/backend.ts:30`）是当前唯一交付的操作组。它只有一个方法：`open(descriptor)`（`packages/storage/storage/src/backend.ts:43`），打开一个具名的 unit。

`KvUnitDescriptor`（`packages/storage/storage/src/backend.ts:47`）携带：名字、当前格式版本、可选的兼容版本、表名清单、以及**是否存在全局单例 slot**。

unit 名与表名必须匹配 `UNIT_NAME_RE`。这个正则要同时满足两个用途：能当文件名用，也能当 SQL 标识符片段用。一个正则同时约束两件事，比两套规则好。

#### 打开后的 unit 提供什么

`loadAll`、`putRecord`、`deleteRecord`、`deleteRecords`、`setGlobal`、`close`。

**unit 不对并发写入做串行化**——顺序由调用方负责。这是一条省事但诚实的约定：存储层不替应用层做排序决策。

**整文档与行存储调用在介质上是原子的**，而**逐记录批次在完成前中断时可能只应用一部分**。这条不对称很重要：单个 `putRecord` 不会写一半，一批 `deleteRecords` 会。

### 3.3 数据形式：领域是语义

`DomainSpec`（`packages/storage/storage-domain/src/spec.ts:35`）是一个领域的声明：身份、版本、记录布局。

**声明一次**。schema 用 zod 写，因此 `z.infer` 让消费方的类型不用重复声明一遍。`domainTable`（`packages/storage/storage-domain/src/spec.ts:91`）把一个 zod schema 包成表规格。

声明本身也要体检，而且体检发生在**模块加载时**，不是第一次打开时：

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

两条约束值得单独记：兼容版本必须**严格小于**当前版本（否则「兼容」就没有意义）；全局单例的 schema **不许接受 `null`**。

后者看起来奇怪，注释解释了原因：后端把全局单例存成不透明的 JSON，用 `null` 当「从来没写过」的哨兵。所以一个允许 `null` 的全局单例，在重新打开时会被**悄悄退回 `initial`**——存进去的 `null` 和没存过看起来一模一样。

领域层合并 `domain: DomainFacility`，所以 `ctx.storage.domain` 与 `ctx.storageDomain` 是同一个对象。

领域是**后端约定的唯一 Consumer**，也是其他一切使用的类型化 API。产品包**绝不直接触碰后端**。

领域运行时的写序是这一层最要紧的细节，注释写在模块头（`packages/storage/storage-domain/src/domain.ts:1`）：

> 读是从内存同步读的；每一次写都排在**每域一条写链**上，**先等后端耐久**，再改内存，然后发 `domain/changed`。

这个次序解决的是一个具体的分叉风险：如果先改内存再等耐久，后端拒绝时内存已经变了，读到的状态和介质上的状态就对不上。现在改成先耐久，**后端拒绝了内存就原样不动**，读与介质不分叉。

只有一种例外：后端报 `unknown-state`。那时它自己也说不准介质上是什么，于是**整个域被隔离**——读和后续的写都以同一个错误拒绝，直到关掉。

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

**第一，链尾用 `noop` 兜住。** `this.chain = result.then(noop, noop)`——失败的那一环不会把后面的环带崩。一次写失败，后面排队的写照常跑。

**第二，隔离是向前传播的。** `this.failure` 一旦被记上，**连在它之前排队的任务也会被拒**（`run` 的第一行就查 `this.failure`）。理由很实在：后端说「我不知道介质上是什么」，那么在它之后跑的写就无从判断该不该继续——既然状态不可知，再写一次只会更糟。

这不是「重试三次」能解决的故障。它是一个**明确的终止状态**。

这条分工带来一个直接的好处：换后端不动调用方。JSON 后端与 SQLite 后端共用同一份契约测试套件（`packages/storage/storage/tests/contract.ts`），每个后端都要跑过同一批条款。

#### 布局的两种

`layout` 有两个值：

- `single`（默认）：整个 unit 存成一份文档。
- `per-record`：每条记录一份独立文档，用于**记录大、稀疏、或可以单独丢弃**的 unit——投影缓存就是这一类。

逐记录布局做**逐记录版本检查**；行存储对两种布局都保留 unit 级的版本。

#### 变更事件

领域变更通过 `domain/changed`（`packages/storage/storage-domain/src/events.ts:46`）通知，载荷是 `DomainChanged`（`packages/storage/storage-domain/src/events.ts:11`）。

### 3.4 版本策略：三个数字管三件事

领域声明里有三个版本相关的字段，它们管的是三件不同的事。

#### 当前版本

`version` 是当前格式版本。读的时候按所选布局强制检查。

#### 兼容版本

`compatibleVersions` 列出一批**旧版本号**，它们的存储记录**当前的记录 schema 也接受**。

这个保证由声明领域的所有者背书：典型做法是把旧记录缺的那些字段声明成可选。

读的时候直接接受这些版本，**不改写已存数据**；写的时候盖上当前版本号，**不动没碰过的记录**。

所以当前 schema 必须能接受**混代记录**——即使 unit 上盖着当前版本的戳。这是这条策略的真实代价。

#### 逐记录版本

`per-record` 文档的版本在接受集合之外时，**读作不存在**。

这个选择和 `single` 布局不同：`single` 布局的介质版本不在当前版本与已声明兼容版本内时，拒绝并报 `version-mismatch`；`per-record` 则是「读不到就当没有」。

为什么不同？因为 `per-record` 的单元定义就是「每条记录可以单独丢弃」。一条版本不对的记录，语义上就是不存在。

#### 读不懂的记录怎么办

领域声明里还有一个字段决定 `open` 遇到不合 schema 的已存表记录时怎么办：

- 缺省（默认）：**整个 open 拒绝**，报 `invalid-record`。这是权威数据的正确选择。
- `'backup-and-skip'`：给那些「一条坏记录不该拖垮整个域」的域用。

这是一个**逐领域的选择**，不是全局策略。

![版本策略：三个数字管三件事](figs/dsh-storage-version.svg)

### 3.5 会话日志的另一半：句柄与租约

这一节回到会话日志。第 03 篇讲的是事件怎么组织；这一节讲**它们怎么落到介质上**。

#### 句柄是唯一入口

`SessionHandle`（`packages/storage/storage/src/index.ts` 之外，在持久化 seam 的类型里）是**通向已存储会话的一条打开通道**。

每一次日志读写都经由句柄流动，**绝不经过按 id 寻址的服务方法**。理由写在注释里：句柄是**跨进程写租约把守的唯一入口**。

句柄有四条性质值得记住：

- **`read` 从不回退**。它不会观察到比之前一次读更旧的状态。
- **写句柄读得到自己的追加**。一个写句柄读自己刚追加的内容。
- **`close()` 是唯一的拆除**。幂等、异步、**刻意不可取消**。`Symbol.asyncDispose` 委托给它。
- **已关闭句柄上的任何操作都以 `SessionHandleClosedError` 拒绝**。

#### 两种句柄，一种类型

这一节之前还有一句该记的：**每一次日志读写都经由句柄流动**。这不是风格偏好，而是**唯一能把「单写者所有权」这条规则落到执行上的办法**——如果存在一条按 id 寻址的旁路，那条旁路就绕过了所有权检查。

一种句柄类型同时服务读与写。

一种句柄类型同时服务读与写。在读句柄上做修改是运行时的 `SessionReadOnlyError`，**而不是类型层面的拆分**。

这个选择省掉了整套泛型与双类型，代价是错误从编译期挪到了运行期。

#### append 与 flush 的差别

这是持久化里最要紧的一条语义。

**`append` 是尽力而为**：resolve 意味着这一批已被接受、已排序、并且在本后端实例上对读可见——**但不承诺扛得住崩溃**。后端可以在 append 背后缓冲或批量写物理。

**`flush` 是耐久屏障**：resolve 意味着**每一个被确认过的 append 都已持久化**，并且这个会话对其他进程已经实体化。

一句注释把选择权交回调用方：**必须扛住崩溃的地方就 flush**；如果后端的 `append` 本身在 resolve 时就已经落盘，`flush` 就退化成「需要时才实体化」。

![句柄：append 与 flush 的差别](figs/dsh-storage-handle.svg)

#### 单写者所有权与租约

进程内的单写者所有权使得：在已有活跃持有者时，第二次 `open(id, 'write')` 以 `SessionAlreadyOwnedError` 拒绝。

跨进程靠**写租约**。`SessionWriteLease`（`packages/session/session-persistence-sqlite/src/lease.ts:60`）是这个包的实现；租约失效时内核会释放锁。

租约的实现有两个细节值得记住。

**第一，锁是内核对象，不是文件锁。** POSIX 上是非阻塞的 `flock(2)`，锁在日志旁边的 `session.lock` 上（`LEASE_FILENAME`，`packages/session/session-persistence-sqlite/src/lease.ts:42`）；Windows 上是一个由该路径派生的**命名内核信号量**，不是文件句柄。后者的好处很实在：读者、搜索、删目录在锁持有期间照常进行。

**第二，POSIX 上锁的是 inode，不是路径。** 所以拿到锁之后还要回头核对锁住的那个 inode 是不是锁路径上的那个文件；不是就重来（`packages/session/session-persistence-sqlite/src/lease.ts:113`）。因为锁文件被删掉又重建过的话，新文件带的是新 inode，**锁住一个已被 unlink 的孤儿 inode 证明不了任何事**。

还有一条**刻意不做**的事：**没有过期时间**。一个活着但卡死的持有者会一直持锁，直到它的进程退出。理由写得很直白：一个卡住的写者恢复之后如果被抢占了，它的续写会把日志写花——**宁可阻塞，也不允许被 expropriate**。

:::note
锁文件**永远不删**。

每个拿到的锁都属于一个已实体化或即将实体化的会话，留下的文件保持着后来者要核对的那个稳定 inode。「清理临时文件」这个直觉在这套实现里是错的。
:::

#### 新鲜度的跨句柄保证

一次 `append` 或 `flush` 在写句柄上 resolve 之后，**在这之后开始**的每一次读——无论在哪个句柄上，也无论通过 `stat` / `list`——都至少能看到那个前缀。

与变更并发的读，除了「有效的连续前缀」之外没有任何顺序承诺。

#### 实体化可以推迟

已创建的会话**自 `create` 完成之刻起**就能在本进程内被观察到，而**后端可以把物理实体化推迟**到第一次 `append` 或 `flush`。

其他进程只能看到已实体化的会话——**一个在崩溃前从未实体化的会话等于从未存在**。这一句把「创建」和「持久」区分开：创建是内存事实，持久是介质事实。

### 3.6 SQLite 后端：schema、冷归档与迁移

`SqliteSessionPersistence`（`packages/session/session-persistence-sqlite/src/persistence.ts:47`）实现持久化服务，`create`（`packages/session/session-persistence-sqlite/src/persistence.ts:192`）与 `open`（`packages/session/session-persistence-sqlite/src/persistence.ts:202`）是它的两个入口。

#### schema 版本与迁移

`SCHEMA_VERSION = 3`（`packages/session/session-persistence-sqlite/src/schema.ts:8`）。这是一个会变的数字，所以必然有迁移。

`LegacySessionMigration`（`packages/session/session-persistence-sqlite/src/migration.ts:14`）负责从旧的 JSONL 形态迁过来。它暴露的类型 `JsonlBackend` 只挑了旧后端的一小部分能力（`stat`、`hasStoredJsonl`、`prepare`、`list`）——**迁移只需要读，不需要能写**。

#### 冷归档：日志搬出主库

`EVENT_CODEC_COLD = 254`（`packages/session/session-persistence-sqlite/src/cold.ts:19`）是一个特殊的事件编码，表示「这一段已经搬走了」。

`archiveSession(directory, header, inheritedCount, ...)`（`packages/session/session-persistence-sqlite/src/cold.ts:52`）把一段会话归档到目录里，`readArchive(directory, locator, signal)`（`packages/session/session-persistence-sqlite/src/cold.ts:103`）再把它读回来。

归档记录本身很小：一个 uuid（`archive`）、一个 sha256、一个字节数（`ColdArchive`，`packages/session/session-persistence-sqlite/src/cold.ts:34`）。**内容不进库，进的是一个指针加一个校验和。**

归档文件本身是**压缩过的整段 JSONL**：`archiveSession`（`packages/session/session-persistence-sqlite/src/cold.ts:52`）把 header 与事件流拼成一个 JSONL 文本，用 Zstandard 压成 `.jsonl.zst`，写的时候先写 `.tmp` 再发布成正式文件。

压缩不是可有可无的。有一个硬上限：`MAX_ARCHIVE_BYTES = 256 * 1024 * 1024`（`packages/session/session-persistence-sqlite/src/cold.ts:22`），压缩后还留 1 MiB 的余量给帧头。**超了就不归档**，函数返回 `undefined`，调用方保留原来的数据而不是截断。

事件数也要对得上：`count !== eventCount` 就返回 `undefined`。宁可这一段不搬走，也不要搬走一份条数对不上的档案。

读回来的时候做两件事：按 sha256 校验（数据库在放掉内联载荷之前就把校验和钉住了），以及解压时带上同样的字节上限，防止一个坏包撑爆内存。

日志无限增长是这个机制存在的理由：主库只留活跃的部分，冷的部分搬到便宜的地方，事件流里留一个「这里有归档」的标记。

![冷归档：日志搬出主库](figs/dsh-storage-cold.svg)

#### 两个存储后端不是一回事

`JsonStorageBackend`（`packages/storage/storage-json/src/index.ts:39`）为每个 unit **原子地重新发布一份人类可读文件**（`writeAtomic`，`packages/storage/storage-json/src/atomic.ts:24`）。

`SqliteStorageBackend`（`packages/storage/storage-sqlite/src/index.ts:57`）在**单个数据库里每行存一份文档**，用于频繁更新的数据。`SqliteKvUnit`（`packages/storage/storage-sqlite/src/unit.ts:28`）是它的 unit 实现。

分工很清楚：**要人看、要能直接编辑、要能进 git 的用 JSON；要频繁改、要素引的用 SQLite。**

两个后端连**契约测试**都是同一份（`packages/storage/storage/tests/contract.ts`）。后端之间允许有差别的地方只有一处：介质的形状。其余每一条——版本不匹配怎么拒、批量删除的语义、`unknown-state` 之后的行为——都必须逐字一致。

这也是「换后端不动调用方」这句话的兑现方式：不是靠约定，是靠同一批测试逼着两个实现对齐。写第三个后端时，先跑这批测试，你会立刻知道自己漏了哪几条。


## 四、哪些地方故意不降级：批量删除的三种结局

`deleteRecords` 是最能看出这套约定细致程度的地方。

**正常结局**：所有列出的记录都从可读状态消失，后端接受这一批之后才 resolve。拒绝时通常**整批未应用**。

**不确定结局**：无法建立或恢复批次状态的批量删除，以 `unknown-state` 拒绝。之后**该 unit 的所有操作都以同一错误拒绝**，直到 `close()` 释放它；关闭后的调用以 `closed` 拒绝。

这是最要紧的一处设计。批量删除**要么全成，要么全不成**——但如果后端自己也不知道成没成，它不会假装知道，而是进入一个「这个 unit 现在不可用」的状态。

![批量删除的三种结局](figs/dsh-storage-batch.svg)

**已落盘但调用方看到拒绝**：`single` 布局在原子替换之后失败（比如目录 fsync 出错）时，新文件可能已经落在介质上，而调用方看到的是拒绝。

这类情况的处理写得很具体：**必须关闭后端及其领域，再重新打开以检查已存状态，然后决定是否重试**。不能靠重试本身解决，因为可能已经删掉了。

## 五、代价：存储这一层的表面症状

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

其中「append 不保证耐久」是最容易被误用的一条：它看起来像普通的异步写接口，但它的 resolve **不承诺崩溃安全**。代码里少一次 flush，就是一次潜在的丢日志。

:::warn
三处「不知道就承认不知道」的设计要记下来：

- **批量删到一半**：后端说得出成没成就整批处理，说不出就报 `unknown-state`，并把整个 unit 隔离。
- **冷归档超限**：不截断，直接不归档，返回 `undefined`。
- **写租约卡死**：没有过期时间，宁可一直阻塞也不抢占。

这三处的共同点是**不用「看起来成功」的状态覆盖真实的不确定**。自己实现的时候最容易走的弯路恰恰相反——超时了给个空结果、失败了标记成完成、对方活着就一直等。这类系统在顺利时看不出差别，出事时才发现自己已经撒了三个不同的谎。
:::

## 六、怎么验证：耐久、所有权与版本各验一遍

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

验证顺序：先验**耐久语义**（append 与 flush 的差别），再验**所有权**（句柄与租约），最后验**版本与降级**。耐久语义错了会丢数据，其余错了最多是读不出来。

两条建议做成自动化回归：

- **append 后直接杀进程**（不 flush）：最后一段可能丢，之前的必须在。这条是这一层唯一真正会丢数据的路径。
- **unknown-state 之后 unit 不可用**：制造一次无法恢复的批量删除，确认该 unit 之后所有操作同错、`close()` 之后释放。

第一条不自动化，就只能靠人肉记得「哪些地方必须 flush」——而这类知识在人脑子里活不过一次重构。

## 七、还能接什么：换后端要过同一批契约

后端这一层留了三处可以往外接的地方。

**接一种新介质。** JSON 与 SQLite 两个实现共用同一批契约条款（`packages/storage/storage/tests/contract.ts`）。写第三个后端时照着这批条款做，立刻就知道自己漏了哪几条——版本不匹配怎么拒、批量删除的语义、`unknown-state` 之后的行为，逐条都要对齐。

**接一种新数据形式。** 声明合并一个键，在 `apply` 里 `mount` 上去，`ctx.storage.<键>` 就有了。对枢纽来说，它只认「有一张可扩展的表，键由各包声明合并进来」这条规则，具体有哪些形式不在它的视野里，因此枢纽的代码一行都不用改。

**接一种新领域。** `defineDomain` 声明身份、版本与记录布局（`packages/storage/storage-domain/src/spec.ts:107`）。声明在模块加载时就体检，不合规当场抛错，而不是等到第一次打开才发现。

三处的共同点是**新东西从外面进来，枢纽不动**。这正是「枢纽不做 IO」这条分工换来的好处：加能力时不用碰枢纽，也不用碰别的领域。

## 自检清单

- [ ] 你的持久化有几种形状？是都塞进一个日志，还是分了 seam？
- [ ] 你的写入接口 resolve 之后，崩溃能不能保住这一段？
- [ ] 有没有一条显式的 flush 路径，还是全靠 append 的副作用？
- [ ] 两个进程能同时打开同一个会话吗？写权归谁？
- [ ] 你的读会回退吗？另一个句柄上的新数据读得到吗？
- [ ] 批量操作中途失败，你的系统知道成没成吗？
- [ ] 你的存储抽象有没有把「名字」「语义」「介质」三件事分开？
- [ ] 换后端的时候，你的调用方需要改吗？
- [ ] 领域版本升级之后，老记录你读得了吗？混代记录你的 schema 扛得住吗？
- [ ] 一条坏记录该不该拖垮整个域，这个决定是逐域定的还是全局定的？
- [ ] 你的日志会无限增长吗？搬走的那部分怎么找回来？

## 小结

这一层做的就两件事：把「名字」「语义」「介质」分成三个角色各管一段，再把「耐久」这件事从写入接口里单独拎出来。

最值得学的地方是**枢纽不做 IO**。`ctx.storage` 只是一张名字到后端的表加一张可扩展的形式表，它不认识 JSON，也不认识 SQLite。所有介质知识都留在后端，所有领域知识都留在数据形式里。这条分工让「换后端」变成一件只动配置的事。

最贵的地方在**耐久性是显式的**。`append` 不承诺扛得住崩溃，`flush` 才承诺；批量删除可能半途；写租约宁可阻塞也不抢占。这些约定在顺利时完全看不出来，只有在一次断电之后才现形——而现形的时候，丢的已经是一段日志了。

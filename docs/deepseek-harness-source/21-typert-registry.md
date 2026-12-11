---
title: 注册表：生成物的运行时户口本
desc: DeepSeek Harness 源码手记第 21 篇：Typert 注册表怎么把生成产物原子地收进运行时、怎么在插件卸载时精确撤销、为什么 lookup 声明活得更久，以及资源提取规则的那道暗门。
date: 2026-12-30
section: 源码手记
slug: typert-registry
---

> **接哪条线**：第 20 篇讲协议层的词汇表，这一篇讲这些词汇在运行时**被谁保管**。保管它们的是一个注册表：`packages/typert/registry/`，两个源文件、不到一千行。它不定义任何类型，也不生成 schema——它只做两件事：把生成出来的产物收进运行时，以及在收的人不在了的时候把它们准确地还回去。
>
> **读完能回答**：一次注册为什么必须是原子的，半落地为什么是最糟的状态；撤销为什么靠对象身份比较而不是按 key 删；lookup 声明为什么比它的 provider 活得更久，而 Context 声明不用；`hasSeen` 这个只增不减的历史挡住了哪一次降级。
>
> **下一篇**：第 22 篇讲装载器——产物是怎么被找到的。这一篇讲收进去之后怎么保管，第 22 篇讲怎么把产物从磁盘搬进这一层的收件箱。

## 一、这一层解决什么问题：生成物进运行时难在哪

先说清问题。

第 19 篇那套生成器产出三样东西：每个包的反射模型、每个包的 Zod schema 工厂、以及 Host 侧的调用描述符。这些产物要在**运行期**被找到、被查询、被撤销。

难点有三个，一个比一个不显然。

**第一，撤销必须精确。**

产物不是一次性挂上去就完事的。插件会热插拔：包卸载了、配置改了、开发时改一行代码重载了。卸载时要把这个包贡献的东西撤掉，**而且不能撤掉别人的**。

如果撤销的实现是「按 key 删」，那么两个包贡献了同一个 key 时，后挂上去的那个卸载，会把先挂的那个也带走。这在开发时表现为「我明明没动 A，A 怎么不见了」。

**第二，注册必须原子。**

一个包贡献的东西是**一揽子**的：schema、反射、调用描述符。如果其中一项冲突了，整揽都不该落地。

半落地是最糟的状态：schema 在了但描述符没在，网关派发时找到描述符、找不到 schema，于是「这个端点存在但校验不了」。而这种状态在日志里几乎看不出来。

**第三，有些东西不该跟着卸载。**

这是最不显然的一条。

想象一个 lookup provider：它把「Agent 对象」映射到「agentId 字符串」。这个 provider 是个插件，会被卸载。但**「这个参数是身份不是普通值」这条声明**，是业务包的类型决定的，不该跟着 provider 一起消失。

如果它消失了，第 19 篇讲过的那个故障就会发生：SRC 弱解析把 `agentId: "xxx"` 当成一个普通字符串业务对象接受——一个静默的类型混淆。

所以注册表必须能区分两件事：**这个 provider 现在活着吗**（会变），和**这条 wire 声明是什么**（不变）。

## 二、词汇：注册表的七张表

服务、effect、lookup、资源各有一张表；完整版在[术语表](/categories/deepseek-harness/glossary/)。

| 词 | 一句话 |
| --- | --- |
| 服务 | 可注册、可撤销的能力单元；`ctx.typert` 就是这样一个服务 |
| effect | 登记在 ctx 上、随 fiber 一起撤销的一段注册；注册与撤销在同一个 effect 里成对出现 |
| 调用描述符 | 一个方法被开放之后本地反射出来的全部信息；注册表按 endpoint 索引它们 |
| lookup | Host 对象在 wire 上的一层身份；声明与 provider 分开存放 |
| 资源 | 一次调用碰到的、可以被授权的东西；注册表保管它的默认提取规则 |
| 降级 | 缺少某个可选能力时换一条更弱的路继续；见过严格定义的端点不许退回宽松路径 |

这七张表分三组：装产物的（schemas、packages）、装调用的（local、remotes）、装边界的（lookups、contexts、resources）。

`TypertRegistry` 是个 Cordis 服务，服务键是 `typert`（`packages/typert/registry/src/service.ts:508`）。它内部有六个存储：

| 子注册表 | 存什么 | 访问入口 |
| --- | --- | --- |
| `schemas` | schema 工厂与已物化的实例 | `ctx.typert.get/resolve/list` |
| `packages` | 每个包每个 face 的反射模型 | `ctx.typert.getPackage/listPackages` |
| `localStore` | 当前环境的调用描述符 | `ctx.typert.local` |
| `remoteStore` | 消费方选定的 Remote 贡献 | `ctx.typert.remotes` |
| `lookupStore` | Host 对象 lookup 的 provider 与声明 | `ctx.typert.lookups` |
| `contextStore` | Host 与 Client 的 Context 适配器 | `ctx.typert.contexts` |
| `resourceStore` | 资源种类的默认提取规则 | `ctx.typert.resources` |

严格说是七个——`schemas` 与 `packages` 是两个平级的 Map，加五个 store。

![七个存储与它们的访问入口](figs/dsh-typert-registry-stores.svg)

每个 store 都有三样共同的东西：一个 `Map`、一个 `ChangeSource`、一个 `view(ctx)` 方法。

`view(ctx)` 返回的是一个**受 ctx 约束的视图**——它把 `ctx` 绑定进注册与订阅操作，所以调用方不需要自己传 ctx。这是第 01 篇讲过的 Cordis 服务模式在这套代码里的落法。

### 2.1 两种 Remote 注册

`local` 与 `remotes` 装的东西不同。

`ctx.typert.local` 装的是**当前环境**的调用定义——由 loader 从挂载的包里注册进来。它只有读接口（`get`/`hasSeen`/`list`/`subscribe`），**没有 register**。

`ctx.typert.remotes` 装的是**消费方选定**的 Remote 贡献——离线集成场景下，一个已经建立了连接但没挂载实际 Service 的环境，仍然需要知道有哪些 Remote 方法可用。

两者的底层都是 `DescriptorStore`，区别只在 `kind` 字段：

```ts
// packages/typert/registry/src/service.ts:111
class DescriptorStore {
  private readonly entries = new Map<string, DescriptorEntry>()
  private readonly ids = new Map<string, DescriptorEntry>()
  private readonly history = new Set<string>()
```

三个 Map 承担三件事：`entries` 按 endpoint 索引，`ids` 按生成 id 索引，`history` 记「这个 endpoint 曾经存在过」。

`history` 是最特别的一个。它**只加不删**：

```ts
// packages/typert/registry/src/service.ts:147
this.history.add(endpoint)
```

撤销时只从 `entries` 与 `ids` 里删，`history` 不动。所以 `hasSeen()` 在端点被撤销之后仍然返回 `true`：

```ts
// packages/typert/registry/src/service.ts:174
return this.history.has(endpoint)
```

**这个设计的用途是防止降级。** 严格定义见过的端点，即使后来撤销了，也不允许退回到「无描述符的源码兜底」那条路。网关那边的 `collectSrcClaims` 扫活的服务类找 `@Remote` 标记——如果一个端点曾经有过严格定义，那么在严格定义撤销之后继续用宽松路径兜底，就是一次静默的类型降级。

`history` 让这种情况能被挡住。

### 2.2 schema 是惰性的，而且只有 schema 实例被缓存

`ctx.typert.get(key)`、`resolve(key)`、`list(filter)` 读 schema。key 的形状是 `<package>#<name>`。

**注册时不会物化 schema。** 注册进去的是工厂：

```ts
// packages/typert/registry/src/types.ts:75
export interface TypertSchemaFactory {
  readonly name: string
  /** Materialize and return the process-realm schema on first use. */
  readonly create: () => z.ZodType
}
```

物化发生在第一次读取：

```ts
// packages/typert/registry/src/service.ts:710
function materializeSchema(record: TypertSchemaFactoryRecord): TypertSchemaRecord {
  const schema = record.value ??= record.create()
```

`record.value` 是可选字段，第一次物化后被写回，之后复用同一实例。这条很重要：**同一进程里，同一个 schema 只有一份实例**。Zod schema 带内部状态，重复物化会让引用比较失效。

`resolve()` 与 `get()` 的区别在错误信息上。`resolve()` 给三种不同的情况三种不同的错误：

| 情况 | 错误 |
| --- | --- |
| key 格式不对 | `invalid schema key "…" — expected "<package>#<name>"`（`packages/typert/registry/src/service.ts:612`） |
| 包在，但没贡献这个 schema | `package "…" is registered but contributes no schema named "…"`（`packages/typert/registry/src/service.ts:617`） |
| 包根本不在 | `package "…" has no registered contribution`（`packages/typert/registry/src/service.ts:621`） |

![resolve 的三种错误](figs/dsh-typert-registry-resolve.svg)

三种分开是刻意的。「包在但没这个 schema」和「包不在」是完全不同的运维状况——前者说明生成物不完整，后者说明包没挂上。

而 `toJSONSchema()` **不缓存**：

```ts
// packages/typert/registry/src/service.ts:657
toJSONSchema(key: string, params?: z.core.ToJSONSchemaParams): z.core.JSONSchema.BaseSchema {
  return z.toJSONSchema(this.resolve(key).schema, params)
}
```

每次调用重新投影。为什么？JSON Schema 投影可以有参数（`params`），缓存的话就得按参数分组缓存。而它通常只在「要把这个 schema 投影给模型看」时才调用——那是一次性用途，不值得占缓存。

## 三、它怎么工作：原子注册与 lookup 的两层

### 3.1 原子注册：先验后写

#### 先验后写

`register(contribution)` 的结构是**先全验，后全写**：

```ts
// packages/typert/registry/src/service.ts:568
register(contribution: TypertContribution): TypertDisposer {
  const packageRecord = this.validatePackage(contribution)
  const schemaRecords = this.validateSchemas(contribution)
  const invocations = contribution.invocations
  this.localStore.validate(invocations)
  const owner = {}
  const { schemas, packages, localStore } = this
  return this.ctx.effect(function* () {
    packages.set(packageRecord.key, packageRecord)
    for (const record of schemaRecords) schemas.set(record.key, record)
    localStore.commit(owner, invocations)
```

![注册是一次原子提交](figs/dsh-typert-registry-atomic.svg)

三个校验器全部跑完，才开 `ctx.effect`。**校验器抛错时，`ctx.effect` 根本没被打开过**——所以没有任何状态被改变。

这就是「原子」的准确含义：**失败时状态停在校验之前，一行都没写。**

校验的内容：

- `validatePackage`（`packages/typert/registry/src/service.ts:661`）——包名与 face 组合键不能重复
- `validateSchemas`（`packages/typert/registry/src/service.ts:679`）——schema 键不能重复，且批次内部也不能重复
- `localStore.validate`（`packages/typert/registry/src/service.ts:124`）——endpoint 与调用 id 不能重复，且不能撞上已有的

四种重复身份，各自的报错点：

| 重复的东西 | 报错位置 |
| --- | --- |
| `<package>#<face>` | `packages/typert/registry/src/service.ts:669` |
| `<package>#<name>` | `packages/typert/registry/src/service.ts:689` |
| `<namespace>/<method>` | `packages/typert/registry/src/service.ts:131` |
| 调用 id | `packages/typert/registry/src/service.ts:134` |

**报错全部发生在 owner 边界上。** 每个 store 的注册都开自己的 `ctx.effect`，重复检查在 effect 打开之前做，所以冲突是在「谁拥有这个操作」这个边界上失败的，不是在「先到先得」的手气上。

#### 撤销靠身份比较，不靠 key

撤销的代码看着朴素，但每个 store 都有一处相同的手法：

```ts
// packages/typert/registry/src/service.ts:581
if (packages.get(packageRecord.key) === packageRecord) packages.delete(packageRecord.key)
```

**比较的是对象身份，不是 key。** 只有当 Map 里存的那个对象**就是**我当初放进去的那一个，才删。

为什么？因为 key 可能已经被别人占了。设想：包 A 注册了 endpoint `goal/create`，A 卸载，A 的撤销函数跑掉——如果这期间有别的包注册了同名 endpoint，按 key 删就会删掉别人的。

用身份比较，A 的撤销发现「现在这个位置上的不是我的东西」，就跳过。

同样的手法出现在 `DescriptorStore.withdraw`：

```ts
// packages/typert/registry/src/service.ts:160
if (entry?.owner !== owner) continue
```

每个条目都带一个 `owner` 对象，撤销时比对 owner。owner 是注册时随手造的一个空对象（`packages/typert/registry/src/service.ts:574`）——它的唯一作用就是当身份令牌。

这套「唯一 owner」的约定在所有 store 里是同一套写法，源码注释也标了：

> duplicate registration is rejected, so this effect remains the key's unique owner.

**重复注册被拒绝**这件事，是后面这个假设成立的前提。这也是为什么重复检查必须在 effect 打开之前做——否则两个注册者都认为自己能撤销。

#### 变更事件：观察者抛错不会打断广播

每个 store 有一个 `ChangeSource`：

```ts
// packages/typert/registry/src/service.ts:100
emit(change: TypertRegistryChange): void {
  for (const listener of [...this.listeners]) {
    try {
      listener(change)
    } catch (error) {
      this.report(change, error)
    }
  }
}
```

三处细节：

**第一，遍历的是快照。** `[...this.listeners]` 而不是直接遍历 Set。观察者可以在回调里退订自己——如果遍历的是活 Set，这会出问题。

**第二，异常被捕获并上报。** 一个抛错的观察者不会打断后面的观察者，也不会让 emit 抛出。

**第三，上报方式是两条 warn 日志：**

```ts
// packages/typert/registry/src/service.ts:519
ctx.logger.warn(`typert: ${change.kind} observer for "${change.key}" failed`)
ctx.logger.warn(error)
```

![变更事件的六个来源](figs/dsh-typert-registry-changes.svg)

变更事件的类型是：

```ts
// packages/typert/protocol/src/types.ts:725
export interface TypertRegistryChange {
  readonly kind: 'local' | 'remote' | 'lookup' | 'host-context' | 'client-context' | 'resource'
  readonly key: string
}
```

六种 kind 对应六个子注册表。

订阅本身也是 fiber 作用域的：

```ts
// packages/typert/registry/src/service.ts:92
subscribe(ctx: Context, listener: TypertRegistryListener): TypertDisposer {
  const { listeners } = this
  return ctx.effect(function* () {
    listeners.add(listener)
    yield () => { listeners.delete(listener) }
  }, 'typert registry subscription')
}
```

**订阅者不需要自己退订**——它的 fiber 一卸载，effect 的 disposer 就跑，把监听器摘掉。这是第 01 篇那套「可回滚注册」的标准用法。

### 3.2 lookup 与 Context 的两层寿命

#### lookup 有两层，Context 只有一层

第 19 篇讲过同一条规则的两个方向：lookup 那边留着声明，Context 这边整条删掉。

现在能看清代码层面的原因了。`LookupStore` 有三个 Map：

```ts
// packages/typert/registry/src/service.ts:220
class LookupStore {
  private readonly providers = new Map<string, ProviderEntry<TypertLookupProvider>>()
  private readonly resolvers = new Map<string, ProviderEntry<LookupResolverEntry>>()
  private readonly definitions = new Map<string, TypertLookupDefinition>()
```

`definitions` 是**第三个**，而且它**从不删除**。

注册时两样都写：

```ts
// packages/typert/registry/src/service.ts:317
return ctx.effect(function* () {
  definitions.set(key, definition)
  providers.set(key, entry)
  changes.emit({ kind: 'lookup', key })
  yield () => {
    if (providers.get(key) !== entry) return
    providers.delete(key)
    changes.emit({ kind: 'lookup', key })
  }
```

**disposer 只删 `providers`。`definitions` 留在原地。**

而 `ContextStore` 只有两个 Map（hosts、clients）加一个 resolvers，**没有 definitions**：

```ts
// packages/typert/registry/src/service.ts:342
class ContextStore {
  private readonly hosts = new Map<string, ProviderEntry<TypertHostContextAdapter>>()
  private readonly hostResolvers = new Map<string, ProviderEntry<HostContextResolverEntry>>()
  private readonly clients = new Map<string, ProviderEntry<TypertClientContextAdapter>>()
```

它的 disposer 把整个条目删掉：

```ts
// packages/typert/registry/src/service.ts:438
table.delete(key)
```

连 `wire`、`wireTypeSymbol`、`resource` 一起没了。

![lookup 与 Context 的两层与一层](figs/dsh-typert-lookup-lifetime.svg)

**为什么这个差别是对的？**

lookup 声明回答的是「**这个字段在类型上是什么**」——它由业务包的类型决定，属于业务包，不属于 provider。provider 只是「现在谁能解析它」的答案。

Context 声明回答的是「**这个作用域身份怎么找到活的 Context**」——wire 字段名与类型符号都由适配器自己拥有。适配器没了，声明就没有意义了。

第 20 篇讲协议层时说过，Context 声明的 wire identity 由 Host adapter 自己拥有，所以不需要保留层。这里是它的代码对应。

#### 声明不能中途改

lookup 的定义被单独存一份，是为了让「同一 key 改声明」这件事能被检测：

```ts
// packages/typert/registry/src/service.ts:311
throw new Error(`typert: lookup "${key}" changed its wire declaration during this registry lifetime`)
```

判定靠 `lookupDefinitionEquals`（`packages/typert/registry/src/service.ts:334`），比四个字段：`parameter`、`wire`、`hostTypeSymbol`、`wireTypeSymbol`。

**注册表生命周期内，一个 key 的 wire 声明不可变。** 哪怕 provider 已经卸载了、key 现在是空的，重新注册一个 wire 字段不同的 provider 也会被拒。

这条规则的必要性：注册表里可能已经有一份产物是按旧声明生成的（`.d.ts`、schema、客户端的调用代码）。中途改声明会让那些产物与运行时对不上——而它们是**已经编译进别的包的静态文件**，注册表管不着。

所以注册表只能自己拒绝。

#### configure 与 register 是两件事

`ctx.typert.lookups` 有两个写入口：

- `register(key, provider)`——装一个完整的 provider，包含声明
- `configure(key, resolver)`——只替换解析策略，声明不动

`configure` 的实现把 resolver 单独存：

```ts
// packages/typert/registry/src/service.ts:269
private configure<Host, Wire>(...)
```

读的时候才把两者组合：

```ts
// packages/typert/registry/src/service.ts:253
const provider = this.providers.get(key)?.provider
if (provider === undefined) return undefined
const resolver = this.resolvers.get(key)?.provider
if (resolver === undefined) return provider
return {
  parameter: provider.parameter,
  wire: provider.wire,
  ...provider.resource === undefined ? {} : { resource: provider.resource },
  hostTypeSymbol: provider.hostTypeSymbol,
  wireTypeSymbol: provider.wireTypeSymbol,
  resolve: id => resolver.resolve(id),
}
```

**注意这个组合是读时发生的，不是写时。** `register` 存的是原始 provider，`configure` 存的是 resolver，`get` 时才合成一个「解析时用 resolver、声明用 provider」的对象。

这个分层让「换一个查找策略」不需要重新声明 wire 形状——组合包可以替换默认策略，而业务包的类型声明一个字都不用改。

`ContextStore` 的 `configureHost` 是同一套思路。

#### resource 声明是可选的

`TypertLookupProvider` 上的 `resource` 字段（`packages/typert/protocol/src/types.ts:654`）回答的是另一件事：这条 wire 身份算哪一类资源。`TypertHostContextAdapter` 也有（`packages/typert/protocol/src/types.ts:688`）。

**这两个字段都是可选的。** 组合时是条件展开：

```ts
// packages/typert/registry/src/service.ts:262
...provider.resource === undefined ? {} : { resource: provider.resource },
```

展开而不是直接写 `resource: provider.resource`，是因为 `resource` 的类型依赖 `TypertResourceMap` 的声明合并——在这个包里它是空的，类型是 `never`。源码里那行 lint 豁免注释解释了：

> domain packages merge resource kinds into TypertResourceMap.

**协议包自己不知道有哪些资源种类**，它只提供机制。知道种类的是业务包——它们往 `TypertResourceMap` 里合并声明。


## 四、哪些地方故意不降级：五处刻意的收窄

### 4.1 五处不肯退让的设计

#### 资源规则：同时给 field 和 resolve 不会报错

资源提取规则的登记有两条路：`{ field }` 或 `{ resolve }`。

登记时的判定：

```ts
// packages/typert/registry/src/service.ts:477
const resolve = declaration.resolve
const field = declaration.field
let provider: TypertResourceDeclaration
if (resolve !== undefined) {
  provider = { resolve }
} else if (field !== undefined) {
  validateWireName('resource field', field)
  provider = { field }
} else {
  throw new Error(`typert: resource kind "${kind}" declares neither a field nor a resolve function`)
}
```

**两个都给，不报错**——`resolve` 优先，`field` 被静默丢弃。

「不能同时给」这条是**类型层**的规则（协议包里 `TypertResourceDeclaration` 的两个分支是互斥的），不是运行时的保证。运行时只是「resolve 优先」。

**一个都不给会报错。** 这一条有运行时检查，因为「什么都不给」意味着这类资源的身份永远解析不出来——那等于让所有这类调用都静默落到 `global` 上。

#### 资源种类叫 global 是非法的

```ts
// packages/typert/registry/src/service.ts:471
if (kind === GLOBAL_RESOURCE_KIND) {
  throw new Error(`typert: resource kind "${GLOBAL_RESOURCE_KIND}" is reserved for the built-in global resource`)
}
```

`global` 是内置的无身份资源。**领域不能声明自己的资源种类叫这个名字**——否则「无身份」这个语义就被覆盖了。

而这条规则的缺失会造成什么？第 20 篇讲过：访问控制**从不检查被遗漏的资源**，遗漏的资源按 `global` 处理。如果一个领域能声明一个叫 `global` 的资源种类，那它就能「假装」自己是无身份的——policy 对它的判定会走 global 分支。

#### resource 字段的 wire 名要合法

`{ field }` 那条路上有 `validateWireName('resource field', field)`（`packages/typert/registry/src/service.ts:483`）。

wire 字段名是**直接在参数表里按名字查的**——它必须是参数表里的某个 wire 名。所以它得符合 wire 名的规则（不能是保留字、不能有非法字符）。这一条挡住的是「配了一个根本不存在的字段名」这种配置错误：它会在登记时就失败，而不是等到某次调用时静默读出 `undefined`。

#### 同一 key 重复配置 resolver 会报错

`configure` 有自己的重复检查：

```ts
// packages/typert/registry/src/service.ts:275
if (this.resolvers.has(key)) throw new Error(`typert: lookup "${key}" resolver is already configured`)
```

而 `register` 的重复检查是 `this.providers.has(key)`（`packages/typert/registry/src/service.ts:302`）。

**两个检查是分开的**，因为 `providers` 与 `resolvers` 是两个 Map。所以「注册了 provider 又 configure 了 resolver」是合法的——那正是 `configure` 的用途。

#### Client 侧适配器不需要声明

`registerClient` 只校验 key：

```ts
// packages/typert/registry/src/service.ts:417
private registerClient<Wire>(ctx: Context, key: K, adapter: TypertClientContextAdapter<Wire>): TypertDisposer {
  validateSegment('Context key', key)
  return this.registerProvider(ctx, this.clients, 'client-context', key, adapter)
}
```

没有 wire 名校验，没有类型符号校验。**因为 Client 适配器不定义 wire 形状**——它只做双向映射：读一个活 Context 的身份、把 wire 身份解回 Context。

Host 适配器要校验 wire 名与类型符号（`packages/typert/registry/src/service.ts:410`），因为它**参与 strict 生成**——那两样要写进生成的描述符里。


## 五、代价：七张表的九笔账

| 机制 | 代价 | 什么时候开始咬人 |
| --- | --- | --- |
| 原子注册 | 一次坏贡献让整批失败 | 一个包里有一处 schema 冲突 |
| 撤销靠身份比较 | 每个 store 都要维护 owner 令牌 | 自己写新 store 时忘了这层保护 |
| lookup 声明永久保留 | 声明改了不能重注册 | 热重载时想换一个 wire 字段名 |
| `hasSeen` 只增不减 | 撤销过的端点永久不可降级 | 想临时撤销严格定义再用宽松路径 |
| schema 惰性物化 | 第一个读它的人承担构造成本 | 冷启动时一次性物化很多 schema |
| JSON Schema 不缓存 | 每次投影都要重算 | 高频投影同一个 schema 时 |
| 资源规则不校验「同时给」 | `field` 被静默丢弃 | 配了 `resolve` 又想留 `field` |
| 资源规则不校验「field 存在」 | 只校验名字合法 | 配了一个参数表里没有的字段名 |
| 一个都不给才报错 | 「配错」与「没配」表现不同 | 想临时禁用某类资源的提取 |
| `global` 名字被保留 | 领域不能自定义无身份资源 | 想声明一个叫 global 的资源种类 |

有两笔账特别值得说。

**第一笔：lookup 声明永久保留的代价。**

`definitions` 只增不减，意味着**注册表生命周期内，一个 lookup key 的 wire 形状是冻结的**。

这在正常运行时没问题——wire 形状本来就是编译期定死的。但**热重载**会撞上：改了业务包里 `TypertLookup` 的 wire 字段名，重载后新的 provider 想注册，发现旧声明还在，且与新的不一致——直接抛错。

这个报错是**正确**的（上一节的论证：已经编译进别的包的静态文件管不着），但它的表现是「热重载失败」而不是「热重载后行为不一致」。后者危险得多。

**第二笔：`hasSeen` 的单向性。**

`history` 只增不减。它的用途是防降级——严格定义见过的端点不许退回宽松路径。

但它没有反向：一旦某个 endpoint 进了 `history`，**这个进程里它就再也回不到「无严格定义」的状态**。哪怕那个严格定义来自一个后来被卸载的、临时的开发插件。

后果是：开发时临时挂一个带 `@Remote` 的插件、调用一次、卸载——那个端点从此不能降级了。生产环境与开发环境的这个端点行为会不同。

## 六、怎么验证：注册表的八条故障注入

### 6.1 注册表的八条注入

#### 验证「注册是原子的」

构造一个贡献，让其中一项冲突：

```ts
const bad = { ...good, schemas: [good.schemas[0], conflictingSchema] }
```

期望现象：**抛错，而且注册表里什么都没多**。验证方式是注册之后再查一遍 `ctx.typert.list()`，条目数与注册前一致。

关键是查「状态停在哪」——不是「报了什么错」，而是「半个东西有没有落地」。

#### 验证「撤销不伤别人」

```ts
const disposeA = ctx.typert.register(contributionA)
// 注册一个 endpoint 相同但 id 不同的贡献？不行——重复会被拒
```

换个做法：注册 A，卸载 A，**在 A 的 disposer 跑之前**让 B 挂上同一个 key（需要先让 A 的注册失效再让 B 注册）。

更直接的验证：注册 A → 卸载 A → 查 `ctx.typert.local.get(endpoint)`，期望 `undefined`；再注册 B → 卸载 B → 查，期望仍然 `undefined`。

#### 验证「lookup 声明活得更久」

```ts
// 1. 注册 lookup provider
const dispose = ctx.typert.lookups.register('agent', provider)
// 2. 卸载
await dispose()
// 3. 查声明
ctx.typert.lookups.definitions()   // 期望：还有 agent 的声明
ctx.typert.lookups.keys()          // 期望：空
```

对照实验：注册一个 Host Context adapter → 卸载 → `ctx.typert.contexts.getHost(key)`，期望 `undefined`。

#### 验证「声明改了会被拒」

```ts
ctx.typert.lookups.register('agent', provider)   // wire: 'agentId'
await dispose()
// 再注册一个 wire: 'agentId2' 的 provider
```

注册失败，错误消息是 `changed its wire declaration during this registry lifetime`。

#### 验证「schema 是惰性的」

注册一个贡献，**不读**它的 schema，然后检查 factory 有没有被调用过。可以在 `create()` 里放一个计数器。

期望现象：计数为 0。读一次 `ctx.typert.get(key)` 之后，计数为 1；再读一次，仍为 1。

#### 验证「重复配置 resolver 会报错」

```ts
ctx.typert.lookups.configure('agent', resolverA)
ctx.typert.lookups.configure('agent', resolverB)
```

期望现象：第二次抛 `resolver is already configured`。

#### 验证「global 是保留名」

```ts
ctx.typert.resources.register('global', { field: 'id' })
```

登记失败：`resource kind "global" is reserved for the built-in global resource`。

#### 验证「观察者抛错不打断广播」

```ts
ctx.typert.local.subscribe(() => { throw new Error('boom') })
let reached = false
ctx.typert.local.subscribe(() => { reached = true })
ctx.typert.register(contribution)
```

期望现象：`reached` 是 `true`，而日志里有两条 warn。**注册本身不失败。**


## 七、还能接什么：注册表与 loader、网关的关系

### 7.1 注册表与 loader、生成器、网关的关系

#### 与 loader 的关系

loader 是注册表的主要写入方。第 22 篇会细讲。

#### 与生成器的关系

生成器产出的 `./typert` 产物里有一个 `TYPERT` 导出，它的形状就是 `TypertContribution`（`packages/typert/registry/src/types.ts:82`）：

```ts
export interface TypertContribution {
  readonly package: string
  readonly face: TypertFace
  readonly schemas: readonly TypertSchemaFactory[]
  readonly model: TypertPackageModel
  /** Host invocation definitions, empty when the package exports no Remote methods. */
  readonly invocations: readonly InvocationDescriptor[]
}
```

**注册表不定义这个形状，它消费这个形状。**

#### 与网关的关系

网关从 `ctx.typert.local` 读调用描述符，从 `ctx.typert.lookups` 读 provider，从 `ctx.typert.contexts` 读适配器，从 `ctx.typert.resources` 读资源规则。

**网关是注册表的读者，不是它的写入方。** 注册表自己不发起任何网络调用——上游 README 里那句「注册和查询都不会打开连接」是准确的。

#### 与 Cordis 的关系

注册表是第 01 篇那套模式的标准应用：它 extends `Service`，所有写入都走 `ctx.effect`，所有撤销都由 effect 的 disposer 负责。

`ctx.effect` 的第二个参数是调试用的名字：

```ts
// packages/typert/registry/src/service.ts:588
}, 'typert.register()')
```

以及更具体的那些：

```ts
// packages/typert/registry/src/service.ts:327
}, `typert.lookups.register(${JSON.stringify(key)})`)
```

**把 key 写进 effect 名字里**，在 Cordis 的插件树里就能直接看出是哪个 lookup 的注册。这在排查「谁注册了这个」时省事。

### 7.2 这套注册表还能接什么

#### 加一个自己的子注册表

写一个新的 store 类，遵循三条约定：

1. 用 `ctx.effect` 包裹写入，disposer 做撤销
2. 撤销时用身份比较而不是按 key 删
3. 重复检查在 effect 打开之前做

然后在 `TypertRegistry` 里挂一个 `view(ctx)`。

#### 换掉默认查找策略

`configure(key, resolver)` 替换解析逻辑，声明不动。组合包可以用它覆盖某个 lookup 的默认查找方式，而业务包的类型声明一个字都不用改。

#### 加一种资源种类

分两步。第一步在业务包那边：往 `TypertResourceMap` 合并声明 `TypertResource<Id>`（第 20 篇讲这个声明）。第二步在这里：拥有该种类的领域在 `ctx.typert.resources` 登记提取规则。

规则可以是 `{ field: 'sessionId' }`（按 wire 参数名取），也可以是 `{ resolve: ({ args }) => ... }`（自己从参数表里推）。

登记 `global` 会抛错——它是内置的无身份资源，领域不能占这个名。

#### 这套注册表的适用边界

注册表**不跨进程共享**。上游 README 明确说了：「注册表状态归所属 Context 与进程所有，不跨进程共享」。

所以它不适合做「跨进程的服务发现」。它管的是**本进程内**「生成物 ↔ 运行时」这一层。

而且它**不做 TypeScript 分析，也不生成 schema**。这两件事都在生成器那边。这里的角色只是保管。


## 自检清单

- [ ] 你的注册表，一次贡献里的多项是原子落地的，还是可能落一半？
- [ ] 撤销是按 key 删的，还是按身份比对？两个包贡献同一个 key 时会怎样？
- [ ] 重复注册在哪一步被拒——在写入之前还是之后？
- [ ] 你的注册表有没有「见过就不再忘记」的历史？它挡住了什么降级？
- [ ] schema 是注册时物化还是首次读取时物化？同一个 schema 会不会有多个实例？
- [ ] 你的 JSON Schema 投影缓存了吗？参数不同的时候缓存会怎样？
- [ ] lookup 声明与 provider 的存活期一样吗？该留的留下了吗？
- [ ] 资源提取规则配错时（两个都不给 / 给了不存在的字段名），是报错还是静默？
- [ ] 有没有保留名被领域占用了？
- [ ] 观察者抛错时，广播会不会断？

## 小结

这一层做的就两件事：**把生成物原子地收进运行时**，以及**在收的人不在了的时候，把它们准确地还回去**。

最值得学的地方是**「撤销靠身份比较」这条朴素但关键的约定**。按 key 删是最自然的写法，也是错的——它会让后卸载的包带走先注册的那个。每份条目带一个 owner 令牌，撤销时比对 owner 而不是比对 key，配合「重复注册被拒绝」这个前提，让「谁撤销谁的那份」成为结构性保证而不是约定俗成。

另一个值得学的是**lookup 声明与 provider 存活的错位**。`LookupStore` 多出一个从不删除的 `definitions` Map，让「这个字段在类型上是什么」与「现在谁能解析它」分成两件事。这不是冗余存储，是一条类型安全边界——没有它，一次插件卸载就会把一个身份字段静默降级成普通字符串。

最贵的地方在**几处单向性与单向承诺**。lookup 声明永久保留，注册表生命周期内不可改；`hasSeen` 只增不减，一个端点见过就再也回不到宽松路径。这两条都在防降级，都正确，代价是**开发态与生产态可能不一致**——开发时临时挂的插件一旦调过一次，就永久改变了那个端点的行为。这类差异在顺利时完全看不出来，只在「同一段代码在两个环境跑出不同结果」时才现形，而现形时没有人会想到是注册表的历史在起作用。

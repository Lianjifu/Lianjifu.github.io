---
title: 注册表：生成物的运行时户口本
desc: DeepSeek Harness 源码手记第 21 篇：Typert 注册表怎么把生成产物原子地收进运行时、怎么在插件卸载时精确撤销、为什么 lookup 声明活得更久，以及资源提取规则的那道暗门。
date: 2026-12-30
section: 源码手记
slug: typert-registry
---

生成物进运行时的难点不在生成，而在保管。第 19 篇的生成器把 TypeScript 类型编成反射模型、Zod 工厂与调用描述符，这些文件落到磁盘之后，要在运行期被找到、被查询、被撤销。撤销尤其麻烦：插件会热插拔，包卸载了要把这个包贡献的东西摘掉，而且不能碰别人的。一个 key 被两个包先后贡献过，按 key 删就会连带删掉先注册的那份。

第二个难点是原子。一个包贡献的是一揽子东西，schema、反射模型、调用描述符捆在一起。其中一项冲突，整批都不该落地。半落地最糟：schema 在了、描述符没在，网关派发时找得到描述符、找不到 schema，端点存在却校验不了，日志里几乎看不出来。

第三个难点最不显然。有些声明不该跟着 provider 一起消失。lookup 把 Host 对象映射成 wire 上的身份，provider 是个会卸载的插件，但「这个字段是身份、不是普通字符串」这条声明由业务包的类型决定，比 provider 活得久。声明一并抹掉，SRC 弱解析会把 `agentId: "xxx"` 当普通字符串收下，类型混淆静默发生。

`packages/typert/registry/` 两个源文件、不到一千行，专门回答这三个问题。它不定义任何类型，也不生成 schema，只做保管：把生成物原子地收进运行时，在收的人不在了的时候准确还回去。它是生成物在运行期的户口本，loader 往里写，网关从里读。

这一篇追一条贡献的完整路径：从 loader 调用 `ctx.typert.register()` 进去，经过三个校验器、一个 `ctx.effect`、若干张 Map，再走一次网关查找与一次卸载撤销。失败路径写得比成功路径细，因为半落地、错删、声明丢失都发生在失败那一步。产物怎么被找到是下一篇的事，这里停在注册表边界。

## 一、注册表是 typert 服务，七张表各管一段

注册表在 Cordis 树里是一个普通服务。`TypertRegistry` extends `Service`，服务键是 `typert`（`packages/typert/registry/src/service.ts:508`），所有写入都走 `ctx.effect`，所有撤销都由 effect 的 disposer 负责。这是第 01 篇那套可回滚注册的标准应用，注册表没有另造一套生命周期。

它内部不是一张表，而是七张：

| 子注册表 | 存什么 | 访问入口 |
| --- | --- | --- |
| `schemas` | schema 工厂与已物化的实例 | `ctx.typert.get/resolve/list` |
| `packages` | 每个包每个 face 的反射模型 | `ctx.typert.getPackage/listPackages` |
| `localStore` | 当前环境的调用描述符 | `ctx.typert.local` |
| `remoteStore` | 消费方选定的 Remote 贡献 | `ctx.typert.remotes` |
| `lookupStore` | Host 对象 lookup 的 provider 与声明 | `ctx.typert.lookups` |
| `contextStore` | Host 与 Client 的 Context 适配器 | `ctx.typert.contexts` |
| `resourceStore` | 资源种类的默认提取规则 | `ctx.typert.resources` |

严格说是七个，`schemas` 与 `packages` 是两个平级的 Map，加五个 store。七张表分三组：装产物的 `schemas`、`packages`，装调用的 `local`、`remotes`，装边界的 `lookups`、`contexts`、`resources`。

每个 store 都有三样共同的东西：一个 `Map`、一个 `ChangeSource`、一个 `view(ctx)` 方法。`view(ctx)` 返回受 ctx 约束的视图，把 ctx 绑定进注册和订阅，调用方不用自己传。第 01 篇的服务模式落到这里就是这个形状。

![七个存储与它们的访问入口](figs/dsh-typert-registry-stores.svg)

`local` 与 `remotes` 装的东西不同。`ctx.typert.local` 是当前环境的调用定义，由 loader 从挂载的包里注册进来，只有读接口 `get`/`hasSeen`/`list`/`subscribe`，没有 register。`ctx.typert.remotes` 是消费方选定的 Remote 贡献：离线集成时，一个建立了连接但没挂载实际 Service 的环境，仍然要知道有哪些 Remote 方法可用。两者底层都是 `DescriptorStore`，区别只在 `kind` 字段。

```ts
// packages/typert/registry/src/service.ts:111
class DescriptorStore {
  private readonly entries = new Map<string, DescriptorEntry>()
  private readonly ids = new Map<string, DescriptorEntry>()
  private readonly history = new Set<string>()
```

三个 Map 各管一件事：`entries` 按 endpoint 索引，`ids` 按生成 id 索引，`history` 记这个 endpoint 曾经存在过。

`history` 只加不删：

```ts
// packages/typert/registry/src/service.ts:147
this.history.add(endpoint)
```

撤销时只从 `entries` 与 `ids` 删，`history` 不动，所以 `hasSeen()` 在端点撤销之后仍然返回 `true`：

```ts
// packages/typert/registry/src/service.ts:174
return this.history.has(endpoint)
```

这个设计的用途是防降级。严格定义见过的端点，后来撤销了，也不许退回「无描述符的源码兜底」。网关那边的 `collectSrcClaims` 扫活的服务类找 `@Remote` 标记；一个端点曾经有过严格定义，严格定义撤销之后继续走宽松路径，就是一次静默的类型降级。`history` 让这种回退被挡住。

注册表与上下游的分工很窄。loader 是主要写入方，第 22 篇细讲。生成器产出的 `./typert` 里有一个 `TYPERT` 导出，形状就是 `TypertContribution`（`packages/typert/registry/src/types.ts:82`）：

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

注册表不定义这个形状，只消费。网关是它的读者：从 `local` 读调用描述符，从 `lookups` 读 provider，从 `contexts` 读适配器，从 `resources` 读资源规则。注册表自己不发起网络调用，上游 README 里「注册和查询都不会打开连接」那句话是准确的。它也不跨进程共享，状态归所属 Context 与进程所有，做不了跨进程的服务发现。

## 二、注册全验后写，查找分三种错，卸载只认自己的对象

### 2.1 注册：三个校验器跑完，才开 effect

一条贡献进注册表的第一站是 `register(contribution)`（`packages/typert/registry/src/service.ts:568`）。函数体先跑三个校验器，再打开 `ctx.effect`：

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

三个校验器全部跑完，才进 effect。校验器抛错时 effect 根本没打开，于是没有任何状态被改变。这就是原子在这里的准确含义：失败时状态停在校验之前，一行都没写。

校验的内容：`validatePackage`（`packages/typert/registry/src/service.ts:661`）检查包名与 face 的组合键不重复；`validateSchemas`（`packages/typert/registry/src/service.ts:679`）检查 schema 键不重复，批次内部也不重复；`localStore.validate`（`packages/typert/registry/src/service.ts:124`）检查 endpoint 与调用 id 不重复，且不撞已有条目。

提交之后，每个 store 的 `ChangeSource` 把变更广播出去。广播遍历的是监听器快照：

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

快照让观察者能在回调里退订自己。单个观察者抛错不会打断后面的观察者，也不会让 `emit` 抛出，注册本身照常成功。错误上报是两条 warn 日志（`packages/typert/registry/src/service.ts:519`）：

```ts
// packages/typert/registry/src/service.ts:519
ctx.logger.warn(`typert: ${change.kind} observer for "${change.key}" failed`)
ctx.logger.warn(error)
```

变更事件的形状是六种 kind 对应六个子注册表（`packages/typert/protocol/src/types.ts:725`）：

```ts
// packages/typert/protocol/src/types.ts:725
export interface TypertRegistryChange {
  readonly kind: 'local' | 'remote' | 'lookup' | 'host-context' | 'client-context' | 'resource'
  readonly key: string
}
```

![变更事件的六个来源](figs/dsh-typert-registry-changes.svg)

订阅本身也是 fiber 作用域的（`packages/typert/registry/src/service.ts:92`）：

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

订阅者不用自己退订，fiber 一卸载 disposer 就跑。`register` 的 effect 名字是 `'typert.register()'`：

```ts
// packages/typert/registry/src/service.ts:588
}, 'typert.register()')
```

lookup 的 effect 名字把 key 拼进去：

```ts
// packages/typert/registry/src/service.ts:327
}, `typert.lookups.register(${JSON.stringify(key)})`)
```

排查谁注册了这个，effect 名字比堆栈有用。

### 2.2 查找：命中、没贡献、包不在

一次调用进来，网关先认 endpoint。`ctx.typert.local.get(endpoint)` 要么返回 `DescriptorEntry`，要么返回 `undefined`。它不抛错，因为网关下一步可以用 `hasSeen(endpoint)` 区分「从来没见过」与「见过但已经撤销」。后者意味着这个端点曾经有过严格定义，不能退回源码兜底。

schema 的查找走另一条路。`ctx.typert.get(key)`、`resolve(key)`、`list(filter)` 读 schema，key 的形状是 `<package>#<name>`。`resolve()` 把三种情况分成三种错误，放到 3.4 展开。

lookup 与 Context 的查找发生在解析参数时。`ctx.typert.lookups.get(key)` 读 provider，`ctx.typert.contexts.getHost(key)` 读 Host 适配器，`ctx.typert.resources` 读资源提取规则。网关是这些表的读者，它不写。

### 2.3 卸载：identity 不符就跳过

disposer 跑起来时，每个 store 做同一件事：确认当前位置上的对象就是自己当初放进去的那一个，再删。

```ts
// packages/typert/registry/src/service.ts:581
if (packages.get(packageRecord.key) === packageRecord) packages.delete(packageRecord.key)
```

`DescriptorStore.withdraw` 比对的是 owner：

```ts
// packages/typert/registry/src/service.ts:160
if (entry?.owner !== owner) continue
```

owner 是注册时随手造的一个空对象（`packages/typert/registry/src/service.ts:574`），唯一作用是当身份令牌。这套写法在所有 store 里一致，源码注释写得很直接：duplicate registration is rejected, so this effect remains the key's unique owner.

卸载之后，`history` 还在，`definitions` 也还在。前者让 `hasSeen` 继续返回 `true`，后者让 lookup 的 wire 声明不随 provider 消失。两处保留都是刻意的，代价放在第四章。

## 三、原子、身份、两层寿命、惰性物化

原子注册挡的是半落地，身份比较挡的是错删，两层寿命挡的是声明丢失，惰性物化挡的是重复构造。四个机制各处理一类故障，下面逐个拆开。

### 3.1 原子注册：四种重复身份都在 owner 边界上失败

半落地为什么难查，先把它具体化。假设注册不是先全验后全写，而是边写边验：`packages.set` 和 `schemas.set` 已经跑了，轮到 `localStore.commit` 时发现 endpoint 撞了。这时候包记录和 schema 都在，只有调用描述符没进去。网关按 endpoint 找不到描述符，但 schema 查询能查到；或者反过来，描述符进去了、schema 没进去，网关认领了端点，校验时才发现没有 schema。两种半落地都不会在注册时抛错，只会在某次调用时表现成「这个端点存在但用不了」。

四种重复身份，各自在校验器里报错：

| 重复的东西 | 报错位置 |
| --- | --- |
| `<package>#<face>` | `packages/typert/registry/src/service.ts:669` |
| `<package>#<name>` | `packages/typert/registry/src/service.ts:689` |
| `<namespace>/<method>` | `packages/typert/registry/src/service.ts:131` |
| 调用 id | `packages/typert/registry/src/service.ts:134` |

报错全部发生在 owner 边界上。每个 store 的注册都开自己的 `ctx.effect`，重复检查在 effect 打开之前做，所以冲突是在「谁拥有这个操作」这个边界上失败的，不是在「先到先得」的手气上。先到的那个没被写进去，后到的那个也没写，两边都干净。

代价是一次坏贡献让整批失败。一个包里有一处 schema 冲突，包里本来能用的方法也一起进不来。这个代价是选出来的：让整批失败，故障停在注册那一刻；让半批成功，故障漂到某次调用里。

### 3.2 身份比较：先拒绝重复，才有唯一 owner

按 key 删是最自然的写法，也是错的。key 可能已经被别人占了：包 A 注册了 endpoint `goal/create`，A 的 disposer 在一次热重载里晚跑了一会儿，这期间新一代替换上去的同名 endpoint 已经写进了 `entries`。A 的撤销如果按 key 删，删掉的就是新那一代的东西。用身份比较，A 的 disposer 发现「现在这个位置上的不是我的对象」，直接跳过。

owner 令牌的作用就是这个。注册时造一个空对象，条目上带着它；撤销时比 `owner`，不是比 key。对比两处写法，`packages` 比的是整个 `packageRecord` 对象，`DescriptorStore` 比的是 `entry.owner`，本质相同：认对象，不认名字。

这套保证有一个前提：重复注册必须被拒绝。两个注册者都写进了同一个 key，却都认为自己拥有撤销权，身份比较就失效了。所以重复检查必须在 effect 打开之前做，不能放在写入之后。顺序反了，唯一 owner 的假设就不成立。

代价是每个 store 都要维护 owner 令牌，自己写新 store 时忘了这一层，保护就没了。这类遗漏不会让测试变红，只会在一次重叠卸载时表现为「我明明没动 A，A 怎么不见了」。

### 3.3 lookup 有两层寿命，Context 只有一层

`LookupStore` 有三个 Map，比另外几个 store 多一个：

```ts
// packages/typert/registry/src/service.ts:220
class LookupStore {
  private readonly providers = new Map<string, ProviderEntry<TypertLookupProvider>>()
  private readonly resolvers = new Map<string, ProviderEntry<LookupResolverEntry>>()
  private readonly definitions = new Map<string, TypertLookupDefinition>()
```

`definitions` 是第三个，而且从不删除。注册时两样都写：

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

disposer 只删 `providers`，`definitions` 留在原地。

`ContextStore` 只有两个 Map 加一个 resolvers，没有 definitions：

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

这个差别是对的。lookup 声明回答「这个字段在类型上是什么」，由业务包的类型决定，属于业务包，不属于 provider；provider 只是「现在谁能解析它」的答案。Context 声明回答「这个作用域身份怎么找到活的 Context」，wire 字段名与类型符号都由适配器自己拥有。适配器没了，声明就没有意义。

声明被单独存一份，还为了检测中途改声明：

```ts
// packages/typert/registry/src/service.ts:311
throw new Error(`typert: lookup "${key}" changed its wire declaration during this registry lifetime`)
```

判定靠 `lookupDefinitionEquals`（`packages/typert/registry/src/service.ts:334`），比四个字段：`parameter`、`wire`、`hostTypeSymbol`、`wireTypeSymbol`。注册表生命周期内，一个 key 的 wire 声明不可变。哪怕 provider 已经卸载、key 现在是空的，重新注册一个 wire 字段不同的 provider 也会被拒。理由在注册表之外：别的包里可能已经有按旧声明生成的 `.d.ts`、schema 和客户端调用代码，那些是编译进静态文件的，注册表管不着，只能自己拒绝。

lookup 有两个写入口。`register(key, provider)` 装完整 provider，带声明；`configure(key, resolver)` 只替换解析策略，声明不动。`configure` 把 resolver 单独存：

```ts
// packages/typert/registry/src/service.ts:269
private configure<Host, Wire>(...)
```

读的时候才组合：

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

组合发生在读时，不是写时。`register` 存原始 provider，`configure` 存 resolver，`get` 才合成一个「解析用 resolver、声明用 provider」的对象。换一种查找策略不需要重新声明 wire 形状，组合包可以替换默认策略，业务包的类型声明一个字不用改。`ContextStore` 的 `configureHost` 是同一套思路。

`TypertLookupProvider` 上的 `resource` 字段（`packages/typert/protocol/src/types.ts:654`）回答这条 wire 身份算哪一类资源，`TypertHostContextAdapter` 也有同样一个字段（`packages/typert/protocol/src/types.ts:688`）。它在组合时条件展开：

```ts
// packages/typert/registry/src/service.ts:262
...provider.resource === undefined ? {} : { resource: provider.resource },
```

展开而不是直接写 `resource: provider.resource`，是因为 `resource` 的类型依赖 `TypertResourceMap` 的声明合并。在这个包里它是空的，类型是 `never`。源码那行 lint 豁免注释说明了原因：domain packages merge resource kinds into TypertResourceMap. 协议包自己不知道有哪些资源种类，只提供机制；知道种类的是业务包，它们往 `TypertResourceMap` 里合并声明。

### 3.4 schema 第一次查才物化，JSON Schema 不缓存

注册时不会物化 schema，注册进去的是工厂：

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

`record.value` 是可选字段，第一次物化后写回，之后复用同一实例。同一进程里同一个 schema 只有一份实例。Zod schema 带内部状态，重复物化会让引用比较失效，所以这个缓存不是性能优化，是正确性要求。

`resolve()` 与 `get()` 的区别在错误信息上。`resolve()` 给三种情况三种错误：

| 情况 | 错误 |
| --- | --- |
| key 格式不对 | `invalid schema key "…" — expected "<package>#<name>"`（`packages/typert/registry/src/service.ts:612`） |
| 包在，但没贡献这个 schema | `package "…" is registered but contributes no schema named "…"`（`packages/typert/registry/src/service.ts:617`） |
| 包根本不在 | `package "…" has no registered contribution`（`packages/typert/registry/src/service.ts:621`） |

![resolve 的三种错误](figs/dsh-typert-registry-resolve.svg)

三种分开是刻意的。「包在但没这个 schema」和「包不在」是完全不同的运维状况：前者说明生成物不完整，后者说明包没挂上。合成一条「找不到」，排障时还得再猜一次。

`toJSONSchema()` 不缓存：

```ts
// packages/typert/registry/src/service.ts:657
toJSONSchema(key: string, params?: z.core.ToJSONSchemaParams): z.core.JSONSchema.BaseSchema {
  return z.toJSONSchema(this.resolve(key).schema, params)
}
```

每次调用重新投影。JSON Schema 投影可以带参数，缓存就得按参数分组；而它通常只在「把 schema 投影给模型看」时调用，一次性用途，不值得占缓存。

代价是第一个读 schema 的人承担构造成本，冷启动时一次性物化很多 schema 会集中在这里。JSON Schema 高频投影同一个 schema 时，每次都要重算。

## 四、资源规则留的暗门，与单向历史的账单

资源提取规则的登记有两条路：`{ field }` 或 `{ resolve }`。登记时的判定：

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

两个都给不报错，`resolve` 优先，`field` 被静默丢弃。「不能同时给」是类型层的规则，协议包里 `TypertResourceDeclaration` 的两个分支互斥，运行时只保证 resolve 优先。一个都不给会报错，因为那意味着这类资源的身份永远解析不出来，所有这类调用都会静默落到 `global` 上。

`global` 这个名字被保留：

```ts
// packages/typert/registry/src/service.ts:471
if (kind === GLOBAL_RESOURCE_KIND) {
  throw new Error(`typert: resource kind "${GLOBAL_RESOURCE_KIND}" is reserved for the built-in global resource`)
}
```

`global` 是内置的无身份资源，领域不能声明自己的资源种类叫这个名字，否则「无身份」这个语义就被覆盖。访问控制从不检查被遗漏的资源，遗漏的资源按 `global` 处理；一个领域如果能声明叫 `global` 的种类，它就能假装自己是无身份的，policy 对它的判定会走 global 分支。

`{ field }` 那条路上有 `validateWireName('resource field', field)`（`packages/typert/registry/src/service.ts:483`）。wire 字段名直接在参数表里按名字查，必须是参数表里的某个 wire 名，所以得符合 wire 名的规则。这一条挡住的是「配了一个根本不存在的字段名」：它在登记时就失败，而不是等到某次调用时静默读出 `undefined`。

同一 key 重复配置 resolver 会报错：

```ts
// packages/typert/registry/src/service.ts:275
if (this.resolvers.has(key)) throw new Error(`typert: lookup "${key}" resolver is already configured`)
```

`register` 的重复检查是 `this.providers.has(key)`（`packages/typert/registry/src/service.ts:302`）。两个检查分开，因为 `providers` 与 `resolvers` 是两个 Map。所以「注册了 provider 又 configure 了 resolver」合法，那正是 `configure` 的用途。

Client 侧适配器不需要声明（`packages/typert/registry/src/service.ts:417`）：

```ts
// packages/typert/registry/src/service.ts:417
private registerClient<Wire>(ctx: Context, key: K, adapter: TypertClientContextAdapter<Wire>): TypertDisposer {
  validateSegment('Context key', key)
  return this.registerProvider(ctx, this.clients, 'client-context', key, adapter)
}
```

没有 wire 名校验，没有类型符号校验。Client 适配器不定义 wire 形状，只做双向映射：读一个活 Context 的身份，把 wire 身份解回 Context。Host 适配器要校验 wire 名与类型符号（`packages/typert/registry/src/service.ts:410`），因为它参与 strict 生成，那两样要写进生成的描述符里。

这些收窄各有代价：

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

有两笔账要单独说。

第一笔是 lookup 声明永久保留。`definitions` 只增不减，注册表生命周期内一个 lookup key 的 wire 形状是冻结的。正常运行时没问题，wire 形状本来就由编译期定死。热重载会撞上：改了业务包里 `TypertLookup` 的 wire 字段名，重载后新 provider 想注册，发现旧声明还在且不一致，直接抛错。这个报错是正确的，理由在 3.3 说过；它的表现是「热重载失败」，不是「热重载后行为不一致」。前者吵，后者危险。

第二笔是 `hasSeen` 的单向性。`history` 只增不减，用途是防降级。它没有反向：一个 endpoint 进了 `history`，这个进程里就再也回不到「无严格定义」的状态，哪怕那个严格定义来自一个后来被卸载的临时开发插件。开发时临时挂一个带 `@Remote` 的插件、调用一次、卸载，这个端点从此不能降级。生产环境与开发环境的这个端点行为会不同。这类差异在顺利时看不出来，只在「同一段代码在两个环境跑出不同结果」时才现形。

## 五、换到自己的注册表：三个入口与八条注入

要把这套做法搬走，先抄三件事。

第一件，所有校验跑完再开 effect。入口是 `register` 和每个 store 的 `validate`：把重复检查、名字检查、形状检查全部放在写入之前，任何一项失败都不打开 `ctx.effect`。这样失败时状态停在校验之前，而不是停在写到一半。

第二件，撤销比对象身份，并且在 effect 打开之前拒绝重复。入口是每个 store 的 disposer 与注册函数：条目带 owner 令牌，撤销时比对令牌；重复检查放在写入之前，保证「唯一 owner」这个前提成立。按 key 删的写法在单注册者场景下看不出问题，在两个包先后贡献同一个 key 时才会咬人。

第三件，把声明和 provider 分开，schema 惰性物化。入口是 `LookupStore.definitions` 与 `materializeSchema`：由类型系统决定、比活对象活得久的声明单独存；schema 工厂注册时只存不建，第一次读取才 `create()`，并把实例写回。前者的判据是「这条声明属于业务包还是属于当前 provider」，后者的判据是「有没有带内部状态的实例需要唯一」。

加一个自己的子注册表，写一个新的 store 类，遵循三条约定：用 `ctx.effect` 包裹写入，disposer 做撤销；撤销时用身份比较而不是按 key 删；重复检查在 effect 打开之前做。然后在 `TypertRegistry` 里挂一个 `view(ctx)`。

换掉默认查找策略，用 `configure(key, resolver)`。它只替换解析逻辑，声明不动，组合包可以用它覆盖某个 lookup 的默认查找方式，而业务包的类型声明一个字不用改。

加一种资源种类分两步。业务包那边往 `TypertResourceMap` 合并声明 `TypertResource<Id>`；拥有该种类的领域在 `ctx.typert.resources` 登记提取规则，规则可以是 `{ field: 'sessionId' }`，也可以是 `{ resolve: ({ args }) => ... }`。登记 `global` 会抛错，它是内置的无身份资源，领域不能占这个名。

注册表的不变量靠注入故障来验，比通读七张表更快：

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 注册是原子的 | 构造一个有 schema 冲突的贡献 | 抛错，注册表里什么都没多 |
| 撤销不伤别人 | 注册 A、卸载 A、再查 endpoint | `undefined`；再注册 B 卸载 B 后仍是 `undefined` |
| lookup 声明活得更久 | 注册 lookup provider 后卸载 | `definitions()` 还有声明，`keys()` 为空 |
| 声明改了会被拒 | 同一 key 换 wire 字段重注册 | 抛 `changed its wire declaration` |
| schema 是惰性的 | 注册贡献但不读 schema | 工厂计数为 0；读一次变 1，再读仍是 1 |
| 重复配置 resolver 会报错 | 同一 key configure 两次 | 第二次抛 `resolver is already configured` |
| `global` 是保留名 | 登记 `global` 资源种类 | 抛 `reserved for the built-in global resource` |
| 观察者抛错不打断广播 | 第一个订阅者抛错，第二个置标志 | 标志为 `true`，日志两条 warn，注册不失败 |

八条注入里，七条有现成写法。构造一个有 schema 冲突的贡献：

```ts
const bad = { ...good, schemas: [good.schemas[0], conflictingSchema] }
```

撤销不伤别人：

```ts
const disposeA = ctx.typert.register(contributionA)
// 注册一个 endpoint 相同但 id 不同的贡献？不行——重复会被拒
```

lookup 声明活得更久：

```ts
// 1. 注册 lookup provider
const dispose = ctx.typert.lookups.register('agent', provider)
// 2. 卸载
await dispose()
// 3. 查声明
ctx.typert.lookups.definitions()   // 期望：还有 agent 的声明
ctx.typert.lookups.keys()          // 期望：空
```

声明改了会被拒：

```ts
ctx.typert.lookups.register('agent', provider)   // wire: 'agentId'
await dispose()
// 再注册一个 wire: 'agentId2' 的 provider
```

重复配置 resolver：

```ts
ctx.typert.lookups.configure('agent', resolverA)
ctx.typert.lookups.configure('agent', resolverB)
```

`global` 是保留名：

```ts
ctx.typert.resources.register('global', { field: 'id' })
```

观察者抛错不打断广播：

```ts
ctx.typert.local.subscribe(() => { throw new Error('boom') })
let reached = false
ctx.typert.local.subscribe(() => { reached = true })
ctx.typert.register(contribution)
```

验证「注册是原子的」时，查的是「半个东西有没有落地」，不是「报了什么错」。注册之后重新 `ctx.typert.list()` 一遍，条目数与注册前一致，这比匹配错误消息更接近不变量本身。撤销那条也一样：注册 A、卸载 A、查 `ctx.typert.local.get(endpoint)` 得到 `undefined`，再注册 B、卸载 B、再查仍是 `undefined`，才算把「不伤别人」验到。

这套注册表的适用边界也要说清。它不跨进程共享，管的是本进程内「生成物 ↔ 运行时」这一层，不适合做跨进程服务发现。它也不做 TypeScript 分析，不生成 schema，那两件事在生成器那边。这里只负责保管。

## 六、结语：把「撤销谁的」做成结构，而不是约定

注册表这一层只做两件事：把生成物原子地收进运行时，在收的人不在了的时候准确还回去。原子靠先验后写，还回去靠身份比较，声明与 provider 分层靠一个从不删除的 Map。

注册表的取舍是把撤销做成结构。每次写入都是一段可以撤销的 effect；哪些端点见过、哪个 lookup 声明是什么，都从注册过的对象推导，不靠人记；拿不到 wire 声明就不许降级，资源身份解析不出来就报错。代价落在单向性上：lookup 声明冻结在注册表生命周期里，`hasSeen` 只增不减，开发态与生产态因此可能分叉。

如果你的运行时里也有一个注册表，有一个问题值得先回答：插件卸载时，你怎么保证只撤掉自己注册的东西？是按 key 删，还是比对象身份？如果两个包先后贡献过同一个 key，你的撤销会带走谁的东西？

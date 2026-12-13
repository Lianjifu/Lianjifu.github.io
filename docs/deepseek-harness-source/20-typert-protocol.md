---
title: 契约层的词汇表
desc: DeepSeek Harness 源码手记第 20 篇：Typert 协议层定义的六组词汇——身份、资源、所有权、JSON 边界、错误与远端信息，每一组都在回答「跨进程传过去的东西，凭什么可信」。
date: 2026-12-29
section: 源码手记
slug: typert-protocol
---

上一篇把 TypeScript 类型编译成了契约。结构固定下来之后，还有三个问题悬在外面，一个都不属于类型结构本身。

调用方是谁。一个类型化调用从浏览器发到 Host，Host 得知道这是谁发的。如果身份能被 wire 字段设置，任何调用方都能自称是别人，访问控制就建在沙子上。调用碰了谁的东西。一个方法读一个 session、写一个 workspace，判定要回答的不是「这个人能不能调这个方法」，而是「这个人能不能碰这个 session」。Host 借出去的东西怎么还。Host 侧可能递给 Client 一个带资源的 Context，用完必须释放，释放责任在谁，多一份引用计数还是转移所有权，得先定下来。还有一道横在三者之间的边：什么东西才能原样过去。JSON 表达不了的值，在边界上就得挡住。

这三个问题有一处共同点：都要跨进程，都涉及信任，都要有一个可判定的边界。协议层的任务因此可以写得很短：给跨进程调用发一组最小的词，让身份、资源、所有权、边界各自有地方落，不互相借用。这一层在 `packages/typert/protocol/`，九个源文件，不注册服务，不跑分析，不生成 schema。它只是一组类型。上游是第 19 篇的生成器，分析器读这些定义，生成的产物再实现它们；下游是三处，第 21 篇的注册表持有这些词的实例，第 23 篇的网关消费 `InvocationDescriptor`，`packages/api/remote-access` 拿 `Principal` 和 `RemoteAccessResource` 做判定。协议层只发词，判案在别处。

词汇不能各包各定义。A 包定义自己的 `Principal`、B 包定义资源种类、C 包写 JSON 判定，同一个 wire 字段在 A 包是身份、在 B 包是普通字符串，访问控制就无从比较，身份也有了多个来源。声明合并把这些词钉在一个空接口上：各包往里加条目，类型跟着长，名字与引用仍是同一套。表里是六组词及其回答的问题：

| 词汇 | 回答的问题 | 定义位置 |
| --- | --- | --- |
| Principal | 调用方是谁 | `packages/typert/protocol/src/types.ts:455` |
| RemoteAccessResource | 调用碰了谁的东西 | `packages/typert/protocol/src/remote-access.ts:27` |
| TypertOwnedValue | 借出去的东西谁负责还 | `packages/typert/protocol/src/owned-value.ts:18` |
| isRemoteJsonValue | 什么能原样过边界 | `packages/typert/protocol/src/json-value.ts:16` |
| RemoteError | 失败怎么跨过去 | `packages/typert/protocol/src/remote-error.ts:14` |
| TypertRemoteInfo | 远端信息什么时候才求值 | `packages/typert/protocol/src/remote-info.ts` |

全文追一次调用描述符的生成与编码。一个 `@Remote` 方法被生成器写出 `InvocationDescriptor`，描述符留在两端本地，wire 上只有 endpoint 与具名 args。沿这条流停四个判断点：身份在哪固定、资源从哪读、所有权在哪结算、JSON 在哪判定。词汇定义完，第 21 篇再看它们在运行时被谁保管。

## 一、一次调用的描述符：本地反射，wire 只认 endpoint 与具名 args

`@Remote` 标记的方法才进入跨进程调用面，生成期被写进 `InvocationDescriptor`（`packages/typert/protocol/src/types.ts:389`）。它描述开放之后本地需要知道的一切，不是 wire message。两端各有一份由同一份源码生成的描述符，请求只发 endpoint 与具名 args。

### 1.1 描述符里放了什么，不放什么

描述符比 wire 多得多：`id` 是全局生成身份，`service` 是拥有方法的 Cordis 服务键，`namespace` 是 wire 命名空间，默认等于服务键，`method` 是实例方法名，`implementation` 是导出名为别名时真正落到接收者上的成员。另有 `invocation` 接收者模式、`parameters` 有序业务参数、`uplink` 上行 codec、`cancellation` 取消参数位置、`result` 结果 codec，以及只用于诊断的 `sourceLocation`。

真正过 wire 的只有两样：endpoint（`namespace` + `method`）与具名 args。描述符厚，是因为网关派发时读它：端点归谁、参数怎么解析、结果怎么校验、取消信号注入哪个参数。`id` 与 endpoint 是两回事：endpoint 用来派发，`id` 是生成期算出的身份，用来防重复（`packages/typert/protocol/src/types.ts:391`）。

### 1.2 接收者、取消与上行：不进 args 的三样东西

`invocation` 字段是二选一：

```ts
readonly invocation:
  | { readonly kind: 'direct' }
  | {
    readonly kind: 'context'
    readonly context: string
    readonly wire: string
    readonly codec: TypertCodec
  }
```

`direct` 是普通方法，接收者是服务实例本身。`context` 是作用域方法，接收者由一个 wire 身份决定；它自带 codec，因为那个 wire 身份也要过边界校验。

`cancellation` 只记一个保留参数名：

```ts
readonly cancellation?: {
  /** Reserved final Host method parameter. */
  readonly parameter: 'signal'
}
```

取消信号是注入的，绝不成为 JSON 参数。生成器把 `signal: AbortSignal` 声明成最后一个参数，方法就自动获得协作式取消。`uplink` 同理，上行项不进参数列表，方法通过 `ctx.invocation.uplink()` 读它们。

`scope` 是 direct 方法上的一个可选投影（`packages/typert/protocol/src/types.ts:414`）：

```ts
readonly scope?: {
  readonly context: string
  readonly wire: string
}
```

它表示「这个 direct 方法的某个 lookup 参数，其实由某个 Client Context 提供身份」，`wire` 指出被替换掉的那个 lookup 参数的 wire 名。三样的共同点：它们是这次调用的过程，不是这次调用的数据，所以不占 wire 字段，也不出现在 `args` 里。

### 1.3 四个空接口：词汇长在协议包里，不在各包

协议层最独特的手法是空接口加声明合并，一共四个：

| 空接口 | 谁往里合并 | 定义位置 |
| --- | --- | --- |
| `TypertLookupMap` | 有 Host 对象的业务包 | `packages/typert/protocol/src/types.ts:38` |
| `TypertContextMap` | 有作用域 Context 的业务包 | `packages/typert/protocol/src/types.ts:41` |
| `PrincipalMap` | 调用方驱动方 | `packages/typert/protocol/src/types.ts:455` |
| `TypertResourceMap` | 拥有身份类型的领域 | `packages/typert/protocol/src/types.ts:57` |

四张表初始都是空的：

```ts
// packages/typert/protocol/src/types.ts:38
export interface TypertLookupMap {}
```

业务包这样加自己的条目：

```ts
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertLookupMap {
    agent: TypertLookup<Agent, string>
  }
}
```

![四个空接口与它们各自扩展出来的类型](figs/dsh-typert-declare-merge.svg)

为什么是声明合并，不是配置对象？因为类型要跟着走。配置对象里的 lookup 条目，编译器不知道它的 Host 类型是什么；声明合并里的条目，`TypertLookupHost<Lookup>` 能把它索引出来（`packages/typert/protocol/src/types.ts:24`），于是 `agent: Agent` 在 wire 上自动投影成 `agentId` 字符串。

`TypertLookup<Host, Wire>` 用两个 `unique symbol` 把 Host 类型与 wire 类型绑在一起（`packages/typert/protocol/src/types.ts:18`）：

```ts
declare const LOOKUP_HOST: unique symbol
declare const LOOKUP_WIRE: unique symbol

export interface TypertLookup<Host, Wire> {
  readonly [LOOKUP_HOST]: Host
  readonly [LOOKUP_WIRE]: Wire
}
```

这两个 symbol 只在模块内部出现，不参与 wire 值比较，唯一作用是让类型层从 map 条目里同时抽出 Host 侧和 wire 侧。参数类型逐个套上 `RemoteWireValue`，就得到 wire 参数类型：

```ts
// packages/typert/protocol/src/types.ts:88
export type RemoteWireValue<Value> = Value extends TypertLookupHost<TypertLookupEntry>
  ? TypertLookupWire<TypertLookupEntry>
  : Value extends TypertContextWire<TypertContextEntry>
    ? TypertContextWire<TypertContextEntry>
    : Value
```

四张 map 合成一张会丢两样东西。归属不同：`TypertLookupMap` 声明 Host 对象在 wire 上的类型，参与 wire 形状；`TypertContextMap` 声明作用域 Context 在 wire 上的身份，参与调用路由。存活期也不同，第 19 篇讲过 lookup 的 wire 声明在 provider 卸载后仍然保留，Context 声明不会。原因在数据结构里：`LookupStore` 有 `providers` 与 `definitions` 两个 map，`ContextStore` 只有一个。协议层对应 `TypertLookupDefinition`（`packages/typert/protocol/src/types.ts:674`）这份持久声明，和 `TypertHostContextAdapter`（`packages/typert/protocol/src/types.ts:688`）这份活的适配器。`TypertClientContextAdapter` 需要双向映射（`packages/typert/protocol/src/types.ts:709`）：作用域调用从 Client 发起，转发的 Host 事件要在 Client 侧解析 wire 身份。Context 的 wire identity 由适配器自己拥有，适配器卸载声明就没了，不需要保留层。

## 二、身份只有一个来源

身份如果由调用方在参数里声明，访问控制只能相信自述。Host 要的不是「调用方说自己是谁」，而是「连接层确认它是谁」，Principal 承担后者。

### 2.1 principal 不含凭据，owner 不落日志

`PrincipalMap` 是一个空的接口，靠声明合并扩展：

```ts
// packages/typert/protocol/src/types.ts:455
export interface PrincipalMap {
  /** The local user who owns this Host. */
  owner: { readonly kind: 'owner' }
}
```

每个驱动方声明一个条目，JSON 值，带唯一的字面量 `kind`，不含凭据。这不是疏忽，是硬要求。principal 可能被持久化到会话日志里，`principalOf()` 就是干这个的：

```ts
// packages/typert/protocol/src/principal.ts:14
export function principalOf(invocation: RemoteInvocation | undefined): Principal | undefined {
  const principal = invocation?.peer.principal
  return principal?.kind === 'owner' ? undefined : principal
}
```

注意它对 owner 返回 `undefined`。owner 是「这台 Host 的主人」，不是需要被记录的身份。往持久输出写 principal，是在回答「这条记录是谁造成的」；主人造成的记录不用回答。方法只在 `principalOf()` 有定义时才写这个字段。

`Principal` 的类型是 `PrincipalMap[keyof PrincipalMap]`（`packages/typert/protocol/src/types.ts:461`），从 map 里索引出来，不是某个固定形态；每个领域声明 principal 时，类型自动跟着长。

![身份、资源、所有权：三组边界](figs/dsh-typert-protocol-boundaries.svg)

### 2.2 PeerScope 在 Peer 创建时把身份钉死

身份的唯一来源是 `PeerScope`：

```ts
// packages/typert/protocol/src/types.ts:468
export interface PeerScope {
  readonly id: PeerId
  readonly ctx: Context
  /** Caller identity fixed at creation by in-process Host code; no wire field can set it. */
  readonly principal: Principal
  readonly signal: AbortSignal
  readonly interactions: 'answer' | 'none'
  dispose(): Promise<void>
}
```

注释把这件事说死了：principal 在 Peer 创建时由进程内 Host 代码固定，任何 wire 字段都设置不了它。身份不是调用方声明的，是连接层给的，访问控制因此有一个可信的起点。第 17 篇讲的 Host 头是同一件事在连接层的落法，到类型层就变成了这个只读字段。

连接层的实现很直接。`Peer` 构造函数从参数里取 principal，存成只读字段：

```ts
// packages/client/connection/src/peer.ts:39
this.principal = options.principal
```

它在构造时定下，之后不可改。wire 上没有、协议里也没有任何地方能改它，因为它根本不在 wire 上。连接层怎么确认凭据、接纳 Peer，协议层不管；principal 只记录确认后的身份。

## 三、资源相互独立，所有权随调用转移

访问控制的判定单位不是方法，是资源。内置的 `global` 无身份，领域自己声明的是有身份的种类。

### 3.1 资源从参数里推出来，漏一个就是 global

资源的形状是一个只带 `id` 的接口：

```ts
// packages/typert/protocol/src/types.ts:44
export interface TypertResource<Id> {
  readonly id: Id
}
```

`TypertResourceMap` 同样靠声明合并扩展，`TypertResourceKind` 是它的键集合（`packages/typert/protocol/src/types.ts:60`）。上游 `dsh-session` 声明 `session: TypertResource<SessionId>`，`dsh-workspace` 声明 `workspace: TypertResource<WorkspaceId>`。资源本身是一个联合：

```ts
// packages/typert/protocol/src/remote-access.ts:30
export type RemoteAccessResource =
  | { readonly kind: 'global' }
  | {
    [Kind in TypertResourceKind]: { readonly kind: Kind; readonly id: TypertResourceId<TypertResourceMap[Kind]> }
  }[TypertResourceKind]
```

资源之间相互独立。`global` 上的访问不蕴含任何 session 上的访问，反过来也一样。这条不是性能优化，是安全语义：把 `global` 权限当成「所有 session 的权限」，等于开了一条越权通道。

资源身份是 wire 值，在任何 lookup 解析或校验之前读出来。顺序有讲究：先解析 lookup 再读资源，已解析成 Host 对象的参数就无从取身份，身份必须取自原始 wire 字段。

![一次调用碰到的资源从哪来](figs/dsh-typert-resources.svg)

资源有三条来源。默认提取规则由拥有该种类的领域登记，写成 `{ field }` 或 `{ resolve }`（`packages/typert/registry/src/service.ts:469`）。resolver 收到 `{ args, parameters }`：已校验的命名 wire 值，加上含 `name` 与 `wire` 的有序参数描述，所以领域能区分具名身份参数和碰巧长得像的字符串。lookup provider 也能声明，`TypertLookupProvider` 的 `resource` 字段（`packages/typert/protocol/src/types.ts:654`）说明这条 wire 身份属于哪个种类，带 Agent 查找参数的方法因此自动携带 `session`。装饰器上的读取函数是第三条，`@Remote({ resources: { session: request => request.address.sessionId } })` 显式给出函数，类型从被装饰的方法推断，查找参数映射成 wire 类型。

三条都读不出就触及 `global`。

:::warn
访问控制从不检查被遗漏的资源。

读取函数与默认规则必须给出这次调用访问的全部资源。少给一个，判定就会漏掉一个，漏掉的那个默认被当成 `global`。
:::

判定本身不在协议层，而在 `packages/api/remote-access`。它按业务方注册的 role-based policy，判断非 owner 调用方能否在某个资源上调用某个方法。第 23 篇会拆那条链路。

### 3.2 所有权转移，不加引用计数

Host 侧的 Context resolver 可能返回一个借来的 Context，也可能返回一个借出即需归还的 Context。协议层给后者一个包装：

```ts
// packages/typert/protocol/src/owned-value.ts:18
export function typertOwnedValue<Value>(value: Value, release: () => void): TypertOwnedValue<Value> {
  let active = true
  return {
    [TYPERT_OWNED_VALUE]: true,
    value,
    [Symbol.dispose]() {
      if (!active) return
      active = false
      release()
    },
  }
}
```

![所有权转移：谁负责还](figs/dsh-typert-owned-value.svg)

这里有三处细节。`active` 标志保证 `release()` 最多被调一次，清理幂等，「只在异常路径上出现一次」的重复释放不会发生。`release` 是 non-throwing synchronous release，抛异常会盖掉真正要报的错。第三个是标记本身：

```ts
// packages/typert/protocol/src/owned-value.ts:4
export const TYPERT_OWNED_VALUE = Symbol.for('dsh.typert.owned-value')
```

普通 symbol 每个模块实例各有一个，`Symbol.for` 是跨 realm 共享的注册表里的。provider 与 Gateway 可能被独立打包，跨 iframe 或 VM 边界时 `instanceof` 和普通 symbol 都失效，只有 `Symbol.for` 能让两边认出同一个标记，`isTypertOwnedValue` 就是靠它判断的（`packages/typert/protocol/src/owned-value.ts:36`）。

为什么不用引用计数？引用计数回答「还有几个人用着它」，所有权回答「谁负责收尾」。一个对象被引用三次但没人打算释放时，计数说不能释放，所有权说该谁释放谁释放。跨进程的释放责任更难追，这里选了后者：责任随调用走。包装层不持有资源，没有引用计数或 retain 列表，只是「用完请调这个」的约定。

清理发生在回复结算之后。上游 `packages/api/gateway/src/client/remote-events.ts:227` 在 `finally` 里调 `owned?.[Symbol.dispose]()`，是回复落地之后，不是调用结束时。

## 四、JSON 边界是一道判定，错误靠 code 越过 bundle

跨进程传输的基础约定是 JSON 能表达什么。协议层给了两个判定函数，差别只有一处。

### 4.1 能原样过去的只有 JSON，`-0` 与稀疏数组都挡

```ts
// packages/typert/protocol/src/json-value.ts:16
export function isRemoteJsonValue(value: unknown): boolean {
  return visitJsonValue(value, new Set<object>())
}

// packages/typert/protocol/src/json-value.ts:27
export function isRemoteUplinkItem(value: unknown): boolean {
  return value === undefined || isRemoteJsonValue(value)
}
```

`isRemoteUplinkItem` 额外允许顶层 `undefined`，wire 用不带 `value` 的 `item` 帧表示。嵌套 `undefined` 仍拒绝。

![JSON 边界：能过去与过不去的](figs/dsh-typert-json-boundary.svg)

判定比常规的 JSON 检查严格：

| 拒绝的东西 | 为什么 |
| --- | --- |
| `NaN`、无穷大 | 不是合法 JSON 数字 |
| `-0` | `JSON.stringify(-0)` 得到 `0`，会静默改变值 |
| 非 plain 原型的对象 | class 实例序列化后丢原型 |
| symbol 键的属性 | JSON 会丢掉它 |
| 不可枚举属性 | 同上 |
| 稀疏数组 | `JSON.stringify` 会补 `null` |
| 循环引用 | 无法序列化 |

`-0` 要单看：

```ts
// packages/typert/protocol/src/json-value.ts:33
if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0)
```

用 `Object.is` 而不是 `===`，因为 `===` 分不清 `0` 和 `-0`，而 `Object.is(0, -0)` 是 `false`，正是这里要的。

稀疏数组的判定更绕：

```ts
// packages/typert/protocol/src/json-value.ts:39
if (Reflect.ownKeys(value).length !== value.length + 1) return false
```

一个正常数组有 `length` 个索引键，加上 `length` 自身，正好是 `length + 1`。稀疏数组缺索引键，键数少于这个值；多一个自定义属性，键数多于它。稀疏数组和带额外属性的数组都被这一行挡住。

循环引用靠 `ancestors` 集合挡。它只记当前路径上的对象，不是见过的所有对象，用完就从集合里删掉（`packages/typert/protocol/src/json-value.ts:52` 的 `finally`）。同一个对象在两个不同分支上各出现一次是合法的，只有真正的环会被拒。这个判定接受任何 realm 构造的 plain 数组与记录，注释说明了原因：

> Plain arrays and records built in any JavaScript realm pass, so a value from an isolated Client plugin's iframe passes the same checks as one built by the page.

### 4.2 失败用结构标记，判别永远靠 code

错误对象的类型在传输后就不成立了。协议层的处理是不用类型，用结构：

```ts
// packages/typert/protocol/src/remote-error.ts:14
export class RemoteError<Code extends RemoteErrorCode = RemoteErrorCode> extends HarnessError {
  readonly isDSHRemoteError: true = true
  constructor(
    override readonly code: Code,
    message: string,
    readonly details: RemoteErrorDetailsMap[Code],
    options?: ErrorOptions,
  ) {
    super(message, code, options)
    this.name = 'RemoteError'
  }
}
```

`isDSHRemoteError` 是跨 bundle 识别的依据。注释写得很直接：cross-realm/bundle identification never uses instanceof。判定函数 `remoteErrorOf()`（`packages/typert/protocol/src/remote-error.ts:42`）检查标记加 `code` 是字符串，不检查 `instanceof`。在另一个 realm 里抛出的 Error 在这里本来就不是 `instanceof Error`，标记加 code 才是判据。

判别永远靠 `code`，类型层也贯彻了：`RemoteFailure` 是 code-判别的联合（`packages/typert/protocol/src/types.ts:119`），`switch (error.code)` 能把 `details` 收窄到对应形态，不要 cast。错误码也可扩展：

```ts
// packages/typert/protocol/src/types.ts:103
export interface RemoteErrorDetailsMap {
  'gateway/bad-request': { readonly issues?: readonly object[] }
  'gateway/cancelled': {}
  'gateway/internal': {}
}
```

注释说明了它怎么长：universal carrier codes 在这里定义一次，Gateway 并进自己的基础设施码，每个 owner 把领域码并到抛错那个码旁边。抛 `typert/lookup-unavailable` 的地方，码的定义也在那个包里，就近声明。

`RemoteResult<T>`（`packages/typert/protocol/src/types.ts:130`）把失败折进返回值而不是抛异常：

```ts
export type RemoteResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: RemoteFailure }
```

失败折进 error 分支，消费方不需要 try/catch 去捞。

### 4.3 元数据惰性求值，读 schema 不触网

`TypertRemoteInfo`（`packages/typert/protocol/src/types.ts:579`）是生成产物导出的东西，关键性质是惰性。`descriptors` 与 `methods` 首次读取时才构建，之后共享同一个索引；每种输入策略的视图、解析器与 JSON Schema 投影各自惰性求值、缓存；`method.input()` 与 `method.input({ strict: true })` 返回两个解析器，缓存也分开。

底层是 `createTypertRemoteInfo(spec, z)`（`packages/typert/protocol/src/remote-info.ts`）。它返回类实例而不是构造函数，生成产物里 `TYPERT_REMOTE` 导出的就是这个实例。

`TypertRemoteInputOptions` 只有一个字段：

```ts
// packages/typert/protocol/src/types.ts:547
export interface TypertRemoteInputOptions {
  readonly strict?: boolean
}
```

`strict: false` 也就是 `method.input()`，接受并剥离未知字段。`strict: true` 递归拒绝未声明字段，但显式 JSON 值和字典键保持开放，字典的值仍按声明校验。两条都拒绝额外参数。

这一层最重要的一条性质：读元数据或 schema 不会发起网络调用。上游文档把这条写成承诺，根据在 `remote-info.ts` 的模块头：Lazy assembly of generated Remote definitions using caller-supplied Zod; no runtime imports. 文件里的 import 全是 `import type`（`packages/typert/protocol/src/remote-info.ts:3`），它不持有任何传输层引用，没有 socket、client 或任何能发请求的东西。Client 因此可以预加载整棵 Remote 描述符树，只在真正调用时才建立连接。

## 五、六组词汇的账单、故障注入与落地

词汇定死了，账单也跟着定死。六组词各有一条边界，越界之前几乎看不出来。

### 5.1 六组词汇的账单

| 机制 | 代价 | 什么时候开始咬人 |
| --- | --- | --- |
| 声明合并做扩展点 | 没有编译期检查表，只有空接口 | 条目名字拼错，类型层静默不生效 |
| principal 不含凭据 | 只能判身份，不能判权限 | 想「凭 token 放行」时 |
| 资源相互独立 | 一次调用碰多个资源要给多条策略 | 方法同时读 session 和 workspace 时 |
| 访问控制不检查遗漏资源 | 少声明一个资源等于少一次判定 | 方法加了新参数、忘了配 resources 时 |
| 所有权转移而非引用计数 | 释放责任只有一个 holder | 一次调用里转交给第三方时 |
| JSON 边界严 | 边界上不能带非 JSON 东西 | 需要传 `Date`、`Map`、class 时 |
| 错误用结构而非类型 | 判别靠 `code` 字符串 | 拼错码字符串，编译器不管 |
| `TypertSchema` 只保证 parse | 拿不到 Zod 的完整操作 | 想在消费侧 `extend()` 一个 schema 时 |
| `isTypertRemoteMethod` 收窄到 unknown | 动态查询拿不到精确类型 | 从注册表按字符串取方法时 |

两笔账单独说。声明合并写错名字，比如把 `TypertLookupMap` 写成 `TypertLookupMaps`，TypeScript 不报错，合并只是没发生。那个 lookup 条目在类型层不存在，参数不再投影成 wire 身份，运行时如果真注册了 provider，两边就对不上。特征是「类型检查全过，运行时行为诡异」。

另一笔是 principal 与凭据的分离。principal 不含凭据，才能安全持久化；代价是只能判身份，不能判凭据强度。凭据是否有效，推给连接层接纳 Peer 那一步，协议层不回答。

### 5.2 该停住的地方没有降级

「严格」这个词在这套代码里有两个意思。`TypertCodec` 的 `mode: 'strict'` 是生成器唯一产出的形态，携带 `typeSymbol` 与 `create()`；`method.input({ strict: true })` 是输入校验策略，递归拒绝未声明字段。两者没有关系，一个方法可以同时是 `src-json` codec 和 `strict: true` 输入视图。判断类型安全要看三样：codec 的 mode、输入视图的 strict、参数有没有 lookup 条目。

`acceptsUndefined` 只在显式声明时成立：

```ts
/** Missing wire fields decode to `undefined` only for an explicitly declared `T | undefined`. */
readonly acceptsUndefined?: true
```

参数是 `T` 而 wire 少传这个字段，解码失败，不补 `undefined`。这条挡住「宿主拿到 `undefined`，访问 `.someField` 就炸，错误却指向业务代码」这类故障。

唯一允许缺席的是 JSON Schema 投影。`TypertRemoteValue`（`packages/typert/protocol/src/types.ts:535`）有三个字段：

```ts
export interface TypertRemoteValue<Value = unknown> {
  readonly create: () => TypertSchema<Value>
  readonly description?: string | undefined
  readonly jsonSchema?: ...
  readonly jsonSchemaError?: string | undefined
}
```

投影不出来时留下 `jsonSchemaError`，而不是退而求其次放宽 schema。`TypertSchema` 那侧也有约束：

```ts
export interface TypertSchema<Output = unknown> {
  readonly parse: (value: unknown) => Output
  ...
}
```

原始 spec 要求 Zod factory，面向消费方的 `TypertSchema<T>` 只保证 `parse(value: unknown): T`。`create()` 返回的东西可以 `parse`，但别指望 `.optional()`、`.extend()` 这类 Zod 专属方法。协议层承诺解析，不承诺 Zod。

`isTypertRemoteMethod` 收窄到 `object` 输入、`unknown` 输出，不提供依赖端点的泛型。收窄之后得到「能调」，拿不回精确类型。精确类型只在生成产物内部成立，也就是 `TYPERT_REMOTE.methods[endpoint]` 那个索引；注册表按 endpoint 字符串索引，编译期不可能知道字符串对应哪个泛型。

### 5.3 七条故障注入

协议层几乎没有运行时逻辑，验证靠注入故障、观察现象。每条挑一个入口。

在 Client 侧往 args 里塞一个伪造的 principal：

```ts
await remote.goal.create({ objective: 'x', principal: { kind: 'owner' } })
```

期望调用失败（多余参数被拒），或 `principal` 被当作未声明字段剥离，`principalOf()` 仍返回真实身份。两种结果都说明 wire 字段没进身份判定。

给一个方法加新参数，但故意不给它配 `resources` 读取函数：

```ts
@Remote({ resources: { session: r => r.sessionId } })
async read(sessionId: string, extra: string) { ... }
```

期望只判定 `session`，依据停在 `extra` 之前。关键是 `extra` 没有让判定范围变宽：如果与配了 `extra` 读取函数时结果相同，说明遗漏资源确实不受检查。

挂一个带 lookup 声明的 provider，卸载，再调用：

```ts
// 先让 provider 挂上，调用一次成功
// 再卸载 provider（ctx.effect 的 disposer 跑掉）
// 再调用一次
```

期望调用失败，报 lookup 不可用，而不是把 wire 字符串当普通业务对象。对照实验：卸载 Context adapter 后再调用，期望 `undefined`，Context 侧没有保留层。

用一个会记调用次数的 `release`：

```ts
let released = 0
const owned = typertOwnedValue(ctx, () => { released += 1 })
```

交给 Client Context adapter，正常结算后再 dispose 一次，期望 `released` 是 1。

```ts
isRemoteJsonValue({ a: undefined })   // false
isRemoteJsonValue(undefined)          // false
isRemoteUplinkItem(undefined)         // true
```

再试 `isRemoteJsonValue([1, , 3])`（稀疏数组），期望 `false`。构造一个跨 realm 的错误，或者把 `RemoteError` 的结构标记去掉再抛，`remoteErrorOf()` 仍能识别，`instanceof RemoteError` 失败。最后在无连接时读取 `TYPERT_REMOTE.descriptors`、访问 `methods[endpoint].input().create()`，全部成功，不建连接。

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| wire 字段设置不了身份 | args 里塞伪造 principal | 失败或字段被剥离，`principalOf()` 仍是真实身份 |
| 资源遗漏不受检查 | 加参数但不配 `resources` | 只判定已声明资源，范围不变宽 |
| 卸载后声明还在 | 挂 provider、卸载、再调用 | 报 lookup 不可用；Context 卸载返回 `undefined` |
| 所有权只释放一次 | 结算后再手动 dispose | `released` 是 1 |
| JSON 拒绝嵌套 undefined | 三个判定加稀疏数组 | `false` / `false` / `true`，稀疏数组 `false` |
| 错误不靠 instanceof | 去掉结构标记再抛 | `remoteErrorOf()` 仍识别，`instanceof` 失败 |
| 读元数据不触网 | 无连接读 descriptors 与 input | 全部返回，不建连接 |

验证顺序：先验边界判定（身份、JSON），再验跨生命周期（lookup 声明、所有权），最后验元数据与错误识别。前两类失败是实现 bug，后两类失败往往是适配器或产物没接对。

### 5.4 换到自己的项目，抄三件事

第一件，把身份交给连接层。入口是 Peer 创建：principal 从连接上下文取，存成只读字段，wire 上不出现。持久化前剥掉凭据，只留回答「谁造成的」的 `kind`。

第二件，让资源从参数里推出来，漏一个就拒绝。入口是注册表的资源规则与装饰器的 `resources` 读取函数。声明合并的资源种类只定义形状，运行时读取函数把 wire 值映射成资源。读不出时不要默认 `global` 放行，那会把遗漏变成越权。上游当前默认 `global`，调用方必须声明齐，靠测试兜住。

第三件，所有权转移配幂等释放。入口是 `Symbol.dispose` 与回复结算的 `finally`。`release` 不抛、只跑一次，跨 bundle 用 `Symbol.for` 标记。错误用结构标记加 `code` 判别，跨 bundle 不用 `instanceof`。

协议层与上下游：生成器把它当输入和输出，产物形状是 `TypertRemoteSpec`（`packages/typert/protocol/src/types.ts:612`），方法条目是 `TypertRemoteMethodSpec`（`packages/typert/protocol/src/types.ts:604`）；注册表的 `TypertContribution`（`packages/typert/registry/src/types.ts:82`）里装的是 `InvocationDescriptor` 数组。网关只用描述符里的 `namespace`、`method`、`parameters`、`result`、`invocation`、`cancellation`、`uplink`，`id` 与 `sourceLocation` 留给诊断。加 principal、资源、错误码，都是往对应 map 并一条，协议层不改。`global` 是保留名，不归领域所有。

加 principal：

```ts
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    serviceAccount: { readonly kind: 'service-account'; readonly tenant: string }
  }
}
```

这套词汇是为同步、单请求、可取消的 RPC 设计的。流式靠 `uplink` 补一项，事件流、双向同步、批量提交超出范围。上游的 Remote 事件走另一条路（`TypertForwardableEvent`，`packages/typert/protocol/src/types.ts:222`），不在这六组词里。

## 六、结语：信任来自边界之外

这一层只发词：身份归连接层，资源归访问控制，所有权归网关，边界归协议层。协议层不做判定，每条判定都在下游有明确入口。

协议层的取舍是只发词，不判案。词汇用声明合并长出来，类型跟着声明走；元数据惰性求值且不触网，Client 可以预加载整棵树；拿不到 JSON 保证就拒绝，不猜一个能序列化的默认值。代价是声明合并静默失败，principal 与凭据分离后访问控制只能判身份。这两笔账平时看不出来，只在 lookup 拼错或凭据强度不够时现形。

如果你的跨进程契约里也有「调用方是谁」，有一个问题值得先回答：这个身份是从参数里读的，还是从上下文注入的？前者实现简单，代价是任何调用方都能改一个字段自称别人；后者要求连接层在接纳 Peer 的那一步就把身份钉死，协议层只负责把它带下去。你们现在选的是哪一边？

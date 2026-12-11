---
title: 契约层的词汇表
desc: DeepSeek Harness 源码手记第 20 篇：Typert 协议层定义的六组词汇——身份、资源、所有权、JSON 边界、错误与远端信息，每一组都在回答「跨进程传过去的东西，凭什么可信」。
date: 2026-12-29
section: 源码手记
slug: typert-protocol
---

> **接哪条线**：第 19 篇讲代码生成器怎么把 TypeScript 类型固化成契约。这一篇往里走一层，看那份契约本身：**它由哪些词汇组成，每个词汇替谁担责。** 这一层的代码在 `packages/typert/protocol/`，九个源文件，不注册任何服务，不跑分析，也不生成 schema——它只是一组类型。
>
> **读完能回答**：调用方的身份为什么只能有一个来源，wire 字段为什么设置不了它；一次调用碰到的资源怎么从参数里推出来，漏掉一个会怎样；Host 借给对端的东西为什么用所有权转移而不是引用计数；JSON 边界为什么连 `-0` 与稀疏数组都要挡；失败怎么跨过 bundle 边界被认出来。
>
> **下一篇**：第 21 篇讲注册表——这些词汇在运行时被谁保管。这一篇定义的是词，第 21 篇讲的是这些词的实例存在哪、怎么撤销。

## 一、这一层解决什么问题：类型之外还剩三个问题

先说清问题。

上一篇那套生成器解决的是「结构怎么固定下来」。结构固定之后，还剩三个问题，一个都不属于类型结构本身：

**第一，调用方是谁？**

一个类型化调用从浏览器发到 Host，Host 得知道这是谁发的。这一条听起来简单，但它是整套访问控制的地基：如果身份能被 wire 字段设置，那任何调用方都能自称是别人。

**第二，调用碰了谁的东西？**

一个方法读一个 session、写一个 workspace——访问控制要判定的不是「这个人能不能调这个方法」，而是「这个人能不能碰这个 session」。这需要一套「资源」的概念，而资源又得从参数里推出来。

**第三，Host 那边借出去的东西，怎么还回来？**

Host 侧可能给 Client 递一个带资源的 Context。这个资源用完必须释放，但释放的责任在谁？多一份引用计数，还是转移所有权？

这三个问题都不在「类型长什么样」的范围里。它们的共同点是：**都要跨进程，都涉及信任，都要有一个可判定的边界。**

所以这一层的任务可以写成一句话：**给跨进程调用定义一组最小的词汇，让身份、资源、所有权、边界这四件事各自有一个明确的地方落，不互相借用。**

| 词汇 | 回答的问题 | 定义位置 |
| --- | --- | --- |
| Principal | 调用方是谁 | `packages/typert/protocol/src/types.ts:455` |
| RemoteAccessResource | 调用碰了谁的东西 | `packages/typert/protocol/src/remote-access.ts:27` |
| TypertOwnedValue | 借出去的东西谁负责还 | `packages/typert/protocol/src/owned-value.ts:18` |
| isRemoteJsonValue | 什么能原样过边界 | `packages/typert/protocol/src/json-value.ts:16` |
| RemoteError | 失败怎么跨过去 | `packages/typert/protocol/src/remote-error.ts:14` |
| TypertRemoteInfo | 远端信息什么时候才求值 | `packages/typert/protocol/src/remote-info.ts` |

这一层要回答的核心问题是：**这组词汇的边界划在哪里，为什么这么划，以及每条边界在什么时刻开始咬人。**

## 二、词汇：Principal、资源、所有权与 JSON 边界

身份、资源、所有权、JSON 边界、错误、远端信息，六组词汇各管一件事；完整定义见[术语表](/categories/deepseek-harness/glossary/)。

| 词 | 一句话 |
| --- | --- |
| Principal | 调用方的身份；由连接层在 Peer 创建时固定，任何 wire 字段都设置不了它 |
| 资源 | 一次调用碰到的、可以被授权的东西；内置一个无身份的 `global`，领域自己声明有身份的种类 |
| Remote | 一个 Host 方法向 Client 开放；`@Remote` 标记的方法才进入跨进程调用面 |
| 调用描述符 | 一个方法被开放之后本地反射出来的全部信息；wire 上只有 endpoint 与具名 args |
| 降级 | 缺少某个可选能力时换一条更弱的路继续；协议层只允许 JSON Schema 投影缺席 |

身份只有一个来源，资源从参数里推出来，所有权随调用转移，边界由 JSON 能力决定，失败靠结构标记过界，元数据永远不触网。

### 2.1 Principal：身份只有一个来源

`PrincipalMap` 是一个空的接口，靠声明合并扩展：

```ts
// packages/typert/protocol/src/types.ts:455
export interface PrincipalMap {
  /** The local user who owns this Host. */
  owner: { readonly kind: 'owner' }
}
```

每个驱动方自己声明一个条目，条目是 JSON 值，带唯一的字面量 `kind`，**不含凭据**。

「不含凭据」不是疏忽，是硬要求。principal 可能被持久化到会话日志里——`principalOf()` 就是干这个的：

```ts
// packages/typert/protocol/src/principal.ts:14
export function principalOf(invocation: RemoteInvocation | undefined): Principal | undefined {
  const principal = invocation?.peer.principal
  return principal?.kind === 'owner' ? undefined : principal
}
```

注意这个函数对 owner 返回 `undefined`。**owner 是「这台 Host 的主人」，不是一个需要被记录的身份**。往持久输出上写 principal，意味着在回答「这条记录是谁造成的」——主人造成的记录不需要回答这个问题。方法只在 `principalOf()` 有定义时才写这个字段。

`Principal` 的类型是 `PrincipalMap[keyof PrincipalMap]`（`packages/typert/protocol/src/types.ts:461`）。它不是联合类型的一个具体形态，而是**从 map 里索引出来的**——所以每个领域声明自己的 principal 时，类型自动跟着长。

![身份、资源、所有权：三组边界](figs/dsh-typert-protocol-boundaries.svg)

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

注释把这件事说死了：**principal 在 Peer 创建时由进程内 Host 代码固定，任何 wire 字段都设置不了它。**

这条约束是整套访问控制能被信任的原因。身份不是「调用方声明的」，是「连接层给的」。第 17 篇讲过一道栅栏：Host 头是唯一伪造不掉的凭据——principal 是同一件事在类型层的落法。

连接层的落法很直接。`Peer` 类的构造函数从参数里取 principal，然后存成只读字段：

```ts
// packages/client/connection/src/peer.ts:39
this.principal = options.principal
```

**它在构造时定下来，之后不可改。** wire 上没有、协议里也没有任何地方能改它——因为它根本不在 wire 上。

### 2.2 Resource：调用碰了谁的东西

访问控制的判定单位不是方法，是**资源**。

资源有两个来源。内置一个是 `global`——无身份的全局资源。领域自己声明的是有身份的：

```ts
// packages/typert/protocol/src/types.ts:44
export interface TypertResource<Id> {
  readonly id: Id
}
```

`TypertResourceMap` 同样靠声明合并扩展，`TypertResourceKind` 是它的键集合（`packages/typert/protocol/src/types.ts:60`）。上游 `dsh-session` 声明 `session: TypertResource<SessionId>`，`dsh-workspace` 声明 `workspace: TypertResource<WorkspaceId>`。

资源的形状是联合：

```ts
// packages/typert/protocol/src/remote-access.ts:30
export type RemoteAccessResource =
  | { readonly kind: 'global' }
  | {
    [Kind in TypertResourceKind]: { readonly kind: Kind; readonly id: TypertResourceId<TypertResourceMap[Kind]> }
  }[TypertResourceKind]
```

**资源之间相互独立。** `global` 上的访问不蕴含任何 session 上的访问，反过来也一样。这条不是性能优化，是安全语义：把 `global` 权限当成「所有 session 的权限」，等于给了一个越权通道。

资源身份是 wire 值，在任何 lookup 解析或校验**之前**读出来。这条顺序有讲究：如果先解析 lookup 再读资源，那一个已经被解析成 Host 对象的参数就无从取身份了——身份必须取自原始的 wire 字段。

![一次调用碰到的资源从哪来](figs/dsh-typert-resources.svg)

资源从哪儿来？三条路：

- **默认提取规则**。拥有该种类的领域登记 `{ field }` 或 `{ resolve }`（`packages/typert/registry/src/service.ts:469`）。默认 resolver 收到的输入是 `{ args, parameters }`——已校验的命名 wire 值，加上有序的参数描述（含 `name` 与 `wire`）。因此领域能区分「这是具名身份参数」和「这是个碰巧长得像的字符串」。
- **lookup provider 声明**。`TypertLookupProvider` 有个 `resource` 字段（`packages/typert/protocol/src/types.ts:654`），声明这条 wire 身份属于哪个资源种类。**带 Agent 查找参数的方法因此自动携带 `session` 资源**，不用额外配置。
- **装饰器上的读取函数**。`@Remote({ resources: { session: request => request.address.sessionId } })` 显式给出读取函数。类型从被装饰的方法推断，查找参数映射成它的 wire 类型。

读取函数与默认规则都读不出资源时，这次调用**触及 `global`**。

:::warn
这是整套访问控制里最需要盯住的一条：访问控制**从不检查被遗漏的资源**。

读取函数与默认规则必须给出这次调用访问的**全部**资源。少给一个，判定就会漏掉一个——而漏掉的那个资源，默认会被当成 `global` 处理。
:::

判定本身不在协议层，而在 `packages/api/remote-access`：它按业务方注册的 role-based policy 判断非 owner 调用方能否在某个资源上调用某个方法。第 23 篇会拆那条链路。

### 2.3 OwnedValue：所有权的转移，不加引用计数

Host 侧的 Context resolver 可能返回一个**借来的** Context，也可能返回一个**借出即需归还**的 Context。协议层给了后者一个包装：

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

这里有三处细节。

**第一，清理是幂等的。** `active` 标志保证 `release()` 最多被调一次。多次 dispose 不会重复释放——重复释放是那种「只在异常路径上出现一次」的 bug，很难查。

**第二，release 不许抛。** 注释写得很清楚：`release` 是「non-throwing synchronous release」。释放动作抛异常的话，错误会盖掉真正要报的错。

**第三，用 `Symbol.for` 而不是普通 symbol。**

```ts
// packages/typert/protocol/src/owned-value.ts:4
export const TYPERT_OWNED_VALUE = Symbol.for('dsh.typert.owned-value')
```

普通 symbol 每个模块实例各有一个，`Symbol.for` 是**跨 realm 共享**的注册表里的。这不是洁癖：provider 与 Gateway 可能被独立打包，跨 iframe 或 VM 边界时，`instanceof` 和普通 symbol 都失效，只有 `Symbol.for` 能让两边认出同一个标记。`isTypertOwnedValue` 就是靠它判断的（`packages/typert/protocol/src/owned-value.ts:36`）。

**为什么不用引用计数？** 引用计数解决的是「还有几个人用着它」，这里要解决的是「谁负责收尾」。两者在不同场景会给出不同答案：一个对象被引用了三次但没人打算负责释放时，计数说「不能释放」，所有权说「该谁释放谁释放」。跨进程的释放责任更难追——所以这里选了后者：**责任随调用走**。

包装层自己**不持有**资源。`TypertOwnedValue` 里没有引用计数、没有 retain 列表，它只是一个「用完请调这个」的约定。

清理发生在**回复结算之后**。上游 `packages/api/gateway/src/client/remote-events.ts:227` 在 `finally` 里调 `owned?.[Symbol.dispose]()`——也就是回复落地之后，而不是调用结束时。

### 2.4 JSON 边界：什么叫「原样过去」

跨进程传输的基础约定是 JSON 能表达什么。协议层给了两个判定函数，它们的差别只有一处：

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

`isRemoteUplinkItem` 额外允许**顶层** `undefined`——wire 用一个不带 `value` 字段的 `item` 帧表示它。嵌套的 `undefined` 仍然拒绝。

![JSON 边界：能过去与过不去的](figs/dsh-typert-json-boundary.svg)

判定本身严格得超出常规：

| 拒绝的东西 | 为什么 |
| --- | --- |
| `NaN`、无穷大 | 不是合法 JSON 数字 |
| `-0` | `JSON.stringify(-0)` 得到 `0`，会静默改变值 |
| 非 plain 原型的对象 | class 实例序列化后丢原型 |
| symbol 键的属性 | JSON 会丢掉它 |
| 不可枚举属性 | 同上 |
| 稀疏数组 | `JSON.stringify` 会补 `null` |
| 循环引用 | 无法序列化 |

`-0` 那条值得单看。判定函数里写的是：

```ts
// packages/typert/protocol/src/json-value.ts:33
if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0)
```

`Object.is` 而不是 `===`，因为 `===` 分不清 `0` 和 `-0`。而 `Object.is(0, -0)` 是 `false`——正是这里要的。

稀疏数组的判定更绕一点：

```ts
// packages/typert/protocol/src/json-value.ts:39
if (Reflect.ownKeys(value).length !== value.length + 1) return false
```

一个正常数组有 `length` 个索引键，加上 `length` 自身这个键，正好是 `length + 1`。稀疏数组缺了索引键，键数就少于这个值；多一个自定义属性，键数就多于它。这一行同时挡住了稀疏数组和带额外属性的数组。

循环引用靠 `ancestors` 集合挡——它记的是**当前路径上**的对象，不是见过的所有对象（用完就从集合里删掉，见 `packages/typert/protocol/src/json-value.ts:52` 的 `finally`）。所以同一个对象在两个不同分支上各出现一次是合法的，只有真正的环会被拒。

还有一个容易忽略的点：这个判定接受**任何 realm 里构造的 plain 数组与 plain 记录**。注释说明了原因：

> Plain arrays and records built in any JavaScript realm pass, so a value from an isolated Client plugin's iframe passes the same checks as one built by the page.

### 2.5 RemoteError：失败怎么跨过去

跨进程的失败有个麻烦：错误对象的类型在传输后就不成立了。协议层的处理是**不用类型，用结构**：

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

`isDSHRemoteError` 这个**结构标记**是跨 bundle 识别的依据。注释写得很直接：

> Structural marker: cross-realm/bundle identification never uses instanceof.

判定函数 `remoteErrorOf()`（`packages/typert/protocol/src/remote-error.ts:42`）检查标记加 `code` 是字符串，不检查 `instanceof`：

> an Error thrown in another realm (iframe, VM) fails instanceof Error here, so the marker plus the code field is the test.

**判别永远靠 `code`，不靠 `instanceof`。** 这条在类型层也贯彻了：`RemoteFailure` 是 code-判别的联合（`packages/typert/protocol/src/types.ts:119`），所以 `switch (error.code)` 能把 `details` 收窄到对应形态，不需要任何 cast。

错误码本身也是可扩展的：

```ts
// packages/typert/protocol/src/types.ts:103
export interface RemoteErrorDetailsMap {
  'gateway/bad-request': { readonly issues?: readonly object[] }
  'gateway/cancelled': {}
  'gateway/internal': {}
}
```

注释说明了它怎么长：

> universal carrier codes once; the Gateway merges its infrastructure codes and every owner merges its domain codes next to the throwing code.

**每个领域把自己的错误码并进这张表，抛错的地方和码定义待在一起。** 这是「就近声明」：抛 `typert/lookup-unavailable` 的地方，码的定义也在那个包里。

而 `RemoteResult<T>`（`packages/typert/protocol/src/types.ts:130`）把失败折进返回值而不是抛异常：

```ts
export type RemoteResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: RemoteFailure }
```

注释说明了为什么：Remote 面自己就把载体失败折进 error 分支，消费方不需要包一层 try/catch 去捞失败。

### 2.6 RemoteInfo：元数据永远不触网

最后一块是远端信息的求值时机。

`TypertRemoteInfo`（`packages/typert/protocol/src/types.ts:579`）是生成产物导出的东西。它的关键性质是**惰性**：

- `descriptors` 与 `methods` 首次读取时才构建，构建后共享同一个索引
- 每种输入策略的视图、解析器与可选 JSON Schema 投影**各自独立惰性求值并缓存**
- `method.input()` 返回普通解析器，`method.input({ strict: true })` 返回严格解析器，两者是两个独立的缓存项

底层是 `createTypertRemoteInfo(spec, z)`（`packages/typert/protocol/src/remote-info.ts`）。它返回**类实例而不是构造函数**——生成产物里 `TYPERT_REMOTE` 导出的就是这个实例。

`TypertRemoteInputOptions` 只有一个字段：

```ts
// packages/typert/protocol/src/types.ts:547
export interface TypertRemoteInputOptions {
  readonly strict?: boolean
}
```

`strict: false`（也就是 `method.input()`）保留普通 Remote 的处理方式：**接受并剥离未知字段**。`strict: true` 递归拒绝未声明字段，但显式 JSON 值和字典键保持开放，字典的值仍按声明校验。

两条都拒绝额外参数。

**这一层最重要的一条性质：读元数据或 schema 不会发起网络调用。** 上游文档把这条写成承诺，而代码层面的根据在 `remote-info.ts` 的模块头：

> Lazy assembly of generated Remote definitions using caller-supplied Zod; no runtime imports.

这个文件里的 import **全是 `import type`**（`packages/typert/protocol/src/remote-info.ts:3`）。它不持有任何传输层的引用——没有 socket、没有 client、没有任何能发请求的东西。

它的意义在于：Client 端可以放心地把整个 Remote 描述符树加载进来，只在真正调用某个方法时才建立连接。

## 三、它怎么工作：声明合并与调用描述符

### 3.1 四个空接口：声明合并这套扩展点

#### 四个空接口

协议层最独特的手法是**用空接口 + 声明合并**做扩展点。一共四个：

| 空接口 | 谁往里合并 | 定义位置 |
| --- | --- | --- |
| `TypertLookupMap` | 有 Host 对象的业务包 | `packages/typert/protocol/src/types.ts:38` |
| `TypertContextMap` | 有作用域 Context 的业务包 | `packages/typert/protocol/src/types.ts:41` |
| `TypertPrincipalMap` → `PrincipalMap` | 调用方驱动方 | `packages/typert/protocol/src/types.ts:455` |
| `TypertResourceMap` | 拥有身份类型的领域 | `packages/typert/protocol/src/types.ts:57` |

四张表都是空接口：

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

**为什么是声明合并，而不是配置对象？**

因为类型要跟着走。一个配置对象里的 lookup 条目，编译器不知道它的 Host 类型是什么；声明合并里的条目，`TypertLookupHost<Lookup>` 能把它索引出来（`packages/typert/protocol/src/types.ts:24`），于是 `agent: Agent` 这个参数在 wire 上自动投影成 `agentId` 字符串。

`TypertLookup<Host, Wire>` 用两个 `unique symbol` 把 Host 类型与 wire 类型绑在一起（`packages/typert/protocol/src/types.ts:18`）：

```ts
declare const LOOKUP_HOST: unique symbol
declare const LOOKUP_WIRE: unique symbol

export interface TypertLookup<Host, Wire> {
  readonly [LOOKUP_HOST]: Host
  readonly [LOOKUP_WIRE]: Wire
}
```

这两个 symbol 是**模块内部**的——它们不出现在任何 wire 上，也不参与运行时的值比较。它们的唯一作用是让类型层能从一个 map 条目里同时抽出 Host 侧和 wire 侧。

对应的类型投影是：

```ts
// packages/typert/protocol/src/types.ts:88
export type RemoteWireValue<Value> = Value extends TypertLookupHost<TypertLookupEntry>
  ? TypertLookupWire<TypertLookupEntry>
  : Value extends TypertContextWire<TypertContextEntry>
    ? TypertContextWire<TypertContextEntry>
    : Value
```

参数类型逐个套上去，就得到 wire 参数的类型。

#### 为什么要用四个独立的 map

四个 map 看起来可以合成一个。合成之后会出两个问题。

**第一，归属不同。** `TypertLookupMap` 声明的是「我这个业务包里有一个 Host 对象类型，它在 wire 上是另一个类型」。`TypertContextMap` 声明的是「我这个作用域 Context 在 wire 上有身份」。前者是**类型投影**，后者是**运行时解析**——前者参与 wire 形状，后者参与调用路由。

**第二，存活期不同。** 第 19 篇讲过一条硬规则：lookup 的 wire 声明在 provider 卸载后仍然保留，Context 声明不会。

原因在各自的数据结构里。`LookupStore` 有两个 map——`providers` 与 `definitions`；`ContextStore` 只有一个。协议层这边，声明合并出来的两个 map 也是两套：`TypertLookupDefinition`（`packages/typert/protocol/src/types.ts:674`）是**持久声明**，而 `TypertHostContextAdapter`（`packages/typert/protocol/src/types.ts:688`）是**活的适配器**。

`TypertLookupDefinition` 的注释说得很准：

> Stable wire declaration retained after a lookup provider unloads.

而 `TypertClientContextAdapter` 需要**双向**映射（`packages/typert/protocol/src/types.ts:709`）：作用域调用从 Client Context 发起，而转发的 Host 事件要在 Client 侧解析它的显式 wire 身份。这解释了为什么 Context 声明不需要保留层——它的 wire identity 由适配器自己拥有，适配器卸载了，声明也就不存在了。

### 3.2 调用描述符里放了什么，不放什么

#### descriptor 是本地反射，不是 wire message

上一篇提过一句，这里值得展开：`InvocationDescriptor`（`packages/typert/protocol/src/types.ts:389`）是**本地反射信息，不是 wire message**。

它描述的东西比 wire 上的多：

- `id`：全局稳定的生成身份
- `service`：拥有该方法的 Cordis 服务键
- `namespace`：wire 命名空间，默认等于服务键
- `method`：公开的实例方法名
- `implementation`：导出名是别名时真正被调用的服务成员
- `invocation`：接收者选择模式
- `parameters`：有序业务参数
- `uplink`：流方法的上行 codec
- `cancellation`：取消参数的位置
- `result`：结果 codec
- `sourceLocation`：源码位置，只用于诊断

真正过 wire 的只有两样：**endpoint**（namespace + method）与**具名 args**。

descriptor 之所以要这么厚，是因为它是**网关派发时的依据**。网关读它来知道：这个端点归谁、参数怎么解析、结果怎么校验、取消信号注入到哪个参数。

#### 接收者有两种模式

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

`direct` 是普通方法，接收者是服务实例本身。`context` 是作用域方法——接收者由一个 wire 身份决定。

`context` 模式带自己的 codec，因为那个 wire 身份本身也要过边界校验。

#### 取消与上行：两样不进 args 的东西

`cancellation` 字段只记一个保留参数名：

```ts
readonly cancellation?: {
  /** Reserved final Host method parameter. */
  readonly parameter: 'signal'
}
```

**取消信号是注入的，绝不成为 JSON 参数。** 源码注释把它和 lookup 放在一起说：生成器把 `signal: AbortSignal` 声明成最后一个参数，方法就自动获得协作式取消。

`uplink` 字段同理——上行项不进参数列表，方法通过 `ctx.invocation.uplink()` 读它们。

这两样东西的共同点：**它们是「这次调用的过程」，不是「这次调用的数据」。** 所以它们不占用 wire 字段，也不出现在 `args` 里。

#### scope：一个可选的投影

`scope` 字段（`packages/typert/protocol/src/types.ts:414`）是 direct 方法上的一个可选投影：

```ts
readonly scope?: {
  readonly context: string
  readonly wire: string
}
```

意思是「这个 direct 方法的某个 lookup 参数，其实由某个 Client Context 提供身份」。字段 `wire` 指出被替换掉的那个 lookup 参数的 wire 名。


## 四、哪些地方故意不降级：strict 的两个含义与缺席的投影

### 4.1 五处刻意的收窄

#### 「严格」这个词在这套代码里有两个意思

这是最容易踩的一个坑。

**第一个 strict**：`TypertCodec` 的 `mode: 'strict'`——生成器唯一产出的形态，携带 `typeSymbol` 与 `create()`。

**第二个 strict**：`method.input({ strict: true })`——输入校验策略，递归拒绝未声明字段。

两者**没有关系**。一个方法可以是 `mode: 'src-json'` 的 codec，同时提供 `strict: true` 的输入视图；也可以是 `mode: 'strict'` 的 codec，而输入视图是普通的。

判断一个方法是不是「类型安全的」，要看三个东西：codec 的 mode、输入视图的 strict、以及**参数有没有对应 lookup 条目**。只看一个会看错。

#### `acceptsUndefined` 只在显式声明时成立

参数描述里有个字段：

```ts
/** Missing wire fields decode to `undefined` only for an explicitly declared `T | undefined`. */
readonly acceptsUndefined?: true
```

**缺失的 wire 字段只解成 `undefined`，而且只在参数类型显式声明成 `T | undefined` 时。** 参数是 `T` 而 wire 上少传了这个字段，解码失败，不是补 `undefined`。

这条防止的是一类很难查的故障：Host 侧拿到一个 `undefined`，往 `.someField` 上访问就炸了，而错误信息指向的是业务代码，不是参数校验。

#### 唯一允许缺席的是 JSON Schema 投影

`TypertRemoteValue`（`packages/typert/protocol/src/types.ts:535`）有三个字段：

```ts
export interface TypertRemoteValue<Value = unknown> {
  readonly create: () => TypertSchema<Value>
  readonly description?: string | undefined
  readonly jsonSchema?: ...
  readonly jsonSchemaError?: string | undefined
}
```

注释里那句「Present when the value is representable in the tool-schema subset without losing constraints」是重点：**JSON Schema 投影只在不丢约束时才在**。投影不出来时，写的是 `jsonSchemaError`，不是更宽松的 schema。

`TypertSchema` 那一侧也有约束：

```ts
export interface TypertSchema<Output = unknown> {
  readonly parse: (value: unknown) => Output
  ...
}
```

原始 spec 要求 Zod factory，而面向消费方的 `TypertSchema<T>` **只保证 `parse(value: unknown): T`**。上游注释把这条写明：「TypertSchema 保证解析能力，不保证任意 Zod 操作」。

这意味着：`create()` 返回的东西可以 `parse`，但别指望它有 `.optional()`、`.extend()` 这类 Zod 专属方法。**协议层承诺的是解析，不是 Zod。**

#### `isTypertRemoteMethod` 收窄到什么程度

Registry 的查询方拿到的是基础 descriptor。要用它直接调用，需要 `isTypertRemoteMethod(descriptor)` 收窄。

上游说明了收窄的边界：

> 该守卫将输入暴露为 `object`、输出暴露为 `unknown`，不提供依赖端点的泛型。

收窄之后你得到「能调」这个能力，但**拿不回精确的泛型**。精确类型只在**生成产物实例内部**成立——`TYPERT_REMOTE.methods[endpoint]` 那个索引才有。

这是一条设计取舍：运行时注册表是**动态**的，它按 endpoint 字符串索引，编译期不可能知道某个字符串对应哪个泛型。要精确类型，只能回到生成产物那个静态索引。

#### 描述符的 id 与历史

`id` 是「全局稳定的生成身份」（`packages/typert/protocol/src/types.ts:391`）。它跟 endpoint 是两回事：endpoint 是 `namespace/method`，用来派发；id 是生成期算出来的身份，用来防重复。


## 五、代价：六组词汇各自的边界

| 机制 | 代价 | 什么时候开始咬人 |
| --- | --- | --- |
| 声明合并做扩展点 | 扩展点没有编译期检查表，只有一个空接口 | 合并进来的条目名字拼错，类型层静默不生效 |
| principal 不含凭据 | 无法凭 principal 判权限，只能判身份 | 想「凭 token 放行」时 |
| 资源相互独立 | 一次调用碰多个资源，要给多条策略 | 方法同时读 session 和 workspace 时 |
| 访问控制不检查遗漏资源 | 少声明一个资源 = 少一次判定 | 方法加了新参数、忘了配 resources 时 |
| 所有权转移而非引用计数 | 释放责任只有一个 holder | 一次调用里转交给第三方时 |
| JSON 边界严 | 边界上不能带任何非 JSON 东西 | 需要传 `Date`、`Map`、class 时 |
| 错误用结构而非类型 | 判别靠 `code` 字符串 | 拼错码字符串，编译器不管 |
| `TypertSchema` 只保证 parse | 拿不到 Zod 的完整操作 | 想在消费侧 `extend()` 一个 schema 时 |
| `isTypertRemoteMethod` 收窄到 unknown | 动态查询拿不到精确类型 | 从注册表按字符串取方法时 |

有两笔账特别值得说。

**第一笔：声明合并的静默失败。**

声明合并写错名字——比如把 `TypertLookupMap` 写成 `TypertLookupMaps`——TypeScript 不报错，合并只是没发生。后果是那个 lookup 条目**在类型层不存在**：参数不再被投影成 wire 身份，而运行时如果真注册了 provider，两边就对不上。

这类故障的特征是「类型检查全过，运行时行为诡异」。

**第二笔：principal 与凭据的分离。**

principal 不含凭据，是为了能安全地持久化。但这也意味着**访问控制只能判身份，不能判凭据强度**。一个持有 `service-account` principal 的调用方，和一个持有 `owner` principal 的调用方，在 policy 眼里只是两个 kind。

这意味着「这个凭据本身有效吗」的问题，被推给了连接层——Peer 是怎么被接纳的。协议层不回答。

## 六、怎么验证：协议层的七条故障注入

### 6.1 协议层的七条注入

这一层的验证全是**注入故障、观察现象**，因为协议层几乎没有运行时逻辑。

#### 验证「wire 字段设置不了身份」

在 Client 侧往 args 里塞一个伪造的 principal 字段：

```ts
await remote.goal.create({ objective: 'x', principal: { kind: 'owner' } })
```

期望现象：调用要么失败（多余参数被拒），要么 `principal` 字段被当作未声明字段剥离，**Host 侧 `principalOf()` 仍然返回真实的调用方身份**。任何一种结果都说明 wire 字段没进到身份判定里。

#### 验证「资源遗漏不会静默放行」

给一个方法加一个新参数，但**故意不给它配 `resources` 读取函数**：

```ts
@Remote({ resources: { session: r => r.sessionId } })
async read(sessionId: string, extra: string) { ... }
```

期望现象：这次调用只判定 `session` 资源，判定依据是 `extra` 参数之前的部分。**关键是确认 `extra` 没有让判定范围变宽**——如果判定结果与配了 `extra` 的资源读取函数时相同，说明遗漏资源确实不受检查。

#### 验证「卸载之后声明还在」

挂载一个带 lookup 声明的 provider，然后卸载它，再发一次调用：

```ts
// 先让 provider 挂上，调用一次成功
// 再卸载 provider（ctx.effect 的 disposer 跑掉）
// 再调用一次
```

期望现象：**调用失败**，报「lookup 不可用」，而不是把 wire 上的字符串当成普通业务对象接受。第 19 篇讲的正是这条——声明是持久事实。

对照实验：卸载一个 Context adapter 之后再调用，期望是 `undefined`（Context 侧没有保留层）。

#### 验证「所有权只释放一次」

用一个会记调用次数的 `release`：

```ts
let released = 0
const owned = typertOwnedValue(ctx, () => { released += 1 })
```

把它交给一个 Client Context adapter，然后**在调用正常结算后**再手动 dispose 一次。

期望现象：`released` 是 1，不是 2。幂等性成立。

#### 验证「JSON 边界拒绝嵌套 undefined」

```ts
isRemoteJsonValue({ a: undefined })   // false
isRemoteJsonValue(undefined)          // false
isRemoteUplinkItem(undefined)         // true
```

期望现象：前两个 `false`，第三个 `true`。再试 `isRemoteJsonValue([1, , 3])`（稀疏数组）——期望 `false`。

#### 验证「错误靠 code 判别，不靠 instanceof」

在 Client 侧故意构造一个跨 realm 的错误，或者直接把 `RemoteError` 的结构标记去掉再抛。

期望现象：**判定走 `remoteErrorOf()` 仍然能识别**，而 `instanceof RemoteError` 失败。这正是「判别永远靠 code」的实践意义。

#### 验证「读元数据不触网」

在没有任何连接的情况下，读取 `TYPERT_REMOTE.descriptors`、访问 `methods[endpoint].input().create()`。

期望现象：全部成功返回，**没有建立任何网络连接**。这一条是 Client 端「可以放心预加载整棵描述符树」的前提。


## 七、还能接什么：协议层与运行时两侧的接口

### 7.1 协议层与生成器、注册表、网关的关系

#### 与生成器的关系

协议层是生成器的**输入也是输出**：生成器读协议层的类型定义来生成产物，生成的产物再实现协议层的契约。

`TypertRemoteSpec`（`packages/typert/protocol/src/types.ts:612`）是生成器产出物的形状，`TypertRemoteMethodSpec`（`packages/typert/protocol/src/types.ts:604`）是它的方法条目。

生成器产出的 `./remote` 里，`TYPERT_REMOTE` 就是 `createTypertRemoteInfo(spec, z)` 的结果。

#### 与注册表的关系

注册表（`packages/typert/registry`）保存的是协议层类型定义的**实例**。它不定义任何类型，只持有它们。

`TypertContribution`（`packages/typert/registry/src/types.ts:82`）里装的是 `InvocationDescriptor` 数组——协议层那个类型。

#### 与网关的关系

网关（`packages/api/gateway`）消费 `InvocationDescriptor`，但**只用到其中一部分**：`namespace`、`method`、`parameters`、`result`、`invocation`、`cancellation`、`uplink`。

`id`、`sourceLocation`、`description` 这些它用不上——那些是给诊断和注册表用的。

#### 与访问控制的关系

访问控制在 `packages/api/remote-access`，它读协议层定义的 `RemoteAccessResource`，用 `Principal` 判定。

**协议层只定义词汇，不做判定。** 这是这一层边界的总原则。

### 7.2 这套词汇还能接什么

#### 加一个新的 principal

声明合并，往 `PrincipalMap` 里加一条：

```ts
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    serviceAccount: { readonly kind: 'service-account'; readonly tenant: string }
  }
}
```

`Principal` 类型自动跟着长，访问控制的 policy 读到新的 `kind` 就有了新分支。不需要改协议层任何一行。

#### 加一种资源

同样靠声明合并：拥有身份类型的领域往 `TypertResourceMap` 里并一条 `TypertResource<Id>`。并完之后怎么把它登记到运行时，第 21 篇讲那一步。

**`global` 这个名字是保留的**——内置的无身份资源不是领域能拥有的东西。

#### 加一条错误码

往 `RemoteErrorDetailsMap` 里并一条，码的名字带上命名空间前缀（`gateway/bad-request` 就是这么写的）。抛错的地方与码的定义在同一个包里。

#### 这套词汇的适用边界

这六组词汇是为**同步、单请求、可取消**的 RPC 设计的。流式调用靠 `uplink` 补，但也只补了一项能力。

如果要做的是**事件流**、**双向同步**、**批量提交**，这套词汇不够用——它没有为「服务端主动推送」设计任何东西。上游的 Remote 事件走的是另一条路（`TypertForwardableEvent`，`packages/typert/protocol/src/types.ts:222`），不在这六个词汇的范围里。


## 自检清单

- [ ] 你的跨进程接口，调用方身份是连接层给的，还是调用方自己声明的？
- [ ] 身份里含不含凭据？它会不会被持久化到日志里？
- [ ] 一次调用碰了哪些资源？访问控制是按资源判的，还是按方法判的？
- [ ] 新加的参数配了资源读取函数吗？遗漏的资源会被检查吗？
- [ ] 借给对端的东西，释放责任在谁？重复释放会怎样？
- [ ] 跨 bundle 的标记用的是 `Symbol.for` 还是普通 symbol？
- [ ] 你的跨进程值里有没有 `-0`、`NaN`、稀疏数组、class 实例？
- [ ] 失败怎么被识别——靠 `code` 还是靠 `instanceof`？
- [ ] 消费方拿到的 schema 能 `parse` 之外的事吗？如果需要，那是违约不是用法错误。
- [ ] 读元数据会不会触发连接？如果会，元数据就不能自由预加载。

## 小结

这一层做的是**立词汇表**：跨进程调用要用的那些词，各自由谁定义、边界划在哪里，都写死在这一个包里。

底下那四件事各自有主：身份归连接层，资源归访问控制服务，所有权归 Gateway，边界归协议层自己。**协议层只提供词汇，不替任何一方做判定。**

最值得学的地方是**「身份只有一个来源」这条铁律**。principal 由进程内 Host 代码在 Peer 创建时固定，wire 字段设置不了它——这一条让整套访问控制可以被信任。而它能成立，靠的是 `PeerScope` 这个词把「连接层的事」和「协议层的事」分开：协议层只定义 principal 这个词汇，判定在别处。

另一个值得学的是**「宁可缺席也不降级」的边界划得准**。JSON Schema 投影不出来时写 `jsonSchemaError` 而不是更宽松的 schema；`TypertSchema` 只保证 `parse` 不保证 Zod 操作；`isTypertRemoteMethod` 收窄到 `unknown` 而不是假装精确。每一处都在同一个位置留了个洞，但都不在「数据能不能安全过去」这条线上。

最贵的地方在**声明合并的静默失败**，以及**principal 与凭据的分离**。前者让扩展点拼错名字时类型检查全过、运行时行为诡异；后者让访问控制只能判身份不能判凭据强度，把「凭据本身有效吗」这个问题推给了连接层。这两笔账在顺利时完全看不出来，只有在一个 lookup 条目拼错、或一次需要凭据强度判定的调用被拒时，才现形。

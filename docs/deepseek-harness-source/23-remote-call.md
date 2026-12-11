---
title: 一次远程调用的九道闸门
desc: DeepSeek Harness 源码手记第 23 篇：Typert 网关怎么把一个类型化调用从 Client 送到 Host——描述符解析、参数校验、访问控制、身份解析、方法派发、结果编码，每一道闸门各拦什么。
date: 2027-01-01
section: 源码手记
slug: remote-call
---

> **接哪条线**：这一辑前三篇分别讲了契约层的词汇、注册表的保管、装载器的收养。这一篇把它们合起来：**一个调用从浏览器发出到 Host 业务方法返回，中间经过哪几道闸门，每道闸门各拦什么。** 对象是 `packages/api/gateway/`，核心文件一千七百多行，它是整套类型系统的兑现点。
>
> **读完能回答**：九道闸门的顺序为什么是这个顺序，访问控制为什么必须排在身份解析之前；严格定义被撤销之后为什么不许退回宽松路径；资源是怎么从参数里算出来的，算不出来时为什么必须拒绝；provider 自己抛的业务错误码为什么能原样过到客户端。
>
> **下一篇**：全系列到这里收尾。第四辑五篇合起来给的是一套完整的方法——**把类型当契约，在编译期固化，在运行期逐层守住**：契约怎么生成（19）、契约由什么词组成（20）、产物怎么保管（21）、产物怎么被发现（22）、一次调用怎么走完（23）。读完这一辑，你能在 `packages/typert/` 下的任何一个包里指出它属于哪一层，也能说出它拒绝了什么。

## 一、这一层解决什么问题：一次远程调用难在哪

先说清问题。

一次类型化调用要过九道闸门：

![一次远程调用的九道闸门](figs/dsh-typert-gateway-gates.svg)

每一道都可能在某个维度上失败，而**不同维度需要不同的处置**。参数不合法是可预期的客户端错误；provider 不可用是部署问题；访问被拒是权限问题；方法不存在是代码问题。

难点在于：**这些检查的顺序不能随便排。** 顺序错了，症状就会跑到不该出现的地方。

举两个具体的例子。

**第一个：访问控制必须排在身份解析之前。**

一次调用带一个 `agentId` 参数，它是个 lookup——需要查 provider 才能变成活的 Agent 对象。这个 Agent 对象属于某个 session，而访问控制要判「这个调用方能不能碰这个 session」。

那么顺序该怎样？

- **先解析身份，再判访问**：查 provider 拿到 Agent 对象 → 读出它属于哪个 session → 判定。结果是：一次**注定被拒**的调用，仍然触发了 provider 的查找。
- **先判访问，再解析身份**：从原始 wire 值读出 session 身份（`agentId` 本身就是 session 身份）→ 判定 → 拒绝。**被拒的调用没有激活任何东西。**

源码的注释写得很直白：

```ts
// packages/api/gateway/src/index.ts:779
// Access precedes lookup resolution, so a refused call activates nothing.
```

**第二个：严格定义被撤销之后，不许降级。**

第 21 篇讲过 `hasSeen()` 这个只增不减的历史集。网关这里是它的用武之地：

```ts
// packages/api/gateway/src/index.ts:855
private resolveDescriptor(namespace: string, method: string, endpoint: string): InvocationDescriptor {
  const strict = this.ctx.typert.local.get(endpoint)
  if (strict !== undefined) return strict
  if (this.ctx.typert.local.hasSeen(endpoint)) {
    throw new TypertGatewayError(
      'gateway/definition-unavailable',
      endpoint,
      'its strict definition was withdrawn and SRC fallback is forbidden',
    )
  }
  return this.resolveSrcDescriptor(namespace, method, endpoint)
}
```

**端点曾经有过严格定义，就永远不许退回宽松路径。** 否则一次热重载就会把类型化调用悄悄降级成只保证 JSON 安全的调用——而且没有任何地方会报。

## 二、词汇：闸门、调用描述符与端点

闸门、描述符、Principal、资源、lookup、codec 是同一批词，先看它们在这条链路上各管哪一段（完整定义见[术语表](/categories/deepseek-harness/glossary/)）。

| 词 | 一句话 |
| --- | --- |
| 闸门 | 一次调用通过的一道检查；九道闸门的顺序不能随便排 |
| 调用描述符 | 一个方法被开放之后本地反射出来的全部信息；它留在两端本地，不过 wire |
| Principal | 调用方的身份；由连接层在 Peer 创建时固定，任何 wire 字段都设置不了它 |
| 资源 | 一次调用碰到的、可以被授权的东西；算不出来时必须拒绝 |
| lookup | Host 对象在 wire 上的一层身份；身份在访问控制之后才解析 |
| codec | 一个边界值怎么被校验与转换的契约；`strict` 与 `src-json` 是两条路径的分界 |

九道闸门都在 `prepareInvocation` 里排成一条直线。顺序本身是一条规则——挪动任何两道，拒绝与放行的结果就会变。

## 三、它怎么工作：从描述符到方法派发

### 3.1 描述符的两个来源与三道锁

#### 严格定义与 SRC 兜底

网关找描述符有两条路。

**第一条是严格定义**——第 22 篇那套装载器注册进来的产物。它来自编译期固化的类型，带完整的参数描述、codec、scope、取消槽位。

**第二条是源码兜底**（SRC）。有些包没有走完整的生成流程——比如手写了一个 `@Remote` 标记的方法，但没产出 `./typert` 产物。网关扫一遍所有活的服务类，找上面挂的 `typertRemote` 绑定：

```ts
// packages/api/gateway/src/index.ts:378
private collectSrcClaims(): ReadonlySet<string> {
```

扫的是 `ctx.reflect.props` 里类型为 `service` 的服务，取出它们的 `typertRemote` 绑定。

![两个描述符来源与三道锁](figs/dsh-typert-descriptor-sources.svg)

**这条路的产物是弱的。** SRC 的描述符从 JavaScript 签名里读参数名——它看不到哪些参数是可选的，因为编译后可选性信息已经没了。所以它只能保证输入是 JSON 安全值，恢复不了结构类型。

#### 兜底路径的三道锁

SRC 路径不是随便就能走的。

**第一道：端点必须唯一。**

```ts
// packages/api/gateway/src/index.ts:888
if (candidates.length > 1) {
  throw new TypertGatewayError(
    'gateway/ambiguous-endpoint',
    endpoint,
    `multiple active Services export this endpoint: ${candidates.map(candidate => candidate.service).sort().join(', ')}`,
  )
}
```

**多个活服务导出同一个端点 → 拒绝。** 错误信息把冲突的服务名都列出来。

**第二道：见过严格定义就不许降级。** 就是上面那段 `hasSeen` 检查。

**第三道：SRC 描述符的 codec 是 `src-json`。**

```ts
// packages/api/gateway/src/index.ts:155
const SRC_JSON_CODEC: TypertCodec = { mode: 'src-json' }
```

整个网关里只有这一个常量是 `src-json` 的 codec，它专供 SRC 路径使用。第 22 篇讲过：装载器只接受 strict codec。**所以 `src-json` 只能从 SRC 这条路进来**——这是两条路径在类型上的分界。

#### 参数的省略规则

`assertExactArguments`（`packages/api/gateway/src/index.ts:1607`）检查 args 与描述符的字段集是否精确匹配。多一个字段、少一个字段，都报 `gateway/arguments-invalid`。

但「少一个字段」有个例外：

```ts
// packages/api/gateway/src/index.ts:1623
const acceptsMissing = new Set(descriptor.parameters
  .filter(parameter => parameter.source === 'json'
    && (parameter.acceptsUndefined === true || parameter.codec.mode === 'src-json'))
  .map(parameter => parameter.wire))
```

**两种参数可以省**：显式声明了 `T | undefined` 的 JSON 参数，以及 SRC 路径的全部 JSON 参数。

第二个是必须的——SRC 从 JavaScript 签名里读参数名，看不出哪个可选，所以只能全放。注释说得很清楚：

> A JSON field may be omitted when the strict descriptor declares absence, and always under SRC.

而 **lookup 身份永远不可省**——它没有 `acceptsUndefined` 这一条。

### 3.2 九道闸门：从 peer 存活到方法派发

网关的核心是 `prepareInvocation`（`packages/api/gateway/src/index.ts:770`）。它把一次请求变成一份「可以直接调」的调用。

#### 第一步：peer 还活着吗

```ts
// packages/api/gateway/src/index.ts:775
const endpoint = endpointOf(request.namespace, request.method)
assertPeerLive(request.peer, endpoint)
```

`assertPeerLive`（`packages/api/gateway/src/index.ts:1283`）检查 peer 有没有被 dispose。**这一步在最前面**——对一个已经断开的连接做后面的检查全是浪费。

#### 第二步：描述符

就是 2.1 节的 `resolveDescriptor`。

#### 第三步：args 与描述符精确匹配

`assertExactArguments`。多字段、少字段、args 不是 plain object，都在这一步被拒。

#### 第四步：JSON 参数解码

```ts
// packages/api/gateway/src/index.ts:1657
function decode(codec: TypertCodec, value: unknown, endpoint: string, field: string): unknown {
  try {
    if (codec.mode === 'strict') {
      value = codec.create().parse(value)
      if (value === undefined) return value
    }
    assertJsonValue(value, new Set())
    return value
  } catch (cause) {
    throw new TypertGatewayError(
      'gateway/input-invalid', endpoint,
      `wire field ${JSON.stringify(field)} failed boundary validation`,
      { cause, field },
    )
  }
}
```

**strict codec 先 parse，再做 JSON 安全检查。** 顺序有讲究：parse 之后的对象是 Zod 构造出来的，天然是 plain 的；反过来先查 JSON 安全再 parse，等于让 Zod 收到一个可能有原型的对象。

`assertJsonValue` 是第 20 篇那套边界的运行时版本，规则一致：非有限数、非 plain 原型、循环引用、稀疏数组、装饰过的数组都不行。

![参数解析的两条路](figs/dsh-typert-parameter-paths.svg)

**只有 JSON 参数走这一步。** lookup 身份保持 wire 原值：

```ts
// packages/api/gateway/src/index.ts:1652
entries.push([parameter.wire, parameter.source === 'json' ? decode(parameter.codec, value, endpoint, parameter.wire) : value])
```

注释说得很清楚：

> Lookup and Context identities keep their wire values; dispatch decodes and resolves them only after the access check.

**身份在访问控制之前不解码。** 因为访问控制要用的正是那个原始 wire 值。

#### 第五步：访问控制

```ts
// packages/api/gateway/src/index.ts:783
if (request.peer.principal.kind !== 'owner') {
  const resources = callResources(
    this.ctx.typert,
    this.resourceReaders(descriptor),
    descriptor,
    validated,
    request.signal ?? NEVER_ABORTED_SIGNAL,
  )
  const decision: RemoteAccessDecision = resources === undefined
    ? { kind: 'deny', reason: 'resource-invalid' }
    : this.ctx.remoteAccess.decide({
      principal: request.peer.principal,
      action: `${descriptor.namespace}/${descriptor.method}`,
      resources,
      args: validated,
    })
  if (decision.kind === 'deny') {
    throw new RemoteError('remote-access/denied', `remote access: ${endpoint}: access denied (${decision.reason})`, {
      action: endpoint,
      reason: decision.reason,
    })
  }
}
```

三件事值得注意：

![网关的失败码表](figs/dsh-typert-gateway-errors.svg)

**第一，owner 直接跳过。** `principal.kind !== 'owner'` 才判。owner 是这台 Host 的主人，不需要被判。

**第二，资源算不出来 = 拒绝。** `resources === undefined` 时判定是 `deny`，理由 `resource-invalid`。

**这是第 20 篇那条警告的兑现**：「访问控制从不检查被遗漏的资源」。资源算不出来时，正确的处置是**拒绝**，不是当成 global 放过去。

**第三，判定用的是已校验的参数。** `args: validated` 传的是 decode 之后的值。

#### 第六步：接收者的 Context

`resolveReceiverContext`（`packages/api/gateway/src/index.ts:991`）处理作用域方法：

```ts
// packages/api/gateway/src/index.ts:996
if (descriptor.invocation.kind === 'direct') return this.ctx
```

**direct 方法直接返回网关自己的 ctx。** 作用域方法要按 wire 身份找活的 Host Context：

```ts
// packages/api/gateway/src/index.ts:1000
const provider = this.ctx.typert.contexts.getHost(invocation.context)
if (provider === undefined) {
  throw new TypertGatewayError('gateway/context-unavailable', endpoint, ...)
}
```

然后是**一致性检查**：

```ts
// packages/api/gateway/src/index.ts:1008
if (provider.wire !== invocation.wire
  || (invocation.codec.mode === 'strict' && provider.wireTypeSymbol !== invocation.codec.wireTypeSymbol)) {
  throw new TypertGatewayError('gateway/provider-mismatch', endpoint, ...)
}
```

**provider 的 wire 字段名与类型符号必须与描述符一致。**

这条检查防的是一类很难查的故障：描述符是编译期生成的（说 wire 字段叫 `sessionId`），provider 是运行时注册的（说自己叫 `sessionID`）。两边对不上时，**查找会失败或者查到错的东西**。

注意条件里的 `parameter.codec.mode === 'strict'`——只有 strict codec 才比类型符号。SRC 路径的 codec 是 `src-json`，没有类型符号可比。

#### 第七步：服务实例

```ts
// packages/api/gateway/src/index.ts:807
const receiver: unknown = receiverContext.get(descriptor.service)
if (!isObject(receiver)) {
  throw new TypertGatewayError('gateway/service-unavailable', endpoint, ...)
}
validateBinding(receiver, descriptor.service, descriptor.namespace, endpoint)
```

两件事：**服务得活着**（否则 `gateway/service-unavailable`），**绑定得合法**（`validateBinding` 检查服务上的 `typertRemote` 绑定与描述符的 namespace 一致）。

#### 第八步：参数解析

```ts
// packages/api/gateway/src/index.ts:815
const args = await Promise.all(descriptor.parameters.map(parameter =>
  this.resolveParameter(parameter, validated, endpoint)))
```

**并行解析所有参数。** 每个 lookup 参数独立解析，互不依赖。

`resolveParameter`（`packages/api/gateway/src/index.ts:1039`）里的判定链：

| 情况 | 错误码 |
| --- | --- |
| lookup 参数没有 provider key | `gateway/lookup-unavailable` |
| provider 不存在 | `gateway/lookup-unavailable` |
| provider 与严格定义不匹配 | `gateway/provider-mismatch` |
| provider 抛错 | `gateway/lookup-failed` |
| provider 解析出 `undefined` | `gateway/lookup-not-found` |

**「provider 不存在」与「provider 解析不出」是两个不同的错误码。** 前者是部署问题（没注册），后者是数据问题（那个身份不存在）。诊断时差别很大。

而 provider 抛错时有一段特殊处理：

```ts
// packages/api/gateway/src/index.ts:1080
} catch (cause) {
  if (remoteErrorOf(cause) !== undefined) throw cause
  throw new TypertGatewayError('gateway/lookup-failed', endpoint, ...)
}
```

**provider 自己抛的 `RemoteError` 原样透传，不被包装。** 第 20 篇讲过：领域可以往 `RemoteErrorDetailsMap` 里并自己的码，码与抛错处在一起。这个透传让那个约定成立——否则领域精心定义的错误码会被网关的通用码盖掉。

#### 第九步：方法与派发

```ts
// packages/api/gateway/src/index.ts:836
const implementation = descriptor.implementation ?? descriptor.method
const method: unknown = Reflect.get(callReceiver, implementation)
if (typeof method !== 'function') {
  throw new TypertGatewayError('gateway/method-unavailable', endpoint, ...)
}
```

`implementation` 是「导出名是别名时真正被调用的服务成员」——第 20 篇讲过这个字段。

而 `callReceiver` 的构造是这一层最巧妙的一处：

```ts
// packages/api/gateway/src/index.ts:835
const callReceiver = receiverContext.extend({ invocation }).get(descriptor.service) as object
```

源码注释解释了这个技巧：

> The method runs on a Service view bound to a Context carrying this call: Cordis rebinds `this.ctx` to the accessing Context, so `this.ctx.invocation` is this call and nothing travels through the parameter list.

**`this.ctx.invocation` 是通过 Context 扩展传进去的，不是通过参数列表。**

这就是第 20 篇讲的那个约定——`RemoteInvocation` 里说的：「Gateway derives the receiver from a Context that carries it, so no parameter is injected and nothing crosses the wire」。

**业务方法的签名里因此不会出现 `invocation` 参数。** 它通过 `this.ctx.invocation` 拿——如果它需要 principal，就调 `principalOf(this.ctx.invocation)`。

### 3.3 资源怎么算出来

`callResources`（`packages/api/gateway/src/access.ts:40`）是访问控制的输入。它算的是「这次调用碰了哪些资源」。

![资源从哪来：三个来源，后者覆盖前者](figs/dsh-typert-resource-sources.svg)

#### 三个来源，后者覆盖前者

```ts
// packages/api/gateway/src/access.ts:48
const sources = new Map<string, () => ResourceIds>()
```

`Map` 的 key 是**资源种类**。所以同一个种类只有一个来源生效。填入顺序是：

1. **注册的默认规则**（`ctx.typert.resources`）——按种类
2. **lookup 参数与 Context 身份**声明的种类
3. **方法自己的 `resources` 读取函数**

注释说得很清楚：

```ts
// packages/api/gateway/src/access.ts:47
// Each later source replaces an earlier one for its kind and keeps the kind's position.
```

**后填的覆盖先填的，但保持它在 Map 里的位置。**

这就是第 17 篇提过的「每个资源种类各有一个赢家」——**但赢家是按种类算的，不是按资源算的。**

一个 `session` 种类下，方法可能碰三个不同的 session。而 `resources` 读取函数可以返回多个 id：

```ts
// packages/api/gateway/src/access.ts:140
if (value === undefined) return absent
if (!Array.isArray(value)) return [value]
return value.length === 0 ? 'invalid' : value
```

**读取函数返回一个列表，就命名多个资源。** 空列表算「无效」——不是「没有资源」。

#### 读取函数的参数是位置参数

```ts
// packages/api/gateway/src/access.ts:49
const positionalArgs: readonly unknown[] = [
  ...descriptor.parameters.map(parameter => args[parameter.wire]),
  ...descriptor.cancellation === undefined ? [] : [signal],
]
```

**读取函数收到的是位置参数，不是具名参数。** 参数顺序跟描述符里的顺序一致，取消信号在最后（如果有取消槽位）。

这样读取函数的类型能从被装饰的方法推断出来——第 20 篇讲过：`@Remote({ name: 'page', resources: { session: request => request.address.sessionId } })` 里的 `request` 类型就是方法第一个参数的类型。

#### lookup 参数自动贡献资源

```ts
// packages/api/gateway/src/access.ts:129
for (const parameter of descriptor.parameters) {
  if (parameter.lookup === undefined) continue
  const kind = typert.typert.lookups.get(parameter.lookup)?.resource
```

**带 Agent 查找参数的方法自带 `session` 资源**，不用额外配置——那个 lookup provider 已经声明了它属于 `session` 种类。

而 Context 身份优先：

```ts
// packages/api/gateway/src/access.ts:123
const receiver = descriptor.invocation
if (receiver.kind === 'context') {
  const kind = typert.contexts.getHost(receiver.context)?.resource
  if (kind !== undefined) add(kind, args[receiver.wire])
}
```

#### 默认 field 的两级查找

```ts
// packages/api/gateway/src/access.ts:165
function defaultFieldId(descriptor, args, field): unknown {
  if (descriptor.parameters.some(parameter => parameter.wire === field)) return args[field]
  for (const parameter of descriptor.parameters) {
    const value = args[parameter.wire]
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    if (!Object.hasOwn(value, field)) return undefined
    const id: unknown = Reflect.get(value, field)
    return id
  }
  return undefined
}
```

**先找顶层参数，再找第一个对象参数的某个字段。**

这解决了一个实际问题：session 身份既可能是 `sessionId` 这个独立参数，也可能是 `request.sessionId` 嵌在某个请求对象里。默认规则两种都认。

注意第二个循环的提前返回：`if (!Object.hasOwn(value, field)) return undefined`——**第一个对象参数没有这个字段，就直接返回 undefined**，不再看后面的参数。这是个刻意的「只看第一个对象参数」的规则。

#### 算不出来就是拒绝

`collect` 函数（`packages/api/gateway/src/access.ts:154`）检查每个 id：

```ts
if (typeof id !== 'string' || id.length === 0) return false
```

**资源 id 必须是非空字符串。** 空串、数组、数字都不行。

而 `callResources` 返回 `undefined` 表示「无效」，网关据此拒绝：

```ts
// packages/api/gateway/src/index.ts:790
const decision: RemoteAccessDecision = resources === undefined
  ? { kind: 'deny', reason: 'resource-invalid' }
```

**「算不出资源」与「资源算出但不许访问」都拒绝，但理由不同。** 前者是配置或数据问题，后者是权限问题。


## 四、哪些地方故意不降级：流与一元、上行与取消

### 4.1 七处刻意的处理

#### 流与一元不能混用

```ts
// packages/api/gateway/src/index.ts:406
if (prepared.descriptor.mode !== undefined) {
  throw new TypertGatewayError('gateway/signature-invalid', ..., 'stream Remote methods must be opened through the stream carrier')
}
```

反过来也有：

```ts
// packages/api/gateway/src/index.ts:441
if (prepared.descriptor.mode === undefined) {
  throw new TypertGatewayError('gateway/signature-invalid', ..., 'unary Remote methods cannot be opened through the stream carrier')
}
```

**方向搞反了就是签名错误。** 这不是「兼容处理」，是明确拒绝——因为两者的语义真的不同（一个返回单个值，一个返回流）。

#### 上行是一次性的

`ctx.invocation.uplink()` 只能调一次：

```ts
// packages/api/gateway/src/index.ts:1456
uplink<In = unknown>(): AsyncIterable<In> {
  if (this.taken) {
    throw new Error(`typert gateway: ${this.uplink_.endpoint}: invocation.uplink() is available once per call`)
  }
  this.taken = true
```

**第二次调用抛错，而不是返回空迭代器。** 空迭代器会让方法以为「Client 没有发任何东西」，而实际是调用方写错了。

而每一项上行条目都要过一遍 codec：

```ts
// packages/api/gateway/src/index.ts:1401
value = next.value === undefined && this.codec.mode === 'src-json'
  ? undefined
  : decode(this.codec, next.value, this.endpoint, 'uplink')
```

**上行项来自浏览器，所以逐项校验。** 校验失败的后果不是「跳过这一项」，而是**中止整条逻辑流**：

```ts
// packages/api/gateway/src/index.ts:1406
// The codec failure (`gateway/input-invalid`, field `uplink`) fails the whole logical stream.
this.abort(failure)
throw failure
```

理由是：一个校验不过的上行项说明这条流的形状与描述符不符，继续读后面的项没有意义。

而**下行项不校验**——它们是 Host 方法产出的值，原样透传。codec 只作用于一元结果。

#### 取消只在方法跑的时候有效

```ts
// packages/api/gateway/src/index.ts:421
finally {
  // A unary call's uplink is readable only while the method runs.
  await prepared.invocation.close()
}
```

**一元调用的上行在方法结束时关闭。** 方法返回后，上行迭代器不再可读。

而取消信号的处理：

```ts
// packages/api/gateway/src/index.ts:417
} catch (error) {
  if (prepared.invocation.signal.aborted) throw remoteCancelled(prepared.endpoint, error)
  throw error
}
```

**方法抛错时，如果信号已经中止，那这个错误被改写成「已取消」。** 因为取消导致的异常和真实的业务异常应该区分开——前者不是 bug。

#### 取消信号不进参数列表

```ts
// packages/api/gateway/src/index.ts:825
if (descriptor.cancellation !== undefined) args.push(signal)
```

**只有声明了取消槽位的方法才拿到这个参数。** 而且它是**追加**在最后的——业务参数的位置不受影响。

第 20 篇讲过这条：取消是「这次调用的过程」，不是「这次调用的数据」，所以它不占用 wire 字段。

#### 结果编码：字节被摘出去

一元结果走 `encodeRpcResult`（`packages/api/gateway/src/index.ts:1100`），它按 descriptor 的 result codec 处理字节。

`encodeRuntimeResult`（`packages/api/gateway/src/index.ts:1112`）是真正干活的函数。它的规则：

```ts
// packages/api/gateway/src/index.ts:1122
if (input !== null && typeof input === 'object' && !(input instanceof Uint8Array)) {
  const toJSON: unknown = Reflect.get(input, 'toJSON')
  if (typeof toJSON === 'function') value = Reflect.apply(toJSON, input, [key])
}
```

**先调一次 `toJSON`。** 注释说：「Capture accessors and toJSON once, before materializing the JSON metadata.」

然后在遍历字段时跳过 `toJSON` 本身：

```ts
// packages/api/gateway/src/index.ts:1141
if (key === 'toJSON' && typeof item === 'function') continue
```

**`toJSON` 不会被调用两次。** 第一次是按 JSON 语义调用它拿到值，第二次（如果还有）就是把它当普通字段——那会把 `toJSON` 函数本身序列化出去。

还有一条防护：

```ts
// packages/api/gateway/src/index.ts:1143
if (key === '__proto__') Object.defineProperty(fields, key, { value: extracted, enumerable: true })
```

**`__proto__` 用 `Object.defineProperty` 定义，而不是直接赋值。** 直接赋值 `fields['__proto__'] = x` 会触发原型链设置，而 `defineProperty` 只是定义一个普通的、可枚举的自有属性。

这是一个真实的原型污染防护点。

#### 取消与 stream 的 signal 不是同一个

```ts
// packages/api/gateway/src/index.ts:821
const signal = methodSignal(request, control, descriptor.mode === 'stream')
```

`methodSignal`（`packages/api/gateway/src/index.ts:1268`）把三个来源用 `AbortSignal.any` 合起来：

- **载体信号**——Client 取消、socket 关闭
- **流的 control**——上行项被拒时中止整条逻辑流
- **`peer.signal`**——Peer 被 dispose 时中止

Peer 的信号最容易被忽略：**连接断了，Host 上正在跑的方法也应该知道。** 第 20 篇讲过 `PeerScope.signal` 是「Peer 结束时中止」——这三种信号合起来，才是方法真正看到的那个 `AbortSignal`。

#### 远程事件：只有网关能分配传输 id

转发的 Host 事件走的是另一条路。Client 收到一个事件，可以回答，也可以 `next()` 交回 Host 链继续。

**传输 id 由网关分配**：

```ts
// packages/api/gateway/src/index.ts:625
let id = randomUUID() as RemoteEventId
```

Client 伪造不了——回传结果时必须同时带两个 id，而网关还会检查这个结果是不是属于当前 Peer：

```ts
// packages/api/gateway/src/index.ts:487
if (client.peer !== peer) {
  throw new TypertGatewayError('gateway/interactions-forbidden', endpoint, 'Remote event result belongs to another Peer')
}
```

**只有 owner Peer 能回答转发事件。** 非 owner 想插一脚，直接被拒。

而 `next()` 的委托语义是：Client 侧把 Cordis waterfall 的 `next` 回调交给网关（`packages/api/gateway/src/client/remote-events.ts:246`），没人认领时返回 `{ kind: 'next' }`（`packages/api/gateway/src/client/remote-events.ts:252`），Host 侧据此恢复源链（`packages/api/gateway/src/index.ts:702`）。


## 五、代价：九道闸门的账

| 机制 | 代价 | 什么时候开始咬人 |
| --- | --- | --- |
| 九道闸门顺序固定 | 每加一个新维度要想清楚插哪 | 加「配额」「审计」这类新检查时 |
| 访问控制在解析之前 | 资源算不出就得靠 wire 原始值 | 身份藏在对象里、要解析才知道是哪个 session 时 |
| 资源算不出 = 拒绝 | 一次配置错误让整个方法不可用 | 忘了配 `resources` 读取函数时 |
| SRC 兜底路径存在 | 弱校验路径一直可达 | 有人误以为所有 Remote 调用都有结构校验时 |
| 端点曾经见过就不许降级 | 临时插件调过一次就永久改行为 | 开发态与生产态行为不一致时 |
| 参数逐个并行解析 | provider 失败时其他 provider 已经被调过 | 一个调用带多个 lookup 时 |
| 身份解码推迟到访问控制之后 | lookup 参数在 wire 上是明文身份 | 需要在 wire 上隐藏身份时 |
| `toJSON` 只调一次 | 依赖 `toJSON` 语义的对象要小心 | 业务对象有自定义 `toJSON` 时 |
| 取消改写异常 | 被取消的业务错误会被掩盖 | 方法自己抛错的同时信号恰好中止时 |

有两笔账特别值得说。

**第一笔：并行解析参数的副作用。**

```ts
// packages/api/gateway/src/index.ts:815
const args = await Promise.all(descriptor.parameters.map(parameter =>
  this.resolveParameter(parameter, validated, endpoint)))
```

**所有参数并行解析。** 一个带三个 lookup 参数的调用，三个 provider 会被同时调用。如果其中一个失败，另外两个可能已经执行了副作用。

这不是 bug——解析身份通常是纯查找——但它不是契约保证。**网关不保证「全部解析成功才产生任何效果」。**

**第二笔：SRC 兜底路径让「类型安全」变成一个选择。**

一个包走了完整生成流程，它的 Remote 调用是结构级校验的。另一个包只挂了个 `@Remote` 标记，同一个 Host 上它的调用是「只保证 JSON 安全」。

**同一个 Host 上，两种强度并存。** 外部的观察者分不出哪个端点是哪个——除非去看描述符本身。

这条的隐蔽性在于：它不是配置错误，而是**默认行为**。写 `@Remote` 而不跑生成器，是一个很自然的疏漏。

## 六、怎么验证：网关的九条故障注入

### 6.1 网关的九条注入

#### 验证「访问控制在解析之前」

用一个会记日志的 lookup provider，配一个必定被拒的 principal。

期望现象：**provider 的 resolve 一次都没被调用**，直接抛 `remote-access/denied`。

对照：把 principal 换成 owner，期望 provider 被调用一次。

#### 验证「见过严格定义就不许降级」

```ts
// 1. 注册一个带严格描述符的端点
// 2. 卸载它（描述符被撤销）
// 3. 再调用同一个端点
```

期望现象：抛 `gateway/definition-unavailable`，消息是 `its strict definition was withdrawn and SRC fallback is forbidden`。**不是**降级成功。

#### 验证「资源算不出就拒绝」

给一个方法配 `resources` 读取函数，让它返回 `undefined`。

期望现象：**拒绝**，理由 `resource-invalid`。不是「当成 global 放行」。

#### 验证「读取函数返回空列表算无效」

让 `resources` 读取函数返回 `[]`。

期望现象：同样拒绝，理由 `resource-invalid`。**空列表与 undefined 是同一类错误**——都不能算「这个方法不碰任何资源」。

#### 验证「端点歧义被拒」

让两个活服务导出同一个端点。

期望现象：抛 `gateway/ambiguous-endpoint`，消息里列出两个服务名。

#### 验证「provider 不存在与解析不出是不同错误」

```ts
// A. 不注册 provider，直接调用
// 期望：gateway/lookup-unavailable

// B. 注册一个总是返回 undefined 的 provider
// 期望：gateway/lookup-not-found
```

#### 验证「provider 自己的错误码透传」

让 provider 抛一个自定义码的 `RemoteError`。

期望现象：**客户端收到的是那个自定义码**，不是 `gateway/lookup-failed`。

#### 验证「取消信号不进 wire」

在 Client 侧发一个带 `signal` 字段的调用。

期望现象：抛 `gateway/arguments-invalid`，消息是 `unexpected "signal"`。

#### 验证「`__proto__` 不会被当成原型设置」

让业务方法返回一个含 `__proto__` 键的对象。

期望现象：结果里 `__proto__` 是一个**普通的自有可枚举属性**，而不是改了原型。检查办法是 `Object.getPrototypeOf(result) === Object.prototype`。


## 七、还能接什么：网关与访问控制、客户端的接口

### 7.1 网关与注册表、访问控制、客户端的关系

#### 与注册表的关系

网关是注册表的主要读者：`ctx.typert.local`（描述符）、`ctx.typert.lookups`（provider）、`ctx.typert.contexts`（适配器）、`ctx.typert.resources`（默认规则）。

**它只读，不写。**

#### 与访问控制的关系

判定不在网关里，在 `packages/api/remote-access`。网关只负责**算出资源**并把判定委托出去：

```ts
this.ctx.remoteAccess.decide({ principal, action, resources, args })
```

**资源解析在网关，策略判定在访问控制服务。** 这个分工让访问控制可以被替换成不同的策略实现，而网关那侧的代码不用动。

#### 与客户端的关系

网关是 Host 侧的。Client 侧在 `packages/api/gateway/src/client/`，第 17 篇讲过双通道。

#### 与 Cordis 的关系

网关是 Cordis 服务（`ctx.typertGateway`），第 01 篇那套模式。

`ctx.invocation` 通过 `receiverContext.extend({ invocation })` 注入——**这是 Cordis 的 Context 扩展机制在类型系统里的用法**。

### 7.2 这套闸门还能接什么

#### 加一条网关错误码

往 `RemoteErrorDetailsMap` 里并一条（`packages/api/gateway/src/remote-error-codes.ts:16`）。网关自己并了二十一条基础设施码，访问控制服务并了 `remote-access/denied`。

#### 加一种资源种类

业务包合并声明、领域在注册表登记规则之后，网关这一侧不用改：它会自动把声明了该种类的 lookup 参数与 Context 身份算进来。登记那一步见第 21 篇。

#### 换一套访问控制策略

`ctx.remoteAccess.decide` 是委托点。替换 `remote-access` 服务的实现即可，网关那侧不用动。

#### 加一种载体

网关的 `invoke` 与 `stream` 是**不假设物理载体**的。`InvokeRemoteRequest` 里带的是 `namespace`、`method`、`args`、`peer`、`signal`、`uplink`——没有「这是 HTTP」还是「这是 WebSocket」的信息。

所以换载体（比如换成 gRPC 或者进程内直连）不需要改网关。

#### 这套闸门的适用边界

**它只管 Remote 调用。** 进程内的普通 Cordis 方法调用不过这些闸门——那些调用发生在同一个信任域里，不需要跨进程的那套身份与校验。

而一旦一个方法被 `@Remote` 标记并进入类型化注册表，它就**只能**通过这些闸门被调用。


## 自检清单

- [ ] 你的网关里，访问控制排在身份解析之前还是之后？
- [ ] 被拒的调用会不会已经触发了 provider 的查找？
- [ ] 资源算不出来时，你是拒绝还是当成无身份放行？
- [ ] 一个端点曾经有过严格定义，之后还允许降级吗？
- [ ] 你的 Host 上有没有两种强度的调用并存？
- [ ] 一个方法碰多个同类资源时，读取函数返回的是一个还是多个？
- [ ] 读取函数返回空列表时，你算「没碰资源」还是「无效」？
- [ ] 参数解析是并行的吗？失败时其他参数已经解析过了吗？
- [ ] 取消信号会不会以参数的形式出现在 wire 上？
- [ ] 业务对象有自定义 `toJSON` 吗？它会被调几次？
- [ ] 结果里有 `__proto__` 键时，会污染原型吗？
- [ ] provider 自己抛的业务错误码，到客户端还是原样吗？

## 小结

这一层做的就两件事：**把一次类型化调用拆成若干道可判定的闸门**，以及**把这些闸门按一个特定的顺序排好**。

最值得学的地方是**「访问控制排在身份解析之前」这一条**。它的理由不是性能——provider 查找通常很便宜——而是**副作用**：先解析意味着一次注定被拒的调用仍然激活了 provider，而 provider 的解析可能触发查找、可能打日志、可能触及别的资源。**被拒绝的调用应该什么都没发生。** 同理，「资源算不出来就拒绝」而不是「当成无身份放行」——后者会让一次配置疏漏变成一次静默的越权。

另一个值得学的是**「见过严格定义就不许降级」这条单向承诺**。它靠注册表里那个只增不减的历史集实现，靠网关第二步的一次检查兑现。这条承诺防的是一类最坏的故障：**类型化调用在某次热重载之后悄悄变成弱校验调用**，而且没有任何地方会报。

最贵的地方在**两条弱边界**。一条是并行解析参数带来的部分成功；另一条是 SRC 兜底路径与严格路径在同一 Host 上并存——前者让「这个端点有没有结构校验」成为调用方看不见的差异。后者尤其难查，因为写 `@Remote` 而不跑生成器是一个自然的疏漏，而不是谁做错了什么决定。

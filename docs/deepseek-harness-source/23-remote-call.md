---
title: 一次远程调用的九道闸门
desc: DeepSeek Harness 源码手记第 23 篇：一次类型化调用从 Client 到 Host 要过九道闸门——描述符从哪来，参数怎么校验，访问控制为什么排在身份解析之前，流与一元、上行与取消各自守哪条边界。
date: 2027-01-01
section: 源码手记
slug: remote-call
---

远程调用的麻烦不在把对象变成 JSON。一个请求从 Client 发出，可能因为四种互不相干的原因失败：参数不合法、provider 没部署、调用方没有权限、方法根本不存在。这四种失败属于四个维度，处置方式也不同。参数错误要能定位到字段，部署问题要指向缺失的服务，权限问题要给出被拒的资源，代码问题要指向过期的描述符。把它们压成一个 `internal error`，排障就从看错误码变成读堆栈。

九道检查因此排成一条线，顺序本身就是规则。挪动任意两道，放行与拒绝的结果就会变。最典型的一处是访问控制与身份解析。`agentId` 在 wire 上是一个字符串，在 Host 侧要经 lookup 变成活的 Agent。先解析再判权限，一次注定被拒的调用已经碰过 provider；先判权限，用的是原始 `agentId`，被拒时什么都没激活。

网关在 `packages/api/gateway/`，核心文件一千七百多行，是整套类型系统的兑现点。它以 Cordis 服务 `ctx.typertGateway` 存在，读注册表的四张表：`ctx.typert.local` 里的描述符、`lookups` 里的 provider、`contexts` 里的适配器、`resources` 里的默认规则。它只读，不写。判定委托给 `ctx.remoteAccess.decide`，资源解析留在网关这一侧。Client 侧的代码在 `packages/api/gateway/src/client/`，两边通过一条不假设物理载体的调用面连接。

这一篇追一次类型化调用的完整执行流：从描述符解析进去，经过参数精确匹配、JSON 解码、访问控制、接收者 Context、服务实例、参数解析，最后停在方法派发与结果编码。失败路径写得比成功路径细，因为九道闸门的价值都体现在它们拒绝什么、拒绝时留下什么。

## 一、九道闸门各自拦什么

网关手里的第一样东西是调用描述符。它不走 wire，wire 上只有 endpoint 与具名 args；描述符留在两端本地，描述方法被开放之后的全部信息：参数、codec、接收者模式、取消槽位。描述符从哪来，决定了这次调用能有多强的校验。

![一次远程调用的九道闸门](figs/dsh-typert-gateway-gates.svg)

### 1.1 描述符只有两个来源

一条来自装载器注册的生成产物。它由编译期固化的类型生成，带完整的参数描述、codec、scope 与取消槽位。另一条是源码兜底，简称 SRC。有些包挂了 `@Remote` 标记，却没产出 `./typert`。网关扫一遍所有活的服务类，从 `ctx.reflect.props` 里取类型为 `service` 的项，再读它们身上的 `typertRemote` 绑定：

```ts
// packages/api/gateway/src/index.ts:378
private collectSrcClaims(): ReadonlySet<string> {
```

SRC 的描述符是弱的。它从 JavaScript 签名里读参数名，编译之后可选性已经消失，所以它只能保证输入是 JSON 安全值，恢复不了结构类型。

参数匹配按描述符的字段集精确比对（`packages/api/gateway/src/index.ts:1607`）。多一个字段、少一个字段、args 不是 plain object，都报 `gateway/arguments-invalid`。少字段有一个例外：

```ts
// packages/api/gateway/src/index.ts:1623
const acceptsMissing = new Set(descriptor.parameters
  .filter(parameter => parameter.source === 'json'
    && (parameter.acceptsUndefined === true || parameter.codec.mode === 'src-json'))
  .map(parameter => parameter.wire))
```

能省的只有两种：显式声明了 `T | undefined` 的 JSON 参数，以及 SRC 路径的全部 JSON 参数。第二种是必须的，SRC 看不出哪个参数可选，只能全放。lookup 身份永远不可省，它没有 `acceptsUndefined` 这一条。

SRC 的描述符还固定带一个 codec：

```ts
// packages/api/gateway/src/index.ts:155
const SRC_JSON_CODEC: TypertCodec = { mode: 'src-json' }
```

整个网关里只有这个常量是 `src-json`。装载器的 manifest 校验只接受 strict codec，所以 `src-json` 只能从 SRC 这条路进来。这是两条路径在类型上的分界。

![两个描述符来源与三道锁](figs/dsh-typert-descriptor-sources.svg)

### 1.2 兜底路径有三道锁

SRC 不是想走就能走。第一道锁是端点唯一：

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

两个活服务导出同一个端点，直接拒绝，错误信息把冲突的服务名都列出来。第二道锁是历史集：端点见过严格定义之后，SRC 兜底被永久关闭，细节放在 2.3。第三道锁就是上面那个 codec，SRC 只能产出 `src-json`，而类型化注册表不收 `src-json`。三道锁合起来的意思是：兜底路径存在，但它进不了 strict 的世界。

### 1.3 九道闸门按顺序走

`prepareInvocation`（`packages/api/gateway/src/index.ts:770`）把一次请求变成一份可以直接调的调用。九道闸门依次是：

| # | 闸门 | 入口 | 拒绝时 |
| --- | --- | --- | --- |
| 1 | peer 还活着 | `assertPeerLive`（`packages/api/gateway/src/index.ts:1283`） | peer 已 dispose |
| 2 | 找到描述符 | `resolveDescriptor`（`packages/api/gateway/src/index.ts:855`） | 定义不可用、端点歧义 |
| 3 | args 精确匹配 | `assertExactArguments`（`packages/api/gateway/src/index.ts:1607`） | 多字段、少字段、非 plain object |
| 4 | JSON 参数解码 | `decode`（`packages/api/gateway/src/index.ts:1657`） | 边界校验失败 |
| 5 | 访问控制 | `packages/api/gateway/src/index.ts:783` | `remote-access/denied`、`resource-invalid` |
| 6 | 接收者 Context | `resolveReceiverContext`（`packages/api/gateway/src/index.ts:991`） | context 不可用、provider 不匹配 |
| 7 | 服务实例 | `packages/api/gateway/src/index.ts:807` | 服务不可用、绑定不合法 |
| 8 | 参数解析 | `resolveParameter`（`packages/api/gateway/src/index.ts:1039`） | lookup 不可用、查不到、provider 抛错 |
| 9 | 方法与派发 | `packages/api/gateway/src/index.ts:836` | 方法不存在 |

第一道在最前面，理由很朴素：

```ts
// packages/api/gateway/src/index.ts:775
const endpoint = endpointOf(request.namespace, request.method)
assertPeerLive(request.peer, endpoint)
```

对一个已经断开的连接做后面八道检查全是浪费。`assertPeerLive`（`packages/api/gateway/src/index.ts:1283`）只查 peer 有没有被 dispose。

第四道的解码顺序有讲究：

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

strict codec 先 parse，再做 JSON 安全检查。parse 之后的对象是 Zod 构造出来的，天然是 plain 的；反过来先查 JSON 安全再 parse，等于让 Zod 收到一个可能有原型的对象。`assertJsonValue` 是第 20 篇那套边界的运行时版本，非有限数、非 plain 原型、循环引用、稀疏数组、装饰过的数组都不行。

只有 JSON 参数走这一步。lookup 身份保持 wire 原值：

```ts
// packages/api/gateway/src/index.ts:1652
entries.push([parameter.wire, parameter.source === 'json' ? decode(parameter.codec, value, endpoint, parameter.wire) : value])
```

身份在访问控制之前不解码，因为访问控制要用的正是那个原始 wire 值。

![参数解析的两条路](figs/dsh-typert-parameter-paths.svg)

第六道处理作用域方法。direct 方法直接返回网关自己的 ctx：

```ts
// packages/api/gateway/src/index.ts:996
if (descriptor.invocation.kind === 'direct') return this.ctx
```

context 方法要按 wire 身份找活的 Host Context：

```ts
// packages/api/gateway/src/index.ts:1000
const provider = this.ctx.typert.contexts.getHost(invocation.context)
if (provider === undefined) {
  throw new TypertGatewayError('gateway/context-unavailable', endpoint, ...)
}
```

找到之后还要比一次：

```ts
// packages/api/gateway/src/index.ts:1008
if (provider.wire !== invocation.wire
  || (invocation.codec.mode === 'strict' && provider.wireTypeSymbol !== invocation.codec.wireTypeSymbol)) {
  throw new TypertGatewayError('gateway/provider-mismatch', endpoint, ...)
}
```

provider 的 wire 字段名与类型符号必须与描述符一致。这条挡的是编译期描述符说字段叫 `sessionId`、运行时 provider 说叫 `sessionID` 的错位；对不上时查找会失败，或者查到错的东西。只有 strict codec 才比类型符号，SRC 的 `src-json` 没有符号可比。

第七道取服务实例：

```ts
// packages/api/gateway/src/index.ts:807
const receiver: unknown = receiverContext.get(descriptor.service)
if (!isObject(receiver)) {
  throw new TypertGatewayError('gateway/service-unavailable', endpoint, ...)
}
validateBinding(receiver, descriptor.service, descriptor.namespace, endpoint)
```

服务要活着，服务上的 `typertRemote` 绑定还要与描述符的 namespace 一致。

第八道并行解析所有参数：

```ts
// packages/api/gateway/src/index.ts:815
const args = await Promise.all(descriptor.parameters.map(parameter =>
  this.resolveParameter(parameter, validated, endpoint)))
```

`resolveParameter`（`packages/api/gateway/src/index.ts:1039`）里的判定链分得很细：

| 情况 | 错误码 |
| --- | --- |
| lookup 参数没有 provider key | `gateway/lookup-unavailable` |
| provider 不存在 | `gateway/lookup-unavailable` |
| provider 与严格定义不匹配 | `gateway/provider-mismatch` |
| provider 抛错 | `gateway/lookup-failed` |
| provider 解析出 `undefined` | `gateway/lookup-not-found` |

provider 不存在是部署问题，没注册；provider 解析不出是数据问题，那个身份不存在。诊断时差别很大。provider 自己抛错时有一段特殊处理：

```ts
// packages/api/gateway/src/index.ts:1080
} catch (cause) {
  if (remoteErrorOf(cause) !== undefined) throw cause
  throw new TypertGatewayError('gateway/lookup-failed', endpoint, ...)
}
```

领域自己定义的 `RemoteError` 原样透传，不被网关的通用码盖掉。

第九道找方法：

```ts
// packages/api/gateway/src/index.ts:836
const implementation = descriptor.implementation ?? descriptor.method
const method: unknown = Reflect.get(callReceiver, implementation)
if (typeof method !== 'function') {
  throw new TypertGatewayError('gateway/method-unavailable', endpoint, ...)
}
```

`implementation` 是导出名是别名时真正被调用的服务成员。`callReceiver` 的构造是这一层最巧妙的一处：

```ts
// packages/api/gateway/src/index.ts:835
const callReceiver = receiverContext.extend({ invocation }).get(descriptor.service) as object
```

方法跑在一个绑定了这次调用的 Service 视图上。Cordis 把 `this.ctx` 重绑到访问它的 Context，于是 `this.ctx.invocation` 就是这次调用，参数列表里什么都不用加。业务方法的签名里不会出现 `invocation`，需要 principal 时调 `principalOf(this.ctx.invocation)`。

![网关的失败码表](figs/dsh-typert-gateway-errors.svg)

### 1.4 结果编码在派发之后

一元结果走 `encodeRpcResult`（`packages/api/gateway/src/index.ts:1100`），按描述符的结果 codec 处理字节。真正干活的是 `encodeRuntimeResult`（`packages/api/gateway/src/index.ts:1112`）。

它先调一次 `toJSON`：

```ts
// packages/api/gateway/src/index.ts:1122
if (input !== null && typeof input === 'object' && !(input instanceof Uint8Array)) {
  const toJSON: unknown = Reflect.get(input, 'toJSON')
  if (typeof toJSON === 'function') value = Reflect.apply(toJSON, input, [key])
}
```

遍历字段时跳过 `toJSON` 本身：

```ts
// packages/api/gateway/src/index.ts:1141
if (key === 'toJSON' && typeof item === 'function') continue
```

`toJSON` 不会被调用两次。第一次按 JSON 语义拿值，第二次如果还把它当普通字段，序列化出去的就是函数本身。

`__proto__` 用 `Object.defineProperty` 定义：

```ts
// packages/api/gateway/src/index.ts:1143
if (key === '__proto__') Object.defineProperty(fields, key, { value: extracted, enumerable: true })
```

直接赋值 `fields['__proto__'] = x` 会触发原型链设置，`defineProperty` 只是定义一个普通的、可枚举的自有属性。这是一个真实的原型污染防护点。含 `Uint8Array` 的结果另有字节通道，把子树投影成 JSON 元数据，再把字节视图记到一条相对路径上。

## 二、顺序、资源、降级与通道各有一条硬规则

九道闸门里，有四处的顺序或取舍值得单独拆开。前两处管的是拒绝之后留下什么，后两处管的是哪条语义不许被混用。

### 2.1 访问控制必须排在身份解析之前

一次调用带一个 `agentId` 参数，它是 lookup，需要查 provider 才能变成活的 Agent 对象。这个 Agent 属于某个 session，访问控制要判「调用方能不能碰这个 session」。

两种顺序的后果完全不同。先解析身份，再判访问：查 provider 拿到 Agent，读出它属于哪个 session，再判定。一次注定被拒的调用，仍然触发了 provider 的查找。先判访问，再解析身份：从原始 wire 值读出 session 身份，判定，拒绝。源码注释只写了一行：

```ts
// packages/api/gateway/src/index.ts:779
// Access precedes lookup resolution, so a refused call activates nothing.
```

落在代码里是这样：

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

owner 直接跳过：它代表 Host 本身，不参与调用方身份判定。非 owner 的判定输入是 `args: validated`，也就是解码之后的 JSON 参数；lookup 身份参数还没解析，资源读取用的是 wire 原值。

这个顺序把「拒绝」和「副作用」分开。被拒的调用不该留下痕迹，provider 的查找可能打日志、可能触发懒加载、可能碰别的资源。把它放到访问控制之后，拒绝就真的只是拒绝。代价是资源读取函数只能拿 wire 上有的东西。session 身份如果藏在某个对象的深层字段里，得靠 `resources` 读取函数或默认 field 规则把它提出来，不能指望解析之后再算。

### 2.2 资源算不出来就拒绝

访问控制的输入由 `callResources`（`packages/api/gateway/src/access.ts:40`）算出。它回答的是「这次调用碰了哪些资源」。

![资源从哪来：三个来源，后者覆盖前者](figs/dsh-typert-resource-sources.svg)

三个来源按顺序填入一张以资源种类为 key 的 Map：

```ts
// packages/api/gateway/src/access.ts:48
const sources = new Map<string, () => ResourceIds>()
```

先填注册的默认规则（`ctx.typert.resources`），再填 lookup 参数与 Context 身份声明的种类，最后填方法自己的 `resources` 读取函数。注释写明了覆盖规则：

```ts
// packages/api/gateway/src/access.ts:47
// Each later source replaces an earlier one for its kind and keeps the kind's position.
```

后填的覆盖先填的，但保持它在 Map 里的位置。赢家按种类算，不按资源算。一个 `session` 种类下，方法可能碰三个不同的 session，读取函数返回列表就命名多个资源：

```ts
// packages/api/gateway/src/access.ts:140
if (value === undefined) return absent
if (!Array.isArray(value)) return [value]
return value.length === 0 ? 'invalid' : value
```

空列表算无效，不是「没有资源」。

读取函数收到的是位置参数，不是具名参数：

```ts
// packages/api/gateway/src/access.ts:49
const positionalArgs: readonly unknown[] = [
  ...descriptor.parameters.map(parameter => args[parameter.wire]),
  ...descriptor.cancellation === undefined ? [] : [signal],
]
```

顺序跟描述符里的参数顺序一致，取消信号在最后。这样读取函数的类型能从被装饰的方法推断出来，`request` 类型就是方法第一个参数的类型。

lookup 参数自动贡献资源：

```ts
// packages/api/gateway/src/access.ts:129
for (const parameter of descriptor.parameters) {
  if (parameter.lookup === undefined) continue
  const kind = typert.typert.lookups.get(parameter.lookup)?.resource
```

带 Agent 查找参数的方法自带 `session` 资源，不用额外配置，那个 lookup provider 已经声明了它属于 `session` 种类。Context 身份优先：

```ts
// packages/api/gateway/src/access.ts:123
const receiver = descriptor.invocation
if (receiver.kind === 'context') {
  const kind = typert.contexts.getHost(receiver.context)?.resource
  if (kind !== undefined) add(kind, args[receiver.wire])
}
```

默认规则的 field 查找分两级：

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

先找顶层参数，再找第一个对象参数里的字段。session 身份既可能是独立的 `sessionId` 参数，也可能嵌在 `request.sessionId` 里，默认规则两种都认。第二个循环遇到第一个对象参数没有这个字段就直接返回 `undefined`，不再看后面，这是刻意的「只看第一个对象参数」。

每个资源 id 都要过一遍：

```ts
// packages/api/gateway/src/access.ts:154
if (typeof id !== 'string' || id.length === 0) return false
```

空串、数组、数字都不行。`callResources` 返回 `undefined` 表示无效，网关据此拒绝：

```ts
// packages/api/gateway/src/index.ts:790
const decision: RemoteAccessDecision = resources === undefined
  ? { kind: 'deny', reason: 'resource-invalid' }
```

算不出资源与算出了资源但不许访问，都拒绝，理由不同。前者是配置或数据问题，后者是权限问题。这条兑现了第 20 篇的警告：访问控制从不检查被遗漏的资源。算不出来时如果当成 `global` 放过去，一次配置疏漏就变成一次静默越权。

### 2.3 严格定义被撤销之后不许降级

描述符的主路是 strict，退路是 SRC。两者的切换点在这一段：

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

`hasSeen` 是第 21 篇讲过的只增不减的历史集。端点曾经有过严格定义，就永远不许退回宽松路径。否则一次热重载会把类型化调用悄悄降级成只保证 JSON 安全的调用，而且没有任何地方会报。严格定义被撤销时，调用失败比调用降级好；失败至少能看到 `gateway/definition-unavailable`，降级只会让一次本该被结构校验拦住的参数顺利进到业务方法。

代价是这条承诺不可撤销。开发态一个临时插件挂过某个端点，历史集就记住了它；把插件拆掉之后，那个端点在当前进程里再也回不到 SRC。开发态与生产态因此可能表现不同，而差异来自一次很久以前的注册，不是当前配置。

### 2.4 每条通道有自己的取消语义

流与一元不能混用。一元方法用 stream 载体打开，签名错误：

```ts
// packages/api/gateway/src/index.ts:406
if (prepared.descriptor.mode !== undefined) {
  throw new TypertGatewayError('gateway/signature-invalid', ..., 'stream Remote methods must be opened through the stream carrier')
}
```

反过来也一样：

```ts
// packages/api/gateway/src/index.ts:441
if (prepared.descriptor.mode === undefined) {
  throw new TypertGatewayError('gateway/signature-invalid', ..., 'unary Remote methods cannot be opened through the stream carrier')
}
```

方向搞反不是兼容处理，是明确拒绝。两者的返回语义不同，一个给单个值，一个给流。

上行是一次性的：

```ts
// packages/api/gateway/src/index.ts:1456
uplink<In = unknown>(): AsyncIterable<In> {
  if (this.taken) {
    throw new Error(`typert gateway: ${this.uplink_.endpoint}: invocation.uplink() is available once per call`)
  }
  this.taken = true
```

第二次调用抛错，不是返回空迭代器。空迭代器会让方法以为 Client 没发任何东西，实际是调用方写错了。每一项上行条目都过 codec：

```ts
// packages/api/gateway/src/index.ts:1401
value = next.value === undefined && this.codec.mode === 'src-json'
  ? undefined
  : decode(this.codec, next.value, this.endpoint, 'uplink')
```

上行项来自浏览器，逐项校验。校验失败不是跳过这一项，而是中止整条逻辑流：

```ts
// packages/api/gateway/src/index.ts:1406
// The codec failure (`gateway/input-invalid`, field `uplink`) fails the whole logical stream.
this.abort(failure)
throw failure
```

一个形状不对的上行项说明这条流已经与描述符不符，继续读后面的项没有意义。下行项不校验，它们是 Host 方法产出的值，原样透传；codec 只作用于一元结果。

一元调用的上行在方法结束时关闭：

```ts
// packages/api/gateway/src/index.ts:421
finally {
  // A unary call's uplink is readable only while the method runs.
  await prepared.invocation.close()
}
```

取消信号只在方法跑的时候有效。方法抛错时，如果信号已经中止，错误被改写成「已取消」：

```ts
// packages/api/gateway/src/index.ts:417
} catch (error) {
  if (prepared.invocation.signal.aborted) throw remoteCancelled(prepared.endpoint, error)
  throw error
}
```

取消导致的异常与真实的业务异常应该分开，前者不是 bug。取消信号不进参数列表，只有声明了取消槽位的方法才拿到它，而且是追加在最后：

```ts
// packages/api/gateway/src/index.ts:825
if (descriptor.cancellation !== undefined) args.push(signal)
```

业务参数的位置不受影响。取消是这次调用的过程，不是这次调用的数据，所以它不占 wire 字段。

方法看到的那个 `AbortSignal` 由三个来源合成：

```ts
// packages/api/gateway/src/index.ts:821
const signal = methodSignal(request, control, descriptor.mode === 'stream')
```

`methodSignal`（`packages/api/gateway/src/index.ts:1268`）用 `AbortSignal.any` 把载体信号、流的 control 与 `peer.signal` 合起来。载体信号管 Client 取消与 socket 关闭，流的 control 管上行项被拒时中止整条逻辑流，`peer.signal` 管 Peer 被 dispose。连接断了，Host 上正在跑的方法也应该知道。

远程事件走另一条路。转发的 Host 事件由网关分配传输 id：

```ts
// packages/api/gateway/src/index.ts:625
let id = randomUUID() as RemoteEventId
```

Client 伪造不了。回传结果时必须同时带两个 id，网关还会检查这个结果是不是属于当前 Peer：

```ts
// packages/api/gateway/src/index.ts:487
if (client.peer !== peer) {
  throw new TypertGatewayError('gateway/interactions-forbidden', endpoint, 'Remote event result belongs to another Peer')
}
```

只有 owner Peer 能回答转发事件。Client 侧把 Cordis waterfall 的 `next` 回调交给网关（`packages/api/gateway/src/client/remote-events.ts:246`），没人认领时返回 `{ kind: 'next' }`（`packages/api/gateway/src/client/remote-events.ts:252`），Host 侧据此恢复源链（`packages/api/gateway/src/index.ts:702`）。

## 三、九笔账与两条弱边界

九道闸门把一次调用切得很细，代价也跟着细。下面这张表是这一层的账单。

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

两笔账值得单独说。

并行解析参数的副作用。一个带三个 lookup 参数的调用，三个 provider 会同时被调用。如果其中一个失败，另外两个可能已经执行了副作用。这不是 bug，解析身份通常是纯查找，但它不是契约保证。网关不保证「全部解析成功才产生任何效果」。要拿到这个保证，只能把多个身份合并到一个 lookup 里，或者让 provider 自己做成幂等。

SRC 兜底让类型安全变成可选。一个包走了完整生成流程，它的 Remote 调用是结构级校验的；另一个包只挂了个 `@Remote` 标记，同一个 Host 上它的调用只保证 JSON 安全。两种强度并存，外部观察者分不出哪个端点是哪个，除非去看描述符。这条隐蔽的地方在于它不是配置错误，而是默认行为。写 `@Remote` 而不跑生成器，是一个很自然的疏漏。

这套设计里有几处宁可停住也不猜。资源算不出来就拒绝，不降级成 `global`；端点见过严格定义之后不再回落 SRC；流与一元用错载体直接报签名错误；上行第二次调用抛错而不是给空迭代器；参数多一个少一个都拒绝；`__proto__` 只定义自有属性。每一处停下来的位置，都对应一类「如果猜一个默认值就会静默发生」的故障。

## 四、换到自己的项目：先挪对闸门，再注入九条故障

要抄的第一件事是顺序。把访问控制放在身份解析之前，把资源判定放在 provider 查找之前。入口是网关的请求预处理函数：所有检查按固定顺序走，拒绝分支在解析分支之前返回。抄的时候要保证 wire 身份在访问控制阶段仍然是原始值，不要为了方便提前解码。

第二件，把资源从声明里算出来，算不出就拒绝。入口是 `callResources` 这类聚合函数与资源种类注册表：默认规则、lookup 声明、方法读取函数各占一个来源，最后的赢家按种类算。空列表与 `undefined` 都算无效，不要把它们当成「没有资源」。这一条与第 20 篇的警告是同一件事。

第三件，把描述符的强度做成单向承诺，并让每条通道守住自己的语义。入口是描述符解析与载体分派：strict 见过之后不再回退，流与一元各自检查载体，上行只读一次，取消信号只在方法运行期间有效。抄的时候要有一个只增不减的历史集，否则热重载会把强度悄悄降下去。

这些性质都适合用一次故意失败的调用去验。

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 访问控制在解析之前 | 用一个会记日志的 lookup provider，配一个必定被拒的 principal | provider 的 resolve 一次都没被调用，直接抛 `remote-access/denied`；换成 owner 后被调用一次 |
| 见过严格定义不许降级 | 注册带严格描述符的端点，卸载它，再调用 | 抛 `gateway/definition-unavailable`，消息说明严格定义已撤销、SRC 回退被禁止 |
| 资源算不出就拒绝 | 让 `resources` 读取函数返回 `undefined` | 拒绝，理由 `resource-invalid`，不是当成 global 放行 |
| 读取函数返回空列表算无效 | 让 `resources` 读取函数返回 `[]` | 同样拒绝，理由 `resource-invalid`；空列表与 `undefined` 是同一类错误 |
| 端点歧义被拒 | 让两个活服务导出同一个端点 | 抛 `gateway/ambiguous-endpoint`，消息里列出两个服务名 |
| provider 不存在与解析不出是不同错误 | A 不注册 provider 直接调用；B 注册一个总返回 `undefined` 的 provider | A 抛 `gateway/lookup-unavailable`，B 抛 `gateway/lookup-not-found` |
| provider 自己的错误码透传 | 让 provider 抛一个自定义码的 `RemoteError` | 客户端收到那个自定义码，不是 `gateway/lookup-failed` |
| 取消信号不进 wire | 在 Client 侧发一个带 `signal` 字段的调用 | 抛 `gateway/arguments-invalid`，消息是 `unexpected "signal"` |
| `__proto__` 不会被当成原型设置 | 让业务方法返回一个含 `__proto__` 键的对象 | 结果里 `__proto__` 是普通的自有可枚举属性，`Object.getPrototypeOf(result) === Object.prototype` |

验证顺序也跟着执行流走。先验顺序（访问在解析之前），再验资源计算（无效、空列表、多资源），然后验描述符强度（降级、歧义），最后验通道与编码。顺序错了，后面的现象都会错位；资源算错了，拒绝理由会看起来像权限问题；通道搞反了，错误码会对但调用根本到不了方法。

扩展点也集中在这几处。加一条网关错误码，往 `RemoteErrorDetailsMap` 里并一条（`packages/api/gateway/src/remote-error-codes.ts:16`）；换一套访问控制策略，替换 `ctx.remoteAccess.decide` 的实现，网关这一侧不用动：

```ts
this.ctx.remoteAccess.decide({ principal, action, resources, args })
```

加一种资源种类，业务包与领域注册表登记之后，网关会自动把声明了该种类的 lookup 参数与 Context 身份算进来。载体也是可换的：`InvokeRemoteRequest` 里带的是 `namespace`、`method`、`args`、`peer`、`signal`、`uplink`，没有「这是 HTTP」还是「这是 WebSocket」的信息。这套闸门只作用于 Remote 调用，进程内的普通 Cordis 方法调用不过这些检查，它们发生在同一个信任域里。

## 五、结语：被拒绝的调用不该留下痕迹

这一篇收在顺序上。九道闸门各自拦什么，代码已经写得很清楚；更硬的一条是它们为什么按这个顺序排。访问控制排在身份解析之前，是为了让一次注定被拒的调用什么都不激活；资源算不出来就拒绝，是为了让一次配置疏漏不变成静默越权；严格定义被撤销之后不许降级，是为了让类型化调用不会在某次热重载之后悄悄变弱。这些选择都指向同一个方向：拒绝要比猜测更早发生，而且拒绝之后不该有副作用留下来。

第四辑五篇合起来，是把类型当契约：第 19 篇在编译期把类型固化成描述符，第 20 篇定义契约由哪些词组成，第 21 篇把生成物原子地收进注册表，第 22 篇把产物发现并逐字段校验，这一篇让一次调用真正走完。全系列反复出现的三条线也在这里收束。可逆：注册走 `ctx.effect`，注册表按身份撤销，压缩替换而不删除。可推导：激活顺序由 epoch 算出，描述符由类型生成，资源从参数声明里算出来。拒绝猜测：沙箱装不上就 fail-closed，`src-json` 进不了类型化注册表，资源算不出来就拒绝。三条线其实是同一种习惯，把「谁能保证什么」写进代码，保证不了的地方停下来。

如果要把这套东西搬进自己的远程调用，有一个问题值得先回答：你的网关里，一个被拒绝的请求有没有留下副作用？它有没有在判定之前查过 provider、写过审计日志、激活过资源、注册过临时监听器？如果答案是「查过但没造成影响」，那只是还没遇到一个会留下影响的 provider。你们现在的拒绝路径，能保证什么都没发生吗？

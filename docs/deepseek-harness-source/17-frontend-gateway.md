---
title: 前端网关与信任边界
desc: DeepSeek Harness 源码手记第 17 篇：浏览器与运行时之间的双通道怎么切，为什么 Host 头是唯一伪造不掉的凭据，以及网关如何把一次请求变成一次服务调用。
date: 2026-12-26
section: 源码手记
slug: frontend-gateway
---

> **接哪条线**：第 05 篇讲工具管线时，第八章「前端与桌面外壳」提过一句：Web 前端与运行时之间是双通道的，一元调用走 HTTP POST，流走 WebSocket。这一篇把它拆开。拆开之后会碰到两件事。第一件是双通道为什么这样切——一元与流不是两种传输，是**两种语义**。第二件更要紧：**当运行时就跑在你自己机器上时，浏览器页面也是一个不可信的来源**。这一篇讲的那道栅栏，是这套源码里少见的、专门防「本机上的假浏览器」的设计。
>
> **读完能回答**：一元调用与流为什么是两种语义而不是一个协议的两个用法；`@Remote` 与 `@RemoteScope` 各自开放了什么，为什么跨 wire 的东西越少越好；为什么 Host 头是唯一伪造不掉的凭据；`sec-fetch-site` 为什么排在 Origin 之前查；栅栏、认证与授权为什么必须分成三层；这次调用碰了哪些资源是怎么推导出来的。
>
> **下一篇**：第 18 篇讲会话检索与反馈。网关决定谁能看见，检索决定怎么找回来——这一篇从第 03 篇那条线的另一头接上，讲日志写进去之后怎么被读出来、被评价、被导出。

## 一、这一层解决什么问题：浏览器怎么调到运行时

先把三件事分开：

- **浏览器怎么调到运行时**：RPC 与事件流怎么走。
- **运行时怎么把方法开放给客户端**：一个业务方法怎么变成客户端能调的东西。
- **谁能调**：不是所有页面都能调所有方法。

第三件事最容易被忽略。一个跑在 `127.0.0.1` 的 HTTP 服务，如果任何网页都能调它的接口，那么打开一个恶意页面就等于把本机的 Agent 交出去了。

这一层的三块机制分别对应：

| 关注点 | 机制 |
| --- | --- |
| 传输 | Connection：HTTP 与 WebSocket 复用同一条连接 |
| 编程模型 | Typert Gateway：`@Remote` / `@RemoteScope` 声明的方法 |
| 准入 | 信任栅栏 + 基于角色的访问策略 |

## 二、词汇：网关这一层反复出现的五个词

这一层有五个词贯穿始终。下面按「谁在说话、说到哪、怎么信」三件事列；完整定义见[术语表](/categories/deepseek-harness/glossary/)。

| 词 | 一句话 |
| --- | --- |
| Remote | 一个 Host 方法向 Client 开放；用 `@Remote` 标记，作用域接收者用 `@RemoteScope` |
| 网关 | 认领 endpoint、校验请求值、解析对象或 Context，然后调用实时的 Cordis 服务 |
| 信任栅栏 | 判断「这个请求是不是冲着我们来的」的三道检查；它从不建立身份 |
| role policy | 按业务方注册的访问策略，判定非 owner 的 Peer 能调哪些方法 |
| 多路复用通道 | 所有流共用的那一条 WebSocket 通道，帧是有类型的 |


## 三、它怎么工作：从双通道到客户端装配

### 3.1 双通道：一元与流各管什么

#### 两条路各管什么

| | 一元调用 | 流 |
| --- | --- | --- |
| 方向 | Client → Host，一次请求一次结果 | 双向 |
| 载体 | HTTP POST | WebSocket，`/api/remote.mux` |
| 语义 | 调用一个方法 | 订阅一类东西 |
| 失败 | 状态码 | 帧或流上的错误 |

`REMOTE_STREAM_MUX_PATH = '/api/remote.mux'`（`packages/api/gateway/src/stream-protocol.ts:8`）是所有 Typert Remote 流的**唯一** WebSocket 路由。

**所有**流走同一条多路复用的通道，不是一条流一条连接。这条选择让连接的建立与认证只做一次。

多路复用通道上的帧不是裸数据，而是**有类型的帧**。`RemoteEventDownlinkFrame`（`packages/api/gateway/src/stream-protocol.ts:59`）是一个判别联合，四种帧各司其职：

- `ready`：证明 Host 事件源已经就绪，同时带上 `clientId` 与 Host 事实（比如家目录路径，用来把显示路径缩写）。
- `emit`：一条 Host 通知，事件名加参数。
- `waterfall`：一次待处理的 Agent 级调用，带 `eventId` 与 `agentId`。
- `cancel`：撤销一个先前发出的 `waterfall`。

`ready` 帧的存在解决了一个真实问题：客户端连上来之后，怎么知道「现在发的事件会被收到」？`ready` 之前的事件，Host 那边是**不保证收到**的。所以客户端必须等到 `ready` 才发第一个订阅。

而 `cancel` 单独占一种帧，是为了让**取消和结果走同一条有序的通道**。如果取消走 HTTP 单元调用，它和事件帧之间就没有顺序保证——取消可能先于事件到达宿主，事件就永远等不到答案。

#### 为什么要分两代

因为一元调用和流的**生命周期**不一样。

一元调用是「我问你答」：请求发出、响应回来、结束。HTTP 天生就是这个形状，用 WebSocket 反而要自己加一层请求-响应配对。

流是「我订阅着，你推给我」：连接要一直活着，服务器要能主动推。HTTP 没有这个方向。

如果把它们塞进同一条通道，就得给一元调用也套上流的生命周期——连接不关、请求要排队、失败要单独处理。分成两条，各用各的形状，代价是多一条连接。

![双通道：一元与流各用各的形状](figs/dsh-frontend-channels.svg)

#### 流里的两个方向

Remote 流是双向的。`RemoteStream<Out, In>` 的第二个类型参数 `In` 声明**上行项**类型。

上行**既不进入 `args`，也不进入参数列表**——它是一条独立的通道。Gateway 在 Host 方法通过 `ctx.invocation.uplink<In>()` 读取之前，用生成的 `In` codec 校验 Client 发来的每一项。

校验是必须的，因为**上行项来自浏览器**。

### 3.2 编程模型：@Remote 与 @RemoteScope

#### 未标记的方法不开放

业务服务用 `@Remote` 或 `@RemoteScope` 选出对 Client 开放的方法。**未标记的方法不会进入生成的 Client 类型，也不会成为运行时贡献，更不能通过 `ctx.remote` 调用。**

这是白名单而不是黑名单：默认不开放。

#### @Remote 与 @RemoteScope 的分工

`@Remote` 表示调用**根 Host Context** 中注册的 Cordis 服务。

但复杂的 Host 对象不能直接跨 wire 传输。业务包必须通过 `TypertLookupMap` 声明它与 wire identity 的关联，并在运行时向 `ctx.typert.lookups` 注册默认解析提供方。

举一个具体的例子：Host 签名里参数名叫 `agent`，生成的 wire 字段是 `agentId`，Gateway 在调用业务方法之前把 id 解析回 Host 对象。

**这个解析发生在网关这一层**，业务方法拿到的仍然是那个完整的 Host 对象。跨 wire 的只有 id。

这条分工的价值在错误现场最明显：wire 上只有一个字符串 id，出错时你能看到的是「解析不出这个 id」，而不是「序列化时丢了一个字段」。**跨 wire 的东西越少，能坏的地方就越少。**

`@RemoteScope(key)` 是另一种：先通过 `ctx.typert.contexts` 把 identity 解析成**一个作用域 Context**，再从那个 Context 取服务并调用方法。它适用于方法本身依赖作用域组合、而不需要显式接收 `Agent` 这类对象的情形。

#### 上下文覆盖不改业务包

Host 组合可以用 `ctx.typert.lookups.configure()` 覆盖某个 lookup key 的解析策略，**而不改变业务包拥有的参数名、wire 字段或规范类型 symbol**。

这一条让「同一个业务包在不同的组合里绑到不同的对象」成为可能，而业务包自己不需要知道自己会被怎么绑。

![编程模型：方法怎么变成客户端能调的东西](figs/dsh-frontend-remote.svg)

#### 资源读取与访问控制

`@Remote` 接受 `{ name?, mode?, resources? }`。`resources` 按资源种类给出读取函数，**返回一次调用所访问资源的身份，供访问控制使用**。

每个读取函数以方法的 wire 参数作为自身参数，类型从被装饰方法推断。

多数方法不声明读取函数——因为 Gateway 还会从声明了 `resource` 的 lookup 参数、作用域 Context，以及 `typert.resources` 里的默认字段或 resolver 读取身份。

所以「这次调用碰了哪些资源」是**可以被推导出来的**，不需要每个方法手写一遍。

推导的优先级写在 `callResources`（`packages/api/gateway/src/access.ts:40`）里，**每个资源种类各有一个赢家**：

1. 方法自己声明的 `resources` 读取函数；
2. 声明了该种类的 lookup 参数，按参数顺序贡献资源 id；
3. 作用域 Context 的身份（如果它的 Host 适配器声明了这个种类）；
4. `typert.resources` 里注册的默认字段或默认 resolver。

后写的来源**替换**同种类的先写来源，但**保留这个种类在列表里的位置**。

有一条边界处理值得注意：**解析器抛异常时返回 `invalid`，而不是当作没有资源**。因为「解析不出来」和「没有资源」是两件事——前者是失败，后者是空。按失败处理，接下来的访问控制会因为拿不到资源身份而拒绝；按空处理，就等于放行。

#### 两种绑定写法

服务通常继承 `TypertRemoteService`，让 Cordis 服务键与默认 Remote namespace 在构造器里显式绑定。

已有其他基类的服务可以改成声明 `readonly typertRemote = bindTypertRemote(this, serviceKey)`。

两种方式都留下**可检查的公开绑定**，不依赖编译器向构造函数注入 symbol——后者在重构时会静默失效。

#### 取消与流式方法

Remote 方法可以同步返回，也可以返回 Promise。

若需要协作式取消，Host 签名的**最后一个参数必须是全局类型的 `signal: AbortSignal`**。它记录在描述符里而不是进入 `args`；Client 生成的方法则接受最后一个可选的 `AbortSignal`。

`@Remote({ mode: 'stream' })` 标记返回 `Iterable`、`AsyncIterable` 或 `RemoteStream<Out, In>` 的方法。Client 侧拿到 `RemoteStreamHandle<Out, In>`，它迭代这些项，并为同一条逻辑流上从 Client 到 Host 的上行提供 `send`、`end` 与 `dispose`。

### 3.3 客户端侧：不用 Proxy

#### 具体函数，不是 Proxy

Client 使用**普通对象上的具体函数**，不使用 JavaScript Proxy。

直接调用与作用域调用分别出现在 `ctx.remote.<namespace>` 和 `agentCtx.remote.<namespace>`。

这个选择的好处是可以在浏览器里直接看、直接调、直接断点。Proxy 的好处是少写一层，但所有调用都过一层拦截，出问题时栈是乱的。

#### namespace 是可追踪的子服务

每个 namespace 都是注册为 `remote.<namespace>` 的**可追踪 Cordis 子服务**。Client assembly 通过 `ctx.remote.$mount()` 挂载贡献，**最后一个方法撤回后该 namespace 随即卸载**。

「可追踪」这三个字是第 01 篇那条原则的延续：一个插件带来的注册，在插件卸载时必须跟着消失。

#### 依赖声明归实际调用方

只有读取 `ctx.remote.<namespace>` 或 `agentCtx.remote.<namespace>` 的业务包，才在自己的 `inject` 中同时声明 `remote` 与 `remote.<namespace>`。

只负责挂载 contribution 的 assembly，以及不调用该 namespace 的上层运行时，**不代业务包声明 namespace 依赖**。

这条规矩挡住了依赖膨胀：一个包挂了一个 client assembly，不等于它依赖了所有被 assembly 装配的 namespace。

它挡住的还不只是体积。Cordis 的服务键是**激活依赖**：声明了 `remote.<ns>` 的包，会在那个 namespace 挂上时自动激活。如果一个不相干的包因为「挂了个 assembly」而声明了所有 namespace 的依赖，那么任何一个 namespace 的挂载都会把它拽起来——**它的生命周期被别人的装配决定了**。

这条规矩说的是：谁真的调用，谁声明。

#### Client 只装配一个包

Client 应用只装配 `@deepseek-ai/dsh-api-remotes`。这个包以运行时值导入被选业务包的 `/remote` 子路径，通过 `ctx.remote.$mount()` 挂载贡献，同时重新导出相同文件中的声明合并。

**增加一个 Host Remote 包是 Client 组合所有者的显式选择**；业务组件不需要分别加载 Typert Gateway 或业务包的 Remote JS。

### 3.4 多端怎么保持同一份状态

#### 三个身份

Host 侧，`SessionController`（`packages/api/session-controller/src/index.ts:82`）负责应用的 Agent / Session 身份策略，并配置对应的 Typert lookup。

远程访问由 `RemoteAccessService`（`packages/api/remote-access/src/index.ts:125`）管：**按业务方注册的基于 role 的 policy** 判定非 owner 的 Peer 可以调用哪些 Remote 方法。

所以三层是分开的：

| 层 | 问题 | 机制 |
| --- | --- | --- |
| 栅栏 | 这个请求是冲着我们来的吗 | Host / Origin / sec-fetch-site |
| 认证 | 你是谁 | 令牌 |
| 授权 | 你能调这些方法吗 | role + policy |

#### 网关那一侧

`TypertGatewayService`（`packages/api/gateway/src/index.ts:220`）提供 `ctx.typertGateway`，它**认领 Remote endpoint、校验请求值、解析对象或 Context，然后调用实时的 Cordis 服务**。

「认领」这一步的判定值得看一眼：

```ts
// packages/api/gateway/src/index.ts:357
private claimsEndpoint(endpoint: string): boolean {
  if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) return true
  const segments = endpoint.split('/')
  if (segments.length !== 2 || segments[0] === '' || segments[1] === '') return false
  if (this.ctx.typert.local.get(endpoint) !== undefined || this.ctx.typert.local.hasSeen(endpoint)) return true
  this.srcClaims ??= this.collectSrcClaims()
  return this.srcClaims.has(endpoint)
}
```

它既看 Typert 自己的注册表，也扫一遍**所有 Cordis 服务类上的 `typertRemote` 绑定**（`collectSrcClaims`，`packages/api/gateway/src/index.ts:379`）。后者是给「用 `@Remote` 标记方法、但没有走完整生成流程」的那条路兜底的。

**路由因此不是一张手写的表**，而是从业务包的方法声明推出来的集合。

错误类型 `TypertGatewayError`（`packages/api/gateway/src/index.ts:184`）带自己的错误码集合。

「认领 endpoint」这一步是网关模型的核心：**路由不是一张手写的表，而是从业务包的方法声明生成的**。加一个 Host Remote 包，Client 侧的选择是显式的（§4.4），但路由本身不用改。

#### Host 与 Web 服务器

`WebServer`（`packages/host/webserver/src/index.ts:432`）负责监听、TLS 与响应压缩。它还有一条升级事件的通道：`webserver/upgrade`（`packages/host/webserver/src/index.ts:78`），在已接纳的升级请求交给已注册协议处理器之前触发。

`isWildcardHost(host)`（`packages/host/webserver/src/index.ts:266`）处理通配主机名。

通配主机名与信任栅栏的关系需要想清楚：监听 `0.0.0.0` 的时候 Host 可能是局域网里任何机器写的地址。这类请求**不是重绑**（它确实来自那台机器），但它也不是**本机**。所以栅栏只认回环、认配置的 `trustedHosts`、认监听器自己的绑定字面量——**认「从哪台机器来」这件事本身不算信任**。

真正的身份由令牌给，授权由 role policy 给。这两件事在下一节的分层里。

客户端模块这一侧，`ClientModuleRegistry`（`packages/client/modules/src/index.ts:665`）管理客户端模块；`orderByModuleGraph(entries)`（`packages/client/modules/src/index.ts:570`）按模块图给它们排序——**模块之间有依赖，顺序不能乱**。


## 四、哪些地方故意不降级：三道栅栏与它们不管的事

### 4.1 信任边界：Host 头是唯一伪造不掉的

这是这一篇最要紧的一节。

#### 要防的是哪两种攻击

模块注释写得很清楚（`packages/client/connection/src/api-request-trust.ts:1`）：防的是浏览器对本地 HTTP API 开的**两条 confused-deputy 路径**——

- **DNS rebinding**：页面在攻击者的域名下，socket 却连到了本机服务。浏览器填的 `Host` 是它以为自己访问的域名，于是被重绑的页面带着攻击者的域名来到这里，尽管连接落在了这台服务器上。
- **跨站请求**：从一个恶意页面发起的请求。

#### 为什么 Host 是唯一可靠的凭据

注释里给了一个容易被忽略的事实：**纯 HTTP 上的浏览器读请求（图片、导航）既不带 Origin 也不带 Fetch-Metadata**。那些头只发给「可信目的地」。

所以一个未被标记的请求**仍然可能是一个被重绑的浏览器读**，而它的响应可以被那个重绑页面读到。

结论：**Host 是重绑伪造不掉的头**。浏览器填 Host 用的是它以为自己访问的 URL，攻击者改不了。

#### 三道栅栏

三道栅栏的实现全在一个函数里，顺序本身就是说明：

```ts
// packages/client/connection/src/api-request-trust.ts:121
export function isTrustedApiRequest(
  request: ConnectionTrustRequest,
  trustedHosts: readonly string[],
  bindHost?: string,
  protocol: 'http:' | 'https:' = 'http:',
): boolean {
  const host = header(request.headers, 'host')
  if (host === undefined) return false
  const hostUrl = parseAuthority(host, protocol)
  if (hostUrl === undefined) return false
  if (!isLoopbackHostname(hostUrl.hostname)
    && !isTrustedAuthority(hostUrl, trustedHosts, protocol)
    && !isBindAddressAuthority(hostUrl, bindHost)) return false
  if (header(request.headers, 'sec-fetch-site') === 'cross-site') return false
  const origin = header(request.headers, 'origin')
  if (origin === undefined) return true
  return isSameAuthorityOrigin(origin, host)
}
```

读到两个细节就明白它为什么这么写。

**第一，Host 缺失直接拒。** 没有 Host 就没有「这个请求是冲着我们来的」的依据，第一道栅栏过不了，后面两道根本没机会。

**第二，跨站检查在 Origin 之前。** 因为 `sec-fetch-site` 是一个**明确的标签**：`cross-site` 就是跨站，不看 Origin 说什么。Origin 是浏览器附上的，可以被策略影响；Fetch-Metadata 是浏览器给的关系判定，更硬。所以先查标签，再查 Origin。



`isTrustedApiRequest(request, trustedHosts, bindHost, protocol)`（`packages/client/connection/src/api-request-trust.ts:121`）依次过三道：

**第一道：Host 栅栏。** 请求的 Host 必须是三者之一：

- 回环地址（`isLoopbackHostname`，`packages/client/connection/src/loopback-hostname.ts:12`）；
- 配置里声明的 `trustedHosts`；
- 监听器自己的绑定 IP 字面量。

绑定地址这一条有个细节：**绑定的字面量本身不是重绑目标**，而且 Origin 与跨站检查照样对它生效，它也**留在 `trustedHosts` 之外**。匹配时忽略端口，与不带端口的条目一个待遇。

**第二道：跨站栅栏。** `sec-fetch-site` 是 `cross-site` 就直接拒绝（`packages/client/connection/src/api-request-trust.ts:143`），**不管 Origin 是什么**。现代浏览器在每个 fetch 上都标注发起方关系，一个明确的跨站标记就是拒绝的理由。

**第三道：Origin 栅栏。** 浏览器带了 Origin，它必须**正好是**这个 authority（用和 Host 相同的规范化规则比较）。**没有 Origin 是可以的**——第一道栅栏已经把这个请求绑住了。

但字面量 `"null"` 被拒绝：那是**不透明来源**（沙箱 iframe、`file:` 页面）。

#### 这道栅栏不建立身份

模块注释最后一句：**绑定策略属于 webserver 的配置；这道栅栏从不建立身份**。

它只回答「这个请求是不是冲着我们来的」。**谁在调用**，是另一件事——那是认证令牌与角色策略的职责。

:::key
栅栏管「进不来」，身份管「能做什么」。

这两件事混在一起是最常见的错误做法。表现是：为了省事，把「本地服务只给本机用」这个判断写成「本地服务只给登录过的用户用」，于是必须发明一套登录；而**没有登录的浏览器请求**（比如图片、导航）本来就无法携带凭据，它于是被整类挡掉——挡掉的正是那些不需要凭据的合法读取。

反过来，把栅栏写成「只要带了 Origin 就放行」，则一个重绑页面可以伪造同源。Host 栅栏存在的意义就是：**它是唯一一条不需要任何凭据、也挡得住重绑的路。**
:::

两件事分开，是这一层最干净的设计：栅栏管「进不来」，身份管「能做什么」。

#### 配置项必须一加载就报错

`assertTrustedAuthority(entry)`（`packages/client/connection/src/api-request-trust.ts:53`）检查每个 `trustedHosts` 条目是不是规范形式下的**裸 authority**（`host` 或 `host:port`）。

它拒绝的东西包括：authority 之外的部分（`harness.internal/path`、`user@harness.internal`——后者会授权内嵌主机名）、两端空白、悬空的冒号、**零填充的端口**（会把一个精确端口的授权放大到所有端口）、以及非规范的主机写法（`0x7f.0.0.1`、百分号编码、未加括号的 IPv6）。

理由写得很直白：**解析会悄悄改写的东西，一律当作拼写错误，在加载时大声失败，而不是被忽略到请求 403 或者悄悄改了授权范围。**

判定的做法是**反向的**：不看你写的字符串长什么样，而是看你写的字符串**解析之后还原回去是不是同一个**。

```ts
// packages/client/connection/src/api-request-trust.ts:53
export function assertTrustedAuthority(entry: string): void {
  const entryUrl = parseAuthority(entry)
  if (entryUrl !== undefined && canonicalAuthority(entry, entryUrl) === entry.toLowerCase()) return
  throw new Error(`client-connection: trustedHosts entry ${JSON.stringify(entry)} is not a bare host[:port] authority`)
}
```

`canonicalAuthority`（`packages/client/connection/src/api-request-trust.ts:66`）把解析结果还原成规范形式：不写端口就是裸 hostname，写了端口就是 `hostname:port`。**端口的判定不看原字符串**，而是同时按 http 与 https 两种特殊 scheme 各解析一次——因为两者的默认端口不同，这样 `:80` 与 `:443` 才仍然算「显式写了端口」。

为什么要这么绕？因为 WHATWG 的 URL 解析会做很多「善意」的清理：去空白、去默认端口、小写主机名、给 IPv6 加方括号。**一旦解析器会改写你写的东西，你写的就不是你以为的那串东西了。**

`0x7f.0.0.1` 这个例子最狠：它不是回环地址的规范写法，解析器会认出来，但一个只做字符串比较的检查会把它当成一个普通主机名——**看起来授权了一个地址，实际上浏览器发给你的 Host 会是另一个形式**。



这是把错误从「运行时」挪到「启动时」的一处典型做法。

:::warn
写自己的可信主机列表时，有三个坑值得直接绕开：

- **端口零填充**：`127.0.0.1:080` 看着像精确端口，实际会放宽成所有端口。
- **带路径或带用户**：`harness.internal/path`、`user@harness.internal` 都在授权范围之外，后者尤其危险——它会授权**内嵌的主机名**。
- **非规范写法**：`0x7f.0.0.1`、百分号编码、不加方括号的 IPv6。

这三个的共同点是**它们在别的解析器眼里会变成别的东西**。自己写检查时，最可靠的办法不是列举黑名单，而是**规范化之后再比较**——和这段源码用的是同一个思路。
:::

![信任边界：三道栅栏](figs/dsh-frontend-trust.svg)


## 五、代价：网关这一层的表面症状

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 两代协议 | 一元和流两套代码路径 | 新增一种传输语义 |
| 生成代码 | 改业务方法签名要重新生成 | 前后端签名不同步 |
| 白名单方法 | 忘了加 `@Remote` 就是调不到 | 新加接口时 |
| Host 头一刀切 | 用别的域名访问本地服务被拒 | 自定义域名访问 |
| 配置必须规范 | `trustedHosts` 写错一个字符就加载失败 | 第一次配远程访问 |
| 双通道 | 连接数翻倍 | 同时开流与一元调用 |
| 身份与授权分层 | 排查「为什么 403」要看两层 | 认证过了但仍被拒 |

其中「配置必须规范」和「身份与授权分层」这两条最影响体验。前者让一个笔误在启动时炸掉而不是在半夜悄悄 403；后者让「我明明登录了为什么还是被拒」成为一个需要读两个模块才能回答的问题。

## 六、怎么验证：栅栏、身份与授权各验一遍

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| Host 栅栏拦住重绑 | 用 `Host: evil.example` 请求本地服务 | 拒绝 |
| 回环地址被接受 | 用 `Host: 127.0.0.1` 请求 | 通过第一道栅栏 |
| 绑定字面量被接受 | 用监听器绑定的 IP 字面量作 Host | 通过，且 Origin 检查照样生效 |
| 跨站标记直接拒 | 带 `sec-fetch-site: cross-site` | 拒绝，即使 Origin 同源 |
| Origin 必须完全一致 | Origin 指向另一个端口 | 拒绝 |
| 无 Origin 放行 | 不带 Origin 但 Host 合法 | 通过 |
| 不透明来源拒绝 | Origin 为字面量 `null` | 拒绝 |
| 配置错误早失败 | 写一个 `trustedHosts: 0x7f.0.0.1` | 加载时抛错，不是运行时 403 |
| 未标记方法不可调 | 调一个没有 `@Remote` 的方法 | 客户端类型里根本没有它 |
| 资源身份可推导 | 一个声明了 `resources` 的方法 | 网关能拿到这次访问的资源身份 |
| namespace 卸载 | 撤回最后一个方法 | namespace 随即卸载 |
| 流的上行被校验 | 发一个不符合 `In` codec 的上行项 | 被拒 |
| 跨站角色被拒 | 非 owner 的 Peer 调 owner 专属方法 | 按 policy 拒绝 |

验证顺序：先验**栅栏**（能不能从外面进来），再验**身份**（进来的是谁），最后验**授权**（谁能做什么）。三层各拒各的，混在一起排查会绕远路。

三层的拒绝表现是不同的，值得记下来当成排查线索：

| 层 | 拒绝的样子 | 典型原因 |
| --- | --- | --- |
| 栅栏 | 连不上，或请求在建连阶段就被丢 | Host 不匹配、跨站标记、Origin 不一致 |
| 身份 | 401 / 未认证 | 令牌缺失或过期 |
| 授权 | 403，方法名是清楚的 | role 不允许访问那个资源 |

栅栏这一层的拒绝尤其容易让人困惑，因为**它在建立会话之前就发生了**，客户端看到的可能只是一个网络错误，而不是一个说明原因的响应体。这也是为什么 §5.5 要把配置错误挪到加载期：**能在启动时发现的错误，不该留到运行时变成一句没头没脑的 403。**

![三层分开：进得来、是谁、能做什么](figs/dsh-frontend-layers.svg)

## 七、还能接什么：扩展点与三种客户端路线

### 7.1 这套模型能接什么

| 扩展点 | 接什么 |
| --- | --- |
| `@Remote` | 开放一个一元方法给客户端 |
| `@Remote({ mode: 'stream' })` | 开放一个流 |
| `@RemoteScope(key)` | 开放一个作用域方法 |
| `resources` | 声明这次调用碰了哪些资源，供访问控制用 |
| `ctx.typert.lookups.configure()` | 覆盖某个 identity 的解析策略 |
| `ctx.remote.$mount()` | 挂载一个 namespace 贡献 |
| `webserver/upgrade` | 在升级请求交给协议处理器之前插一手 |

其中「资源读取」是最有价值的一个扩展点：它让**访问控制可以在方法之外**做。业务方法只管把事做完，「这次调用碰了哪些资源」由 Gateway 从声明里推导出来。

### 7.2 三种 Web 端的差别

`packages/client/web/`、`packages/client/remote-connection/` 与桌面端走的是不同路线：

- **浏览器内**：直接用 Gateway 生成的 client。
- **远程连接**：客户端不与 Host 同机，走 `remote-connection` 这条路，信任栅栏与认证的适用范围都不一样。
- **桌面端**：Host 与客户端在同一台机器上，走 Node IPC 承载启动注入、就绪、致命错误与关闭，而不是 HTTP。

桌面端这条路线说明**双通道不是唯一选择**：本地同机时，IPC 比 HTTP 更合适——没有端口、没有信任栅栏要防的那类攻击。


## 自检清单

- [ ] 你的本地服务，任何网页都能调它的接口吗？
- [ ] 纯 HTTP 的浏览器读请求不带 Origin，你的安全判断依赖它吗？
- [ ] 你的 Host 检查挡得住 DNS rebinding 吗？
- [ ] 你的 Origin 比较是「同源」还是「同 authority」？端口算不算？
- [ ] `null` 来源你处理了吗？
- [ ] 你的可信主机配置写错时，是启动就报错还是运行时 403？
- [ ] 你的授权配置里有没有「零填充端口」这种会被悄悄放宽的写法？
- [ ] 你的客户端方法有没有白名单，还是全开？
- [ ] 一次调用碰了哪些资源，是方法自己说的，还是能被推导出来？
- [ ] 一元调用和流，你为什么用两条通道？代价是什么？
- [ ] 同机的两个进程，你走 HTTP 还是 IPC？
- [ ] 你分得清「这个请求是冲着我们来的」「你是谁」「你能做什么」这三件事吗？

## 小结

这一层做的就三件事：把一元与流分成两条通道，把业务方法变成客户端能调的东西，再在它们前面立一道栅栏。

最值得学的地方是**栅栏不建立身份**。Host 头只回答「这个请求是不是冲着我们来的」，身份交给令牌，授权交给 role policy。三件事分给三个机制，各拒各的、各查各的，排查时不会绕远路。把它们揉在一起，就得到一个两头的毛病都有的中间态：重绑照样进得来，登录却还得凭空发明。

最贵的地方也在同一处。栅栏把配置错误变成启动期的硬失败——这是好事，也是负担：一个 `trustedHosts` 写错一个字符，服务就起不来。对于跑在自己机器上的工具，这个代价比「半夜悄悄 403」小得多，但它确实存在，而且必须让人接受「配置要写对」这件事。

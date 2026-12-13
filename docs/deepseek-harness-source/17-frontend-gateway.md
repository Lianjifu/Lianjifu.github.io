---
title: 前端网关与信任边界
desc: DeepSeek Harness 源码手记第 17 篇：浏览器与运行时之间的双通道怎么切，为什么 Host 头是唯一伪造不掉的凭据，以及网关如何把一次请求变成一次服务调用。
date: 2026-12-26
section: 源码手记
slug: frontend-gateway
---

浏览器怎么调到运行时，听起来像传输问题。真正难的是每跳之后还剩多少可信度：一个监听 `127.0.0.1` 的 HTTP 服务，如果任何网页都能调它的接口，打开一个恶意页面就等于把本机的 Agent 交出去。端口、协议、帧格式都是明的；哪一层相信什么、凭什么相信，才是这一层要回答的。

这一层不在一只包里。`packages/client/connection` 判断请求是不是冲我们来的，`packages/api/gateway` 把 endpoint 变成一次 Cordis 服务调用，`packages/api/remote-access` 决定非 owner 的 Peer 能调哪些方法，`packages/host/webserver` 负责监听、TLS 与升级。它向上依赖 Cordis 的服务查找与 Typert 的注册表，向下给浏览器、远程连接与桌面外壳提供同一套调用面。五个词反复出现：Remote 是 Host 方法向 Client 的一次开放，网关是认领 endpoint、校验、解析再调用的一方，信任栅栏只回答「请求是不是冲我们来的」，role policy 管非 owner 能做什么，多路复用通道是所有流共用的那条 WebSocket。

浏览器侧要防两种攻击：DNS rebinding 与跨站请求。前者让攻击者域名下的页面连到本机，后者从一个恶意页面直接发起；两者的共同点是请求真的落在了本机服务上。`Host` 是其中唯一伪造不掉的那个头。

这篇追一次浏览器请求。页面先连多路复用通道或发一个一元 POST，客户端装配把选中的 namespace 挂到 `ctx.remote` 下；请求到达 Host 后先过信任栅栏，再由网关认领 endpoint、校验 wire 参数、把 id 解析回 Host 对象或作用域 Context，最后调用实时的 Cordis 服务。中途会停在几个位置：`ready` 之前的订阅、认领不到的 endpoint、解析不出的 id、缺失的 `Host`、加载期就写错的 `trustedHosts`。下一篇转到会话检索，看日志写进去之后怎么被找回来。

## 一、一次浏览器请求：从通道到服务调用

浏览器先做一次选择，但选择发生在客户端代码里。一元方法走 HTTP POST，一次请求一次结果；流走 WebSocket，唯一的入口是 `REMOTE_STREAM_MUX_PATH = '/api/remote.mux'`（`packages/api/gateway/src/stream-protocol.ts:8`）。所有 Typert Remote 流共用这一条多路复用连接，不是一条流一条连接；连接的建立与认证因此只做一次。客户端连上之后要等一个 `ready` 帧才发第一个订阅。

浏览器侧只装配 `@deepseek-ai/dsh-api-remotes`。它以运行时值导入被选业务包的 `/remote` 子路径，通过 `ctx.remote.$mount()` 挂载 contribution，并重新导出同一文件里的声明合并。增加一个 Host Remote 包是 Client 组合所有者的显式选择；业务组件不需要分别加载 Typert Gateway 或业务包的 Remote JS。

请求到达 Host 侧，`WebServer`（`packages/host/webserver/src/index.ts:432`）负责监听、TLS 与响应压缩。升级请求在交给已注册协议处理器之前会先触发 `webserver/upgrade`（`packages/host/webserver/src/index.ts:78`），需要插手升级过程的地方在这里挂。HTTP 请求则先过信任栅栏，再由网关认领 endpoint。

`TypertGatewayService`（`packages/api/gateway/src/index.ts:220`）提供 `ctx.typertGateway`。认领的判定值得看一眼：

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

它既看 Typert 自己的注册表，也扫一遍所有 Cordis 服务类上的 `typertRemote` 绑定（`collectSrcClaims`，`packages/api/gateway/src/index.ts:379`）。后者给「用 `@Remote` 标记方法、但没有走完整生成流程」的那条路兜底。路由因此不是一张手写的表，而是从业务包的方法声明推出来的集合；加一个 Remote 包，Client 侧要不要装它是显式选择，路由本身不用改。错误类型 `TypertGatewayError`（`packages/api/gateway/src/index.ts:184`）带自己的错误码集合。

认领之后，网关校验请求值，把 wire 参数交给生成的 codec。声明了 lookup 的参数按 `agentId` 这样的字段解析回 Host 对象；`@RemoteScope(key)` 则先把 identity 解析成一个作用域 Context，再从那个 Context 取服务。网关负责把 id 还原成对象，业务方法看到的仍是完整对象。解析失败时错误停在网关，看到的是「解析不出这个 id」，不是「序列化时丢了一个字段」。

失败路径按发生位置分开。没有 `@Remote` 的方法根本不在 Client 类型里，调用方编译不过；endpoint 认领不到，请求到不了服务；wire 参数不合 codec，在网关就被拒；lookup 或作用域解析失败，业务方法不会被调用。栅栏失败更早，它在会话建立之前就发生，客户端可能只看到一个网络错误，而不是一个说明原因的响应体。

## 二、双通道切的是信任，不是协议

把一元和流分成两条通道，理由不是「HTTP 和 WebSocket 各有所长」。一元调用的信任是逐请求建立的：每次 POST 都带自己的头，栅栏可以对每一次重新判断。流在升级时建立一次连接，之后的帧靠连接身份与帧类型约束。这条切分切在信任与顺序的判定点上，协议只是跟着这个判定走。

### 2.1 两条路各用各的生命周期

| | 一元调用 | 流 |
| --- | --- | --- |
| 方向 | Client → Host，一次请求一次结果 | 双向 |
| 载体 | HTTP POST | WebSocket，`/api/remote.mux` |
| 语义 | 调用一个方法 | 订阅一类东西 |
| 失败 | 状态码 | 帧或流上的错误 |

一元调用是「我问你答」：请求发出、响应回来、结束。HTTP 天生就是这个形状，用 WebSocket 反而要自己加一层请求-响应配对。流是「我订阅着，你推给我」：连接要一直活着，服务器要能主动推，HTTP 没有这个方向。把两者塞进同一条通道，就得给一元调用也套上流的生命周期：连接不关、请求要排队、失败要单独处理。分成两条，各用各的形状，代价是多一条连接。

![双通道：一元与流各用各的形状](figs/dsh-frontend-channels.svg)

### 2.2 帧有类型，取消必须和结果同序

多路复用通道上的帧不是裸数据，而是有类型的帧。`RemoteEventDownlinkFrame`（`packages/api/gateway/src/stream-protocol.ts:59`）是一个判别联合，四种帧各司其职：

- `ready`：证明 Host 事件源已经就绪，同时带上 `clientId` 与 Host 事实，比如家目录路径。
- `emit`：一条 Host 通知，事件名加参数。
- `waterfall`：一次待处理的 Agent 级调用，带 `eventId` 与 `agentId`。
- `cancel`：撤销一个先前发出的 `waterfall`。

`ready` 帧解决的是一个真实问题：客户端连上来之后，怎么知道「现在发的事件会被收到」。`ready` 之前的事件，Host 那边不保证收到，所以客户端必须等到 `ready` 才发第一个订阅。

`cancel` 单独占一种帧，是为了让取消和结果走同一条有序的通道。如果取消走 HTTP 单元调用，它和事件帧之间就没有顺序保证，取消可能先于事件到达宿主，事件就永远等不到答案。帧类型不是装饰，它把「这条消息是通知、调用还是撤销」写死在协议里，接收方不用从载荷形状里猜。

流里的上行是另一条通道。`RemoteStream<Out, In>` 的第二个类型参数 `In` 声明上行项类型；上行既不进入 `args`，也不进入参数列表。Gateway 在 Host 方法通过 `ctx.invocation.uplink<In>()` 读取之前，用生成的 `In` codec 校验 Client 发来的每一项。校验是必须的，因为上行项来自浏览器。代价是每个流都要维护两份 codec，一份下行、一份上行；生成物一漂移，症状是被拒的帧，而不是悄悄改了语义。

## 三、三道栅栏拦的是哪两种攻击

### 3.1 要防的是哪两种攻击

模块注释写得很清楚（`packages/client/connection/src/api-request-trust.ts:1`）：防的是浏览器对本地 HTTP API 开的两条 confused-deputy 路径。

DNS rebinding 让页面待在攻击者的域名下，socket 却连到了本机服务。浏览器填的 `Host` 是它以为自己访问的域名，于是被重绑的页面带着攻击者的域名来到这里，尽管连接落在了这台服务器上。跨站请求则是从一个恶意页面直接发起。

注释里还有一个容易被忽略的事实：纯 HTTP 上的浏览器读请求，图片、导航这类，既不带 `Origin` 也不带 Fetch-Metadata。那些头只发给可信目的地。所以一个未被标记的请求仍然可能是一个被重绑的浏览器读，而它的响应可以被那个重绑页面读到。`Host` 因此是重绑伪造不掉的头：浏览器填 `Host` 用的是它以为自己访问的 URL，攻击者改不了。

### 3.2 三道栅栏与它们的顺序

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

读到两个细节就明白它为什么这么写。Host 缺失直接拒：没有 Host 就没有「这个请求是冲着我们来的」的依据，第一道栅栏过不了，后面两道根本没机会。跨站检查排在 Origin 之前：`sec-fetch-site` 是一个明确的标签，`cross-site` 就是跨站，不看 Origin 说什么。Origin 是浏览器附上的，可以被策略影响；Fetch-Metadata 是浏览器给的关系判定，更硬。先查标签，再查 Origin。

第一道栅栏要求 Host 是三者之一：回环地址（`isLoopbackHostname`，`packages/client/connection/src/loopback-hostname.ts:12`）、配置里声明的 `trustedHosts`、监听器自己的绑定 IP 字面量。绑定地址这一条有个细节：绑定的字面量本身不是重绑目标，而且 Origin 与跨站检查照样对它生效，它留在 `trustedHosts` 之外，匹配时忽略端口。

第二道栅栏看 `sec-fetch-site`，是 `cross-site` 就直接拒绝（`packages/client/connection/src/api-request-trust.ts:143`），不管 Origin 是什么。现代浏览器在每个 fetch 上都标注发起方关系，一个明确的跨站标记就是拒绝的理由。

第三道栅栏看 Origin。浏览器带了 Origin，它必须正好是这个 authority，比较时用和 Host 相同的规范化规则。没有 Origin 是可以的，第一道栅栏已经把这个请求绑住了。但字面量 `"null"` 被拒绝，那是不透明来源，沙箱 iframe 与 `file:` 页面都会这样标。

### 3.3 栅栏不建立身份，配置在加载时就得炸

模块注释最后一句：绑定策略属于 webserver 的配置；这道栅栏从不建立身份。它只回答「这个请求是不是冲着我们来的」。谁在调用，是另一件事，那是认证令牌与角色策略的职责。

:::key
栅栏管「进不来」，身份管「能做什么」。

这两件事混在一起是最常见的错误做法。为了省事，把「本地服务只给本机用」写成「本地服务只给登录过的用户用」，于是必须发明一套登录；而没有登录的浏览器请求，比如图片、导航，本来就无法携带凭据，它于是被整类挡掉。反过来，把栅栏写成「只要带了 Origin 就放行」，一个重绑页面可以伪造同源。Host 栅栏存在的意义就是：它是唯一一条不需要任何凭据、也挡得住重绑的路。
:::

监听 `0.0.0.0` 的时候，Host 可能是局域网里任何机器写的地址。这类请求不是重绑，它确实来自那台机器，但它也不是本机。所以栅栏只认回环、认配置的 `trustedHosts`、认监听器自己的绑定字面量；认「从哪台机器来」这件事本身不算信任。`isWildcardHost(host)`（`packages/host/webserver/src/index.ts:266`）处理通配主机名，通配不等于放行。真正的身份由令牌给，授权由 role policy 给。

`trustedHosts` 的每个条目在加载时都要过 `assertTrustedAuthority(entry)`（`packages/client/connection/src/api-request-trust.ts:53`）：

```ts
// packages/client/connection/src/api-request-trust.ts:53
export function assertTrustedAuthority(entry: string): void {
  const entryUrl = parseAuthority(entry)
  if (entryUrl !== undefined && canonicalAuthority(entry, entryUrl) === entry.toLowerCase()) return
  throw new Error(`client-connection: trustedHosts entry ${JSON.stringify(entry)} is not a bare host[:port] authority`)
}
```

它要求条目是规范形式下的裸 authority，`host` 或 `host:port`。拒绝的东西包括：authority 之外的部分（`harness.internal/path`、`user@harness.internal`，后者会授权内嵌主机名）、两端空白、悬空的冒号、零填充的端口、以及非规范的主机写法（`0x7f.0.0.1`、百分号编码、未加括号的 IPv6）。理由写得很直白：解析会悄悄改写的东西，一律当作拼写错误，在加载时大声失败，而不是被忽略到请求 403 或者悄悄改了授权范围。

判定的做法是反向的：不看你写的字符串长什么样，而是看你写的字符串解析之后还原回去是不是同一个。`canonicalAuthority`（`packages/client/connection/src/api-request-trust.ts:66`）把解析结果还原成规范形式：不写端口就是裸 hostname，写了端口就是 `hostname:port`。端口的判定不看原字符串，而是同时按 http 与 https 两种特殊 scheme 各解析一次，因为两者的默认端口不同，这样 `:80` 与 `:443` 才仍然算「显式写了端口」。

:::warn
写自己的可信主机列表时，有三个坑值得直接绕开：

- 端口零填充：`127.0.0.1:080` 看着像精确端口，实际会放宽成所有端口。
- 带路径或带用户：`harness.internal/path`、`user@harness.internal` 都在授权范围之外，后者尤其危险，它会授权内嵌的主机名。
- 非规范写法：`0x7f.0.0.1`、百分号编码、不加方括号的 IPv6。

这三个的共同点是它们在别的解析器眼里会变成别的东西。自己写检查时，最可靠的办法不是列举黑名单，而是规范化之后再比较，和这段源码用的是同一个思路。`0x7f.0.0.1` 这个例子最狠：它不是回环地址的规范写法，解析器会认出来，但一个只做字符串比较的检查会把它当成一个普通主机名，看起来授权了一个地址，实际上浏览器发给你的 Host 会是另一个形式。
:::

![信任边界：三道栅栏](figs/dsh-frontend-trust.svg)

## 四、从 @Remote 到多端：同一条方法声明的三种读法

### 4.1 白名单、lookup 与资源身份

业务服务用 `@Remote` 或 `@RemoteScope` 选出对 Client 开放的方法。未标记的方法不会进入生成的 Client 类型，也不会成为运行时贡献，更不能通过 `ctx.remote` 调用。这是白名单而不是黑名单：默认不开放。

`@Remote` 表示调用根 Host Context 中注册的 Cordis 服务。复杂的 Host 对象不能直接跨 wire 传输，业务包必须通过 `TypertLookupMap` 声明它与 wire identity 的关联，并在运行时向 `ctx.typert.lookups` 注册默认解析提供方。举一个具体的例子：Host 签名里参数名叫 `agent`，生成的 wire 字段是 `agentId`，Gateway 在调用业务方法之前把 id 解析回 Host 对象。这个解析发生在网关这一层，业务方法拿到的仍然是那个完整的 Host 对象，跨 wire 的只有 id。错误现场因此很清楚：wire 上只有一个字符串 id，出错时能看到的是「解析不出这个 id」，而不是「序列化时丢了一个字段」。跨 wire 的东西越少，能坏的地方就越少。

`@RemoteScope(key)` 是另一种：先通过 `ctx.typert.contexts` 把 identity 解析成一个作用域 Context，再从那个 Context 取服务并调用方法。它适用于方法本身依赖作用域组合、而不需要显式接收 `Agent` 这类对象的情形。Host 组合可以用 `ctx.typert.lookups.configure()` 覆盖某个 lookup key 的解析策略，而不改变业务包拥有的参数名、wire 字段或规范类型 symbol。这让「同一个业务包在不同的组合里绑到不同的对象」成为可能，而业务包自己不需要知道自己会被怎么绑。

`@Remote` 接受 `{ name?, mode?, resources? }`。`resources` 按资源种类给出读取函数，返回一次调用所访问资源的身份，供访问控制使用；每个读取函数以方法的 wire 参数作为自身参数，类型从被装饰方法推断。多数方法不声明读取函数，因为 Gateway 还会从声明了 `resource` 的 lookup 参数、作用域 Context，以及 `typert.resources` 里的默认字段或 resolver 读取身份。所以「这次调用碰了哪些资源」是可以被推导出来的，不需要每个方法手写一遍。

推导规则写在 `callResources`（`packages/api/gateway/src/access.ts:40`）里，四个来源依次参与：方法自己声明的 `resources` 读取函数；声明了该种类的 lookup 参数，按参数顺序贡献资源 id；作用域 Context 的身份，如果它的 Host 适配器声明了这个种类；`typert.resources` 里注册的默认字段或默认 resolver。同一资源种类最后写入的来源替换先写入的，但保留这个种类在列表里的位置。有一条边界处理值得记住：解析器抛异常时返回 `invalid`，而不是当作没有资源。解析不出来和没有资源是两件事，前者是失败，后者是空。按失败处理，访问控制会因为拿不到资源身份而拒绝；按空处理，就等于放行。

服务通常继承 `TypertRemoteService`，让 Cordis 服务键与默认 Remote namespace 在构造器里显式绑定。已有其他基类的服务可以改成声明 `readonly typertRemote = bindTypertRemote(this, serviceKey)`。两种方式都留下可检查的公开绑定，不依赖编译器向构造函数注入 symbol，后者在重构时会静默失效。

Remote 方法可以同步返回，也可以返回 Promise。若需要协作式取消，Host 签名的最后一个参数必须是全局类型的 `signal: AbortSignal`；它记录在描述符里而不是进入 `args`，Client 生成的方法则接受最后一个可选的 `AbortSignal`。`@Remote({ mode: 'stream' })` 标记返回 `Iterable`、`AsyncIterable` 或 `RemoteStream<Out, In>` 的方法。Client 侧拿到 `RemoteStreamHandle<Out, In>`，它迭代这些项，并为同一条逻辑流上从 Client 到 Host 的上行提供 `send`、`end` 与 `dispose`。

![编程模型：方法怎么变成客户端能调的东西](figs/dsh-frontend-remote.svg)

### 4.2 客户端不用 Proxy，namespace 是可追踪子服务

Client 使用普通对象上的具体函数，不使用 JavaScript Proxy。直接调用与作用域调用分别出现在 `ctx.remote.<namespace>` 和 `agentCtx.remote.<namespace>`。这个选择的好处是可以在浏览器里直接看、直接调、直接断点；Proxy 的好处是少写一层，但所有调用都过一层拦截，出问题时栈是乱的。

每个 namespace 都是注册为 `remote.<namespace>` 的可追踪 Cordis 子服务。Client assembly 通过 `ctx.remote.$mount()` 挂载贡献，最后一个方法撤回后该 namespace 随即卸载。可追踪这三个字是第 01 篇那条原则的延续：一个插件带来的注册，在插件卸载时必须跟着消失。

依赖声明归实际调用方。只有读取 `ctx.remote.<namespace>` 或 `agentCtx.remote.<namespace>` 的业务包，才在自己的 `inject` 中同时声明 `remote` 与 `remote.<namespace>`。只负责挂载 contribution 的 assembly，以及不调用该 namespace 的上层运行时，不代业务包声明 namespace 依赖。这条规矩挡住的不只是体积。Cordis 的服务键是激活依赖：声明了 `remote.<ns>` 的包，会在那个 namespace 挂上时自动激活。如果一个不相干的包因为「挂了个 assembly」而声明了所有 namespace 的依赖，那么任何一个 namespace 的挂载都会把它拽起来，它的生命周期被别人的装配决定了。谁真的调用，谁声明。

### 4.3 三个身份与多端状态

Host 侧，`SessionController`（`packages/api/session-controller/src/index.ts:82`）负责应用的 Agent / Session 身份策略，并配置对应的 Typert lookup。远程访问由 `RemoteAccessService`（`packages/api/remote-access/src/index.ts:125`）管：按业务方注册的基于 role 的 policy，判定非 owner 的 Peer 可以调用哪些 Remote 方法。所以三层是分开的：

| 层 | 问题 | 机制 |
| --- | --- | --- |
| 栅栏 | 这个请求是冲着我们来的吗 | Host / Origin / sec-fetch-site |
| 认证 | 你是谁 | 令牌 |
| 授权 | 你能调这些方法吗 | role + policy |

多端要保持同一份状态，靠的不是把状态复制到每一端，而是每一端都拿同一份 Host 事实去投影。`ClientModuleRegistry`（`packages/client/modules/src/index.ts:665`）管理客户端模块，`orderByModuleGraph(entries)`（`packages/client/modules/src/index.ts:570`）按模块图给它们排序。模块之间有依赖，顺序不能乱；装配顺序错了，后挂的模块看到的是半套 namespace。准入、身份与授权各归各的入口，排查时不会互相遮掩。

![三层分开：进得来、是谁、能做什么](figs/dsh-frontend-layers.svg)

## 五、网关不管的事：代价、边界与落地验证

### 5.1 这套机制的账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 两代协议 | 一元和流两套代码路径 | 新增一种传输语义 |
| 生成代码 | 改业务方法签名要重新生成 | 前后端签名不同步 |
| 白名单方法 | 忘了加 `@Remote` 就是调不到 | 新加接口时 |
| Host 头一刀切 | 用别的域名访问本地服务被拒 | 自定义域名访问 |
| 配置必须规范 | `trustedHosts` 写错一个字符就加载失败 | 第一次配远程访问 |
| 双通道 | 连接数翻倍 | 同时开流与一元调用 |
| 身份与授权分层 | 排查「为什么 403」要看两层 | 认证过了但仍被拒 |

「配置必须规范」和「身份与授权分层」这两条最影响体验。前者让一个笔误在启动时炸掉，而不是在半夜悄悄 403；后者让「我明明登录了为什么还是被拒」成为一个需要读两个模块才能回答的问题。两代协议与双通道是同一笔账的两面：一元和流各用各的形状，代码路径与连接数都多一份，换来的是每种语义都不需要迁就对方。

### 5.2 哪些地方故意不降级

这套设计在几处拿不到保证就停住。每一条都对应一个具体故障，不是为了保守。

| 边界 | 拦住的故障 |
| --- | --- |
| Host 缺失直接拒 | 没有依据的请求被放进来 |
| `sec-fetch-site: cross-site` 直接拒 | 跨站页面借本机服务当代理 |
| Origin 为 `null` 拒绝 | 沙箱 iframe、`file:` 页面伪造同源 |
| `trustedHosts` 非规范写法加载即抛错 | 授权范围被解析器悄悄改写 |
| 未标记 `@Remote` 的方法不进 Client 类型 | 业务方法被意外开放 |
| 资源解析失败按 `invalid` 处理 | 拿不到资源身份时误放行 |

这些边界里最容易被绕开的是资源解析那一条。把「解析不出来」当成「没有资源」，访问控制会看到一个空集合，然后放行；按 `invalid` 处理，网关拿不到资源身份，后面的授权只能拒绝。两者在日志里长得很像，结果相反。

### 5.3 三种客户端路线与能接的扩展点

`packages/client/web/`、`packages/client/remote-connection/` 与桌面端走的是不同路线。浏览器内直接用 Gateway 生成的 client。远程连接时客户端不与 Host 同机，走 `remote-connection` 这条路，信任栅栏与认证的适用范围都不一样。桌面端的 Host 与客户端在同一台机器上，走 Node IPC 承载启动注入、就绪、致命错误与关闭，而不是 HTTP。

桌面端这条路线说明双通道不是唯一选择：本地同机时，IPC 比 HTTP 更合适，没有端口，也没有信任栅栏要防的那类攻击。网关只规定「Host 方法怎么被开放、怎么被调用」，不规定所有客户端都必须走同一种传输。

| 扩展点 | 接什么 |
| --- | --- |
| `@Remote` | 开放一个一元方法给客户端 |
| `@Remote({ mode: 'stream' })` | 开放一个流 |
| `@RemoteScope(key)` | 开放一个作用域方法 |
| `resources` | 声明这次调用碰了哪些资源，供访问控制用 |
| `ctx.typert.lookups.configure()` | 覆盖某个 identity 的解析策略 |
| `ctx.remote.$mount()` | 挂载一个 namespace 贡献 |
| `webserver/upgrade` | 在升级请求交给协议处理器之前插一手 |

资源读取是最有价值的一个扩展点：它让访问控制可以在方法之外做。业务方法只管把事做完，「这次调用碰了哪些资源」由 Gateway 从声明里推导出来。

### 5.4 换到自己的项目：三处改动与故障注入

换到自己的项目，有三处要改。第一，把栅栏做成一个纯函数，放在请求准入处、会话建立之前，输入是请求头、可信主机列表与绑定地址，输出是布尔值，不要在函数里顺手建身份。第二，把身份与授权拆开：认证只回答「你是谁」，授权按资源与 role 回答「你能做什么」，两者各自有独立的拒绝表现。第三，路由与资源身份从声明推导，不维护手写表：方法声明里能推出 endpoint，lookup 与 `resources` 能推出这次调用碰了哪些资源。

每条性质都要有一条能注入的故障：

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

验证顺序是先验栅栏，再验身份，最后验授权。三层各拒各的，混在一起排查会绕远路。三层的拒绝表现也不同，值得记下来当成排查线索：

| 层 | 拒绝的样子 | 典型原因 |
| --- | --- | --- |
| 栅栏 | 连不上，或请求在建连阶段就被丢 | Host 不匹配、跨站标记、Origin 不一致 |
| 身份 | 401 / 未认证 | 令牌缺失或过期 |
| 授权 | 403，方法名是清楚的 | role 不允许访问那个资源 |

栅栏这一层的拒绝尤其容易让人困惑，因为它在建立会话之前就发生了，客户端看到的可能只是一个网络错误，而不是一个说明原因的响应体。

## 六、结语：把准入、身份与授权拆成三层

这一层收束成一条规则：一元与流按信任与顺序切开，业务方法用白名单开放，请求在进入会话之前先过栅栏。三件事各自有入口，各自有失败表现。

网关的取舍是把推导和拒绝都往前挪。endpoint 从方法声明推出来，资源身份从 lookup 与 `resources` 推出来，路由不靠手写表；Host 缺失就拒，跨站标记就拒，Origin 为 `null` 就拒，资源解析失败按 `invalid` 处理。代价是配置错误在启动时硬失败，一个 `trustedHosts` 写错一个字符服务就起不来；也是「为什么 403」需要读两层模块才能回答。对于跑在自己机器上的工具，这个代价比半夜悄悄放行小得多。

如果你的前端网关里，浏览器侧传上来的状态有多少被当成可信输入？除了 `Host`，还有哪个头被你当成了凭据？这两个问题的答案，基本决定了你的栅栏是在防重绑，还是在防自己人。

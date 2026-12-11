---
title: 插件内核与上下文代理
desc: DeepSeek Harness 源码手记第 01 篇：ctx 代理、服务三角色、可回滚注册、epoch 推导、事件五模式与作用域方向，这套内核到底提供了哪几件事。
date: 2026-12-10
section: 源码手记
slug: cordis-kernel
---

> **接哪条线**：这是全系列的第一篇。前面没有文章，后面所有二十二篇都站在这一篇搭的地基上——ctx 代理、服务、事件、effect、epoch、作用域这六个词，从这里一直用到最后一篇。
>
> **读完能回答**：插件运行时与「把代码拆成文件夹」的区别在哪，必须成立的三件事是什么；插件有哪三种形态、哪四份元数据；ctx 读一个服务要走哪几步，为什么依赖缺失是启动期的硬错误而不是运行期的 `undefined`；服务为什么是三角色缝合出来的；注册怎么做到可回滚；依赖顺序怎么被推导出来而不是写死在某个 `main` 里；事件的五种派发模式差在哪；作用域为什么是「注册向下继承、事件向上延伸」。
>
> **下一篇**：第 02 篇讲运行时拓扑是拼出来的。这一篇给了插件这套积木，第 02 篇讲这些积木怎么被配置装配成一张图，以及热重载失败时整张图怎么回滚。

## 一、这一层解决什么问题：什么才算真的插件化

这是全系列的第一篇，先把位置摆清楚。五篇的轴是**从上到下走一遍一个 Agent 运行时**：内核机制（这一篇）→ 运行时怎么装配（02）→ 状态存在哪（03）→ 循环怎么跑（04）→ 能力怎么交出去（05）；第 06 篇是把这五篇合起来走一遍的动态导览。素材是 DeepSeek 放出来的开源 Agent 运行时 `dsh`（`deepseek-ai/deepseek-harness`），它的插件框架不是 npm 依赖，而是整份 fork 进仓库的 `vendor/cordis`。

先把问题说清楚。把代码拆成文件夹不叫插件化——那种拆法换实现仍然要改调用点。插件运行时至少得提供三件事：

**一，注册要能回滚。** 提示词段落、工具 schema、模型路由、事件监听器，这些是运行时里会不断被加加减减的东西。插件卸载时，这些注册必须跟着消失，不能靠每个插件自己记得清理。

**二，实现要能整体替换。** 文件系统、模型、子进程，这些能力往往有不止一种实现。替换实现时，调用方最好一行不改——否则「换实现」就变成了「为每种场景 fork 一份代码」。

**三，依赖顺序要能被推导。** 插件 A 用到了插件 B 提供的服务，加载顺序就不该写死在某个 `main` 函数里，而应该由声明推导出来。

Cordis 的核心只有九个文件、2929 行：上下文、事件、fiber、反射、服务、注册表、日志器、工具函数和入口。仓库里的 `vendor/README.md` 记录了它相对上游的差异，分三类编号：机械重放的构建改动、提前合入的上游 PR，以及本仓库自己的补丁。

为什么是 fork 而不是普通依赖，理由有三层：版本对齐（内核与仓库里其它包一起构建，不受上游发版节奏牵制）、可打补丁（上游 PR 可以提前合入，自有改动也能直接落进同一份源码）、以及**上游还没发布的能力**——有些机制在 fork 里已经可用，上游却还没有对应版本。代价写在后面的账单里：同步与补丁都归自己。

![Cordis 内核的四组能力](figs/dsh-cordis-core.svg)

:::key
判断一个运行时是不是真的插件化，别看它有多少接口，看三件事：**注册能不能回滚、实现能不能整体替换、依赖顺序是不是推导出来的**。三件都成立才叫插件化；只满足第一件，那是解耦。
:::

这三件事在源码里各有一个落点：依赖声明在插件元数据里，能力查找在 ctx 代理里，可回滚注册在 effect 里，就绪判定在 epoch 里。下面这个交互台把这几处摆成一张栈——**点哪一处，左边就换成那一处的实现**。内核的「能力」不是接口清单，是这几个入口。

<div class="dsh-lab" id="dsh-lab-kernel">
<div class="dsh-lab-head"><b>内核的五件事与各自的实现入口</b><span>点一层，左边换成它的实现</span></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="plugin">
<div class="dsh-code-head"><span>插件声明 · 三种形态</span><em>registry.ts:91</em></div>
<pre><code>// vendor/cordis/src/registry.ts:91
export type Plugin&lt;T = any&gt; =
  | Plugin.Function&lt;T&gt;
  | Plugin.Constructor&lt;T&gt;
  | Plugin.Object&lt;T&gt;</code></pre>
<p class="dsh-code-note">三种形态在注册表里被统一成一个可执行回调。</p>
</div>
<div class="dsh-code-panel" data-code="proxy">
<div class="dsh-code-head"><span>ctx 代理 · 依赖查找</span><em>reflect.ts:158</em></div>
<pre><code>// vendor/cordis/src/reflect.ts:158
export function locate(ctx, name) {
  const key = ctx[symbols.isolate][name]
  let fiber = ctx.fiber
  while (true) {
    for (const p of fiber.provisions) {
      if (p.name === name) impl = p
    }
    if (impl) return { impl }
    fiber = fiber.parent.fiber
  }
}</code></pre>
<p class="dsh-code-note">找不到就沿父 fiber 往上找；隔离域会让查找提前终止。</p>
</div>
<div class="dsh-code-panel" data-code="service">
<div class="dsh-code-head"><span>服务三角色 · 提供实现</span><em>service.ts:45</em></div>
<pre><code>// vendor/cordis/src/service.ts:45
constructor(ctx: Context, name: string) {
  name ??= this.constructor['provide']
  ...
  const check = this[symbols.check]
  self.ctx.reflect.provide(name, self, check)
  return self
}</code></pre>
<p class="dsh-code-note">服务注册时同时交出实现、校验器与作用域过滤器。</p>
</div>
<div class="dsh-code-panel" data-code="effect">
<div class="dsh-code-head"><span>可回滚注册 · disposer</span><em>fiber.ts:446</em></div>
<pre><code>// vendor/cordis/src/fiber.ts:446
effect(execute, label = 'anonymous') {
  this.assertActive()
  if (this.state === FiberState.UNLOADING)
    throw new CordisError('INACTIVE_EFFECT')
  ...
}</code></pre>
<p class="dsh-code-note">卸载后再注册直接抛错；撤销按逆序且只执行一次。</p>
</div>
<div class="dsh-code-panel" data-code="epoch">
<div class="dsh-code-head"><span>就绪推导 · epoch</span><em>fiber.ts:639</em></div>
<pre><code>// vendor/cordis/src/fiber.ts:639
_refresh() {
  let epoch = `${this._revision}`
  const names = Object.keys(this.inject)
  for (const name of names) {
    const impl = this._store[name]
    if (!impl) { epoch = INACTIVE; break }
    epoch += ':' + impl.uid
  }
  this._setEpoch(epoch)
}</code></pre>
<p class="dsh-code-note">依赖缺一个就是 INACTIVE，顺序不需要写死在 main 里。</p>
</div>
<div class="dsh-code-panel" data-code="event">
<div class="dsh-code-head"><span>事件派发 · waterfall</span><em>events.ts:299</em></div>
<pre><code>// vendor/cordis/src/events.ts:299
waterfall(...args: any[]) {
  const inner = args.pop()
  const dispatch = () =&gt; {
    const hook = hooks[index++]
    if (!hook) return inner()
    ...
  }
}</code></pre>
<p class="dsh-code-note">不调用 next() 就等于否决后面整条链，包括内置行为。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<div class="dsh-arch-3d">
<div class="dsh-arch-stack">
<button class="dsh-arch-layer" type="button" data-pick="plugin" style="--z:0px"><span class="dsh-arch-name">插件声明</span><span class="dsh-arch-sub">inject · provide · intercept</span><span class="dsh-arch-meta">registry.ts:91</span></button>
<button class="dsh-arch-layer" type="button" data-pick="proxy" style="--z:-16px"><span class="dsh-arch-name">ctx 代理</span><span class="dsh-arch-sub">读一个属性要走四步</span><span class="dsh-arch-meta">reflect.ts:158</span></button>
<button class="dsh-arch-layer" type="button" data-pick="service" style="--z:-32px"><span class="dsh-arch-name">服务三角色</span><span class="dsh-arch-sub">uid · check · filter</span><span class="dsh-arch-meta">service.ts:45</span></button>
<button class="dsh-arch-layer" type="button" data-pick="effect" style="--z:-48px"><span class="dsh-arch-name">可回滚注册</span><span class="dsh-arch-sub">disposer 逆序 · 只跑一次</span><span class="dsh-arch-meta">fiber.ts:446</span></button>
<button class="dsh-arch-layer" type="button" data-pick="epoch" style="--z:-64px"><span class="dsh-arch-name">就绪推导</span><span class="dsh-arch-sub">依赖齐了才激活</span><span class="dsh-arch-meta">fiber.ts:639</span></button>
<button class="dsh-arch-layer" type="button" data-pick="event" style="--z:-80px"><span class="dsh-arch-name">事件派发</span><span class="dsh-arch-sub">五种模式 · waterfall</span><span class="dsh-arch-meta">events.ts:299</span></button>
</div>
</div>
</div>
</div>
<p class="dsh-lab-note">内核的「能力」不是接口清单，是这几个入口。点任意一处，左边换成那一处的实现。</p>
</div>

## 二、词汇：六个内核概念

这六个词贯穿后面二十二篇，正式定义见[术语表](/categories/deepseek-harness/glossary/)。这一篇按第三章的出场顺序把它们的形状说一遍。

| 词 | 一句话 |
| --- | --- |
| 插件 | 一份能被装进运行时的代码加它的声明；三种形态最后都变成一个 `(ctx, config)` 调用 |
| ctx | 插件拿到世界的唯一入口，能力查找就发生在这里 |
| 服务 | 可注册、可撤销的能力单元，由「提供什么、依赖什么、注册了什么」三样缝合 |
| 事件 | 插件之间的单向通知；五种派发模式差在等不等、串不串、隔不隔离异常 |
| effect | 登记在 ctx 上、随 fiber 一起撤销的一段注册；注册与撤销在同一个 effect 里成对出现 |
| epoch | 由依赖关系推导出来的激活层数；同层之间没有先后 |
| 作用域 | 一条继承链：注册向下继承，事件向上延伸 |

这六个词的出场顺序本身就是一条依赖链：插件先声明，ctx 才找得到服务；服务齐了，注册才有地方挂；依赖算清了，激活顺序才确定；作用域划好，前面几件事才知道往哪个方向可见。

## 三、它怎么工作：从插件声明到服务就绪

### 3.1 插件是三种形态与四份元数据

在讲机制之前，先说清楚「插件」在这套设计里到底指什么——这个定义决定了后面所有机制的形状。

**三种形态**（`vendor/cordis/src/registry.ts:91`）：**函数插件** `(ctx, config) => ...`、**类插件** `new (ctx, config)`、**对象插件** `{ apply(ctx, config) }`。`resolve()` 把这三种统一成一个可执行回调（`vendor/cordis/src/registry.ts:222`）：

```ts
resolve(plugin: Plugin): Function | undefined {
  try {
    if (typeof plugin === 'function') return plugin
    if (isApplicable(plugin)) return plugin.apply
  } catch {}
}
```

**四份元数据**写在同一个对象里（`vendor/cordis/src/registry.ts:103`）：

```ts
export interface Base<T = any> {
  name?: string
  Config?: StandardSchemaV1<any, T>   // 启动前用 schema 校验配置
  inject?: Inject                     // 依赖哪些服务；没齐就不加载
  provide?: string | string[]         // 提供哪些服务
  intercept?: Dict<boolean>           // 声明自己消费哪些可拦截能力
}
```

![一个插件由三样东西定义：形态、元数据、挂载](figs/dsh-cordis-plugin.svg)

这四份元数据是整篇的基础，值得逐个说：

**`Config` 是启动前的关卡。** 配置在插件启动之前先过一遍 schema，不合规则根本不会启动。这让「配置写错了」成为启动期错误，而不是运行期的怪现象。

**`inject` 是依赖声明。** 它是第六节 epoch 推导的唯一输入。

**`provide` 是服务声明。** 声明了服务的插件，注册表才知道「这个 fiber 提供什么」。

**`intercept` 最容易被忽略。** 它声明「我消费哪些可拦截能力」——也就是我打算在哪些事件里插一脚。上下文层有配套的 `intercept()` 方法（`vendor/cordis/src/context.ts:131`）：插件加载在这个上下文之下时，服务解析出来的拦截元数据会与它合并。**这让「谁在改这一段执行」变成可声明的事实，而不是靠读代码猜。**

:::note
三种形态的差别只在于「谁来做初始化」。函数插件自己管，类插件由框架 `new` 出来再调可选的初始化钩子，对象插件用 `apply`。**选哪种形态不影响它能注册什么**——三种形态最后都变成一个 `(ctx, config)` 的调用。真正的差别只在异步初始化：类形态可以用一个可选的异步初始化钩子（`packages/core/agent-loop/src/index.ts:322` 就是这种），函数形态则自己写 promise。
:::

### 3.2 ctx 是一个带依赖声明的代理

#### 读一个属性要走四步

`Context` 的构造函数把自己包进 Proxy（`vendor/cordis/src/context.ts:76`）：

```ts
const self = new Proxy<this>(this, ReflectService.handler)
this[symbols.root] = self
this.fiber = new Fiber(self, {}, Object.create(null), null, () => [])
```

之后每次读 `ctx.tools`，代理的 get 陷阱按四步走：是不是框架的特殊属性（`isSpecialProperty`）→ 原型链上有没有（`Reflect.has`）→ 是不是注册过的 accessor → 落到 `internal/get` 瀑布，由 `locate()` 沿 fiber 链向上找「声明过这个 inject 的 fiber」及其已提交的实现（`vendor/cordis/src/reflect.ts:158`）。

`locate()` 的查找规则有四层，每层都能提前结束：当前 fiber 提供的实现（且隔离域匹配）→ 已提交的实现 → 声明过这个 inject 的 fiber → 沿 `fiber.parent.fiber` 往上一层。找不到就抛 `cannot get property "xxx" without inject`——**依赖缺失是启动期的硬错误，不是运行期的 undefined**。

这个顺序有实际后果：**你给插件挂上去的普通属性会被原型链挡住框架的解析**。想在上下文上放一个自己的字段，得知道它落在哪一层——否则会出现「读得到但不是你要的值」这种极难查的现象。

代价也在这里：读一个服务，代价取决于 fiber 链有多深。插件树越深，属性查找越慢，而这种慢会出现在最热的路径上。

服务「还没就绪」和「不存在」是两回事。同步读拿到的是实例或 `undefined`；要等一个服务**可用**，得用服务自己提供的方法，比如启动流程里的 `await ctx.get('loader')?.await()`（`packages/boot/app-boot/src/index.ts:1387`）。等待语义挂在服务自己身上，而不是内核的通用机制——因为「就绪」的定义每个服务都不同：Loader 的就绪是配置树挂完，模型适配器的就绪是路由提交完成。

#### 影子上下文与隔离域

子上下文靠原型继承生成，`extend()` 不碰父级（`vendor/cordis/src/context.ts:101`）：

```ts
extend(meta = {}) {
  const desc = Reflect.getOwnPropertyDescriptor(this, symbols.shadow)
  const shadow = desc?.value
  const self = Object.create(getTraceable(this, this))
  ...
}
```

所以「每个 Agent 一份独立上下文」不是 new 一个新对象，而是原型链上一份影子——继承来的服务直接可读，自己的注册落在影子这一层。

还有一层是正交的：**隔离域**。`isolate(name, label)` 给某个服务名造一个域（`vendor/cordis/src/context.ts:126`）：

```ts
isolate(name: string, label?: symbol) {
  const shadow = Object.create(this[symbols.isolate])
  shadow[name] = label ?? Symbol(name)
  return this.extend({ [symbols.isolate]: shadow })
}
```

同一个 `label` 传给两次 `isolate()` 会把两个域接在一起；**新域里的上下文不会回落到父域**——在新域里提供实现之前，读这个名字会直接抛错。

这就是「同一个能力在同一套运行时里有多个互不可见的实现」的机制。查服务时用 `ctx[symbols.isolate][name]` 存的符号比对，**同名的不同域互不可见**。配置行里那个 `isolate: { planMode: true }` 的选项，走的就是这条路径。

代价是现在有两套查找规则叠在一起：一套按 fiber 链往上找，一套按隔离域横向分桶。读一段代码时，你得先判断它问的是「谁提供的」还是「哪个域里的」。

### 3.3 服务是三角色缝合出来的

一个能力缝由三部分组成：**服务定义**声明接口、**服务提供者**实现它、**消费者**使用它，通常消费者就是模型可见的工具。

Cordis 里这件事落在 `Service` 基类上。构造函数里最后一行是关键（`vendor/cordis/src/service.ts:45`）：

```ts
self.ctx.reflect.provide(name, self, this[symbols.check])
```

服务在构造时就把自己注册进了当前上下文。`reflect.provide()`（`vendor/cordis/src/reflect.ts:324`）做四件事：把属性标记为 service 类型；建一条实现记录 `{ uid, name, value, ctx, check, isolate }`；按隔离域放进 `store`；登记到 `fiber.provisions`。若 fiber 已经是 ACTIVE，就立刻广播「这个服务变了」，让依赖它的插件重新评估。

三处细节值得单独记住：

**实现带 uid。** 每条实现记录有一个自增的 `uid`，它是后面 epoch 判定「实现换没换人」的唯一依据。

**实现带可用性谓词。** `check` 是一个可选的函数，依赖方只在它为真时才被唤醒。服务可以「存在但暂时不可用」，而不是不存在。

**服务自带过滤器。** `Service` 的 `[symbols.filter]` 实现是 `ctx[symbols.isolate][this.name] === this.ctx[symbols.isolate][this.name]`——不同隔离域的服务互相看不见。

以文件系统为例：定义在 `packages/fs/fs/src/index.ts:115`（`abstract class FileSystem extends Service`），本地实现 `packages/fs/fs-local`，沙箱实现 `packages/fs/fs-sandbox`，模型可见的消费者是 `packages/fs/tool-fs`（声明 `inject = ['tools', 'fs', 'systemPrompt', 'workingDirectory']`）。换 provider 时消费者一行不改。

服务本身还可以是**可调用的**。`Service` 有一个可选的 `[Service.invoke]` 静态字段，声明了它的服务在构造时会被包装成函数对象（`vendor/cordis/src/service.ts:53`），于是 `ctx.logger(...)` 这种写法成立。日志服务就是靠这一招省掉了 `ctx.logger.log(...)` 的啰嗦。

三个原语合起来替掉的常规做法：

| 原语 | 替掉了什么 | 代价 |
| --- | --- | --- |
| ctx 代理 + `inject` | 手写启动顺序、全局单例 | 属性读取随 fiber 链深度变慢 |
| 服务三角色 | 为每种实现写一份业务分支 | 接口先行，provider 可以后到；换实现要重新确认语义等价 |
| 可回滚 effect | 重启时手工清理全局注册 | 注册点分散，难盘点到底注册了什么 |

盘点这件事内核也管了：`fiber.getEffects()`（`vendor/cordis/src/fiber.ts:596`）能列出一个 fiber 名下所有 effect 的标签——每个 `ctx.effect()` 都带一个 `label`，排查「谁注册了这个」时有据可查。

还有两处值得知道的边界。**同一个名字在一个隔离域里只能有一个实现**，重复注册会直接抛 `service "name" has been registered at <fiber name>`——注意报错里带的是提供者的 fiber 名，报错信息本身就指向了冲突方。**服务卸载时会通知依赖方**，但它的 disposer 会等所有依赖方清理完再把自己从 `provisions` 里摘掉；这个「先通知、后摘除」的次序保证依赖者在 teardown 期间仍能读到服务。

### 3.4 注册是可回滚的 effect

Cordis 里所有会改变运行时状态的注册——提示词段落、工具 schema、模型路由、事件监听器、服务提供——最终都落到同一个原语：`ctx.effect()`，实现在 `vendor/cordis/src/fiber.ts:446`。

```ts
effect(execute: () => Effect, label = 'anonymous'): any {
  this.assertActive()
  if (this.state === FiberState.UNLOADING) {
    throw new CordisError('INACTIVE_EFFECT')
  }
  const disposables: Disposable[] = []
  ...
  const dispose = () => {
    if (disposing) return disposalTask
    disposing = true
    for (const disposable of disposables.splice(0).reverse()) { ... }
    return disposalTask = task
  }
```

![注册即效果：卸载时按相反顺序撤销](figs/dsh-cordis-effect.svg)

#### disposer 的三条规矩

**逆序。** 收集的 disposer 用 `splice(0).reverse()` 执行，后注册的后撤销——这正是「谁依赖谁，谁后卸载」的语义。

**single-shot。** 重复调用 dispose 直接返回同一个 `disposalTask`，不会执行第二次。

**卸载期拒绝注册。** fiber 处于 UNLOADING 时再注册会抛 `INACTIVE_EFFECT`。这条堵住了一个真实漏洞：某个 disposer 在清理过程中又注册了新东西，会造成永远清不掉的残留。

服务的注册本身也是 effect——`reflect.provide()` 的第一行就是 `this.ctx.fiber.effect(() => {...})`，返回的 disposer 负责把实现从 store 里摘掉、通知依赖方、并等待依赖方清理完毕后才从 `provisions` 移除。事件监听器同理：`register()` 把注销函数包进 `ctx.fiber.effect()`（`vendor/cordis/src/events.ts:318`），所以插件一卸载，它的监听器就自动从事件列表里消失。

:::warn
「卸载期拒绝注册」这条约束的代价是：有些清理逻辑天然会顺手再注册点东西（比如重新挂一个监听器）。这类代码在 Cordis 里必须写成两段——先在清理前把新注册准备好，卸载完成后再挂上去，不能写在 disposer 里面。踩到这条的报错信息很短，只有 `INACTIVE_EFFECT`，排查时得先想清楚「谁在清理过程中又动了运行时」。
:::

#### 启动失败要能整体回滚

插件的启动本身是一个 effect：`_runner.execute` 调用 `runtime.callback(ctx, config)`；类形态的插件先 `new`，再执行实例上的可选异步初始化钩子。

effect 的执行体抛错时，框架把执行期间已经收集到的清理**全部回滚**，再把原始错误抛给调用方。这一条是「插件加载失败不会留下半拉子状态」的全部依据——模型适配器注册了一半、工具表已经写了三条但服务没起来，这类状态不会残留。

异步清理还有一层细节：disposer 可以返回 Promise，而**多个调用方可以 join 同一次异步清理**（内层的 `effectInertia` 机制）。这条不是上游 Cordis 自带的，是这份 fork 自己打的补丁之一——它堵的是「A 和 B 同时卸载同一个插件，各自发起的清理互相把对方的收尾打断」这类竞态。

### 3.5 依赖就绪即激活：epoch 把顺序推导出来

「谁先谁后」不是写死的，而是算出来的。`fiber._refresh()`（`vendor/cordis/src/fiber.ts:639`）给每个 fiber 算一个 epoch：

```ts
_refresh() {
  let epoch = `${this._revision}`
  for (const name of Object.keys(this.inject)) {
    const impl = this._store[name]
    if (!impl) {
      epoch = INACTIVE
      break
    }
    epoch += ':' + impl.uid
  }
  this._setEpoch(epoch)
}
```

依赖的实现换了人，`impl.uid` 就变，epoch 随之变，`_setEpoch` 据此决定重载（`_reload()`）还是卸载（`_unload()`）：

```ts
private _setEpoch(epoch: string) {
  const oldEpoch = this._runner.epoch
  if (epoch === oldEpoch) return
  if (this._error) return
  this._runner.epoch = epoch
  if (this.inertia) return
  this._updateState(() => {
    if (epoch !== INACTIVE && oldEpoch === INACTIVE) {
      this.inertia = this._reload()
      return FiberState.LOADING
    } else {
      this.inertia = this._unload()
      return FiberState.UNLOADING
    }
  })
}
```

![epoch 把依赖顺序变成推导出来的](figs/dsh-cordis-epoch.svg)

三件事由此自动成立：**依赖没齐不启动**（缺实现时 epoch 是 INACTIVE，fiber 不进 ACTIVE）；**实现换了自动重载**（不用重启进程）；**启动失败整体回滚**（`_reload()` 抛错时记下 `_error`、epoch 打回 INACTIVE，随后的 `_updateState` 触发 `_unload()`，把这次启动期间收集到的 effect 逆序销毁）。

`_reload()` 里还有一层并发保护：它先记下旧 epoch，真正执行前再比一次——如果这期间 epoch 又变了（有人同时改了配置），这次装载就作废，不去覆盖新的目标：

```ts
const oldEpoch = this._runner.epoch
try {
  await Promise.resolve()
  if (this._runner.epoch === oldEpoch) {
    await this._execute(this._runner)
  }
} catch (reason) {
  this.ctx.logger.error(reason)
  if (this._runner.epoch === oldEpoch) {
    this._error = reason
    this._runner.epoch = INACTIVE
  }
}
```

注意 `catch` 里也带这个判断：**被取代的那次装载只做清理，不把自己的错误盖到新目标头上**。这个细节决定了并发改配置时错误信息是否可信。

配置本身在装载前先过一道校验：`resolveConfig()` 走 `internal/config` 瀑布，插件声明的 `Config` schema 在这里把关，不合 schema 的配置在插件启动之前就被拒掉。

#### fiber 的六个状态

fiber 的状态是一个六值枚举（`vendor/cordis/src/fiber.ts:177`）：PENDING、LOADING、ACTIVE、FAILED、DISPOSED、UNLOADING。

![fiber 的六个状态与三条主要路径](figs/dsh-cordis-lifecycle.svg)

**PENDING** 是声明了但依赖没齐的状态——它不会自己动，等 epoch 变成可用。**LOADING** 是一次装载进行中，**ACTIVE** 是生效且服务可查。**FAILED** 表示装载失败过，**只有 `update()` 能把它救回来**（`_setEpoch` 里那句 `if (this._error) return` 就是这个意思：失败过的 fiber 不会被自动重载掩盖）。**UNLOADING** 是在撤销中，**DISPOSED** 是资源已释放。

`_revision` 参与 epoch 字符串，意味着**配置一变，即使依赖没换，epoch 也会变**，插件随之重载——这正是配置热重载能够生效的底层机制。

卸载顺序也被写死了：一个 fiber 要等所有依赖它的 fiber 卸载完，才销毁自己的 effect。提供者活得比依赖者久，依赖者在 teardown 期间仍能读到服务。

:::note
epoch 这套机制有个容易被忽略的好处：**插件的加载顺序不再是一种约定，而是一种结果**。新增一个插件，只要它的 `inject` 声明得对，位置随便放；它自己会在依赖就绪时激活。反过来，声明漏了，插件会一直停在 INACTIVE 而不是半启动——错得早，错得明确。
:::

代价是这条链本身成了没人写的文档。插件树一深，「谁把谁拽起来的」就只能靠读代码回答——插件一多，这份推导出来的依赖图会变成新的维护负担。

### 3.6 事件有五种派发模式

Cordis 的事件有五种派发方式，而且**派发模式是事件对外契约的一部分**：`emit` 只通知不等待、`parallel` 并行等待、`serial` 按注册顺序串行、`bail` 遇到第一个返回值就停、`waterfall` 是环绕式中间件。

`dsh` 的事件用 TypeScript 声明合并来声明签名，例如工具的三个关口（`packages/core/tools/src/events.ts:8`）：

```ts
declare module '@deepseek-ai/cordis' {
  interface Events {
    'tools/pre-execute'(
      this: Scoped<ToolsService>,
      exec: ToolExecution,
      next: () => Promise<PreToolDecision>,
    ): Promise<PreToolDecision>
    'tools/execute'(
      this: Scoped<ToolsService>,
      exec: ToolDispatchExecution,
      next: () => Promise<ToolExecutionResult>,
    ): Promise<ToolExecutionResult>
  }
}
```

#### waterfall 是环绕式中间件

`waterfall` 的实现只有二十来行（`vendor/cordis/src/events.ts:299`），但语义全在里面：

```ts
waterfall(...args: any[]) {
  const [thisArg, hooks] = this._resolve('waterfall', args)
  const inner = args.pop()
  let index = 0
  const dispatch = () => {
    while (hooks[index]?.removed) index++
    const hook = hooks[index++]
    if (!hook) return inner()
    let called = false
    const next = () => {
      if (called) throw new Error('next() called multiple times')
      called = true
      return dispatch()
    }
    return Reflect.apply(hook.callback, thisArg, [...args, next])
  }
  return dispatch()
}
```

三件事同时成立：监听器**最外层先跑**；不调用 `next()` 就是**否决**，而且否决连内置行为一起否决（`inner()` 不会被调用）；`next()` 只能调一次，第二次直接抛错。

还有一个容易被忽略的细节：派发时会跳过已注销的监听器（`hooks[index]?.removed`）。插件在派发过程中卸载自己，事件链不会因此炸掉。

派发模式不只是实现细节，还是**可校验的契约**。事件的声明里用 `@mode` 标签写明模式（`packages/core/tools/src/events.ts:16` 的三处 `@mode waterfall`，另两处是 `@mode emit`），仓库里的生成脚本会把这些声明汇成目录，并比对声明与实际派发点。声明写 `waterfall`、实际用 `emit` 派发，这种错配能在构建期被抓住。

#### 五种模式怎么选

| 模式 | 什么时候用 | 典型例子 |
| --- | --- | --- |
| `emit` | 只是通知，结果无关 | 状态变化广播、`session/event` |
| `waterfall` | 需要包裹或否决，能改参数也能改结果 | 工具的 pre/execute/post 三关口 |
| `serial` | 必须按注册顺序逐个执行，且要等 | `agent/created` 这类生命周期事件 |
| `parallel` | 互不依赖，要同时拿到多份结果 | 多来源的配置汇总 |
| `bail` | 第一个给出答案的人说了算 | 能力路由、模型选型的裁决 |

选错模式不会报错，只会悄悄改变语义——所以模式要写进接口契约，而不是靠约定俗成。

### 3.7 作用域：注册向下继承，事件向上延伸

`dsh` 在 Cordis 之上加了一层作用域过滤，规则是两条方向相反的。

**注册视图向下继承**——子作用域看得见祖先那一层注册的服务与工具。**事件准入向上延伸**——祖先的监听器收得到后代作用域发出的事件，反过来不行。

实现集中在 `packages/core/scope/src/index.ts:170` 的 `scopeTarget()`：

```ts
const carrier = {
  [CordisContext.filter](ctx: Context): boolean {
    if (baseFilter !== undefined
      && !baseFilter.call(base, ctx)) return false
    const tag = scopeOf(ctx)
    if (tag === undefined) return true
    for (let cursor = key; cursor !== undefined;
      cursor = scopeParents.get(cursor)) {
      if (cursor === tag) return true
    }
    return false
  },
}
```

`ScopeKey` 是不透明对象，只做身份比较；`bindScopeParent()` 建父子链并带环检测。过滤器允许无标签监听器全局接收，允许标签等于自己或任一祖先的监听器接收——**祖先收得到后代的事件，后代收不到祖先的**。

作用域的创建也是一次插件挂载（`packages/core/scope/src/index.ts:137`）：

```ts
export function createScope(
  ctx: Context, key: ScopeKey, options?: CreateScopeOptions,
): Scope {
  if (options?.parent !== undefined) {
    bindScopeParent(key, options.parent)
  }
  const fiber = ctx.plugin(scope)
  const scoped: Context = fiber.ctx.extend({ [kScope]: key })
  return {
    ctx: scoped,
    rawDispose: fiber.dispose,
    dispose: () => (disposing ??= quiesceFiber(fiber)),
  }
}
```

关键在 `fiber.ctx.extend(...)` 这一步：**作用域上下文是某个 fiber 的子上下文**，所以「作用域销毁」=「那个 fiber 卸载」=「它通过这个作用域做过的注册全部撤销」。作用域不是一层过滤器，是一次真实的挂载。

这条规则解决了一个很实际的问题：一个全局装配的审计、计费或配额插件，能看到它下面组合出来的每一个 Agent 的每一次工具调用，而不用在每个 Agent 里手动挂一遍。

代价是层与层怎么合并有两条读法。`ScopedLayers`（`packages/core/scope/src/store.ts:159`）持有全局层加每作用域的覆盖层，`merge()` 按「全局 → 最远祖先 → 最近作用域」逐层叠加，最近作用域遮蔽同名项；而 `peek()` 刻意**不**看祖先链——代码注释写得很直白：调用方问的是「这个作用域自己贡献了什么」，不该顺手捡到祖先的（`packages/core/scope/src/store.ts:176`）。需要继承时用 `chainLayers()`，它按祖先到自身的顺序返回，让最近的作用域拥有最后一句话。

这两条规则叠在一起，构成一个可以拿来验收的模型：**同一件事，注册向下传播，事件向上传播**。某个 Agent 里新增的工具，祖先看得见；某个 Agent 里发生的工具调用，祖先收得到，但隔壁 Agent 收不到。


## 四、哪些地方故意不降级

这套内核里有好几处「拿不到就停住」的选择。它们不是保守，是**有具体故障要挡**——降级之后系统会给出一个看起来能用、其实语义已经变了的结果。

**依赖缺失是硬错误。** 读一个没声明也没人提供的能力，抛 `cannot get property "xxx" without inject`（`vendor/cordis/src/reflect.ts:158`），不是返回 `undefined`。

区别在调用方手里：返回 `undefined`，调用方多半会写 `ctx.foo?.bar()`，然后在别处炸掉；抛错则把「你少声明了依赖」摆到栈顶。

**「没就绪」与「不存在」不合并。** 这两件事如果都表达成 `undefined`，调用方就没法区分「再等等就好」和「根本没这个能力」。所以内核只给前者一个明确的等待入口，而且等待语义挂在服务自己身上（`await ctx.get('loader')?.await()`，`packages/boot/app-boot/src/index.ts:1387`）——因为「就绪」的定义每个服务都不同，内核不知道，只能让服务自己说。

**配置不合 schema 就在启动前被拒**（`vendor/cordis/src/registry.ts:103`），而不是启动后崩在一个无关的位置。

**隔离域里没有实现就直接抛错**（`vendor/cordis/src/context.ts:126`），**不回落父域**。回落是很危险的默认：它会让「以为用了 A 的域」悄悄拿到 B 的实现，而且直到某个字段的值不对才被发现。

**瀑布否决到底。** 监听器不调 `next()`，内置行为也不执行——而不是「内置的先做，监听器再补一层」。后者会让「我拦截一下」变成「我改一下」，而这两件事在权限与计费这类场景里完全不同。

**卸载期再注册被拒。** fiber 已经 inactive 之后再注册，抛 `INACTIVE_EFFECT`，不留残留。

**失败的插件不自愈。** 一次装载失败后改配置，插件仍停在 FAILED，直到显式 update。它不会「下次读的时候顺便好了」——因为失败的原因可能还在。

## 五、代价：这套内核的账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 依赖顺序靠推导 | 插件加载顺序反直觉，改一个牵动一片 | 插件数超过一屏 |
| 没有特权内核 | 出错时不知道该改哪个包 | 第一次线上排障 |
| 三套查找规则并存 | 读得到但不是你要的值 | 同时用隔离域与作用域时 |
| 热路径多一层间接 | 属性读与事件派发都慢一截 | 树深且调用频繁 |
| fork 内核进仓库 | 上游修复要自己同步，补丁自负 | 每次上游发版 |

**热路径上多了一层间接**这一条最容易被忽略：属性读要穿代理、事件派发要穿 fiber 链与作用域链、服务查找要穿隔离域表。这几层在配置期和启动期几乎不计成本，但它们出现在模型每一步、每个工具调用的路径上。性能敏感的代码要么接受这层开销，要么把结果缓存下来——`dsh` 自己对模型历史就是这么做的：推导出来后逐条冻结（那是源码手记第 04 篇的内容）。

## 六、怎么验证：内核的这些性质

内核的每条性质都该有一条能注入的故障，否则它只是一句设计主张。

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 依赖没齐不激活 | 让某个 `inject` 的服务不提供 | fiber 停在 INACTIVE，不进入 ACTIVE |
| 启动失败能整体回滚 | 让插件初始化钩子抛错 | 已注册的服务与监听器全部撤销 |
| disposer 逆序执行 | 让两个 effect 各记一条销毁日志 | 销毁顺序与注册顺序相反 |
| 卸载期拒绝注册 | 在 disposer 里再注册一次 | 抛 `INACTIVE_EFFECT`，不留残留 |
| waterfall 否决到底 | 让监听器不调 `next()` | 内置行为也不执行，事件返回监听器的值 |
| 作用域方向正确 | 在子作用域里发一个事件 | 祖先监听器收到，同级与后代收不到 |
| 隔离域互不可见 | 在另一个隔离域里注册同名服务 | 两侧各自独立，读到的是自己域里的实现 |
| 配置校验拦得住 | 给一个插件写不合 schema 的配置 | 插件启动前就被拒，错误指向那一行配置 |
| 失败过的插件不自愈 | 让一次装载失败后改配置 | 仍停在 FAILED，直到显式 update |

验证顺序也有讲究：先在**单插件**层面验机制（逆序、否决、拒绝注册），再在**多插件**层面验推导（依赖没齐、换实现触发重载）。前者失败是实现 bug，后者失败往往是插件树配错了——这两类问题的排查路径完全不同，混在一起查会浪费时间。

## 七、还能接什么

内核本身只有九个文件，但留了几个明确的扩展点。

**换一种插件形态。** 三种形态只影响「谁来做初始化」，不影响插件能注册什么。

**声明你要改哪一段执行。** `intercept` 字段让「我打算在哪些事件里插一脚」变成可声明的事实，而不是靠读代码猜。

**让同一个能力有多个互不可见的实现。** `isolate()` 给某个服务名造一个域；同一个 `label` 传给两次 `isolate()` 会把两个域接在一起。配置行里那个 `isolate: { planMode: true }` 走的正是这条路径。

**自己打内核的补丁。** `vendor/cordis` 是整份 fork 进仓库的，不是 npm 依赖。这让上游 PR 可以提前合入、自有改动也能直接落进同一份源码，代价是同步与补丁都归自己——见第五章那笔账。

## 自检清单

- [ ] 你的插件注册是不是都挂了 disposer？没挂的话，插件卸载后会留下什么？
- [ ] 插件启动失败时，已经注册出去的服务、监听器会被撤销吗？还是会留半拉子状态？
- [ ] 两个 effect 有先后依赖时，撤销顺序对吗？反过来会出什么问题？
- [ ] 有没有插件在清理过程中又注册了新东西？
- [ ] 服务的实现换了以后，依赖它的插件会自动重载，还是必须重启进程？
- [ ] 你依赖的服务缺了，是启动期就报错，还是运行期拿到 undefined？
- [ ] 你的「扩展点」是真的能整体替换，还是换一种场景就得多写一份实现？
- [ ] 同一个能力名在多个隔离域里各有一份实现时，调用方分得清自己在哪个域吗？
- [ ] 事件的派发模式（通知 / 环绕 / 串行 / 短路）是写进接口契约的，还是靠默契？
- [ ] 插件树超过二十个插件时，你能说清谁依赖谁吗？

## 小结

Cordis 这 2929 行做的就三件事：把服务查找变成沿依赖链的推导，把注册变成可回滚的效果，把事件变成五种有明确语义的派发模式。上下文代理、服务三角色、epoch 推导、作用域方向，都是这三件事的展开。

它最值得学的地方是**把「顺序」从代码里拿出来**：不写启动顺序，只写依赖声明，顺序由 uid 拼出的 epoch 推导；不写清理逻辑，只写注册，清理由 disposer 逆序完成。它最贵的地方也在这儿——推导出来的东西没人写文档，所以插件一多，读代码就成了唯一的排障手段。

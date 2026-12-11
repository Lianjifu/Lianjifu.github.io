---
title: 装载器：产物怎么被收养
desc: DeepSeek Harness 源码手记第 22 篇：Typert 装载器怎么增量发现插件、怎么逐字段校验生成产物、为什么「没导出」与「导出了但坏了」必须用两种方式失败，以及那个永不过期的缓存。
date: 2026-12-31
section: 源码手记
slug: typert-loader
---

> 上一篇讲注册表怎么保管生成物。这一篇讲**这些生成物是怎么被找到的**。
>
> 装载器在 `packages/typert/loader/`，一个源文件，五百零七行。它做的事听起来简单：扫一遍挂载的包，谁导出了 `./typert` 就把谁注册进注册表。
>
> 但这五百行里藏着这一辑最锋利的几个判断：**什么时候该静默，什么时候必须响亮；一个产物坏在哪儿算谁的错；以及为什么有一个缓存永远不过期。**

## 一、这一层难在哪

先说清问题。

生成产物是**静态文件**——编译进包里的 `.js` 与 `.d.ts`。运行时没有编译器，也没有 TypeScript。所以「这个包有没有类型契约」这件事，只能从包自己身上找。

找到之后还有一关：产物是**机器生成的**，生成器可能改版、可能出 bug、可能与运行时版本不匹配。一个坏的产物如果照旧注册进去，症状会出现在很远的地方——网关派发时才发现 schema 不对，或者更糟：派发成功，校验静默放过。

所以这一层的任务可以写成一句话：**在把生成物交给注册表之前，先确定它是不是一个可信的产物；而「不可信」有几种不同的形态，每种应该用不同的方式失败。**

最关键的一点在于「失败方式」的选择：

![静默与响亮：两种失败](figs/dsh-typert-loader-failure-modes.svg)

工作区里绝大多数包跟类型系统无关。**「这个包没有 `./typert` 导出」是常态，不是故障。** 如果把它当成故障，整个工作区都起不来。

反过来，「声明了你有这个导出，但产物坏了」是异常。**声明了就有责任**，必须响亮。

这两种混起来处理，两个方向都错：

- 一律跳过 → 产物问题永远发现不了，等到某次调用参数没被校验才发现
- 一律失败 → 整个工作区起不来，因为有几个包碰巧没导出

## 二、三类参与者

装载器要处理三种来源，它们对待方式不同。

| 来源 | 是什么 | 找不到时 |
| --- | --- | --- |
| Loader entry | 配置树里的一行插件配置 | 静默跳过 |
| `config.packages` | 显式声明的包 | 响亮失败 |
| 已注册的贡献 | 手动 `ctx.typert.register()` | 不经过 loader |

第三种是留给人用的口子。模块文档写得很清楚：

> Manual `ctx.typert.register()` remains available for contributions that do not use a `./typert` artifact (hand-written wire schemas, tests, non-loader compositions).

**不是所有贡献都来自构建产物。** 手写的 wire schema、测试里的临时组合、非 loader 组合——这些直接调注册表就行。

### 2.1 插件的身份从哪来

loader 订阅 Cordis 的 `internal/plugin` 事件，从中取 fiber 的 entry 名：

```ts
// packages/typert/loader/src/index.ts:476
ctx.on('internal/plugin', (fiber) => {
  const entryName = fiber.entry?.options.name
  if (entryName === undefined) return
```

**没有 entry 的 fiber 被直接丢掉。** 那说明它是个子插件或者手动挂载的——不是配置树里的一行，不该被扫。

包名就是 entry 名。这条约定让「配置里写的名字」与「npm 包名」是同一个字符串，loader 不需要额外映射。

### 2.2 锚点是配置树，不是这个包

解析包路径需要 `require.resolve`。用哪个 `require`？

```ts
// packages/typert/loader/src/index.ts:338
const baseUrl = ctx.baseUrl
const require = createRequire(baseUrl)
```

**用的是配置树的 baseUrl，不是这个包自己的 URL。** 源码注释解释了原因：

> The config tree's baseUrl (the cordis.yml directory, whose package declares every composed plugin as a dependency). This package's own URL would miss sibling packages under pnpm's isolated node_modules.

在 pnpm 的隔离 `node_modules` 下，一个包的 URL 只能看到它自己声明的依赖。配置树的包声明了**所有**被组合的插件，所以只有从它出发才能找到全部。

`ctx.baseUrl` 缺失时直接抛错：

```ts
// packages/typert/loader/src/index.ts:335
throw new Error('typert-loader: ctx.baseUrl is unset — the loader needs the config-tree anchor to resolve plugin packages')
```

**这是硬失败，不是降级。** 没有锚点就意味着一个包都解析不出来，如果这时候静默跳过，结果是「什么都没注册」——一个安静的空注册表。

## 三、主机制之一：增量扫描

### 3.1 脏标记 + 微任务

loader 不是定时轮询，而是**事件驱动 + 微任务合并**：

```ts
// packages/typert/loader/src/index.ts:479
dirty.add(entryName)
if (flushQueued) return
flushQueued = true
queueMicrotask(() => {
  flushQueued = false
  if (!active) return
  for (const task of flush((err) => { ctx.logger.error(err) })) void task
})
```

![增量扫描：脏标记与微任务合并](figs/dsh-typert-loader-scan.svg)

流程是三步：

1. `internal/plugin` 事件来了，把 entry 名加进 `dirty` 集合
2. 如果已经排了一个微任务，就直接返回（**合并**）
3. 微任务里 flush，把每个脏名字与活的 loader entry 对账

**用微任务而不是同步处理**，是因为一次配置变更可能连带挂载多个插件，每个都要触发一次 `internal/plugin`。同步处理会重复对账同一个状态；微任务把它们合并成一次。

`dirty` 是 `Set`，所以重复的名字自动去重。

### 3.2 激活阶段复用同一条路径

```ts
// packages/typert/loader/src/index.ts:492
for (const packageName of configured) dirty.add(packageName)
for (const entry of ctx.loader.entries()) dirty.add(entry.options.name)
const failures: Error[] = []
await Promise.all(flush((err) => { failures.push(err) }))
```

**初始扫描就是增量路径在当前 entry 集合上跑一遍。** 没有「首次全量」与「后续增量」两套代码——只有一套。

源码注释说明了为什么这样安全：

> Subscribe before seeding so an entry arriving mid-activation lands in the same dirty set (Set idempotence makes the overlap harmless).

**订阅在填充之前。** 激活过程中新到的 entry 会落进同一个脏集合，而 Set 的幂等性让重叠无害。

### 3.3 对账时重新确认活性

`processOne` 在真正注册之前会再问一次「这个 entry 还在吗」：

```ts
// packages/typert/loader/src/index.ts:433
const processOne = (entryName: string): Promise<void> | undefined => {
  if (!qualifies(entryName)) {
    const dispose = registered.get(entryName)
    if (dispose !== undefined) {
      registered.delete(entryName)
      return dispose()
    }
    return undefined
  }
```

`qualifies` 查的是活的 loader entry 列表（`packages/typert/loader/src/index.ts:424`）。

**这一段处理的是「entry 已经卸载了，但它的名字还在脏集合里」的情况**——比如导入还在飞的时候 entry 就被卸载了。这时候要把之前注册的贡献撤销掉。

而导入完成之后还有一次活性检查：

```ts
// packages/typert/loader/src/index.ts:447
const task = loadManifest(artifact.packageName, artifact.path).then((manifest) => {
  // The entry may have unmounted (or already re-registered) while the import was in flight.
  if (!active || !qualifies(entryName) || registered.has(entryName)) return
  registered.set(entryName, ctx.typert.register(manifest))
})
```

**导入是异步的，而卸载可能发生在导入期间。** 三重检查：`active`（这个 loader 插件还活着吗）、`qualifies`（那个 entry 还在吗）、`registered.has`（它是不是已经注册过了）。

任何一条不满足，就**悄悄丢弃这次导入结果**。

这个「悄悄」是对的：entry 已经卸载了，没人需要它的产物。丢掉它不是故障。

### 3.4 一个微妙的点：pending 与 registered 分开

```ts
// packages/typert/loader/src/index.ts:445
if (registered.has(entryName) || pending.has(entryName)) return undefined
```

**两个 map 都要查。** `registered` 是已完成的注册，`pending` 是导入还在飞的。

只查 `registered` 会导致同一个包被并发导入两次——两次 import 同一个模块，虽然 Node 会缓存模块，但两次 `register()` 会触发注册表的重复检查，第二个抛错。

### 3.5 两臂 settle

```ts
// packages/typert/loader/src/index.ts:452
const settle = (): void => { pending.delete(entryName) }
void task.then(settle, settle)
```

**成功和失败都要清 pending。** 源码注释说明了为什么不用 `.finally()`：

> Two-armed settle: a bare .finally() would mint a second, unhandled rejection.

`.finally()` 会返回一个新 promise。如果只 `void task.finally(...)`，而 `task` 本身拒绝了，那个新 promise 也会拒绝——**没有人接住它**，就成了一个 unhandled rejection。而 `task` 本身有别的处理器接住了，所以它不会报错。

`then(settle, settle)` 用同一个函数当两个 handler，返回的 promise 不会拒绝。

这是个小陷阱，但它在生产代码里出现过很多次。

## 四、主机制之二：产物的逐字段校验

### 4.1 校验发生在模块边界

`validateTypertManifest(pkgName, exported)`（`packages/typert/loader/src/index.ts:90`）是**模块与文件之间的那道边界**。源码注释说得很准：

> This is the module/file boundary: the manifest crosses from a build artifact into the typed registry.

它在一个动态 import 之后立刻执行：

```ts
// packages/typert/loader/src/index.ts:412
loading = import(pathToFileURL(path).href).then(
  (mod: Record<string, unknown>) => validateTypertManifest(pkgName, mod.TYPERT),
```

![产物从磁盘到注册表的边界](figs/dsh-typert-loader-manifest.svg)

**校验在注册之前。** 注册表会再校验一遍自己关心的部分（重复键之类），但产物自身的形状是这里的事。

### 4.2 第一条：产物必须归它自己的包

```ts
// packages/typert/loader/src/index.ts:95
if (manifest.package !== pkgName) {
  throw new Error(
    `typert-loader: ${pkgName} TYPERT manifest names package ${JSON.stringify(manifest.package)} — the manifest must be owned by the package that exports it`,
  )
}
```

**产物里声明的包名必须等于导出它的那个包。**

这条挡住的是一类很难查的故障：一个包 A 复制了 B 的生成产物（或者打包时产物被错误地打包进了 A）。运行时注册的是「A 贡献了 B 的契约」，而 B 自己也在注册——于是同一个 endpoint 出现两次，第二次被注册表的重复检查拒掉。

错误信息直接点名「产物必须归导出它的包所有」，算是把这类故障的诊断做在了入口。

### 4.3 第二条：face 必须是 host

```ts
// packages/typert/loader/src/index.ts:100
if (manifest.face !== 'host') {
  throw new Error(`typert-loader: ${pkgName} exports "${TYPERT_HOST_EXPORT}" but TYPERT.face is not "host"`)
}
```

loader 只认 host face。Client face 的产物走的是另一条路（`./client/typert`），由 Client 自己装。

### 4.4 第三条：每个 schema 必须有工厂

```ts
// packages/typert/loader/src/index.ts:111
requireString(pkgName, schema, 'name', 'schema')
if (typeof schema.create !== 'function') {
  throw new Error(`typert-loader: ${pkgName} TYPERT schema "${schema.name as string}" has no create() factory`)
}
```

`create` 是个函数——这正是第 21 篇讲的惰性物化。**产物里放的是工厂，不是 schema 实例。** 因为 schema 实例属于某个进程 realm，跨包共享实例会有 realm 问题。

### 4.5 第四条：调用描述符的十五道检查

`requireInvocation`（`packages/typert/loader/src/index.ts:203`）是校验里最长的部分。逐条看：

**基本字段**：`id`、`service`、`namespace`、`method` 四个必填字符串（`packages/typert/loader/src/index.ts:205`）。

**mode 只能是 stream**：

```ts
// packages/typert/loader/src/index.ts:211
if (invocation.mode !== undefined && invocation.mode !== 'stream') {
  throw new Error(`typert-loader: ${pkgName} invocation "${id}" mode must be "stream" when present`)
}
```

**一元调用不写 mode，流式写 `'stream'`**。这条把「生成器写了 `mode: 'unary'`」这种错误挡在门外——协议层那边 `mode?: 'stream'` 的类型是可选的，缺省即一元。

**接收者只有两种**：

```ts
// packages/typert/loader/src/index.ts:214
if (receiver.kind === 'context') {
  ...
} else if (receiver.kind !== 'direct') {
  throw new Error(`typert-loader: ${pkgName} invocation "${id}" receiver kind must be "direct" or "context"`)
}
```

**wire 字段不能重复**：

```ts
// packages/typert/loader/src/index.ts:230
if (wires.has(wire)) {
  throw new Error(`typert-loader: ${pkgName} invocation "${id}" repeats wire field "${wire}"`)
}
```

这条是**必须的**：wire 字段是请求里 `args` 对象的键，重复就意味着两个参数抢同一个键，而 wire 上根本没有第二个值可区分它们。

**参数来源只能是 json 或 lookup**：

```ts
// packages/typert/loader/src/index.ts:234
if (parameter.source === 'lookup') {
  lookupCount += 1
  requireString(pkgName, parameter, 'lookup', `invocation "${id}" lookup parameter`)
} else if (parameter.source === 'json') {
  if (parameter.lookup !== undefined) {
    throw new Error(`typert-loader: ${pkgName} invocation "${id}" JSON parameter declares a lookup`)
  }
} else {
  throw new Error(`typert-loader: ${pkgName} invocation "${id}" parameter source must be "json" or "lookup"`)
}
```

**`source: 'json'` 的参数不能同时声明 lookup。** 这两类是互斥的：要么这个值原样过 wire，要么它是个身份需要解析。

**所有 codec 必须是 strict**：

```ts
// packages/typert/loader/src/index.ts:310
function requireStrictCodec(pkgName: string, value: unknown, subject: string): void {
  const codec = requireObject(pkgName, value, subject)
  if (codec.mode !== 'strict') {
    throw new Error(`typert-loader: ${pkgName} ${subject} must use a strict codec`)
  }
```

**这是整份校验里最重要的一条。** 第 19 篇讲过：生成器只产 strict codec，`src-json` 是运行时兜底路径的产物。

而这条校验让**兜底路径无法伪装成生成物混进来**。一个 `src-json` 的产物进不了类型化注册表——因为它没有结构保证。

**取消参数只能叫 signal**：

```ts
// packages/typert/loader/src/index.ts:250
if (cancellation.parameter !== 'signal') {
```

**scope 必须选中唯一的 lookup 参数**：

```ts
// packages/typert/loader/src/index.ts:262
const parameter = parameters.get(scope.wire as string)
if (lookupCount !== 1 || parameter?.source !== 'lookup' || parameter.lookup !== scope.context) {
  throw new Error(
    `typert-loader: ${pkgName} invocation "${id}" scope wire "${scope.wire as string}" must select its only lookup parameter`,
  )
}
```

三重条件：整个调用**有且只有一个** lookup 参数、那个参数的 wire 名就是 scope 指向的那个、那个参数的 lookup key 就是 scope 声明的 context。

**这条校验挡住的是一类极难查的歧义**：scope 说「用这个 Context 的身份替换掉那个 lookup 参数」，但有两个 lookup 参数时，「那个」指谁？

### 4.6 不触发 getter 的检查方式

有一个细节值得单独说。校验 JSON Schema 投影时，代码不用普通的属性访问：

```ts
// packages/typert/loader/src/index.ts:299
const fields = Object.getOwnPropertyDescriptors(value)
for (const key of ['description', 'jsonSchemaError']) {
  const field: unknown = fields[key]?.value
  if (field !== undefined && typeof field !== 'string') {
    throw new Error(`typert-loader: ${pkgName} ${subject}.${key} must be a string`)
  }
}
```

**用 `Object.getOwnPropertyDescriptors` 而不是 `value.description`。**

原因是产物里的 `jsonSchema` 是个**惰性 getter**——第一次访问会触发投影计算，可能是失败、可能很慢、可能有副作用。源码注释说：

> Inspect supplied data without invoking the factory's cached projection getters.

`getOwnPropertyDescriptors` 返回的描述符里，`value` 字段只在这是**数据属性**时才有值；如果是 getter，`value` 是 `undefined`，`get` 才是那个函数。所以这段代码自然地跳过了 getter。

**校验器绝不触发被校验对象的惰性逻辑。** 这既避免了在校验阶段跑投影，也避免了校验本身改变产物状态。

## 五、边界与例外：五种失败

### 5.1 静默跳过

从 Loader entry 发现、且包没有 `./typert` 导出：

```ts
// packages/typert/loader/src/index.ts:403
const resolved = rel === undefined ? null : { packageName: manifestName, path: join(dirname(pkgPath), rel) }
artifactPath.set(pkgName, resolved)
return resolved
```

`resolveArtifact` 返回 `null`，`processOne` 直接返回（`packages/typert/loader/src/index.ts:444`）。

**没有日志，没有警告。** 因为工作区里绝大多数包都这样。

### 5.2 显式包解析不到

```ts
// packages/typert/loader/src/index.ts:368
throw new Error(
  `typert-loader: configured package "${pkgName}" cannot be resolved from the config tree — add it to the composition package dependencies or remove it from packages`,
)
```

**你在 `packages` 里点名的包，必须能从配置树解析。** 错误信息给了两条出路：加进组合包的依赖，或者从 `packages` 里删掉。

同样的错误在两条路径上都有——specifier 形状不对（子路径形式）走 `packages/typert/loader/src/index.ts:368`，`require.resolve` 抛错走 `packages/typert/loader/src/index.ts:386`。

### 5.3 显式包没有导出

```ts
// packages/typert/loader/src/index.ts:400
if (rel === undefined && configured.has(pkgName)) {
  throw new Error(`typert-loader: configured package "${pkgName}" does not export "${TYPERT_HOST_EXPORT}"`)
}
```

**同一个包里 `rel === undefined` 有两种处理**：从 entry 发现的 → 静默；`config.packages` 里点名的 → 抛错。

差异就在 `configured.has(pkgName)` 这一个条件上。

### 5.4 导入失败

```ts
// packages/typert/loader/src/index.ts:414
throw new Error(
  `typert-loader: ${pkgName} exports "${TYPERT_HOST_EXPORT}" but importing ${path} failed: ${String(cause)}`,
)
```

**产物文件存在但 import 失败**——语法错误、依赖缺失、顶层抛错——都走这里。错误信息里带了路径。

### 5.5 激活期聚合，稳态期记录

激活期的失败会聚合成一个 `AggregateError`：

```ts
// packages/typert/loader/src/index.ts:497
throw new AggregateError(
  failures,
  `typert-loader: ${String(failures.length)} typert contributor(s) failed to register:\n${failures.map(e => `  - ${e.message}`).join('\n')}`,
)
```

**一个坏包不拖垮其他包**——`flush` 逐个处理，一个抛错不影响其余：

```ts
// packages/typert/loader/src/index.ts:465
// Steady state: one broken package must not poison the others; the
// activation pass aggregates these into a loud throw instead.
```

而稳态下（插件运行期间新挂载了一个坏包），失败只记日志：

```ts
// packages/typert/loader/src/index.ts:485
for (const task of flush((err) => { ctx.logger.error(err) })) void task
```

**聚合与记录的区别在于「这个失败会不会被看见」。** 激活期的失败会让整个 loader fiber 变成 FAILED，启动流程会报出来。稳态期的失败只是一条 error 日志。

:::key
「一个坏包要不要拖垮整个工作区」这个问题，答案不是统一的是或否，而是**看它发生在什么时候**。

激活期的失败是**启动失败**——工作区还没跑起来，一个坏包意味着这次启动不完整，应该让它响。

稳态期的失败是**运行期失败**——工作区已经在跑了，一个后来挂载的坏包不该让正在服务的部分全部倒下。
:::

## 六、与上游其它部分的关系

### 6.1 与注册表的关系

loader 只调两个注册表接口：`ctx.typert.register(manifest)` 与订阅。**它不直接碰注册表的内部结构。**

### 6.2 与生成器的关系

loader 消费生成器的产物形状（`TypertContribution`），但**不重新生成任何东西**。它连产物长什么样都不假设——只按 manifest 的字段逐个检查。

### 6.3 与 Cordis loader 的关系

`inject = ['typert', 'loader']`（`packages/typert/loader/src/index.ts:45`）。loader 需要这两个服务。

它还声明了 `import type {} from '@deepseek-ai/cordis-plugin-loader'`——只是为了让 `ctx.loader` 的类型可用。

### 6.4 与 boot 的关系

`import type {} from '@deepseek-ai/dsh-app-boot'`。loader 用的 `ctx.baseUrl` 是 boot 提供的配置树锚点。

## 七、与前二十一篇的接口

这一篇是第三辑的第三篇，正好落在前两篇中间：

- 第 20 篇定义词汇
- 第 21 篇保管词汇的实例
- **这一篇负责把词汇从磁盘搬进注册表**
- 第 23 篇讲这些词汇怎么在一次真实调用里被用起来

第 21 篇留的那个问题——「注册表里的东西怎么被用起来」——这一篇答了一半：它讲的是怎么**进来**。另一半留给网关。

第 19 篇提过「产物怎么进到运行时」这四步，这一篇把那四步的前两步展开了：**发现**（增量扫描）与**校验**（逐字段）。第三步注册是第 21 篇的内容，第四步服务的可用性属于网关那篇。

## 八、扩展面：这套装载能接什么

### 8.1 显式声明嵌套的插件

`packages` 配置项（`packages/typert/loader/src/index.ts:48`）的用途很具体：

> Explicit `packages` cover plugins nested behind another Loader entry, whose Cordis fibers carry no resolvable package specifier.

有些插件被嵌套在另一个 Loader 配置项下面，**它的 fiber 上没有可解析的包说明符**——增量扫描扫不到它。

这时候在 `packages` 里点名：

```yaml
- name: '@deepseek-ai/dsh-typert-loader'
  packages:
    - '@deepseek-ai/some-nested-plugin'
```

点名的包**必须**解析得到且导出 `./typert`，否则响亮失败。

### 8.2 手写贡献绕过 loader

不产出 `./typert` 产物的东西，直接调 `ctx.typert.register()`。测试、非 loader 组合、手写 schema 走这条路。

### 8.3 扩展 manifest 的检查项

`validateTypertManifest` 是一串 `requireX` 函数的组合。加一种新的产物字段，就加一个 `requireX` 调用。

**但要注意这条扩展的方向性**：检查只会变严，不会变松。加一条检查可能让已有的产物失效。

### 8.4 这套装载的适用边界

**它是 Node-only 的。** 浏览器里没有 `node:fs` 与 `node:module`，也没有 `require.resolve`。

而且它**只处理 host face**。Client face 的产物由 Client 侧的注册表自己装。

## 九、这套设计的账单

| 机制 | 代价 | 什么时候开始咬人 |
| --- | --- | --- |
| 静默跳过没导出的包 | 产物问题可能被一起吞掉 | 生成器没被正确调用，产物压根没生成 |
| 显式包响亮失败 | 配置写错就起不来 | `packages` 里写了一个已经被移走的包 |
| 逐字段校验 | 生成器一改，产物形状一变就得同步改 | 生成器升级、产物格式演进 |
| 只接受 strict codec | 兜底路径进不了类型化注册表 | 想手写一个宽松的贡献 |
| 微任务合并 | 挂载后有一小段延迟才注册 | 挂载完立刻调用那个方法 |
| 缓存永不过期 | 加了新导出要重启才生效 | 开发时新加了 `./typert` 导出 |
| 每个包一次 import | 产物里的顶层副作用只跑一次 | 指望 import 每次都重跑 |
| 导入期间卸载 → 静默丢弃 | 产物被加载了但没用上 | 挂载后立刻卸载 |

有三笔账特别值得说。

**第一笔：缓存永不过期。**

```ts
// packages/typert/loader/src/index.ts:346
// Artifact paths by package name. Negative verdicts (unresolvable specifier —
// unconfigured loader builtins and subpath rows — or no typert export) are
// cached as null and never expire: plugin-set changes take effect on restart.
```

![两个永不过期的缓存](figs/dsh-typert-loader-cache.svg)

**两个缓存都不会失效**：`artifactPath` 缓存包名到产物路径的映射（包括「这个包没有产物」这个否定结论），`manifests` 缓存包名到已导入 manifest 的 promise。

后果是：**运行期给一个包加上 `./typert` 导出，这个进程里它不会被认出来。** 必须重启。

这个代价在上游的文档里也承认了。

那为什么不做失效？因为 loader **不知道**产物什么时候会变——它没有文件监听，也没有构建系统的钩子。要做失效，就得引入一套「产物变更」的通知机制，那比「重启」重得多。

**第二笔：静默跳过会吞掉「产物压根没生成」。**

「这个包没有 `./typert` 导出」有两种可能：

1. 这个包本来就不参与类型系统（正常）
2. 这个包**应该**有，但生成器没跑，或者跑失败了（异常）

loader 分不出来。**它按「不参与」处理。**

所以如果某个包的 `@Remote` 方法在网关那边找不到描述符，根因很可能在生成期而不是装载期——而装载期这边一片安静。

**第三笔：产物被 import 了但没用上。**

而此时产物已经被 `import()` 执行过了——**它的顶层代码跑过了**，只是注册那一步没发生。

如果产物有顶层副作用（比如注册全局的东西），那个副作用已经发生了。丢弃的只是「注册进注册表」这一步。

## 十、运行期怎么验证

### 10.1 验证「静默与响亮」

两组的对照实验：

```ts
// A：从 Loader entry 发现、没导出 ./typert 的包
// 期望：没有日志，注册表里没有它的东西

// B：在 config.packages 里点名一个没导出 ./typert 的包
// 期望：抛 "does not export \"./typert\""
```

### 10.2 验证「产物必须归自己所有」

手工造一个产物，把 `TYPERT.package` 改成别的包名，然后放进一个包的 `./typert` 导出里。

校验失败，消息是 `the manifest must be owned by the package that exports it`。

### 10.3 验证「strict codec 是硬要求」

造一个 `mode: 'src-json'` 的 codec 当参数 codec。

校验失败，消息是 `must use a strict codec`。**不是**「这个 codec 有点问题」，而是不接受非 strict。

### 10.4 验证「scope 只能选中唯一的 lookup 参数」

造一个有两个 lookup 参数的调用，再挂一个 scope。

校验失败，消息是 `must select its only lookup parameter`。

### 10.5 验证「校验不触发 getter」

在产物里放一个会打日志的 `jsonSchema` getter，然后走一遍校验。

期望现象：**日志里没有那个 getter 的输出。** 校验通过，且 getter 没被调用。

### 10.6 验证「缓存不过期」

运行期给一个已挂载的包加上 `./typert` 导出（或让它的导出从无变成有），然后再触发一次对账。

期望现象：**仍然不被认出来。** 要重启进程才生效。

### 10.7 验证「激活期聚合，稳态期记录」

启动时让一个包产物坏掉——期望整个启动失败，错误是 `AggregateError`，消息里列出每个失败。

然后在运行期挂载一个坏包——期望**启动不受影响**，日志里一条 error。

### 10.8 验证「导入期间卸载会静默丢弃」

挂载一个包，在它的产物 import 还没完成时立刻卸载。

期望现象：**不抛错，不注册。** 而产物模块的顶层代码已经执行过了。

## 自检清单

- [ ] 你的产物装载器，区分「没有这个能力」与「有这个能力但坏了」吗？
- [ ] 静默跳过有没有可能把「产物压根没生成」一起吞掉？
- [ ] 失败发生在启动期还是运行期，两者的处理一致吗？
- [ ] 校验有没有可能触发被校验对象的惰性逻辑？
- [ ] 产物里声明的归属名，和导出它的包对得上吗？
- [ ] 类型契约的强度是硬要求，还是可以配成宽松的？
- [ ] 一个调用里有两个同类参数时，路由规则会不会有歧义？
- [ ] 你的缓存会失效吗？失效的判据是什么——还是干脆靠重启？
- [ ] 异步导入期间发生卸载，结果会被丢弃吗？丢弃前有没有副作用已经发生？
- [ ] 你的注册是原子的吗——坏的那一个会不会拖垮旁边好的？

## 小结

这一层做的就两件事：**在生成物与运行时之间划一道模块边界**，以及**按来源区分失败的严重程度**。

最值得学的地方是**「静默与响亮」的判据是来源，不是性质**。同一个包里没有 `./typert` 导出，从 Loader entry 发现就静默跳过，从 `config.packages` 点名就响亮失败——**代码里只差一个 `configured.has(pkgName)` 判断**，但它承载的是「谁对这个包负责」这个语义。点名的意思是「我保证它有」，那它没有就是违约；没点名的意思是「顺手看看」，那它没有是常态。

另一个值得学的是**「激活期聚合，稳态期记录」这条时间维度的判据**。同一个坏包，在启动时会让整个 loader fiber 失败，在运行期只记一条日志。理由不是两种失败不同，而是**两种时刻的期望不同**——启动时工作区还不完整，坏包意味着这次启动有缺口；运行时工作区已经在服务，一个后来挂载的坏包不该让在服务的部分倒下。

最贵的地方在**那个永不过期的缓存**，以及**静默跳过会连带吞掉「产物压根没生成」**。前者让开发时新加一个导出必须重启才生效；后者让生成期的失败在装载期完全无声——症状要到网关派发时，或者更晚，要到某次调用参数没被校验时，才第一次露出来，而那时没有人会想到去查构建期。

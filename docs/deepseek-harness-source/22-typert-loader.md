---
title: 装载器：产物怎么被收养
desc: DeepSeek Harness 源码手记第 22 篇：Typert 装载器怎么增量发现插件、怎么逐字段校验生成产物、为什么「没导出」与「导出了但坏了」必须用两种方式失败，以及那个永不过期的缓存。
date: 2026-12-31
section: 源码手记
slug: typert-loader
---

生成产物是编译进包里的静态文件：`lib/typert.host.js` 与它的 `.d.ts`。运行时既没有编译器也没有 TypeScript，所以「这个包有没有类型契约」只能从包自己身上找。找到之后还有一关：产物是机器生成的，生成器可能改版、可能出 bug、可能与运行时版本不匹配。一个坏产物如果照旧注册进去，症状会出现在很远的地方——网关派发时才发现 schema 不对，或者更糟：派发成功，校验静默放过。

`packages/typert/loader/src/index.ts` 是这一关的全部实现，一个源文件，五百零七行。它 `inject = ['typert', 'loader']`（`packages/typert/loader/src/index.ts:45`），向上问 Cordis 的 `pluginPackages` 服务要包清单、向 boot 要 `ctx.baseUrl`，向下只调用 `ctx.typert.register(manifest)`，不碰注册表的内部结构。它不重新生成任何东西，也不假设产物长什么样，只按 manifest 的字段逐个检查。

这一篇追一次扫描：`internal/plugin` 事件带来一个 entry 名，进脏集合，微任务合并后 `processOne` 重新确认这个 entry 还活着，从包的 `package.json#exports` 里读出 `./typert` 的路径，动态 import，`validateTypertManifest()` 逐字段校验，最后交给注册表。激活阶段不另写一套代码，它把当前所有 entry 灌进同一个脏集合，再跑同一条 flush。

失败分成两类，分界不在产物本身，在它是怎么被发现的。工作区里绝大多数包不参与类型系统，「没有 `./typert` 导出」是常态，静默跳过；一个包声明了 `./typert`，产物坏了就是异常，必须响亮。把两类混成一律跳过，产物问题永远发现不了；混成一律失败，整个工作区起不来。

`artifactPath` 与 `manifests` 两个缓存都不会失效，否定结论也缓存成 `null`。装载器没有文件监听，也没有构建系统的钩子，运行期给一个包加上 `./typert` 导出，这个进程不会认，必须重启。这一笔账在第四部分展开。网关那边，一个类型化调用要过九道闸门，那是下一篇；这一篇停在产物被注册表收下之前。

![静默与响亮：两种失败](figs/dsh-typert-loader-failure-modes.svg)

## 一、它挂在配置树、Cordis 与注册表之间

装载器只有两个依赖：`inject = ['typert', 'loader']`（`packages/typert/loader/src/index.ts:45`）。`typert` 用来把校验通过的 manifest 交给注册表，`loader` 用来枚举配置树当前挂活的 entry、导入模块、读写包清单。它还用两个 `import type {}` 声明让 `ctx.loader` 与 `ctx.baseUrl` 的类型在编译期可见，一个来自 `@deepseek-ai/cordis-plugin-loader`，一个来自 `@deepseek-ai/dsh-app-boot`。

向上游看，它站在两个锚点上。包清单来自 Cordis 的 `pluginPackages` 服务（`packages/typert/loader/src/index.ts:378`），拿不到才退回自己解析 `<pkg>/package.json`（`packages/typert/loader/src/index.ts:381`）。解析用的 `require` 不是包自己的，是配置树的：

```ts
// packages/typert/loader/src/index.ts:338
const baseUrl = ctx.baseUrl
const require = createRequire(baseUrl)
```

源码注释解释了这个选择：配置树所在目录的 `package.json` 把所有被组合的插件都声明成依赖，而这个包自己的 URL 在 pnpm 的隔离 `node_modules` 下只看得到自己声明的依赖。用配置树当锚点，才能看见兄弟包。

`ctx.baseUrl` 缺失时直接抛错（`packages/typert/loader/src/index.ts:335`）：

```ts
// packages/typert/loader/src/index.ts:335
throw new Error('typert-loader: ctx.baseUrl is unset — the loader needs the config-tree anchor to resolve plugin packages')
```

这是硬失败，不是降级。没有锚点就意味着一个包都解析不出来，静默跳过的结果是一个安静的空注册表。

向下游看，装载器只碰注册表的两个入口：`ctx.typert.register(manifest)` 和订阅。它不直接改注册表的内部结构。产物从哪来、谁生成、什么形状，它都按 manifest 的字段检查，不假设生成器的版本。

贡献有三种来源，对待方式不同：

| 来源 | 是什么 | 找不到时 |
| --- | --- | --- |
| Loader entry | 配置树里的一行插件配置 | 静默跳过 |
| `config.packages` | 显式声明的包 | 响亮失败 |
| 已注册的贡献 | 手动 `ctx.typert.register()` | 不经过 loader |

第三种是留给人用的口子。模块文档写得很清楚：

> Manual `ctx.typert.register()` remains available for contributions that do not use a `./typert` artifact (hand-written wire schemas, tests, non-loader compositions).

手写的 wire schema、测试里的临时组合、非 loader 组合，都直接调注册表。装载器不管这些。

这一层反复用到的词分两类——契约形状与运行时通用件；[术语表](/categories/deepseek-harness/glossary/)里有各自的条目：

| 词 | 含义 |
| --- | --- |
| manifest | 一个包导出的生成产物的形状；装载器在产物进入注册表之前逐字段校验它 |
| 服务 | 可注册、可撤销的能力单元；loader 与注册表都是这样两个服务 |
| effect | 登记在 ctx 上、随 fiber 一起撤销的一段注册 |
| 调用描述符 | 一个方法被开放之后本地反射出来的全部信息；manifest 里装的就是它们 |
| codec | 一个边界值怎么被校验与转换的契约；装载器只接受 `strict` |
| 降级 | 缺少某个可选能力时换一条更弱的路继续；装载器这一层不提供降级路径 |

## 二、一次发现与装载：从 internal/plugin 到 register()

稳态下的一次装载从一条事件开始。装载器订阅 Cordis 的 `internal/plugin`，从 fiber 的 entry 里取名字：

```ts
// packages/typert/loader/src/index.ts:476
ctx.on('internal/plugin', (fiber) => {
  const entryName = fiber.entry?.options.name
  if (entryName === undefined) return
```

没有 entry 的 fiber 被直接丢掉。子插件或者手动挂载的 fiber 不是配置树里的一行，不该被扫。包名就是 entry 名，这条约定让配置里写的名字与 npm 包名是同一个字符串，装载器不需要额外映射。

拿到名字之后，执行顺序是六步。

1. entry 名进 `dirty` 集合，排一个微任务。合并逻辑在 3.1 展开。
2. `processOne` 重新确认这个 entry 还活着。`qualifies` 查的是活的 loader entry 列表（`packages/typert/loader/src/index.ts:424`）；如果它已经卸载，就把之前注册的贡献撤销。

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

3. 从包自己的 `package.json` 里读产物路径。装载器只认一个键：

```ts
// packages/typert/loader/src/index.ts:40
export const TYPERT_HOST_EXPORT = './typert'
```

`typertExportOf()` 只接受两种写法：一个字符串，或者一个带字符串 `default` 的对象（`packages/typert/loader/src/index.ts:68`）。第三种形状直接抛错——既不是字符串，也没有字符串的 `default`，装载器无从知道产物在哪。读出来的相对路径拼在包根目录下，得到产物文件的绝对位置（`packages/typert/loader/src/index.ts:403`）。注册用的名字取自 `package.json` 的 `name`，取不到才退回 entry 名（`packages/typert/loader/src/index.ts:398`），归属校验时比对的就是这个名字。

名字本身还有一层前置判断。一个含斜杠的名字，如果不是 `@scope/name` 的形状，就是子路径写法而不是包根（`packages/typert/loader/src/index.ts:365`）。这种名字被 `config.packages` 点名过就报错，没被点名就静默判定为「不是贡献者」——`cordis:include` 这类 loader 内置项走的正是这条路。

4. 动态 import 产物，校验紧接着发生：

```ts
// packages/typert/loader/src/index.ts:412
loading = import(pathToFileURL(path).href).then(
  (mod: Record<string, unknown>) => validateTypertManifest(pkgName, mod.TYPERT),
```

校验在注册之前。注册表会再校验一遍自己关心的部分，重复键之类，但产物自身的形状是这里的事。

5. import 完成之后，再过一遍活性检查。异步导入期间 entry 可能已经卸载，也可能已经重新注册；任何一条不满足，这次导入结果就被悄悄丢弃。三重条件和两个 map 的细节在 3.1。

6. 注册成功，`registered` 里留下 disposer；`pending` 在成功和失败两侧都要清掉。

失败发生在哪一步，就由哪一步负责抛错。产物文件存在但 import 失败，错误里带路径（`packages/typert/loader/src/index.ts:414`）；显式包解析不到、显式包没有导出，各自在解析阶段抛（`packages/typert/loader/src/index.ts:368`、`packages/typert/loader/src/index.ts:386`、`packages/typert/loader/src/index.ts:400`）；校验不过，错误指向具体字段。激活期的失败还要再聚一次，那是 3.4 的内容。

## 三、四个判断点：发现粒度、所有权、strict 与失败音量

### 3.1 增量扫描发现的是包，不是文件

装载器不做文件监听，也不定时轮询。它订阅 `internal/plugin`，事件驱动加微任务合并：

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

一次配置变更可能连带挂载多个插件，每个都触发一次 `internal/plugin`。同步处理会重复对账同一个状态；微任务把它们合并成一次。`dirty` 是 `Set`，重复的名字自动去重。

![增量扫描：脏标记与微任务合并](figs/dsh-typert-loader-scan.svg)

激活阶段不另写一套全量扫描：

```ts
// packages/typert/loader/src/index.ts:492
for (const packageName of configured) dirty.add(packageName)
for (const entry of ctx.loader.entries()) dirty.add(entry.options.name)
const failures: Error[] = []
await Promise.all(flush((err) => { failures.push(err) }))
```

初始扫描就是增量路径在当前 entry 集合上跑一遍。订阅在填充之前完成，激活过程中新到的 entry 会落进同一个脏集合，Set 的幂等性让重叠无害。源码注释写的是 "Subscribe before seeding so an entry arriving mid-activation lands in the same dirty set"。

`processOne` 在真正注册之前已经重新确认过活性。导入完成之后还有一次：

```ts
// packages/typert/loader/src/index.ts:447
const task = loadManifest(artifact.packageName, artifact.path).then((manifest) => {
  // The entry may have unmounted (or already re-registered) while the import was in flight.
  if (!active || !qualifies(entryName) || registered.has(entryName)) return
  registered.set(entryName, ctx.typert.register(manifest))
})
```

三重检查：这个装载器插件还活着吗（`active`）、那个 entry 还在吗（`qualifies`）、它是不是已经注册过了（`registered.has`）。任何一条不满足，就悄悄丢弃这次导入结果。entry 已经卸载，没人需要它的产物，丢掉它不是故障。

并发导入同一个包要防两次注册。`pending` 与 `registered` 分开，两个 map 都要查：

```ts
// packages/typert/loader/src/index.ts:445
if (registered.has(entryName) || pending.has(entryName)) return undefined
```

只查 `registered` 会让同一个包被并发导入两次。Node 会缓存模块，但两次 `register()` 会触发注册表的重复检查，第二个抛错。

最后是清 `pending`：

```ts
// packages/typert/loader/src/index.ts:452
const settle = (): void => { pending.delete(entryName) }
void task.then(settle, settle)
```

成功和失败都用同一个函数。源码注释说明了为什么不用 `.finally()`："Two-armed settle: a bare .finally() would mint a second, unhandled rejection." `.finally()` 返回一个新 promise；如果只 `void task.finally(...)`，而 `task` 本身拒绝了，那个新 promise 也会拒绝，没有人接住它。`then(settle, settle)` 返回的 promise 不会拒绝。

### 3.2 产物归谁所有，决定失败时谁负责

`validateTypertManifest(pkgName, exported)`（`packages/typert/loader/src/index.ts:90`）是模块与文件之间的那道边界。源码注释说得很准："This is the module/file boundary: the manifest crosses from a build artifact into the typed registry."

它检查的第一件事是归属：

```ts
// packages/typert/loader/src/index.ts:95
if (manifest.package !== pkgName) {
  throw new Error(
    `typert-loader: ${pkgName} TYPERT manifest names package ${JSON.stringify(manifest.package)} — the manifest must be owned by the package that exports it`,
  )
}
```

产物里声明的包名必须等于导出它的那个包。这条挡住的是复制产物、打包错位这类很难查的故障：包 A 带上了 B 的生成产物，运行时注册的是「A 贡献了 B 的契约」，而 B 自己也在注册，同一个 endpoint 出现两次，第二次被注册表的重复检查拒掉。错误信息直接点名「产物必须归导出它的包所有」，把诊断做在入口。

第二件事是 face：

```ts
// packages/typert/loader/src/index.ts:100
if (manifest.face !== 'host') {
  throw new Error(`typert-loader: ${pkgName} exports "${TYPERT_HOST_EXPORT}" but TYPERT.face is not "host"`)
}
```

loader 只认 host face。Client face 的产物走另一条路（`./client/typert`），由 Client 自己装。

第三件事是 schema 工厂：

```ts
// packages/typert/loader/src/index.ts:111
requireString(pkgName, schema, 'name', 'schema')
if (typeof schema.create !== 'function') {
  throw new Error(`typert-loader: ${pkgName} TYPERT schema "${schema.name as string}" has no create() factory`)
}
```

产物里放的是工厂，不是 schema 实例。`create` 是个函数，这正是第 21 篇讲的惰性物化。schema 实例属于某个进程 realm，跨包共享实例会有 realm 问题。

![产物从磁盘到注册表的边界](figs/dsh-typert-loader-manifest.svg)

调用描述符的检查最长。`requireInvocation`（`packages/typert/loader/src/index.ts:203`）逐字段走：

- `id`、`service`、`namespace`、`method` 四个必填字符串（`packages/typert/loader/src/index.ts:205`）。
- `mode` 只能是 `stream`：

```ts
// packages/typert/loader/src/index.ts:211
if (invocation.mode !== undefined && invocation.mode !== 'stream') {
  throw new Error(`typert-loader: ${pkgName} invocation "${id}" mode must be "stream" when present`)
}
```

一元调用不写 `mode`，流式写 `'stream'`。这条把「生成器写了 `mode: 'unary'`」挡在门外——协议层那边 `mode?: 'stream'` 是可选的，缺省即一元。

- 接收者只有两种：

```ts
// packages/typert/loader/src/index.ts:214
if (receiver.kind === 'context') {
  ...
} else if (receiver.kind !== 'direct') {
  throw new Error(`typert-loader: ${pkgName} invocation "${id}" receiver kind must be "direct" or "context"`)
}
```

- wire 字段不能重复：

```ts
// packages/typert/loader/src/index.ts:230
if (wires.has(wire)) {
  throw new Error(`typert-loader: ${pkgName} invocation "${id}" repeats wire field "${wire}"`)
}
```

wire 字段是请求里 `args` 对象的键，重复意味着两个参数抢同一个键，而 wire 上根本没有第二个值可区分它们。

- 参数来源只能是 json 或 lookup：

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

`source: 'json'` 的参数不能同时声明 lookup。要么这个值原样过 wire，要么它是个身份需要解析。

- 取消参数只能叫 `signal`：

```ts
// packages/typert/loader/src/index.ts:250
if (cancellation.parameter !== 'signal') {
```

- scope 必须选中唯一的 lookup 参数：

```ts
// packages/typert/loader/src/index.ts:262
const parameter = parameters.get(scope.wire as string)
if (lookupCount !== 1 || parameter?.source !== 'lookup' || parameter.lookup !== scope.context) {
  throw new Error(
    `typert-loader: ${pkgName} invocation "${id}" scope wire "${scope.wire as string}" must select its only lookup parameter`,
  )
}
```

三重条件：整个调用有且只有一个 lookup 参数，那个参数的 wire 名就是 scope 指向的那个，那个参数的 lookup key 就是 scope 声明的 context。scope 说「用这个 Context 的身份替换掉那个 lookup 参数」，有两个 lookup 参数时「那个」指谁，这条把歧义挡在装载期。

校验 JSON Schema 投影时，代码不用普通属性访问：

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

产物里的 `jsonSchema` 是惰性 getter，第一次访问会触发投影计算，可能失败、可能很慢、可能有副作用。`getOwnPropertyDescriptors` 返回的描述符里，`value` 只在这是数据属性时才有值；如果是 getter，`value` 是 `undefined`，`get` 才是那个函数。这段代码自然地跳过了 getter。校验器绝不触发被校验对象的惰性逻辑，不在校验阶段跑投影，也不在校验过程中改变产物状态。

### 3.3 strict codec 是硬要求

整份校验里最重的一条是 codec：

```ts
// packages/typert/loader/src/index.ts:310
function requireStrictCodec(pkgName: string, value: unknown, subject: string): void {
  const codec = requireObject(pkgName, value, subject)
  if (codec.mode !== 'strict') {
    throw new Error(`typert-loader: ${pkgName} ${subject} must use a strict codec`)
  }
```

第 19 篇讲过，生成器只产 strict codec，`src-json` 是运行时兜底路径的产物。这条校验让兜底路径无法伪装成生成物混进来。一个 `src-json` 的产物进不了类型化注册表，因为它没有结构保证。

错误信息不是「这个 codec 有点问题」，而是 `must use a strict codec`。校验器不接受非 strict，也不提供配置项把它放宽。这条边界和工具 schema 的降级是两回事：工具 schema 可以缺，wire 层的 strict codec 一步不退。

代价在生成器一侧：每个方法带一份 Zod 工厂，包体积上去。想手写一个宽松的贡献，装载器这条路走不通，只能绕过 loader 直接调 `ctx.typert.register()`，而注册表那边还会再验一次自己关心的部分。

### 3.4 静默与响亮的分界：来源决定音量

五种失败方式，分界落在来源与时刻上。

从 Loader entry 发现、且包没有 `./typert` 导出，走静默：

```ts
// packages/typert/loader/src/index.ts:403
const resolved = rel === undefined ? null : { packageName: manifestName, path: join(dirname(pkgPath), rel) }
artifactPath.set(pkgName, resolved)
return resolved
```

`resolveArtifact` 返回 `null`，`processOne` 直接返回（`packages/typert/loader/src/index.ts:444`）。没有日志，没有警告。工作区里绝大多数包都这样。

显式包解析不到，响亮失败：

```ts
// packages/typert/loader/src/index.ts:368
throw new Error(
  `typert-loader: configured package "${pkgName}" cannot be resolved from the config tree — add it to the composition package dependencies or remove it from packages`,
)
```

你在 `packages` 里点名的包，必须能从配置树解析。错误信息给了两条出路：加进组合包的依赖，或者从 `packages` 里删掉。同样的错误在两条路径上都有——specifier 形状不对走 `packages/typert/loader/src/index.ts:368`，`require.resolve` 抛错走 `packages/typert/loader/src/index.ts:386`。

显式包没有导出，也响亮：

```ts
// packages/typert/loader/src/index.ts:400
if (rel === undefined && configured.has(pkgName)) {
  throw new Error(`typert-loader: configured package "${pkgName}" does not export "${TYPERT_HOST_EXPORT}"`)
}
```

同一个包里 `rel === undefined` 有两种处理：从 entry 发现的静默，`config.packages` 里点名的抛错。差异就在 `configured.has(pkgName)` 这一个条件上。点名的意思是「我保证它有」，它没有就是违约；没点名的意思是「顺手看看」，它没有是常态。

导入失败走另一条错误：

```ts
// packages/typert/loader/src/index.ts:414
throw new Error(
  `typert-loader: ${pkgName} exports "${TYPERT_HOST_EXPORT}" but importing ${path} failed: ${String(cause)}`,
)
```

产物文件存在但 import 失败——语法错误、依赖缺失、顶层抛错——都走这里，错误里带路径。

最后一层分界在时刻上。激活期的失败聚合成一个 `AggregateError`：

```ts
// packages/typert/loader/src/index.ts:497
throw new AggregateError(
  failures,
  `typert-loader: ${String(failures.length)} typert contributor(s) failed to register:\n${failures.map(e => `  - ${e.message}`).join('\n')}`,
)
```

`flush` 逐个处理，一个抛错不影响其余：

```ts
// packages/typert/loader/src/index.ts:465
// Steady state: one broken package must not poison the others; the
// activation pass aggregates these into a loud throw instead.
```

稳态下新挂载一个坏包，失败只记日志：

```ts
// packages/typert/loader/src/index.ts:485
for (const task of flush((err) => { ctx.logger.error(err) })) void task
```

聚合与记录的区别在于这个失败会不会被看见。激活期的失败会让整个 loader fiber 变成 FAILED，启动流程报出来；稳态期的失败只是一条 error 日志。

:::key
「一个坏包要不要拖垮整个工作区」的答案不是统一的是或否，而是看它发生在什么时候。

激活期是启动失败——工作区还没跑起来，一个坏包意味着这次启动不完整，应该让它响。稳态期是运行期失败——工作区已经在服务，一个后来挂载的坏包不该让正在服务的部分全部倒下。
:::

## 四、缓存永不过期，静态产物没有新鲜度

装载器有两个缓存。`artifactPath` 缓存包名到产物路径的映射，`manifests` 缓存包名到已导入 manifest 的 promise。否定结论也缓存，而且不会失效：

```ts
// packages/typert/loader/src/index.ts:346
// Artifact paths by package name. Negative verdicts (unresolvable specifier —
// unconfigured loader builtins and subpath rows — or no typert export) are
// cached as null and never expire: plugin-set changes take effect on restart.
```

![两个永不过期的缓存](figs/dsh-typert-loader-cache.svg)

运行期给一个包加上 `./typert` 导出，这个进程里它不会被认出来。必须重启。

为什么不做失效？装载器不知道产物什么时候会变。它没有文件监听，也没有构建系统的钩子。要做失效，就得引入一套「产物变更」的通知机制，那比「重启」重得多。这个取舍在上游文档里也承认了。

代价表里有八行：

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

三笔账要单独说。

第一笔是缓存。它让开发时新增一个导出必须重启，也让「这个包没有产物」这个否定结论在进程生命周期内固定下来。后者更隐蔽：一个包在启动时还没生成好产物，整个进程就认为它不是贡献者。

第二笔是静默跳过会吞掉「产物压根没生成」。「这个包没有 `./typert` 导出」有两种可能：这个包本来就不参与类型系统，或者它应该有、但生成器没跑或跑失败了。装载器分不出来，它按「不参与」处理。所以某个包的 `@Remote` 方法在网关那边找不到描述符，根因很可能在生成期而不是装载期，而装载期这边一片安静。

第三笔是产物被 import 了但没用上。导入期间卸载会静默丢弃注册，而产物已经被 `import()` 执行过了，它的顶层代码跑过了。如果产物有顶层副作用，比如注册全局的东西，那个副作用已经发生；丢弃的只是「注册进注册表」这一步。

边界也清楚。它是 Node-only 的：浏览器里没有 `node:fs`、`node:module`，也没有 `require.resolve`。它只处理 host face，Client face 的产物由 Client 侧的注册表自己装。它不检查产物新鲜度：装载器只看 `exports` 字段决定要不要加载，旧 manifest 留在盘上、`./typert` 导出还在，它照旧收下；真正发现陈旧的是下一次调用，客户端按新方法名发请求，网关按旧清单认 endpoint，认不到。

嵌套插件是另一种边界。有些插件被嵌套在另一个 Loader 配置项下面，fiber 上没有可解析的包说明符，增量扫描扫不到它。这时候在 `config.packages` 里点名（`packages/typert/loader/src/index.ts:48`）：

```yaml
- name: '@deepseek-ai/dsh-typert-loader'
  packages:
    - '@deepseek-ai/some-nested-plugin'
```

点名的包必须解析得到且导出 `./typert`，否则响亮失败。扩展 manifest 检查项的方向也一样：`validateTypertManifest` 是一串 `requireX` 函数的组合，加一种字段就加一个 `requireX` 调用；检查只会变严，不会变松，加一条可能让已有产物失效。

## 五、改四个入口，注入八种故障

换到自己的项目，要抄的是三件事，改的是装载器的四个入口。

第一件，把产物与注册表之间的边界收成一个校验函数。输入是包名与导出的对象，输出是校验过的 manifest 或一条带字段名的错误。入口是 `validateTypertManifest` 与它的 `requireX` 组合。检查时不要触发被校验对象的惰性逻辑，`Object.getOwnPropertyDescriptors` 比属性访问安全。

第二件，让失败音量由来源决定。入口是 `processOne` 与 `resolveArtifact`：从配置树顺手发现的包，缺能力就静默；被 `config.packages` 点名的包，缺能力就违约。入口还包括 `flush` 的错误回调与激活期的聚合：启动时聚合成一个 `AggregateError`，稳态时只记日志。

第三件，把锚点放在配置树，而不是包自己。入口是 `createRequire(ctx.baseUrl)` 与 `pluginPackages` 查询。在 pnpm 这类隔离布局下，从包自己的 URL 出发只能看见自己声明的依赖，兄弟包解析不到。

第四个入口是缓存。要清楚 `artifactPath` 与 `manifests` 都不会失效，新增导出必须重启；如果你的场景需要热插拔，这两张表就是你要替换的地方。替换的代价是引入产物变更通知，先确认这笔成本值得付。

两组对照先摆出来，故障注入比读代码更快：

```ts
// A：从 Loader entry 发现、没导出 ./typert 的包
// 期望：没有日志，注册表里没有它的东西

// B：在 config.packages 里点名一个没导出 ./typert 的包
// 期望：抛 "does not export \"./typert\""
```

其余六条：

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 产物必须归自己所有 | 手工造一个产物，把 `TYPERT.package` 改成别的包名，放进一个包的 `./typert` 导出 | 校验失败，消息是 `the manifest must be owned by the package that exports it` |
| strict codec 是硬要求 | 造一个 `mode: 'src-json'` 的 codec 当参数 codec | 校验失败，消息是 `must use a strict codec` |
| scope 只能选中唯一的 lookup 参数 | 造一个有两个 lookup 参数的调用，再挂一个 scope | 校验失败，消息是 `must select its only lookup parameter` |
| 校验不触发 getter | 在产物里放一个会打日志的 `jsonSchema` getter，走一遍校验 | 校验通过，日志里没有 getter 的输出 |
| 缓存不过期 | 运行期给一个已挂载的包加上 `./typert` 导出，再触发一次对账 | 仍然不被认出来，要重启才生效 |
| 激活期聚合，稳态期记录 | 启动时让一个包产物坏掉；运行期再挂载一个坏包 | 启动失败并抛 `AggregateError`；运行期启动不受影响，日志里一条 error |
| 导入期间卸载会静默丢弃 | 挂载一个包，在产物 import 未完成时立刻卸载 | 不抛错、不注册，而产物模块的顶层代码已经执行过 |

验证顺序按装载链走：先验发现与解析（静默/响亮、显式包解析），再验校验闸门（归属、strict、scope、getter），最后验并发与时刻（缓存、激活期聚合、导入期间卸载）。前两组失败是实现 bug，最后一组失败通常是时序问题，排查路径不同。

## 六、结语：在静态产物上建立动态信任

装载器在生成物与运行时之间划了一道模块边界，再按来源与时刻决定失败该多响。它不生成、不猜产物形状、不碰注册表的内部结构，只做发现、导入、逐字段校验、注册。

装载器的取舍是宁可不收，也不收错的。注册可以随 entry 卸载撤销，导入失败可以丢弃；包名、产物路径、失败音量都从配置与 `package.json` 推导出来，不靠人记住；拿不到锚点就抛错，产物形状不对就拒绝，缓存不猜新鲜度，宁可让开发时多重启一次，也不让一个坏产物静默进入注册表。

代价落在静态产物上：缓存永不过期，旧产物不会自己消失，静默跳过会把「生成器没跑」一起吞掉。这些代价在顺利时看不出来，只在一次热插拔、一次生成器升级、一次删光 `@Remote` 之后才现形。如果你的运行时也有产物装载器，有一个问题值得先回答：坏产物在你那里是跳过还是整体失败？同一个包里，「没声明这个能力」与「声明了但产物坏了」走的是同一条路吗？如果是，网关那边的错误会晚多久才第一次露出来？

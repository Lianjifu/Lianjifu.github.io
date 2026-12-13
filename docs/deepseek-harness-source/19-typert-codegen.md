---
title: 类型系统与代码生成
desc: DeepSeek Harness 源码手记第 19 篇：Typert 怎么把 TypeScript 类型编译成 wire 契约，为什么严格反射要留在编译器里，以及构建期产物与运行期注册表之间那道必须守住的闸门。
date: 2026-12-28
section: 源码手记
slug: typert-codegen
---

跨进程调用的麻烦不在传输，在签名。`@Remote` 标记的 `create(agent: Agent, request: CreateGoalRequest, signal: AbortSignal)` 到了浏览器那一侧，`Agent` 和 `CreateGoalRequest` 都只剩名字，TypeScript 的类型标注在编译后已经消失。wire 上要传的是 `agentId` 字符串、一份 JSON 安全的 request 和一个可序列化的结果，这些结构必须在构建期就定死。

```ts
@Remote
async create(agent: Agent, request: CreateGoalRequest, signal: AbortSignal): Promise<CreateGoalResult>
```

运行时反推走不通。第 17 篇的 SRC 弱解析只能保证输入是 JSON 安全值，恢复不了结构类型；要让运行时知道 `request` 的字段，作者就得手写一份描述，而手写的描述与源码分叉只是时间问题。DeepSeek Harness 的选择是把这份描述交给编译器生成：分析 TypeScript 源码，抽出一张与编译器无关的模型图，再由发射器写出 Zod 工厂与调用描述符。类型契约因此成了一份编译产物，而不是运行时的猜测。

`packages/typert/` 把这件事拆成四层，下面这张表是全文的坐标：

| 层 | 包 | 职责 |
| --- | --- | --- |
| 分析 | `packages/typert/generator` | 读 TS 源码，抽成与编译器无关的模型 |
| 契约 | `packages/typert/protocol` | wire 契约的类型定义 |
| 运行时 | `packages/typert/registry` | 把生成物挂到服务上，管生命周期 |
| 装配 | `packages/typert/loader` | 发现包、导入产物、注册 |

四层里最重的是分析器（`generator/src/` 约一万一千行），最巧的是装载器（不到六百行，却决定了产物坏了以后是静默跳过还是整体失败）。

难的地方有两处。模型是 TypeScript 类型语义的有损投影：映射类型、条件类型可以原样保留，但生成器不会求值，投影不成 Zod 的节点只能失败。构建期产物与运行期注册表之间又隔着一整个文件系统，产物可能过期、可能写了一半、可能来自上一个还带 `@Remote` 的版本。这一层大部分防线都在对付第二种难。

从一次生成走进去：`@Remote` 方法所在的工作区先被两份聚合 tsconfig 划成 host 与 client 两个 program，分析器按包清单读源码，同一个类型在作者形态与 checker 求值形态之间走两条路，发射器写出三套文件。产物出盘之后交给装载器，过完发现、manifest 校验、原子注册三道闸门，最后落进注册表。走到注册表边界为止；契约里那些词怎么组成一次调用，是下一篇的事。

## 一、一次生成：从两份聚合 tsconfig 到三套产物

生成的起点不是目录，而是一对聚合 tsconfig。`findWorkspaceRoot` 向上找同时含 `tsconfig.host.json` 与 `packages/` 的目录（`packages/typert/generator/src/workspace.ts:187`），包清单来自聚合配置的 `references`，不是扫目录（`packages/typert/generator/src/analyzer.ts:540`），`vendor/` 下的包默认跳过。解析聚合配置时不展开 `include`，用一个假的 `readDirectory: () => []` 顶掉（`packages/typert/generator/src/analyzer.ts:2871`），因为这一步只关心 `options` 与 `references`。

### 1.1 face 是编译期的一道墙

`TypertFace` 只有 `'host'` 与 `'client'` 两个值（`packages/typert/generator/src/model.ts:9`）。Host 与 Client 各自是一个独立的 TypeScript program，各有一份聚合 tsconfig。跨 face 的边只能来自显式的导入或再导出，不能靠两边碰巧用了同一个类型名。模型把这类边记成 `CrossFaceLink`（`packages/typert/generator/src/model.ts:177`），类型引用记成 `cross-face` 目标（`packages/typert/generator/src/model.ts:329`）：

```ts
export type TypeTargetModel =
  | { readonly kind: 'declaration'; readonly symbol: SymbolId }
  | { readonly kind: 'type-parameter'; readonly parameter: string }
  | {
    readonly kind: 'cross-face'
    readonly face: TypertFace
    readonly package: string
    readonly subpath: string
    readonly name: string
  }
  | {
    readonly kind: 'external'
    readonly module: string
    readonly subpath: string
    readonly name: string
  }
  | { readonly kind: 'standard'; readonly name: string }
```

这是五分联合：声明、类型参数、跨 face、外部模块、标准类型。每一条类型引用都必须落到其中一种，落不到就是分析失败。追不到显式 package import 的跨包引用直接拒绝（`packages/typert/generator/src/analyzer.ts:2646`）：

```ts
// packages/typert/generator/src/analyzer.ts:2646
this.fail(site, `reference to ${symbol.name} crosses a package without an explicit package import`)
```

这条规则挡住的是两个包各自定义同名 `Agent`、类型检查器在某个上下文里把它们混为一谈的故障；显式 import 要求让编译器没有发挥空间。

![Host 与 Client 是两个独立的程序](figs/dsh-typert-faces.svg)

服务与事件同样不是扫目录扫出来的，而是从源码里的 `declare module '@deepseek-ai/cordis'` 块认出来的（`packages/typert/generator/src/analyzer.ts:741`）。`package.json#exports` 划定跨包公开边界，它是公开 API 面的唯一事实源。

### 1.2 分析：同一类型走两条提取路径

`WorkspaceAnalyzer`（`packages/typert/generator/src/analyzer.ts:330`）里有两条提取路径，分工决定了后面所有产物的形状。第一条是源码形态优先：`convertType`（`packages/typert/generator/src/analyzer.ts:2471`）直接遍历作者写的 `ts.TypeNode`，把关键字、联合、交叉、数组、元组、映射类型、条件类型、infer、模板字面量类型、import type、谓词类型逐个转成模型节点。作者写的泛型参数、映射修饰符、`-readonly`、键重映射原样保留，不求值。

保留源码形态有代价：生成器放弃了一次求值的机会。类型检查器本来可以把 `Flags<T>` 展开成属性列表，但那样生成的 `.d.ts` 就与作者写的东西对不上。源码形态优先让生成的声明与源文件可对照，代价是发射器必须自己处理那些没求值的节点。

第二条是 checker 解析形态：`resolvedRemoteCodecType`（`packages/typert/generator/src/analyzer.ts:1667`）只用于 Remote 边界，也只用于生成运行时 codec。`RemoteBoundaryModel` 因此有两个类型字段（`packages/typert/generator/src/model.ts:104`）：

```ts
export interface RemoteBoundaryModel {
  /** Authored public type retained for generated consumer declarations. */
  readonly type: TypeNodeId
  /** Checker-resolved projection used only to emit the runtime codec. */
  readonly codecType: TypeNodeId
  readonly acceptsUndefined: boolean
  readonly typeSymbol: string
  readonly imports: readonly RemoteTypeImportModel[]
}
```

`type` 是作者写的，喂给消费方声明；`codecType` 是 checker 求值后的，只用来生成 Zod。为什么要两个？因为声明合并出来的映射类型与条件类型必须经过完整 program 求值才能验证；让发射器学会 TypeScript 的类型求值器不现实，让 checker 求值一次再把结果交给发射器更省事。代价是模型里同时存在作者形态与求值形态，读产物时要先分清当前看的是哪一份。

模型本身与编译器无关。`model.ts` 的模块头写明 TypeScript 节点与 checker 对象只是提取输入，发射器消费的是图。图的形状是三层：`WorkspaceModel` 装两个 face 与跨面链接，`FaceModel` 装一个 face 的包与类型图，`PackageModel` 装一个包的服务、事件、引用对象、schema 与调用。类型图是 `TypeGraph = { declarations, nodes }`（`packages/typert/generator/src/model.ts:440`），节点覆盖二十余种 kind：keyword、literal、union、intersection、array、tuple、object、function、constructor、indexed-access、conditional、infer、mapped、template-literal、import-type、predicate。

图完整性由运行时断言保证。`renderer.ts` 把图索引成 `Map` 之后所有渲染只走 id，id 解析不到就抛 `TypeGraphRenderError`（`packages/typert/generator/src/renderer.ts:21`）。图坏掉不会渲染出一堆怪东西，而是立刻炸掉。id 是位置派生的：`TypeNodeId` 是 `type:<file>:<line>:<col>#<ordinal>`（`packages/typert/generator/src/analyzer.ts:2793`），`SymbolId` 是 `<package>:<file>#<SymbolName>`（`packages/typert/generator/src/analyzer.ts:2767`），声明合并的符号靠 `checker.getMergedSymbol` 归一（`packages/typert/generator/src/analyzer.ts:2759`）。位置派生让 `analyzeInBatches()`（`packages/typert/generator/src/analyzer.ts:432`）可以用多个小 program 分批分析再用稳定 id 合并成一张图；如果 id 是内存地址派生的，跨批次引用就对不上。

代价是模型成了 TypeScript 类型语义的有损投影。映射类型、条件类型在模型里被原样保留，没有求值语义。发射器遇到投影不成 Zod 的 kind 一律失败，比如 `case 'this'` 直接走 `unsupported`（`packages/typert/generator/src/emitter.ts:845`）：

```ts
// packages/typert/generator/src/emitter.ts:845
case 'this': return this.unsupported(node)
```

### 1.3 发射：三套文件，`./remote` 由 Host 写

`FaceModelEmitter`（`packages/typert/generator/src/emitter.ts:90`）把模型变成三套产物。每包三套文件的导出子路径与内容如下：

| 导出子路径 | 文件 | 内容 |
| --- | --- | --- |
| `./typert` | `lib/typert.host.js` + `.d.ts` | `TYPERT` 清单：服务键、事件、引用对象、schema 工厂、调用描述符 |
| `./client/typert` | `lib/typert.client.js` + `.d.ts` | 同上，`face: 'client'` |
| `./remote` | `lib/typert.remote-client.js` + `.d.ts` + `.d.ts.map` | `TYPERT_REMOTE`：消费方声明 |

`./remote` 只在 host face 且包里有 Remote 方法时产出：

```ts
// packages/typert/generator/src/emitter.ts:125
...(this.face.face === 'host' && packageModel.invocations.length > 0
```

这与直觉相反：`./remote` 是 Host 侧生成的消费方声明，不是消费方自己生成的。Host 包必须在 `package.json` 里同时导出 `./remote` 并在 `files` 里列出那三个文件（`packages/typert/generator/src/workspace.ts:141`）。`.d.ts` 带 sourcemap，位置回指 Host 的 `.ts`（`packages/typert/generator/src/emitter.ts:470`），所以从 Remote 方法跳到 Host 实现是可导航的。

三套产物分两种角色。`./typert` 与 `./client/typert` 是反射，给 `ctx.typert.register()` 消费；`./remote` 是消费方声明，通过模块增强把生成的 map 合并进协议包（`packages/typert/generator/src/emitter.ts:403`），让消费方的 TypeScript 直接拿到 `ctx.remote` 上每个方法的精确签名。同一个 Host 方法，Host 侧看到 descriptor，消费方看到签名。

发射器内部还有一层分工：`renderer.ts` 把模型节点渲染成 TypeScript 源码文本，`emitter.ts` 负责组装产物，决定导什么、写什么 import、把 schema 工厂拼成 Zod 表达式、把 descriptor 拼成 JS 字面量。Zod 投影在 `SchemaEmitter`（`packages/typert/generator/src/emitter.ts:704`），字节处理在 `ResultEncoderEmitter`（`packages/typert/generator/src/emitter.ts:592`）。严格 codec 的形状是固定的（`packages/typert/generator/src/emitter.ts:1154`）：

```ts
function strictCodec(boundary: RemoteBoundaryModel, schema: string, encoder?: string, projection?: string, description?: string): string {
  return [
    '{',
    '  mode: \'strict\',',
    `  typeSymbol: ${quote(boundary.typeSymbol)},`,
    `  create: ${schema},`,
    ...
  ].join('\n')
}
```

含 `Uint8Array` 的结果走单独的字节通道：`encode(value, writeBytes)` 把子树投影成 JSON 元数据并把字节视图记到一条相对路径上，`decode(value)` 递归校验后把字节还原成原生视图。协议侧对应 `RemoteDecoded`（`packages/typert/protocol/src/types.ts:336`）：

```ts
export type RemoteDecoded<Value> = Value extends Uint8Array ? Uint8Array<ArrayBuffer>
  : Value extends string | number | boolean | bigint | symbol ? Value
    : Value extends object ? { [Key in keyof Value]: RemoteDecoded<Value[Key]> } : Value
```

这个条件类型做递归收窄，把字节视图的底层缓冲区限定为 `ArrayBuffer`，其余类型逐字段往下走。纯 JSON 结果不需要字节识别，也不需要 Client 侧解码。

同一条流水线不只产 Remote。`./typert` 里还有服务键、事件签名、`@typert object` 标记的引用对象、`@typert schema` 标记的 Zod 工厂。生成器同时服务 Host 侧的运行时反射与跨进程的强类型调用，调用描述符只是其中一份。

### 1.4 check/write：补注解要跑 N+1 轮

`AnalysisMode` 有两个值（`packages/typert/generator/src/analyzer.ts:64`）。`'check'` 是默认模式，公开成员缺类型注解就直接失败；`'write'` 用 `checker.typeToTypeNode` 反推注解，把 `: <text>` 插进源文件，抛 `SourceEditQueued` 终止本轮。上层捕获后写盘、失效缓存，再跑一轮（`packages/typert/generator/src/analyzer.ts:406`）。

这条路径的代价是一轮只能改一处。第一个撞上的缺失注解就中止整轮，N 处缺失要 N+1 次完整分析，最后还得切回 check 模式收尾。它把「补全类型」做成了一条可重复的机器流程，但没有做成批量的。

![分析与发射的两条路径](figs/dsh-typert-pipeline.svg)

## 二、契约怎么被钉死：codec、lookup 与产物闸门

### 2.1 codec 只有两种强度，生成器只产 strict

`TypertCodec`（`packages/typert/protocol/src/types.ts:341`）是两态联合：

```ts
export type TypertCodec<Value = unknown> =
  | TypertRemoteValue<Value> & {
    readonly mode: 'strict'
    readonly typeSymbol: string
    readonly decode?: ((value: unknown) => unknown) | undefined
    readonly encode?: ((value: unknown, writeBytes: (bytes: Uint8Array, path: readonly (string | number)[]) => null) => unknown) | undefined
  }
  | {
    readonly mode: 'src-json'
  }
```

`strict` 携带 `typeSymbol` 与一个 `create()` 工厂，做结构级校验，参数与结果逐字段验；`src-json` 只有一个 mode 字段，没有任何 schema，只保证输入是 JSON 安全值。

这里有一处容易读反：生成器只产出 `strict`。`src-json` 是运行时兜底路径的产物，Gateway 找不到生成的 strict descriptor 时，从 `@Remote` 装饰器写在原型上的标记里读出一份弱描述。strict 是主路，src-json 是退路。

![strict 与 src-json 两条通道](figs/dsh-typert-codec.svg)

运行时对两者的态度也不同。注册表校验 strict codec 时要求有 `typeSymbol` 与 `create()`（`packages/typert/registry/src/service.ts:794`）：

```ts
// packages/typert/registry/src/service.ts:794
function validateCodec(codec: InvocationDescriptor['result'], subject: string): void {
  if (codec.mode === 'src-json') return
  validateNonempty(`${subject} type symbol`, codec.typeSymbol)
  if (typeof codec.create !== 'function') {
    throw new Error(`typert: ${subject} strict codec has no create() factory`)
  }
}
```

loader 侧的 manifest 校验只接受 strict。`./typert` 产物本来就必须带结构，缺结构说明产物没生成对，不该进运行时。这条门槛把「产物坏了」与「包没导出」分成了两类，后面会看到它们对应两种不同的失败方式。

### 2.2 lookup：class 实例必须有身份，声明比 provider 活得久

业务方法可以收 Host 的活对象，比如 `agent: Agent`。Agent 是 class 实例，不是 JSON。解法是一张声明合并的 map：

```ts
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertLookupMap { agent: TypertLookup<Agent, AgentId> }
  interface TypertContextMap { agent: TypertContext<AgentId> }
}
```

`TypertLookup<Host, Wire>` 用两个 `unique symbol` 把 Host 类型与 wire 类型在类型层绑起来（`packages/typert/protocol/src/types.ts:16`），方法签名里的 `agent: Agent` 被自动投影成 wire 字段 `agentId`。业务方法写的是 `agent: Agent`，生成器把它换成 `agentId: AgentId`，业务方法本身一个字不用改。

class 实例是最要紧的边界。一个 class 参数必须有对应的 lookup 条目，否则分析直接失败（`packages/typert/generator/src/analyzer.ts:1198`）：

```ts
// packages/typert/generator/src/analyzer.ts:1198
this.fail(parameter, `non-JSON class parameter ${hostSymbol.name} requires a TypertLookupMap entry`)
```

不自动降级成 JSON 序列化，因为 class 实例序列化出去就丢掉了原型，客户端拿到的只是一个形状相同的普通对象，而 Host 侧会按 class 假设来用它。

lookup 的声明与 provider 的存活期是错开的。`LookupStore` 有两个 map：`providers` 是活的 provider，`definitions` 是声明。dispose 时只删 provider，不删 definition（`packages/typert/registry/src/service.ts:317`）：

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
}, `typert.lookups.register(${JSON.stringify(key)})`)
```

同一个 key 在注册表生命周期内改 wire 声明会被直接拒绝（`packages/typert/registry/src/service.ts:311`）：

```ts
// packages/typert/registry/src/service.ts:311
throw new Error(`typert: lookup "${key}" changed its wire declaration during this registry lifetime`)
```

声明描述的是「这个字段永远是一个 lookup identity」的持久事实，不是「现在有人能解析它」的临时状态。如果卸载时把声明一并抹掉，SRC 弱解析会把 `agentId: "xxx"` 当成普通字符串业务对象接受，类型混淆会静默发生，很可能连着一条越权路径。宁可让调用失败，也不让类型混淆悄悄发生。

![lookup 的声明与 provider 存活期错位](figs/dsh-typert-lookup.svg)

对照之下，Context 声明没有这层保留。`ContextStore` 没有 definitions map，Host adapter 一卸载，`getHost(key)` 直接返回 `undefined`。Context 的 wire identity 由 Host adapter 自己拥有，不存在声明存活期与 provider 存活期错位的问题。

### 2.3 产物进运行时：三道闸门，静默与响亮各管一类

生成物不会自己跑。loader 负责发现、导入、校验、注册，四步里有三道闸门，每道的失败方式不同。

第一道是发现。loader 订阅 Cordis 的 `internal/plugin` 事件，把 fiber 的 entry 名标脏，微任务里 flush 增量对账（`packages/typert/loader/src/index.ts:476`）；激活阶段用当前所有 entry 填同一个脏集合。

第二道是 manifest 校验。`validateTypertManifest` 在产物进入注册表前逐字段检查（`packages/typert/loader/src/index.ts:90`）：包名要对、face 必须是 host、schema 必须带 `create()` 工厂、wire 字段不能重复、lookup 参数唯一、scope 必须选中它唯一的 lookup 参数、codec 必须是 strict。

第三道是注册。`ctx.typert.register()` 是原子的：重复的 package-face、schema key、invocation id 或 endpoint 都会整批拒绝，此时任何状态都没有改变（`packages/typert/registry/src/service.ts:568`）。注册本身走 `ctx.effect`，disposer 精确撤销这一份贡献；这是第 01 篇那套可回滚注册的直接应用。

![产物到运行时的四步](figs/dsh-typert-runtime.svg)

这里有一处静默与响亮的刻意区分。从 Loader entry 发现的坏包静默跳过，因为它可能根本不是 typert 贡献者，没导出 `./typert` 是正常的；从 `config.packages` 显式声明的坏包响亮失败，你说了它有，它就必须能用。稳态下单个坏包只记日志，激活期的失败会聚合成一个 `AggregateError` 抛出，让 loader fiber 整体 FAILED（`packages/typert/loader/src/index.ts:494`）。

:::key
「没导出 `./typert` 的包」与「导出了但产物坏了的包」是两种不同的故障。

前者是常态，必须静默；后者声明了就有责任，必须响亮。两类失败如果共用一条处理路径，坏产物要么永远被静默跳过，要么让工作区整体起不来。
:::

`InvocationDescriptor` 是本地反射信息，不是 wire message。Host 与消费方构建会生成彼此对应的 descriptor，请求只发送 endpoint 与具名 args；Gateway 认领 endpoint 时用的是 descriptor 里的 `namespace` 与 `method`（`packages/typert/registry/src/service.ts:71`）。wire 契约因此只有两样东西：一个 endpoint 字符串，和一个必须与 descriptor 精确同形的具名 args 对象。

### 2.4 工具 schema：唯一允许留痕的降级

`projectToolSchema`（`packages/typert/generator/src/tool-schema.ts:34`）投影到的是 harness 工具 schema 的子集，有自己的限制：递归类型不支持，继承不支持，联合分支必须可证不相交。判据是两侧都有一个 required 字段，且该字段在两边都是字面量且值不重叠（`packages/typert/generator/src/tool-schema.ts:138`）。`string | number` 会失败，`{kind:'a'} | {kind:'b'}` 才过。

投影失败时不写一个更宽松的 schema。emitter 捕获 `ToolSchemaError`，写出 `jsonSchemaError: "<消息>"` 字段（`packages/typert/generator/src/emitter.ts:569`），然后继续。工具 schema 是给模型看的可选便利视图，缺了它普通方法照样能调；wire 层的 strict codec 一步不退。降级只发生在非必需的地方，而且必须留痕。

工具 schema 里还有两个静默点。symbol 计算键被静默丢弃（`packages/typert/generator/src/tool-schema.ts:86` 直接 `continue`），因为 symbol 键在 JSON 里本来就不存在；dynamic 计算键直接失败（`packages/typert/generator/src/tool-schema.ts:96`）。`JsonValue` 会塌缩成空 schema `{}`（`packages/typert/generator/src/tool-schema.ts:41`），进而使整个联合塌缩为 `{}`，等于完全放弃约束。这在「工具 schema 只是给模型的提示」的前提下可接受，但要知道它存在。

## 三、构建期增量、旧产物残留和不降级的红线

### 3.1 九笔构建期账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 构建期生成 | 改一个类型要重跑构建 | 日常开发 |
| write 模式一轮改一处 | 补 N 个类型标注要 N+1 轮分析 | 第一次写 `@Remote` 方法 |
| per-face host first-call-wins | 第二次分析沿用第一次的 compiler options | 同一进程里换 options 分析 |
| 缓存不感知外部改动 | 分析器读到旧内容 | 外部改了文件但没换实例 |
| 产物写入非原子 | 写一半失败留下新旧混合的产物 | 构建中断 |
| 包退出 Typert 面后残留旧产物 | 磁盘上的旧 manifest 被注册 | 删光所有 `@Remote` |
| loader 缓存永不过期 | 插件集合变化要重启才生效 | 热插拔插件 |
| strict codec 体积 | 每个方法带一份 Zod 工厂 | 包体积敏感时 |
| Zod 投影子集限制 | 递归类型、继承、非判别联合不能投影 | 用复杂类型做工具参数 |

这些账单里，最容易被忽略的是「缓存不感知外部改动」和「包退出 Typert 面后残留旧产物」。前者的症状是分析器照着旧内容生成一份看起来完全正常的产物；后者的症状是磁盘上留着一份描述旧方法集的清单，注册表照旧收下。两条都不报错，这才是它们难查的原因。

### 3.2 缓存契约靠调用方自觉

`WorkspaceCaches`（`packages/typert/generator/src/analyzer.ts:234`）缓存四样东西：解析过的 tsconfig、注册表清单、聚合配置、每个 face 一个的 compiler host。`invalidate(file)` 只清被改过的那一个文件。契约写得很明确：在两次分析之间改过工作区文件的调用方，必须从新实例开始。

只有 write 模式的源码编辑会自动失效。外部改了文件却不换 `WorkspaceCaches` 实例，分析器会读到旧内容，然后照旧生成产物。这条契约是隐含的，没有运行时检查能发现你违反了它。`WorkspaceTypertGenerator` 内部持有一个长生命周期的 `caches`（`packages/typert/generator/src/workspace.ts:41`），长驻进程里的工具最容易踩到。

:::warn
分析器读到旧内容时不会报错。它会照着旧内容生成一份看起来完全正常的产物，构建不失败，测试也可能过，只是产物对应的是上一版源码。
:::

再叠加 per-face host 的 first-call-wins：同一个 face 第二次分析会沿用第一次的 compiler options。这两条叠在一起，是这一层最容易中招的坑。

### 3.3 旧产物残留：唯一不报错的路径

包退出 Typert 面有三种情况。方法还在、只是签名改了，产物被覆盖，没问题；Host 包的所有 `@Remote` 都被删了，主动 `rmSync` 掉三个 `typert.remote-client.*` 文件（`packages/typert/generator/src/artifact-files.ts:43`），这条是特意做的；包整体不再有 Typert 面，该包不产生任何 artifact，旧的 `lib/typert.host.js` 留在盘上，而 `package.json` 里的 `./typert` 导出还在。

loader 只看 `exports` 字段决定要不要加载，不检查新鲜度，它会把一份陈旧清单注册进去。注册表也不会发现，它只校验结构，不校验新鲜度。真正发现它的是下一次调用：客户端按新方法名发请求，网关按陈旧清单认 endpoint，认不到。

:::note
第三种情况是三条里唯一不报错的。前两种要么产物被覆盖、要么远程文件被删掉，磁盘状态和源码是一致的；第三种不是。
:::

### 3.4 写入不是原子的

`artifact-files.ts` 的注释明说文件是一个一个写的，写入失败会留下部分替换的产物。没有临时文件加 rename 的保护，写一半失败，磁盘上就是一份新旧混合的产物。构建中断之后不要假设产物是一致快照，重跑一次生成比检查它更快。

### 3.5 不降级的红线：Remote 边界的形状检查

Typert 的代码里有大量宁可失败的判断，最集中的一处是 Remote 边界的形状检查。Remote 参数与结果必须是 JSON 能表达的东西，以下都被拒绝：

| 拒绝的东西 | 位置 |
| --- | --- |
| `any` / `unknown` | `packages/typert/generator/src/analyzer.ts:1875` |
| bigint / symbol | `packages/typert/generator/src/analyzer.ts:1878` |
| class 实例 | `packages/typert/generator/src/analyzer.ts:1910` |
| 可调用 / 可构造值 | `packages/typert/generator/src/analyzer.ts:1913` |
| symbol 键的属性 | `packages/typert/generator/src/analyzer.ts:1943` |
| 未解析的类型参数 | `packages/typert/generator/src/analyzer.ts:1772` |

class 实例那一行对应的就是 lookup 门槛（`packages/typert/generator/src/analyzer.ts:1198`）。这张表里只有 lookup 需要跨生命周期保存状态，声明不能随 provider 一起消失；其余五条都能在一次分析里判定。拿不到 JSON 的保证就停住，而不是猜一个看起来能序列化的默认值。猜出来的默认值会把故障从分析失败推迟成运行时的字段错位，后者难查得多。

退路也没有变成生成器的输出：`./typert` 里只有 strict，manifest 校验也只收 strict，注册表再验一次 `typeSymbol` 与 `create()`。src-json 只活在运行时兜底路径上，它不是生成器给出的承诺。

唯一允许的降级是工具 JSON Schema 这个可选便利视图，失败时留 `jsonSchemaError`。判据只有一条：只在非必需处降级，并且把失败写进产物。

## 四、改哪几处入口，注入哪些故障

### 4.1 抄三件事

第一件，把类型契约做成编译期产物，不要运行时反推。入口是分析器与发射器：输入必须显式到包清单与聚合 tsconfig，模型要与编译器解耦，发射器只消费图。这样做的前提是你能接受模型是源码语义的有损投影，投影不出来的节点必须失败，不能静默降级。

第二件，给 class 实例显式身份，不要顺手 JSON 序列化。入口是声明合并的 map 与生成器的边界检查：业务签名保留 `agent: Agent`，投影交给生成器；声明要能活过 provider 的卸载，否则弱解析路径会把身份值当成普通业务对象。

第三件，把产物进入运行时做成三道闸门。入口是发现、manifest 校验、原子注册：发现要区分「没导出」与「导出了但坏了」，校验要逐字段，注册要整批成功或整批不变。

`cordis-catalog.ts`（一千一百多行）做的是 Cordis 目录投影；仓库持有的类型链接、基础类型分类与继承条目仍在仓库脚本里，由调用方显式传入，生成器包只包含投影机制。生成器是一个通用工具，不绑定本仓库的 API 分类。

### 4.2 生成入口与扩展点

| 入口 | 用途 |
| --- | --- |
| `WorkspaceAnalyzer` | 只分析，不产出。给工具与静态检查用 |
| `WorkspaceTypertGenerator` | 工作区级生成，逐包产出 |
| `typertPlugin()` | tsdown 打包插件，打包时生成 |
| `writeWorkspaceArtifacts()` | 不经打包器直接写盘 |

仓库自己用的是 `scripts/generate-typert.ts`：在包编译之前生成产物，这样生成的声明可以与包编译并行。这条路与 `typertPlugin()` 产出的字节相同。`analyzeInBatches()` 让大批量包的生成走有界的 compiler program，模型形状保持一致。

| 扩展点 | 接什么 |
| --- | --- |
| `@typert schema` | 把一个类型标成 Zod 校验根 |
| `@typert object` | 把一个 class 标成引用传递对象 |
| `TypertLookupMap` | 声明一种 Host 对象 ↔ wire 身份的映射 |
| `TypertContextMap` | 声明一种作用域 Context ↔ wire 身份的映射 |
| `TypertResourceMap` | 声明一种资源种类及其身份类型 |
| `ctx.typert.register()` | 手工注册贡献，给不用 `./typert` 产物的场景 |

`TypertResourceMap` 值得单说。资源种类与它的身份类型都由拥有身份类型的包声明（`packages/typert/protocol/src/types.ts:57`），第 17 篇讲的访问控制就是靠它推导出来的：这次调用碰了哪些资源从声明里算出来，不是每个方法手写一遍。

### 4.3 注入什么故障，期望什么现象

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 非 JSON 边界被拒 | Remote 参数写一个 class 实例 | 分析失败，指向参数位置 |
| class 参数无 lookup 被拒 | class 参数且不声明 lookup | 分析失败，报 `requires a TypertLookupMap entry` |
| 跨包引用必须显式 | 引用另一包的类型但不 import | 分析失败，报 `crosses a package without an explicit package import` |
| 生成物只产 strict | 检查生成的 codec | `mode` 恒为 `'strict'` |
| lookup 卸载保留声明 | 注册 lookup 后卸载 provider | 声明还在，SRC 路径因不可用而失败 |
| lookup 声明不可变 | 生命周期内改同一个 key 的 wire | 抛 `changed its wire declaration` |
| 注册原子性 | 贡献里有一个重复 endpoint | 整批拒绝，无任何状态改变 |
| loader 静默与响亮之分 | 坏包来自 Loader entry / 来自 config.packages | 前者跳过，后者失败 |
| 激活期聚合失败 | 多个坏包同时存在 | 聚合成一个 `AggregateError` 抛出 |
| manifest 校验是闸门 | 手工改坏生成的 `TYPERT` | 注册前被拒，报字段级原因 |
| 产物陈旧仍会被注册 | 删光 `@Remote` 但保留 exports | 旧 manifest 被注册，不报错 |
| 工具投影失败留痕 | 用递归类型做工具参数 | `jsonSchemaError` 有值，strict codec 仍在 |
| 字节往返 | 返回含 `Uint8Array` 的结果 | encode 后是 JSON 元数据，decode 后字节还原 |

验证顺序也要分两段：先验构建期的拒绝路径（前六条），再验产物的运行期表现（第 7 到 10 条与第 12、13 条），最后单独验残留（第 11 条）。构建期拒绝路径坏了一定是实现 bug；运行期表现坏了一半是边界条件；残留那条最阴，它不报错，只是注册了一份陈旧的清单。

## 五、结语：把类型钉死在构建期之后

Typert 把类型契约从运行时搬到了构建期：分析器把 TypeScript 源码抽成与编译器无关的图，发射器写出三套产物，loader 与注册表在运行时守住这些产物。整条链路里最硬的一条判断是拿不到结构就失败，不给运行时留下猜的空间。

生成的取舍是把失败留在构建期。生成物可以重跑，图可以分批合并，注册可以整批回滚；依赖关系、id、endpoint 从声明里推导出来，不靠人记住；拿不到保证就停在构建期或注册期，而不是结果里。

代价落在构建期的增量与残留上：改一个类型要重跑生成，补 N 个注解要 N+1 轮分析，缓存契约靠调用方自觉，退出 Typert 面的包会留下陈旧产物，写入不是原子的。这些代价在顺利时看不出来，只在一次构建中断、一次热插拔、一次删光 `@Remote` 之后才现形。

如果你的项目里也有跨进程调用，可以从一个问题开始：那个 class 实例过边界时，你给它配了显式的身份与声明存活期，还是顺手 `JSON.stringify` 了？如果是后者，客户端拿到的对象在 Host 侧还成立吗？

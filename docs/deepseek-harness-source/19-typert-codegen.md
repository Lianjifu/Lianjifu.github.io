---
title: 类型系统与代码生成
desc: DeepSeek Harness 源码手记第 19 篇：Typert 怎么把 TypeScript 类型编译成 wire 契约，为什么严格反射要留在编译器里，以及构建期产物与运行期注册表之间那道必须守住的闸门。
date: 2026-12-28
section: 源码手记
slug: typert-codegen
---

> **接哪条线**：第 18 篇讲会话检索与反馈，那条线收在「一次请求之外留下什么」。到第 18 篇为止，跨进程的类型契约一直是隐含的——第 17 篇说过一句「`@Remote` 标记之后客户端就能调它」，中间那一环没有展开。第四辑从这里开始，把类型这件事摊成五篇：契约怎么生成（19）、契约由什么词汇组成（20）、产物怎么被保管（21）、产物怎么被发现（22）、一次调用怎么走完（23）。
>
> **读完能回答**：跨进程的类型契约为什么必须在编译期定死，运行时反推为什么走不通；分析器把 TypeScript 源码变成一张与编译器无关的图时，两条提取路径各自负责什么；生成器产出哪几套文件、分别给谁用，lookup 声明为什么在 provider 卸载之后仍然留着。
>
> **下一篇**：第 20 篇讲契约层的词汇表——身份、资源、所有权、JSON 边界这四件事各自由谁定义。这一篇给的是契约的形状，第 20 篇给的是契约里那些词的边界。

## 一、这一层解决什么问题：类型契约为什么必须在编译期定死

先说清问题。

第 17 篇里那个 `@Remote` 方法，签名是这么写的：

```ts
@Remote
async create(agent: Agent, request: CreateGoalRequest, signal: AbortSignal): Promise<CreateGoalResult>
```

浏览器要调它，就得知道三件事：`agent` 这个参数在 wire 上是什么（一个 `agentId` 字符串，还是整个 Agent 对象的 JSON？）、`request` 的字段结构是什么、返回值是什么。

这三件事都不是运行时能问出来的。`agent: Agent` 是 TypeScript 的类型标注，编译之后就没了——运行时只剩一个构造函数。要在运行时问「这个参数的结构」，唯一的办法是让作者手写一份描述。那就是第 17 篇提到的 SRC 弱解析路径：**它只能保证输入是 JSON 安全值，恢复不了结构类型**。

所以结构必须**在编译期**被固定下来。而固定下来之后，又带来第二个问题：

**这份结构要活多久？**

如果它只是编译期的一份中间产物，那运行时每次调用都要重新推导类型——那还是回到了运行时推导的老路。如果它是一份编译进包里的静态文件，那它就必须与运行时实际拿到的东西保持一致，否则就是一份谎言。

于是这一层的任务可以写成一句话：**在构建期把类型固化成一份可执行、可校验、可跨进程传输的契约，并且让这份契约与运行时的真实形状不可能分叉。**

上游 `deepseek-harness` 的做法是把这个任务拆成四层：

| 层 | 包 | 职责 |
| --- | --- | --- |
| 分析 | `packages/typert/generator` | 读 TS 源码，抽成与编译器无关的模型 |
| 契约 | `packages/typert/protocol` | wire 契约的类型定义 |
| 运行时 | `packages/typert/registry` | 把生成物挂到服务上，管生命周期 |
| 装配 | `packages/typert/loader` | 发现包、导入产物、注册 |

这四层里，第一层最重（`generator/src/` 有一万一千行），第四层最巧（不到六百行，却管住了「产物坏了会怎样」）。

本文要回答的核心问题是：**这套设计在哪些地方选择了「宁可失败也不降级」，代价是什么，以及这些代价在什么时刻开始咬人。**

## 二、词汇：face、调用描述符、codec 与 lookup

face、调用描述符、codec、lookup 这四个词后面五篇都会用到；[术语表](/categories/deepseek-harness/glossary/)里有各自的完整写法。

| 词 | 一句话 |
| --- | --- |
| face | Host 与 Client 是两个独立编译的一侧；跨 face 的边只能来自显式导入 |
| 调用描述符 | 一个方法被开放之后本地反射出来的全部信息；它留在两端本地，不过 wire |
| codec | 一个边界值怎么被校验与转换的契约；只有 `strict` 与 `src-json` 两种形态 |
| lookup | Host 对象在 wire 上的一层身份；class 实例不会自动降级成 JSON |
| 降级 | 缺少某个可选能力时换一条更弱的路继续；wire 层一步不退 |

Typert 的词汇不多，但每一个都承载一个明确决定。

### 2.1 face：Host 与 Client 是两个独立程序

`TypertFace` 的取值范围是 `'host'` 与 `'client'`（`packages/typert/generator/src/model.ts:9`）。

face 不是「运行时角色」，而是**编译期的一道墙**。Host 与 Client 各自是一个独立的 TypeScript program，有各自的聚合 tsconfig（`tsconfig.host.json` 与 `tsconfig.client.json`）。

跨 face 的边只能来自**显式的导入或再导出**，不能靠「两边碰巧用了同一个类型名」来建立。模型里这类边被显式记成 `CrossFaceLink`（`packages/typert/generator/src/model.ts:177`），类型引用则被记成 `cross-face` 目标（`packages/typert/generator/src/model.ts:329`）：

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

![Host 与 Client 是两个独立的程序](figs/dsh-typert-faces.svg)

这个五分联合是整个模型的地基。**每一条类型引用都必须能落到这五种目标之一**，落不到就是分析失败。追不到显式 package import 的跨包引用会被直接拒绝：

```ts
// packages/typert/generator/src/analyzer.ts:2646
this.fail(site, `reference to ${symbol.name} crosses a package without an explicit package import`)
```

这条规则挡住的是一类很难查的故障：两个包各自定义了同名的 `Agent`，类型检查器在某个上下文里把它们混为一谈。显式 import 要求让编译器没有发挥空间。

### 2.2 模型：与编译器无关的那张图

`model.ts` 的模块头把这件事说死了：

> Compiler-independent Typert analysis model. TypeScript nodes and checker objects are extraction inputs only; emitters consume this graph.

模型的形状是三层：`WorkspaceModel` 装两个 face 与跨面链接；`FaceModel` 装这个 face 的包与类型图；`PackageModel` 装一个包的业务语义（服务、事件、引用对象、schema、调用）。

类型图是 `TypeGraph = { declarations, nodes }`（`packages/typert/generator/src/model.ts:440`）。节点是可辨识联合 `TypeNodeModel`，覆盖二十余种 kind：keyword、literal、union、intersection、array、tuple、object、function、constructor、indexed-access、conditional、infer、mapped、template-literal、import-type、predicate……

「与编译器无关」换来的是三样东西。

**第一，emitter 不用再懂 TypeScript。** `emitter.ts` 的模块头写着：

> It consumes only FaceModel and TypeGraph data; TypeScript compiler nodes are not part of this boundary.

**第二，图完整性由运行时断言保证。** `renderer.ts` 把图索引成 `Map` 之后，所有渲染都只走 id；id 解析不到就抛 `TypeGraphRenderError`（`packages/typert/generator/src/renderer.ts:21`）。图的坏掉不是「渲染出一堆怪东西」，而是立刻炸掉。

**第三，可以分批分析再合并。** `analyzeInBatches()` 用多个小 program 分别分析若干包，再靠稳定 id 合并成一张图（`packages/typert/generator/src/analyzer.ts:432`）。id 是位置派生的（`type:<file>:<line>:<col>#<ordinal>`）而不是内存地址派生的，所以跨批次引用能对上。

代价也是明摆着的：**模型是 TypeScript 类型语义的有损投影**。映射类型、条件类型在模型里被原样保留，但**没有求值语义**。所以 emitter 遇到投影不成 Zod 的 kind，一律失败：

```ts
// packages/typert/generator/src/emitter.ts:845
case 'this': return this.unsupported(node)
```

### 2.3 codec：两种校验强度

`TypertCodec`（`packages/typert/protocol/src/types.ts:341`）是个两态联合：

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

`strict` 携带 `typeSymbol` 与一个 `create()` 工厂——**结构级校验**，参数与结果逐字段验。`src-json` 只有一个 mode 字段，**没有任何 schema**，它只保证输入是 JSON 安全值。

这里有一处容易读反的地方，值得单独说：**生成器只产出 `strict`**。`src-json` 是运行时兜底路径的产物——Gateway 在找不到生成的 strict descriptor 时，从 `@Remote` 装饰器写在原型上的标记里读出一份弱描述。

![strict 与 src-json 两条通道](figs/dsh-typert-codec.svg)

运行时对这两者的态度也不同。注册表校验 strict codec 时要求有 `typeSymbol` 与 `create()`：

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

而 loader 侧的 manifest 校验**只接受 strict**——因为 `./typert` 产物本来就必须带结构，缺结构说明产物没生成对，不该进运行时。

### 2.4 lookup：Host 对象怎么变成 wire 身份

业务方法可以收 Host 的活对象，比如 `agent: Agent`。但 Agent 是个 class 实例，不是 JSON。

解法是一张声明合并的 map。业务包声明自己的映射：

```ts
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertLookupMap { agent: TypertLookup<Agent, AgentId> }
  interface TypertContextMap { agent: TypertContext<AgentId> }
}
```

`TypertLookup<Host, Wire>` 用两个 `unique symbol` 把 Host 类型与 wire 类型在类型层绑起来（`packages/typert/protocol/src/types.ts:16`），于是方法签名里的 `agent: Agent` 被自动投影成 wire 字段 `agentId`。

关键在**「自动」两个字**：业务方法写的是 `agent: Agent`，生成器把它换成 `agentId: AgentId`，而业务方法本身一个字都不用改。

## 三、它怎么工作：从 TS 源码到三套产物

### 3.1 分析：源码怎么变成模型

分析阶段由 `WorkspaceAnalyzer` 主导（`packages/typert/generator/src/analyzer.ts:330`）。这一章讲它吃什么、怎么吃。

#### 输入是两份聚合 tsconfig，不是目录

工作区根目录由 `findWorkspaceRoot` 定位：向上找同时含 `tsconfig.host.json` 与 `packages/` 的目录（`packages/typert/generator/src/workspace.ts:187`）。

包清单来自**聚合 tsconfig 的 `references`**，不是扫目录（`packages/typert/generator/src/analyzer.ts:540`）。`vendor/` 下的包默认跳过。

这里有个值得注意的细节：聚合 tsconfig 解析时**不展开 `include`**，用一个假的 `readDirectory: () => []` 顶掉（`packages/typert/generator/src/analyzer.ts:2871`）。因为聚合配置只关心 `options` 与 `references`，展开 include 只是白费力气。

#### 两条提取路径并存

分析器里有两条路径，这个分工是理解整套设计的关键。

**第一条：源码形态优先。** `convertType`（`packages/typert/generator/src/analyzer.ts:2471`）直接遍历作者写的 `ts.TypeNode`，把关键字、联合、交叉、数组、元组、映射类型、条件类型、infer、模板字面量类型、import type、谓词类型逐个转成模型节点。

作者写的泛型参数、映射修饰符、`-readonly`、键重映射，**原样保留，不求值**。

这一点很反直觉。类型检查器完全可以把 `Flags<T>` 求值成展开后的属性列表，但那样一来，生成出来的声明就与作者写的东西长得不一样了。保留源码形态，生成的 `.d.ts` 才与源文件对得上。

**第二条：checker 解析形态。** `resolvedRemoteCodecType`（`packages/typert/generator/src/analyzer.ts:1667`）只用于 **Remote 边界**，且只用于**生成运行时 codec**。

所以 `RemoteBoundaryModel` 有两个类型字段（`packages/typert/generator/src/model.ts:104`）：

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

`type` 是作者写的，喂给消费方声明；`codecType` 是 checker 求值后的，只用来生成 Zod。

为什么要两个？因为声明合并的映射类型与条件类型**必须经过完整 program 求值才能验证**。让 emitter 学会 TypeScript 的类型求值器是不现实的；让 checker 求值一次然后把结果交给 emitter，是更省事的分工。

#### id 是位置派生的，不是内存地址

两个 id 体系：

- `TypeNodeId` = `type:<file>:<line>:<col>#<ordinal>`，图内局部 id（`packages/typert/generator/src/analyzer.ts:2793`）
- `SymbolId` = `<package>:<file>#<SymbolName>`，工作区级稳定 id（`packages/typert/generator/src/analyzer.ts:2767`）

声明合并的符号靠 `checker.getMergedSymbol` 归一（`packages/typert/generator/src/analyzer.ts:2759`）。

「位置派生」这个选择直接支撑了分批分析：id 跨批次稳定，图才能合。

#### check 模式与 write 模式

`AnalysisMode` 有两个值（`packages/typert/generator/src/analyzer.ts:64`）：

- `'check'`（默认）：公开成员缺类型注解 → **直接失败**
- `'write'`：用 `checker.typeToTypeNode` 反推注解，把 `: <text>` 插进源文件，抛 `SourceEditQueued` 终止本轮

上层捕获后写盘、失效缓存，**再跑一轮**（`packages/typert/generator/src/analyzer.ts:406`）。

代价是：**一轮只能改一处**。第一个撞上的缺失注解就中止整轮。N 处缺失要 N+1 次完整分析，最后还得切回 check 模式重跑一次收尾。

![分析与发射的两条路径](figs/dsh-typert-pipeline.svg)

### 3.2 产物：模型怎么写出来

模型出来之后，`FaceModelEmitter`（`packages/typert/generator/src/emitter.ts:90`）把它变成三套产物。

#### 每包三套文件

| 导出子路径 | 文件 | 内容 |
| --- | --- | --- |
| `./typert` | `lib/typert.host.js` + `.d.ts` | `TYPERT` 清单：服务键、事件、引用对象、schema 工厂、调用描述符 |
| `./client/typert` | `lib/typert.client.js` + `.d.ts` | 同上，`face: 'client'` |
| `./remote` | `lib/typert.remote-client.js` + `.d.ts` + `.d.ts.map` | `TYPERT_REMOTE`：消费方声明 |

`./remote` 只在 **host face 且该包有 Remote 方法**时才产出：

```ts
// packages/typert/generator/src/emitter.ts:125
...(this.face.face === 'host' && packageModel.invocations.length > 0
```

这一点与直觉相反：**`./remote` 是 Host 侧产出的，给消费方用**，不是消费方自己生成的。Host 包必须在 `package.json` 里同时导出 `./remote` 并在 `files` 里列出那三个文件（`packages/typert/generator/src/workspace.ts:141`）。

`./remote` 的 `.d.ts` 带 sourcemap，位置回指 Host 的 `.ts`（`packages/typert/generator/src/emitter.ts:470`）。所以「从 Remote 方法跳到 Host 实现」是可导航的——生成器特意为此多产一个 `.map` 文件。

#### 三种产物分工

`./typert` 与 `./client/typert` 是**反射**：这是 `ctx.typert.register()` 消费的东西。

`./remote` 是**消费方声明**：它通过模块增强把生成的 map 合并进协议包（`packages/typert/generator/src/emitter.ts:403`），所以消费方的 TypeScript 能直接拿到 `ctx.remote` 上每个方法的精确签名。

**同一个 Host 方法，Host 侧看到的是 descriptor，消费方看到的是签名**。前者给运行时用，后者给编译期用。

#### emitter 与 renderer 的分工

`renderer.ts` 负责**把模型节点渲染成 TypeScript 源码文本**；`emitter.ts` 负责**组装产物**——决定导什么、写什么 import、把 schema 工厂拼成 Zod 表达式、把 descriptor 拼成 JS 字面量。

Zod 投影逻辑集中在 `SchemaEmitter`（`packages/typert/generator/src/emitter.ts:704`），字节处理集中在 `ResultEncoderEmitter`（`packages/typert/generator/src/emitter.ts:592`）。

严格 codec 的形状是固定的（`packages/typert/generator/src/emitter.ts:1154`）：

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

#### 字节：不是 JSON 的那一小块

二元结果的处理被单独拎出来。strict codec 可以带 `encode` 与 `decode`：

- `encode(value, writeBytes)` 把含 `Uint8Array` 的子树投影成 JSON 元数据，同时把字节视图记到一条**相对路径**上
- `decode(value)` 递归校验，把字节还原成原生视图

协议侧对应 `RemoteDecoded`（`packages/typert/protocol/src/types.ts:336`）：

```ts
export type RemoteDecoded<Value> = Value extends Uint8Array ? Uint8Array<ArrayBuffer>
  : Value extends string | number | boolean | bigint | symbol ? Value
    : Value extends object ? { [Key in keyof Value]: RemoteDecoded<Value[Key]> } : Value
```

这个条件类型做的是**递归收窄**：字节视图的底层缓冲区被限定为 `ArrayBuffer`（而不是 `ArrayBufferLike`），其余类型逐字段往下走。

纯 JSON 结果不需要字节识别，也不需要 Client 侧解码。


## 四、哪些地方故意不降级：Remote 边界、lookup 声明与产物归属

### 4.1 五处不肯退让的地方

这一章是这一篇最要紧的部分。Typert 的代码里有大量「宁可失败」的判断，它们不是保守，是**有具体攻击面要挡**。

#### Remote 边界的形状检查

Remote 参数与结果必须是 JSON 能表达的东西。以下都被拒绝：

| 拒绝的东西 | 位置 |
| --- | --- |
| `any` / `unknown` | `packages/typert/generator/src/analyzer.ts:1875` |
| bigint / symbol | `packages/typert/generator/src/analyzer.ts:1878` |
| class 实例 | `packages/typert/generator/src/analyzer.ts:1910` |
| 可调用 / 可构造值 | `packages/typert/generator/src/analyzer.ts:1913` |
| symbol 键的属性 | `packages/typert/generator/src/analyzer.ts:1943` |
| 未解析的类型参数 | `packages/typert/generator/src/analyzer.ts:1772` |

class 实例是最要紧的一条。一个 class 参数必须有对应的 lookup 条目：

```ts
// packages/typert/generator/src/analyzer.ts:1198
this.fail(parameter, `non-JSON class parameter ${hostSymbol.name} requires a TypertLookupMap entry`)
```

**不自动降级成 JSON 序列化。** 因为 class 实例序列化出去就丢掉了原型，客户端拿到的只是一个形状相同的普通对象——而 Host 侧会按 class 假设来用它。

#### lookup 声明为什么在卸载后仍然保留

这是整套设计里最值得单独讲的一条。

`LookupStore` 有两个 map：`providers`（活的 provider）与 `definitions`（声明）。dispose 时**只删 provider，不删 definition**：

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

同一个 key 在注册表生命周期内改 wire 声明，会被直接拒绝：

```ts
// packages/typert/registry/src/service.ts:311
throw new Error(`typert: lookup "${key}" changed its wire declaration during this registry lifetime`)
```

上游中文文档把理由写得很直接：

> lookup 的 resolver 卸载后，注册表仍会保留其 wire 声明。因此 SRC 发现过程会继续把该参数归类为 lookup，并因不可用而失败，而不会把 wire 值当作普通业务对象接受。

![lookup 的声明与 provider 存活期错位](figs/dsh-typert-lookup.svg)

**声明是「这个字段永远是一个 lookup identity」的持久事实，不是「现在有人能解析它」的临时状态。**

如果卸载时把声明一并抹掉，SRC 弱解析就会把 `agentId: "xxx"` 当成一个普通字符串业务对象接受——一个静默的类型混淆，而且很可能连着一条越权路径。宁可让调用失败，也不让类型混淆悄悄发生。

对照之下，**Context 声明没有这层保留**。`ContextStore` 没有 definitions map，Host adapter 一卸载，`getHost(key)` 直接返回 `undefined`。因为 Context 的 wire identity 由 Host adapter 自己拥有，不存在「声明存活期与 provider 存活期错位」的问题。

#### 工具 schema：唯一一处诚实的降级

`projectToolSchema`（`packages/typert/generator/src/tool-schema.ts:34`）投影到的是 harness 工具 schema 的**子集**。它有一串自己的限制：

- 递归类型不支持
- 继承不支持
- 联合分支必须可证不相交——判据是「两侧都有一个 required 字段，且该字段在两边都是字面量且值不重叠」（`packages/typert/generator/src/tool-schema.ts:138`）

这意味着 `string | number` 会失败（没有判别字段），`{kind:'a'} | {kind:'b'}` 才过。

有意思的是**唯一的降级点**。工具 schema 投影失败时，emitter 捕获 `ToolSchemaError`，写出一个 `jsonSchemaError: "<消息>"` 字段，而不是写一个更宽松的 schema（`packages/typert/generator/src/emitter.ts:569`）。

上游文档确认了这一条：

> 缺少文档或不支持可选的 JSON Schema 投影，不会使普通方法失效。

**wire 层的 strict codec 一步不退，只有可选的 JSON-Schema 便利视图允许缺席。** 这是「不降级」原则的一个精确边界：降级只发生在非必需的地方。

#### 产物怎么进到运行时

生成物不是自己会跑的。loader 负责发现、导入、校验、注册。

![产物到运行时的四步](figs/dsh-typert-runtime.svg)

四步里有三道闸门，每一道的失败方式都不同。

**第一道是发现。** loader 订阅 Cordis 的 `internal/plugin` 事件，把 fiber 的 entry 名标脏，微任务里 flush 增量对账（`packages/typert/loader/src/index.ts:476`）。激活阶段用当前所有 entry 填同一个脏集合。

**第二道是 manifest 校验。** `validateTypertManifest` 在产物进入类型化注册表前逐字段检查（`packages/typert/loader/src/index.ts:90`）：包名要对、face 必须是 `host`、schema 必须带 `create()` 工厂、wire 字段不能重复、lookup 参数唯一、scope 必须选中它唯一的 lookup 参数、codec 必须是 strict。

**第三道是注册。** `ctx.typert.register()` 是原子的：重复的 package-face、schema key、invocation id 或 endpoint 都会**整批拒绝**，此时任何状态都没有改变（`packages/typert/registry/src/service.ts:568`）。

这里有一处「静默与响亮」的刻意区分：

- 从 Loader entry **发现**的坏包 → 静默跳过。它可能根本不是 typert 贡献者，没导出 `./typert` 是正常的
- 从 `config.packages` **显式声明**的坏包 → 响亮失败。你说了它有，它就必须能用

稳态下单个坏包只记日志；**激活期**的失败会聚合成一个 `AggregateError` 抛出，让 loader fiber 整体 FAILED（`packages/typert/loader/src/index.ts:494`）。

:::key
「没导出 `./typert` 的包」与「导出了但产物坏了的包」是两种完全不同的故障。

前者是常态——工作区里绝大多数包跟 typert 无关——所以必须静默。后者是异常——声明了就有责任——所以必须响亮。把两者混成「一律跳过」会让产物问题永远发现不了；混成「一律失败」会让整个工作区起不来。
:::

#### 工具 schema 的两个静默点

有两个地方是静默的，值得单独点出来。

**symbol 计算键被静默丢弃**（`packages/typert/generator/src/tool-schema.ts:86` 直接 `continue`），因为 symbol 键在 JSON 里本来就不存在。而 **dynamic 计算键直接失败**（`packages/typert/generator/src/tool-schema.ts:96`）。

**`JsonValue` 会塌缩成空 schema `{}`**（`packages/typert/generator/src/tool-schema.ts:41`），进而使整个联合塌缩为 `{}`——也就是完全放弃约束。这在「工具 schema 只是给模型看的提示」的前提下可接受，但要知道它存在。


## 五、代价：构建期的增量与残留

### 5.1 九笔账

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

#### 缓存契约是隐含的

`WorkspaceCaches`（`packages/typert/generator/src/analyzer.ts:234`）缓存四样东西：解析过的 tsconfig、注册表清单、聚合配置、每个 face 一个的 compiler host。

`invalidate(file)` 只清被改过的那一个文件。但契约写得很明确：

> Callers that mutate workspace files between analyses must start from a fresh instance.

**只有 write 模式的源码编辑会自动失效。** 外部改了文件却不换 `WorkspaceCaches` 实例，分析器会读到旧内容。

:::warn
这条契约是隐含的，没有任何运行时检查能发现你违反了它。

分析器读到旧内容时不会报错——它会照着旧内容生成一份**看起来完全正常**的产物。构建不失败，测试也可能过，只是产物对应的是上一版源码。

所以「改了文件就重跑一次分析」这件事，靠的是调用方自觉。`WorkspaceTypertGenerator` 内部持有一个长生命周期的 `caches`（`packages/typert/generator/src/workspace.ts:41`），长驻进程里的工具最容易踩到。
:::

再叠加 per-face host 的 first-call-wins：**同一个 face 第二次分析会沿用第一次的 compiler options**。这两条叠在一起，是这一层最容易中招的坑。

#### 旧产物残留是一条真实路径

分三种情况：

1. **方法还在，只是签名改了** → 产物被覆盖，没问题
2. **Host 包的所有 `@Remote` 都被删了** → 主动 `rmSync` 掉三个 `typert.remote-client.*` 文件（`packages/typert/generator/src/artifact-files.ts:43`），这一条是特意做的
3. **包整体不再有 Typert 面** → 该包不产生任何 artifact，**旧的 `lib/typert.host.js` 留在盘上**，而 `package.json` 里的 `./typert` 导出还在。loader 只看 `exports` 字段决定要不要加载，**不检查新鲜度**——它会把一份陈旧清单注册进去

:::note
第三种情况是这三条里唯一**不报错**的。

前两种要么产物被覆盖、要么远程文件被删掉，磁盘状态和源码是一致的。第三种不是：磁盘上有一份描述着旧方法集的清单，而源码里那些方法已经不存在了。

注册表不会发现这件事——它只校验结构，不校验新鲜度。真正发现它的是下一次调用：客户端按新方法名发请求，网关按陈旧清单认 endpoint，认不到。
:::

#### 写入不是原子的

`artifact-files.ts` 的注释明说：

> Files are written one by one, so a failed write can leave this package's outputs partially replaced.

没有临时文件加 rename 的保护。写一半失败，磁盘上就是一份新旧混合的产物。


## 六、怎么验证：构建期与运行期两段

这一层不跑在运行时，但它的失败是运行时的失败。所以验证要分成两段：构建期的行为，和产物的运行期表现。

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

验证顺序：先验**构建期的拒绝路径**（前六条），再验**产物的运行期表现**（后六条），最后验**残留**（第 11 条）。构建期拒绝路径坏了一定是实现 bug；运行期表现坏了一半是边界条件；残留那条最阴——它不报错，只是注册了一份陈旧的清单。

## 七、还能接什么：Typert 与上游其它部分的关系

### 7.1 Typert 在四层里的位置

Typert 不是孤岛。第 17 篇讲的那条链路，四层里占了三层。

#### 与 Gateway 的接口

`InvocationDescriptor` 是**本地反射信息，不是 wire message**。上游文档写得很清楚：

> `InvocationDescriptor` 是本地反射信息，不是 wire message。Host 与消费方构建会生成彼此对应的 descriptor；请求只发送 endpoint 与具名 `args`。

所以真正的 wire 契约只有两样东西：一个 endpoint 字符串，和一个必须与 descriptor 精确同形的具名 args 对象。

Gateway 拿到请求后按 descriptor 反查、校验、解析 lookup 与 Context，然后调真实服务。第 17 篇讲的「认领 endpoint」那一步，认的就是 descriptor 里的 `namespace` 与 `method`（`packages/typert/registry/src/service.ts:71`）。

#### 与 Cordis 的接口

生成器通过扫描源码里的 `declare module '@deepseek-ai/cordis'` 块发现服务与事件（`packages/typert/generator/src/analyzer.ts:741`）。

这是**源码约定**，不是目录约定。`package.json#exports` 划定所有跨包公开边界——它是公开 API 面的唯一事实源。

Cordis 侧的接口在第 01 篇讲过：服务三角色、可回滚注册。Typert 的注册表完全是这套机制的直接应用——每次注册都是一个 `ctx.effect`，disposer 精确撤销这一份贡献。

#### 与客户端生成的关系

`packages/typert/generator/src/cordis-catalog.ts` 有一千一百多行，专门做**Cordis 目录投影**——把仓库的 Cordis API 表面投影成一份目录。

这里有一条边界写得很明确：由仓库持有的类型链接、基础类型分类与继承的 Cordis 条目**仍在仓库脚本里，由调用方显式传入**，生成器包只包含投影机制，不隐式复制仓库的文档分类体系。

**生成器是一个通用工具，不绑定本仓库的 API 分类。**

### 7.2 这条流水线还能接什么

#### 生成器不止产 Remote

`./typert` 产物里除了调用描述符，还有：服务键、事件签名、引用对象（`@typert object` 标记的）、Zod schema 工厂（`@typert schema` 标记的）。

所以同一套流水线能同时服务「Host 侧的运行时反射」和「跨进程的强类型调用」两种需求。

#### 四种生成入口

| 入口 | 用途 |
| --- | --- |
| `WorkspaceAnalyzer` | 只分析，不产出。给工具与静态检查用 |
| `WorkspaceTypertGenerator` | 工作区级生成，逐包产出 |
| `typertPlugin()` | tsdown 打包插件，打包时生成 |
| `writeWorkspaceArtifacts()` | 不经打包器直接写盘 |

`analyzeInBatches()` 让大批量包的生成走有界的 compiler program，模型形状保持一致。

#### 不经打包器的那条路

仓库自己用的就是 `scripts/generate-typert.ts`——在包编译之前生成产物，这样生成的声明可以与包编译并行。

这条路与 `typertPlugin()` 产出的字节相同。

#### 可选扩展点

| 扩展点 | 接什么 |
| --- | --- |
| `@typert schema` | 把一个类型标成 Zod 校验根 |
| `@typert object` | 把一个 class 标成引用传递对象 |
| `TypertLookupMap` | 声明一种 Host 对象 ↔ wire 身份的映射 |
| `TypertContextMap` | 声明一种作用域 Context ↔ wire 身份的映射 |
| `TypertResourceMap` | 声明一种资源种类及其身份类型 |
| `ctx.typert.register()` | 手工注册贡献，给不用 `./typert` 产物的场景 |

`TypertResourceMap` 值得单说。资源种类与它的身份类型都由拥有身份类型的包声明（`packages/typert/protocol/src/types.ts:57`），第 17 篇讲的访问控制就是靠它推导出来的——「这次调用碰了哪些资源」是从声明里算出来的，不是每个方法手写一遍。


## 自检清单

- [ ] 你的跨进程接口，类型是编译期固化的，还是运行时问出来的？
- [ ] 运行时推导的类型，出错时是「拒绝」还是「降级成通用 JSON」？
- [ ] 一个 class 实例要过边界时，你给它配了显式身份，还是顺手 JSON 序列化了？
- [ ] 身份解析器卸载之后，那条「这是身份不是普通值」的声明还在吗？
- [ ] 你的类型描述与源码会不会分叉？谁来发现分叉？
- [ ] 生成产物写盘是原子的吗？写一半失败会留下什么？
- [ ] 产物过期了会被发现吗，还是照旧加载？
- [ ] 你的校验器有多强——结构级，还是只保证 JSON 安全？
- [ ] 有一个可选的便利视图投影不出来时，你是写个更宽松的版本，还是老实记下失败？
- [ ] 你的生成流水线缓存了类型信息？外部改了文件，它知道吗？

## 小结

这一层做的就两件事：**在构建期把 TypeScript 类型固化成可执行、可校验、可跨进程传输的契约**，以及**在运行期守住这份契约与真实形状不分叉**。

最值得学的地方是**「宁可失败也不降级」的精确边界**。这套代码在绝大多数地方选择硬失败——非 JSON 边界拒绝、跨包引用必须显式、Zod 投影不出来就报错。但它留了一个精确的口子：工具 JSON Schema 这个**可选的便利视图**投影失败时，写下 `jsonSchemaError` 而不是更宽松的 schema。跨进程传的那份契约始终是 strict 的，降级轮不到它。

这个原则的可迁移之处在于它给「降级」划了判据：**降级只允许发生在非必需的地方，且必须留痕**。降级到更弱但仍然有效的实现是一回事，降级到「看起来能用但语义变了」是另一回事——后者在这套代码里一律被当作失败。

最贵的地方在**构建期的增量与残留**。生成器不在运行时，但它的每一次失败都在运行期兑现；缓存契约是隐含的，per-face host 是 first-call-wins，产物写入不是原子的，而一个退出 Typert 面的包会留下陈旧产物并被照旧加载。这些代价在顺利时完全看不出来，只有在一次构建中断、一次热插拔、一次删光装饰器之后才现形——而现形的时候，注册表里已经挂了一份没人认识的清单。

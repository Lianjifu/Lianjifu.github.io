---
title: 配置装配与运行时拓扑
desc: DeepSeek Harness 源码手记第 02 篇：profile、bundle、patch 三层词汇，行模型与补丁结算规则，启动时序、错误归因与热重载回滚。
date: 2026-12-11
section: 源码手记
slug: boot-composition
---

> **接哪条线**：第 01 篇给了插件这套积木——ctx 代理、服务、可回滚注册、epoch、作用域。这一篇讲这些积木怎么被装配成一台能启动的运行时：配置树怎么算出来，补丁按什么规则结算，热重载失败时整棵树怎么退回去。
>
> **读完能回答**：一份配置怎么变成一棵运行时拓扑图，四层补丁摊平之后谁说了算；行模型的六个字段各管一件事，`disabled` 为什么要每次挂载决策都重新求值；一行配置变成一个 fiber 要过哪三道关，热重载失败时整棵树怎么退回去。
>
> **下一篇**：第 03 篇讲状态。装配讲完，接下来要回答的是那些发生过的事存在哪一份数据里，以及谁能改它、谁只能读它。

## 一、这一层解决什么问题：拓扑是算出来的，不是写死的

源码手记系列的第二篇。上一篇讲的是内核怎么提供「注册可回滚、实现可替换、依赖可推导」这三件事；这一篇讲这些机制落到一台具体机器上是什么样子。

`dsh` 的命令行只接受一个名字：`dsh --profile web`、`dsh headless`、`dsh sdk`。名字背后是一整套组合——哪些插件、哪些配置、哪些行级覆盖——运行时拓扑全靠启动时算出来。

算出来的东西有四层，从下到上：**profile 的有序 bundle** → **profile 自己的补丁** → **home 的补丁** → **命令行 `--patch` 覆盖层**。

![从一个 profile 名到一棵插件树](figs/dsh-profile-tree.svg)

这个选择解决了一个具体问题：同一个产品要同时跑成 Web 服务、一次性命令行、SDK 服务器、自动化用的 ACP 服务，外加一个刻意做小的 SDK 最小集。如果拓扑写死在代码里，这五种形态就要五份代码；如果拓扑写死在配置里，它就变成「一份配置 + 五处覆盖」。

代价是配置层成了新的故障面。补丁写错不会编译报错，只会在启动时抛出一串带来源标注的警告——排查这些警告需要知道刚才那棵树是怎么算出来的。

## 二、词汇：装配这一层的四个词

这一层反复出现四个词。完整定义在[术语表](/categories/deepseek-harness/glossary/)，这里各压成一句。

| 词 | 一句话 |
| --- | --- |
| profile | 一次运行的命名组合，指向一份有序的 bundle 列表 |
| bundle | 行与代码的发行单位；配置行与它挂载的代码绑在同一个包里 |
| patch | 行级覆盖；带 id 的补丁整块替换目标行的 config |
| 行模型 | 配置解析出来的一行；六个字段，装配才有副作用 |

第三章按「装配 → 结算 → 启动 → 热重载」的顺序走一遍。

## 三、它怎么工作：从一行配置到一棵插件树

### 3.1 三个装配词汇：profile、bundle、patch

#### profile：一次运行的命名组合

**profile** 是 Harness home 里的一个目录（`$DSH_HOME/profiles/<name>`，常量在 `packages/boot/app-boot/src/profile.ts:40`），里面装三样东西：有序的 bundle 列表、自己安装的插件依赖、以及一份 `cordis.patch.yml`。目录的语义写在源码注释里（`packages/boot/app-boot/src/profile.ts:5`）：

> A profile is a directory under `$DSH_HOME/profiles/<name>` holding a …

具体到文件：`package.json` 里用 `dsh.profile.bundles` 列出有序 bundle，`cordis.patch.yml` 是这一份 profile 专属的补丁层，`pnpm-workspace.yaml` 决定自己的依赖怎么装——源码注释里特别提示「设置从 pnpm-workspace.yaml 读，不是 .npmrc」（`packages/boot/app-boot/src/profile.ts:212`）。三份文件各管一层：装什么、按什么顺序叠、怎么改。

profile 的运行时上下文是一份 `ProfileContext`（`packages/boot/app-boot/src/profile-context.ts:15`），里面装着 home 路径、补丁路径、overlay 路径这些位置信息。它是宿主与插件树之间的唯一接口。

出厂模板有五个（`packages/util/official-bundles/src/bundles.ts:11`）：`web`、`headless`、`sdk`、`acp` 都是「`dsh-base` 打底 + 各自的应用 bundle」；`sdk-minimal` 是唯一例外，一个 bundle 自己拥有整棵显式 SDK 树，**不套 `dsh-base`**。

| profile | 组成 | 形态 | 配置热重载 |
| --- | --- | --- | --- |
| web | `dsh-base` + `dsh-web-app` | 浏览器 UI + 本地服务 | 开 |
| headless | `dsh-base` + `dsh-headless` | 一次性跑完就退出的命令 | 关 |
| sdk | `dsh-base` + `dsh-sdk-app` | JSON-RPC 服务器，给 SDK 调用 | 关 |
| sdk-minimal | 单一自足 bundle | 显式声明的最小 SDK 树 | 不挂 |
| acp | `dsh-base` + `dsh-acp-app` | 自动化用的 ACP 服务器 | 关 |

这张表能看出取舍：**只有 Web 形态开着配置热重载**，因为它是唯一面向人、配置改得频繁的形态。其它形态要么一次跑完，要么由外部程序驱动，改配置的下一次运行自然就生效了。

#### bundle：行与代码的发行单位

**bundle** 是一份 Cordis 配置行加上它挂载的代码的发行格式。它在自己的 `package.json` 里声明自己是谁（`packages/util/package-manifest/src/types.ts:71` 的 `DshBundleManifest`）：

```json
{
  "name": "@deepseek-ai/dsh-base",
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

`dsh.bundle` 指向补丁文件（可以是多个文件的有序数组），`dsh.profile` 则列出这个 profile 要叠哪些 bundle。

bundle 的意义在于**行与代码一起发**。配置行说「我要挂这个插件」，代码说「这个插件是哪个包」。两者分开发就会出现版本错配——配置指向的包和实际安装的包不是同一个。bundle 把两者绑死在一个 npm 包里。

#### patch：行级覆盖

**patch** 是一份 YAML 补丁，作用于「行」。它有两个动作：`insert`（追加新行）与「按 id 替换整块 config」。第三篇讲的工具、模型这些插件，多数就是以 patch 的形式被 bundle 引入的。

三个词汇的分工可以这样记：

| 词汇 | 它是什么 | 谁改它 | 改完要不要重启 |
| --- | --- | --- | --- |
| profile | 一次运行的命名组合，指向有序 bundle 列表 | 用户选 `--profile` | 要 |
| bundle | 行与代码的发行单位，一个 npm 包 | 插件作者发布 | 要 |
| patch | 行级覆盖，替换某一行的整块 config | 用户或插件管理器 | 配置类可热重载 |

### 3.2 行模型：六个字段各管一件事

配置树的基本单位是**行**（entry）。一行由六个字段定义（`vendor/loader/src/config/entry.ts:10` 的 `EntryOptions`）：`id`、`name`、`config`、`group`、`disabled`、`inject`。

**id 是行在树里的稳定身份**，所有补丁都靠 id 定位目标。**name 是它挂载的包名**。**config 是传给这个插件的配置**，可以是一段任意结构，由插件自己的 `Config` schema 校验。

**disabled 决定这一行这次是否挂载**，而且它可以在每次挂载决策时求值——表达式写在 YAML 里，运行时算。**inject 声明这一行依赖哪些服务**，这正是上一篇说的 epoch 推导的输入。

`disabled` 的求值规则值得单独看一眼（`vendor/loader/src/config/entry.ts:105`）：

```ts
private _resolveDisabled(options: EntryOptions): boolean {
  return isJsExpr(options.disabled)
    ? Boolean(this.evaluate(options.disabled.__jsExpr))
    : Boolean(options.disabled)
}
```

`!!js` 表达式在**加载器上下文**里求值，原始节点保留在 options 里，所以写回配置时还是原来的表达式形态（`vendor/include/src/index.ts:46`）。这意味着 `disabled: !!js "!ctx.get('profileContext')"` 这类写法**每次挂载决策都会重新算一次**——同一个 profile 在不同环境下，某一行的启用状态可以不同。

这是配置层少有的「可编程」能力，也是它最容易出岔子的地方：表达式的求值环境是加载器上下文，不是插件自己的上下文。

| 字段 | 作用 | 配错的后果 |
| --- | --- | --- |
| `id` | 补丁的定位键 | 补丁静默找不到目标，或误伤别的行 |
| `name` | 挂哪个包 | 导入失败，报错发生在启动最早期 |
| `config` | 传给插件的配置 | schema 校验不过，插件不启动 |
| `group` | 带一组子行 | 组内子行一起挂载或一起撤销 |
| `disabled` | 本次是否挂载 | 表达式求值环境不对时行为诡异 |
| `inject` | 依赖哪些服务 | 依赖没齐时行停在未激活，不报错 |

行还可以是**组**：一个 group 行不带包名，只带一组子行。组是「把若干行绑成一个单元」的手段，用在两处：一是 `isolate` 隔离域——把一个 provider 和它的消费者放进同一个域，它们才看得见彼此；二是 agent preset——一整套工具与策略的整体替换。

:::note
「组」这个概念容易被当成纯粹的 YAML 便利，其实它是**隔离域的载体**。一个 provider 放在哪个域，决定了谁能拿到它；消费者和 provider 不在同一个域，查找会直接失败。这比「服务名冲突时谁覆盖谁」的旧思路更严格，也更难配错——配错时报的是找不到服务，而不是悄悄拿到别人的实现。
:::

行的更新也不是全量重挂。`Entry.update()`（`vendor/loader/src/config/entry.ts:138`）对比新旧选项：**只有 volatile 字段变了才原地提交引用，不重挂载**；其余情况走重新解析依赖加 `fiber.update(config)`。这条区分很关键——「引用变了但对象没变」的字段（比如一个服务句柄）如果每次都重挂载，插件会被反复重启。

### 3.3 补丁怎么结算：整块替换，摊平计算，后写入者胜

补丁的选项很克制（`vendor/include/src/patch.ts:5`）：`id`、`insert`、`name`、`config`、`group`、`disabled`、`inject`。没有「合并」这个概念。

结算规则三条（`vendor/include/src/patch.ts:136`）：

**一，`insert` 追加新行。** 把新行追加到目标组的 `config` 数组末尾；目标不存在或不是组就跳过并告警。

**二，带 id 的补丁替换整块 config，不做深合并。** 命中的行的 `config` 被整体换掉；`name` 与目标不符则跳过并告警。

**三，组的子行跟着换。** 如果目标是组且补丁给了 `config`，旧的子行先 unmount，新的子行带着补丁自带的 id 重新挂载。

真正决定结果的不是「层」，而是**计算方式**。四层补丁先摊平，再一次性结算（`packages/boot/app-boot/src/profile.ts:857`）：

```ts
export function composeEntries(layers, warn = () => {}) {
  const flat = structuredClone(layers.flat())
  return applyEntryPatches([], flat, (message, ...args) => {...}).data
}
```

摊平的顺序来自 `readProfilePatches()`（`packages/boot/app-boot/src/profile-context.ts:75`）：profile 的有序 bundle → profile 自己的补丁 → home 的补丁 → `--patch` 覆盖层（按命令行顺序），最后追加一层遥测禁用补丁。

![patch 的四层叠加与最终行树](figs/dsh-patch-layers.svg)

告警也有讲究：`patch insert: entry %C not found`、`patch: name mismatch for %C` 这类消息都带着目标 id 和期望值（`vendor/include/src/patch.ts:136`）。**补丁写错时是有明确提示的**，不会静默失效——前提是你没把告警淹在一堆日志里。

:::warn
摊平计算有两个反直觉的后果。第一，**「用户层压过 bundle 层」不是一条通则**——真正的规则是「同一条 id 上谁最后写」，而 home 的补丁排在 profile 的补丁之后，优先级反而比 profile 高。第二，**「替换整块 config」意味着你改一个开关就得重写那一行的完整配置**，漏掉一个字段等于把它重置成默认值。写补丁时按「整行替换」而不是「改一个键」来想，能避开大部分事故。
:::

结算完成之后，配置树就定了。启动时它被转成运行时拓扑：每一行挂成一个 fiber，fiber 之间的依赖关系来自各行的 `inject`。

:::key
这一层最值得记住的其实只有一句：**层没有意义，只有「谁最后写」有意义**。四层补丁摊平之后逐行结算，同一个 id 上最后落笔的那份赢。把补丁当成「叠在一起的覆盖层」来想，就会得出错误的优先级预期；把它当成「一次函数调用，参数是行配置」来想，就对了。
:::

### 3.4 根配置恒为空列表

有一件事反直觉到值得单独讲：**profile 目录里的根配置文件内容固定是空列表 `[]`**，而且每次启动都被强制重写（`apps/cli/src/profile-boot.ts:178`）。

原因在源码注释里：Loader 的 tree write-back 会把已组合的行烘焙回配置文件。如果根配置留着上次的内容，每次启动都会把各 bundle 的行**再插一遍**——插件重复挂载，或者 id 冲突。

所以整棵树完全由补丁拼出来，没有任何「出厂默认值」需要维护。这带来两个后果：好的一面是，用户改过的配置不会被框架悄悄覆盖；坏的一面是，**想知道系统当前长什么样，只能问运行时，不能看文件**。

`dsh --profile web --dump-config` 就是为此存在的。它用**和启动完全相同的**补丁计算函数合成，只是不启动任何插件，然后按层做前缀 diff，给每段连续行标出来源（`packages/boot/app-boot/src/index.ts:720` 的 `groupedDump`）。于是「我这一行配置到底被谁改过」有了确定答案。`--dump-default-config` 只出 bundle 层、连用户层的文件都不解析——那是用户补丁写坏时的抢救诊断。

读这份 dump 的顺序建议是这样：**先看每段行前面的来源注释，再看行本身的 id，最后才看 config**。反过来读——先读 config 再去找它从哪来——多数时候会卡在某个字段为什么是这个值上，因为字段值里已经混进了四层覆盖的结果。

### 3.5 启动时序：从命令行到服务就位

启动的主体是 `boot()`（`packages/boot/app-boot/src/index.ts:1353`），顺序固定：

![一次启动：从命令行到服务就位](figs/dsh-boot-sequence.svg)

**一，建上下文。** `new Context()`，另外建一个 `diagnostics` 上下文收集启动期的 warn 与 error——它必须活到根 dispose 之后，否则异步清理阶段的错误会丢。

**二，宿主前置。** 设置 `ctx.baseUrl`，`ctx.provide('dshHomePath')`、`ctx.provide('dshPath')`，挂上 Loader 插件，然后调用宿主给的 `prepare` 钩子。CLI 在这个钩子里注入 `profileContext`、插件包信息、命令行参数和启动环境快照。

**三，挂根 Include。** `mountRootInclude()` 把根配置行连同四层补丁一起挂上去。

**四，等就绪。** `await ctx.get('loader')?.await()`，等整棵树稳定。

**五，审计。** `auditStartupEntries()` 复查每一条必需的行是否真的活着。

这七步在 `boot()` 里是一条直线。下面的交互台把每一步对应的实现摆出来——**点任意一步，左边换成那一步的代码**；排查启动失败时，从它停在哪一步往回找最省事。

<div class="dsh-lab" id="dsh-lab-boot">
<div class="dsh-lab-head"><b>一次启动的七个环节</b><span>点节点，左边换成这一步的实现</span><button class="dsh-lab-play" type="button" data-paused="0">暂停动画</button></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="read">
<div class="dsh-code-head"><span>1 读 profile · 安装锚点</span><em>profile.ts:415</em></div>
<pre><code>// packages/boot/app-boot/src/profile.ts:415
export async function createRuntimeResolution(
  options: RuntimeResolutionOptions,
): Promise&lt;ProfileRuntimeResolution&gt; {
  const { installAnchor, profile } = options
  ...
}</code></pre>
<p class="dsh-code-note">解析结果是一份不可变的运行时清单，不写盘。</p>
</div>
<div class="dsh-code-panel" data-code="flat">
<div class="dsh-code-head"><span>2 摊平四层补丁 · 一次结算</span><em>profile.ts:857</em></div>
<pre><code>// packages/boot/app-boot/src/profile.ts:857
export function composeEntries(
  layers: readonly PatchOptions[][],
): EntryOptions[] {
  const flat = layers.flat()
  return applyEntryPatches(
    [], structuredClone(flat), warn).data
}</code></pre>
<p class="dsh-code-note">四层补丁摊平后一次结算，不是逐层叠加。</p>
</div>
<div class="dsh-code-panel" data-code="rows">
<div class="dsh-code-head"><span>3 结算成行 · 补丁是整块替换</span><em>patch.ts:136</em></div>
<pre><code>// vendor/include/src/patch.ts:136
const target = id
  ? entries.get(id) : undefined
if (insert) {
  const clone = structuredClone(insert)
  if (target) {
    if (!Array.isArray(target.config))
      target.config = []
    target.config.push(...clone)
  } else {
    data.push(...clone)
  }
}</code></pre>
<p class="dsh-code-note">补丁按行替换，不做字段级合并。</p>
</div>
<div class="dsh-code-panel" data-code="include">
<div class="dsh-code-head"><span>4 挂载根 include</span><em>index.ts:762</em></div>
<pre><code>// packages/boot/app-boot/src/index.ts:762
export async function mountRootInclude(
  ctx: Context,
  absoluteConfigPath: string,
  patches: readonly PatchOptions[] = [],
  bareModuleBaseUrl?: string,
  binName = 'dsh',
): Promise&lt;Entry | undefined&gt; {
  ...
}</code></pre>
<p class="dsh-code-note">裸包名交给安装侧解析，profile 目录里的副本不会被误用。</p>
</div>
<div class="dsh-code-panel" data-code="await">
<div class="dsh-code-head"><span>5 等整棵树就绪</span><em>index.ts:1387</em></div>
<pre><code>// packages/boot/app-boot/src/index.ts:1387
await ctx.get('loader')?.await()
if (ctx.get('loader') === undefined)
  return ctx</code></pre>
<p class="dsh-code-note">树可能被中途 dispose，所以要复查 loader 还在不在。</p>
</div>
<div class="dsh-code-panel" data-code="audit">
<div class="dsh-code-head"><span>6 审计必需行</span><em>index.ts:1305</em></div>
<pre><code>// packages/boot/app-boot/src/index.ts:1305
export async function auditStartupEntries(
  ctx: Context, binName: string, warn,
): Promise&lt;void&gt; {
  const failures = await inactiveEntries(ctx)
  const required = new Set(
    failures.filter(f =&gt; ...))
  if (required.size &gt; 0)
    throw new StartupError(...)
}</code></pre>
<p class="dsh-code-note">必需行失活直接抛错，可选行失活只告警。</p>
</div>
<div class="dsh-code-panel" data-code="ready">
<div class="dsh-code-head"><span>7 服务就绪 · 错误归因</span><em>index.ts:1373</em></div>
<pre><code>// packages/boot/app-boot/src/index.ts:1373
let stage = 'host preparation failed'
try {
  await ctx.plugin(Loader)
  await prepare?.(ctx)
  stage = 'plugin tree failed to load'
  await mountRootInclude(
    ctx, configPath, patches)
  ...
}</code></pre>
<p class="dsh-code-note">两段式归因：宿主前置失败与插件树装载失败不是一回事。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<svg class="dsh-flow-svg" viewBox="0 0 240 328" role="img" aria-label="一次启动的七个环节">
<path class="dsh-route" id="dsh-route-dsh-lab-boot" d="M 22,26 L 22,302"/>
<path class="dsh-route-flow" d="M 22,26 L 22,302"/>
<circle class="dsh-runner" r="4.5"><animateMotion dur="32s" repeatCount="indefinite" rotate="auto"><mpath href="#dsh-route-dsh-lab-boot" xlink:href="#dsh-route-dsh-lab-boot"/></animateMotion></circle>
<g class="dsh-node" data-pick="read" tabindex="0" role="button" aria-label="读 profile"><circle cx="22" cy="26" r="12"/><text class="dsh-num" x="22" y="30">1</text><text class="dsh-node-label" x="42" y="31">读 profile</text></g>
<g class="dsh-node" data-pick="flat" tabindex="0" role="button" aria-label="摊平四层补丁"><circle cx="22" cy="72" r="12"/><text class="dsh-num" x="22" y="76">2</text><text class="dsh-node-label" x="42" y="77">摊平四层补丁</text></g>
<g class="dsh-node" data-pick="rows" tabindex="0" role="button" aria-label="结算成行"><circle cx="22" cy="118" r="12"/><text class="dsh-num" x="22" y="122">3</text><text class="dsh-node-label" x="42" y="123">结算成行</text></g>
<g class="dsh-node" data-pick="include" tabindex="0" role="button" aria-label="挂载根 include"><circle cx="22" cy="164" r="12"/><text class="dsh-num" x="22" y="168">4</text><text class="dsh-node-label" x="42" y="169">挂载根 include</text></g>
<g class="dsh-node" data-pick="await" tabindex="0" role="button" aria-label="等整棵树就绪"><circle cx="22" cy="210" r="12"/><text class="dsh-num" x="22" y="214">5</text><text class="dsh-node-label" x="42" y="215">等整棵树就绪</text></g>
<g class="dsh-node" data-pick="audit" tabindex="0" role="button" aria-label="审计必需行"><circle cx="22" cy="256" r="12"/><text class="dsh-num" x="22" y="260">6</text><text class="dsh-node-label" x="42" y="261">审计必需行</text></g>
<g class="dsh-node" data-pick="ready" tabindex="0" role="button" aria-label="服务就绪"><circle cx="22" cy="302" r="12"/><text class="dsh-num" x="22" y="306">7</text><text class="dsh-node-label" x="42" y="307">服务就绪</text></g>
</svg>
</div>
</div>
<p class="dsh-lab-note">光点走完是七步；点节点换出那一步的实现。启动失败时先看它停在哪一步。</p>
</div>

#### 启动失败分两类

出错时的归因是两段式的（`packages/boot/app-boot/src/index.ts:1373` 的 `stage` 变量）：宿主前置失败（`prepare` 钩子抛错）与插件树装载失败是两回事——前者是宿主环境没配好，后者是配置或插件的问题。

![启动失败分两类，排查路径不同](figs/dsh-boot-errors.svg)

这两类的排查路径完全不同：**宿主前置失败**去查环境变量与路径；**插件树装载失败**去查补丁与包。混在一起查会浪费时间，因为它们的症状都能表现为「某条行为没生效」。

出错时还会抓一份**启动组合快照**（`captureStartupComposition(ctx)`）附在错误上——这解决了一个老问题：启动失败时，最需要知道的就是「当时那棵树长什么样」，而此时树已经半塌了，快照能在报错里保留现场。

审计也分两档（`packages/boot/app-boot/src/index.ts:1305`）：失活的行里，**必需的那些**（引导 include 本身，或被列入必需集合的行）直接抛 `StartupError`，带上完整的启动诊断；其余的只告警。这条分档决定了一件很实际的事——**装了个可选插件但它没起来，不会挡住启动**；而某个必需插件没起来，启动就带着一份能直接读的诊断失败。

#### 模块解析与安装锚点

第二步里有一处实现值得留意：根 Include 覆写了模块解析。裸包名交给安装侧解析（`ctx.loader.internal.import(specifier, bareModuleBaseUrl)`），只有 `.` 或 `cordis:` 前缀走相对路径（`packages/boot/app-boot/src/index.ts:769`）。**这正是 profile 目录里的插件能拿到安装侧依赖的实现点**——profile 自己 `node_modules` 里那份包不会被误用。

解析顺序还有一条硬规则：bundle 的依赖**安装锚点优先、profile 目录其次**（`packages/boot/app-boot/src/profile.ts:753` 的 `resolveBundleDir`）。这样 `@deepseek-ai/dsh-base` 永远来自同一个 dsh 安装，不会被 profile 里的副本顶替。两个 bundle 对同名包声明了不同版本范围、解析到不同副本时，会产出告警。

![bundle 从名字到行树的两段解析](figs/dsh-resolution.svg)

运行时解析本身是一次**依赖图 BFS**（`packages/boot/app-boot/src/profile.ts:415` 的 `createRuntimeResolution`），沿 `dependencies`、`peerDependencies`、`optionalDependencies` 一起走，算出来的结果分成 installation 与 profile 两个 scope。`--patch` 覆盖层是这一节最后一块拼图，也是最好用的一块：它由命令行给出，可以只覆盖一行的某项配置，不必先改文件。排查「某个配置项改成什么会出问题」时，最快的办法就是拿它试一次——**覆盖层只在这次运行里生效，不留痕迹**，试验成本接近零。

#### 一行怎么变成一个 fiber

配置树与运行时拓扑之间只有一道桥：Loader 的 `Entry._init()`（`vendor/loader/src/config/entry.ts:262`）。

```ts
private async _init() {
  let moduleNamespace: unknown
  try {
    moduleNamespace = await this.parent.tree.import(
      this.options.name, this.getOuterStack)
  } catch (error) {
    this._reportImport(error)
    return
  }
  const plugin = this.loader.unwrapExports(moduleNamespace)
  await this._patchContext([])
  this.loader.showLog(this, 'apply')
  this.fiber = this.ctx.registry.plugin(
    plugin, this.options.config, this.getOuterStack)
  this.moduleNamespace = moduleNamespace
}
```

六行代码，顺序很讲究：**先导入模块**（导入失败在这里就被抓住并上报，不会走到挂载）；**再解析配置**（`_patchContext([])` 把这一行的 config 交给插件的 `Config` schema 校验）；**最后才挂成 fiber**。一行配置到运行时之间隔着三道关：包在不在、配置合不合法、依赖齐不齐。

`_patchContext` 这一步尤其关键：它把行里的配置与上下文里的隔离域、intercept 元数据合成一份，再交给插件。**配置不只是数据，它还参与决定「这一行活在哪、能看到什么」**。

### 3.6 运行期改配置：热重载与整体回滚

既然配置树就是运行时拓扑，它就得能在运行中被改。`dsh` 的做法很克制：**只热重载配置，不监听模块源码**——base bundle 里那行 HMR 是 `disabled: !!js "!ctx.get('profileContext')"`，headless、SDK、ACP 直接关掉它，`sdk-minimal` 干脆不挂（`packages/bundle/base/cordis.patch.yml:28`）。

配置监听走精确路径监听，只订阅目标文件本身与父链，不订阅兄弟文件（`packages/boot/hmr/src/watch-config.ts:38`）。

重组合的语义很硬，四步：

**一，停掉这一代不再列出的行**，并等它 dispose 完成——趁包还映射着，卸载才不会失败。

**二，发布新的运行时解析**，失败则整体回滚：把停掉的行按原索引插回去并重新启动。

**三，应用新的补丁世代**，重启失效的行、重试导入失败的行。

**四，判定激活**：出现新失败、或必需行失活就抛错，否则发 `app-boot/config-reload`（`packages/boot/hmr/src/index.ts:937`）。

这一步之所以敢做得这么硬，是因为上一篇讲的 effect 机制兜住了底：**回滚时插回去的行会重新挂载，之前收集的 effect 也随卸载被逆序撤销**，不会留下半配置状态。

热重载的边界要说清楚：**只重载配置，不重载代码**。改了插件的源码，要重启进程；改了插件的配置，热重载会接手。所以「我改了配置没生效」有两种可能——补丁写错了（dump 一下就知道），或者你改的其实是别的东西（源码）。


## 四、哪些地方故意不降级：拿不准就停下来

装配这一层有五处「拿不准就停下来」的地方。它们不是保守，是各有各的故障要挡——一旦放过去，系统会给出一个看起来能用、其实已经走偏的运行时。

**必需的那一行没起来，进程就不进运行态。** 审计把失活的行分成两档：列入必需集合的那些直接抛 `StartupError`，其余的才只告警（`packages/boot/app-boot/src/index.ts:1305`）。两档合成一档，进程会在缺一条必需服务的情况下照常收请求，故障要漂到几层之外才显形。

**bundle 的依赖只认安装侧那份。** 解析顺序是安装锚点优先、profile 目录其次（`packages/boot/app-boot/src/profile.ts:753`）。允许回落，profile 里的同名副本会顶上来，同一份配置在不同机器上跑出不同版本。

**根配置每次启动被清空重写。** 重写发生在每次启动（`apps/cli/src/profile-boot.ts:178`），写在根文件里的手改一律不保留。留着更友好，代价是插件挂载两次——而重复挂载的现象往往被当成别的 bug。

**热重载发布新解析失败，整棵树退回去。** 停掉的行按原索引插回去并重新启动（`packages/boot/hmr/src/index.ts:937`）。停在半配置状态上，运行时里会同时存在两代插件，下一次请求读到哪一代取决于时序。

**补丁打歪了不会悄悄生效。** 目标 id 找不到、或者包名与目标对不上，这次覆盖就不算数，日志里写明是哪一个 id 没对上（`vendor/include/src/patch.ts:136`）。让它生效比让它失败糟得多——一个没被应用的补丁看起来和被应用了一样。

## 五、代价：配置层多出来的故障面

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 配置层是新的故障面 | 补丁写错只在启动时冒警告 | 第一次改配置 |
| 层的优先级反直觉 | home 的补丁压过 profile 的补丁 | 第一次用 home 层 |
| 行级替换没有合并 | 改一个字段要重写整块 config | 配置行变多之后 |
| 插件树的知识是隐式的 | 说不出换掉某个插件会影响哪些行 | 排查依赖问题时 |
| 重复启动会累积行 | 插件挂载两次 | 根配置没被重写时 |

配置错误有三种表现形态，排查顺序也该跟着变：**行根本挂不上**（包没装或名字写错，报错发生在导入阶段）、**行挂上了但服务读不到**（多半是隔离域放错了位置）、**服务读到了但行为不对**（多半是 config 被某一层覆盖了）。前两种在启动时就会暴露，第三种最难，因为它看起来「正常启动了，只是行为不对」——这种情况第一件事应该是 dump 配置，而不是读代码。

## 六、怎么验证：装配层能注入的故障

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 补丁替换整块而非合并 | 写一条只含一个字段的补丁 | 目标行的其余字段回到默认值 |
| 摊平后按最后写入者胜 | 同一个 id 在两层里给不同值 | 取的是靠后那层的值，与层的语义无关 |
| 根配置不重复累积 | 连续启动两次同一 profile | 第二次的行数与第一次一致 |
| 改坏补丁能整体回滚 | 热重载一份写坏的补丁 | 回到上一代行树，报错指到具体层 |
| 停用的行不进树 | 把一行置为 disabled | 该服务读不到，依赖它的行停在未激活 |
| 诊断不早于根 dispose | 让清理阶段抛错 | 错误仍出现在启动诊断里 |
| bundle 永远来自安装侧 | 在 profile 里放一份同名 bundle | 报解析不到，而不是悄悄用 profile 的那份 |

其中「根配置不重复累积」是最容易被忽略、也最值得自动化的一条：它错了不会立刻报错，只会让插件挂载两次，而重复挂载的表现往往被当成别的 bug。

## 七、还能接什么：装、启、禁用与发现

插件的启用与禁用不走另一套机制，也是改那份补丁。插件管理器用 YAML 的 `parseDocument` 做**保留注释的原地编辑**（`packages/boot/plugin-manager/src/patch.ts:25`），并且当一个「仅含 id + disabled」的覆盖项在 bundle 层已经给出同样结果时，直接把这条冗余覆盖删掉——不让无效覆盖在文件里越积越多。

安装走 pnpm，之后按清单对账各 bundle 的激活状态。插件市场是另一个命名空间，索引源支持 http(s) 与 `git+` 两种协议（`packages/boot/plugin-market/src/index-url.ts:13`），索引是 format-1 JSON，错误码表把失败分得很细（`packages/boot/plugin-market/src/types.ts:11`）：`invalid-index-url`（URL 本身不合法）、`fetch-failed`（取不到）、`invalid-index`（取到了但不是合法索引，`path` 字段还会指出 JSON 里出问题的那一处）、`unknown-plugin`（索引里没有这个插件）。

分得细的价值在于：安装失败时用户看到的是「索引里的哪个字段不对」，而不是一句「安装失败」。

安装之后有一道**对账**：每个 bundle 声明自己依赖哪些插件包，插件管理器据此检查这些包在 profile 里是否已安装、版本范围是否满足。对账不过，不是不报错，而是把缺的那几行补进 profile 的补丁文件——**安装状态和启用状态落在同一处**，都在补丁里。

插件管理器和 npm CLI 各有自己的包与锁文件，互不干扰；桌面版自带一份自包含的 pnpm 发行版，因此插件管理不依赖用户 PATH 上有没有 pnpm。

命令行这侧有一条讲究：`dsh` 只认自己的 flag，**第一个它不认识的 token 就是应用参数的起点**（`apps/cli/src/args.ts:156`）。所以 `dsh --profile tui --resume abc` 里的 `--resume` 属于被启动的应用，不属于 dsh 自己。`dsh <name>` 等价于 `dsh --profile <name>`（`apps/cli/src/args.ts:216`）。`dsh plugin --profile <name> <pnpm 参数>` 则把剩下的参数原样转给 profile 目录里的 pnpm（`apps/cli/src/plugin.ts:71`）。

还有一条保护规则：桌面版占用的 profile（`$DSH_HOME/profiles/desktop`）默认**拒绝被命令行操作**（`apps/cli/src/args.ts:93`），只有桌面版自带的宿主带着 `manageDesktopProfile` 标志才放行。

:::tip
这套「层 + 行 + 补丁」的模型有一个很实用的副产品：**任何时刻都能问出「现在这台机器上跑的是什么」**。`--dump-config` 给出静态答案，`app-boot/config-reload` 给出变更事件，配合启动审计，能完整还原一棵本来只存在于内存里的插件树。对多形态部署来说，这比多写一份部署文档管用。
:::

## 自检清单

- [ ] 你的配置改动是「替换一整块」还是「改一个键」？后者在按行替换的模型里会静默丢字段。
- [ ] 同一个 id 被两层补丁命中时，你确认过谁最后写吗？
- [ ] 配置行里有没有依赖表达式？它的求值时机对不对？
- [ ] 你的 provider 和它的消费者在同一个隔离域里吗？
- [ ] 热重载失败时，系统会回到上一代配置，还是停在半配置状态？
- [ ] 改动配置后不重启进程，你验过新配置真的生效吗？
- [ ] 你能随时回答「这台机器现在跑的是哪一棵树」吗？答不上来就缺一个 dump 工具。
- [ ] 插件被禁用时，依赖它的插件会明确失败，还是安静地降级？
- [ ] 重复启动两次，行数会变吗？
- [ ] 你的插件清单里，有没有任何一个是你说不清它提供什么服务的？

## 小结

这套装配的核心是三句话：**配置树就是运行时拓扑**、**四层补丁摊平后逐行结算**、**根配置恒为空所以整棵树由补丁拼出来**。前两句决定了配置能表达什么，第三句决定了配置不会被悄悄改回去。

它最聪明的地方是让「层」失去意义——摊平之后只有「谁最后写」，规则简单到能背下来；它最麻烦的地方也是这里：**规则简单，但配置行多起来之后，补丁文件本身变成了新的复杂来源**，而这些复杂度没有任何编译期检查兜着。

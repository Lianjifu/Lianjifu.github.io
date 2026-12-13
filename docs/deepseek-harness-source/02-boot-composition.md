---
title: 配置装配与运行时拓扑
desc: DeepSeek Harness 源码手记第 02 篇：profile、bundle、patch 三层词汇，行模型与补丁结算规则，启动时序、错误归因与热重载回滚。
date: 2026-12-11
section: 源码手记
slug: boot-composition
---

`dsh` 启动时只认一个词：profile 的名字。名字背后没有一份写死的启动脚本，只有四层补丁和一张空配置表。运行时拓扑是启动时算出来的，算完就变成一棵 fiber 树；算错了不会有编译错误，只会在启动末尾亮出一串带 id 的告警。

上一层的 Cordis 内核提供了 ctx 代理、服务、可回滚 effect 与 epoch。这一层把那些原语装到一台具体的机器上：profile 决定装什么，bundle 决定代码从哪来，patch 决定某一行长什么样，行模型决定每一行挂成哪个 fiber。读之前只需要记住一件事——配置写完不等于拓扑定了，真正的拓扑要等结算函数跑完。

这一篇追一次真实的装配：从 `dsh --profile web` 进去，经过 `boot()`、四层补丁摊平、`composeEntries()` 逐行结算、`mountRootInclude()` 挂根 include、Loader 的 `Entry._init()` 导入并校验，最后停在 `auditStartupEntries()` 的审计上。失败路径也走一遍：热重载一份写坏的补丁，看停掉的行怎么按原索引插回去，以及哪些错误会让进程干脆不进运行态。

后面那些模块解析、根配置重写、`--dump-config`，都挂在这条链的某个判断点上。下一篇转到会话日志：拓扑稳定之后，第一件被写下来的事是模型看见了什么。

## 一、一个 profile 名撑起五种运行时

profile 是 Harness home 下的一个目录（`packages/boot/app-boot/src/profile.ts:40`），路径是 `$DSH_HOME/profiles/<name>`。目录里放三样东西：一份 `package.json`，用 `dsh.profile.bundles` 列出有序的 bundle；一份 `cordis.patch.yml`，是这份 profile 自己的补丁层；一份 `pnpm-workspace.yaml`，决定依赖怎么装。源码注释专门提醒，安装设置从 `pnpm-workspace.yaml` 读，不是 `.npmrc`（`packages/boot/app-boot/src/profile.ts:212`）。

目录的语义也写在源码注释里（`packages/boot/app-boot/src/profile.ts:5`）：

> A profile is a directory under `$DSH_HOME/profiles/<name>` holding a …

运行时拿到的不是这个目录，而是一份 `ProfileContext`（`packages/boot/app-boot/src/profile-context.ts:15`），里面是 home 路径、补丁路径、overlay 路径这些位置信息。宿主与插件树之间的接口只有这一份。

出厂模板有五个（`packages/util/official-bundles/src/bundles.ts:11`）。`web`、`headless`、`sdk`、`acp` 都是 `dsh-base` 打底再叠各自的应用 bundle；`sdk-minimal` 是例外，一个 bundle 自己拥有整棵显式 SDK 树，不套 `dsh-base`。

| profile | 组成 | 形态 | 配置热重载 |
| --- | --- | --- | --- |
| web | `dsh-base` + `dsh-web-app` | 浏览器 UI + 本地服务 | 开 |
| headless | `dsh-base` + `dsh-headless` | 一次性跑完就退出的命令 | 关 |
| sdk | `dsh-base` + `dsh-sdk-app` | JSON-RPC 服务器，给 SDK 调用 | 关 |
| sdk-minimal | 单一自足 bundle | 显式声明的最小 SDK 树 | 不挂 |
| acp | `dsh-base` + `dsh-acp-app` | 自动化用的 ACP 服务器 | 关 |

表里最后一列是取舍所在：只有 Web 形态开着配置热重载。它是唯一面向人、配置改得频繁的形态；headless 一次跑完就退出，SDK 与 ACP 由外部程序驱动，改配置下一次运行自然生效。

bundle 是行与代码的发行单位。它在自己的 `package.json` 里声明自己是谁（`packages/util/package-manifest/src/types.ts:71` 的 `DshBundleManifest`）：

```json
{
  "name": "@deepseek-ai/dsh-base",
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

`dsh.bundle` 指向补丁文件，可以是一个文件，也可以是有序数组；`dsh.profile` 列出这个 profile 要叠哪些 bundle。两者绑在同一个 npm 包里，配置行说「挂这个插件」，代码说「这个插件是哪个包」。分开发就会出现版本错配，配置指向的包和实际安装的包不是同一个。

patch 是行级覆盖，只有两个动作：`insert` 追加新行，带 id 的补丁整块替换目标行的 `config`。它的选项很克制（`vendor/include/src/patch.ts:5`），`id`、`insert`、`name`、`config`、`group`、`disabled`、`inject`，没有「合并」这个概念。工具、模型这些插件，多数就是以 patch 的形式被 bundle 引入的。

| 词汇 | 它是什么 | 谁改它 | 改完要不要重启 |
| --- | --- | --- | --- |
| profile | 一次运行的命名组合，指向有序 bundle 列表 | 用户选 `--profile` | 要 |
| bundle | 行与代码的发行单位，一个 npm 包 | 插件作者发布 | 要 |
| patch | 行级覆盖，替换某一行的整块 config | 用户或插件管理器 | 配置类可热重载 |

四层补丁从下到上叠：profile 的有序 bundle、profile 自己的补丁、home 的补丁、命令行的 `--patch` 覆盖层。摊平顺序写在 `readProfilePatches()` 里（`packages/boot/app-boot/src/profile-context.ts:75`），最后还会追加一层遥测禁用补丁。

![从一个 profile 名到一棵插件树](figs/dsh-profile-tree.svg)

这套结构换来的是五种运行时形态不需要五份代码，只需要一份配置加五处覆盖。代价是配置层成了新的故障面：补丁写错不会编译报错，只会在启动时冒出一串带来源标注的告警，而读懂告警的前提是知道那棵树是怎么算出来的。

## 二、一次 dsh --profile web 的装配顺序

启动主体是 `boot()`（`packages/boot/app-boot/src/index.ts:1353`），顺序基本是一条直线。`new Context()` 建主上下文，另建一个 `diagnostics` 上下文专门收启动期的 warn 与 error；它必须活到根 dispose 之后，否则异步清理阶段的错误会丢。

然后是宿主前置：设置 `ctx.baseUrl`，`provide` 出 `dshHomePath`、`dshPath`，挂上 Loader 插件，再调用宿主给的 `prepare` 钩子。CLI 在钩子里注入 `profileContext`、插件包信息、命令行参数与启动环境快照。接着 `mountRootInclude()` 把根配置行连同四层补丁挂上去，`await ctx.get('loader')?.await()` 等整棵树稳定，最后 `auditStartupEntries()` 复查每条必需行是否真的活着。

![一次启动：从命令行到服务就位](figs/dsh-boot-sequence.svg)

这五步在 `boot()` 里是一条直线，拆到实现上对应下面交互台的七个子步骤。点任意一步，左边换成那一步的代码；排查启动失败时，先看它停在哪一步最省事。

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

树稳定之前，每一行都要过 Loader 的 `Entry._init()`（`vendor/loader/src/config/entry.ts:262`）：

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

顺序很讲究：先 `import` 模块，导入失败在这一步就被抓住并上报，不会走到挂载；再 `_patchContext([])` 把行里的 `config` 交给插件的 `Config` schema 校验；最后才 `registry.plugin()` 挂成 fiber。一行配置到运行时之间隔着三道关，包在不在、配置合不合法、依赖齐不齐。

`_patchContext` 还顺手把行配置与上下文里的隔离域、intercept 元数据合成一份再交给插件。所以 config 不只是数据，它参与决定这一行活在哪、能看到什么。

裸包名与相对路径在这一步分开处理。根 Include 覆写了模块解析，裸包名交给安装侧 `ctx.loader.internal.import(specifier, bareModuleBaseUrl)`，只有 `.` 或 `cordis:` 开头的说明符走相对路径（`packages/boot/app-boot/src/index.ts:769`）。profile 自己 `node_modules` 里的副本不会被误用。

解析顺序还有一条硬规则：bundle 的依赖安装锚点优先、profile 目录其次（`packages/boot/app-boot/src/profile.ts:753` 的 `resolveBundleDir`）。`@deepseek-ai/dsh-base` 永远来自同一个 dsh 安装。两个 bundle 对同名包声明了不同版本范围、解析到不同副本时，会产出告警。运行时解析本身是一次依赖图 BFS（`packages/boot/app-boot/src/profile.ts:415` 的 `createRuntimeResolution`），沿 `dependencies`、`peerDependencies`、`optionalDependencies` 一起走，结果分成 installation 与 profile 两个 scope。

![bundle 从名字到行树的两段解析](figs/dsh-resolution.svg)

`--patch` 是这一节最好用的一块：命令行给出，只覆盖这次运行，不必先改文件。试探某个配置项改成什么会出问题，用它的成本接近零，因为不留痕迹。

出错时的归因是两段式的。`boot()` 里用 `stage` 变量记录阶段（`packages/boot/app-boot/src/index.ts:1373`），默认是 `host preparation failed`，挂上 Loader 与跑完 `prepare` 之后改成 `plugin tree failed to load`。宿主前置失败去查环境变量与路径；插件树装载失败去查补丁与包。两类症状都能表现成「某条行为没生效」，混在一起查会浪费很多时间。

审计也分两档（`packages/boot/app-boot/src/index.ts:1305`）：失活的行里，列入必需集合的那些直接抛 `StartupError`，带上完整启动诊断；其余只告警。装了个可选插件但它没起来，不会挡住启动；某个必需插件没起来，进程就不进运行态。

出错时还会抓一份启动组合快照 `captureStartupComposition(ctx)` 附在错误上。启动失败时最需要知道的就是当时那棵树长什么样，而那时树已经半塌了，快照把现场留在报错里。

![启动失败分两类，排查路径不同](figs/dsh-boot-errors.svg)

## 三、树是逐行结算出来的，不是层层叠出来的

装配看起来像叠层，实际是一次函数调用。四层补丁先摊平，再由 `composeEntries()` 一次性逐行结算（`packages/boot/app-boot/src/profile.ts:857`）：

```ts
export function composeEntries(layers, warn = () => {}) {
  const flat = structuredClone(layers.flat())
  return applyEntryPatches([], flat, (message, ...args) => {...}).data
}
```

摊平的顺序由 `readProfilePatches()` 决定，最后一层是遥测禁用补丁。结算完成后，配置树被转成运行时拓扑，每一行挂成一个 fiber。

![patch 的四层叠加与最终行树](figs/dsh-patch-layers.svg)

### 3.1 摊平之后，层不再有任何语义

结算规则三条（`vendor/include/src/patch.ts:136`）。`insert` 把新行追加到目标组的 `config` 数组末尾，目标不存在或不是组就跳过并告警。带 id 的补丁把命中行的 `config` 整块换掉，不做深合并，`name` 与目标不符也跳过并告警。目标是组且补丁给了 `config` 时，旧子行先 unmount，新子行带着补丁自带的 id 重新挂载。

真正决定结果的不是「层」，是「同一条 id 上谁最后写」。home 的补丁排在 profile 的补丁之后，优先级反而比 profile 高。这不是「用户层压过 bundle 层」的通则，只是写入顺序的结果。把补丁当成「一次函数调用，参数是行配置」来想，预期就对了。

整块替换还有一个直接后果：改一个开关也得重写那一行的完整配置，漏掉一个字段等于把它重置成默认值。写补丁时按整行替换来想，能避开大部分事故。

告警带着 id 和期望值，`patch insert: entry %C not found`、`patch: name mismatch for %C`（`vendor/include/src/patch.ts:136`）。补丁打歪了不会悄悄生效，前提是别把告警淹在一堆日志里。

### 3.2 disabled 的求值每次都重来

行由六个字段定义（`vendor/loader/src/config/entry.ts:10` 的 `EntryOptions`）：`id`、`name`、`config`、`group`、`disabled`、`inject`。`id` 是补丁定位的稳定身份，`name` 是挂载的包名，`config` 交给插件的 schema 校验，`inject` 是 epoch 推导的输入。

| 字段 | 作用 | 配错的后果 |
| --- | --- | --- |
| `id` | 补丁的定位键 | 补丁静默找不到目标，或误伤别的行 |
| `name` | 挂哪个包 | 导入失败，报错发生在启动最早期 |
| `config` | 传给插件的配置 | schema 校验不过，插件不启动 |
| `group` | 带一组子行 | 组内子行一起挂载或一起撤销 |
| `disabled` | 本次是否挂载 | 表达式求值环境不对时行为诡异 |
| `inject` | 依赖哪些服务 | 依赖没齐时行停在未激活，不报错 |

`group` 容易被当成纯 YAML 便利，其实它是隔离域的载体。一个 provider 和它的消费者放进同一个组，它们才看得见彼此；不在同一个域，查找直接失败。这比「重名时谁覆盖谁」更严格，配错时报的是找不到服务，而不是悄悄拿到别人的实现。组的另一个用处是 agent preset，一整套工具与策略作为单元被替换。

`disabled` 的求值规则值得单独看（`vendor/loader/src/config/entry.ts:105`）：

```ts
private _resolveDisabled(options: EntryOptions): boolean {
  return isJsExpr(options.disabled)
    ? Boolean(this.evaluate(options.disabled.__jsExpr))
    : Boolean(options.disabled)
}
```

`!!js` 表达式在加载器上下文里求值，原始节点保留在 options 里，写回配置时还是表达式形态（`vendor/include/src/index.ts:46`）。于是 `disabled: !!js "!ctx.get('profileContext')"` 这类写法每次挂载决策都会重新算一次。同一个 profile 在不同环境下，某一行的启用状态可以不同。

这是配置层少有的可编程能力，也是它最容易出岔子的地方：求值环境是加载器上下文，不是插件自己的上下文。写表达式时以为能拿到插件里的变量，结果会是一个很难查的 undefined。

行的更新也不是全量重挂。`Entry.update()`（`vendor/loader/src/config/entry.ts:138`）对比新旧选项，只有 volatile 字段变了才原地提交引用；其余情况重新解析依赖再加 `fiber.update(config)`。引用变了但对象没变的字段如果每次都重挂载，插件会被反复重启。

### 3.3 根配置恒为空，树只能向运行时要

profile 目录里的根配置文件内容固定是空列表 `[]`，而且每次启动都被强制重写（`apps/cli/src/profile-boot.ts:178`）。原因在源码注释里：Loader 的 tree write-back 会把已组合的行烘焙回配置文件；根配置留着上次的内容，每次启动都会把各 bundle 的行再插一遍，插件重复挂载或者 id 冲突。

所以整棵树完全由补丁拼出来，没有任何出厂默认值需要维护。好处是用户改过的配置不会被框架悄悄覆盖；坏处是想知道系统当前长什么样，只能问运行时，不能看文件。

`dsh --profile web --dump-config` 为此存在。它用和启动完全相同的补丁计算函数合成，只是不启动任何插件，然后按层做前缀 diff，给每段连续行标出来源（`packages/boot/app-boot/src/index.ts:720` 的 `groupedDump`）。`--dump-default-config` 只出 bundle 层，连用户层的文件都不解析，是用户补丁写坏时的抢救诊断。

读 dump 的顺序是先看每段行前面的来源注释，再看行 id，最后才看 config。反过来读，先读 config 再去找它从哪来，多数时候会卡在某个字段为什么是这个值上——字段值里已经混进了四层覆盖的结果。

### 3.4 热重载失败，按原索引把行插回去

配置树就是运行时拓扑，所以它得能在运行中被改。`dsh` 只热重载配置，不监听模块源码。base bundle 里那行 HMR 是 `disabled: !!js "!ctx.get('profileContext')"`（`packages/bundle/base/cordis.patch.yml:28`），headless、SDK、ACP 直接关掉，`sdk-minimal` 干脆不挂。

配置监听走精确路径，只订阅目标文件本身与父链，不订阅兄弟文件（`packages/boot/hmr/src/watch-config.ts:38`）。

重组合的语义很硬，四步：停掉这一代不再列出的行，并等 dispose 完成，趁包还映射着，卸载才不会失败；发布新的运行时解析，失败则整体回滚，把停掉的行按原索引插回去并重新启动；应用新的补丁世代，重启失效的行、重试导入失败的行；最后判定激活，出现新失败或必需行失活就抛错，否则发 `app-boot/config-reload`（`packages/boot/hmr/src/index.ts:937`）。

这套回滚敢做，是因为上一层的 effect 兜底：插回去的行会重新挂载，之前收集的 effect 也随卸载被逆序撤销，不会留下半配置状态。

边界也说清楚：只重载配置，不重载代码。改了插件源码要重启进程；改了插件配置，热重载会接手。所以「改了配置没生效」只有两种可能，补丁写错了，或者你改的其实是别的东西。前一种 dump 一下就知道。

## 四、停下来是设计，但停下来有账单

这一层有几处拿不准就停住的选择。它们各有具体的故障要挡，不是保守。

必需行没起来，进程就不进运行态。审计把失活行分两档，必需集合里的直接抛 `StartupError`，其余只告警。两档合成一档，进程会在缺一条必需服务时照常收请求，故障漂到几层之外才显形。

bundle 依赖只认安装侧那份。允许回落，profile 里的同名副本会顶上来，同一份配置在不同机器上跑出不同版本。

根配置每次启动清空重写。留着更友好，代价是插件挂载两次，而重复挂载的现象往往被当成别的 bug。

热重载发布新解析失败，整棵树退回去。停在半配置状态，运行时里会同时存在两代插件，下一次请求读到哪一代取决于时序。

补丁打歪了不会悄悄生效。目标 id 找不到或者包名对不上，这次覆盖就不算数，日志写明是哪一个 id 没对上。让它生效比让它失败糟得多——一个没被应用的补丁看起来和被应用了一样。

这些选择不是没有账单。

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 配置层是新的故障面 | 补丁写错只在启动时冒警告 | 第一次改配置 |
| 层的优先级反直觉 | home 的补丁压过 profile 的补丁 | 第一次用 home 层 |
| 行级替换没有合并 | 改一个字段要重写整块 config | 配置行变多之后 |
| 插件树的知识是隐式的 | 说不出换掉某个插件会影响哪些行 | 排查依赖问题时 |
| 重复启动会累积行 | 插件挂载两次 | 根配置没被重写时 |

配置错误有三种表现形态，排查顺序跟着变：行根本挂不上，是包没装或名字写错，报错在导入阶段；行挂上了但服务读不到，多半是隔离域放错了位置；服务读到了但行为不对，多半是 config 被某一层覆盖了。前两种启动时就暴露，第三种最难，它看起来「正常启动了，只是行为不对」。这种情况第一件事是 dump 配置，不是读代码。

## 五、换到自己的项目：一个结算函数、一份可回滚的行表、一个 dump 入口

第一件，把补丁结算收成一个纯函数。输入是若干层行数组和一个告警回调，输出是一份新的行表；不要在每一层上做合并，也不要让层携带语义。抄的时候要改的入口是配置加载与启动装配之间的那个函数，所有来源都先摊平成数组再进来。

第二件，给每一行一个稳定 id，并把「最后写入者胜」写进测试。行的更新要区分 volatile 字段与需要重挂载的字段，否则引用变了但对象没变的配置会把插件反复重启。`disabled` 这类表达式求值要明确求值环境，别让插件上下文和加载器上下文混着用。

第三件，回滚要按原索引插回，而不是重建整棵树。重建会丢掉行与行之间的顺序语义，也会让已经在跑的行重新走一遍启动。配合可回滚注册，停掉的行插回去后能恢复原状。

再给运维留一个 dump 入口。`--dump-config` 用同一个结算函数生成，只是不启动插件；没有它，配置覆盖出问题时只能靠猜。

启用与禁用不需要另一套机制，也是改同一份补丁。插件管理器用 YAML 的 `parseDocument` 做保留注释的原地编辑（`packages/boot/plugin-manager/src/patch.ts:25`），当一个「仅含 id + disabled」的覆盖项在 bundle 层已经给出同样结果时，直接把冗余覆盖删掉，不让无效覆盖在文件里越积越多。

安装走 pnpm，之后按清单对账：每个 bundle 声明自己依赖哪些插件包，插件管理器检查这些包在 profile 里是否已安装、版本范围是否满足。对账不过不是不报错，而是把缺的几行补进 profile 的补丁文件，安装状态和启用状态落在同一处。插件管理器和 npm CLI 各有自己的包与锁文件，互不干扰；桌面版自带一份自包含的 pnpm，插件管理不依赖用户 PATH 上有没有 pnpm。

插件市场是另一个命名空间：索引源支持 http(s) 与 `git+`（`packages/boot/plugin-market/src/index-url.ts:13`），索引是 format-1 JSON，安装走 `plugin_manager`。它的错误码与接入流程归第 10 篇，这里只把它记作配置层的一条扩展面。

命令行这侧有一条讲究：`dsh` 只认自己的 flag，第一个它不认识的 token 就是应用参数的起点（`apps/cli/src/args.ts:156`）。`dsh <name>` 等价于 `dsh --profile <name>`（`apps/cli/src/args.ts:216`），`dsh plugin --profile <name> <pnpm 参数>` 把剩下的参数原样转给 profile 目录里的 pnpm（`apps/cli/src/plugin.ts:71`）。桌面版占用的 profile 默认拒绝被命令行操作（`apps/cli/src/args.ts:93`），只有带着 `manageDesktopProfile` 标志的宿主才放行。

装配层的不变量，用故障注入验一遍，比通读补丁结算代码更快。

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 补丁替换整块而非合并 | 写一条只含一个字段的补丁 | 目标行的其余字段回到默认值 |
| 摊平后按最后写入者胜 | 同一个 id 在两层里给不同值 | 取的是靠后那层的值，与层的语义无关 |
| 根配置不重复累积 | 连续启动两次同一 profile | 第二次的行数与第一次一致 |
| 改坏补丁能整体回滚 | 热重载一份写坏的补丁 | 回到上一代行树，报错指到具体层 |
| 停用的行不进树 | 把一行置为 disabled | 该服务读不到，依赖它的行停在未激活 |
| 诊断不早于根 dispose | 让清理阶段抛错 | 错误仍出现在启动诊断里 |
| bundle 永远来自安装侧 | 在 profile 里放一份同名 bundle | 报解析不到，而不是悄悄用 profile 的那份 |

其中「根配置不重复累积」最容易被忽略，也最值得自动化：它错了不会立刻报错，只会让插件挂载两次，而重复挂载的表现往往被当成别的 bug。验证顺序也建议照装配链来，先验结算，再验挂载，最后验回滚。结算错了，后面的现象都会跟着错位。

## 六、结语：可逆来自行，不来自层

这套装配收束成一条规则：配置树是四层补丁逐行结算的结果，不是层层叠加的产物。层只是来源标注，真正决定一行长什么样的是最后写它的那份补丁；真正决定它能不能活的是导入、schema 与依赖三道关。

这套装配的取舍很明确：拿不到确定的配置，就停。缺依赖停在未激活，必需行失活就不进运行态，补丁打歪就不生效，热重载失败就整棵退回去。这些选择都会让进程更早停下，也都会让错误信息更接近现场。代价是配置行多起来之后，补丁文件本身成了新的复杂来源，而且没有编译期检查兜着；能读的只有 `--dump-config` 和启动诊断。

如果你的运行时也在做配置装配，有一个问题值得先回答：回滚时你是把整棵树重建，还是像这里一样按原索引把停掉的行插回去？前者实现简单，但会让还在跑的行重新启动；后者要维护行的顺序与身份，却能把影响面压在一代补丁之内。你们的装配层现在选的是哪一边？

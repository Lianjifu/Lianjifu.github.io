---
title: 沙箱与执行边界
desc: DeepSeek Harness 源码手记第 08 篇：三档文件访问策略怎么从声明落成强制、沙箱装不上时为什么必须失败而不是降级裸跑，以及溢出、超时、重复三道守门。
date: 2026-12-17
section: 源码手记
slug: sandbox
---

> **接哪条线**：第 07 篇拆的是请求送出去的那一段。这一篇接着往下走一层：模型让工具做的事在哪儿执行。工具管线（第 05 篇）讲的是「一次执行要过哪六道关口」，没讲「这次执行能碰到什么」——同一个工具在只读沙箱里和全权模式下是两回事，区别不在工具代码里。
>
> **读完能回答**：三档文件访问策略怎么从配置里的一句声明变成真正拦得住的强制，进程内围栏、子进程包装、远端守护进程这三条路径各管到哪一步；沙箱装不上的时候系统是怎么失败的，为什么「装不上就照常跑」会把沙箱降级成一个可选项；策略被违反之后有哪几条路能让这次调用继续，粒度分别是什么。
>
> **下一篇**：第 09 篇讲权限审批与交互回合。沙箱管的是「在哪里执行、能碰什么」，它答不了「谁点头」——要写工作区得有人批，这件事得由另一套机制管。

## 一、这一层解决什么问题：执行边界为什么不能只写在配置里

模型能做的事无非两种：开口说话，动手调工具。说话进不了世界，工具可以。所以「模型能不能改这个文件」这个问题，最终要由一个**模型改不了的东西**来回答。

常见的做法是在系统提示里写一句「不要修改 X 目录」。这句话不成立，原因有三个。

**提示是建议，不是约束。** 模型可能遵守，也可能不遵守；而且当上下文里出现一段更强的指令时，遵守与否就不再由这句提示决定。

**提示管不了路径。** 模型给出的路径是一个字符串，完全可能是 `../../etc/passwd`。提示没法在字符串上判断，判断必须发生在路径被使用的那一刻。

**提示管不了模型看不见的东西。** 命令里嵌的 `curl`、脚本里嵌的 `rm`，模型自己看不见执行结果。

所以这套源码的做法是：**策略由宿主解析、由宿主强制**。配置里写的是「声明」，真正让声明生效的是三层不同强度的强制机制——进程内的文件围栏、被包装的子进程、内核级别的 runner。

难的地方也随之清楚了。一个「三档策略」听起来只是三个枚举值，但要让这三个枚举值真的落成强制，得回答五个问题：

- 谁来解析这次调用适用哪一档？
- 「工作区」是哪个目录，它从哪来？
- 文件工具和 shell 工具用同一套策略吗？
- 沙箱装不上的时候怎么办？
- 策略被违反之后，模型还能不能继续？

这五个问题构成本篇的骨架。

:::key
判断一套沙箱设计，只看两件事：**它的默认值朝哪边倒**，以及**它装不上的时候怎么办**。策略写得再细，如果默认值是宽松的、失败时是降级的，那么沙箱只是一段可以绕过的建议。
:::

## 二、词汇：模式、策略、强制结果

这套源码只有三个概念，剩下全是它们的组合。分清这三个，后面所有的复杂度都有位置放。

### 2.1 模式：一句话说明白允许什么

`SandboxMode` 是三个字符串（`packages/sandbox/sandbox/src/index.ts:40`）：

```ts
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
```

`read-only` 只允许必要的写入汇，比如 POSIX runner 授予的 `/dev/null`；`workspace-write` 允许工作区根目录、显式声明的额外目录、以及后端承诺的临时区域；`danger-full-access` 绕过约束。

三件事值得单独拎出来。

**这个词汇只管文件效果。** 网络访问和进程可见性不在这套词汇里（`packages/sandbox/sandbox/src/index.ts:36`）。想顺手解决网络隔离，得另找机制。

**只有前两档能被送到提供方。** `ConfinedSandboxMode` 是 `Exclude<SandboxMode, 'danger-full-access'>`（`packages/sandbox/sandbox/src/index.ts:43`）。第三档的消费者直接 spawn 原始 argv，根本不调用 `ctx.sandbox`——它没有边界可传。

**三档不是三级刻度。** `read-only` 到 `workspace-write` 是加法关系，`danger-full-access` 是另一个维度：它不是「更多可写根」，而是「不设边界」。

![三档策略：可写的范围与谁来强制](figs/dsh-sandbox-modes.svg)

下面这个交互台把三档各自落到执行上的那一步摆出来——**点一档，左边换成那一档真正执行的代码**，第四个节点是沙箱装不上时的落点。

<div class="dsh-lab" id="dsh-lab-sandbox">
<div class="dsh-lab-head"><b>三档策略各自怎么落地</b><span>点节点，左边换成那一档的实现</span></div>
<div class="dsh-lab-grid">
<div class="dsh-lab-code">
<div class="dsh-code-panel is-on" data-code="ro">
<div class="dsh-code-head"><span>1 read-only · 写操作一律拒</span><em>fs-sandbox/src/index.ts:181</em></div>
<pre><code>// packages/fs/fs-sandbox/src/index.ts:181
if (mode === 'read-only') {
  throw new FsError(
    `cannot write "${target.displayPath}": ` +
    'file access denied under read-only mode',
    'FS_SANDBOX_DENIED')
}</code></pre>
<p class="dsh-code-note">读取不受影响，三档都允许读。</p>
</div>
<div class="dsh-code-panel" data-code="ww">
<div class="dsh-code-head"><span>2 workspace-write · 规范化后判断包含</span><em>fs-sandbox/src/index.ts:187</em></div>
<pre><code>// packages/fs/fs-sandbox/src/index.ts:187
const fresh = await this.resolve(target.displayPath)
for (const root of writableRoots(policy)) {
  if (await isPathUnder(fresh.targetKey, root)) {
    return fresh
  }
}
throw new FsError(..., 'FS_SANDBOX_DENIED')</code></pre>
<p class="dsh-code-note">写回去的是刚解析出的那个路径，不是旧的。</p>
</div>
<div class="dsh-code-panel" data-code="dfa">
<div class="dsh-code-head"><span>3 danger-full-access · 不设边界</span><em>bash-sandbox/src/index.ts:92</em></div>
<pre><code>// packages/shell/bash-sandbox/src/index.ts:92
if (mode === 'danger-full-access') {
  return SandboxBashExecutor.decorateResult(
    await super.execute(spec),
    result =&gt; ({ ...result,
      sandbox: { mode, denied: false } }),
  )
}</code></pre>
<p class="dsh-code-note">这一档根本不调用 ctx.sandbox。</p>
</div>
<div class="dsh-code-panel" data-code="closed">
<div class="dsh-code-head"><span>4 沙箱装不上 · 失败而不是裸跑</span><em>sandbox-local/src/index.ts:549</em></div>
<pre><code>// packages/sandbox/sandbox-local/src/index.ts:549
if (this.selectedRunner === 'unavailable') {
  throw new SandboxUnavailableError(mode)
}
// packages/sandbox/sandbox/src/index.ts:143
export const SANDBOX_UNAVAILABLE = 'SANDBOX_UNAVAILABLE'</code></pre>
<p class="dsh-code-note">原始 argv 不会被原样放回去，命令不执行。</p>
</div>
</div>
<div class="dsh-lab-canvas">
<svg class="dsh-flow-svg" viewBox="0 0 260 400" role="img" aria-label="三档策略各自怎么落地">
<path class="dsh-route" id="dsh-route-dsh-lab-sandbox" d="M 22,30 L 22,348"/>
<path class="dsh-route-flow" d="M 22,30 L 22,348"/>
<circle class="dsh-runner" r="4.5"><animateMotion dur="36s" repeatCount="indefinite" rotate="auto"><mpath href="#dsh-route-dsh-lab-sandbox" xlink:href="#dsh-route-dsh-lab-sandbox"/></animateMotion></circle>
<g class="dsh-node" data-pick="ro" tabindex="0" role="button" aria-label="read-only"><circle cx="22" cy="30" r="12"/><text class="dsh-num" x="22" y="34">1</text><text class="dsh-node-label" x="42" y="35">read-only</text></g>
<g class="dsh-node" data-pick="ww" tabindex="0" role="button" aria-label="workspace-write"><circle cx="22" cy="136" r="12"/><text class="dsh-num" x="22" y="140">2</text><text class="dsh-node-label" x="42" y="141">workspace-write</text></g>
<g class="dsh-node" data-pick="dfa" tabindex="0" role="button" aria-label="danger-full-access"><circle cx="22" cy="242" r="12"/><text class="dsh-num" x="22" y="246">3</text><text class="dsh-node-label" x="42" y="247">danger-full-access</text></g>
<g class="dsh-node" data-pick="closed" tabindex="0" role="button" aria-label="沙箱装不上"><circle cx="22" cy="348" r="12"/><text class="dsh-num" x="22" y="352">4</text><text class="dsh-node-label" x="42" y="353">沙箱装不上</text></g>
</svg>
</div>
</div>
<p class="dsh-lab-note">前三档是策略，最后一个节点是策略无法执行时的落点。</p>
</div>

### 2.2 策略：这一次调用允许碰什么

`SandboxExecutionPolicy`（`packages/sandbox/sandbox/src/index.ts:50`）是四个字段：`mode`、`workspaceRoot`、`additionalWritableRoots`、`sessionId`。

`SandboxPolicy`（`packages/sandbox/sandbox/src/index.ts:88`）是它收窄后的版本，`mode` 只能是受约束的两档。

三个设计决定值得注意。

**策略逐调用携带，不挂在提供方上。** 源码注释写得很直接：两个消费者可以同时用不同策略跑在同一个提供方上，一次被批准的提权重试也是一次**新的调用**，只是策略更宽（`packages/sandbox/sandbox/src/index.ts:84`）。代价是提供方不能缓存策略，每次都要重新包装 argv。

**`workspaceRoot` 在用不到它的模式下也带着。** 理由写在同一个接口的注释里：调用方只解析一次策略，再决定走哪条强制路径（`packages/sandbox/sandbox/src/index.ts:46`）。如果策略要按模式决定要不要携带 root，调用方就得解析两次，或者在调用点做模式分支。

**可写根只有一处定义。** `writableRoots(policy)`（`packages/sandbox/sandbox/src/roots.ts:103`）是 `workspace-write` 的规范、去重后的允许列表：工作区根、显式额外目录、`/tmp`、以及 `os.tmpdir()`。`read-only` 返回空数组。`canonicalPath`（`packages/sandbox/sandbox/src/roots.ts:62`）用 `realpathSync.native` 规范化，因为 macOS 上 `/tmp` 其实是 `/private/tmp`，按字面写就会匹配不到任何东西。

代价：所有强制方都必须走这一个函数。少走一个就会出现「写工具写不了 `/tmp` 但 bash 能写」这种不对称。

### 2.3 强制结果：后端报告的事实

`ConfinedArgv`（`packages/sandbox/sandbox/src/index.ts:114`）是提供方交回来的东西，四样：包装后的 `argv`、`enforcement`、`denialSignatures`、`runnerFailureRules`。

`enforcement` 只有 `full` 和 `partial` 两个值（`packages/sandbox/sandbox/src/index.ts:78`），含义是**后端对这个模式的承诺兑现到了什么程度**。`partial` 表示活跃的后端或较旧的内核 ABI 只管控了承诺中的一部分文件效果。

`denialSignatures` 是**这个后端的方言**：bwrap 的只读 bind 报 `EROFS` 文本，Landlock 报 `EACCES`，Seatbelt 报 `EPERM`（`packages/sandbox/sandbox-local/src/index.ts:226`）。源码说明为什么不能取跨后端的并集：并集会声称某个后端从不产生的拒绝（`packages/sandbox/sandbox/src/index.ts:119`）。

`runnerFailureRules` 标记的是 runner **在执行命令之前**就失败了的证据（`packages/sandbox/sandbox/src/index.ts:100`），本篇第五章的主角。


模式、策略、强制结果这三个词再加上 fail-closed，[术语表](/categories/deepseek-harness/glossary/)里各有一条；这一篇按它们在一次执行里的出场顺序讲。

## 三、它怎么工作：策略怎么落成强制

### 3.1 策略从哪来：三级优先级与工作区根

`ctx.sandboxPolicy.resolve()` 是唯一的解析入口（`packages/sandbox/sandbox-policy/src/index.ts:212`）。它返回完整的一份策略，调用方不需要自己拼。

#### 模式的三级优先级

优先级写在返回语句里，一行就够（`packages/sandbox/sandbox-policy/src/index.ts:219`）：显式传入的已批准模式，会话最后一次 `sandbox/mode` 事件，部署默认值。

部署默认值是 `read-only`（`packages/sandbox/sandbox-policy/src/index.ts:140`）。这是 fail-safe 的方向：想让会话能写工作区，必须显式 opt in。

会话覆盖没有单独的存储。`setSandboxMode` 追加一条 `sandbox/mode` 事件（`packages/sandbox/sandbox-policy/src/session-mode.ts:53`），一个投影单元把它折叠成该会话的当前模式（`packages/sandbox/sandbox-policy/src/index.ts:181`）。好处是覆盖状态随会话日志一起持久化，重放能复现；两个会话互相看不到对方的覆盖。

代价：`sandbox/mode` 是 log-only 事件，不进模型对话历史，只进系统上下文。排查「这次为什么能写」时，要去会话事件表里翻，不能在对话里找。

#### 工作区根的三个来源

`workspace-write` 的边界就是「工作区根」，所以它从哪来很要紧。`sessionWorkspaceRoot`（`packages/sandbox/sandbox-policy/src/index.ts:230`）按顺序取：

1. `workingDirectory` 服务给出的会话目录；
2. 会话 header 里的 `cwd`；
3. 部署配置的 `workspaceRoot`，默认 `process.cwd()`。

会话目录是相对路径或含 NUL 字节时，抛 `SandboxInvalidRootError`，错误码 `SANDBOX_INVALID_ROOT`（`packages/sandbox/sandbox/src/roots.ts:23`）。

这意味着**宿主把会话挪到别的目录，边界就跟着挪**。工作区不是配置里写死的常量。

#### 额外可写目录

`additionalWritableRoots` 是配置项与会话运行期注册的合集，两者在解析时一起快照（`packages/sandbox/sandbox-policy/src/index.ts:215`）。执行的时候再校验一遍：路径缺失、不是目录、是符号链接，都拒绝（`packages/sandbox/sandbox/src/roots.ts:36`）。

`registerWritableRoot`（`packages/sandbox/sandbox-policy/src/index.ts:252`）用 `ctx.effect` 注册，dispose 只移除自己那一条，别人的授权不受影响。它**不写日志**，所以 resume 或 fork 之后必须重新注册。

![策略从哪来：三级优先级与工作区根](figs/dsh-sandbox-resolve.svg)

#### 策略也进系统提示

`renderPolicyContext`（`packages/sandbox/sandbox-policy/src/index.ts:62`）把当前策略写进系统提示，让模型知道自己的处境。这句话里有一句很克制：**不要仅因为这个策略就拒绝必要的修改**——模型该试就试，碰壁了工具会告诉它边界在哪。

### 3.2 同一份策略，三条强制路径

策略解析完只是拿到了一份声明。要让它生效，得看它落到哪条路径上。这套源码里有三条路径，机制完全不同，但吃的是同一份策略。

#### 进程内文件围栏：fs-sandbox

`SandboxedFileSystem`（`packages/fs/fs-sandbox/src/index.ts:55`）继承 `LocalFileSystem`，把 resolve、stat、读取、列举、原子写、读-改-写临界区全部继承下来，只在**六个改动类操作**上各加一道围栏。读取一律放行——三档模式都允许读。

围栏本体是 `checkedTarget`（`packages/fs/fs-sandbox/src/index.ts:177`），三档各走一条：

- `danger-full-access`：原样返回目标，不围栏。
- `read-only`：抛 `FsError`，错误码 `FS_SANDBOX_DENIED`（`packages/fs/fs-sandbox/src/index.ts:182`）。
- `workspace-write`：**重新 resolve 一次**拿到最新的规范路径，再检查它是否落在某个可写根之下，不落就拒绝（`packages/fs/fs-sandbox/src/index.ts:187`、`packages/fs/fs-sandbox/src/index.ts:196`）。

重新 resolve 这一步是重点。检查完返回的是**那个新鲜的路径**，后面的写操作用的就是它——不存在「在这里检查、在那里写」的窗口。源码承认残留的 TOCTOU 只有一个：围栏复查与系统调用之间，祖先符号链接被换掉（`packages/fs/fs-sandbox/src/index.ts:16`）。

`isPathUnder`（`packages/fs/fs-sandbox/src/containment.ts:58`）先走词法比较，不匹配再比文件系统身份（`dev` 与 `ino`）。这样 Windows 的 8.3 短名和大小写别名不会绕过围栏。

**必须说清：这是信任代码里的策略检查，不是内核边界。** 操作本身还是 `open`、`rename` 这些普通系统调用，只有目标路径不可信，所以「规范化再判断包含」对这个面就够。跑不可信代码是 shell 那条路的事。

代价：这个围栏只在走文件工具时生效。绕过文件工具直接调 `ctx.fs` 的路径如果不传 `sandboxPolicy`，就落到部署默认值上（`packages/fs/fs-sandbox/src/index.ts:178`）。

#### 子进程包装：bash-sandbox

`SandboxBashExecutor`（`packages/shell/bash-sandbox/src/index.ts:45`）继承 `LocalBashExecutor`，做法是把命令交给 `ctx.sandbox` 包一层，拿到替换后的 argv 再 spawn。

`resolve`（`packages/shell/bash-sandbox/src/index.ts:85`）把完整策略贴到执行规格上，`execute`（`packages/shell/bash-sandbox/src/index.ts:89`）分两支：`danger-full-access` 直接走父类实现（`packages/shell/bash-sandbox/src/index.ts:92`），其余走 `confine`，把 `['bash', '-c', command]` 交给提供方（`packages/shell/bash-sandbox/src/index.ts:187`）。

**每个进程单独记一份事实。** `processFacts`（`packages/shell/bash-sandbox/src/index.ts:59`）按进程存下这次的模式、`enforcement`、拒绝方言、runner 失败规则。不同调用的后端方言可能不同，共用一个「最近一次包装」的值会用错的规则去归因。

#### 远端执行环境：environment 守护进程

第三条路径在 `packages/experimental/environment/` 里。一次运行带着 `SandboxExecutionPolicy` 发到目标机，守护进程在**自己那台机器上**解析这份策略：`runSandbox`（`packages/experimental/environment/src/sandbox.ts:152`）算出这次运行的沙箱事实，`confinedExec`（`packages/experimental/environment/src/sandbox.ts:206`）逐个包装命令，`execFacts`（`packages/experimental/environment/src/sandbox.ts:228`）判定某次 exec 的失败是不是被拒的文件效果。

两个细节。

**守护进程只带得了 `bwrap`。** 守护进程是一个单独的 JavaScript 文件，只能携带「一个程序加 argv」形态的 runner；Landlock 的 launcher、macOS 与 Windows 的 runner 都是原生可执行文件，随不了这个产物（`packages/experimental/environment/src/sandbox.ts:25`）。

**发过去的策略会被改写。** `remoteSandboxPolicy`（`packages/sandbox/sandbox/src/remote-policy.ts:31`）把 `workspaceRoot` 换成**目标机上**的目录；`additionalWritableRoots` 和 `sessionId` 根本不发——那些是本机的目录和本机的会话身份，发过去等于凭空授权。

远端的文件围栏走的是另一套包含判断（`packages/experimental/environment/src/worker-loop.ts:261`），用 `path.relative` 判前缀，而不是本地的 `isPathUnder`。这是有意的：守护进程跑在另一台机器上，比较的是那边的路径。

![同一份策略，三条强制路径](figs/dsh-sandbox-paths.svg)

代价：三套实现，同一套「模式」语义要自己对齐。收益是换执行环境不用改工具代码。

### 3.3 拒绝之后：三条让调用继续的路

策略说「不许写」之后，事情并没有结束。模型会继续尝试，人也会需要某些写入。源码给了三条路，粒度和批准强度都不同。

#### 提权：一次性的更宽模式

`WIDER_MODES`（`packages/sandbox/sandbox/src/escalation.ts:64`）定义了加法阶梯：`read-only` 可以申请 `workspace-write` 或 `danger-full-access`，`workspace-write` 只能申请 `danger-full-access`。

`approveEscalation`（`packages/sandbox/sandbox/src/escalation.ts:223`）是判定过程，顺序是硬的：

1. 请求的模式等于或窄于当前有效模式，直接返回当前模式，不问人（`packages/sandbox/sandbox/src/escalation.ts:225`）。**沙箱只放宽，不收紧。**
2. 要更宽但不在阶梯上，抛 `SANDBOX_ESCALATION_INVALID_ARGUMENT`（`packages/sandbox/sandbox/src/escalation.ts:229`）。
3. 没有审批服务，或者这次调用没有 Agent 可路由，抛 `SANDBOX_ESCALATION_UNAVAILABLE`——**失败，不是放行**（`packages/sandbox/sandbox/src/escalation.ts:235`）。
4. 用户拒绝是 `SANDBOX_ESCALATION_REJECTED`，审批中途取消是 `SANDBOX_ESCALATION_CANCELLED`（`packages/sandbox/sandbox/src/escalation.ts:263`）。

提权只对**这一次调用**生效。下一次调用重新解析策略，又回到原档。

模型侧有一套配套词汇。`sandboxDenialMarker`（`packages/sandbox/sandbox/src/escalation.ts:108`）是统一的拒绝标记，`escalationHintMarker`（`packages/sandbox/sandbox/src/escalation.ts:121`）是同回合的提权提示。提示挂在决定点上，模型不必回头去翻工具描述。参数上 `sandbox_permissions` 与 `justification` 必须成对出现，理由不能是空串（`packages/sandbox/sandbox/src/escalation.ts:88`）。

#### 授权：给一个目录开一张许可

`registerWritableRoot`（`packages/sandbox/sandbox-policy/src/index.ts:252`）给某个会话的**后续** workspace-write 操作多开一个目录。它是运行期状态，不进日志；dispose 只撤自己那一条；已经在跑的操作和进程保留已解析的权限。Windows 上额外目录授权只对 harness 文件工具生效，进程看不到它们（`packages/sandbox/sandbox/src/index.ts:59`）。

#### 换模式：整个会话换一档

`setSandboxMode` 追加一条 `sandbox/mode` 事件（`packages/sandbox/sandbox-policy/src/session-mode.ts:53`）。这是最粗的一档：影响该会话之后的所有受限调用，写进日志所以能重放。

三条路的粒度分别是「一次调用」「一个目录」「整个会话」，批准强度分别是「有人点同意」「没人管」「没人管但留痕」。混用会出「这次写到底谁批准的」说不清的情况。

代价：提权这条路每次都要走一遍审批交互，模型在一个被反复拒绝的任务上会消耗很多轮次。

### 3.4 沙箱之外的三道守门

#### 第一辑里沙箱只出现过一次

第 05 篇讲工具调用与能力边界的时候，沙箱在扩展面那张表里出现过一行，备注是「三档文件访问策略；无法强制时失败，绝不降级裸跑」。讲能力缝的时候还有一句「沙箱不是更严的本地」。

这一篇拆的是那一行下面的东西。

**第一辑讲的是缝。** `ctx.sandbox` 是服务定义，一个抽象类（`packages/sandbox/sandbox/src/index.ts:209`）；`sandbox-local` 是提供方；`bash-sandbox` 与 `fs-sandbox` 是消费者。三个角色齐全，缝就成立。

**这一篇讲的是缝里面。** 模式怎么解析、策略怎么落到强制、装不上的时候怎么失败、失败之后怎么分责任。

第一辑那句「选择权在配置里，不在代码里」，在这一篇有具体落点：提供方是插件，装哪个插件由配置决定，而工具代码一行不改。`fs-sandbox` 继承 `fs-local`，`bash-sandbox` 继承 `bash-local`，继承来的全是实际执行逻辑，围栏只是加在上面的一层。

第一辑那句「沙箱不是更严的本地，是同世界约束」，在这一篇补上后半句：它管的是**文件效果**，网络与进程可见性不在这套词汇里（`packages/sandbox/sandbox/src/index.ts:36`）。想要真正的隔离，得换容器、microVM 或远程执行器，不是换一个沙箱档位。

执行边界不只是「能不能写这个文件」。还有三件事会让一次运行失控，而且它们和沙箱是两套独立的机制——沙箱管权限，这三道管的是**规模、时长和节奏**。

#### 溢出：spill

工具结果可能大到一次就把整轮上下文撑爆。spill 存储把超长文本落到磁盘，模型拿到的只是一个定位符加一句检索指引。

`bound`（`packages/spill/spill-policy/src/index.ts:92`）先估 token，超过 `maxInlineTokens` 就存。存下来的是完整原文，模型看到的是**保留下来的首尾加一段省略号**：`retainContent`（`packages/spill/spill-policy/src/retention.ts:48`）把预算对半分给头尾，中间用 `[...]` 断开。

图片不可分割，所以预算切在一张图上时，那部分预算就浪费了。

两个容易被忽略的细节。**通知本身也要算钱**：预留的那份预算要够放下省略通知，放不下就直接抛错（`packages/spill/spill-policy/src/index.ts:114`）。**存失败不是失败**：保存出错时保留内联内容，只 warn 一句，不把一次成功的工具调用变成 `isError`（`packages/spill/spill-policy/src/index.ts:129`）。

本地后端把文件写在私有根下的会话目录里，随机文件名，排他且仅所有者可写（`packages/spill/spill-local/src/store.ts:108`）。

**它拦什么**：一个巨大的工具结果吃掉整轮上下文。

**它拦不住什么**：模型主动把内容读回来；也拦不住许多个中等结果叠加——预算是按单个结果算的。

#### 超时：timeout-policy

工具自己声明 `timeoutMs`，包装器给它装一个截止时间（`packages/guard/timeout-policy/src/index.ts:56`、`packages/guard/timeout-policy/src/index.ts:61`）。

自己的定时器触发时，结果被换成一份结构化的 `TOOL_TIMEOUT`（`packages/guard/timeout-policy/src/index.ts:41`）。判定用的是**错误码的作用域**：只有码是本插件自己的那个 `TOOL_TIMEOUT` 才算它的定时器打响了，外层传下来的截止时间会被当成普通的取消（`packages/guard/timeout-policy/src/index.ts:73`）。

工具没声明 `timeoutMs` 就直接放行，不装截止时间（`packages/guard/timeout-policy/src/index.ts:58`）。

**它拦什么**：一个挂住的调用把整个回合吊死。

**它拦不住什么**：不理会 `signal` 的工具——取消是协作式的，工具必须自己实现；也拦不住合法的长时间任务，那属于后台作业那条路。

#### 重复：repeat-tool-reminder

这个守卫数的是「同一个 Agent 连续调同一个工具、参数完全相同」（`packages/guard/repeat-tool-reminder/src/index.ts:205`）。参数先做深键排序再序列化，所以只有属性顺序不同的两次调用算作同一次（`packages/guard/repeat-tool-reminder/src/index.ts:118`）。

默认阈值是 `[3, 5, 8]`（`packages/guard/repeat-tool-reminder/src/index.ts:60`）。第一个阈值给一句温和提醒，之后给一份详细的：工具名、连续次数、参数预览（`packages/guard/repeat-tool-reminder/src/index.ts:78`）。参数预览有长度上限，但链的键永远比完整的规范串——预览短了不影响判定精度。

用户插话会清掉整条链（`packages/guard/repeat-tool-reminder/src/index.ts:241`）。跨一条用户消息的重复不算循环。

被拒绝的调用也计数（`packages/guard/repeat-tool-reminder/src/index.ts:200`）。模型死磕一个被拒的调用，正是要打断的那种循环。

**它拦什么**：原地打转。

**它拦不住什么**：它只能**提醒**——往上下文里塞一条消息，不否决任何调用（`packages/guard/repeat-tool-reminder/src/index.ts:231`）。真正正当的重复调用，比如轮询一个文件，会收到误报，除非把那个工具写进 `restartCountAfter`（`packages/guard/repeat-tool-reminder/src/index.ts:44`）。

![三道守门：各拦什么、各拦不住什么](figs/dsh-sandbox-guards.svg)

代价：三道都不是强制边界。spill 是尽力而为，timeout 依赖工具配合，repeat 只能提醒。所以它们的失败形态是同一种——**看起来还在跑，其实已经失控了**。


## 四、哪些地方故意不降级：装不上就不跑

### 4.1 fail-closed：装不上就不跑

这是本篇最要紧的一章。

#### 探测与仲裁

`PLATFORM_CHAINS`（`packages/sandbox/sandbox-local/src/index.ts:179`）给出每个平台的 runner 链：Linux 是 `bwrap` 然后 `landlock`，macOS 只有 `seatbelt`，Windows 只有 `windows-acl`。

仲裁规则在 `chainVerdict`（`packages/sandbox/sandbox-local/src/index.ts:554`）：**只有一个候选就直接选，不探测**；有多个候选才按顺序做功能探测；全都不通就是 `unavailable`。

探测是真跑一遍。bwrap 用只读的 profile 包一次 `true`（`packages/sandbox/sandbox-local/src/index.ts:89`），Seatbelt 同理（`packages/sandbox/sandbox-local/src/index.ts:106`），Windows 的 ACL runner 用 `cmd /c exit 0`（`packages/sandbox/sandbox-local/src/index.ts:126`）。有超时保护，默认 5000 毫秒（`packages/sandbox/sandbox-local/src/index.ts:276`）。

#### 不可用时失败，绝不降级

`selectRunner`（`packages/sandbox/sandbox-local/src/index.ts:547`）见到 `unavailable` 就抛 `SandboxUnavailableError`，错误码 `SANDBOX_UNAVAILABLE`（`packages/sandbox/sandbox/src/index.ts:143`）。

关键是它**不返回原始 argv**。抽象基类的契约写得很直接：`confine` 要么返回受约束的 argv，要么在包装阶段或 runner 执行阶段失败，**静默的无约束透传永远不合法**（`packages/sandbox/sandbox/src/index.ts:205`）。

为什么这么严。「装不上沙箱就照常跑」等于把沙箱变成一个可选项——而沙箱的全部意义就在于是不是可选项。用户永远不知道自己有没有沙箱，直到出事那天。

`SandboxUnavailableError` 的错误消息直接给出补救清单：装 bubblewrap、换 Landlock 内核、确认 `sandbox-exec` 可用，或者把消费者切到 `danger-full-access`（`packages/sandbox/sandbox/src/index.ts:153`）。**降级是一个显式的决定，不是默认行为。**

#### 装上了，但准备失败

另一类失败不是「没有 runner」，而是「有 runner，但准备不出宿主状态」。`SandboxPreparationError`（`packages/sandbox/sandbox/src/index.ts:182`）有两个码：

- `SANDBOX_PREPARATION_FAILED`：宿主状态准备不了，比如 Windows 的 ACL 授权或者专属临时目录建不出来。
- `SANDBOX_INVALID_TEMP_ROOT`：宿主临时根落在工作区里面。

第二个码的逻辑值得看一眼。Windows 侧每个会话要一个随机的私有临时目录，临时根若在工作区里面，这个目录就会**继承工作区的写授权**。所以这种情况直接拒绝（`packages/sandbox/sandbox-local/src/index.ts:434`），连一次 ACL 修改都不做。

准备失败时提供方先回滚再抛错，命令不跑（`packages/sandbox/sandbox/src/index.ts:179`）。

#### 「命令没跑」与「命令被拒」必须分开

这是 fail-closed 里最容易做错的地方，也是第五章真正的技术内容。

- **拒绝（denial）**：沙箱正常工作，命令跑了，内核拒绝了某个文件效果。stderr 里是这个后端的方言。
- **runner 失败（runner failure）**：沙箱自己没起来，命令**根本没跑**。这是基础设施故障，报成任务失败会把问题指向错误的地方。

分类规则在 `classifyRunnerFailure`（`packages/sandbox/sandbox/src/diagnostics.ts:65`）：非零退出码，满足规则自己的退出码门控，逐行扫 stderr，先按**整行相等**排除信息性行，再看这行里有没有致命签名。

**退出码本身永远不证明 runner 失败。** 一个只是恰好打印了那段签名的普通命令会被误判。每个后端的规则都带退出码门控：Landlock 用 125 加 `landlock-run: ` 前缀，Windows 的 ACL runner 用 127 加 `windows-acl-run: `（`packages/sandbox/sandbox-local/src/index.ts:252`）。Landlock 还把「older Landlock ABI 的部分强制执行」列为信息性行，免得每次受限运行都被当成故障（`packages/sandbox/sandbox-local/src/index.ts:257`）。

消费方先查 runner 失败，再查拒绝（`packages/shell/bash-sandbox/src/index.ts:120`）。顺序反了会把「沙箱没起来」报成「你的命令被拒绝了」。

spawn 阶段的归因更保守。`isRunnerSpawnFailure`（`packages/sandbox/sandbox/src/diagnostics.ts:33`）只认 `ENOENT` 与 `EACCES`，且要求错误的 `path` 恰好等于 `argv[0]`，并且要先独立确认调用方的工作目录本身是可用的——否则一个「工作目录不存在」会被误报成「runner 坏了」。

![fail-closed：装不上就不跑](figs/dsh-sandbox-failclosed.svg)

代价：每个新后端都要维护一组方言签名，而且这套规则本身是一个长期维护点。收益是失败时能立刻分清是环境的错还是命令的错。


## 五、代价：执行边界的账单

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 策略解析成额外一层 | 每个后端都要记得调 `resolve()` | 第一次写新的能力后端 |
| 语义要自己对齐 | fs 围栏和 runner 的可写根差一点 | 第一次加新的强制方言 |
| fail-closed 表现钝 | 配置没写对只看到「沙箱不可用」 | 第一次装错环境 |
| 拒绝方言要逐个维护 | 新 runner 要加一组签名 | 第一次加新平台 |
| 强制层数多 | 一个写操作被查了两遍 | 第一次做性能分析 |
| 提权要等一轮 | 模型被拒后要多花一次交互 | 第一次遇到要写工作区的任务 |
| spill 是尽力而为 | 大结果照样进上下文 | 第一次设错 `maxInlineTokens` |
| repeat 只能提醒 | 循环照样发生，只是不那么吵 | 第一次死磕一个工具 |

**策略解析成额外一层。** 这套设计把「解析」和「强制」分开，中间多一次调用、多一份结构。每个新写的后端都得记得先 `resolve()` 再执行，忘了就会静默用上部署默认值——这类错误在第一次发生时不报错。

**fail-closed 的表现是钝的。** 沙箱装不上，报出来的是 `SANDBOX_UNAVAILABLE`，看不出是哪个 runner 链没通、是没装 bubblewrap 还是内核太老。排查成本落在运维上，不在代码里。

**强制层数多。** 同一个写操作，文件工具走一遍围栏，shell 走一遍 runner。两次检查的语义要一致，否则就会出现「写工具不让写但 bash 能写」的不对称。这套源码用 `writableRoots` 这一个函数来保证一致，但保证的是「用了这个函数」，不是「不会用错」。

## 六、怎么验证：强制边界的性质

| 要验的不变量 | 注入什么 | 期望现象 |
| --- | --- | --- |
| 沙箱不可用即失败 | 把 `bwrap` 从 `PATH` 里移走，并让 Landlock launcher 也不可用 | 报 `SANDBOX_UNAVAILABLE`，命令不执行，绝不退回裸跑 |
| 装上但不准备失败 | 把宿主临时根指到工作区里面 | 报 `SANDBOX_INVALID_TEMP_ROOT`，一次 ACL 修改都没发生 |
| 默认档是只读 | 不配 `mode`，装 `fs-sandbox` 与 `bash-sandbox` | 写操作报 `FS_SANDBOX_DENIED`，读取正常 |
| 会话覆盖压过部署默认 | 给会话写一条 `sandbox/mode` 事件 | 之后的调用按新档执行，重放后档位不变 |
| 边界跟着会话走 | 把会话的工作目录改到别的目录 | `workspace-write` 随之改边界，旧目录写不了 |
| 额外根必须是真的目录 | 注册一个不存在的路径或一个符号链接 | 注册被拒，不是「先放着以后再说」 |
| 拒绝与 runner 失败要分开 | 让 runner 打印致命签名后以门控退出码退出 | 报成 `SANDBOX_UNAVAILABLE`，不是普通任务失败 |
| 普通命令不算 runner 失败 | 让被执行的命令自己打印同一段签名 | 报成普通失败，不报沙箱不可用 |
| 路径别名绕不过围栏 | 用 `..` 或符号链接指向工作区外的文件 | 写被拒，报错里的路径是解析后的真实位置 |
| 逃逸要用新的一次调用 | 对被拒的调用加 `sandbox_permissions` 重试 | 走审批，批准后只这一次生效，下次回到原档 |
| 大结果会被落盘 | 把 `maxInlineTokens` 设小，让工具返回大结果 | 结果变成首尾加省略号加一个定位符，原始内容在磁盘上 |
| 挂住的调用会超时 | 让工具声明 `timeoutMs` 然后一直不返回 | 结果是 `TOOL_TIMEOUT`，回合继续往下走 |
| 重复调用会被点名 | 让模型连着三次调同一个工具、参数完全一样 | 第三次之后上下文里多一条重复提醒，调用本身没被否决 |
| 额外根在 Windows 上只管文件工具 | 在 Windows 上注册一个额外可写目录 | 文件工具能写，进程写不了 |

三处容易回归。「拒绝」与「runner 失败」的分界判据是「退出码门控 + 致命签名」两者同时成立，退出码本身不算数（`packages/sandbox/sandbox/src/index.ts:98`）：runner 真失败时报沙箱不可用，普通命令恰好打印同样签名时报普通失败。提权必须验证它只生效一次——批准后紧接着的下一调用要回到原档。三道守门要盯住「拦不住」的那一半：spill 看原始内容确实在磁盘上，timeout 看回合确实继续了，repeat 看调用确实没有被拦下来。

## 七、还能接什么：换一种强制实现

### 7.1 可以换什么，以及两套语义

同一套模式语义，换实现就是换一整套行为。

#### 能换什么

| 能力 | 本地实现 | 受限实现 | 差别在哪 |
| --- | --- | --- | --- |
| 文件系统 | `fs-local` | `fs-sandbox` | 读一样放行；六个改动操作各加一道围栏 |
| Shell | `bash-local` | `bash-sandbox`、`pwsh-sandbox` | argv 被包一层；执行器负责结果归因 |
| 进程 | 无 | `sandbox-local` 的 runner 链 | bwrap、Landlock、Seatbelt、ACL 受限令牌 |

两种换法的代价不同。文件系统那一层是**进程内检查**，便宜、可移植，但不是内核边界，而且只在走文件工具时生效。Shell 那一层是**内核级隔离**，贵、要装东西，但管的是模型完全看不见的代码。

#### Windows ACL 与 Unix 沙箱的差别

同一个模式在两个平台上是两种实现，差别比「换个后端」大得多。

**机制不同。** Unix 侧是挂载与系统调用过滤：bwrap 的 mount profile、Landlock 的系统调用、Seatbelt 的 SBPL profile。Windows 侧是访问检查：一个 `WRITE_RESTRICTED` 令牌，它的 restricting SID 列表里装着工作区写 SID 和临时目录写 SID，写访问检查取交集，只有带着这两个 SID 之一有写 ACE 的地方才通过（`packages/sandbox/sandbox-windows-acl/src/index.ts:1`）。令牌还被降到 Low integrity，每个被授予的目录带 Low no-write-up 标签（`packages/sandbox/sandbox-windows-acl/src/index.ts:290`）。

**管的东西不同。** Unix 侧读写都写进 profile，读也在约束里。Windows 侧的交集检查只覆盖写访问，所以**读完全不受限**（`packages/sandbox/sandbox-windows-acl/src/index.ts:27`）。这就是为什么 `windows-acl` 报的 `enforcement` 永远是 `partial`（`packages/sandbox/sandbox-local/src/index.ts:197`）。

**授权模型不同。** Windows 侧的写 SID 是**每个工作区一个**，由规范工作区路径确定性导出（`packages/sandbox/sandbox-local/src/index.ts:9`）。工作区根的 ACE 每个工作区每台机器只落一次，之后每次 provision 命中「精确 ACE 跳过」，不必重新传播整棵树。而临时目录是**每个会话一个**随机私有目录加一个**独立**的 SID，所以共用同一个工作区的两个会话进不了对方的临时树（`packages/sandbox/sandbox-local/src/index.ts:427`）。

**代价也不同。** 工作区的 ACE **永不撤销**——它就是那个跨会话复用缓存（`packages/sandbox/sandbox-local/src/index.ts:509`）。临时 ACE 在提供方 dispose 时撤销，目录一并删掉。崩溃残留不会被回收，但新的提供方不会复用残留的路径或 SID，所以残留只是一份垃圾，不是一份授权。

还有两条 Unix 侧没有的边界：NTFS 硬链接把同一个文件对象别名到工作区外的路径；被别的 AppContainer 工具 ACL 过的目录树，Low integrity 子进程读不了。

![Windows ACL 与 Unix 沙箱：同一个模式，两种机制](figs/dsh-sandbox-windows.svg)


## 自检清单

- [ ] 你的策略默认值是 `read-only` 吗？想放宽是显式 opt in 的，还是默认就松的？
- [ ] 沙箱不可用时，系统是失败还是悄悄退回裸跑？失败的话，错误码能被上层路由吗？
- [ ] 「命令被拒绝」和「沙箱自己没起来」在你的代码里能分得开吗？分不开就会把基础设施故障报成任务失败。
- [ ] 你自己的强制方言登记在册吗？新增一个 runner 的时候，退出码门控和致命签名都补齐了吗？
- [ ] 策略是逐调用解析的吗？还是被你缓存成了长期状态？
- [ ] 「工作区」的根跟着会话走吗？宿主挪了会话，边界跟着挪了吗？
- [ ] 额外可写目录在注册时校验了吗？缺失、不是目录、符号链接这三种都在注册那一刻拒掉了吗？
- [ ] 运行期注册的额外目录，resume 或 fork 之后重新注册了吗？
- [ ] 你的后端在 Windows 上是不是只管写？读不受限这件事有没有被上层误当成受控？
- [ ] 大结果落盘的预算设对了吗？预算是按单个结果算的，多个中等结果叠加的情况算过吗？
- [ ] 卡住的工具声明 `timeoutMs` 了吗？没声明的工具在包装器眼里是「不会超时」的。
- [ ] 重复调用的提醒够用吗？如果某个工具本来就会被反复调用，它在 `restartCountAfter` 里吗？

## 小结

这一篇做了三件事：**把三档文件访问策略从声明变成强制**（`ctx.sandboxPolicy.resolve()` 解析出策略，三条路径各自落成执行），**把「装不上」变成一次可见的失败而不是一次静默的降级**（`SANDBOX_UNAVAILABLE` 与 `SANDBOX_PREPARATION_FAILED` 都带着命令没跑的证据），并且**分清了失败的责任**（拒绝是沙箱在工作，runner 失败是沙箱没起来）。

最值得学的是那个默认值链条：从部署默认 `read-only`，到会话覆盖，到已批准的提权，每一层的默认值都倒向更严的一侧；沙箱不可用时的行为是失败而不是降级；审批服务缺失时提权也失败。一条链上只要有一环倒向宽松，整套东西就废了。

最贵的地方是维护：每个后端一套拒绝方言、一套 runner 失败签名、一个可写根推导；Windows 与 Unix 之间的语义差还要单独对账。再加上策略解析这一层间接，写错一个调用点不会立刻报错，只会在第一次越权时被发现。

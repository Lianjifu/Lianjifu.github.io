---
title: 沙箱与执行边界
desc: DeepSeek Harness 源码手记第 08 篇：三档文件访问策略怎么从声明落成强制、沙箱装不上时为什么必须失败而不是降级裸跑，以及溢出、超时、重复三道守门。
date: 2026-12-17
section: 源码手记
slug: sandbox
---

模型能做的事只有两样：说话，和调工具。说话进不了文件系统，工具可以。所以「模型能不能改这个文件」这个问题，最终要由一个模型改不了的东西来回答。系统提示里写「不要修改 X 目录」不算回答，提示是建议，模型可以遵守也可以不遵守；路径是字符串，`../../etc/passwd` 不会因为提示里写了 X 就变得安全。

这套源码把回答拆成三个角色：`ctx.sandbox` 是服务定义，一个抽象类（`packages/sandbox/sandbox/src/index.ts:209`）；`sandbox-local` 是提供方；`fs-sandbox` 与 `bash-sandbox` 是消费者。消费者不自己判断内核边界，它们把策略和 argv 交给提供方，提供方在目标机上选 runner、包 argv、报告这次强制兑现到了什么程度。策略由 `ctx.sandboxPolicy.resolve()` 解析，逐调用携带，不挂在提供方上。

三档策略听起来只是三个枚举值：`read-only`、`workspace-write`、`danger-full-access`。要让这三个值真的落成强制，得回答五个问题：谁解析这次调用适用哪一档；工作区根从哪来；文件工具和 shell 工具是不是同一套判据；沙箱装不上时怎么办；策略被违反之后模型还能不能继续。

这一篇追一次受限执行：会话在 `workspace-write` 下，模型让 bash 执行一条试图写工作区外文件的命令。从 `resolve()` 解析策略开始，经过 `bash-sandbox` 的包装、`sandbox-local` 的 runner 选择与 spawn，最后停在「命令被内核拒绝」或「runner 根本没起来」这两类结果上。文件围栏、远端环境、提权与三道守门挂在这条链的不同点。

## 一、策略在目标机上才算得数

三个角色在插件树里各占一层。`ctx.sandbox` 只声明 `confine` 的契约；`sandbox-local` 实现它；`fs-sandbox` 与 `bash-sandbox` 是消费者。`ctx.sandboxPolicy` 另占一个服务位，把配置、会话事件和调用方传入的模式合成一份策略。配置行决定装哪个提供方。

文件系统从 `fs-local` 换到 `fs-sandbox`，读一样放行，六个改动操作各加一道围栏；Shell 从 `bash-local` 换到 `bash-sandbox` 或 `pwsh-sandbox`，argv 被包一层，执行器负责结果归因；进程没有本地实现，只有 `sandbox-local` 的 runner 链。文件系统那层便宜、可移植，但不是内核边界；Shell 那层是内核级隔离，贵、要装东西，管的是模型看不见的代码。

`SandboxMode` 是三个字符串（`packages/sandbox/sandbox/src/index.ts:40`）：`read-only` 只允许必要的写入汇，比如 POSIX runner 授予的 `/dev/null`；`workspace-write` 允许工作区根目录、显式声明的额外目录、以及后端承诺的临时区域；`danger-full-access` 绕过约束。词汇只管文件效果，网络访问和进程可见性不在里面（`packages/sandbox/sandbox/src/index.ts:36`）。只有前两档能被送到提供方，`ConfinedSandboxMode` 是 `Exclude<SandboxMode, 'danger-full-access'>`（`packages/sandbox/sandbox/src/index.ts:43`）；第三档直接 spawn 原始 argv，根本不调用 `ctx.sandbox`，它没有边界可传。三档也不是三级刻度：`read-only` 到 `workspace-write` 是加法关系，`danger-full-access` 是另一个维度，它不是「更多可写根」，而是「不设边界」。

![三档策略：可写的范围与谁来强制](figs/dsh-sandbox-modes.svg)

下面这个交互台把三档各自落到执行上的那一步摆出来。点一档，左边换成那一档真正执行的代码；第四个节点是沙箱装不上时的落点，后面展开。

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

`SandboxExecutionPolicy`（`packages/sandbox/sandbox/src/index.ts:50`）是四个字段：`mode`、`workspaceRoot`、`additionalWritableRoots`、`sessionId`。`SandboxPolicy`（`packages/sandbox/sandbox/src/index.ts:88`）是它收窄后的版本，`mode` 只能是受约束的两档。

策略逐调用携带，注释说：两个消费者可以同时用不同策略跑在同一个提供方上，一次被批准的提权重试也是一次新的调用，只是策略更宽（`packages/sandbox/sandbox/src/index.ts:84`）。代价是提供方不能缓存策略，每次都要重新包装 argv。`workspaceRoot` 在用不到它的模式下也带着，因为调用方只解析一次策略，再决定走哪条强制路径（`packages/sandbox/sandbox/src/index.ts:46`）。

可写根只有一处定义。`writableRoots(policy)`（`packages/sandbox/sandbox/src/roots.ts:103`）是 `workspace-write` 的规范、去重后的允许列表：工作区根、显式额外目录、`/tmp`、以及 `os.tmpdir()`。`read-only` 返回空数组。`canonicalPath`（`packages/sandbox/sandbox/src/roots.ts:62`）用 `realpathSync.native` 规范化，因为 macOS 上 `/tmp` 其实是 `/private/tmp`，按字面写就会匹配不到任何东西。所有强制方都必须走这一个函数，少走一个就会出现「写工具写不了 `/tmp` 但 bash 能写」这种不对称。

提供方交回 `ConfinedArgv`（`packages/sandbox/sandbox/src/index.ts:114`）：包装后的 `argv`、`enforcement`、`denialSignatures`、`runnerFailureRules`。`enforcement` 只有 `full` 和 `partial` 两个值（`packages/sandbox/sandbox/src/index.ts:78`），含义是后端对这个模式的承诺兑现到了什么程度。`partial` 表示活跃的后端或较旧的内核 ABI 只管控了承诺中的一部分文件效果。

`denialSignatures` 是这个后端的方言：bwrap 的只读 bind 报 `EROFS` 文本，Landlock 报 `EACCES`，Seatbelt 报 `EPERM`（`packages/sandbox/sandbox-local/src/index.ts:226`）。源码说明为什么不能取跨后端的并集：并集会声称某个后端从不产生的拒绝（`packages/sandbox/sandbox/src/index.ts:119`）。`runnerFailureRules` 标记的是 runner 在执行命令之前就失败了的证据（`packages/sandbox/sandbox/src/index.ts:100`）。

`ctx.sandboxPolicy.resolve()` 是唯一的解析入口（`packages/sandbox/sandbox-policy/src/index.ts:212`）。模式按三级优先级取（`packages/sandbox/sandbox-policy/src/index.ts:219`）：显式传入的已批准模式，会话最后一次 `sandbox/mode` 事件，部署默认值。部署默认值是 `read-only`（`packages/sandbox/sandbox-policy/src/index.ts:140`），想让会话能写工作区，必须显式 opt in。

会话覆盖没有单独的存储。`setSandboxMode` 追加一条 `sandbox/mode` 事件（`packages/sandbox/sandbox-policy/src/session-mode.ts:53`），投影单元把它折成当前模式（`packages/sandbox/sandbox-policy/src/index.ts:181`）。覆盖随日志持久化，重放能复现，两个会话互相看不到。代价是它 log-only，不进模型对话历史；排查「这次为什么能写」要去事件表里翻。

`workspaceRoot` 由 `sessionWorkspaceRoot`（`packages/sandbox/sandbox-policy/src/index.ts:230`）按顺序取：`workingDirectory` 服务给出的会话目录、会话 header 里的 `cwd`、部署配置的 `workspaceRoot`（默认 `process.cwd()`）。会话目录是相对路径或含 NUL 字节时，抛 `SandboxInvalidRootError`，错误码 `SANDBOX_INVALID_ROOT`（`packages/sandbox/sandbox/src/roots.ts:23`）。宿主把会话挪到别的目录，边界就跟着挪。

`additionalWritableRoots` 是配置项与会话运行期注册的合集，两者在解析时一起快照（`packages/sandbox/sandbox-policy/src/index.ts:215`）。执行的时候再校验一遍：路径缺失、不是目录、是符号链接，都拒绝（`packages/sandbox/sandbox/src/roots.ts:36`）。`registerWritableRoot`（`packages/sandbox/sandbox-policy/src/index.ts:252`）用 `ctx.effect` 注册，dispose 只移除自己那一条，别人的授权不受影响。它不写日志，所以 resume 或 fork 之后必须重新注册。

![策略从哪来：三级优先级与工作区根](figs/dsh-sandbox-resolve.svg)

`renderPolicyContext`（`packages/sandbox/sandbox-policy/src/index.ts:62`）把当前策略写进系统提示，让模型知道自己的处境。这句话里有一句很克制：不要仅因为这个策略就拒绝必要的修改。模型该试就试，碰壁了工具会告诉它边界在哪。

## 二、一次命令被拒，责任停在哪一步

### 2.1 策略先贴到执行规格上，再由提供方包装 argv

会话在 `workspace-write`，模型让 bash 执行一条写 `$HOME/.bashrc` 的命令，工作区根之外。工具管线把执行交给 `SandboxBashExecutor`（`packages/shell/bash-sandbox/src/index.ts:45`），`resolve`（`packages/shell/bash-sandbox/src/index.ts:85`）把完整策略贴到执行规格上，这一步不做强制，只是把「这次调用适用哪一档」固定下来。`execute`（`packages/shell/bash-sandbox/src/index.ts:89`）看到不是 `danger-full-access`，走 `confine`（`packages/shell/bash-sandbox/src/index.ts:187`），把 `['bash', '-c', command]` 交给 `ctx.sandbox`。

提供方这时才选 runner。规则在第三章展开，结果是：包装后的 argv 被 spawn 出去，`processFacts`（`packages/shell/bash-sandbox/src/index.ts:59`）按进程存下这次模式、`enforcement`、拒绝方言、runner 失败规则。不同调用可能落到不同后端，共用一个「最近一次包装」的值会用错规则归因。

![同一份策略，三条强制路径](figs/dsh-sandbox-paths.svg)

### 2.2 命令跑完，先判 runner 失败，再判拒绝

一次受限执行有三种结果：成功；命令跑了但内核拒绝了某个文件效果，这是 denial；runner 自己没起来，命令根本没跑，这是 runner failure。前两种都是沙箱在工作，第三种是基础设施故障。

分类在 `classifyRunnerFailure`（`packages/sandbox/sandbox/src/diagnostics.ts:65`）：非零退出码，满足规则自己的退出码门控，逐行扫 stderr，先按整行相等排除信息性行，再看这行里有没有致命签名。退出码本身永远不证明 runner 失败（`packages/sandbox/sandbox/src/index.ts:98`）。一个恰好打印那段签名的普通命令会被误判，所以每个后端的规则都带退出码门控：Landlock 用 125 加 `landlock-run: ` 前缀，Windows 的 ACL runner 用 127 加 `windows-acl-run: `（`packages/sandbox/sandbox-local/src/index.ts:252`）。Landlock 还把「older Landlock ABI 的部分强制执行」列为信息性行（`packages/sandbox/sandbox-local/src/index.ts:257`），免得每次受限运行都被当成故障。

消费方先查 runner 失败，再查拒绝（`packages/shell/bash-sandbox/src/index.ts:120`）。顺序反了会把「沙箱没起来」报成「你的命令被拒绝了」。

spawn 阶段的归因更保守。`isRunnerSpawnFailure`（`packages/sandbox/sandbox/src/diagnostics.ts:33`）只认 `ENOENT` 与 `EACCES`，且要求错误的 `path` 恰好等于 `argv[0]`，并且要先独立确认调用方的工作目录本身是可用的；否则一个「工作目录不存在」会被误报成「runner 坏了」。

命令退出非零且 stderr 里有本后端方言，结果标成 denial，模型可以据此申请提权。runner 失败直接报沙箱不可用，命令没执行过，重试同一条不会变好。

### 2.3 文件工具是另一条围栏，检查完写的是刚解析的路径

`SandboxedFileSystem`（`packages/fs/fs-sandbox/src/index.ts:55`）继承 `LocalFileSystem`，resolve、stat、读取、列举、原子写、读-改-写临界区全部继承下来，只在六个改动类操作上各加一道围栏。读取一律放行，三档模式都允许读。

围栏本体是 `checkedTarget`（`packages/fs/fs-sandbox/src/index.ts:177`），三档各走一条：`danger-full-access` 原样返回目标；`read-only` 抛 `FsError`，错误码 `FS_SANDBOX_DENIED`（`packages/fs/fs-sandbox/src/index.ts:182`）；`workspace-write` 重新 resolve 一次拿到最新的规范路径，再检查它是否落在某个可写根之下（`packages/fs/fs-sandbox/src/index.ts:187`、`packages/fs/fs-sandbox/src/index.ts:196`）。

重新 resolve 后返回的是那个新鲜的路径，后面的写操作用的就是它，不存在「在这里检查、在那里写」的窗口。源码承认残留的 TOCTOU 只有一个：围栏复查与系统调用之间，祖先符号链接被换掉（`packages/fs/fs-sandbox/src/index.ts:16`）。

`isPathUnder`（`packages/fs/fs-sandbox/src/containment.ts:58`）先走词法比较，不匹配再比文件系统身份（`dev` 与 `ino`），Windows 的 8.3 短名和大小写别名不会绕过围栏。

这不是内核边界，只是信任代码里的策略检查。操作本身还是 `open`、`rename` 这些普通系统调用，只有目标路径不可信，「规范化再判断包含」够了；跑不可信代码是 shell 那条路的事。代价是这个围栏只在走文件工具时生效。绕过文件工具直接调 `ctx.fs` 的路径如果不传 `sandboxPolicy`，就落到部署默认值上（`packages/fs/fs-sandbox/src/index.ts:178`）。Windows 上额外目录授权也只对 harness 文件工具生效，进程看不到它们（`packages/sandbox/sandbox/src/index.ts:59`）。

### 2.4 被拒之后，三条路让调用继续

策略说「不许写」之后，模型会继续尝试，人也可能需要某些写入。源码给了三条路，粒度和批准强度都不同。

| 路 | 粒度 | 谁批准 | 留痕 |
| --- | --- | --- | --- |
| 提权 | 一次调用 | 审批服务，用户点同意 | 审批记录 |
| 额外目录 | 一个目录的后续调用 | 没人管 | 不写日志，resume 或 fork 后重注册 |
| 换模式 | 整个会话 | 没人管 | `sandbox/mode` 事件，可重放 |

提权由 `WIDER_MODES`（`packages/sandbox/sandbox/src/escalation.ts:64`）定义加法阶梯：`read-only` 可以申请 `workspace-write` 或 `danger-full-access`，`workspace-write` 只能申请 `danger-full-access`。`approveEscalation`（`packages/sandbox/sandbox/src/escalation.ts:223`）的顺序是硬的。请求的模式等于或窄于当前有效模式，直接返回当前模式，不问人（`packages/sandbox/sandbox/src/escalation.ts:225`），沙箱只放宽不收紧。要更宽但不在阶梯上，抛 `SANDBOX_ESCALATION_INVALID_ARGUMENT`（`packages/sandbox/sandbox/src/escalation.ts:229`）。没有审批服务，或者这次调用没有 Agent 可路由，抛 `SANDBOX_ESCALATION_UNAVAILABLE`，失败不是放行（`packages/sandbox/sandbox/src/escalation.ts:235`）。用户拒绝是 `SANDBOX_ESCALATION_REJECTED`，审批中途取消是 `SANDBOX_ESCALATION_CANCELLED`（`packages/sandbox/sandbox/src/escalation.ts:263`）。提权只对这一次调用生效，下一次调用重新解析策略，又回到原档。

模型侧有一套配套词汇。`sandboxDenialMarker`（`packages/sandbox/sandbox/src/escalation.ts:108`）是统一的拒绝标记，`escalationHintMarker`（`packages/sandbox/sandbox/src/escalation.ts:121`）是同回合的提权提示。提示挂在决定点上，模型不必回头去翻工具描述。参数上 `sandbox_permissions` 与 `justification` 必须成对出现，理由不能是空串（`packages/sandbox/sandbox/src/escalation.ts:88`）。

授权给一个目录，用 `registerWritableRoot`（`packages/sandbox/sandbox-policy/src/index.ts:252`）。它给某个会话的后续 workspace-write 操作多开一个目录。它是运行期状态，不进日志；dispose 只撤自己那一条；已经在跑的操作保留已解析的权限。

换模式用 `setSandboxMode`（`packages/sandbox/sandbox-policy/src/session-mode.ts:53`），追加一条 `sandbox/mode` 事件，影响该会话之后的所有受限调用，写进日志所以能重放。

混用三条路，会出「这次写到底谁批准的」说不清的情况。提权每次都要走审批，模型在反复被拒的任务上会消耗很多轮次。

## 三、装不上沙箱就不跑

### 3.1 候选链只有一个时直接选，有多个才探测

`PLATFORM_CHAINS`（`packages/sandbox/sandbox-local/src/index.ts:179`）给出每个平台的 runner 链：Linux 是 `bwrap` 然后 `landlock`，macOS 只有 `seatbelt`，Windows 只有 `windows-acl`。仲裁规则在 `chainVerdict`（`packages/sandbox/sandbox-local/src/index.ts:554`）：只有一个候选就直接选，不探测；有多个候选才按顺序做功能探测；全都不通就是 `unavailable`。

探测是真跑一遍。bwrap 用只读的 profile 包一次 `true`（`packages/sandbox/sandbox-local/src/index.ts:89`），Seatbelt 同理（`packages/sandbox/sandbox-local/src/index.ts:106`），Windows 的 ACL runner 用 `cmd /c exit 0`（`packages/sandbox/sandbox-local/src/index.ts:126`）。有超时保护，默认 5000 毫秒（`packages/sandbox/sandbox-local/src/index.ts:276`）。

`selectRunner`（`packages/sandbox/sandbox-local/src/index.ts:547`）见到 `unavailable` 就抛 `SandboxUnavailableError`，错误码 `SANDBOX_UNAVAILABLE`（`packages/sandbox/sandbox/src/index.ts:143`）。它不返回原始 argv。抽象基类的契约写得很直接：`confine` 要么返回受约束的 argv，要么在包装阶段或 runner 执行阶段失败，静默的无约束透传永远不合法（`packages/sandbox/sandbox/src/index.ts:205`）。

如果装不上也能照常执行，沙箱就退化成一个建议；用户不会知道自己有没有边界，直到出事那天。`SandboxUnavailableError` 的错误消息直接给出补救清单：装 bubblewrap、换 Landlock 内核、确认 `sandbox-exec` 可用，或者把消费者切到 `danger-full-access`（`packages/sandbox/sandbox/src/index.ts:153`）。降级是一个显式的决定，不是默认行为。

![fail-closed：装不上就不跑](figs/dsh-sandbox-failclosed.svg)

### 3.2 有 runner 但宿主状态准备不出来，同样不跑

另一类失败不是「没有 runner」，而是「有 runner，但准备不出宿主状态」。`SandboxPreparationError`（`packages/sandbox/sandbox/src/index.ts:182`）有两个码：`SANDBOX_PREPARATION_FAILED` 表示宿主状态准备不了，比如 Windows 的 ACL 授权或者专属临时目录建不出来；`SANDBOX_INVALID_TEMP_ROOT` 表示宿主临时根落在工作区里面。

Windows 侧每个会话要一个随机的私有临时目录，临时根若在工作区里面，这个目录就会继承工作区的写授权。所以这种情况直接拒绝（`packages/sandbox/sandbox-local/src/index.ts:434`），连一次 ACL 修改都不做。准备失败时提供方先回滚再抛错，命令不跑（`packages/sandbox/sandbox/src/index.ts:179`）。

代价是每个新后端都要维护一组方言签名和一套准备逻辑。收益是失败时能立刻分清是环境错还是命令错。

### 3.3 远端围栏用另一套路径判断

第三条路径在 `packages/experimental/exec-host/` 里。一次运行带着 `SandboxExecutionPolicy` 发到目标机，守护进程在自己那台机器上解析这份策略：`runSandbox`（`packages/experimental/exec-host/src/sandbox.ts:152`）算出这次运行的沙箱事实，`confinedExec`（`packages/experimental/exec-host/src/sandbox.ts:206`）逐个包装命令，`execFacts`（`packages/experimental/exec-host/src/sandbox.ts:228`）判定某次 exec 的失败是不是被拒的文件效果。

守护进程是一个单独的 JavaScript 文件，只能携带「一个程序加 argv」形态的 runner；Landlock 的 launcher、macOS 与 Windows 的 runner 都是原生可执行文件，随不了这个产物（`packages/experimental/exec-host/src/sandbox.ts:23`）。所以远端只带得了 `bwrap`。
发过去的策略会被改写。`remoteSandboxPolicy`（`packages/sandbox/sandbox/src/remote-policy.ts:31`）把 `workspaceRoot` 换成目标机上的目录；`additionalWritableRoots` 和 `sessionId` 根本不发——那些是本机的目录和本机的会话身份，发过去等于凭空授权。

远端的文件围栏走的是另一套包含判断（`packages/experimental/exec-host/src/worker-loop.ts:268`），用 `path.relative` 判前缀，而不是本地的 `isPathUnder`。这是有意的：守护进程跑在另一台机器上，比较的是那边的路径。

代价：三套实现，同一套「模式」语义要自己对齐。收益是换执行环境不用改工具代码。

### 3.4 Windows 上同一个模式只拦写，不拦读

同一个模式在两个平台上是两种实现。Unix 侧是挂载与系统调用过滤：bwrap 的 mount profile、Landlock 的系统调用、Seatbelt 的 SBPL profile。Windows 侧是访问检查：一个 `WRITE_RESTRICTED` 令牌，它的 restricting SID 列表里装着工作区写 SID 和临时目录写 SID，写访问检查取交集，只有带着这两个 SID 之一有写 ACE 的地方才通过（`packages/sandbox/sandbox-windows-acl/src/index.ts:1`）。令牌还被降到 Low integrity，每个被授予的目录带 Low no-write-up 标签（`packages/sandbox/sandbox-windows-acl/src/index.ts:290`）。

管的东西不同。Unix 侧读写都写进 profile，读也受约束；Windows 侧的交集检查只覆盖写访问，读完全不受限（`packages/sandbox/sandbox-windows-acl/src/index.ts:27`）。所以 `windows-acl` 的 `enforcement` 永远是 `partial`（`packages/sandbox/sandbox-local/src/index.ts:197`）。

授权模型也不同。Windows 侧的写 SID 是每个工作区一个，由规范工作区路径确定性导出（`packages/sandbox/sandbox-local/src/index.ts:9`）。工作区根的 ACE 每个工作区每台机器只落一次，之后每次 provision 命中「精确 ACE 跳过」。临时目录是每个会话一个随机私有目录加一个独立的 SID，所以共用同一个工作区的两个会话进不了对方的临时树（`packages/sandbox/sandbox-local/src/index.ts:427`）。

代价也不同。工作区的 ACE 永不撤销，它就是那个跨会话复用缓存（`packages/sandbox/sandbox-local/src/index.ts:509`）。临时 ACE 在提供方 dispose 时撤销，目录一并删掉。崩溃残留不会被回收，但新的提供方不会复用残留的路径或 SID，所以残留只是一份垃圾，不是一份授权。

还有两条 Unix 侧没有的边界：NTFS 硬链接把同一个文件对象别名到工作区外的路径；被别的 AppContainer 工具 ACL 过的目录树，Low integrity 子进程读不了。

![Windows ACL 与 Unix 沙箱：同一个模式，两种机制](figs/dsh-sandbox-windows.svg)

## 四、溢出、超时与重复调用三道守门

沙箱管权限，这三道管规模、时长和节奏。它们和沙箱是两套独立机制，而且都不是强制边界：spill 是尽力而为，timeout 依赖工具配合，repeat 只能提醒。失败形态相同：看起来还在跑，其实已经失控。

### 4.1 溢出：spill 把超长结果落到磁盘

工具结果可能大到一次就把整轮上下文撑爆。spill 存储把超长文本落到磁盘，模型拿到的只是一个定位符加一句检索指引。

`bound`（`packages/spill/spill-policy/src/index.ts:92`）先估 token，超过 `maxInlineTokens` 就存。存下来的是完整原文，模型看到的是保留下来的首尾加一段省略号：`retainContent`（`packages/spill/spill-policy/src/retention.ts:48`）把预算对半分给头尾，中间用 `[...]` 断开。图片不可分割，所以预算切在一张图上时，那部分预算就浪费了。

两个细节。通知本身也要算钱：预留的那份预算要够放下省略通知，放不下就直接抛错（`packages/spill/spill-policy/src/index.ts:114`）。存失败不是失败：保存出错时保留内联内容，只 warn 一句，不把一次成功的工具调用变成 `isError`（`packages/spill/spill-policy/src/index.ts:129`）。本地后端把文件写在私有根下的会话目录里，随机文件名，排他且仅所有者可写（`packages/spill/spill-local/src/store.ts:108`）。

它拦的是一个巨大的工具结果吃掉整轮上下文。拦不住模型主动把内容读回来，也拦不住许多个中等结果叠加——预算是按单个结果算的。

### 4.2 超时：截止时间只认自己的错误码

工具自己声明 `timeoutMs`，包装器给它装一个截止时间（`packages/guard/timeout-policy/src/index.ts:56`、`packages/guard/timeout-policy/src/index.ts:61`）。自己的定时器触发时，结果被换成一份结构化的 `TOOL_TIMEOUT`（`packages/guard/timeout-policy/src/index.ts:41`）。判定用的是错误码的作用域：只有码是本插件自己的那个 `TOOL_TIMEOUT` 才算它的定时器打响了，外层传下来的截止时间会被当成普通的取消（`packages/guard/timeout-policy/src/index.ts:73`）。工具没声明 `timeoutMs` 就直接放行，不装截止时间（`packages/guard/timeout-policy/src/index.ts:58`）。

它拦的是一个挂住的调用把整个回合吊死。拦不住不理会 `signal` 的工具——取消是协作式的，工具必须自己实现；也拦不住合法的长时间任务，那属于后台作业那条路。

### 4.3 重复：数的是同参调用链，只提醒不否决

这个守卫数的是「同一个 Agent 连续调同一个工具、参数完全相同」（`packages/guard/repeat-tool-reminder/src/index.ts:205`）。参数先做深键排序再序列化，所以只有属性顺序不同的两次调用算作同一次（`packages/guard/repeat-tool-reminder/src/index.ts:118`）。

默认阈值是 `[3, 5, 8]`（`packages/guard/repeat-tool-reminder/src/index.ts:60`）。第一个阈值给一句温和提醒，之后给一份详细的：工具名、连续次数、参数预览（`packages/guard/repeat-tool-reminder/src/index.ts:78`）。参数预览有长度上限，但链的键永远用完整的规范串，预览短了不影响判定精度。用户插话会清掉整条链（`packages/guard/repeat-tool-reminder/src/index.ts:241`），跨一条用户消息的重复不算循环。被拒绝的调用也计数（`packages/guard/repeat-tool-reminder/src/index.ts:200`），模型死磕一个被拒的调用，正是要打断的那种循环。

它拦的是原地打转。拦不住的是：它只能提醒，往上下文里塞一条消息，不否决任何调用（`packages/guard/repeat-tool-reminder/src/index.ts:231`）。真正正当的重复调用，比如轮询一个文件，会收到误报，除非把那个工具写进 `restartCountAfter`（`packages/guard/repeat-tool-reminder/src/index.ts:44`）。

![三道守门：各拦什么、各拦不住什么](figs/dsh-sandbox-guards.svg)

## 五、账单与落地：多一层解析，多一套方言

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

解析与强制分开，中间多一次调用、多一份结构。每个新后端都得先 `resolve()` 再执行，忘了会静默用上部署默认值，第一次不报错。

沙箱装不上，报出来的是 `SANDBOX_UNAVAILABLE`，看不出是哪个 runner 链没通、是没装 bubblewrap 还是内核太老。排查成本落在运维上，不在代码里。

文件工具走一遍围栏，shell 走一遍 runner，两次检查的语义必须同源；`writableRoots` 保证的是「用了这个函数」，不是「不会用错」。

哪些地方故意不降级：默认档是 `read-only`；沙箱不可用直接失败，不返回原始 argv；审批服务缺失时提权也失败；准备失败先回滚再抛错；临时根落在工作区里直接拒绝。这些选择都有具体故障要挡，缺保证就不执行。

### 5.1 换到自己的项目，抄三处

第一件，把策略解析收成一个入口，逐调用携带。不要让提供方缓存策略，也不要在调用点做模式分支；策略里把 `workspaceRoot` 一直带着，调用方只解析一次。抄的时候要改的入口是策略服务与工具执行器之间的那层适配。

第二件，把「装不上」写成硬错误，并且给出补救路径。`confine` 的契约里明确写死：要么返回受约束的 argv，要么失败，不许静默透传。错误消息要能指向缺的是哪个 runner、该装什么，或者让调用方显式选择 `danger-full-access`。

第三件，把拒绝和 runner 失败分开，顺序是先 runner 失败、后拒绝。每个后端登记自己的退出码门控与致命签名；退出码本身不算证据，必须和签名同时成立。抄的时候要改的是结果归因函数和消费方的判断顺序。

### 5.2 注入故障，验证边界

| 要验的不变量 | 注入什么 | 期望现象 |
| --- | --- | --- |
| 沙箱不可用即失败 | 把 `bwrap` 从 `PATH` 里移走，并让 Landlock launcher 也不可用 | 报 `SANDBOX_UNAVAILABLE`，命令不执行，绝不退回裸跑 |
| 装上但不准备失败 | 把宿主临时根指到工作区里面 | 报 `SANDBOX_INVALID_TEMP_ROOT`，一次 ACL 修改都没发生 |
| 默认档是只读 | 不配 `mode`，装 `fs-sandbox` 与 `bash-sandbox` | 写操作报 `FS_SANDBOX_DENIED`，读取正常 |
| 会话覆盖压过部署默认 | 给会话写一条 `sandbox/mode` 事件 | 之后的调用按新档执行，重放后档位不变 |
| 边界跟着会话走 | 把会话的工作目录改到别的目录 | `workspace-write` 随之改边界，旧目录写不了 |
| 额外根必须是真的目录 | 注册一个不存在的路径或一个符号链接 | 注册被拒，不是「先放着以后再说」 |
| 拒绝与 runner 失败要分开 | runner 打印致命签名后以门控退出码退出；另一个用例让普通命令打印同一段签名 | runner 真失败报 `SANDBOX_UNAVAILABLE`，普通命令报普通失败 |
| 路径别名绕不过围栏 | 用 `..` 或符号链接指向工作区外的文件 | 写被拒，报错里的路径是解析后的真实位置 |
| 逃逸要用新的一次调用 | 对被拒的调用加 `sandbox_permissions` 重试 | 走审批，批准后只这一次生效，下次回到原档 |
| 大结果会被落盘 | 把 `maxInlineTokens` 设小，让工具返回大结果 | 结果变成首尾加省略号加一个定位符，原始内容在磁盘上 |
| 挂住的调用会超时 | 让工具声明 `timeoutMs` 然后一直不返回 | 结果是 `TOOL_TIMEOUT`，回合继续往下走 |
| 重复调用会被点名 | 让模型连着三次调同一个工具、参数完全一样 | 第三次之后上下文里多一条重复提醒，调用本身没被否决 |
| 额外根在 Windows 上只管文件工具 | 在 Windows 上注册一个额外可写目录 | 文件工具能写，进程写不了 |

三处容易回归。「拒绝」与「runner 失败」的分界判据是「退出码门控 + 致命签名」两者同时成立，退出码本身不算数（`packages/sandbox/sandbox/src/index.ts:98`）：runner 真失败时报沙箱不可用，普通命令恰好打印同样签名时报普通失败。提权必须验证它只生效一次——批准后紧接着的下一调用要回到原档。三道守门要盯住「拦不住」的那一半：spill 看原始内容确实在磁盘上，timeout 看回合确实继续了，repeat 看调用确实没有被拦下来。

## 六、结语：可逆留给调用，默认值留给最严的一侧

这套执行边界把声明和强制执行拆开：配置决定装哪个提供方，`resolve()` 把这次调用的策略定下来，提供方在目标机上选 runner、包 argv、报告强制兑现的程度。声明可以写在配置里，强制必须落在目标机上。

设计哲学落在「拒绝猜测」上。默认档 `read-only`，装不上就失败，审批缺失就失败，准备失败就回滚，runner 失败和命令被拒必须分开。可逆的部分留给提权和额外目录——它们只作用于有限的后续调用，下一次解析又回到原档；可推导的部分留给会话模式——写进事件日志，重放能复现。不可逆的默认值和 runner 链，全部压到更严的一侧。

你的运行时如果也在做执行边界，有一个问题：沙箱装不上时，你是默认放行还是默认拒绝？如果默认拒绝，那个错误码能不能被上层路由成一次可执行的补救，而不是一句「任务失败」？

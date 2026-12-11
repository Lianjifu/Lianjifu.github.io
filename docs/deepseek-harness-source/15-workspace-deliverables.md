---
title: 工作区、变更与交付物
desc: DeepSeek Harness 源码手记第 15 篇：工作区为什么用规范路径上的稳定身份，会话账本由谁说了算，以及一轮跑完之后改了什么、交付了什么是怎么算出来的。
date: 2026-12-24
section: 源码手记
slug: workspace-deliverables
---

> **接哪条线**：第 14 篇讲上下文预算，算的是「带进请求的东西」有多重。这一篇接着算「落在磁盘上的东西」：一轮跑完之后，Agent 改了几个文件、产出了什么，这两件事必须能被机器算出来，而不是靠模型在最后一段话里自己说。这一层有两个独立的机制：**工作区**是「哪几个会话属于同一个目录」的持久记录，**产出物**是「这一轮到底动了什么」的实测。两者都不在 agent loop 主干里，都是宿主侧的可选能力，但它们是第 17 篇要讲的前端与第 18 篇要讲的会话检索能落地的前提——没有工作区就没有会话的分组，没有变更记录就没有「这一轮做了什么」的答案。
>
> **读完能回答**：工作区为什么比目录多一层身份，成员资格为什么不从会话的工作目录推导；目录被移走之后，已有的归属与新的准入分别怎么处理；模型声明的交付与系统实测的变更为什么分成两条路而不是合成一条；变更检测为什么要 git 快照与整文件捕获两套来源；diff 算不完时为什么给粗结果而不是半个结果。
>
> **下一篇**：第 16 篇讲存储与后端。产出物要落到介质上，落盘这件事本身也有讲究：名字、语义与介质分成三个角色各管一段，`append` 与 `flush` 的差别，以及句柄与写租约怎么保证一个会话只有一个写者。

## 一、这一层解决什么问题：归属、变更与交付三件事

先说清问题。一轮对话结束后，有三件事需要落地：

- **归属**：这次会话在哪个目录里工作？它和上一次在同一个目录里的会话是什么关系？
- **变更**：这一轮改了哪些文件？加了几行、删了几行？
- **交付**：模型说「我把报告写在 `report.md`」——它真的写了吗？写在哪？

三件事的共同难点是**不能相信模型的自我陈述**。模型说改了三个文件，这是模型的措辞；真相在文件系统里。

所以这一层的分工是：

| 机制 | 回答什么 | 真源 |
| --- | --- | --- |
| 工作区 | 会话与目录的归属关系 | 持久记录里的会话账本 |
| 变更记录 | 这一轮动了哪些文件 | git 树快照 + 文件工具前后的整文件捕获 |
| 交付声明 | 模型想交付什么 | 模型调用 `present` 工具的记录 |

第二条最有意思，因为它用**两套来源**把真相拼出来，一套管 git 管得到的路径，一套管 git 管不到的路径。

## 二、词汇：工作区这一层反复出现的四个词

工作区、账本、交付物、变更记录这四个词互相咬合，[术语表](/categories/deepseek-harness/glossary/)里给的是完整版本，这一篇只取它们跟工作区有关的那一面。

| 词 | 一句话 |
| --- | --- |
| 工作区 | 一个规范路径上的稳定身份；比目录多一层身份 |
| 账本 | 显式写下来的有序会话名单，成员资格以它为准 |
| 交付物 | 一轮工作产出的、可以被检视的东西；分声明与实测两条路 |
| 变更记录 | 这一轮动了哪些文件的实测结果，由两套来源合成 |


## 三、它怎么工作：从目录账本到轮次摘要

### 3.1 工作区：规范路径上的稳定身份

#### id 与路径分离

`Workspace` 接口在 `packages/workspace/workspace/src/types.ts:69`。它有六个字段：`id`、`path`、`title`、`createdAt`、`updatedAt`、`sessionIds`。

`id` 是**生成的 uuid，不是路径**。这一点是刻意的，注释写得很清楚：路径规范化会改写路径，而一个引用锚点必须保持稳定。

如果 id 就是路径，那么把工作目录从 `/tmp/proj` 移到 `/srv/proj`，或者把一个符号链接换成真实目录，所有引用都要跟着改。id 与路径分离之后，路径可以规范化、可以校验、可以随时变，而引用锚点不动。

![工作区：一个规范路径上的稳定身份](figs/dsh-workspace-identity.svg)

#### 规范路径是唯一性判据

路径字段存的是创建时 `fs.realpath` 的结果（`packages/workspace/workspace/src/paths.ts:16`）：尾部斜杠、`..` 与符号链接全部解析掉。

唯一性就等于**规范路径的字符串相等**。这带来一个反直觉的后果：**指向已被拥有目录的符号链接会与之冲突**。符号链接不是另一个工作区，它是同一个目录的另一个名字。

路径规范化之后**永不重写**，哪怕那个目录后来消失了。消失是一个状态（`status()` 返回 `'missing-dir'`），不是一个新的路径。

#### 成员资格：账本为准

最容易搞错的一条：**工作区的成员不是从会话的 cwd 推出来的**。

真源是记录里那条有序的 `sessionIds` 账本。cwd 只在**入会的时候**被校验一次——会话的 header 里那个 cwd 必须解析成一个现存目录，并且等于工作区路径。

这条设计的理由在第 03 篇讲会话日志时已经出现：cwd 是可以变的，而账本是显式写下来的。用 cwd 推导成员，等于让「这个会话属于哪个工作区」变成一个每次都要重算、结果还会变的推论。

### 3.2 账本的四条写操作

`WorkspaceEntity`（`packages/workspace/workspace/src/entity.ts:78`）实现了这个接口。四条写操作各有各的失败语义。

#### attach：新会话进账

`attachSession(sessionId)`（`packages/workspace/workspace/src/entity.ts:123`）把一个会话记到账本头部。

新会话的 header cwd 必须解析到一个现存目录，且等于工作区路径。未知 id、缺失或非法的 cwd 值、不匹配，全部**拒绝且不写入**。

已经记在账上的 id 再 attach 一次，**解析成功但不写入**——除了每次被接受的变更都要做的那一次「剪掉过滤掉的候选」。

这条「已记过就跳过校验」的规则有前提，代码注释写得很清楚：**cwd 事实是在它第一次 attach 时查过的，而两个输入（存下来的 header cwd 与工作区路径）都是不可变的**。所以第二次 attach 没有新事实可查，查了也是查同样的东西。

```ts
// packages/workspace/workspace/src/entity.ts:123
async attachSession(sessionId: SessionId): Promise<void> {
  if (!this.record.sessionIds.includes(sessionId)) {
    const header = await this.host.readSessionHeader(sessionId)
    if (header.cwd === undefined) {
      throw new Error(
        `cannot attach session '${sessionId}' to workspace '${this.record.path}': `
        + 'its stored header carries no cwd to validate against',
      )
    }
    ...
  }
  ...
}
```

注意错误消息里带了**工作区路径**而不只是 id。排查「为什么这个会话进不去」时，光看 id 不知道是哪个工作区在拒绝。

#### insertSessionBefore：显式排序

`insertSessionBefore(sessionId, beforeSessionId?)`（`packages/workspace/workspace/src/entity.ts:165`）是一个 DOM 风格的插入：给了锚点就插到锚点前面，不给就追加到末尾。

只有被移动的那一个 id 改变位置。会话或锚点不在账本上，**拒绝且不写入**，报 `WorkspaceMoveInvalidError`（`packages/workspace/workspace/src/entity.ts:19`）。

#### detach：移出账本

`detachSession(sessionId)`（`packages/workspace/workspace/src/entity.ts:188`）是**幂等**的：不在账上的 id 解析成功但不写入。

它**从不碰会话自己的日志**。把会话移出工作区，只是账本不再记它，日志还在那里，第 18 篇讲的检索照样能找回来。

:::key
「工作区」和「会话」是两回事。

工作区是**目录的账本**，会话是**对话的账本**。detach 只是把一条会话从目录账本上摘下来，对话本身一个字都没少。

这条区分让「换一个目录继续」和「这个会话不存在了」变成两件互不相关的事——前者是一次 detach，后者是一次日志删除。
:::

#### 顺序由谁决定

账本顺序是**手工维护**的：新建的会话插在前面，重排走 `insertSessionBefore`，而**活动不会重排**。

这一条容易被忽略。翻过几次会话之后，你希望它还是你排的那个顺序，而不是「最近用过的在最前」。后者会让工作区里的会话列表每次打开都不一样。

![账本的四条写操作与各自的失败语义](figs/dsh-workspace-ledger.svg)

#### 几条不写日志的门槛

`WorkspaceRegistry`（`packages/workspace/workspace/src/index.ts:254`）上挂着几个专门的错误类型：`WorkspaceUnknownSessionError`、`WorkspaceActiveSessionError`、`WorkspaceArchivedSessionPinError`、`WorkspaceActiveSessionsError`、`WorkspaceOrderInvalidError`（`packages/workspace/workspace/src/index.ts:50` 起）。

它们各有各的门槛：归档的会话能不能被置顶、活动中的会话能不能被移走、归档时能不能有活动会话。这类门槛是**产品规则**，不是实现细节，所以它们有专门的错误类型，而不是笼统的「操作失败」。

### 3.3 交付的两条路：声明与实测

#### PresentedFile：模型声明的交付

`PresentedFile`（`packages/deliverables/tool-present/src/types.ts:5`）只有两个字段：`path` 和可选的 `description`。

它是**模型通过 `present` 工具声明**的。`tool-present` 这个包注册一个工具（`packages/deliverables/tool-present/src/index.ts:33`），模型调用它就是「我要把这个文件交给你」。

注意它的注释措辞：**「当前内容仍然留在源路径上」**。`present` 不搬文件、不复制文件，它只是声明一个交付物，文件还在原地。

#### WorkspaceChangedFile：一个改动的文件

`WorkspaceChangedFile`（`packages/deliverables/workspace-changes/src/types.ts:5`）是实测的结果：路径、显示名、增删行数，可能带 `binary` 或 `oversized` 标记。

`display` 这个字段值得单说。它是一个**排序键兼标签**，按位置分四种写法：

| 情况 | display 写法 |
| --- | --- |
| 工作目录里的相对路径 | 相对路径本身 |
| 工作目录之上的仓库文件 | `../` 开头的路径 |
| 家目录之下 | `~` 开头的路径 |
| 其余情况 | 绝对路径 |

无论哪种，都用斜杠分隔。为什么要这么麻烦？因为**同一个文件在不同会话里应该长得一样**。如果只给绝对路径，用户在两台机器上看同一个工作区，显示就不一致。

增删行数对二进制文件和超限文件是 0——不是「没改」，是**数不出来**。这两种文件会带上 `binary` 或 `oversized` 标记，标记存在时行数没有意义。

#### 一轮结束时的摘要

`WorkspaceChangesSummary`（`packages/deliverables/workspace-changes/src/types.ts:25`）是「一轮的改动摘要」：轮号、这一轮开始时的工作目录、文件列表（按 `display` 排序，有上限）、**完整**的文件总数、以及全量的增删行数。

注意这几个数字的关系：列表有上限（`maxFiles`，`packages/deliverables/workspace-changes/src/index.ts:41`），但 `total`、`added`、`deleted` 是**全量的**，包含被上限砍掉的文件。

这个设计解决了一个很实际的问题：显示可以截断，账不能截断。用户看到的列表可能只有 20 个文件，但摘要说的是「这一轮一共动了 340 个文件，加了 1.2 万行」。

#### 声明与实测怎么对

两条路互相独立：`present` 是模型说的，变更记录是系统测的。两者都会进日志，也都由客户端读取——Web 端的产出物插件在轮末渲染它们。

这个「两个来源都留着」的选择很关键。如果只留实测，那么模型声明「我改好了」但实际没写文件这件事就消失了，用户看到的是一个「没改过」的列表，没有任何线索。如果只留声明，那么模型说改了十个文件用户就得信。

:::key
**声明是模型的意图，实测是系统的事实。**

两条记录不合并、不互相覆盖，因为它们回答的是两个不同的问题。「模型想交付什么」和「实际动了什么」可以不一致——而**不一致本身就是最有用的信息**：模型说要交付 A 却没写 A，说明它以为自己做过了；模型说交付 A 而实测显示改的是 B，说明它搞错了目标。

把这两条合成一条，就丢掉了这个信号。
:::

![交付的两条路：声明与实测](figs/dsh-workspace-deliver.svg)

### 3.4 快照与对比：git 覆盖不到的路

#### 两套来源

`TurnRecorder`（`packages/deliverables/workspace-changes/src/recorder.ts:116`）是每会话的轮次记录器，它同时做两件事：

- 在轮开始和轮结束时各取一次 **git 工作树快照**（`packages/deliverables/workspace-changes/src/git.ts:127` 的 `locateGitWorkspace`）；
- 在**每次文件工具编辑前后**各取一次**整文件捕获**。

git 快照管的是 git 覆盖得到的路径；整文件捕获管的是 git 覆盖不到的路径。

#### 为什么需要整文件捕获

不是所有工作目录都是 git 仓库。而且即使在 git 仓库里，`.gitignore` 里的文件、构建产物、临时文件都不在 git 的视野里。

这些路径上的编辑，git 快照一个都看不见。整文件捕获是兜底：文件工具改之前把这个文件的内容读下来，改之后再读一次，两份一比就知道变了没有。

捕获本身有代价——一次读整个文件。所以它只在**文件工具编辑**这条路径上触发，不是每轮都全量扫描。

#### 两套来源怎么合

合并规则写在包的采集规则里，大致是：

- **git 覆盖到的路径**：用 git 的树差异与 numstat 给行数。
- **git 覆盖不到的路径**：用整文件捕获前后对比得出变化，必要时按「源删除 + 目标新增」处理移动。
- **停止的提交**：只贡献实际的文件净变化。

移动形成源删除与目标新增——这两条都记，模型或用户能看出这是一个移动而不是一次删除加一次创建。

合并的顺序也有讲究：**git 覆盖到的路径以 git 为准**，整文件捕获只补 git 覆盖不到的那些。反过来的话，在 git 仓库里一次 `git checkout` 造成的批量回滚会被整文件捕获误判成「模型改了一百个文件」——因为捕获看到的确实是改前改后内容不同，但它不知道那是 git 干的。

**两套来源的分工就是按「谁更权威」划的**，不是按「谁先看到」划的。

![变更的两套来源：git 快照与整文件捕获](figs/dsh-workspace-changes.svg)


## 四、哪些地方故意不降级：目录没了与算不完时的退让

### 4.1 目录没了：候选保留，准入收紧

这是这一层最讲究的一条。

一个候选会话的 cwd 在解析路径或 `stat` 时返回 `ENOENT`，**这个候选仍然保留**——哪怕它是一个断了的符号链接。目录可能只是被临时移走了，不是被删了。

但**新的会话进不来**：目录不在了，新会话的 cwd 校验必然失败。

两条规则合起来是一个明确的区分：

- **已有的归属关系不因为外部世界的变动而丢失**（目录被移走、会话还在）。
- **新的归属关系不能凭空建立**（目录不在，谁也进不来）。

「后续的一次变更会剪掉过滤掉的候选，但不会剪掉目录缺失的候选」——这一句在类型注释里写得很长，但意思是：**剪枝只剪那些本来就无效的候选，不剪那些暂时找不到目录的候选**。

`status()`（`packages/workspace/workspace/src/entity.ts:194`）做的是**不缓存的**实时检查：目录现在还在不在。这是一个「目录可能只是被临时移走了」这个假设的配套——记录不改，状态现查。

![目录没了：候选保留，准入收紧](figs/dsh-workspace-missing.svg)

### 4.2 对比的三个形态与两个降级

`WorkspaceFileDiff`（`packages/deliverables/workspace-changes/src/types.ts:57`）是一个判别联合，三种形态：

- `text`：正常文本对比，带 hunks。
- `binary`：有一侧是 git 报告的二进制文件，或含 NUL 字节。**不提供任何行**。
- `oversized`：有一侧超过 `maxFileBytes`（`packages/deliverables/workspace-changes/src/index.ts:46`）。**不提供任何行**。

对比是**按需算的**——`WorkspaceChanges` 这个 Host 服务在有人问的时候才计算 diff，不预先把所有文件的对比都算好存着。

hunk 是标准 unified diff 的形状：三个上下文行，每行保留 `+`、`-` 或空格前缀（`WorkspaceDiffHunk`，`packages/deliverables/workspace-changes/src/types.ts:43`）。

#### 超时降级：粗对比

`compareText(before, after, timeoutMs)`（`packages/deliverables/workspace-changes/src/compare.ts:38`）有一个超时参数 `diffTimeoutMs`（`packages/deliverables/workspace-changes/src/index.ts:48`）。

超时了怎么办？**每一行都当成被替换**，同时把结果标成 `coarse`。

这是一种诚实的降级：不给一个可能算了一半的正确结果，而是给一个明确标注为粗糙的结果。「我算不完，但整个文件都变了」这个结论，比一个算到一半的行级对比有用得多，也不容易误导。

实现是借标准 diff 的能力，但把超时当成了一个正常分支：

```ts
// packages/deliverables/workspace-changes/src/compare.ts:38
export function compareText(before: string | null, after: string | null, timeoutMs: number): Comparison {
  const oldText = terminated(before ?? '')
  const newText = terminated(after ?? '')
  const patch = structuredPatch('', '', oldText, newText, undefined, undefined,
    { context: CONTEXT_LINES, timeout: timeoutMs })
  let hunks: WorkspaceDiffHunk[]
  let coarse = false
  if (patch === undefined) {
    coarse = true
    const oldLines = lines(oldText)
    const newLines = lines(newText)
    hunks = [{
      oldStart: 1, oldLines: oldLines.length,
      newStart: 1, newLines: newLines.length,
      lines: [...oldLines.map(line => `-${line}`), ...newLines.map(line => `+${line}`)],
    }]
  } else {
    hunks = patch.hunks.map(({ oldStart, oldLines, newStart, newLines, lines: body }) =>
      ({ oldStart, oldLines, newStart, newLines, lines: body }))
  }
  ...
}
```

`structuredPatch` 返回 `undefined` 就是超时了（它不是抛错，是「没算出来」）。于是降级路径只有一条：**整个文件算成一个 hunk**。

#### 捕获的等价判断

`sameCapture(a, b)`（`packages/deliverables/workspace-changes/src/capture.ts:81`）判断两份捕获是否相同，用来避免「编辑前后内容其实一样」时产生一条假的变更记录。

这一步不是可有可无的。文件工具的一次「编辑」如果目标内容本来就等于要写的内容，文件系统上**什么都没变**；如果不做等价判断，这次编辑会留下一条「改了一个文件，加了 0 行删了 0 行」的记录。

这类假记录的危害是**稀释**。一次会话改了三个文件，其中一个是空操作，摘要就会显示四个。行数加起来可能对，但文件数不对——而文件数恰恰是用户最先看的那一个数字。

`sameCapture(a, b)`（`packages/deliverables/workspace-changes/src/capture.ts:81`）判断两份捕获是否相同，用来避免「编辑前后内容其实一样」时产生一条假的变更记录。


## 五、代价：产出物这一层的表面症状

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 整文件捕获有代价 | 编辑大文件时明显变慢 | 文件工具改一个几 MB 的文件 |
| 三层存储 | 工作区、变更、交付各存一份 | 想统一查「这个会话干了什么」 |
| 快照只在轮边界 | 轮中间的状态看不到 | 想要轮内的中间态 |
| git 覆盖不到就要另算一套 | 两套来源的合并规则不好懂 | 在非 git 目录里工作 |
| 粗对比会骗人 | 一整个文件显示成全替换 | 大文件 diff 超时 |
| 账本与现实可能脱节 | 目录没了，账还留着 | 工作目录被移走或删除 |

其中「账本与现实可能脱节」是刻意保留的：目录消失时保留候选，是为了不因为外部世界的临时变动而丢掉归属关系。代价是账本会记住一些已经不存在的东西。

:::warn
三处「刻意不一致」要记下来，它们不是 bug：

- **账本记得，目录没了**：候选保留，新的进不来。
- **列表截断，数字全量**：`files` 有上限，`total` / `added` / `deleted` 不截。
- **算不完就不给**：diff 超时给粗粒度，不给半个结果。

每一处都是「宁可少给信息，不给可能错的信息」。写自己的实现时，如果这三处选了另一边，就要在别处补上代价。
:::

## 六、怎么验证：归属、变更与交付各验一遍

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 成员不由 cwd 推导 | 把会话的 cwd 改掉 | 账本不变；改 cwd 只是下一次校验会失败 |
| id 与路径分离 | 把工作目录改名 | id 不变，引用锚点继续有效 |
| 规范路径是唯一判据 | 用符号链接指向已拥有的目录 | attach 被拒：冲突 |
| attach 拒绝非法 cwd | 给一个不存在的目录 | 拒绝且不写入 |
| detach 幂等 | detach 一个不存在的 id | 解析成功，不写日志 |
| detach 不动日志 | detach 之后去查会话日志 | 日志原样还在 |
| 顺序不由活动决定 | 连开几个会话 | 账本顺序不变 |
| 目录消失保留候选 | 把工作目录移走 | 候选还在，`status()` 报 `missing-dir`，新会话进不来 |
| 摘要全量 | 改超过 `maxFiles` 个文件 | 列表被截断，`total` 与行数是全量的 |
| 二进制不给行 | 改一个二进制文件 | 出现在列表里，`binary` 标记，行数为 0 |
| 超时不伪装精确 | 改一个巨大的文件 | `coarse` 为真，整文件显示成替换 |
| 声明与实测分开 | 模型 `present` 一个没写的文件 | 声明有，实测没有，两条记录都在 |
| 移动算两次 | 移动一个文件 | 源删除 + 目标新增各一条 |

验证顺序：先验**归属**（账本与规范的边界），再验**变更**（两套来源与降级），最后验**交付**（声明与实测的一致性）。归属错了后面全错，变更错了数字不对，交付错了是呈现问题。

其中两条最好做成自动化回归，因为它们是**静默失败**：

- **空操作不产生记录**：文件工具写一遍相同内容，摘要里的文件数必须不变。
- **声明与实测可以不一致**：模型 `present` 一个不存在的文件，两条记录都必须还在。

这两条坏了不会报错，只会**给你一个看起来正常的数字**。别的性质坏了会抛异常，这两条坏了只会让人相信一个假账。

## 七、还能接什么：产出物可以挂在哪儿

### 7.1 包、入口与三个上限

产出物这一层由 `packages/deliverables` 下的四个包组成：

| 包 | 装什么 |
| --- | --- |
| `tool-present` | 模型声明交付的工具与事件 |
| `workspace-changes` | 快照、捕获、对比与摘要 |
| `deliverable-file-references` | 把产出物变成文件引用（`packages/deliverables/deliverable-file-references/src/index.ts:24`） |
| 客户端 `ui-deliverables` | 轮末渲染 |

`workspace-changes` 的入口是 `apply(ctx, config)`（`packages/deliverables/workspace-changes/src/index.ts:97`），配置项就是前面提到的三个上限：`maxFiles`、`maxFileBytes`、`diffTimeoutMs`。

#### 交付物怎么变成文件引用

`deliverable-file-references`（`packages/deliverables/deliverable-file-references/src/index.ts:24`）不产出任何数据，它只是**往系统提示词里注册一段指引**。

这段指引有意思的地方在于它同时规定了**该做什么和不该做什么**：

- 图片用 `![说明](</绝对路径>)`，普通文件用 `[说明](</绝对路径>)`，路径含空格时用尖括号包起来。
- **不要为了列出改过的源文件而调用 `present`**——那是变更摘要的活。
- `present` 留给**完整的交付物**：图片、Office 文档、表格、幻灯片。
- 提到一个已存在的文件时都要链到绝对路径，已知行号可以加 `#L24` 或 `#L24-L30`。

它还规定**标签的写法**：用文件名或清楚的别名，只在需要区分时补几个父目录，完整路径不进标签；默认只给名字，需要精确位置时在后面加 `:24` 或 `:24–30`，**不加 `#` 或 `L`**。

这一段的价值在于它把「交付物」这件事**前移到了模型的行为规范里**。系统提示词是模型唯一能看到的规则来源，与其事后从它的输出里猜哪些是交付物，不如一开始就说清楚哪些是。

`retirement` 字段（`packages/deliverables/deliverable-file-references/src/index.ts:29`）是这一套提示词注册机制的一个好细节：这段指引有名字、有顺序、也有**退役文案**。宿主换掉了呈现方式，这段指引就该被明确地撤掉，而不是留着一份已经不适用的规则让模型继续照做。

三个上限的共同点是**它们划的是「算」的边界，不是「记」的边界**。文件列表可以截断，摘要的总数永远是全量的；二进制文件不给行，但一定出现在列表里；diff 算不完就给粗粒度，但文件一定在。

第 03 篇那条不变式在这里换了个说法：写下的是全部事实，露出去的是其中一层。三个上限裁的是露出去的那层，写下去的那层一件没少——想看全部，重算一次即可。

代价是**算力**：`maxFiles` 决定要算多少个文件的 diff，`maxFileBytes` 决定多大的文件要放弃行级对比，`diffTimeoutMs` 决定单次 diff 能算多久。三个数一起构成这一层的算力预算。


## 自检清单

- [ ] 你的会话归属是显式记账的，还是从工作目录推出来的？
- [ ] 用户改了工作目录的名字，你的历史引用还指得对吗？
- [ ] 一个指向已拥有目录的符号链接，你会不会当成另一个工作区？
- [ ] 工作目录被移走之后，历史会话还在账上吗？新的会话进得来吗？
- [ ] 你的会话列表顺序是手工排的，还是「最近用的在前」这种会变的？
- [ ] 一轮改了几十个文件，你的摘要给的是全量还是显示上限？
- [ ] 你的变更检测覆盖非 git 的路径吗？那条路靠什么？
- [ ] 一个二进制文件改了，你的统计是「没改」还是「数不出来」？
- [ ] 你的 diff 算超时了，输出是半个结果还是一个明确标注的粗结果？
- [ ] 模型说「我改好了」而实际没改，你的系统能看出来吗？

## 小结

这一层做的就两件事：把「哪几个会话属于同一个目录」写成一条显式的账本，把「这一轮到底动了什么」写成机器算出来的数字。

最值得学的地方是**归属与实测分离**。归属是显式记账的，成员资格只在写入时校验一次；变更是实测的，两套来源各管一段；交付声明则独立留着，不与实测混为一谈。三者互不覆盖，所以任何一处出问题都看得见。

最贵的地方是**代价落在看不见的地方**：整文件捕获、轮边界快照、粗对比降级，每一个都是为了「数字可信」付的钱。生产环境里最常见的抱怨——「为什么改个大文件这么慢」「为什么整个文件都显示成改了」——答案都在这一层。

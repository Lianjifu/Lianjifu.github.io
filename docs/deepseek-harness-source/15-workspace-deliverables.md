---
title: 工作区、变更与交付物
desc: DeepSeek Harness 源码手记第 15 篇：工作区为什么用规范路径上的稳定身份，会话账本由谁说了算，以及一轮跑完之后改了什么、交付了什么是怎么算出来的。
date: 2026-12-24
section: 源码手记
slug: workspace-deliverables
---

一轮对话结束，磁盘上留下两件事要回答：这一轮改过哪些文件，模型最后说交付的那个东西在不在。两件事都不能拿模型的收尾话当答案。工作区这一层把归属写进一份显式账本，把变更交给机器实测，把模型想交付什么单独记成一条声明。三条记录各回答一个问题，互不覆盖。

目录只是路径。路径会被移动、改名，会被符号链接指向另一个位置。工作区在规范路径上多留了一层身份：路径可以变，指向它的引用不动。成员资格也不从会话的当前工作目录推导。cwd 会随会话变化，账本是写下来的事实。这两条合起来，才让「这个会话属于哪个目录」有一个不随外部变动漂移的答案。

这层能力是宿主侧的可选装配，不参与 agent loop 的主干。`packages/workspace/workspace` 管归属，`packages/deliverables/tool-present` 管声明，`packages/deliverables/workspace-changes` 管实测，都是宿主侧可选装配。不装它们，模型照样跑，只是没人能回答一个会话归谁、一轮动了什么。装了之后，它们又是第 17 篇前端分组的输入、第 18 篇会话检索的前提。没有工作区，会话列表就没有稳定的分组键。这些记录是持久事实，不随一次进程结束而消失，这也是它们能当分组键而不是临时缓存的原因。

这篇追一次轮次的执行流。会话从 `attachSession` 进账本，`TurnRecorder` 在轮开始和轮结束各取一次 git 快照，文件工具每次编辑前后各取一次整文件捕获，轮末把这些来源合成一份摘要；另一条独立的 `present` 工具调用只写声明，不搬文件。走完这条流会停在三处最容易混的地方：账本记得住什么，实测算得出什么，声明承诺了什么。

三件事一旦合成一条记录，最有用的一类信息就消失了：模型说交付了 A，磁盘上却没有 A；或者模型说改了 A，实测显示动的是 B。这类不一致正好暴露模型对自己动作的误判。保留两条路，差距本身就是诊断信号。下一篇转到存储：这些记录要落盘，落盘本身还有句柄与租约的讲究。

## 一、工作区是身份，不是路径

`Workspace` 接口在 `packages/workspace/workspace/src/types.ts:69`，六个字段：`id`、`path`、`title`、`createdAt`、`updatedAt`、`sessionIds`。第一眼看上去 `id` 和 `path` 重复，两个都能标识一个工作区。源码注释解释了为什么留两个：路径规范化会改写路径，引用锚点必须稳定。

### 1.1 id 是 uuid，路径才是路径

`id` 是生成的 uuid，不是路径。把工作目录从 `/tmp/proj` 移到 `/srv/proj`，或者把一个符号链接换成真实目录，路径都变了，id 不动。所有引用——会话归属、前端分组、检索记录——锚在 id 上，不必跟着路径迁移改一遍。

如果 id 就是路径，一次改名要把所有引用放进同一个事务里改完。改到一半崩掉，账本上会同时存在旧路径与新路径两种归属，而这两种归属指向同一个目录。uuid 把这次迁移变成一次路径字段更新，引用一侧不需要参与。

路径字段存的是创建时 `fs.realpath` 的结果，入口在 `packages/workspace/workspace/src/paths.ts:16`。尾部斜杠、`..`、符号链接全部解析掉。规范化之后路径永不重写，哪怕那个目录后来消失。消失是 `status()` 返回的 `'missing-dir'`，不是一条新路径。

![工作区：一个规范路径上的稳定身份](figs/dsh-workspace-identity.svg)

### 1.2 唯一性等于规范路径字符串相等

两个工作区是否同一个，判据不是 id，而是规范路径的字符串相等。这带来一个反直觉的后果：指向已被拥有目录的符号链接会冲突。符号链接不是另一个工作区，它是同一个目录的另一个名字。

如果拿路径当 id，这个冲突就会变成两个 id 指向同一份目录，或者一次移动把所有引用撕成两半。id 与路径分离，唯一性判据才能只发生在创建与校验那两个点上。

拒绝符号链接冲突，也不是为了严格而严格。两个名字如果都能建账，账本就要回答「哪一本才是这个目录的成员名单」，而路径相等这个判据已经失效。冲突在这里是唯一能把歧义挡在写入之前的机会。

### 1.3 成员资格只认账本

最容易搞错的一条：工作区的成员不从会话的 cwd 推出来。真源是记录里那条有序的 `sessionIds` 账本，成员资格以它为准。

cwd 只在入会时校验一次。会话 header 里的 cwd 必须解析成一个现存目录，并且等于工作区路径。之后 cwd 怎么变，都不影响账本。第 03 篇已经铺垫过这个选择：cwd 是可变的，账本是显式写下来的。用 cwd 推导成员，等于让归属变成一个每次打开都要重算、结果还可能变的推论。

会话可能换一个目录继续。如果成员资格靠 cwd 推导，一次目录切换就会让会话从一个工作区漂到另一个，历史归属跟着重写。账本不参与这场漂移，它只在 attach 那一刻记下结论。

### 1.4 四条写操作，各有各的失败语义

`WorkspaceEntity`（`packages/workspace/workspace/src/entity.ts:78`）实现接口，四条写操作处理四种边界。

`attachSession(sessionId)` 在 `packages/workspace/workspace/src/entity.ts:123`，把新会话记到账本头部。header cwd 缺失、解析不到现存目录、或与工作区路径不匹配，全部拒绝且不写入。错误消息里带的是工作区路径，不只是 id。排查「为什么这个会话进不去」时，光看 id 不知道是哪个工作区在拒绝。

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

已经记在账上的 id 再 attach，解析成功但不写入，除了每次被接受的变更都要做的一次剪枝。这条跳过校验的规则有个前提：cwd 事实在第一次 attach 时查过，存下来的 header cwd 与工作区路径都不可变，第二次没有新事实可查。

拒绝路径也有讲究。attach 失败时账本一个字节都不写，下一次目录恢复后可以原样重试。不会出现「会话记了一半、header 没校验完」的中间态。

`insertSessionBefore(sessionId, beforeSessionId?)` 在 `packages/workspace/workspace/src/entity.ts:165`，是 DOM 风格的插入。给锚点就插到锚点前，不给就追加到末尾。只有被移动的那个 id 换位置。会话或锚点不在账本上，拒绝且不写入，报 `WorkspaceMoveInvalidError`（`packages/workspace/workspace/src/entity.ts:19`）。

插入失败同样不写。账本顺序没变，调用方拿到 `WorkspaceMoveInvalidError` 后可以重新读一遍账本再决定插到哪里。失败不会把顺序改成一半。

`detachSession(sessionId)` 在 `packages/workspace/workspace/src/entity.ts:188`，是幂等的。不在账上的 id 解析成功但不写入。它从不碰会话自己的日志。把会话移出工作区，只是账本不再记它；日志还在，第 18 篇的检索照样能把它找回来。

日志不动这一条，决定了 detach 可以当撤销操作使用。用户把会话从工作区里拿掉，过几天又想放回来，attach 回去即可，对话历史没有缺口。

:::key
「工作区」和「会话」是两本账。

工作区记的是目录的成员名单，会话记的是对话本身。`detach` 只把一条会话从目录账本上摘下来，对话一个字都没少。

这条区分让「换一个目录继续」和「这个会话不存在了」变成两件事：前者是一次 detach，后者是一次日志删除。
:::

顺序是手工维护的。新会话插在前面，重排走 `insertSessionBefore`，活动不会重排。翻过几次会话之后，列表还是你排的那个顺序，而不是「最近用过的在最前」。后者会让同一个工作区每次打开都不一样。

![账本的四条写操作与各自的失败语义](figs/dsh-workspace-ledger.svg)

`WorkspaceRegistry`（`packages/workspace/workspace/src/index.ts:254`）上挂着一组专门的错误类型：`WorkspaceUnknownSessionError`、`WorkspaceActiveSessionError`、`WorkspaceArchivedSessionPinError`、`WorkspaceActiveSessionsError`、`WorkspaceOrderInvalidError`，从 `packages/workspace/workspace/src/index.ts:50` 起。它们对应的是产品规则：归档的会话能不能置顶、活动中的会话能不能移走、归档时能不能有活动会话。规则是产品语义，不是实现细节，所以给专门的错误类型，而不是笼统的「操作失败」。

专门的错误类型还让前端能给出不同的修复动作。未知会话要重新选，活动会话要先停，归档会话要先取消置顶；都报「操作失败」的话，用户只能猜。

## 二、一轮改了哪些文件，由两套来源算出来

`TurnRecorder`（`packages/deliverables/workspace-changes/src/recorder.ts:116`）挂在会话上，轮开始和轮结束各做一次快照。它要回答的是「这一轮到底动了什么」，答案不能只来自一个来源。

记录器不是全局扫描器，它只知道自己看得见的两个窗口：轮边界与文件工具。理解这两个窗口，才能理解后面的缺口。

把这一轮拆成时间线：轮开始取一次快照；模型调用文件工具改 `src/a.ts`，工具在写入前后各捕获一次；随后跑了一次构建，产物写进 `dist/`；轮结束再取一次快照。合并时，`src/a.ts` 有 git 差异也有捕获，以 git 为准；`dist/` 只有在 git 覆盖得到时才会出现，构建过程本身不触发捕获。

### 2.1 git 快照管得到的那一半

轮开始与轮结束各取一次 git 工作树快照，入口是 `packages/deliverables/workspace-changes/src/git.ts:127` 的 `locateGitWorkspace`。两次快照之间的树差异，加上 numstat 给的增删行数，就是 git 覆盖得到的路径上发生了什么。

快照取在轮边界，而不是拿工作树直接和 HEAD 比。后者会把轮开始之前就存在的未提交改动一起算进这一轮，用户看到的数字会比模型实际做的多。两次快照的差把这段历史挡在外面。

这一半的前提是工作目录在 git 仓库里。不是所有目录都是。即使在仓库里，`.gitignore` 里的文件、构建产物、临时文件也不在 git 的视野里。这些路径上的编辑，快照一个都看不见。

### 2.2 整文件捕获补上另一半

另一半来自文件工具：每次编辑前后各取一次整文件捕获。改之前把这个文件的内容读下来，改之后再读一次，两份一比就知道变了没有。git 覆盖不到的路径，靠这条兜底。

捕获有代价，一次要读整个文件。所以它只在文件工具编辑这条路径上触发，不是每轮全量扫描整个目录。

这条兜底也有看不见的地方。不是经过文件工具的改动，捕获不会触发。脚本重定向、构建过程、外部编辑器写的文件，只有在 git 覆盖得到的时候才会进快照。一个非 git 目录里的 shell 写入，两套来源都看不到。这不是实现疏忽，是捕获成本决定的取舍：要覆盖所有写入，就得在轮末全量扫描目录。

`sameCapture(a, b)`（`packages/deliverables/workspace-changes/src/capture.ts:81`）判断两份捕获是否相同。这一步不是可有可无。一次「编辑」如果目标内容本来就等于要写的内容，文件系统上什么都没变。不做等价判断，这次编辑会留下一条「改了一个文件，加了 0 行删了 0 行」的假记录。假记录的危害是稀释：本来改了三个文件，摘要显示四个。行数加起来可能还对，文件数已经错了，而文件数恰恰是用户最先看的那个数字。

### 2.3 合并规则按「谁更权威」划

两套来源合成一份变更记录，规则大致是：git 覆盖到的路径用 git 的树差异与 numstat 给行数；git 覆盖不到的路径用整文件捕获前后对比，移动按「源删除 + 目标新增」处理；中途停下的提交只贡献实际留下的净变化。

移动记两条：源路径一条删除、目标路径一条新增，而不是压成一条含糊的「重命名」。两条都留着，读记录的人能看出这是一次移动，而不是一次删除加一次创建。

同一个路径如果两套来源都记了，以 git 为准，捕获那条不重复计数。合并结果里一个路径只出现一次，来源标注说明它是怎么被算出来的。

合并顺序有讲究。git 覆盖到的路径以 git 为准，整文件捕获只补 git 覆盖不到的那些。反过来的话，在 git 仓库里一次 `git checkout` 造成的批量回滚，会被捕获误判成「模型改了一百个文件」。捕获看到的确实是改前改后内容不同，但它不知道那是 git 干的。

两套来源的分工按「谁更权威」划，不是按「谁先看到」划。

![变更的两套来源：git 快照与整文件捕获](figs/dsh-workspace-changes.svg)

### 2.4 摘要：列表可以截断，账不能截断

`WorkspaceChangesSummary`（`packages/deliverables/workspace-changes/src/types.ts:25`）是一轮的改动摘要：轮号、这一轮开始时的工作目录、文件列表、完整文件总数、全量的增删行数。列表按 `display` 排序，有上限，`maxFiles` 在 `packages/deliverables/workspace-changes/src/index.ts:41`。

关键在几个数字的关系：`files` 列表有上限，`total`、`added`、`deleted` 是全量的，包含被上限砍掉的文件。用户看到的列表可能只有 20 个文件，摘要说的是这一轮一共动了 340 个文件、加了 1.2 万行。显示可以截断，账不能截断。

`WorkspaceChangedFile`（`packages/deliverables/workspace-changes/src/types.ts:5`）的 `display` 字段是排序键兼标签，按位置分四种写法：

| 情况 | display 写法 |
| --- | --- |
| 工作目录里的相对路径 | 相对路径本身 |
| 工作目录之上的仓库文件 | `../` 开头的路径 |
| 家目录之下 | `~` 开头的路径 |
| 其余情况 | 绝对路径 |

无论哪种都用斜杠分隔。同一个文件在不同会话、不同机器上应该长得一样；只给绝对路径，两台机器上看同一个工作区，显示就不一致。

`display` 同时是排序键。文件按它排，同一目录下的文件会聚在一起，列表被截断时用户看到的是一段连续的目录，而不是随机抽出的几个路径。排序稳定，两次打开同一轮摘要，顺序一致。

增删行数对二进制文件和超限文件是 0。不是「没改」，是数不出来。这两种文件带 `binary` 或 `oversized` 标记，标记存在时行数没有意义。

## 三、声明与实测之间隔着一次 stat

`present` 是模型唯一能主动声明交付的入口。`PresentedFile`（`packages/deliverables/tool-present/src/types.ts:5`）只有两个字段：`path` 和可选的 `description`。`tool-present` 注册一个工具（`packages/deliverables/tool-present/src/index.ts:33`），模型调用它，意思是「我要把这个文件交给你」。

### 3.1 PresentedFile 不等于交付

注释的措辞很克制：当前内容仍然留在源路径上。`present` 不搬文件、不复制文件，它只声明一个交付物，文件还在原地。声明记录里没有内容、没有大小，也没有文件是否存在的结论。文件在不在，不由这条记录回答。

于是声明与实测之间隔着一次 stat。模型说「报告写在 `report.md`」，`PresentedFile` 只记下这个路径；`report.md` 到底存不存在、是不是这一轮写的，要去看变更记录。把 `PresentedFile` 当成交付本身，等于把模型的收尾话当成磁盘的事实。

`description` 是模型自己写的说明，和路径一样属于声明侧，不参与实测。它可以解释「这是什么」，不能证明「它在那里」。

### 3.2 两条路都留着，差距才是信号

两条路互相独立：`present` 是模型说的，变更记录是系统测的。两者都进日志，都由客户端读取；Web 端的产出物插件在轮末渲染它们。

只留实测，模型声明「我改好了」但实际没写文件这件事就消失了。用户看到一个「没改过」的列表，没有任何线索说明模型以为自己做过了。只留声明，模型说改了十个文件，用户就得信十个。

三种不一致都能读：

| 声明 | 实测 | 读法 |
| --- | --- | --- |
| 有 | 无 | 模型以为写了，实际没写 |
| 无 | 有 | 模型改了文件，但没意识到这是交付物 |
| A | B | 模型交付错了目标，或者改错了路径 |

这三行不需要额外机制，把两条记录并排放在轮末就能看出来。合成一条，三行都塌成一行「已完成」。

:::key
声明是模型的意图，实测是系统的事实。

两条记录不合并、不互相覆盖，因为它们回答两个不同的问题。「模型想交付什么」和「实际动了什么」可以不一致，而不一致本身就是有用的信息：模型说要交付 A 却没写 A，说明它以为自己做过了；模型说交付 A 而实测显示改的是 B，说明它搞错了目标。

合成一条，这个信号就丢了。
:::

![交付的两条路：声明与实测](figs/dsh-workspace-deliver.svg)

## 四、目录没了，账本还在：退让的边界

一个候选会话的 cwd 在解析路径或 `stat` 时返回 `ENOENT`，候选仍然保留。哪怕它是一个断了的符号链接。目录可能只是被临时移走了，不是被删了。

### 4.1 候选保留，准入收紧

已有的归属不因为外部世界的变动而丢失；新的归属不能凭空建立。目录不在了，新会话的 cwd 校验必然失败，进不来。两条规则合起来是一个明确的区分。

后续的一次变更会剪掉被过滤掉的候选，但不会剪掉目录缺失的候选。剪枝只剪那些本来就无效的候选，不剪那些暂时找不到目录的候选。

`status()`（`packages/workspace/workspace/src/entity.ts:194`）做的是不缓存的实时检查：目录现在还在不在。这条和「目录可能只是被临时移走」的假设配套。记录不改，状态现查。

目录回来之后，`status()` 重新报可用，候选不需要重新 attach。记录一直在账上，状态只是一次实时查询。新的会话这时也能通过 cwd 校验进账。

![目录没了：候选保留，准入收紧](figs/dsh-workspace-missing.svg)

### 4.2 算不完就退到粗结果

对比是按需算的。`WorkspaceChanges` 这个 Host 服务在有人问的时候才计算 diff，不预先把所有文件的对比都算好存着。

`WorkspaceFileDiff`（`packages/deliverables/workspace-changes/src/types.ts:57`）是一个判别联合，三种形态。`text` 正常文本对比，带 hunks；`binary` 有一侧是 git 报告的二进制文件，或含 NUL 字节，不提供任何行；`oversized` 有一侧超过 `maxFileBytes`，上限在 `packages/deliverables/workspace-changes/src/index.ts:46`，同样不提供任何行。hunk 是标准 unified diff 的形状：三个上下文行，每行保留 `+`、`-` 或空格前缀（`WorkspaceDiffHunk`，`packages/deliverables/workspace-changes/src/types.ts:43`）。

`compareText(before, after, timeoutMs)`（`packages/deliverables/workspace-changes/src/compare.ts:38`）有一个超时参数，配置项叫 `diffTimeoutMs`（`packages/deliverables/workspace-changes/src/index.ts:48`）。超时了，每一行都当成被替换，同时把结果标成 `coarse`。

```ts
// packages/deliverables/workspace-changes/src/compare.ts:38
export function compareText(before: string | null, after: string | null, timeoutMs: number): Comparison {
  ...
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

`structuredPatch` 返回 `undefined` 就是超时。它不是抛错，是「没算出来」。降级路径只有一条：整个文件算成一个 hunk。给一个明确标注为粗糙的结果，比给一个可能算到一半的行级对比有用，也不容易误导。

为什么不给半个结果。行级对比算到一半，前半段是精确的，后半段没算；调用方拿到的 hunks 看起来完整，实际上缺了一截。用户会以为没列出来的部分没变。整文件替换至少把「我没算完」写在了结果形状里。

`binary` 与 `oversized` 是两种不同的数不出来。前者是内容不可按行比，后者是代价太高不比；两者在展示上都归到「有变更、行数未知」。

### 4.3 三处刻意不一致与代价

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 整文件捕获有代价 | 编辑大文件时明显变慢 | 文件工具改一个几 MB 的文件 |
| 三层存储 | 工作区、变更、交付各存一份 | 想统一查「这个会话干了什么」 |
| 快照只在轮边界 | 轮中间的状态看不到 | 想要轮内的中间态 |
| git 覆盖不到就要另算一套 | 两套来源的合并规则不好懂 | 在非 git 目录里工作 |
| 粗对比会骗人 | 一整个文件显示成全替换 | 大文件 diff 超时 |
| 账本与现实可能脱节 | 目录没了，账还留着 | 工作目录被移走或删除 |

其中「账本与现实可能脱节」是刻意保留的。目录消失时保留候选，是为了不因为外部世界的临时变动而丢掉归属关系。代价是账本会记住一些已经不存在的东西。

另外两处代价更容易在线上被当成 bug。整文件捕获让编辑几 MB 的文件明显变慢，用户第一反应是工具卡了；粗对比让整个文件显示成替换，用户第一反应是 diff 坏了。这两条都不是随机故障，是上限与降级策略在大文件上按设计生效。排障时先看文件大小和 `diffTimeoutMs`，比读代码快。

三层存储的代价则出现在查询侧。工作区、变更、交付各存一份，想统一查「这个会话干了什么」，得把三份记录按会话 id 拼起来。拼的时候任何一份缺失，答案都不完整。

:::warn
三处「刻意不一致」要记下来，它们不是 bug：

- 账本记得，目录没了：候选保留，新的进不来。
- 列表截断，数字全量：`files` 有上限，`total` / `added` / `deleted` 不截。
- 算不完就不给：diff 超时给粗粒度，不给半个结果。

每一处都是「宁可少给信息，不给可能错的信息」。写自己的实现时，如果这三处选了另一边，就要在别处补上代价。
:::

## 五、三个上限与一张故障注入表

产出物这一层由 `packages/deliverables` 下的四个包组成：

| 包 | 装什么 |
| --- | --- |
| `tool-present` | 模型声明交付的工具与事件 |
| `workspace-changes` | 快照、捕获、对比与摘要 |
| `deliverable-file-references` | 把产出物变成文件引用（`packages/deliverables/deliverable-file-references/src/index.ts:24`） |
| 客户端 `ui-deliverables` | 轮末渲染 |

### 5.1 三个上限划的是算力，不是账本

`workspace-changes` 的入口是 `apply(ctx, config)`（`packages/deliverables/workspace-changes/src/index.ts:97`），配置项就是三个上限：`maxFiles`、`maxFileBytes`、`diffTimeoutMs`。

三个上限划的是「算」的边界，不是「记」的边界。文件列表可以截断，摘要总数永远全量；二进制文件不给行，但一定出现在列表里；diff 算不完给粗粒度，但文件一定在。第 03 篇那条不变式在这里换了个说法：写下的是全部事实，露出去的是其中一层。三个上限裁的是露出去的那层，写下去的那层一件没少。

代价是算力。`maxFiles` 决定要算多少个文件的 diff，`maxFileBytes` 决定多大的文件放弃行级对比，`diffTimeoutMs` 决定单次 diff 能算多久。三个数一起构成这一层的算力预算。

三个数没有通用值。`maxFiles` 跟着列表 UI 能展示多少行走，`maxFileBytes` 跟着一次捕获能承受多少内存走，`diffTimeoutMs` 跟着交互能等多久走。把它们当成一组预算一起调，单独调一个只会把压力推到另一个上限上。

### 5.2 把交付物的定义前移到系统提示词

`deliverable-file-references`（`packages/deliverables/deliverable-file-references/src/index.ts:24`）不产出任何数据，它只往系统提示词里注册一段指引。

这段指引同时规定了该做什么和不该做什么。图片用 `![说明](</绝对路径>)`，普通文件用 `[说明](</绝对路径>)`，路径含空格时用尖括号包起来。不要为了列出改过的源文件而调用 `present`，那是变更摘要的活。`present` 留给完整的交付物：图片、Office 文档、表格、幻灯片。提到一个已存在的文件时都链到绝对路径，已知行号可以加 `#L24` 或 `#L24-L30`。

标签的写法也被规定：用文件名或清楚的别名，只在需要区分时补几个父目录，完整路径不进标签；默认只给名字，需要精确位置时在后面加 `:24` 或 `:24–30`，不加 `#` 或 `L`。

这段指引把「交付物」这件事前移到模型的行为规范里。系统提示词是模型唯一能看到的规则来源，与其事后从输出里猜哪些是交付物，不如一开始就说清楚哪些是。

把改过的源文件排除在 `present` 之外，是为了让两条记录各管一段。源文件的变动由变更摘要回答，交付物由 `present` 回答。模型如果拿 `present` 列一遍改动，声明与实测会大面积重合，不一致的信号反而被淹没。

`retirement` 字段（`packages/deliverables/deliverable-file-references/src/index.ts:29`）是个好细节。这段指引有名字、有顺序、也有退役文案。宿主换掉了呈现方式，指引就该被明确撤掉，而不是留着一份已经不适用的规则让模型继续照做。退役不是删一段文字，是让模型不再看到一条已经不成立的规则。

### 5.3 故障注入表

验证顺序：先验归属，看账本与规范的边界；再验变更，看两套来源与降级；最后验交付，看声明与实测的一致性。归属错了后面全错，变更错了数字不对，交付错了是呈现问题。

故障注入的顺序也照这条链来。先让归属失败，确认账本不写；再让变更来源缺一条，确认数字还全；最后让声明指向不存在的文件，确认两条记录都还在。反过来先验交付，归属错了会把后面的现象全带偏。这一层的很多错误是静默的，注入故障比读代码快。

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

其中两条最好做成自动化回归，因为它们是静默失败：

- 空操作不产生记录：文件工具写一遍相同内容，摘要里的文件数必须不变。
- 声明与实测可以不一致：模型 `present` 一个不存在的文件，两条记录都必须还在。

这两条坏了不会报错，只会给你一个看起来正常的数字。别的性质坏了会抛异常，这两条坏了只会让人相信一个假账。

## 六、结语：信模型说的，还是信磁盘上算出来的

这一层收束成三条记录。归属是显式账本，成员资格只在写入时校验一次；变更是实测，两套来源按权威分工；交付声明独立留着，不与实测合并。三者互不覆盖，任何一处出问题都看得见。三条记录都能在轮末被单独查询，也能各自追溯来源。

工作区的取舍是把身份和路径分开。路径可以规范化、可以消失，身份不能跟着漂；变更可以由 git 和整文件捕获拼出来，但不允许把模型的自我陈述当成其中一套来源；算不完就退到粗结果，不装成精确。可逆体现在 detach 不删日志、目录消失不剪候选、粗对比不伪装精确，这三处都给下一次操作留了回头路。代价落在看不见的地方：整文件捕获、轮边界快照、粗对比降级，每一个都是为了数字可信付的钱。生产环境里「为什么改个大文件这么慢」「为什么整个文件都显示成改了」，答案都在这一层。

换到自己的 Agent 运行时，有一个问题值得先回答：你的交付物判定，是信模型说的，还是信磁盘上算出来的？模型在最后一段话里说「报告已写入 `report.md`」，你的系统会不会真的去 `stat` 一次，或者用一条独立的变更记录回答它？如果两条路只剩一条，你丢掉的是哪一种失败信号？

---
title: 上下文预算与压缩
desc: DeepSeek Harness 源码手记第 14 篇：上下文从哪来、token 怎么量、压缩为什么不是删除而是替换，以及选段与摘要背后的两条硬约束。
date: 2026-12-23
section: 源码手记
slug: context-budget
---

> **接哪条线**：第 13 篇讲长任务、调度与目标，管的是「一次请求之外的时间」；从这一篇起，第三辑换一条轴，管「一次请求之外留下的东西」。上下文是其中第一件，也是唯一一件「模型自己写的历史」——它会变短、会丢细节、还要算账，所以难处不在存，在算。常见的处理是把最早的对话丢掉，或者把工具结果截断，这两种做法都能让请求发出去，代价是模型突然失去了它本来知道的东西，而且没人说得清它到底丢了什么。第 04 篇讲 Agent Loop 时只用一句话提过压缩，这里把它展开成一件可以逐行核对的事。
>
> **读完能回答**：上下文由哪四路注入合成，每一路的判据是什么；token 为什么不是一个数字而是三个，压缩之后该看哪一个；压缩为什么是「替换」而不是「删除」，被压掉的内容还能从哪儿找回来；选哪一段来压有哪两条不能破的约束；剪枝与图片省略各自砍掉什么。
>
> **下一篇**：第 15 篇讲工作区与交付物。上下文决定「带进请求的东西」，工作区决定「落在磁盘上的东西」——一轮跑完之后改了哪些文件、模型声称交付了什么，怎么由机器算出来。

## 一、这一层解决什么问题：上下文不是一块内存，是四笔账

先说清这件事难在哪。一次请求的上下文不是「一段聊天记录」，而是四类东西叠在一起：

- **系统消息**：系统提示词与 agent 指令文件，是每一次请求都要重发的那部分。
- **工具声明**：模型的工具 schema，工具多了它自己就占掉几千 token。
- **对话与工具结果**：消息、模型回复、工具调用与工具返回。
- **临时投影**：这一轮里临时插进来的东西——时间、别的会话的片段、文件的片段。

难的地方有三层。

**第一层，量不准。** 上下文不是静态的：工具结果可能一次塞进几十万字符，也可能一行都没有；压缩刚做掉一段，请求的体积立刻掉一截。用「消息条数」当预算单位完全失效。

**第二层，不同 provider 的计价不一样。** 同一段文本，在这条路由上算多少 token，取决于这条路由的计价规则；图片更麻烦，有的 provider 报视觉 token，有的不报。换个 provider，同一段历史的体积能差一倍。

**第三层，压缩本身会改变账。** 压缩要调一次模型生成摘要，这一次调用也要钱、也要上下文；而压缩之后，原来的历史并没有从日志里消失，只是不再进入请求。**日志是全量事实，请求是投影**——这正是第 03 篇那条不变式在上下文这一层的延续。

所以这套源码的做法是：把「注入」「计量」「压缩」拆成三块独立的机制，各自有明确边界。

![上下文的四类内容与三块机制](figs/dsh-context-inject.svg)

注入有四路，计量给三个数字，压缩只做替换。三块之间的接口是 `TokenMeasurement`：计量把当前请求的体积算成一个快照，压缩拿着这个快照去决定压哪一段。

## 二、词汇：上下文这一层反复出现的四个词

上下文预算、表层、压缩、剪枝，各管哪一段见下；完整写法在[术语表](/categories/deepseek-harness/glossary/)。

| 词 | 一句话 |
| --- | --- |
| 上下文预算 | 一次请求能带多少信息的账；它由四路来源合成，不是一个单独的数 |
| 表层 | 这一轮真正带进请求的那些节点；日志是全量，表层是投影 |
| 压缩 | 用一段摘要替换掉一段历史；被替换的那段仍留在日志里 |
| 剪枝 | 只砍工具结果的中间一段，头尾留着 |


## 三、它怎么工作：从四路注入到一次压缩

### 3.1 四路注入：指令、会话引用、时间与文件

#### agent 指令：一份会变价的文件

`packages/context/agent-instructions` 把 agent 指令文件读进上下文。它的关键不是「读文件」，而是**判断这份指令变了没有**：指令内容算一个 SHA-1（`packages/context/agent-instructions/src/digest.ts:14`），哈希变了才算新指令。

没有这个哈希，每一轮都要把指令文件重新读一遍、重新比一遍；有了它，判断变成一次常数比较。

#### 会话引用：把另一个会话的一段当上下文

`packages/context/session-reference` 解决的是「我要引用另一个会话里的某一段」。它不是一个插件，而是一个**远程类型**：`SessionReferenceResolver` 继承 `TypertRemoteService`（`packages/context/session-reference/src/index.ts:107`）。

这一点值得停一下。会话引用不是一段文本，而是一种**类型**——它的值要向持有那段历史的会话去要。这意味着引用可以跨会话、跨进程，甚至跨进程重启后仍然成立，因为被引用的内容在日志里，而日志是持久事实。

引用还有序列化与溢出两套处理（`packages/context/session-reference/src/serialization.ts`、`spill.ts`）：引用要能被写进日志，被引用的内容本身可能远超上下文预算，所以它有自己的一份落盘表示。

#### 时间上下文：请求带在哪一带

`packages/context/time-context` 往上下文里放时间。难处不在「现在几点」，在**时区**：`packages/context/time-context/src/request-zone.ts` 处理请求时区，日志里的时间戳是绝对的，但「今天」是相对的。

时区错一次的代价很直接：凌晨的任务被记成前一天，跨零点的日程算错一天。

#### 文件引用：把文件的一段夹带进请求

`packages/context/file-reference` 提供文件引用的语法。语法解析在 `packages/context/file-reference/src/grammar.ts`，其中 `activeAtToken`（`packages/context/file-reference/src/grammar.ts:16`）负责判断光标位置当前激活的是哪个引用。

「激活」这个概念是这类语法共有的：输入框里可能同时躺着三个文件引用，光标在哪个上，决定这次请求带的是哪一段。

#### 四路的共同约束

四路注入有一个共同点：**它们产出的都是内容块（`ContentBlock`），不是字符串**。时间、文件片段、会话片段最后都要变成模型能读的块，才能进请求。

这不是风格问题。图片、工具结果、引用片段在模型侧是不同类型的东西；把它们拍平成字符串就再也分不出来了。`packages/llm/llm/src/types.ts` 里的内容块词汇是整套上层机制的地基，第 07 篇讲模型接入层时讲的「provider 中立的内容块」，就是它。

### 3.2 计量：三个对外的数字

#### 一个测量快照

`packages/llm/token-meter` 提供计量服务。核心方法 `measure(session, requestHeader?)` 返回一个 `TokenMeasurement`（`packages/llm/token-meter/src/index.ts:150`）：

| 字段 | 装什么 |
| --- | --- |
| `logRevision` | 已消费的持久事件数，等于下一个未读事件的 seq |
| `baseline` | 这次测量的锚点：没有、启发式估算、还是 provider 报的真实用量 |
| `surfaceDeltaTokens` | 相对锚点，当前表层内容的有符号重定价 |
| `totalTokens` | 当前的请求加响应压力，非负 |
| `surfaceTokens` | 当前表层各节点价格之和 |
| `nodes` | 当前表层节点，按位置从头到尾 |

这个结构的设计要点在 `baseline` 与 `surfaceDeltaTokens` 的分工：**总量不是每轮重算的，而是从一个锚点加上增量**。

![三个数字：报的、推的、容量的](figs/dsh-context-meter.svg)

#### 节点上的两个价

每个表层节点带两个价格（`packages/llm/token-meter/src/types.ts:38`）：

- `tokens` 是**路由价**：按这条路由自己的计价规则算出来的价格。图片按路由声明的视觉价算，路由没声明就退回固定启发式。
- `heuristicTokens` 是**固定启发式价**：与路由无关。

两个价并存，是因为「替换」也要计价。压缩把一段历史换成一句摘要，这一句摘要要按同一个口径计价，否则投影折叠和它自己的追加对不上账。

#### 三个对外的数字

对外暴露的是三个投影（`packages/llm/token-meter/src/projection.ts:32`）：

- `pressureTokens`：**provider 报告的最近一次请求的 prompt 大小**。未缓存输入加缓存读写，不含响应输出——所以这一轮流式输出时它不涨。provider 报告用量之前，这个字段不存在。
- `projectedTokens`：**下一次请求的 prompt 会花多少**。等于 `pressureTokens` 加上自那次采样以来表层增减的启发式重定价。
- `contextWindow`：最新记录的路由容量，适配器没报就是没有。

`projectedTokens` 是这套机制里最讲究的一个数字。注释里写得很清楚（`packages/llm/token-meter/src/projection.ts:40`）：**只估增量，所以这个数字仍然锚在 provider 上，同时又能对压缩立刻反应**——而 `pressureTokens` 做不到，因为压缩不报告自己的用量。

压缩刚做掉一大段，`pressureTokens` 纹丝不动，`projectedTokens` 立刻掉下来。

三个数字不是三个冗余的视图，它们各自的**更新时间点**不一样，这决定了什么时候该看哪个：

| 数字 | 更新时机 | 谁来更新 |
| --- | --- | --- |
| `pressureTokens` | 每次 provider 报用量之后 | provider |
| `projectedTokens` | 表层每一次增减 | 计量服务 |
| `contextWindow` | 路由换了或容量被报出来时 | 适配器 |

所以「上下文还剩多少」这个问题有一个**可靠的问法**：不要问 `pressureTokens`，要问 `projectedTokens` 相对 `contextWindow` 的比例。

因为压缩不会报自己的用量，`pressureTokens` 在一次大幅压缩之后**会明显偏高**——它描述的是上一次真实请求的体积，而那一次请求确实带着那一大段历史。这时候拿它跟容量比，就会得出「已经超了」的错误结论，而实际上请求早就瘦下来了。

反过来，只看 `projectedTokens` 也不够：它是**估算**。一个从零起算、还没发过请求的会话，它的 `pressureTokens` 不存在，只有 `projectedTokens`。这个字段存在的意义就是**给没有锚点的会话一个可用的数字**。

![压缩是替换不是删除](figs/dsh-context-compact.svg)

#### 组成不等于成本

第四个投影 `ContextBreakdownProjection`（`packages/llm/token-meter/src/projection.ts:61`）把下一次请求拆成三份：`systemTokens`、`toolsTokens`、`messageTokens`。

三个数字全部用固定启发式密度算，**不会和 provider 锚定的 `projectedTokens` 相加**。注释给了原因：估算器对中文与 JSON schema 一律低估，而这正是锚定要挡掉的误差。

所以这个投影的用法是「看组成」，不是「看总量」：某轮工具声明占了六成，说明该换工具表而不是压缩历史。

估算器对一个内容块的定价大致是这样：

```ts
// packages/llm/token-meter/src/estimate.ts:29
export function estimateStructuralBlock(block: ContentBlock): number {
  if (block.type === 'image') {
    const { offloaded: _offloaded, ...reference } = block
    return BLOCK_OVERHEAD + Math.ceil(JSON.stringify(reference).length / CHARS_PER_TOKEN)
  }
  return BLOCK_OVERHEAD + Math.ceil(JSON.stringify(block).length / CHARS_PER_TOKEN)
}
```

图片那一支特别值得看：`offloaded` 标记被剥掉再算。图片省略留下的占位标记**不改变这个「只算引用」的启发式价**——占位符的价格归路由管。

固定密度这件事的代价也要说清：它把一段文本按字符数除以一个常数来算，**不区分中文与英文，不区分代码与散文**。中文在 UTF-8 里三个字节一个字符，但一个 token 装的汉字数明显少于一个 token 装的英文字母数——所以这个估算对中文系统性偏低。

#### O(1) 的折叠

计量不是每次都从头扫。`advanceMeasurement(state, event)`（`packages/llm/token-meter/src/measurement-projection.ts:45`）把一个事件折叠进已有状态，代价是常数。

这条约束的实际收益在长会话上体现出来：一个跑了几百轮的会话，每轮都重算全量历史是 O(n²)。折叠把每轮变成 O(1)。

### 3.3 压缩的形状：替换而不是删除

#### 三个事件

压缩通过 `compaction/*` 三个会话事件表达（`packages/compaction/compaction/src/types.ts`）：

| 事件 | 载荷要点 | 作用 |
| --- | --- | --- |
| `compaction/start` | `{ turn }` | 取日志锁；数字标识自动轮次，`null` 标识独立的手动尝试 |
| `compaction/summary` | 摘要、被遮蔽的范围与 seq、被遮蔽的 token 数、provider、model、usage | 记录这次压缩做了什么 |
| `compaction/end` | `{ turn, error? }` | 释放锁；`error` 记录失败的尝试 |

三个事件**只写日志，不进表层**。摘要本身承载在另一条 `user/message` 上，带一个 `surfaceOp: { op: 'replace', startSeq, endSeq }`。

#### 锁的语义

锁括住整个操作：先追加 `compaction/start`，然后生成摘要、写 `compaction/summary` 与那条替换消息，最后才追加 `compaction/end`。

最后才释放，意味着**中途崩溃会留下一条有 `start` 没有 `end` 的遗留锁**——一个可以被检测出来的状态，而不是一条谎称「压缩已完成」的 `end`。这个次序是刻意的：崩溃要能被看见。

#### 替换不是删除

这是这一层最要紧的一条。压缩**不删日志**。日志里那几十轮历史原样保留，只是请求不再携带它们。产物 `CompactionResult`（`packages/compaction/compaction/src/types.ts:94`）里同时带着摘要、被遮蔽的范围、被遮蔽的 seq 列表和被遮蔽的 token 数。

压缩之后那段时间在事实层面仍然存在，只是不在「上下文」里。想找回它，走第 18 篇讲的那条路。

:::note
「替换」这个说法容易被误解成「摘要顶替了那段历史」。

准确的说法是：**表层被换掉了，日志没有**。表层是这一次请求带的那些节点；日志是全部事件。压缩做的是在表层上做一次 `replace` 操作——旧节点从表层消失，新摘要节点落在同一个位置——而日志里那些旧事件一字未动。

这正是第 03 篇那条不变式在压缩这一层的具体形态：**日志是全量事实，表层是投影**。压缩改的是投影。
:::

#### 一个容易读错的地方

`shadowedRange` 是 `{ start, end }` 两个 seq，看着像一个数值区间。它不是。

注释写得很直白（`packages/compaction/compaction/src/types.ts`）：这是**表层位置跨度**，不是数值区间。因为一次替换会在旧范围的位置上落一个新的、高 seq 的摘要节点，于是 `start` 可能**大于** `end`。

真正权威的是 `shadowedSeqs`——按表层顺序排列的被遮蔽节点全集合。想还原「压掉了哪些」，只能读它。

:::note
`shadowedRange` 的 `start` 可能大于 `end`，这不是 bug。

一次替换会在旧范围的位置上落一个新的、高 seq 的摘要节点。于是「范围的起点」在表层位置上排在「范围的终点」之后——**位置不是数值**。

任何按 `start`/`end` 的大小关系判断「被压掉的是哪一段」的代码都会在这里出错。
:::

### 3.4 选段：两条不能破的约束

#### 保留一条最近的尾巴

`selectCompactableRange(session, measurement, retainTokens)`（`packages/compaction/compaction-basic/src/region.ts:118`）是这段逻辑的核心。它从表层**末尾往前**累加节点价格，直到累计值达到 `retainTokens` 为止。

「从后往前」这个方向是必然的：最近的历史最有价值，工具调用与工具结果往往连着，压掉它们等于让模型忘掉自己刚做过什么。

累计到位置 `keepFromIdx` 之后还有一道判断：如果它已经退到第一个可压节点之前，本次压缩不成立，返回 `null`。

这段逻辑的骨架只有十几行：

```ts
// packages/compaction/compaction-basic/src/region.ts:118
let accumulated = 0
let keepFromIdx = pricedNodes.length
for (let index = pricedNodes.length - 1; index >= 0; index -= 1) {
  accumulated += pricedNodes[index]!.tokens
  keepFromIdx = index
  if (accumulated >= retainTokens) break
}
if (keepFromIdx <= firstIdx) return null

while (keepFromIdx > firstIdx) {
  if (toolPairingBalancedBefore(session, surfaceNodes[keepFromIdx]!)) break
  keepFromIdx -= 1
}
```

两段循环各管一件事：前一段算「尾巴要留多少」，后一段保证「切点配平」。两段都越过 `firstIdx` 就放弃本次压缩。

注意 `accumulated` 加的是 `pricedNodes[index].tokens`——**路由价**，不是启发式价。留多少尾巴，是按这条路由的真实成本算的。

#### 不切开工具调用与工具结果

`toolPairingBalancedBefore(session, seq)`（`packages/compaction/compaction/src/tool-pairing.ts:112`）检查在这个位置之前，工具调用与工具结果是不是配平的。

不配平就不能切。切在中间的话，模型会看到一条没有返回结果的工具调用，或者一条没有调用来源的工具返回。前者让模型以为工具还在跑，后者让模型凭空多出一个结果。

压缩的代码因此会**往前退**，退到一个配平的位置为止。

#### 系统消息永不进入范围

范围起点不是节点 0。`firstIdx` 的算法是：表层第 0 个节点是 `system/message` 的话，从 1 开始；否则从 0 开始（`packages/compaction/compaction-basic/src/region.ts:118`）。

系统消息永远留在请求里。压掉它等于把系统提示词也压了，那不是压缩，是关掉 agent。

#### 一道自检

`selectCompactableRange` 还会核对计量给出的节点序列和会话当前的表层节点**逐个相等**（`packages/compaction/compaction-basic/src/region.ts:118`）。不一致直接抛错。

这条检查看起来多余，其实防的是一类难查的竞态：表层刚被替换过，计量还是上一版快照。按旧快照去切新表层，会切出一段根本不存在的位置。

![选段的两条硬约束](figs/dsh-context-region.svg)

### 3.5 摘要生成：一次带标记的模型调用

摘要由 `compaction-basic` 这个后端生成。`summarizeWithLlm`（`packages/compaction/compaction-basic/src/summarizer.ts:103`）发起一次模型调用，`frameSummary`（`packages/compaction/compaction-basic/src/summarizer.ts:165`）把返回的块整理成摘要。

这次调用有两个特殊之处。

**它带一个标记。** `compaction/summary` 的载荷里有 `llmStreamCall: true`，表示「生成结果时恰好通过此上下文发起了一次调用」。带上这个标记时，载荷必须同时提供完整的 `rawOutput`。

为什么需要这个标记？因为 `compaction/summary` 是**只写日志**的事件，它自己不下发给别人。调用方要重建这一次请求，需要知道「日志里哪一段是这次摘要调用的原文」。不带标记的 `rawOutput` 判定不了调用路径——同样一段文本也可能是用户输入的。

**它的结果不是直接进表层。** 摘要先被 `frameSummary` 整形成内容块，再作为一条 `user/message` 的 `surfaceOp` 替换进去。替换消息的来源由 `compactCheckpointSource(compactionId, sourceCommandId?)` 构造（`packages/compaction/compaction/src/checkpoint.ts:32`），这样这条替换消息在日志里有一个稳定、可回放的身份。


## 四、哪些地方故意不降级：五条硬边界与两条更弱的路

压缩这一层里有五处不肯让步的地方。它们不是保守，是各有各的故障要挡。

**系统消息不进压缩范围。** 范围起点永远排在系统消息之后（`packages/compaction/compaction-basic/src/region.ts:118`）。把系统提示词一起压掉，那不是压缩，是把 agent 关掉了。

**工具调用与工具结果不切开。** 切点会往前退，退到配平的位置为止（`packages/compaction/compaction/src/tool-pairing.ts:112`）。切在中间，模型会看到一条没有返回结果的调用，或者一条凭空多出来的结果。

**表层与计量快照对不上就抛错。** 选段前要核对计量给出的节点序列与当前表层逐个相等，不等直接抛（`packages/compaction/compaction-basic/src/region.ts:118`）。计量快照滞后于表层时，这次压缩直接作废，而不是切出一个凭空的位置。

**没有可压的范围就不压。** `selectCompactableRange` 退到第一个可压节点之前时返回 `null`（`packages/compaction/compaction-basic/src/region.ts:118`）。宁可不压，也不压出一段空摘要。

**压缩只改表层，不动日志。** 被遮蔽的那几十轮仍原样留在日志里（`packages/compaction/compaction/src/types.ts:94`）。摘要是投影上的一个节点，日志里的旧事件一字未动。

与这五条相对的是另外两条更弱的路。它们确实在砍东西，只是砍得比摘要保守，而且每一次削减都留痕。

**工具结果剪枝。** `packages/compaction/compaction-tool-result-pruner` 只把工具结果的中间一段换成占位标记 `PRUNE_MARKER`（`packages/compaction/compaction-tool-result-pruner/src/config.ts:7`）。开头是参数，结尾是结论，中间常常是几万行日志。

**图片省略。** `packages/compaction/compaction-image-offload` 的 `offloadOldestImages`（`packages/compaction/compaction-image-offload/src/image-offload.ts:16`）挑的是**最老**的图片，不是最大的那一张。模型对最近几张图仍然敏感，对十轮前的图早就忘了。

![三种压缩手段各自砍掉什么](figs/dsh-context-tools.svg)

三种手段的分工：

| 手段 | 砍掉什么 | 保留什么 | 代价 |
| --- | --- | --- | --- |
| 摘要替换 | 一整段历史 | 一句摘要 | 细节永久丢失，但事实还在日志里 |
| 工具结果剪枝 | 工具结果中段 | 头与尾 | 结论在，中间过程没了 |
| 图片省略 | 最老的图片 | 最近的图 | 老图的内容模型再也看不到 |

三者共同的一点是**都不删日志**。它们只在请求这一层做减法。

## 五、代价：上下文这套账的表面症状

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 启发式估算偏低 | 中文与 JSON schema 的 token 数明显偏小 | 用估算值做容量规划 |
| 计量锚在 provider | 换 provider 之前历史体积可能突然翻倍 | 多 provider 混合路由 |
| 压缩不可逆于请求 | 细节丢了就是丢了，只能回日志找 | 需要模型引用很早的具体数字 |
| 摘要本身消耗上下文 | 压缩要调一次模型，这一次调用也要钱 | 高频自动压缩 |
| 遗留锁要处理 | 崩溃后有 `start` 无 `end`，后续压缩被挡住 | 压缩过程中崩溃 |
| 路由价与启发式价并存 | 两套价格容易算错账 | 自己写投影或工具 |

其中「遗留锁要处理」这一条值得单说：它是一个**故意保留的失败状态**。压测与恢复流程要能识别它，而识别之后要能安全地重新开始一次压缩。这套机制因此把「崩溃」和「压缩失败」区分开——前者有 `start` 无 `end`，后者有 `end` 且带 `error`。

:::warn
自动压缩有一条容易被忽略的顺序：**先取锁，再动手**。

`compaction/start` 与空闲/日志校验是同步相邻的，所以那个持久的开启标记**就是压缩锁本身**，在摘要生成让出控制权之前就已经拿到。

这个次序不能反。反过来的话，两个并发触发会同时看到「还没有锁」，各自动手，产出两条摘要事件，而表层只被替换一次——日志与投影就此分叉。
:::

## 六、怎么验证：每条性质都要有一条能注入的故障

上下文预算的每一条性质都该有一条能注入的故障。

| 要验的性质 | 注入方式 | 期望现象 |
| --- | --- | --- |
| 压缩不删日志 | 压掉一段之后去查日志 | 原消息原样还在，只是没进请求 |
| 替换不是删除 | 压掉一段后看表层节点 | 旧节点消失，新摘要节点落在同一位置 |
| 系统消息不被压 | 触发一次自动压缩 | 系统消息仍在请求里 |
| 工具配对不被切开 | 在工具调用与结果之间制造压点 | 压点往前退到配平处 |
| 保留尾巴生效 | 把 `retainTokens` 设成很大 | 压缩范围被压到最小甚至返回 `null` |
| 遗留锁可检测 | 在生成摘要时崩溃 | 有 `compaction/start` 无 `compaction/end`，后续压缩被挡住 |
| 摘要调用可重建 | 从日志重建一次压缩 | `llmStreamCall` 标记与 `rawOutput` 齐全，调用路径判定得出 |
| 计量与表层一致 | 让表层与计量快照错开一拍 | `selectCompactableRange` 抛错而不是切错位置 |
| 投影对压缩反应 | 压掉一大段后立刻读 `projectedTokens` | 数字立刻下降，`pressureTokens` 不变 |
| 剪枝只动中间 | 给一个超长工具结果 | 头尾保留，中间是占位标记 |

验证顺序也有讲究：先验**不变量**（日志不删、系统消息不被压、配对不被切开），再验**数字**（投影、计量、估算）。前者坏了一定是实现 bug；后者坏了一半是估算口径的正常误差——先分清这两类，省掉大量白查。

## 七、还能接什么：压缩挂在哪三个入口

`CompactionEngine`（`packages/compaction/compaction/src/index.ts:119`）给了三个入口。

`compactIfNeeded(agent, trigger, signal)`（`packages/compaction/compaction/src/index.ts:136`）是自动策略，两个触发原因：`pressure` 与 `context-overflow`（`packages/compaction/compaction/src/types.ts`）。前者是常规压力，后者是上下文溢出——溢出时实现可以比普通压力更激进。

`compactNow(agent, signal)`（`packages/compaction/compaction/src/index.ts:162`）是强制压缩，即使没到压力也给空闲会话做一次有效缩减。它作为**轮次之间**的 agent maintenance 运行；没有有效范围时返回 `null` 且不写入。

`compactRegion(...)`（`packages/compaction/compaction/src/index.ts:188`）针对显式指定、两端都包含的平衡选区，不含开头的系统消息。

三个入口背后是同一个实现族：基于 tokenizer 或模板的后端是兄弟包，各自实现同一接口。压缩是**一项可选能力**，不在 agent loop 主干里——这一点和第 05 篇讲的「能力缝」是同一条原则。

## 自检清单

- [ ] 你的上下文有几种来源？每一种是不是都走内容块，而不是拍平成字符串？
- [ ] 你算 token 用的是哪家的口径？换 provider 之后这个数字还成立吗？
- [ ] 上下文变小时，你是删历史还是替换历史？删掉的部分还能从哪儿找回来？
- [ ] 你的压缩会不会把系统提示词一起压掉？
- [ ] 压缩点会不会正好切在工具调用与工具结果之间？
- [ ] 压缩过程中崩溃，重启之后系统知道「上次没压完」吗？
- [ ] 生成摘要的那次模型调用，在日志里能不能被还原出来？
- [ ] 你有没有区分「provider 报的用量」和「自己估的 token」？两个数放在一起会误导谁？
- [ ] 一次压缩要调一次模型，这一次调用的成本算进预算了吗？
- [ ] 工具结果被截断的时候，你留的是头尾还是随手截了前半段？

## 小结

这一层做的就两件事：把上下文拼成一份可算账的请求，把算不过来的时候换成一份更小但仍可追查的请求。

最值得学的地方是**压缩不是删除**。日志保持全量，压缩只改请求这一层的投影，被压掉的内容永远能从日志里找回来——这条不变式让「上下文不够了」从一个丢信息的动作变成一个可逆的换算。

最贵的地方也在同一处：换算是有损的，而且这个损失在请求这一层不可逆。一句摘要替不掉几十轮具体数字。压缩能救的是**能继续**的会话，不是**能想清楚**的会话——后者要靠第 18 篇讲的那条路，把过去找回来。

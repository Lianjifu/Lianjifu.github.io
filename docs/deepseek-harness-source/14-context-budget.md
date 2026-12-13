---
title: 上下文预算与压缩
desc: DeepSeek Harness 源码手记第 14 篇：从四路注入与一次计量装配出发，走完一次自动压缩的取锁、选段、摘要与表层替换，再拆开计量锚点、切点配平与日志不变的边界。
date: 2026-12-23
section: 源码手记
slug: context-budget
---

一次请求的上下文从来不是一段聊天记录。系统消息、工具声明、对话与工具结果、这一轮临时插进来的时间与文件片段，四类东西叠在一起，体积随时在变。工具结果可能一次塞进几十万字符，也可能一行都没有；压缩刚做掉一段，请求立刻瘦下来。拿消息条数当预算单位，从第一个长工具结果开始就失效。

账本身也不在一处。同一段文本在不同 provider 的路由上有不同的计价；图片有的报视觉 token，有的不报；压缩还要再调一次模型生成摘要，这次调用也花钱。于是「上下文还剩多少」有三个来源不同的数字，问错一个就会得出相反的结论。

这一层在树里的位置比较边缘：`packages/context/*` 负责往请求里塞东西，`packages/llm/token-meter` 负责算体积，`packages/compaction/*` 负责在算不过来时换一份更小的请求。它们都不在 agent loop 主干上，靠能力缝挂进去。读它之前只需要记住第 03 篇那条不变式：日志是全量事实，请求是投影。

这篇追一条自动压缩的执行流。一轮结束时压力超过容量，`compactIfNeeded` 被触发，随后取锁、拿测量快照、从尾巴选段、调用模型生成摘要，再把摘要作为一条 `user/message` 用 `replace` 落回表层。中途会停在三处容易读错的地方：`shadowedRange` 的起点可能大于终点，`pressureTokens` 在压缩后不降，锁在崩溃后留下一个有 `start` 没有 `end` 的半个操作。

## 一、四路注入与一次测量：请求的体积是拼出来的

一次请求的上下文由四类内容合成：系统消息是系统提示词与 agent 指令文件，每轮重发；工具声明是模型可见的 schema，工具多了自己就占掉几千 token；第三类是对话、模型回复、工具调用与工具返回；最后一类是这一轮临时插入的投影，时间、别的会话片段、文件片段都在这里。前两类看起来稳定，其实也会变——指令文件改一行，整份系统消息的哈希就变。

工具声明也会变：装载或卸载一个工具，schema 列表跟着变，下一轮请求的体积就不同。系统消息与工具声明都不是常量，只是变化频率比对话低。把上下文当成静态前缀来算预算，会在工具表变动时立刻失准。

四路注入各有自己的判断点。`packages/context/agent-instructions` 把 agent 指令文件读进上下文，关键不是读，而是判断这份指令变没变：内容算一个 SHA-1（`packages/context/agent-instructions/src/digest.ts:14`），哈希变了才算新指令。没有这个哈希，每轮都要重读重比；有了它，判断是一次常数比较。

`packages/context/session-reference` 把另一个会话的一段当上下文。`SessionReferenceResolver` 继承 `TypertRemoteService`（`packages/context/session-reference/src/index.ts:107`），所以引用不是一个字符串，而是一种远程类型：它的值要向持有那段历史的会话去要。引用因此可以跨会话、跨进程，甚至跨重启仍然成立，因为被引用的内容在日志里。序列化与溢出各有自己的落盘表示（`packages/context/session-reference/src/serialization.ts`、`spill.ts`）：被引用的正文可能远超上下文预算，日志里留下的是可解析的引用，不是一段被复制进来的大文本。

`packages/context/time-context` 往上下文里放时间，难处不在「现在几点」，在时区。`packages/context/time-context/src/request-zone.ts` 处理请求时区；日志里的时间戳是绝对的，「今天」是相对的。时区错一次，凌晨的任务被记成前一天，跨零点的日程算错一天。

`packages/context/file-reference` 提供文件引用语法。解析在 `packages/context/file-reference/src/grammar.ts`，其中 `activeAtToken`（`packages/context/file-reference/src/grammar.ts:16`）判断光标位置当前激活的是哪个引用。语法解析负责把输入拆成引用与普通文本，`activeAtToken` 只回答光标此刻落在哪个引用上。输入框里可能同时躺着三个引用，光标落在哪个上，决定这次请求带的是哪一段。

四路注入有一个共同点：产出的都是内容块 `ContentBlock`，不是字符串。时间、文件片段、会话片段最后都要变成模型能读的块才能进请求。图片、工具结果、引用片段在模型侧是不同类型的东西，拍平成字符串就再也分不出来。`packages/llm/llm/src/types.ts` 里的内容块词汇是整套上层机制的地基，第 07 篇讲的 provider 中立内容块就是它。

![上下文的四类内容与三块机制](figs/dsh-context-inject.svg)

注入只决定请求里有什么，不决定它值多少。计量服务 `packages/llm/token-meter` 的 `measure(session, requestHeader?)` 返回一个 `TokenMeasurement`（`packages/llm/token-meter/src/index.ts:150`）：

| 字段 | 装什么 |
| --- | --- |
| `logRevision` | 已消费的持久事件数，等于下一个未读事件的 seq |
| `baseline` | 这次测量的锚点：没有、启发式估算、还是 provider 报的真实用量 |
| `surfaceDeltaTokens` | 相对锚点，当前表层内容的有符号重定价 |
| `totalTokens` | 当前的请求加响应压力，非负 |
| `surfaceTokens` | 当前表层各节点价格之和 |
| `nodes` | 当前表层节点，按位置从头到尾 |

这个结构的设计要点在 `baseline` 与 `surfaceDeltaTokens` 的分工：总量不是每轮重算，而是从一个锚点加增量。`nodes` 按位置从头到尾排当前表层节点，它同时是压缩选段的输入——压缩拿着这份快照决定压哪一段。

`baseline` 的三种取值决定 `totalTokens` 的可信度：没有锚点时只能靠启发式，启发式锚点适合会话刚开始、provider 还没报过用量的时候，provider 锚点最接近真实账单。`logRevision` 则给快照一个位置，后续折叠事件时用它判断哪些事件已经算过，避免重复计量。`totalTokens` 与 `surfaceTokens` 不是一回事：前者把请求和响应压力一起算，后者只算当前表层节点的价格之和。容量判断用前者，选段用后者。

## 二、一次自动压缩从取锁走到表层替换

触发点在一轮结束之后。agent maintenance 调 `compactIfNeeded(agent, trigger, signal)`（`packages/compaction/compaction/src/index.ts:136`），`trigger` 只有两个值：`pressure` 是常规压力，`context-overflow` 是上下文溢出，后者允许实现比普通压力更激进。压力不是拿 `pressureTokens` 跟容量比，而是看 `projectedTokens` 相对 `contextWindow` 的比例，原因在第三章。

第一步取锁：追加 `compaction/start`。`turn` 是数字时标识自动轮次，`null` 标识独立的手动尝试。数字把这次压缩绑在一轮上，`null` 则把手动尝试从轮次里摘出来。锁必须在摘要生成让出控制权之前拿到，具体次序在 3.3 展开。

第二步拿测量快照。`measure` 给出的 `nodes` 是选段的输入，后面选段时会核对这些节点与会话当前表层逐个相等，不等直接抛错。这条检查防的是表层刚被替换、计量还停在上一版快照的竞态；按旧快照切新表层，会切出一段根本不存在的位置。

第三步选段。`selectCompactableRange(session, measurement, retainTokens)`（`packages/compaction/compaction-basic/src/region.ts:118`）从表层末尾往前累加节点价格，直到累计值达到 `retainTokens`。方向是固定的：最近的历史最有价值，工具调用与结果往往连着，压掉它们等于让模型忘记自己刚做过什么。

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

前一段循环算「尾巴要留多少」，后一段保证切点配平。两段都越过 `firstIdx` 就放弃本次压缩，返回 `null`。`firstIdx` 是范围起点：表层第 0 个节点是 `system/message` 就从 1 开始，否则从 0 开始，系统消息永远不进范围。累计时加的是 `pricedNodes[index].tokens`，也就是路由价，不是启发式价——留多少尾巴按这条路由的真实成本算。

`retainTokens` 是尾巴的下限，不是上限：累计刚过线就停，切点落在最后一个刚够数的节点之前。工具结果很长时，一个节点就可能把尾巴填满，压缩范围于是被推到很靠前。

第四步生成摘要。`summarizeWithLlm`（`packages/compaction/compaction-basic/src/summarizer.ts:103`）发起一次模型调用，`frameSummary`（`packages/compaction/compaction-basic/src/summarizer.ts:165`）把返回的块整理成摘要。这次调用带一个标记：`compaction/summary` 载荷里的 `llmStreamCall: true`，表示结果生成时恰好通过此上下文发起过一次调用；带这个标记时，载荷必须同时给出完整的 `rawOutput`。`compaction/summary` 只写日志，不下发给别人，调用方要重建这一次请求时，需要知道日志里哪一段是这次摘要调用的原文。不带标记的 `rawOutput` 判定不了调用路径，同样一段文本也可能是用户输入的。这个标记不是给模型看的，是给日志回放看的：摘要调用的原文要能从同一条事件里取出来，否则重建请求时只能看到摘要结果，看不到生成它的输入。

第五步写回。`compaction/summary` 记录摘要、被遮蔽的范围与 seq、被遮蔽的 token 数、provider、model、usage；摘要本身整形成内容块，挂在另一条 `user/message` 上，带 `surfaceOp: { op: 'replace', startSeq, endSeq }`。替换消息的来源由 `compactCheckpointSource(compactionId, sourceCommandId?)`（`packages/compaction/compaction/src/checkpoint.ts:32`）构造，这条消息在日志里因此有一个稳定、可回放的身份。最后追加 `compaction/end`，释放锁。

失败路径停在两个可区分的位置。摘要或写回中途抛错，`compaction/end` 带着 `error` 落日志，这次尝试被记为失败，下一次触发仍从测量开始；进程在写 `end` 之前崩掉，留下有 `start` 没有 `end` 的遗留锁，恢复流程要先识别它，才能安全地重开一次压缩。选段返回 `null` 是另一种结果，不属于失败，而是这次没有可压的范围，调用方拿到空结果继续跑。

一次成功压缩的症状很好认：`pressureTokens` 纹丝不动，`projectedTokens` 立刻掉下来。前者描述上一次真实请求的体积，那次请求确实带着被压掉的历史；后者只估增量，所以能对这次替换立刻反应。监控压缩效果要看 `projectedTokens` 的落差，而不是等下一次 provider 报数——后者要等请求真的发出去才知道，那时已经晚了一轮。

## 三、量、选、换：三个数字各管一段

### 3.1 计量只估增量，锚点交给 provider

对外暴露三个投影（`packages/llm/token-meter/src/projection.ts:32`），各自的更新时间点不一样，这决定了什么时候该看哪个：

| 数字 | 含义 | 更新时机 | 谁来更新 |
| --- | --- | --- | --- |
| `pressureTokens` | provider 报告的最近一次请求的 prompt 大小，未缓存输入加缓存读写，不含响应输出，所以这一轮流式输出时它不涨；provider 没报过就不存在 | 每次 provider 报用量之后 | provider |
| `projectedTokens` | 下一次请求的 prompt 会花多少，等于 `pressureTokens` 加上自那次采样以来表层增减的启发式重定价 | 表层每一次增减 | 计量服务 |
| `contextWindow` | 最新记录的路由容量，适配器没报就是没有 | 路由换了或容量被报出来时 | 适配器 |

三个数字的刷新由不同角色驱动，所以任何时刻它们都可能不一致。判断当前状态时，要先问这个数字是谁、在什么时候写的，而不是把它们放在一起比较。

`projectedTokens` 是这套机制里最讲究的数字。注释写得很清楚（`packages/llm/token-meter/src/projection.ts:40`）：只估增量，所以它仍然锚在 provider 上，同时又能对压缩立刻反应。压缩不报告自己的用量，`pressureTokens` 因此做不到。大幅压缩之后拿 `pressureTokens` 跟容量比，会得出「已经超了」的错误结论，而请求早就瘦下来了。反过来，只看 `projectedTokens` 也不够：它是估算。一个从零起算、还没发过请求的会话没有 `pressureTokens`，只有它——这个字段存在的意义就是给没有锚点的会话一个可用的数字。

下一次请求发出去之后，provider 报回新的用量，`pressureTokens` 才追上。这期间按它做的容量判断都会慢一拍，而按 `projectedTokens` 做的判断会提前触发下一次压缩。

每个表层节点带两个价格（`packages/llm/token-meter/src/types.ts:38`）。`tokens` 是路由价，按这条路由自己的计价规则算，图片按路由声明的视觉价，路由没声明就退回固定启发式；`heuristicTokens` 是固定启发式价，与路由无关。两个价并存，是因为替换也要计价：压缩把一段历史换成一句摘要，这句摘要要按同一个口径计价，否则投影折叠和它自己的追加对不上账。

第四个投影 `ContextBreakdownProjection`（`packages/llm/token-meter/src/projection.ts:61`）把下一次请求拆成 `systemTokens`、`toolsTokens`、`messageTokens`。三个数字全部用固定启发式密度算，不与 provider 锚定的 `projectedTokens` 相加。注释给了原因：估算器对中文与 JSON schema 一律低估，锚定就是要把这个误差挡在占用数字之外。所以它的用法是看组成，不是看总量：某轮工具声明占了六成，说明该换工具表，而不是该压历史。

三个分项各自暴露一种结构性问题：`systemTokens` 长期偏高，说明系统提示词里塞了太多不该每轮重发的内容；`toolsTokens` 偏高，说明工具声明本身成了预算大头；`messageTokens` 偏高，才是压缩该处理的部分。分清这三者，比笼统地问「上下文为什么超了」更有用。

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

图片那一支特别值得看：`offloaded` 标记被剥掉再算。图片省略留下的占位标记不改变这个「只算引用」的启发式价，占位符的价格归路由管。

固定密度这件事的代价也要说清：它把一段文本按字符数除以一个常数，不区分中文与英文，不区分代码与散文。中文在 UTF-8 里三个字节一个字符，但一个 token 装的汉字数明显少于一个 token 装的英文字母数，所以这个估算对中文系统性偏低。

计量也不是每次都从头扫。`advanceMeasurement(state, event)`（`packages/llm/token-meter/src/measurement-projection.ts:45`）把一个事件折叠进已有状态，代价是常数。跑了几百轮的长会话，每轮都重算全量历史是 O(n²)，折叠把每轮变成 O(1)。折叠的每一步只依赖前一个状态和当前事件，所以重建可以从任意快照继续。

![三个数字：报的、推的、容量的](figs/dsh-context-meter.svg)

### 3.2 选段从尾巴倒着走，切点必须配平

尾巴的方向由 `retainTokens` 控制。从末尾往前累加，到累计值达到 `retainTokens` 为止；如果已经退到第一个可压节点之前，这次压缩不成立，返回 `null`。宁可不压，也不压出一段空摘要。

代码里有两个序列：`pricedNodes` 是计量快照里的节点加价格，`surfaceNodes` 是会话当前的表层。前者用来算尾巴长度，后者用来判断配平位置。两者必须逐项对应，否则按 `surfaceNodes` 算出的切点会落到 `pricedNodes` 不存在的位置。

配平检查是 `toolPairingBalancedBefore(session, seq)`（`packages/compaction/compaction/src/tool-pairing.ts:112`）。不配平就不能切：切在中间，模型会看到一条没有返回结果的工具调用，或者一条没有调用来源的工具返回。前者让模型以为工具还在跑，后者让模型凭空多出一个结果。所以切点会往前退，退到一个配平的位置为止。这项检查需要读会话，而不只是读节点价格，因为工具调用与结果的对应关系存在于日志事件里，价格快照里只有 token 数。

系统消息是另一条硬边界。范围起点永远排在系统消息之后；压掉系统提示词不是压缩，是把 agent 关掉。如果表层第 0 个节点不是 `system/message`，`firstIdx` 就是 0，压缩范围可以从头开始；只要系统消息存在，它就固定占住位置 0，压缩永远从 1 之后选。尾巴与系统消息之间就是可压范围；两者重叠时没有压缩空间，函数返回 `null`。

选段前还有一道自检：`selectCompactableRange` 核对计量给出的节点序列与会话当前表层节点逐个相等，不一致直接抛错。看起来多余，防的是一类难查的竞态：表层刚被替换，计量还是上一版快照，按旧快照去切会切出根本不存在的位置。

![选段的两条硬约束](figs/dsh-context-region.svg)

### 3.3 替换落在表层，崩溃留在日志

压缩通过 `compaction/*` 三个会话事件表达（`packages/compaction/compaction/src/types.ts`）：

| 事件 | 载荷要点 | 作用 |
| --- | --- | --- |
| `compaction/start` | `{ turn }` | 取日志锁；数字标识自动轮次，`null` 标识独立的手动尝试 |
| `compaction/summary` | 摘要、被遮蔽的范围与 seq、被遮蔽的 token 数、provider、model、usage | 记录这次压缩做了什么 |
| `compaction/end` | `{ turn, error? }` | 释放锁；`error` 记录失败的尝试 |

三个事件只写日志，不进表层。摘要本身承载在另一条 `user/message` 上，带一个 `surfaceOp: { op: 'replace', startSeq, endSeq }`。`compaction/start` 与 `compaction/end` 成对出现才表示一次完整尝试；`compaction/summary` 是中间产物，缺了它，`start` 与 `end` 之间就没有可回放的压缩内容。

锁括住整个操作：先追加 `compaction/start`，然后生成摘要、写 `compaction/summary` 与那条替换消息，最后才追加 `compaction/end`。最后才释放，意味着中途崩溃会留下一条有 `start` 没有 `end` 的遗留锁——一个可以被检测出来的状态，而不是一条谎称「压缩已完成」的 `end`。这个次序是刻意的：崩溃要能被看见。

锁的先后还有一条规矩：先取锁，再动手。`compaction/start` 与空闲/日志校验是同步相邻的，所以那个持久的开启标记就是压缩锁本身，在摘要生成让出控制权之前已经拿到。这个次序不能反。反过来的话，两个并发触发会同时看到「还没有锁」，各自动手，产出两条摘要事件，而表层只被替换一次——日志与投影就此分叉。

压缩不删日志。日志里那几十轮历史原样保留，只是请求不再携带它们。产物 `CompactionResult`（`packages/compaction/compaction/src/types.ts:94`）同时带着摘要、被遮蔽的范围、被遮蔽的 seq 列表和被遮蔽的 token 数。这几样缺一不可：只有摘要，还原不出压掉了哪些；只有 `shadowedSeqs`，还原不出摘要文本；只有 token 数，只能知道省了多少，不知道省的是哪一段。压缩之后那段时间在事实层面仍然存在，只是不在上下文里；想找回它，走第 18 篇讲的那条路。

`shadowedRange` 是 `{ start, end }` 两个 seq，看着像一个数值区间。它不是。注释写得很直白（`packages/compaction/compaction/src/types.ts`）：这是表层位置跨度，不是数值区间。一次替换会在旧范围的位置上落一个新的、高 seq 的摘要节点，于是 `start` 可能大于 `end`。真正权威的是 `shadowedSeqs`——按表层顺序排列的被遮蔽节点全集合。想还原「压掉了哪些」，只能读它。任何按 `start`/`end` 的大小关系判断被压范围的代码都会在这里出错。

这两个字段的分工也影响恢复：范围适合快速定位压缩发生在表层哪一段，seq 集合适合逐条还原；只存范围不够，只存集合又少了位置感。

![压缩是替换不是删除](figs/dsh-context-compact.svg)

## 四、宁可停住的地方：锁、配对与系统消息

这套机制的账单先摆出来：

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 启发式估算偏低 | 中文与 JSON schema 的 token 数明显偏小 | 用估算值做容量规划 |
| 计量锚在 provider | 换 provider 之前历史体积可能突然翻倍 | 多 provider 混合路由 |
| 压缩不可逆于请求 | 细节丢了就是丢了，只能回日志找 | 需要模型引用很早的具体数字 |
| 摘要本身消耗上下文 | 压缩要调一次模型，这一次调用也要钱 | 高频自动压缩 |
| 遗留锁要处理 | 崩溃后有 `start` 无 `end`，后续压缩被挡住 | 压缩过程中崩溃 |
| 路由价与启发式价并存 | 两套价格容易算错账 | 自己写投影或工具 |

两条最容易被低估。启发式估算偏低不会让程序出错，只会让容量规划偏乐观，等到真正超限时才发现预算早该触发；摘要本身消耗上下文则让压缩有一个自反成本，压得越频繁，用于生成摘要的调用越多，预算里要给它留一份。

路由价与启发式价并存这一条，在自己写投影时最容易踩：用错价格算出来的尾巴长度会偏，偏大时压得太少，偏小时压得太多。两套价格不是冗余，一套对账、一套对结构；混用之前先想清楚这个数字要回答哪个问题。

「遗留锁要处理」这一条值得单说：它是一个故意保留的失败状态。压测与恢复流程要能识别它，识别之后要能安全地重新开始一次压缩。这套机制因此把「崩溃」和「压缩失败」区分开：前者有 `start` 无 `end`，后者有 `end` 且带 `error`。

与这些代价对应的是一组不肯让步的边界。每一条都对应一个具体故障：

| 边界 | 拦住的故障 |
| --- | --- |
| 系统消息不进范围 | 压掉系统提示词，agent 直接失效 |
| 工具调用与结果不切开 | 模型看到没有返回的调用，或凭空多出的结果 |
| 计量与表层不一致就抛错 | 按旧快照切新表层，切出不存在的位置 |
| 没有可压范围就返回 `null` | 产出空摘要，历史被无意义地抹掉 |
| 压缩只改表层不动日志 | 事实被误删，事后无法回看 |

五条边界之外还有两条更弱的路。它们确实在砍东西，只是砍得比摘要保守，每一次削减都留痕。它们不生成摘要，不做模型调用，所以更便宜，也更保守：剪枝只丢中段，图片省略只丢老图，两者都不会改变对话的语义结构。代价是它们解决不了「历史整体太长」的问题，只能把最占地方的两类内容削薄。

工具结果剪枝（`packages/compaction/compaction-tool-result-pruner`）只把工具结果的中间一段换成占位标记 `PRUNE_MARKER`（`packages/compaction/compaction-tool-result-pruner/src/config.ts:7`）。开头是参数，结尾是结论，中间常常是几万行日志。

图片省略（`packages/compaction/compaction-image-offload`）的 `offloadOldestImages`（`packages/compaction/compaction-image-offload/src/image-offload.ts:16`）挑的是最老的图片，不是最大的那一张。模型对最近几张图仍然敏感，对十轮前的图早就忘了。

![三种压缩手段各自砍掉什么](figs/dsh-context-tools.svg)

三种手段的分工：

| 手段 | 砍掉什么 | 保留什么 | 代价 |
| --- | --- | --- | --- |
| 摘要替换 | 一整段历史 | 一句摘要 | 细节永久丢失，但事实还在日志里 |
| 工具结果剪枝 | 工具结果中段 | 头与尾 | 结论在，中间过程没了 |
| 图片省略 | 最老的图片 | 最近的图 | 老图的内容模型再也看不到 |

三者共同的一点是都不删日志，只在请求这一层做减法。

## 五、三个入口、三处改动与十条故障注入

压缩在 `CompactionEngine`（`packages/compaction/compaction/src/index.ts:119`）上有三个入口。

`compactIfNeeded(agent, trigger, signal)`（`packages/compaction/compaction/src/index.ts:136`）是自动策略，两个触发原因是 `pressure` 与 `context-overflow`（`packages/compaction/compaction/src/types.ts`）。`compactNow(agent, signal)`（`packages/compaction/compaction/src/index.ts:162`）是强制压缩，即使没到压力，也给空闲会话做一次有效缩减；它作为轮次之间的 agent maintenance 运行，没有有效范围时返回 `null` 且不写入。`compactRegion(...)`（`packages/compaction/compaction/src/index.ts:188`）针对显式指定、两端都包含的平衡选区，不含开头的系统消息。

自动入口和强制入口的差别在触发条件，不在实现：两者都走同一套选段与摘要，只是 `compactIfNeeded` 先看压力，`compactNow` 跳过压力判断。显式入口则把选区交给调用方，适合「我知道要压哪一段」的场景。

三个入口背后是同一个实现族：基于 tokenizer 或模板的后端是兄弟包，各自实现同一接口。压缩是一项可选能力，不在 agent loop 主干里，这一点和第 05 篇讲的能力缝是同一条原则。

换到自己的项目，有三处要改。请求装配与 token 计量要分开：装配只决定节点序列，计量只读这份序列产出快照，压缩拿快照选段，不要让选段直接扫日志。表层与日志要分开：写日志是一条路径，构造请求是另一条，压缩只动后者的投影。锁要放在摘要之前：把「开始压缩」的持久标记和空闲/日志校验放在同一个同步段里，让并发的第二个触发看到锁而不是看到空白。

第一处改动最容易被写反：很多实现让压缩直接遍历日志挑消息，跳过测量快照，结果压掉的节点和请求里的节点对不上。第二处改动要保证替换消息仍然写进日志，而不是只改内存里的请求；否则重启之后表层重建不出来。第三处改动要把锁的获取和空闲校验放在一个不能被打断的同步段里，异步生成摘要之前锁已经落盘。如果只抄一件事，抄「日志不动」这条：把压缩实现成删除旧消息，事后还原不了现场，也做不了审计。

每条性质都要有一条能注入的故障：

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

验证顺序也有讲究：先验不变量（日志不删、系统消息不被压、配对不被切开），再验数字（投影、计量、估算）。前者坏了一定是实现 bug；后者坏了一半是估算口径的正常误差。先分清这两类，省掉大量白查。

## 六、结语：可逆的换算，不可逆的细节

这一层的做法可以压成一条：把上下文拼成一份可算账的请求，算不过来时换成一份更小但仍可追查的请求。日志保持全量，压缩只改表层的投影，被压掉的内容永远能从日志里找回来。

设计上的取舍落在「可逆」与「可算」之间。注入统一成内容块，是为了让不同类型的片段在同一套计价与替换规则里处理；计量把锚点交给 provider，只让本地估增量，是为了让数字既能对压缩立刻反应，又不必每轮重算全量；压缩先取锁、后换表层，是为了让崩溃留下可检测的半个操作，而不是一条自信的完成记录。

代价落在细节上。一句摘要替不掉几十轮具体数字，损失在请求这一层不可逆。压缩能救的是还能继续的会话，不是还能想清楚的会话；后者要把过去找回来，走第 18 篇那条路。

如果你的运行时也在做上下文预算，有一个问题值得先回答：压缩发生时，你是把旧消息从存储里删掉，还是在投影上做一次 `replace`？如果日志与表层对不上，你的代码会抛错停住，还是照着旧快照切下去？这两个选择决定了出事之后还能不能把现场还原出来。

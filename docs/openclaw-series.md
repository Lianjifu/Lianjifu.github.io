# OpenClaw 源码手记 · 十篇模块系列

> 状态：持续维护 · 模块 01–10 全部已发布
> 阅读顺序固定：先建立心智模型，再拆运行机制，最后看上线之后的代价与失败。

## 系列定位

本系列记录 OpenClaw v2026.9.2 的源码结构。它不是使用手册，也不是产品评价，而是「读一遍源码，看清一次委托如何落地」的工程笔记：每个模块回答一个具体问题，答案必须能在源码里找到落点。

源文位于独立仓库 `/Users/LIANJIFU/ops/openclaw-docs-site`，本仓库只保存迁移后的静态产物。

## 模块顺序与正式名

| 编号 | 分组 | 正式名 | URL |
|------|------|--------|-----|
| 01 | 建立心智模型 | 第 1 篇：OpenClaw 是什么——概览与心智模型 | `/2026/11/07/openclaw-01-overview/` |
| 02 | 建立心智模型 | 第 2 篇：核心架构——三原则如何落地 | `/2026/11/07/openclaw-02-architecture/` |
| 03 | 运行机制 | 第 3 篇：消息通道——适配器协议与统一信封 | `/2026/11/07/openclaw-03-channels/` |
| 04 | 运行机制 | 第 4 篇：模型与运行时——Provider 与 Runtime 适配 | `/2026/11/07/openclaw-04-models-runtimes/` |
| 05 | 运行机制 | 第 5 篇：会话与状态——生命周期与状态管理 | `/2026/11/07/openclaw-05-sessions/` |
| 06 | 运行机制 | 第 6 篇：工具与钩子——执行与拦截机制 | `/2026/11/07/openclaw-06-tools-hooks/` |
| 07 | 上线之后 | 第 7 篇：端到端流程——一条消息的完整旅程 | `/2026/11/07/openclaw-07-end-to-end/` |
| 08 | 上线之后 | 第 8 篇：性能与延迟——基线与耗时分布 | `/2026/11/07/openclaw-08-performance/` |
| 09 | 上线之后 | 第 9 篇：错误与降级——失败分类与恢复策略 | `/2026/11/07/openclaw-09-error-handling/` |
| 10 | 上线之后 | 第 10 篇：源码导览——目录树与阅读顺序 | `/2026/11/07/openclaw-10-source-walkthrough/` |

## 硬规则

1. 模块顺序不可打乱；后篇只引用前篇结论，不重讲定义。
2. 机制专名只在对应模块首次出现：Envelope 协议仅 03、Provider / Runtime 抽象仅 04、会话三层存储仅 05、钩子链仅 06。
3. 性能数据仅 08 给出基线，其他模块不重复贴数字。
4. 异常矩阵仅 09 汇总，其他模块只描述本模块的失败点。
5. 目录树与路径引用仅 10 完整给出，其他模块按需引用局部路径。
6. 每篇必须给出源码落点（路径或符号名），没有落点的结论不写。
7. 自称用「篇」，不用「章」：本篇要点、本篇全景、本篇结论、下一篇、这一篇。跨篇引用写「第 N 篇」。「文章」「章节」两个常用词照旧。

## 标题格式

`第 N 篇：〔正式名〕`

正式名统一为「主题——具体内容」两段式，破折号不带空格（`核心架构——三原则如何落地`）。正文页 `<h1 class="post-title">` 用不带编号前缀的正式名，编号只出现在 `<title>`、面包屑分类与「第 N 篇 · 〔标签〕」的 kicker 中。

## 篇章骨架

每篇按「总—分—总」组织：开篇先把结论给出来，正文分段展开，结尾再收成结论。读者进入正文前先拿到框架：

```
导语段（.oc-lead）
引导思考表（table.guide-card.collapsed，四行：它为什么存在 / 它解决什么问题 /
          它在系统中的位置 / 它如何工作）
h2 篇.段 段标题（seg-N，3–5 段）
  段标（.oc-part-lead，说明这一段回答什么）
  h3 篇.段.节 小节（sec-N.K）
    本篇要点（.oc-keypoint）
    思考笔记（.thinking-note，每个小节恰好一个）
    h4 子小节（sec-N.K.M，标题不带编号）
      h5 更细（原 h4，标题不带编号）
    图示（figure + mermaid + figcaption）
    数据表、代码块、列表
h2 篇.段 总结
  h3 篇.段.1 一句话总结
  h3 篇.段.2 本篇结论（ol.oc-points，3–5 条）
  h3 篇.段.3 下一篇
  h3 篇.段.4 相关阅读
```

- 层级共四级：h2 段 → h3 小节 → h4 子小节 → h5 更细。编号只到 h3（`2.1.3`），h4 与 h5 不带编号。
- 侧栏目录只收 h2 与 h3：段为 level-2，小节为 level-3。链接数量必须与 `docs/article-manifest.json` 中该篇的 `headings` 计数一致。
- 「引导思考」表逐篇手写，内容必须来自该篇正文，不得跨篇搬用；迁移时残留的同名重复表要删掉。
- 「本篇要点」与「思考笔记」都放在小节开头：先要点，再笔记，再正文。

## 思考笔记

每个小节恰好有一个 `.thinking-note` 面板，位置固定在小节开头（本篇要点之后、正文之前）。原本落在子小节里的思考笔记上移并合并进小节的面板；没有思考笔记的小节要补写一条。

面板内的标题统一写「思考笔记」（迁移前混着「要点」「提示」三种写法）。面板样式来自 `css/2026.css`。

## 结尾小节

每篇最后一节固定为「总结」，结构固定为四小节：

```
h2  篇.段 总结
  h3  篇.段.1 一句话总结    —— thinking-note，给出本篇的落点与边界
  h3  篇.段.2 本篇结论      —— ol.oc-points，3–5 条，逐条对应前面各段
  h3  篇.段.3 下一篇        —— 指向下一篇讲什么、接口在哪
  h3  篇.段.4 相关阅读      —— 指向系列内其它篇目的锚点
```

原来的「阅读路径 + FAQ + 总结」三段式（阅读路径 / 常见问题 / 一句话总结 / 相关阅读）已去掉前两段：阅读路径按读者类型分叉，与正文目录重复；FAQ 的内容多在正文对应小节已经讲过。删掉后只留结论和横向链接。2026-11-08 又把结尾从两小节扩成四小节：结尾是「总—分—总」里的第三次「总」，只留一句话不够用。

## 正文词汇

正文只用博客自己的词汇，不带源站的设计系统：

| 用途 | 写法 |
| --- | --- |
| 导语 | `<p class="oc-lead">` |
| 本篇要点 | `<div class="oc-keypoint">` + `<h3>` |
| 思考笔记 | `<div class="thinking-note">` + `<h3>`（样式来自 `css/2026.css`） |
| 引导思考表 | `<table class="guide-card collapsed">`（样式来自 `css/2026.css`） |
| 步骤 | `<div class="oc-step">` + `<p class="oc-step-num">` |
| 带标题小节 | `<div class="oc-sub">` + `<p class="oc-sub-title">` |
| 指标行 | `<p class="oc-metric">` |
| 标签 | `<span class="oc-chip">` |
| 数据表 | 普通 `<table>`，不加私有类 |
| 代码块 | 普通 `<pre>`，源码内的高亮用 `.key` / `.str` / `.comment` 等内联类 |

## 图示规则

本系列共有 24 张 Mermaid 图示，全部带题注（`图 X.Y · 说明`），题注随正文一并维护。2026-12-13 重写时从 155 张压到 24 张：原来的图示大量重复、编号跨篇串位，很多只是给列表配图；重写后每篇保留 1–4 张承担结构或时序的图，其余用段落和表格表达。

- 图示写 `<figure><div class="mermaid">…</div><figcaption>…</figcaption></figure>`，不要用 `<pre class="mermaid">`。
- **图示源码是文本，不是标记**：节点标签里的 `<br/>`、`<b>` 必须转义成 `&lt;br/&gt;`、`&lt;b&gt;` 再写进页面。直接写尖括号，浏览器会把它当元素吃掉，渲染器读到的源码里换行和加粗就没了——标签会连成一长串。
- Mermaid 源码是语法，不是中文散文：源码里的 `:` `,` `(` `)` 保持半角，不要做全角标点转换。
- 图示宽度按栏目宽定：缩到一半以上就等比缩到栏宽，能一眼看全；再宽的保持自然尺寸，容器横向滚动，并给出「图比正文宽」的提示。
- 宽图的滚动条常驻可见，鼠标竖向滚轮悬停在图上会转为横向平移；点击图示放大后，弹窗按自然尺寸显示，同样可横向滚动。
- 图内文字不能被裁切；若 `foreignObject` 装不下文字，先改图，不靠 CSS 缩放补救。
- Mermaid 运行时（554 KB）按需加载：图示接近视口时才下载并绘制，图示源码始终留在 HTML 里。未渲染时显示占位框，不显示源码。

### 长链图示改写（2026-11-08）

「缩到一半以上就等比缩到栏宽」这条规则只对宽度适中的图示有效。模块 02 的「智能体 5 层状态机」原是一条 `flowchart LR` 长链，11 个状态加 4 个分支节点自然宽度 2084px，是正文栏宽（836px）的 2.5 倍；按规则缩到 40% 已经读不清，只能保持自然尺寸横向滚动，读者在正文里永远看不到完整链路。

改法是把它重画成三段式纵向图，而不是缩小：

```
flowchart TD
  subgraph QUEUE["排队"]      # session lane → global lane
  subgraph EXEC["一次执行"]    # attempt → subscribe → wait compaction → finalize
  subgraph ERR["错误处理"]     # error? →(yes) rotate profile → compact → fallback
                               # error? →(no) 完成
  QUEUE --> EXEC
  EXEC --> ERR
  FB --> AT
```

自然宽度降到 776px，小于栏宽，缩放规则直接按原尺寸绘制，图示在正文里完整可见。分段还顺带把「排队 / 一次执行 / 错误处理」三段流程显式标出来，与图下的状态表对照。

两条写图示的坑：

- subgraph 里的 `direction LR` 只在**该段没有任何跨段节点级连线**时才生效。一旦某个节点连到段外的节点，方向会被重置成父级方向，整段退化成竖排。所以跨段一律用 cluster 级连线（`QUEUE --> EXEC`），段内保持节点级连线。
- 本篇页面的 Mermaid 源码里 `>` 一律转义：`-->` 写成 `--&gt;`，节点标签里的 `<br/>` 写成 `&lt;br/&gt;`。改源码时漏掉转义会让浏览器把源码当标记吃掉。

## 页面样式

- 页面加载 `css/2026.css`（引导思考表、思考笔记、Mermaid 层）、`css/portal.css`、`css/article.css`、`css/openclaw.css`，顺序与其它文章页一致。
- 专用样式：`css/openclaw.css` 只承载本系列特有的部分（导语、卡片、步骤、指标行、代码高亮），正文排版交给 `css/article.css`。
- 正文容器类名 `.openclaw-body`，规则以 `body.personal-article .openclaw-body` 为前缀，避免与 `body.personal-article .post-body` 的规则冲突。
- 页面壳与 Claude Code 系列一致：`post-body` / `article-toc-aside` / `reading-toc` / `article-pager` / `article-series-return`。

## 目录与正文基准

- 目录收录全部 h2 与 h3，链接数量必须与 `docs/article-manifest.json` 中该篇的 `headings` 计数一致；h4 与其它未收录的标题标 `data-toc-skip`。
- 改完正文后运行 `node scripts/update-manifest.cjs --write` 更新基准，再跑 `node scripts/verify-articles.cjs`。

## 全系列重构（2026-11-08）

十篇原本是「导语 → 引导表 → 平铺的编号小节 → 总结」的结构：每篇 12–21 个一级小节直接摊开，读者看不出哪些小节在回答同一类问题；侧栏目录 28–63 条，越靠后越难用。这次统一改成「总—分—总」。

**每篇的结构变化**

- 开篇加「本篇全景」三件套：`.oc-keypoint` 给出 3–5 句结论（总），`.oc-overview` 表给出「本篇回答 / 核心机制 / 关键数字 / 读完能做什么」，`.oc-cards` 给出分段路线图。
- 正文按 3–5 段分组，段标题升为 h2（`seg-N`），原一级小节降为 h3（`sec-N.K`），原二级小节降为 h4 且去掉编号，原三级小节降为 h5。编号从两级变三级，读者看到的层级和段结构一致。
- 每段前插入 `.oc-part-lead` 段标，一行说明这一段回答什么问题。
- 每个小节恰好一个思考笔记，位置固定在小节开头；原本散在子小节里的 55 条上移并合并进所属小节，另有 80 条为缺笔记的小节补写。
- 结尾从两小节扩成四小节：一句话总结 → 本篇结论（3–5 条）→ 下一篇 → 相关阅读。
- 侧栏目录从 28–63 条收到 18–29 条：段为 level-2，小节为 level-3，链接数与 manifest 的 `headings` 计数一致。

**顺带修掉的迁移遗留**

- 十篇正文各有一份重复的引导思考表（`.guide-card` 之外还留着同名无 class 的表），读者会看到两遍。
- 43 个「本篇要点」块的外层 div 丢了 `oc-keypoint` 类，一直是裸 div，没套上设计好的要点面板。

**标题**

十篇正式名统一成「主题——具体内容」两段式：OpenClaw 是什么——概览与心智模型、核心架构——三原则如何落地、消息通道——适配器协议与统一信封、模型与运行时——Provider 与 Runtime 适配、会话与状态——生命周期与状态管理、工具与钩子——执行与拦截机制、端到端流程——一条消息的完整旅程、性能与延迟——基线与耗时分布、错误与降级——失败分类与恢复策略、源码导览——目录树与阅读顺序。标题同步到专题页、归档页、搜索索引、订阅文件与正文基准。

**交叉引用**

篇章编号变了，跨篇引用一并更新：模块 02 → 01 的三原则链接改指 `#sec-1.2`，模块 03/05/06 → 02 的信任模型改指 `#sec-4.1`，模块 04 → 02 的四层架构改指 `#sec-2.1`；正文里「本模块 2.2 原则一」这类自引用同步改成新编号，「相关阅读」标签里残留的旧编号（`02.4 · 架构`、`06.2 · 钩子` 等）一并清掉。

正文基准同步重算。

## 全系列重写（2026-12-13）

十篇在 2026-11-08 做过一次结构迁移，但内容仍是多个子篇的拼接：同一篇里出现两份「本篇要点」、图示编号从别的篇章串进来（`图 4.3`、`图 8.2`）、路由与会话材料混进通道篇、`apps/gateway/src/` 与 `src/` 两种路径口径并存。这次不是润色，是按真实源码重写正文。

**结构**

- 每篇统一为四段正文加一段总结：定位与边界、核心链路、关键设计、工程启发（部分篇目按主题换成对应四段），最后是「一句话总结 / 本篇结论 / 下一篇 / 相关阅读」。
- 正文以完整段落为主，列表只用于步骤和优缺点对比；每段一个小节级「本篇要点」，不再每个 h3 都重复一遍要点，每个 h3 一个「思考笔记」，笔记写具体代码观察，不重复段落结论。
- 每篇结尾加一个开放问题，指向读者自己的系统经验，不再用「下一篇预告」收尾。
- 每篇 21–22 个目录锚点（5 个 h2 + 16–17 个 h3），TOC 由脚本按正文 h2/h3 重新生成，与 `docs/article-manifest.json` 的 `headings` 一致。

**按源码纠正的事实**

- 运行时不是「5 种 Runtime（single-shot / loop / streaming / parallel / hybrid）」，而是三条执行路径：内嵌 `pi`（`runEmbeddedPiAgent()` / `runEmbeddedAttempt()`）、插件注册的 harness（如 `codex`、`claude-cli`）、ACP 外部 Agent；选择入口是 `selectAgentHarness()`。
- 沙箱不是 `none / process / container / vm` 四档，而是 `mode`（off / non-main / all）+ `backend`（docker / ssh）+ `workspaceAccess`（none / ro / rw）+ `scope`（session / agent / shared）的组合。
- 网关路径统一为 `src/gateway/server.impl.ts`、`src/gateway/server-methods.ts`，不再出现 `apps/gateway/src/`。
- 仓库结构按真实快照描述：`src/` 内核、`extensions/` 一百多个能力目录、`skills/` 五十多个 Markdown 技能、`apps/` 五个原生外壳、`packages/` 三个对外 SDK；不再写「12 个共享库」。
- 工具审批改为真实字段：`security`（deny / allowlist / full）、`ask`（off / on-miss / always）、`target`（auto / sandbox / gateway / node）、决策（allow-once / allow-always / deny）。
- 钩子按 `src/plugins/hook-types.ts` 的真实名称与分组描述，不再使用不存在的 `src/hooks/chain.ts`。

**砍掉的内容**

- 通道篇删掉路由与会话生命周期（归第 5 篇），只保留通道插件、归一化、账号隔离与出站。
- 会话篇删掉整段记忆子系统与「8 层 Prompt 栈」，改为系统提示组装、上下文守卫、压缩与重置。
- 架构篇删掉重复的「四层架构 / 5 层状态机 / 三张重复时序图」，改为启动、入站、执行三段调用链。
- 性能篇保留一组单机基线，但标明场景与边界，不再把示例数字写成官方 benchmark。
- 失败篇删掉虚构的 `openclaw_*` Prometheus 指标，改为结构化日志、运行 ID 与自建告警建议。

**图示与索引**

- Mermaid 从 155 张压到 24 张；图内箭头与 `<br/>` 全部转义，`scripts/verify-links.cjs` 通过。
- 重写后正文合计约 9.1 万字，不再有跨篇重复的表格和编号。
- 首页「思考的边角」中指向 `openclaw-06-tools-hooks/#sec-2.6` 的摘记链接改指 `#sec-2.3`（结果回填与清理）。
- `docs/article-manifest.json` 本次只重算了十篇 OpenClaw 的 `bodyHash` / `bodyLength` / `headings`；工作区里 Claude Code 与 DeepSeek Harness 系列的行由并行改动带入，未纳入本次核对。

**验证**

```bash
node scripts/verify-links.cjs     # OpenClaw 相关链接与锚点全部有效
node scripts/update-manifest.cjs  # OpenClaw 十篇不再出现在变更列表里
```

十篇 OpenClaw 的正文哈希单独核对全部通过。整站 `verify-links.cjs` 与 `verify-articles.cjs` 当前会被并行进行的 Claude Code / DeepSeek Harness 改写挡住（例如首页指向 `claude-code-25-philosophy` 的旧锚点），不属于本次范围。

## 去掉开篇「本篇全景」（2026-12-13）

十篇开篇的「本篇全景」三件套——`.oc-keypoint` 的三段结论、`.oc-overview` 的「本篇回答 / 核心机制 / 关键结构 / 读完能做什么」表、`.oc-cards` 的分段路线图——全部删除。它与上一篇的「引导思考表」都在正文第一段前讲同一件事，两张表内容互相重复，分段路线图又和侧栏目录、段标重复一遍。开篇现在只剩导语段与引导思考表，正文直接从第一段的 h2 开始。

删除后各篇 CSS 类 `oc-overview` / `oc-cards` 在 OpenClaw 页面里不再出现（`css/openclaw.css` 中的对应规则与 `css/agent-design.css` 共用，保留未动）。十篇 `headings` 计数不变（被删的 h3 没有 id），`docs/article-manifest.json` 只重算了这十篇的 `bodyHash` / `bodyLength`。

# AI 智能体系统设计手记 · 生成规范

本目录是「AI 智能体系统设计手记」专题的文章页生成器（21 篇：01 方法论总纲 + 02 通用架构总纲 + 03 架构模式与技术选型总纲 + 04–21 场景篇）。每篇只有一份源稿：

- **源稿**：`docs/agent-design-source/<source>.md`，front matter 一行 `desc:`，随后是引用块写的引言，以及 `##` / `###` / `####` 三级标题的正文。

生成：`node scripts/agent-design/build.cjs <篇号>` → `<发布日期>/agent-design-<篇号>-<slug>/index.html`（发布日期由 `series.cjs` 逐篇登记）。

写作规范、禁用词与四段推演链见 `docs/agent-design-writing-spec.md`；系列说明见 `docs/agent-design-series.md`。

## 文件

| 文件 | 作用 |
| --- | --- |
| `md.cjs` | Markdown → HTML（表格、代码块、引用、列表、粗体、行内代码、`<a>` 锚点、```mermaid 图块与 SVG 插图） |
| `series.cjs` | 专题总表：博客篇号 ↔ 源稿文件 ↔ 标题 ↔ URL |
| `build.cjs` | 生成器：解析 front matter / 引言 / 标题，自动补编号与锚点，套文章页外壳 |
| `check.cjs` | 结构自检 |
| `audit-prose.cjs` | 正文体检：AI 味、同篇重复、跨篇重复、段首同构 |
| `audit-links.cjs` | 锚点体检：正文里的 `#…` 链接是否都能落到本页真实 id 上 |
| `integrate.cjs` | 全站接线：专题页、归档页、首页、搜索索引、订阅文件、正文基准 |

## 源稿格式

```md
---
desc: 一句 meta description，进搜索索引与订阅摘要
---

> 引言第一段
>
> 引言第二段

## 段的标题（不带编号）
### 小节的标题（不带编号）
正文、表格、代码块。

#### 子小节（不进目录，可省略）
...

## 第二段
...

## 第三段
...

## 总结：某标题

收束段落。

> 结尾的 CTA 提问？
```

- 第一个 `##` 之前的引用块是引言，生成时渲染为 `<div class="oc-lead">`，第一段前加「引言」标签。
- `##` 自动编号为「篇.段」（如 `1.1`），`###` 自动编号为「篇.段.节」（如 `1.1.1`）；标题文字里不要自己写编号。
- 每篇恰好四个 `##`，最后一段标题含「总结」或「结语」；正文末尾要有一个带问号的引用块。

第 01 篇方法论总纲（`series.cjs` 里 `numbering: 'source'`、`segments: 17`）有两处不同：标题按源稿原样输出（「一、Agent 系统设计的本质」「3.1 从业务问题出发，而不是从技术出发」），不补编号；引言引用块之后、第一个 `##` 之前的普通内容渲染成开篇总述，两张总图放在那里。第 02 篇通用架构总纲（`segments: 27`）与第 03 篇架构模式与技术选型总纲（`segments: 10`）同此例。
- `md.cjs` 会转义所有 HTML，只放行 `<a>` 标签。不要写内联 HTML；`<` `>` 在正文里由生成器转义。
- 插图写成独立一行的 `![图注](figs/01-xxx.svg)`，文件放在 `images/agent-design/01-xxx.svg`；Mermaid 用 ```` ```mermaid ```` 代码块，页面加载 `js/article-diagrams.js` 渲染。SVG 可用 `node scripts/agent-design/check-svg.cjs` 做几何体检，另用 `xmllint --noout` 检查 XML 合法性。
- 图示数量按内容决定，不设固定配额：每篇一张总览图，核心机制的每一步至少一张专属图；静态结构用 SVG，时序、状态、循环与判定树用 Mermaid；工程段只在有独立机制时补图。不要用 SVG 和 Mermaid 重复画同一内容，合并步骤的图要拆开，图注与图内标题、所在小节一致。

## 锚点 id

| 层级 | 锚点 | 例 |
| --- | --- | --- |
| 段（h2） | `seg-<段号>` | `seg-3` |
| 小节（h3） | `sec-<段号>.<段内小节序号>` | 第 3 段第 2 个小节 → `sec-3.2` |
| 子小节（h4） | `sec-<段号>.<段内小节序号>.<子小节序号>` | `sec-3.2.1` |

改完正文重新生成后跑 `node scripts/agent-design/audit-links.cjs` 核对锚点。

## 验证

```bash
node scripts/agent-design/build.cjs 03       # 生成
node scripts/agent-design/check.cjs 03       # 结构自检，必须通过
node scripts/agent-design/audit-prose.cjs 03 # 正文体检
node scripts/agent-design/audit-links.cjs 03 # 锚点体检
```

`check.cjs` 管结构（目录条数、四段结构、引言块、CTA 引用块、旧面板残留、无序列表组数），`audit-prose.cjs` 管 AI 味与跨篇重复，`audit-links.cjs` 管锚点。三个都过才算这一篇做完。

浏览器看一眼（本地服务 `python3 -m http.server 4000 --bind 127.0.0.1`）：

- 1440px 与 390px 都无横向溢出。
- 篇首的引言面板渲染正常。
- 表格在 390px 下不撑破版面。
- 侧栏目录点得动，条目数与正文 h2/h3 数一致。

## 全站接线（主会话做）

```bash
node scripts/agent-design/integrate.cjs      # 接线（可重复执行，不会重复插入）
node scripts/update-manifest.cjs --write     # 重算正文哈希与篇数
node scripts/verify-articles.cjs             # 全站正文基准
node scripts/verify-links.cjs                # 全站站内链接与锚点
```

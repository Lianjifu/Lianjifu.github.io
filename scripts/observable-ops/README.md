# 智能系统运维产品设计手记 · 生成规范

本目录是「智能系统运维产品设计手记」专题的文章页生成器。每篇只有一份源稿：

- **源稿**：`docs/observable-ops-source/<source>.md`，front matter 一行 `desc:`，随后是引用块写的引言，以及 `##` / `###` / `####` 三级标题的正文。

生成：`node scripts/observable-ops/build.cjs <篇号>` → `2026/06/13/observable-ops-<source>/index.html`（发布日期由 `series.cjs` 统一登记）。

写作规范、禁用词与五段推演链见 `docs/observable-ops-writing-spec.md`；系列说明见 `docs/observable-ops-series.md`。

## 文件

| 文件 | 作用 |
| --- | --- |
| `md.cjs` | Markdown → HTML（表格、代码块、引用、列表、粗体、行内代码、`<a>` 锚点） |
| `series.cjs` | 专题总表：博客篇号 ↔ 源稿文件 ↔ 标题 ↔ URL |
| `build.cjs` | 生成器：解析 front matter / 引言 / 标题，自动补编号与锚点，套文章页外壳 |
| `check.cjs` | 结构自检 |
| `audit-prose.cjs` | 正文体检：AI 味、同篇重复、跨篇重复、段首同构 |
| `audit-links.cjs` | 锚点体检：正文里的 `#…` 链接是否都能落到本页真实 id 上 |

## 源稿格式

```md
---
desc: 一句 meta description
---

> 引言第一段
>
> 引言第二段

## 痛点与现场
### 小节的标题（不带编号）
正文、表格、代码块。

#### 子小节（不进目录，可省略）
...

## 核心架构设计
...

## 关键机制拆解
...

## 工程落地与反思
...

## 总结：某标题

收束段落。

> 结尾的 CTA 提问？
```

- 第一个 `##` 之前的引用块是引言，生成时渲染为 `<div class="oc-lead">`，第一段前加「引言」标签。
- `##` 自动编号为 `1.` `2.` …；`###` 自动编号为 `1.1`；`####` 不进目录。
- 每篇恰好五个 `##`，标题依次要落在痛点 / 架构 / 机制 / 落地 / 总结五个环节；正文末尾要有一个带问号的引用块。
- `md.cjs` 会转义所有 HTML，只放行 `<a>` 标签。不要写内联 HTML、链接或 Mermaid。

## 锚点 id

| 层级 | 锚点 | 例 |
| --- | --- | --- |
| 段（h2） | `seg-<段号>` | `seg-3` |
| 小节（h3） | `sec-<段号>.<段内小节序号>` | 第 3 段第 2 个小节 → `sec-3.2` |
| 子小节（h4） | `sec-<段号>.<段内小节序号>.<子小节序号>` | `sec-3.2.1` |

改完正文重新生成后跑 `node scripts/observable-ops/audit-links.cjs` 核对锚点。

## 验证

```bash
node scripts/observable-ops/build.cjs 04       # 生成
node scripts/observable-ops/check.cjs 04       # 结构自检，必须通过
node scripts/observable-ops/audit-prose.cjs 04 # 正文体检
node scripts/observable-ops/audit-links.cjs    # 锚点体检
```

`check.cjs` 管结构（目录条数、五段结构、引言块、CTA 引用块、旧模板残留、列表 / 表格上限、字数），`audit-prose.cjs` 管 AI 味与跨篇重复，`audit-links.cjs` 管锚点。三个都过才算这一篇做完。

## 全站接线

正文改完后：

```bash
node scripts/update-manifest.cjs --write     # 重算正文哈希与篇数
node scripts/verify-articles.cjs             # 全站正文基准
node scripts/verify-links.cjs                # 全站站内链接与锚点
```

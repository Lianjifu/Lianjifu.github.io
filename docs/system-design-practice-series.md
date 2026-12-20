# 系统设计实战手记 · 系列文档

## 这个系列是什么

二十五篇，每篇独立成篇，分成两类文体：

| 文体 | 篇数 | 全站编号 | 回答什么 |
| --- | ---: | --- | --- |
| 系统设计方法论（`type: method`） | 3 | 01–03 | 澄清边界、定主链路、拆解模块、攻克难点、估算规模的五步设计顺序、六类方法论按业务场景的选择与组合、CAP 与 BASE 的一致性谱系 |
| 独立系统设计（`type: design`） | 22 | 04–25 | 每篇设计一个系统：从题目边界、容量账、架构链路、数据接口、取舍兜底到演进验收 |

五个主题分组只作导航，不表示阅读前置关系：

| 分组 | 篇数 | 全站编号 | 内容 |
| --- | ---: | --- | --- |
| 系统设计方法论 | 3 | 01–03 | 五步做完一道陌生系统题、不同业务场景怎么选方法论、用 CAP 与 BASE 定一致性档位 |
| 业务系统设计 | 8 | 04–11 | News Feed、秒杀与订票、用户系统、网站与 API、优惠券、评论、广告事件聚合、推荐系统 |
| 存储与计算系统 | 7 | 12–18 | 关系存储引擎（InnoDB 参照）、分库分表、GFS、Bigtable、MapReduce、Twitter 搜索、协同编辑 |
| 实时与多媒体 | 4 | 19–22 | 聊天系统、国际象棋对战、视频流媒体、LBS |
| AI 平台与基础设施 | 3 | 23–25 | 模型推理服务、AI 网关、Prompt Playground |

12–18 采用独立系统设计题的写法：先给需求、边界、容量与冲突，再把 MySQL/InnoDB、GFS、Bigtable、MapReduce、Twitter Search、OT/CRDT 当作参照实现对照，不再写成「业务题默认掉的前提」。

## 两类文体结构

### 方法论篇（01–03）

```text
引言（引用块，2–3 段）          从一次评审、事故或误会切入
  ↓
## 现场与误区：…              问题现场与常见误读
## 方法本体：…                定义、边界、输入输出与适用前提
## 操作步骤：…                可照做的步骤、表格与模板
## 完整走一遍：…              用一道题或事故演示全流程
## 误用与失效前提：…          常见误用与前提失效后的调整
## 一页纸速查                  压成一页表或清单，结尾留开放问题引用块
```

### 独立系统设计篇（04–25）

```text
引言（引用块，2–3 段）          事故、场景或题目本身的核心矛盾
  ↓
## 业务场景与边界：…          业务目标、规模、SLO、非目标、硬约束、不可逆决策
## 核心矛盾与容量：…          放大项、公式、数量级推导、朴素方案为何失效
## 系统架构与链路：…          主架构图、读写链路、同步/异步边界、时序
## 数据模型与接口：…          事实源、数据模型、存储/索引/分片、API 契约、一致性
## 方案取舍与兜底：…          候选对比与否决理由、失败矩阵、降级、护栏
## 演进路线与验收：…          涨十倍先坏哪里、阈值、指标、灰度压测、一页纸速查
```

两类的共同约束：

- 恰好六个 `##`，标题不写编号；构建时自动补 `1.`，`###` 自动补 `1.1`，每篇从 1 重新编号。
- `###` 小节 8–26 个（建议 12–20 个），不使用 `#`。
- 每篇独立自足：不写「第 NN 篇」「第 NN 章」这类跨篇引用，不放同系列篇目链接，不出现「原书」「系统设计知识点总纲」「本章」；篇内需要指回前面内容时用「见「小节标题」」。
- 图示按内容配置，不设固定数量：每篇至少一张总览图，核心链路每一步配专属图；静态结构、数据模型、容量账等用 SVG，时序、状态、循环与判定树用 Mermaid，不重复表达同一内容。Mermaid 不写 `style`、`classDef`、`class`、`click`。
- 正文去空白约 5,500–18,000 字（建议 8,000–13,000 字），表格至少 2 行。
- 每篇结尾留一个落到本题取舍上的开放问题引用块。

完整写作规范见 [system-design-practice-writing-spec.md](system-design-practice-writing-spec.md)。

## 标题口径

标题在 `scripts/system-design-practice/series.cjs` 的 `TABLE` 里，是唯一事实源。标题沿用既有的「系统名 + 一到两个技术名」写法，8–14 字，专有名词保留原样（`GFS`、`Bigtable`、`MapReduce`、`CAP`、`LBS`、`ABR`、`MVCC`、`LSM-Tree`、`CRDT`）。改标题不动 slug 与 URL，老链接不会断；搜索索引、订阅文件、正文基准里的标题由 `series.cjs` 派生。

## 源稿

源稿在 `docs/system-design-practice-source/<NN>-<slug>.md`，是干净的 Markdown：

```md
---
title: 设计 News Feed 的推拉模型
desc: 一句完整的摘要
type: design
---

> 引言第一段
>
> 引言第二段

## 业务场景与边界：1 亿 DAU 的信息流

### 系统要解决的三个问题

正文段落、表格、代码块、引用、列表、粗体、行内代码，以及 ` ```mermaid ` 图块。
```

- front matter 必填 `title`、`desc`、`type`（`method` 或 `design`）。
- 不写 Markdown 链接与内联 HTML；SVG 插图写成独立一行 `![图注](figs/xx.svg)`，文件放在 `images/system-design-practice/`；Mermaid 用 ` ```mermaid ` 代码块，由 `md.cjs` 渲染成 `<div class="mermaid">`，页面由 `js/article-diagrams.js` 绘制。
- 引言直接写在源稿里，不再单独维护 `leads.cjs`，也不再保留从外部总纲导入的脚本。
- 修改正文后先跑 `build.cjs` 重建页面，再 `update-manifest.cjs --write` 更新基准。

## 生成流水线

| 文件 | 作用 |
| --- | --- |
| `docs/system-design-practice-source/*.md` | 25 篇源稿（front matter + 引言 + 六段正文） |
| `scripts/system-design-practice/series.cjs` | 专题总表：篇号 ↔ 标题 ↔ slug ↔ 分组 ↔ 日期 |
| `scripts/system-design-practice/md.cjs` | Markdown → HTML，支持表格、代码块、引用、列表、粗体、行内代码与 Mermaid |
| `scripts/system-design-practice/build.cjs` | 解析 `##`/`###`，按篇内顺序编号、生成锚点与目录、套全站文章页外壳 |
| `scripts/system-design-practice/check.cjs` | 结构体检：两类文体六段前缀、图示、篇幅、锚点、目录、独立成篇与页面外壳；图示不设固定数量 |
| `scripts/system-design-practice/check-svg.cjs` | SVG 插图几何体检：文本超出画布/方框、同行重叠、线段或方框跑出画布 |
| `scripts/system-design-practice/audit-figures.cjs` | 图示审计：按六段统计 SVG/Mermaid，提示图集中在末章、同节双图与图注重复 |
| `scripts/system-design-practice/audit-prose.cjs` | 正文体检：AI 味、同篇重复、跨篇重复与段首同构 |
| `scripts/system-design-practice/integrate.cjs` | 接进全站：专题页、博客面板、首页、归档、探索其他专题 |
| `scripts/system-design-practice/integrate-index.cjs` | 索引与订阅：search.xml、atom.xml、正文基准与期望篇数 |
| `scripts/system-design-practice/verify-browser.js` | Playwright 检查：25 页所有 SVG 加载、Mermaid 全部绘制，1440px 与 390px 无横向溢出 |

```bash
node scripts/system-design-practice/build.cjs          # 从源稿生成 25 篇文章页
node scripts/system-design-practice/build.cjs 04       # 只重生成第 04 篇
node scripts/system-design-practice/check.cjs          # 结构体检（可传篇号：check.cjs 04）
node scripts/system-design-practice/audit-prose.cjs    # 正文体检（可传篇号）
node scripts/system-design-practice/check-svg.cjs      # SVG 几何体检
node scripts/system-design-practice/audit-figures.cjs  # 图示分布与图注审计
node scripts/system-design-practice/integrate.cjs      # 接进全站
node scripts/update-manifest.cjs --write               # 改正文后重算基准
node scripts/verify-articles.cjs
node scripts/verify-links.cjs
node scripts/verify-projects.cjs
```

`integrate.cjs` 幂等，重复跑不会重复插入；改专题名或顺序时先改 `scripts/series-catalog.cjs`，再跑各专题 integrate 脚本，然后用 `node scripts/verify-series-order.js` 核对首页专题卡、博客面板、归档品类链接与阅读路径、专题页「探索其他专题」四处一致。

## 页面样式

- 正文：`css/system-design-practice-series.css`——首行缩进、章首导读条、代码与表格、Mermaid 图示浅底与移动端可滚动。主色青蓝 `#2f8ea8`。
- 专题入口页：`css/system-design-practice-index.css`——只覆盖内容色，布局与其它专题同构。

## 写这一组时的边界

- **每篇独立自足**：需要用到别处讲过的原理、判据、分类或步骤时，在本篇就地写清楚，不写「见第 NN 篇」，也不放同系列篇目链接；前一篇的结论可以当题目背景，但不得依赖读者去读另一篇。
- 12–18 以真实系统作参照实现，正文先立设计题（需求、容量、矛盾），再对照参照系统的取舍，不写「底座」「默认前提」这类课程叙事。
- 数字要能讲推导过程，估算公式写出来，不编造旧稿没有的具体数字；演进段给量化阈值，不写「持续优化」。
- 每组的分组描述只讲这一组写什么，不宣称前置关系。
- 改文风时对照 [system-design-practice-writing-spec.md](system-design-practice-writing-spec.md)，并用 `audit-prose.cjs` 检查禁用语、同篇重复与跨篇重复。

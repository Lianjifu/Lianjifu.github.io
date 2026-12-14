# 智能系统运维产品设计手记 · 系列文档

> 状态：持续维护 · 已发布 27 篇（业务流程 11 + 功能逻辑 11 + 参考资料 5）
> 专题页：`/categories/observable-ops/`

## 系列定位

本系列拆解智能系统运维（Observable Ops）从可观测到自动执行的完整链路：拓扑建模 → 数据融合 → 智能感知 → 认知网络 → 故障分析 → 根因定位 → 影响分析 → 智能决策 → 自动执行 → 知识演化。

它回答的不是「AIOps 平台有哪些功能」，而是「**一次告警风暴从产生到收口，系统要经过哪些层、每层怎么判断、错了在哪一层兜住**」：运维现场的痛点是什么、核心架构怎么拆、关键机制怎么转、工程上要付什么代价。

## 篇目骨架

```text
第一部分 · 业务流程（业务 01–11）
  01 产品概述 → 02 拓扑建模 → 03 数据融合 → 04 智能感知 → 05 认知网络
  → 06 故障分析 → 07 根因定位 → 08 影响分析 → 09 智能决策 → 10 自动执行 → 11 知识演化

第二部分 · 功能逻辑（模块 01–11）
  01 模块架构 → 02 拓扑建模 → 03 数据融合 → 04 智能感知 → 05 认知网络
  → 06 故障诊断 → 07 根因分析 → 08 影响分析 → 09 智能决策 → 10 自动执行 → 11 知识演化

第三部分 · 参考资料（参考 01–05）
  01 基础理论 → 02 根因推理 → 03 知识图谱 → 04 SRE Agent → 05 评估框架
```

2026-12 全系列重构为叙事体，二十七篇共用同一条推演链，章节名由每篇自己定：

```text
引言（.oc-lead 引用块，2–3 段）   传统运维或 AIOps 落地的核心痛点与工程矛盾
  ↓
## 1  痛点与现场       一次具体故障或值班现场，把量级、约束与矛盾摊开
  ↓
## 2  核心架构设计     整体架构 / 模型怎么拆、为什么这样分层分区、边界与不可逆决策
  ↓
## 3  关键机制拆解     3–6 个 H3，每个 H3 拆一个机制：输入、判断、状态、副作用、失败分支
  ↓
## 4  工程落地与反思   护栏放在哪一层、延迟与降级、容量与成本、扩容先坏什么、代价与边界
  ↓
## 5  总结             提炼架构设计哲学与核心价值；结尾留一个具体的开放问题（CTA）
```

- 每篇恰好五个 H2，标题不带编号，生成时自动补 `1.` 与 `1.1`；H4 不进目录。
- 旧的「痛点问题 / 业务目标 / 关键能力 / 核心技术 / 用户体验 / 系统质量 / 特性运营 / 本章小结」模板全部移除，`check.cjs` 会把它们当作错误报出来。
- 结尾必须有一个带问号的引用块作为 CTA，引导交流 AIOps 落地经验或智能运维架构设计心得。
- 写作规范（去 AI 味词汇表、格式、篇幅、必须写到的事）见 [observable-ops-writing-spec.md](observable-ops-writing-spec.md)。

## 源稿与生成

源稿在 `docs/observable-ops-source/<source>.md`，是干净的 Markdown：

- 开头 front matter 只有一行 `desc:`（页面 meta description 用）；
- 第一个 `##` 之前是 `>` 引用块写的引言（生成时渲染为 `.oc-lead`，第一段带「引言」标签）；
- 正文用 `##` / `###` / `####` 三级标题，不写编号；
- 表格、代码块、引用块、粗体、行内代码由 `scripts/observable-ops/md.cjs` 渲染。

二十七篇由 `scripts/observable-ops/` 生成，不手工写 HTML：

| 文件 | 作用 |
| --- | --- |
| `docs/observable-ops-source/<source>.md` | 每篇正文源稿（front matter + 引言 + 五段正文） |
| `scripts/observable-ops/series.cjs` | 专题总表：博客篇号 ↔ 源稿文件 ↔ 标题 ↔ URL |
| `scripts/observable-ops/md.cjs` | Markdown → HTML（表格、代码块、引用、列表、行内代码） |
| `scripts/observable-ops/build.cjs` | 生成整页：补标题编号与锚点、拼目录、套文章页外壳 |
| `scripts/observable-ops/check.cjs` | 结构自检：目录条数、五段结构、引言、CTA、列表、表格与字数 |
| `scripts/observable-ops/audit-prose.cjs` | 正文体检：AI 味表达、同篇重复、跨篇重复、段首同构 |
| `scripts/observable-ops/audit-links.cjs` | 锚点体检：正文里的 `#…` 链接是否都落到真实 id 上 |

```bash
node scripts/observable-ops/build.cjs 04       # 生成
node scripts/observable-ops/check.cjs 04       # 结构自检
node scripts/observable-ops/audit-prose.cjs 04 # 正文体检
node scripts/observable-ops/audit-links.cjs    # 锚点体检
```

全量验证：

```bash
node scripts/observable-ops/check.cjs --all
node scripts/observable-ops/audit-prose.cjs
node scripts/observable-ops/audit-links.cjs
node scripts/update-manifest.cjs --write
node scripts/verify-articles.cjs
node scripts/verify-links.cjs
```

## 页面样式

- 页面加载 `css/2026.css`、`css/portal.css`、`css/article.css`、`css/ops-series.css`，顺序与其它文章页一致。
- 正文容器仍是 `.post-body`，`data-series="observable-ops"`；引言面板 `.oc-lead` 的样式加在 `css/ops-series.css`，改样式后同步把页面里的 `?v=` 加一。
- 页面壳与其它文章页一致：`post-body` / `article-toc-aside` / `reading-toc` / `article-pager` / `article-series-return`。

## 目录与正文基准

- 目录收录全部 h2 与 h3，链接数量必须与 `docs/article-manifest.json` 中该篇的 `headings` 计数一致；h4 标 `data-toc-skip`。
- 改完正文后运行 `node scripts/update-manifest.cjs --write` 更新基准，再跑 `node scripts/verify-articles.cjs`。

## 术语口径

- 可观测性三支柱：Metrics（指标）、Logs（日志）、Traces（追踪）；事件（Events）单独算一类输入。
- 「感知」负责发现异常与压缩告警，「认知」负责用知识图谱补全语义，「研判」负责分类、定级、给假设，「决策」负责选动作，「执行」负责跑剧本，「知识演化」负责把处置结果回流成可复用的规则与案例。
- 「根因分析 / 根因定位」在业务篇用「根因定位」，在模块篇与参考篇保留原稿的「根因分析」；不要在同一篇里混用。
- 「告警收敛」指减少告警条数，「告警降噪」指过滤误报与重复，二者不互换。
- 「自动执行」的动作分只读、可逆、不可逆三级，未经审批不得跨到不可逆一级。
- SLO / SLI / SLA、MTTD / MTTR / MTTA 按原稿定义原样保留，不另造缩写。

# AI 智能体系统设计手记 · 系列文档

> 状态：持续维护 · 已发布 18 篇（01 问数、02 问答、03 客服、04 营销、05 电商、06 文旅、07 运维、08 安全运营、09 合同审查、10 办公写作、11 供应链、12 虚拟数字律师、13 虚拟数字医生、14 虚拟数字导购、15 虚拟数字导游、16 虚拟数字教师、17 虚拟数字 HR、18 虚拟数字财务）
> 专题页：`/categories/agent-design/`

## 系列定位

本系列拆解十八类 AI Agent 场景的**系统设计**，按「数据与知识 → 业务与触达 → 生产与合规 → 供给与决策 → 虚拟数字人」五组推进：

| 组 | 篇号 | 内容 |
| --- | --- | --- |
| 数据与知识 | 01–02 | 问数（结构化数仓）、问答（非结构化知识库）——「读 → 推理 → 答」 |
| 业务与触达 | 03–06 | 客服、营销、电商、文旅——难点都在「动作会被执行」 |
| 生产与合规 | 07–10 | 运维、安全运营、合同审查、办公写作——防线要落在执行层 |
| 供给与决策 | 11 | 供应链——把经营目标变成受约束的补货与履约决策 |
| 虚拟数字人 | 12–18 | 律师、医生、导购、导游、教师、HR、财务——结论要由人签字 |

它回答的不是「Agent 能做什么」，而是「**这一类 Agent 怎么设计成一条能上线的链路**」：业务现场的真实痛点是什么、核心机制怎么拆、护栏放在执行层的哪一环、容量与成本怎么算、出了事怎么降级。

与站内其它专题的关系：

| 专题 | 角度 |
| --- | --- |
| AI 编程工程实践手记（5 篇） | 怎么把一次交付做成可复用的能力——方法论与平台 |
| **AI 智能体系统设计手记（本系列）** | **某一类 Agent 的系统怎么设计——分领域拆到护栏与容量** |
| Claude Code 源码手记（28 篇） | 一个真实 Agent 框架的源码结构与运行机制 |
| OpenClaw 源码手记（10 篇） | 一个个人 AI 网关的完整链路 |
| 智能安全运营 / 智能系统运维产品设计手记 | 对应领域的平台能力怎么建（感知、研判、执行） |

## 篇目骨架

2026-12 全系列重构为叙事体，十八篇共用同一条推演链，章节名由每篇自己定：

```text
引言（.oc-lead 引用块，2–3 段）   大模型应用落地在这类场景最先撞上的痛点与核心矛盾
  ↓
## 1  业务痛点与现场       一个具体场景或一次真实失败，把量级、约束与矛盾摊开
  ↓
## 2  核心机制拆解         每个机制一个 H3，按链路步骤展开；步骤较多的篇目可有 7–8 个 H3
  ↓
## 3  工程落地反思         护栏落在哪一层、延迟与降级、容量与成本、扩容先坏什么、代价与边界
  ↓
## 4  总结                 提炼这一类 Agent 的架构设计哲学；结尾留一个具体的开放问题（CTA）
```

- 每篇恰好四个 H2，标题不带编号，生成时自动补「篇.段」；H3 自动补「篇.段.节」；H4 不进目录。
- 旧的「本篇要点 / 思考笔记」面板、段标「这一段回答」、六节教科书骨架全部移除；`check.cjs` 会把它们当作错误报出来。
- 结尾必须有一个带问号的引用块作为 CTA，引导交流 Agent 落地经验或架构设计心得。
- 写作规范（去 AI 味词汇表、格式、篇幅、四篇必须写到的事）见 [agent-design-writing-spec.md](agent-design-writing-spec.md)。

## 源稿与生成

源稿在 `docs/agent-design-source/<源篇>.md`，是干净的 Markdown：

- 开头 front matter 只有一行 `desc:`（搜索索引与订阅摘要用）；
- 第一个 `##` 之前是 `>` 引用块写的引言（生成时渲染为 `.oc-lead`，第一段带「引言」标签）；
- 正文用 `##` / `###` / `####` 三级标题，不写编号；
- 表格、代码块、引用块、粗体、行内代码、`![图注](figs/x.svg)` 插图与 ```mermaid 图块由 `scripts/agent-design/md.cjs` 渲染；插图文件放在 `images/agent-design/`。

十八篇由 `scripts/agent-design/` 生成，不手工写 HTML：

| 文件 | 作用 |
| --- | --- |
| `docs/agent-design-source/<源篇>.md` | 每篇正文源稿（front matter + 引言 + 四段正文） |
| `scripts/agent-design/series.cjs` | 专题总表：博客篇号 ↔ 源稿文件 ↔ 标题 ↔ URL |
| `scripts/agent-design/md.cjs` | Markdown → HTML（表格、代码块、引用、列表、行内代码） |
| `scripts/agent-design/build.cjs` | 生成整页：补标题编号与锚点、拼目录、套文章页外壳 |
| `scripts/agent-design/check.cjs` | 结构自检：目录条数、四段结构、引言、CTA、列表数量、旧面板残留 |
| `scripts/agent-design/audit-prose.cjs` | 正文体检：AI 味表达、同篇重复、跨篇重复、段首同构 |
| `scripts/agent-design/audit-links.cjs` | 锚点体检：正文里的 `#…` 链接是否都落到真实 id 上 |
| `scripts/agent-design/integrate.cjs` | 全站接线：专题页、归档页、首页、搜索索引、订阅文件、正文基准 |

```bash
node scripts/agent-design/build.cjs 03       # 生成
node scripts/agent-design/check.cjs 03       # 结构自检
node scripts/agent-design/audit-prose.cjs 03 # 正文体检
node scripts/agent-design/audit-links.cjs 03 # 锚点体检
```

验证：

```bash
node scripts/agent-design/check.cjs 01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16 17 18
node scripts/agent-design/audit-prose.cjs
node scripts/agent-design/audit-links.cjs
node scripts/agent-design/check-svg.cjs
node scripts/update-manifest.cjs --write
node scripts/verify-articles.cjs
node scripts/verify-links.cjs
```

浏览器检查（第 01–04 篇）：起预览服务后跑 `scripts/agent-design/verify-articles-browser.js`，`failures` 与 `errors` 均为空即通过——第 01 篇 16 张、第 02 篇 11 张、第 03 篇 12 张、第 04 篇 11 张插图全部加载，Mermaid 全部绘出，目录条数与正文标题一致，1440px 与 390px 无横向溢出。

## 术语与语言口径

- 自称「篇」：本篇、第 3 篇，不写「本章」「章级」「第 N 章」。
- 提示注入首次出现可写「提示注入（Prompt Injection）」，此后用中文。
- 「降级矩阵」专指那张表，指行为时写「降级」；权限校验一律「鉴权」；认证只用于登录 / 身份核验。
- 运维动作「回滚」，资金与工单「撤销」，业务补救「补偿」，三者不互换。
- 「护栏」是总称，「门控」指路由与准入闸口，「闸门」指发布或模板类固定检查点。
- 「重试」是失败后再次调用，「重放」是重跑已发生的操作。
- 同一篇里同一个概念只用一个说法；禁用词与句式见写作规范。

## 页面样式

- 页面加载 `css/2026.css`、`css/portal.css`、`css/article.css`、`css/agent-design.css`，顺序与其它文章页一致。
- 专用样式 `.agent-design-body`：导语面板 `.oc-lead`、结论列表 `.oc-points` 与层级字号；旧的要点 / 思考笔记 / 卡片样式规则保留未用。
- 正文容器类名 `.agent-design-body`，`data-series="agent-design"`。
- 页面壳与其它文章页一致：`post-body` / `article-toc-aside` / `reading-toc` / `article-pager` / `article-series-return`。

## 目录与正文基准

- 目录收录全部 h2 与 h3，链接数量必须与 `docs/article-manifest.json` 中该篇的 `headings` 计数一致；h4 标 `data-toc-skip`。
- 改完正文后运行 `node scripts/update-manifest.cjs --write` 更新基准，再跑 `node scripts/verify-articles.cjs`。

## 新增一篇要动的位置

1. 写源稿 `docs/agent-design-source/<源篇>.md`（front matter `desc:` + 引言 + 四段正文）。
2. 在 `scripts/agent-design/series.cjs` 登记篇号、标题、源稿文件名与日期。
3. `node scripts/agent-design/build.cjs <篇号>` 生成页面。
4. `check.cjs`、`audit-prose.cjs`、`audit-links.cjs` 全绿，再浏览器看 1440 / 390。
5. `node scripts/agent-design/integrate.cjs` 接进专题页、归档页、搜索索引、订阅文件；按需更新 `PARTS` 与 `ARCHIVE_DESC`。
6. `node scripts/update-manifest.cjs --write` 更新正文基准，再跑 `verify-articles.cjs`、`verify-links.cjs` 与浏览器回归。

## 十八篇的对应关系

| 博客篇号 | 标题 | 源稿文件 |
| --- | --- | --- |
| 01 | 设计问数 Agent 系统——把口径、权限与结果集变成执行约束 | `23-text2sql.md` |
| 02 | 设计问答 Agent 系统——让检索、重排与引用都能被验证 | `24-rag.md` |
| 03 | 设计客服 Agent 系统——从答疑到受控代办 | `22-customer-service.md` |
| 04 | 设计营销 Agent 系统——从自然语言目标到可归因触达 | `25-marketing.md` |
| 05 | 设计电商 Agent 系统——导购、交易与售后的受控编排 | `26-ecommerce.md` |
| 06 | 设计文旅 Agent 系统——行程、资源与动态重排 | `28-travel.md` |
| 07 | 设计运维 Agent 系统——从告警风暴到受控止血 | `29-sre-ops.md` |
| 08 | 设计安全运营 Agent 系统——跨源取证与最小遏制 | `30-secops.md` |
| 09 | 设计合同审查 Agent 系统——逐条可判定的审查结论 | `31-contract-review.md` |
| 10 | 设计办公写作 Agent 系统——从素材到可核验的交付物 | `32-office-writing.md` |
| 11 | 设计供应链 Agent 系统——预测、补货与履约的约束求解 | `27-supply-chain.md` |
| 12 | 设计虚拟数字律师系统——AI 跑流程，律师做判断 | `36-digital-lawyer.md` |
| 13 | 设计虚拟数字医生系统——分诊、用药与转诊的受控边界 | `37-digital-doctor.md` |
| 14 | 设计虚拟数字导购系统——跨品牌比较，不替用户成交 | `38-digital-shopping-guide.md` |
| 15 | 设计虚拟数字导游系统——史实可查，叙事随人而变 | `39-digital-tour-guide.md` |
| 16 | 设计虚拟数字教师系统——把答案按住，把思考推回轨道 | `40-digital-teacher.md` |
| 17 | 设计虚拟数字 HR 系统——事务自动流转，重大决定交人 | `41-digital-hr.md` |
| 18 | 设计虚拟数字财务系统——规则裁决，AI 备料，人签字 | `42-digital-finance.md` |

阅读顺序按博客篇号排。源稿文件名是早期从总纲冻结时留下的编号，仅作文件名使用，页面与正文里不出现总纲篇号。

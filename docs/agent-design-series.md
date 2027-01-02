# AI 智能体系统设计手记 · 系列文档

> 状态：持续维护 · 已发布 21 篇（01 方法论、02 通用架构、03 架构模式与技术选型、04 问数、05 问答、06 客服、07 营销、08 电商、09 文旅、10 运维、11 安全运营、12 合同审查、13 办公写作、14 供应链、15 虚拟数字律师、16 虚拟数字医生、17 虚拟数字导购、18 虚拟数字导游、19 虚拟数字教师、20 虚拟数字 HR、21 虚拟数字财务）
> 专题页：`/categories/agent-design/`

## 系列定位

本系列拆解 AI Agent 的**系统设计**：前三篇是通用架构总纲——第 01 篇讲从业务场景到生产级智能系统的设计方法，第 02 篇讲这套系统的分层、运行循环与核心机制，第 03 篇讲七种执行模式的边界、架构模式决策流程与技术栈分层选型；第 04–21 篇拆解十八类 Agent 场景，按「数据与知识 → 业务与触达 → 生产与合规 → 供给与决策 → 虚拟数字人」五组推进：

| 组 | 篇号 | 内容 |
| --- | --- | --- |
| 设计方法与通用架构 | 01–03 | 方法论、通用架构与架构模式三篇总纲——七阶段设计方法、从智能决策到受控执行的六层分层与核心机制，以及七种执行模式的选型路径与技术栈分层 |
| 数据与知识 | 03–04 | 问数（结构化数仓）、问答（非结构化知识库）——「读 → 推理 → 答」 |
| 业务与触达 | 05–08 | 客服、营销、电商、文旅——难点都在「动作会被执行」 |
| 生产与合规 | 09–12 | 运维、安全运营、合同审查、办公写作——防线要落在执行层 |
| 供给与决策 | 13 | 供应链——把经营目标变成受约束的补货与履约决策 |
| 虚拟数字人 | 14–20 | 律师、医生、导购、导游、教师、HR、财务——结论要由人签字 |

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

### 第 04–21 篇：四段推演链

2026-12 全系列重构为叙事体，十八篇场景共用同一条推演链，章节名由每篇自己定：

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

### 第 01 篇：设计方法与通用架构总纲

第 01 篇《Agent 系统设计方法论——从业务场景到生产级智能系统》不走四段推演链，而是保留提纲的十七个章节标题，按「总—分—总」组织：

- 引言之后是开篇总述：先给分层结构图与主链流程图两张 SVG，再说明模型在六层里的位置，以及主链路每一环的裁决权在谁手里。
- 一、二两节立总纲（Agent 系统设计的本质、七阶段设计方法）；三到九节按七个阶段展开（业务建模、边界定义、任务建模、架构设计、核心机制、生产治理、评估演进）；十到十六节讲专题（单 Agent 与多 Agent、五种典型架构模式、质量属性、客服 Agent 案例、设计交付物、常见误区、十条原则）。
- 十七节是总结：主线回扣、四种能力、设计评审清单、一次退款任务的端到端走查与收尾问题。

源稿写法与场景篇不同的地方：

- **标题原样输出**：`## 一、Agent 系统设计的本质`、`### 3.1 从业务问题出发，而不是从技术出发` 都按源稿文字渲染，不补「篇.段.节」编号。`series.cjs` 里用 `numbering: 'source'` 标记，`check.cjs` 按 `segments: 17` 校验段数。
- **开篇总述**：引言引用块之后、第一个 `##` 之前的普通内容渲染成正文，两张总图放在这里。
- **表格、图示与篇幅不设场景篇的配额**：22 张表、19 张 SVG 插图（`images/agent-design/21-*.svg`）与 4 张 Mermaid 图（任务状态机、工作流与 Agent 的选择、退款超时的处理时序、架构模式选型判定树），正文约 2.1 万字。
- 无序列表仍然至多 2 组，条目多的地方改用表格、段落或有序列表。

### 第 02 篇：通用架构与核心机制总纲

第 02 篇《Agent 系统通用架构与核心机制——从智能决策到受控执行》同样不走四段推演链，保留二十七个章节标题，按「架构是什么—每个机制怎么工作—工程上付什么代价」组织：

- 引言之后是开篇总述：先给六层通用架构图，再讲模型在架构里的位置有多窄、约束的位置有多实。
- 一、二节立架构总纲（架构本质、五个核心组成、六层分层与变化隔离）；三到十三节拆核心机制（Gateway 与 Registry、Runtime 与 Agent Loop、规划与重新规划、上下文工程、记忆、知识检索、工具网关、任务状态机与持久化执行、Workflow 与 Agent 的分工、人机协作、权限治理）；十四到二十节讲多 Agent 协同、模型网关、产物管理、事件总线、可观测性与成本、评估体系、调度与高并发。
- 二十一到二十七节是收束：Agent OS 与业务 Agent 的边界、科研仿真 Agent 的完整案例、核心组件清单与建设优先级、关键架构决策、五阶段建设路径、设计检查清单、总结。

源稿写法与场景篇不同的地方：

- 与第 01 篇一样用 `numbering: 'source'`，标题按源稿原样输出（`## 一、Agent 系统的架构本质`、`### 4.2 Agent Loop：执行循环`），`check.cjs` 按 `segments: 27` 校验段数。
- 图示不设配额：27 张表、10 张 SVG 插图（`images/agent-design/43-*.svg`）与 4 张 Mermaid 图（任务状态机、长任务异步执行时序、多 Agent 主控模式、科研仿真任务流），正文约 1.9 万字。
- 无序列表全篇 0 组，条目一律用表格、段落或有序列表。

### 第 03 篇：架构模式与技术选型总纲

第 03 篇《Agent 架构模式与技术选型——从任务特征到执行模式再到技术栈》也不走四段推演链，保留十个章节标题，按「模式是什么—怎么选—落到哪些技术—怎么演进」组织：

- 引言之后是开篇总述：先给五层决策结构图与选型主链流程图两张 SVG，再讲层与层之间是「上层提约束、下层给兑现手段」而不是自上而下的调用关系。
- 一节立架构问题（八类问题落在哪一层、违反时的典型失效）；二节拆七种执行模式（单 Agent、工作流编排、ReAct、Plan-and-Execute、多 Agent 协作、事件驱动、持久化执行），逐个讲适用边界、优势、局限与设计建议；三节讲模式对比与组合架构的叠加代价。
- 四节是架构模式决策流程：先给决策树，再按六步展开（是否真的需要 Agent → 流程是否确定 → 是否需要复杂任务规划 → 是否需要 Multi-Agent → 是否需要事件驱动 → 是否需要持久化执行），配决策矩阵与科研仿真案例。
- 五到八节讲技术栈（分层、模型层、Agent Framework、Workflow Engine、Knowledge & RAG、Memory Service、Tool Runtime、Storage、Observability 与 Evaluation）、四步选型方法论、五类典型应用的架构选型与四阶段演进路线；九节讲六个常见误区；十节是总结。

源稿写法与场景篇不同的地方：

- 与第 01、02 篇一样用 `numbering: 'source'`，标题按源稿原样输出（`## 一、Agent 架构设计的核心问题`、`### 2.3 ReAct 模式（Reasoning + Acting）`），`check.cjs` 按 `segments: 10` 校验段数。
- 图示不设配额：32 张表、13 张 SVG 插图（`images/agent-design/44-*.svg`）与 1 张 Mermaid 图（架构模式决策树），正文约 1.7 万字。
- 无序列表全篇 0 组，条目一律用表格、段落或有序列表。

## 源稿与生成

源稿在 `docs/agent-design-source/<源篇>.md`，是干净的 Markdown：

- 开头 front matter 只有一行 `desc:`（搜索索引与订阅摘要用）；
- 第一个 `##` 之前是 `>` 引用块写的引言（生成时渲染为 `.oc-lead`，第一段带「引言」标签）;
- 正文用 `##` / `###` / `####` 三级标题，不写编号（方法论篇自己带「一、」「3.1」这类编号）;
- 表格、代码块、引用块、粗体、行内代码、`![图注](figs/x.svg)` 插图与 ```mermaid 图块由 `scripts/agent-design/md.cjs` 渲染；插图文件放在 `images/agent-design/`。

二十一篇由 `scripts/agent-design/` 生成，不手工写 HTML：

| 文件 | 作用 |
| --- | --- |
| `docs/agent-design-source/<源篇>.md` | 每篇正文源稿（front matter + 引言 + 正文） |
| `scripts/agent-design/series.cjs` | 专题总表：博客篇号 ↔ 源稿文件 ↔ 标题 ↔ URL |
| `scripts/agent-design/md.cjs` | Markdown → HTML（表格、代码块、引用、列表、粗体、行内代码） |
| `scripts/agent-design/build.cjs` | 生成整页：补标题编号与锚点、拼目录、套文章页外壳 |
| `scripts/agent-design/check.cjs` | 结构自检：目录条数、段数、引言、CTA、列表数量、旧面板残留 |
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
for no in 01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16 17 18 19 20 21; do node scripts/agent-design/check.cjs "$no"; done   # check.cjs 一次只收一个篇号
node scripts/agent-design/audit-prose.cjs
node scripts/agent-design/audit-links.cjs
node scripts/agent-design/check-svg.cjs
node scripts/update-manifest.cjs --write
node scripts/verify-articles.cjs
node scripts/verify-links.cjs
```

浏览器检查（第 01–07 篇）：起预览服务后跑 `scripts/agent-design/verify-articles-browser.js`，`failures` 与 `errors` 均为空即通过——第 01 篇 19 张插图与 4 张 Mermaid、第 02 篇 10 张插图与 4 张 Mermaid、第 03 篇 13 张插图与 1 张 Mermaid、第 04 篇 16 张、第 05 篇 11 张、第 06 篇 12 张、第 07 篇 11 张插图全部加载，Mermaid 全部绘出，目录条数与正文标题一致，1440px 与 390px 无横向溢出。

## 术语与语言口径

- 自称「篇」：本篇、第 3 篇，不写「本章」「章级」「第 N 章」。方法论篇的章节按原稿的「一、」「3.1」称呼。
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

1. 写源稿 `docs/agent-design-source/<源篇>.md`（front matter `desc:` + 引言 + 正文）。
2. 在 `scripts/agent-design/series.cjs` 登记篇号、标题、源稿文件名与日期。篇号同时进 URL（`agent-design-<篇号>-<slug>`），插在中间时后续篇目要整体后移：移动对应的页面目录、重建这些页面，并同步 `integrate.cjs` 的 `PARTS` / `ARCHIVE_DESC` / `ARCHIVE_PARTS`、清单、搜索索引与订阅文件里的 URL。
3. `node scripts/agent-design/build.cjs <篇号>` 生成页面。
4. `check.cjs`、`audit-prose.cjs`、`audit-links.cjs` 全绿，再浏览器看 1440 / 390。
5. `node scripts/agent-design/integrate.cjs` 接进专题页、归档页、首页、搜索索引、订阅文件；按需更新 `PARTS` 与 `ARCHIVE_DESC`。
6. `node scripts/update-manifest.cjs --write` 更新正文基准，再跑 `verify-articles.cjs`、`verify-links.cjs` 与浏览器回归。

## 二十一篇的对应关系

| 博客篇号 | 标题 | 源稿文件 |
| --- | --- | --- |
| 01 | Agent 系统设计方法论——从业务场景到生产级智能系统 | `21-methodology.md` |
| 02 | Agent 系统通用架构与核心机制——从智能决策到受控执行 | `43-agent-architecture.md` |
| 03 | Agent 架构模式与技术选型——从任务特征到执行模式再到技术栈 | `44-agent-patterns.md` |
| 04 | 设计问数 Agent 系统——把口径、权限与结果集变成执行约束 | `23-text2sql.md` |
| 05 | 设计问答 Agent 系统——让检索、重排与引用都能被验证 | `24-rag.md` |
| 06 | 设计客服 Agent 系统——从答疑到受控代办 | `22-customer-service.md` |
| 07 | 设计营销 Agent 系统——从自然语言目标到可归因触达 | `25-marketing.md` |
| 08 | 设计电商 Agent 系统——导购、交易与售后的受控编排 | `26-ecommerce.md` |
| 09 | 设计文旅 Agent 系统——行程、资源与动态重排 | `28-travel.md` |
| 10 | 设计运维 Agent 系统——从告警风暴到受控止血 | `29-sre-ops.md` |
| 11 | 设计安全运营 Agent 系统——跨源取证与最小遏制 | `30-secops.md` |
| 12 | 设计合同审查 Agent 系统——逐条可判定的审查结论 | `31-contract-review.md` |
| 13 | 设计办公写作 Agent 系统——从素材到可核验的交付物 | `32-office-writing.md` |
| 14 | 设计供应链 Agent 系统——预测、补货与履约的约束求解 | `27-supply-chain.md` |
| 15 | 设计虚拟数字律师系统——AI 跑流程，律师做判断 | `36-digital-lawyer.md` |
| 16 | 设计虚拟数字医生系统——分诊、用药与转诊的受控边界 | `37-digital-doctor.md` |
| 17 | 设计虚拟数字导购系统——跨品牌比较，不替用户成交 | `38-digital-shopping-guide.md` |
| 18 | 设计虚拟数字导游系统——史实可查，叙事随人而变 | `39-digital-tour-guide.md` |
| 19 | 设计虚拟数字教师系统——把答案按住，把思考推回轨道 | `40-digital-teacher.md` |
| 20 | 设计虚拟数字 HR 系统——事务自动流转，重大决定交人 | `41-digital-hr.md` |
| 21 | 设计虚拟数字财务系统——规则裁决，AI 备料，人签字 | `42-digital-finance.md` |

阅读顺序按博客篇号排。第 01–03 篇的发布日期是 2027-01-01，URL 在 `/2027/01/01/` 下；第 04–14 篇是 2026-11-26，第 15–21 篇是 2026-12-01。源稿文件名是早期从总纲冻结时留下的编号，仅作文件名使用，页面与正文里不出现总纲篇号。插图文件名的前缀沿用源稿的旧编号（如问数篇的 `01-*.svg`、方法论篇的 `21-*.svg`），与博客篇号不对应。

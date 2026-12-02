# 企智搭 · 智能中台产品设计手记 · 生成规范

本目录是「企智搭 · 智能中台产品设计手记」专题的文章页生成器。每一篇由一份**源稿 Markdown** 生成，
手写内容与排版分离，改一次源稿重跑即可。

```bash
node scripts/agent-platform/build.cjs 01       # 生成第 01 篇
node scripts/agent-platform/check.cjs 01       # 结构自检（目录条数、章节层级、图、残留编号）
node scripts/agent-platform/audit-links.cjs 01 # 锚点体检（正文里的 #链接 是否都落得到）
node scripts/agent-platform/audit-prose.cjs 01 # 文字体检（AI 味、同篇重复、跨篇重复、开头同构、分层越界）
node scripts/agent-platform/integrate.cjs      # 全站接线（专题页、面板、归档、首页、索引、基准）
```

浏览器里看图示要另外跑一遍（本地服务 `python3 -m http.server 4000 --bind 127.0.0.1` 起在仓库根目录）：

```bash
npx --yes --package @playwright/cli playwright-cli -s=blog-check open http://127.0.0.1:4000/ --headed
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/agent-platform/verify-mermaid.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check close
```

专题名称与全站八专题的展示顺序来自 `scripts/series-catalog.cjs`，那里是唯一事实源：
博客面板、首页专题卡、归档目录、专题页「探索其他专题」都由它生成，改那里再重跑
`node scripts/<series>/integrate.cjs` 即可全站对齐。

## 目录

| 文件 | 作用 |
| --- | --- |
| `series.cjs` | 专题总表：篇号 ↔ 标题 ↔ URL ↔ 发布日期 ↔ 源稿文件名 |
| `md.cjs` | Markdown → HTML（段落、表格、代码块、mermaid、引用、列表、粗体、链接） |
| `build.cjs` | 生成器：源稿 → 整页（页面壳 + 目录 + 锚点） |
| `check.cjs` | 结构自检 |
| `audit-links.cjs` | 锚点体检 |
| `audit-prose.cjs` | 文字体检 |
| `integrate.cjs` | 全站接线 |

## 一、专题的三段结构

```
业务 01–11   产品模块设计：这个模块为什么这样设计、边界在哪、不管什么
模块 12–30   功能具体实现：这段能力在代码里由哪些表、端点、类兑现
参考 31–41   方法论与理论基础
```

**三段各有收口篇**：业务 11 是企业自助创建智能体的完整路径，模块 30 是扩展点与插件化的统一口径，
参考 39–41 讲执行内核与中台整体形态。

**业务篇与模块篇是同一批能力的两层视角，刻意不一一对应。**

- 业务篇按**用户心智**切：用户在产品里看到的是「身份与组织」「能力供给」「对话」「上下文」「执行」「协同」「治理」「质量」「运营」。
- 模块篇按**代码边界**切：代码里是 15 个能力域 + 11 个共享内核 + 3 个运行时 + 组合根 + 前端。

两者是 1:N 映射。强行一一对应，业务篇会被实现细节绑架——代码里的 `observability`、
`platform` 是平台自身的运维面，没有对应的用户产品模块；用户概念里的「一次对话」则横跨
`agent_runtime`、`knowledge`、`memory`、`tool` 四个域。

## 二、两层的分界规则

**业务篇回答「为什么这样设计」，模块篇回答「实际怎么跑的」。**

| | 业务篇 | 模块篇 |
| --- | --- | --- |
| 写什么 | 决策、边界、状态机、规则、角色语义 | 表、端点、类、调用链、错误码、失败语义 |
| 禁什么 | 不出现表名、端点路径、类名、文件路径 | 不复述产品级设计论证 |
| 小节四拍 | 场景 → 张力 → 设计 → 边界 | 事实 → 失效 → 机制 → 代价 |

这两条禁线由 `audit-prose.cjs` 的「分层越界」一项机械检查：

- 业务篇出现 `/api/…`、`/v1/…`、`admin_xxx` 表名、`CopilotSessionService` 这类类名、
  `backend/…` 路径、`.py` 文件名 → 报出来。
- 模块篇出现「因为管理员需要……所以……」「从产品上看」「这样设计是为了」→ 报出来。

引用另一层时只写一句加编号（「依据 业务 03」），不重述。

## 三、源稿格式

源稿放在 `docs/agent-platform-source/<source>.md`，`<source>` 由 `series.cjs` 登记。
骨架固定：

```markdown
# 业务 01 · 模块地图与边界划分

> 一句话导语：这一篇讲什么。**这句话会进搜索索引与订阅文件。**

---

## 1. 标题

### 1.1 标题

正文段落。表格、列表、引用都可以用。

```mermaid
flowchart LR
    A[开始] --> B[结束]
```
```

规则：

- 一级标题是本篇题名，写 `业务 01 · 模块地图与边界划分` 这种形式。
- 二级标题是**章**：`## 1. 标题`，编号从 1 开始连续。
- 三级标题是**节**：`### 1.1 标题`，编号跟随所属章。
- 首个引用块（`> `）是本篇的一句话导语，同时用作搜索索引与订阅文件的摘要。
- 正文里不要出现 `§编号` 形式的残留引用，`check.cjs` 会报出来。

### 锚点 id

标题上印的是「章.节」，锚点 id 由生成器自动生成：

| 层级 | 锚点 | 例 |
| --- | --- | --- |
| 章（h2） | `platform-<章号>-<标题>` | `## 1. 产品定位` → `platform-1-产品定位` |
| 节（h3） | `platform-<章号>-<节号>-<标题>` | `### 1.1 产品命名` → `platform-1-1-产品命名` |

## 四、单篇骨架

| 段 | 篇数 | 章数 | 每章节数 |
| --- | --- | --- | --- |
| 业务 01–11 | 11 | 5–8 章 | 3–5 节 |
| 模块 12–30 | 19 | 6–9 章 | 2–6 节 |
| 参考 31–41 | 11 | 4–7 章 | 2–6 节 |

模块篇前面多一节「0 目录」：一张章节导航表 + 一张文档结构图。

```markdown
## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 架构设计原则 | … | 4 节 |

### 章节导航

```mermaid
flowchart LR
    ...
```
```

## 五、写作要求

### 5.1 小节必须递进，不许复述

- **每个小节必须带来上一节没有的信息。** 如果一个小节的结论能从上一节直接推出，它就该并进上一节。
- **同一件事只在一个小节里讲完整。** 后面需要引用它时，用一句话指回，不重述。
- **不许出现自指小节。** 「本篇的结构」「这一节要说明的是」都不写。
- **最后一章不写回顾式小结。** 模块篇收在「不做的事与已知限制」：一张表列它故意不管什么、
  一张表列已知限制、表现与影响。这两张表里的信息在前面的章没有出现过，所以是推进，不是总结。
  业务篇收在适用边界，参考篇收在经验与判据。

### 5.2 去 AI 味

| 别写 | 改成 |
| --- | --- |
| 值得注意的是 / 需要强调的是 | 直接给结论 |
| 换句话说 / 也就是说 / 简而言之 | 前后两句留一句 |
| 本质上就是 / 归根结底 | 直接说它是什么 |
| 不仅……而且 / 既……又…… | 拆成两句，或只留一侧 |
| 这正是……的原因 | 把因果写清楚 |
| 让我们 / 我们可以看到 | 删掉主语 |
| 这一节将介绍 / 在本小节中 | 直接讲 |
| 赋能 / 抓手 / 拉通 / 打通闭环 / 沉淀为能力 | 换成具体动作 |
| 至关重要 / 尤为关键 / 系统性 / 全方位 | 说清为什么重要，或删掉 |
| 层层递进 / 一环扣一环 | 不评价结构 |

判断标准：**把这句话念给一个不熟悉这套系统的工程师听，他不会觉得它空洞。**
一段话如果删掉形容词后没有任何信息损失，就删掉。

### 5.3 跨篇不重复

同一句话不要在四十一篇里出现两次。共享的机制在它所属的那一篇里讲完整，其它篇出现时只写一句指回。
导航条目（相关阅读的链接行）是骨架，不计入重复。

### 5.4 数字必须有出处

业务篇里的每个数字，要么能在仓库代码或配置里找到，要么显式标注「设计口径」。
否则业务篇会变成另一份自说自话的规格书——站内「企智搭 · 数字伙伴产品设计手记」专题描述的 Go 控制面、
`admin_memory_l3` 表、灰度发布，在当前代码里都不存在或已退役。

### 5.5 其他

- **正文用中文全角标点**，代码、指标名、路径、接口名用半角。
- **图一律用 mermaid**，不引用外部图片资源。图里的节点文字用 `\n` 换行。
- **表格是这一篇的主要载体**：模型、角色、能力、护栏、指标都用表格列。
- **不要编造数字**。仓库里没有的指标就别写；能推出来的比例要标明依据。
- **术语全系列统一**，见 `docs/agent-platform-series.md` 的口径表。
- 每篇正文 8–16 KB（Markdown），图 2–4 张，表格 4–8 张。

## 六、验证

```bash
node scripts/agent-platform/build.cjs 01
node scripts/agent-platform/check.cjs 01
node scripts/agent-platform/audit-links.cjs 01
node scripts/agent-platform/audit-prose.cjs 01
node scripts/agent-platform/verify-mermaid.js  # 浏览器里跑，验图示全部绘制
```

四个都过才算这一篇做完。`audit-prose.cjs` 的五项输出都要看：

| 项 | 含义 | 合格线 |
| --- | --- | --- |
| AI 味 | 套话与连接词 | 0 |
| 同篇重复 | 两个小节说了同一件事（相似度 ≥ 0.45） | 0 |
| 跨篇重复 | 两篇里出现同一句话（相似度 ≥ 0.7） | 0 |
| 开头同构 | 三处以上用同一种「这一节讲…」开头 | 0 |
| 分层越界 | 业务篇出现实现细节 / 模块篇复述设计论证 | 0 |

全系列一次跑：`node scripts/agent-platform/audit-prose.cjs`，加 `--all` 打印每一处的位置。

浏览器看一眼（本地服务 `python3 -m http.server 4000 --bind 127.0.0.1`）：

- 1440px 与 390px 都无横向溢出。
- 章首导语、目录、图、表格都渲染正常。
- 侧栏目录点得动，条目数与正文标题数一致。

## 七、不要动的东西

生成器只写 `2026/<月日>/platform-<篇号>-<slug>/index.html` 与
`categories/agent-platform/index.html`。下面这些由主会话统一处理，单篇任务不要碰：

`archives/index.html`、`index.html`、`search.xml`、`atom.xml`、
`docs/article-manifest.json`、`css/`、`docs/agent-platform-series.md`、
`scripts/agent-platform/` 下不属于本篇的文件，以及别的篇的源稿。

也不要运行 `git add` / `git commit` / `git push`。

## 八、内容来源

项目仓库：`Lianjifu/QiZhiDaAgentPlatform`（本机 `/Users/LIANJIFU/ops/QiZhiDaAgentPlatform`）。
本专题以仓库当前代码为唯一事实源，主要材料：

| 文件 | 内容 |
| --- | --- |
| `README.md` | 项目介绍、15 能力域总表、架构原则、部署拓扑 |
| `docs/modules/*.md` | 15 个能力域各一篇：职责、端点、数据表、关键类、实现要点、已知边界 |
| `docs/architecture/session-lifecycle.md` | 会话生命周期分层与泳道职责 |
| `docs/architecture/copilot-chat.md` | 一次对话从发送到渲染的逐层链路、读代码顺序 |
| `docs/architecture/cleanup-ledger.md` | 旧实现收敛台账，CI 扫描规则的唯一来源 |
| `docs/architecture/oncall-runbook.md` | 告警阈值、排查与回退步骤 |
| `docs/architecture/data-separation.md` | 单环境口径、认证边界、历史清理记录 |
| `backend/.importlinter.ini` | 架构契约：3 条生效、3 条待启用 |
| `backend/libs/schema/dtos/turn.py` | 17 种 chunk kind 的定义 |
| `backend/runtimes/agent_runtime/src/qzdap_agent_runtime/` | 运行时契约：循环本体、上下文装配、会话状态机、端口协议（参考 39–41 的材料） |

写某篇时先读对应的模块文档，再回到 `README.md` 找定位与口径。

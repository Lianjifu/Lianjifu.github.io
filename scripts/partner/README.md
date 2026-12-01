# 数字伙伴 · 生成规范

本目录是「数字伙伴」专题的文章页生成器。每一篇由一份**源稿 Markdown** 生成，
手写内容与排版分离，改一次源稿重跑即可，不会像手写 HTML 那样前后漂移。

```bash
node scripts/partner/build.cjs 01       # 生成第 01 篇
node scripts/partner/check.cjs 01       # 结构自检（目录条数、章节层级、图、残留编号）
node scripts/partner/audit-links.cjs 01 # 锚点体检（正文里的 #链接 是否都落得到）
node scripts/partner/integrate.cjs      # 全站接线（专题页、面板、归档、首页、索引、基准）
```

## 目录

| 文件 | 作用 |
| --- | --- |
| `series.cjs` | 专题总表：篇号 ↔ 标题 ↔ URL ↔ 发布日期 ↔ 源稿文件名 |
| `md.cjs` | Markdown → HTML（段落、表格、代码块、mermaid、引用、列表、粗体、链接） |
| `build.cjs` | 生成器：源稿 → 整页（页面壳 + 目录 + 锚点） |
| `check.cjs` | 结构自检 |
| `audit-links.cjs` | 锚点体检 |
| `integrate.cjs` | 全站接线 |

## 一、源稿格式

源稿放在 `docs/partner-source/<source>.md`，`<source>` 由 `series.cjs` 登记。
骨架固定，格式如下：

```markdown
# 业务 01 · 产品定位

> 一句话导语：这一章讲什么。**这句话会进搜索索引与订阅文件。**

---

## 1. 产品定位

### 1.1 产品命名

正文段落。表格、列表、引用都可以用。

```mermaid
flowchart LR
    A[开始] --> B[结束]
```

### 1.2 下一节

...
```

规则：

- 一级标题是本篇题名，生成器会去掉编号、只留正文；写 `业务 01 · 产品定位` 这种形式。
- 二级标题是**章**：`## 1. 标题`，编号从 1 开始连续。
- 三级标题是**节**：`### 1.1 标题`，编号跟随所属章。
- 首个引用块（`> `）是本篇的一句话导语，**同时**用作搜索索引与订阅文件的摘要。
- 章节之间不需要写 `---`，生成器自己分段。
- 正文里不要出现 `§编号` 形式的残留引用，`check.cjs` 会报出来。

## 二、锚点 id 怎么算

标题上印的是「章.节」，锚点 id 由生成器自动生成，不用手写：

| 层级 | 锚点 | 例 |
| --- | --- | --- |
| 章（h2） | `partner-<章号>-<标题>` | `## 1. 产品定位` → `partner-1-产品定位` |
| 节（h3） | `partner-<章号>-<节号>-<标题>` | `### 1.1 产品命名` → `partner-1-1-产品命名` |

标题里的编号不参与 id。同一篇里小节标题不能重名（id 会撞）。

## 三、单篇骨架

参照「智能运维可观测」专题：

| 段 | 篇数 | 章数 | 每章节数 |
| --- | --- | --- | --- |
| 业务 01–11 | 11 | 11 章 | 4–7 节 |
| 模块 01–17 | 17 | 10 章 | 2–3 节 |
| 参考 01–05 | 5 | 5–6 章 | 2–4 节 |

模块篇前面多一节「0 目录」：一张章节导航表 + 一张文档结构图。正文里可以写成：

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

（生成器不区分 0 章与其他章，编号规则一样：章号从 0 开始连续。）

## 四、写作要求

- **正文用中文全角标点**，代码、指标名、路径、接口名用半角。
- **图一律用 mermaid**，不引用外部图片资源。概念关系用 `flowchart`，时序用
  `sequenceDiagram`。图里的节点文字用 `\n` 换行，不要用 `<br>`。
- **每个概念第一次出现要落地**：讲清楚它是什么、在哪一层、谁调用它。
- **表格是这一篇的主要载体**：模型、角色、能力、护栏、指标都用表格列。
- **不要编造数字**。项目里没有的指标就别写；能推出来的比例要标明依据。
- **术语全系列统一**，见 `docs/digital-partner-series.md` 的口径表。
- 每篇正文 6–15 KB（Markdown），图 2–4 张，表格 4–8 张。

## 五、验证

```bash
node scripts/partner/build.cjs 01
node scripts/partner/check.cjs 01
node scripts/partner/audit-links.cjs 01
```

`check.cjs` 管结构（目录条数、章节编号连续、每章有小节、图不为空、无残留编号），
`audit-links.cjs` 管锚点。三个都过才算这一篇做完。

浏览器看一眼（本地服务 `python3 -m http.server 4000 --bind 127.0.0.1`）：

- 1440px 与 390px 都无横向溢出。
- 章首导语、目录、图、表格都渲染正常。
- 侧栏目录点得动，条目数与正文标题数一致。

## 六、不要动的东西

生成器只写 `2026/<月日>/partner-<篇号>-<slug>/index.html` 与
`categories/digital-partner/index.html`。下面这些由主会话统一处理，单篇任务不要碰：

`archives/index.html`、`index.html`、`search.xml`、`atom.xml`、
`docs/article-manifest.json`、`css/`、`docs/digital-partner-series.md`、
`scripts/partner/` 下不属于本篇的文件，以及别的篇的源稿。

也不要运行 `git add` / `git commit` / `git push`。

## 七、内容来源

项目仓库：`Lianjifu/QiZhiDaPartnerPlatform`（本机 `/Users/LIANJIFU/ops/QiZhiDaPartnerPlatform`）。
主要材料：

| 文件 | 内容 |
| --- | --- |
| `README.md` | 项目介绍、产品价值、模块一览、架构原则、部署拓扑、数据流时序 |
| `docs/M01…M16-*.md` | 十六个一级模块的调用链、数据模型、落库集合、接口清单 |
| `docs/附录A-跨模块底座.md` | 请求链路、认证门、写路径策略闸、双签、持久化、审计写回、沙箱、密钥 |
| `docs/附录B-运行模式与本地起停.md` | 三套环境、`QZDA_MODE`、部署拓扑、冷启动行为、工作区 Header 纪律 |

写某篇时先读对应的模块文档，再回到 README 找定位与口径。

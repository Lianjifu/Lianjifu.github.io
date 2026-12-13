# DeepSeek Harness 源码手记 · 二十三篇

「DeepSeek Harness 源码手记」专题分四辑二十三篇，讲 DeepSeek 开源的 Agent 运行时 `dsh`（`deepseek-ai/deepseek-harness`）。对象是一个真实开源仓库，不是示意代码：每一篇的结论都指回具体的文件与行号，读者能自己去核对。

## 篇目结构

四辑是一条学习线：从「有哪些东西」，到「一次调用怎么走」，到「调用之外留下什么」，最后到「这些东西的类型怎么保证」。

**第一辑 · 骨架（01–06）** 回答「这个运行时由哪些对象组成」。六篇各占一层，第六篇把前五篇合起来动态走一遍。

**第二辑 · 一次请求的一生（07–13）** 回答「一次请求从模型出去，到结果回来，中间经过什么」。七篇按请求的流向排。

**第三辑 · 请求之外（14–18）** 回答「一次请求之外留下什么」。五篇处理的都是跨请求存活的东西：上下文、产物、存储、触达、回看。

**第四辑 · 类型（19–23）** 回答「类型契约怎么在编译期固化下来，又怎么在运行期守住」。五篇是一条链：生成、定义词汇、保管、装载、走完。

每篇的入口在[路线图](./deepseek-harness-roadmap.md)，跨篇反复出现的词在[术语表](./deepseek-harness-glossary.md)——每个词只在那里定义一次，正文不重述。

| 篇号 | 标题 | 讲什么 |
| --- | --- | --- |
| 01 | 插件内核与上下文代理 | ctx 代理、服务三角色、可回滚注册、epoch 推导、事件五模式、作用域方向 |
| 02 | 配置装配与运行时拓扑 | profile / bundle / patch 三层词汇、行模型与补丁结算、启动时序、错误归因、热重载回滚 |
| 03 | 会话日志与事件流 | 唯一事实源这条不变式怎么落地：事件三域、成功与失败分开记、投影 seam、不可变代与独占发布 |
| 04 | 智能体循环的回合与步骤 | turn 与 step 的边界、收件箱是投影不是队列、冻结的历史、重试与取消、失败步骤的补偿 |
| 05 | 工具调用与能力边界 | 工具执行的六个关口与 fail-closed 默认值、并发屏障与结果顺序、能力缝怎么把一整族功能整体搬走 |
| 06 | 一次请求的完整链路 | 架构、流程、时序三个可点视图，把一次请求的十个环节连起来 |
| 07 | 模型接入与流式协议 | provider 抽象的边界、七种流式词汇、动态增减工具的 beta 通道、路由与重试归谁 |
| 08 | 沙箱与执行边界 | 三档文件访问策略怎么落成强制、装不上沙箱为什么必须 fail-closed、溢出与超时与重复调用三道守门 |
| 09 | 权限审批与交互回合 | 审批的标识与结果与审计、预设与 custom 的关系、模型提问怎么回到会话、不可逆操作靠什么保证 |
| 10 | 外部能力接入 | MCP 三块分工、技能的多来源发现与优先级、插件市场与推荐链路、服务名是契约 |
| 11 | 子智能体与跨进程委派 | 子运行时怎么激活与隔离、进程内 spawn 与 fork 的差别、交给 ACP / Codex / Claude Code 时边界落在哪 |
| 12 | 编排与脚本化 | `agent()` / `parallel()` / `pipeline()` / `phase()` 四种原语怎么组合、宿主函数怎么绑成程序全局变量 |
| 13 | 长任务、调度与目标 | 定时任务的重复规则有哪几种输入、后台作业的输出环、跨进程重启的目标怎么记轮次 |
| 14 | 上下文预算与压缩 | 上下文从哪来、token 怎么量、什么条件下触发压缩、压完保留什么 |
| 15 | 工作区、变更与交付物 | 工作区是什么实体、一轮改了哪些文件怎么被记录、`PresentedFile` 与「交付」的差别 |
| 16 | 存储与后端 | SQLite 后端的域与版本与打开语义、`ctx.storage` 为什么不碰 IO |
| 17 | 前端网关与信任边界 | 双通道为什么这样切、浏览器侧的信任检查拦的是什么、多端怎么保持同一份状态 |
| 18 | 会话检索与反馈 | 与提供方无关的过滤器、会话谱系、反馈的持久化与并发约定 |
| 19 | 类型系统与代码生成 | 构建期的代码生成器、与编译器无关的模型、strict 与 src-json 两种 codec、lookup 声明的存活期 |
| 20 | 契约层的词汇表 | 身份只有一个来源、资源相互独立、所有权的转移、JSON 边界的判定、错误靠 code 判别、声明合并这套扩展点 |
| 21 | 注册表：生成物的运行时户口本 | 原子注册、撤销靠身份比较、lookup 声明活得更久、schema 惰性物化、变更事件与观察者 |
| 22 | 装载器：产物怎么被收养 | 增量扫描、产物归谁所有、strict codec 是硬要求、静默与响亮的判据、永不过期的缓存 |
| 23 | 一次远程调用的九道闸门 | 描述符的两条路、九道闸门的顺序、访问控制排在解析之前、见过严格定义就不许降级 |

每篇的正文按一条推演链展开：**引言 → 全局位置 → 核心链路 → 关键机制 → 代价与边界 → 工程落地 → 结语**。这是顺序，不是固定的七章；一篇通常五到六个 H2，章节名由这一篇自己的判断决定。

| 段落 | 职责 |
| --- | --- |
| 引言 | 这一层为什么值得读，难在哪，全文追哪条执行流 |
| 全局位置 | 它挂在 Cordis 插件树的哪一层，依赖谁，谁依赖它 |
| 核心链路 | 挑一次真实执行或真实失败，按代码执行顺序走到底 |
| 关键机制 | 从链路里挑两到四个机制拆开：输入、判断、副作用、失败分支 |
| 代价与边界 | 什么时候开始咬人，哪些地方故意不降级 |
| 工程落地 | 换到自己的项目要改哪几处，怎么注入故障验证 |
| 结语 | 这一层的设计哲学，以及一个留给读者的具体问题 |

`###` 是章内小节，编号与所属章对齐（例如 3.1 属于第三章）。

## 写作规范

[docs/deepseek-harness-writing-spec.md](./deepseek-harness-writing-spec.md) 是这个专题的写作规范：推演链、每段的写法、语言禁忌、Markdown 方言、插图规格、交互台规格、交稿清单。二十三篇都按这份规范写。

## 交互台（dsh-lab）

一个可点的图配上实现代码，点图上的节点，左边的代码跟着换。

组件约定：

- 容器：`<div class="dsh-lab" id="…">`
- 代码面板：`<div class="dsh-code-panel" data-code="key">`，多个面板靠 `data-code` 与图上的元素对应
- 可点元素：`data-pick="key"`，可以是按钮（架构 3D 层景）、SVG 节点（流程图）或消息组（时序图）
- 动画开关：`<button class="dsh-lab-play">`，用 SMIL 的 `pauseAnimations()` 停住图上的流动虚线

页面在没有 JavaScript 时仍然可读：CSS 规则让所有代码面板默认展开，脚本接管后才只显示选中的那块。`js/deepseek-harness.js` 只做切换，不生成内容；`prefers-reduced-motion` 下动画自动停。

样式在 `css/deepseek-harness-series.css`，配色用 `--dsh-*` 一组变量（品牌色 `#2f6f8f`，强调色 `#b5652f`），不与站内其它专题混用。

## 插图

SVG 放在 `images/deepseek-harness/`，命名 `dsh-*.svg`。正文里以 Markdown 图片引用：

```markdown
![Cordis 内核的四组能力](figs/dsh-cordis-core.svg)
```

生成时改写成 `/images/deepseek-harness/dsh-cordis-core.svg`，并渲染成带图注的 `figure.dsh-figure`。

插图的几何由 `scripts/deepseek-harness/check-svg.cjs` 体检：文本不能超出画布或方框，同一行不能重叠。

## 生成流水线

```text
docs/deepseek-harness-source/NN-<slug>.md   源稿（冻结）
        │  scripts/deepseek-harness/build.cjs
        ▼
2026/12/DD/deepseek-harness-NN-<slug>/index.html
        │  scripts/deepseek-harness/integrate.cjs
        ▼
专题页 / 博客面板 / 首页专题卡 / 归档 / 搜索索引 / 订阅 / 正文基准
```

| 脚本 | 作用 |
| --- | --- |
| `scripts/deepseek-harness/series.cjs` | 篇号 ↔ 标题 ↔ URL ↔ 发布日期的唯一事实源 |
| `scripts/deepseek-harness/md.cjs` | Markdown → HTML：`:::` 提示块、`![…](figs/x.svg)` 插图、表格、代码块；`<div class="dsh-lab">` 原样保留 |
| `scripts/deepseek-harness/build.cjs` | 生成文章页（锚点 `dsh-<篇>-<章>-<节>-<标题>`） |
| `scripts/deepseek-harness/integrate.cjs` | 接进全站：专题页、博客面板、首页、归档、搜索索引、订阅、正文基准、静态资源版本号 |
| `scripts/deepseek-harness/import-source.cjs` | 一次性把上游笔记站的第一辑六篇源稿冻结进 `docs/deepseek-harness-source/`；冻结后不再回读上游 |
| `scripts/deepseek-harness/fetch-upstream.py` | 按专题分片抓上游源码与中文子系统文档到本地，供写稿时查阅 |
| `scripts/deepseek-harness/check.cjs` | 专题体检：目录锚点、站内链接、插图文件、交互台的代码面板与可点元素配对 |
| `scripts/deepseek-harness/check-svg.cjs` | 插图体检：文本超出画布或方框、同一行文本重叠 |
| `scripts/deepseek-harness/check-refs.cjs` | 上游引用体检：正文里引用的上游文件路径与行号逐个对上游 HEAD 核对；上游 commit 记在 `docs/deepseek-harness-upstream.txt` |
| `scripts/deepseek-harness/audit-prose.cjs` | 正文体检：AI 味表达、同篇重复、章首同构、跨篇重复 |

改正文的流程：改 `docs/deepseek-harness-source/NN-<slug>.md` → 跑 `build.cjs` → 跑 `integrate.cjs` → 跑 `node scripts/update-manifest.cjs --write` → 跑 `node scripts/verify-articles.cjs` 与 `node scripts/verify-links.cjs`。

`integrate.cjs` 会把 `css/portal.css` 的版本号升到 v=17、`js/article-reader.js` 升到 v=3 并全站替换。改动这两个文件后要重跑它，否则浏览器会继续用旧资源。

## 上游版本

正文引用的上游 commit 记在 `docs/deepseek-harness-upstream.txt`。上游在演进，`file:line` 会漂；`check-refs.cjs` 是唯一的判据，它现查上游 HEAD，路径失效或行号越界就报错。

## 还能写什么

二十三篇覆盖的是骨架、能力面与类型。上游仓库还有 56 个 package 分组、74 篇中文子系统文档，其中一部分仍然没写。可写的候选、依据与取舍见 [扩充地图](./deepseek-harness-expansion-map.md)。

## 写作约束

- 正文里的路径与行号指向上游仓库，行号会随上游演进漂移。改动前先核对仓库当前状态。
- 结论要能落到具体入口。「插件很灵活」这类说法不进正文，能落到 `ctx.effect()`、`_refresh()`、`register()` 就落到那里。
- 代价必须写出来。每个机制都有一栏代价：多一层间接、推导出来的东西没人写文档、读到的值不一定是想要的值。
- 每篇的工程落地段要给出可注入的故障与可观察现象，条目要能回答「我的项目有没有这个问题」。
- 上游自带中文子系统文档，正文不复述它。要写的是它没写的：跨包的因果、代价、失败路径、可执行的验证。

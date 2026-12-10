# DeepSeek Harness 源码剖析 · 六篇

「DeepSeek Harness 源码剖析」专题共六篇，讲 DeepSeek 开源的 Agent 运行时 `dsh`（`deepseek-ai/deepseek-harness`）。对象是一个真实开源仓库，不是示意代码：每一篇的结论都指回具体的文件与行号，读者能自己去核对。

## 篇目结构

六篇是一条自上而下的线，前五篇各占一层，第六篇把五层合起来动态走一遍。

| 篇号 | 标题 | 讲什么 |
| --- | --- | --- |
| 01 | Cordis 内核与插件运行时 | ctx 代理、服务三角色、可回滚注册、epoch 推导、事件五模式、作用域方向 |
| 02 | 配置装配与运行时拓扑 | profile / bundle / patch 三层词汇、行模型与补丁结算、启动时序、错误归因、热重载回滚 |
| 03 | 会话日志与持久化 | 唯一事实源这条不变式怎么落地：事件三域、成功与失败分开记、投影 seam、不可变代与独占发布 |
| 04 | Agent Loop 的 turn 与 step | turn 与 step 的边界、收件箱是投影不是队列、冻结的历史、重试与取消、失败步骤的补偿 |
| 05 | 工具管线与能力缝 | 工具执行的六个关口与 fail-closed 默认值、并发屏障与结果顺序、能力缝怎么把一整族功能整体搬走 |
| 06 | 一次请求走完全程 | 架构、流程、时序三个可点视图，把一次请求的十个环节连起来 |

每篇的正文骨架固定：十个编号章节（一～十）→ `## 自检清单` → `## 小结`。`###` 是章内小节，编号与所属章对齐（例如 3.1 属于第三章）。

## 交互台（dsh-lab）

第 01 与第 06 篇带交互台：一个可点的图配上实现代码，点图上的节点，左边的代码跟着换。

组件约定：

- 容器：`<div class="dsh-lab" id="…">`
- 代码面板：`<div class="dsh-code-panel" data-code="key">`，多个面板靠 `data-code` 与图上的元素对应
- 可点元素：`data-pick="key"`，可以是按钮（架构 3D 层景）、SVG 节点（流程图）或消息组（时序图）
- 动画开关：`<button class="dsh-lab-play">`，用 SMIL 的 `pauseAnimations()` 停住图上的流动虚线

页面在没有 JavaScript 时仍然可读：CSS 规则让所有代码面板默认展开，脚本接管后才只显示选中的那块。`js/deepseek-harness.js` 只做切换，不生成内容；`prefers-reduced-motion` 下动画自动停。

样式在 `css/deepseek-harness-series.css`，配色用 `--dsh-*` 一组变量（品牌色 `#2f6f8f`，强调色 `#b5652f`），不与站内其它专题混用。

## 插图

28 张 SVG 放在 `images/deepseek-harness/`，命名 `dsh-*.svg`。正文里以 Markdown 图片引用：

```markdown
![Cordis 内核的四组能力](figs/dsh-cordis-core.svg)
```

生成时改写成 `/images/deepseek-harness/dsh-cordis-core.svg`，并渲染成带图注的 `figure.dsh-figure`。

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
| `scripts/deepseek-harness/md.cjs` | Markdown → HTML：`:::` 提示块、`![…](figs/x.svg)` 插图、表格、代码块、自检清单；`<div class="dsh-lab">` 原样保留 |
| `scripts/deepseek-harness/build.cjs` | 生成六篇文章页（锚点 `dsh-<篇>-<章>-<节>-<标题>`） |
| `scripts/deepseek-harness/integrate.cjs` | 接进全站：专题页、博客面板、首页、归档、搜索索引、订阅、正文基准、静态资源版本号 |
| `scripts/deepseek-harness/import-source.cjs` | 一次性把上游笔记站的六篇源稿冻结进 `docs/deepseek-harness-source/`；冻结后不再回读上游 |
| `scripts/deepseek-harness/check.cjs` | 专题体检：目录锚点、站内链接、插图文件、交互台的代码面板与可点元素配对 |
| `scripts/deepseek-harness/check-refs.cjs` | 上游引用体检：正文里 56 个上游文件的路径与行号逐个对上游 HEAD 核对；上游 commit 记在 `docs/deepseek-harness-upstream.txt` |

改正文的流程：改 `docs/deepseek-harness-source/NN-<slug>.md` → 跑 `build.cjs` → 跑 `integrate.cjs` → 跑 `node scripts/update-manifest.cjs --write` → 跑 `node scripts/verify-articles.cjs` 与 `node scripts/verify-links.cjs`。

`integrate.cjs` 会把 `css/portal.css` 的版本号升到 v=17、`js/article-reader.js` 升到 v=3 并全站替换。改动这两个文件后要重跑它，否则浏览器会继续用旧资源。

## 还能写什么

现有六篇覆盖的是骨架（内核 / 装配 / 状态 / 循环 / 工具 / 一次请求）。上游仓库还有 56 个 package 分组、73 篇中文子系统文档，其中约 66 个子系统还没写。可写的候选、依据与取舍见 [扩充地图](./deepseek-harness-expansion-map.md)。

## 写作约束

- 正文里的路径与行号指向上游仓库，行号会随上游演进漂移。改动前先核对仓库当前状态。
- 结论要能落到具体入口。「插件很灵活」这类说法不进正文，能落到 `ctx.effect()`、`_refresh()`、`register()` 就落到那里。
- 代价必须写出来。每个机制都有一栏代价：多一层间接、推导出来的东西没人写文档、读到的值不一定是想要的值。
- 每篇结尾的自检清单是给读者拿去用的，条目要能回答「我的插件有没有这个问题」。

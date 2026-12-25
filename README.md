<div align="center">

<img src="./images/jifu-mark.svg" alt="JiFu Lian 标记" width="96" />

# JiFu Lian · 个人技术博客

**一个记录 AI 编程、智能体系统设计、源码阅读与企业级智能体平台工程的静态博客。**

从问题出发，写清原理、实现路径和验证方法。

[![在线阅读](https://img.shields.io/badge/在线阅读-lianjifu.cn-6366f1?style=flat-square)](https://lianjifu.cn/)
[![文章](https://img.shields.io/badge/文章-343-0ea5e9?style=flat-square)](https://lianjifu.cn/archives/)
[![专题](https://img.shields.io/badge/专题-12-f97316?style=flat-square)](https://lianjifu.cn/archives/)
[![部署](https://img.shields.io/badge/部署-GitHub%20Pages-111827?style=flat-square)](https://github.com/Lianjifu/Lianjifu.github.io)
[![静态站点](https://img.shields.io/badge/类型-Static%20Site-10b981?style=flat-square)](#-技术实现)

[项目介绍](#-项目介绍) · [我的项目](#-我的项目) · [内容专题](#-内容专题) · [页面能力](#-页面能力) · [技术实现](#-技术实现) · [仓库结构](#-仓库结构) · [文档索引](#-文档索引)

</div>

---

## ✦ 项目介绍

这是 [lianjifu.cn](https://lianjifu.cn/) 的 GitHub Pages 静态发布仓库，保存全站 348 篇文章页与首页、关于页、目录、专题页的 HTML、CSS、JavaScript 和站点资源。博客关注 AI 编程与 Agent 产品工程，也记录 Claude Code 与 OpenClaw 源码、安全运营与系统运维可观测性、系统设计的原理与实战，以及企智搭数字伙伴、智能中台与管理中枢三套产品的长期研究，还有 DeepSeek Harness 运行时的源码手记。

博客文章尽量把一个主题拆成可以复查的工程问题：

| 关注点 | 内容方式 |
| --- | --- |
| 原理 | 解释概念、边界、关键机制和常见误区 |
| 实现 | 通过架构图、时序图、代码片段和模块关系说明落地路径 |
| 工程 | 关注状态、权限、可靠性、可观测性和故障恢复 |
| 验证 | 区分设计建议、代码实现、页面检查和外部运行结果 |

> 这个仓库面向网站访问者和维护者。它是**可部署的静态输出**，不是 Hexo 源仓库，也不是应用服务代码仓库。

## ✦ 我的项目

公开仓库里的五个项目，每个都在回答一个具体问题：

| 项目 | 回答的问题 | 主要技术 |
| --- | --- | --- |
| [智能系统运维 · 可观测平台](https://github.com/Lianjifu/intelligent-operations-observability-platform) | 故障感知、诊断与决策如何闭环 | Vue · Python · AIOps |
| [企智搭 · 数字伙伴平台](https://github.com/Lianjifu/QiZhiDaPartnerPlatform) | 企业如何获得 7×24 小时的陪伴式协作 | Go · TypeScript |
| [企智搭 · 智能体平台](https://github.com/Lianjifu/QiZhiDaAgentPlatform) | 中小企业如何搭建并运营自己的智能体 | Python · TypeScript |
| [企智搭 · 代码平台](https://github.com/Lianjifu/QiZhiDaCodePlatform) | Agent 如何在代码工作区里真的动手，并对每次动手负责 | Python · FastAPI · React |
| [企智搭 · 管理中枢平台](https://github.com/Lianjifu/QiZhiDaHubPlatform) | 企业的模型调用如何可控、可核算、可追溯 | Python · FastAPI · PostgreSQL |

代码平台覆盖代码生成、评审、部署全流程：改代码自动放行，跑命令与联网要人批，破坏性操作永远要人批，每一次能力调用都留痕可查；失败会变成复盘，改进落进记忆 / 技能 / 提示词三层。

管理中枢平台是这些调用背后的闸门：模型厂商、凭证、模型目录、路由规则、限流额度与合规策略装配成一条可被业务系统直接调用的通道，让每一次调用可控、可核算、可追溯。

> 项目的能力与更新状态以各仓库的 README 为准；博客文章负责记录设计取舍与验证过程。

## ✦ 内容专题

当前文章清单以 [docs/article-manifest.json](./docs/article-manifest.json) 为准，共 348 篇文章、12 个专题。

| 专题 | 篇数 | 主要内容 | 在线入口 |
| --- | ---: | --- | --- |
| 智能安全运营产品设计手记 | 31 | 安全感知、事件研判、攻击溯源、影响评估与 SOC 运营 | [安全运营专题](https://lianjifu.cn/categories/observable-security/) |
| 智能系统运维产品设计手记 | 27 | 拓扑感知、故障诊断、根因分析、决策、自动执行与 SRE Agent | [系统运维专题](https://lianjifu.cn/categories/observable-ops/) |
| OpenClaw 源码手记 | 10 | 网关而非模型、启动与九级路由、通道插件、四层身份与候选链、会话键与上下文、工具调用与钩子、一条消息的九个阶段、九段耗时、五类失败与源码目录 | [模块目录](https://lianjifu.cn/categories/openclaw/) |
| Claude Code 源码手记 | 28 | 启动、类型系统、工具、MCP、Agent 运行时、权限与工程实践 | [章节目录](https://lianjifu.cn/categories/claude-code/) |
| DeepSeek Harness 源码手记 | 23 | DeepSeek 开源 Agent 运行时 dsh，四辑二十三篇：骨架（01–06）→ 一次请求的一生（07–13）→ 请求之外（14–18）→ 类型（19–23），一条从「有哪些东西」到「一次调用怎么走」再到「类型怎么保证」的学习线 | [专题目录](https://lianjifu.cn/categories/deepseek-harness/) |
| 企智搭 · 管理中枢产品设计手记 | 22 | 企业级 AI 网关控制面 DaHub：定位、失控形态、使用者、租户与权限、接入到出账的五个阶段十一个业务篇，总体架构与十个业务域逐域拆解十一个功能篇 | [章节目录](https://lianjifu.cn/categories/hub-platform/) |
| 企智搭 · 数字伙伴产品设计手记 | 35 | 岗位数字员工的产品设计：定位、岗位、能力供给、受控协同、信任治理与运营度量 | [章节目录](https://lianjifu.cn/categories/digital-partner/) |
| 企智搭 · 智能中台产品设计手记 | 41 | 企业级智能体中台：十五个能力域的设计意图与实现机制、模块化单体的工程门禁 | [章节目录](https://lianjifu.cn/categories/agent-platform/) |
| AI 编程工程实践手记 | 5 | AI 编程、Agent 原理、Agent 产品、数字员工与 AI 办公工作台 | [五阶段阅读路径](https://lianjifu.cn/categories/ai-agent/) |
| AI 智能体系统设计手记 | 18 | 问数、问答、客服、营销、电商、文旅、运维、安全运营、合同审查、办公写作、供应链与七类岗位数字人 | [章节目录](https://lianjifu.cn/categories/agent-design/) |
| 软件系统设计手记 | 81 | 十一组递进：架构基础与方法论、架构与模式、高可用与高并发、架构安全、京东/闲鱼/美团八个真实系统的架构演进复盘、分布式系统、微服务系统、领域驱动设计、AI 时代的架构设计、AI 时代的分布式系统、AI 时代的 Agent OS 设计（推理内核、工具系统、记忆与知识、上下文工程、任务执行、长任务与持久化执行架构、分布式任务调度系统、沙箱运行时、提示词平台、接入网关、模型网关、安全治理、观测与评估、协作与进化）；每篇从一个具体场景或评审现场开篇，再摊开原理、代价与验收口径 | [分组目录](https://lianjifu.cn/categories/system-design/) |
| 系统设计实战手记 | 25 | 一道系统设计题从需求走到兜底：三篇方法论打底（作战循环、工具箱、CAP 与 BASE），八道业务系统题、存储与计算底座、实时与多媒体，最后迁移到 AI 平台；正文按事故现场开篇，沿排查顺序展开 | [层次目录](https://lianjifu.cn/categories/system-design-practice/) |

完整阅读入口：

- [博客首页](https://lianjifu.cn/)：个人介绍、项目、札记摘记和专题入口。
- [关于我](https://lianjifu.cn/about/)：技术方向、项目经历和公开资料。
- [博客目录](https://lianjifu.cn/archives/)：按专题和阅读顺序查看全部文章。

十二个专题的名称与展示顺序是全站一致的：首页专题卡、每页右上角的博客面板、归档页的品类链接与阅读路径、专题页的「探索其他专题」都按上表顺序；卡片与面板上那句副标题也取自同一份清单。这份清单的唯一事实源是 [scripts/series-catalog.cjs](./scripts/series-catalog.cjs)，改那里再跑 `node scripts/sync-series-order.cjs` 即可四处同步，`node scripts/verify-series-order.js` 可以核对；新增专题时先跑该专题的 integrate 脚本。

## ✦ 页面能力

| 能力 | 说明 |
| --- | --- |
| 统一站点界面 | 首页、关于页、目录、专题页和文章页共享导航、页脚与视觉系统。 |
| 首页动效 | 本地 Three.js 场景按需加载，支持暂停、减少动态效果和 WebGL 不可用时的静态图降级。 |
| 长文阅读 | 文章页提供静态目录、章节高亮、移动端折叠、代码复制和专题内上一篇 / 下一篇导航。 |
| Mermaid 图示 | 图示接近视口时才加载并绘制，CDN 优先、本地资源回退；支持图示放大，解析失败时保留源文本。 |
| 加载性能 | 文章页首屏不拉取图示库与图标字体；首页头像用 WebP，星空图改为分组 SVG。 |
| 响应式布局 | 面向桌面和移动端适配，浏览器检查覆盖 390px 与 1440px 等常用视口。 |
| GitHub Pages | 使用仓库根目录静态文件部署，自定义域名由 CNAME 指定为 `www.lianjifu.cn`。 |

## ✦ 技术实现

| 层次 | 当前实现 |
| --- | --- |
| 站点来源 | 早期文章页由 Hexo 生成，后七辑专题页由本仓库的生成脚本产出；两者共用同一套页面外壳与样式 |
| 页面层 | 独立 HTML、CSS 与原生 JavaScript，无构建步骤 |
| 首页场景 | 本地 Three.js 0.169.0（MIT），只在首页按需加载 |
| 文章图示 | Mermaid，按需加载，CDN 优先、本地资源回退 |
| 历史资源 | NexT、Velocity.js、Font Awesome、本地搜索等资源继续保留在旧页面 |
| 发布方式 | GitHub Pages + `CNAME`（`www.lianjifu.cn`） |

### 静态输出边界

本仓库不包含以下 Hexo 源文件：

- package.json
- _config.yml
- source/_posts/
- Markdown 原文和主题模板

源文和生成配置在独立的 Hexo 源仓库维护。修改文章或模板时，先在源仓库完成写作和生成，再把静态输出与本仓库已有页面定制进行核对。

近七辑专题（AI 智能体系统设计手记、企智搭三个专题、软件系统设计手记、系统设计实战手记、DeepSeek Harness 源码手记）的源稿与生成器在本仓库内：源稿冻结在 `docs/<专题>-source/`，生成脚本在 `scripts/<专题>/`，改完跑一次生成脚本与 integrate 即可。

~~~text
Hexo 源仓库 Markdown / 模板
              │
              ▼
        hexo generate
              │
              ▼
    核对静态输出与页面定制
              │
              ▼
       发布到 GitHub Pages
~~~

hexo clean、hexo generate、hexo server 和 hexo deploy 只应在源仓库执行；本仓库负责检查生成结果并提供可部署文件。

## ✦ 仓库结构

~~~text
.
├── index.html                    # 首页
├── about/index.html              # 关于页
├── archives/                     # 完整目录、年度与月份归档
├── categories/                   # 十二个专题入口
├── 2026/                         # 348 篇文章页面
│   ├── 05/21/                    # Claude Code 源码手记（28 篇）
│   ├── 06/10/                    # 智能安全运营产品设计手记（31 篇）
│   ├── 06/13/                    # 智能系统运维产品设计手记（27 篇）
│   ├── 08/06–08/10/              # AI 编程工程实践手记（5 篇）
│   ├── 11/07/                    # OpenClaw 源码手记（10 篇）
│   ├── 11/26–12/01/              # AI 智能体系统设计手记（18 篇）
│   ├── 12/02–12/09/              # 企智搭 · 数字伙伴产品设计手记（35 篇）
│   ├── 12/10–12/22/              # 企智搭 · 智能中台产品设计手记（41 篇）
│   ├── 12/10–2027/01/01/        # DeepSeek Harness 源码手记（23 篇）
│   ├── 12/23–12/30/              # 软件系统设计手记（83 篇）
│   └── 12/27–12/31/              # 系统设计实战手记（25 篇）
├── css/                          # 公共、专题和文章样式
├── js/                           # 导航、动效、目录和图示脚本
├── images/                       # Logo、静态背景和文章配图
├── uploads/                      # 头像等上传资源
├── lib/                          # Three.js、Mermaid 等第三方资源
├── live2dw/                      # 旧标签页使用的 Live2D 资源
├── docs/                         # 页面维护文档、系列约束、源稿和文章清单
├── scripts/                      # 生成器、正文基准重算、校验和浏览器检查脚本
├── output/playwright/            # 浏览器检查留存的截图
├── search.xml                    # 旧搜索页面使用的搜索索引（348 条）
├── atom.xml                      # Atom 订阅文件（348 条）
├── tags/                         # 旧标签页
├── _redirects                    # 专题重排前的旧 URL 跳转表（各旧路径下另有静态跳转页兜底）
├── CNAME                         # GitHub Pages 自定义域名
└── README.md
~~~

## ✦ 文档索引

| 文档 | 用途 |
| --- | --- |
| [docs/homepage.md](./docs/homepage.md) | 首页资源边界、动效降级和页面检查 |
| [docs/article-pages.md](./docs/article-pages.md) | 文章页迁移、正文基准、目录和专题导航 |
| [docs/ai-agent-series.md](./docs/ai-agent-series.md) | AI 编程工程实践手记五篇系列的顺序、定位和写作约束 |
| [docs/openclaw-series.md](./docs/openclaw-series.md) | OpenClaw 源码手记十篇系列的顺序、图示和写作约束 |
| [docs/agent-design-series.md](./docs/agent-design-series.md) | AI 智能体系统设计手记十八篇系列的骨架、生成流水线与写作约束 |
| [docs/digital-partner-series.md](./docs/digital-partner-series.md) | 企智搭 · 数字伙伴产品设计手记三十五篇系列的定位、篇目结构与术语口径 |
| [docs/agent-platform-series.md](./docs/agent-platform-series.md) | 企智搭 · 智能中台产品设计手记四十一篇系列的两层视角划分与写作约束 |
| [docs/hub-platform-series.md](./docs/hub-platform-series.md) | 企智搭 · 管理中枢产品设计手记二十二篇系列的业务段与模块段划分、术语口径与生成流水线 |
| [docs/hub-platform-source-notes/README.md](./docs/hub-platform-source-notes/README.md) | 管理中枢专题的事实底稿：架构事实、「文档与代码不一致」清单与四个业务域的细节；写新篇目前先查这里 |
| [docs/system-design-series.md](./docs/system-design-series.md) | 软件系统设计手记八十三篇十一组的分组结构、编号换算与生成流水线 |
| [docs/system-design-outline.md](./docs/system-design-outline.md) | 按知识地图重排的总纲：十一组八十三篇逐篇大纲、合并账目与验收规范 |
| [docs/system-design-ai-parallel.md](./docs/system-design-ai-parallel.md) | 传统轴与 AI 轴的约束变更对照表 |
| [docs/system-design-practice-series.md](./docs/system-design-practice-series.md) | 系统设计实战手记二十五篇的五层结构、编号换算与生成流水线 |
| [docs/deepseek-harness-series.md](./docs/deepseek-harness-series.md) | DeepSeek Harness 源码手记二十三篇的篇目结构、交互台与生成流水线 |
| [docs/deepseek-harness-roadmap.md](./docs/deepseek-harness-roadmap.md) | 同一专题的路线图：四辑的递进与每篇读完能回答什么 |
| [docs/deepseek-harness-glossary.md](./docs/deepseek-harness-glossary.md) | 同一专题的术语表：跨篇反复出现的词，每个词只定义一次 |
| [docs/deepseek-harness-expansion-map.md](./docs/deepseek-harness-expansion-map.md) | 这个专题还能写什么：上游子系统的可写性地图与加值检验 |
| [docs/deepseek-harness-writing-spec.md](./docs/deepseek-harness-writing-spec.md) | 同一专题的写作规范：每篇沿哪条线推演、哪些写法不许出现 |
| [docs/article-manifest.json](./docs/article-manifest.json) | 文章文件、正文长度和 SHA-256 基准 |
| [lib/three/README.md](./lib/three/README.md) | 本地 Three.js 来源和许可证 |

## ✦ 作者

<div align="center">

<img src="./uploads/avatar.webp" alt="JiFu Lian 的头像" width="96" />

**JiFu Lian**

[个人网站](https://lianjifu.cn/) · [GitHub](https://github.com/Lianjifu) · [知乎](https://www.zhihu.com/people/lian-ji-fu)

</div>

---

<div align="center">

[回到顶部](#jifu-lian--个人技术博客)

Made with curiosity and code by JiFu Lian.

</div>

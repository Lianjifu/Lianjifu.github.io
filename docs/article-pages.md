# 文章页维护

290 篇文章采用首页公共导航及页脚，正文使用 `css/article.css`；OpenClaw 十篇另加 `css/openclaw.css`，AI 智能体系统设计手记二十一篇另加 `css/agent-design.css`，「企智搭 · 数字伙伴产品设计手记」三十五篇另加 `css/partner-series.css`，「企智搭 · 智能中台产品设计手记」四十一篇另加 `css/agent-platform-series.css`，「软件系统设计手记」五十二篇和「Agent OS 设计手记」三十三篇共用 `css/system-design-series.css`，「DeepSeek Harness 源码手记」二十三篇另加 `css/deepseek-harness-series.css`，加载顺序在 `article.css` 之后。文章目录为静态 HTML，`js/article-reader.js` 增强高亮、移动展开、焦点和代码复制。图示及引导表折叠由 `js/article-diagrams.js` 保留原实现。文章页不再加载 NexT 启动脚本、旧侧栏或搜索。

站点 Logo 与 favicon 统一使用 `images/jifu-mark.svg` 的六边形 JL 标记，避免继续显示 NexT 默认 N 图标。

文章页的元信息图标（日历、分类、标签）用页面自带的 SVG sprite（`i-calendar`、`i-folder`、`i-tags`）绘制，不再引用 Font Awesome——91 个文章页原本只为这两个字形引入 148 KB 图标字体。旧的 `/tags/`、`/archives/2026/` 页面仍使用 Font Awesome，不受影响。

图示按需加载：Mermaid 的 554 KB 运行时只有在图示接近视口时才下载，读者停在文章开头不会拉取这份资源。`js/article-diagrams.js` 用 IntersectionObserver 判断图示是否进入视口（提前 600 px），命中后下载 Mermaid，并按离视口的远近依次绘制。加载中的图示显示占位框而不是源码。页面 `<head>` 预连接 `cdn.jsdelivr.net`，命中后能立即开始下载。

`docs/article-manifest.json` 记录专题顺序、URL、正文长度和 SHA-256。`node scripts/verify-articles.cjs` 核对正文是否改变。合法修改正文后需重新审核并更新对应基准：`node scripts/update-manifest.cjs` 先打印将要变更的条目，确认后加 `--write` 重写清单。基准只覆盖 `post-body` 正文元素，不含目录、翻页等外壳，改外壳不会让它失效。

迁移前运行 `node scripts/migrate-articles.cjs` 预检查；`--write` 写入并在系统临时目录保存备份。脚本检测到新版外壳时退出，防止重复迁移。重新生成 Hexo 页面后应在独立副本验证再应用。

浏览器检查：`playwright-cli run-code --filename=scripts/verify-articles-browser.js`。全量检查 390/1440px 横向溢出、目录数量和导航高亮；样本检查移动目录、菜单和无 JavaScript 阅读。图示仍包含原文 Mermaid 解析失败的情况，本次只迁移外壳，正文及图示源文本保持一致。

图示改为按需加载后，浏览器检查不再等待图示渲染。要确认图示本身能画出来，需滚动经过图示再统计 `.mermaid svg` 数量：滚动到底后应有 `.mermaid svg` 与 `.mermaid` 数量相等、`.mermaid-error` 为 0。

上一篇和下一篇依照各专题页中的顺序生成，首尾不跨专题。旧正文中的章节导航保留在原始内容中但隐藏，避免与统一底部导航重复。

## 博客面板文案

全站每一页右上角的「博客」折叠面板里，十三个专题的名称与副标题是一份固定文案，同一份 HTML 出现在文章页、专题页、归档、首页与关于页。改文案要全量替换，不要只改专题页：

```bash
grep -rl "旧文案" --include="*.html" . | xargs sed -i '' 's/旧文案/新文案/g'
```

名称与顺序的事实源是 `scripts/series-catalog.cjs`，改那里，再跑

```bash
node scripts/sync-series-order.cjs
```

即可把全站页面的面板、首页专题卡、归档目录与专题页「探索其他专题」一起对齐。新增专题时，先跑该专题的 integrate 脚本接进全站，再跑同步脚本把顺序拉齐。

当前十三个专题（顺序即展示顺序）：

| 分类 | 名称 | 面板副标题 |
| --- | --- | --- |
| `observable-security` | 智能安全运营产品设计手记 | 感知、研判与响应 |
| `observable-ops` | 智能系统运维产品设计手记 | 故障诊断与自动化执行 |
| `openclaw` | OpenClaw 源码手记 | 个人 AI 网关的完整链路 |
| `claude-code` | Claude Code 源码手记 | Agent 源码与运行机制 |
| `deepseek-harness` | DeepSeek Harness 源码手记 | 从插件内核拆到跨进程契约 |
| `hub-platform` | 企智搭 · 管理中枢产品设计手记 | 企业级 AI 网关的治理控制面 |
| `digital-partner` | 企智搭 · 数字伙伴产品设计手记 | 企业级数字员工平台的岗位化设计 |
| `agent-platform` | 企智搭 · 智能中台产品设计手记 | 企业级智能体中台的工程化实现 |
| `ai-agent` | AI 编程工程实践手记 | 从个人交付到数字员工平台 |
| `agent-design` | AI 智能体系统设计手记 | 三篇总纲与十八类 Agent 的系统设计 |
| `system-design` | 软件系统设计手记 | 架构基础、DDD、AI 时代与微服务 |
| `agent-os` | Agent OS 设计手记 | 从推理内核到运行时与治理 |
| `system-design-practice` | 系统设计实战手记 | 二十五道系统设计题，从需求走到兜底 |

这段文案最终来自 Hexo 源仓库的布局模板。重新生成 Hexo 输出前要在源仓库同步，否则会被覆盖回旧文案。

## 正文排版口径

全站正文首行统一空两字符（`text-indent: 2em`）。规则只作用于 `.post-body` 的直接子段落：引用块、列表项、思考笔记等嵌套段落不参与缩进。十三个专题的写法不同，但口径一致：

- Claude Code 源码手记、智能安全运营产品设计手记、智能系统运维产品设计手记：由 `css/article.css` 按 `data-series` 统一覆盖；智能系统运维产品设计手记的引言面板 `.oc-lead` 样式在 `css/ops-series.css` 里定义。
- AI 编程工程实践手记五篇：在页面内联样式里定义，01–03 用 `.post-body > p`，04、05 用 `.post-body .content-block > p`。
- OpenClaw 十篇：在 `css/openclaw.css` 里定义。
- AI 智能体系统设计手记二十一篇：在 `css/agent-design.css` 里定义。
- 「企智搭 · 数字伙伴产品设计手记」三十五篇：在 `css/partner-series.css` 里定义；专题入口页另用 `css/partner-index.css`。
- 「企智搭 · 智能中台产品设计手记」四十一篇：在 `css/agent-platform-series.css` 里定义；专题入口页另用 `css/agent-platform-index.css`。
- 「软件系统设计手记」与「Agent OS 设计手记」：在 `css/system-design-series.css` 里定义；专题入口页另用 `css/system-design-index.css`。
- 「系统设计实战手记」二十五篇：在 `css/system-design-practice-series.css` 里定义；专题入口页另用 `css/system-design-practice-index.css`。目录只列六个大段（`data-toc-mode="h2"`），子小节带编号、正文里能扫到。
- 「DeepSeek Harness 源码手记」二十三篇：在 `css/deepseek-harness-series.css` 里定义；专题入口页另用 `css/deepseek-harness-index.css`。交互台由 `js/deepseek-harness.js` 驱动，点图上的节点左边的代码跟着换；没有脚本时所有代码块默认展开。

展示性段落用类名排除，不参与缩进：文末的修订说明统一标记为 `note-meta`，AI 编程工程实践手记的分节摘要为 `section-summary`，OpenClaw 与 AI 智能体系统设计手记的导语、指标行、提示面板首行分别是 `oc-lead`、`oc-metric`、`oc-callout-lead`。

改动 `css/article.css` 后要同步升文章页里的 `?v=` 参数；改正文 HTML 要重跑 `node scripts/update-manifest.cjs --write`。

浏览器检查：`playwright-cli run-code --filename=scripts/verify-indent-browser.js`。全量核对 112 篇正文段落的首行缩进是否等于两个字符、嵌套段落是否未被缩进，并抽查三个专题一篇的 390/1440px 横向溢出。

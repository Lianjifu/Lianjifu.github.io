# Repository guidance for Claude Code

## 项目概览

这是部署到 [lianjifu.cn](https://lianjifu.cn) 的个人技术博客静态输出仓库。站点由 Hexo 生成，当前页面包含 320 篇文章、12 个专题：智能安全运营产品设计手记（31）、智能系统运维产品设计手记（27）、OpenClaw 源码手记（10）、DeepSeek Harness 源码手记（23）、企智搭 · 管理中枢产品设计手记（22）、企智搭 · 数字伙伴产品设计手记（35）、企智搭 · 智能中台产品设计手记（41）、AI 编程工程实践手记（5）、AI 智能体系统设计手记（20）、软件系统设计手记（58）、Agent OS 设计手记（22）、系统设计实战手记（25）。

本仓库不包含 Hexo 源文和构建配置，不要在这里运行生成命令或引入应用依赖。Markdown、模板和 `_config.yml` 位于独立的 Hexo 源仓库；这里的 HTML、CSS、JavaScript 与资源是可部署产物，并包含已同步的页面定制。

## 目录结构

- `index.html`：首页；`about/`：关于页；`archives/`：十二专题完整目录。
- `categories/ai-agent/`、`categories/openclaw/`、`categories/observable-security/`、`categories/observable-ops/`、`categories/agent-design/`、`categories/digital-partner/`、`categories/agent-platform/`、`categories/hub-platform/`、`categories/system-design/`、`categories/agent-os/`、`categories/system-design-practice/`：专题页。`categories/index.html` 当前不存在。
- `2026/`：310 篇文章、`2027/`：10 篇文章，文章清单和正文基准在 `docs/article-manifest.json`。
- `css/`、`js/`：公共页面、专题页和文章阅读层；`css/observable-security-series.css` 是「智能安全运营产品设计手记」专题正文专用样式，`css/openclaw.css` 是 OpenClaw 专题正文专用样式，`css/agent-design.css` 是 AI 智能体系统设计手记专题正文专用样式，`css/partner-series.css` 是「企智搭 · 数字伙伴产品设计手记」专题正文专用样式，`css/hub-platform-series.css` 是「企智搭 · 管理中枢产品设计手记」专题正文专用样式，`css/hub-platform-index.css` 是它的专题入口页样式，`css/agent-platform-series.css` 是「企智搭 · 智能中台产品设计手记」专题正文专用样式，`css/system-design-series.css` 是「软件系统设计手记」专题正文专用样式，`css/system-design-practice-series.css` 是「系统设计实战手记」专题正文专用样式，`css/deepseek-harness-series.css` 是「DeepSeek Harness 源码手记」专题正文与交互台专用样式，`css/system-design-practice-index.css` 是它的专题入口页样式；`images/`、`uploads/`、`lib/`：站点资源。
- `docs/`：页面及系列维护文档、专题源稿；「企智搭 · 管理中枢产品设计手记」另有[大纲与术语口径](docs/hub-platform-series.md)，源稿在 `docs/hub-platform-source/`，事实底稿在 `docs/hub-platform-source-notes/`（架构事实与「文档与代码不一致」清单，写新篇目前先查这里）；「DeepSeek Harness 源码手记」另有[路线图](docs/deepseek-harness-roadmap.md)（四辑的递进与每篇的入口）与[术语表](docs/deepseek-harness-glossary.md)（跨篇反复出现的词，每个词只在那里定义一次，页面在 `/categories/deepseek-harness/glossary/`）；「智能系统运维产品设计手记」的源稿在 `docs/observable-ops-source/`，写作规范与生成流水线见 [observable-ops-writing-spec.md](docs/observable-ops-writing-spec.md) 与 [observable-ops-series.md](docs/observable-ops-series.md)。`scripts/`：专题生成器、全站接线、专题顺序同步、正文基准重算、正文校验和浏览器检查脚本；`scripts/about/` 是「关于我」页的生成器（`data.cjs` 存文案、`shell.html` 存页面外壳、`build.cjs` 组装），`scripts/lib/` 放各专题共用的图示渲染与几何体检。五个受保护专题（`ai-agent`、`agent-design`、`system-design`、`agent-os`、`system-design-practice`）的门禁由 `scripts/protected-gate.cjs` 统一注入：专题页整页隐藏、归档页按分区隐藏；站内其它地方的受保护入口——首页专题卡、每页右上角的博客面板、专题页的「探索其他专题」、「关于我」页的专题链接——点击都先弹密码框而不是直接进入，解锁状态只存在当前标签页。改了密码用 `node scripts/set-protected-password.cjs <专题目录名> <新密码>`，它会自动升资源版本号并重刷门禁页，浏览器不会继续用旧配置。

`scripts/series-catalog.cjs` 是十二个专题名称与顺序的唯一事实源。
- `search.xml`：320 条搜索索引；`atom.xml`：320 条 Atom 订阅；`CNAME`：自定义域名。

首页与主要页面共享 `css/portal.css`、`js/portal.js`。首页的 Three.js 场景在 `js/thought-space.js` 中按需加载，并提供静态图、暂停和减少动态效果降级。文章页使用 `css/article.css`、`js/article-reader.js` 和 `js/article-diagrams.js`，支持目录高亮、移动端折叠、代码复制和 Mermaid 图示；OpenClaw 专题的图示按自然宽度绘制，容器可横向滚动。

## 本地预览

在仓库根目录运行：

```bash
python3 -m http.server 4000 --bind 127.0.0.1
```

然后访问 <http://127.0.0.1:4000/>。静态资源使用根路径，必须通过 HTTP 服务预览，不要直接双击 HTML 文件。停止服务按 `Ctrl+C`。本地检查若受代理影响，使用 `curl --noproxy '*' -I http://127.0.0.1:4000/`。

## 修改边界

- 保留用户已有改动，严格限定在当前需求范围内。
- 修改 CSS/JS 后同步更新 HTML 中的 `?v=` 版本参数，避免缓存旧资源。
- 修改文章正文前先阅读 `docs/article-pages.md`；正文基准变更后用 `node scripts/update-manifest.cjs --write` 更新 `docs/article-manifest.json`，并重新审阅专题、归档、搜索索引和订阅文件。
- 重新生成 Hexo 输出可能覆盖这里的页面定制。生成前在源仓库同步模板，或在独立副本中验证后再应用。
- 不在代码、日志或文档中写入密钥、令牌或个人敏感信息。

## 验证命令

无需安装 npm 依赖即可执行正文、结构、语法与 XML 检查：

```bash
# 专题顺序
node scripts/sync-series-order.cjs         # 按专题清单重排全站四处界面（博客面板、探索其他专题、首页专题卡、归档页）

# 正文基准
node scripts/verify-articles.cjs           # 320 篇正文哈希与页面外壳
node scripts/verify-links.cjs              # 全站站内链接与锚点是否都指向真实位置
node scripts/verify-projects.cjs           # 首页项目卡与「关于我」实践清单是否同一批项目、同一句话；关于我页的十二个专题链接与名称
node scripts/about/build.cjs               # 生成「关于我」页面
node scripts/protected-gate.cjs           # 给五个受保护专题页与归档页注入密码门禁
node scripts/verify-protected-gates.cjs   # 门禁与密码配置体检（顺带核对 portal.js 的门禁资源版本与各页面的受保护入口标记）
node scripts/bump-assets.cjs portal.css   # 改了 CSS/JS 之后升全站 ?v= 版本号（不带参数就升到当前最大值 +1）
node scripts/update-manifest.cjs            # 试跑，打印哪些正文变了
node scripts/update-manifest.cjs --write    # 复核后重写基准

# 三个专题的结构、文字与锚点体检
node scripts/observable-security/build.cjs --all # 「智能安全运营产品设计手记」全部重建
node scripts/observable-security/check.cjs      # 结构体检：四段、引言、CTA、目录与列表
node scripts/observable-security/audit-prose.cjs # 正文体检：AI 味、同篇重复、跨篇重复、段首同构
node scripts/observable-security/audit-links.cjs # 正文锚点体检
node scripts/observable-ops/build.cjs --all      # 「智能系统运维产品设计手记」全部重建
node scripts/observable-ops/check.cjs --all      # 结构体检：五段、引言、CTA、目录与字数、插图与清单对齐
node scripts/observable-ops/audit-prose.cjs      # 正文体检：AI 味、同篇重复、跨篇重复、段首同构
node scripts/observable-ops/audit-links.cjs      # 正文锚点体检
node scripts/observable-ops/make-figures.cjs     # 按 scripts/observable-ops/figs/*.json 生成全部插图
node scripts/observable-ops/check-svg.cjs        # 插图几何体检：文字不出画布、不出方框
node scripts/partner/check.cjs
node scripts/partner/audit-prose.cjs
node scripts/partner/audit-links.cjs
node scripts/partner/check-svg.cjs        # 插图几何体检：文字不出画布、不出方框、XML 合法
python3 scripts/partner/make-figs.py       # 生成手写 SVG 插图；archify 密图用 scripts/partner/make-archify-figs.cjs 加工
node scripts/hub-platform/check.cjs     # 「企智搭 · 管理中枢产品设计手记」结构体检
node scripts/hub-platform/audit-prose.cjs
node scripts/hub-platform/audit-links.cjs
node scripts/agent-platform/check.cjs
node scripts/agent-platform/audit-prose.cjs
node scripts/agent-platform/audit-links.cjs
node scripts/system-design/lint-source.cjs # 源稿体检：front matter、标题层级、插图、独立成篇
node scripts/system-design/check.cjs       # 专题结构体检：锚点、链接、插图与独立成篇
node scripts/system-design/check-svg.cjs    # 插图几何体检：文本是否超出画布或方框、同一行是否重叠
python3 scripts/system-design/make-lifecycle-figs.py   # 重生成「任务执行与生命周期管理」一篇的十二张插图
python3 scripts/system-design/make-boundary-figs.py  # 重生成「系统边界与核心职责」一篇的插图
node scripts/system-design/make-capability-figs.cjs     # 重生成「能力组织与架构设计」一篇的插图
python3 scripts/system-design/make-security-figs.py     # 重生成「安全治理与运行保障」一篇的插图
python3 scripts/system-design/make-evolution-figs.py    # 重生成「能力进化与持续优化」一篇的插图
node scripts/system-design-practice/check.cjs   # 「系统设计实战手记」结构体检：两类文体、图表、锚点与独立成篇
node scripts/system-design-practice/audit-prose.cjs # 正文体检：AI 味、同篇与跨篇重复、段首同构
node scripts/system-design-practice/check-svg.cjs   # SVG 插图几何体检
node scripts/system-design-practice/audit-figures.cjs # 图示分布、图注与孤立 SVG 审计
node scripts/deepseek-harness/check.cjs     # 「DeepSeek Harness 源码手记」体检：目录锚点、插图与交互台
node scripts/deepseek-harness/check-svg.cjs  # 插图几何体检：文本是否超出画布或方框、同一行是否重叠
node scripts/deepseek-harness/audit-prose.cjs # 正文体检：AI 味表达、同篇重复、章首同构、跨篇重复
python3 scripts/deepseek-harness/find-dupes.py 0.7 # 跨篇近重复：字符二元组 Dice 相似度，0.7 以上视为同一句模板话
node scripts/deepseek-harness/check-refs.cjs # 上游源码引用体检：路径与行号是否还有效（需联网）

# 语法
node --check js/portal.js
node --check js/article-reader.js
node --check js/article-diagrams.js
for f in scripts/*.cjs scripts/lib/*.cjs scripts/partner/*.cjs scripts/agent-platform/*.cjs scripts/hub-platform/*.cjs scripts/observable-ops/*.cjs; do node --check "$f"; done

# 索引与订阅
xmllint --noout search.xml atom.xml
git diff --check
```

浏览器检查需使用 Playwright CLI，先在仓库根目录起预览服务：

```bash
python3 -m http.server 4000 --bind 127.0.0.1
mkdir -p output/playwright
npx --yes --package @playwright/cli playwright-cli -s=blog-check open http://127.0.0.1:4000/ --headed
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/verify-homepage.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/verify-series-order.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/verify-articles-browser.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/agent-platform/verify-mermaid.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/partner/verify-mermaid.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/partner/verify-figures.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/hub-platform/verify-browser.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/observable-ops/verify-figures.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/observable-ops/verify-browser.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/about/verify-browser.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/system-design/verify-agent-os-browser.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/system-design/verify-agent-os-groups.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check run-code --filename=scripts/verify-portal-gate.js
npx --yes --package @playwright/cli playwright-cli -s=blog-check close
```

浏览器脚本是 Playwright CLI 的函数表达式，不能直接用 `node` 执行。各脚本的通过标准：

| 脚本 | 通过标准 |
| --- | --- |
| `verify-articles.cjs` | 输出 `320 exact article-body hashes and modern shells verified` |
| `verify-links.cjs` | 输出「全站链接与锚点全部有效」：站内路径与 `#fragment` 都能落到真实文件与真实 id |
| `verify-projects.cjs` | 输出「两处的项目名称、描述与仓库地址全部一致；关于我页的十二个专题链接与名称也对得上」：首页项目卡与「关于我」实践清单逐条对齐，关于我页覆盖十二个专题且名称与 `series-catalog.cjs` 一致 |
| `system-design/lint-source.cjs` | 输出「源稿体检：N 篇，格式、插图与独立成篇全部通过」；正文不得出现跨章节引用或同系列篇目链接；front matter 里 slug / section 与篇目表不一致只提醒 |
| `system-design/check.cjs` | 输出「软件系统设计手记 58 篇、Agent OS 设计手记 21 篇，目录锚点 …，全部通过」：锚点、站内链接、插图与独立成篇全部有效 |
| `system-design/check-svg.cjs` | 新增插图必须通过；不带参数时全量查，存量里有几张旧图的标注文字略超出方框，未改动 |
| `system-design/verify-agent-os-browser.js` | `pages` 22，`failures` 与 `errors` 均为空：Agent OS 设计手记 00–21 二十二页的 SVG 插图全部加载，1440px 与 390px 无横向溢出 |
| `system-design/verify-agent-os-groups.js` | `groups` 6、`pages` 22，`failures` 与 `errors` 均为空：Agent OS 专题页六组（组序号 01–06）、侧栏分组导航与锚点落位、归档页六张分篇卡、22 篇 kicker 与所属分组一致，1440px 与 390px 无横向溢出 |
| `system-design-practice/check.cjs` | 输出「25 篇，两类文体与独立成篇检查全部通过」：方法论与独立系统设计各守六段结构，图示、篇幅、锚点、目录与页面外壳完整，不允许跨篇引用或同系列篇目链接；图示不设固定数量 |
| `system-design-practice/audit-prose.cjs` | AI 味、同篇重复、跨篇重复、段首同构全为 0 |
| `system-design-practice/check-svg.cjs` | 输出「插图体检：N 张，文本都在画布与方框之内，全部通过」 |
| `system-design-practice/audit-figures.cjs` | 输出「图示审计：25 篇，SVG … 张，Mermaid … 张」「图示结构审计通过」；提示项需逐条复核 |
| `system-design-practice/verify-browser.js` | `pages` 25，`failures` 与 `errors` 均为空：25 页所有 SVG 加载、Mermaid 全部绘制，1440px 与 390px 无横向溢出 |
| `deepseek-harness/check.cjs` | 输出「23 篇，746 个目录锚点，109 张插图，14 个交互台，全部通过」：目录锚点、站内链接、插图文件与交互台的代码面板 / 可点元素配对全部有效 |
| `deepseek-harness/check-svg.cjs` | 输出「插图体检：110 张，文本都在画布与方框之内，XML 全部合法，全部通过」：几何之外还查 XML 合法性——正文里写了 `<Foo>` 这类泛型而没转义时，浏览器会整张拒绝渲染，几何检查看不出这个问题 |
| `deepseek-harness/check-refs.cjs` | 输出「引用体检：路径与行号全部有效」：正文里 282 个上游文件的引用逐个对上游 HEAD 核对；拿不到网络时整体跳过 |
| `partner/audit-prose.cjs`、`agent-platform/audit-prose.cjs`、`hub-platform/audit-prose.cjs` | AI 味、同篇重复、开头同构、跨篇重复全为 0；管理中枢另有「段落起头同构」一项；智中台另有「分层越界」一项 |
| `partner/check-svg.cjs` | 输出「插图体检：N 张，文本都在画布与方框之内，XML 全部合法，全部通过」：手写与 archify 加工的插图都要过几何与 XML 两道检查 |
| `partner/verify-figures.js` | `figures` N、`failures` 与 `errors` 均为空：插图全部加载且有图注，宽窄分类正确，宽画布的密图两次截图不同（动画在跑），1440px 与 390px 无横向溢出，目录条数与正文标题数一致 |
| `verify-homepage.js` | `passed` 46 项，含「博客面板含十二个专题」 |
| `verify-series-order.js` | `passed` 71 项：首页卡片、博客面板、归档品类链接与阅读路径、专题页「探索其他专题」四处名称与顺序一致，另核对首页卡片与博客面板的副标题等于清单里的 `short`，以及「关于我」页的专题链接按清单排序并覆盖全部十二个专题 |
| `verify-articles-browser.js` | `pages` 320，`failures` 与 `errors` 均为空 |
| `hub-platform/verify-browser.js` | `pages` 22，`failures` 与 `errors` 均为空：管理中枢专题 22 页的 Mermaid 全部绘出，且 1440px 与 390px 都无横向溢出 |
| `observable-ops/check.cjs` | 输出「✓ NN 业务 … · 目录 N 条 · 段落 5 · 小节 6–10 · 子小节 ≥6 · 中文 5000–6600 字 · 表格 ≤5 · Mermaid 4–6」；插图 3–5 张且与 `scripts/observable-ops/figs/<source>.json` 逐张对齐，图注逐字一致 |
| `observable-ops/check-svg.cjs` | 输出「插图体检：N 张，文本都在画布与方框之内，全部通过」 |
| `observable-ops/verify-figures.js` | `figures` N、`failures` 为空：在真实浏览器里量每张 SVG 的文字边界，文本不出画布、不出方框 |
| `observable-ops/verify-browser.js` | `pages` 27，`failures` 与 `errors` 均为空：27 页 Mermaid 全部绘出、插图全部加载、1440px 与 390px 无横向溢出 |
| `about/verify-browser.js` | `failures` 与 `errors` 均为空：关于我页 7 个 section、5 张关注方向卡、5 条实践、3 个首屏数字，1440px 与 390px 无横向溢出；五个受保护专题的链接带锁标记，点击先弹密码框而不是直接进入，错误密码被拒绝 |
| `verify-portal-gate.js` | `failures` 与 `errors` 均为空：首页五张受保护专题卡与博客面板里的五个受保护入口都带拦截标记，点击先弹密码框、错误密码被拒、解锁前不跳转；七个未受保护专题照旧直接进入 |
| `agent-platform/verify-mermaid.js`、`partner/verify-mermaid.js` | `failures` 与 `errors` 均为空，图示全部绘制；它会等图示画完（最长 90 秒），需要能访问 cdn.jsdelivr.net |

布局通过不代表所有 Mermaid 源图均无解析错误——图示要单独跑 `verify-mermaid.js`，它靠真实滚轮滚动逼出 IntersectionObserver 的绘制。

五个受保护专题（`ai-agent`、`agent-design`、`system-design`、`agent-os`、`system-design-practice`）的门禁由 `scripts/protected-gate.cjs` 统一注入：专题页整页隐藏、归档页按分区隐藏；站内其它地方的受保护入口——首页专题卡、每页右上角的博客面板、专题页的「探索其他专题」、「关于我」页的专题链接——点击都先弹密码框而不是直接进入，解锁状态只存在当前标签页。改了密码用 `node scripts/set-protected-password.cjs <专题目录名> <新密码>`，它会自动升资源版本号并重刷门禁页，浏览器不会继续用旧配置。

`scripts/series-catalog.cjs` 是十二个专题名称与顺序的唯一事实源。改专题名或顺序后，先跑 `node scripts/sync-series-order.cjs` 把全站四处界面按清单重排，再用 `verify-series-order.js` 核对四处是否已经一致；新增专题时先跑该专题的 integrate 脚本，再跑同步脚本。

## 内容与发布工作流

```text
独立 Hexo 源仓库写作 → hexo generate → 核对静态输出与定制 → 发布到 GitHub Pages
```

`hexo clean`、`hexo generate`、`hexo server` 和 `hexo deploy` 只在源仓库执行。本仓库负责检查生成结果和提供静态部署文件。

## 已知限制

Mermaid 使用 CDN 优先、本地资源回退（`/lib/mermaid.min.js`）。本地回退只在 CDN 加载**失败**时触发；CDN 只是慢时，页面会一直等它，短时间内保持 Mermaid 源文本。`atom.xml` 曾因 `ATT&CK` 未转义导致严格 XML 解析失败，已于 2026-11-26 转义修复，`atom.xml` 与 `search.xml` 现可通过 `xmllint --noout`。

更多细节见：

- `README.md`：站点说明、结构和完整维护流程。
- `docs/homepage.md`：首页资源边界与动效降级。
- `docs/article-pages.md`：文章页迁移、正文校验和导航规则。
- `docs/ai-agent-series.md`：AI 编程工程实践手记五篇系列的顺序与写作约束。
- `docs/openclaw-series.md`：OpenClaw 源码手记十篇系列的顺序、图示与写作约束。
- `docs/observable-security-series.md`：智能安全运营产品设计手记三十一篇的篇目结构、四段推演链、生成流水线与去 AI 味规范。
- `docs/agent-design-series.md`：AI 智能体系统设计手记二十篇系列（方法论总纲、通用架构总纲加十八篇场景）的分篇与四段推演链、生成流水线与术语口径；去 AI 味词汇表与格式规范见 `docs/agent-design-writing-spec.md`。
- `docs/digital-partner-series.md`：「企智搭 · 数字伙伴产品设计手记」三十三篇系列的定位、篇目结构、生成流水线与术语口径。
- `docs/system-design-series.md`：「软件系统设计手记」五十八篇八组与「Agent OS 设计手记」二十二篇六组（设计方法论 00–04、总览与内核能力 05–09、平台资产与执行运行时 10–14、接入与治理 15–18、协作与事件 19–20、能力演进与自我优化 21）的分组结构、编号与生成流水线；另有 [总纲](docs/system-design-outline.md)。
- `docs/system-design-practice-series.md`：「系统设计实战手记」二十五篇的两类文体（三篇方法论 + 二十二篇独立系统设计）、五个主题分组与生成流水线；写作规范见 `docs/system-design-practice-writing-spec.md`。
- `docs/agent-platform-series.md`：「企智搭 · 智能中台产品设计手记」四十一篇系列的两层视角划分、篇目结构、生成流水线与术语口径。
- `docs/hub-platform-series.md`：「企智搭 · 管理中枢产品设计手记」二十二篇系列的业务段与模块段划分、篇目结构、术语口径与生成流水线。
- `docs/hub-platform-source-notes/`：「企智搭 · 管理中枢产品设计手记」的事实底稿——架构事实、「文档与代码不一致」清单与四个业务域的细节；事实以代码为准。
- `docs/deepseek-harness-series.md`：「DeepSeek Harness 源码手记」二十三篇的篇目结构、交互台组件与生成流水线；另有[路线图](docs/deepseek-harness-roadmap.md)与[术语表](docs/deepseek-harness-glossary.md)。
- `docs/observable-ops-series.md`：「智能系统运维产品设计手记」二十七篇的篇目结构、术语口径与生成流水线；写作规范见 [observable-ops-writing-spec.md](docs/observable-ops-writing-spec.md)，源稿在 `docs/observable-ops-source/`，插图清单在 `scripts/observable-ops/figs/`、生成的 SVG 在 `images/observable-ops/`，全系列插图一览见 [observable-ops-figures.md](docs/observable-ops-figures.md)。

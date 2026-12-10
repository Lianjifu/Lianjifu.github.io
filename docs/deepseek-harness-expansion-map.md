# DeepSeek Harness 源码剖析 · 扩充地图

这张地图回答一个问题：**现有六篇之外，这个专题还能写什么、值得写什么、不值得写什么。**

结论先说：能，而且空间比预期大。上游 `deepseek-ai/deepseek-harness` 现在是 56 个 package 分组、7,176 个非测试 TypeScript 文件、73 篇中文子系统文档（连同一篇索引共 74 篇）。现有六篇覆盖的是「骨架」（内核 / 装配 / 状态 / 循环 / 工具 / 一次请求），剩下的能力面几乎整块没写。

但这张地图同时给出约束：上游**自己就有中文文档**（73 篇子系统文档 + 23 篇顶层文档，合计约 2.4 MB）。所以每写一篇都要先过「加值检验」——上游已经写清楚的部分，博客拿什么加值。

## 一、勘察方法（可复现）

```bash
# 1. 全仓文件树（28,849 条，含目录）
curl -s -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/deepseek-ai/deepseek-harness/git/trees/HEAD?recursive=1"

# 2. 逐个文件取源码或文档（raw 端点，不受 clone 体积影响）
curl -s "https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/HEAD/<path>"
```

勘察时锁定的上游 HEAD：`da0d9842537f4ce472691d53ad9467eaa5a0b0a8`。

| 维度 | 数量 |
| --- | ---: |
| 仓库文件（blob） | 25,279 |
| `packages/` 分组 | 56 |
| `packages/` 非测试 `.ts` / `.tsx` | 7,176 |
| `vendor/`（cordis、loader、include、logger、hmr 等） | 375 |
| `apps/`（Web、桌面端） | 1,844 |
| `docs/`（含 73 篇中文子系统文档与 23 篇顶层文档） | 1,555 |
| `scripts/` | 529 |

**现有六篇共引用 56 个上游文件，全部路径有效、行号未越界**（`vendor/cordis/src/{fiber,context,registry,reflect,service,events}.ts`、`packages/core/agent-loop/src/agent.ts`、`packages/core/tools/src/pipeline.ts`、`packages/boot/app-boot/src/index.ts` 等）。这一条由 `scripts/deepseek-harness/check-refs.cjs` 每次现查，结论随上游 HEAD 变。

## 二、现有六篇覆盖到哪里

| 博客篇 | 覆盖的上游范围 | 对应的上游文档 |
| --- | --- | --- |
| 01 Cordis 内核与插件运行时 | `vendor/cordis` 九个文件 | `docs/cordis-primer.zh.md`、`docs/cordis-api/`、`docs/subsystems/scope.zh.md` |
| 02 配置装配与运行时拓扑 | `packages/boot/{app-boot,plugin-manager,plugin-market,hmr,cmdline}` | `docs/subsystems/boot.zh.md`（44 KB）、`docs/config-catalog.zh.md`（314 KB） |
| 03 会话日志与持久化 | `packages/core/session*`、`packages/session/*` | `docs/subsystems/session.zh.md`（86 KB）、`persistence.zh.md`、`session-projection.zh.md` |
| 04 Agent Loop 的 turn 与 step | `packages/core/{agent-loop,agent}` | `docs/subsystems/core.zh.md`（55 KB） |
| 05 工具管线与能力缝 | `packages/core/tools` + 15 条能力清单 | `docs/subsystems/tools.zh.md`（62 KB）、`docs/capability-seams.zh.md`（76 KB）、`docs/tool-catalog.zh.md` |
| 06 一次请求走完全程 | 跨层导览 | `docs/architecture.zh.md`、`docs/module-graph.zh.md`（163 KB）、`docs/agent-lifecycle.zh.md` |

未覆盖的上游子系统约 **73 个中的 66 个**。

## 三、A 档：能独立成篇

判据：① 有一条独立的问题线，不是别人的附属；② 有明确的失败语义或边界可以验证；③ 上游有成体系的文档可以交叉核对；④ 体量够撑起一篇。

体量一栏是该范围内非测试 `.ts` / `.tsx` 文件数（不含测试与 `node_modules`）。

| 篇号 | 标题 | 上游范围（源文件数） | 这篇要回答的问题 | 上游文档 |
| --- | --- | ---: | --- | --- |
| 07 | 模型接入层 | `packages/llm` 190（`llm` / `llm-deepseek` / `llm-pi-ai` / `token-meter` / `llm-retry`） | provider 抽象到底抽象了什么；七种流式词汇怎么定义；动态增减工具为什么需要 beta 通道；路由与重试归谁 | `subsystems/llm-streaming.zh.md`（64 KB）、`docs/deepseek-llm-api-wire-extensions.zh.md` |
| 08 | 沙箱与执行边界 | `packages/sandbox` 55 + `packages/spill` 17 + `packages/guard` 4 + `fs-sandbox` / `bash-sandbox` / `pwsh-sandbox` | 三档文件访问策略怎么落成强制；装不上沙箱时怎么 fail-closed；上下文溢出、工具超时、重复调用这三道守门各拦什么 | `subsystems/sandbox.zh.md`、`subsystems/spill.zh.md`、`subsystems/environment.zh.md` |
| 09 | 权限、审批与交互回合 | `packages/interaction` 39（`user-approval` / `permission-presets` / `user-questions` / `action-cards` / `tool-ask-user`） | 审批的标识、结果、审计怎么走；预设与 `custom` 的关系；模型提问后人类回答怎么回到会话里 | `subsystems/approval.zh.md`、`subsystems/permission-presets.zh.md`、`subsystems/user-questions.zh.md` |
| 10 | 外部能力怎么接进来 | `packages/mcp` 66 + `packages/skill` 26 + `packages/extensions` 85 + `packages/boot/plugin-market` | MCP 客户端 / 管理 / 资源三块怎么分工；技能的多来源发现与优先级；插件市场与推荐链路 | `subsystems/mcp.zh.md`、`subsystems/skills.zh.md`、`subsystems/extensions.zh.md` |
| 11 | 子智能体与跨进程委派 | `packages/subagent` 131 + `packages/team` 21 + `packages/acp` 19 | 子运行时怎么被激活、隔离、回收；进程内 spawn 与 fork 的差别；把子智能体交给 ACP / Codex / Claude Code 时边界落在哪 | `subsystems/subagent.zh.md`（37 KB）、`subsystems/agent-team.zh.md`、`subsystems/claude-code-mods.zh.md` |
| 12 | 编排与脚本化 | `packages/workflow` 29 + `packages/ptc-runtime` 74 | `agent()` / `parallel()` / `pipeline()` / `phase()` 四种编排原语怎么组合；宿主函数作为程序全局变量的绑定模型 | `subsystems/workflow.zh.md`、`subsystems/ptc-runtime.zh.md` |
| 13 | 长任务、调度与目标 | `packages/schedule` 59 + `packages/jobs` 23 + `packages/goal` 23 | 定时任务的重复规则有哪几种输入；后台作业的输出环；跨进程重启的目标怎么记轮次（上限 256） | `subsystems/schedule.zh.md`（18 KB）、`subsystems/jobs.zh.md`（26 KB）、`subsystems/goal.zh.md` |
| 14 | 上下文预算：注入、计量与压缩 | `packages/context` 41 + `packages/compaction` 33 + `packages/llm/token-meter` 12 | 上下文从哪来（会话引用 / 时间 / 指令 / 文件引用）；token 怎么量；什么条件下触发压缩、压完保留什么 | `subsystems/compaction.zh.md`、`subsystems/token-meter.zh.md`、`subsystems/session-reference.zh.md`、`subsystems/system-prompt.zh.md` |
| 15 | 工作区、变更与交付物 | `packages/workspace` 6 + `packages/deliverables` 25 | 工作区是什么实体、谁拥有它；一轮改了哪些文件怎么被记录；`PresentedFile` 与「交付」的差别 | `subsystems/workspace.zh.md`（43 KB）、`subsystems/deliverables.zh.md` |
| 16 | 持久化的另一半 | `packages/storage` 24 + `packages/session/session-persistence-sqlite` 120 | 第 03 篇只讲了 JSONL 一侧；SQLite 后端的域 / 版本 / 打开语义有什么不同；`ctx.storage` 为什么不碰 IO | `subsystems/persistence.zh.md`（23 KB）、`subsystems/storage.zh.md` |
| 17 | 前端、网关与信任边界 | `packages/api` 248（9 个 controller）+ `packages/host` 67 + `packages/client` 2,345 | 双通道（HTTP POST + WebSocket）为什么这样切；浏览器侧的信任检查拦的是什么；多端怎么保持同一份状态 | `subsystems/web-client.zh.md`、`subsystems/web-server.zh.md`、`docs/api-gateway.zh.md` |
| 18 | 会话检索与反馈 | `packages/session-query` 52 + `packages/feedback` 11 | 逻辑记录与提供方无关的过滤器怎么定义；会话谱系怎么表达；反馈的持久化与并发约定 | `subsystems/session-query.zh.md`、`subsystems/feedback.zh.md` |

篇号按**叙事顺序**排，不按包的大小排：模型（07）→ 执行（08）→ 人（09）→ 外部（10）→ 派生（11）→ 编排（12）→ 时间（13）→ 上下文（14）→ 产物（15）→ 存储（16）→ 触达（17）→ 回看（18）。读者从最上游一路读到最下游，每一篇都能接住上一篇。

**这十二篇已经全部写完（第二辑 07–18）。** 写作路径先按 07、08、09 三篇试点跑通——这三块是 dsh 与其它 Agent 框架差别最大的地方（provider 抽象、沙箱强制、人的介入），失败语义最硬（流式词汇、fail-closed、审批协议都有明确契约），上游文档也最成体系，可以直接用来交叉核对——三篇跑通后再铺开其余九篇。

## 四、B 档：并入某篇当一章

体量或问题线不足以独立成篇，但内容实。括号里是建议并入的目标篇。

| 子系统 | 上游文档 | 并入 |
| --- | --- | --- |
| filesystem 全家（`tool-fs` 22、`tool-fs-search` 8、`fs-patch` 4、`fs-observation-policy`） | `subsystems/filesystem.zh.md`（36 KB） | 08 执行边界 |
| shell / subprocess（`shell` 57、`subprocess` 62） | `subsystems/shell.zh.md`、`subsystems/subprocess.zh.md` | 08 执行边界 |
| terminal / lsp | `subsystems/terminal.zh.md`、`subsystems/lsp.zh.md` | 08 执行边界 |
| plan-mode / todo | `subsystems/plan.zh.md`、`subsystems/todo.zh.md` | 12 权限与交互 或 16 长任务 |
| preset（agent-preset、persona） | `packages/preset` 10 | 13 上下文预算 |
| skills / extensions / plugin-market | 见 A 档 10 | 10 |
| account / credentials / identity | `subsystems/account.zh.md`、`subsystems/credentials.zh.md` | 11 前端与网关 |
| connector / im（飞书、企微、钉钉、腾讯会议、Linear、Notion） | `subsystems/im.zh.md`（25 KB） | 10 或独立一篇「渠道接入」 |
| session-telemetry / product-telemetry / otel | `subsystems/session-telemetry.zh.md`、`subsystems/otel.zh.md` | 13 或 11 |
| conversation / slots / sidebar-right / client-modules | `subsystems/conversation.zh.md`、`slots.zh.md`、`sidebar-right.zh.md` | 11 前端与网关 |
| settings / working-directory | `subsystems/settings.zh.md`、`working-directory.zh.md` | 14 工作区 |
| browser-use / computer-use / read-aloud / voice-input / translation | 各 3–17 KB | 12 权限与交互（合成一篇「人机交互面」） |
| session-title / session-query / feedback | 见 A 档 18 | 18 |
| ssh | `subsystems/ssh.zh.md` | 08 执行边界 |
| packages/util（package-manifest、official-bundles、plugin-market-index、ripgrep、crypto） | `packages/util` 103 | 02 配置装配 |

## 五、C 档：不值得写

| 范围 | 体量 | 不写的理由 |
| --- | ---: | --- |
| `packages/client/ui-*`（20 余个 UI 包） | 2,100 TS | 前端实现细节，不是架构主题；写出来会变成组件说明书 |
| `packages/experimental/*`（liveshare、cua、forge、inspector、client-ui-forge、worktree、timeline 等 18 个子包） | 1,966 TS | 实验特性，接口与目录变动快，写完即过期 |
| `packages/test-support`、`scripts/`、`benchmarks/`、`native/`、`python/` | 1,000+ 文件 | 工程设施，与运行时语义无关 |
| `docs/upgrade-guide`、`docs/persistence-changes` | 1,044 文件 | 版本迁移流水账，是变更记录不是设计说明 |
| `packages/bundle/*` 中除 base 外的组合包 | 36 TS | 与第 02 篇重叠，且只是配置差异 |
| `docs/{config-catalog,persistence-catalog,module-graph,tool-catalog,capability-seams}.zh.md` | 1,024 KB | 生成出来的目录，博客不适合复述；写文章时当索引用 |

## 六、每篇都要过的加值检验

上游已经有中文文档，这既是弹药也是威胁：**复述文档没有价值**。每篇动笔前先回答三个问题。

1. **上游写清楚了什么？** 把对应的 `docs/subsystems/*.zh.md` 读完，列一张「上游已覆盖」清单。这张清单不进正文，但要用来确认每一节都是上游没写的。
2. **博客补的是什么？** 现有六篇的稳定配方是四件套：
   - **跨包的因果链**：不写「这个包提供什么服务」，写「A 改了配置，B 的注册就失效，因为 C 的 epoch 变了」。
   - **代价**：每个机制一栏代价，写清它在什么规模、什么时刻开始咬人（第 01 篇的「账单」表、第 09 节的写法）。
   - **失败路径**：不是失败会抛什么错，而是失败时状态停在哪、下一次谁来收拾。
   - **可执行的验证**：第 10 章永远是「运行期怎么验证」，给出注入什么故障、期望什么现象。
3. **这篇与前六篇的接口在哪？** 每篇开头都要接上一篇的结论、结尾都要指向下一篇，否则就退化成一篇孤立的子系统说明。

## 七、引用漂移体检

上游在演进，任何 `file:line` 都会漂。这不是常态问题，是常态。

体检脚本已经写好：`scripts/deepseek-harness/check-refs.cjs`。

```bash
node scripts/deepseek-harness/check-refs.cjs           # 核对路径与行号
node scripts/deepseek-harness/check-refs.cjs --write   # 顺便记下上游 HEAD 的 commit
```

它做三件事：

- 从 `docs/deepseek-harness-source/` 的正文里抽出全部 `路径:行号` 形式的引用；
- 对上游 HEAD 的文件树核对路径是否还在（改名 / 移动是最常见的失效）；
- 取回被引用文件的内容，核对行号有没有超过文件总行数（文件被删减的信号）。

上游 commit 记在 `docs/deepseek-harness-upstream.txt`，当前值 `da0d9842`。**建议把这个 commit 写进每篇文章末尾**——读者能知道这篇写的是哪个版本的源码，比在正文里逐处标注版本号省事；上游一更新，跑一次体检就能看出哪些引用已经漂了。

体检目前只查路径与行号，「行号还在但指向的代码已经变了」这种失效查不出来。写新篇时可以顺手加一条抽样规则：取被引行前后各 20 行，检查正文里提到的标识符（比如某个函数名）是否还在。

## 八、工作量估算

| 档位 | 篇数 | 单篇正文 | 合计 | 备注 |
| --- | ---: | ---: | ---: | --- |
| 现有六篇 | 6 | 约 26,000 字符 | 156,000 | 已上线 |
| 试点三篇（07–09） | 3 | 约 26,000 字符 | 78,000 | 含图（每篇 4–6 张）与一个交互台 |
| A 档全量（07–18） | 12 | 约 26,000 字符 | 312,000 | 需要第二辑的篇号与归档小节 |
| B 档并章 | 14 个子系统 | 约 2,000 字符/处 | 28,000 | 分散进 A 档各篇 |

单篇的固定成本：写源稿（约 1 稿）、画图（4–6 张 SVG）、接生成脚本（`build.cjs` / `integrate.cjs` 已支持任意篇数，改篇号表即可）、跑校验、加引用体检。

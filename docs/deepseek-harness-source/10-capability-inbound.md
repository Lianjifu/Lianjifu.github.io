---
title: 外部能力接入
desc: DeepSeek Harness 源码手记第 10 篇：MCP 的连接、舰队与资源三块怎么分工，工具命名与按需装载的契约，技能的多来源发现与优先级，以及插件市场与动态插件怎样接进同一棵树。
date: 2026-12-19
section: 源码手记
slug: capability-inbound
---

外部能力在这套运行时里不是一种东西，是三种。MCP 服务器提供一组远端工具，技能提供一段带 frontmatter 的 Markdown，插件提供一段要跑起来的代码。三者共同的地方只有一处：代码不在本仓库。差别在形态、模型何时看见它、失败时谁收场。

它们在 `ctx` 里的位置也不同。MCP 客户端只 `inject` 工具注册表，自己不发布共享服务；MCP 管理器发布 `ctx.mcpManager`，MCP 资源发布 `ctx.mcpResources`；技能注册表发布 `ctx.skills`；插件则直接落进 Cordis 的注册与 `ctx.effect`。位置决定归属：谁创建连接，谁在卸载时收尾，谁有权重试，都写在这几个服务名和包的边界里。

真正难的不是把能力接进来，是接进来之后还能被稳定引用。名字要在宿主内唯一、可预测、模型能引用；时机决定模型看见的是全部工具还是一份目录；归属决定连接断了谁重连、重连预算用完谁收拾。这三件事在任何一条接入路径上都要有答案，只写在文档里的答案不算。

这里追两条流。第一条从一份 MCP 配置进去，经过管理器、客户端、传输与工具同步，停在模型面前的一张工具表上；失败的那条也走一遍，看 `failOnStartupError` 为假时连接怎么进入重连预算，预算耗尽之后状态停在哪。第二条从技能目录进去，看多个 provider 的候选怎么合并、层与层谁赢，以及模型怎样先拿到目录、再按名字取正文。下一篇转到子智能体与跨进程委派：外部能力有了自己的进程之后，权限边界要重画一次。

## 一、接入面：工具、指令、代码，三套归属

外部能力这个词在源码里没有对应包，它是一组接入路径的统称。MCP 服务器接进来的是工具，技能接进来的是指令，插件接进来的是代码。三者如果共用一个扩展点、一个 loader，写起来快，语义会被压平：一段代码起不来要让整次加载回滚，一条连接断了只需要重试，一个文件读不出来只该警告。三种后果被一个 catch 接住，最严的那条会先松掉。这套代码在别处的选择相反：工具管线的六个关口全部倒向拒绝，审批服务缺失即拒绝，沙箱不可用即失败。

所以接入的第一件事是拆契约。接口回答你能调我什么，契约回答我进来之后你必须给我什么。契约里最要紧的是三项：外部能力叫什么名字，什么时候出现在模型面前，出事之后谁有权重试、谁有权放弃。三项都要能在代码里指出行号，只写在文档里的是许诺。契约不是抽象口号。MCP 的公共名、技能的作用域名、插件的服务名，都是契约的具体形态；它们都在能力进来之前就定好，而不是等实现写完再补。

:::key
名字、时机、归属，三项都要有代码位置。少一项，故障就会漂到别的层去。
:::

MCP 这条路径接进来的是工具。一个 MCP 服务器跑在别处，或者跑在本地子进程里，通过协议暴露工具。宿主连上去，把服务器报的工具翻译成宿主工具，注册进 `ctx.tools`。这条路径在 `packages/mcp/` 下分成三块：客户端负责连接与工具同步，管理器负责把多个来源合成一支舰队，资源包负责三个共享工具。客户端只 `inject` 工具注册表，自己不发布共享服务；管理器发布 `ctx.mcpManager`；资源包发布 `ctx.mcpResources`。

技能接进来的是指令。一个技能是 Markdown 加一段 frontmatter：名字、描述、什么时候用。宿主把名字和描述放进模型的目录，正文等模型调用 `skill` 工具时再取。`ctx.skills` 是这条路径的契约，`packages/skill/skill` 是定义方，`skill-filesystem` 是本地 provider，`tool-skill` 是消费者。provider 可以来自本地文件、远端服务或运行时注册，注册表只关心它报上来的候选和正文。

归属在三个包里各有落点。MCP 客户端的连接由 client 包自己拥有，插件释放时连接关闭、工具注销（`packages/mcp/mcp-client/src/index.ts:10`）。MCP 管理器挂载的实例跑在管理器的 fiber 下面，管理器释放时所有实例一起退（`packages/mcp/mcp-manager/src/index.ts:18`）。技能的资源提供方由连接拥有，作用域释放时移除注册（`packages/mcp/mcp-resources/src/index.ts:99`）。

插件接进来的是代码。它可以是一个插件包，也可以是一段运行时装进去的动态插件。宿主把它挂进同一棵 Cordis 树，让它拿到 `ctx` 上的服务。插件市场读用户配置的索引，HTTP 或 `git+`（`packages/boot/plugin-market/src/index-url.ts:13`），给模型一个 `plugin_market` 工具（`packages/boot/plugin-market/src/tools.ts:97`）。它只列不装，结果里带着精确的安装目标和 registry，由 `plugin_manager` 的 `install_bundle` 去执行。索引是 format-1 JSON，错误码分得很细（`packages/boot/plugin-market/src/types.ts:11`）：`invalid-index-url` 指 URL 本身不合法，`fetch-failed` 指取不到，`invalid-index` 指取到了但不是合法索引，`path` 字段指出 JSON 里出问题的那一处，`unknown-plugin` 指索引里没有这个插件。错误码分得细，安装失败时用户能直接看到索引里哪一处不对，而不是只收到一句「安装失败」。代价是模型看到一个包名也装不了，中间隔着一个 `plugin_manager` 的安装流程，那条流程有自己的校验。

插件推荐是模型与安装之间的一道闸。模型能做的只有发一张卡（`enable_official_plugin`，`packages/extensions/plugin-recommendations/src/index.ts:98`），卡上写着插件名。只有人点了，profile 才会变：已装的走 `setBundleEnabled`，没装的走 `installBundle`（`packages/extensions/plugin-recommendations/src/index.ts:197`）。同一个包还注册了一个技能 `official-plugins`（`packages/extensions/plugin-recommendations/src/skill.ts:80`），正文里带一份官方插件与连接器的目录，插件管理器一有变化，目录就失效重算（`packages/extensions/plugin-recommendations/src/skill.ts:116`）。

另一条推荐走的是技能。用户说「给我做个页面」，模型加载 `personalized-pages` 技能，技能正文里先附一份现有能力清单，让模型别重复造已有的东西（`packages/extensions/creation-recommendations/src/skill.ts:27`）。这份清单同样来自插件管理器的实时列表。

动态插件是最彻底的一种接入。一段动态插件分两半：Host 半跑在 `node:vm` 的独立 realm 里，Node API 被换成 `ctx.fs` / `ctx.web` / `ctx.bash`（`packages/extensions/cordis-host-runner/src/sandbox.ts:1`）；Client 半要人批准，Host 激活永远在 Client 加载之前（`packages/extensions/cordis-client-runner/src/client/orchestrator.ts:3`），浏览器页面激活时不加载任何动态包，只有模型发起或人按了卡片才加载（`packages/extensions/cordis-client-runner/src/client/index.ts:6`）。

![插件接入的两条链：市场到人点击，动态代码到人批准](figs/dsh-inbound-plugin-chain.svg)

三条路径的权限边界也不在同一个地方。MCP 工具走普通工具管线，审批与守卫按第 05 篇的六道关口走，外部服务器只是工具定义的一个来源。技能是指令，不调用工具，它改的是模型接下来怎么想，所以边界在装进来的时候：谁能往技能目录里放文件，谁能注册一个 provider。动态插件是代码，边界由第 08 篇的沙箱与第 09 篇的审批管。挂的是什么，就归谁管。

三者的生命周期长度也不同。MCP 连接可以断线重连，技能文件可以在下一次发现时消失，插件 fiber 卸载时要把注册全部撤销。接入层如果只提供一个 install 入口，没有对应的 uninstall 路径，这三种生命周期就都收不了尾。

把三者放在不同包里，不只是代码组织问题。归属写进类型签名，就没法随手改：一个 provider 的注册是别人的 effect，你不能替它决定什么时候死。归属不清的接入方式，最后一定变成没人负责，连接断了没人重连，工具注销了没人补，技能目录坏了没人知道。

第 05 篇的扩展面表把接入能力压成了三行短句。按包拆开，实际是这些层：

| 第 05 篇的一行 | 拆开后是几层 | 谁拥有 |
| --- | --- | --- |
| MCP 客户端 | 连接、命名、换代、重连 | `mcp-client` 包 |
| MCP 管理 | 配置来源、协调、状态、Remote 操作 | `mcp-manager` 包 |
| （表里没有）MCP 资源 | 共享工具、scope 提供方 | `mcp-resources` 包 |
| 技能 | 注册表、provider、消费者 | `skill` / `skill-filesystem` / `tool-skill` 三个包 |
| （表里没有）插件接入 | 市场、推荐、动态插件 | `boot/plugin-market`、`extensions/*` |

这张表说明服务名与包名在三处分别怎么落地。MCP 这条路的契约是 `ctx.tools` 与 `ctx.mcpManager`：客户端只消费 `ctx.tools`，管理器发布 `ctx.mcpManager`，资源包发布 `ctx.mcpResources`，换一个 MCP 实现，只要还往 `ctx.tools` 注册同名工具，调用点一行不改。技能这条路的契约是 `ctx.skills`，换远程 provider，消费方一行不改。插件这条路的契约是 Cordis 的注册与 `ctx.effect`，包名可以变，服务名不变。

第 05 篇那句「选择权在配置里，不在代码里」在这里要修正一处。MCP 服务器的选择确实在配置里：`Config.servers` 或插件的 `register()`。服务器名字不是纯配置，它是作用域内被占用的资源，两个来源撞名会在配置校验阶段报错（`packages/mcp/mcp-manager/src/index.ts:138`）。名字是契约的一部分，就要有人守。

![三条接入路径：接进来的是不同的东西](figs/dsh-inbound-paths.svg)

## 二、MCP 的连接、舰队与资源是三块

`packages/mcp/` 下面有四个包，接进来的能力只由三个负责。分清这三个，MCP 这条路径就好读了。

一次接入按这个顺序走：配置或插件注册贡献一条服务器条目；manager 建 `McpClientHost`，校验、挂载、探测、授权；host 把 client 包挂起来；client 建传输、协商协议、拉工具列表；每个工具按公共名翻译后进 `ctx.tools`；模型看到的是这一代工具表。它不知道工具来自哪台服务器，也不需要知道；公共名是唯一线索，serverName 藏在名字里。任何一步失败，都回到下面那个分叉：启动期失败回滚，运行期失败进重连预算。

这几步的失败后果不一样。传输建不起来，client 的 `apply` 还没完成，激活就失败；连上了但 `tools/list` 取不齐，`syncTools` 在取数阶段抛，上一代工具保持不动；取数成功但注册冲突，整代回滚。把这三类失败都塞进一个 catch，启动期的回滚和运行期的重连就会混在一起，日志里只剩一句连接失败。

### 2.1 client：一台服务器一个连接

`packages/mcp/mcp-client` 的 `apply` 本身就是一个连接插件（`packages/mcp/mcp-client/src/index.ts:151`）。一个实例对应一台服务器，要多台就多挂几个实例。它注入 `tools`，不发布任何共享服务。原因是每台服务器都有自己的传输、工具代和失败状态。把这些塞进一个全局服务，服务名会变成所有服务器的联合体，一台断线会影响所有人。共享的部分被推到 resources 包里，client 只保留连接。

它做四件事。建立传输，stdio 子进程或 Streamable HTTP，完成协议协商（`packages/mcp/mcp-client/src/generation.ts:39`）；把服务器的工具列表翻译成宿主工具，同步进工具注册表（`packages/mcp/mcp-client/src/tools.ts:193`）；工具列表变了就换代，旧的注销，新的注册（`packages/mcp/mcp-client/src/tools.ts:278`）；把失败分类成 code，`MCP_TOOL_ERROR`（`packages/mcp/mcp-client/src/tools.ts:503`）、`MCP_CONNECTION_CLOSED`（`packages/mcp/mcp-client/src/generation.ts:74`）、`MCP_SERVER_UNAVAILABLE`（`packages/mcp/mcp-client/src/tools.ts:229`）。

### 2.2 manager：舰队只负责编排

`packages/mcp/mcp-manager` 自己不连任何服务器。它把两个来源的条目合成一个实例集合，然后增删改。第一个来源是 `Config.servers`，Settings 里的易变配置，用户改了就重算（`packages/mcp/mcp-manager/src/index.ts:46`）；第二个来源是插件通过 `register()` 贡献的条目，在插件活着期间有效（`packages/mcp/mcp-manager/src/index.ts:185`）。

管理器的连接能力是借的。它创建一个 `McpClientHost`，由 host 去校验、挂载、探测、授权（`packages/mcp/mcp-client/src/host.ts:90`）。host 挂载的其实是 client 包本身，所以重连预算、清理预算这些概念都住在 client 里，manager 只决定什么时候换、什么时候重启。

两个来源分开，是为了让用户配置与插件贡献各自有生命周期。用户改 Settings，重算的是配置那一半；插件卸载，消失的是 `register()` 那一半，另一半不受影响。manager 还负责状态，它知道哪些实例在连、哪些在等凭据、哪些在等授权，外部读到的是这部状态机，不是日志里的一行字。注入故障时应该把断点放在 client 的传输层，观察 manager 的条目怎么变。

### 2.3 resources：三个共享工具

`packages/mcp/mcp-resources` 提供三个共享工具：`list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource`（`packages/mcp/mcp-resources/src/tools.ts:31`）。它们注册一次，被所有可见的服务器共用。

资源工具不放在 client 里，原因是调用方要显式指定服务器名，而哪些服务器可见是 scope 相关的。同一个模型在不同 agent 组合下看到的服务器集合不同。资源工具如果挂在 client 上，每台服务器都要注册一份同名工具，注册表立刻冲突。于是资源被抽成一个共享服务，client 只贡献一个提供方（`packages/mcp/mcp-resources/src/index.ts:26`）。

换一组 agent 组合，能看见的那批服务器就换一批。资源工具的调用方要自己报出服务器名，所以它必须先知道当前 scope 里有哪些服务器可见；这个解析发生在请求之前，不会把请求发给一个不可见的服务器。

共享工具的挂载规则是首个提供方出现时注册，最后一个消失时注销（`packages/mcp/mcp-resources/src/index.ts:94`）。代价是只要这个 scope 里还有一台连着的服务器，三个工具就一直在模型面前，哪怕模型不打算读资源。

![MCP 三块：连接、舰队、资源](figs/dsh-inbound-mcp-trio.svg)

### 2.4 失败以后：重连预算与健康的空

client 的 `apply` 是 `async` 的，它要等初始连接和首次工具同步结束才算激活完成（`packages/mcp/mcp-client/src/index.ts:213`）。这里有一个分叉。`failOnStartupError` 为真（默认是假，`packages/mcp/mcp-client/src/config.ts:64`），初始连接失败就让插件激活失败，Cordis 回滚这次加载。为假，记一条错误，然后进 supervisor 的重连策略。这个默认值是刻意的。初始连接失败通常是一次网络抖动或凭据还没准备好，直接让插件激活失败会把一次可恢复的故障升级成启动故障；先记错误再重连，给了连接自己恢复的机会。

重连有上限。默认 `maxAttempts` 是 10，`initialDelayMs` 500，`maxDelayMs` 30000（`packages/mcp/mcp-client/src/connection.ts:52`）。第 10 次失败之后日志是「giving up after 10 consecutive failed reconnect attempts — tools unregistered; reload the plugin or restart the Host to reconnect」（`packages/mcp/mcp-client/src/connection.ts:265`）。

最后半句是重点：放弃之后要人来收拾。工具被注销了，插件还挂着，只是没有工具。这不是失败态，是一种健康的空。状态机里它仍然可读，`closed`、`waiting-credentials`、`waiting-authorization`、`connecting`、`connected`、`reconnecting` 六个值（`packages/mcp/mcp-client/src/types.ts:44`），manager 有 `list()` 和 `watch()` 两个读取口（`packages/mcp/mcp-manager/src/index.ts:163`）。

对模型来说，健康的空表现为工具表里少了这一批工具。它发起调用会得到工具不存在，而不是连接错误。这个区别对排障有用：工具不存在说明插件还活着、只是没有工具；连接错误说明传输层还在重试。

## 三、名字就是契约

外部能力进入宿主，必须先拿到一个宿主内唯一、可预测、模型能引用的名字。这套运行时给每类能力都留了名字空间。

### 3.1 公共名的两条规则

MCP 工具的公共名是 `mcp__<serverName>__<rawToolName>`。`serverName` 来自配置，`rawToolName` 来自服务器自己。公共名由一个纯函数算出（`packages/mcp/mcp-client/src/tools.ts:155`）。规则只有两条，每条都有来由，顺序也不能反。先判断干净情况，再判断越界；大多数名字原样保留，只有越界的才进规范化。这样公共名在常见情况下可读，只有少数极端名字付出哈希的代价。

干净情况原样输出。`mcp__` 前缀加 serverName，加 `__`，加 rawName，一个字符都不改。

越界就规范化加哈希。越界有两种：字符集不合规，只允许 `[A-Za-z0-9_-]`（`packages/mcp/mcp-client/src/tools.ts:125`）；或者总长超过 64（`packages/mcp/mcp-client/src/tools.ts:122`）。越界时先把非法字符换成 `_`，再截断到 `64 - 12 - 1 = 51`，最后拼上 12 位 SHA-256（`packages/mcp/mcp-client/src/tools.ts:159`）。

为什么是 64？这是模型接口的函数名契约，不是这里自己定的规矩。为什么截断之后要加哈希？截断会把两个不同身份压成同一个名字。两个服务器各有一个叫 `query_database_records` 的工具，规范化之后前缀一模一样，不加哈希就撞名。哈希把身份钉死，它是 `(serverName, rawName)` 的指纹。

代价是一旦发生规范化，公共名对人类不可读。日志里看到的是 `mcp__crm__query_database_records_3f2a1c9d8e7b` 这种形状，要回溯到原始身份，得同时知道 serverName 和 rawName。这是可诊断性与命名稳定性的直接交换。

![工具名字的派生规则](figs/dsh-inbound-tool-name.svg)

### 3.2 serverName 是作用域里被占用的资源

serverName 的取值范围是 `[A-Za-z0-9_-]{1,32}`（`packages/mcp/mcp-client/src/config.ts:26`），比工具名的上限短，因为 `mcp__` 和分隔符要占位置。

更重要的是它的作用域。每个注册 scope 一份保留表，用 `WeakMap` 按 scope 挂住（`packages/mcp/mcp-client/src/index.ts:57`）。同一个 scope 里两个实例用同一个 serverName，第二个在挂载时就抛（`packages/mcp/mcp-client/src/index.ts:173`）。跨 agent scope 可以复用同一个名字。

这带来一个不太直觉的后果：名字冲突是运行期错误，不是配置校验错误。配置文件里写两遍同样的 serverName，启动时才会炸。manager 把这件事提前了，配置来源与插件注册来源在配置校验阶段就对撞（`packages/mcp/mcp-manager/src/index.ts:138`）。同一个名字，manager 管的时候是早失败，直接挂 client 的时候是晚失败。

这也意味着配置作者不能把 serverName 当成注释里随便写的标签。它在 scope 里是键，键被占用，第二个实例就起不来。跨 agent scope 可以复用同一个名字，是因为两个 scope 的保留表互不可见，不是因为名字本身可以重复。

### 3.3 同名工具在取数阶段就挡住

服务器自己报了两个同名的工具，`syncTools` 在取数阶段就抛错，上一代工具保持不动（`packages/mcp/mcp-client/src/tools.ts:209`）。这个顺序很重要：先取齐，再换代，避免模型看到半代工具。半代比旧代更糟：旧代至少是完整的，半代会让模型以为某个工具消失了。取数失败不动注册表；取数成功但注册冲突，则把这一代整体回滚，模型要么看到完整的一代，要么一个都看不到（`packages/mcp/mcp-client/src/tools.ts:290`）。

代价是换代期间工具列表有一个空窗，旧的已注销，新的还没注册完（`packages/mcp/mcp-client/src/tools.ts:279`）。模型在那一瞬间发起调用，会看到工具不存在。调用点无法区分这是换代空窗还是工具真的被删了，所以换代要尽量短。

### 3.4 服务名是契约，包名是实现

插件没有公共名这个概念，它提供的是服务名。`ctx.mcpManager` 是契约，`packages/mcp/mcp-manager` 是实现；`ctx.skills` 是契约，`packages/skill/skill` 是实现。换包不换服务名，调用点一行不改。

名字一旦被写进模型发出的工具调用里，它就成了持久化协议的一部分。会话日志里存着旧名字，改名等于让历史会话里的调用全部失效。技能的名字也有同样的约束，公共名是 kebab-case，正则写死在注册表里（`packages/skill/skill/src/index.ts:25`），同一个可见作用域里不能有两个同名技能。

## 四、技能的分层发现与按需装载

技能这一侧和 MCP 是两套机制，回答的是同一个问题：外部的东西怎么进来。MCP 接进来的是工具，技能接进来的是指令，装载时机也不同。

### 4.1 注册表只做三件事

`ctx.skills`（`packages/skill/skill/src/index.ts:365`）自己不产生任何技能。它只做三件事：合并各 provider 报上来的候选，裁决重名，按需加载正文。

provider 是接口，两个方法：`list()` 报候选，`get()` 按候选取正文（`packages/skill/skill/src/index.ts:256`）。注册是同步的，远程初始化与发现都推迟到 `list()` 的 await 阶段（`packages/skill/skill/src/index.ts:399`）。注册同步、发现异步，是为了让插件加载不被远端服务拖住。插件挂载时只登记一个 provider，真正去列远端技能发生在第一次 `list()` 时；远端慢，慢的是发现，不是启动。

### 4.2 跨层最近的赢，rank 只在层内

技能注册表用的是分层结构，和工具注册表同源。注册落在调用方 context 的 scope 对应的层：宿主行与仓库插件落全局层，agent preset 常驻组合挂载的插件落该 preset 的层。换一个 preset，看到的就是另一套技能，因为注册跟着 preset 的层走，而不是留在全局层。

读取时把全局层与观察 scope 的链合并。两条规则要分开看（`packages/skill/skill/src/index.ts:564`）。跨层，最近的层直接赢得重名，先来的远祖层被整体替换掉。跨层替换是整层替换，不是逐名合并。近层只要有一个同名技能，远祖层的那一个就整体消失，不会留下一个「近层没有、远祖层补上」的混合目录。层内，rank 小者优先，再比 provider 注册顺序，再比 provider 内部顺序（`packages/skill/skill/src/index.ts:820`）。

所以 rank 只在层内才有意义。项目的 `.dsh/skills` 覆盖用户的 `~/.dsh/skills`，不是因为 100 比 400 小，而是因为它们在不同层。同一层里的 provider 可以互相覆盖，但跨层不能靠调小 rank 去抢。想覆盖远祖层的技能，只能把技能放进更近的层。

本地 provider 的六级 rank 是写死的常量（`packages/skill/skill-filesystem/src/index.ts:41`）：项目 `.dsh/skills` 100、项目 `.agents/skills` 200、自定义目录 300、用户 `~/.dsh/skills` 400、用户 `~/.agents/skills` 500、随包目录 600（`packages/skill/skill/src/index.ts:32`）。六种根的组装在 `packages/skill/skill-filesystem/src/index.ts:287`。

有一处要单独拎出来：运行时直接注册的技能 rank 是 250（`packages/skill/skill/src/index.ts:29`），夹在项目 `.agents` 200 和自定义目录 300 之间。运行时装进去的技能会盖掉用户的自定义目录，盖不掉项目的 `.agents`。这是一条隐含政策，代码里没有注释说明它。

![技能的层：最近的层赢，rank 只在层内裁决](figs/dsh-inbound-skill-layers.svg)

### 4.3 合并不是简单相加：抛错与不完整

合并算法在 `packages/skill/skill/src/index.ts:597` 开始的 `listLayerCandidates` 里，四步。先把该层的 runtime 技能摊平进来，它们不走 provider，直接用注册表自带的 provider。再逐个 provider 调 `list()`，抛错就整份跳过，记一条警告，这个 provider 的候选全部丢失（`packages/skill/skill/src/index.ts:620`）。provider 也可以显式返回 `{ candidates, complete: false }`，候选项照样能用，但这次发现被标成不完整（`packages/skill/skill/src/index.ts:624`）。最后汇总排序去重，同名里保留第一个，其余记警告丢弃（`packages/skill/skill/src/index.ts:587`）。

第二步和第三步的区别是这套设计的重点。抛错的 provider 是「什么都没有」，显式不完整的 provider 是「有，但不全」。前者一个候选都不给，后者给的都能用。

`complete` 这个布尔值最终决定缓存。`collect()` 只在结果可缓存时才写缓存（`packages/skill/skill/src/index.ts:553`）；不完整的观测永远不缓存，下一次查找重新发现。消费方拿到的 `snapshot()` 也带着这个标志（`packages/skill/skill/src/index.ts:492`），可以据此决定要不要沿用上一份目录，或者把这次发现当作临时结果。注册表不替消费方决定，它只把标志传下去。

缓存键是 `(cwd, scope 链, revision)`（`packages/skill/skill/src/index.ts:656`）。scope 链进键，是因为空会话重组合会改父级，链变了下一读就能看到新的组合。非本地 environment 的查找不进缓存，也不出缓存（`packages/skill/skill/src/index.ts:540`），没有 provider 看着那个环境的文件，缓存它等于缓存一份可能已经过期的目录。这条规则让缓存不会跨过一次拓扑变化。

代价很具体：一个读不出来的根目录，会让整个发现变成每次都慢。本地 provider 遇到读不了的根，是跳过这个根、其它根照常（`packages/skill/skill-filesystem/src/index.ts:226`）；但跳过会让这次发现变成不完整，于是整次结果不缓存。

本地 provider 接受两种形态：目录包 `<name>/SKILL.md`，和扁平文件 `<name>.md`（`packages/skill/skill-filesystem/src/index.ts:796`）。不支持递归的 `**/SKILL.md`。frontmatter 缺 `name` 或 `description`，或者 YAML 解析失败，文件被忽略并记警告（`packages/skill/skill-filesystem/src/index.ts:876`）。

加载正文时有一道检查：provider 返回的定义的 `name` 如果和当初选中的候选名不一致，注册表把这个条目作废并返回空（`packages/skill/skill/src/index.ts:523`）。这是防串号：一个 provider 在列表和加载之间换了内容，这条能力宁可消失也不给错的东西。

### 4.4 按需装载：目录与正文分两步

`toolLoading` 的默认值是 `eager`（`packages/mcp/mcp-client/src/config.ts:67`）。连接成功就注册工具，模型立刻能调，代价是全部工具的 schema 都进上下文。eager、on-demand、目录式三种做法在这套代码里都存在，区别只在于把知道有什么和拿到内容拆成一步还是两步。时机直接换算成上下文预算，第 14 篇会专门算这笔账。

MCP 的工具也可以按需装载。`toolLoading: 'on-demand'` 时，服务器的工具不进工具注册表，而是进系统提示词的一个 section，section 名是 `mcp:<server>:tools`（`packages/mcp/mcp-client/src/tool-loading.ts:59`）。同时注册一个 loader 工具，原名 `load_tools`，公共名 `mcp__<server>__load_tools`（`packages/mcp/mcp-client/src/tool-loading.ts:18`）。

模型调用 loader，传入工具名数组。loader 做三件事（`packages/mcp/mcp-client/src/tool-loading.ts:135`）：校验每一个名字都在当前代里提供过，不认识的直接抛，并提示用目录里的名字（`packages/mcp/mcp-client/src/tool-loading.ts:138`）；为调用方 agent 建一个 scope，把工具注册进去（`packages/mcp/mcp-client/src/tool-loading.ts:144`）；返回已加载和已加载过两份清单。

第二条是这套设计的关键。按需加载的工具注册在 agent 自己的 scope 里，不是全局。一个 agent 加载了某个工具，不会让别的 agent 的工具列表跟着变。

代价有两笔。第一笔是延迟，模型要多花一轮，先调 loader 才能调目标工具。第二笔是上下文，目录本身进系统提示词，每条描述被截断到 160 字符（`packages/mcp/mcp-client/src/config.ts:23`），工具的真实语义要到调用时才看得到，模型可能在一个被截断的描述上做出错误判断。

还有一个边角：服务器自己有一个叫 `load_tools` 的工具，会与 loader 撞名。这个工具被跳过并记一条警告（`packages/mcp/mcp-client/src/tools.ts:214`）。服务器作者不会知道自己有个工具被悄悄屏蔽了，除非去翻日志。这条静默是有意的：loader 的名字必须稳定，不能因为服务器恰好也有一个 `load_tools` 就改名。

技能侧的按需装载更彻底。技能只把名字和描述放进系统提示词，正文要模型另外调 `skill` 工具去取（`packages/skill/tool-skill/src/index.ts:103`）。目录式与 on-demand 是同一个动作的两面：把知道有什么和拿到内容拆成两步。

## 五、三种失败不合并，代价各自记账

接入层最容易被写坏的地方，是把三种东西的失败压成一种。压平之后，最严的那条规矩会跟着松掉。

三种失败的归属不同。插件起不来，整次加载都要回滚，因为半个插件留在树上比没有更糟；MCP 连不上，工具可以先不注册，连接自己进重连预算，预算用完之后的落点是工具注销、插件还在，等人来收拾；技能文件读不出来，只该影响那一个文件，一个坏文件不该拖垮整个目录。谁有权重试、谁有权放弃，在这三条路径上是三个答案。

几处拒绝如果挪位置，故障会漂到别的层。重名检查放在取数阶段，上一代工具就保持完整；挪到注册阶段，半个新代会盖掉旧代。名字冲突放在配置校验，错误停在启动期；挪到挂载时，错误就漂到运行期。按需装载只认目录里的名字，模型就不能凭空点名一个工具让宿主去猜；技能候选把「一个都没有」和「有但不全」分开，缓存才知道该不该信这次发现。

还有几处是静默的，和前面的拒绝正好相反。服务器自带的 `load_tools` 与 loader 撞名时被跳过，只记一条警告（`packages/mcp/mcp-client/src/tools.ts:214`），服务器作者只有翻日志才知道自己的工具被屏蔽了。装插件要跑安装脚本时，批准的名字只能来自那次失败自己记录的内容（`packages/extensions/plugin-recommendations/src/index.ts:181`），浏览器传来的名字不认。

外部文本一律当数据。市场的标题、描述与作者是第三方文本，不是指令（`packages/boot/plugin-market/src/tools.ts:100`），这句话写在工具描述里，是提醒模型别照做。

`node:vm` 不是隔离墙，只是把上下文换了一副（`packages/extensions/cordis-host-runner/src/sandbox.ts:7`）。源码把这一点写在注释里，没有假装它是隔离。真正的墙要靠进程或容器，第 08 篇讲的那一套。

动态插件的启动失败有专门的收尾。Host 半在 `apply` 里抛错，lifecycle 先把那个 fiber dispose 掉再抛（`packages/extensions/cordis-host-runner/src/lifecycle.ts:30`），工具表里不会留下半个插件。它还会把 `already registered` 这种最常见的启动碰撞翻译成一句能照做的提示（`packages/extensions/cordis-host-runner/src/lifecycle.ts:36`）。

归属的代价写在类型签名里。连接由 client 包拥有，manager 只是借；provider 的注册是别人的 effect，你不能替它决定什么时候死。这让卸载顺序可推导，也让随手改归属变得困难：想把连接挪到 manager 里，得同时改重连预算、清理预算和状态读取口。

这些选择都有账单。账单分成两类：一类是名字与作用域带来的可诊断性损失，一类是时机与发现带来的性能损失。两类都不报错，只让排障变慢。

| 代价 | 表面症状 | 触发的时刻 |
| --- | --- | --- |
| 规范化后的名字不可读 | 工具名尾部带 12 位哈希 | 外部工具名超 64 字符或含非法字符 |
| 命名空间是被占用的资源 | 第二个同名服务器启动失败 | 两个来源各配一个同名服务器 |
| 按需装载多花一轮 | 模型先调 loader 才能用工具 | 服务器工具很多的时候 |
| 不完整的发现不缓存 | 每次查找都在重扫 | 有一个技能根目录读不了 |
| 层覆盖跨 scope | 项目技能盖掉了用户技能 | 同名 skill 出现在不同层 |
| 第三方文本要当数据 | 市场的描述里可能带指令 | 用插件市场的时候 |
| 动态插件不是隔离 | 沙箱里仍能摸到宿主 realm | 用动态插件的时候 |

名字的代价是双向的。公共名要稳定、唯一、可预测，这三条加起来逼出了哈希；哈希让名字不可读。追踪一个外部工具，要同时握有 serverName 和 rawName，缺一个就查不出来。名字空间当资源管，又让配置错误从启动时校验变成运行期抛，manager 管的时候是早失败，直接挂 client 的时候是晚失败，同一个错误两种表现。配置作者看到的是两个可以填 serverName 的地方：Settings 与插件 `register()`。两处都能写，不等于两处都能赢；撞名时 manager 在配置校验阶段就抛，错误信息里带着冲突方。

按需装载的代价是延迟加上下文。目录进系统提示词，占着每轮都要重付的预算；每条描述截到 160 字符，模型可能据此做出错误判断；服务器自带的 `load_tools` 被静默屏蔽，服务器作者只有翻日志才知道。目录式与按需都是把知道有什么和拿到内容拆开，拆开的代价就是中间那一轮。模型可能在一个被截断的描述上做出错误判断，等到真正调用时才发现参数不对。目录越短，这种误判越难在调用前发现。

发现不完整的代价被低估了。一个 provider 抛错，它整份候选消失；一个根目录读不了，整次发现变成不完整，于是整次结果不缓存。一个坏目录会把一条快路径变成每次都慢的路径，而且伤的是这个 scope 下所有技能，不只那个根目录里的。

动态插件的代价是信任边界。`node:vm` 提供的是一个改造过的上下文，不是墙。真要隔离，得用进程甚至容器（第 08 篇）。这套代码没有假装它是墙，它在注释里写明了。这份诚实要保留，但使用者必须自己把账补上。

层覆盖的代价是隐式政策。runtime 技能 rank 250 这件事，代码里没有注释。它决定了一件没写下来的事：运行时装进去的技能盖得住用户的自定义目录，盖不住项目的 `.agents`。这种政策藏在常量里，改的时候没人会想到它。

## 六、先把名字定下来：落地、验证与结语

换到自己的项目，接入层要改的入口不多，但每一处都要在能力进来之前定好。

### 6.1 三处要改的入口

第一处是名字分配。外部能力进入宿主时就要拿到公共名，不要等模型第一次调用时再生成。名字里要带身份，截断之后还要能分辨谁是谁，哈希或者别的稳定后缀都行；没有身份，两个来源重名时只能靠顺序，顺序一变，历史会话里的调用就失效。名字一旦发出去，就不能跟着实现改。实现换人、包改名、传输换协议，公共名都要保持不变；改名字等于改协议。

第二处是失败通道。启动期一个 catch，运行期一个重连循环，文件读取一个 per-provider 的 try。三者共用一个 catch，回滚会降级成重试，重试会降级成警告。重连循环要有上限，上限用完之后的落点要能读出来：是工具注销、插件还在，还是整个插件退掉。

第三处是归属。连接由创建它的插件拥有，provider 的注册是别人的 effect，作用域释放时移除注册。归属写进类型签名和 effect，卸载顺序才不靠人记。连接关闭、工具注销、provider 移除，三件事都该由同一个 effect 的 disposer 收尾。三处入口对应三类故障：名字错了，历史调用失效；失败通道混了，重试和回滚互相踩；归属错了，卸载时留下半个世界。

### 6.2 注入什么故障

接入层的契约，用一次断连或一次重名就能验出来。

| 要验的不变量 | 注入方式 | 期望现象 |
| --- | --- | --- |
| serverName 在作用域内唯一 | 两个来源各配一个同名服务器 | 配置校验阶段抛「a plugin already registers this server name」，两侧的服务器都没挂上 |
| 规范化不撞名 | 让两个服务器给出规范化后前 51 字符相同的 rawName | 两个公共名不同，尾部 12 位哈希不同，四个工具都在注册表里 |
| 同名工具拒绝 | 让服务器在 `tools/list` 里报两次同一个 rawName | syncTools 在取数阶段抛错，上一代工具仍然注册着 |
| 连接失败有上限 | 让服务器命令指向一个不存在的可执行文件 | 状态是 `reconnecting`，日志出现 `attempt 1/10` 到 `attempt 10/10` |
| 放弃后状态可读 | 让服务器持续不可达直到预算用尽 | 日志是 `giving up after 10 consecutive failed reconnect attempts`，工具被注销，插件还在 |
| 按需装载按 agent 隔离 | agent A 加载一个工具，agent B 不加载 | A 的工具列表里有它，B 的没有 |
| 按需装载拒绝坏名字 | 让模型报一个目录里没有的名字 | 抛「does not offer ... use names from its on-demand tool list」，没有任何注册发生 |
| 资源服务器先解析再请求 | 在没有 provider 的 scope 里调 `read_mcp_resource` | `ToolArgsError` 说该 server 在这个 agent 的 scope 里不可用，没有发出网络请求 |
| 层覆盖胜过 rank | 项目 `.dsh/skills` 与 `~/.dsh/skills` 各放一个同名 skill | 目录里出现的是项目那个，用户那个不出现 |
| 坏根目录只拖慢不拖垮 | 把 `~/.dsh/skills` 的权限改成不可读 | 日志有 `skill root ... skipped`，其它根的技能仍在目录里，但这次发现不缓存 |
| 插件必须人点 | 让模型说「装一下某个官方插件」 | 出现的是一张卡，不是安装；人点之后 profile 才变 |
| 动态插件失败不留残骸 | 让 Host 半在 `apply` 里抛 | 那个 fiber 被 dispose，工具表里没有它的注册 |

最后三条要单独记。层覆盖要做出对比才看得见：只放一个同名 skill，看到目录里有它说明不了任何事；两个地方各放一个，看到项目那个赢了，才证明跨层由近层决定、层内才看 rank 这条规则真的在跑。

坏根目录的现象是还在，但慢了。它不报错，工具照常在目录里，只是每次查找都重扫。如果只测技能能不能用，这条永远测不出来，要看发现次数。

动态插件的残骸最难查。启动失败如果没把 fiber dispose 掉，那半个插件会一直挂在树上，工具表里留着它的注册，直到有人手工重启。所以失败之后工具表是干净的这条不变量，要单独测一次。

验证顺序也有讲究：先在单台服务器上验连接、命名、换代，再多服务器、多 agent 验 scope 与重名。前者失败是实现 bug，后者失败往往是配置或作用域放错了位置。两类问题的排查路径不同，混在一起会浪费很多时间。

验证要看状态，不是日志。client 的状态是一份可读的类型（`packages/mcp/mcp-client/src/types.ts:44`），manager 有 `list()` 和 `watch()` 两个读取口（`packages/mcp/mcp-manager/src/index.ts:163`）。日志服务于人，状态服务于测试。状态是稳定值，日志是文本。测试断言 `reconnecting` 比在日志里搜一段文字可靠，日志的措辞会变，状态枚举不会。

### 6.3 结语

这一层收束成一条规则：契约先于接口。名字、时机、归属在能力进来之前就定好，实现可以换，契约不变。MCP 的 `mcp__<server>__<tool>`、技能的 kebab-case 名、插件的服务名，都是这条规则的不同写法。反过来，先写实现再补名字的做法，在这套代码里没有位置。这条规则的另一个好处是测试好写：名字、时机、归属都是可观察的量，测试可以直接断言，不用读内部实现。

设计哲学落在拒绝猜测上。依赖缺失就停在未激活，同名工具就抛，目录里没有的名字就不注册，串号就作废，动态插件不是墙就在注释里写明白。这些选择会让进程更早停下，也会让错误信息更接近现场。代价是配置错误从编译期挪到了运行期，排障要靠状态机，不是靠名字本身。

如果你的运行时也在接外部能力，有一个问题要先回答：重名的时候谁说了算？是配置校验阶段就抛，还是等第二个实例挂载时才抛，还是让模型看到的最后一个赢？三种答案对应三种归属，也对应三种不同的排障路径。你们的代码现在选的是哪一种？

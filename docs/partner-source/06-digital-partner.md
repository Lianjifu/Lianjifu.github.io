# 业务 06 · 岗位数字伙伴

> 岗位数字伙伴是企智搭装配出来的最小可托付单位：它有职责清单、有禁区清单、有固定的能力版本、有上岗审批记录，也有可回写的运行证据。

---

## 1. 不是聊天机器人而是岗位

### 1.1 岗位与对话的区别

聊天机器人回答一次对话，岗位数字伙伴承接一段职责。前者的边界由这一轮话题划定，后者的边界由一张配置表划定，并且要经过别人签字。

| 维度 | 聊天机器人 | 岗位数字伙伴 |
| --- | --- | --- |
| 身份 | 一个入口 | 岗位名 + 部门 + 责任人 |
| 能做什么 | 这一轮话题里聊到的 | 配置表里列出的，不多不少 |
| 变化方式 | 改提示词，随时生效 | 改配置版本，评审后生效 |
| 谁能用 | 能打开页面的人 | 通过上岗审核、且被授权的人 |
| 做错了 | 不知道谁负责 | 有配置版本、审批人、调用记录 |

最要紧的是第四条：可用性不由「模型能不能答」决定，而由「这份配置有没有被批」决定。

### 1.2 岗位档案的六组字段

一个在岗伙伴在系统里就是一条记录，字段分六组，合起来构成一个岗位的完整契约。

| 组 | 字段 | 回答什么问题 |
| --- | --- | --- |
| 岗位身份 | `id` `name` `role` `department` `owner` `ownerId` | 谁在岗，替谁干活 |
| 版本与状态 | `version` `environment` `lifecycle` `risk` | 第几版，什么环境，什么状态，多危险 |
| 职责 | `responsibilities[]` | 应当承担什么 |
| 禁区 | `prohibitedActions[]` | 明确不能碰什么 |
| 能力装配 | `capabilities{model,knowledge[],skills[],tools[],workflows[],channels[]}` | 用哪些已发布版本干活 |
| 边界策略 | `boundaryPolicy.capabilityModes[]` | 每项能力是执行、建议、需审批还是禁止 |

另有三组运行期产物与策略：`memoryPolicy`（记忆分层）、`runtime`（运行证据投影）、`evaluation` 与 `release`（评测与上岗留痕）。

### 1.3 出厂样例：de-office

| 组 | `de-office` 的实际内容 |
| --- | --- |
| 岗位身份 | 办公通用 · 风险 `low` · 版本 `1.0.0` · 生命周期 `active` |
| 职责 | 制度问答、会议纪要、周报汇总、请假出差指引、文档审阅 |
| 禁区 | 未经审批的生产变更、替代财务正式报销入账 |
| 知识 | 10 个办公知识包（`kp.hr.*` / `kp.admin.*` / `kp.sales.*` / `kp.market.*`） |
| 技能 | `summarize` `docx` `pdf` `pptx` `spreadsheets` `diagram-maker` + 3 个通用推理助手 |
| 流程 | 6 个办公流程（`wf.office.ask_policy` `meeting_minutes` `weekly_report` `doc_review` `leave_request` `travel_request`） |
| 工具 | `knowledge.retrieve` `memory.recall` `skill.read` `time.now` `todo_write` `ask_user_question` `structured_output` |
| 边界模式 | 7 个 shell 类工具（`bash` `write_file` `edit_file` `execute_code` `edit_notebook` `agent` `task_stop`）一律 `approval_required`，其余为 `execute` |

禁区那两条是硬约束：第一条挡住不可逆写操作，第二条挡住越权代替人做财务动作。

## 2. 岗位身份与责任人

### 2.1 责任人与使用者

`owner` 与 `ownerId` 指向责任人，不是「谁最近用过这个伙伴」。出事时这个区别才显出来：审批、升级接管、证据回溯都指向责任人，会话历史指向使用者。

| 字段 | 语义 | 出事时怎么用 |
| --- | --- | --- |
| `owner` / `ownerId` | 岗位责任人 | 升级接管找谁，审核找谁 |
| `department` | 归属部门 | 决定可见范围与统计口径 |
| `role` | 岗位角色名 | 与部门一起构成岗位画像 |

### 2.2 交接是岗位的一部分

岗位会换人。模板采纳会记一条 `status=draft`、`adoptedBy`、`partnerId`、`workspaceId` 的采纳记录——模板不是直接把伙伴变成在岗，而是留下「谁在什么时候把它变成草稿」的线索。

配套的还有一条运行期纪律：升级接管人 `escalationOwner` 在上岗闸门里被强制必填。没有接管人的伙伴不允许上岗，因为边界被触发时需要有人在现场接手。

### 2.3 权限跟着岗位走

职责与边界写在伙伴档案里，权限写在工作区与授权表里。两者分开是因为变更频率不同：岗位定义按季度调整，人员授权按天调整，而「谁能用这个岗位」是两者叠加的结果。

## 3. 职责与边界

### 3.1 两种清单、两种判据

| 清单 | 判据 | 越界时的表现 |
| --- | --- | --- |
| `responsibilities[]` | 应当承担 | 超纲是**越界**，触发升级交接 |
| `prohibitedActions[]` | 明确禁止 | 触禁区是**拒绝**，写操作当场拦截 |

职责用于判断「这件事该不该干」，禁区用于判断「这件事绝对不能干」。前者触发交接，后者触发拦截。

### 3.2 边界策略的四种能力模式

真正在运行期起作用的是 `boundaryPolicy.capabilityModes[]`，按 `(capabilityType, capabilityName)` 逐能力配置。

| 模式 | 含义 | 工具注册表里的处理 |
| --- | --- | --- |
| `execute` | 可以直接执行 | 正常注册 |
| `recommend` | 只给建议，不代劳 | 只出文本建议 |
| `approval_required` | 执行前必须人工批准 | 强制置 `RequiresApproval` |
| `prohibited` | 禁止 | 直接从注册表丢弃 |

工具注册表是三者的交集：**伙伴已装配的能力 ∩ 边界策略允许 ∩ 本次会话勾选**。`prohibited` 的能力在注册阶段就被丢弃，模型看不见它，也就不会去调它——这比运行期再拦一道更省，也更不容易被绕。

### 3.3 边界由谁最终裁决

装配进来的能力边界由岗位档案决定，运行时还能被两道外部闸门加严：零信任决策与写路径策略闸。它们都不由伙伴自己决定，第 10 章展开。

## 4. 能力装配

### 4.1 只能引用已发布版本

装配时填的不是「模型名字」，而是**已发布版本**。发布闸门 `validatePublishedCapabilities` 逐项检查，未装配已发布模型直接拒绝，错误码 `E_DIGITAL_PARTNER_UNPUBLISHED_CAPABILITY`。

| 装配项 | 引用什么 | 不引用会怎样 |
| --- | --- | --- |
| 模型 | 已发布的路由策略版本 | `E_DIGITAL_PARTNER_UNPUBLISHED_CAPABILITY` |
| 知识 | 已发布的知识包版本 | 同上 |
| 技能 | 已启用的技能版本 | 同上 |
| 工具 | 平台工具与已装配技能派生工具 | 同上 |
| 流程 | 已发布的流程技能 | 同上 |
| 渠道 | 已激活的渠道部署 | 同上 |

这条规则是治理体系的地基：草稿态资产在数据流上进不了伙伴，不需要靠人工检查记住「别引用草稿」。

### 4.2 能力目录的聚合

装配界面的可选项来自 `GET /api/partner-capability-catalog`：按工作区作用域读模型、知识、技能、工作流、渠道各自的存储分片，合并去重，再附上 `platformTools`（Harness 内置的平台工具）与 `runtimeTools` 两组清单。

| 组成 | 来源 | 说明 |
| --- | --- | --- |
| 各中心资产 | 各自 store 分片 | 按 `workspaceId` 过滤 |
| Web 渠道 | 固定 `ch-web` | 恒定可装配 |
| `platformTools` | Harness 内置 | 如 `knowledge.retrieve`，冷启动即用 |
| `runtimeTools` | 运行时提供 | 随会话上下文变化 |

聚合层做「呈现」，不做「准入」——准入在第 4.1 节那道发布闸上。

### 4.3 装配的三个动作

| 动作 | 接口 | 关键校验 |
| --- | --- | --- |
| 建草稿 | `POST /api/partners` | 工作区访问 + `agent.write` + 名称非空 |
| 配能力 | `POST /api/partners/{id}/configuration` | 只允许已发布版本 |
| 批配置 | `POST .../configuration-versions/{vid}/approve` | 管理员 + 职责分离 |

## 5. 能力契约与派生策略

### 5.1 契约是什么

装配的不只是名字，还有一份**调用契约**：入参 schema、产物类型、是否需要审批、执行模式。

| 契约字段 | 作用 |
| --- | --- |
| 入参 schema | 执行前校验参数，参数不合法**不执行** |
| 产物类型 | 决定后续怎么消费结果 |
| 是否需要审批 | 与边界策略共同决定调用路径 |
| 执行模式 | 决定直接跑还是先给建议 |

契约校验挂在工具调用授权之前，参数不合法时回结构化错误让模型自纠（`Permission: contract_invalid`），而不是让错误调用真的发生。

上岗闸门也会查契约：平台内置能力的疑似拼写错误（例如把 `knowledge.retrieve` 写成 `knowlege.retrieve`）拒绝上岗，错误码 `E_CAPABILITY_CONTRACT_MISSING`。企业自带工具与 CMDB 类能力不拦——它们没有内置的正确答案表。

### 5.2 派生策略默认关闭

伙伴可以派生子伙伴，但这是一条默认关闭的路。

```jsonc
{
  "enabled": false,            // 默认关闭：不配置就不许派生
  "maxDepth": 1,               // 嵌套深度上限 1
  "maxConcurrent": 3,
  "inheritCapabilities": [],   // 允许传给子伙伴的能力白名单
  "allowedTargets": []         // 允许派生到的目标伙伴 ID 白名单
}
```

`enabled` 默认 `false` 是刻意的设计：**不配置就不许派生**。白名单为空意味着能力与目标都不传递，深度封顶 1 意味着子伙伴不能再往下派生。

### 5.3 子伙伴的三条约束

| 约束 | 行为 |
| --- | --- |
| 上下文隔离 | 不继承主对话历史 |
| 能力白名单裁剪 | 只能拿到 `inheritCapabilities` 里列的能力 |
| 拿不到 `agent` 工具 | 深度封顶，子伙伴不能再派生 |

子伙伴只把**结论**回灌主上下文，不把过程带回来。主会话的上下文占用因此可控，岗位的判断依据也不会被子伙伴的探索过程污染。

## 6. 版本化与回滚

### 6.1 两个版本

| 层 | 载体 | 审批 |
| --- | --- | --- |
| 伙伴版本 | `version` 字段 | 走上岗审核 |
| 配置版本 | `Store.ConfigVersions` 中的独立记录 | 走配置版本审批 |

配置版本的审批要求管理员身份，并且带职责分离：审批人必须不同于提交人，否则报 `E_SOD_SELF_APPROVAL`。通过后该配置版本置 `current`，草稿被删除，配置被应用到伙伴档案，同时留一条审计。

### 6.2 回滚与版本快照

回滚要解决的是「新版本上岗后发现有问题」。因为每次发布都留了配置版本与伙伴版本，回滚就是把档案指向一个已知可用的版本，而不是重新配置一遍。

```mermaid
flowchart LR
    A["配置草稿<br/>ConfigDrafts"] -->|"提交评审"| B["配置版本<br/>ConfigVersions"]
    B -->|"管理员审批<br/>SoD 校验"| C["current 配置"]
    C -->|"评测"| D["evaluation"]
    D -->|"上岗审核"| E["已上岗伙伴<br/>active"]
    E -->|"发现问题"| F["回滚到上一可用版本"]
    F --> E

    style A fill:#f7efe6
    style B fill:#f7efe6
    style C fill:#f7efe6
    style D fill:#f7efe6
    style E fill:#f7efe6
    style F fill:#f7efe6
```

### 6.3 评测不是写死的分数

上岗评测按伙伴的**真实运行轨迹**打分：

```text
score = 100 − 15×工具失败 − 10×挂起审批 − 20×越界 − 1×超长路径      （通过线 85）
```

结果落在 `evaluation.trajectory`，含 `turns` `toolCalls` `failures` `awaiting` `escalations` `violations` 六个计数。

一个关键的诚实性约定：**没有任何真实回合时状态是 `unknown`，不给假分数**，只保留结构性评测。这条比任何分数都重要——没跑过的伙伴不该因为「结构完整」就上岗。

## 7. 上岗审核

### 7.1 三道闸门

| 闸门 | 判定 | 失败时的错误码 |
| --- | --- | --- |
| 完整性 | 职责、禁区、能力、边界策略是否填齐 | `E_DIGITAL_PARTNER_CONFIGURATION_REQUIRED` / `E_DIGITAL_PARTNER_CAPABILITY_REQUIRED` |
| 能力发布态 | 是否只引用了已发布版本 | `E_DIGITAL_PARTNER_UNPUBLISHED_CAPABILITY` |
| 评测 | 轨迹分是否过线 | `E_DIGITAL_PARTNER_EVALUATION_REQUIRED` |

完整性之外还有两条结构性要求：能力契约不能有内置能力的拼写错误；交接接管人 `escalationOwner` 必填。

### 7.2 谁能批

| 场景 | 审批要求 |
| --- | --- |
| admin 提交、admin 审批 | 可自批（`admin` 角色豁免） |
| user 提交 | 须他人会签 |
| 高风险（risk 或 dataClass ∈ {high, restricted, confidential, secret}） | 需第二签名人 |

第二签名人的流程是：第一次签署把状态置为 `pending_countersign` 并记录首签人，第二个人签署才真正放行；同一个人二次签报 `E_SOD_SELF_APPROVAL`。

### 7.3 上岗时序

```mermaid
sequenceDiagram
    autonumber
    participant U as 装配者
    participant P as 数字伙伴
    participant G as 策略闸
    participant A as 审批人
    participant E as 证据

    U->>P: 提交配置（草稿）
    P->>P: 校验完整性 + 已发布版本 + 能力契约
    P-->>U: 拒绝则报明确错误码
    U->>P: evaluate
    P->>P: 按真实轨迹评分（无轨迹则 unknown）
    U->>P: release
    P->>G: 校验发布策略
    G-->>P: allow / deny（两种结果都写审计）
    alt 高风险或非 admin
        P->>A: 挂起等待第二签名
        A-->>P: 签名
    end
    P->>P: lifecycle = active
    P->>E: 写 release 留痕
    P-->>U: 在岗，可在专家协作中选用
```

策略闸无论放行还是拒绝都会写审计，所以「试了一下」这个动作本身也是留痕的。

### 7.4 权限边界

写上岗动作要 `release.approve` 权限，只有 admin 持有；`auditor` 只读核查，不参与审批。驳回与暂停同样走完整策略判定与职责分离校验。

## 8. 运行证据

### 8.1 三类记录按关联 ID 串起来

运行证据不是日志面板，而是三类记录的关联视图：会话、任务、审计，按 `correlationId` 串成一条链。

| 证据类型 | 回答什么问题 |
| --- | --- |
| 会话 | 谁问了什么、伙伴答了什么、调了哪些能力 |
| 任务 | 这次协同有没有变成待办、有没有闭环 |
| 审计 | 这条链上每个动作是谁做的、被谁放行的 |

`GET /api/partners/{id}/evidence` 走 `RealEmployeeEvidenceLocked`，按 `correlationId` 关联这三类记录。

### 8.2 运行投影

伙伴档案上的 `runtime` 是运行证据的投影，六个数直接摆在伙伴列表页。

| 字段 | 含义 |
| --- | --- |
| `calls24h` | 24 小时内调用次数 |
| `successRate` | 成功率 |
| `p95Ms` | 95 分位时延 |
| `costToday` | 当日成本 |
| `handoffs24h` | 24 小时内升级交接次数 |
| `anomalies` | 异常计数 |

概览接口 `GET /api/partners/overview` 统计 total / active / pending / anomalies / costToday，用的是同一份投影，所以概览页与详情页不会各算各的。

### 8.3 交接是最有价值的一种证据

`handoffs24h` 异常升高通常指向边界设计问题，而不是模型能力不足。频繁触发 `boundary_exceeded` 的岗位，多半是职责清单写得太宽；频繁触发 `tool_failure` 的岗位，多半是技能本身不稳定。证据的价值在于把「这个伙伴不好用」拆成「哪一类不好用」。

## 9. 生命周期状态机

### 9.1 状态与动作

| 状态 | 含义 | 业务侧可见 |
| --- | --- | --- |
| `draft` | 草稿，未提交 | 否 |
| `pending` | 已提交，待审批 | 否 |
| `pending_countersign` | 等待第二签名人 | 否 |
| `active` | 在岗 | 是 |
| `paused` | 暂停 | 否 |

`POST /api/partners/{id}/lifecycle` 负责运行期切换，`submit` / `approve` / `reject` / `pause` 四个动作负责状态推进。

### 9.2 状态流转图

```mermaid
flowchart TB
    A["draft 草稿"] -->|"submit"| B["pending 待审批"]
    B -->|"approve"| C["active 在岗"]
    B -->|"reject"| A
    B -->|"高风险会签"| D["pending_countersign"]
    D -->|"第二签名"| C
    D -->|"驳回"| A
    C -->|"pause"| E["paused 暂停"]
    E -->|"恢复"| C
    C -->|"下线"| F["offline 已下线"]
    A -->|"删除"| G["removed 已删除"]

    style A fill:#f7efe6
    style B fill:#f7efe6
    style C fill:#f7efe6
    style D fill:#f7efe6
    style E fill:#f7efe6
    style F fill:#f7efe6
    style G fill:#f7efe6
```

唯一能走到「已删除」的是草稿态——这是有意设计的：只有没上岗过的伙伴才可以干净地消失。

### 9.3 写存储的并发纪律

伙伴集合 `employees` 有一条专属串行化钩子：所有写这个集合的协程共用一把互斥锁。原因是持久化走的是「整表删除 + 插入」的路子，没有这把锁，并发的删除与插入会把已经删掉的行复活。

这个细节不是业务功能，但属于业务功能的正确性前提：任何新增的岗位操作，只要写 `employees`，都得走这条串行化路径。

## 10. 交接与升级

### 10.1 四种触发

| 触发 | 判定条件 | 处置 |
| --- | --- | --- |
| `prohibited_action` | 工具被边界策略拒绝 | 写操作拦截，转交接 |
| `tool_failure` | 同一工具连续失败 ≥2 次 | 转交接 |
| `user_request` | 用户显式要求转人工 | 转交接 |
| `boundary_exceeded` | 超出岗位职责边界 | 转交接 |

### 10.2 交接后的处置

命中后走同一条路径：接管人取 `escalationOwner`，会话写入 `handoff` 标记，写操作被拦截（`E_SESSION_HANDOFF`），审计留痕，并计入运行证据里的 `handoffs24h`。

### 10.3 为什么交接比拦截更重要

拦截是当场拒绝，交接是把活交给人。岗位数字伙伴的定位是「替人干活」，不是「替人拍板」——凡是超出职责边界的判断，都应该回到人手里。交接机制让「交回去」成为一个正常状态，而不是一次失败。

## 11. 典型岗位示例

### 11.1 三个示例岗位

| 伙伴 | 岗位 | 装了什么 | 边界 |
| --- | --- | --- | --- |
| `de-office` | 办公通用 | 10 包知识 + 9 项技能 + 6 个流程 + 7 个平台工具 | shell 类工具全部需审批；禁区含生产变更与财务入账 |
| `hr-policy-bot` | 制度问答 | 制度类知识包 + 检索工具 | 只出带出处的答复，不代提交 |
| `ops-runbook-agent` | 运维剧本执行 | 运维知识 + 剧本流程 | 变更动作走审批与双签 |

### 11.2 岗位配置的复用

新岗位不必从零开始。模板采纳接口 `POST /api/partner-templates` 复制模板生成一个草稿伙伴，并记录一条采纳记录（`status=draft`、采纳人、伙伴 ID、工作区）。

这条路径刻意不直接上岗：模板给的是一份起点配置，边界与禁区仍要按本岗位的实际风险重填一遍。

### 11.3 岗位之间的关系

岗位之间不直接互相调用，而是通过流程与能力间接连接。一个运维值守岗位可以引用运维知识包，但它不能直接调用客服岗位的技能——引用关系始终是「伙伴 → 五中心已发布版本」，不是「伙伴 → 伙伴」。

唯一的例外是受控派生：派生子伙伴是运行期行为，受白名单与深度上限约束，且子伙伴只回结论、不回过程。

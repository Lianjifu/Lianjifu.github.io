# 智能系统运维产品设计手记 · 插图清单

> 本文件由 `node scripts/observable-ops/make-figures.cjs` 自动生成，不要手工编辑。
> 插图清单在 `scripts/observable-ops/figs/<source>.json`，SVG 在 `images/observable-ops/`。
> 每篇三张图分属不同视角：位置与边界、时间与代价、对比与决策，不与 Mermaid 讲同一件事。

| 篇号 | 篇名 | 图 id | 图型 | 图题 |
| --- | --- | --- | --- | --- |
| 01 | 业务 01 ·产品概述 | `b01-guardrail-layers` | layers | 护栏落在平台的哪几层 |
|  |  | `b01-capability-order` | tree | 八大能力顺序颠倒会怎样 |
|  |  | `b01-cost-matrix` | matrix | 中型企业的年度成本算例 |
| 02 | 业务 02 ·拓扑建模 | `b02-source-matrix` | matrix | 五类采集源与它们的边界 |
|  |  | `b02-update-latency-timeline` | timeline | 一条拓扑变更到可查的延迟 |
|  |  | `b02-source-trust-tree` | tree | 这条边是谁给的 |
| 03 | 业务 03 ·数据融合 | `b03-storage-io` | io | 融合查询的输入与出口 |
|  |  | `b03-window-timeline` | timeline | 三档聚合窗口的代价 |
|  |  | `b03-align-tree` | tree | 跨源数据对不上，查哪一层 |
| 04 | 业务 04 ·智能感知 | `b04-boundary-layers` | layers | 感知层的上下边界 |
|  |  | `b04-scale-timeline` | timeline | 告警风暴下的容量账 |
|  |  | `b04-compression-tree` | tree | 一条告警保留还是合并 |
| 05 | 业务 05 ·认知网络 | `b05-graph-io` | io | 认知网络的数据进与出 |
|  |  | `b05-update-timeline` | timeline | 变更后十分钟内更新图谱 |
|  |  | `b05-guardrail-matrix` | matrix | 四层护栏各拦什么 |
| 06 | 业务 06 ·故障分析 | `b06-position-layers` | layers | 故障研判在智能运维链路里的位置 |
|  |  | `b06-latency-timeline` | timeline | 一次研判的三十秒预算 |
|  |  | `b06-guard-matrix` | matrix | 四层护栏各拦什么 |
| 07 | 业务 07 ·根因定位 | `b07-position-io` | io | 根因定位的输入与输出边界 |
|  |  | `b07-latency-timeline` | timeline | 根因分析的时间预算 |
|  |  | `b07-verify-tree` | tree | 候选根因按什么手段验证 |
| 08 | 业务 08 ·影响分析 | `b08-position-io` | io | 影响分析的输入与输出边界 |
|  |  | `b08-latency-timeline` | timeline | 一次影响分析的组件耗时 |
|  |  | `b08-degrade-tree` | tree | 数据不全时怎么降级 |
| 09 | 业务 09 ·智能决策 | `b09-position-io` | io | 智能决策的输入与输出边界 |
|  |  | `b09-latency-timeline` | timeline | 一次决策的延迟预算 |
|  |  | `b09-weight-matrix` | matrix | 四维评分的三张权重表 |
| 10 | 业务 10 ·自动执行 | `b10-position-io` | io | 自动执行的输入与输出边界 |
|  |  | `b10-budget-timeline` | timeline | 自动执行的时间账 |
|  |  | `b10-step-matrix` | matrix | 三类剧本步骤的差别 |
| 11 | 业务 11 ·知识演化 | `b11-verify-layers` | layers | 知识进库前的三档确认 |
|  |  | `b11-timing-timeline` | timeline | 知识传播到下游的时效 |
|  |  | `b11-conflict-tree` | tree | 两条知识冲突了怎么办 |
| 12 | 模块 01 ·模块架构 | `m12-contract-io` | io | 平台的接口边界 |
|  |  | `m12-latency-timeline` | timeline | 一次告警的延迟预算 |
|  |  | `m12-isolation-tree` | tree | 多租户隔离的三档选择 |
| 13 | 模块 02 ·拓扑建模 | `m13-position-io` | io | 拓扑建模在链路里的位置 |
|  |  | `m13-scale-matrix` | matrix | 十倍规模下先坏在哪里 |
|  |  | `m13-storage-tree` | tree | 拓扑数据放在哪里 |
| 14 | 模块 03 ·数据融合 | `m14-fusion-boundary-io` | io | 数据融合模块的输入、处理与输出 |
|  |  | `m14-fusion-latency-timeline` | timeline | 融合管道的时间预算 |
|  |  | `m14-fusion-storage-tree` | tree | 一份数据该放进哪块存储 |
| 15 | 模块 04 ·智能感知 | `m15-position-io` | io | 智能感知的输入与输出边界 |
|  |  | `m15-latency-timeline` | timeline | 从融合事件到异常输出的延迟阶梯 |
|  |  | `m15-degrade-matrix` | matrix | 三处降级点各自丢掉什么 |
| 16 | 模块 05 ·认知网络 | `m16-position-io` | io | 认知网络在能力层的输入与输出 |
|  |  | `m16-visibility-timeline` | timeline | 一次图谱查询的时间预算 |
|  |  | `m16-confidence-tree` | tree | 一条边进入图谱后的处理决策 |
| 17 | 模块 06 ·故障诊断 | `m17-diagnosis-io` | io | 故障诊断模块的输入输出契约 |
|  |  | `m17-budget-timeline` | timeline | 同步与异步两条路径的时间预算 |
|  |  | `m17-action-tree` | tree | 一个候选恢复动作能不能自动执行 |
| 18 | 模块 07 ·根因分析 | `m18-rca-io` | io | 根因分析模块的输入输出契约 |
|  |  | `m18-latency-budget` | timeline | 一次根因分析的时间与容量预算 |
|  |  | `m18-causality-tree` | tree | 一条候选因果边怎么定下来 |
| 19 | 模块 08 ·影响分析 | `m19-impact-io` | io | 影响分析模块的输入输出契约 |
|  |  | `m19-latency-timeline` | timeline | 影响分析的时间与容量预算 |
|  |  | `m19-degrade-tree` | tree | 算不出来的时候退到哪一步 |
| 20 | 模块 09 ·智能决策 | `m20-decision-io` | io | 智能决策模块的输入输出契约 |
|  |  | `m20-decision-timeline` | timeline | 一次决策的时间预算 |
|  |  | `m20-plan-tree` | tree | 一个候选动作能不能进计划 |
| 21 | 模块 10 ·自动执行 | `m21-execution-io` | io | 自动执行模块的输入输出契约 |
|  |  | `m21-exec-timeline` | timeline | 一次执行的时间与容量预算 |
|  |  | `m21-gate-tree` | tree | 一个动作能不能被执行 |
| 22 | 模块 11 ·知识演化 | `m22-knowledge-io` | io | 知识演化模块的输入输出契约 |
|  |  | `m22-knowledge-timeline` | timeline | 学习链路的时间节奏 |
|  |  | `m22-filter-tree` | tree | 一条知识条目能不能写进图谱 |
| 23 | 参考 01 ·基础理论 | `r23-capability-layers` | layers | AIOps 基础能力的三层 |
|  |  | `r23-phase-timeline` | timeline | 四个阶段的工期与门槛 |
|  |  | `r23-collect-decision` | tree | 采集方式按服务生命周期选 |
| 24 | 参考 02 ·根因推理 | `rca-position-layers` | layers | 根因推理在智能运维链路里的位置 |
|  |  | `rca-channel-timeline` | timeline | 故障发生后的三通道时间预算 |
|  |  | `rca-candidate-flow` | flow | 一次根因推理的处理链 |
| 25 | 参考 03 ·知识图谱 | `r25-graph-position` | layers | 知识图谱在运维链路里的位置 |
|  |  | `r25-update-timeline` | timeline | 图谱的更新节奏与代价 |
|  |  | `r25-timedge-matrix` | matrix | 时序边的三种存法 |
| 26 | 参考 04 ·SRE Agent | `r26-agent-io` | io | Agent 的输入输出契约 |
|  |  | `r26-latency-budget` | timeline | 一次诊断的延迟预算 |
|  |  | `r26-metric-matrix` | matrix | 六个评估维度与度量方式 |
| 27 | 参考 05 ·评估框架 | `r27-eval-io` | io | 评估体系的数据输入与结论输出 |
|  |  | `r27-assess-timeline` | timeline | 从故障发生到季度回填 |
|  |  | `r27-review-tree` | tree | 看板与台账对不上时 |

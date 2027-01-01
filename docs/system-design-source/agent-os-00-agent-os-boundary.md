---
title: Agent OS 系统边界与核心职责
desc: 讲清 Agent OS 该管什么、不该管什么，给出职责清单、非职责清单、判定标准与分阶段建设路线。
date: 2027-01-01
section: 设计方法论
slug: agent-os-boundary
---

> 一家企业上了问答、问数、客服、研究四类 Agent。四类 Agent 各自接了模型、各自封装了工具调用、各自维护了会话上下文与记忆、各自写了一套权限校验与人工审批、各自接了一套运行监控。同一件事做了四遍，四遍的行为还不一样。
>
> 摆在架构师面前的问题不是「要不要做 Agent OS」，而是「Agent OS 负责什么，不负责什么」。边界画得太宽，平台会长成什么都能装的抽屉；画得太窄，每个 Agent 应用还是得自己造一遍轮子，治理无从下手。
>
> 全文讨论的是运行底座的边界，不涉及具体 Agent 的业务逻辑：业务目标怎么定、规则怎么写、结果长什么样，都留给 Agent 应用自己。

一个企业引入了多个 Agent：问答 Agent 负责知识查询，问数 Agent 负责数据分析，客服 Agent 负责工单处理，研究型 Agent 负责复杂研究任务。每个 Agent 都需要调用模型、使用工具、管理上下文、保存记忆、执行任务，还需要处理权限、异常、人工审批和运行监控。

如果这些能力都由各个 Agent 独立实现，就会产生大量重复建设：每个 Agent 都要维护自己的工具调用机制、任务状态、上下文管理和权限校验。不同 Agent 的运行机制也难以统一，系统无法形成一致的安全治理和运行标准。

因此，需要在 Agent 应用之上建立一个统一的运行与管理基础设施，将 Agent 的公共能力抽象出来，形成 Agent OS。

Agent OS 的设计重点不是实现某一个具体 Agent，而是建立一套能够统一承载、组织、执行、管理和治理多个 Agent 的系统基础设施。

下面先看整体结构。Agent OS 在整条链路上占的是哪一段、边界落在哪里，先用一张分层图交代清楚。

![Agent OS 的分层结构：Agent 应用层在最上，Agent OS 层的边框用实线画出并标注「Agent OS · 核心管理边界」，下面依次是 AI 能力基础设施、企业外部系统与基础设施层。Agent OS 层内列出六个能力块：Agent 运行时、上下文与记忆、工具运行时、任务与流程、安全治理、可观测与评估；AI 能力基础设施层列出 LLM 网关、模型服务、Embedding、Reranker、多模态服务；企业外部系统层列出 ERP、CRM、数据库、业务 API、文件系统、知识平台。左侧竖框标注 Agent OS 管的三件事：运行、编排、治理；右侧竖框标注不管的三件事：业务规则与业务流程、业务数据与领域知识、模型训练与底层推理。](figs/agent-os-boundary-layers.svg)

图里的实线框只有一层，就是 Agent OS 层的核心管理边界。框外的层各有各的主人：模型归模型平台，业务数据归业务系统，容器与集群归基础设施平台。Agent OS 不替代它们，只在需要时通过标准接口调用。

再把一次任务的推进过程摊开，看这条主链上哪一段属于 Agent OS，哪一段属于 Agent 应用。

![Agent OS 的任务主链：六步横向推进，从受理与鉴权、上下文组装、推理与计划、工具调用与执行、结果验收与落库，走到交付与留痕。每步之间是实线箭头，表示推进顺序。每一步下方先标出负责的模块，再标出这一步最常见的失效形态：接入网关对应越权，上下文工程对应上下文超预算，推理内核对应计划漂移，工具运行时与沙箱对应重复副作用，任务服务与流程引擎对应状态丢失，交付层对应结论不可验证。](figs/agent-os-boundary-chain.svg)

这条链上有三处是 Agent 应用自己的事：业务目标是什么、用哪条规则判断、结果长什么样。其余的——谁推进、状态存在哪、动作是否被允许、失败后怎么续——都在 Agent OS 的边界内。

## 一、Agent OS 的定义与设计目标

### 1.1 什么是 Agent OS

Agent OS 是面向智能体应用的统一运行与管理基础设施。

它以 Agent 为核心运行单元，以任务为执行载体，以模型和工具为能力资源，通过统一的 Runtime、Workflow、Context、Memory、Tool、Security 和 Observability 等基础服务，为不同类型的 Agent 提供标准化的运行环境。

Agent OS 不直接承载具体业务逻辑，而是负责管理 Agent 的运行过程及其依赖资源，使 Agent 能够在受控环境下完成从目标理解、任务规划、能力调用到结果交付的完整过程。

判断一个东西是不是 Agent OS，可以看它有没有替 Agent 应用承担了三类工作：

| 层面 | 核心定位 | 主要职责 |
| --- | --- | --- |
| 运行环境 | Agent Runtime | 提供 Agent 的创建、启动、执行、暂停和恢复能力 |
| 能力基础设施 | Agent Services | 提供模型、工具、记忆、知识和上下文等公共能力 |
| 执行与协同 | Execution Engine | 提供任务调度、流程编排、异步执行和多 Agent 协作 |
| 管理与治理 | Control Plane | 提供注册、权限、安全、监控、评估和生命周期管理 |

从系统定位来看：

Agent OS = Agent Runtime + Agent Services + Execution Engine + Control Plane

这是一种逻辑能力划分，不意味着必须拆分成四个独立部署的系统。四类能力可以先合在一个进程里，边界要在接口上划出来，而不是在部署单元上划出来。

### 1.2 Agent OS 要解决的问题

传统应用平台主要解决应用部署、服务运行、资源管理和系统集成问题。

Agent 应用还面临一系列新的基础设施问题：

1. 运行问题：Agent 如何获得统一的执行环境？
2. 能力问题：Agent 如何统一使用模型、工具、记忆和知识？
3. 任务问题：Agent 如何执行复杂任务，管理任务依赖和执行状态？
4. 上下文问题：Agent 如何组织有限的上下文，管理多轮交互和长期记忆？
5. 协同问题：多个 Agent 如何分工、通信和协作？
6. 安全问题：如何限制 Agent 的权限、工具调用和数据访问？
7. 可靠性问题：任务失败后如何重试、恢复和继续执行？
8. 治理问题：如何监控 Agent 的运行过程，评估效果并持续优化？

这八个问题有一个共同点：它们跨越单个 Agent 的业务意图。问答 Agent 关心的是知识召回质量，权限校验却与它无关；研究型 Agent 关心的是实验设计，任务状态持久化却与它无关。把这类问题抽到平台层，每个 Agent 应用就只留下自己的那部分——目标、规则、场景与交付标准。

Agent OS 的建设，就是将这些跨 Agent 的共性问题从具体应用中抽离出来，形成统一的系统能力。

### 1.3 Agent OS 的设计目标

Agent OS 应围绕以下八个目标进行设计。

| 设计目标 | 目标说明 |
| --- | --- |
| 统一运行 | 为不同类型 Agent 提供标准化 Runtime |
| 能力复用 | 模型、工具、记忆、知识等能力统一管理和复用 |
| 任务执行 | 支持复杂任务规划、编排、异步执行和持久化 |
| 上下文管理 | 统一管理上下文组装、压缩、裁剪和传递 |
| 协同扩展 | 支持多 Agent 协作和动态能力组合 |
| 安全可控 | 提供身份、权限、沙箱、审批和审计机制 |
| 稳定可靠 | 支持故障隔离、超时、重试、恢复和幂等 |
| 持续进化 | 通过评估、反馈和版本管理持续改进 Agent 能力 |

八个目标之间有先后关系。统一运行是地基，没有标准化的 Runtime，后面的复用与编排都无从谈起；能力复用是收益的来源，把模型、工具、记忆收进统一管理，成本与权限才有统一收口的地方；任务执行与上下文管理决定了 Agent 能不能做成一件真正的业务事，而不是一次问答；安全可控与稳定可靠是上线的前提，它们不产生功能，但决定这套东西能不能在生产环境待住；持续进化决定它能不能在半年之后比现在更好。

最终目标是：

让 Agent 应用只关注业务目标和领域逻辑，将通用的运行、执行、资源管理与治理能力交给 Agent OS。

## 二、Agent OS 与传统操作系统、应用平台的区别

Agent OS 并不是传统操作系统的简单升级，也不是普通的应用开发平台。它是在大模型和智能体技术背景下，面向非确定性任务执行建立的一套新的运行基础设施。

### 2.1 与传统操作系统的区别

传统操作系统的核心任务是管理计算机硬件资源，为应用程序提供统一的运行环境。

Agent OS 则主要管理智能体运行所需要的模型、工具、上下文、记忆和任务执行资源。

![传统操作系统与 Agent OS 的三层对照：左边是传统操作系统的三层，自上而下是应用程序（浏览器、数据库、业务程序）、操作系统（进程管理、内存管理、文件系统、网络、I/O、权限）、计算机硬件（CPU、内存、磁盘、网络设备）；右边是 Agent OS 的三层，自上而下是 Agent 应用（问答、问数、客服、研究型）、Agent OS（运行时、上下文、记忆、工具、流程、安全）、智能能力与外部资源（大模型、向量库、企业数据、API、执行环境、基础设施）。左右之间用虚线对应同一位置，虚线中点标注应用层、运行层、资源层三个对应名。](figs/agent-os-boundary-os-compare.svg)

两者的核心差异：

| 对比维度 | 传统操作系统 | Agent OS |
| --- | --- | --- |
| 管理对象 | 进程、线程、内存、文件 | Agent、Task、Context、Tool |
| 执行主体 | 确定性程序 | 具有自主决策能力的 Agent |
| 执行方式 | 指令驱动 | 目标驱动与指令驱动结合 |
| 执行流程 | 预定义程序逻辑 | 动态规划与流程编排 |
| 资源管理 | CPU、内存、磁盘、网络 | 模型、Token、工具、数据、执行环境 |
| 状态管理 | 进程状态、文件状态 | 会话状态、任务状态、记忆状态 |
| 异常处理 | 异常捕获、进程恢复 | 重试、补偿、检查点、任务恢复 |
| 安全管理 | 用户、进程、文件权限 | Agent 身份、工具权限、数据权限、审批 |
| 运行监控 | CPU、内存、进程指标 | Token、模型调用、任务轨迹、工具调用、质量指标 |

需要注意，Agent OS 不需要重新实现传统操作系统的进程管理、内存管理和网络协议栈，而是建立在操作系统、容器和云基础设施之上。两者的相似处在结构，不在实现：都是把不可靠的执行环境配上确定的运行规则，但被管理的对象换了。

### 2.2 与传统应用平台的区别

传统应用平台通常提供应用开发、部署、运行、集成和管理能力。

例如：

- PaaS：应用部署、服务运行和资源管理。
- 微服务平台：服务注册、发现、通信和治理。
- 工作流平台：流程定义、任务编排和状态流转。
- AI 平台：模型训练、部署、推理和评估。

这些平台可以为 Agent OS 提供基础能力，但不能完全替代 Agent OS。

| 平台类型 | 核心管理对象 | 主要解决的问题 |
| --- | --- | --- |
| PaaS | 应用与服务 | 应用如何部署和运行 |
| 微服务平台 | 微服务 | 服务如何通信与治理 |
| Workflow 平台 | 工作流 | 流程如何编排和执行 |
| AI 平台 | 模型 | 模型如何训练、部署和推理 |
| Agent OS | Agent 与任务 | 智能体如何运行、执行、协同和治理 |

其中最重要的区别是：

传统 Workflow 通常执行预定义流程，而 Agent OS 还需要支持 Agent 根据目标、上下文和执行结果动态调整行动计划。

传统 AI 平台关注模型能力，Agent OS 关注如何将模型能力组织成可以执行实际任务的智能体系统。

这两条区别指向同一个事实：Agent OS 的执行对象不是流程，而是目标。流程可以由 Agent 的一部分构成，Agent 也可以在流程的某一段里做判断。平台如果只提供流程引擎，Agent 的动态部分就无处安放。

### 2.3 Agent OS 与其他基础设施的关系

Agent OS 不应该试图替代所有已有平台，而应该建立在已有基础设施之上。

| 基础设施 | 与 Agent OS 的关系 |
| --- | --- |
| Kubernetes | 提供容器编排和计算资源管理 |
| Docker / Containerd | 提供容器运行环境 |
| Temporal | 可提供持久化 Workflow 执行能力 |
| Kafka | 可提供异步事件通信能力 |
| PostgreSQL | 可提供结构化数据与状态存储 |
| Redis | 可提供缓存和临时状态管理 |
| 向量数据库 | 提供语义检索和向量存储 |
| LLM Gateway | 提供统一模型访问与调用治理 |
| API Gateway | 提供外部 API 访问入口 |

设计原则：

Agent OS 应该重点建设 Agent 特有的运行与治理能力，而不是重复建设成熟的基础设施。

判断标准很朴素：这块能力如果换一个领域还能原样使用，它多半属于成熟基础设施；如果它只在 Agent 场景下才显出独特形态，它才属于 Agent OS。状态存储、消息队列、容器编排都属于前者；上下文装配、任务与推理的耦合、工具调用的授权链属于后者。

## 三、Agent OS 的系统边界与职责划分

这是 Agent OS 设计中最重要的部分。

如果系统边界不清晰，就容易出现两种问题：

- 职责过度集中：Agent OS 变成一个包含所有功能的庞大平台。
- 职责过度分散：每个 Agent 应用都重复实现 Runtime、记忆、工具、安全和任务管理。

因此，需要明确 Agent OS 管什么、不管什么，以及与其他系统如何协作。

### 3.1 Agent OS 的系统边界

从逻辑上，可以将整个 Agent 系统划分为五个部分：

第一层：Agent 应用层——业务目标、领域规则、业务流程、专业 Agent、应用交互。

第二层：Agent OS（核心管理边界）——Agent Runtime、Task & Workflow、Context Engineering、Memory Service、Tool Runtime、Knowledge & RAG、Agent Registry、Session Service、Security & Governance、Observability & Evaluation。

第三层：AI 能力基础设施——LLM Gateway、模型服务、Embedding、Reranker、多模态服务。

第四层：企业外部系统——ERP、CRM、数据库、业务 API、文件系统、知识平台、第三方 SaaS。

第五层：基础设施层——Kubernetes、容器、消息队列、数据库、对象存储、网络和 GPU 资源。

![Agent OS 的系统边界与职责对照：中间是 Agent OS 的实线边界框，框内三行是九项职责的归并展开——管理（注册、发现、版本、配置、生命周期）、运行（运行时、执行环境、状态管理、资源控制）、治理（身份、权限、沙箱、审批、审计、日志、追踪、评估）。框左侧的竖列是 Agent 应用层的三项内容：业务目标、领域规则与流程、交付标准；框右侧竖列分两段，上段是企业外部系统（ERP、CRM、数据库、业务 API、文件系统、知识平台、第三方 SaaS），下段是基础设施（Kubernetes、容器、消息队列、存储、网络、GPU）。框下方是一条虚线带，写明模型训练与底层推理由模型平台负责、核心业务数据的管理归业务系统。](figs/agent-os-boundary-scope.svg)

上述是逻辑分层，不是严格的单向调用关系。例如 Agent OS 可以通过 Tool Runtime 调用企业外部系统，也可以通过 LLM Gateway 调用模型服务。边界画的是所有权，不是调用拓扑。

### 3.2 Agent OS 应该负责什么

Agent OS 的职责可以归纳为九个方面。

| 职责 | 核心内容 |
| --- | --- |
| Agent 管理 | Agent 注册、发现、版本、配置和生命周期 |
| Agent 运行 | Runtime、执行环境、状态管理和资源控制 |
| 上下文管理 | 上下文组装、压缩、裁剪、隔离和传递 |
| 记忆与知识 | 记忆存储、检索、更新、知识召回和重排 |
| 能力管理 | Tool 注册、发现、授权、调用和结果处理 |
| 任务执行 | 任务规划支持、流程编排、调度、重试和恢复 |
| 多 Agent 协同 | Agent 间通信、任务委派、协作和结果汇总 |
| 安全治理 | 身份认证、权限控制、沙箱、审批和审计 |
| 运行治理 | 日志、追踪、指标、评估和持续优化 |

这里需要区分：Agent OS 提供通用机制，Agent 应用提供具体业务策略。

例如，Agent OS 可以提供任务规划执行框架，但不一定负责定义某个业务任务应该拆分成哪些具体步骤。退款工单要先查订单再核政策，这两步的顺序由业务规则决定；「任务可以分解、分解后的子任务要各自有状态、状态变化要可追溯」是平台提供的机制，与退不退款无关。

### 3.3 Agent OS 不应该负责什么

Agent OS 的边界同样需要通过明确的非职责来约束。

| 非职责 | 应该由谁负责 | 原因 |
| --- | --- | --- |
| 具体业务规则 | Agent 应用或领域服务 | 业务规则具有领域特异性 |
| 业务流程定义 | Agent 应用 / Workflow 定义 | 不同业务流程差异较大 |
| 领域知识生产 | 企业知识系统 / 业务团队 | 知识内容属于业务资产 |
| 核心业务数据管理 | 企业业务系统 | 避免重复建设数据主系统 |
| 模型训练 | 模型平台 | 属于模型生命周期管理 |
| 模型底层推理 | 模型服务平台 | 属于模型计算基础设施 |
| 容器与集群管理 | Kubernetes 等基础设施 | 避免重复建设资源编排能力 |
| 外部系统内部逻辑 | 外部业务系统 | 遵循系统职责边界 |

需要特别注意三个容易混淆的边界。

第一，Agent OS 不等于 Agent 应用平台。

Agent OS 提供通用运行机制，Agent 应用平台可以在此基础上进一步提供应用搭建、模板、低代码配置、发布和运营能力。两者可以由同一个团队运营，也可以是两层不同的产品。区分它们的不是功能多少，而是运行机制归谁：运行机制是 Agent OS 的，应用搭建与配置体验是应用平台的。

第二，Agent OS 不等于 LLM Gateway。

LLM Gateway 负责模型访问、路由、限流、降级、成本管理等。Agent OS 负责决定何时调用模型、使用什么上下文以及如何处理模型返回结果。同一次模型调用，在网关看来是「一个带参数的请求」，在 Agent OS 看来是「某个任务在第几步的一次推理」——它要带上任务状态、上下文来源与本次调用的用途。前者是通道，后者是编排。

第三，Agent OS 不等于 Workflow Engine。

Workflow Engine 是 Agent OS 的核心执行组件之一，但 Agent OS 还需要处理 Agent 生命周期、上下文、记忆、工具、安全和治理等问题。把两者混为一谈的典型后果是把 Agent 的动态行为硬塞进流程图：模型每次要调什么工具都得改流程，流程图越改越密，最后流程不再是执行主体，只是 Agent 的日志。

### 3.4 职责划分的判断标准

在设计过程中，可以通过四个问题判断某项能力是否应该进入 Agent OS：

1. 是否被多个 Agent 应用共同需要？
2. 是否属于 Agent 的通用运行机制？
3. 是否需要统一的安全、状态或生命周期管理？
4. 是否能够通过标准接口被不同 Agent 复用？

如果大多数答案为是，就适合进入 Agent OS。

![Agent OS 职责归属的判定流程：左上角是待判断的能力（例如「审批时能不能读订单」），随后经过四个菱形判断——是否被多个 Agent 应用共同需要、是否属于 Agent 的通用运行机制、是否需要统一的安全与生命周期管理、是否能够通过标准接口复用；判断之间是「继续下一个问题」的箭头。每个判断的右侧出口标「是」，指向右上方的 Agent OS 职责框；左侧出口标「否」，沿虚线下行后指向下方的业务侧归属框。图中说明：四个问题里多数为是，能力归 Agent OS；多数为否，归业务侧。](figs/agent-os-boundary-criteria.svg)

如果能力高度依赖某个业务领域，则应该放在具体 Agent 应用或领域服务中。

实践里最常见的情形是四项各答一半。比如「审批」这件事：审批流的状态管理是通用的，放平台；「什么情况要审批」是业务规则，放应用。拆分的做法是平台提供审批任务、审批节点、审批记录与超时策略，由应用在任务定义里声明触发条件与审批人角色。

## 四、Agent OS 的核心能力与子系统组成

Agent OS 应该由一组职责清晰、边界明确、相互协作的子系统构成。

这里需要区分两种能力：

- 核心运行能力：直接参与 Agent 的执行过程。
- 平台管理能力：负责 Agent 的配置、资源、安全和运行治理。

### 4.1 核心子系统全景

建议将 Agent OS 划分为以下十二个核心子系统。

| 子系统 | 核心职责 | 主要能力 |
| --- | --- | --- |
| Agent Registry | Agent 管理 | 注册、发现、版本、配置 |
| Agent Runtime | Agent 运行 | 启动、执行、暂停、恢复 |
| Session Service | 会话管理 | 会话创建、状态、多轮交互 |
| Context Engineering | 上下文管理 | 组装、压缩、裁剪、传递 |
| Memory Service | 记忆管理 | 短期、长期、情景、语义记忆 |
| Knowledge & RAG | 知识管理 | 检索、召回、重排、引用 |
| Tool Runtime | 工具管理与执行 | 注册、发现、授权、调用 |
| Workflow Engine | 流程编排 | 流程定义、节点执行、状态流转 |
| Task Service | 任务管理 | 创建、分解、调度、持久化、恢复 |
| Multi-Agent Service | Agent 协同 | 委派、通信、协作、结果汇总 |
| Security & Governance | 安全治理 | 身份、权限、沙箱、审批、审计 |
| Observability & Evaluation | 运行观测与评估 | 日志、追踪、指标、质量评估 |

此外，还需要建设若干横向基础服务：

- LLM Gateway：统一模型访问。
- Event Bus：事件驱动和异步通信。
- Artifact Service：文件、代码、报告等产物管理。
- Prompt Management：提示词版本、实验和发布。
- Scheduler：定时、延迟和分布式任务调度。
- Sandbox Service：隔离执行环境。
- Policy Engine：策略管理与执行。
- Cost Management：Token、模型和工具成本管理。

这些服务可以独立建设，也可以在早期合并部署。

![Agent OS 的子系统全景：图分上下两片。上片是十二个核心子系统，按四个纵列排列——管理类（Agent 注册、Agent 运行时、会话服务）、能力类（上下文工程、记忆服务、知识与 RAG、工具运行时）、执行类（任务服务、流程引擎）、协作与治理类（多 Agent 协作、安全治理、可观测与评估），每列外面套一个虚线框。下片是横向基础服务，用一条长条表示：模型网关、事件总线、产物服务、提示词平台、调度器、沙箱服务、策略引擎、成本管理，各列底部用虚线连到这条带上。图下方另有一块列出 P0、P1、P2 的建设节奏。](figs/agent-os-boundary-subsystems.svg)

### 4.2 核心能力之间的关系

Agent OS 不是简单地将多个服务组合在一起，而是需要建立统一的运行协作机制。

一个典型的执行过程如下：

1. Agent Registry 根据应用配置加载对应 Agent。
2. Session Service 创建或恢复用户会话。
3. Task Service 创建任务并维护任务状态。
4. Context Engineering 组装当前任务所需上下文。
5. Agent Runtime 驱动 Agent 执行推理循环。
6. Agent 根据需要调用 LLM Gateway、Memory、Knowledge 和 Tool Runtime。
7. Workflow Engine 管理确定性流程及其节点执行。
8. Multi-Agent Service 在需要时将子任务委派给其他 Agent。
9. Security & Governance 在执行过程中进行权限校验、风险控制和人工审批。
10. Observability & Evaluation 记录运行轨迹、成本和任务质量。
11. Artifact Service 保存最终交付物。

这十一个步骤在真实系统里并不是一条直线。步骤五的推理循环会反复回到步骤四重新组装上下文；步骤六里的工具调用可能触发一次新的子任务，从而在步骤八处分叉；步骤九的审批可能把任务挂起，等外部事件再回来。

![Agent OS 的一次执行：谁在什么时候调谁。图中央是 Agent Runtime 的推理循环，左侧依次为 Agent 注册与会话服务（一次性的前置），右侧依次为上下文工程、记忆与知识、工具运行时、模型网关（循环内被调用，实线出去是调用，虚线回来是返回结果），下方是任务服务与流程引擎（状态与确定性流程，实线向下是推进，虚线向上是状态回填），左下是外部事件框，用虚线箭头标「唤醒」指向任务服务。更下方是安全治理与可观测评估（横切每一跳）。](figs/agent-os-boundary-exec-flow.svg)

真正的骨架是：Agent Runtime 在中间驱动，其余模块围绕它各管一段。上下文、记忆、工具、模型是它可以调用的能力；任务与流程是它推进时依赖的状态底座；安全与观测横切每一跳。这三条回流箭头是整套机制能跑起来的关键——推理不是一次性的直线调用，而是一个带反馈的循环。

### 4.3 子系统的建设优先级

不是所有能力都需要在第一阶段独立建设。

| 优先级 | 子系统 | 建设原因 |
| --- | --- | --- |
| P0 | Agent Runtime | Agent 的统一运行基础 |
| P0 | Task Service | 任务执行和状态管理 |
| P0 | Workflow Engine | 可靠流程编排 |
| P0 | Context Engineering | 上下文组织和管理 |
| P0 | Memory Service | 会话之外的记忆管理 |
| P0 | Tool Runtime | 外部能力接入 |
| P0 | Security & Governance | 生产环境安全保障 |
| P0 | Observability | 运行可观测性 |
| P1 | Agent Registry | 多 Agent 统一管理 |
| P1 | Session Service | 多轮交互和会话管理 |
| P1 | Knowledge & RAG | 企业知识能力 |
| P1 | Multi-Agent Service | 多 Agent 协同 |
| P1 | Event Bus | 异步事件驱动 |
| P1 | Artifact Service | 交付物管理 |
| P2 | Evaluation & Evolution | 评估和持续优化 |
| P2 | Cost Management | 精细化成本治理 |
| P2 | Advanced Scheduler | 复杂分布式调度 |

注意：优先级是建设阶段建议，不代表 P1、P2 能力可以完全缺失。例如 P0 阶段就必须具备基础会话管理、审计和效果评估能力，只是可以暂时不建设独立服务。

## 五、Agent OS 与 Agent 应用、模型及外部系统的关系

Agent OS 不是孤立运行的系统，它位于 Agent 应用、模型能力、企业业务系统和基础设施之间，承担统一运行与协调职责。

### 5.1 与 Agent 应用的关系

Agent 应用是面向具体业务场景的智能体产品。

例如：

| Agent 应用 | 业务目标 | 依赖的 Agent OS 能力 |
| --- | --- | --- |
| 问答 Agent | 回答用户问题 | Context、Knowledge、Memory |
| 问数 Agent | 分析企业数据 | Runtime、Tool、Security、Workflow |
| 客服 Agent | 处理客户咨询和业务操作 | Task、Workflow、Tool、HITL |
| 研究型 Agent | 完成复杂研究任务 | Task、Memory、Knowledge、Multi-Agent |
| 长任务 Agent | 持续完成跨时间任务 | Task、Workflow、Scheduler、Artifact |

Agent 应用主要负责：

- 业务目标定义。
- 领域知识和业务规则。
- 任务场景设计。
- Agent 行为策略。
- 业务流程配置。
- 输出格式和交付标准。

Agent OS 主要负责：

- 提供统一运行环境。
- 管理公共能力。
- 执行任务和流程。
- 管理状态与上下文。
- 提供安全和治理能力。

两者之间通过标准化 Agent Definition、Runtime API、Task API 和 Tool API 进行交互。Agent Definition 是应用向平台声明的东西：它有哪些能力、用哪些模型、受哪些权限约束、输出交付什么；平台读声明、给运行保证，不去解释声明里的业务含义。

### 5.2 与模型的关系

模型是 Agent 的推理能力来源，但模型本身并不是完整的 Agent。

模型负责：

- 自然语言理解。
- 意图识别。
- 内容生成。
- 逻辑推理。
- 计划生成。
- 多模态信息理解。

Agent OS 负责：

- 选择合适的模型。
- 提供模型调用上下文。
- 解析模型输出。
- 执行工具调用。
- 管理推理循环。
- 控制 Token 和调用成本。
- 处理模型超时、异常和降级。

两者通过 LLM Gateway 解耦。

![Agent OS 与模型的关系：左侧是 Agent Runtime，框内写明它的三件事——决定何时推理、传入什么上下文、如何处理模型返回；中间是 LLM Gateway，框内写明模型路由与负载均衡、限流重试与降级、成本归因与用量结算；两者之间的实线箭头标「调用」，虚线箭头标「结果」。右侧是三个模型——模型 A 通用推理、模型 B 代码生成、模型 C 多模态，网关到三个模型的分支线上标「按能力与代价选择」，右下角另标「供应商与版本可替换 · 私有化部署同样接入」。](figs/agent-os-boundary-model.svg)

Agent OS 应该避免与模型服务形成强绑定，支持不同模型供应商、不同模型版本以及私有化模型部署。强绑定会在两个方向上付出代价：换模型要改业务代码，同一模型的新版本一发布就得跟着升级。

### 5.3 与外部系统的关系

Agent 的价值最终体现在对外部业务系统的理解和操作上。

例如：

- 访问 CRM 查询客户信息。
- 调用 ERP 创建订单。
- 查询企业数据库。
- 读取文件和知识库。
- 创建和更新工单。
- 执行代码和仿真实验。

Agent OS 不直接承担这些系统的业务逻辑，而是通过 Tool Runtime 统一管理外部能力。

工具调用需要经过：

1. 工具注册与发现。
2. Agent 身份认证。
3. 工具权限校验。
4. 参数校验与风险检查。
5. 工具执行。
6. 结果标准化。
7. 执行日志与审计。

这样可以避免 Agent 直接绕过权限控制访问外部系统。

这七步的顺序不能随意调换。权限校验在参数校验之前，是因为「这个人能不能查订单」比「订单号格式对不对」更根本；风险检查在执行之前，是因为参数合法不等于操作无害，删除、付款、发信这类动作要单独看一遍；结果标准化在日志之前，是因为不同工具的返回结构不统一，日志和评估就没法用同一套字段。

![外部能力接入的七步管控链：自上而下七个环节——工具注册与发现、身份认证、权限校验、参数校验与风险检查、工具执行、结果标准化、执行日志与审计。左侧一条竖向标注「调用方：Agent Runtime」，右侧竖向标注「被调方：ERP、CRM、数据库、业务 API、文件系统」。每个环节右侧标出失败时的处置：找不到工具返回候选列表、身份不明拒绝调用、越权直接拒绝并记审计、参数不合法返回校验错误、高风险动作转人工审批、执行异常按幂等键重试或补偿、结果结构不统一按契约适配、审计缺失则整条调用作废。](figs/agent-os-boundary-tool-chain.svg)

### 5.4 各系统之间的责任边界

| 系统 | 提供什么 | 不负责什么 |
| --- | --- | --- |
| Agent 应用 | 业务目标和领域行为 | 通用运行基础设施 |
| Agent OS | Agent 运行、任务执行和治理 | 具体业务数据和领域规则 |
| 模型平台 | 模型推理与模型服务 | Agent 任务生命周期 |
| 企业业务系统 | 业务数据和业务操作 | Agent 推理与自主决策 |
| 基础设施平台 | 计算、存储、网络资源 | Agent 业务执行逻辑 |

## 六、Agent OS 的分层架构与模块边界

明确系统职责之后，需要进一步将 Agent OS 组织成合理的技术架构。

分层架构解决的是系统内部的组织问题，模块边界解决的是不同子系统之间的职责和依赖问题。

### 6.1 Agent OS 分层架构

建议采用六层逻辑架构。

L1 · Agent Application Layer——问答 Agent、问数 Agent、客服 Agent、研究型 Agent、长任务 Agent。

L2 · Agent Runtime Layer——Agent Runtime、Reasoning Loop、Execution Environment、Agent Lifecycle。

L3 · Agent Capability Layer——Context、Memory、Knowledge、Tools、Multi-Agent、Prompt。

L4 · Execution & Orchestration Layer——Task Service、Workflow Engine、Scheduler、Event Bus、Checkpoint、Recovery。

L5 · Platform Governance Layer——Registry、Session、Security、Policy、Observability、Evaluation、Cost。

L6 · Infrastructure & Integration Layer——LLM Gateway、Database、Vector DB、Object Storage、Kubernetes、Container、External API。

需要注意，LLM Gateway 从逻辑上属于 AI 能力接入基础设施，因此放在底层集成层；具体部署时也可以作为独立的平台服务。

![Agent OS 的六层架构：自上而下六个横向层带，每层一个名称加一行职责说明。最上层是应用层（问答、问数、客服、研究型、长任务五类 Agent 应用），第二层是运行层（Agent 运行时、推理循环、执行环境、生命周期），第三层是能力层（上下文、记忆、知识、工具、多 Agent、提示词），第四层是执行编排层（任务服务、流程引擎、调度器、事件总线、检查点、恢复），第五层是治理层（注册中心、会话、安全、策略、可观测、评估、成本），最下层是基础设施与集成层（模型网关、数据库、向量库、对象存储、Kubernetes、容器、外部 API）。右侧一条竖带标出横向贯穿的三类约束：身份与租户、状态所有权、动作授权与审计。](figs/agent-os-boundary-six-layers.svg)

六层里只有第五层是横向的，第四层与第三层的界线最容易被画错。任务状态属于执行编排层，任务里的上下文快照属于能力层：前者是「这个任务走到哪一步」，后者是「这一步看到了什么」。两者都叫状态，但所有者不同——混在一处就会出现两套状态各自为政。

### 6.2 各层职责

| 层次 | 核心职责 | 设计重点 |
| --- | --- | --- |
| Application Layer | 承载业务 Agent | 业务逻辑与平台解耦 |
| Runtime Layer | 驱动 Agent 执行 | 推理循环、状态转换、执行控制 |
| Capability Layer | 提供可复用能力 | 标准接口、能力注册、权限管理 |
| Execution Layer | 管理任务和流程 | 持久化、调度、恢复、幂等 |
| Governance Layer | 管理运行安全和质量 | 策略、审计、评估、监控 |
| Infrastructure Layer | 提供底层资源 | 可替换、可扩展、标准化接入 |

### 6.3 模块之间的依赖关系

模块之间不应该形成随意调用的网状结构。

建议遵循以下依赖规则：

- Agent Application 通过标准 API 使用 Agent OS。
- Agent Runtime 调用 Context、Memory、Tool 等能力服务。
- Task Service 和 Workflow Engine 共同负责任务执行与流程状态管理。
- Tool Runtime 通过权限和策略服务控制外部调用。
- 所有执行组件统一接入 Observability。
- 所有模型调用统一通过 LLM Gateway。
- 跨服务异步通信通过 Event Bus。
- 状态和产物分别由持久化存储和 Artifact Service 管理。

### 6.4 控制面与数据面分离

生产级 Agent OS 应进一步采用 Control Plane 与 Data Plane 分离的设计。

Control Plane 负责配置、管理、治理和策略控制：Agent Registry、Prompt Management、Policy Engine、Model Configuration、Tool Registry、Evaluation、Version Management。

Data Plane 负责实际请求处理和任务执行：Agent Runtime、Task Execution、Workflow Execution、Context Assembly、Tool Invocation、Memory Retrieval、Model Invocation。

![Agent OS 的控制面与数据面：左右两块。左侧控制面列出配置与治理项——Agent Registry、Prompt Management、Policy Engine、Model Configuration、Tool Registry、Evaluation、Version Management；右侧数据面列出执行项——Agent Runtime、Task Execution、Workflow Execution、Context Assembly、Tool Invocation、Memory Retrieval、Model Invocation。两块之间是三条箭头：实线向右「下发配置与版本」，实线向左「上报指标与事件」，虚线向右「策略与发布门禁」。图下的说明写明：改一次提示词是一次配置发布而不是一次 reload，任务按开始时间加载对应版本，两条轨迹互不干扰。](figs/agent-os-boundary-control-data.svg)

两者的关系：

- Control Plane 定义 Agent 如何运行。
- Data Plane 负责 Agent 实际运行。
- Control Plane 管理配置、版本和策略。
- Data Plane 加载配置并执行任务。
- Control Plane 负责全局治理。
- Data Plane 负责执行过程中的实时约束。

这种设计能够避免管理操作影响在线任务执行，也有利于后续实现多集群、多租户和弹性扩展。

分开之后，「改一次提示词」不再是一台线上机器的 reload，而是一次配置发布：控制面生成新版本，数据面按任务开始的时间点加载对应版本。已在跑的任务继续用旧版本跑完，新任务用新版本，两条轨迹互不干扰。

## 七、Agent OS 的核心对象与领域模型

Agent OS 是一组基础服务的集合，这组服务之上还需要一层统一的领域模型。

如果缺乏统一的核心对象，不同模块就会使用不同的 Agent ID、Task ID、Session ID 和执行状态，最终导致系统集成复杂、状态不一致和治理困难。

### 7.1 核心领域对象

建议将 Agent OS 的核心领域对象划分为七组。

| 领域对象 | 核心对象 | 主要职责 |
| --- | --- | --- |
| Agent 领域 | Agent、AgentVersion、AgentConfig | 定义 Agent 身份、能力和配置 |
| 会话领域 | Session、Message、Conversation | 管理用户交互和会话状态 |
| 任务领域 | Task、SubTask、Execution | 管理任务及执行过程 |
| 上下文领域 | Context、ContextItem、ContextSnapshot | 管理执行上下文 |
| 能力领域 | Tool、Skill、Capability | 管理可调用能力 |
| 记忆知识领域 | Memory、Knowledge、Retrieval | 管理记忆和知识资源 |
| 治理领域 | Policy、Permission、Approval、Audit | 管理安全、审批和审计 |

此外，还需要 Artifact、Workflow、Event、Checkpoint、ModelInvocation 等辅助对象。

### 7.2 核心对象之间的关系

![Agent OS 的核心对象关系：最左是租户（Tenant），三条「拥有」线分别指向 Agent、Agent 版本与会话。中间是执行骨架——Agent 以「执行」指向任务，任务向下「分解」出子任务，并以「产生」指向执行记录。右侧是能力与产物——执行记录「持有快照」「调用工具」「产出产物」分别指向上下文快照、工具调用记录与产物；执行记录向下「需要」审批，审批再向下「记录」进审计。图下方一块列出三条最要紧的关系。](figs/agent-os-boundary-domain-objects.svg)

这个模型表达了几个关键关系：

- Tenant 是资源归属和隔离的基本边界。
- Agent 是任务执行的智能体定义。
- AgentVersion 用于保证运行版本可追踪。
- Session 维护多轮交互状态。
- Task 表示需要完成的目标。
- Execution 表示一次具体执行过程。
- ContextSnapshot 保存执行时的上下文快照。
- ToolInvocation 是一次工具调用的完整凭据。
- Artifact 保存任务产生的交付物。
- Approval 管理需要人工介入的节点。
- Audit 记录关键操作和执行事实。

### 7.3 核心对象的数据结构

以下给出几个重要对象的参考结构。

1. Agent

```json
{
  "agent_id": "agent_customer_service",
  "name": "Customer Service Agent",
  "version": "1.0.0",
  "status": "active",
  "runtime_config": {
    "model": "model-id",
    "max_iterations": 20,
    "timeout_seconds": 600
  },
  "capabilities": [
    "knowledge_retrieval",
    "ticket_management",
    "order_query"
  ],
  "tool_ids": [
    "tool_ticket_create",
    "tool_order_query"
  ]
}
```

2. Task

```json
{
  "task_id": "task_001",
  "tenant_id": "tenant_001",
  "agent_id": "agent_customer_service",
  "session_id": "session_001",
  "task_type": "business_operation",
  "goal": "处理客户退款申请",
  "status": "running",
  "priority": 5,
  "parent_task_id": null,
  "deadline": null,
  "created_at": "2027-01-01T10:00:00Z"
}
```

3. Execution

```json
{
  "execution_id": "exec_001",
  "task_id": "task_001",
  "agent_version": "1.0.0",
  "status": "running",
  "current_step": "check_refund_policy",
  "iteration": 3,
  "checkpoint_id": "checkpoint_003",
  "started_at": "2027-01-01T10:00:10Z",
  "finished_at": null
}
```

4. Tool

```json
{
  "tool_id": "tool_ticket_create",
  "name": "create_ticket",
  "description": "创建客服工单",
  "input_schema": {},
  "output_schema": {},
  "permission_scope": [
    "ticket:create"
  ],
  "execution_mode": "remote",
  "timeout_seconds": 30,
  "idempotent": true
}
```

这些结构是逻辑模型示例，实际实现需要根据服务边界、数据库模型和 API 契约进一步细化。

### 7.4 统一对象模型的设计原则

建议遵循以下原则：

1. 统一身份标识：Agent、Task、Session、Execution、Tool 等对象使用全局唯一标识。
2. 明确租户归属：需要隔离的数据对象具备 tenant_id。
3. 区分定义与实例：Agent Definition 与 Agent Runtime Instance 分离。
4. 区分任务与执行：Task 表示目标，Execution 表示一次执行尝试。
5. 状态可持久化：任务和执行状态不能仅存在于内存。
6. 版本可追溯：任务运行时绑定具体 Agent、Prompt 和工具版本。
7. 事件可追踪：重要状态变化记录事件，形成完整执行轨迹。
8. 产物独立管理：文件、报告、代码等通过 Artifact 引用，不直接塞入任务记录。

特别需要强调：Task 和 Execution 不能混为一谈。

例如，一个客服退款任务可能因为外部接口超时而执行三次。Task 只有一个，但 Execution 可以有三次。这样才能准确记录重试历史、执行结果和成本。混为一谈的后果不是少几个字段，而是重试语义整个塌掉：重试到底是新任务还是老任务继续，调用方无从判断，重试次数与成本也就统计不出来。

## 八、Agent OS 的架构约束与设计原则

Agent OS 面对的是一个具有非确定性、外部依赖多、执行时间长、资源消耗不稳定的系统环境。

因此，不能直接照搬传统 CRUD 应用的设计方式。

需要在架构层面建立一组明确的约束。

### 8.1 核心架构原则

| 原则 | 设计要求 |
| --- | --- |
| 职责单一 | Agent OS 管通用运行机制，业务 Agent 管领域逻辑 |
| 松耦合 | Runtime、Workflow、Memory、Tool 等通过标准接口协作 |
| 能力可插拔 | 模型、工具、存储和执行环境支持替换 |
| 状态持久化 | 长任务不能依赖单个进程的内存状态 |
| 执行可恢复 | 支持 Checkpoint、Retry、Resume 和 Compensation |
| 安全默认 | 工具和数据访问默认拒绝，显式授权 |
| 多租户隔离 | 数据、记忆、执行环境和资源配额按租户隔离 |
| 可观测 | 每次推理、工具调用和任务状态变化可追踪 |
| 可评估 | Agent 输出和执行质量可以量化 |
| 可扩展 | 支持横向扩展和分布式执行 |

### 8.2 确定性与非确定性的分离

这是 Agent OS 最重要的设计原则之一。

Agent 的推理具有非确定性：

- 相同输入可能产生不同输出。
- 任务规划可能动态变化。
- 工具调用可能由模型决定。
- 执行步骤可能根据反馈不断调整。

但是，生产环境的任务执行必须具备确定性约束。

例如：

- 权限校验必须确定。
- 任务状态转换必须确定。
- 资金操作必须有明确业务规则。
- 审批流程必须可验证。
- 任务恢复必须遵循持久化执行记录。

因此，应该采用：

Agent 负责动态决策，Workflow 负责确定性执行，Policy 负责约束边界，Runtime 负责统一调度。

![确定性与非确定性的分离：左侧是 Agent 的决策区，列出动态的部分——目标理解、计划生成、动作选择、上下文重组，标注「不要求可复现」。右侧是确定性区，列出受约束的部分——权限校验、状态转换、资金规则、审批校验、恢复依据，标注「必须可复现」。两区之间是一道边界线，线上标「Policy 约束边界」，线下标「Workflow 与持久化执行记录」。图下注明：同一份执行记录，决策过程可以不同，落到外部世界的副作用必须一致。](figs/agent-os-boundary-determinism.svg)

这并不是要求所有 Agent 行为都通过固定 Workflow 实现，而是要求所有具有业务影响的执行行为都受到确定性机制约束。分界线画在「有没有副作用」上，不画在「谁做的决定」上。

### 8.3 长任务与持久化执行

Agent OS 必须考虑执行时间较长的任务。

例如研究型 Agent 可能需要持续数小时甚至数天完成资料收集、实验分析和报告生成。

因此需要支持：

- 任务状态持久化。
- 执行进度记录。
- Checkpoint 检查点。
- 中断与恢复。
- 超时与取消。
- 失败重试。
- 人工审批与等待。
- 执行结果和产物持久化。

需要避免将长任务简单实现为一个长期运行的 HTTP 请求或常驻内存的 Agent 进程。

这两条路都走不远。HTTP 请求撑不过网关与负载均衡的空闲超时，常驻进程撑不过发布与扩缩容。真正的做法是让任务状态成为持久化的数据，让进程成为随时可换的执行者。

### 8.4 多租户与资源隔离

企业级 Agent OS 通常需要支持多个组织、多个部门和多个业务应用。

需要明确隔离：

| 资源 | 隔离要求 |
| --- | --- |
| Agent 配置 | 租户级权限与可见性 |
| Session | 会话数据隔离 |
| Memory | 记忆访问隔离 |
| Knowledge | 知识库权限隔离 |
| Tool | 工具调用授权 |
| Execution | 执行环境与资源隔离 |
| Artifact | 文件和产物访问隔离 |
| Model | 模型配额和调用预算 |

不能仅依靠 tenant_id 字段完成全部隔离。涉及代码执行、文件访问和外部网络访问的场景，还需要进程、容器、网络和存储层面的安全隔离。

### 8.5 幂等性与一致性

Agent 可能在工具调用成功后、任务状态保存前发生故障。

例如：

1. Agent 调用外部系统创建订单。
2. 外部系统成功创建订单。
3. Agent Runtime 意外退出。
4. 系统重启后重新执行工具调用。

如果没有幂等机制，就可能重复创建订单。

因此需要：

- Task ID 和 Execution ID。
- Tool Invocation ID。
- 幂等键。
- 工具调用结果持久化。
- 关键操作状态记录。
- 必要时使用 Outbox、Saga 和补偿机制。

对于外部系统不支持幂等的操作，不能假设简单重试就是安全的，需要查询操作结果或引入业务侧去重机制。

### 8.6 成本与资源控制

Agent 的成本不只是模型 Token，还包括：

- 模型推理成本。
- 工具调用成本。
- 向量检索成本。
- 代码执行成本。
- GPU 和计算资源成本。
- 长任务运行成本。
- 文件存储和网络传输成本。

需要支持 Token Budget、Execution Budget、Tool Call Limit、Timeout、Concurrency Limit 和 Tenant Quota。

这六项限制的作用点不同：Token 与调用次数限制单次执行的规模，超时限制单次执行的时长，并发与租户配额限制同时在跑多少。少了前三项，单个失控任务能烧掉整月预算；少了后两项，一批并发任务能把集群压垮。

### 8.7 架构约束清单

建议将以下约束作为架构评审的基本检查项：

- [ ] Agent 定义与运行实例分离。
- [ ] Task 与 Execution 分离。
- [ ] 所有关键任务状态持久化。
- [ ] 模型访问统一经过 LLM Gateway。
- [ ] 工具调用必须经过权限检查。
- [ ] 外部副作用操作具备幂等控制。
- [ ] 多租户数据和执行环境具备隔离机制。
- [ ] 长任务具备恢复机制。
- [ ] 关键操作具备审计记录。
- [ ] 每次执行具备完整 Trace。
- [ ] 模型、Prompt、Tool 和 Agent 版本可追溯。
- [ ] Token、时间和工具调用次数具备预算控制。

## 九、Agent OS 的建设范围与阶段性规划

Agent OS 不应该从第一天就建设一个庞大、完整的平台。

更合理的方式是围绕实际 Agent 应用的共性需求，逐步抽象和建设基础能力。

### 9.1 建设范围

建议将 Agent OS 的建设范围划分为四个部分。

| 建设范围 | 建设内容 |
| --- | --- |
| 核心运行底座 | Runtime、Task、Workflow、Session、Context |
| 公共能力服务 | Memory、Knowledge、Tool、Multi-Agent |
| 平台治理服务 | Registry、Security、Observability、Evaluation |
| 基础设施集成 | LLM Gateway、Event Bus、Sandbox、Storage、Scheduler |

同时明确不纳入 Agent OS 核心建设范围的内容：

- 具体行业业务系统。
- 企业核心业务数据库。
- 模型训练平台。
- 通用容器编排平台。
- 具体 Agent 应用的业务规则。
- 企业知识内容生产和维护。

### 9.2 阶段一：最小可运行 Agent OS

目标：让一个 Agent 能够可靠运行。

建设内容：

- Agent Runtime。
- 基础 Agent Definition。
- Session Service。
- Task Service。
- 基础 Workflow Engine。
- Context Engineering。
- Tool Runtime。
- LLM Gateway 接入。
- 基础日志和 Trace。
- 身份认证与工具权限控制。

阶段性成果：

能够运行一个完整的企业 Agent，支持模型推理、上下文管理、工具调用、任务状态记录和异常处理。

这一阶段最容易留下的欠账是把「可靠运行」当成「能跑通」。任务状态放在内存里、工具调用没有幂等键、日志只有 stdout，这三样都会在第二个 Agent 上线时集中爆发。所以这一阶段的验收要看任务中断后能不能续、同一工具连调两次会不会重复生效，而不是看首屏回复是否正常。

### 9.3 阶段二：生产级 Agent OS

目标：让多个 Agent 能够稳定、安全地运行。

建设内容：

- Agent Registry。
- Memory Service。
- Knowledge & RAG。
- 持久化 Workflow。
- 分布式 Task Scheduler。
- Checkpoint 与任务恢复。
- Human-in-the-Loop。
- Sandbox Service。
- Event Bus。
- 多租户隔离。
- 统一审计与运行监控。
- 基础评估体系。

阶段性成果：

支持多个 Agent 并发执行，具备长任务、故障恢复、安全控制和跨系统协作能力。

### 9.4 阶段三：企业级 Agent OS

目标：让 Agent 成为企业级可治理的数字劳动力基础设施。

建设内容：

- Multi-Agent 协作系统。
- Agent 动态发现和任务委派。
- Agent 能力市场。
- 高可用 Runtime。
- 多集群调度。
- 弹性资源管理。
- 精细化成本管理。
- 全链路质量评估。
- Agent 版本管理和灰度发布。
- 策略中心与风险治理。
- Agent 自动优化和能力进化。

阶段性成果：

形成统一的企业 Agent 运行平台，支持不同业务部门自主构建和运营 Agent，同时具备全局治理和持续演进能力。

### 9.5 阶段四：自适应与持续进化

目标：从统一运行平台演进为能够持续优化的 Agent 基础设施。

建设内容：

- 基于执行轨迹的自动评估。
- 失败模式分析。
- Prompt 自动优化。
- Workflow 优化。
- Tool 使用策略优化。
- Agent 能力组合优化。
- 模型路由策略优化。
- 基于评估门禁的自动发布。
- RSI（Recursive Self-Improvement）能力。

阶段性成果：

Agent OS 能够通过运行数据、评估反馈和受控实验，持续改善 Agent 的任务完成率、执行效率和运行成本。

需要注意：自我优化必须建立在评估、版本、审批、灰度和回滚机制之上，不能允许 Agent 在生产环境中不受约束地修改自身运行逻辑。

### 9.6 阶段建设路线

1. Phase 1：最小可运行——先跑起来。Runtime、Task、Workflow、Context、Tool、Session。一个 Agent 能够完成完整任务。
2. Phase 2：生产级运行——稳定可靠。Memory、RAG、Scheduler、Sandbox、HITL、Recovery。多个 Agent 能够安全、稳定地运行。
3. Phase 3：企业级治理——规模化运营。Multi-Agent、Multi-Tenant、Evaluation、Cost、Governance。支持跨部门、跨业务的统一运营。
4. Phase 4：持续进化。Evaluation Feedback、Optimization、RSI、Controlled Release。基于数据反馈持续改善系统能力。

![Agent OS 的四阶段建设路线：横向四个阶段依次排列，每段标注阶段名与一句目标——阶段一最小可运行「一个 Agent 能完成完整任务」，阶段二生产级运行「多个 Agent 安全稳定地跑」，阶段三企业级治理「跨部门跨业务统一运营」，阶段四持续进化「用数据反馈改进系统」。每段下方列出该阶段新增的关键能力，阶段之间用箭头连接，箭头旁标注跨越时的主要变化：第一阶段到第二阶段是「从单 Agent 到多 Agent」，第二到第三是「从可用到可治理」，第三到第四是「从治理到自我改进」。路线下方一条横贯的基线，标注四个阶段都必须具备的三项底线：任务状态持久化、工具调用鉴权、执行轨迹可查。](figs/agent-os-boundary-roadmap.svg)

### 9.7 阶段性验收指标

建设 Agent OS 不应该只看完成了多少个服务，还应该关注实际运行效果。

| 评估维度 | 核心指标 |
| --- | --- |
| 运行能力 | Agent 启动成功率、任务执行成功率 |
| 可靠性 | 故障恢复成功率、重复执行率 |
| 性能 | 任务完成时延、模型调用时延 |
| 资源效率 | Token 消耗、单任务执行成本 |
| 安全性 | 越权调用率、审计覆盖率 |
| 可观测性 | Trace 覆盖率、异常定位时间 |
| 可扩展性 | 并发任务数、横向扩展能力 |
| 质量 | 任务完成率、人工接管率、结果准确率 |

具体目标值应结合业务 SLA、任务类型和基线测试确定，不宜在没有负载模型的情况下直接设定统一阈值。

## 十、总结：Agent OS 到底应该设计什么

### 10.1 五个核心问题

Agent OS 的核心不是把所有 AI 相关技术都装进一个平台，而是建立一套围绕 Agent 运行的统一系统基础设施。

从系统设计角度，可以将其归纳为五个核心问题：

| 核心问题 | 对应设计内容 |
| --- | --- |
| Agent 如何被定义和管理？ | Agent Registry、Agent Definition、Lifecycle |
| Agent 如何运行和使用能力？ | Runtime、Context、Memory、Knowledge、Tool |
| Agent 如何完成复杂任务？ | Task、Workflow、Scheduler、Multi-Agent |
| Agent 如何安全可靠地运行？ | Security、Sandbox、HITL、Recovery |
| Agent 如何被观测和持续优化？ | Observability、Evaluation、Cost、Evolution |

最终形成以下架构定位：

最终形成的架构定位是：面向智能体应用的统一运行与管理基础设施。组织能力由 Agent、Registry、Session 与 Capability 组成；运行能力由 Runtime、Context、Memory 与 Tool 组成；执行能力由 Task、Workflow、Scheduler 与 Multi-Agent 组成；治理能力由 Security、Observability、Evaluation 与 Cost 组成。

最终目标是让 Agent 能够被统一定义、统一运行、统一执行、统一治理和持续进化。

Agent OS 的本质，是将单个 Agent 的运行能力抽象为平台级基础设施，将分散的智能体应用组织成一个可复用、可扩展、可治理的 Agent 系统。

它不负责替代业务应用，也不负责替代模型和基础设施，而是建立三者之间统一的运行机制和管理边界。

### 10.2 带走的边界判据

真正能带走的是判据，不是清单。清单会随实现变，判据不会。下面四条足够回答「这个能力该不该进 Agent OS」：

- **看调用方**。只有一个 Agent 用的，多半是业务逻辑；每个 Agent 都要用的，才是公共能力。
- **看状态**。这块能力要不要有跨进程、跨时间存活的状态？要，就得进平台并由平台持有。
- **看副作用**。有外部副作用的，权限校验、幂等与审计必须在平台这一侧统一收口。
- **看替换成本**。换一个业务领域就用不了的，是业务侧的；换个供应商就能换掉的，属于能力层的可插拔项。

按这四条看，前文的九项职责与八项非职责都能落位：注册、运行、上下文、记忆、工具、任务、协同、治理八项在平台侧；业务规则、业务流程、领域知识、业务数据、模型训练、底层推理、容器编排、外部系统逻辑八项在各自的主人手里。

### 10.3 一条执行顺序上的建议

边界画完之后，真正决定成败的是落地顺序。

先做运行时、任务与状态持久化，再做工具调用与权限，最后做协作与进化。理由很直接：前两者决定了系统「能不能可靠地跑」，后两者决定「跑得好不好」；而「好不好」只有在「可靠地跑」之后才有意义。反过来做，评估会建立在一堆会丢状态、会重复扣款的任务上，指标再漂亮也不可信。

同样地，第一阶段就按多租户、幂等、审计的口径建，不要留到第二阶段补。运行底座一旦按单租户、无幂等的方式写进代码，补的成本远高于一开始就留出位置。

'use strict';
/* 「关于我」页面的内容数据。
 *
 * 版式沿用原来的编辑式结构：hero、问题演进、五个关注方向、做事方式、工具箱、
 * 实践清单与联系。专题不逐条展开——十二个专题按五类问题收在卡片里，名称与
 * 顺序由 scripts/series-catalog.cjs 提供。
 *
 * 项目的标题与描述必须与首页项目卡逐字一致，scripts/verify-projects.cjs 会核对。
 */

module.exports = {
  hero: {
    eyebrow: 'ABOUT ME / 关于我',
    title: '我是 ',
    titleAccent: 'JiFu Lian.',
    motto: ['喜欢动手解决问题，', '也喜欢追问为什么。'],
    description: [
      '从企业级全栈开发走来，如今更多地研究 Agent 如何可靠地完成任务。',
      '比起记住一个结论，我更想弄清它背后的理由与适用边界。',
    ],
    primaryCta: { label: '了解我的经历', href: '#journey' },
    secondaryCta: { label: '我的工作方式', href: '#method-title' },
    stats: [
      { key: 'articles', label: '篇文章' },
      { key: 'series', label: '个专题' },
      { key: 'platforms', label: '个平台' },
    ],
    bottom: '我的经历 / 关注的问题 / 做事方式',
  },

  /* 01 问题是怎么换的：不用履历，用问题清单的替换 */
  journey: {
    index: '01 / HOW THE PROBLEM CHANGED',
    title: ['问题是怎么换的，', '不是时间怎么走的。'],
    aside: '一路实践，一路追问。',
    lead: ['从把一个功能做出来，', '到把一套系统想清楚。'],
    paragraphs: [
      '从前端界面到后端服务，开发工作让我不断面对同一个问题：一个局部功能如何与整个系统协作，又如何在真实使用中保持可靠？边界、容量与失败路径不先想清楚，功能越多，返工越贵。',
      '这几年关注的问题换了三次。先是 Agent 怎么在真实环境里把事做完——答案不在更长的提示词里，而在运行时与可验证的动作上；再是数字员工怎么真正站到岗位上——能被采用，就得能被管理、被考核、被算清成本；最后是故障怎么从信号走到行动，动作可以交给模型，兜底不能。',
      '写作是这个过程的一部分。我希望把「为什么这样设计」讲清楚，连同它在什么条件下会失效，让读者带走可以迁移的判断，也给未来的自己留下一份清晰的记录。',
    ],
    link: { label: '沿着文章了解我的探索', href: '/archives/' },
  },

  /* 02 我持续关注的问题：五个方向，十二个专题收在这里 */
  interests: {
    index: '02 / QUESTIONS I EXPLORE',
    title: '我持续关注的问题。',
    lead: '从一个具体问题出发，走进系统深处。',
    groups: [
      {
        eyebrow: 'SECURITY & OBSERVABILITY',
        title: '让信号成为判断的依据。',
        text: '如何把事件和信号转化为可解释的诊断、决策与行动？关注安全研判、故障根因，以及自动化执行中的边界。',
        series: ['observable-security', 'observable-ops'],
      },
      {
        eyebrow: 'SYSTEMS & SOURCE CODE',
        title: '在源码中，找到设计的理由。',
        text: '如何从大型代码库中识别核心机制、职责边界与架构取舍？以 OpenClaw、Claude Code、DeepSeek Harness 三套 Agent 运行时为线索，建立可读的源码地图。',
        series: ['openclaw', 'claude-code', 'deepseek-harness'],
      },
      {
        eyebrow: 'DIGITAL WORKERS & PLATFORM',
        title: '让数字员工真正上岗。',
        text: '从 AI 网关的治理控制面，到数字员工的架构与模块划分、记忆分层、零信任执行与上岗评测——数字员工不是模型加提示词，而是一套能被企业采用、能被考核的产品系统。',
        series: ['hub-platform', 'digital-partner', 'agent-platform'],
      },
      {
        eyebrow: 'AI CODING ENGINEERING',
        title: '让 Agent 从回答走向行动。',
        text: '如何让 Agent 完成任务闭环，并具备验证、恢复和治理能力？从个人交付到平台与工作台，再到某一类 Agent 从需求走到兜底的完整系统设计。',
        series: ['ai-agent', 'agent-design'],
      },
      {
        eyebrow: 'SYSTEM DESIGN',
        title: '把一道系统设计题，从需求走到兜底。',
        text: '架构、存储、扩展与一致性这些基本功怎么打牢？再用同一套作战循环，把二十多道真实系统题走一遍——信息流、秒杀、用户系统、MySQL、GFS、聊天、对战、流媒体，最后迁移到模型推理。',
        series: ['system-design', 'system-design-practice'],
      },
    ],
  },

  /* 03 我怎么做事 */
  method: {
    index: '03 / HOW I WORK',
    title: '先问清楚，再动手。',
    lead: '开发与写作，沿用同一组问题。',
    steps: [
      { en: 'UNDERSTAND', title: '理解问题', q: '为什么存在？\n解决什么问题？', text: '从背景、目标和约束出发，明确真正需要解决的事。' },
      { en: 'DECONSTRUCT', title: '拆解系统', q: '位于系统哪一层？\n如何运转？', text: '厘清上下游、数据流和职责边界，找到关键机制。' },
      { en: 'VERIFY', title: '验证选择', q: '如何实现？\n与其他方案有何取舍？', text: '回到源码与实践，用证据解释判断，保留适用边界。' },
    ],
  },

  /* 工具箱 */
  toolkit: {
    index: '04 / MY TOOLKIT',
    title: '工具服务于问题。',
    aside: '在不同层次之间，选择合适的表达。',
    rows: [
      { dt: '语言与开发', dd: 'TypeScript · Python · Go · Java · SQL' },
      { dt: '产品与应用', dd: 'React · Vue · Next.js · Node.js · FastAPI' },
      { dt: 'Agent 与运行机制', dd: 'Context · Tool · MCP · Harness · 任务闭环' },
      { dt: '系统与可观测性', dd: '知识图谱 · 故障诊断 · 事件研判 · SRE Agent' },
    ],
  },

  /* 05 把思考放进实践：只放项目，专题解读归到上面的关注方向里 */
  practice: {
    index: '05 / SELECTED PRACTICE',
    title: '把思考放进实践。',
    lead: '通过项目实践，梳理系统设计与运营中的关键问题。',
    link: { label: '首页项目展示', href: '/#projects' },
    list: [
      {
        title: '智能系统运维 · 可观测平台',
        desc: '智能系统运维可观测性平台，连接故障感知、诊断与决策闭环。',
        href: 'https://github.com/Lianjifu/intelligent-operations-observability-platform',
        tag: '平台 / Vue',
      },
      {
        title: '企智搭 · 数字伙伴平台',
        desc: '面向企业的 AI 数字员工与数字伙伴平台，提供 7×24 小时陪伴式协作，而非单次任务调用。',
        href: 'https://github.com/Lianjifu/QiZhiDaPartnerPlatform',
        tag: '数字伙伴 / Go',
      },
      {
        title: '企智搭 · 智能体平台',
        desc: '面向中小企业的智能体构建与运营平台，让企业无需懂技术，也能「搭」出能干活的智能体。',
        href: 'https://github.com/Lianjifu/QiZhiDaAgentPlatform',
        tag: '智能体 / Python',
      },
      {
        title: '企智搭 · 代码平台',
        desc: '面向企业研发团队的 AI 编程与工程协作平台，覆盖代码生成、评审、部署全流程，每一步留痕可查。',
        href: 'https://github.com/Lianjifu/QiZhiDaCodePlatform',
        tag: 'AI 编程 / Python',
      },
      {
        title: '企智搭 · 管理中枢平台',
        desc: '企业级 AI 网关控制面，把模型接入、统一路由、流量配额与成本出账收进同一个控制面，让每一次调用可控、可核算、可追溯。',
        href: 'https://github.com/Lianjifu/QiZhiDaHubPlatform',
        tag: 'AI 网关 / Python',
      },
    ],
  },

  contact: {
    index: 'LET’S CONNECT',
    title: ['欢迎交流，', '也欢迎一起构建。'],
    text: '如果你也关注 AI Agent、复杂系统或技术写作，欢迎通过我的公开主页继续交流。',
    links: [{ label: 'GitHub', href: 'https://github.com/Lianjifu', external: true }],
  },
};

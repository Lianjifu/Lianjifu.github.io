'use strict';
/* 「关于我」页面的内容数据。
 *
 * 版式沿用原来的编辑式结构：hero、问题演进、五个关注方向、做事方式、工具箱、
 * 实践清单与联系。专题不逐条展开——十三个专题按五类问题收在卡片里，名称与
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
      '从企业级全栈开发做起，现在把大部分时间花在 Agent 与数字员工上：',
      '让它们在真实系统里把事做完，并对做完的事负责。',
      '这个博客是过程记录——十三个专题，三百多篇，多在讲「为什么这样设计」。',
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
      '从前端界面到后端服务，开发工作让我反复面对同一个问题：一个局部功能如何与整个系统协作，又如何在真实使用中保持可靠？边界、容量与失败路径不先想清楚，功能越多，返工越贵。',
      '后来这个问题换了三次。第一次是 Agent 怎么在真实环境里把事做完——答案不在更长的提示词里，在运行时和可验证的动作上。第二次是数字员工怎么真正站到岗位上：能被采用，就得能被管理、被考核、被算清成本。第三次是故障怎么从信号走到行动，动作可以交给模型，兜底不能。',
      '每一次替换都推翻了我原来的做法。写作是这个过程的一部分：我希望把「为什么这样设计」讲清楚，连同它在什么条件下会失效，让读者带走可以迁移的判断，也给未来的自己留下一份清晰的记录。',
    ],
    link: { label: '沿着文章了解我的探索', href: '/archives/' },
  },

  /* 02 我持续关注的问题：五个方向，十三个专题收在这里 */
  interests: {
    index: '02 / QUESTIONS I EXPLORE',
    title: '我持续关注的问题。',
    lead: '从一个具体问题出发，走进系统深处。',
    groups: [
      {
        eyebrow: 'SECURITY & OBSERVABILITY',
        title: '让信号成为判断的依据。',
        text: '告警只是信号，判断得靠证据。安全研判、故障根因、自动化执行，每一步都要说清依据从哪来、错了由谁兜底。',
        series: ['observable-security', 'observable-ops'],
      },
      {
        eyebrow: 'SYSTEMS & SOURCE CODE',
        title: '在源码中，找到设计的理由。',
        text: '大型代码库里最值得读的不是 API，是那些「当初为什么这么写」的痕迹。OpenClaw、Claude Code、DeepSeek Harness 三套运行时，我逐段拆过，也画了地图。',
        series: ['openclaw', 'claude-code', 'deepseek-harness'],
      },
      {
        eyebrow: 'DIGITAL WORKERS & PLATFORM',
        title: '让数字员工真正上岗。',
        text: '上岗不是能聊天，是能被采用、能被考核、能被算清成本。AI 网关的治理控制面、数字伙伴的岗位化设计、智能中台的工程化实现，都在这一层。',
        series: ['hub-platform', 'digital-partner', 'agent-platform'],
      },
      {
        eyebrow: 'AI CODING ENGINEERING',
        title: '让 Agent 从回答走向行动。',
        text: '从写一段代码到交付一次变更，中间隔着验证、恢复与治理。这一组写的是 Agent 如何把任务做完，以及它出事的时候谁来接。',
        series: ['ai-agent', 'agent-design'],
      },
      {
        eyebrow: 'SYSTEM DESIGN',
        title: '把一道系统设计题，从需求走到兜底。',
        text: '架构、存储、扩展与一致性这些基本功，得在同一套作战循环里反复用：信息流、秒杀、用户系统、MySQL、GFS、聊天、对战、流媒体，最后迁移到模型推理。',
        series: ['system-design', 'agent-os', 'system-design-practice'],
      },
    ],
  },

  /* 03 我怎么做事 */
  method: {
    index: '03 / HOW I WORK',
    title: '先问清楚，再动手。',
    lead: '开发与写作，沿用同一组问题。',
    steps: [
      {
        en: 'UNDERSTAND',
        title: '理解问题',
        q: '为什么存在？\n解决什么问题？',
        text: '先确认这件事值得做：它的边界、约束与代价是什么。',
      },
      {
        en: 'DECONSTRUCT',
        title: '拆解系统',
        q: '位于系统哪一层？\n如何运转？',
        text: '拆到能动手的粒度：谁调用谁，数据怎么流，出事从哪兜。',
      },
      {
        en: 'VERIFY',
        title: '验证选择',
        q: '如何实现？\n与其他方案有何取舍？',
        text: '用源码、实测和数字验证，并把结论的适用条件一并写上。',
      },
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
    lead: '项目与首页展示的是同一批，标题、描述与仓库地址都逐字对齐，随时可以对得上。',
    link: { label: '首页项目展示', href: '/#projects' },
    list: [
      {
        title: '智能系统运维 · 可观测平台',
        desc: '智能系统运维可观测性平台，连接故障感知、诊断与决策闭环。',
        href: 'https://github.com/Lianjifu/intelligent-operations-observability-platform',
        tag: '平台 / Vue',
        solves: '把告警、拓扑与根因判断收到同一个数据面上，值班员不必再在几张看板之间拼线索。',
      },
      {
        title: '企智搭 · 数字伙伴平台',
        desc: '面向企业的 AI 数字员工与数字伙伴平台，提供 7×24 小时陪伴式协作，而非单次任务调用。',
        href: 'https://github.com/Lianjifu/QiZhiDaPartnerPlatform',
        tag: '数字伙伴 / Go',
        solves: '让数字员工持续在岗：记忆、主动与交接都落在服务端，而不是靠一次问答。',
      },
      {
        title: '企智搭 · 智能体平台',
        desc: '面向中小企业的智能体构建与运营平台，让企业无需懂技术，也能「搭」出能干活的智能体。',
        href: 'https://github.com/Lianjifu/QiZhiDaAgentPlatform',
        tag: '智能体 / Python',
        solves: '让不懂技术的业务人员也能搭出能干活的智能体，同时把发布、版本与效果回收管住。',
      },
      {
        title: '企智搭 · 代码平台',
        desc: '面向企业研发团队的 AI 编程与工程协作平台，覆盖代码生成、评审、部署全流程，每一步留痕可查。',
        href: 'https://github.com/Lianjifu/QiZhiDaCodePlatform',
        tag: 'AI 编程 / Python',
        solves: '让 Agent 写的代码能被评审、能被追责：每一步动作都留痕，出了事查得到。',
      },
      {
        title: '企智搭 · 管理中枢平台',
        desc: '企业级 AI 网关控制面，把模型接入、统一路由、流量配额与成本出账收进同一个控制面，让每一次调用可控、可核算、可追溯。',
        href: 'https://github.com/Lianjifu/QiZhiDaHubPlatform',
        tag: 'AI 网关 / Python',
        solves: '把散在各个应用里的模型调用收进一个可治理的控制面，配额与成本出一处说了算。',
      },
    ],
  },

  contact: {
    index: 'LET’S CONNECT',
    title: ['欢迎交流，', '也欢迎一起构建。'],
    text: '如果你也关注 AI Agent、复杂系统或技术写作，欢迎带着具体的问题来聊——带着问题的交流最容易谈到点子上。',
    links: [{ label: 'GitHub', href: 'https://github.com/Lianjifu', external: true }],
  },
};

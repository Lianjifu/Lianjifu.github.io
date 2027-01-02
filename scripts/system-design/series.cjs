'use strict';
/* 「软件系统设计手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 源稿来自独立的架构笔记站，十一组并列（按「架构与系统设计」知识地图重排）：
 *   架构基础与方法论 01–11   概念、度量、视角、演进、设计、决策、评估、服务化、容器化、治理与学习方法
 *   架构模式与设计实践 12–15   模式全景、分层与解耦、集群与冗余、自动化与自愈
 *   高可用与高并发   16–19   缓存、限流降级熔断、负载均衡与故障转移、容灾与备份
 *   架构安全         20–21   基础设施与应用系统、数据保护与密钥
 *   架构系统案例     22–30   导读 + 八个真实系统的架构演进复盘
 *   分布式系统       31–43   单机假设失效之后多出来的那批问题
 *   微服务系统       44–50   拆完之后：耦合、契约、南北向入口与异步出口
 *   领域驱动设计     51–57   拆之前：通用语言、限界上下文、聚合、领域事件、分层落地与上下文映射
 *   Agent OS 设计手记 00–21  六组：设计方法论（00–04）、总览与内核能力（05–09）、
 *                                   平台资产与执行运行时（10–14）、接入与治理（15–18）、协作与事件（19–20）、
 *                                   能力演进与自我优化（21）
 *
 * 01–59 是「软件系统设计手记」源稿与 URL 的稳定编号（13 号退役）。
 * Agent OS 设计手记的二十二篇单独编号：源稿文件名、锚点前缀与站内显示号都是 00–21，
 * 键写成 `agent-os-<显示号>`（如 `agent-os-00`），与软件系统设计手记的 01–15 不冲突。
 * 00 是「设计方法论」组的第一篇《Agent OS 系统边界与核心职责》，05 是总览。
 * 分组序号从 01 起：组自带 serial，侧栏按 serial 排，不按组内首篇的篇号。
 * 每一篇独立成篇，正文不写跨章节引用，也不用同系列篇目链接。
 */

const SERIES = '软件系统设计手记';
const CAT = 'system-design';
const AGENT_OS_CAT = 'agent-os';

const GROUPS = [
  {
    key: 'arch',
    name: '架构基础与方法论',
    no: '01',
    date: '2026-12-23',
    desc: '架构是什么、它的本质与特点、拿什么尺子量、用哪些视角看、怎么随业务演进、怎么把需求变成结构、怎么服务化与容器化、怎么治理，以及架构师的能力与成长路径。',
  },
  {
    key: 'mode',
    name: '架构模式与设计实践',
    no: '10',
    date: '2026-12-23',
    desc: '把模式表里的每一行展开成独立成篇：分层与解耦、集群与冗余、自动化，以及十个模式的代价与选型三问。',
  },
  {
    key: 'hac',
    name: '高可用与高并发',
    no: '14',
    date: '2026-12-23',
    desc: '缓存、限流、降级与熔断、负载均衡与故障转移、容灾与备份——每一种手段讲清代价、适用边界与失效现象。',
  },
  {
    key: 'sec',
    name: '架构安全',
    no: '18',
    date: '2026-12-23',
    desc: '基础设施层、应用系统层、数据保护层与算法选型——安全不是第四层，是横穿各层的属性。',
  },
  {
    key: 'case',
    name: '架构系统案例',
    no: '20',
    date: '2026-12-24',
    desc: '京东商品详情页、闲鱼搜索与商品结构化、闲鱼拉新投放与交易链路、美团配送与即时物流、美团外卖客户端——八个真实系统的演进复盘，按「架构决策的杠杆点在哪里」递进。',
  },
  {
    key: 'dist',
    name: '分布式系统',
    no: '29',
    date: '2026-12-25',
    desc: '超过一台机器之后凭空出现的那批问题：部分失败与全局时钟、一致性算法、全局 ID、存储与文件系统、缓存、锁、事务、会话、任务、计算、链路追踪，最后收在八谬误的自查清单上。',
  },
  {
    key: 'ms',
    name: '微服务系统',
    no: '42',
    date: '2026-12-26',
    desc: '拆完之后的事：耦合为什么不会自动消失、Command 与 Event 按什么判据选、调用怎么约定成一份能管的契约，再往上是南北向的 API 网关与异步出口的消息网关。',
  },
  {
    key: 'ddd',
    name: '领域驱动设计',
    no: '49',
    date: '2026-12-27',
    desc: '拆之前的那一步：通用语言怎么建立、限界上下文怎么划、聚合的一致性边界怎么定、领域服务与领域事件怎么接、六边形与依赖倒置怎么落到代码，最后是上下文映射与模型演进。',
  },
  {
    key: 'agent-os-method',
    category: AGENT_OS_CAT,
    name: '设计方法论',
    no: 'agent-os-00',
    serial: '01',
    date: '2027-01-01',
    desc: '五篇总纲：先立边界与职责，再讲能力怎么组织、任务怎么跑完一轮、执行怎么安全可靠地保障、能力怎么持续进化。',
  },
  {
    key: 'agent-os-core',
    category: AGENT_OS_CAT,
    name: '总览与内核能力',
    no: 'agent-os-05',
    serial: '02',
    date: '2026-12-30',
    desc: '先给一张六层分层的全景与四条主链路，再逐层展开推理内核、工具系统、记忆与知识、上下文工程。',
  },
  {
    key: 'agent-os-runtime',
    category: AGENT_OS_CAT,
    name: '平台资产与执行运行时',
    no: 'agent-os-10',
    serial: '03',
    date: '2026-12-30',
    desc: '提示词平台、任务执行、沙箱运行时、持久化执行与分布式调度：把一次推理变成一次能持久、能恢复、能并发推进的任务。',
  },
  {
    key: 'agent-os-access',
    category: AGENT_OS_CAT,
    name: '接入与治理',
    no: 'agent-os-15',
    serial: '04',
    date: '2026-12-30',
    desc: '接入网关与模型网关管「怎么进来、用哪个模型」，安全治理与可观测评估管「做得对不对、出事查不查得到」。',
  },
  {
    key: 'agent-os-collab',
    category: AGENT_OS_CAT,
    name: '协作与事件',
    no: 'agent-os-19',
    serial: '05',
    date: '2026-12-30',
    desc: '多 Agent 的任务分解与结果聚合，以及事件总线的可靠投递、幂等消费与重放——重放能力是演进闭环的原料。',
  },
  {
    key: 'agent-os-evolution',
    category: AGENT_OS_CAT,
    name: '能力演进与自我优化',
    no: 'agent-os-21',
    serial: '06',
    date: '2027-01-02',
    desc: '把「改进」当成一条要交付的工程链路：运行数据、效果评估、问题归因、候选方案、隔离实验、受控发布，以及受治理的自我迭代。',
  },
];

/* [稳定编号, 组 key, 标题, slug]
 * 行顺序决定各组的阅读顺序，稳定编号继续用于源稿、URL 和锚点。
 * Agent OS 设计手记的二十二篇不用稳定编号：第一列直接写 `agent-os-<显示号>`，
 * 源稿文件名就是 `agent-os-<显示号>-<slug>.md`，与 URL 里的目录名一致。
 */
const RAW_TABLE = [
  [1, 'arch', '架构的本质——定义、特征与边界', 'what-is-architecture'],
  [2, 'arch', '架构的目标——质量属性与设计权衡', 'architecture-goals'],
  [3, 'arch', '架构的视角——核心要素与架构建模', 'perspectives'],
  [4, 'arch', '架构的演进——从单体到分布式系统', 'evolution'],
  [5, 'arch', '架构的设计——从需求分析到架构落地', 'architecture-design'],
  [6, 'arch', '架构的决策——技术选型、约束与权衡', 'architecture-decision'],
  [7, 'arch', '架构的评估——质量度量与架构风险', 'architecture-evaluation'],
  [8, 'arch', '架构的服务化——服务拆分与边界设计', 'service-architecture'],
  [9, 'arch', '架构的容器化——运行环境与交付体系', 'container-architecture'],
  [10, 'arch', '架构的治理——技术债务与持续演进', 'architecture-governance'],
  [11, 'arch', '架构师的能力——知识体系与能力模型', 'architect-capability'],
  [12, 'arch', '架构师的成长——学习方法与实践路径', 'architect-growth'],
  [14, 'mode', '架构模式——全景与选型', 'patterns'],
  [15, 'mode', '架构模式——分层与解耦', 'layering'],
  [16, 'mode', '架构模式——集群与冗余', 'cluster-redundancy-cell'],
  [17, 'mode', '架构模式——自动化与自愈', 'automation-self-healing'],
  [18, 'hac', '缓存：多级缓存与一致性', 'cache-consistency'],
  [19, 'hac', '限流、降级与熔断', 'rate-limit-degrade-circuit'],
  [20, 'hac', '负载均衡与故障转移', 'load-balance-failover'],
  [21, 'hac', '容灾与备份', 'dr-backup'],
  [22, 'sec', '基础设施层与应用系统层', 'security-infra-app'],
  [23, 'sec', '数据保护层：加密、算法与密钥', 'security-data-crypto'],
  [24, 'case', '案例导读', 'case-overview'],
  [25, 'case', '京东商品详情页设计', 'case-jd-detail'],
  [26, 'case', '闲鱼搜索的可靠性优化', 'case-xy-search'],
  [27, 'case', '美团配送架构演进', 'case-mt-delivery'],
  [28, 'case', '美团即时物流架构演进', 'case-mt-logistics'],
  [29, 'case', '闲鱼商品结构化选型', 'case-xy-goods'],
  [30, 'case', '闲鱼拉新投放系统设计', 'case-xy-promo'],
  [31, 'case', '闲鱼交易链路演进', 'case-xy-trade'],
  [32, 'case', '美团外卖客户端高可用', 'case-mt-waimai'],
  [33, 'dist', '分布式系统概览', 'distributed-overview'],
  [34, 'dist', '分布式理论基础', 'distributed-theory'],
  [35, 'dist', '全局唯一 ID', 'distributed-id'],
  [36, 'dist', '分布式存储系统', 'distributed-store'],
  [37, 'dist', '分布式文件系统', 'distributed-file'],
  [38, 'dist', '分布式缓存', 'distributed-cache'],
  [39, 'dist', '分布式锁', 'distributed-lock'],
  [40, 'dist', '分布式事务', 'distributed-transaction'],
  [41, 'dist', '分布式会话', 'distributed-session'],
  [42, 'dist', '分布式任务', 'distributed-job'],
  [43, 'dist', '分布式计算', 'distributed-compute'],
  [44, 'dist', '分布式链路追踪', 'distributed-trace'],
  [45, 'dist', '分布式八大谬误', 'distributed-fallacies'],
  [46, 'ms', '微服务系统设计', 'ms-system-design'],
  [47, 'ms', '服务间通信与接口契约', 'ms-service-contract'],
  [48, 'ms', 'API 网关设计原理', 'ms-gateway-principle'],
  [49, 'ms', '美团 API 网关设计', 'ms-meituan-gateway'],
  [50, 'ms', 'vivo API 网关实践', 'ms-vivo-gateway'],
  [51, 'ms', '消息网关设计原理', 'ms-message-gateway'],
  [52, 'ms', '唯品会高吞吐消息网关', 'ms-vipshop-msg-gateway'],
  [53, 'ddd', '领域驱动设计要解决什么', 'ddd-why'],
  [54, 'ddd', '通用语言与限界上下文', 'ddd-bounded-context'],
  [55, 'ddd', '实体、值对象与聚合', 'ddd-aggregate'],
  [56, 'ddd', '领域服务、领域事件与防腐层', 'ddd-domain-event'],
  [57, 'ddd', '分层、六边形与依赖倒置', 'ddd-architecture'],
  [58, 'ddd', '领域模型落到代码', 'ddd-model-in-code'],
  [59, 'ddd', '上下文映射与模型演进', 'ddd-context-map'],
  ['agent-os-00', 'agent-os-method', 'Agent OS 系统边界与核心职责', 'agent-os-boundary'],
  ['agent-os-01', 'agent-os-method', 'Agent OS 能力组织与架构设计', 'agent-os-capability-architecture', '2027-01-02'],
  ['agent-os-02', 'agent-os-method', 'Agent OS 任务执行与生命周期管理', 'agent-os-task-lifecycle', '2027-01-02'],
  ['agent-os-03', 'agent-os-method', 'Agent OS 安全治理与运行保障', 'agent-os-security-assurance', '2027-01-02'],
  ['agent-os-04', 'agent-os-method', 'Agent OS 能力进化与持续优化', 'agent-os-capability-evolution', '2027-01-02'],
  ['agent-os-05', 'agent-os-core', 'Agent OS 总览：架构分层与任务全链路', 'agent-os-overview'],
  ['agent-os-06', 'agent-os-core', '推理内核：任务建模、动作验证与终止', 'agent-reasoning'],
  ['agent-os-07', 'agent-os-core', '工具系统：能力发现、授权与调用', 'agent-tools'],
  ['agent-os-08', 'agent-os-core', '记忆与知识：写入、召回与事实校验', 'agent-memory-knowledge'],
  ['agent-os-09', 'agent-os-core', '上下文工程：输入组装、预算与隔离', 'agent-context-engineering'],
  ['agent-os-10', 'agent-os-runtime', '提示词平台：模板、评估与版本发布', 'agent-prompt'],
  ['agent-os-11', 'agent-os-runtime', '任务执行：状态机、依赖与幂等', 'agent-execution'],
  ['agent-os-12', 'agent-os-runtime', '沙箱运行时：执行隔离、配额与产物', 'agent-sandbox'],
  ['agent-os-13', 'agent-os-runtime', '持久化执行：长任务恢复、等待与补偿', 'agent-durable-execution'],
  ['agent-os-14', 'agent-os-runtime', '分布式调度：队列、资源匹配与故障接管', 'agent-distributed-scheduler'],
  ['agent-os-15', 'agent-os-access', '接入网关：身份、租户与流式接入', 'agent-gateway'],
  ['agent-os-16', 'agent-os-access', '模型网关：能力路由、故障转移与用量结算', 'agent-llm-gateway'],
  ['agent-os-17', 'agent-os-access', '安全治理：委托授权、审批与审计', 'agent-security'],
  ['agent-os-18', 'agent-os-access', '可观测性与评估：追踪、归因与发布门禁', 'agent-observability'],
  ['agent-os-19', 'agent-os-collab', '多 Agent 协作：任务分解、结果聚合与能力演进', 'agent-collaboration'],
  ['agent-os-20', 'agent-os-collab', '事件总线：可靠投递、幂等消费与重放', 'agent-event-bus'],
  ['agent-os-21', 'agent-os-evolution', 'Agent 能力演进与自我优化', 'agent-capability-evolution-self-optimization', '2027-01-02'],
];

const groupByKey = {};
GROUPS.forEach((g) => {
  groupByKey[g.key] = g;
});

/* [连续编号, 组, 组内号, 标题, slug, 发布日期（可省，省略时用分组的编排日）] */
const groupCounters = {};
const TABLE = RAW_TABLE.map(([flat, group, title, slug, date]) => {
  groupCounters[group] = (groupCounters[group] || 0) + 1;
  return [flat, group, String(groupCounters[group]).padStart(2, '0'), title, slug, date];
});

const CHAPTERS = TABLE.map(([flat, group, groupNo, title, slug, date]) => ({
  no: String(flat).padStart(2, '0'),
  flat,
  group,
  groupNo: String(groupNo).padStart(2, '0'),
  title,
  slug,
  date: date || groupByKey[group].date,
  source: String(flat).padStart(2, '0') + '-' + slug,
}));

const byNo = {};
CHAPTERS.forEach((c) => {
  byNo[c.no] = c;
});

/* 组内号 → 全站连续编号：历史机制（当前源稿已不使用跨章节引用） */
const flatOf = (groupKey, groupNo) =>
  CHAPTERS.find((c) => c.group === groupKey && c.groupNo === String(groupNo).padStart(2, '0')).flat;

/* 组名 → 该组每篇的连续编号 */
const flatOfGroup = (groupKey) => CHAPTERS.filter((c) => c.group === groupKey).map((c) => c.flat);

const dateOf = (no) => byNo[no].date;
const categoryOf = (chapter) => groupByKey[chapter.group].category || CAT;
const agentOsNumbers = new Map(
  CHAPTERS.filter((chapter) => categoryOf(chapter) === AGENT_OS_CAT)
    .map((chapter, index) => [chapter.no, String(index).padStart(2, '0')])
);
const readingNumber = (chapter) => agentOsNumbers.get(chapter.no) ?? chapter.no;

/* 正文锚点前缀（`sd-<前缀>-<章>-<节>-<标题>`）：Agent OS 设计手记的二十篇用显示号
 * 00–19，与源稿文件名和页面上看到的号一致；其余篇目用稳定编号。 */
CHAPTERS.forEach((c) => {
  c.anchor = categoryOf(c) === AGENT_OS_CAT ? agentOsNumbers.get(c.no) : c.no;
});

/* URL 里的目录名：软件系统设计手记用 system-design-<篇号>-<slug>，
 * Agent OS 设计手记用 agent-os-<显示号>-<slug>，显示号是 00–21，与页面上看到的一致。 */
const slugOf = (no) => {
  const c = byNo[no];
  return categoryOf(c) === AGENT_OS_CAT
    ? 'agent-os-' + readingNumber(c) + '-' + c.slug
    : 'system-design-' + c.no + '-' + c.slug;
};
const dirOf = (no) => dateOf(no).replace(/-/g, '/');
const urlOf = (no) => '/' + dirOf(no) + '/' + slugOf(no) + '/';
const fileOf = (no) => dirOf(no) + '/' + slugOf(no) + '/index.html';
const order = (no) => byNo[no].flat;
const groupOf = (no) => byNo[no].group;
const listOf = (groupKey) => CHAPTERS.filter((c) => c.group === groupKey);
const groupOfNo = (no) => groupByKey[byNo[no].group];
/* 重排前的旧标题，只记原「架构设计基础」组这十一篇——改名与拆解都发生在这一组，
 * 其余五十三篇标题一字未动，git 历史是权威依据。 */
const LEGACY_TITLES = {
  1: '架构是什么',
  2: '架构的目标与度量',
  3: '架构的视角',
  4: '架构的分层',
  5: '服务化与容器化',
  6: '架构的演进',
  7: '架构模式全景',
  8: '高并发三板斧',
  9: '高可用设计',
  10: '架构安全',
  11: '架构学习资料',
};

module.exports = {
  SERIES,
  CAT,
  AGENT_OS_CAT,
  categoryOf,
  readingNumber,
  GROUPS,
  groupByKey,
  TABLE,
  CHAPTERS,
  byNo,
  flatOf,
  flatOfGroup,
  dateOf,
  slugOf,
  dirOf,
  urlOf,
  fileOf,
  order,
  groupOf,
  groupOfNo,
  listOf,
  LEGACY_TITLES,
};

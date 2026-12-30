'use strict';
/* 「软件系统设计手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 源稿来自独立的架构笔记站，十一组并列（按「架构与系统设计」知识地图重排）：
 *   架构基础与方法论 01–10   概念、度量、视角、演进、设计、决策、评估、服务化、容器化与学习方法
 *   架构与模式       11–14   模式全景、分层与分隔、集群与冗余、自动化与自愈
 *   高可用与高并发   15–18   缓存、限流降级熔断、负载均衡与故障转移、容灾与备份
 *   架构安全         19–20   基础设施与应用系统、数据保护与密钥
 *   架构系统案例     21–29   导读 + 八个真实系统的架构演进复盘
 *   分布式系统       30–42   单机假设失效之后多出来的那批问题
 *   微服务系统       43–49   拆完之后：耦合、契约、南北向入口与异步出口
 *   领域驱动设计     50–56   拆之前：通用语言、限界上下文、聚合、领域事件、分层落地与上下文映射
 *   AI 时代的架构设计 57–64  推理成为一等公民之后，架构的目标、分层、模型层、上下文层、工具层、可用与安全
 *   AI 时代的分布式系统 65–73 推理、向量索引、Agent 状态、长任务、工具副作用、缓存、追踪与新八谬误
 *   Agent OS 设计手记 74–89  六层底座：内核与能力（推理、工具、记忆与知识、上下文）、执行与运行时（任务执行、长任务与持久化执行、分布式任务调度、沙箱）、平台资产（提示词）、接入（接入网关、模型网关）、治理（安全、观测与评估）、协作与进化
 *
 * 01–89 是源稿与 URL 的稳定编号。Agent OS 设计手记在站内独立显示为 00–32，00 为导读。
 * 每一篇独立成篇，正文不写跨章节引用，也不用同系列篇目链接。
 *
 * 重排前的旧 URL 由 RAW_TABLE 第五列与 ANCIENT 记录，用于生成 _redirects。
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
    desc: '架构是什么、它的本质与特点、拿什么尺子量、用哪些视角看、怎么随业务演进、怎么把需求变成结构、怎么服务化与容器化，以及架构师怎么学架构。',
  },
  {
    key: 'mode',
    name: '架构与模式',
    no: '10',
    date: '2026-12-23',
    desc: '把模式表里的每一行展开成独立成篇：分层与分隔、集群与冗余、自动化，以及十个模式的代价与选型三问。',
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
    key: 'agent-os',
    category: AGENT_OS_CAT,
    name: 'Agent OS 设计手记',
    no: '88',
    date: '2026-12-30',
    desc: '从推理和工具调用，读到任务调度、网关、安全治理与多 Agent 协作。',
  },
  {
    key: 'ai-arch',
    category: AGENT_OS_CAT,
    name: 'AI 时代的架构设计',
    no: '56',
    date: '2026-12-28',
    desc: '推理成为系统里的一等公民之后：质量属性与设计权衡多了哪几维、系统怎么分层、模型层与上下文层怎么放、工具层怎么划权限边界，以及高可用与安全各自换成了什么问题。',
  },
  {
    key: 'ai-dist',
    category: AGENT_OS_CAT,
    name: 'AI 时代的分布式系统',
    no: '64',
    date: '2026-12-29',
    desc: '推理、向量索引与 Agent 状态把哪些分布式假设改掉了：GPU 调度与弹性、向量索引分片、会话与检查点、长任务与可恢复工作流、工具调用的幂等与副作用、三类缓存、链路追踪与评测信号，最后收在新八谬误上。',
  },
];

/* [稳定编号, 组 key, 标题, slug, 重排前的旧编号，可选展示编号；'新' 表示新增篇目]
 * 行顺序决定各组的阅读顺序，稳定编号继续用于源稿、URL 和锚点。
 */
const RAW_TABLE = [
  [1, 'arch', '架构的本质——定义、特征与边界', 'what-is-architecture', 1],
  [2, 'arch', '架构的目标——质量属性与设计权衡', 'architecture-goals', 2],
  [3, 'arch', '架构的视角——核心要素与架构建模', 'perspectives', 3],
  [4, 'arch', '架构的演进——从单体到分布式系统', 'evolution', 6],
  [5, 'arch', '架构的设计——从需求分析到架构落地', 'architecture-design', '新'],
  [6, 'arch', '架构的决策——技术选型、约束与权衡', 'architecture-decision', '新'],
  [7, 'arch', '架构的评估——质量度量与架构风险', 'architecture-evaluation', '新'],
  [8, 'arch', '架构的服务化——服务拆分与边界设计', 'service-architecture', 7],
  [9, 'arch', '架构的容器化——运行环境与交付体系', 'container-architecture', '新'],
  [10, 'arch', '架构师怎么学架构', 'learning-resources', 9],
  [11, 'mode', '架构模式全景与选型', 'patterns', 10],
  [12, 'mode', '分层与分隔', 'layering', 11],
  [13, 'mode', '集群、冗余与单元化', 'cluster-redundancy-cell', 12],
  [14, 'mode', '自动化与自愈', 'automation-self-healing', 13],
  [15, 'hac', '缓存：多级缓存与一致性', 'cache-consistency', 14],
  [16, 'hac', '限流、降级与熔断', 'rate-limit-degrade-circuit', 15],
  [17, 'hac', '负载均衡与故障转移', 'load-balance-failover', 16],
  [18, 'hac', '容灾与备份', 'dr-backup', 17],
  [19, 'sec', '基础设施层与应用系统层', 'security-infra-app', 18],
  [20, 'sec', '数据保护层：加密、算法与密钥', 'security-data-crypto', 19],
  [21, 'case', '案例导读', 'case-overview', 20],
  [22, 'case', '京东商品详情页设计', 'case-jd-detail', 21],
  [23, 'case', '闲鱼搜索的可靠性优化', 'case-xy-search', 22],
  [24, 'case', '美团配送架构演进', 'case-mt-delivery', 23],
  [25, 'case', '美团即时物流架构演进', 'case-mt-logistics', 24],
  [26, 'case', '闲鱼商品结构化选型', 'case-xy-goods', 25],
  [27, 'case', '闲鱼拉新投放系统设计', 'case-xy-promo', 26],
  [28, 'case', '闲鱼交易链路演进', 'case-xy-trade', 27],
  [29, 'case', '美团外卖客户端高可用', 'case-mt-waimai', 28],
  [30, 'dist', '分布式系统概览', 'distributed-overview', 29],
  [31, 'dist', '分布式理论基础', 'distributed-theory', 30],
  [32, 'dist', '全局唯一 ID', 'distributed-id', 31],
  [33, 'dist', '分布式存储系统', 'distributed-store', 32],
  [34, 'dist', '分布式文件系统', 'distributed-file', 33],
  [35, 'dist', '分布式缓存', 'distributed-cache', 34],
  [36, 'dist', '分布式锁', 'distributed-lock', 35],
  [37, 'dist', '分布式事务', 'distributed-transaction', 36],
  [38, 'dist', '分布式会话', 'distributed-session', 37],
  [39, 'dist', '分布式任务', 'distributed-job', 38],
  [40, 'dist', '分布式计算', 'distributed-compute', 39],
  [41, 'dist', '分布式链路追踪', 'distributed-trace', 40],
  [42, 'dist', '分布式八大谬误', 'distributed-fallacies', 41],
  [43, 'ms', '微服务系统设计', 'ms-system-design', 42],
  [44, 'ms', '服务间通信与接口契约', 'ms-service-contract', 43],
  [45, 'ms', 'API 网关设计原理', 'ms-gateway-principle', 44],
  [46, 'ms', '美团 API 网关设计', 'ms-meituan-gateway', 45],
  [47, 'ms', 'vivo API 网关实践', 'ms-vivo-gateway', 46],
  [48, 'ms', '消息网关设计原理', 'ms-message-gateway', 47],
  [49, 'ms', '唯品会高吞吐消息网关', 'ms-vipshop-msg-gateway', 48],
  [50, 'ddd', '领域驱动设计要解决什么', 'ddd-why', 49],
  [51, 'ddd', '通用语言与限界上下文', 'ddd-bounded-context', 50],
  [52, 'ddd', '实体、值对象与聚合', 'ddd-aggregate', 51],
  [53, 'ddd', '领域服务、领域事件与防腐层', 'ddd-domain-event', 52],
  [54, 'ddd', '分层、六边形与依赖倒置', 'ddd-architecture', 53],
  [55, 'ddd', '领域模型落到代码', 'ddd-model-in-code', 54],
  [56, 'ddd', '上下文映射与模型演进', 'ddd-context-map', 55],
  [89, 'agent-os', 'Agent OS 总览：架构分层与任务全链路', 'agent-os-overview', 88],
  [74, 'agent-os', '推理内核：任务建模、动作验证与终止', 'agent-reasoning', 73],
  [75, 'agent-os', '工具系统：能力发现、授权与调用', 'agent-tools', 74],
  [76, 'agent-os', '记忆与知识：写入、召回与事实校验', 'agent-memory-knowledge', 75],
  [77, 'agent-os', '上下文工程：输入组装、预算与隔离', 'agent-context-engineering', 76],
  [82, 'agent-os', '提示词平台：模板、评估与版本发布', 'agent-prompt', 81],
  [78, 'agent-os', '任务执行：状态机、依赖与幂等', 'agent-execution', 77],
  [81, 'agent-os', '沙箱运行时：执行隔离、配额与产物', 'agent-sandbox', 80],
  [79, 'agent-os', '持久化执行：长任务恢复、等待与补偿', 'agent-durable-execution', 78],
  [80, 'agent-os', '分布式调度：队列、资源匹配与故障接管', 'agent-distributed-scheduler', 79],
  [83, 'agent-os', '接入网关：身份、租户与流式接入', 'agent-gateway', 82],
  [84, 'agent-os', '模型网关：能力路由、故障转移与用量结算', 'agent-llm-gateway', 83],
  [85, 'agent-os', '安全治理：委托授权、审批与审计', 'agent-security', 84],
  [86, 'agent-os', '可观测性与评估：追踪、归因与发布门禁', 'agent-observability', 85],
  [87, 'agent-os', '多 Agent 协作：任务分解、结果聚合与能力演进', 'agent-collaboration', 86],
  [88, 'agent-os', '事件总线：可靠投递、幂等消费与重放', 'agent-event-bus', 87],
  [57, 'ai-arch', 'AI 时代的架构：变量变了', 'ai-arch-shift', 56],
  [58, 'ai-arch', 'AI 系统的目标与度量', 'ai-arch-goals', 57],
  [59, 'ai-arch', 'AI 系统的分层', 'ai-arch-layers', 58],
  [60, 'ai-arch', '模型层：推理服务怎么放', 'ai-arch-model', 59],
  [61, 'ai-arch', '上下文层：Prompt、记忆与知识', 'ai-arch-context', 60],
  [62, 'ai-arch', '工具层：Agent 的手脚与权限边界', 'ai-arch-tools', 61],
  [63, 'ai-arch', 'AI 系统的高可用与降级', 'ai-arch-availability', 62],
  [64, 'ai-arch', 'AI 系统的安全架构', 'ai-arch-security', 63],
  [65, 'ai-dist', 'AI 时代的分布式系统概览', 'ai-dist-overview', 64],
  [66, 'ai-dist', '推理服务的分布式', 'ai-dist-inference', 65],
  [67, 'ai-dist', '向量索引的分布式', 'ai-dist-vector', 66],
  [68, 'ai-dist', 'Agent 的分布式状态', 'ai-dist-state', 67],
  [69, 'ai-dist', '长任务与可恢复的工作流', 'ai-dist-workflow', 68],
  [70, 'ai-dist', '工具调用的幂等与副作用', 'ai-dist-tools', 69],
  [71, 'ai-dist', '语义缓存、Prompt 缓存与 KV 缓存', 'ai-dist-cache', 70],
  [72, 'ai-dist', '链路追踪与评测信号', 'ai-dist-trace', 71],
  [73, 'ai-dist', 'AI 时代的八谬误', 'ai-dist-fallacies', 72],
];

const groupByKey = {};
GROUPS.forEach((g) => {
  groupByKey[g.key] = g;
});

/* [连续编号, 组, 组内号, 标题, slug] */
const groupCounters = {};
const TABLE = RAW_TABLE.map(([flat, group, title, slug, , displayNo]) => {
  if (displayNo !== undefined) return [flat, group, displayNo, title, slug];
  groupCounters[group] = (groupCounters[group] || 0) + 1;
  return [flat, group, String(groupCounters[group]).padStart(2, '0'), title, slug];
});

const CHAPTERS = TABLE.map(([flat, group, groupNo, title, slug]) => ({
  no: String(flat).padStart(2, '0'),
  flat,
  group,
  groupNo: String(groupNo).padStart(2, '0'),
  title,
  slug,
  date: groupByKey[group].date,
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
const slugOf = (no) => 'system-design-' + byNo[no].no + '-' + byNo[no].slug;
const dirOf = (no) => dateOf(no).replace(/-/g, '/');
const urlOf = (no) => '/' + dirOf(no) + '/' + slugOf(no) + '/';
const fileOf = (no) => dirOf(no) + '/' + slugOf(no) + '/index.html';
const order = (no) => byNo[no].flat;
const groupOf = (no) => byNo[no].group;
const listOf = (groupKey) => CHAPTERS.filter((c) => c.group === groupKey);
const groupOfNo = (no) => groupByKey[byNo[no].group];
const categoryOf = (chapter) => groupByKey[chapter.group].category || CAT;
const agentOsNumbers = new Map(
  CHAPTERS.filter((chapter) => categoryOf(chapter) === AGENT_OS_CAT)
    .map((chapter, index) => [chapter.no, String(index).padStart(2, '0')])
);
const readingNumber = (chapter) => agentOsNumbers.get(chapter.no) ?? chapter.no;

/* ---------- 重排前的旧 URL ----------
 * 编号调过好几轮。这一版把《架构的设计——从需求分析到架构落地》插到 05，05 及之后的
 * 篇目整体后移一位；slug 与日期目录不变，变的只有 URL 里的篇号。旧链接来自搜索结果、
 * 书签与外链，得留住。每一篇曾经用过的编号记在两处：RAW_TABLE 第五列是这一篇上一次
 * 发布时用的编号，ANCIENT 是更早轮次里发布过的编号。
 */
/* ---------- 更早轮次里发布过的编号 ----------
 * ANCIENT 每行是 [旧号, slug, 这次重排前的篇号]，旧 URL 的日期目录取目标文章所在组的日期。
 */
const ANCIENT = [
  [4, 'layering', 10],
  [6, 'evolution', 4],
  [11, 'learning-resources', 8],
  [12, 'case-overview', 19],
  [13, 'case-jd-detail', 20],
  [14, 'case-xy-search', 21],
  [15, 'case-mt-delivery', 22],
  [16, 'case-mt-logistics', 23],
  [17, 'case-xy-goods', 24],
  [18, 'case-xy-promo', 25],
  [19, 'case-xy-trade', 26],
  [20, 'case-mt-waimai', 27],
  [21, 'distributed-overview', 28],
  [22, 'distributed-theory', 29],
  [23, 'distributed-id', 30],
  [24, 'distributed-store', 31],
  [25, 'distributed-file', 32],
  [26, 'distributed-cache', 33],
  [27, 'distributed-lock', 34],
  [28, 'distributed-transaction', 35],
  [29, 'distributed-session', 36],
  [30, 'distributed-job', 37],
  [31, 'distributed-compute', 38],
  [32, 'distributed-trace', 39],
  [33, 'distributed-fallacies', 40],
  [34, 'ms-system-design', 41],
  [35, 'ms-service-contract', 42],
  [36, 'ms-gateway-principle', 43],
  [37, 'ms-meituan-gateway', 44],
  [38, 'ms-vivo-gateway', 45],
  [39, 'ms-message-gateway', 46],
  [40, 'ms-vipshop-msg-gateway', 47],
  [41, 'ddd-why', 48],
  [42, 'ddd-bounded-context', 49],
  [43, 'ddd-aggregate', 50],
  [44, 'ddd-domain-event', 51],
  [45, 'ddd-architecture', 52],
  [46, 'ddd-model-in-code', 53],
  [47, 'ddd-context-map', 54],
  [48, 'ai-arch-shift', 55],
  [49, 'ai-arch-goals', 56],
  [50, 'ai-arch-layers', 57],
  [51, 'ai-arch-model', 58],
  [52, 'ai-arch-context', 59],
  [53, 'ai-arch-tools', 60],
  [54, 'ai-arch-availability', 61],
  [55, 'ai-arch-security', 62],
  [56, 'ai-dist-overview', 63],
  [57, 'ai-dist-inference', 64],
  [58, 'ai-dist-vector', 65],
  [59, 'ai-dist-state', 66],
  [60, 'ai-dist-workflow', 67],
  [61, 'ai-dist-tools', 68],
  [62, 'ai-dist-cache', 69],
  [63, 'ai-dist-trace', 70],
  [64, 'ai-dist-fallacies', 71],
  [70, 'agent-memory-knowledge', 74],
  [71, 'agent-reasoning', 72],
  [72, 'agent-tools', 73],
  [73, 'agent-execution', 76],
  [74, 'agent-gateway', 81],
  [75, 'agent-prompt', 80],
  [76, 'agent-security', 83],
  [77, 'agent-observability', 84],
  [78, 'agent-collaboration', 85],
  [79, 'agent-llm-gateway', 82],
  [80, 'agent-sandbox', 79],
  [81, 'agent-context-engineering', 75],
  [5, 'service-architecture', 7],
  [6, 'learning-resources', 8],
  [7, 'patterns', 9],
  [8, 'layering', 10],
  [9, 'cluster-redundancy-cell', 11],
  [10, 'automation-self-healing', 12],
  [11, 'cache-consistency', 13],
  [12, 'rate-limit-degrade-circuit', 14],
  [13, 'load-balance-failover', 15],
  [14, 'dr-backup', 16],
  [15, 'security-infra-app', 17],
  [16, 'security-data-crypto', 18],
  [17, 'case-overview', 19],
  [18, 'case-jd-detail', 20],
  [19, 'case-xy-search', 21],
  [20, 'case-mt-delivery', 22],
  [21, 'case-mt-logistics', 23],
  [22, 'case-xy-goods', 24],
  [23, 'case-xy-promo', 25],
  [24, 'case-xy-trade', 26],
  [25, 'case-mt-waimai', 27],
  [26, 'distributed-overview', 28],
  [27, 'distributed-theory', 29],
  [28, 'distributed-id', 30],
  [29, 'distributed-store', 31],
  [30, 'distributed-file', 32],
  [31, 'distributed-cache', 33],
  [32, 'distributed-lock', 34],
  [33, 'distributed-transaction', 35],
  [34, 'distributed-session', 36],
  [35, 'distributed-job', 37],
  [36, 'distributed-compute', 38],
  [37, 'distributed-trace', 39],
  [38, 'distributed-fallacies', 40],
  [39, 'ms-system-design', 41],
  [40, 'ms-service-contract', 42],
  [41, 'ms-gateway-principle', 43],
  [42, 'ms-meituan-gateway', 44],
  [43, 'ms-vivo-gateway', 45],
  [44, 'ms-message-gateway', 46],
  [45, 'ms-vipshop-msg-gateway', 47],
  [46, 'ddd-why', 48],
  [47, 'ddd-bounded-context', 49],
  [48, 'ddd-aggregate', 50],
  [49, 'ddd-domain-event', 51],
  [50, 'ddd-architecture', 52],
  [51, 'ddd-model-in-code', 53],
  [52, 'ddd-context-map', 54],
  [53, 'ai-arch-shift', 55],
  [54, 'ai-arch-goals', 56],
  [55, 'ai-arch-layers', 57],
  [56, 'ai-arch-model', 58],
  [57, 'ai-arch-context', 59],
  [58, 'ai-arch-tools', 60],
  [59, 'ai-arch-availability', 61],
  [60, 'ai-arch-security', 62],
  [61, 'ai-dist-overview', 63],
  [62, 'ai-dist-inference', 64],
  [63, 'ai-dist-vector', 65],
  [64, 'ai-dist-state', 66],
  [65, 'ai-dist-workflow', 67],
  [66, 'ai-dist-tools', 68],
  [67, 'ai-dist-cache', 69],
  [68, 'ai-dist-trace', 70],
  [69, 'ai-dist-fallacies', 71],
  [70, 'agent-reasoning', 72],
  [71, 'agent-tools', 73],
  [72, 'agent-memory-knowledge', 74],
  [73, 'agent-context-engineering', 75],
  [74, 'agent-execution', 76],
  [75, 'agent-durable-execution', 77],
  [76, 'agent-distributed-scheduler', 78],
  [77, 'agent-sandbox', 79],
  [78, 'agent-prompt', 80],
  [79, 'agent-gateway', 81],
  [80, 'agent-llm-gateway', 82],
  [81, 'agent-security', 83],
  [82, 'agent-observability', 84],
  [83, 'agent-collaboration', 85],
  [84, 'agent-event-bus', 86],
  [85, 'agent-os-overview', 87],  [6, 'service-architecture', 7],
  [7, 'learning-resources', 8],
  [8, 'patterns', 9],
  [9, 'layering', 10],
  [10, 'cluster-redundancy-cell', 11],
  [11, 'automation-self-healing', 12],
  [12, 'cache-consistency', 13],
  [13, 'rate-limit-degrade-circuit', 14],
  [14, 'load-balance-failover', 15],
  [15, 'dr-backup', 16],
  [16, 'security-infra-app', 17],
  [17, 'security-data-crypto', 18],
  [18, 'case-overview', 19],
  [19, 'case-jd-detail', 20],
  [20, 'case-xy-search', 21],
  [21, 'case-mt-delivery', 22],
  [22, 'case-mt-logistics', 23],
  [23, 'case-xy-goods', 24],
  [24, 'case-xy-promo', 25],
  [25, 'case-xy-trade', 26],
  [26, 'case-mt-waimai', 27],
  [27, 'distributed-overview', 28],
  [28, 'distributed-theory', 29],
  [29, 'distributed-id', 30],
  [30, 'distributed-store', 31],
  [31, 'distributed-file', 32],
  [32, 'distributed-cache', 33],
  [33, 'distributed-lock', 34],
  [34, 'distributed-transaction', 35],
  [35, 'distributed-session', 36],
  [36, 'distributed-job', 37],
  [37, 'distributed-compute', 38],
  [38, 'distributed-trace', 39],
  [39, 'distributed-fallacies', 40],
  [40, 'ms-system-design', 41],
  [41, 'ms-service-contract', 42],
  [42, 'ms-gateway-principle', 43],
  [43, 'ms-meituan-gateway', 44],
  [44, 'ms-vivo-gateway', 45],
  [45, 'ms-message-gateway', 46],
  [46, 'ms-vipshop-msg-gateway', 47],
  [47, 'ddd-why', 48],
  [48, 'ddd-bounded-context', 49],
  [49, 'ddd-aggregate', 50],
  [50, 'ddd-domain-event', 51],
  [51, 'ddd-architecture', 52],
  [52, 'ddd-model-in-code', 53],
  [53, 'ddd-context-map', 54],
  [54, 'ai-arch-shift', 55],
  [55, 'ai-arch-goals', 56],
  [56, 'ai-arch-layers', 57],
  [57, 'ai-arch-model', 58],
  [58, 'ai-arch-context', 59],
  [59, 'ai-arch-tools', 60],
  [60, 'ai-arch-availability', 61],
  [61, 'ai-arch-security', 62],
  [62, 'ai-dist-overview', 63],
  [63, 'ai-dist-inference', 64],
  [64, 'ai-dist-vector', 65],
  [65, 'ai-dist-state', 66],
  [66, 'ai-dist-workflow', 67],
  [67, 'ai-dist-tools', 68],
  [68, 'ai-dist-cache', 69],
  [69, 'ai-dist-trace', 70],
  [70, 'ai-dist-fallacies', 71],
  [71, 'agent-reasoning', 72],
  [72, 'agent-tools', 73],
  [73, 'agent-memory-knowledge', 74],
  [74, 'agent-context-engineering', 75],
  [75, 'agent-execution', 76],
  [76, 'agent-durable-execution', 77],
  [77, 'agent-distributed-scheduler', 78],
  [78, 'agent-sandbox', 79],
  [79, 'agent-prompt', 80],
  [80, 'agent-gateway', 81],
  [81, 'agent-llm-gateway', 82],
  [82, 'agent-security', 83],
  [83, 'agent-observability', 84],
  [84, 'agent-collaboration', 85],
  [85, 'agent-event-bus', 86],
  [86, 'agent-os-overview', 87],
  [8, 'learning-resources', 8],
  [9, 'patterns', 9],
  [10, 'layering', 10],
  [11, 'cluster-redundancy-cell', 11],
  [12, 'automation-self-healing', 12],
  [13, 'cache-consistency', 13],
  [14, 'rate-limit-degrade-circuit', 14],
  [15, 'load-balance-failover', 15],
  [16, 'dr-backup', 16],
  [17, 'security-infra-app', 17],
  [18, 'security-data-crypto', 18],
  [19, 'case-overview', 19],
  [20, 'case-jd-detail', 20],
  [21, 'case-xy-search', 21],
  [22, 'case-mt-delivery', 22],
  [23, 'case-mt-logistics', 23],
  [24, 'case-xy-goods', 24],
  [25, 'case-xy-promo', 25],
  [26, 'case-xy-trade', 26],
  [27, 'case-mt-waimai', 27],
  [28, 'distributed-overview', 28],
  [29, 'distributed-theory', 29],
  [30, 'distributed-id', 30],
  [31, 'distributed-store', 31],
  [32, 'distributed-file', 32],
  [33, 'distributed-cache', 33],
  [34, 'distributed-lock', 34],
  [35, 'distributed-transaction', 35],
  [36, 'distributed-session', 36],
  [37, 'distributed-job', 37],
  [38, 'distributed-compute', 38],
  [39, 'distributed-trace', 39],
  [40, 'distributed-fallacies', 40],
  [41, 'ms-system-design', 41],
  [42, 'ms-service-contract', 42],
  [43, 'ms-gateway-principle', 43],
  [44, 'ms-meituan-gateway', 44],
  [45, 'ms-vivo-gateway', 45],
  [46, 'ms-message-gateway', 46],
  [47, 'ms-vipshop-msg-gateway', 47],
  [48, 'ddd-why', 48],
  [49, 'ddd-bounded-context', 49],
  [50, 'ddd-aggregate', 50],
  [51, 'ddd-domain-event', 51],
  [52, 'ddd-architecture', 52],
  [53, 'ddd-model-in-code', 53],
  [54, 'ddd-context-map', 54],
  [87, 'agent-os-overview', 87],
  [72, 'agent-reasoning', 72],
  [73, 'agent-tools', 73],
  [74, 'agent-memory-knowledge', 74],
  [75, 'agent-context-engineering', 75],
  [80, 'agent-prompt', 80],
  [76, 'agent-execution', 76],
  [79, 'agent-sandbox', 79],
  [77, 'agent-durable-execution', 77],
  [78, 'agent-distributed-scheduler', 78],
  [81, 'agent-gateway', 81],
  [82, 'agent-llm-gateway', 82],
  [83, 'agent-security', 83],
  [84, 'agent-observability', 84],
  [85, 'agent-collaboration', 85],
  [86, 'agent-event-bus', 86],
  [55, 'ai-arch-shift', 55],
  [56, 'ai-arch-goals', 56],
  [57, 'ai-arch-layers', 57],
  [58, 'ai-arch-model', 58],
  [59, 'ai-arch-context', 59],
  [60, 'ai-arch-tools', 60],
  [61, 'ai-arch-availability', 61],
  [62, 'ai-arch-security', 62],
  [63, 'ai-dist-overview', 63],
  [64, 'ai-dist-inference', 64],
  [65, 'ai-dist-vector', 65],
  [66, 'ai-dist-state', 66],
  [67, 'ai-dist-workflow', 67],
  [68, 'ai-dist-tools', 68],
  [69, 'ai-dist-cache', 69],
  [70, 'ai-dist-trace', 70],
  [71, 'ai-dist-fallacies', 71],
];

/* 这一版把《架构的决策》插到 06，06 及之后的篇目整体后移一位 */
/* 历史编号是《架构的评估》插到 07 之前的篇号：那次插入给 07 及之后加一，
 * 本轮把《架构的容器化》插到 09，又给 09 及之后加一。 */
const flatAfter = (flat) => (flat >= 8 ? flat + 2 : flat >= 7 ? flat + 1 : flat);

/* [旧号, 旧 slug, 新号] */
const LEGACY_MAP = (() => {
  /* 一、这一版发布过的编号：RAW_TABLE 第五列 */
  const rows = RAW_TABLE.filter((r) => r[4] !== '新').map(([no, , , slug, from]) => [Number(from), slug, no]);
  /* 二、更早轮次里发布过的编号 */
  ANCIENT.forEach(([oldNo, slug, flat]) => rows.push([oldNo, slug, flatAfter(flat)]));
  /* 旧号 08、09、10 三篇（高并发三板斧、高可用设计、架构安全）在重排中拆解并入新篇，
   * 内容进了 11–16，这里指向各自主题最接近的一篇。 */
  rows.push([8, 'concurrency', flatAfter(14)], [9, 'availability', flatAfter(15)], [10, 'security', flatAfter(17)]);
  /* Agent OS 组排过三次：第一次把十二篇按六层底座重排，第二次把长任务与持久化执行
   * 插到 75，第三次把分布式任务调度插到 76，其后七篇各顺移一位。下面这两组是第一轮
   * 与第二轮重排后发布过的编号，旧链接要留住，所以各自再挂一张跳转页。 */
  rows.push(
    [75, 'agent-sandbox', flatAfter(79)],
    [76, 'agent-prompt', flatAfter(80)],
    [77, 'agent-gateway', flatAfter(81)],
    [78, 'agent-llm-gateway', flatAfter(82)],
    [79, 'agent-security', flatAfter(83)],
    [80, 'agent-observability', flatAfter(84)],
    [81, 'agent-collaboration', flatAfter(85)],
    [76, 'agent-sandbox', flatAfter(79)],
    [77, 'agent-prompt', flatAfter(80)],
    [78, 'agent-gateway', flatAfter(81)],
    [79, 'agent-llm-gateway', flatAfter(82)],
    [80, 'agent-security', flatAfter(83)],
    [81, 'agent-observability', flatAfter(84)],
    [82, 'agent-collaboration', flatAfter(85)]
  );
  return rows.sort((a, b) => a[0] - b[0]);
})();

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

/* 旧 URL 的日期目录取目标文章所在组的日期：几轮重排都只在同一批日期内挪位 */
const legacyUrlOf = (oldNo, slug, newNo) =>
  '/' + dateOf(String(newNo).padStart(2, '0')).replace(/-/g, '/') + '/system-design-' + String(oldNo).padStart(2, '0') + '-' + slug + '/';

/* 旧 URL → 新 URL，URL 不变的条目不进表 */
const legacyRedirects = () =>
  LEGACY_MAP.map(([oldNo, slug, newNo]) => ({
    from: legacyUrlOf(oldNo, slug, newNo),
    to: urlOf(String(newNo).padStart(2, '0')),
  })).filter((r) => r.from !== r.to);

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
  LEGACY_MAP,
  LEGACY_TITLES,
  legacyUrlOf,
  legacyRedirects,
};

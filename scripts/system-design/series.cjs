'use strict';
/* 「软件系统设计手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 源稿来自独立的架构笔记站，七组并列：
 *   架构设计基础 01–11   概念、度量、视角、分层、服务化、演进、模式、并发、可用、安全、资料
 *   架构系统案例 12–20   导读 + 八个真实系统的架构演进复盘
 *   分布式系统 21–33   单机假设失效之后多出来的那批问题
 *   微服务系统 34–40   拆完之后：耦合、契约、南北向入口与异步出口
 *   领域驱动设计 41–47   拆之前：通用语言、限界上下文、聚合、领域事件、分层落地与上下文映射
 *   AI 时代的架构设计 48–55   推理成为一等公民之后，架构的目标、分层、模型层、上下文层、工具层、可用与安全
 *   AI 时代的分布式系统 56–64   推理、向量索引、Agent 状态、长任务、工具副作用、缓存、追踪与新八谬误
 *
 * 全站编号连续 01–64。每一篇独立成篇，正文不写跨章节引用，也不用同系列篇目链接；
 * md.cjs 里按组内编号换算全站编号的 rewriteRefs 仅作历史机制保留。
 */

const SERIES = '软件系统设计手记';
const CAT = 'system-design';

const GROUPS = [
  {
    key: 'arch',
    name: '架构设计基础',
    no: '01',
    date: '2026-12-23',
    desc: '把「架构」拆成能讲清楚、能动手验证的东西：它是什么、复杂性从哪来、拿什么尺子量、用哪些视角看、怎么分层、怎么服务化、怎么随业务演进、有哪些可复用的模式，高并发、高可用、安全各自对应哪些手段。',
  },
  {
    key: 'case',
    name: '架构系统案例',
    no: '12',
    date: '2026-12-24',
    desc: '京东商品详情页、闲鱼搜索与商品结构化、闲鱼拉新投放与交易链路、美团配送与即时物流、美团外卖客户端——八个真实系统的演进复盘，按「架构决策的杠杆点在哪里」递进。',
  },
  {
    key: 'dist',
    name: '分布式系统',
    no: '21',
    date: '2026-12-25',
    desc: '超过一台机器之后凭空出现的那批问题：部分失败与全局时钟、一致性算法、全局 ID、存储与文件系统、缓存、锁、事务、会话、任务、计算、链路追踪，最后收在八谬误的自查清单上。',
  },
  {
    key: 'ms',
    name: '微服务系统',
    no: '34',
    date: '2026-12-26',
    desc: '拆完之后的事：耦合为什么不会自动消失、Command 与 Event 按什么判据选、调用怎么约定成一份能管的契约，再往上是南北向的 API 网关与异步出口的消息网关。',
  },
  {
    key: 'ddd',
    name: '领域驱动设计',
    no: '41',
    date: '2026-12-27',
    desc: '拆之前的那一步：通用语言怎么建立、限界上下文怎么划、聚合的一致性边界怎么定、领域服务与领域事件怎么接、六边形与依赖倒置怎么落到代码，最后是上下文映射与模型演进。',
  },
  {
    key: 'ai-arch',
    name: 'AI 时代的架构设计',
    no: '48',
    date: '2026-12-28',
    desc: '推理成为系统里的一等公民之后：架构的目标与度量多了哪几维、系统怎么分层、模型层与上下文层怎么放、工具层怎么划权限边界，以及高可用与安全各自换成了什么问题。',
  },
  {
    key: 'ai-dist',
    name: 'AI 时代的分布式系统',
    no: '56',
    date: '2026-12-29',
    desc: '推理、向量索引与 Agent 状态把哪些分布式假设改掉了：GPU 调度与弹性、向量索引分片、会话与检查点、长任务与可恢复工作流、工具调用的幂等与副作用、三类缓存、链路追踪与评测信号，最后收在新八谬误上。',
  },
];

/* [连续编号, 组, 组内号, 标题, slug] */
const TABLE = [
  [1, 'arch', 1, '架构是什么', 'what-is-architecture'],
  [2, 'arch', 2, '架构的目标与度量', 'architecture-goals'],
  [3, 'arch', 3, '架构的视角', 'perspectives'],
  [4, 'arch', 4, '架构的分层', 'layering'],
  [5, 'arch', 5, '服务化与容器化', 'service-architecture'],
  [6, 'arch', 6, '架构的演进', 'evolution'],
  [7, 'arch', 7, '架构模式全景', 'patterns'],
  [8, 'arch', 8, '高并发三板斧', 'concurrency'],
  [9, 'arch', 9, '高可用设计', 'availability'],
  [10, 'arch', 10, '架构安全', 'security'],
  [11, 'arch', 11, '架构学习资料', 'learning-resources'],
  [12, 'case', 1, '案例导读', 'case-overview'],
  [13, 'case', 2, '京东商品详情页设计', 'case-jd-detail'],
  [14, 'case', 3, '闲鱼搜索的可靠性优化', 'case-xy-search'],
  [15, 'case', 4, '美团配送架构演进', 'case-mt-delivery'],
  [16, 'case', 5, '美团即时物流架构演进', 'case-mt-logistics'],
  [17, 'case', 6, '闲鱼商品结构化选型', 'case-xy-goods'],
  [18, 'case', 7, '闲鱼拉新投放系统设计', 'case-xy-promo'],
  [19, 'case', 8, '闲鱼交易链路演进', 'case-xy-trade'],
  [20, 'case', 9, '美团外卖客户端高可用', 'case-mt-waimai'],
  [21, 'dist', 1, '分布式系统概览', 'distributed-overview'],
  [22, 'dist', 2, '分布式理论基础', 'distributed-theory'],
  [23, 'dist', 3, '全局唯一 ID', 'distributed-id'],
  [24, 'dist', 4, '分布式存储系统', 'distributed-store'],
  [25, 'dist', 5, '分布式文件系统', 'distributed-file'],
  [26, 'dist', 6, '分布式缓存', 'distributed-cache'],
  [27, 'dist', 7, '分布式锁', 'distributed-lock'],
  [28, 'dist', 8, '分布式事务', 'distributed-transaction'],
  [29, 'dist', 9, '分布式会话', 'distributed-session'],
  [30, 'dist', 10, '分布式任务', 'distributed-job'],
  [31, 'dist', 11, '分布式计算', 'distributed-compute'],
  [32, 'dist', 12, '分布式链路追踪', 'distributed-trace'],
  [33, 'dist', 13, '分布式八大谬误', 'distributed-fallacies'],
  [34, 'ms', 1, '微服务系统设计', 'ms-system-design'],
  [35, 'ms', 2, '服务间通信与接口契约', 'ms-service-contract'],
  [36, 'ms', 3, 'API 网关设计原理', 'ms-gateway-principle'],
  [37, 'ms', 4, '美团 API 网关设计', 'ms-meituan-gateway'],
  [38, 'ms', 5, 'vivo API 网关实践', 'ms-vivo-gateway'],
  [39, 'ms', 6, '消息网关设计原理', 'ms-message-gateway'],
  [40, 'ms', 7, '唯品会高吞吐消息网关', 'ms-vipshop-msg-gateway'],
  [41, 'ddd', 1, '领域驱动设计要解决什么', 'ddd-why'],
  [42, 'ddd', 2, '通用语言与限界上下文', 'ddd-bounded-context'],
  [43, 'ddd', 3, '实体、值对象与聚合', 'ddd-aggregate'],
  [44, 'ddd', 4, '领域服务、领域事件与防腐层', 'ddd-domain-event'],
  [45, 'ddd', 5, '分层、六边形与依赖倒置', 'ddd-architecture'],
  [46, 'ddd', 6, '领域模型落到代码', 'ddd-model-in-code'],
  [47, 'ddd', 7, '上下文映射与模型演进', 'ddd-context-map'],
  [48, 'ai-arch', 1, 'AI 时代的架构：变量变了', 'ai-arch-shift'],
  [49, 'ai-arch', 2, 'AI 系统的目标与度量', 'ai-arch-goals'],
  [50, 'ai-arch', 3, 'AI 系统的分层', 'ai-arch-layers'],
  [51, 'ai-arch', 4, '模型层：推理服务怎么放', 'ai-arch-model'],
  [52, 'ai-arch', 5, '上下文层：Prompt、记忆与知识', 'ai-arch-context'],
  [53, 'ai-arch', 6, '工具层：Agent 的手脚与权限边界', 'ai-arch-tools'],
  [54, 'ai-arch', 7, 'AI 系统的高可用与降级', 'ai-arch-availability'],
  [55, 'ai-arch', 8, 'AI 系统的安全架构', 'ai-arch-security'],
  [56, 'ai-dist', 1, 'AI 时代的分布式系统概览', 'ai-dist-overview'],
  [57, 'ai-dist', 2, '推理服务的分布式', 'ai-dist-inference'],
  [58, 'ai-dist', 3, '向量索引的分布式', 'ai-dist-vector'],
  [59, 'ai-dist', 4, 'Agent 的分布式状态', 'ai-dist-state'],
  [60, 'ai-dist', 5, '长任务与可恢复的工作流', 'ai-dist-workflow'],
  [61, 'ai-dist', 6, '工具调用的幂等与副作用', 'ai-dist-tools'],
  [62, 'ai-dist', 7, '语义缓存、Prompt 缓存与 KV 缓存', 'ai-dist-cache'],
  [63, 'ai-dist', 8, '链路追踪与评测信号', 'ai-dist-trace'],
  [64, 'ai-dist', 9, 'AI 时代的八谬误', 'ai-dist-fallacies'],
];

const groupByKey = {};
GROUPS.forEach((g) => {
  groupByKey[g.key] = g;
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

module.exports = {
  SERIES,
  CAT,
  GROUPS,
  groupByKey,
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
};

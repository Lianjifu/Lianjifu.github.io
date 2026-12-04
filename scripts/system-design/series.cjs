'use strict';
/* 「软件系统设计笔记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 源稿来自独立的架构笔记站，四组并列：
 *   架构设计基础 01–11   概念、度量、视角、分层、服务化、演进、模式、并发、可用、安全、资料
 *   架构系统案例 12–20   导读 + 八个真实系统的架构演进复盘
 *   分布式系统 21–33   单机假设失效之后多出来的那批问题
 *   微服务系统 34–40   拆完之后：耦合、契约、南北向入口与异步出口
 *
 * 全站编号连续 01–40，正文里的「架构设计基础第 08 篇」这类交叉引用在构建时
 * 换算成连续编号（见 md.cjs 的 rewriteRefs）。
 */

const SERIES = '软件系统设计笔记';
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

/* 组内号 → 全站连续编号：正文里的交叉引用换算用 */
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

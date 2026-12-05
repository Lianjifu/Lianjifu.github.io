'use strict';
/* 「系统设计实战手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 源稿是从《系统设计知识点总纲》抽出来的，五层并列，顺序即阅读顺序：
 *   方法论底座        01–03     六阶段作战循环 S0–S5、方法论工具箱、CAP 定理与 BASE 理论
 *   业务系统实战      04–11     News Feed、秒杀与订票、用户系统、网站与 API、优惠券、评论、广告事件、推荐
 *   存储与计算底座    12–18     MySQL、分库分表、GFS、Bigtable、MapReduce、搜索、协同编辑
 *   实时与多媒体      19–22     聊天、实时对战、视频流、LBS
 *   AI 平台与基础设施 23–25     模型推理服务、AI 网关、Prompt Playground
 *
 * 全站编号连续 01–25。编号与总纲的原章号不同：总纲第 01 章是本专题第 01 篇，
 * 总纲末尾的两篇方法论附录插在第 02、03 篇，总纲第 02 章往后整体后移两位。
 * 正文里的「第 21 章」在构建时换成带链接的「第 23 篇」，「§2.3.8」换成「§4.3.8」（见 refs.cjs）。
 */

const SERIES = '系统设计实战手记';
const CAT = 'system-design-practice';

const GROUPS = [
  {
    key: 'method',
    name: '方法论底座',
    no: '01',
    date: '2026-12-27',
    desc: '三篇打底：作战循环给出做设计的顺序（S0 定题 → S1 建模 → S2 决策 → S3 论证 → S4 兜底 → S5 闭环，每个阶段有可验收的产出），工具箱给出十八件自有方法与外部框架的路由表，CAP 与 BASE 把一致性这条最难讲清的谱系摊开。后面 22 篇都是这套方法的应用。',
  },
  {
    key: 'biz',
    name: '业务系统实战',
    no: '04',
    date: '2026-12-28',
    desc: '八道最常见的业务系统题：信息流、秒杀与订票、用户系统、网站与 API、优惠券、评论、广告事件聚合、推荐系统。同一套六阶段走下来，但每道题的矛盾不同：写放大与读放大、库存与座位、身份正确性与低延迟、规则叠加与预算精确、层级回复与分页稳定、事件口径与顺序、排序与反馈回路。',
  },
  {
    key: 'infra',
    name: '存储与计算底座',
    no: '12',
    date: '2026-12-29',
    desc: '业务题跑通之后回头拆底座：MySQL 索引与事务、分库分表与一致性哈希、GFS、Bigtable、MapReduce、推特搜索、文档协同编辑。这一组回答「这些系统为什么长成这样」——把业务题里默认掉的存储、计算与检索前提摆到台面上。',
  },
  {
    key: 'realtime',
    name: '实时与多媒体',
    no: '19',
    date: '2026-12-30',
    desc: '约束换了一类：长连接、状态同步、流媒体与空间索引。聊天系统、实时对战、视频流与 LBS 四篇，写的是「在线」与「实时」带来的新问题——连接数怎么算、冲突怎么收敛、首帧怎么压、派单怎么不重。',
  },
  {
    key: 'ai',
    name: 'AI 平台与基础设施',
    no: '23',
    date: '2026-12-31',
    desc: '最后三篇是把系统设计迁移到模型侧：模型推理服务在延迟、吞吐与成本三角里怎么取舍，AI 网关怎么把多家厂商收敛成一套契约，Prompt Playground 怎么把 Prompt 与模型参数变成可灰度、可评测、可计费的工程资产。',
  },
];

/* [连续编号, 组, 组内号, 标题, slug, 源稿] —— 源稿：总纲章号，或 'toolbox' / 'cap' 两篇附录 */
const TABLE = [
  [1, 'method', 1, '走进系统设计', 'methodology-playbook', 1],
  [2, 'method', 2, '打开方法论工具箱', 'methodology-toolbox', 'toolbox'],
  [3, 'method', 3, '讲清 CAP 与 BASE', 'cap-and-base', 'cap'],
  [4, 'biz', 1, '走进 News Feed 的推拉模型', 'news-feed', 2],
  [5, 'biz', 2, '扛住秒杀与订票的瞬时并发', 'flash-sale-booking', 3],
  [6, 'biz', 3, '守住用户系统的鉴权与唯一性', 'user-system', 4],
  [7, 'biz', 4, '走一遍从 DNS 到数据库的链路', 'site-api-short-url', 5],
  [8, 'biz', 5, '算清优惠券的核销与分摊', 'coupon-system', 6],
  [9, 'biz', 6, '撑住评论区的百万级列表', 'comment-system', 7],
  [10, 'biz', 7, '把广告事件对成一本账', 'ad-event-pipeline', 8],
  [11, 'biz', 8, '追问推荐系统的召回与排序', 'recommendation-system', 9],
  [12, 'infra', 1, '读懂 MySQL 的 B+ 树与 MVCC', 'mysql-index-transaction', 10],
  [13, 'infra', 2, '用一致性哈希把库拆开', 'database-sharding', 11],
  [14, 'infra', 3, '走进 GFS 的三副本与租约', 'gfs', 12],
  [15, 'infra', 4, '走进 Bigtable 的 LSM-Tree', 'bigtable', 13],
  [16, 'infra', 5, '走进 MapReduce 的 Shuffle', 'mapreduce', 14],
  [17, 'infra', 6, '用倒排索引在推特里搜', 'twitter-search', 15],
  [18, 'infra', 7, '两人改一份文档的 OT 与 CRDT', 'collaborative-editing', 16],
  [19, 'realtime', 1, '一条消息都不能丢的序列号', 'chat-system', 17],
  [20, 'realtime', 2, '双方看到同一盘棋的版本号', 'realtime-game', 18],
  [21, 'realtime', 3, '一秒出画面的转码与 ABR', 'video-streaming', 19],
  [22, 'realtime', 4, '用空间索引找到附近那一个', 'lbs', 20],
  [23, 'ai', 1, '用 KV Cache 扛住模型推理', 'model-inference', 21],
  [24, 'ai', 2, '用 AI 网关管住令牌与语义缓存', 'ai-gateway', 22],
  [25, 'ai', 3, '把 Prompt 变成可评测的资产', 'prompt-playground', 23],
];






const groupByKey = {};
GROUPS.forEach((g) => {
  groupByKey[g.key] = g;
});

const CHAPTERS = TABLE.map(([flat, group, groupNo, title, slug, src]) => ({
  no: String(flat).padStart(2, '0'),
  flat,
  group,
  groupNo: String(groupNo).padStart(2, '0'),
  title,
  slug,
  src,
  date: groupByKey[group].date,
  source: String(flat).padStart(2, '0') + '-' + slug,
}));

/* 总纲原章号 → 本专题篇号：总纲第 01 章是第 01 篇，两篇方法论附录插在 02、03，
 * 总纲第 02 章往后整体后移两位。构建时用它换算「第 NN 章」与「§NN.x.x」。 */
const FLAT_OF_SRC = { 1: 1 };
for (let c = 2; c <= 23; c++) FLAT_OF_SRC[c] = c + 2;
const SRC_OF_FLAT = { 1: 1, 2: 'toolbox', 3: 'cap' };
CHAPTERS.forEach((c) => {
  if (typeof c.src === 'number' && c.src >= 2) SRC_OF_FLAT[c.flat] = c.src;
});

const byNo = {};
CHAPTERS.forEach((c) => {
  byNo[c.no] = c;
});

const dateOf = (no) => byNo[no].date;
const slugOf = (no) => 'system-design-practice-' + byNo[no].no + '-' + byNo[no].slug;
const dirOf = (no) => dateOf(no).replace(/-/g, '/');
const urlOf = (no) => '/' + dirOf(no) + '/' + slugOf(no) + '/';
const fileOf = (no) => dirOf(no) + '/' + slugOf(no) + '/index.html';
const order = (no) => byNo[no].flat;
const groupOf = (no) => byNo[no].group;
const groupOfNo = (no) => groupByKey[byNo[no].group];
const listOf = (groupKey) => CHAPTERS.filter((c) => c.group === groupKey);

module.exports = {
  SERIES,
  CAT,
  GROUPS,
  groupByKey,
  CHAPTERS,
  FLAT_OF_SRC,
  SRC_OF_FLAT,
  byNo,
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

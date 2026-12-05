'use strict';
/* 「系统设计实战手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 源稿是从《系统设计知识点总纲》抽出来的第 01–23 章，五层并列，顺序即阅读顺序：
 *   方法论底座        01        六阶段作战循环 S0–S5 与护栏清单
 *   业务系统实战      02–09     News Feed、秒杀与订票、用户系统、网站与 API、优惠券、评论、广告事件、推荐
 *   存储与计算底座    10–16     MySQL、分库分表、GFS、Bigtable、MapReduce、搜索、协同编辑
 *   实时与多媒体      17–20     聊天、实时对战、视频流、LBS
 *   AI 平台与基础设施 21–23     模型推理服务、AI 网关、Prompt Playground
 *
 * 全站编号连续 01–23，正文里的「第 21 章」在构建时换成带链接的「第 21 篇」（见 refs.cjs）。
 */

const SERIES = '系统设计实战手记';
const CAT = 'system-design-practice';

const GROUPS = [
  {
    key: 'method',
    name: '方法论底座',
    no: '01',
    date: '2026-12-27',
    desc: '先给一套能反复走的决策流程：S0 定题 → S1 建模 → S2 决策 → S3 论证 → S4 兜底 → S5 闭环。每个阶段有可验收的产出（前置锚点、取舍表与 ADR、数量级推导、失败矩阵、量化演进阈值），后面 22 篇都是这条循环的实例复现。',
  },
  {
    key: 'biz',
    name: '业务系统实战',
    no: '02',
    date: '2026-12-28',
    desc: '八道最常见的业务系统题：信息流、秒杀与订票、用户系统、网站与 API、优惠券、评论、广告事件聚合、推荐系统。同一套六阶段走下来，但每道题的矛盾不同：写放大与读放大、库存与座位、身份正确性与低延迟、规则叠加与预算精确、层级回复与分页稳定、事件口径与顺序、排序与反馈回路。',
  },
  {
    key: 'infra',
    name: '存储与计算底座',
    no: '10',
    date: '2026-12-29',
    desc: '业务题跑通之后回头拆底座：MySQL 索引与事务、分库分表与一致性哈希、GFS、Bigtable、MapReduce、推特搜索、文档协同编辑。这一组回答「这些系统为什么长成这样」——把业务题里默认掉的存储、计算与检索前提摆到台面上。',
  },
  {
    key: 'realtime',
    name: '实时与多媒体',
    no: '17',
    date: '2026-12-30',
    desc: '约束换了一类：长连接、状态同步、流媒体与空间索引。聊天系统、实时对战、视频流与 LBS 四篇，写的是「在线」与「实时」带来的新问题——连接数怎么算、冲突怎么收敛、首帧怎么压、派单怎么不重。',
  },
  {
    key: 'ai',
    name: 'AI 平台与基础设施',
    no: '21',
    date: '2026-12-31',
    desc: '最后三篇是把系统设计迁移到模型侧：模型推理服务在延迟、吞吐与成本三角里怎么取舍，AI 网关怎么把多家厂商收敛成一套契约，Prompt Playground 怎么把 Prompt 与模型参数变成可灰度、可评测、可计费的工程资产。',
  },
];

/* [连续编号, 组, 组内号, 标题, slug] */
const TABLE = [
  [1, 'method', 1, '走进系统设计：方法论与作战手册', 'methodology-playbook'],
  [2, 'biz', 1, 'News Feed 信息流系统设计', 'news-feed'],
  [3, 'biz', 2, '秒杀系统与订票系统设计', 'flash-sale-booking'],
  [4, 'biz', 3, '用户系统设计：数据库与缓存', 'user-system'],
  [5, 'biz', 4, '网站系统、API 设计与短网址', 'site-api-short-url'],
  [6, 'biz', 5, '优惠券系统设计', 'coupon-system'],
  [7, 'biz', 6, '评论系统设计', 'comment-system'],
  [8, 'biz', 7, '数据密集型系统：广告事件聚合与监控', 'ad-event-pipeline'],
  [9, 'biz', 8, '推荐系统设计：信息流与商品推荐', 'recommendation-system'],
  [10, 'infra', 1, 'MySQL 索引与事务', 'mysql-index-transaction'],
  [11, 'infra', 2, '数据库扩展与一致性哈希', 'database-sharding'],
  [12, 'infra', 3, '分布式文件系统（GFS）', 'gfs'],
  [13, 'infra', 4, '分布式数据库 Bigtable', 'bigtable'],
  [14, 'infra', 5, '分布式计算 MapReduce', 'mapreduce'],
  [15, 'infra', 6, '推特搜索系统设计', 'twitter-search'],
  [16, 'infra', 7, '文档协同编辑系统设计', 'collaborative-editing'],
  [17, 'realtime', 1, '聊天系统设计', 'chat-system'],
  [18, 'realtime', 2, '实时对战系统设计：国际象棋', 'realtime-game'],
  [19, 'realtime', 3, '视频流系统设计', 'video-streaming'],
  [20, 'realtime', 4, '基于地理位置的信息系统（LBS）', 'lbs'],
  [21, 'ai', 1, '机器学习基础设施：模型推理服务', 'model-inference'],
  [22, 'ai', 2, 'AI 网关系统设计', 'ai-gateway'],
  [23, 'ai', 3, 'AI 产品：Prompt Playground', 'prompt-playground'],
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

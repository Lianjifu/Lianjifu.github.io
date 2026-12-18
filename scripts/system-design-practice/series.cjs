'use strict';
/* 「系统设计实战手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 二十五篇分为两类、五个主题分组；分组只作导航，不表示阅读前置关系：
 *   方法论      01–03   系统设计五步法（澄清边界、定主链路、拆解模块、攻克难点、估算规模）、不同业务场景的方法论选择、CAP 与 BASE
 *   业务系统    04–11   News Feed、秒杀与订票、用户系统、网站与 API、优惠券、评论、广告事件、推荐
 *   存储与计算  12–18   关系存储引擎、分库分表、GFS、Bigtable、MapReduce、搜索、协同编辑
 *   实时与多媒体 19–22  聊天、实时对战、视频流、LBS
 *   AI 平台     23–25   模型推理服务、AI 网关、Prompt Playground
 *
 * 每篇独立成篇：正文不写跨篇编号引用，也不放同系列链接；篇内小节从 1 重新编号。
 */

const SERIES = '系统设计实战手记';
const CAT = 'system-design-practice';

const GROUPS = [
  {
    key: 'method',
    name: '系统设计方法论',
    no: '01',
    date: '2026-12-27',
    desc: '三篇方法手册：五步法按澄清边界、定主链路、拆解模块、攻克难点、估算规模给出从陌生题目到可交付方案的设计顺序与可验收产出，场景方法论按边界建模、质量属性评审、容量性能、一致性与可靠性、演进组织、安全与 AI 风险给出不同业务场景的选择与组合，CAP 与 BASE 把分区取舍落成每类数据的档位、窗口与降级方向。每篇可以单独读完，不必先读其它篇。',
  },
  {
    key: 'biz',
    name: '业务系统设计',
    no: '04',
    date: '2026-12-28',
    desc: '八道业务系统设计题：信息流、秒杀与订票、用户系统、网站与 API、优惠券、评论、广告事件聚合、推荐系统。每篇从需求边界与容量账出发，给出架构、数据模型、关键取舍和失败兜底。',
  },
  {
    key: 'infra',
    name: '存储与计算系统',
    no: '12',
    date: '2026-12-29',
    desc: '七道存储与计算系统设计题：关系存储引擎、分库分表、分布式文件系统、列族存储、批处理框架、实时搜索与协同编辑。以真实系统作参照实现，问题按独立设计题展开。',
  },
  {
    key: 'realtime',
    name: '实时与多媒体',
    no: '19',
    date: '2026-12-30',
    desc: '四道实时系统设计题：聊天、国际象棋对战、视频流媒体与 LBS。约束落在长连接、状态同步、缓存键与空间索引上，每题各有自己的矛盾与失效形态。',
  },
  {
    key: 'ai',
    name: 'AI 平台与基础设施',
    no: '23',
    date: '2026-12-31',
    desc: '三道 AI 平台设计题：模型推理服务在显存、延迟与吞吐之间取舍，AI 网关把多家模型厂商收敛成一套契约，Prompt Playground 把提示词与模型参数做成可灰度、可评测、可计费的资产。',
  },
];

/* [连续编号, 组, 组内号, 标题, slug] */
const TABLE = [
  [1, 'method', 1, '五步做完一道陌生系统题', 'methodology-playbook'],
  [2, 'method', 2, '不同业务场景怎么选方法论', 'methodology-toolbox'],
  [3, 'method', 3, '用 CAP 与 BASE 定一致性档位', 'cap-and-base'],
  [4, 'biz', 1, '设计信息流的推拉系统', 'news-feed'],
  [5, 'biz', 2, '设计秒杀与订票系统', 'flash-sale-booking'],
  [6, 'biz', 3, '设计用户系统的鉴权与唯一性', 'user-system'],
  [7, 'biz', 4, '设计短链与开放 API 系统', 'site-api-short-url'],
  [8, 'biz', 5, '设计优惠券系统的核销与分摊', 'coupon-system'],
  [9, 'biz', 6, '设计评论系统的分页、计数与审核', 'comment-system'],
  [10, 'biz', 7, '设计广告事件系统的去重、窗口与对账', 'ad-event-pipeline'],
  [11, 'biz', 8, '设计推荐系统的召回、排序与反馈闭环', 'recommendation-system'],
  [12, 'infra', 1, '设计关系存储引擎的索引、事务与恢复', 'mysql-index-transaction'],
  [13, 'infra', 2, '设计订单分片系统的路由、迁移与一致性', 'database-sharding'],
  [14, 'infra', 3, '设计分布式文件系统的副本、租约与恢复', 'gfs'],
  [15, 'infra', 4, '设计列族存储系统的 LSM 与 Compaction', 'bigtable'],
  [16, 'infra', 5, '设计批处理框架的 Shuffle 与原子提交', 'mapreduce'],
  [17, 'infra', 6, '设计实时搜索系统的索引、扇出与排序', 'twitter-search'],
  [18, 'infra', 7, '设计协同编辑的合并、定序与离线恢复', 'collaborative-editing'],
  [19, 'realtime', 1, '设计聊天系统的可靠投递、序列与扩散', 'chat-system'],
  [20, 'realtime', 2, '设计棋类对战的权威状态、幂等与接管', 'realtime-game'],
  [21, 'realtime', 3, '设计视频流媒体的转码、切片与缓存分发', 'video-streaming'],
  [22, 'realtime', 4, '设计派单系统的空间索引与原子锁定', 'lbs'],
  [23, 'ai', 1, '设计模型推理服务的显存、批处理与缓存', 'model-inference'],
  [24, 'ai', 2, '设计 AI 网关的配额、隔离与计费对账', 'ai-gateway'],
  [25, 'ai', 3, '设计 Prompt 平台的版本、灰度与评测', 'prompt-playground'],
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

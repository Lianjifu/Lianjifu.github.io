'use strict';
/* 「DeepSeek Harness 源码剖析」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 六篇是一条自上而下的线：先看运行时内核提供哪几件事，再看这些机制怎么被
 * 装配起来、状态存在哪、循环怎么跑、能力怎么交出去，最后一篇把前五篇合起来
 * 动态走一遍。
 *
 * 源稿冻结在 docs/deepseek-harness-source/，正文改动直接改那里。
 */

const SERIES = 'DeepSeek Harness 源码剖析';
const CAT = 'deepseek-harness';

const CHAPTERS = [
  { no: '01', title: 'Cordis 内核与插件运行时', slug: 'cordis-kernel', date: '2026-12-10', source: '01-cordis-kernel' },
  { no: '02', title: '配置装配与运行时拓扑', slug: 'boot-composition', date: '2026-12-11', source: '02-boot-composition' },
  { no: '03', title: '会话日志与持久化', slug: 'session-log', date: '2026-12-12', source: '03-session-log' },
  { no: '04', title: 'Agent Loop 的 turn 与 step', slug: 'agent-loop', date: '2026-12-13', source: '04-agent-loop' },
  { no: '05', title: '工具管线与能力缝', slug: 'tool-pipeline', date: '2026-12-14', source: '05-tool-pipeline' },
  { no: '06', title: '一次请求走完全程', slug: 'runtime-walkthrough', date: '2026-12-15', source: '06-runtime-walkthrough' },
];

const byNo = {};
CHAPTERS.forEach((c) => {
  byNo[c.no] = c;
});

const dateOf = (no) => byNo[no].date;
const slugOf = (no) => 'deepseek-harness-' + byNo[no].no + '-' + byNo[no].slug;
const dirOf = (no) => dateOf(no).replace(/-/g, '/');
const urlOf = (no) => '/' + dirOf(no) + '/' + slugOf(no) + '/';
const fileOf = (no) => dirOf(no) + '/' + slugOf(no) + '/index.html';
const order = (no) => CHAPTERS.findIndex((c) => c.no === no) + 1;

module.exports = {
  SERIES,
  CAT,
  CHAPTERS,
  byNo,
  dateOf,
  slugOf,
  dirOf,
  urlOf,
  fileOf,
  order,
};

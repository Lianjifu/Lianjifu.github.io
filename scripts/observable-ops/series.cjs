'use strict';
/* 智能系统运维产品设计手记 · 专题总表。
 *
 * 三部分沿用站内大纲：业务流程 11 篇、功能逻辑 11 篇、参考资料 5 篇。
 * 篇号按阅读顺序连续 01–27；每篇的源稿文件名与既有 URL 的 slug 保持一致。
 */

const DATE = '2026-06-13';
const SERIES = '智能系统运维产品设计手记';
const CAT = 'observable-ops';

const CHAPTERS = [
  { no: '01', source: '01-01-product-overview', kicker: '业务 01 ·', title: '产品概述' },
  { no: '02', source: '01-02-topology', kicker: '业务 02 ·', title: '拓扑建模' },
  { no: '03', source: '01-03-data-fusion', kicker: '业务 03 ·', title: '数据融合' },
  { no: '04', source: '01-04-sensing', kicker: '业务 04 ·', title: '智能感知' },
  { no: '05', source: '01-05-cognitive-network', kicker: '业务 05 ·', title: '认知网络' },
  { no: '06', source: '01-06-fault-analysis', kicker: '业务 06 ·', title: '故障分析' },
  { no: '07', source: '01-07-root-cause', kicker: '业务 07 ·', title: '根因定位' },
  { no: '08', source: '01-08-impact-analysis', kicker: '业务 08 ·', title: '影响分析' },
  { no: '09', source: '01-09-decision', kicker: '业务 09 ·', title: '智能决策' },
  { no: '10', source: '01-10-auto-execution', kicker: '业务 10 ·', title: '自动执行' },
  { no: '11', source: '01-11-knowledge-evolution', kicker: '业务 11 ·', title: '知识演化' },
  { no: '12', source: '02-01-module-architecture', kicker: '模块 01 ·', title: '模块架构' },
  { no: '13', source: '02-02-topology', kicker: '模块 02 ·', title: '拓扑建模' },
  { no: '14', source: '02-03-data-fusion', kicker: '模块 03 ·', title: '数据融合' },
  { no: '15', source: '02-04-sensing', kicker: '模块 04 ·', title: '智能感知' },
  { no: '16', source: '02-05-cognitive-network', kicker: '模块 05 ·', title: '认知网络' },
  { no: '17', source: '02-06-fault-diagnosis', kicker: '模块 06 ·', title: '故障诊断' },
  { no: '18', source: '02-07-root-cause', kicker: '模块 07 ·', title: '根因分析' },
  { no: '19', source: '02-08-impact-analysis', kicker: '模块 08 ·', title: '影响分析' },
  { no: '20', source: '02-09-decision', kicker: '模块 09 ·', title: '智能决策' },
  { no: '21', source: '02-10-auto-execution', kicker: '模块 10 ·', title: '自动执行' },
  { no: '22', source: '02-11-knowledge-evolution', kicker: '模块 11 ·', title: '知识演化' },
  { no: '23', source: '03-01-foundation', kicker: '参考 01 ·', title: '基础理论' },
  { no: '24', source: '03-02-root-cause', kicker: '参考 02 ·', title: '根因推理' },
  { no: '25', source: '03-03-knowledge-graph', kicker: '参考 03 ·', title: '知识图谱' },
  { no: '26', source: '03-04-sre-agents', kicker: '参考 04 ·', title: 'SRE Agent' },
  { no: '27', source: '03-05-evaluation', kicker: '参考 05 ·', title: '评估框架' },
];

const byNo = Object.fromEntries(CHAPTERS.map((c) => [c.no, c]));

const dateOf = () => DATE;
const slugOf = (no) => 'observable-ops-' + byNo[no].source;
const urlOf = (no) => '/' + DATE.replace(/-/g, '/') + '/' + slugOf(no) + '/';
const labelOf = (no) => byNo[no].kicker + ' ' + byNo[no].title;

module.exports = { DATE, SERIES, CAT, CHAPTERS, byNo, dateOf, slugOf, urlOf, labelOf };

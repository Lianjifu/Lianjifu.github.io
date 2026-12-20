'use strict';
/* AI Agent 系统设计 · 专题总表。
 *
 * 博客篇号与总纲篇号的对应关系：
 *   源 22 客服 → 博客 03；源 23 问数 → 01；源 24 问答 → 02；源 25 营销 → 04；
 *   源 26 电商 → 05；源 27 供应链 → 11；源 28 文旅 → 06；源 29 运维 → 07；
 *   源 30 安全运营 → 08；源 31 合同审查 → 09；源 32 办公写作 → 10。
 *
 * 阅读顺序按博客篇号排；跨篇引用一律用 blogNo 与 title，
 * 不要出现总纲的篇号（总纲还在增补，篇号会漂移）。
 */

const DATE = '2026-11-26';
const SERIES = 'AI 智能体系统设计手记';
const CAT = 'agent-design';

const CHAPTERS = [  {
    no: '01',
    source: '23-text2sql',
    title: '设计问数 Agent 系统——把口径、权限与结果集变成执行约束',
    kicker: '第 1 篇：问数 Agent',
  },
  {
    no: '02',
    source: '24-rag',
    title: '设计问答 Agent 系统——让检索、重排与引用都能被验证',
    kicker: '第 2 篇：问答 Agent',
  },
  {
    no: '03',
    source: '22-customer-service',
    title: '设计客服 Agent 系统——从答疑到受控代办',
    kicker: '第 3 篇：客服 Agent',
  },
  {
    no: '04',
    source: '25-marketing',
    title: '设计营销 Agent 系统——从自然语言目标到可归因触达',
    kicker: '第 4 篇：营销 Agent',
  },
  {
    no: '05',
    source: '26-ecommerce',
    title: '设计电商 Agent 系统——导购、交易与售后的受控编排',
    kicker: '第 5 篇：电商 Agent',
  },
  {
    no: '06',
    source: '28-travel',
    title: '设计文旅 Agent 系统——行程、资源与动态重排',
    kicker: '第 6 篇：文旅 Agent',
  },
  {
    no: '07',
    source: '29-sre-ops',
    title: '设计运维 Agent 系统——从告警风暴到受控止血',
    kicker: '第 7 篇：运维 Agent',
  },
  {
    no: '08',
    source: '30-secops',
    title: '设计安全运营 Agent 系统——跨源取证与最小遏制',
    kicker: '第 8 篇：安全运营 Agent',
  },
  {
    no: '09',
    source: '31-contract-review',
    title: '设计合同审查 Agent 系统——逐条可判定的审查结论',
    kicker: '第 9 篇：合同审查 Agent',
  },
  {
    no: '10',
    source: '32-office-writing',
    title: '设计办公写作 Agent 系统——从素材到可核验的交付物',
    kicker: '第 10 篇：办公写作 Agent',
  },
  {
    no: '11',
    source: '27-supply-chain',
    title: '设计供应链 Agent 系统——预测、补货与履约的约束求解',
    kicker: '第 11 篇：供应链 Agent',
  },
  {
    no: '12',
    source: '36-digital-lawyer',
    date: '2026-12-01',
    title: '设计律师 Agent 系统——AI 跑流程，律师做判断',
    kicker: '第 12 篇：虚拟数字律师',
  },
  {
    no: '13',
    source: '37-digital-doctor',
    date: '2026-12-01',
    title: '设计医生 Agent 系统——分诊、用药与转诊的受控边界',
    kicker: '第 13 篇：虚拟数字医生',
  },
  {
    no: '14',
    source: '38-digital-shopping-guide',
    date: '2026-12-01',
    title: '设计导购 Agent 系统——跨品牌比较，不替用户成交',
    kicker: '第 14 篇：虚拟数字导购',
  },
  {
    no: '15',
    source: '39-digital-tour-guide',
    date: '2026-12-01',
    title: '设计导游 Agent 系统——史实可查，叙事随人而变',
    kicker: '第 15 篇：虚拟数字导游',
  },
  {
    no: '16',
    source: '40-digital-teacher',
    date: '2026-12-01',
    title: '设计教师 Agent 系统——把答案按住，把思考推回轨道',
    kicker: '第 16 篇：虚拟数字教师',
  },
  {
    no: '17',
    source: '41-digital-hr',
    date: '2026-12-01',
    title: '设计 HR Agent 系统——事务自动流转，重大决定交人',
    kicker: '第 17 篇：虚拟数字 HR',
  },
  {
    no: '18',
    source: '42-digital-finance',
    date: '2026-12-01',
    title: '设计财务 Agent 系统——规则裁决，AI 备料，人签字',
    kicker: '第 18 篇：虚拟数字财务',
  },
];

const byNo = Object.fromEntries(CHAPTERS.map((c) => [c.no, c]));

/* 每篇的发布日期：默认用系列日期，单独指定的按自己的来 */
const dateOf = (no) => byNo[no].date || DATE;

const urlOf = (no) => '/' + dateOf(no).replace(/-/g, '/') + '/' + slugOf(no) + '/';
const slugOf = (no) => 'agent-design-' + no + '-' + slugSuffix(byNo[no].source);

function slugSuffix(source) {
  return source.replace(/^\d+-/, '');
}

/* 篇号 → 站内链接的辅助函数，写进 plan 里做跨篇引用 */
function linkTo(no) {
  return '<a href="' + urlOf(no) + '">第 ' + no + ' 篇 · ' + byNo[no].title + '</a>';
}

module.exports = { DATE, SERIES, CAT, CHAPTERS, byNo, dateOf, urlOf, slugOf, linkTo };

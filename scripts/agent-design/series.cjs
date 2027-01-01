'use strict';
/* AI Agent 系统设计 · 专题总表。
 *
 * 博客篇号是阅读顺序，也是 URL 里的编号（agent-design-<篇号>-<slug>）。
 * 源稿文件名是早期从总纲冻结时留下的编号（22–42），仅作文件名使用，
 * 页面与正文里不出现总纲篇号。
 *
 * 第 01 篇是方法论总纲，源稿保留提纲的十七个章节标题，生成时不重编号
 * （numbering: 'source'），段数按 segments 校验；其余各篇是四段推演链。
 */

const DATE = '2026-11-26';
const SERIES = 'AI 智能体系统设计手记';
const CAT = 'agent-design';

const CHAPTERS = [
  {
    no: '01',
    source: '21-methodology',
    date: '2027-01-01',
    title: 'Agent 系统设计方法论——从业务场景到生产级智能系统',
    kicker: '第 1 篇：方法论',
    numbering: 'source',
    segments: 17,
  },
  {
    no: '02',
    source: '43-agent-architecture',
    date: '2027-01-01',
    title: 'Agent 系统通用架构与核心机制——从智能决策到受控执行',
    kicker: '第 2 篇：通用架构',
    numbering: 'source',
    segments: 27,
  },
  {
    no: '03',
    source: '44-agent-patterns',
    date: '2027-01-01',
    title: 'Agent 架构模式与技术选型——从任务特征到执行模式再到技术栈',
    kicker: '第 3 篇：架构模式与技术选型',
    numbering: 'source',
    segments: 10,
  },
  {
    no: '04',
    source: '23-text2sql',
    title: '设计问数 Agent 系统——把口径、权限与结果集变成执行约束',
    kicker: '第 4 篇：问数 Agent',
  },
  {
    no: '05',
    source: '24-rag',
    title: '设计问答 Agent 系统——让检索、重排与引用都能被验证',
    kicker: '第 5 篇：问答 Agent',
  },
  {
    no: '06',
    source: '22-customer-service',
    title: '设计客服 Agent 系统——从答疑到受控代办',
    kicker: '第 6 篇：客服 Agent',
  },
  {
    no: '07',
    source: '25-marketing',
    title: '设计营销 Agent 系统——从自然语言目标到可归因触达',
    kicker: '第 7 篇：营销 Agent',
  },
  {
    no: '08',
    source: '26-ecommerce',
    title: '设计电商 Agent 系统——导购、交易与售后的受控编排',
    kicker: '第 8 篇：电商 Agent',
  },
  {
    no: '09',
    source: '28-travel',
    title: '设计文旅 Agent 系统——行程、资源与动态重排',
    kicker: '第 9 篇：文旅 Agent',
  },
  {
    no: '10',
    source: '29-sre-ops',
    title: '设计运维 Agent 系统——从告警风暴到受控止血',
    kicker: '第 10 篇：运维 Agent',
  },
  {
    no: '11',
    source: '30-secops',
    title: '设计安全运营 Agent 系统——跨源取证与最小遏制',
    kicker: '第 11 篇：安全运营 Agent',
  },
  {
    no: '12',
    source: '31-contract-review',
    title: '设计合同审查 Agent 系统——逐条可判定的审查结论',
    kicker: '第 12 篇：合同审查 Agent',
  },
  {
    no: '13',
    source: '32-office-writing',
    title: '设计办公写作 Agent 系统——从素材到可核验的交付物',
    kicker: '第 13 篇：办公写作 Agent',
  },
  {
    no: '14',
    source: '27-supply-chain',
    title: '设计供应链 Agent 系统——预测、补货与履约的约束求解',
    kicker: '第 14 篇：供应链 Agent',
  },
  {
    no: '15',
    source: '36-digital-lawyer',
    date: '2026-12-01',
    title: '设计虚拟数字律师系统——AI 跑流程，律师做判断',
    kicker: '第 15 篇：虚拟数字律师',
  },
  {
    no: '16',
    source: '37-digital-doctor',
    date: '2026-12-01',
    title: '设计虚拟数字医生系统——分诊、用药与转诊的受控边界',
    kicker: '第 16 篇：虚拟数字医生',
  },
  {
    no: '17',
    source: '38-digital-shopping-guide',
    date: '2026-12-01',
    title: '设计虚拟数字导购系统——跨品牌比较，不替用户成交',
    kicker: '第 17 篇：虚拟数字导购',
  },
  {
    no: '18',
    source: '39-digital-tour-guide',
    date: '2026-12-01',
    title: '设计虚拟数字导游系统——史实可查，叙事随人而变',
    kicker: '第 18 篇：虚拟数字导游',
  },
  {
    no: '19',
    source: '40-digital-teacher',
    date: '2026-12-01',
    title: '设计虚拟数字教师系统——把答案按住，把思考推回轨道',
    kicker: '第 19 篇：虚拟数字教师',
  },
  {
    no: '20',
    source: '41-digital-hr',
    date: '2026-12-01',
    title: '设计虚拟数字 HR 系统——事务自动流转，重大决定交人',
    kicker: '第 20 篇：虚拟数字 HR',
  },
  {
    no: '21',
    source: '42-digital-finance',
    date: '2026-12-01',
    title: '设计虚拟数字财务系统——规则裁决，AI 备料，人签字',
    kicker: '第 21 篇：虚拟数字财务',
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

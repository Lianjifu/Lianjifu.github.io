'use strict';
/* 智能安全运营产品设计手记 · 专题总表。
 *
 * 三部分沿用站内大纲：业务流程 11 篇、功能逻辑 11 篇、参考资料 9 篇。
 * 篇号按阅读顺序连续 01–31；每篇的源稿文件名与既有 URL 的 slug 保持一致。
 */

const DATE = '2026-06-10';
const SERIES = '智能安全运营产品设计手记';
const CAT = 'observable-security';

const CHAPTERS = [
  { no: '01', source: '01-00-intro-brief', kicker: '业务 00 ·', title: '安全业务架构' },
  { no: '02', source: '01-01-data-fusion', kicker: '业务 01 ·', title: '安全数据融合' },
  { no: '03', source: '01-02-event-perception', kicker: '业务 02 ·', title: '多维事件感知' },
  { no: '04', source: '01-03-knowledge-network', kicker: '业务 03 ·', title: '威胁知识网络' },
  { no: '05', source: '01-04-event-analysis', kicker: '业务 04 ·', title: '智能事件研判' },
  { no: '06', source: '01-05-traceability', kicker: '业务 05 ·', title: '攻击链路溯源' },
  { no: '07', source: '01-06-impact-assessment', kicker: '业务 06 ·', title: '安全影响评估' },
  { no: '08', source: '01-07-response-disposal', kicker: '业务 07 ·', title: '自动响应处置' },
  { no: '09', source: '01-08-security-report', kicker: '业务 08 ·', title: '态势报告生成' },
  { no: '10', source: '01-09-knowledge-deposition', kicker: '业务 09 ·', title: '安全知识沉淀' },
  { no: '11', source: '01-10-security-assistant', kicker: '业务 10 ·', title: '安全智能助手' },
  { no: '12', source: '02-00-arch-overview', kicker: '模块 00 ·', title: '架构综述' },
  { no: '13', source: '02-01-data-fusion', kicker: '模块 01 ·', title: '数据融合逻辑' },
  { no: '14', source: '02-02-event-perception', kicker: '模块 02 ·', title: '事件感知逻辑' },
  { no: '15', source: '02-03-knowledge-network', kicker: '模块 03 ·', title: '知识网络逻辑' },
  { no: '16', source: '02-04-event-analysis', kicker: '模块 04 ·', title: '事件研判逻辑' },
  { no: '17', source: '02-05-attack-traceability', kicker: '模块 05 ·', title: '攻击溯源逻辑' },
  { no: '18', source: '02-06-impact-assessment', kicker: '模块 06 ·', title: '影响评估逻辑' },
  { no: '19', source: '02-07-response-disposal', kicker: '模块 07 ·', title: '响应处置逻辑' },
  { no: '20', source: '02-08-security-report', kicker: '模块 08 ·', title: '态势报告逻辑' },
  { no: '21', source: '02-09-knowledge-deposition', kicker: '模块 09 ·', title: '知识沉淀逻辑' },
  { no: '22', source: '02-10-security-assistant', kicker: '模块 10 ·', title: '安全助手逻辑' },
  { no: '23', source: '03-01-mitre-attack', kicker: '', title: 'MITRE ATT&CK 框架' },
  { no: '24', source: '03-02-killchain', kicker: '', title: '网络攻击杀伤链' },
  { no: '25', source: '03-03-security-products', kicker: '', title: '安全产品体系' },
  { no: '26', source: '03-04-market-analysis', kicker: '', title: '市场趋势与竞品' },
  { no: '27', source: '03-05-security-standards', kicker: '', title: '安全标准与合规' },
  { no: '28', source: '03-06-threat-intel', kicker: '', title: '威胁情报体系' },
  { no: '29', source: '03-07-red-team', kicker: '', title: '渗透测试与红队' },
  { no: '30', source: '03-08-soc-operations', kicker: '', title: 'SOC 运营体系' },
  { no: '31', source: '03-09-vuln-management', kicker: '', title: '漏洞管理体系' },
];

const byNo = Object.fromEntries(CHAPTERS.map((c) => [c.no, c]));

const dateOf = () => DATE;
const slugOf = (no) => 'observable-security-' + byNo[no].source;
const urlOf = (no) => '/' + DATE.replace(/-/g, '/') + '/' + slugOf(no) + '/';
const labelOf = (no) => (byNo[no].kicker ? byNo[no].kicker + ' ' + byNo[no].title : byNo[no].title);

module.exports = { DATE, SERIES, CAT, CHAPTERS, byNo, dateOf, slugOf, urlOf, labelOf };

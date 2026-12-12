'use strict';
/* 「企智搭 · 管理中枢产品设计手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 沿用「企智搭 · 数字伙伴产品设计手记」的两段结构：
 *   业务 01–11   业务流程：产品定位到多租户治理，这个平台是什么、给谁用、边界在哪里
 *   模块 12–22   功能逻辑：总体架构 + 十个业务域逐域拆解（一个域一篇）
 *
 * 模块段正好对着 QiZhiDaHubPlatform 仓库里的十个业务域：
 *   概览 / 模型资源 / 路由策略 / 流量管控 / 观测与成本 /
 *   安全合规 / 变更与审计 / 组织与账户 / 平台设置 / 运营支持
 *
 * 日期按批次给：同一批的篇目同一天发布，批次之间按天顺延。
 */

const SERIES = '企智搭 · 管理中枢产品设计手记';
const CAT = 'hub-platform';

const CHAPTERS = [
  /* ---- 第一段 · 业务流程 ---- */
  { no: '01', part: '业务', title: '管理中枢的定位', slug: 'product-positioning', date: '2026-12-23', source: '01-product-positioning' },
  { no: '02', part: '业务', title: '企业直连模型的失控', slug: 'uncontrolled-calls', date: '2026-12-23', source: '02-uncontrolled-calls' },
  { no: '03', part: '业务', title: '四类使用者与权限边界', slug: 'user-roles', date: '2026-12-23', source: '03-user-roles' },
  { no: '04', part: '业务', title: '租户与权限模型', slug: 'tenancy-and-rbac', date: '2026-12-23', source: '04-tenancy-and-rbac' },
  { no: '05', part: '业务', title: '一次接入的五个阶段', slug: 'onboarding-journey', date: '2026-12-23', source: '05-onboarding-journey' },
  { no: '06', part: '业务', title: '可控、可算、可审', slug: 'value-pillars', date: '2026-12-24', source: '06-value-pillars' },
  { no: '07', part: '业务', title: '能力接入与纳管', slug: 'capability-onboarding', date: '2026-12-24', source: '07-capability-onboarding' },
  { no: '08', part: '业务', title: '路由编排与流量管控', slug: 'routing-and-traffic', date: '2026-12-24', source: '08-routing-and-traffic' },
  { no: '09', part: '业务', title: '用量计费与成本出账', slug: 'usage-and-billing', date: '2026-12-24', source: '09-usage-and-billing' },
  { no: '10', part: '业务', title: '安全合规与内容治理', slug: 'security-and-compliance', date: '2026-12-25', source: '10-security-and-compliance' },
  { no: '11', part: '业务', title: '变更管控与审计追溯', slug: 'change-control-and-audit', date: '2026-12-25', source: '11-change-control-and-audit' },
  /* ---- 第二段 · 功能逻辑 ---- */
  { no: '12', part: '模块', title: '总体架构', slug: 'overall-architecture', date: '2026-12-25', source: '12-overall-architecture' },
  { no: '13', part: '模块', title: '模型资源', slug: 'catalog', date: '2026-12-26', source: '13-catalog' },
  { no: '14', part: '模块', title: '路由策略', slug: 'routing', date: '2026-12-26', source: '14-routing' },
  { no: '15', part: '模块', title: '流量管控', slug: 'traffic', date: '2026-12-26', source: '15-traffic' },
  { no: '16', part: '模块', title: '观测与成本', slug: 'observability', date: '2026-12-26', source: '16-observability' },
  { no: '17', part: '模块', title: '概览与告警', slug: 'overview-and-alerts', date: '2026-12-27', source: '17-overview-and-alerts' },
  { no: '18', part: '模块', title: '安全合规', slug: 'security', date: '2026-12-27', source: '18-security' },
  { no: '19', part: '模块', title: '变更与审计', slug: 'audit', date: '2026-12-27', source: '19-audit' },
  { no: '20', part: '模块', title: '组织与账户', slug: 'organization-and-account', date: '2026-12-27', source: '20-organization-and-account' },
  { no: '21', part: '模块', title: '平台设置', slug: 'platform-settings', date: '2026-12-27', source: '21-platform-settings' },
  { no: '22', part: '模块', title: '运营支持', slug: 'operations-support', date: '2026-12-27', source: '22-operations-support' },
];

const byNo = {};
CHAPTERS.forEach((c) => {
  byNo[c.no] = c;
});

const dateOf = (no) => byNo[no].date;
const slugOf = (no) => 'hub-' + byNo[no].no + '-' + byNo[no].slug;
const dirOf = (no) => dateOf(no).replace(/-/g, '/');
const urlOf = (no) => '/' + dirOf(no) + '/' + slugOf(no) + '/';
const fileOf = (no) => dirOf(no) + '/' + slugOf(no) + '/index.html';
/* 全局篇号：业务 01–11 / 模块 12–22 */
const order = (no) => CHAPTERS.findIndex((c) => c.no === no) + 1;
const partOf = (no) => byNo[no].part;
const listOf = (part) => CHAPTERS.filter((c) => c.part === part);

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
  partOf,
  listOf,
};

'use strict';
/* 「企智搭 · 数字伙伴产品设计手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 参照「智能运维可观测」专题（observable-ops）的三段结构：
 *   业务 01–13   业务流程
 *   模块 14–30   功能逻辑（模块 01 总体架构 + M01–M16 逐模块）
 *   参考 31–35   参考资料
 *
 * 日期按批次给：同一批的篇目同一天发布，批次之间按天顺延。
 */

const SERIES = '企智搭 · 数字伙伴产品设计手记';
const CAT = 'digital-partner';

const CHAPTERS = [
  /* ---- 第一段 · 业务流程 ---- */
  { no: '01', part: '业务', title: '产品定位', slug: 'product-positioning', date: '2026-12-02', source: '01-product-positioning' },
  { no: '02', part: '业务', title: '行业背景', slug: 'industry-background', date: '2026-12-02', source: '02-industry-background' },
  { no: '03', part: '业务', title: '目标用户画像', slug: 'user-personas', date: '2026-12-02', source: '03-user-personas' },
  { no: '04', part: '业务', title: '用户旅程与痛点链路', slug: 'user-journey', date: '2026-12-02', source: '04-user-journey' },
  { no: '05', part: '业务', title: '核心价值主张', slug: 'value-proposition', date: '2026-12-02', source: '05-value-proposition' },
  { no: '06', part: '业务', title: '岗位数字伙伴', slug: 'digital-partner', date: '2026-12-03', source: '06-digital-partner' },
  { no: '07', part: '业务', title: '场景化岗位设计', slug: 'scenario-driven-partner', date: '2026-12-03', source: '07-scenario-driven-partner' },
  { no: '08', part: '业务', title: '五中心能力供给', slug: 'capability-supply', date: '2026-12-03', source: '08-capability-supply' },
  { no: '09', part: '业务', title: '受控协同', slug: 'controlled-collaboration', date: '2026-12-03', source: '09-controlled-collaboration' },
  { no: '10', part: '业务', title: '确定性路径', slug: 'deterministic-workflow', date: '2026-12-04', source: '10-deterministic-workflow' },
  { no: '11', part: '业务', title: '信任治理', slug: 'trust-governance', date: '2026-12-04', source: '11-trust-governance' },
  { no: '12', part: '业务', title: '运营与成本', slug: 'operations-and-cost', date: '2026-12-04', source: '12-operations-and-cost' },
  { no: '13', part: '业务', title: '企业级平台底座', slug: 'enterprise-platform-foundation', date: '2026-12-04', source: '13-enterprise-platform-foundation' },
  /* ---- 第二段 · 功能逻辑 ---- */
  { no: '14', part: '模块', title: '总体架构', slug: 'overall-architecture', date: '2026-12-05', source: '14-overall-architecture' },
  { no: '15', part: '模块', title: '运营总览', slug: 'ops-overview', date: '2026-12-05', source: '15-ops-overview' },
  { no: '16', part: '模块', title: '专家协作', slug: 'expert-copilot', date: '2026-12-05', source: '16-expert-copilot' },
  { no: '17', part: '模块', title: '任务中心', slug: 'task-center', date: '2026-12-05', source: '17-task-center' },
  { no: '18', part: '模块', title: '工作区', slug: 'workspace', date: '2026-12-05', source: '18-workspace' },
  { no: '19', part: '模块', title: '数字伙伴', slug: 'partner-module', date: '2026-12-06', source: '19-partner-module' },
  { no: '20', part: '模块', title: '工作流程', slug: 'workflows', date: '2026-12-06', source: '20-workflows' },
  { no: '21', part: '模块', title: '模型服务', slug: 'model-service', date: '2026-12-06', source: '21-model-service' },
  { no: '22', part: '模块', title: '知识中心', slug: 'knowledge-center', date: '2026-12-06', source: '22-knowledge-center' },
  { no: '23', part: '模块', title: '技能中心', slug: 'skill-center', date: '2026-12-06', source: '23-skill-center' },
  { no: '24', part: '模块', title: '记忆中心', slug: 'memory-center', date: '2026-12-07', source: '24-memory-center' },
  { no: '25', part: '模块', title: '消息渠道', slug: 'message-channels', date: '2026-12-07', source: '25-message-channels' },
  { no: '26', part: '模块', title: '平台设置', slug: 'platform-settings', date: '2026-12-07', source: '26-platform-settings' },
  { no: '27', part: '模块', title: '访问控制', slug: 'access-control', date: '2026-12-07', source: '27-access-control' },
  { no: '28', part: '模块', title: '持续验证', slug: 'continuous-verification', date: '2026-12-08', source: '28-continuous-verification' },
  { no: '29', part: '模块', title: '审计中心', slug: 'audit-center', date: '2026-12-08', source: '29-audit-center' },
  { no: '30', part: '模块', title: '深度智能体编排', slug: 'deep-agent-orchestration', date: '2026-12-08', source: '30-deep-agent-orchestration' },
  /* ---- 第三段 · 参考资料 ---- */
  { no: '31', part: '参考', title: '数字员工理论', slug: 'digital-employee-theory', date: '2026-12-09', source: '31-digital-employee-theory' },
  { no: '32', part: '参考', title: '零信任决策模型', slug: 'zero-trust-decision', date: '2026-12-09', source: '32-zero-trust-decision' },
  { no: '33', part: '参考', title: '记忆与知识分层', slug: 'memory-and-knowledge', date: '2026-12-09', source: '33-memory-and-knowledge' },
  { no: '34', part: '参考', title: '确定性流程编排', slug: 'workflow-orchestration', date: '2026-12-09', source: '34-workflow-orchestration' },
  { no: '35', part: '参考', title: '评测与上岗治理', slug: 'evaluation-and-governance', date: '2026-12-09', source: '35-evaluation-and-governance' },
];

const byNo = {};
CHAPTERS.forEach((c) => {
  byNo[c.no] = c;
});

const dateOf = (no) => byNo[no].date;
const slugOf = (no) => 'partner-' + byNo[no].no + '-' + byNo[no].slug;
const dirOf = (no) => dateOf(no).replace(/-/g, '/');
const urlOf = (no) => '/' + dirOf(no) + '/' + slugOf(no) + '/';
const fileOf = (no) => dirOf(no) + '/' + slugOf(no) + '/index.html';
/* 全局篇号：业务 01–13 / 模块 14–30 / 参考 31–35 */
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

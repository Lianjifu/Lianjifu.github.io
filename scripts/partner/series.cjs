'use strict';
/* 「企智搭 · 数字伙伴产品设计手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 参照「智能运维可观测」专题（observable-ops）的三段结构：
 *   业务 01–11   业务流程
 *   模块 01–17   功能逻辑（模块 01 总体架构 + M01–M16 逐模块）
 *   参考 01–05   参考资料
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
  { no: '07', part: '业务', title: '五中心能力供给', slug: 'capability-supply', date: '2026-12-03', source: '07-capability-supply' },
  { no: '08', part: '业务', title: '受控协同', slug: 'controlled-collaboration', date: '2026-12-03', source: '08-controlled-collaboration' },
  { no: '09', part: '业务', title: '确定性路径', slug: 'deterministic-workflow', date: '2026-12-04', source: '09-deterministic-workflow' },
  { no: '10', part: '业务', title: '信任治理', slug: 'trust-governance', date: '2026-12-04', source: '10-trust-governance' },
  { no: '11', part: '业务', title: '运营与成本', slug: 'operations-and-cost', date: '2026-12-04', source: '11-operations-and-cost' },
  /* ---- 第二段 · 功能逻辑 ---- */
  { no: '12', part: '模块', title: '总体架构', slug: 'overall-architecture', date: '2026-12-05', source: '12-overall-architecture' },
  { no: '13', part: '模块', title: '运营总览', slug: 'ops-overview', date: '2026-12-05', source: '13-ops-overview' },
  { no: '14', part: '模块', title: '专家协作', slug: 'expert-copilot', date: '2026-12-05', source: '14-expert-copilot' },
  { no: '15', part: '模块', title: '任务中心', slug: 'task-center', date: '2026-12-05', source: '15-task-center' },
  { no: '16', part: '模块', title: '工作区', slug: 'workspace', date: '2026-12-05', source: '16-workspace' },
  { no: '17', part: '模块', title: '数字伙伴', slug: 'partner-module', date: '2026-12-06', source: '17-partner-module' },
  { no: '18', part: '模块', title: '工作流程', slug: 'workflows', date: '2026-12-06', source: '18-workflows' },
  { no: '19', part: '模块', title: '模型服务', slug: 'model-service', date: '2026-12-06', source: '19-model-service' },
  { no: '20', part: '模块', title: '知识中心', slug: 'knowledge-center', date: '2026-12-06', source: '20-knowledge-center' },
  { no: '21', part: '模块', title: '技能中心', slug: 'skill-center', date: '2026-12-06', source: '21-skill-center' },
  { no: '22', part: '模块', title: '记忆中心', slug: 'memory-center', date: '2026-12-07', source: '22-memory-center' },
  { no: '23', part: '模块', title: '消息渠道', slug: 'message-channels', date: '2026-12-07', source: '23-message-channels' },
  { no: '24', part: '模块', title: '平台设置', slug: 'platform-settings', date: '2026-12-07', source: '24-platform-settings' },
  { no: '25', part: '模块', title: '访问控制', slug: 'access-control', date: '2026-12-07', source: '25-access-control' },
  { no: '26', part: '模块', title: '持续验证', slug: 'continuous-verification', date: '2026-12-08', source: '26-continuous-verification' },
  { no: '27', part: '模块', title: '审计中心', slug: 'audit-center', date: '2026-12-08', source: '27-audit-center' },
  { no: '28', part: '模块', title: '深度智能体编排', slug: 'deep-agent-orchestration', date: '2026-12-08', source: '28-deep-agent-orchestration' },
  /* ---- 第三段 · 参考资料 ---- */
  { no: '29', part: '参考', title: '数字员工理论', slug: 'digital-employee-theory', date: '2026-12-09', source: '29-digital-employee-theory' },
  { no: '30', part: '参考', title: '零信任决策模型', slug: 'zero-trust-decision', date: '2026-12-09', source: '30-zero-trust-decision' },
  { no: '31', part: '参考', title: '记忆与知识分层', slug: 'memory-and-knowledge', date: '2026-12-09', source: '31-memory-and-knowledge' },
  { no: '32', part: '参考', title: '确定性流程编排', slug: 'workflow-orchestration', date: '2026-12-09', source: '32-workflow-orchestration' },
  { no: '33', part: '参考', title: '评测与上岗治理', slug: 'evaluation-and-governance', date: '2026-12-09', source: '33-evaluation-and-governance' },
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
/* 段内序号：业务 01–11 / 模块 01–17 / 参考 01–05 */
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

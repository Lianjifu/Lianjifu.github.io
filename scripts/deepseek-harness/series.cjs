'use strict';
/* 「DeepSeek Harness 源码剖析」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 分两辑：
 *   第一辑 01–06  骨架：内核、装配、状态、循环、工具，一次请求走完全程
 *   第二辑 07–18  能力面：模型、执行、人、外部、派生、编排、时间、上下文、
 *                     产物、存储、触达、回看
 *
 * 源稿冻结在 docs/deepseek-harness-source/，正文改动直接改那里。
 * 每篇对上游源码的引用由 scripts/deepseek-harness/check-refs.cjs 核对。
 */

const SERIES = 'DeepSeek Harness 源码剖析';
const CAT = 'deepseek-harness';

/* 第一辑：骨架 */
const CHAPTERS = [
  { no: '01', title: 'Cordis 内核与插件运行时', slug: 'cordis-kernel', date: '2026-12-10', source: '01-cordis-kernel' },
  { no: '02', title: '配置装配与运行时拓扑', slug: 'boot-composition', date: '2026-12-11', source: '02-boot-composition' },
  { no: '03', title: '会话日志与持久化', slug: 'session-log', date: '2026-12-12', source: '03-session-log' },
  { no: '04', title: 'Agent Loop 的 turn 与 step', slug: 'agent-loop', date: '2026-12-13', source: '04-agent-loop' },
  { no: '05', title: '工具管线与能力缝', slug: 'tool-pipeline', date: '2026-12-14', source: '05-tool-pipeline' },
  { no: '06', title: '一次请求走完全程', slug: 'runtime-walkthrough', date: '2026-12-15', source: '06-runtime-walkthrough' },
];

/* 第二辑：能力面 */
const CHAPTERS_2 = [
  { no: '07', title: '模型接入层：一次请求怎么发出去', slug: 'llm-adapter', date: '2026-12-16', source: '07-llm-adapter' },
  { no: '08', title: '沙箱与执行边界', slug: 'sandbox', date: '2026-12-17', source: '08-sandbox' },
  { no: '09', title: '权限、审批与交互回合', slug: 'approval-interaction', date: '2026-12-18', source: '09-approval-interaction' },
  { no: '10', title: '外部能力怎么接进来', slug: 'capability-inbound', date: '2026-12-19', source: '10-capability-inbound' },
  { no: '11', title: '子智能体与跨进程委派', slug: 'subagent', date: '2026-12-20', source: '11-subagent' },
  { no: '12', title: '编排与脚本化', slug: 'orchestration', date: '2026-12-21', source: '12-orchestration' },
  { no: '13', title: '长任务、调度与目标', slug: 'long-running', date: '2026-12-22', source: '13-long-running' },
  { no: '14', title: '上下文预算：注入、计量与压缩', slug: 'context-budget', date: '2026-12-23', source: '14-context-budget' },
  { no: '15', title: '工作区、变更与交付物', slug: 'workspace-deliverables', date: '2026-12-24', source: '15-workspace-deliverables' },
  { no: '16', title: '持久化的另一半：存储与后端', slug: 'persistence-backends', date: '2026-12-25', source: '16-persistence-backends' },
  { no: '17', title: '前端、网关与信任边界', slug: 'frontend-gateway', date: '2026-12-26', source: '17-frontend-gateway' },
  { no: '18', title: '会话检索与反馈', slug: 'session-query', date: '2026-12-27', source: '18-session-query' },
];

CHAPTERS.push(...CHAPTERS_2);

/* 两辑的分界：第一辑收在「一次请求走完全程」 */
const PART_1 = ['01', '06'];
const PART_2 = ['07', '18'];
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
const listOf = (part) => {
  const [from, to] = part === 1 ? PART_1 : PART_2;
  return CHAPTERS.filter((c) => c.no >= from && c.no <= to);
};
const partOf = (no) => (Number(no) <= 6 ? 1 : 2);

module.exports = {
  SERIES,
  CAT,
  CHAPTERS,
  CHAPTERS_2,
  PART_1,
  PART_2,
  byNo,
  dateOf,
  slugOf,
  dirOf,
  urlOf,
  fileOf,
  order,
  listOf,
  partOf,
};

'use strict';
/* 「DeepSeek Harness 源码手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 分四辑，一条从「有哪些东西」到「一次调用怎么走」再到「调用之外留下什么」
 * 最后到「这些东西的类型怎么保证」的学习线：
 *   第一辑 01–06  骨架：运行时有哪些对象，它们怎么组成
 *   第二辑 07–13  一次请求的一生：模型、执行、人、外部、派生、编排、时间
 *   第三辑 14–18  请求之外：上下文、产物、存储、触达、回看
 *   第四辑 19–23  类型：契约怎么生成、怎么定义词汇、怎么被保管、
 *                     怎么被装载，以及一次调用怎么走完
 *
 * 源稿冻结在 docs/deepseek-harness-source/，正文改动直接改那里。
 * 每篇对上游源码的引用由 scripts/deepseek-harness/check-refs.cjs 核对。
 */

const SERIES = 'DeepSeek Harness 源码手记';
const CAT = 'deepseek-harness';

/* 第一辑：骨架 */
const CHAPTERS = [
  { no: '01', title: '插件内核与上下文代理', slug: 'cordis-kernel', date: '2026-12-10', source: '01-cordis-kernel' },
  { no: '02', title: '配置装配与运行时拓扑', slug: 'boot-composition', date: '2026-12-11', source: '02-boot-composition' },
  { no: '03', title: '会话日志与事件流', slug: 'session-log', date: '2026-12-12', source: '03-session-log' },
  { no: '04', title: '智能体循环的回合与步骤', slug: 'agent-loop', date: '2026-12-13', source: '04-agent-loop' },
  { no: '05', title: '工具调用与能力边界', slug: 'tool-pipeline', date: '2026-12-14', source: '05-tool-pipeline' },
  { no: '06', title: '一次请求的完整链路', slug: 'runtime-walkthrough', date: '2026-12-15', source: '06-runtime-walkthrough' },
];

/* 第二辑：能力面 */
const CHAPTERS_2 = [
  { no: '07', title: '模型接入与流式协议', slug: 'llm-adapter', date: '2026-12-16', source: '07-llm-adapter' },
  { no: '08', title: '沙箱与执行边界', slug: 'sandbox', date: '2026-12-17', source: '08-sandbox' },
  { no: '09', title: '权限审批与交互回合', slug: 'approval-interaction', date: '2026-12-18', source: '09-approval-interaction' },
  { no: '10', title: '外部能力接入', slug: 'capability-inbound', date: '2026-12-19', source: '10-capability-inbound' },
  { no: '11', title: '子智能体与跨进程委派', slug: 'subagent', date: '2026-12-20', source: '11-subagent' },
  { no: '12', title: '编排与脚本化', slug: 'orchestration', date: '2026-12-21', source: '12-orchestration' },
  { no: '13', title: '长任务、调度与目标', slug: 'long-running', date: '2026-12-22', source: '13-long-running' },
  { no: '14', title: '上下文预算与压缩', slug: 'context-budget', date: '2026-12-23', source: '14-context-budget' },
  { no: '15', title: '工作区、变更与交付物', slug: 'workspace-deliverables', date: '2026-12-24', source: '15-workspace-deliverables' },
  { no: '16', title: '存储与后端', slug: 'persistence-backends', date: '2026-12-25', source: '16-persistence-backends' },
  { no: '17', title: '前端网关与信任边界', slug: 'frontend-gateway', date: '2026-12-26', source: '17-frontend-gateway' },
  { no: '18', title: '会话检索与反馈', slug: 'session-query', date: '2026-12-27', source: '18-session-query' },
];

/* 第三辑：类型 */
const CHAPTERS_3 = [
  { no: '19', title: '类型系统与代码生成', slug: 'typert-codegen', date: '2026-12-28', source: '19-typert-codegen' },
  { no: '20', title: '契约层的词汇表', slug: 'typert-protocol', date: '2026-12-29', source: '20-typert-protocol' },
  { no: '21', title: '注册表：生成物的运行时户口本', slug: 'typert-registry', date: '2026-12-30', source: '21-typert-registry' },
  { no: '22', title: '装载器：产物怎么被收养', slug: 'typert-loader', date: '2026-12-31', source: '22-typert-loader' },
  { no: '23', title: '一次远程调用的九道闸门', slug: 'remote-call', date: '2027-01-01', source: '23-remote-call' },
];

CHAPTERS.push(...CHAPTERS_2, ...CHAPTERS_3);

/* 三辑的分界：第一辑收在「一次请求走完整条链路」，第二辑收在「会话检索与反馈」 */
const PART_1 = ['01', '06'];
const PART_2 = ['07', '13'];
const PART_3 = ['14', '18'];
const PART_4 = ['19', '23'];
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
const PARTS = [PART_1, PART_2, PART_3, PART_4];
const listOf = (part) => {
  const [from, to] = PARTS[part - 1];
  return CHAPTERS.filter((c) => c.no >= from && c.no <= to);
};
const partOf = (no) => {
  const n = Number(no);
  if (n <= 6) return 1;
  if (n <= 13) return 2;
  if (n <= 18) return 3;
  return 4;
};

module.exports = {
  SERIES,
  CAT,
  CHAPTERS,
  CHAPTERS_2,
  CHAPTERS_3,
  PART_1,
  PART_2,
  PART_3,
  PART_4,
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

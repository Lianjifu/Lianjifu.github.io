'use strict';
/* 「企智搭 · 智能中台产品设计手记」专题总表：博客篇号 ↔ 标题 ↔ URL ↔ 发布日期。
 *
 * 沿用「智能运维可观测」专题（observable-ops）的三段结构：
 *   业务 01–11   产品模块设计：这个模块为什么这样设计、边界在哪、不管什么
 *   模块 12–30   功能具体实现：这段能力在代码里由哪些表、端点、类兑现
 *   参考 31–41   方法论与理论基础
 *
 * 业务篇与模块篇是同一批能力的两层视角，刻意不一一对应：
 * 业务篇按用户心智切，模块篇按代码边界切，两者是 1:N 映射。
 */

const SERIES = '企智搭 · 智能中台产品设计手记';
const CAT = 'agent-platform';

const CHAPTERS = [
  /* ---- 第一段 · 产品模块设计 ---- */
  { no: '01', part: '业务', title: '模块地图与边界划分', slug: 'module-map', date: '2026-12-10', source: '01-module-map' },
  { no: '02', part: '业务', title: '身份与组织模型', slug: 'identity-organization', date: '2026-12-10', source: '02-identity-organization' },
  { no: '03', part: '业务', title: '能力供给模型', slug: 'capability-supply', date: '2026-12-10', source: '03-capability-supply' },
  { no: '04', part: '业务', title: '对话体验模型', slug: 'conversation-experience', date: '2026-12-10', source: '04-conversation-experience' },
  { no: '05', part: '业务', title: '上下文供给模型', slug: 'context-supply', date: '2026-12-11', source: '05-context-supply' },
  { no: '06', part: '业务', title: '执行模型设计', slug: 'execution-model', date: '2026-12-11', source: '06-execution-model' },
  { no: '07', part: '业务', title: '多智能体协同模型', slug: 'multi-agent-model', date: '2026-12-11', source: '07-multi-agent-model' },
  { no: '08', part: '业务', title: '治理与成本模型', slug: 'governance-cost', date: '2026-12-12', source: '08-governance-cost' },
  { no: '09', part: '业务', title: '质量模型设计', slug: 'quality-model', date: '2026-12-12', source: '09-quality-model' },
  { no: '10', part: '业务', title: '运营模型设计', slug: 'operations-model', date: '2026-12-12', source: '10-operations-model' },
  { no: '11', part: '业务', title: '场景化智能体创建', slug: 'scenario-driven-agent', date: '2026-12-12', source: '11-scenario-driven-agent' },
  /* ---- 第二段 · 功能具体实现 ---- */
  { no: '12', part: '模块', title: '工程骨架与组合根', slug: 'engineering-skeleton', date: '2026-12-13', source: '12-engineering-skeleton' },
  { no: '13', part: '模块', title: '身份链路实现', slug: 'identity-implementation', date: '2026-12-13', source: '13-identity-implementation' },
  { no: '14', part: '模块', title: '模型接入实现', slug: 'model-implementation', date: '2026-12-13', source: '14-model-implementation' },
  { no: '15', part: '模块', title: '智能体工厂实现', slug: 'agent-factory-implementation', date: '2026-12-14', source: '15-agent-factory-implementation' },
  { no: '16', part: '模块', title: '会话与轮次编排实现', slug: 'turn-orchestration', date: '2026-12-14', source: '16-turn-orchestration' },
  { no: '17', part: '模块', title: 'Agent Loop 与工具回路', slug: 'agent-loop', date: '2026-12-14', source: '17-agent-loop' },
  { no: '18', part: '模块', title: 'SSE 流式协议', slug: 'sse-protocol', date: '2026-12-15', source: '18-sse-protocol' },
  { no: '19', part: '模块', title: '多智能体委派实现', slug: 'delegation-implementation', date: '2026-12-15', source: '19-delegation-implementation' },
  { no: '20', part: '模块', title: '工具注册与执行实现', slug: 'tool-implementation', date: '2026-12-15', source: '20-tool-implementation' },
  { no: '21', part: '模块', title: '技能与沙箱实现', slug: 'skill-sandbox', date: '2026-12-16', source: '21-skill-sandbox' },
  { no: '22', part: '模块', title: '知识库与召回实现', slug: 'knowledge-implementation', date: '2026-12-16', source: '22-knowledge-implementation' },
  { no: '23', part: '模块', title: '记忆分层实现', slug: 'memory-implementation', date: '2026-12-16', source: '23-memory-implementation' },
  { no: '24', part: '模块', title: '工作流引擎实现', slug: 'workflow-engine', date: '2026-12-17', source: '24-workflow-engine' },
  { no: '25', part: '模块', title: '渠道接入实现', slug: 'channel-implementation', date: '2026-12-17', source: '25-channel-implementation' },
  { no: '26', part: '模块', title: '治理实现', slug: 'governance-implementation', date: '2026-12-17', source: '26-governance-implementation' },
  { no: '27', part: '模块', title: '可观测实现', slug: 'observability-implementation', date: '2026-12-18', source: '27-observability-implementation' },
  { no: '28', part: '模块', title: '评测与自进化实现', slug: 'evaluation-implementation', date: '2026-12-18', source: '28-evaluation-implementation' },
  { no: '29', part: '模块', title: '平台设置与前端工作台', slug: 'platform-frontend', date: '2026-12-18', source: '29-platform-frontend' },
  { no: '30', part: '模块', title: '扩展点与插件化实现', slug: 'extension-pluginization', date: '2026-12-18', source: '30-extension-pluginization' },
  /* ---- 第三段 · 方法论与理论基础 ---- */
  { no: '31', part: '参考', title: '模块化单体与六边形分层', slug: 'modular-monolith', date: '2026-12-19', source: '31-modular-monolith' },
  { no: '32', part: '参考', title: 'Agent 运行时与工具调用协议', slug: 'agent-runtime-protocol', date: '2026-12-19', source: '32-agent-runtime-protocol' },
  { no: '33', part: '参考', title: '流式契约设计', slug: 'streaming-contract', date: '2026-12-19', source: '33-streaming-contract' },
  { no: '34', part: '参考', title: '多智能体委派模式', slug: 'delegation-patterns', date: '2026-12-20', source: '34-delegation-patterns' },
  { no: '35', part: '参考', title: 'RAG 与长期记忆分层', slug: 'rag-memory-layers', date: '2026-12-20', source: '35-rag-memory-layers' },
  { no: '36', part: '参考', title: '沙箱与零信任执行', slug: 'sandbox-zero-trust', date: '2026-12-20', source: '36-sandbox-zero-trust' },
  { no: '37', part: '参考', title: '评测与回归基线', slug: 'evaluation-baseline', date: '2026-12-21', source: '37-evaluation-baseline' },
  { no: '38', part: '参考', title: '平台工程化', slug: 'platform-engineering', date: '2026-12-21', source: '38-platform-engineering' },
  { no: '39', part: '参考', title: '智能体 Harness 与可插拔执行内核', slug: 'agent-harness', date: '2026-12-21', source: '39-agent-harness' },
  { no: '40', part: '参考', title: '事件驱动 Agent OS 与长任务平台', slug: 'event-driven-agent-os', date: '2026-12-21', source: '40-event-driven-agent-os' },
  { no: '41', part: '参考', title: '数算分离与多租户高并发高可用', slug: 'separated-multi-tenant', date: '2026-12-22', source: '41-separated-multi-tenant' },
];

const byNo = {};
CHAPTERS.forEach((c) => {
  byNo[c.no] = c;
});

const dateOf = (no) => byNo[no].date;
const slugOf = (no) => 'platform-' + byNo[no].no + '-' + byNo[no].slug;
const dirOf = (no) => dateOf(no).replace(/-/g, '/');
const urlOf = (no) => '/' + dirOf(no) + '/' + slugOf(no) + '/';
const fileOf = (no) => dirOf(no) + '/' + slugOf(no) + '/index.html';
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

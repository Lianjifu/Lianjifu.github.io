'use strict';
/* 全站十二个专题的名称、顺序与一句话简介：唯一事实源。
 *
 * 这一份清单决定三处必须一致的界面：
 *   1. 首页「十一条路径，持续探索」专题卡
 *   2. 每页右上角的博客面板
 *   3. 归档页的品类链接与「探索其他专题」
 *
 * 名称与顺序一旦改动，三个地方要一起改；改这里，再跑
 *   node scripts/partner/integrate.cjs
 *   node scripts/agent-platform/integrate.cjs
 *   node scripts/system-design-practice/integrate.cjs
 * 即可把全站对齐。
 */

const SERIES = [
  { cat: 'observable-security', name: '智能安全运营产品设计手记',     short: '感知、研判与响应',            dot: 'amber' },
  { cat: 'observable-ops',      name: '智能系统运维产品设计手记',     short: '故障诊断与自动化执行',        dot: 'teal' },
  { cat: 'openclaw',            name: 'OpenClaw 源码手记',           short: '个人 AI 网关的完整链路',      dot: 'rose' },
  { cat: 'claude-code',         name: 'Claude Code 源码手记',        short: 'Agent 源码与运行机制',        dot: 'blue' },
  { cat: 'deepseek-harness',    name: 'DeepSeek Harness 源码手记',   short: '从插件内核拆到跨进程契约',    dot: 'rust' },
  { cat: 'hub-platform',       name: '企智搭 · 管理中枢产品设计手记', short: '企业级 AI 网关的治理控制面',  dot: 'gold' },
  { cat: 'digital-partner',     name: '企智搭 · 数字伙伴产品设计手记', short: '企业级数字员工平台的岗位化设计', dot: 'clay' },
  { cat: 'agent-platform',      name: '企智搭 · 智能中台产品设计手记', short: '企业级智能体中台的工程化实现', dot: 'moss' },
  { cat: 'ai-agent',            name: 'AI 编程工程实践手记',         short: '从个人交付到数字员工平台',   dot: 'violet' },
  { cat: 'agent-design',        name: 'AI 智能体系统设计手记',       short: '十八类 Agent 的系统设计',    dot: 'slate' },
  { cat: 'system-design',       name: '软件系统设计笔记',             short: '架构基础、DDD、AI 时代与微服务', dot: 'indigo' },
  { cat: 'system-design-practice', name: '系统设计实战手记',           short: '二十五道系统设计题，从需求走到兜底', dot: 'cyan' },
];

const byCat = {};
SERIES.forEach((s) => {
  byCat[s.cat] = s;
});

/* 博客面板的十二个入口，顺序与上面一致 */
const panelGrid = () =>
  SERIES.map(
    (s) =>
      `                <a href="/categories/${s.cat}/"
                  ><span class="series-dot ${s.dot}"></span
                  ><span
                    ><strong>${s.name}</strong
                    ><small>${s.short}</small></span
                  ></a
                >`
  ).join('\n');

/* 归档页与搜索索引里的专题顺序串 */
const namesInOrder = () => SERIES.map((s) => s.name).join('、');

/* 专题总数与中文写法：归档页的「十大专题」和「10 个专题」都从这里取，
 * 避免各专题的 integrate 脚本各写死一个数字、谁最后跑谁说了算。 */
const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const CN_NUM_2 = ['十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];
const TOPIC_COUNT = SERIES.length;
const TOPIC_COUNT_CN =
  TOPIC_COUNT <= 10
    ? TOPIC_COUNT === 10
      ? '十'
      : CN_NUM[TOPIC_COUNT]
    : TOPIC_COUNT <= 20
      ? CN_NUM_2[TOPIC_COUNT - 10]
      : String(TOPIC_COUNT);

module.exports = {
  SERIES,
  byCat,
  panelGrid,
  namesInOrder,
  TOPIC_COUNT,
  TOPIC_COUNT_CN,
};

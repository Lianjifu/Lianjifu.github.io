'use strict';
/* 为《Agent OS 能力组织与架构设计》生成五张插图。
 * 排版口径与站内其它 agent-os 插图一致：900 宽、靛蓝主色、标题在顶。
 * 框宽按实测文字宽度算，保证文字不出框。
 */
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, '../../images/system-design');

const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";
const INK = '#1f2328';
const BODY = '#3d4450';
const MUTED = '#6b7280';
const LINE = '#c9cdd4';
const ACC = '#6f79d4';
const ACC_DEEP = '#4b56b8';
const SOFT = '#eef2fb';
const PANEL = '#f1f2fb';
const GREY = '#f7f7f4';
const WARN = '#b45309';

const charWidth = (ch, size) => {
  const c = ch.codePointAt(0);
  if (c >= 0x2e80) return size;
  if (ch === ' ') return size * 0.3;
  if (/[A-Z]/.test(ch)) return size * 0.66;
  if (/[iljt.,:;'|!()[\]]/.test(ch)) return size * 0.3;
  if (/[mwMW]/.test(ch)) return size * 0.86;
  return size * 0.56;
};
const tw = (s, size) => [...s].reduce((w, ch) => w + charWidth(ch, size), 0);

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

class Svg {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.parts = [];
  }
  raw(s) {
    this.parts.push(s);
    return this;
  }
  rect(x, y, w, h, o = {}) {
    const s = Object.assign({ fill: '#ffffff', stroke: LINE, sw: 1.2, rx: 4, dash: '' }, o);
    this.parts.push(
      '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + s.rx +
        '" fill="' + s.fill + '" stroke="' + s.stroke + '" stroke-width="' + s.sw + '"' +
        (s.dash ? ' stroke-dasharray="' + s.dash + '"' : '') + '/>'
    );
    return this;
  }
  text(x, y, str, o = {}) {
    const s = Object.assign({ size: 12, fill: BODY, anchor: 'start', weight: 400 }, o);
    this.parts.push(
      '<text x="' + x + '" y="' + y + '" font-family="' + FONT + '" font-size="' + s.size +
        '" fill="' + s.fill + '" text-anchor="' + s.anchor + '" font-weight="' + s.weight + '">' +
        esc(str) + '</text>'
    );
    return this;
  }
  /* 一个方框 + 框内若干行文字。行距 18，首行基线按 check-svg 的规则落位。 */
  box(x, y, w, h, lines, o = {}) {
    const s = Object.assign({ size: 12, weight: 600, color: INK, fill: '#ffffff', stroke: LINE, sw: 1.2, rx: 4, pad: 10, gap: 6, anchor: 'start' }, o);
    this.rect(x, y, w, h, { fill: s.fill, stroke: s.stroke, sw: s.sw, rx: s.rx });
    const arr = Array.isArray(lines) ? lines : [lines];
    let baseline = y + s.pad + s.size * 0.8;
    arr.forEach((ln) => {
      const tx = s.anchor === 'middle' ? x + w / 2 : s.anchor === 'end' ? x + w - s.pad : x + s.pad;
      this.text(tx, baseline, ln, { size: s.size, weight: s.weight, fill: s.color, anchor: s.anchor });
      baseline += s.size + s.gap;
    });
    return this;
  }
  line(x1, y1, x2, y2, o = {}) {
    const s = Object.assign({ color: MUTED, sw: 1.2, dash: '', marker: 'ar' }, o);
    this.parts.push(
      '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + s.color +
        '" stroke-width="' + s.sw + '"' + (s.dash ? ' stroke-dasharray="' + s.dash + '"' : '') +
        ' marker-end="url(#' + s.marker + ')"/>'
    );
    return this;
  }
  /* 竖直箭头：从 (x,y1) 到 (x,y2)，箭头在下方 */
  vline(x, y1, y2, o = {}) {
    return this.line(x, y1, x, y2, o);
  }
  defs() {
    return (
      '<defs>' +
      '<marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="' + MUTED + '"/></marker>' +
      '<marker id="arb" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="' + ACC + '"/></marker>' +
      '</defs>'
    );
  }
  render() {
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + this.w + ' ' + this.h +
      '" width="' + this.w + '" height="' + this.h + '" role="img">' + this.defs() +
      '<rect width="' + this.w + '" height="' + this.h + '" fill="#ffffff"/>' +
      this.parts.join('') + '</svg>\n'
    );
  }
}

const title = (s, t) => s.text(450, 28, t, { size: 16, fill: INK, anchor: 'middle', weight: 600 });

/* ---------- 1. 能力分层 ---------- */
function layers() {
  const s = new Svg(900, 700);
  title(s, 'Agent OS 的能力分层：六层纵向能力与六类横向机制');
  const layerDefs = [
    ['智能体层', ['Agent 定义', 'Agent 注册', 'Agent 版本', 'Agent 生命周期']],
    ['执行层', ['Agent Runtime', '推理循环', '执行环境', '资源配额']],
    ['编排层', ['Workflow Engine', '任务调度', '状态机', '检查点与恢复']],
    ['工具层', ['Tool Registry', 'Tool Executor', '协议适配', '参数校验']],
    ['上下文层', ['上下文组装', '裁剪与压缩', 'Token 预算', '隔离与缓存']],
    ['记忆知识层', ['工作记忆', '情景记忆', '语义记忆', '程序性记忆', '知识检索与引用']],
  ];
  const labelX = 24;
  const labelW = 116;
  const modX = 152;
  const modMaxW = 556;
  const bandX = 736;
  const bandW = 140;
  let y = 52;
  const rowH = 74;
  layerDefs.forEach(([name, mods]) => {
    s.box(labelX, y, labelW, rowH, [name], {
      size: 12.5, weight: 600, fill: SOFT, stroke: ACC, color: ACC_DEEP, anchor: 'middle', pad: 12,
    });
    const gap = 10;
    const per = Math.min(mods.length, 4);
    const cellW = (modMaxW - gap * (per - 1)) / per;
    mods.forEach((m, i) => {
      const col = i % 4;
      const row = Math.floor(i / 4);
      const cx = modX + col * (cellW + gap);
      const cy = y + row * 34;
      s.box(cx, cy, cellW, 30, [m], { size: 10.5, weight: 400, color: BODY, fill: '#ffffff', stroke: LINE, pad: 8 });
    });
    y += rowH + 10;
  });
  /* 右侧横向机制竖带 */
  s.rect(bandX, 52, bandW, 6 * 84 - 10, { fill: GREY, stroke: '#d5d8e2', rx: 6 });
  s.text(bandX + bandW / 2, 74, '横向支撑机制', { size: 11, fill: INK, anchor: 'middle', weight: 600 });
  const mech = ['多 Agent 协作', '会话与任务', '事件总线与产物', '安全与策略', '可观测与评估', '成本与配额'];
  mech.forEach((m, i) => {
    s.text(bandX + bandW / 2, 104 + i * 26, m, { size: 10.5, fill: BODY, anchor: 'middle' });
  });
  s.text(bandX + bandW / 2, 104 + 6 * 26 + 4, '贯穿全部六层', { size: 10, fill: MUTED, anchor: 'middle' });
  /* 底部说明 */
  const ny = 52 + 6 * 84 + 6;
  s.rect(24, ny, 852, 74, { fill: PANEL, stroke: ACC, sw: 1.2, dash: '6 4', rx: 4 });
  s.text(40, ny + 22, '纵向六层按「能力离业务意图有多远」切：智能体层贴着业务意图，记忆知识层贴着数据。', {
    size: 11, fill: BODY,
  });
  s.text(40, ny + 42, '横向六类机制切的是另一根轴——一次任务穿过六层时它们每层都要用一次，因此不占层位。', {
    size: 11, fill: MUTED,
  });
  s.text(40, ny + 62, '读图时别把两条切分线混在一起：一横一纵，各答一个问题。', { size: 10.5, fill: MUTED });
  return s.render();
}

/* ---------- 2. 能力主链 ---------- */
function chain() {
  const s = new Svg(900, 700);
  title(s, 'Agent OS 的能力主链：七步推进，每步由哪层能力承接');
  const steps = [
    ['受理与鉴权', '接入层', '越权访问'],
    ['上下文组装', '上下文层', '上下文超预算、信息稀释'],
    ['推理与计划', '智能体层', '计划漂移、目标误解'],
    ['工具调用', '工具层与执行层', '重复副作用、参数不合法'],
    ['结果验收', '编排层', '把模型结论当成业务事实'],
    ['记忆与知识沉淀', '记忆知识层', '把噪声当经验写进去'],
    ['交付与留痕', '运行与治理层', '结论不可复现'],
  ];
  const boxX = 34;
  const boxW = 176;
  const boxH = 50;
  const capX = 238;
  const capW = 216;
  const failX = 476;
  const failW = 388;
  let y = 58;
  steps.forEach(([name, layer, fail], i) => {
    s.box(boxX, y, boxW, boxH, [name], { size: 12.5, weight: 600, fill: SOFT, stroke: ACC, color: ACC_DEEP });
    s.text(boxX - 8, y + 30, String(i + 1), { size: 13, fill: MUTED, anchor: 'end', weight: 600 });
    s.text(capX, y + 20, '承接能力层', { size: 10, fill: MUTED });
    s.text(capX, y + 38, layer, { size: 12, fill: INK, weight: 600 });
    s.text(failX, y + 20, '这一步最常见的失效形态', { size: 10, fill: MUTED });
    s.text(failX, y + 38, fail, { size: 12, fill: WARN });
    if (i < steps.length - 1) {
      s.vline(boxX + boxW / 2, y + boxH + 2, y + boxH + 22, { marker: 'ar' });
    }
    y += boxH + 24;
  });
  /* 底部横切说明 */
  const ny = y + 2;
  s.rect(24, ny, 852, 54, { fill: GREY, stroke: '#d5d8e2', rx: 4 });
  s.text(40, ny + 22, '横切这条主链的是三件事：状态持久化、动作授权、执行留痕。', { size: 11.5, fill: INK, weight: 600 });
  s.text(40, ny + 42, '任何一步失效，先查这三项——它们覆盖了「状态在哪、动作是否被允许、做过什么」这三类问题。', {
    size: 11, fill: BODY,
  });
  return s.render();
}

/* ---------- 3. 六条设计原则 ---------- */
function principles() {
  const s = new Svg(900, 640);
  title(s, 'Agent OS 的六条设计原则：每一对被切开的两侧，各对应一种失效形态');
  const rows = [
    ['能力与实现分离', '能力声明', '执行实现', '换执行器要改定义'],
    ['定义与运行分离', '配置定义', '运行实例', '改配置影响在途任务'],
    ['控制与执行分离', '决策控制', '动作执行', '模型想调就能调'],
    ['状态与计算分离', '持久状态', '执行计算', '重启即丢进度'],
    ['能力与权限分离', '能力清单', '执行授权', '有工具就能动数据'],
    ['标准化与可组合', '统一协议', '自由组合', '每接一种新实现改一遍调用方'],
  ];
  const nameX = 24;
  const nameW = 150;
  const sideX = 186;
  const sideW = 250;
  const failX = 452;
  const failW = 424;
  const headY = 52;
  s.text(sideX + 8, headY, '被切开的两侧', { size: 11, fill: MUTED });
  s.text(failX + 8, headY, '合在一起的失效形态', { size: 11, fill: MUTED });
  let y = 64;
  const rowH = 76;
  rows.forEach(([name, left, right, fail]) => {
    s.box(nameX, y, nameW, rowH, [name], { size: 12.5, weight: 600, fill: SOFT, stroke: ACC, color: ACC_DEEP });
    const half = (sideW - 16) / 2;
    s.box(sideX, y, half, rowH, [left], { size: 11.5, weight: 400, color: BODY, fill: '#ffffff', stroke: LINE });
    s.box(sideX + half + 16, y, half, rowH, [right], { size: 11.5, weight: 400, color: BODY, fill: '#ffffff', stroke: LINE });
    s.text(sideX + half + 8, y + rowH / 2 + 4, '↔', { size: 12, fill: MUTED, anchor: 'middle' });
    s.box(failX, y, failW, rowH, [fail], { size: 11.5, weight: 400, color: WARN, fill: '#fdf6ec', stroke: '#e8d5b0' });
    y += rowH + 8;
  });
  const ny = y + 4;
  s.rect(24, ny, 852, 40, { fill: PANEL, stroke: ACC, sw: 1.2, dash: '6 4', rx: 4 });
  s.text(40, ny + 25, '六条原则指向同一个目的：让「换掉一个实现」不牵动其他能力。实现可以换，定义、协议与状态归属保持不变。', {
    size: 11.5, fill: BODY,
  });
  return s.render();
}

/* ---------- 4. Agent 生命周期 ---------- */
function lifecycle() {
  const s = new Svg(900, 720);
  title(s, 'Agent 的生命周期状态机：七个状态、三道门槛与两段不可逆边界');
  const states = [
    ['Draft', '配置齐全', '编辑定义'],
    ['Validate', '工具与模型可用、权限合规', '静态检查与修正'],
    ['Testing', '功能、安全、效果三项评测通过', '跑评测集'],
    ['Published', '评审签字并冻结快照', '发布版本'],
    ['Active', '有任务接入', '创建运行实例'],
    ['Deprecated', '入口关闭', '存量实例收尾与迁移'],
    ['Archived', '无在途任务', '只读查询历史'],
  ];
  const gateX = 24;
  const gateW = 232;
  const stX = 274;
  const stW = 190;
  const actX = 482;
  const actW = 394;
  const headY = 50;
  s.text(gateX + 6, headY, '进入该状态前的门槛', { size: 11, fill: MUTED });
  s.text(stX + 6, headY, '状态', { size: 11, fill: MUTED });
  s.text(actX + 6, headY, '该状态下允许的动作', { size: 11, fill: MUTED });
  let y = 62;
  const rowH = 68;
  states.forEach(([name, gate, act], i) => {
    s.box(gateX, y, gateW, rowH, [gate], { size: 11, weight: 400, color: BODY, fill: GREY, stroke: '#d5d8e2' });
    s.box(stX, y, stW, rowH, [name], { size: 13, weight: 600, fill: SOFT, stroke: ACC, color: ACC_DEEP });
    s.box(actX, y, actW, rowH, [act], { size: 11, weight: 400, color: BODY, fill: '#ffffff', stroke: LINE });
    if (i < states.length - 1) {
      s.vline(stX + stW / 2, y + rowH + 2, y + rowH + 16, { marker: 'ar' });
    }
    y += rowH + 18;
  });
  /* 可逆与不可逆的边界标注 */
  const revY = 62 + 3 * 86 - 8;
  s.text(stX + stW + 12, revY, '◀ 可回退：退回上一状态改配置', { size: 10.5, fill: MUTED });
  const irrY = 62 + 4 * 86 - 8;
  s.text(stX + stW + 12, irrY, '▶ 不可回退：改配置要走新版本', { size: 10.5, fill: MUTED });
  const ny = y + 4;
  s.rect(24, ny, 852, 44, { fill: GREY, stroke: '#d5d8e2', rx: 4 });
  s.text(40, ny + 19, '每次状态转换都写入一条审计记录：谁在什么时候，把哪个版本推到了哪个状态。', {
    size: 11.5, fill: INK, weight: 600,
  });
  s.text(40, ny + 36, '三个最容易出事的地方：跳过测试直接发布、停用时忘了处理在途任务、归档时连版本快照一起删掉。', {
    size: 11, fill: BODY,
  });
  return s.render();
}

/* ---------- 5. 整体架构 ---------- */
function architecture() {
  const s = new Svg(900, 700);
  title(s, 'Agent OS 的整体架构：五层分层与贯穿全层的治理约束');
  const layersDef = [
    ['应用接入层', ['业务应用', 'Agent API', 'SDK', '用户交互']],
    ['Agent 能力管理层', ['Agent Registry', 'Workflow Registry', 'Tool Registry', 'Model Registry', 'Memory Service', 'Knowledge Service']],
    ['Agent 运行与编排层', ['Agent Runtime', 'Workflow Engine', 'Multi-Agent Orchestrator', 'Tool Executor']],
    ['共享上下文与状态层', ['Context Engineering', 'Session Service', 'Task Service', 'Event Bus', 'Artifact Service', 'State Store']],
    ['基础设施与治理层', ['LLM Gateway', 'Sandbox', 'Security', 'Observability', 'Evaluation', 'Storage']],
  ];
  const labelX = 24;
  const labelW = 150;
  const modX = 186;
  const modMaxW = 500;
  const bandX = 712;
  const bandW = 164;
  let y = 52;
  layersDef.forEach(([name, mods], li) => {
    const rowH = 84;
    s.box(labelX, y, labelW, rowH, [name], {
      size: 12.5, weight: 600, fill: SOFT, stroke: ACC, color: ACC_DEEP, anchor: 'middle', pad: 12,
    });
    const gap = 10;
    const per = 3;
    const cellW = (modMaxW - gap * (per - 1)) / per;
    mods.forEach((m, i) => {
      const col = i % per;
      const row = Math.floor(i / per);
      const cx = modX + col * (cellW + gap);
      const cy = y + row * 36;
      s.box(cx, cy, cellW, 32, [m], { size: 10.5, weight: 400, color: BODY, fill: '#ffffff', stroke: LINE, pad: 8 });
    });
    if (li < layersDef.length - 1) {
      s.vline(labelX + labelW / 2, y + rowH + 2, y + rowH + 14, { marker: 'ar' });
    }
    y += rowH + 14;
  });
  /* 右侧治理竖带 */
  const bandTop = 52;
  const bandH = y - 52 - 14;
  s.rect(bandX, bandTop, bandW, bandH, { fill: PANEL, stroke: ACC, sw: 1.2, dash: '6 4', rx: 6 });
  s.text(bandX + bandW / 2, bandTop + 24, '每一层都要经过', { size: 11, fill: INK, anchor: 'middle', weight: 600 });
  ['安全', '观测', '成本'].forEach((m, i) => {
    s.text(bandX + bandW / 2, bandTop + 52 + i * 26, m, { size: 11.5, fill: BODY, anchor: 'middle' });
  });
  s.text(bandX + bandW / 2, bandTop + 52 + 3 * 26 + 6, '不占层位', { size: 10.5, fill: MUTED, anchor: 'middle' });
  /* 底部三条口径 */
  const ny = y + 4;
  s.rect(24, ny, 852, 74, { fill: GREY, stroke: '#d5d8e2', rx: 4 });
  s.text(40, ny + 21, '能力管理层放的是「有哪些能力」，运行编排层放的是「能力怎么跑」，共享状态层放的是「信息怎么传、状态存哪」。', {
    size: 11.5, fill: INK, weight: 600,
  });
  s.text(40, ny + 41, '层的判据是「谁依赖谁」，不是「谁更像谁」：箭头方向只能自上而下，基础设施与治理层被所有层调用，自己不依赖上面任何一层。', {
    size: 11, fill: BODY,
  });
  s.text(40, ny + 60, '唯一的反向箭头是查询：授权服务要查主体、观测要收指标，但它们不控制业务层。', { size: 11, fill: MUTED });
  return s.render();
}

/* ---------- 6. 四种协作模式 ---------- */
function collabModes() {
  const s = new Svg(900, 600);
  title(s, '四种协作模式：协作结构是已知的，还是需要现场生成的');
  const panels = [
    { name: '主从式', en: 'Supervisor', mode: 'supervisor',
      use: '目标明确，但该拆成几块、每块交给谁，要主 Agent 看完需求才知道',
      cost: '主 Agent 的判断成为单点：它判错，整棵子树都跟着错' },
    { name: '流水线', en: 'Pipeline', mode: 'pipeline',
      use: '每个阶段的输入输出确定，流程可以事先用工作流固化',
      cost: '灵活性低：定义之外的情况只能失败或绕开' },
    { name: '并行协作', en: 'Parallel', mode: 'parallel',
      use: '子任务彼此独立，串行只是浪费时间',
      cost: '合流语义必须写进定义：全成功、任一成功还是收齐再判' },
    { name: '群组协作', en: 'Group', mode: 'group',
      use: '结构无法预先确定，需要多轮讨论才能收敛',
      cost: '必须显式约束轮次、预算与终止条件，否则讨论不会自己结束' },
  ];
  const pw = 414;
  const ph = 246;
  panels.forEach((p, i) => {
    const px = 24 + (i % 2) * 438;
    const py = 52 + Math.floor(i / 2) * 262;
    s.rect(px, py, pw, ph, { fill: '#ffffff', stroke: LINE, sw: 1.4, rx: 6 });
    s.text(px + 16, py + 24, p.name, { size: 12.5, fill: INK, weight: 600 });
    s.text(px + 16, py + 42, p.en, { size: 10, fill: MUTED });
    const top = py + 56;
    if (p.mode === 'supervisor') {
      s.box(px + 162, top, 90, 32, ['主 Agent'], { size: 10, weight: 600, color: ACC_DEEP, fill: SOFT, stroke: ACC, pad: 8 });
      const kids = ['研究', '分析', '汇总'];
      kids.forEach((k, j) => {
        const kx = px + 22 + j * 136;
        s.box(kx, top + 86, 96, 30, [k], { size: 10, weight: 400, color: BODY, fill: '#ffffff', stroke: LINE, pad: 8 });
        s.line(px + 207, top + 34, kx + 48, top + 84, { color: ACC });
      });
      s.line(px + 22 + 2 * 136 + 48, top + 84, px + 207, top + 34, { color: MUTED, dash: '4 3' });
    } else if (p.mode === 'pipeline') {
      const names = ['研究', '分析', '评审', '成稿'];
      names.forEach((n, j) => {
        const nx = px + 14 + j * 99;
        s.box(nx, top + 22, 88, 32, [n], { size: 10, weight: 400, color: BODY, fill: '#ffffff', stroke: LINE, pad: 8 });
        if (j < names.length - 1) s.line(nx + 90, top + 38, nx + 97, top + 38, { color: ACC });
      });
    } else if (p.mode === 'parallel') {
      const names = ['维度 A', '维度 B', '维度 C'];
      names.forEach((n, j) => {
        const nx = px + 22 + j * 128;
        s.box(nx, top, 104, 30, [n], { size: 10, weight: 400, color: BODY, fill: '#ffffff', stroke: LINE, pad: 8 });
        s.line(nx + 52, top + 32, px + 207, top + 82, { color: ACC });
      });
      s.box(px + 152, top + 84, 110, 32, ['汇总'], { size: 10, weight: 600, color: ACC_DEEP, fill: SOFT, stroke: ACC, pad: 8 });
    } else {
      const top1 = { x: px + 164, y: top, w: 86, h: 32, t: '主持' };
      const bl = { x: px + 26, y: top + 88, w: 96, h: 32, t: '专家甲' };
      const br = { x: px + 292, y: top + 88, w: 96, h: 32, t: '专家乙' };
      [top1, bl, br].forEach((b) => s.box(b.x, b.y, b.w, b.h, [b.t], { size: 10, weight: 400, color: BODY, fill: '#ffffff', stroke: LINE, pad: 8 }));
      s.line(top1.x + 43, top1.y + 32, bl.x + 48, bl.y, { color: ACC });
      s.line(top1.x + 43, top1.y + 32, br.x + 48, br.y, { color: ACC });
      s.line(bl.x + 96, bl.y + 16, br.x, br.y + 16, { color: MUTED, dash: '4 3', marker: '' });
    }
    s.text(px + 16, py + ph - 44, '适用', { size: 9.5, fill: MUTED });
    s.text(px + 52, py + ph - 44, p.use, { size: 10, fill: BODY });
    s.text(px + 16, py + ph - 24, '代价', { size: 9.5, fill: MUTED });
    s.text(px + 52, py + ph - 24, p.cost, { size: 10, fill: WARN });
  });
  s.rect(24, 566, 852, 34, { fill: GREY, stroke: '#d5d8e2', rx: 4 });
  s.text(40, 588, '两种典型误用：拿流水线去做主从式该做的事（条件判断被固化成必做），或拿主从式去做流水线该做的事（每次都重新决策固定步骤）。', {
    size: 10.5, fill: BODY,
  });
  return s.render();
}

/* ---------- 7. 能力复用的四种粒度 ---------- */
function reuse() {
  const s = new Svg(900, 500);
  title(s, '能力复用的四种粒度：粒度越粗，省事越多，也越难改');
  const cols = [
    { x: 142, w: 130, name: '承载的东西' },
    { x: 280, w: 168, name: '复用方式' },
    { x: 456, w: 196, name: '代价' },
    { x: 660, w: 216, name: '最常见的误用' },
  ];
  cols.forEach((c) => s.text(c.x + 8, 54, c.name, { size: 10.5, fill: MUTED }));
  const rows = [
    { grain: '工具复用', cells: [
      ['一件事'],
      ['注册一条定义，', '别处引用标识'],
      ['只覆盖单步；', '三步流程要注册三个工具'],
      ['用它承载三步流程，', '顺序逻辑散落各处']] },
    { grain: '工作流复用', cells: [
      ['一整段确定步骤'],
      ['封装成可调用的', '子工作流'],
      ['灵活性低，定义外的', '情况只能失败或绕开'],
      ['用它承载一次性的', '单步动作']] },
    { grain: 'Agent 复用', cells: [
      ['一段专业判断'],
      ['注册到平台，', '按任务协议委派'],
      ['能力边界模糊，', '委派方理解偏了就反复试错'],
      ['用它承载一个纯查询动作，', '每次都付一次推理成本']] },
    { grain: '基础服务复用', cells: [
      ['机制本身'],
      ['独立服务，', '调用方不感知实现'],
      ['契约变更要动', '所有调用方'],
      ['把实现细节泄进调用方，', '替换就变成一次迁移']] },
  ];
  let y = 68;
  const rowH = 78;
  rows.forEach((r, i) => {
    s.box(24, y, 110, rowH, [r.grain], {
      size: 12, weight: 600, color: ACC_DEEP, fill: SOFT, stroke: ACC, anchor: 'middle', pad: 30,
    });
    cols.forEach((c, ci) => {
      const lines = r.cells[ci];
      const color = ci === 3 ? WARN : ci === 0 ? INK : BODY;
      const weight = ci === 0 ? 600 : 400;
      lines.forEach((ln, li) => {
        s.text(c.x + 8, y + 28 + li * 21, ln, { size: 10.5, fill: color, weight: weight });
      });
    });
    if (i < rows.length - 1) s.line(140, y + rowH, 876, y + rowH, { color: '#e8eaef', marker: '', sw: 1 });
    y += rowH + 8;
  });
  s.rect(24, y + 4, 852, 62, { fill: GREY, stroke: '#d5d8e2', rx: 4 });
  s.text(40, y + 26, '粒度选错的两种形态：用细粒度承载粗粒度的工作（顺序逻辑散落各处），用粗粒度承载细粒度的工作（每次都付一次推理与调度成本）。', {
    size: 11, fill: INK, weight: 600,
  });
  s.text(40, y + 46, '四种不是替代关系，一套成熟的平台四种都有；真正要判的是「新能力该落在哪一档」。', { size: 10.5, fill: BODY });
  return s.render();
}

const figs = {
  'agent-os-cap-layers.svg': layers(),
  'agent-os-cap-chain.svg': chain(),
  'agent-os-cap-principles.svg': principles(),
  'agent-os-cap-lifecycle.svg': lifecycle(),
  'agent-os-cap-architecture.svg': architecture(),
  'agent-os-cap-collab-modes.svg': collabModes(),
  'agent-os-cap-reuse.svg': reuse(),
};

Object.keys(figs).forEach((name) => {
  fs.writeFileSync(path.join(OUT, name), figs[name]);
  console.log('生成 images/system-design/' + name);
});

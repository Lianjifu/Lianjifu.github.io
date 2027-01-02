'use strict';
/* 通用图示渲染库：把声明式的图示清单画成 SVG。
 *
 * 图示用清单描述，脚本负责排版：文字宽度按汉字全宽、字母数字半宽估算，
 * 自动折行、算框宽，避免「字比框长」。生成后由各专题的 check-svg 复核几何。
 *
 * 八种图型：
 *   layers    分层架构：若干层，每层一个层名 + 若干模块
 *   pipeline  分段链路：若干段，每段一个段名 + 若干节点，段与段之间有箭头
 *   io        输入 → 处理 → 输出：三段式，标出模块边界
 *   flow      线性流程：竖排节点与箭头，用于判定与执行步骤
 *   tree      判定树：根节点 → 分支 → 叶子
 *   matrix    对比矩阵：首列为维度名，其余列为比较对象
 *   timeline  时间预算轴：若干时刻，各带一句说明
 *   quad      四象限：四个领域各带若干条目
 *
 * 配色由 setPalette 切换：ops 是智能系统运维专题的青绿，security 是智能安全运营
 * 专题的赭黄，about 是关于我页的紫。
 */

const fs = require('fs');
const path = require('path');

/* ---------- 配色 ---------- */

const PALETTES = {
  ops: {
    ink: '#1f2328',
    body: '#3d4450',
    muted: '#6b7280',
    line: '#cfd2d6',
    accent: '#3b8f86',
    accentDeep: '#286e69',
    accentSoft: '#eaf4f2',
    accentLine: '#c7deda',
    warn: '#b45309',
    warnSoft: '#fdf6ec',
    warnLine: '#e8d5b0',
    paper: '#ffffff',
  },
  security: {
    ink: '#1f2328',
    body: '#3d4450',
    muted: '#6b7280',
    line: '#cfd2d6',
    accent: '#97743c',
    accentDeep: '#7a5c2b',
    accentSoft: '#faf4e8',
    accentLine: '#e6d5b3',
    warn: '#b45309',
    warnSoft: '#fdf6ec',
    warnLine: '#e8d5b0',
    paper: '#ffffff',
  },
  about: {
    ink: '#1f2328',
    body: '#3d4450',
    muted: '#6b7280',
    line: '#cfd2d6',
    accent: '#6f79d4',
    accentDeep: '#4b56b8',
    accentSoft: '#f1f2fb',
    accentLine: '#d7daf0',
    warn: '#b45309',
    warnSoft: '#fdf6ec',
    warnLine: '#e8d5b0',
    paper: '#ffffff',
  },
};

let C = PALETTES.ops;
function setPalette(name) {
  C = PALETTES[name] || PALETTES.ops;
}

const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

/* ---------- 文字宽度估算 ---------- */

const charWidth = (ch, size) => {
  const c = ch.codePointAt(0);
  if (c >= 0x2e80) return size;
  if (ch === ' ') return size * 0.3;
  if (/[A-Z]/.test(ch)) return size * 0.66;
  if (/[iljt.,:;'|!()\[\]]/.test(ch)) return size * 0.3;
  if (/[mwMW]/.test(ch)) return size * 0.86;
  return size * 0.56;
};
const textWidth = (s, size) => [...s].reduce((w, ch) => w + charWidth(ch, size), 0);

/* 按宽度折行：汉字逐字断，西文按词断 */
function wrap(text, maxWidth, size) {
  const tokens = [];
  let buf = '';
  for (const ch of String(text)) {
    if (charWidth(ch, size) === size) {
      if (buf) {
        tokens.push(buf);
        buf = '';
      }
      tokens.push(ch);
    } else if (ch === ' ') {
      if (buf) {
        tokens.push(buf);
        buf = '';
      }
      tokens.push(' ');
    } else {
      buf += ch;
    }
  }
  if (buf) tokens.push(buf);

  const lines = [];
  let line = '';
  for (const tk of tokens) {
    const candidate = line + tk;
    if (line && textWidth(candidate, size) > maxWidth) {
      lines.push(line.trimEnd());
      line = tk === ' ' ? '' : tk;
    } else {
      line = candidate;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines.length ? lines : [''];
}

/* ---------- SVG 基元 ---------- */

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const n = (v) => Math.round(v * 10) / 10;

function rect(x, y, w, h, opts = {}) {
  const s = Object.assign({ fill: C.paper, stroke: C.line, sw: 1.2, rx: 9 }, opts);
  return (
    '<rect x="' + n(x) + '" y="' + n(y) + '" width="' + n(w) + '" height="' + n(h) +
    '" rx="' + s.rx + '" fill="' + s.fill + '" stroke="' + s.stroke + '" stroke-width="' + s.sw + '"/>'
  );
}

function text(x, y, str, opts = {}) {
  const s = Object.assign({ size: 13, fill: C.body, weight: 400, anchor: 'start' }, opts);
  return (
    '<text x="' + n(x) + '" y="' + n(y) + '" font-family="' + FONT + '" font-size="' + s.size +
    '" fill="' + s.fill + '" text-anchor="' + s.anchor + '" font-weight="' + s.weight + '">' +
    esc(str) +
    '</text>'
  );
}

/* 一个方框 + 其中的多行文字。
 * 文字基线按 check-svg 的规则排：首行基线 >= 框顶 + 2 + 0.85×字号，
 * 末行基线 <= 框底 - 2 - 0.2×字号。 */
function box(x, y, w, h, lines, opts = {}) {
  const s = Object.assign({ size: 13, weight: 600, fill: C.ink, color: C.ink, pad: 12, stroke: C.line, sw: 1.2 }, opts);
  const out = [rect(x, y, w, h, { fill: s.fill, stroke: s.stroke, sw: s.sw })];
  const lh = 18;
  let baseline = y + s.pad * 0.8 + s.size * 0.8;
  lines.forEach((ln) => {
    out.push(text(x + s.pad, baseline, ln, { size: s.size, weight: s.weight, fill: s.color }));
    baseline += lh;
  });
  return out.join('');
}

function arrow(x1, y1, x2, y2, opts = {}) {
  const s = Object.assign({ color: C.muted, sw: 1.4, label: '', labelSize: 11.5 }, opts);
  const out = [
    '<line x1="' + n(x1) + '" y1="' + n(y1) + '" x2="' + n(x2) + '" y2="' + n(y2) +
      '" stroke="' + s.color + '" stroke-width="' + s.sw + '" marker-end="url(#ar)"/>',
  ];
  if (s.label) {
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const above = y2 >= y1;
    out.push(
      text(mx, above ? my - 6 : my + 14, s.label, {
        size: s.labelSize,
        fill: C.muted,
        anchor: 'middle',
      })
    );
  }
  return out.join('');
}

const DEFS = () =>
  '<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" ' +
  'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="' + C.muted + '"/></marker></defs>';

const BACKGROUND = (w, h) => '<rect width="' + n(w) + '" height="' + n(h) + '" fill="' + C.paper + '"/>';

function header(title, subtitle, w) {
  const out = [text(w / 2, 26, title, { size: 16, weight: 600, fill: C.ink, anchor: 'middle' })];
  if (subtitle) {
    out.push(text(w / 2, 46, subtitle, { size: 12, weight: 400, fill: C.muted, anchor: 'middle' }));
  }
  return out.join('');
}

/* ---------- 图型 ---------- */

/* 分层架构：每层一行，左边层名，右边模块 */
function renderLayers(f) {
  const W = 760;
  const pad = 24;
  const labelW = 132;
  const gap = 16;
  const itemGap = 12;
  const rowGap = 14;
  const top = 68;
  const minItemW = 116;

  /* 一层里的模块按可用宽度排，排不下就折成两行；每行等宽 */
  const avail = W - pad - (pad + labelW + gap);
  const planItems = (items) => {
    const n = items.length;
    if (!n) return { perRow: 0, width: 0, rows: [] };
    let perRow = Math.max(1, Math.floor((avail + itemGap) / (minItemW + itemGap)));
    perRow = Math.min(perRow, n);
    let width = Math.floor((avail - (perRow - 1) * itemGap) / perRow);
    while (width < minItemW && perRow > 1) {
      perRow--;
      width = Math.floor((avail - (perRow - 1) * itemGap) / perRow);
    }
    const rows = [];
    for (let i = 0; i < n; i += perRow) rows.push(items.slice(i, i + perRow));
    return { perRow, width, rows };
  };

  const layers = (f.layers || []).map((layer) => {
    const plan = planItems(layer.items || []);
    const wrapped = plan.rows.map((r) => r.map((it) => wrap(it, plan.width - 24, 13)));
    const itemH = Math.max(
      44,
      Math.max(...wrapped.flat().map((ls) => ls.length), 1) * 18 + 20
    );
    const contentH = plan.rows.length * itemH + Math.max(0, plan.rows.length - 1) * itemGap;
    return { name: layer.name, plan, wrapped, itemH, contentH };
  });

  const rowH = Math.max(66, ...layers.map((l) => l.contentH));
  const H = top + layers.length * rowH + (layers.length - 1) * rowGap + 24;

  const out = [BACKGROUND(W, H), DEFS(), header(f.title, f.subtitle, W)];
  let y = top;
  layers.forEach((row) => {
    out.push(
      box(pad, y, labelW, rowH, wrap(row.name, labelW - 24, 14), {
        size: 14,
        weight: 600,
        fill: C.accentSoft,
        stroke: C.accent,
        color: C.accentDeep,
      })
    );
    const blockY = y + (rowH - row.contentH) / 2;
    row.wrapped.forEach((items, ri) => {
      const itemY = blockY + ri * (row.itemH + itemGap);
      items.forEach((lines, ci) => {
        const x = pad + labelW + gap + ci * (row.plan.width + itemGap);
        out.push(
          box(x, itemY, row.plan.width, row.itemH, lines, {
            size: 13,
            fill: C.paper,
            stroke: C.accentLine,
            color: C.body,
          })
        );
      });
    });
    y += rowH + rowGap;
  });
  return { svg: out.join(''), W, H };
}

/* 分段链路：每段一列，列头是段名，下面是节点 */
function renderPipeline(f) {
  const W = 860;
  const pad = 24;
  const gap = 34;
  const top = 68;
  const colW = Math.floor((W - pad * 2 - gap * (f.stages.length - 1)) / f.stages.length);
  const headH = 34;

  const stages = f.stages.map((s) => ({
    name: s.label,
    nodes: (s.nodes || []).map((n) => wrap(n, colW - 26, 13)),
  }));
  const nodeH = 46;
  const nodeGap = 10;
  const bodyH = Math.max(
    ...stages.map((s) => s.nodes.length * nodeH + Math.max(0, s.nodes.length - 1) * nodeGap)
  );
  const H = top + headH + 12 + bodyH + 24;

  const out = [BACKGROUND(W, H), DEFS(), header(f.title, f.subtitle, W)];
  stages.forEach((stage, i) => {
    const x = pad + i * (colW + gap);
    out.push(
      box(x, top, colW, headH, wrap(stage.name, colW - 24, 13), {
        size: 13,
        fill: C.accentSoft,
        stroke: C.accent,
        color: C.accentDeep,
      })
    );
    let y = top + headH + 12;
    stage.nodes.forEach((lines) => {
      out.push(
        box(x, y, colW, nodeH, lines, {
          size: 13,
          fill: C.paper,
          stroke: C.accentLine,
          color: C.body,
        })
      );
      y += nodeH + nodeGap;
    });
    if (i < stages.length - 1) {
      out.push(
        arrow(x + colW + 4, top + headH / 2, x + colW + gap - 6, top + headH / 2, {})
      );
    }
  });
  return { svg: out.join(''), W, H };
}

/* 输入 → 处理 → 输出 */
function renderIo(f) {
  const W = 860;
  const pad = 24;
  const gap = 56;
  const colW = Math.floor((W - pad * 2 - gap * 2) / 3);
  const top = 68;
  const headH = 34;
  const nodeH = 44;
  const nodeGap = 10;

  const cols = [
    { name: '输入', items: f.inputs || [], tone: 'plain' },
    { name: '处理', items: f.core || [], tone: 'accent' },
    { name: '输出', items: f.outputs || [], tone: 'plain' },
  ].map((c) => ({ ...c, lines: c.items.map((t) => wrap(t, colW - 26, 13)) }));

  const bodyH = Math.max(
    ...cols.map((c) => c.lines.length * nodeH + Math.max(0, c.lines.length - 1) * nodeGap)
  );
  const H = top + headH + 12 + bodyH + 24;

  const out = [BACKGROUND(W, H), DEFS(), header(f.title, f.subtitle, W)];
  cols.forEach((col, i) => {
    const x = pad + i * (colW + gap);
    const accent = col.tone === 'accent';
    out.push(
      box(x, top, colW, headH, [col.name], {
        size: 13,
        fill: accent ? C.accentSoft : C.paper,
        stroke: accent ? C.accent : C.line,
        color: accent ? C.accentDeep : C.body,
      })
    );
    let y = top + headH + 12;
    col.lines.forEach((lines) => {
      out.push(
        box(x, y, colW, nodeH, lines, {
          size: 13,
          fill: C.paper,
          stroke: accent ? C.accentLine : C.line,
          color: C.body,
        })
      );
      y += nodeH + nodeGap;
    });
    if (i < cols.length - 1) {
      out.push(
        arrow(x + colW + 6, top + headH + bodyH / 2, x + colW + gap - 8, top + headH + bodyH / 2, {})
      );
    }
  });
  return { svg: out.join(''), W, H };
}

/* 线性流程：竖排 */
function renderFlow(f) {
  const W = 760;
  const pad = 24;
  const top = 68;
  const boxW = 460;
  const boxX = (W - boxW) / 2;
  const nodes = (f.nodes || []).map((nd) => ({
    lines: wrap(nd.label, boxW - 28, 13),
    note: nd.note ? wrap(nd.note, boxW - 28, 11.5) : null,
    tone: nd.tone || 'plain',
  }));
  const heightOf = (nd) =>
    16 + nd.lines.length * 18 + (nd.note ? 4 + nd.note.length * 16 : 0) + 12;
  const gap = 26;
  const H =
    top +
    nodes.reduce((acc, nd) => acc + heightOf(nd), 0) +
    Math.max(0, nodes.length - 1) * gap +
    24;

  const out = [BACKGROUND(W, H), DEFS(), header(f.title, f.subtitle, W)];
  let y = top;
  nodes.forEach((nd, i) => {
    const h = heightOf(nd);
    const accent = nd.tone === 'accent';
    const warn = nd.tone === 'warn';
    out.push(
      rect(boxX, y, boxW, h, {
        fill: warn ? C.warnSoft : accent ? C.accentSoft : C.paper,
        stroke: warn ? C.warnLine : accent ? C.accent : C.line,
      })
    );
    let baseline = y + 16 + 13 * 0.8;
    nd.lines.forEach((ln) => {
      out.push(text(boxX + 14, baseline, ln, { size: 13, weight: 600, fill: C.ink }));
      baseline += 18;
    });
    if (nd.note) {
      baseline += 4;
      nd.note.forEach((ln) => {
        out.push(text(boxX + 14, baseline, ln, { size: 11.5, weight: 400, fill: C.muted }));
        baseline += 16;
      });
    }
    if (i < nodes.length - 1) {
      out.push(arrow(boxX + boxW / 2, y + h + 2, boxX + boxW / 2, y + h + gap - 4, {}));
    }
    y += h + gap;
  });
  return { svg: out.join(''), W, H };
}

/* 判定树：根 → 分支 → 叶子 */
function renderTree(f) {
  const W = 860;
  const pad = 24;
  const top = 68;
  const rootW = 220;
  const rootH = 48;
  const branchGap = 26;
  const leafGap = 10;
  const leafH = 42;

  const rootLines = wrap(f.root.label, rootW - 28, 13);
  const rootH2 = 20 + rootLines.length * 18;
  const branches = (f.branches || []).map((b) => ({
    label: b.label,
    lines: wrap(b.label, 150, 12.5),
    leaves: (b.leaves || []).map((l) => wrap(l, 150, 12)),
  }));
  const colW = Math.floor((W - pad * 2 - branchGap * Math.max(0, branches.length - 1)) / Math.max(1, branches.length));
  const branchH = 20 + 18 * Math.max(1, ...branches.map((b) => b.lines.length));
  const leavesH = Math.max(
    0,
    ...branches.map((b) => b.leaves.length * leafH + Math.max(0, b.leaves.length - 1) * leafGap)
  );
  const busY = top + rootH2 + 26;
  const H = busY + 26 + branchH + 14 + leavesH + 24;

  const out = [BACKGROUND(W, H), DEFS(), header(f.title, f.subtitle, W)];
  const rootX = (W - rootW) / 2;
  out.push(
    box(rootX, top, rootW, rootH2, rootLines, {
      size: 13,
      fill: C.accentSoft,
      stroke: C.accent,
      color: C.accentDeep,
    })
  );
  out.push(arrow(W / 2, top + rootH2 + 2, W / 2, busY - 2, {}));

  const firstX = pad;
  const lastX = pad + (branches.length - 1) * (colW + branchGap);
  out.push('<line x1="' + n(firstX + colW / 2) + '" y1="' + n(busY) + '" x2="' + n(lastX + colW / 2) +
    '" y2="' + n(busY) + '" stroke="' + C.muted + '" stroke-width="1.4"/>');

  branches.forEach((b, i) => {
    const x = pad + i * (colW + branchGap);
    const cx = x + colW / 2;
    out.push(arrow(cx, busY + 2, cx, busY + 26 - 2, {}));
    out.push(
      box(x, busY + 26, colW, branchH, b.lines, {
        size: 12.5,
        fill: C.paper,
        stroke: C.line,
        color: C.body,
      })
    );
    let y = busY + 26 + branchH + 14;
    b.leaves.forEach((lines) => {
      out.push(arrow(cx, y - 12, cx, y - 2, { sw: 1.1 }));
      out.push(
        box(x, y, colW, leafH, lines, {
          size: 12,
          fill: C.paper,
          stroke: C.accentLine,
          color: C.body,
        })
      );
      y += leafH + leafGap;
    });
  });
  return { svg: out.join(''), W, H };
}

/* 时间预算轴：一条时间线上排开若干时刻，各自带说明 */
function renderTimeline(f) {
  const W = 860;
  const pad = 48;
  const top = 68;
  const axisY = top + 46;
  const marks = f.marks || [];

  const colW = (W - pad * 2) / Math.max(1, marks.length);
  const noteH = 74;
  const H = axisY + 40 + noteH + 24;

  const out = [BACKGROUND(W, H), DEFS(), header(f.title, f.subtitle, W)];
  out.push(
    '<line x1="' + n(pad) + '" y1="' + n(axisY) + '" x2="' + n(W - pad) + '" y2="' + n(axisY) +
      '" stroke="' + C.line + '" stroke-width="2"/>'
  );

  marks.forEach((m, i) => {
    const cx = pad + colW * (i + 0.5);
    const tone = m.tone || 'plain';
    const color = tone === 'accent' ? C.accent : tone === 'warn' ? C.warn : C.muted;
    out.push(
      '<circle cx="' + n(cx) + '" cy="' + n(axisY) + '" r="6" fill="' + color + '"/>'
    );
    out.push(
      text(cx, axisY - 20, m.at, { size: 15, weight: 600, fill: color, anchor: 'middle' })
    );
    out.push(
      text(cx, axisY + 26, m.label, { size: 13, weight: 600, fill: C.ink, anchor: 'middle' })
    );
    (wrap(m.note, colW - 24, 11.5) || ['']).forEach((ln, k) => {
      out.push(
        text(cx, axisY + 48 + k * 16, ln, { size: 11.5, weight: 400, fill: C.muted, anchor: 'middle' })
      );
    });
  });
  return { svg: out.join(''), W, H };
}

/* 对比矩阵 */
function renderMatrix(f) {
  const W = 880;
  const pad = 24;
  const top = 68;
  const cols = f.columns || [];
  const rows = f.rows || [];
  const labelW = 168;
  const colW = Math.floor((W - pad * 2 - labelW) / Math.max(1, cols.length - 1));
  const headH = 40;
  const size = 12;
  const rowHeights = rows.map((r) => {
    const lines = r.slice(1).map((c) => wrap(String(c), colW - 22, size));
    return Math.max(46, 14 + Math.max(...lines.map((l) => l.length)) * 17);
  });
  const H = top + headH + rowHeights.reduce((a, b) => a + b, 0) + 24;

  const out = [BACKGROUND(W, H), DEFS(), header(f.title, f.subtitle, W)];

  /* 表头 */
  let x = pad;
  out.push(
    box(x, top, labelW, headH, wrap(cols[0] || '维度', labelW - 24, 12.5), {
      size: 12.5,
      fill: C.accentSoft,
      stroke: C.accent,
      color: C.accentDeep,
      pad: 12,
    })
  );
  x += labelW;
  for (let i = 1; i < cols.length; i++) {
    out.push(
      box(x, top, colW, headH, wrap(cols[i], colW - 24, 12.5), {
        size: 12.5,
        fill: C.accentSoft,
        stroke: C.accent,
        color: C.accentDeep,
        pad: 12,
      })
    );
    x += colW;
  }

  /* 表体 */
  let y = top + headH;
  rows.forEach((row, ri) => {
    const h = rowHeights[ri];
    out.push(
      box(pad, y, labelW, h, wrap(String(row[0]), labelW - 24, 12), {
        size: 12,
        weight: 600,
        fill: C.paper,
        stroke: C.line,
        color: C.ink,
      })
    );
    let cx = pad + labelW;
    row.slice(1).forEach((cell) => {
      const lines = wrap(String(cell), colW - 22, size);
      out.push(
        box(cx, y, colW, h, lines, {
          size: size,
          weight: 400,
          fill: C.paper,
          stroke: C.line,
          color: C.body,
          pad: 11,
        })
      );
      cx += colW;
    });
    y += h;
  });
  return { svg: out.join(''), W, H };
}

const RENDERERS = {
  layers: renderLayers,
  pipeline: renderPipeline,
  io: renderIo,
  flow: renderFlow,
  tree: renderTree,
  matrix: renderMatrix,
  timeline: renderTimeline,
  quad: renderQuad,
  chain: renderChain,
};

/* 四象限：四个领域各带若干条目 */
function renderQuad(f) {
  const W = 880;
  const pad = 24;
  const gap = 20;
  const top = 68;
  const cardW = Math.floor((W - pad * 2 - gap) / 2);
  const headH = 34;

  const quads = (f.quadrants || []).map((q) => ({
    name: q.name,
    note: q.note || '',
    items: (q.items || []).map((it) => wrap(it, cardW - 26, 12.5)),
  }));

  const itemH = 22;
  const bodyH = (q) => q.items.reduce((a, it) => a + it.length * 18 + 8, 0);
  const rowHeights = [];
  for (let i = 0; i < quads.length; i += 2) {
    rowHeights.push(Math.max(...quads.slice(i, i + 2).map(bodyH), 0));
  }
  const H = top + rowHeights.reduce((a, b) => a + b + headH + 18, 0) + (rowHeights.length - 1) * gap + 24;

  const out = [BACKGROUND(W, H), DEFS(), header(f.title, f.subtitle, W)];
  let y = top;
  for (let i = 0; i < quads.length; i += 2) {
    const pair = quads.slice(i, i + 2);
    const cardHeight = headH + 18 + rowHeights[i / 2];
    pair.forEach((q, j) => {
      const x = pad + j * (cardW + gap);
      out.push(
        rect(x, y, cardW, cardHeight, { fill: C.paper, stroke: C.accentLine, sw: 1.2 })
      );
      out.push(
        box(x, y, cardW, headH, wrap(q.name, cardW - 24, 13), {
          size: 13,
          fill: C.accentSoft,
          stroke: C.accent,
          color: C.accentDeep,
          rx: 0,
        })
      );
      let iy = y + headH + 20;
      q.items.forEach((lines) => {
        lines.forEach((ln) => {
          out.push(text(x + 13, iy, ln, { size: 12.5, weight: 400, fill: C.body }));
          iy += 18;
        });
        iy += 8;
      });
      if (q.note) {
        out.push(
          text(x + 13, iy + 4, q.note, { size: 11.5, weight: 400, fill: C.muted })
        );
      }
    });
    y += cardHeight + gap;
  }
  return { svg: out.join(''), W, H };
}

/* 链式流程：竖排节点，节点之间带因果边 */
function renderChain(f) {
  const W = 860;
  const pad = 24;
  const top = 68;
  const boxW = 520;
  const boxX = pad;
  const nodes = (f.nodes || []).map((nd) => ({
    lines: wrap(nd.label, boxW - 28, 13),
    note: nd.note ? wrap(nd.note, boxW - 28, 11.5) : null,
    tone: nd.tone || 'plain',
  }));
  const heightOf = (nd) =>
    16 + nd.lines.length * 18 + (nd.note ? 4 + nd.note.length * 16 : 0) + 12;
  const gap = 46;
  const H =
    top + nodes.reduce((acc, nd) => acc + heightOf(nd), 0) +
    Math.max(0, nodes.length - 1) * gap + 24;

  const out = [BACKGROUND(W, H), DEFS(), header(f.title, f.subtitle, W)];
  let y = top;
  nodes.forEach((nd, i) => {
    const h = heightOf(nd);
    const accent = nd.tone === 'accent';
    const warn = nd.tone === 'warn';
    out.push(
      rect(boxX, y, boxW, h, {
        fill: warn ? C.warnSoft : accent ? C.accentSoft : C.paper,
        stroke: warn ? C.warnLine : accent ? C.accent : C.line,
      })
    );
    let baseline = y + 16 + 13 * 0.8;
    nd.lines.forEach((ln) => {
      out.push(text(boxX + 14, baseline, ln, { size: 13, weight: 600, fill: C.ink }));
      baseline += 18;
    });
    if (nd.note) {
      baseline += 4;
      nd.note.forEach((ln) => {
        out.push(text(boxX + 14, baseline, ln, { size: 11.5, weight: 400, fill: C.muted }));
        baseline += 16;
      });
    }
    if (i < nodes.length - 1) {
      const edge = (f.edges || []).find((e) => e.from === i && e.to === i + 1);
      const ax = boxX + boxW / 2;
      out.push(arrow(ax, y + h + 2, ax, y + h + gap - 4, {}));
      if (edge && edge.label) {
        out.push(
          text(ax + 14, y + h + gap / 2, edge.label, {
            size: 11.5,
            weight: 400,
            fill: C.accentDeep,
          })
        );
      }
    }
    y += h + gap;
  });
  return { svg: out.join(''), W, H };
}

/* ---------- 清单与生成 ---------- */

/* 读一个目录下的全部图示清单 */
function readManifest(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json').sort();
  const all = [];
  files.forEach((f) => {
    const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    (data.figures || []).forEach((fig) => {
      if (!fig.id) throw new Error(f + ' 里有图没有 id');
      if (!fig.caption) throw new Error(fig.id + ' 缺少 caption');
      all.push({ fig: { source: data.source || null, ...fig }, file: f });
    });
  });
  return all;
}

/* 一张图 → SVG 文本 */
function buildSvg(fig) {
  const render = RENDERERS[fig.type];
  if (!render) throw new Error('未知图型：' + fig.type);
  const { svg, W, H } = render(fig);
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n(W) + ' ' + n(H) +
    '" width="' + n(W) + '" height="' + n(H) + '" role="img" aria-label="' + esc(fig.caption || fig.title) + '">' +
    svg +
    '</svg>\n'
  );
}

module.exports = { buildSvg, readManifest, setPalette, PALETTES, RENDERERS };

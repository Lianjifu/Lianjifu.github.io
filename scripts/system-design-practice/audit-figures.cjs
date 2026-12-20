'use strict';
/* 图示审计：node scripts/system-design-practice/audit-figures.cjs
 *
 * 只做内容无关的结构提示：
 *   1. 每篇按 6 个 H2 段统计 SVG / Mermaid 数量；
 *   2. 缺图注、重复图注、缺文件、零图示直接报错；
 *   3. SVG 全部集中在末章、同一个小节 SVG 与 Mermaid 同时出现、孤立 SVG 文件给出提示。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/system-design-practice-source');
const IMG_DIR = path.join(ROOT, 'images/system-design-practice');

const errors = [];
const warnings = [];
const referenced = new Set();
let totalSvg = 0;
let totalMermaid = 0;

for (const chapter of series.CHAPTERS) {
  const srcPath = path.join(SRC_DIR, chapter.source + '.md');
  const text = fs.readFileSync(srcPath, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '');
  const lines = text.split('\n');
  let sec = 0;
  let secTitle = '';
  let sub = '';
  const bySec = Array.from({ length: 6 }, () => ({ svg: 0, mermaid: 0 }));
  const bySub = new Map();
  const alts = [];
  let inFence = false;
  let pendingMermaid = false;
  const add = (kind, alt, src) => {
    const bucket = bySec[Math.max(0, sec - 1)];
    if (bucket) bucket[kind] += 1;
    const key = sec + '|' + sub;
    if (!bySub.has(key)) bySub.set(key, { sec, secTitle, sub, svg: 0, mermaid: 0 });
    bySub.get(key)[kind] += 1;
    if (kind === 'svg') { totalSvg += 1; referenced.add(src); alts.push(alt); }
    else totalMermaid += 1;
  };
  for (const line of lines) {
    if (/^```/.test(line)) {
      if (!inFence && /^```mermaid\s*$/.test(line)) pendingMermaid = true;
      if (inFence && pendingMermaid && /^```\s*$/.test(line)) {
        add('mermaid', '', '');
        pendingMermaid = false;
      }
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    let m = line.match(/^##\s+(.+?)\s*$/);
    if (m && !/^###/.test(line)) { sec += 1; secTitle = m[1]; sub = ''; continue; }
    m = line.match(/^###\s+(.+?)\s*$/);
    if (m && !/^####/.test(line)) { sub = m[1]; continue; }
    m = line.match(/^!\[([^\]]*)\]\(figs\/([^)]+)\)\s*$/);
    if (m) {
      const alt = m[1].trim();
      const src = m[2];
      if (!alt) errors.push(chapter.no + ' 空图注：figs/' + src);
      if (alts.includes(alt) && alt) errors.push(chapter.no + ' 图注重复：' + alt);
      if (!fs.existsSync(path.join(IMG_DIR, src))) errors.push(chapter.no + ' 缺 SVG：figs/' + src);
      add('svg', alt, src);
    }
  }
  if (totalSvgCount(bySec) + sum(bySec, 'mermaid') === 0) errors.push(chapter.no + ' 没有任何图示');
  if (bySec[5].svg > 0 && bySec.slice(0, 5).every((b) => b.svg === 0)) {
    warnings.push(chapter.no + ' 所有 SVG 都集中在第 6 章，需确认图位');
  }
  for (const v of bySub.values()) {
    if (v.svg > 0 && v.mermaid > 0) {
      warnings.push(chapter.no + ' 第 ' + v.sec + ' 段「' + v.sub + '」同时有 SVG ' + v.svg + ' 张与 Mermaid ' + v.mermaid + ' 张，核对是否重复');
    }
  }
  console.log(
    chapter.no + ' | SVG ' + totalSvgCount(bySec) + ' Mermaid ' + sum(bySec, 'mermaid') + ' | 分段 ' +
      bySec.map((b, i) => (i + 1) + ':' + b.svg + '/' + b.mermaid).join(' ')
  );
}

for (const f of fs.readdirSync(IMG_DIR).filter((f) => f.endsWith('.svg')).sort()) {
  if (!referenced.has(f)) warnings.push('孤立 SVG 文件：images/system-design-practice/' + f);
}

function sum(bySec, k) { return bySec.reduce((n, b) => n + b[k], 0); }
function totalSvgCount(bySec) { return sum(bySec, 'svg'); }

console.log('\n图示审计：25 篇，SVG ' + totalSvg + ' 张，Mermaid ' + totalMermaid + ' 张');
if (warnings.length) {
  console.log('\n提示（' + warnings.length + '）：');
  warnings.slice(0, 80).forEach((w) => console.log('  - ' + w));
  if (warnings.length > 80) console.log('  … 还有 ' + (warnings.length - 80) + ' 条');
}
if (errors.length) {
  console.error('\n× ' + errors.length + ' 处问题：');
  errors.slice(0, 80).forEach((e) => console.error('  - ' + e));
  process.exit(1);
}
console.log('\n图示结构审计通过');

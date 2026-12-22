'use strict';
/* 智能系统运维产品设计手记 · 插图生成器。
 *
 * 用法：
 *   node scripts/observable-ops/make-figures.cjs              全部
 *   node scripts/observable-ops/make-figures.cjs 07-root-cause 只重画某一张
 *
 * 输入：scripts/observable-ops/figs/<source>.json
 * 输出：images/observable-ops/<id>.svg
 *
 * 排版逻辑在 scripts/lib/figures.cjs 里，各专题共用；这里只负责读清单、
 * 落文件、刷新索引与插图一览文档。几何复核见 scripts/observable-ops/check-svg.cjs。
 */

const fs = require('fs');
const path = require('path');
const { buildSvg, readManifest, setPalette } = require('../lib/figures.cjs');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const FIGS_DIR = path.join(ROOT, 'scripts/observable-ops/figs');
const OUT_DIR = path.join(ROOT, 'images/observable-ops');

/* 从清单生成 docs/observable-ops-figures.md：全系列插图一览 */
function writeDoc(all) {
  const bySource = new Map();
  all.forEach((x) => {
    if (!bySource.has(x.fig.source)) bySource.set(x.fig.source, []);
    bySource.get(x.fig.source).push(x.fig);
  });

  const lines = [
    '# 智能系统运维产品设计手记 · 插图清单',
    '',
    '> 本文件由 `node scripts/observable-ops/make-figures.cjs` 自动生成，不要手工编辑。',
    '> 插图清单在 `scripts/observable-ops/figs/<source>.json`，SVG 在 `images/observable-ops/`。',
    '> 每篇三张图分属不同视角：位置与边界、时间与代价、对比与决策，不与 Mermaid 讲同一件事。',
    '',
    '| 篇号 | 篇名 | 图 id | 图型 | 图题 |',
    '| --- | --- | --- | --- | --- |',
  ];
  series.CHAPTERS.forEach((c) => {
    const figs = bySource.get(c.source) || [];
    if (!figs.length) return;
    figs.forEach((f, i) => {
      lines.push(
        '| ' + (i === 0 ? c.no : '') +
          ' | ' + (i === 0 ? c.kicker + c.title : '') +
          ' | `' + f.id + '` | ' + f.type + ' | ' + f.title + ' |'
      );
    });
  });
  lines.push('');
  fs.writeFileSync(path.join(ROOT, 'docs/observable-ops-figures.md'), lines.join('\n'));
}

function main() {
  const only = process.argv.slice(2);
  setPalette('ops');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const all = readManifest(FIGS_DIR);
  const targets = only.length ? all.filter((x) => only.includes(x.fig.id)) : all;
  if (!targets.length) {
    console.log('没有要生成的图示');
    return;
  }
  const seen = new Set();
  targets.forEach(({ fig, file }) => {
    if (seen.has(fig.id)) throw new Error('图 id 重复：' + fig.id + '（' + file + '）');
    seen.add(fig.id);
    fs.writeFileSync(path.join(OUT_DIR, fig.id + '.svg'), buildSvg(fig));
    console.log('生成 images/observable-ops/' + fig.id + '.svg');
  });

  /* 清单索引：浏览器检查脚本按它逐张量文字边界。
     只在全量生成时写，避免多个进程并行生成时互相覆盖。 */
  if (!only.length) {
    fs.writeFileSync(
      path.join(FIGS_DIR, 'index.json'),
      JSON.stringify(all.map((x) => ({ id: x.fig.id, source: x.fig.source || null, type: x.fig.type })), null, 2) + '\n'
    );
    writeDoc(all);
  }
}

if (require.main === module) main();

module.exports = { main };

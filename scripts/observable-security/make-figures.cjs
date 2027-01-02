'use strict';
/* 智能安全运营产品设计手记 · 插图生成器。
 *
 * 用法：
 *   node scripts/observable-security/make-figures.cjs              全部
 *   node scripts/observable-security/make-figures.cjs s01-layered-architecture 只重画某一张
 *
 * 输入：scripts/observable-security/figs/<source>.json
 * 输出：images/observable-security/<id>.svg
 *
 * 排版逻辑在 scripts/lib/figures.cjs 里，各专题共用；这里只负责读清单、落文件
 * 与刷新清单索引。几何复核见 scripts/observable-security/check-svg.cjs。
 */

const fs = require('fs');
const path = require('path');
const { buildSvg, readManifest, setPalette } = require('../lib/figures.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const FIGS_DIR = path.join(ROOT, 'scripts/observable-security/figs');
const OUT_DIR = path.join(ROOT, 'images/observable-security');

function main() {
  const only = process.argv.slice(2);
  setPalette('security');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const all = readManifest(FIGS_DIR);
  /* generator 为 archify 的图由 make-archify-figs.cjs 加工导出，这里不覆盖 */
  const targets = only.length
    ? all.filter((x) => only.includes(x.fig.id))
    : all.filter((x) => x.fig.generator !== 'archify');
  if (!targets.length) {
    console.log('没有要生成的图示');
    return;
  }
  const seen = new Set();
  all
    .filter((x) => x.fig.generator === 'archify')
    .forEach((x) => console.log('跳过 archify 图：' + x.fig.id + '（用 make-archify-figs.cjs 重新导出）'));
  targets.forEach(({ fig, file }) => {
    if (seen.has(fig.id)) throw new Error('图 id 重复：' + fig.id + '（' + file + '）');
    seen.add(fig.id);
    fs.writeFileSync(path.join(OUT_DIR, fig.id + '.svg'), buildSvg(fig));
    console.log('生成 images/observable-security/' + fig.id + '.svg');
  });

  /* 清单索引：浏览器检查脚本按它逐张量文字边界 */
  if (!only.length) {
    fs.writeFileSync(
      path.join(FIGS_DIR, 'index.json'),
      JSON.stringify(all.map((x) => ({ id: x.fig.id, source: x.fig.source || null, type: x.fig.type })), null, 2) + '\n'
    );
  }
}

if (require.main === module) main();

module.exports = { main };

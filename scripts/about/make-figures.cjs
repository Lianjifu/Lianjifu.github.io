'use strict';
/* 「关于我」页面的插图生成器。
 *
 * 用法：node scripts/about/make-figures.cjs
 *
 * 输入：scripts/about/figs/about.json
 * 输出：images/about/<id>.svg
 *
 * 排版在 scripts/lib/figures.cjs，配色用 about 的紫。
 */

const fs = require('fs');
const path = require('path');
const { buildSvg, readManifest, setPalette } = require('../lib/figures.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const FIGS_DIR = path.join(ROOT, 'scripts/about/figs');
const OUT_DIR = path.join(ROOT, 'images/about');

function main() {
  setPalette('about');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const all = readManifest(FIGS_DIR);
  if (!all.length) {
    console.log('没有要生成的图示');
    return;
  }
  const seen = new Set();
  all.forEach(({ fig, file }) => {
    if (seen.has(fig.id)) throw new Error('图 id 重复：' + fig.id + '（' + file + '）');
    seen.add(fig.id);
    fs.writeFileSync(path.join(OUT_DIR, fig.id + '.svg'), buildSvg(fig));
    console.log('生成 images/about/' + fig.id + '.svg');
  });
}

if (require.main === module) main();

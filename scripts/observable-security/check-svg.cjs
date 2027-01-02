'use strict';
/* 「智能安全运营产品设计手记」插图体检。
 *
 * 用法：
 *   node scripts/observable-security/check-svg.cjs              全部插图
 *   node scripts/observable-security/check-svg.cjs a.svg b.svg  指定插图
 *
 * 几何规则与其它专题共用 scripts/lib/check-svg.cjs：
 * 文本不能超出画布、不能超出所在方框，同一行文本不能重叠，方框不能跑出画布。
 */

const fs = require('fs');
const path = require('path');
const { check } = require('../lib/check-svg.cjs');
const { readManifest } = require('../lib/figures.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const DIR = path.join(ROOT, 'images/observable-security');
const FIGS_DIR = path.join(ROOT, 'scripts/observable-security/figs');

/* 只查本专题清单里的图：目录里可能还有别的专题或临时导出的 SVG */
const manifestFiles = readManifest(FIGS_DIR).map((x) => path.join(DIR, x.fig.id + '.svg'));

const args = process.argv.slice(2);
const files = args.length ? args.map((a) => path.resolve(a)) : manifestFiles;

if (!files.length) {
  console.log('还没有插图');
  process.exit(0);
}

let bad = 0;
files.forEach((f) => {
  if (!fs.existsSync(f)) {
    console.error('× 缺文件：' + f);
    bad++;
    return;
  }
  const problems = check(f);
  if (problems.length) {
    bad++;
    problems.forEach((p) => console.error('× ' + p));
  }
});

if (bad) {
  console.error('\n' + bad + ' 张插图有几何问题（共查 ' + files.length + ' 张）');
  process.exit(1);
}
console.log('插图体检：' + files.length + ' 张，文本都在画布与方框之内，全部通过');

'use strict';
/* 「智能系统运维产品设计手记」插图体检。
 *
 * 用法：
 *   node scripts/observable-ops/check-svg.cjs              全部插图
 *   node scripts/observable-ops/check-svg.cjs a.svg b.svg  指定插图
 *
 * 几何规则与其它专题共用 scripts/lib/check-svg.cjs：
 * 文本不能超出画布、不能超出所在方框，同一行文本不能重叠，方框不能跑出画布。
 */

const fs = require('fs');
const path = require('path');
const { check, checkDir } = require('../lib/check-svg.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const DIR = path.join(ROOT, 'images/observable-ops');

const args = process.argv.slice(2);
const files = args.length
  ? args.map((a) => path.resolve(a))
  : fs.existsSync(DIR)
    ? fs.readdirSync(DIR).filter((f) => f.endsWith('.svg')).map((f) => path.join(DIR, f))
    : [];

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

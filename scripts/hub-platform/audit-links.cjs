'use strict';
/* 锚点体检：正文里的 #链接 是否都落到本页真实 id 上。
 *
 * 用法：node scripts/hub-platform/audit-links.cjs [篇号…]
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const list = args.length ? args : series.CHAPTERS.map((c) => c.no);

let bad = 0;

list.forEach((no) => {
  const file = path.join(ROOT, series.fileOf(no));
  if (!fs.existsSync(file)) return;
  const s = fs.readFileSync(file, 'utf8');
  const begin = s.indexOf('<div class="post-body');
  const aside = s.indexOf('<aside class="article-toc-aside">');
  const body = s.slice(begin, aside);

  const ids = new Set([...s.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const refs = [...body.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  const dead = [...new Set(refs.filter((r) => !ids.has(r)))];

  if (dead.length) {
    bad++;
    console.log('✗ ' + no + ' ' + series.byNo[no].title + ' · 失效锚点 ' + dead.length + ' 处：' + dead.join('、'));
  } else {
    console.log('✓ ' + no + ' ' + series.byNo[no].title + ' · 正文锚点 ' + refs.length + ' 个，全部命中');
  }
});

if (bad) {
  console.log('\n' + bad + ' 篇有失效锚点');
  process.exit(1);
}
console.log('\n全部命中');

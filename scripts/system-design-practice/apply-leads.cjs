'use strict';
/* 把 25 篇源稿的引言换成 leads.cjs 里的版本。
 *
 *   node scripts/system-design-practice/apply-leads.cjs
 *
 * 幂等：每次都按 leads.cjs 重写引言段，改引言只需要改 leads.cjs 再跑一次。
 * 引言段 = front matter 之后、第一个「### 」之前的全部内容。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');
const { LEAD } = require('./leads.cjs');

const ROOT = path.resolve(__dirname, '../..');
const SRC_DIR = path.join(ROOT, 'docs/system-design-practice-source');

let changed = 0;
for (const c of series.CHAPTERS) {
  const file = path.join(SRC_DIR, c.source + '.md');
  const text = fs.readFileSync(file, 'utf8');

  const fm = text.match(/^---\n[\s\S]*?\n---\n/);
  if (!fm) throw new Error('缺少 front matter: ' + file);

  const rest = text.slice(fm[0].length);
  const cut = rest.indexOf('\n### ');
  if (cut < 0) throw new Error('找不到第一个「### 」: ' + file);

  const body = rest.slice(cut + 1);
  /* front matter 的 title 以 series.cjs 为准，改标题只改那张表 */
  const nextFm = fm[0].replace(/^title:.*$/m, 'title: ' + c.title);
  const next = nextFm + '\n' + LEAD[c.flat] + '\n\n' + body;

  if (next !== text) {
    fs.writeFileSync(file, next);
    changed++;
    console.log('改写 ' + c.source + '.md');
  }
}

console.log('\n引言已更新 ' + changed + ' 篇 / 共 ' + series.CHAPTERS.length + ' 篇');

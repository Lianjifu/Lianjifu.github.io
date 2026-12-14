'use strict';
/* 结构自检：目录条数、章节层级、mermaid 块、残留编号。
 *
 * 用法：node scripts/hub-platform/check.cjs [篇号…]
 * 不传篇号就查全系列。没生成的篇目算不通过。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const list = args.length ? args : series.CHAPTERS.map((c) => c.no);

let failed = 0;

list.forEach((no) => {
  const file = path.join(ROOT, series.fileOf(no));
  const problems = [];
  if (!fs.existsSync(file)) {
    console.log('✗ ' + no + ' ' + series.byNo[no].title + ' · 还没生成');
    failed++;
    return;
  }
  const s = fs.readFileSync(file, 'utf8');
  const begin = s.indexOf('<div class="post-body');
  const aside = s.indexOf('<aside class="article-toc-aside">');
  const body = s.slice(begin, aside);

  /* 目录里的链接 vs 正文里的标题 */
  const heads = [...body.matchAll(/<h([23])\b([^>]*)>([\s\S]*?)<\/h\1>/g)].filter((m) => /\bid="([^"]+)"/.test(m[2]));
  const toc = [...s.matchAll(/<a class="reading-toc-link level-\d" href="#([^"]+)"/g)].map((m) => m[1]);
  if (toc.length !== heads.length)
    problems.push('目录 ' + toc.length + ' 条 ≠ 正文标题 ' + heads.length + ' 个');
  toc.forEach((id, i) => {
    if (heads[i] && !new RegExp('\\bid="' + id + '"').test(heads[i][2]))
      problems.push('目录第 ' + (i + 1) + ' 条与正文标题顺序不一致');
  });

  /* 每个 h2 下至少一个 h3 */
  const levels = heads.map((m) => m[1]);
  let h2 = 0;
  let hasSection = false;
  levels.forEach((lv) => {
    if (lv === '2') {
      if (h2 && !hasSection) problems.push('第 ' + h2 + ' 章下面没有小节');
      h2++;
      hasSection = false;
    } else {
      hasSection = true;
    }
  });
  if (h2 && !hasSection) problems.push('第 ' + h2 + ' 章下面没有小节');

  /* mermaid 块不能是空的 */
  const diagrams = [...body.matchAll(/<div class="mermaid">([\s\S]*?)<\/div>/g)];
  diagrams.forEach((m, i) => {
    if (!m[1].trim()) problems.push('第 ' + (i + 1) + ' 张图是空的');
    if (!/^(flowchart|sequenceDiagram|graph|classDiagram|stateDiagram|erDiagram|mindmap|timeline)/.test(m[1].trim()))
      problems.push('第 ' + (i + 1) + ' 张图没有以图表类型开头');
  });

  /* 残留的源稿编号与占位 */
  if (/§\d/.test(body)) problems.push('正文里还有 §编号');
  if (/__\w+__/.test(body)) problems.push('正文里还有占位符');
  if (/<a href="#"><\/a>/.test(body)) problems.push('有空链接');

  /* 独立成篇：不允许跨章节引用或同系列篇目链接 */
  if (/<a[^>]+href="\/2026\/[^"]*hub-/.test(body))
    problems.push('正文里有同系列篇目链接，每篇必须独立成篇');
  const crossRefs = [
    ...new Set(
      [...body.matchAll(/(?:模块|业务)\s?\d{1,2}|第\s*\d{1,2}\s*篇/g)].map((m) => m[0])
    ),
  ];
  if (crossRefs.length)
    problems.push('正文里还有跨章节引用：' + crossRefs.join('、') + '，每篇必须独立成篇');

  /* 章节编号连续 */
  const h2nos = heads.filter((m) => m[1] === '2').map((m) => Number(m[3].match(/^(\d+)\./)?.[1]));
  /* 编号连续：首章是 1，之后逐个加一 */
  h2nos.forEach((v, i) => {
    const want = (i === 0 ? 1 : h2nos[i - 1] + 1);
    if (v !== want) problems.push('章节编号不连续：第 ' + (i + 1) + ' 章写成了 ' + v + '（应为 ' + want + '）');
  });

  /* 骨架：不设目录章，末章为落地反思 */
  const h2titles = heads
    .filter((m) => m[1] === '2')
    .map((m) => m[3].replace(/<[^>]+>/g, '').replace(/^\s*\d+\.\s*/, '').trim());
  if (h2titles.length) {
    if (/^目录$/.test(h2titles[0])) problems.push('正文里还有「0. 目录」章');
    if (!/落地反思/.test(h2titles[h2titles.length - 1]))
      problems.push('末章不是「落地反思」：' + h2titles[h2titles.length - 1]);
  }

  /* 小节编号连续：每章的节号从 1 开始逐个加一 */
  let curChap = null;
  let wantSec = 1;
  heads
    .filter((m) => m[1] === '3')
    .forEach((m) => {
      const text = m[3].replace(/<[^>]+>/g, '').trim();
      const hit = text.match(/^(\d+)\.(\d+)/);
      if (!hit) return;
      const c = Number(hit[1]);
      const s = Number(hit[2]);
      if (c !== curChap) {
        curChap = c;
        wantSec = 1;
      }
      if (s !== wantSec) problems.push('小节编号不连续：' + c + '.' + s + '（应为 ' + c + '.' + wantSec + '）');
      wantSec = s + 1;
    });

  if (problems.length) {
    failed++;
    console.log('✗ ' + no + ' ' + series.byNo[no].title + ' · ' + problems.join('；'));
  } else {
    console.log(
      '✓ ' + no + ' ' + series.byNo[no].title + ' · 目录 ' + toc.length + ' 条 · 图 ' + diagrams.length + ' 张 · 正文 ' + body.length + ' 字符'
    );
  }
});

if (failed) {
  console.log('\n' + failed + ' 篇未通过');
  process.exit(1);
}
console.log('\n全通过');

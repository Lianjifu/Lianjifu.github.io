'use strict';
/* 自检：node scripts/observable-ops/check.cjs <篇号…|--all>
 *
 * 检查生成的页面是否满足本系列的结构约束：
 *   1. 正文里不残留源稿的 §编号，也不出现「本章 / 章级 / 第 N 章」的旧称呼与旧模板标题
 *   2. 标题与正文里没有 undefined / null
 *   3. 侧栏目录条目数 = 页面里带 id 的 h2/h3 数
 *   4. 开头的引言块存在
 *   5. 一篇固定五段：痛点与现场 → 核心架构设计 → 关键机制拆解 → 工程落地与反思 → 总结
 *   6. 正文末尾有 CTA 提问引用块
 *   7. 列表组数受控（ul + ol 至多 2 组），表格至多 3 张
 *   8. 小节数量 8–18 个，中文可见字数不少于 4500
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const nos = args.includes('--all') || !args.length ? series.CHAPTERS.map((c) => c.no) : args;

const SEGMENT_RULES = [
  /痛点|现场/,
  /架构|模型/,
  /机制/,
  /落地|反思/,
  /总结|结语/,
];

let failed = 0;

nos.forEach((no) => {
  const chapter = series.byNo[no];
  if (!chapter) throw new Error('没有这一篇：' + no);

  const file = path.join(ROOT, series.dateOf(no).replace(/-/g, '/'), series.slugOf(no), 'index.html');
  if (!fs.existsSync(file)) {
    console.log('✗ ' + no + ' 尚未生成：' + path.relative(ROOT, file));
    failed++;
    return;
  }
  const src = fs.readFileSync(file, 'utf8');
  const bodyStart = src.indexOf('<div class="post-body');
  const bodyEnd = src.indexOf('<aside class="article-toc-aside">');
  const body = src.slice(bodyStart, bodyEnd);
  const sourcePath = path.join(ROOT, 'docs/observable-ops-source', chapter.source + '.md');
  const source = fs.existsSync(sourcePath) ? fs.readFileSync(sourcePath, 'utf8') : '';

  const problems = [];

  // 1. 残留的源稿编号、旧称呼与旧模板标题
  const stale = [...new Set(body.match(/§\d+(?:\.\d+)*/g) || [])];
  if (stale.length) problems.push('残留源稿编号：' + stale.join(' '));
  const oldTerms = [...new Set(body.match(/本章|章级|第\s*\d+\s*章/g) || [])];
  if (oldTerms.length) problems.push('正文里出现旧称呼：' + oldTerms.join(' '));
  const oldTemplates = [
    '痛点问题',
    '业务目标',
    '关键能力',
    '核心技术',
    '用户体验',
    '系统质量',
    '特性运营',
    '本章小结',
    '📑 目录',
  ].filter((t) => body.includes(t));
  if (oldTemplates.length) problems.push('残留旧模板标题：' + oldTemplates.join('、'));

  // 2. 空字段
  if (/>\s*(undefined|null|NaN)\s*</.test(body)) problems.push('正文里有空的标题或面板');
  if (/\b(undefined|null)\b/.test(body.replace(/[a-z-]*(?:\.js|\.css)[^"'\s]*/g, '')))
    problems.push('正文里出现 undefined / null');

  // 3. 目录条目数 = 带 id 的 h2/h3
  const tocCount = (src.match(/class="reading-toc-link /g) || []).length;
  const headingCount = [...body.matchAll(/<h([23])\b([^>]*)>/g)].filter(
    (m) => /\bid="([^"]+)"/.test(m[2]) && !m[2].includes('data-toc-skip')
  ).length;
  if (tocCount !== headingCount)
    problems.push('目录 ' + tocCount + ' 条 ≠ 带 id 的 h2/h3 ' + headingCount + ' 个');

  // 4. 引言块
  if (!body.includes('<div class="oc-lead">')) problems.push('缺少开头的引言块（.oc-lead）');
  if (/本篇要点|思考笔记|oc-keypoint|thinking-note|oc-part-lead|本篇全景|oc-overview|oc-cards|guide-card|引导思考/.test(body))
    problems.push('旧的要点 / 思考笔记 / 段标 / 全景面板不得再出现');

  // 5. 五段结构 + 总结 + CTA
  const h2s = [...body.matchAll(/<h2 id="seg-(\d+)">([^<]+)<\/h2>/g)].map((m) => ({ id: +m[1], text: m[2] }));
  if (h2s.length !== 5) problems.push('h2 段数是 ' + h2s.length + '，应为 5（痛点 / 架构 / 机制 / 落地 / 总结）');
  h2s.forEach((h, i) => {
    if (SEGMENT_RULES[i] && !SEGMENT_RULES[i].test(h.text))
      problems.push('第 ' + (i + 1) + ' 段标题未落在规定推演环节：' + h.text);
  });
  const tail = body.slice(-1600);
  if (!/<blockquote>[\s\S]*[？?][\s\S]*<\/blockquote>/.test(tail))
    problems.push('结尾 1600 字符内缺少带问号的 CTA 引用块');

  // 6. 列表数量与表格数量
  const ulCount = (body.match(/<ul>/g) || []).length;
  const olCount = (body.match(/<ol>/g) || []).length;
  if (ulCount + olCount > 2) problems.push('列表 ' + (ulCount + olCount) + ' 组（ul ' + ulCount + ' / ol ' + olCount + '），超过 2 组（改用段落或表格）');
  const tableCount = (body.match(/<table>/g) || []).length;
  if (tableCount > 3) problems.push('表格 ' + tableCount + ' 张，超过 3 张');

  // 7. 小节数与字数
  const h3Count = h2s.length ? [...body.matchAll(/<h3 id="sec-/g)].length : 0;
  if (h3Count < 8 || h3Count > 18) problems.push('h3 小节 ' + h3Count + ' 个，应为 8–18 个');
  const text = body.replace(/<[^>]+>/g, '');
  const cjk = (text.match(/[一-鿿]/g) || []).length;
  if (cjk < 4500) problems.push('中文可见字数 ' + cjk + '，少于 4500（建议 5500–9500）');

  if (!source) problems.push('缺少源稿：docs/observable-ops-source/' + chapter.source + '.md');

  if (problems.length) {
    failed++;
    console.log('✗ ' + no + ' ' + chapter.kicker + ' ' + chapter.title);
    problems.forEach((p) => console.log('  · ' + p));
  } else {
    console.log(
      '✓ ' + no + ' ' + chapter.kicker + ' ' + chapter.title +
        ' · 目录 ' + tocCount + ' 条 · 段落 ' + h2s.length + ' · 小节 ' + h3Count +
        ' · 中文 ' + cjk + ' 字 · 表格 ' + tableCount + ' · 列表 ' + (ulCount + olCount)
    );
  }
});

if (failed) {
  console.log('\n共 ' + failed + ' 篇未通过结构自检。');
  process.exitCode = 1;
}

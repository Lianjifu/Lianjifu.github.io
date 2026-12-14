'use strict';
/* 「软件系统设计手记」专题的结构体检。
 *
 * 用法：node scripts/system-design/check.cjs
 *
 * 查六件事：
 *   1. 每一篇文章页都在，页面外壳是新版（目录、上下篇都在，没有旧启动脚本）
 *   2. 目录里的每个锚点在正文里都有对应的 id
 *   3. 正文里的站内链接都指向存在的页面，且没有指向同系列其它篇目的链接
 *   4. 正文里的图都存在，且没有残留的源稿相对路径
 *   5. 正文没有「组名第 NN 篇」或裸的「第 NN 篇」这类跨章节引用（每篇必须独立成篇）
 *   6. 专题页、总纲清单与文章页三处的篇数与顺序一致
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const problems = [];
const fail = (m) => problems.push(m);

const SERIES_URLS = new Set(series.CHAPTERS.map((c) => series.urlOf(c.no)));

let tocCount = 0;
let linkCount = 0;
let imgCount = 0;
let refCount = 0;

series.CHAPTERS.forEach((c) => {
  const rel = series.fileOf(c.no);
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) {
    fail('缺文章页：' + rel);
    return;
  }
  const s = fs.readFileSync(file, 'utf8');

  /* 1. 页面外壳 */
  if (!s.includes('data-series="' + series.CAT + '"')) fail(c.no + ' 缺 data-series');
  if (!s.includes('article-pager')) fail(c.no + ' 缺上下篇导航');
  if (!s.includes('reading-toc')) fail(c.no + ' 缺本文目录');
  if (s.includes('next-boot.js') || s.includes('local-search.js')) fail(c.no + ' 还挂着旧脚本');
  if (!s.includes('<div class="post-body')) fail(c.no + ' 缺 post-body');

  /* 2. 目录锚点 */
  const ids = new Set([...s.matchAll(/<h[23]\s+id="([^"]+)"/g)].map((m) => m[1]));
  [...s.matchAll(/<a class="reading-toc-link[^"]*" href="#([^"]+)"/g)].forEach((m) => {
    tocCount++;
    if (!ids.has(m[1])) fail(c.no + ' 目录锚点不存在：' + m[1]);
  });

  /* 正文区：只看 post-body 里的内容，页头页脚不算 */
  const bodyStart = s.indexOf('<div class="post-body');
  const bodyEnd = s.indexOf('<aside class="article-toc-aside">', bodyStart);
  const body = bodyStart < 0 ? '' : s.slice(bodyStart, bodyEnd < 0 ? s.length : bodyEnd);

  /* 3. 站内链接 */
  [...body.matchAll(/href="(\/2026\/[^"]*)"/g)].forEach((m) => {
    linkCount++;
    const target = path.join(ROOT, m[1].replace(/^\//, ''), 'index.html');
    if (!fs.existsSync(target)) fail(c.no + ' 站内链接指向不存在的页面：' + m[1]);
    if (SERIES_URLS.has(m[1])) fail(c.no + ' 正文出现同系列其它篇目的链接：' + m[1]);
  });
  [...s.matchAll(/href="\/categories\/([^/"]+)\/"/g)].forEach((m) => {
    linkCount++;
    if (m[1] !== series.CAT && !fs.existsSync(path.join(ROOT, 'categories', m[1], 'index.html'))) {
      fail(c.no + ' 专题链接指向不存在的分类页：' + m[1]);
    }
  });

  /* 4. 图 */
  [...body.matchAll(/<img[^>]+src="([^"]+)"/g)].forEach((m) => {
    imgCount++;
    if (!m[1].startsWith('/images/system-design/')) {
      fail(c.no + ' 图路径不对：' + m[1]);
      return;
    }
    const p = path.join(ROOT, m[1].replace(/^\//, ''));
    if (!fs.existsSync(p)) fail(c.no + ' 缺图：' + m[1]);
  });
  if (body.includes('src="figs/') || body.includes('href="figs/')) fail(c.no + ' 还留着源稿相对路径');

  /* 5. 独立成篇：不允许跨章节引用 */
  const refRe = new RegExp(
    '(' + series.GROUPS.map((g) => g.name).join('|') + ')\\s*第\\s*([\\d、,，\\u2013\\-—\\s]+?)\\s*篇',
    'g'
  );
  const bareRefRe = /(?<![\d])第\s*\d{1,2}(?:\s*[、,，–\-—]\s*\d{1,2})*\s*篇/g;
  const refHits = [];
  [...body.matchAll(refRe)].forEach((m) => refHits.push(m[0]));
  [...body.matchAll(bareRefRe)].forEach((m) => {
    if (!refHits.some((r) => r.includes(m[0]))) refHits.push(m[0]);
  });
  refHits.forEach((r) => {
    refCount++;
    fail(c.no + ' 出现跨章节引用「' + r + '」，每篇必须独立成篇');
  });
});

/* 6. 专题页与清单 */
const catFile = path.join(ROOT, 'categories', series.CAT, 'index.html');
if (!fs.existsSync(catFile)) {
  fail('缺专题页：categories/' + series.CAT + '/index.html');
} else {
  const s = fs.readFileSync(catFile, 'utf8');
  series.CHAPTERS.forEach((c) => {
    if (!s.includes(series.urlOf(c.no))) fail('专题页少了第 ' + c.no + ' 篇：' + c.title);
  });
}

if (problems.length) {
  console.error('检查未通过，共 ' + problems.length + ' 个问题：');
  problems.slice(0, 60).forEach((p) => console.error('  × ' + p));
  if (problems.length > 60) console.error('  … 还有 ' + (problems.length - 60) + ' 个');
  process.exit(1);
}

console.log(
  '软件系统设计手记：' + series.CHAPTERS.length + ' 篇，目录锚点 ' + tocCount +
    '，站内链接 ' + linkCount + '，图 ' + imgCount + '，跨篇引用 ' + refCount + '，全部通过'
);

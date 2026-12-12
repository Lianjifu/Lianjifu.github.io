'use strict';
/* 从冻结的源稿生成「系统设计实战手记」专题的文章页。
 *
 * 用法：
 *   node scripts/system-design-practice/build.cjs          全部 25 篇
 *   node scripts/system-design-practice/build.cjs 12       只生成第 12 篇
 *
 * 输入：
 *   docs/system-design-practice-source/<NN>-<slug>.md   源稿
 *   scripts/system-design-practice/series.cjs            篇号 ↔ 标题 ↔ URL ↔ 日期
 *
 * 输出：
 *   2026/12/DD/system-design-practice-NN-<slug>/index.html
 *
 * 标题层级：文章大标题是 h1，源稿的「### x.y」落到 h2，「#### x.y.z」落到 h3，
 * 小节编号（2.1、2.3.1…）原样留在标题文字里，正文里的 §x.y.z 引用因此仍然对得上。
 */
const fs = require('fs');
const path = require('path');
const { mdToHtml, esc } = require('../system-design/md.cjs');
const { rewriteRefs, rewriteSecs, rewriteShorthand, rewriteSelf } = require('./refs.cjs');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/system-design-practice-source');
const SHELL = path.join(ROOT, '2026/11/07/openclaw-01-overview/index.html');

/* portal.css 的版本号跟着首页走：写死在这里会随全站升级而过期，重建时把整站降回旧版本 */
const PORTAL_CSS_V = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/\/css\/portal\.css\?v=(\d+)/)[1];

/* ---------- 源稿解析 ---------- */

function parseFrontMatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) throw new Error('源稿缺 front matter');
  const meta = {};
  m[1].split('\n').forEach((l) => {
    const i = l.indexOf(':');
    if (i > 0) meta[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  });
  return { meta, body: text.slice(m[0].length) };
}

function slugify(title) {
  return String(title)
    .replace(/^\d+(\.\d+)*\.?[\s　]*/, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

/* 返回 { lead, sections: [{ no, title, id, body, subs: [{ no, title, id, body }] }] } */
function parseSource(text) {
  const lines = text.split('\n');
  const lead = [];
  const sections = [];
  let cur = null;
  let sub = null;

  const flushSub = () => {
    if (cur && sub) {
      cur.subs.push(sub);
      sub = null;
    }
  };
  const flushSec = () => {
    flushSub();
    if (cur) sections.push(cur);
    cur = null;
  };

  for (const l of lines) {
    const h3 = l.match(/^###\s+(.+?)\s*$/);
    if (h3) {
      flushSec();
      const title = h3[1];
      const num = title.match(/^(\d+(?:\.\d+)*)/);
      cur = { no: num ? num[1] : '', title, id: '', body: [], subs: [] };
      continue;
    }
    const h4 = l.match(/^####\s+(.+?)\s*$/);
    if (h4) {
      flushSub();
      if (!cur) throw new Error('h4 出现在 h3 之前：' + l);
      const title = h4[1];
      const num = title.match(/^(\d+(?:\.\d+)*)/);
      sub = { no: num ? num[1] : '', title, id: '', body: [] };
      continue;
    }
    if (sub) sub.body.push(l);
    else if (cur) cur.body.push(l);
    else lead.push(l);
  }
  flushSec();
  if (!sections.length) throw new Error('源稿里没有小节');
  return { lead, sections };
}

/* ---------- 正文上下文 ---------- */

const ctx = {
  rewriteRefs: (t) =>
    rewriteSelf(rewriteShorthand(rewriteSecs(rewriteRefs(t, series), series), series)),
};

/* 代码块里的「§2.3.7」也要换：ASCII 图里的小节号是给人看的标签 */
function rewriteCodeBlocks(html) {
  return html.replace(/<pre><code([^>]*)>([\s\S]*?)<\/code><\/pre>/g, (m, attrs, code) =>
    '<pre><code' + attrs + '>' + rewriteSelf(rewriteSecs(code, series)) + '</code></pre>'
  );
}

/* 小节标题里的编号也跟着换：总纲第 02 章的「2.3.1」在本专题里是第 04 篇的「4.3.1」 */
function remapTitle(title, src) {
  let t = title;
  if (typeof src === 'number') {
    const flat = series.FLAT_OF_SRC[src];
    if (flat) t = t.replace(/^\d+(\.\d+)*/, (m) => m.replace(/^\d+/, String(flat)));
  }
  return rewriteSelf(t);
}

/* ---------- 组装正文 ---------- */

function buildBody(src, no, srcChapter) {
  const out = [];
  const toc = [];

  src.sections.forEach((sec, si) => {
    const title = remapTitle(sec.title, srcChapter);
    sec.id = 'sdp-' + no + '-' + (si + 1) + '-' + slugify(title);
    out.push('<h2 id="' + sec.id + '">' + esc(title) + '</h2>');
    toc.push({ level: 2, id: sec.id, text: title });
    const body = rewriteCodeBlocks(mdToHtml(sec.body, ctx));
    if (body.trim()) out.push(body);
    sec.subs.forEach((sub, sj) => {
      const subTitle = remapTitle(sub.title, srcChapter);
      sub.id = 'sdp-' + no + '-' + (si + 1) + '-' + (sj + 1) + '-' + slugify(subTitle);
      out.push('<h3 id="' + sub.id + '">' + esc(subTitle) + '</h3>');
      const sbody = rewriteCodeBlocks(mdToHtml(sub.body, ctx));
      if (sbody.trim()) out.push(sbody);
    });
  });

  const lead = rewriteCodeBlocks(mdToHtml(src.lead, ctx));
  if (lead.trim()) out.unshift(lead);

  return { body: out.join('\n\n'), toc };
}

/* ---------- 组装整页 ---------- */

function buildPage(chapter, body, toc, prev, next, desc) {
  const date = series.dateOf(chapter.no);
  const group = series.groupByKey[chapter.group];
  const shell = fs.readFileSync(SHELL, 'utf8');
  const sprite = shell.slice(
    shell.indexOf('<svg\n      class="icon-definitions"'),
    shell.indexOf('</svg>', shell.indexOf('<svg\n      class="icon-definitions"')) + 6
  );
  const header = shell.slice(
    shell.indexOf('<header class="portal-header"'),
    shell.indexOf('</header>', shell.indexOf('<header class="portal-header"')) + 9
  );
  const footer = shell.slice(shell.indexOf('<footer class="portal-footer">'));

  const tocHtml =
    '<aside class="article-toc-aside"><details class="reading-toc"><summary>本文目录</summary><nav aria-label="本文目录">' +
    toc.map((t) => '<a class="reading-toc-link level-' + t.level + '" href="#' + t.id + '">' + esc(t.text) + '</a>').join('') +
    '</nav></details></aside>';

  const pager =
    '<nav class="article-pager" aria-label="专题阅读导航">' +
    '<div>' +
    (prev ? '<a href="' + prev.url + '"><small>← 上一篇</small><span>' + esc(prev.title) + '</span></a>' : '') +
    '</div><div>' +
    (next ? '<a href="' + next.url + '"><small>下一篇 →</small><span>' + esc(next.title) + '</span></a>' : '') +
    '</div><a class="article-series-return" href="/categories/' + series.CAT + '/">返回' + series.SERIES + ' ↗</a></nav>';

  const url = 'https://www.lianjifu.cn' + series.urlOf(chapter.no);
  const kicker = group.name + ' ' + chapter.no + ' ·';
  const pageTitle = group.name + ' ' + chapter.no + ' · ' + chapter.title;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=2">
  <meta name="theme-color" content="#0f172a">
  <title>${esc(pageTitle)} | ${series.SERIES}</title>
  <meta name="description" content="${esc(desc)}">
  <meta property="og:type" content="article">
  <meta property="og:title" content="${esc(pageTitle)}">
  <meta property="og:url" content="${url}">
  <meta property="og:site_name" content="LianJiFu'blogs">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:locale" content="zh_CN">
  <meta property="og:image" content="http://lianjifu.cn/uploads/avatar.png">
  <meta property="article:published_time" content="${date}T10:00:00.000Z">
  <meta property="article:modified_time" content="${date}T12:00:00.000Z">
  <meta property="article:author" content="JiFuLian">
  <meta property="article:tag" content="system-design-practice">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:image" content="http://lianjifu.cn/uploads/avatar.png">
  <link rel="canonical" href="${url}">
  <link rel="alternate" href="/atom.xml" title="LianJiFu'blogs" type="application/atom+xml">
  <link rel="preconnect" href="https://cdn.jsdelivr.net">
  <link rel="stylesheet" href="/css/2026.css?v=2">
  <link rel="stylesheet" href="/css/portal.css?v=${PORTAL_CSS_V}">
  <link rel="stylesheet" href="/css/article.css?v=8">
  <link rel="stylesheet" href="/css/system-design-practice-series.css?v=1">
  <script src="/js/portal.js?v=7" defer></script>
  <script src="/js/article-reader.js?v=2" defer></script>
  <script src="/js/article-diagrams.js?v=13" defer></script>
</head>
<body id="top" class="page-post personal-article" data-series="${series.CAT}">${sprite}
${header}
<main id="main">
  <article class="post-block" itemscope itemtype="https://schema.org/Article">
    <header class="post-header">
      <div class="article-breadcrumb"><a href="/archives/">博客</a><span>/</span><a href="/categories/${series.CAT}/">${series.SERIES}</a></div>
      <span class="article-kicker">${kicker}</span>
      <h1 class="post-title" itemprop="name headline">${esc(chapter.title)}</h1>
      <div class="post-meta">
        <span class="post-meta-item"><span class="post-meta-item-icon"><svg class="icon meta-icon" aria-hidden="true"><use href="#i-calendar" /></svg></span><span class="post-meta-item-text">发表于</span><time datetime="${date}T10:00:00+08:00">${date}</time></span>
        <span class="post-meta-item"><span class="post-meta-item-icon"><svg class="icon meta-icon" aria-hidden="true"><use href="#i-folder" /></svg></span><span class="post-meta-item-text">分类于</span><span itemprop="about" itemscope itemtype="http://schema.org/Thing"><a href="/categories/${series.CAT}/" itemprop="url" rel="index"><span itemprop="name">${series.SERIES}</span></a></span></span>
      </div>
    </header>
    <div class="article-reading-layout">
      <div class="post-body" itemprop="articleBody" data-toc-mode="h2">
${body}
</div>${tocHtml}
    </div>
    ${pager}
  </article>
</main>
${footer}`;
}

/* ---------- 入口 ---------- */

const only = process.argv[2];
const targets = only
  ? series.CHAPTERS.filter((c) => c.no === only || String(c.flat) === only)
  : series.CHAPTERS;

if (!targets.length) throw new Error('没有这一篇：' + only);

let failed = 0;
targets.forEach((chapter) => {
  try {
    const srcFile = path.join(SRC_DIR, chapter.source + '.md');
    if (!fs.existsSync(srcFile)) throw new Error('缺源稿：' + path.relative(ROOT, srcFile));
    const { meta, body: text } = parseFrontMatter(fs.readFileSync(srcFile, 'utf8'));
    const src = parseSource(text);
    const { body, toc } = buildBody(src, chapter.no, chapter.src);
    const i = series.CHAPTERS.findIndex((c) => c.no === chapter.no);
    const prev = i > 0 ? { url: series.urlOf(series.CHAPTERS[i - 1].no), title: series.CHAPTERS[i - 1].title } : null;
    const next =
      i < series.CHAPTERS.length - 1
        ? { url: series.urlOf(series.CHAPTERS[i + 1].no), title: series.CHAPTERS[i + 1].title }
        : null;
    const page = buildPage(chapter, body, toc, prev, next, meta.desc || '');
    const outDir = path.join(ROOT, series.dirOf(chapter.no), series.slugOf(chapter.no));
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'index.html'), page);
    console.log(
      '写入 ' + path.relative(ROOT, outDir) + '/index.html' +
        '  小节 ' + src.sections.length +
        ' · 目录 ' + toc.length +
        ' · 正文 ' + body.length + ' 字符'
    );
  } catch (err) {
    failed++;
    console.error('× ' + chapter.no + ' ' + chapter.title + '：' + err.message);
  }
});

if (failed) {
  console.error('\n' + failed + ' 篇失败');
  process.exit(1);
}

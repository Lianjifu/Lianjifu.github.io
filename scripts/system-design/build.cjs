'use strict';
/* 从冻结的源稿生成「软件系统设计手记」和「Agent OS 设计手记」的文章页。
 *
 * 用法：
 *   node scripts/system-design/build.cjs          两个专题的全部文章
 *   node scripts/system-design/build.cjs 12       只生成第 12 篇
 *   node scripts/system-design/build.cjs agent-os-00   只生成 Agent OS 设计手记的第 00 篇
 *
 * 输入：
 *   docs/system-design-source/<NN>-<slug>.md   源稿（Agent OS 设计手记是 agent-os-<NN>-<slug>.md）
 *   scripts/system-design/series.cjs            篇号 ↔ 标题 ↔ URL ↔ 日期
 *
 * 输出：
 *   2026/12/DD/system-design-NN-<slug>/index.html
 */
const fs = require('fs');
const path = require('path');
const { mdToHtml, rewriteRefs } = require('./md.cjs');
const series = require('./series.cjs');
const { byCat } = require('../series-catalog.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/system-design-source');
const SHELL = path.join(ROOT, '2026/11/07/openclaw-01-overview/index.html');

/* portal.css 与 portal.js 的版本号跟着首页走：写死在这里会随全站升级而过期，重建时把整站降回旧版本 */
const HOME_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const PORTAL_CSS_V = HOME_HTML.match(/\/css\/portal\.css\?v=(\d+)/)[1];
const PORTAL_JS_V = HOME_HTML.match(/\/js\/portal\.js\?v=(\d+)/)[1];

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
    .slice(0, 48);
}

/* 返回 { lead, chapters: [{ title, id, pre, sections: [{ no, title, id, body }] }] } */
function parseSource(text) {
  const lines = text.split('\n');
  const chapters = [];
  let lead = [];
  let cur = null;
  let sec = null;

  const flushSec = () => {
    if (cur && sec) cur.sections.push(sec);
    sec = null;
  };
  const flushChapter = () => {
    flushSec();
    if (cur) chapters.push(cur);
    cur = null;
  };

  for (const l of lines) {
    const h2 = l.match(/^##\s+(.+?)\s*$/);
    if (h2) {
      flushChapter();
      const title = h2[1];
      cur = { title, id: '', pre: [], sections: [] };
      continue;
    }
    const h3 = l.match(/^###\s+(.+?)\s*$/);
    if (h3) {
      flushSec();
      if (!cur) throw new Error('h3 出现在 h2 之前：' + l);
      const title = h3[1];
      const num = title.match(/^(\d+(?:\.\d+)*)/);
      sec = {
        no: num ? num[1] : '',
        title,
        id: '',
        body: [],
      };
      continue;
    }
    if (/^####\s+/.test(l)) continue; // h4 源稿里不用
    if (cur && sec) sec.body.push(l);
    else if (cur) cur.pre.push(l);
    else lead.push(l);
  }
  flushChapter();
  if (!chapters.length) throw new Error('源稿里没有章节');
  return { lead, chapters };
}

/* ---------- 正文上下文 ---------- */

const ctx = {
  rewriteRefs: (t) => rewriteRefs(t, series.flatOf),
  imgHref: (src) => '/images/system-design/' + String(src).replace(/^figs\//, ''),
  linkHref: (href) => {
    if (/^(https?:|#|\/)/.test(href)) return href;
    const m = href.match(/^([a-z0-9-]+)\.html$/i);
    if (m) {
      const ch = series.CHAPTERS.find((c) => c.slug === m[1]);
      if (ch) return series.urlOf(ch.no);
    }
    return href;
  },
};

/* ---------- 组装正文 ---------- */

function buildBody(src, flatNo) {
  const out = [];
  const toc = [];

  src.chapters.forEach((ch, ci) => {
    /* 标题里的「组名第 NN 篇」同样要换成全站编号 */
    ch.title = ctx.rewriteRefs(ch.title);
    ch.id = 'sd-' + flatNo + '-' + (ci + 1) + '-' + slugify(ch.title);
    out.push('<h2 id="' + ch.id + '">' + ch.title + '</h2>');
    toc.push({ level: 2, id: ch.id, text: ch.title });
    const pre = mdToHtml(ch.pre, ctx);
    if (pre.trim()) out.push(pre);
    ch.sections.forEach((sec, si) => {
      sec.title = ctx.rewriteRefs(sec.title);
      sec.id = 'sd-' + flatNo + '-' + (ci + 1) + '-' + (si + 1) + '-' + slugify(sec.title);
      out.push('<h3 id="' + sec.id + '">' + sec.title + '</h3>');
      toc.push({ level: 3, id: sec.id, text: sec.title });
      const body = mdToHtml(sec.body, ctx);
      if (body.trim()) out.push(body);
    });
  });

  const lead = mdToHtml(src.lead, ctx);
  if (lead.trim()) out.unshift(lead);

  return { body: out.join('\n\n'), toc };
}

/* ---------- 组装整页 ---------- */

/* 只有正文里带容量估算器的篇章才挂这两个资源 */
const CALC_MARK = 'sd-calc';

function buildPage(chapter, body, toc, prev, next, desc) {
  const withCalc = body.includes(CALC_MARK);
  const extraAssets = withCalc
    ? '  <link rel="stylesheet" href="/css/system-design-calc.css?v=1">\n'
    : '';
  const extraScripts = withCalc
    ? '  <script src="/js/system-design-calc.js?v=1" defer></script>\n'
    : '';
  const date = series.dateOf(chapter.no);
  const group = series.groupByKey[chapter.group];
  const { cat, name } = byCat[series.categoryOf(chapter)];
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
    toc.map((t) => '<a class="reading-toc-link level-' + t.level + '" href="#' + t.id + '">' + t.text + '</a>').join('') +
    '</nav></details></aside>';

  const pager =
    '<nav class="article-pager" aria-label="专题阅读导航">' +
    '<div>' +
    (prev ? '<a href="' + prev.url + '"><small>← 上一篇</small><span>' + prev.title + '</span></a>' : '') +
    '</div><div>' +
    (next ? '<a href="' + next.url + '"><small>下一篇 →</small><span>' + next.title + '</span></a>' : '') +
    '</div><a class="article-series-return" href="/categories/' + cat + '/">返回 ' + name + ' ↗</a></nav>';

  const url = 'https://www.lianjifu.cn' + series.urlOf(chapter.no);
  const kicker = group.name + ' ' + series.readingNumber(chapter) + ' ·';
  const pageTitle = kicker + ' ' + chapter.title;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=2">
  <meta name="theme-color" content="#0f172a">
  <title>${pageTitle} | ${name}</title>
  <meta name="description" content="${desc}">
  <meta property="og:type" content="article">
  <meta property="og:title" content="${pageTitle}">
  <meta property="og:url" content="${url}">
  <meta property="og:site_name" content="LianJiFu'blogs">
  <meta property="og:description" content="${desc}">
  <meta property="og:locale" content="zh_CN">
  <meta property="og:image" content="http://lianjifu.cn/uploads/avatar.png">
  <meta property="article:published_time" content="${date}T10:00:00.000Z">
  <meta property="article:modified_time" content="${date}T12:00:00.000Z">
  <meta property="article:author" content="JiFuLian">
  <meta property="article:tag" content="${cat}">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:image" content="http://lianjifu.cn/uploads/avatar.png">
  <link rel="canonical" href="${url}">
  <link rel="alternate" href="/atom.xml" title="LianJiFu'blogs" type="application/atom+xml">
  <link rel="preconnect" href="https://cdn.jsdelivr.net">
  <link rel="stylesheet" href="/css/2026.css?v=2">
  <link rel="stylesheet" href="/css/portal.css?v=${PORTAL_CSS_V}">
  <link rel="stylesheet" href="/css/article.css?v=8">
  <link rel="stylesheet" href="/css/system-design-series.css?v=2">
${extraAssets}  <script src="/js/portal.js?v=${PORTAL_JS_V}" defer></script>
  <script src="/js/article-reader.js?v=3" defer></script>
  <script src="/js/article-diagrams.js?v=13" defer></script>
${extraScripts}</head>
<body id="top" class="page-post personal-article" data-series="${cat}">${sprite}
${header}
<main id="main">
  <article class="post-block" itemscope itemtype="https://schema.org/Article">
    <header class="post-header">
      <div class="article-breadcrumb"><a href="/archives/">博客</a><span>/</span><a href="/categories/${cat}/">${name}</a></div>
      <span class="article-kicker">${kicker}</span>
      <h1 class="post-title" itemprop="name headline">${chapter.title}</h1>
      <div class="post-meta">
        <span class="post-meta-item"><span class="post-meta-item-icon"><svg class="icon meta-icon" aria-hidden="true"><use href="#i-calendar" /></svg></span><span class="post-meta-item-text">发表于</span><time datetime="${date}T10:00:00+08:00">${date}</time></span>
        <span class="post-meta-item"><span class="post-meta-item-icon"><svg class="icon meta-icon" aria-hidden="true"><use href="#i-folder" /></svg></span><span class="post-meta-item-text">分类于</span><span itemprop="about" itemscope itemtype="http://schema.org/Thing"><a href="/categories/${cat}/" itemprop="url" rel="index"><span itemprop="name">${name}</span></a></span></span>
      </div>
    </header>
    <div class="article-reading-layout">
      <div class="post-body" itemprop="articleBody">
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
    const { body, toc } = buildBody(src, chapter.anchor);
    const i = series.CHAPTERS.findIndex((c) => c.no === chapter.no);
    const prevChapter = series.CHAPTERS[i - 1];
    const nextChapter = series.CHAPTERS[i + 1];
    const cat = series.categoryOf(chapter);
    const prev = prevChapter && series.categoryOf(prevChapter) === cat
      ? { url: series.urlOf(prevChapter.no), title: prevChapter.title }
      : null;
    const next = nextChapter && series.categoryOf(nextChapter) === cat
      ? { url: series.urlOf(nextChapter.no), title: nextChapter.title }
      : null;
    const page = buildPage(chapter, body, toc, prev, next, meta.desc || '');
    const outDir = path.join(ROOT, series.dirOf(chapter.no), series.slugOf(chapter.no));
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'index.html'), page);
    console.log(
      '写入 ' + path.relative(ROOT, outDir) + '/index.html' +
        '  章 ' + src.chapters.length +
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

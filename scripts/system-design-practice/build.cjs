'use strict';
/* 从源稿生成「系统设计实战手记」专题的文章页。
 *
 * 用法：
 *   node scripts/system-design-practice/build.cjs          全部 25 篇
 *   node scripts/system-design-practice/build.cjs 04       只生成第 04 篇
 *   node scripts/system-design-practice/build.cjs --all    全部 25 篇
 *
 * 输入：
 *   docs/system-design-practice-source/<NN>-<slug>.md
 *   scripts/system-design-practice/series.cjs
 *
 * 源稿格式：
 *   ---
 *   title: ...
 *   desc: ...
 *   type: method | design
 *   ---
 *   > 引言引用块（2–3 段）
 *   ## 不带编号的小节标题（构建时补 1. 2. …）
 *   ### 不带编号的子小节（构建时补 1.1）
 *
 * 每篇的编号从 1 重新开始，不继承任何外部章节号。
 */
const fs = require('fs');
const path = require('path');
const { mdToHtml, esc } = require('./md.cjs');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/system-design-practice-source');
const SHELL = path.join(ROOT, '2026/11/07/openclaw-01-overview/index.html');
const SERIES_CSS_V = 3;
const mdOpts = { imgHref: (src) => String(src).replace(/^figs\//, '/images/system-design-practice/') };

const PORTAL_CSS_V = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/\/css\/portal\.css\?v=(\d+)/)[1];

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

function parseSource(text) {
  const lines = text.split('\n');
  const lead = [];
  const sections = [];
  let cur = null;
  let sub = null;
  let subsub = null;

  const flushSubsub = () => {
    if (sub && subsub) {
      sub.children.push(subsub);
      subsub = null;
    }
  };
  const flushSub = () => {
    flushSubsub();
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

  let inFence = false;
  for (const l of lines) {
    if (/^```/.test(l)) inFence = !inFence;
    if (!inFence) {
      const h2 = l.match(/^##\s+(.+?)\s*$/);
      if (h2 && !/^###/.test(l)) {
        flushSec();
        cur = { title: h2[1], body: [], subs: [] };
        continue;
      }
      const h3 = l.match(/^###\s+(.+?)\s*$/);
      if (h3 && !/^####/.test(l)) {
        flushSub();
        if (!cur) throw new Error('### 出现在 ## 之前：' + l);
        sub = { title: h3[1], body: [], children: [] };
        continue;
      }
      const h4 = l.match(/^####\s+(.+?)\s*$/);
      if (h4) {
        flushSubsub();
        if (!sub) throw new Error('#### 出现在 ### 之前：' + l);
        subsub = { title: h4[1], body: [] };
        continue;
      }
    }
    if (subsub) subsub.body.push(l);
    else if (sub) sub.body.push(l);
    else if (cur) cur.body.push(l);
    else lead.push(l);
  }
  flushSec();
  if (!sections.length) throw new Error('源稿里没有 ## 小节');
  return { lead, sections };
}

function buildBody(src, chapter) {
  const out = [];
  const toc = [];
  const leadHtml = mdToHtml(src.lead, mdOpts);
  if (!leadHtml.trim()) throw new Error('缺少引言引用块');
  out.push(leadHtml);

  src.sections.forEach((sec, si) => {
    if (/^\d/.test(sec.title)) throw new Error('源稿标题不要自己写编号：' + sec.title);
    const secNo = si + 1;
    const secTitle = secNo + '. ' + sec.title;
    const secId = 'sdp-' + chapter.no + '-' + secNo + '-' + slugify(sec.title);
    out.push('<h2 id="' + secId + '">' + esc(secTitle) + '</h2>');
    toc.push({ level: 2, id: secId, text: secTitle });
    const body = mdToHtml(sec.body, mdOpts);
    if (body.trim()) out.push(body);
    sec.subs.forEach((sub, sj) => {
      if (/^\d/.test(sub.title)) throw new Error('源稿子标题不要自己写编号：' + sub.title);
      const subNo = sj + 1;
      const subTitle = secNo + '.' + subNo + ' ' + sub.title;
      const subId = 'sdp-' + chapter.no + '-' + secNo + '-' + subNo + '-' + slugify(sub.title);
      out.push('<h3 id="' + subId + '">' + esc(subTitle) + '</h3>');
      const sbody = mdToHtml(sub.body, mdOpts);
      if (sbody.trim()) out.push(sbody);
      sub.children.forEach((ch, cj) => {
        const chTitle = secNo + '.' + subNo + '.' + (cj + 1) + ' ' + ch.title;
        out.push('<h4 id="' + subId + '-' + (cj + 1) + '">' + esc(chTitle) + '</h4>');
        const cbody = mdToHtml(ch.body, mdOpts);
        if (cbody.trim()) out.push(cbody);
      });
    });
  });

  return { body: out.join('\n\n'), toc };
}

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
  <link rel="stylesheet" href="/css/system-design-practice-series.css?v=${SERIES_CSS_V}">
  <script src="/js/portal.js?v=7" defer></script>
  <script src="/js/article-reader.js?v=3" defer></script>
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

const arg = process.argv[2];
const only = arg && arg !== '--all' ? arg : null;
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
    if (!meta.desc) throw new Error('front matter 缺 desc');
    const src = parseSource(text);
    const { body, toc } = buildBody(src, chapter);
    const i = series.CHAPTERS.findIndex((c) => c.no === chapter.no);
    const prev = i > 0 ? { url: series.urlOf(series.CHAPTERS[i - 1].no), title: series.CHAPTERS[i - 1].title } : null;
    const next =
      i < series.CHAPTERS.length - 1
        ? { url: series.urlOf(series.CHAPTERS[i + 1].no), title: series.CHAPTERS[i + 1].title }
        : null;
    const page = buildPage(chapter, body, toc, prev, next, meta.desc);
    const outDir = path.join(ROOT, series.dirOf(chapter.no), series.slugOf(chapter.no));
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'index.html'), page);
    const diagrams = (body.match(/class="mermaid"/g) || []).length;
    const figures = (body.match(/class="sdp-figure"/g) || []).length;
    console.log(
      '写入 ' + path.relative(ROOT, outDir) + '/index.html' +
        '  小节 ' + src.sections.length +
        ' · 小节锚点 ' + (body.split('<h3 ').length - 1) +
        ' · 图 ' + diagrams +
        ' · SVG ' + figures +
        ' · 正文 ' + body.length + ' 字符'
    );
  } catch (err) {
    failed++;
    console.error('× ' + chapter.no + ' ' + chapter.title + '：' + err.message);
  }
});

if (failed) {
  console.error('\n× ' + failed + ' 篇生成失败');
  process.exit(1);
}

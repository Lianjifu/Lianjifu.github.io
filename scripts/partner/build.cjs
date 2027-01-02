'use strict';
/* 从冻结的源稿生成「企智搭 · 数字伙伴」专题的文章页。
 *
 * 用法：node scripts/partner/build.cjs <篇号>
 *   例：node scripts/partner/build.cjs 01
 *
 * 输入：
 *   docs/partner-source/<source>.md   源稿（章节骨架 + 正文 + mermaid）
 *   scripts/partner/series.cjs         篇号 ↔ 标题 ↔ URL ↔ 日期
 *
 * 输出：
 *   2026/12/DD/partner-NN-<slug>/index.html
 */
const fs = require('fs');
const path = require('path');
const { mdToHtml } = require('./md.cjs');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/partner-source');
const SHELL = path.join(ROOT, '2026/11/07/openclaw-01-overview/index.html');

/* portal.css 的版本号跟着首页走：写死在这里会随全站升级而过期，重建时把整站降回旧版本 */
const PORTAL_CSS_V = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/\/css\/portal\.css\?v=(\d+)/)[1];

/* ---------- 锚点 ---------- */
/* 与「智能运维可观测」专题同款：partner-<章>-<标题> / partner-<章>-<节>-<标题> */
function slugify(title) {
  return title
    .replace(/^\d+(\.\d+)*\.?[\s　]*/, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/* ---------- 解析源稿 ---------- */
/* 返回 { lead, chapters: [{ no, title, id, sections: [{ no, title, id, body }] }] } */
function parseSource(text) {
  const lines = text.split('\n');
  const chapters = [];
  let lead = [];
  let title = '';
  let cur = null;
  let sec = null;
  /* 小节正文按块存：普通文本块与 h4 小标题块交替，保证正文顺序不变 */
  let part = null;

  /* 首行的一级标题是本篇的题名 */
  const first = lines.findIndex((l) => l.trim());
  if (first >= 0 && /^#\s+/.test(lines[first])) {
    title = lines[first].replace(/^#\s+/, '').trim();
    lines[first] = '';
  }

  const flushPart = () => {
    part = null;
  };
  const flushSec = () => {
    if (cur && sec) cur.sections.push(sec);
    sec = null;
    flushPart();
  };
  const flushChapter = () => {
    flushSec();
    if (cur) chapters.push(cur);
    cur = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const h2 = l.match(/^##\s+(\d+)\.\s*(.+)$/);
    if (h2) {
      flushChapter();
      cur = {
        no: h2[1],
        title: h2[2].trim(),
        id: 'partner-' + h2[1] + '-' + slugify(h2[2]),
        pre: [],
        sections: [],
      };
      continue;
    }
    const h3 = l.match(/^###\s+(\d+)\.(\d+)\s+(.+)$/);
    if (h3) {
      flushSec();
      if (!cur) throw new Error('h3 出现在 h2 之前：' + l);
      sec = {
        no: h3[1] + '.' + h3[2],
        title: h3[3].trim(),
        id: 'partner-' + h3[1] + '-' + h3[2] + '-' + slugify(h3[3]),
        parts: [],
      };
      part = { kind: 'text', lines: [] };
      sec.parts.push(part);
      continue;
    }
    const h4 = l.match(/^####\s+(\d+)\.(\d+)\.(\d+)\s+(.+)$/);
    if (h4) {
      if (!sec) throw new Error('h4 出现在小节之前：' + l);
      part = {
        kind: 'h4',
        no: h4[1] + '.' + h4[2] + '.' + h4[3],
        title: h4[4].trim(),
        id: 'partner-' + h4[1] + '-' + h4[2] + '-' + h4[3] + '-' + slugify(h4[4]),
        lines: [],
      };
      sec.parts.push(part);
      continue;
    }
    if (cur && sec) {
      if (!part) {
        part = { kind: 'text', lines: [] };
        sec.parts.push(part);
      }
      part.lines.push(l);
    } else if (cur) cur.pre.push(l);
    else lead.push(l);
  }
  flushChapter();
  const leadDesc = (() => {
    const q = lead.find((l) => /^>\s?/.test(l));
    return q ? q.replace(/^>\s?/, '').trim() : '';
  })();
  return { title, lead, leadDesc, chapters };
}

/* ---------- 组装正文 ---------- */
function buildBody(src) {
  const out = [];
  const toc = [];
  /* 源稿里的插图写在 figs/ 下，发布时映射到 /images/partner/ */
  const ctx = { imgHref: (src) => '/images/partner/' + String(src).replace(/^figs\//, '') };
  /* 画布窄的图铺满栏宽；画布宽的密图按自然宽度画，容器横向滚动，字才看得清 */
  ctx.imgClass = (src) => {
    const file = path.join(ROOT, 'images/partner', String(src).replace(/^figs\//, ''));
    try {
      const head = fs.readFileSync(file, 'utf8').slice(0, 400);
      const m = head.match(/viewBox="0\s+0\s+([\d.]+)/);
      const w = m ? Number(m[1]) : 0;
      return w && w <= 1000 ? ' partner-figure--fit' : ' partner-figure--wide';
    } catch (e) {
      return ' partner-figure--wide';
    }
  };

  /* 题名与导语：题名由页面壳的 kicker + post-title 承担，正文不再重复一个 h1 */
  const leadHtml = mdToHtml(src.lead, ctx);
  if (leadHtml.trim()) out.push(leadHtml);

  src.chapters.forEach((ch) => {
    out.push('<h2 id="' + ch.id + '">' + ch.no + '. ' + ch.title + '</h2>');
    toc.push({ level: 2, id: ch.id, text: ch.no + '. ' + ch.title });
    const pre = mdToHtml(ch.pre, ctx);
    if (pre.trim()) out.push(pre);
    ch.sections.forEach((sec) => {
      out.push('<h3 id="' + sec.id + '">' + sec.no + ' ' + sec.title + '</h3>');
      toc.push({ level: 3, id: sec.id, text: sec.no + ' ' + sec.title });
      sec.parts.forEach((part) => {
        if (part.kind === 'h4') {
          out.push('<h4 id="' + part.id + '">' + part.no + ' ' + part.title + '</h4>');
          toc.push({ level: 4, id: part.id, text: part.no + ' ' + part.title });
          const sub = mdToHtml(part.lines, ctx);
          if (sub.trim()) out.push(sub);
          return;
        }
        const body = mdToHtml(part.lines, ctx);
        if (body.trim()) out.push(body);
      });
    });
  });

  return { body: out.join('\n\n'), toc };
}

/* ---------- 组装整页 ---------- */
function buildPage(chapter, body, toc, prev, next, desc) {
  const date = series.dateOf(chapter.no);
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
    '</div><a class="article-series-return" href="/categories/' + series.CAT + '/">返回' + series.SERIES + ' ↗</a></nav>';

  const url = 'https://www.lianjifu.cn' + series.urlOf(chapter.no);
  const kicker = chapter.part + ' ' + chapter.no + ' ·';
  const pageTitle = chapter.part + ' ' + chapter.no + ' · ' + chapter.title;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=2">
  <meta name="theme-color" content="#0f172a">
  <title>${pageTitle} | ${series.SERIES}</title>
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
  <meta property="article:tag" content="digital-partner">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:image" content="http://lianjifu.cn/uploads/avatar.png">
  <link rel="canonical" content="${url}">
  <link rel="alternate" href="/atom.xml" title="LianJiFu'blogs" type="application/atom+xml">
  <link rel="preconnect" href="https://cdn.jsdelivr.net">
  <link rel="stylesheet" href="/css/2026.css?v=2">
  <link rel="stylesheet" href="/css/portal.css?v=${PORTAL_CSS_V}">
  <link rel="stylesheet" href="/css/article.css?v=8">
  <link rel="stylesheet" href="/css/partner-series.css?v=6">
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
      <h1 class="post-title" itemprop="name headline">${chapter.title}</h1>
      <div class="post-meta">
        <span class="post-meta-item"><span class="post-meta-item-icon"><svg class="icon meta-icon" aria-hidden="true"><use href="#i-calendar" /></svg></span><span class="post-meta-item-text">发表于</span><time datetime="${date}T10:00:00+08:00">${date}</time></span>
        <span class="post-meta-item"><span class="post-meta-item-icon"><svg class="icon meta-icon" aria-hidden="true"><use href="#i-folder" /></svg></span><span class="post-meta-item-text">分类于</span><span itemprop="about" itemscope itemtype="http://schema.org/Thing"><a href="/categories/${series.CAT}/" itemprop="url" rel="index"><span itemprop="name">${series.SERIES}</span></a></span></span>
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
const no = process.argv[2];
if (!no) throw new Error('用法：node scripts/partner/build.cjs <篇号>');
const chapter = series.byNo[no];
if (!chapter) throw new Error('没有这一篇：' + no);

const srcFile = path.join(SRC_DIR, chapter.source + '.md');
if (!fs.existsSync(srcFile)) throw new Error('缺源稿：' + path.relative(ROOT, srcFile));
const src = parseSource(fs.readFileSync(srcFile, 'utf8'));
if (!src.chapters.length) throw new Error('源稿里没有章节：' + path.relative(ROOT, srcFile));

const { body, toc } = buildBody(src);

const order = series.CHAPTERS.map((c) => c.no);
const i = order.indexOf(no);
const prev = i > 0 ? { url: series.urlOf(order[i - 1]), title: series.byNo[order[i - 1]].title } : null;
const next = i < order.length - 1 ? { url: series.urlOf(order[i + 1]), title: series.byNo[order[i + 1]].title } : null;

const page = buildPage(chapter, body, toc, prev, next, src.leadDesc);
const outDir = path.join(ROOT, series.dirOf(no), series.slugOf(no));
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'index.html'), page);

console.log('写入 ' + path.relative(ROOT, outDir) + '/index.html');
console.log('  章 ' + src.chapters.length + ' · 节 ' + toc.filter((t) => t.level === 3).length + ' · 目录条目 ' + toc.length);
console.log('  正文长度 ' + body.length + ' 字符');

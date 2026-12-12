'use strict';
/* 从冻结的源稿生成「DeepSeek Harness 源码手记」专题的文章页。
 *
 * 用法：
 *   node scripts/deepseek-harness/build.cjs        全部六篇
 *   node scripts/deepseek-harness/build.cjs 03     只生成第 03 篇
 *
 * 输入：
 *   docs/deepseek-harness-source/<NN>-<slug>.md   源稿
 *   scripts/deepseek-harness/series.cjs           篇号 ↔ 标题 ↔ URL ↔ 日期
 *
 * 输出：
 *   2026/12/DD/deepseek-harness-NN-<slug>/index.html
 */
const fs = require('fs');
const path = require('path');
const { mdToHtml } = require('./md.cjs');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/deepseek-harness-source');
const SHELL = path.join(ROOT, '2026/11/07/openclaw-01-overview/index.html');

/* portal.css 的版本号跟着首页走：写死在这里会随全站升级而过期，重建时把整站降回旧版本 */
const PORTAL_CSS_V = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/\/css\/portal\.css\?v=(\d+)/)[1];

/* ---------- 锚点 ---------- */
/* dsh-<篇号>-<章序>-<节序>-<标题>；标题里的「一、」「3.1 」「第一章」这类前缀去掉 */
const CN_NUM = '一二三四五六七八九十';

function slugify(title) {
  return String(title)
    .replace(/^第[一二三四五六七八九十\d]+[章篇]/, '')
    .replace(/^[一二三四五六七八九十]+、/, '')
    .replace(/^\d+(\.\d+)*[、.．]?[\s　]*/, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/* ---------- 解析源稿 ---------- */
/* 返回 { lead, chapters: [{ title, id, pre, sections: [{ no, title, id, body }] }] } */
function parseSource(text) {
  const lines = text.split('\n');
  const chapters = [];
  let lead = [];
  let cur = null;
  let sec = null;
  /* 当前正文该推进哪���数组：h3 的 body，或当前 h4 的 body */
  let target = null;

  const flushSec = () => {
    if (cur && sec) cur.sections.push(sec);
    sec = null;
  };
  const flushChapter = () => {
    flushSec();
    if (cur) chapters.push(cur);
    cur = null;
    target = null;
  };

  for (const l of lines) {
    const h2 = l.match(/^##\s+(.+?)\s*$/);
    if (h2) {
      flushChapter();
      cur = { title: h2[1], id: '', pre: [], sections: [] };
      target = null;
      continue;
    }
    const h3 = l.match(/^###\s+(.+?)\s*$/);
    if (h3) {
      flushSec();
      if (!cur) throw new Error('h3 出现在 h2 之前：' + l);
      const title = h3[1];
      const num = title.match(/^(\d+)\.(\d+)/);
      sec = { no: num ? num[1] + '.' + num[2] : '', title, id: '', body: [], subs: [] };
      target = sec.body;
      continue;
    }
    const h4 = l.match(/^####\s+(.+?)\s*$/);
    if (h4) {
      if (!cur || !sec) throw new Error('h4 出现在 h3 之前：' + l);
      sec.subs.push({ title: h4[1], id: '', body: [] });
      target = sec.subs[sec.subs.length - 1].body;
      continue;
    }
    if (cur && sec) target.push(l);
    else if (cur) cur.pre.push(l);
    else lead.push(l);
  }
  flushChapter();
  if (!chapters.length) throw new Error('源稿里没有章节');
  return { lead, chapters };
}

/* ---------- 正文上下文 ---------- */

const ctx = {
  imgHref: (src) => '/images/deepseek-harness/' + String(src).replace(/^figs\//, ''),
  linkHref: (href) => href,
};

/* ---------- 组装正文 ---------- */

function buildBody(src, no) {
  const out = [];
  const toc = [];
  const used = new Set();
  /* 同一篇里锚点不能重：重复的加序号后缀 */
  const uniq = (id) => {
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
    let i = 2;
    while (used.has(id + '-' + i)) i++;
    used.add(id + '-' + i);
    return id + '-' + i;
  };

  src.chapters.forEach((ch, ci) => {
    ch.id = uniq('dsh-' + no + '-' + (ci + 1) + '-' + slugify(ch.title));
    out.push('<h2 id="' + ch.id + '">' + ch.title + '</h2>');
    toc.push({ level: 2, id: ch.id, text: ch.title });
    const pre = mdToHtml(ch.pre, ctx);
    if (pre.trim()) out.push(pre);
    ch.sections.forEach((sec, si) => {
      const n = sec.no ? sec.no.split('.')[1] : String(si + 1);
      sec.id = uniq('dsh-' + no + '-' + (ci + 1) + '-' + n + '-' + slugify(sec.title));
      out.push('<h3 id="' + sec.id + '">' + sec.title + '</h3>');
      toc.push({ level: 3, id: sec.id, text: sec.title });
      const body = mdToHtml(sec.body, ctx);
      if (body.trim()) out.push(body);
      (sec.subs || []).forEach((sub, bi) => {
        sub.id = uniq('dsh-' + no + '-' + (ci + 1) + '-' + n + '-' + (bi + 1) + '-' + slugify(sub.title));
        out.push('<h4 id="' + sub.id + '">' + sub.title + '</h4>');
        toc.push({ level: 4, id: sub.id, text: sub.title });
        const subBody = mdToHtml(sub.body, ctx);
        if (subBody.trim()) out.push(subBody);
      });
    });
  });

  const lead = mdToHtml(src.lead, ctx);
  if (lead.trim()) out.unshift(lead);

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
    '</div><a class="article-series-return" href="/categories/' + series.CAT + '/">返回' + series.SERIES + ' ↗</a>' +
    '<a class="article-series-return article-series-glossary" href="/categories/' + series.CAT + '/glossary/">查术语表 ↗</a></nav>';

  const url = 'https://www.lianjifu.cn' + series.urlOf(chapter.no);
  const kicker = '源码手记 ' + chapter.no + ' ·';
  const pageTitle = kicker + ' ' + chapter.title;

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
  <meta property="article:tag" content="${series.CAT}">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:image" content="http://lianjifu.cn/uploads/avatar.png">
  <link rel="canonical" href="${url}">
  <link rel="alternate" href="/atom.xml" title="LianJiFu'blogs" type="application/atom+xml">
  <link rel="preconnect" href="https://cdn.jsdelivr.net">
  <link rel="stylesheet" href="/css/2026.css?v=2">
  <link rel="stylesheet" href="/css/portal.css?v=${PORTAL_CSS_V}">
  <link rel="stylesheet" href="/css/article.css?v=8">
  <link rel="stylesheet" href="/css/deepseek-harness-series.css?v=1">
  <script src="/js/portal.js?v=7" defer></script>
  <script src="/js/article-reader.js?v=3" defer></script>
  <script src="/js/article-diagrams.js?v=13" defer></script>
  <script src="/js/deepseek-harness.js?v=1" defer></script>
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

const only = process.argv[2];
const targets = only ? series.CHAPTERS.filter((c) => c.no === only) : series.CHAPTERS;
if (!targets.length) throw new Error('没有这一篇：' + only);

let failed = 0;
targets.forEach((chapter) => {
  try {
    const srcFile = path.join(SRC_DIR, chapter.source + '.md');
    if (!fs.existsSync(srcFile)) throw new Error('缺源稿：' + path.relative(ROOT, srcFile));
    const raw = fs.readFileSync(srcFile, 'utf8');
    const desc = (raw.match(/^desc:\s*(.+)$/m) || [])[1] || '';
    const src = parseSource(raw.replace(/^---\n[\s\S]*?\n---\n?/, ''));
    const { body, toc } = buildBody(src, chapter.no);
    const i = series.CHAPTERS.findIndex((c) => c.no === chapter.no);
    const prev = i > 0 ? { url: series.urlOf(series.CHAPTERS[i - 1].no), title: series.CHAPTERS[i - 1].title } : null;
    const next =
      i < series.CHAPTERS.length - 1
        ? { url: series.urlOf(series.CHAPTERS[i + 1].no), title: series.CHAPTERS[i + 1].title }
        : null;
    const page = buildPage(chapter, body, toc, prev, next, desc);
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

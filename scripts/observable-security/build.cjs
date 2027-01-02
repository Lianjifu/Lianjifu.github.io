'use strict';
/* 从源稿生成「智能安全运营产品设计手记」专题的文章页。
 *
 * 用法：node scripts/observable-security/build.cjs <篇号>
 *   例：node scripts/observable-security/build.cjs 02
 *   node scripts/observable-security/build.cjs --all
 *
 * 输入：
 *   docs/observable-security-source/<source>.md   源稿（front matter 的 desc + 引言引用块 + ## / ### / #### 标题）
 *
 * 输出：
 *   2026/06/10/observable-security-<source>/index.html
 *
 * 源稿写法：
 *   ---
 *   desc: 一段 meta description
 *   ---
 *
 *   > 引言第一段
 *   >
 *   > 引言第二段
 *
 *   ## 段标题（不带编号，生成时补 1. 2. 3. 4.）
 *   ### 小节标题（不带编号，生成时补 1.1）
 *   #### 子小节（不进目录）
 *
 * 业务流程（01-*）固定四段：痛点与现场 → 架构破局与核心机制 → 工程落地反思 → 总结。
 * 功能逻辑（02-*）固定五段：模块边界与接口契约 → 数据模型与存储选型 →
 * 核心处理链路与算法实现 → 状态、可靠性与降级 → 性能、容量与工程取舍。
 * 参考资料（03-*）固定五段：定义、来源与适用边界 → 核心模型与结构拆解 →
 * 关键条目速查 → 与 AISOC 的映射关系 → 局限、版本与常见误用。
 * 篇号、标题、slug、发布日期由 series.cjs 提供。
 */
const fs = require('fs');
const path = require('path');
const { mdToHtml, inline } = require('./md.cjs');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/observable-security-source');
const SHELL = path.join(ROOT, '2026/11/07/openclaw-01-overview/index.html');

/* portal.css 的版本号跟着首页走：写死在这里会随全站升级而过期 */
const PORTAL_CSS_V = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/\/css\/portal\.css\?v=(\d+)/)[1];

/* ---------- 读源稿 ---------- */
function loadSource(file) {
  let text = fs.readFileSync(path.join(SRC_DIR, file + '.md'), 'utf8');
  let desc = '';
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) {
    text = text.slice(fm[0].length).replace(/^\r?\n+/, '');
    const m = fm[1].match(/^desc:\s*(.+)$/m);
    if (m) desc = m[1].trim().replace(/^['"]|['"]$/g, '');
  }
  return { text, desc };
}

function parseLead(lines) {
  const paras = [];
  let cur = [];
  for (const raw of lines) {
    const l = raw.replace(/^\s*>\s?/, '').trim();
    if (!l) {
      if (cur.length) paras.push(cur.join(' '));
      cur = [];
    } else {
      cur.push(l);
    }
  }
  if (cur.length) paras.push(cur.join(' '));
  return paras;
}

/* 源稿里的图片路径是 figs/<id>.svg，页面里换成 /images/observable-security/<id>.svg */
const CTX = { imgHref: (src) => '/images/observable-security/' + path.basename(src) };

/* 画布窄的图铺满栏宽；画布宽的密图按自然宽度画，容器横向滚动，字才看得清。
   阈值取 900：手写插图画布 880 铺满栏宽，archify 出的密图从 986 起按原宽滚动。 */
CTX.imgClass = (src) => {
  const file = path.join(ROOT, 'images/observable-security', path.basename(src));
  try {
    const head = fs.readFileSync(file, 'utf8').slice(0, 400);
    const m = head.match(/viewBox="0\s+0\s+([\d.]+)/);
    const w = m ? Number(m[1]) : 0;
    return w && w <= 900 ? ' oc-figure--fit' : ' oc-figure--wide';
  } catch (e) {
    return ' oc-figure--wide';
  }
};

function buildBody(srcText, chapter) {
  const isModule = /^02-/.test(chapter.source);
  const isReference = /^03-/.test(chapter.source);
  const leadLabel = isModule ? '模块定位' : isReference ? '参考定位' : '引言';
  const lines = srcText.split('\n');
  const out = [];
  const toc = [];

  /* 引言：第一个 ## 之前的引用块 */
  let i = 0;
  const leadLines = [];
  while (i < lines.length && !/^##\s+/.test(lines[i])) {
    leadLines.push(lines[i]);
    i++;
  }
  const leadParas = parseLead(leadLines);
  if (!leadParas.length) throw new Error('缺少引言引用块（第一个 ## 之前的 > 块）');
  out.push(
    '<div class="oc-lead">\n' +
      leadParas
        .map((p, n) => '  <p>' + (n === 0 ? '<strong>' + leadLabel + '</strong>：' : '') + inline(p, CTX) + '</p>')
        .join('\n') +
      '\n</div>'
  );

  let segNo = 0;
  let secNo = 0;
  let subNo = 0;
  let inFence = false;
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    const html = mdToHtml(buf, CTX);
    if (html.trim()) out.push(html);
    buf = [];
  };

  for (; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) inFence = !inFence;
    if (inFence) {
      buf.push(line);
      continue;
    }
    let m;
    if ((m = line.match(/^##\s+(.+?)\s*$/))) {
      flush();
      segNo += 1;
      secNo = 0;
      subNo = 0;
      const title = m[1].replace(/^\d+(?:\.\d+)*[.、\s]+/, '');
      const text = segNo + '. ' + title;
      const id = 'seg-' + segNo;
      out.push('<h2 id="' + id + '">' + text + '</h2>');
      toc.push({ level: 2, id, text });
      continue;
    }
    if ((m = line.match(/^###\s+(.+?)\s*$/))) {
      if (!segNo) throw new Error('### 出现在第一个 ## 之前：' + m[1]);
      flush();
      secNo += 1;
      subNo = 0;
      const title = m[1].replace(/^\d+(?:\.\d+)*[.、\s]+/, '');
      const text = segNo + '.' + secNo + ' ' + title;
      const id = 'sec-' + segNo + '.' + secNo;
      out.push('<h3 id="' + id + '">' + text + '</h3>');
      toc.push({ level: 3, id, text });
      continue;
    }
    if ((m = line.match(/^####\s+(.+?)\s*$/))) {
      if (!segNo || !secNo) throw new Error('#### 出现在 ## / ### 之前：' + m[1]);
      flush();
      subNo += 1;
      const title = m[1].replace(/^\d+(?:\.\d+)*[.、\s]+/, '');
      out.push('<h4 id="sec-' + segNo + '.' + secNo + '.' + subNo + '" data-toc-skip>' + title + '</h4>');
      continue;
    }
    if (/^#\s+/.test(line)) throw new Error('源稿里不能用一级标题：' + line);
    buf.push(line);
  }
  flush();

  return { body: out.join('\n\n'), toc };
}

/* ---------- 组装整页 ---------- */
function buildPage(chapter, desc, body, toc, prev, next) {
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
    toc
      .map((t) => '<a class="reading-toc-link level-' + t.level + '" href="#' + t.id + '">' + t.text + '</a>')
      .join('') +
    '</nav></details></aside>';

  const pager =
    '<nav class="article-pager" aria-label="专题阅读导航">' +
    '<div>' +
    (prev ? '<a href="' + prev.url + '"><small>← 上一篇</small><span>' + prev.label + '</span></a>' : '') +
    '</div><div>' +
    (next ? '<a href="' + next.url + '"><small>下一篇 →</small><span>' + next.label + '</span></a>' : '') +
    '</div><a class="article-series-return" href="/categories/' + series.CAT + '/">返回' + series.SERIES + ' ↗</a></nav>';

  const url = 'https://www.lianjifu.cn' + series.urlOf(chapter.no);
  const label = series.labelOf(chapter.no);
  const kicker = chapter.kicker ? '      <span class="article-kicker">' + chapter.kicker + '</span>\n' : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=2">
  <meta name="theme-color" content="#0f172a">
  <title>${label} | LianJiFu'blogs</title>
  <meta name="description" content="${desc}">
  <meta property="og:type" content="article">
  <meta property="og:title" content="${label}">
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
  <link rel="canonical" content="${url}">
  <link rel="alternate" href="/atom.xml" title="LianJiFu'blogs" type="application/atom+xml">
  <link rel="preconnect" href="https://cdn.jsdelivr.net">
  <link rel="stylesheet" href="/css/2026.css?v=2">
  <link rel="stylesheet" href="/css/portal.css?v=${PORTAL_CSS_V}">
  <link rel="stylesheet" href="/css/article.css?v=8">
  <link rel="stylesheet" href="/css/observable-security-series.css?v=3">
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
${kicker}      <h1 class="post-title" itemprop="name headline">${chapter.title}</h1>
      <div class="post-meta">
        <span class="post-meta-item"><span class="post-meta-item-icon"><svg class="icon meta-icon" aria-hidden="true"><use href="#i-calendar" /></svg></span><span class="post-meta-item-text">发表于</span><time datetime="${date}T10:00:00+08:00">${date}</time></span>
        <span class="post-meta-item"><span class="post-meta-item-icon"><svg class="icon meta-icon" aria-hidden="true"><use href="#i-folder" /></svg></span><span class="post-meta-item-text">分类于</span><span itemprop="about" itemscope itemtype="http://schema.org/Thing"><a href="/categories/${series.CAT}/" itemprop="url" rel="index"><span itemprop="name">${series.SERIES}</span></a></span></span>
      </div>
    </header>
    <div class="article-reading-layout">
      <div class="post-body observable-security-body" itemprop="articleBody">
${body}
      </div>${tocHtml}
    </div>
    ${pager}
  </article>
</main>
${footer}`;
}

/* ---------- 入口 ---------- */
function buildOne(no) {
  const chapter = series.byNo[no];
  if (!chapter) throw new Error('没有这一篇：' + no);
  const { text, desc } = loadSource(chapter.source);
  if (!desc) throw new Error('源稿 front matter 缺少 desc：' + chapter.source);
  const { body, toc } = buildBody(text, chapter);

  const order = series.CHAPTERS.map((c) => c.no);
  const i = order.indexOf(no);
  const prev = i > 0 ? { url: series.urlOf(order[i - 1]), label: series.labelOf(order[i - 1]) } : null;
  const next = i < order.length - 1 ? { url: series.urlOf(order[i + 1]), label: series.labelOf(order[i + 1]) } : null;

  const page = buildPage(chapter, desc, body, toc, prev, next);
  const outDir = path.join(ROOT, series.dateOf(no).replace(/-/g, '/'), series.slugOf(no));
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'index.html'), page);
  console.log(
    '写入 ' + path.relative(ROOT, outDir) + '/index.html · 段落 ' +
      toc.filter((t) => t.level === 2).length + ' · 小节 ' + toc.filter((t) => t.level === 3).length +
      ' · 正文 ' + body.length + ' 字符'
  );
}

const args = process.argv.slice(2);
if (!args.length) throw new Error('用法：node scripts/observable-security/build.cjs <篇号|--all>');
if (args.includes('--all')) {
  series.CHAPTERS.forEach((c) => buildOne(c.no));
} else {
  args.forEach(buildOne);
}

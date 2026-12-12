'use strict';
/* 把「企智搭 · 数字伙伴」专题接进全站。
 *
 * 用法：node scripts/partner/integrate.cjs
 *
 * 做的事：
 *   1. 生成专题页 categories/digital-partner/index.html
 *   2. 把专题入口同步进全站每一页的博客面板（文章页 + 分类页 + 归档 + 首页）
 *   3. 首页加一张专题卡、篇数改成总数
 *   4. 归档页加专题小节与顶部品类链接
 *   5. 搜索索引与订阅文件补条目
 *   6. 正文基准插入占位行
 *
 * 只处理「页面已生成、但还没接进全站」的篇目；重复执行不会重复插入。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');
const catalog = require('../series-catalog.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SHELL = path.join(ROOT, '2026/11/07/openclaw-01-overview/index.html');

const PARTS = [
  { id: 'chapter-1', no: '1', title: '业务流程', desc: '从产品定位到企业级底座：数字伙伴是什么、企业怎么按业务场景自己建、怎么上岗、怎么被托付、怎么被度量。', part: '业务' },
  { id: 'chapter-2', no: '2', title: '功能逻辑', desc: '总体架构 + 十六个一级模块：控制面怎么管可信与编排，执行面怎么跑推理与工具。', part: '模块' },
  { id: 'chapter-3', no: '3', title: '参考资料', desc: '数字员工、零信任决策、记忆分层、流程编排与上岗评测的理论与判据。', part: '参考' },
];

const HERO = {
  eyebrow: '企智搭 · 数字伙伴产品设计手记',
  title1: '从装好一个机器人，',
  title2: '到有一个岗位真的在值班。',
  desc:
    '面向企业级数字员工平台的岗位化设计：拆开「岗位数字伙伴」是什么，企业怎么建一个、怎么上岗、怎么被托付、怎么被度量，再逐模块讲清控制面与执行面怎么落地。',
  intro:
    '面向企业级数字员工平台的岗位化设计：拆开「岗位数字伙伴」是什么、企业怎么按具体业务场景自己建一个、怎么上岗、怎么被托付、怎么被度量，再逐模块讲清控制面与执行面怎么落地。全系列三段：业务流程、功能逻辑、参考资料。',
  count: (n) => n,
};

/* ---------- 工具 ---------- */
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const write = (rel, s) => {
  fs.mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, rel), s);
  console.log('  ' + rel + ' 已更新');
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* portal.css 的版本号跟着首页走：写死在这里会随全站升级而过期，接一次线就把整站降回旧版本 */
const PORTAL_CSS_V = read('index.html').match(/\/css\/portal\.css\?v=(\d+)/)[1];
/* 归档页阅读路径的序号跟着专题清单里的位次走，写死会在专题重排后错位 */
const ORDER = catalog.SERIES.findIndex((s) => s.cat === series.CAT) + 1;

/* ---------- 哪些篇目已经生成 ---------- */
const built = series.CHAPTERS.filter((c) => fs.existsSync(path.join(ROOT, series.fileOf(c.no))));
if (!built.length) throw new Error('一篇都还没生成');
const listOfPart = (part) => built.filter((c) => c.part === part);

/* 每篇的一句话：取源稿里的导语（首个引用块） */
function descOf(c) {
  const f = path.join(ROOT, 'docs/partner-source', c.source + '.md');
  if (!fs.existsSync(f)) return '';
  const q = read(path.relative(ROOT, f)).split('\n').find((l) => /^>\s?/.test(l));
  return q ? q.replace(/^>\s?/, '').trim() : '';
}

/* ---------- 1. 专题页 ---------- */
function buildCategoryPage() {
  const shell = read('2026/11/07/openclaw-01-overview/index.html');
  const sprite = shell.slice(
    shell.indexOf('<svg\n      class="icon-definitions"'),
    shell.indexOf('</svg>', shell.indexOf('<svg\n      class="icon-definitions"')) + 6
  );
  const header = shell.slice(
    shell.indexOf('<header class="portal-header"'),
    shell.indexOf('</header>', shell.indexOf('<header class="portal-header"')) + 9
  );
  const footer = shell.slice(shell.indexOf('<footer class="portal-footer">'));

  const navItems = PARTS.map(
    (p) =>
      `<a class="chapter-link" href="#${p.id}"><span>${p.no}</span>${p.title}<small>${String(listOfPart(p.part).length).padStart(2, '0')}</small></a>`
  ).join('\n            ');

  const chapters = PARTS.map((p) => {
    const items = listOfPart(p.part)
      .map(
        (c) => `              <li>
                <a href="${series.urlOf(c.no)}"><span class="code-entry-number">${c.no}</span><span>${esc(c.title)}</span><span class="code-entry-arrow" aria-hidden="true">↗</span></a>
              </li>`
      )
      .join('\n');
    return `          <section
            class="code-chapter"
            id="${p.id}"
            aria-labelledby="chapter-title-${p.id}"
          >
            <header class="code-chapter-head">
              <p class="eyebrow">PART / ${p.no}</p>
              <div>
                <h2 id="chapter-title-${p.id}">${p.no} · ${p.title}</h2>
                <span>${String(listOfPart(p.part).length).padStart(2, '0')} 篇</span>
              </div>
              <p>${p.desc}</p>
            </header>
            <ol class="code-entries">
${items}
            </ol>
          </section>`;
  }).join('\n');

  const others = catalog.SERIES.filter((o) => o.cat !== series.CAT)
    .map(
      (o) => `          <a href="/categories/${o.cat}/"
            ><small>${o.short}</small>
            <h3>${o.name} <span aria-hidden="true">↗</span></h3></a
          >`
    )
    .join('\n');

  const first = listOfPart('业务')[0];
  const total = built.length;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=2">
  <meta name="theme-color" content="#0f172a">
  <title>企智搭 · 数字伙伴产品设计手记 | LianJiFu'blogs</title>
  <meta name="description" content="${esc(HERO.desc || HERO.intro)}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="企智搭 · 数字伙伴产品设计手记">
  <meta property="og:site_name" content="LianJiFu'blogs">
  <meta property="og:description" content="${esc(HERO.desc || HERO.intro)}">
  <meta property="og:image" content="http://lianjifu.cn/uploads/avatar.png">
  <link rel="canonical" href="https://www.lianjifu.cn/categories/digital-partner/">
  <link rel="stylesheet" href="/css/portal.css?v=${PORTAL_CSS_V}">
  <link rel="stylesheet" href="/css/security-series.css?v=1">
  <link rel="stylesheet" href="/css/agent-series.css?v=1">
  <link rel="stylesheet" href="/css/partner-index.css?v=1">
  <script src="/js/portal.js?v=7" defer></script>
</head>
<body id="top" class="personal-series" data-series="digital-partner">${sprite}
${header}
    <main id="main">
      <section class="hero agent-hero code-hero" aria-labelledby="code-title">
        <div class="agent-orbits" aria-hidden="true">
          <i></i><i></i><i></i><span>PARTNER / ${total}</span>
        </div>
        <div class="content-width agent-hero-content">
          <p class="hero-eyebrow"><span></span>${HERO.eyebrow}</p>
          <h1 id="code-title">
            ${HERO.title1}<br /><span>${HERO.title2}</span>
          </h1>
          <p class="agent-intro">
            ${HERO.intro}
          </p>
          <div class="hero-actions">
            <a
              class="button button-primary"
              href="${series.urlOf(first.no)}"
              >从产品定位开始 <span aria-hidden="true">↗</span></a
            ><a class="button button-text" href="#chapters"
              >查看阅读目录 <span aria-hidden="true">↓</span></a
            >
          </div>
          <p class="agent-count">
            ${total} <span>篇文章</span><b>·</b>03 <span>大篇章</span>
          </p>
        </div>
      </section>
      <div class="code-layout content-width" id="chapters">
        <aside class="code-sidebar">
          <p class="eyebrow">READING MAP</p>
          <p class="code-nav-title">章节导航</p>
          <nav aria-label="章节导航">
            ${navItems}
          </nav>
          <a class="code-return" href="/archives/">返回博客目录 ↗</a>
        </aside>
        <details class="code-picker">
          <summary>
            选择篇章 · <span id="current-chapter">业务流程</span
            ><span aria-hidden="true">⌄</span>
          </summary>
          <nav aria-label="移动章节导航">
            ${navItems}
          </nav>
        </details>
        <div class="code-chapters">
${chapters}
        </div>
      </div>
      <section
        class="agent-related content-width"
        aria-labelledby="related-title"
      >
        <div class="agent-section-heading">
          <div>
            <p class="eyebrow">KEEP EXPLORING</p>
            <h2 id="related-title">探索其他专题</h2>
          </div>
          <a href="/archives/">返回博客目录 ↗</a>
        </div>
        <div class="agent-related-grid">
${others}
        </div>
      </section>
    </main>
    ${footer}
  </body>
</html>
`;
}

write('categories/digital-partner/index.html', buildCategoryPage());

/* ---------- 2. 全站博客面板：加入本专题入口 ---------- */
/* 博客面板：八个入口整块重建，名称与顺序跟着专题清单走 */
function syncPanel(file) {
  const s = fs.readFileSync(file, 'utf8');
  const open = '<div class="blog-panel-grid">';
  const start = s.indexOf(open);
  if (start < 0) return false;
  const from = start + open.length;
  const to = s.indexOf('</div>', from);
  if (to < 0) throw new Error('博客面板没有闭合：' + path.relative(ROOT, file));
  const out = s.slice(0, from) + '\n' + catalog.panelGrid() + '\n              ' + s.slice(to);
  if (out === s) return false;
  fs.writeFileSync(file, out);
  return true;
}

let panelHits = 0;
const panelFiles = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      walk(p);
    } else if (e.name === 'index.html') {
      panelFiles.push(p);
    }
  }
};
fs
  .readdirSync(ROOT)
  .filter((d) => /^\d{4}$/.test(d) || d === 'categories')
  .map((d) => path.join(ROOT, d))
  .forEach(walk);
panelFiles.push(path.join(ROOT, 'archives/index.html'));
panelFiles.push(path.join(ROOT, 'index.html'));
panelFiles.push(path.join(ROOT, 'about/index.html'));
fs.readdirSync(path.join(ROOT, 'categories')).forEach((d) => {
  const p = path.join(ROOT, 'categories', d, 'index.html');
  if (fs.existsSync(p)) panelFiles.push(p);
});
panelFiles.forEach((f) => {
  if (syncPanel(f)) panelHits++;
});
console.log('  博客面板：' + panelHits + ' 个页面对齐专题清单');

/* ---------- 3. 首页 ---------- */
{
  let s = read('index.html');
  const card = `<a class="series-card" href="/categories/digital-partner/"
            ><span class="series-symbol clay" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.4a3.4 3.4 0 0 1 3.4 3.4v.5a2.8 2.8 0 0 1 1.7 2.6v4.2a3.4 3.4 0 0 1-3.4 3.4h-1.4v2.1M12 3.4A3.4 3.4 0 0 0 8.6 6.8v.5a2.8 2.8 0 0 0-1.7 2.6v4.2a3.4 3.4 0 0 0 3.4 3.4h1.4v2.1M9.6 10.6h4.8M9.6 13.4h3"/></svg></span>
            <div class="series-body">
              <h4>企智搭 · 数字伙伴产品设计手记</h4>
              <p>${catalog.byCat[series.CAT].short}</p>
            </div>
            <span class="series-count"
              >${String(built.length).padStart(2, '0')} 篇 <span aria-hidden="true">↗</span></span
            ></a
          >`;
  const cardRe = new RegExp('<a class="series-card" href="/categories/' + series.CAT + '/"[\\s\\S]*?</a\\s*>');
  if (cardRe.test(s)) {
    /* 专题卡已存在：整体重建，保证名称、简介、篇数跟着改 */
    s = s.replace(cardRe, card);
  } else {
    const anchor = '<a class="series-card" href="/categories/observable-ops/"';
    const at = s.indexOf(anchor);
    if (at < 0) throw new Error('首页找不到专题卡锚点');
    s = s.slice(0, at) + card + s.slice(at);
  }
  {
    const rows = JSON.parse(read('docs/article-manifest.json'));
    const total = rows.length + (built.length - built.filter((c) => rows.some((r) => r.file === series.fileOf(c.no))).length);
    s = s.replace(/>全部 \d+ 篇文章/, '>全部 ' + total + ' 篇文章');
    s = s.replace(/<h3>[^<]*条路径，持续探索。<\/h3>/, '<h3>' + catalog.TOPIC_COUNT_CN + '条路径，持续探索。</h3>');
  }
  write('index.html', s);
}

/* ---------- 4. 归档页 ---------- */
{
  let s = read('archives/index.html');
  if (!s.includes('#series-partner')) {
    const link = `<a href="#series-partner" class="topic-link"
            ><span>企智搭 · 数字伙伴产品设计手记</span><small>${String(built.length).padStart(2, '0')}</small></a
          >`;
    const re = /<a href="#series-ops" class="topic-link"\s*><span>[^<]*<\/span><small>\d+<\/small><\/a\s*>/g;
    if (!re.test(s)) throw new Error('归档页找不到品类链接锚点');
    s = s.replace(re, (m) => m + link);
  }
  /* 篇数与专题数：总数 = 现有文章数 + 本专题篇数 */
  {
    const rows = JSON.parse(read('docs/article-manifest.json'));
    const total = rows.length + (built.length - built.filter((c) => rows.some((r) => r.file === series.fileOf(c.no))).length);
    s = s.replace(
      /content="[^"]*、\d+ 篇文章：[^"]*"/,
      'content="' + catalog.TOPIC_COUNT_CN + '大专题、' + total + ' 篇文章：' + catalog.namesInOrder() + '的完整阅读目录。"'
    );
    s = s.replace(
      /<span>\d+ <small>个专题<\/small><\/span\s*>\s*<i><\/i><span>\d+ <small>篇文章<\/small>/,
      '<span>' + String(catalog.TOPIC_COUNT).padStart(2, '0') + ' <small>个专题</small></span\n            ><i></i><span>' + total + ' <small>篇文章</small>'
    );
    /* 品类小节里的本专题篇数 */
    s = s.replace(
      new RegExp('(<a href="#series-partner" class="topic-link"\\s*><span>企智搭 · 数字伙伴产品设计手记<\\/span><small>)\\d+(<\\/small>)', 'g'),
      '$1' + String(built.length).padStart(2, '0') + '$2'
    );
  }
  /* 分篇卡每次都重建：段落下只有一篇时插入，之后逐批补篇，不能只在缺失时插一次 */
  {
    const cards = PARTS.map((p, pi) => {
      const items = listOfPart(p.part)
        .map(
          (c) => `            <a
              href="${series.urlOf(c.no)}"
              class="archive-item archive-item--table"
            >
              <span class="archive-num">${c.no}</span>
              <span class="archive-name">${esc(c.title)}</span>
              <span class="archive-item-desc">${esc(descOf(c))}</span>
              <span class="archive-arrow" aria-hidden="true">↗</span>
            </a>`
        )
        .join('\n');
      return `          <div class="archive-card archive-card--part-partner-${['business', 'module', 'reference'][pi]}">
            <div class="archive-card-header">
              <span class="archive-card-icon"></span>
              <div class="archive-card-info">
                <div class="archive-card-title">
                  <span>Part ${pi + 1} · ${p.title}</span>
                  <span class="archive-card-sub">${['Business Flow', 'Functional Modules', 'References'][pi]}</span>
                </div>
                <div class="archive-card-desc">${p.desc}</div>
              </div>
            </div>
${items}
          </div>`;
    }).join('\n');

    const first = listOfPart('业务')[0];
    const section = `        <section
          class="archive-series-section archive-series-section--partner"
          id="series-partner"
          aria-label="企智搭 · 数字伙伴产品设计手记系列"
        >
          <header class="reading-section-head">
            <div>
              <span class="section-index">${String(ORDER).padStart(2, '0')} / READING PATH</span>
              <h2>企智搭 · 数字伙伴产品设计手记</h2>
              <p>从装好一个机器人，到有一个岗位真的在值班。</p>
            </div>
            <a class="text-link" href="${series.urlOf(first.no)}"
              >从这里开始 <span aria-hidden="true">↗</span></a
            >
          </header>
${cards}
        </section>
`;
    const start = s.indexOf('        <section\n          class="archive-series-section archive-series-section--partner"');
    if (start >= 0) {
      const end = s.indexOf('        </section>\n', start);
      if (end < 0) throw new Error('归档页找不到数字伙伴段的结尾');
      s = s.slice(0, start) + section + s.slice(end + '        </section>\n'.length);
    } else {
      const at = s.indexOf('      </div>\n    </main>');
      if (at < 0) throw new Error('归档页找不到正文末尾');
      s = s.slice(0, at) + section + s.slice(at);
    }
  }
  write('archives/index.html', s);
}

/* ---------- 4b. portal.css：新增陶土色系列点 + 版本号 ---------- */
{
  const cssFile = path.join(ROOT, 'css/portal.css');
  let css = fs.readFileSync(cssFile, 'utf8');
  if (!css.includes('.clay {')) {
    css = css.replace('.teal {\n  color: #54a89e;\n}', '.teal {\n  color: #54a89e;\n}\n.clay {\n  color: #d59a6a;\n}');
    fs.writeFileSync(cssFile, css);
    console.log('  css/portal.css 新增 .clay 系列色');
  }
  /* 版本号以首页为准，全站对齐 */
  let bumped = 0;
  const bump = (file) => {
    let s = fs.readFileSync(file, 'utf8');
    const out = s.replace(/\/css\/portal\.css\?v=\d+/g, '/css/portal.css?v=' + PORTAL_CSS_V);
    if (out !== s) {
      fs.writeFileSync(file, out);
      bumped++;
    }
  };
  panelFiles.forEach((f) => bump(f));
  const home = path.join(ROOT, 'index.html');
  bump(home);
  console.log('  portal.css 版本号对齐首页 v=' + PORTAL_CSS_V + '（' + bumped + ' 个页面）');
}

/* ---------- 5. 搜索索引 ---------- */
{
  let s = read('search.xml');
  const anchor = '  <entry>\n    <title>OpenClaw 是什么——概览与心智模型</title>';
  let added = 0;
  built.forEach((c) => {
    const desc = descOf(c);
    const title = series.byNo[c.no].title;
    const re = new RegExp(
      '(<title>' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</title>\\n    <url>' +
        series.urlOf(c.no).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</url>\\n    <content><!\\[CDATA\\[)[\\s\\S]*?(\\]\\]></content>)'
    );
    if (re.test(s)) {
      s = s.replace(re, (_, a, b) => a + desc + b);
    } else {
      const entry = `  <entry>
    <title>${title}</title>
    <url>${series.urlOf(c.no)}</url>
    <content><![CDATA[${desc}]]></content>
    <categories><category>${series.SERIES}</category></categories>
    <tags><tag>digital-partner</tag><tag>agent-platform</tag></tags>
  </entry>
`;
      if (!s.includes(anchor)) throw new Error('search.xml 找不到锚点');
      s = s.replace(anchor, entry + anchor);
      added += 1;
    }
  });
  write('search.xml', s);
  console.log('  搜索索引新增 ' + added + ' 条');
}

/* ---------- 6. 订阅文件 ---------- */
{
  let s = read('atom.xml');
  const anchor = '<entry><title>OpenClaw 是什么——概览与心智模型</title>';
  let added = 0;
  built.forEach((c) => {
    const desc = descOf(c);
    const title = series.byNo[c.no].title;
    const re = new RegExp(
      '(<title>' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</title><link href="http://lianjifu\\.cn' +
        series.urlOf(c.no).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"/><id>[^<]*</id><published>[^<]*</published><updated>[^<]*</updated><summary type="html">)[\\s\\S]*?(</summary>)'
    );
    if (re.test(s)) {
      s = s.replace(re, (_, a, b) => a + desc.replace(/&/g, '&amp;') + b);
    } else {
      const entry = `<entry><title>${title}</title><link href="http://lianjifu.cn${series.urlOf(c.no)}"/><id>http://lianjifu.cn${series.urlOf(c.no)}</id><published>${series.dateOf(c.no)}T10:00:00.000Z</published><updated>${series.dateOf(c.no)}T12:00:00.000Z</updated><summary type="html">${desc.replace(/&/g, '&amp;')}</summary><category term="${series.SERIES}"/><category term="digital-partner"/></entry>\n`;
      if (!s.includes(anchor)) throw new Error('atom.xml 找不到锚点');
      s = s.replace(anchor, entry + anchor);
      added += 1;
    }
  });
  write('atom.xml', s);
  console.log('  订阅文件新增 ' + added + ' 条');
}

/* ---------- 7. 正文基准 ---------- */
{
  const manifestPath = path.join(ROOT, 'docs/article-manifest.json');
  const rows = JSON.parse(read('docs/article-manifest.json'));
  const wired = new Set(rows.filter((r) => r.series === series.CAT).map((r) => String(r.order).padStart(2, '0')));
  const todo = built.filter((c) => !wired.has(c.no)).map((c) => c.no);
  if (todo.length) {
    const at = rows.findIndex((r) => r.series === series.CAT) + 1 || rows.length;
    const newRows = todo.map((no) => ({
      url: series.urlOf(no),
      file: series.fileOf(no),
      title: series.byNo[no].title,
      series: series.CAT,
      order: Number(no),
      bodyHash: '',
      bodyLength: 0,
      headings: 0,
    }));
    rows.splice(at < 0 ? rows.length : at, 0, ...newRows);
    fs.writeFileSync(manifestPath, JSON.stringify(rows, null, 2) + '\n');
    console.log('  正文基准插入 ' + todo.length + ' 条（哈希待重算）');
  }
}

/* ---------- 8. 校验脚本的期望篇数 ---------- */
{
  const rows = JSON.parse(read('docs/article-manifest.json'));
  const total = rows.length;
  const files = [
    ['scripts/verify-articles.cjs', /if\(rows\.length!==\d+\)/, 'if(rows.length!==' + total + ')'],
    ['scripts/verify-articles.cjs', /console\.log\("\d+ exact article-body/, 'console.log("' + total + ' exact article-body'],
    ['scripts/update-manifest.cjs', /const EXPECTED = \d+;/, 'const EXPECTED = ' + total + ';'],
  ];
  files.forEach(([f, re, to]) => {
    const p = path.join(ROOT, f);
    let s = fs.readFileSync(p, 'utf8');
    if (!re.test(s)) throw new Error('期望篇数那行没找到：' + f);
    fs.writeFileSync(p, s.replace(re, to));
  });
  console.log('  期望篇数改为 ' + total);
}

console.log('\n下一步：node scripts/update-manifest.cjs --write');
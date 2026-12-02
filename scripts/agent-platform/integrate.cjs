'use strict';
/* 把「企智搭 · 智能中台」专题接进全站。
 *
 * 用法：node scripts/agent-platform/integrate.cjs
 *
 * 做的事：
 *   1. 生成专题页 categories/agent-platform/index.html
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

const ROOT = path.resolve(__dirname, '..', '..');
const SHELL = path.join(ROOT, '2026/11/07/openclaw-01-overview/index.html');

const PARTS = [
  {
    id: 'chapter-1',
    no: '1',
    title: '产品模块设计',
    desc: '十五个能力域为什么这样切、每个模块对外承诺什么、边界划在哪里、不管什么。',
    part: '业务',
    en: 'Module Design',
  },
  {
    id: 'chapter-2',
    no: '2',
    title: '功能具体实现',
    desc: '每段能力在代码里由哪些表、端点、类兑现，失败长什么样，代价是什么。',
    part: '模块',
    en: 'Implementation',
  },
  {
    id: 'chapter-3',
    no: '3',
    title: '方法论与理论基础',
    desc: '模块化单体、流式契约、委派模式、记忆分层、零信任执行与评测基线的通用做法。',
    part: '参考',
    en: 'Methodology',
  },
];

const HERO = {
  eyebrow: '企智搭 · 智能中台',
  title1: '十五个能力域，',
  title2: '一个部署产物。',
  intro:
    '以仓库当前代码为唯一事实源，拆一个企业级智能体平台怎么被造出来：模块边界为什么这样划，每段能力在代码里由哪些表、端点、类兑现，边界靠什么工具守住。全系列三段：产品模块设计、功能具体实现、方法论与理论基础。',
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

/* ---------- 哪些篇目已经生成 ---------- */
const built = series.CHAPTERS.filter((c) => fs.existsSync(path.join(ROOT, series.fileOf(c.no))));
if (!built.length) throw new Error('一篇都还没生成');
const listOfPart = (part) => built.filter((c) => c.part === part);

/* 每篇的一句话：取源稿里的导语（首个引用块） */
function descOf(c) {
  const f = path.join(ROOT, 'docs/agent-platform-source', c.source + '.md');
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

  const others = [
    { href: '/categories/ai-agent/', small: '从个人交付到数字员工平台', title: 'AI 编程工程实践' },
    { href: '/categories/agent-design/', small: '十八类 Agent 的系统设计', title: 'AI Agent 系统设计' },
    { href: '/categories/claude-code/', small: 'Agent 源码与运行机制', title: 'Claude Code 源码笔记' },
    { href: '/categories/openclaw/', small: '个人 AI 网关的完整链路', title: 'OpenClaw 源码笔记' },
    { href: '/categories/digital-partner/', small: '岗位数字员工的产品设计', title: '企智搭 · 数字伙伴' },
    { href: '/categories/observable-security/', small: '感知、研判与响应', title: '安全运营可观测性' },
    { href: '/categories/observable-ops/', small: '故障诊断与自动化执行', title: '系统运维可观测性' },
  ]
    .map(
      (o) => `          <a href="${o.href}"
            ><small>${o.small}</small>
            <h3>${o.title} <span aria-hidden="true">↗</span></h3></a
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
  <title>企智搭 · 智能中台 | LianJiFu'blogs</title>
  <meta name="description" content="${esc(HERO.intro)}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="企智搭 · 智能中台">
  <meta property="og:site_name" content="LianJiFu'blogs">
  <meta property="og:description" content="${esc(HERO.intro)}">
  <meta property="og:image" content="http://lianjifu.cn/uploads/avatar.png">
  <link rel="canonical" content="https://www.lianjifu.cn/categories/agent-platform/">
  <link rel="stylesheet" href="/css/portal.css?v=15">
  <link rel="stylesheet" href="/css/security-series.css?v=1">
  <link rel="stylesheet" href="/css/agent-series.css?v=1">
  <link rel="stylesheet" href="/css/agent-platform-index.css?v=1">
  <script src="/js/portal.js?v=7" defer></script>
</head>
<body id="top" class="personal-series" data-series="agent-platform">${sprite}
${header}
    <main id="main">
      <section class="hero agent-hero code-hero" aria-labelledby="code-title">
        <div class="agent-orbits" aria-hidden="true">
          <i></i><i></i><i></i><span>PLATFORM / ${total}</span>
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
              >从模块地图开始 <span aria-hidden="true">↗</span></a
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
            选择篇章 · <span id="current-chapter">产品模块设计</span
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

write('categories/agent-platform/index.html', buildCategoryPage());

/* ---------- 2. 全站博客面板：加入本专题入口 ---------- */
const PANEL_ENTRY = `<a href="/categories/agent-platform/"
                  ><span class="series-dot moss"></span
                  ><span
                    ><strong>企智搭 · 智能中台</strong
                    ><small>十五个能力域的边界与实现</small></span
                  ></a
                >`;

function syncPanel(file) {
  let s = fs.readFileSync(file, 'utf8');
  if (!s.includes('class="blog-panel-grid"')) return false;
  if (s.includes('/categories/agent-platform/"')) return false;
  const anchor = '<a href="/categories/observable-ops/"';
  const at = s.indexOf(anchor);
  if (at < 0) throw new Error('找不到博客面板锚点：' + path.relative(ROOT, file));
  s = s.slice(0, at) + PANEL_ENTRY + s.slice(at);
  fs.writeFileSync(file, s);
  return true;
}

let panelHits = 0;
const panelFiles = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      walk(p);
    } else if (e.name === 'index.html') {
      panelFiles.push(p);
    }
  }
})(path.join(ROOT, '2026'));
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
console.log('  博客面板：' + panelHits + ' 个页面加入专题入口');

/* ---------- 3. 首页 ---------- */
{
  let s = read('index.html');
  const card = `<a class="series-card" href="/categories/agent-platform/"
            ><span class="series-symbol moss" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.4 12 4l8 4.4v7.2L12 20l-8-4.4z"/><path d="M12 12v8M4 8.4 12 12l8-3.6"/></svg></span>
            <div class="series-body">
              <h4>企智搭 · 智能中台</h4>
              <p>十五个能力域的边界与实现</p>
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
    const total =
      rows.length + (built.length - built.filter((c) => rows.some((r) => r.file === series.fileOf(c.no))).length);
    s = s.replace(/>全部 \d+ 篇文章/, '>全部 ' + total + ' 篇文章');
    s = s.replace(/七条路径，持续探索。/, '八条路径，持续探索。');
  }
  write('index.html', s);
}

/* ---------- 4. 归档页 ---------- */
{
  let s = read('archives/index.html');
  if (!s.includes('#series-platform')) {
    const link = `<a href="#series-platform" class="topic-link"
            ><span>企智搭 · 智能中台</span><small>${(built.length).padStart(2, '0')}</small></a
          >`;
    const re = /<a href="#series-partner" class="topic-link"\s*><span>[^<]*<\/span><small>\d+<\/small><\/a\s*>/g;
    if (!re.test(s)) throw new Error('归档页找不到品类链接锚点');
    s = s.replace(re, (m) => m + link);
  }
  /* 篇数与专题数：总数 = 现有文章数 + 本专题篇数 */
  {
    const rows = JSON.parse(read('docs/article-manifest.json'));
    const total =
      rows.length + (built.length - built.filter((c) => rows.some((r) => r.file === series.fileOf(c.no))).length);
    s = s.replace(
      /content="[^"]*、\d+ 篇文章：[^"]*"/,
      'content="八大专题、' +
        total +
        ' 篇文章：AI 编程工程实践、AI Agent 系统设计、Claude Code、OpenClaw、安全运营可观测性、系统运维可观测性、企智搭 · 数字伙伴与企智搭 · 智能中台的完整阅读目录。"'
    );
    s = s.replace(
      /<span>07 <small>个专题<\/small><\/span\s*>\s*<i><\/i><span>\d+ <small>篇文章<\/small>/,
      '<span>08 <small>个专题</small></span\n            ><i></i><span>' + total + ' <small>篇文章</small>'
    );
    s = s.replace(
      new RegExp('(<a href="#series-platform" class="topic-link"\\s*><span>企智搭 · 智能中台<\\/span><small>)\\d+(<\\/small>)', 'g'),
      '$1' + String(built.length).padStart(2, '0') + '$2'
    );
  }
  /* 分篇卡每次都重建 */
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
      return `          <div class="archive-card archive-card--part-platform-${['design', 'implementation', 'methodology'][pi]}">
            <div class="archive-card-header">
              <span class="archive-card-icon"></span>
              <div class="archive-card-info">
                <div class="archive-card-title">
                  <span>Part ${pi + 1} · ${p.title}</span>
                  <span class="archive-card-sub">${p.en}</span>
                </div>
                <div class="archive-card-desc">${p.desc}</div>
              </div>
            </div>
${items}
          </div>`;
    }).join('\n');

    const first = listOfPart('业务')[0];
    const section = `        <section
          class="archive-series-section archive-series-section--platform"
          id="series-platform"
          aria-label="企智搭 · 智能中台系列"
        >
          <header class="reading-section-head">
            <div>
              <span class="section-index">08 / READING PATH</span>
              <h2>企智搭 · 智能中台</h2>
              <p>十五个能力域，一个部署产物。</p>
            </div>
            <a class="text-link" href="${series.urlOf(first.no)}"
              >从这里开始 <span aria-hidden="true">↗</span></a
            >
          </header>
${cards}
        </section>
`;
    const start = s.indexOf('        <section\n          class="archive-series-section archive-series-section--platform"');
    if (start >= 0) {
      const end = s.indexOf('        </section>\n', start);
      if (end < 0) throw new Error('归档页找不到企智搭平台段的结尾');
      s = s.slice(0, start) + section + s.slice(end + '        </section>\n'.length);
    } else {
      const at = s.indexOf('      </div>\n    </main>');
      if (at < 0) throw new Error('归档页找不到正文末尾');
      s = s.slice(0, at) + section + s.slice(at);
    }
  }
  write('archives/index.html', s);
}

/* ---------- 4b. portal.css：新增苔绿系列点 + 版本号 ---------- */
{
  const cssFile = path.join(ROOT, 'css/portal.css');
  let css = fs.readFileSync(cssFile, 'utf8');
  if (!css.includes('.moss {')) {
    css = css.replace('.slate {\n  color: #5b93b8;\n}', '.slate {\n  color: #5b93b8;\n}\n.moss {\n  color: #7fa86b;\n}');
    fs.writeFileSync(cssFile, css);
    console.log('  css/portal.css 新增 .moss 系列色');
  }
  /* 改了 CSS 就要升版本号，全站一起换，否则浏览器还拿旧的 */
  let bumped = 0;
  const bump = (file) => {
    let s = fs.readFileSync(file, 'utf8');
    const out = s.replace(/\/css\/portal\.css\?v=\d+/g, '/css/portal.css?v=15');
    if (out !== s) {
      fs.writeFileSync(file, out);
      bumped++;
    }
  };
  panelFiles.forEach((f) => bump(f));
  const home = path.join(ROOT, 'index.html');
  bump(home);
  console.log('  portal.css 版本号升到 v=15（' + bumped + ' 个页面）');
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
    <tags><tag>agent-platform</tag><tag>qzdap</tag></tags>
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
      const entry = `<entry><title>${title}</title><link href="http://lianjifu.cn${series.urlOf(c.no)}"/><id>http://lianjifu.cn${series.urlOf(c.no)}</id><published>${series.dateOf(c.no)}T10:00:00.000Z</published><updated>${series.dateOf(c.no)}T12:00:00.000Z</updated><summary type="html">${desc.replace(/&/g, '&amp;')}</summary><category term="${series.SERIES}"/><category term="agent-platform"/></entry>\n`;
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
  const wired = new Set(
    rows.filter((r) => r.series === series.CAT).map((r) => String(r.order).padStart(2, '0'))
  );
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

'use strict';
/* 把「软件系统设计手记」专题接进全站。
 *
 * 用法：node scripts/system-design/integrate.cjs
 *
 * 做的事：
 *   1. 生成软件系统设计手记与 Agent OS 设计的专题页
 *   2. 把专题入口同步进全站每一页的博客面板（文章页 + 分类页 + 归档 + 首页 + 关于）
 *   3. 首页加一张专题卡、篇数改成总数
 *   4. 归档页加专题小节与顶部品类链接
 *   5. 搜索索引与订阅文件补条目
 *   6. 正文基准插入占位行
 *   7. 校验脚本的期望篇数改成新总数
 *
 * 重复执行不会重复插入。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');
const catalog = require('../series-catalog.cjs');
const { injectGate, injectArchivesGate } = require('../protected-gate.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/system-design-source');

const HERO = {
  [series.CAT]: {
    title1: '架构不是画图，',
    title2: '是在约束下做取舍。',
    intro: '五十二篇，从架构基础与真实案例，到分布式系统、微服务和领域驱动设计。每篇写清方案的代价、适用边界与失效现象。',
    start: '从「架构是什么」开始',
  },
  [series.AGENT_OS_CAT]: {
    title1: 'Agent OS',
    title2: '设计手记',
    intro: '从 Agent OS 的推理、执行与治理出发，延伸到 AI 系统架构与分布式设计。',
    start: '从「Agent OS 总览」开始',
  },
};

/* 归档页分组卡上的英文副标题，按组 key 取 */
const GROUP_EN = {
  arch: 'Architecture Fundamentals',
  mode: 'Architecture & Patterns',
  hac: 'High Availability & Concurrency',
  sec: 'Architecture Security',
  case: 'System Cases',
  dist: 'Distributed Systems',
  ms: 'Microservices',
  ddd: 'Domain-Driven Design',
  'ai-arch': 'Architecture for AI',
  'ai-dist': 'Distributed AI Systems',
  'agent-os': 'Agent OS Design',
};

/* ---------- 工具 ---------- */
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* 阿拉伯数字转中文数字，只用到「十」，够覆盖十来个专题 */
const TOPIC_COUNT = catalog.TOPIC_COUNT;
const TOPIC_COUNT_CN = catalog.TOPIC_COUNT_CN;
const write = (rel, s) => {
  fs.mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, rel), s);
  console.log('  ' + rel + ' 已更新');
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* portal.css 的版本号跟着首页走：写死在这里会随全站升级而过期，接一次线就把整站降回旧版本 */
const PORTAL_CSS_V = read('index.html').match(/\/css\/portal\.css\?v=(\d+)/)[1];
/* 归档页阅读路径的序号跟着专题清单里的位次走，写死会在专题重排后错位 */
const PORTAL_JS_V = read('index.html').match(/\/js\/portal\.js\?v=(\d+)/)[1];

/* 每篇的一句话：取源稿 front matter 里的 desc */
function descOf(c) {
  const f = path.join(SRC_DIR, c.source + '.md');
  if (!fs.existsSync(f)) return '';
  const m = fs.readFileSync(f, 'utf8').match(/^---\n([\s\S]*?)\n---/);
  if (!m) return '';
  const d = m[1].split('\n').find((l) => l.startsWith('desc:'));
  return d ? d.slice(5).trim() : '';
}

const built = series.CHAPTERS.filter((c) => fs.existsSync(path.join(ROOT, series.fileOf(c.no))));
if (!built.length) throw new Error('一篇都还没生成');
const topics = [series.CAT, series.AGENT_OS_CAT].map((cat) => {
  const chapters = built.filter((c) => series.categoryOf(c) === cat);
  const groups = series.GROUPS.filter((g) => chapters.some((c) => c.group === g.key));
  return { ...catalog.byCat[cat], chapters, groups, hero: HERO[cat] };
});
const manifest = JSON.parse(read('docs/article-manifest.json'));
const existingDesignCount = manifest.filter((row) =>
  row.series === series.CAT || row.series === series.AGENT_OS_CAT
).length;
const articleCount = manifest.length - existingDesignCount + built.length;

/* ---------- 1. 专题页 ---------- */
function buildCategoryPage({ cat, name, chapters: entries, groups, hero }) {
  const total = entries.length;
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

  const navItems = groups.map(
    (g) =>
      `<a class="chapter-link" href="#${g.key}"><span>${series.readingNumber(series.byNo[g.no])}</span>${g.name}<small>${String(
        series.listOf(g.key).length
      ).padStart(2, '0')}</small></a>`
  ).join('\n            ');

  const chapters = groups.map((g, gi) => {
    const items = series
      .listOf(g.key)
      .map(
        (c) => `              <li>
                <a href="${series.urlOf(c.no)}"><span class="code-entry-number">${series.readingNumber(c)}</span><span>${esc(
          c.title
        )}</span><span class="code-entry-arrow" aria-hidden="true">↗</span></a>
              </li>`
      )
      .join('\n');
    return `          <section
            class="code-chapter"
            id="${g.key}"
            aria-labelledby="chapter-title-${g.key}"
          >
            <header class="code-chapter-head">
              <p class="eyebrow">GROUP / ${String(gi + 1).padStart(2, '0')}</p>
              <div>
                <h2 id="chapter-title-${g.key}">${g.name}</h2>
                <span>${String(series.listOf(g.key).length).padStart(2, '0')} 篇</span>
              </div>
              <p>${g.desc}</p>
            </header>
            <ol class="code-entries">
${items}
            </ol>
          </section>`;
  }).join('\n');

  const others = catalog.SERIES.filter((o) => o.cat !== cat)
    .map(
      (o) => `          <a href="/categories/${o.cat}/"
            ><small>${o.short}</small>
            <h3>${o.name} <span aria-hidden="true">↗</span></h3></a
          >`
    )
    .join('\n');

  const first = entries[0];

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=2">
  <meta name="theme-color" content="#0f172a">
  <title>${name} | LianJiFu'blogs</title>
  <meta name="description" content="${esc(hero.intro)}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${name}">
  <meta property="og:site_name" content="LianJiFu'blogs">
  <meta property="og:description" content="${esc(hero.intro)}">
  <meta property="og:image" content="http://lianjifu.cn/uploads/avatar.png">
  <link rel="canonical" href="https://www.lianjifu.cn/categories/${cat}/">
  <link rel="stylesheet" href="/css/portal.css?v=${PORTAL_CSS_V}">
  <link rel="stylesheet" href="/css/security-series.css?v=1">
  <link rel="stylesheet" href="/css/agent-series.css?v=1">
  <link rel="stylesheet" href="/css/system-design-index.css?v=1">
  <script src="/js/portal.js?v=${PORTAL_JS_V}" defer></script>
</head>
<body id="top" class="personal-series" data-series="${cat}">${sprite}
${header}
    <main id="main">
      <section class="hero agent-hero code-hero" aria-labelledby="code-title">
        <div class="agent-orbits" aria-hidden="true">
          <i></i><i></i><i></i><span>DESIGN / ${total}</span>
        </div>
        <div class="content-width agent-hero-content">${cat === series.CAT ? '\n          <p class="hero-eyebrow"><span></span>' + name + '</p>' : ''}
          <h1 id="code-title">
            ${hero.title1}<br /><span>${hero.title2}</span>
          </h1>
          <p class="agent-intro">
            ${hero.intro}
          </p>
          <div class="hero-actions">
            <a
              class="button button-primary"
              href="${series.urlOf(first.no)}"
              >${hero.start} <span aria-hidden="true">↗</span></a
            ><a class="button button-text" href="#chapters"
              >查看阅读目录 <span aria-hidden="true">↓</span></a
            >
          </div>
          <p class="agent-count">
            ${total} <span>篇文章</span>${groups.length > 1 ? '<b>·</b>' + String(groups.length).padStart(2, '0') + ' <span>大分组</span>' : ''}
          </p>
        </div>
      </section>
      <div class="code-layout content-width" id="chapters">
        <aside class="code-sidebar">
          <p class="eyebrow">READING MAP</p>
          <p class="code-nav-title">分组导航</p>
          <nav aria-label="分组导航">
            ${navItems}
          </nav>
          <a class="code-return" href="/archives/">返回博客目录 ↗</a>
        </aside>
        <details class="code-picker">
          <summary>
            选择分组 · <span id="current-chapter">${groups[0].name}</span
            ><span aria-hidden="true">⌄</span>
          </summary>
          <nav aria-label="移动分组导航">
            ${navItems}
          </nav>
        </details>
        <div class="code-chapters">
${chapters}
        </div>
      </div>
      <section
        class="agent-related content-width"
        aria-labelledby="related-title"${cat === series.CAT ? '\n        id="agent-os"' : ''}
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

for (const topic of topics) {
  write('categories/' + topic.cat + '/index.html', injectGate(buildCategoryPage(topic), topic.cat));
}

/* ---------- 2. 全站博客面板：九个入口整块重建 ---------- */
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
for (const { cat, name, short, dot, chapters } of topics) {
  let s = read('index.html');
  const total = chapters.length;
  /* 本专题受密码保护：卡片要带拦截标记与锁图标，点击先弹密码框 */
  const guarded = catalog.isProtected(cat);
  const card = `<a class="series-card" href="/categories/${cat}/"${guarded ? ` data-protected-series-link="${cat}"` : ''}
            ><span class="series-symbol ${dot}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.6" y="4.2" width="16.8" height="3.6" rx="1.2"/><rect x="3.6" y="10.2" width="16.8" height="3.6" rx="1.2"/><rect x="3.6" y="16.2" width="16.8" height="3.6" rx="1.2"/></svg></span>
            <div class="series-body">
              <h4>${name}${guarded ? ' ' + catalog.LOCK_ICON : ''}</h4>
              <p>${short}</p>
            </div>
            <span class="series-count"
              >${String(total).padStart(2, '0')} 篇 <span aria-hidden="true">↗</span></span
            ></a
          >`;
  const cardRe = new RegExp('<a class="series-card" href="/categories/' + cat + '/"[\\s\\S]*?</a\\s*>');
  if (cardRe.test(s)) {
    s = s.replace(cardRe, card);
  } else {
    /* 插到最后一个专题卡（智能中台）之后：按整块匹配，别按 </a 猜位置 */
    const anchorRe = new RegExp('<a class="series-card" href="/categories/[a-z-]+/"[\\s\\S]*?</a\\s*>', 'g');
    let last = null;
    let m;
    while ((m = anchorRe.exec(s)) !== null) last = m;
    if (!last) throw new Error('首页找不到专题卡');
    s = s.slice(0, last.index + last[0].length) + '\n          ' + card + s.slice(last.index + last[0].length);
  }
  {
    s = s.replace(/>全部 \d+ 篇文章/, '>全部 ' + articleCount + ' 篇文章');
    s = s.replace(/<h3>[^<]*条路径，持续探索。<\/h3>/, '<h3>' + TOPIC_COUNT_CN + '条路径，持续探索。</h3>');
  }
  write('index.html', s);
}

/* ---------- 4. 归档页 ---------- */
for (const { cat, name, chapters, groups, hero } of topics) {
  let s = read('archives/index.html');
  const total = chapters.length;
  const order = catalog.SERIES.findIndex((topic) => topic.cat === cat) + 1;
  const linkBody = `<a href="#series-${cat}" class="topic-link"
            ><span>${name}</span><small>${String(total).padStart(2, '0')}</small></a
          >`;
  const topicLink = new RegExp('<a href="#series-' + cat + '" class="topic-link"[\\s\\S]*?</a\\s*>', 'g');
  if (topicLink.test(s)) {
    s = s.replace(topicLink, linkBody);
  } else {
    /* 桌面端与移动端各有一份品类链接，用同一个全局替换一次补齐 */
    const re = /(^([ \t]*)<a href="#series-platform" class="topic-link"\s*><span>[^<]*<\/span><small>\d+<\/small><\/a\s*>)/gm;
    if (!re.test(s)) throw new Error('归档页找不到品类链接锚点');
    s = s.replace(re, (_, whole, indent) => whole + '\n' + indent + linkBody);
  }
  {
    s = s.replace(
      /content="[^"]*、\d+ 篇文章：[^"]*"/,
      'content="' + TOPIC_COUNT_CN + '大专题、' + articleCount + ' 篇文章：' + catalog.namesInOrder() + '的完整阅读目录。"'
    );
    s = s.replace(
      /<span>\d+ <small>个专题<\/small><\/span\s*>\s*<i><\/i><span>\d+ <small>篇文章<\/small>/,
      '<span>' + String(TOPIC_COUNT).padStart(2, '0') + ' <small>个专题</small></span\n            ><i></i><span>' + articleCount + ' <small>篇文章</small>'
    );
  }
  /* 分篇卡每次都重建 */
  {
    const cards = groups.map((g, gi) => {
      const items = series
        .listOf(g.key)
        .map(
          (c) => `            <a
              href="${series.urlOf(c.no)}"
              class="archive-item archive-item--table"
            >
              <span class="archive-num">${series.readingNumber(c)}</span>
              <span class="archive-name">${esc(c.title)}</span>
              <span class="archive-item-desc">${esc(descOf(c))}</span>
              <span class="archive-arrow" aria-hidden="true">↗</span>
            </a>`
        )
        .join('\n');
      return `          <div class="archive-card archive-card--part-sd-${g.key}">
            <div class="archive-card-header">
              <span class="archive-card-icon"></span>
              <div class="archive-card-info">
                <div class="archive-card-title">
                  <span>${groups.length > 1 ? 'Group ' + (gi + 1) + ' · ' + g.name : '文章目录'}</span>
                  <span class="archive-card-sub">${GROUP_EN[g.key] || ''}</span>
                </div>
                <div class="archive-card-desc">${g.desc}</div>
              </div>
            </div>
${items}
          </div>`;
    }).join('\n');

    const section = `        <section
          class="archive-series-section archive-series-section--system-design"
          id="series-${cat}"
          aria-label="${name}系列"
        >
          <header class="reading-section-head">
            <div>
              <span class="section-index">${String(order).padStart(2, '0')} / READING PATH</span>
              <h2>${name}</h2>
              <p>${cat === series.CAT ? '架构不是画图，架构是在约束下做取舍。' : hero.intro}</p>
            </div>
            <a class="text-link" href="${series.urlOf(chapters[0].no)}"
              >从这里开始 <span aria-hidden="true">↗</span></a
            >
          </header>
${cards}
        </section>
`;
    /* 门禁会给这一段加上 protected-archive-section 与 data-protected-archive，
     * 定位时不能按整串类名匹配，否则找不到旧段就会把新段再追加一份。 */
    const sectionRe = new RegExp(
      '        <section\\n          class="archive-series-section archive-series-section--system-design[^"]*"\\s+id="series-' + cat + '"'
    );
    const hit = sectionRe.exec(s);
    const start = hit ? hit.index : -1;
    if (start >= 0) {
      const end = s.indexOf('        </section>\n', start);
      if (end < 0) throw new Error('归档页找不到本专题段的结尾');
      s = s.slice(0, start) + section + s.slice(end + '        </section>\n'.length);
    } else {
      const at = s.indexOf('      </div>\n    </main>');
      if (at < 0) throw new Error('归档页找不到正文末尾');
      s = s.slice(0, at) + section + s.slice(at);
    }
  }
  write('archives/index.html', injectArchivesGate(s));
}

/* ---------- 4c. 各专题页的「探索其他专题」网格 ---------- */
{
  const open = '<div class="agent-related-grid">';
  let n = 0;
  fs.readdirSync(path.join(ROOT, 'categories')).forEach((d) => {
    const p = path.join(ROOT, 'categories', d, 'index.html');
    if (!fs.existsSync(p)) return;
    const s = fs.readFileSync(p, 'utf8');
    const start = s.indexOf(open);
    if (start < 0) return;
    const from = start + open.length;
    const to = s.indexOf('</div>', from);
    if (to < 0) throw new Error('专题页的「探索其他专题」没有闭合：' + d);
    const others = catalog.SERIES.filter((o) => o.cat !== d)
      .map(
        (o) => `          <a href="/categories/${o.cat}/"${catalog.isProtected(o.cat) ? ` data-protected-series-link="${o.cat}"` : ''}
            ><small>${o.short}</small>
            <h3>${o.name}${catalog.isProtected(o.cat) ? ' ' + catalog.LOCK_ICON : ''} <span aria-hidden="true">↗</span></h3></a
          >`
      )
      .join('\n');
    const out = s.slice(0, from) + '\n' + others + '\n        ' + s.slice(to);
    if (out !== s) {
      fs.writeFileSync(p, out);
      n++;
    }
  });
  console.log('  各专题页「探索其他专题」：' + n + ' 个页面对齐专题清单');
}

/* ---------- 4b. portal.css：新增靛蓝系列点 + 版本号 ---------- */
{
  const cssFile = path.join(ROOT, 'css/portal.css');
  let css = fs.readFileSync(cssFile, 'utf8');
  if (!css.includes('.indigo {')) {
    css = css.replace('.moss {\n  color: #7fa86b;\n}', '.moss {\n  color: #7fa86b;\n}\n.indigo {\n  color: #6f79d4;\n}');
    fs.writeFileSync(cssFile, css);
    console.log('  css/portal.css 新增 .indigo 系列色');
  }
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
  bump(path.join(ROOT, 'index.html'));
  console.log('  portal.css 版本号对齐首页 v=' + PORTAL_CSS_V + '（' + bumped + ' 个页面）');
}

const chapterByUrl = new Map(built.map((c) => [series.urlOf(c.no), c]));
const isDesignEntry = (entry) => /<tag>(?:system-design|agent-os)<\/tag>|<category term="(?:system-design|agent-os)"\/>/.test(entry);

/* ---------- 5. 搜索索引 ---------- */
{
  let s = read('search.xml');
  /* 插入点用 URL 定位：别的专题改标题就会让写死的标题锚点失效 */
  const anchorUrl = '/2026/11/07/openclaw-01-overview/';
  let added = 0;
  /* 先删掉本专题已不存在的篇目（组被删或编号变了），否则索引里留着死链 */
  /* 一条 entry 是一个整体，不能跨条目匹配，否则会连带删掉别的专题 */
  const entryBlock = /  <entry>\n(?:(?!  <\/entry>)[\s\S])*?  <\/entry>\n/g;
  s = s.replace(entryBlock, (block) => {
    const m = block.match(/<url>([^<]*)<\/url>/);
    const chapter = m && chapterByUrl.get(m[1]);
    if (!chapter) return isDesignEntry(block) ? '' : block;
    const t = block.match(/<title>([^<]*)<\/title>/);
    if (t && t[1] !== chapter.title) return '';
    const cat = series.categoryOf(chapter);
    return block.replace(/<categories>[\s\S]*?<\/categories>/, '<categories><category>' + catalog.byCat[cat].name + '</category></categories>')
      .replace(/<tag>(?:system-design|agent-os)<\/tag>/, '<tag>' + cat + '</tag>');
  });
  built.forEach((c) => {
    const desc = descOf(c);
    const title = c.title;
    const cat = series.categoryOf(c);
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
    <categories><category>${catalog.byCat[cat].name}</category></categories>
    <tags><tag>${cat}</tag></tags>
  </entry>
`;
      const at = s.indexOf(anchorUrl);
      if (at < 0) throw new Error('search.xml 找不到锚点');
      const start = s.lastIndexOf('  <entry>', at);
      if (start < 0) throw new Error('search.xml 锚点不是条目的开头');
      s = s.slice(0, start) + entry + s.slice(start);
      added += 1;
    }
  });
  write('search.xml', s);
  console.log('  搜索索引新增 ' + added + ' 条');
}

/* ---------- 6. 订阅文件 ---------- */
{
  let s = read('atom.xml');
  const anchorUrl = '/2026/11/07/openclaw-01-overview/';
  let added = 0;
  /* 先删掉本专题已不存在的篇目（组被删或编号变了），否则订阅里留着死链 */
  /* 一条 entry 是一个整体，不能跨条目匹配，否则会连带删掉别的专题 */
  const entryBlock = /<entry>(?:(?!<\/entry>)[\s\S])*?<\/entry>\n/g;
  s = s.replace(entryBlock, (block) => {
    const m = block.match(/<link href="http:\/\/lianjifu\.cn([^"]*)"/);
    const chapter = m && chapterByUrl.get(m[1]);
    if (!chapter) return isDesignEntry(block) ? '' : block;
    const t = block.match(/<title>([^<]*)<\/title>/);
    if (t && t[1] !== chapter.title) return '';
    const cat = series.categoryOf(chapter);
    return block.replace(
      /<category term="[^"]*"\/>\s*<category term="(?:system-design|agent-os)"\/>/,
      '<category term="' + catalog.byCat[cat].name + '"/><category term="' + cat + '"/>'
    );
  });
  built.forEach((c) => {
    const desc = descOf(c);
    const title = c.title;
    const cat = series.categoryOf(c);
    const re = new RegExp(
      '(<title>' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</title><link href="http://lianjifu\\.cn' +
        series.urlOf(c.no).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"/><id>[^<]*</id><published>[^<]*</published><updated>[^<]*</updated><summary type="html">)[\\s\\S]*?(</summary>)'
    );
    if (re.test(s)) {
      s = s.replace(re, (_, a, b) => a + desc.replace(/&/g, '&amp;') + b);
    } else {
      const entry = `<entry><title>${title}</title><link href="http://lianjifu.cn${series.urlOf(
        c.no
      )}"/><id>http://lianjifu.cn${series.urlOf(c.no)}</id><published>${series.dateOf(c.no)}T10:00:00.000Z</published><updated>${series.dateOf(
        c.no
      )}T12:00:00.000Z</updated><summary type="html">${desc.replace(/&/g, '&amp;')}</summary><category term="${catalog.byCat[cat].name}"/><category term="${cat}"/></entry>\n`;
      const at = s.indexOf(anchorUrl);
      if (at < 0) throw new Error('atom.xml 找不到锚点');
      const start = s.lastIndexOf('<entry>', at);
      if (start < 0) throw new Error('atom.xml 锚点不是条目的开头');
      s = s.slice(0, start) + entry + s.slice(start);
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
  /* 按文件路径认领，不按编号认领：编号在重排里变了，按编号认第二遍就会把行写到别的篇目上。
   * 一行的 file 要么已经是新路径，要么是同一篇文章的旧路径（slug 没变，只是编号挪了位）。 */
  const chapterByFile = new Map();
  series.CHAPTERS.forEach((c) => chapterByFile.set(series.fileOf(c.no), c));
  const legacyByFile = new Map();
  series.LEGACY_MAP.forEach(([oldNo, slug, newNo]) => {
    const c = series.byNo[String(newNo).padStart(2, '0')];
    if (!c || c.slug !== slug) return; /* 退役的旧篇目不认领，它的内容在别的新篇目里 */
    legacyByFile.set(series.legacyUrlOf(oldNo, slug, newNo).replace(/^\//, '') + 'index.html', c);
  });

  const kept = [];
  let dropped = 0;
  let rewritten = 0;
  rows.forEach((r) => {
    if (r.series !== series.CAT && r.series !== series.AGENT_OS_CAT) {
      kept.push(r);
      return;
    }
    const c = chapterByFile.get(r.file) || legacyByFile.get(r.file);
    if (!c) {
      dropped += 1;
      return;
    }
    const url = series.urlOf(c.no);
    const file = series.fileOf(c.no);
    const cat = series.categoryOf(c);
    const order = Number(series.readingNumber(c));
    if (r.url !== url || r.file !== file || r.title !== c.title || r.order !== order || r.series !== cat) {
      rewritten += 1;
      kept.push({ ...r, url, file, title: c.title, series: cat, order });
      return;
    }
    kept.push(r);
  });
  if (dropped || rewritten) {
    fs.writeFileSync(manifestPath, JSON.stringify(kept, null, 2) + '\n');
    console.log('  正文基准：删除 ' + dropped + ' 条，改写 ' + rewritten + ' 条');
  }
  const wired = new Set(
    kept.map((r) => r.file)
  );
  const todo = built.filter((c) => !wired.has(series.fileOf(c.no))).map((c) => c.no);
  if (todo.length) {
    const newRows = todo.map((no) => ({
      url: series.urlOf(no),
      file: series.fileOf(no),
      title: series.byNo[no].title,
      series: series.categoryOf(series.byNo[no]),
      order: Number(series.readingNumber(series.byNo[no])),
      bodyHash: '',
      bodyLength: 0,
      headings: 0,
    }));
    kept.push(...newRows);
    fs.writeFileSync(manifestPath, JSON.stringify(kept, null, 2) + '\n');
    console.log('  正文基准插入 ' + todo.length + ' 条（哈希待重算）');
  }
  /* 本专题的行要连成一块并按新编号排好：重排把行号挪了位，不收拾就会散在各处 */
  {
    const isDesign = (r) => r.series === series.CAT || r.series === series.AGENT_OS_CAT;
    const mine = [series.CAT, series.AGENT_OS_CAT].flatMap((cat) =>
      kept.filter((r) => r.series === cat).sort((a, b) => a.order - b.order)
    );
    const others = kept.filter((r) => !isDesign(r));
    const first = kept.findIndex(isDesign);
    const at = first < 0 ? others.length : others.slice(0, first).length;
    const sorted = others.slice(0, at).concat(mine, others.slice(at));
    if (JSON.stringify(sorted) !== JSON.stringify(kept)) {
      fs.writeFileSync(manifestPath, JSON.stringify(sorted, null, 2) + '\n');
      console.log('  正文基准：本专题 ' + mine.length + ' 条已按新编号排好');
    }
  }
}

/* ---------- 8. 校验脚本的期望篇数 ---------- */
{
  const rows = JSON.parse(read('docs/article-manifest.json'));
  const expected = rows.length;
  const files = [
    ['scripts/verify-articles.cjs', /if\(rows\.length!==\d+\)/, 'if(rows.length!==' + expected + ')'],
    ['scripts/verify-articles.cjs', /console\.log\("\d+ exact article-body/, 'console.log("' + expected + ' exact article-body'],
    ['scripts/update-manifest.cjs', /const EXPECTED = \d+;/, 'const EXPECTED = ' + expected + ';'],
  ];
  files.forEach(([f, re, to]) => {
    const p = path.join(ROOT, f);
    let s = fs.readFileSync(p, 'utf8');
    if (!re.test(s)) throw new Error('期望篇数那行没找到：' + f);
    fs.writeFileSync(p, s.replace(re, to));
  });
  console.log('  期望篇数改为 ' + expected);
}

console.log('\n下一步：node scripts/update-manifest.cjs --write');

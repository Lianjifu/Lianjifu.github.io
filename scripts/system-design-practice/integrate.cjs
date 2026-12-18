'use strict';
/* 把「系统设计实战手记」专题接进全站：专题页、博客面板、首页、归档页、专题互链。
 *
 * 用法：node scripts/system-design-practice/integrate.cjs
 *
 * 索引与订阅文件的补写放在 integrate-index.cjs（两个脚本都幂等）。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');
const catalog = require('../series-catalog.cjs');
const { injectGate, injectArchivesGate } = require('../protected-gate.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/system-design-practice-source');

const HERO = {
  eyebrow: '系统设计实战手记',
  title1: '一道系统设计题，',
  title2: '从需求走到兜底。',
  desc:
    '二十五篇：三篇系统设计方法论，二十二篇各自独立的系统设计题。每篇从需求边界与容量账出发，写清架构、数据模型、关键取舍、失败兜底与演进验收。',
  intro:
    '三篇方法手册讲清设计顺序、工具路由与一致性谱系；二十二篇系统设计题各自独立成篇，覆盖业务系统、存储与计算、实时多媒体、AI 平台。正文不跨篇引用，分组只作导航，每篇都能单独读完。',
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
const total = built.length;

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

  const navItems = series.GROUPS.map(
    (g) =>
      '<a class="chapter-link" href="#' +
      g.key +
      '"><span>' +
      g.no +
      '</span>' +
      g.name +
      '<small>' +
      String(series.listOf(g.key).length).padStart(2, '0') +
      '</small></a>'
  ).join('\n            ');

  const chapters = series.GROUPS.map((g, gi) => {
    const items = series
      .listOf(g.key)
      .map(
        (c) =>
          '              <li>\n                <a href="' +
          series.urlOf(c.no) +
          '"><span class="code-entry-number">' +
          c.no +
          '</span><span>' +
          esc(c.title) +
          '</span><span class="code-entry-arrow" aria-hidden="true">↗</span></a>\n              </li>'
      )
      .join('\n');
    return [
      '          <section',
      '            class="code-chapter"',
      '            id="' + g.key + '"',
      '            aria-labelledby="chapter-title-' + g.key + '"',
      '          >',
      '            <header class="code-chapter-head">',
      '              <p class="eyebrow">GROUP / ' + String(gi + 1).padStart(2, '0') + '</p>',
      '              <div>',
      '                <h2 id="chapter-title-' + g.key + '">' + g.name + '</h2>',
      '                <span>' + String(series.listOf(g.key).length).padStart(2, '0') + ' 篇</span>',
      '              </div>',
      '              <p>' + g.desc + '</p>',
      '            </header>',
      '            <ol class="code-entries">',
      items,
      '            </ol>',
      '          </section>',
    ].join('\n');
  }).join('\n');

  const others = catalog.SERIES.filter((o) => o.cat !== series.CAT)
    .map(
      (o) =>
        '          <a href="/categories/' +
        o.cat +
        '/"\n            ><small>' +
        o.short +
        '</small>\n            <h3>' +
        o.name +
        ' <span aria-hidden="true">↗</span></h3></a\n          >'
    )
    .join('\n');

  const first = built[0];

  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="UTF-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=2">',
    '  <meta name="theme-color" content="#0f172a">',
    '  <title>' + series.SERIES + " | LianJiFu'blogs</title>",
    '  <meta name="description" content="' + esc(HERO.desc || HERO.intro) + '">',
    '  <meta property="og:type" content="website">',
    '  <meta property="og:title" content="' + series.SERIES + '">',
    "  <meta property=\"og:site_name\" content=\"LianJiFu'blogs\">",
    '  <meta property="og:description" content="' + esc(HERO.desc || HERO.intro) + '">',
    '  <meta property="og:image" content="http://lianjifu.cn/uploads/avatar.png">',
    '  <link rel="canonical" href="https://www.lianjifu.cn/categories/' + series.CAT + '/">',
    '  <link rel="stylesheet" href="/css/portal.css?v=' + PORTAL_CSS_V + '">',
    '  <link rel="stylesheet" href="/css/security-series.css?v=1">',
    '  <link rel="stylesheet" href="/css/agent-series.css?v=1">',
    '  <link rel="stylesheet" href="/css/system-design-practice-index.css?v=1">',
    '  <script src="/js/portal.js?v=7" defer></script>',
    '</head>',
    '<body id="top" class="personal-series" data-series="' + series.CAT + '">' + sprite,
    header,
    '    <main id="main">',
    '      <section class="hero agent-hero code-hero" aria-labelledby="code-title">',
    '        <div class="agent-orbits" aria-hidden="true">',
    '          <i></i><i></i><i></i><span>DESIGN / ' + total + '</span>',
    '        </div>',
    '        <div class="content-width agent-hero-content">',
    '          <p class="hero-eyebrow"><span></span>' + HERO.eyebrow + '</p>',
    '          <h1 id="code-title">',
    '            ' + HERO.title1 + '<br /><span>' + HERO.title2 + '</span>',
    '          </h1>',
    '          <p class="agent-intro">',
    '            ' + HERO.intro,
    '          </p>',
    '          <div class="hero-actions">',
    '            <a',
    '              class="button button-primary"',
    '              href="' + series.urlOf(first.no) + '"',
    '              >从「五步做完一道陌生系统题」开始 <span aria-hidden="true">↗</span></a',
    '            ><a class="button button-text" href="#chapters"',
    '              >查看阅读目录 <span aria-hidden="true">↓</span></a',
    '            >',
    '          </div>',
    '          <p class="agent-count">',
    '            ' + total + ' <span>篇文章</span><b>·</b>05 <span>个主题分组</span>',
    '          </p>',
    '          <p class="agent-note">',
    '            二十五篇各自独立成篇：三篇方法手册，二十二篇系统设计题。正文不跨篇引用，分组只是导航，每篇都能单独读完。',
    '          </p>',
    '        </div>',
    '      </section>',
    '      <div class="code-layout content-width" id="chapters">',
    '        <aside class="code-sidebar">',
    '          <p class="eyebrow">READING MAP</p>',
    '          <p class="code-nav-title">主题导航</p>',
    '          <nav aria-label="主题导航">',
    navItems,
    '          </nav>',
    '          <a class="code-return" href="/archives/">返回博客目录 ↗</a>',
    '        </aside>',
    '        <details class="code-picker">',
    '          <summary>',
    '            选择主题 · <span id="current-chapter">系统设计方法论</span',
    '            ><span aria-hidden="true">⌄</span>',
    '          </summary>',
    '          <nav aria-label="移动主题导航">',
    navItems,
    '          </nav>',
    '        </details>',
    '        <div class="code-chapters">',
    chapters,
    '        </div>',
    '      </div>',
    '      <section',
    '        class="agent-related content-width"',
    '        aria-labelledby="related-title"',
    '      >',
    '        <div class="agent-section-heading">',
    '          <div>',
    '            <p class="eyebrow">KEEP EXPLORING</p>',
    '            <h2 id="related-title">探索其他专题</h2>',
    '          </div>',
    '          <a href="/archives/">返回博客目录 ↗</a>',
    '        </div>',
    '        <div class="agent-related-grid">',
    others,
    '        </div>',
    '      </section>',
    '    </main>',
    footer,
    '  </body>',
    '</html>',
    '',
  ].join('\n');
}

write('categories/' + series.CAT + '/index.html', injectGate(buildCategoryPage(), series.CAT));

/* ---------- 2. 全站博客面板：十个入口整块重建 ---------- */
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
  const card = [
    '<a class="series-card" href="/categories/' + series.CAT + '/"',
    '            ><span class="series-symbol cyan" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.8" cy="12" r="2.2"/><circle cx="12" cy="6.2" r="2.2"/><circle cx="12" cy="17.8" r="2.2"/><circle cx="19.2" cy="12" r="2.2"/><path d="M7 12h2.8M14.2 12h2.8M12 8.4v7.2"/></svg></span>',
    '            <div class="series-body">',
    '              <h4>' + series.SERIES + '</h4>',
    '              <p>' + catalog.byCat[series.CAT].short + '</p>',
    '            </div>',
    '            <span class="series-count"',
    '              >' + String(total).padStart(2, '0') + ' 篇 <span aria-hidden="true">↗</span></span',
    '            ></a',
    '          >',
  ].join('\n');
  const cardRe = new RegExp(
    '<a class="series-card" href="/categories/' + series.CAT + '/"[\\s\\S]*?</a\\s*>'
  );
  if (cardRe.test(s)) {
    s = s.replace(cardRe, card);
  } else {
    const anchorRe = new RegExp(
      '<a class="series-card" href="/categories/[a-z-]+/"[\\s\\S]*?</a\\s*>',
      'g'
    );
    let last = null;
    let m;
    while ((m = anchorRe.exec(s)) !== null) last = m;
    if (!last) throw new Error('首页找不到专题卡');
    s = s.slice(0, last.index + last[0].length) + card + s.slice(last.index + last[0].length);
  }
  {
    const rows = JSON.parse(read('docs/article-manifest.json'));
    const already = rows.filter((r) => r.series === series.CAT).length;
    const total2 = rows.length - already + total;
    s = s.replace(/>全部 \d+ 篇文章/, '>全部 ' + total2 + ' 篇文章');
    s = s.replace(/<h3>[^<]*条路径，持续探索。<\/h3>/, '<h3>' + catalog.TOPIC_COUNT_CN + '条路径，持续探索。</h3>');
  }
  write('index.html', s);
}

/* ---------- 4. 归档页 ---------- */
{
  let s = read('archives/index.html');
  const linkBody = [
    '<a href="#series-' + series.CAT + '" class="topic-link"',
    '            ><span>' + series.SERIES + '</span><small>' + String(total).padStart(2, '0') + '</small></a',
    '          >',
  ].join('\n');
  if (!s.includes('#series-' + series.CAT)) {
    /* 桌面端与移动端各有一份品类链接，用同一个全局替换一次补齐 */
    const re = /(^([ \t]*)<a href="#series-system-design" class="topic-link"\s*><span>[^<]*<\/span><small>\d+<\/small><\/a\s*>)/gm;
    if (!re.test(s)) throw new Error('归档页找不到品类链接锚点');
    s = s.replace(re, (_, whole, indent) => whole + '\n' + indent + linkBody);
  }
  {
    const rows = JSON.parse(read('docs/article-manifest.json'));
    const already = rows.filter((r) => r.series === series.CAT).length;
    const total2 = rows.length - already + total;
    s = s.replace(
      /content="[^"]*、\d+ 篇文章：[^"]*"/,
      'content="' + catalog.TOPIC_COUNT_CN + '大专题、' + total2 + ' 篇文章：' + catalog.namesInOrder() + '的完整阅读目录。"'
    );
    s = s.replace(
      /<span>0?\d <small>个专题<\/small><\/span\s*>\s*<i><\/i><span>\d+ <small>篇文章<\/small>/,
      '<span>' + String(catalog.TOPIC_COUNT).padStart(2, '0') + ' <small>个专题</small></span\n            ><i></i><span>' + total2 + ' <small>篇文章</small>'
    );
    s = s.replace(
      new RegExp(
        '(<a href="#series-' +
          series.CAT +
          '" class="topic-link"\\s*><span>' +
          series.SERIES +
          '<\\/span><small>)\\d+(<\\/small>)',
        'g'
      ),
      '$1' + String(total).padStart(2, '0') + '$2'
    );
  }
  /* 分篇卡每次都重建 */
  {
    const EN = ['Methodology', 'Business Systems', 'Storage & Compute', 'Realtime & Media', 'AI Platform'];
    const cards = series.GROUPS.map((g, gi) => {
      const items = series
        .listOf(g.key)
        .map(
          (c) =>
            '            <a\n' +
            '              href="' +
            series.urlOf(c.no) +
            '"\n' +
            '              class="archive-item archive-item--table"\n' +
            '            >\n' +
            '              <span class="archive-num">' +
            c.no +
            '</span>\n' +
            '              <span class="archive-name">' +
            esc(c.title) +
            '</span>\n' +
            '              <span class="archive-item-desc">' +
            esc(descOf(c)) +
            '</span>\n' +
            '              <span class="archive-arrow" aria-hidden="true">↗</span>\n' +
            '            </a>'
        )
        .join('\n');
      return [
        '          <div class="archive-card archive-card--part-sdp-' + g.key + '">',
        '            <div class="archive-card-header">',
        '              <span class="archive-card-icon"></span>',
        '              <div class="archive-card-info">',
        '                <div class="archive-card-title">',
        '                  <span>主题 ' + (gi + 1) + ' · ' + g.name + '</span>',
        '                  <span class="archive-card-sub">' + EN[gi] + '</span>',
        '                </div>',
        '                <div class="archive-card-desc">' + g.desc + '</div>',
        '              </div>',
        '            </div>',
        items,
        '          </div>',
      ].join('\n');
    }).join('\n');

    const section = [
      '        <section',
      '          class="archive-series-section archive-series-section--system-design-practice"',
      '          id="series-' + series.CAT + '"',
      '          aria-label="' + series.SERIES + '系列"',
      '        >',
      '          <header class="reading-section-head">',
      '            <div>',
      '              <span class="section-index">' + String(ORDER).padStart(2, '0') + ' / READING PATH</span>',
      '              <h2>' + series.SERIES + '</h2>',
      '              <p>一道系统设计题，从需求走到兜底。</p>',
      '            </div>',
      '            <a class="text-link" href="' + series.urlOf(built[0].no) + '"',
      '              >从这里开始 <span aria-hidden="true">↗</span></a',
      '            >',
      '          </header>',
      cards,
      '        </section>',
      '',
    ].join('\n');

    const marker =
      '        <section\n          class="archive-series-section archive-series-section--system-design-practice"';
    const start = s.indexOf(marker);
    if (start >= 0) {
      const end = s.indexOf('        </section>\n', start);
      if (end < 0) throw new Error('归档页找不到本专题段的结尾');
      s = s.slice(0, start) + section + s.slice(end + '        </section>\n'.length);
    } else {
      /* 插在「软件系统设计手记」那一段之后 */
      const prevStart = s.indexOf(
        '        <section\n          class="archive-series-section archive-series-section--system-design"'
      );
      if (prevStart < 0) throw new Error('归档页找不到软件系统设计手记那一段');
      const prevEnd = s.indexOf('        </section>\n', prevStart);
      if (prevEnd < 0) throw new Error('归档页找不到那一段的结尾');
      const at = prevEnd + '        </section>\n'.length;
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
        (o) =>
          '          <a href="/categories/' +
          o.cat +
          '/"\n            ><small>' +
          o.short +
          '</small>\n            <h3>' +
          o.name +
          ' <span aria-hidden="true">↗</span></h3></a\n          >'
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

/* ---------- 4b. portal.css：新增青蓝系列点 + 版本号 ---------- */
{
  const cssFile = path.join(ROOT, 'css/portal.css');
  let css = fs.readFileSync(cssFile, 'utf8');
  if (!css.includes('.cyan {')) {
    css = css.replace(
      '.indigo {\n  color: #6f79d4;\n}',
      '.indigo {\n  color: #6f79d4;\n}\n.cyan {\n  color: #45b3c4;\n}'
    );
    fs.writeFileSync(cssFile, css);
    console.log('  css/portal.css 新增 .cyan 系列色');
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

module.exports = { built, total, descOf, read, write, esc, panelFiles };
require('./integrate-index.cjs')(module.exports);

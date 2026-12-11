'use strict';
/* 把「DeepSeek Harness 源码手记」专题接进全站。
 *
 * 用法：node scripts/deepseek-harness/integrate.cjs
 *
 * 做的事：
 *   1. 生成专题页 categories/deepseek-harness/index.html
 *   2. 把专题入口同步进全站每一页的博客面板（文章页 + 分类页 + 归档 + 首页）
 *   3. 首页加一张专题卡、篇数改成总数
 *   4. 归档页加专题小节与顶部品类链接
 *   5. 搜索索引与订阅文件补条目
 *   6. 正文基准插入占位行
 *   7. 改了 portal.css / article-reader.js 的版本号，全站一起换
 *
 * 只处理「页面已生成、但还没接进全站」的篇目；重复执行不会重复插入。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');
const catalog = require('../series-catalog.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SHELL = path.join(ROOT, '2026/11/07/openclaw-01-overview/index.html');

const HERO = {
  eyebrow: 'DeepSeek Harness 源码手记',
  title1: '从插件内核，',
  title2: '拆到能力边界。',
  intro:
    '以 DeepSeek 开源的 Agent 运行时 dsh 为对象，分三辑二十三篇：第一辑六篇拆骨架——插件内核、配置装配、会话日志、智能体循环、工具调用，一次请求走完整条链路；第二辑十二篇铺能力面——模型接入、沙箱、审批、外部能力、子智能体、编排、调度、上下文、工作区、存储、前端与检索；第三辑五篇走类型面——契约怎么生成、词汇怎么定义、产物怎么被保管与装载，以及一次远程调用怎么过完九道闸门。',
  count: (n) => n,
};

/* 三辑：骨架、能力面与类型 */
const GROUPS = [
  {
    id: 'dsh-skeleton',
    no: '01',
    title: '骨架',
    en: 'Skeleton',
    desc:
      '六篇一条线：先看插件内核提供哪几件事，再看这些机制怎么被装配起来、状态存在哪、循环怎么跑、能力怎么交出去，最后一篇把前五篇合起来动态走一遍。',
    list: series.listOf(1),
  },
  {
    id: 'dsh-capability',
    no: '02',
    title: '能力面',
    en: 'Capabilities',
    desc:
      '十二篇铺开骨架之外的那一圈：模型怎么接、执行怎么被约束、人怎么介入、外部能力怎么进来、运行时怎么派生、多个 agent 怎么编排、时间与上下文怎么管、产物与存储怎么落、前端怎么触达、过去的事怎么回看。',
    list: series.listOf(2),
  },
  {
    id: 'dsh-types',
    no: '03',
    title: '类型',
    en: 'Types',
    desc:
      '类型怎么变成可以跨进程传输的契约：构建期的代码生成器怎么读源码、怎么把类型固化成 Zod 与调用描述符；契约由哪几组词汇组成；产物怎么被注册表收养、怎么被装载器发现与校验；以及一次调用怎么过完九道闸门。',
    list: series.listOf(3),
  },
];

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

/* 每篇的一句话：取源稿 front matter 里的 desc */
function descOf(c) {
  const f = path.join(ROOT, 'docs/deepseek-harness-source', c.source + '.md');
  if (!fs.existsSync(f)) return '';
  const m = read(path.relative(ROOT, f)).match(/^desc:\s*(.+)$/m);
  return m ? m[1].trim() : '';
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

  const builtOf = (list) => list.filter((c) => built.some((b) => b.no === c.no));

  const navItems = GROUPS.map(
    (g) =>
      `<a class="chapter-link" href="#${g.id}"><span>${g.no}</span>${g.title}<small>${String(builtOf(g.list).length).padStart(2, '0')}</small></a>`
  ).join('\n            ');

  const chapters = GROUPS.map((g) => {
    const items = builtOf(g.list)
      .map(
        (c) => `              <li>
                <a href="${series.urlOf(c.no)}"><span class="code-entry-number">${c.no}</span><span>${esc(c.title)}</span><span class="code-entry-arrow" aria-hidden="true">↗</span></a>
              </li>`
      )
      .join('\n');
    return `          <section
            class="code-chapter"
            id="${g.id}"
            aria-labelledby="chapter-title-${g.id}"
          >
            <header class="code-chapter-head">
              <p class="eyebrow">PART / ${g.no}</p>
              <div>
                <h2 id="chapter-title-${g.id}">${g.no} · ${g.title}</h2>
                <span>${String(builtOf(g.list).length).padStart(2, '0')} 篇</span>
              </div>
              <p>${g.desc}</p>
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

  const first = built[0];
  const total = built.length;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=2">
  <meta name="theme-color" content="#0f172a">
  <title>${series.SERIES} | LianJiFu'blogs</title>
  <meta name="description" content="${esc(HERO.intro)}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${series.SERIES}">
  <meta property="og:site_name" content="LianJiFu'blogs">
  <meta property="og:description" content="${esc(HERO.intro)}">
  <meta property="og:image" content="http://lianjifu.cn/uploads/avatar.png">
  <link rel="canonical" href="https://www.lianjifu.cn/categories/${series.CAT}/">
  <link rel="stylesheet" href="/css/portal.css?v=17">
  <link rel="stylesheet" href="/css/security-series.css?v=1">
  <link rel="stylesheet" href="/css/agent-series.css?v=1">
  <link rel="stylesheet" href="/css/deepseek-harness-index.css?v=1">
  <script src="/js/portal.js?v=7" defer></script>
</head>
<body id="top" class="personal-series" data-series="${series.CAT}">${sprite}
${header}
    <main id="main">
      <section class="hero agent-hero code-hero" aria-labelledby="code-title">
        <div class="agent-orbits" aria-hidden="true">
          <i></i><i></i><i></i><span>SOURCE / ${total}</span>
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
              >从内核开始 <span aria-hidden="true">↗</span></a
            ><a class="button button-text" href="#chapters"
              >查看阅读目录 <span aria-hidden="true">↓</span></a
            >
          </div>
          <p class="agent-count">
            ${String(total).padStart(2, '0')} <span>篇文章</span><b>·</b>${String(GROUPS.length).padStart(2, '0')} <span>大篇章</span>
          </p>
        </div>
      </section>
      <div class="code-layout content-width" id="chapters">
        <aside class="code-sidebar">
          <p class="eyebrow">READING MAP</p>
          <p class="code-nav-title">专题导航</p>
          <nav aria-label="专题导航">
            ${navItems}
          </nav>
          <a class="code-return" href="/archives/">返回博客目录 ↗</a>
        </aside>
        <details class="code-picker">
          <summary>
            选择专题 · <span id="current-chapter">${GROUPS[0].title}</span
            ><span aria-hidden="true">⌄</span>
          </summary>
          <nav aria-label="移动专题导航">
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

write('categories/deepseek-harness/index.html', buildCategoryPage());

/* ---------- 2. 全站博客面板：加入本专题入口 ---------- */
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
console.log('  博客面板：' + panelHits + ' 个页面对齐专题清单');

/* ---------- 2b. 专题页的「探索其他专题」：每个专题页都要列出其余专题 ---------- */
function syncRelated(file, cat) {
  const s = fs.readFileSync(file, 'utf8');
  const open = '<div class="agent-related-grid">';
  const start = s.indexOf(open);
  if (start < 0) return false;
  const from = start + open.length;
  const to = s.indexOf('</div>', from);
  if (to < 0) throw new Error('探索其他专题没有闭合：' + path.relative(ROOT, file));
  const items = catalog.SERIES.filter((o) => o.cat !== cat)
    .map(
      (o) => `          <a href="/categories/${o.cat}/"
            ><small>${o.short}</small>
            <h3>${o.name} <span aria-hidden="true">↗</span></h3></a
          >`
    )
    .join('\n');
  const out = s.slice(0, from) + '\n' + items + '\n        ' + s.slice(to);
  if (out === s) return false;
  fs.writeFileSync(file, out);
  return true;
}

let relatedHits = 0;
fs.readdirSync(path.join(ROOT, 'categories')).forEach((d) => {
  const p = path.join(ROOT, 'categories', d, 'index.html');
  if (fs.existsSync(p) && syncRelated(p, d)) relatedHits++;
});
console.log('  探索其他专题：' + relatedHits + ' 个专题页对齐专题清单');

/* ---------- 3. 首页 ---------- */
{
  let s = read('index.html');
  const card = `<a class="series-card" href="/categories/${series.CAT}/"
            ><span class="series-symbol rust" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M4 12h16M4 17h10"/><circle cx="18" cy="17" r="2.6"/></svg></span>
            <div class="series-body">
              <h4>${series.SERIES}</h4>
              <p>${catalog.byCat[series.CAT].short}</p>
            </div>
            <span class="series-count"
              >${String(built.length).padStart(2, '0')} 篇 <span aria-hidden="true">↗</span></span
            ></a
          >`;
  const cardRe = new RegExp('<a class="series-card" href="/categories/' + series.CAT + '/"[\\s\\S]*?</a\\s*>');
  if (cardRe.test(s)) {
    s = s.replace(cardRe, card);
  } else {
    const anchor = '<a class="series-card" href="/categories/system-design-practice/"';
    const at = s.indexOf(anchor);
    if (at < 0) throw new Error('首页找不到专题卡锚点');
    const end = s.indexOf('</a\n          >', at);
    if (end < 0) throw new Error('首页专题卡没有闭合');
    s = s.slice(0, end + '</a\n          >'.length) + card + s.slice(end + '</a\n          >'.length);
  }
  {
    const rows = JSON.parse(read('docs/article-manifest.json'));
    const total =
      rows.length + (built.length - built.filter((c) => rows.some((r) => r.file === series.fileOf(c.no))).length);
    s = s.replace(/>全部 \d+ 篇文章/, '>全部 ' + total + ' 篇文章');
    s = s.replace(/十条路径，持续探索。/, '十一条路径，持续探索。');
  }
  write('index.html', s);
}

/* ---------- 4. 归档页 ---------- */
{
  let s = read('archives/index.html');
  if (!s.includes('#series-deepseek-harness')) {
    const link = `<a href="#series-deepseek-harness" class="topic-link"
            ><span>${series.SERIES}</span><small>${String(built.length).padStart(2, '0')}</small></a
          >`;
    const re = /<a href="#series-system-design-practice" class="topic-link"\s*><span>[^<]*<\/span><small>\d+<\/small><\/a\s*>/g;
    if (!re.test(s)) throw new Error('归档页找不到品类链接锚点');
    s = s.replace(re, (m) => m + link);
  }
  /* 专题改名之后，归档页顶部品类链接里的名字要跟着换 */
  {
    const re = new RegExp(
      '(<a href="#series-deepseek-harness" class="topic-link"\\s*><span>)[^<]*(<\/span><small>)',
      'g'
    );
    s = s.replace(re, '$1' + series.SERIES + '$2');
  }
  /* 篇数与专题数：总数 = 现有文章数 + 本专题篇数 */
  {
    const rows = JSON.parse(read('docs/article-manifest.json'));
    const total =
      rows.length + (built.length - built.filter((c) => rows.some((r) => r.file === series.fileOf(c.no))).length);
    s = s.replace(
      /content="[^"]*、\d+ 篇文章：[^"]*"/,
      'content="' + catalog.TOPIC_COUNT_CN + '大专题、' +
        total +
        ' 篇文章：' + catalog.namesInOrder() + '的完整阅读目录。"'
    );
    s = s.replace(
      /<span>\d+ <small>个专题<\/small><\/span\s*>\s*<i><\/i><span>\d+ <small>篇文章<\/small>/,
      '<span>' + String(catalog.TOPIC_COUNT).padStart(2, '0') + ' <small>个专题</small></span\n            ><i></i><span>' + total + ' <small>篇文章</small>'
    );
    s = s.replace(
      new RegExp('(<a href="#series-deepseek-harness" class="topic-link"\\s*><span>' + series.SERIES + '<\\/span><small>)\\d+(<\\/small>)', 'g'),
      '$1' + String(built.length).padStart(2, '0') + '$2'
    );
  }
  /* 分篇卡每次都重建 */
  {
    const builtOf = (list) => list.filter((c) => built.some((b) => b.no === c.no));
    const cards = GROUPS.map((g, gi) => {
      const items = builtOf(g.list)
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
      const cardKey = gi === 0 ? 'skeleton' : gi === 1 ? 'capability' : 'types';
      return `          <div class="archive-card archive-card--part-dsh-${cardKey}">
            <div class="archive-card-header">
              <span class="archive-card-icon"></span>
              <div class="archive-card-info">
                <div class="archive-card-title">
                  <span>Part ${gi + 1} · ${g.title}</span>
                  <span class="archive-card-sub">${g.en}</span>
                </div>
                <div class="archive-card-desc">${g.desc}</div>
              </div>
            </div>
${items}
          </div>`;
    }).join('\n');

    const first = built[0];
    const order = catalog.SERIES.findIndex((s) => s.cat === series.CAT) + 1;
    const section = `        <section
          class="archive-series-section archive-series-section--deepseek-harness"
          id="series-deepseek-harness"
          aria-label="${series.SERIES}系列"
        >
          <header class="reading-section-head">
            <div>
              <span class="section-index">${String(order).padStart(2, '0')} / READING PATH</span>
              <h2>${series.SERIES}</h2>
              <p>${HERO.title1}${HERO.title2}</p>
            </div>
            <a class="text-link" href="${series.urlOf(first.no)}"
              >从这里开始 <span aria-hidden="true">↗</span></a
            >
          </header>
${cards}
        </section>
`;
    const start = s.indexOf('        <section\n          class="archive-series-section archive-series-section--deepseek-harness"');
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
  write('archives/index.html', s);
}

/* ---------- 4b. 归档页配色：新增本专题的卡面颜色 ---------- */
{
  const p = path.join(ROOT, 'css/archives.css');
  let css = fs.readFileSync(p, 'utf8');
  if (!css.includes('archive-card--part-dsh-types')) {
    css +=
      '\n.page-archives .archive-card--part-dsh-types .archive-card-icon { background: #5c6f4f; }\n' +
      '.page-archives .archive-card--part-dsh-types .archive-num { background: rgba(92, 111, 79, 0.12); color: #5c6f4f; }\n';
    fs.writeFileSync(p, css);
    console.log('  css/archives.css 新增本专题第三张分辑卡的配色');
  }
}

/* ---------- 5. 资源版本号：portal.css 加了新色，article-reader.js 改了复制按钮 ---------- */
{
  let bumped = 0;
  const bump = (file) => {
    let s = fs.readFileSync(file, 'utf8');
    const out = s
      .replace(/\/css\/portal\.css\?v=\d+/g, '/css/portal.css?v=17')
      .replace(/\/js\/article-reader\.js\?v=\d+/g, '/js/article-reader.js?v=3');
    if (out !== s) {
      fs.writeFileSync(file, out);
      bumped++;
    }
  };
  panelFiles.forEach((f) => bump(f));
  bump(path.join(ROOT, 'index.html'));
  console.log('  portal.css v=17 / article-reader.js v=3（' + bumped + ' 个页面）');
}

/* ---------- 6. 搜索索引 ---------- */
{
  let s = read('search.xml');
  const anchor = '  <entry>\n    <title>OpenClaw 是什么——概览与心智模型</title>';
  let added = 0;
  built.forEach((c) => {
    const desc = descOf(c);
    const title = series.byNo[c.no].title;
    /* 按 URL 认领条目：改了标题之后，旧的 title 还在，得跟着一起换 */
    const re = new RegExp(
      '  <entry>\\n    <title>[^\\n]*</title>\\n    <url>' +
        series.urlOf(c.no).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
        '</url>\\n(?:    <[^\\n]*\\n)*?  </entry>'
    );
    if (re.test(s)) {
      s = s.replace(
        re,
        () => `  <entry>
    <title>${title}</title>
    <url>${series.urlOf(c.no)}</url>
    <content><![CDATA[${desc}]]></content>
    <categories><category>${series.SERIES}</category></categories>
    <tags><tag>deepseek-harness</tag><tag>dsh</tag></tags>
  </entry>`
      );
    } else {
      const entry = `  <entry>
    <title>${title}</title>
    <url>${series.urlOf(c.no)}</url>
    <content><![CDATA[${desc}]]></content>
    <categories><category>${series.SERIES}</category></categories>
    <tags><tag>deepseek-harness</tag><tag>dsh</tag></tags>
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

/* ---------- 7. 订阅文件 ---------- */
{
  let s = read('atom.xml');
  const anchor = '<entry><title>OpenClaw 是什么——概览与心智模型</title>';
  let added = 0;
  built.forEach((c) => {
    const desc = descOf(c);
    const title = series.byNo[c.no].title;
    /* 按 URL 认领条目：改了标题之后，旧的 title 还在，得跟着一起换 */
    const re = new RegExp(
      '<entry><title>[^<]*</title><link href="http://lianjifu\\.cn' +
        series.urlOf(c.no).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
        '"/>[^<]*<id>[^<]*</id><published>[^<]*</published><updated>[^<]*</updated><summary type="html">[^<]*</summary><category term="[^"]*"/><category term="deepseek-harness"/></entry>\\n'
    );
    if (re.test(s)) {
      s = s.replace(
        re,
        () => `<entry><title>${title}</title><link href="http://lianjifu.cn${series.urlOf(c.no)}"/><id>http://lianjifu.cn${series.urlOf(c.no)}</id><published>${series.dateOf(c.no)}T10:00:00.000Z</published><updated>${series.dateOf(c.no)}T12:00:00.000Z</updated><summary type="html">${desc.replace(/&/g, '&amp;')}</summary><category term="${series.SERIES}"/><category term="deepseek-harness"/></entry>
`
      );
    } else {
      const entry = `<entry><title>${title}</title><link href="http://lianjifu.cn${series.urlOf(c.no)}"/><id>http://lianjifu.cn${series.urlOf(c.no)}</id><published>${series.dateOf(c.no)}T10:00:00.000Z</published><updated>${series.dateOf(c.no)}T12:00:00.000Z</updated><summary type="html">${desc.replace(/&/g, '&amp;')}</summary><category term="${series.SERIES}"/><category term="deepseek-harness"/></entry>\n`;
      if (!s.includes(anchor)) throw new Error('atom.xml 找不到锚点');
      s = s.replace(anchor, entry + anchor);
      added += 1;
    }
  });
  write('atom.xml', s);
  console.log('  订阅文件新增 ' + added + ' 条');
}

/* ---------- 8. 正文基准 ---------- */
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

/* ---------- 9. 校验脚本的期望篇数 ---------- */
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

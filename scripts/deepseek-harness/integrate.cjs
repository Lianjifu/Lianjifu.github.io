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
    '以 DeepSeek 开源的 Agent 运行时 dsh 为对象，分四辑二十三篇，沿一条学习线往下走：第一辑拆骨架，这个运行时由哪些对象组成；第二辑跟一次请求走完，从模型出去到结果回来；第三辑看请求之外留下的东西——上下文、产物、存储、回看；第四辑补上编译期那一层，这些类型契约怎么被固化下来。',
  count: (n) => n,
};

/* 四辑：一条从「有哪些东西」到「一次调用怎么走」再到「调用之外留下什么」
 * 最后到「这些东西的类型怎么保证」的学习线。 */
const GROUPS = [
  {
    id: 'dsh-skeleton',
    no: '01',
    title: '骨架',
    en: 'Skeleton',
    goal: '这个运行时由哪些对象组成，它们之间是什么关系。',
    desc:
      '六篇一条线：先看插件内核提供哪几件事，再看这些机制怎么被装配起来、状态存在哪、循环怎么跑、能力怎么交出去，最后一篇把前五篇合起来动态走一遍。',
    list: series.listOf(1),
  },
  {
    id: 'dsh-request',
    no: '02',
    title: '一次请求的一生',
    en: 'One Request',
    goal: '一次请求从模型出去，到结果回来，中间经过哪些层、每层能拒绝什么。',
    desc:
      '七篇按请求的流向排：请求怎么送出去，模型让工具做的事在哪儿执行，人怎么介入，外部能力怎么进来，怎么派生出一个子运行时，怎么把「谁做什么」搬出模型回合，最后是超出单次请求的时间维度。',
    list: series.listOf(2),
  },
  {
    id: 'dsh-beyond',
    no: '03',
    title: '请求之外',
    en: 'Beyond the Request',
    goal: '一次请求之外留下什么：上下文怎么攒，产物怎么交，数据怎么存，过去怎么找回来。',
    desc:
      '五篇处理的都是跨请求存活的东西。它们的共同点是：写下去容易，之后找回来或解释清楚难。',
    list: series.listOf(3),
  },
  {
    id: 'dsh-types',
    no: '04',
    title: '类型',
    en: 'Types',
    goal: '跨进程的类型契约怎么在编译期固化下来，又怎么在运行期守住。',
    desc:
      '五篇是一条链：先把类型固化成契约，再定义契约由什么词汇组成，然后是产物怎么被保管与装载，最后是一次调用怎么过完九道闸门。',
    list: series.listOf(4),
  },
];

/* ---------- 路线图：每篇读完能回答什么 ---------- */
const ROADMAP = {
  '01': '插件运行时与「把代码拆成文件夹」的区别在哪，必须成立的三件事是什么',
  '02': '一份配置怎么变成一张运行时拓扑图，热重载失败时整体怎么回滚',
  '03': '为什么模型所见必须能被重建，投影与不可变代各承担什么',
  '04': 'turn 与 step 的边界在哪，重试与取消挂在哪一层',
  '05': '一次工具执行要过六道关口，每道关口拦什么',
  '06': '把前五篇合成一次请求：架构、流程、时序三个视图',
  '07': 'provider 抽象抽象了什么、没抽象什么，七种流式词汇怎么统一',
  '08': '执行策略怎么从配置变成强制，fail-closed 在哪一步生效',
  '09': '审批与权限预设怎么分工，模型向人提问怎么回到会话',
  '10': 'MCP 的连接、舰队、资源三块怎么分，技能的多来源优先级怎么定',
  '11': '子运行时怎么被激活、隔离、回收，进程内 spawn 与 fork 差在哪',
  '12': '四种编排原语画出的形状，宿主函数怎么变成程序里的全局变量',
  '13': '定时、后台作业、长目标三种时间尺度各管什么',
  '14': '上下文由哪四笔账合成，什么条件下压缩、压完保留什么',
  '15': '工作区为什么比目录多一层身份，声明与实测之间的差距怎么处理',
  '16': 'ctx.storage 为什么是张表不碰 IO，会话日志的另一半是什么',
  '17': '双通道为什么这样切，浏览器侧要防的是哪两种攻击',
  '18': '检索为什么要在逻辑记录这一层做，反馈的权威与并发怎么定',
  '19': '构建期的代码生成器怎么把 TypeScript 类型固化成 Zod 与调用描述符',
  '20': '身份、资源、所有权、JSON 边界这四件事各自由谁定义、边界在哪',
  '21': '生成物怎么被原子地收进运行时、怎么在插件卸载时精确撤销',
  '22': '产物怎么被发现与逐字段校验，「没导出」与「导出了但坏了」为什么不能同一种失败',
  '23': '一次类型化调用经过哪九道闸门，为什么访问控制必须排在身份解析之前',
};

/* ---------- 工具 ---------- */
const { mdToHtml } = require('./md.cjs');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const write = (rel, s) => {
  fs.mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, rel), s);
  console.log('  ' + rel + ' 已更新');
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* portal.css 的版本号跟着首页走：写死在这里会随全站升级而过期，接一次线就把整站降回旧版本 */
const PORTAL_CSS_V = read('index.html').match(/\/css\/portal\.css\?v=(\d+)/)[1];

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

  const roadmap = GROUPS.map((g) => {
    const items = builtOf(g.list)
      .map(
        (c) => `              <li>
                <a href="${series.urlOf(c.no)}"><span class="code-entry-number">${c.no}</span><span><b>${esc(c.title)}</b><small>${esc(ROADMAP[c.no] || '')}</small></span><span class="code-entry-arrow" aria-hidden="true">↗</span></a>
              </li>`
      )
      .join('\n');
    return `          <div class="roadmap-group">
            <p class="eyebrow">PART / ${g.no}</p>
            <h3>${g.no} · ${g.title}<span>${String(builtOf(g.list).length).padStart(2, '0')} 篇</span></h3>
            <p class="roadmap-goal">${g.goal}</p>
            <ol class="code-entries">
${items}
            </ol>
          </div>`;
  }).join('\n');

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
              <p class="code-chapter-goal">${g.goal}</p>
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
  <link rel="stylesheet" href="/css/portal.css?v=${PORTAL_CSS_V}">
  <link rel="stylesheet" href="/css/security-series.css?v=1">
  <link rel="stylesheet" href="/css/agent-series.css?v=1">
  <link rel="stylesheet" href="/css/deepseek-harness-index.css?v=2">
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
            ><a class="button button-text" href="#roadmap"
              >先看路线图 <span aria-hidden="true">↓</span></a
            ><a class="button button-text" href="/categories/${series.CAT}/glossary/"
              >查术语表 <span aria-hidden="true">↗</span></a
            >
          </div>
          <p class="agent-count">
            ${String(total).padStart(2, '0')} <span>篇文章</span><b>·</b>${String(GROUPS.length).padStart(2, '0')} <span>大篇章</span>
          </p>
        </div>
      </section>
      <section class="roadmap content-width" id="roadmap" aria-labelledby="roadmap-title">
        <div class="agent-section-heading">
          <div>
            <p class="eyebrow">HOW TO READ</p>
            <h2 id="roadmap-title">从这里读起</h2>
          </div>
          <a href="/categories/${series.CAT}/glossary/">查术语表 ↗</a>
        </div>
        <p class="roadmap-intro">二十三篇不是二十三个并列的主题，是四段递进。每一段回答一个问题，每一篇读完你能多回答一个具体的问题。</p>
        <div class="roadmap-grid">
${roadmap}
        </div>
      </section>
      <div class="code-layout content-width" id="chapters">
        <aside class="code-sidebar">
          <p class="eyebrow">READING MAP</p>
          <p class="code-nav-title">专题导航</p>
          <nav aria-label="专题导航">
            ${navItems}
          </nav>
          <a class="code-return" href="/categories/${series.CAT}/glossary/">术语表 ↗</a>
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

/* ---------- 1b. 术语表页 ---------- */
/* 全系列共用的词汇表：每个跨篇反复出现的词只在这里定义一次，正文不重述。 */
function buildGlossaryPage() {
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

  const md = read('docs/deepseek-harness-glossary.md');
  const ctx = { imgHref: (src) => '/images/deepseek-harness/' + src.replace(/^figs\//, '') };
  const slug = (t) => 'g-' + t.replace(/[^\p{Letter}\p{Number}]+/gu, '-').replace(/^-|-$/g, '');
  /* 标题由这里处理，mdToHtml 只负责正文 */
  const blocks = md.split(/\n(?=##\s)/).slice(1);
  const html = [];
  const toc = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const head = lines[0].replace(/^##\s+/, '').trim();
    const level = head.startsWith('### ') ? 3 : 2;
    const title = level === 3 ? head.replace(/^###\s+/, '').trim() : head;
    const id = slug(title);
    html.push('<h' + level + ' id="' + id + '">' + title + '</h' + level + '>');
    toc.push('<a class="reading-toc-link level-' + level + '" href="#' + id + '">' + title + '</a>');
    /* 块内可能还有下一级标题，逐段切开 */
    const sub = lines.slice(1).join('\n').split(/\n(?=###\s+)/);
    for (const piece of sub) {
      const pl = piece.split('\n');
      const pHead = pl[0].replace(/^###\s+/, '').trim();
      if (pHead && pl[0].startsWith('### ')) {
        const pid = slug(pHead);
        html.push('<h3 id="' + pid + '">' + pHead + '</h3>');
        toc.push('<a class="reading-toc-link level-3" href="#' + pid + '">' + pHead + '</a>');
        html.push(mdToHtml(pl.slice(1), ctx));
      } else {
        html.push(mdToHtml(pl, ctx));
      }
    }
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=2">
  <meta name="theme-color" content="#0f172a">
  <title>术语表 | ${series.SERIES}</title>
  <meta name="description" content="「${series.SERIES}」二十三篇共用的词汇表：跨篇反复出现的概念，每个词在这里定义一次，正文只引用不重述。">
  <meta property="og:type" content="website">
  <meta property="og:title" content="术语表 | ${series.SERIES}">
  <meta property="og:site_name" content="LianJiFu'blogs">
  <meta property="og:description" content="「${series.SERIES}」二十三篇共用的词汇表。">
  <link rel="canonical" href="https://www.lianjifu.cn/categories/${series.CAT}/glossary/">
  <link rel="stylesheet" href="/css/portal.css?v=${PORTAL_CSS_V}">
  <link rel="stylesheet" href="/css/article.css?v=12">
  <script src="/js/portal.js?v=7" defer></script>
  <script src="/js/article-reader.js?v=3" defer></script>
</head>
<body id="top" class="page-post personal-article" data-series="${series.CAT}">${sprite}
${header}
<main id="main">
  <article class="post-block" itemscope itemtype="https://schema.org/Article">
    <header class="post-header">
      <div class="article-breadcrumb"><a href="/archives/">博客</a><span>/</span><a href="/categories/${series.CAT}/">${series.SERIES}</a></div>
      <span class="article-kicker">术语表</span>
      <h1 class="post-title" itemprop="name headline">术语表</h1>
      <div class="post-meta">
        <span class="post-meta-item"><span class="post-meta-item-text">二十三篇共用的一份词汇表，每个词在这里定义一次</span></span>
      </div>
    </header>
    <div class="article-reading-layout">
      <div class="post-body" itemprop="articleBody">
${html.filter(Boolean).join('\n\n')}
      </div><aside class="article-toc-aside"><details class="reading-toc"><summary>本页目录</summary><nav aria-label="本页目录">${toc.join('')}</nav></details></aside>
    </div>
    <nav class="article-pager" aria-label="专题阅读导航"><div><a href="/categories/${series.CAT}/"><small>← 返回</small><span>${series.SERIES}</span></a></div><div></div><a class="article-series-return" href="/archives/">返回博客目录 ↗</a></nav>
  </article>
</main>
${footer}
</body>
</html>
`;
}

write('categories/deepseek-harness/glossary/index.html', buildGlossaryPage());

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
    s = s.replace(/<h3>[^<]*条路径，持续探索。<\/h3>/, '<h3>' + catalog.TOPIC_COUNT_CN + '条路径，持续探索。</h3>');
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
      const cardKey = ['skeleton', 'request', 'beyond', 'types'][gi] || 'types';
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
  const before = css;
  /* 第二辑改名了：capability → request；再补第三辑 beyond */
  css = css.replace(
    /\.page-archives \.archive-card--part-dsh-capability \.archive-card-icon \{ background: #[0-9a-f]{6}; \}/,
    '.page-archives .archive-card--part-dsh-request .archive-card-icon { background: #7a5ea8; }'
  );
  css = css.replace(
    /\.page-archives \.archive-card--part-dsh-capability \.archive-num \{ background: rgba\([^)]*\); color: #[0-9a-f]{6}; \}/,
    '.page-archives .archive-card--part-dsh-request .archive-num { background: rgba(122, 94, 168, 0.12); color: #5b4488; }'
  );
  if (!css.includes('archive-card--part-dsh-beyond')) {
    css +=
      '\n.page-archives .archive-card--part-dsh-beyond .archive-card-icon { background: #2f7d5b; }\n' +
      '.page-archives .archive-card--part-dsh-beyond .archive-num { background: rgba(47, 125, 91, 0.12); color: #2f7d5b; }\n';
  }
  if (css !== before) {
    fs.writeFileSync(p, css);
    console.log('  css/archives.css 更新本专题四张分辑卡的配色');
  }
}

/* ---------- 5. 资源版本号：portal.css 加了新色，article-reader.js 改了复制按钮 ---------- */
{
  let bumped = 0;
  const bump = (file) => {
    let s = fs.readFileSync(file, 'utf8');
    const out = s
      .replace(/\/css\/portal\.css\?v=\d+/g, '/css/portal.css?v=' + PORTAL_CSS_V)
      .replace(/\/js\/article-reader\.js\?v=\d+/g, '/js/article-reader.js?v=3');
    if (out !== s) {
      fs.writeFileSync(file, out);
      bumped++;
    }
  };
  panelFiles.forEach((f) => bump(f));
  bump(path.join(ROOT, 'index.html'));
  console.log('  portal.css 对齐首页 v=' + PORTAL_CSS_V + ' / article-reader.js v=3（' + bumped + ' 个页面）');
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

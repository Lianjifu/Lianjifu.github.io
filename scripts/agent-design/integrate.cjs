'use strict';
/* 把已生成的篇目接进全站：专题页、归档页、首页、搜索索引、订阅文件、正文基准。
 *
 * 用法：node scripts/agent-design/integrate.cjs
 *
 * 只处理「页面已生成、但还没接进全站」的篇目；重复执行不会重复插入。
 * 正文哈希与篇数在最后由 update-manifest.cjs --write 重算。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');
const catalog = require('../series-catalog.cjs');
const { injectGate, injectArchivesGate } = require('../protected-gate.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const dirOf = (no) => series.dateOf(no).replace(/-/g, '/');

/* 分篇：按博客篇号 */
const PARTS = [
  {
    id: 'chapter-0',
    eyebrow: 'PART / 00',
    title: '设计方法与通用架构',
    desc: '三篇通用架构总纲：七阶段设计方法、从智能决策到受控执行的通用架构，以及架构模式与技术选型。',
    nos: ['01', '02', '03'],
  },
  {
    id: 'chapter-1',
    eyebrow: 'PART / 01',
    title: '数据与知识',
    desc: '两类「读 → 推理 → 答」的 Agent：一个读结构化数仓，一个读非结构化知识库。',
    nos: ['04', '05'],
  },
  {
    id: 'chapter-2',
    eyebrow: 'PART / 02',
    title: '业务与触达',
    desc: '面向用户的四类 Agent：客服、营销、电商、文旅——难点都在「动作会被执行」。',
    nos: ['06', '07', '08', '09'],
  },
  {
    id: 'chapter-3',
    eyebrow: 'PART / 03',
    title: '生产与合规',
    desc: '面向真实生产环境与法务场景：运维、安全运营、合同审查、办公写作——防线要落在执行层。',
    nos: ['10', '11', '12', '13'],
  },
  {
    id: 'chapter-4',
    eyebrow: 'PART / 04',
    title: '供给与决策',
    desc: '供应链：把自然语言经营目标变成受约束的补货与履约决策。',
    nos: ['14'],
  },
  {
    id: 'chapter-5',
    eyebrow: 'PART / 05',
    title: '虚拟数字人',
    desc: '七个岗位的数字员工：律师、医生、导购、导游、教师、HR、财务——难点都在「结论要由人签字」。',
    nos: ['15', '16', '17', '18', '19', '20', '21'],
  },
];

/* 页面文案里的篇数用中文数字，与专题页原有写法一致 */
const cn = (num) => {
  const d = '零一二三四五六七八九';
  if (num < 10) return d[num];
  if (num < 20) return '十' + (num % 10 ? d[num % 10] : '');
  return d[Math.floor(num / 10)] + '十' + (num % 10 ? d[num % 10] : '');
};

/* 业务领域数：方法论总纲不算业务领域 */
const DOMAINS = PARTS.filter((p) => p.id !== 'chapter-0').reduce((n, p) => n + p.nos.length, 0);

/* 归档页上每篇的一句话 */
const ARCHIVE_DESC = {
  '02': '通用架构与核心机制总纲：六层分层、Agent Loop、上下文工程、工具网关、持久化执行与治理边界。',
  '03': '七种执行模式的边界、架构模式决策流程与技术栈分层选型，以及组合架构与演进路径。',
  '04': '八步受控管线：意图路由、按需澄清、语义检索、查询计划、安全校验与反馈沉淀。',
  '05': '六步受控循环：查询改写、混合检索、重排收敛、充分性判断、提示构建与引用输出。',
  '06': '六步受控代办：风险预判、自主处理、边界判断、完整上下文转人工与人机协作。',
  '07': '六步受控营销：目标解析、人群预算预检、离线内容、原子频控、归因与复盘回流。',
  '08': '权限逐级收紧的动作链：导购读操作自主、交易写操作受控、售后查询自动与资金人工。',
  '09': '六步行程闭环：约束提取、宏观剪枝、微观校验、执行监测、局部重排与版本管理。',
  '10': '七步受控止血：风暴降解、收敛降噪、代码取数、交叉验证、分级预案与回滚复盘。',
  '11': '七步取证与最小遏制：证据独立性闸门、爆炸半径分级、幂等 TTL 与审计前置。',
  '12': '六步逐条判定：条款切分、规则取数、结构化比对项、闭集收敛、升级与律师复核。',
  '13': '六步把素材编译成可核验文档：交付分级、证据绑定、确定性渲染与人工终审。',
  '14': '四步约束决策：约束感知预测、安全库存、可行解求解与履约动态重排。',
  '15': '六步受控法律服务：冲突检查、双时点检索、结构化草稿、合规校验与律师签字。',
  '16': '五步受控分流：红线拦截、风险分层、用药信号、标准化服务与医生签字。',
  '17': '六步跨品牌导购：软硬约束分离、多源拉平、归一校验、可核验评分与偏好重排。',
  '18': '六步数字导游：场景感知、游客分型、RAG grounding、多模态输出与轨迹迭代。',
  '19': '六步教学：认知诊断、策略选择、单问引导、状态更新、掌握度验证与画像沉淀。',
  '20': '五步数字 HR：多 Agent 处理事务查询，重大劳动决定过代码级人工复核硬闸门。',
  '21': '六步财务审核：影像提取、规则校验、异常归因、分级授权、对账定位与审计留痕。',
};

/* 归档页的分篇卡：类名 / 中英标题 / 一句话 */
const ARCHIVE_PARTS = [
  {
    id: 'part-agent-method',
    title: 'Part 0 · 设计方法与通用架构',
    sub: 'Method & Architecture',
    desc: '三篇通用架构总纲：七阶段设计方法、通用架构核心机制与架构模式技术选型',
    nos: ['01', '02', '03'],
  },
  {
    id: 'part-agent-model',
    title: 'Part 1 · 数据与知识',
    sub: 'Data & Knowledge',
    desc: '两类「读 → 推理 → 答」的 Agent：一个读结构化数仓，一个读非结构化知识库',
    nos: ['04', '05'],
  },
  {
    id: 'part-agent-business',
    title: 'Part 2 · 业务与触达',
    sub: 'Business & Outreach',
    desc: '面向用户的四类 Agent：客服、营销、电商、文旅',
    nos: ['06', '07', '08', '09'],
  },
  {
    id: 'part-agent-production',
    title: 'Part 3 · 生产与合规',
    sub: 'Production & Compliance',
    desc: '面向真实生产环境与法务场景：运维、安全运营、合同审查、办公写作',
    nos: ['10', '11', '12', '13'],
  },
  {
    id: 'part-agent-supply',
    title: 'Part 4 · 供给与决策',
    sub: 'Supply & Decision',
    desc: '供应链：把经营目标变成受约束的补货与履约决策',
    nos: ['14'],
  },
  {
    id: 'part-agent-human',
    title: 'Part 5 · 虚拟数字人',
    sub: 'Digital Workers',
    desc: '七个岗位的数字员工：律师、医生、导购、导游、教师、HR、财务',
    nos: ['15', '16', '17', '18', '19', '20', '21'],
  },
];

/* ---------- 读源 ---------- */
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
function write(rel, s) {
  fs.writeFileSync(path.join(ROOT, rel), s);
  console.log('  ' + rel + ' 已更新');
}

/* ---------- 哪些篇目已经生成 ---------- */
const built = series.CHAPTERS.filter((c) => fs.existsSync(path.join(ROOT, dirOf(c.no), series.slugOf(c.no), 'index.html')));
if (!built.length) throw new Error('一篇都还没生成');

function descOf(c) {
  const s = fs.readFileSync(path.join(ROOT, 'docs/agent-design-source', c.source + '.md'), 'utf8');
  const fm = s.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const m = fm && fm[1].match(/^desc:\s*(.+)$/m);
  if (!m) throw new Error('源稿 front matter 缺少 desc：' + c.source);
  return m[1].trim().replace(/^['"]|['"]$/g, '');
}

const meta = {};
built.forEach((c) => {
  meta[c.no] = {
    no: c.no,
    url: series.urlOf(c.no),
    file: dirOf(c.no) + '/' + series.slugOf(c.no) + '/index.html',
    title: c.title,
    desc: descOf(c),
  };
});

/* 已经在正文基准里的篇目（基准里的 order 是数字，这里补齐成两位） */
const manifestPath = path.join(ROOT, 'docs/article-manifest.json');
const rows = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const wired = new Set(
  rows.filter((r) => r.series === series.CAT).map((r) => String(r.order).padStart(2, '0'))
);
const todo = built.filter((c) => !wired.has(c.no)).map((c) => c.no);

console.log('已生成 ' + built.length + ' 篇，本次接入 ' + todo.length + ' 篇：' + (todo.join('、') || '（无）'));

/* ---------- 1. 专题页 ---------- */
{
  const file = 'categories/agent-design/index.html';
  let s = read(file);

  const navItems = PARTS.map(
    (p) =>
      '<a class="chapter-link" href="#' + p.id + '"><span>' + p.eyebrow.replace('PART / ', '') + '</span>' + p.title + '<small>' + String(p.nos.length).padStart(2, '0') + '</small></a>'
  ).join('\n            ');
  s = s.replace(/(<nav aria-label="篇目导航">\n)[\s\S]*?(\n          <\/nav>)/, '$1            ' + navItems + '$2');
  s = s.replace(/(<nav aria-label="移动章节导航">\n)[\s\S]*?(\n          <\/nav>)/, '$1            ' + navItems + '$2');
  s = s.replace(/选择篇章 · <span id="current-chapter">[^<]*/, '选择篇章 · <span id="current-chapter">' + PARTS[0].title);

  const chapters = PARTS.map((p) => {
    const items = p.nos
      .filter((no) => meta[no])
      .map(
        (no) => `              <li>
                <a href="${meta[no].url}"><span class="code-entry-number">${no}</span><span>${meta[no].title}</span><span class="code-entry-arrow" aria-hidden="true">↗</span></a>
              </li>`
      )
      .join('\n');
    return `          <section class="code-chapter" id="${p.id}" aria-labelledby="chapter-title-${p.id}">
            <header class="code-chapter-head">
              <p class="eyebrow">${p.eyebrow}</p>
              <div>
                <h2 id="chapter-title-${p.id}">${p.title}</h2>
                <span>${String(p.nos.length).padStart(2, '0')} 篇</span>
              </div>
              <p>${p.desc}</p>
            </header>
            <ol class="code-entries">
${items}
            </ol>
          </section>`;
  }).join('\n');

  const start = s.search(/          <section class="code-chapter" id="chapter-\d+"/);
  const end = s.indexOf('        </div>\n      </div>\n      <section class="agent-related');
  if (start < 0 || end < 0) throw new Error('专题页找不到章节区');
  s = s.slice(0, start) + chapters + '\n' + s.slice(end);

  s = s.replace(
    /\d+ <span>篇已发布<\/span><b>·<\/b>\d+ <span>个业务领域<\/span>/,
    String(built.length).padStart(2, '0') +
      ' <span>篇已发布</span><b>·</b>' +
      DOMAINS +
      ' <span>个业务领域</span>'
  );
  s = s.replace(/<span>AGENT \/ \d+<\/span>/, '<span>AGENT / ' + built.length + '</span>');
  s = s.replace(
    /<meta name="description" content="[^"]*"\s*\/>/,
    '<meta name="description" content="' +
      cn(built.length) +
      '篇：三篇通用架构总纲加十一类 Agent 场景与七类岗位数字人。方法论讲从业务场景到生产级系统的七阶段设计，通用架构讲从智能决策到受控执行的核心机制，架构模式与技术选型讲七种执行模式的边界、决策流程与技术栈分层；其余各篇从业务现场出发，拆核心机制，再落到工程护栏与代价。" />'
  );
  s = s.replace(
    /<p class="agent-intro">[\s\S]*?<\/p>/,
    '<p class="agent-intro">\n            三篇通用架构总纲，加十一类 Agent 场景与七类岗位数字人，共' +
      cn(built.length) +
      '篇。前三篇讲从业务场景到生产级系统的七阶段设计方法、这套系统的分层与运行循环，以及七种执行模式各自的边界与选型路径；其后' +
      cn(DOMAINS) +
      '篇每篇从业务现场出发，拆核心机制，再落到工程护栏与代价：业务痛点 → 核心机制 → 工程落地反思 → 设计哲学。\n          </p>'
  );
  s = s.replace(
    /(<a class="button button-primary" href=")\/[^"]*("[\s\S]{0,40}?>)[^<]*(<span aria-hidden="true">↗<\/span><\/a>)/,
    '$1' + series.urlOf('01') + '$2从方法论开始 $3'
  );
  write(file, injectGate(s, series.CAT));
}

/* ---------- 2. 归档页 ---------- */
{
  const file = 'archives/index.html';
  let s = read(file);

  const cards = ARCHIVE_PARTS.map((p) => {
    const items = p.nos
      .filter((no) => meta[no])
      .map(
        (no) => `            <a
              href="${meta[no].url}"
              class="archive-item archive-item--table"
            >
              <span class="archive-num">${no}</span>
              <span class="archive-name">${meta[no].title}</span>
              <span class="archive-item-desc">${ARCHIVE_DESC[no]}</span>
              <span class="archive-arrow" aria-hidden="true">↗</span>
            </a>`
      )
      .join('\n');
    return `          <div class="archive-card archive-card--${p.id}">
            <div class="archive-card-header">
              <span class="archive-card-icon"></span>
              <div class="archive-card-info">
                <div class="archive-card-title">
                  <span>${p.title}</span>
                  <span class="archive-card-sub">${p.sub}</span>
                </div>
                <div class="archive-card-desc">${p.desc}</div>
              </div>
            </div>
${items}
          </div>`;
  }).join('\n');

  /* 整段分篇卡：连同原来那张 Part 1 卡一起换掉，重复执行不会重复插入 */
  const partStart = s.search(/          <div class="archive-card archive-card--part-agent-/);
  /* 段尾要按本段自己的 id 定位：后面还接着别的专题段，按「下一段是谁」来猜会切错段 */
  const sectionStart = s.indexOf('          id="series-agent-design"');
  const sectionEnd = sectionStart < 0 ? -1 : s.indexOf('        </section>\n', sectionStart);
  if (partStart < 0 || sectionEnd < 0 || sectionEnd < partStart) throw new Error('归档页找不到分篇卡区');
  s = s.slice(0, partStart) + cards + '\n' + s.slice(sectionEnd);

  /* 「从这里开始」只改本专题小节里的那一个：别的专题也用同样的链接文案 */
  const ownAt = s.indexOf('          id="series-agent-design"');
  if (ownAt < 0) throw new Error('归档页找不到本专题小节');
  s =
    s.slice(0, ownAt) +
    s
      .slice(ownAt)
      .replace(/(<a class="text-link" href=")\/[^"]*("[\s\S]{0,40}?>从这里开始)/, '$1' + series.urlOf('01') + '$2');

  const total = rows.length + todo.length;
  s = s.replace(
    /content="[^"]*、\d+ 篇文章：[^"]*"/,
    'content="' + catalog.TOPIC_COUNT_CN + '大专题、' + total + ' 篇文章：' + catalog.namesInOrder() + '的完整阅读目录。"'
  );
  s = s.replace(
    /<span>\d+ <small>个专题<\/small><\/span\s*>\s*<i><\/i><span>\d+ <small>篇文章<\/small>/,
    '<span>' + String(catalog.TOPIC_COUNT).padStart(2, '0') + ' <small>个专题</small></span\n            ><i></i><span>' + total + ' <small>篇文章</small>'
  );
  s = s.replace(
    /<span>AI Agent 系统设计<\/span><small>\d+<\/small>/g,
    '<span>AI Agent 系统设计</span><small>' + String(built.length).padStart(2, '0') + '</small>'
  );
  write(file, injectArchivesGate(s));
}

/* ---------- 3. 首页专题卡 ---------- */
{
  const file = 'index.html';
  let s = read(file);
  const total = rows.length + todo.length;
  s = s.replace(/>全部 \d+ 篇文章/, '>全部 ' + total + ' 篇文章');
  /* 卡片里内联了两段 SVG，按「本专题卡片的起止」定位，不按字符距离猜 */
  const cardAt = s.indexOf('class="series-card" href="/categories/agent-design/"');
  const cardEnd = s.indexOf('</a', cardAt);
  if (cardAt < 0 || cardEnd < 0) throw new Error('首页找不到本专题的专题卡');
  const card = s
    .slice(cardAt, cardEnd)
    .replace(/<p>[^<]*<\/p>/, '<p>' + catalog.byCat[series.CAT].short + '</p>')
    .replace(
      />\d+ 篇 <span aria-hidden="true">↗<\/span>/,
      '>' + String(built.length).padStart(2, '0') + ' 篇 <span aria-hidden="true">↗</span>'
    );
  s = s.slice(0, cardAt) + card + s.slice(cardEnd);
  write(file, s);
}

/* ---------- 4. 搜索索引 ---------- */
{
  const file = 'search.xml';
  let s = read(file);
  /* 插入点用 URL 定位：别的专题改标题就会让写死的标题锚点失效 */
  const anchorUrl = '/2026/11/07/openclaw-01-overview/';
  let added = 0;
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  built.forEach((c) => {
    const m = meta[c.no];
    const re = new RegExp(
      '(<entry>\\n    <title>)[^<]*(</title>\\n    <url>' + escRe(m.url) +
        '</url>\\n    <content><!\\[CDATA\\[)[\\s\\S]*?(\\]\\]></content>)'
    );
    if (re.test(s)) {
      s = s.replace(re, (_, a, b, d) => a + m.title + b + m.desc + d);
    } else {
      const entry = `  <entry>
    <title>${m.title}</title>
    <url>${m.url}</url>
    <content><![CDATA[${m.desc}]]></content>
    <categories><category>${series.SERIES}</category></categories>
    <tags><tag>agent-design</tag></tags>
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
  write(file, s);
  console.log('  新增 ' + added + ' 条，其余按源稿 desc 对齐');
}

/* ---------- 5. 订阅文件 ---------- */
{
  const file = 'atom.xml';
  let s = read(file);
  /* 插入点用 URL 定位：别的专题改标题就会让写死的标题锚点失效 */
  const anchorUrl = 'http://lianjifu.cn/2026/11/07/openclaw-01-overview/';
  let added = 0;
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  built.forEach((c) => {
    const m = meta[c.no];
    const re = new RegExp(
      '(<entry><title>)[^<]*(</title><link href="http://lianjifu\\.cn' + escRe(m.url) +
        '"/><id>[^<]*</id><published>[^<]*</published><updated>[^<]*</updated><summary type="html">)[\\s\\S]*?(</summary>)'
    );
    if (re.test(s)) {
      s = s.replace(re, (_, a, b, d) => a + m.title + b + m.desc.replace(/&/g, '&amp;') + d);
    } else {
      const entry = `<entry><title>${m.title}</title><link href="http://lianjifu.cn${m.url}"/><id>http://lianjifu.cn${m.url}</id><published>${series.dateOf(m.no)}T10:00:00.000Z</published><updated>${series.dateOf(m.no)}T12:00:00.000Z</updated><summary type="html">${m.desc.replace(/&/g, '&amp;')}</summary><category term="${series.SERIES}"/><category term="agent-design"/></entry>\n`;
      const at = s.indexOf(anchorUrl);
      if (at < 0) throw new Error('atom.xml 找不到锚点');
      const start = s.lastIndexOf('<entry>', at);
      if (start < 0) throw new Error('atom.xml 锚点不是条目的开头');
      s = s.slice(0, start) + entry + s.slice(start);
      added += 1;
    }
  });
  write(file, s);
  console.log('  新增 ' + added + ' 条，其余按源稿 desc 对齐');
}

/* ---------- 6. 正文基准：插入新条目的占位 ---------- */
if (todo.length) {
  const at = rows.findIndex((r) => r.series === series.CAT && r.order > Number(todo[0]));
  const newRows = todo.map((no) => ({
    url: meta[no].url,
    file: meta[no].file,
    title: meta[no].title,
    series: series.CAT,
    order: Number(no),
    bodyHash: '',
    bodyLength: 0,
    headings: 0,
  }));
  rows.splice(at, 0, ...newRows);
  fs.writeFileSync(manifestPath, JSON.stringify(rows, null, 2) + '\n');
  console.log('  docs/article-manifest.json 已插入 ' + todo.length + ' 条（哈希待重算）');
}

/* ---------- 7. 校验脚本的期望篇数 ---------- */
{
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
    s = s.replace(re, to);
    fs.writeFileSync(p, s);
  });
  console.log('  scripts：期望篇数改为 ' + total);
}

console.log('\n下一步：node scripts/update-manifest.cjs --write');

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
    id: 'chapter-1',
    eyebrow: 'PART / 01',
    title: '数据与知识',
    desc: '两类「读 → 推理 → 答」的 Agent：一个读结构化数仓，一个读非结构化知识库。',
    nos: ['01', '02'],
  },
  {
    id: 'chapter-2',
    eyebrow: 'PART / 02',
    title: '业务与触达',
    desc: '面向用户的四类 Agent：客服、营销、电商、文旅——难点都在「动作会被执行」。',
    nos: ['03', '04', '05', '06'],
  },
  {
    id: 'chapter-3',
    eyebrow: 'PART / 03',
    title: '生产与合规',
    desc: '面向真实生产环境与法务场景：运维、安全运营、合同审查、办公写作——防线要落在执行层。',
    nos: ['07', '08', '09', '10'],
  },
  {
    id: 'chapter-4',
    eyebrow: 'PART / 04',
    title: '供给与决策',
    desc: '供应链：把自然语言经营目标变成受约束的补货与履约决策。',
    nos: ['11'],
  },
  {
    id: 'chapter-5',
    eyebrow: 'PART / 05',
    title: '虚拟数字人',
    desc: '七个岗位的数字员工：律师、医生、导购、导游、教师、HR、财务——难点都在「结论要由人签字」。',
    nos: ['12', '13', '14', '15', '16', '17', '18'],
  },
];

/* 归档页上每篇的一句话 */
const ARCHIVE_DESC = {
  '01': '八步受控管线：意图路由、按需澄清、语义检索、查询计划、安全注入、执行自纠错与反馈沉淀。',
  '02': '查询改写、混合检索、重排收敛、充分性判断、提示构建与引用输出：六步受控循环。',
  '03': '六步受控代办：意图与风险预判、AI 自主处理、边界判断、完整上下文转人工、人机协作与工单沉淀。',
  '04': '六步受控营销：洞察与人群、预算预检、离线内容、原子频控、Holdout 归因与复盘回流。',
  '05': '五步权限动作链：导购读操作自主、交易写操作受控、售后查询自动资金人工、跨域状态兜底。',
  '06': '六步行程闭环：约束提取、宏观剪枝、微观资源校验、执行监测、局部重排与版本管理。',
  '07': '七步受控止血：风暴降解、收敛降噪、代码取数、交叉验证、分级预案、可回滚执行与复盘。',
  '08': '七步取证与最小遏制：证据独立性闸门、爆炸半径分级、幂等 TTL 执行与审计前置。',
  '09': '六步逐条判定：解析切分、规则与证据、结构化比对项、τ 收敛、升级地板与律师签字。',
  '10': '六步把素材编译成可核验文档：交付分级、证据绑定、确定性渲染、页级闸门与人工终审。',
  '11': '四步约束决策：分位数预测、动态安全库存、产能可见求解、履约重排与三条对账线。',
  '12': '六步受控法律服务：冲突检查、双时点检索、结构化草稿、合规校验、律师复核与责任留痕。',
  '13': '五步数字医生：红线拦截、风险分层、用药信号、标准化服务与医生签字，AI 只做辅助。',
  '14': '六步跨品牌导购：软硬约束分离、多源拉平、归一校验、可核验评分、理由输出与偏好重排。',
  '15': '六步数字导游：场景感知、游客分型、RAG grounding、多模态输出、情绪适配与轨迹迭代。',
  '16': '六步教学 Agent：认知诊断、策略选择、单问引导、状态更新、掌握度验证与画像沉淀。',
  '17': '五步数字 HR：多 Agent 处理事务查询，重大劳动决定过代码级人工复核硬闸门。',
  '18': '六步财务审核：影像提取、规则校验、异常归因、分级授权、对账定位与审计留痕。',
};

/* 归档页的分篇卡：类名 / 中英标题 / 一句话 */
const ARCHIVE_PARTS = [
  {
    id: 'part-agent-model',
    title: 'Part 1 · 数据与知识',
    sub: 'Data & Knowledge',
    desc: '两类「读 → 推理 → 答」的 Agent：一个读结构化数仓，一个读非结构化知识库',
    nos: ['01', '02'],
  },
  {
    id: 'part-agent-business',
    title: 'Part 2 · 业务与触达',
    sub: 'Business & Outreach',
    desc: '面向用户的四类 Agent：客服、营销、电商、文旅',
    nos: ['03', '04', '05', '06'],
  },
  {
    id: 'part-agent-production',
    title: 'Part 3 · 生产与合规',
    sub: 'Production & Compliance',
    desc: '面向真实生产环境与法务场景：运维、安全运营、合同审查、办公写作',
    nos: ['07', '08', '09', '10'],
  },
  {
    id: 'part-agent-supply',
    title: 'Part 4 · 供给与决策',
    sub: 'Supply & Decision',
    desc: '供应链：把经营目标变成受约束的补货与履约决策',
    nos: ['11'],
  },
  {
    id: 'part-agent-human',
    title: 'Part 5 · 虚拟数字人',
    sub: 'Digital Workers',
    desc: '七个岗位的数字员工：律师、医生、导购、导游、教师、HR、财务',
    nos: ['12', '13', '14', '15', '16', '17', '18'],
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

  const start = s.indexOf('          <section class="code-chapter" id="chapter-1"');
  const end = s.indexOf('        </div>\n      </div>\n      <section class="agent-related');
  if (start < 0 || end < 0) throw new Error('专题页找不到章节区');
  s = s.slice(0, start) + chapters + '\n' + s.slice(end);

  s = s.replace(
    /\d+ <span>篇已发布<\/span><b>·<\/b>\d+ <span>个业务领域<\/span>/,
    String(built.length).padStart(2, '0') +
      ' <span>篇已发布</span><b>·</b>' +
      built.length +
      ' <span>个业务领域</span>'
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
  const partStart = s.indexOf('          <div class="archive-card archive-card--part-agent-model">');
  /* 段尾要按本段自己的 id 定位：后面还接着别的专题段，按「下一段是谁」来猜会切错段 */
  const sectionStart = s.indexOf('          id="series-agent-design"');
  const sectionEnd = sectionStart < 0 ? -1 : s.indexOf('        </section>\n', sectionStart);
  if (partStart < 0 || sectionEnd < 0 || sectionEnd < partStart) throw new Error('归档页找不到分篇卡区');
  s = s.slice(0, partStart) + cards + '\n' + s.slice(sectionEnd);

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

/* ---------- 3. 首页篇数 ---------- */
{
  const file = 'index.html';
  let s = read(file);
  const total = rows.length + todo.length;
  s = s.replace(/>全部 \d+ 篇文章/, '>全部 ' + total + ' 篇文章');
  s = s.replace(
    /(href="\/categories\/agent-design\/"[\s\S]{0,600}?>)\d+ 篇 <span aria-hidden="true">↗<\/span>/,
    '$1' + String(built.length).padStart(2, '0') + ' 篇 <span aria-hidden="true">↗</span>'
  );
  s = s.replace(
    /<p>[^<]*类业务场景的 Agent 系统设计<\/p>/,
    '<p>十一类业务场景与七个岗位数字员工的 Agent 系统设计</p>'
  );
  write(file, s);
}

/* ---------- 4. 搜索索引 ---------- */
{
  const file = 'search.xml';
  let s = read(file);
  const anchor = '  <entry>\n    <title>OpenClaw 是什么——概览与心智模型</title>';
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
    <tags><tag>agent-design</tag><tag>system-design</tag></tags>
  </entry>
`;
      if (!s.includes(anchor)) throw new Error('search.xml 找不到锚点');
      s = s.replace(anchor, entry + anchor);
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
  const anchor = '<entry><title>OpenClaw 是什么——概览与心智模型</title>';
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
      if (!s.includes(anchor)) throw new Error('atom.xml 找不到锚点');
      s = s.replace(anchor, entry + anchor);
      added += 1;
    }
  });
  write(file, s);
  console.log('  新增 ' + added + ' 条，其余按源稿 desc 对齐');
}

/* ---------- 6. 正文基准：插入新条目的占位 ---------- */
if (todo.length) {
  const at = rows.findIndex((r) => r.series === series.CAT && r.order === 2) + 1;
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

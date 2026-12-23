'use strict';
/* 按专题清单重排全站的专题顺序。
 *
 * 用法：node scripts/sync-series-order.cjs
 *
 * 顺序的唯一事实源是 scripts/series-catalog.cjs。这里把四处界面按清单重排：
 *   1. 每页右上角的博客面板
 *   2. 专题页的「探索其他专题」
 *   3. 首页的专题卡
 *   4. 归档页的品类链接（桌面与移动两套导航）与阅读路径小节（小节序号跟着重排）
 *
 * 新增专题时先跑该专题的 integrate 脚本，再跑这个脚本把顺序拉齐。
 */
const fs = require('fs');
const path = require('path');
const catalog = require('./series-catalog.cjs');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const write = (rel, s) => fs.writeFileSync(path.join(ROOT, rel), s);

const NAMES = catalog.SERIES.map((s) => s.name);
const CATS = catalog.SERIES.map((s) => s.cat);

/* ---------- 1. 博客面板 ---------- */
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

/* ---------- 2. 专题页的「探索其他专题」 ---------- */
function rebuildRelatedGrid(file, ownCat) {
  const s = fs.readFileSync(file, 'utf8');
  const open = '<div class="agent-related-grid">';
  const at = s.indexOf(open);
  if (at < 0) return false;
  const from = at + open.length;
  const to = s.indexOf('</div>', from);
  if (to < 0) throw new Error('探索其他专题区没有闭合：' + path.relative(ROOT, file));
  const inner = s.slice(from, to);
  /* 沿用这一页原有的缩进，别让各专题页的排版彼此漂移 */
  const m = inner.match(/\n([ \t]*)<a href=/);
  const indent = m ? m[1] : '          ';
  const items = catalog.SERIES.filter((o) => o.cat !== ownCat)
    .map(
      (o) =>
        `${indent}<a href="/categories/${o.cat}/"${catalog.isProtected(o.cat) ? ` data-protected-series-link="${o.cat}"` : ''}
${indent}  ><small>${o.short}</small>
${indent}  <h3>${o.name}${catalog.isProtected(o.cat) ? ' ' + catalog.LOCK_ICON : ''} <span aria-hidden="true">↗</span></h3></a
${indent}>`
    )
    .join('\n');
  const out = s.slice(0, from) + '\n' + items + '\n        ' + s.slice(to);
  if (out === s) return false;
  fs.writeFileSync(file, out);
  return true;
}

/* ---------- 3. 首页专题卡 ---------- */
function reorderHomepageCards(s) {
  const open = '<div class="series-grid">';
  const gridAt = s.indexOf(open);
  if (gridAt < 0) return s;
  const from = gridAt + open.length;
  const endAt = s.indexOf('        </div>\n      </section>', from);
  if (endAt < 0) throw new Error('首页找不到专题卡网格结尾');
  const region = s.slice(from, endAt);
  const re = /<a class="series-card" href="\/categories\/([a-z-]+)\/"[\s\S]*?<\/a\s*>/g;
  const byCat = {};
  let count = 0;
  region.replace(re, (_m, cat) => {
    if (byCat[cat]) throw new Error('首页专题卡重复：' + cat);
    byCat[cat] = _m;
    count++;
    return _m;
  });
  if (count !== CATS.length) throw new Error('首页专题卡是 ' + count + ' 张，专题清单是 ' + CATS.length + ' 个');
  const missing = CATS.filter((c) => !byCat[c]);
  if (missing.length) throw new Error('首页缺专题卡：' + missing.join('、'));
  /* 先把卡片换成占位符，再按清单顺序把卡片放回原位 */
  let i = 0;
  const skeleton = region.replace(re, () => '<!--SERIES-SLOT-' + i++ + '-->');
  const ordered = skeleton.replace(/<!--SERIES-SLOT-(\d+)-->/g, (_m, idx) => byCat[CATS[Number(idx)]]);
  return s.slice(0, from) + ordered + s.slice(endAt);
}

/* ---------- 4. 归档页：品类链接与阅读路径小节 ---------- */
const TOPIC_LINK_RE = /<a href="#series-[a-z-]+" class="topic-link"[\s\S]*?<\/a\s*>/g;

function reorderTopicLinks(region) {
  const byName = {};
  const re = new RegExp(TOPIC_LINK_RE.source, 'g');
  region.replace(re, (m) => {
    const t = m.match(/<span>([^<]*)<\/span>/);
    if (!t) throw new Error('品类链接里读不到专题名');
    byName[t[1]] = m;
    return m;
  });
  const missing = NAMES.filter((n) => !byName[n]);
  if (missing.length) throw new Error('归档页缺品类链接：' + missing.join('、'));
  let i = 0;
  const skeleton = region.replace(re, () => '<!--SERIES-SLOT-' + i++ + '-->');
  return skeleton.replace(/<!--SERIES-SLOT-(\d+)-->/g, (_m, idx) => byName[NAMES[Number(idx)]]);
}

const SECTION_RE = /        <section\n          class="archive-series-section[\s\S]*?\n        <\/section>\n/g;

function reorderSections(region) {
  const byName = {};
  const re = new RegExp(SECTION_RE.source, 'g');
  region.replace(re, (m) => {
    /* 受密码保护的专题在小节里先插一段门禁，门禁自己也有一个 h2，
     * 专题名在后面的阅读路径头部里，所以要在所有 h2 里挑出对得上的那个。 */
    const titles = [...m.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((x) => x[1]);
    const name = titles.find((x) => NAMES.includes(x)) || titles[titles.length - 1];
    if (!name) throw new Error('阅读路径小节里读不到专题名');
    byName[name] = m;
    return m;
  });
  const missing = NAMES.filter((n) => !byName[n]);
  if (missing.length) throw new Error('归档页缺阅读路径小节：' + missing.join('、'));
  /* 小节序号跟着新顺序走 */
  const ordered = NAMES.map((n, idx) =>
    byName[n].replace(
      /<span class="section-index">\d+ \/ READING PATH<\/span>/,
      '<span class="section-index">' + String(idx + 1).padStart(2, '0') + ' / READING PATH</span>'
    )
  );
  let i = 0;
  const skeleton = region.replace(re, () => '<!--SERIES-SLOT-' + i++ + '-->');
  return skeleton.replace(/<!--SERIES-SLOT-(\d+)-->/g, (_m, idx) => ordered[Number(idx)]);
}

function reorderArchives(s) {
  /* 桌面与移动两套品类导航 */
  s = s.replace(/<nav[^>]*aria-label="[^"]*专题[^"]*"[^>]*>[\s\S]*?<\/nav>/g, (m) =>
    m.includes('class="topic-link"') ? reorderTopicLinks(m) : m
  );
  /* 阅读路径小节 */
  const from = s.indexOf('      <div class="content-width reading-content">');
  if (from < 0) throw new Error('归档页找不到阅读路径容器');
  const to = s.indexOf('      </div>\n    </main>', from);
  if (to < 0) throw new Error('归档页找不到阅读路径容器结尾');
  s = s.slice(0, from) + reorderSections(s.slice(from, to)) + s.slice(to);
  /* 摘要里的专题名顺序 */
  s = s.replace(/(content="[^"]*?篇文章：)([^"]*?)(的完整阅读目录。")/, (_m, a, _names, c) =>
    a + catalog.namesInOrder() + c
  );
  /* 导语跟着新顺序走 */
  s = s.replace(
    /从 AI 编程工程实践手记到 Agent 系统设计，再到源码笔记与安全运维可观测性。/,
    '从智能安全运营到智能系统运维，穿过源码手记与企智搭三大系列，再落到 AI 编程与系统设计。'
  );
  /* 移动端专题选择器的默认项：清单里的第一个专题 */
  s = s.replace(/(<span id="current-topic">)[^<]*(<\/span)/, (_m, a, b) => a + NAMES[0] + b);
  return s;
}

/* ---------- 跑起来 ---------- */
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
['archives/index.html', 'index.html', 'about/index.html'].forEach((rel) =>
  panelFiles.push(path.join(ROOT, rel))
);
fs.readdirSync(path.join(ROOT, 'categories')).forEach((d) => {
  const p = path.join(ROOT, 'categories', d, 'index.html');
  if (fs.existsSync(p)) panelFiles.push(p);
});

let panelHits = 0;
panelFiles.forEach((f) => {
  if (syncPanel(f)) panelHits++;
});
console.log('  博客面板：' + panelHits + ' 个页面对齐专题清单');

let relatedHits = 0;
fs.readdirSync(path.join(ROOT, 'categories')).forEach((d) => {
  const p = path.join(ROOT, 'categories', d, 'index.html');
  if (fs.existsSync(p) && rebuildRelatedGrid(p, d)) relatedHits++;
});
console.log('  探索其他专题：' + relatedHits + ' 个专题页对齐专题清单');

{
  const before = read('index.html');
  const after = reorderHomepageCards(before);
  if (after !== before) {
    write('index.html', after);
    console.log('  首页专题卡：已按专题清单重排');
  } else {
    console.log('  首页专题卡：已经是清单顺序');
  }
}

{
  const before = read('archives/index.html');
  const after = reorderArchives(before);
  if (after !== before) {
    write('archives/index.html', after);
    console.log('  归档页：品类链接与阅读路径小节已按专题清单重排');
  } else {
    console.log('  归档页：已经是清单顺序');
  }
}

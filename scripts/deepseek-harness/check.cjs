'use strict';
/* 「DeepSeek Harness 源码手记」专题体检：目录锚点、站内链接、插图与交互台。
 *
 * 用法：node scripts/deepseek-harness/check.cjs
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');

let failures = 0;
const fail = (m) => {
  failures++;
  console.error('  × ' + m);
};

let headings = 0;
let figures = 0;
let labs = 0;

/* 逐个取出页面里的交互台：按 div 深度找到每个 <div class="dsh-lab"> 的结束位置 */
function labBlocks(html) {
  const out = [];
  let from = 0;
  for (;;) {
    const start = html.indexOf('<div class="dsh-lab"', from);
    if (start < 0) break;
    let depth = 0;
    let i = start;
    for (; i < html.length; i++) {
      const ch = html[i];
      if (ch !== '<') continue;
      if (html.startsWith('<div', i) && !/[A-Za-z-]/.test(html[i + 4])) depth++;
      else if (html.startsWith('</div>', i)) {
        depth--;
        if (depth === 0) {
          i += 6;
          break;
        }
      }
    }
    out.push(html.slice(start, i));
    from = i;
  }
  return out;
}

series.CHAPTERS.forEach((c) => {
  const file = path.join(ROOT, series.fileOf(c.no));
  if (!fs.existsSync(file)) {
    fail('缺页面：' + series.fileOf(c.no));
    return;
  }
  const html = fs.readFileSync(file, 'utf8');
  const where = series.fileOf(c.no);

  /* 1. 目录里的锚点都要落到真实 id */
  const tocIds = [...html.matchAll(/class="reading-toc-link[^"]*" href="#([^"]+)"/g)].map((m) => m[1]);
  const bodyIds = new Set([...html.matchAll(/<h[234] id="([^"]+)"/g)].map((m) => m[1]));
  tocIds.forEach((id) => {
    if (!bodyIds.has(id)) fail(where + ' 目录锚点落空：#' + id);
  });
  bodyIds.forEach((id) => {
    if (!tocIds.includes(id)) fail(where + ' 正文标题没进目录：#' + id);
  });
  headings += tocIds.length;

  /* 2. 站内链接都要指向真实文件 */
  [...html.matchAll(/href="(\/[^"#]*)"/g)].forEach((m) => {
    const href = m[1].split('?')[0];
    if (href.startsWith('/categories/') || href.startsWith('/2026/') || href.startsWith('/css/') || href.startsWith('/js/') || href.startsWith('/images/') || href.startsWith('/lib/')) {
      const p = path.join(ROOT, href.replace(/^\//, ''));
      const ok = href.endsWith('/') ? fs.existsSync(path.join(p, 'index.html')) : fs.existsSync(p);
      if (!ok) fail(where + ' 链接落空：' + href);
    }
  });

  /* 3. 插图文件都要在 */
  [...html.matchAll(/<img src="(\/images\/deepseek-harness\/[^"]+)"/g)].forEach((m) => {
    if (!fs.existsSync(path.join(ROOT, m[1].replace(/^\//, '')))) fail(where + ' 缺插图：' + m[1]);
    figures++;
  });

  /* 4. 交互台：代码面板与可点元素一一对应 */
  labBlocks(html).forEach((block, i) => {
    const codes = [...block.matchAll(/data-code="([^"]+)"/g)].map((m) => m[1]);
    const picks = [...block.matchAll(/data-pick="([^"]+)"/g)].map((m) => m[1]);
    if (!codes.length) fail(where + ' 第 ' + (i + 1) + ' 个交互台没有代码面板');
    codes.forEach((k) => {
      if (!picks.includes(k)) fail(where + ' 第 ' + (i + 1) + ' 个交互台的 ' + k + ' 没有对应的可点元素');
    });
    picks.forEach((k) => {
      if (!codes.includes(k)) fail(where + ' 第 ' + (i + 1) + ' 个交互台的 ' + k + ' 没有对应的代码面板');
    });
    const opens = (block.match(/<div\b/g) || []).length;
    const closes = (block.match(/<\/div>/g) || []).length;
    if (opens !== closes) fail(where + ' 第 ' + (i + 1) + ' 个交互台 div 不配对');
    labs++;
  });

  /* 5. 正文按新的推演链写：不再有勾选清单，必须有结语与可执行的验证段 */
  if (html.includes('dsh-checklist')) fail(where + ' 还留着旧的自检清单');
  const h2 = [...html.matchAll(/<h2 id="[^"]+">([^<]*)<\/h2>/g)].map((m) => m[1]);
  if (h2.length < 4 || h2.length > 8) fail(where + ' 的 H2 数量是 ' + h2.length + '，应在 4–8 之间');
  if (!h2.some((t) => /结语/.test(t))) fail(where + ' 没有结语');
  if (!/验证|注入|故障/.test(html)) fail(where + ' 没有验证段');
});

if (failures) {
  console.error('\nDeepSeek Harness 源码手记：' + failures + ' 处问题');
  process.exit(1);
}
console.log(
  'DeepSeek Harness 源码手记：' + series.CHAPTERS.length + ' 篇，' +
    headings + ' 个目录锚点，' + figures + ' 张插图，' + labs + ' 个交互台，全部通过'
);

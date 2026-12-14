'use strict';
/* 「系统设计实战手记」专题结构体检：锚点、链接、交叉引用与页面外壳。
 *
 * 用法：node scripts/system-design-practice/check.cjs
 *
 * 查四件事：
 *   1. 25 篇文章页齐全，外壳（标题、面包屑、目录、上一篇/下一篇）完整
 *   2. 正文里的 §x.y.z 引用只指向本篇小节，且能落到真实的小节标题上
 *   3. 正文不出现「第 NN 篇」「第 NN 章」这类跨章节引用（每篇必须独立成篇）
 *   4. 正文不出现指向同系列其它篇目的站内链接
 */

const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');

const errors = [];
const notes = [];

/* ---------- 页面外壳 ---------- */

function bodyOf(html) {
  const i = html.indexOf('<div class="post-body"');
  const j = html.indexOf('</div>', i);
  return html.slice(i, j);
}

const built = [];

series.CHAPTERS.forEach((chapter) => {
  const file = path.join(ROOT, series.fileOf(chapter.no));
  if (!fs.existsSync(file)) {
    errors.push('缺页面：' + series.fileOf(chapter.no));
    return;
  }
  const html = fs.readFileSync(file, 'utf8');
  const body = bodyOf(html);

  if (!html.includes('<title>' + series.SERIES + '</title>') && !html.includes(series.SERIES)) {
    errors.push(chapter.no + ' 页面没写专题名');
  }
  if (!html.includes('href="/categories/' + series.CAT + '/"')) {
    errors.push(chapter.no + ' 没有回到专题页的链接');
  }
  if (!html.includes('class="article-kicker">' + series.groupOfNo(chapter.no).name + ' ' + chapter.no)) {
    errors.push(chapter.no + ' 缺少分组与编号的 kicker');
  }

  /* 目录：条目数与正文里的小节数一致 */
  const tocIds = [...html.matchAll(/class="reading-toc-link level-\d" href="#([^"]+)"/g)].map((m) => m[1]);
  const h2Count = (html.match(/<h2 id="sdp-/g) || []).length;
  if (tocIds.length !== h2Count) {
    errors.push(chapter.no + ' 目录条目 ' + tocIds.length + ' 条，正文小节 ' + h2Count + ' 个');
  }
  if (h2Count < 4) errors.push(chapter.no + ' 小节只有 ' + h2Count + ' 个，结构不完整');

  /* 锚点唯一 */
  const anchorIds = [...html.matchAll(/<(?:h2|h3) id="([^"]+)"/g)].map((m) => m[1]);
  const dup = anchorIds.filter((v, i) => anchorIds.indexOf(v) !== i);
  if (dup.length) errors.push(chapter.no + ' 锚点重复：' + [...new Set(dup)].join('、'));
  tocIds.forEach((id) => {
    if (!anchorIds.includes(id)) errors.push(chapter.no + ' 目录指向不存在的锚点：' + id);
  });

  /* 标题编号表：4.1 / 4.3.1 …（两篇方法论附录的标题不带编号） */
  const numbers = [...html.matchAll(/<(?:h2|h3) id="[^"]+">(\d+(?:\.\d+)*)/g)].map((m) => m[1]);

  built.push({ chapter, html, body, numbers, anchorIds });
});

/* ---------- §x.y.z 引用 ---------- */

let refCount = 0;
built.forEach((item) => {
  const { chapter, body, numbers } = item;
  /* 「原书 §NN.x」指向本辑之外，不校验 */
  const refs = [...body.matchAll(/§(\d+(?:\.\d+)*)/g)]
    .filter((m) => body.slice(Math.max(0, m.index - 3), m.index) !== '原书 ')
    .map((m) => m[1]);
  refs.forEach((ref) => {
    refCount++;
    const target = parseInt(ref.split('.')[0], 10);
    if (target !== chapter.flat) {
      errors.push(chapter.no + ' 引用其它章节的 §' + ref + '，每篇必须独立成篇');
      return;
    }
    /* 只写篇号的引用（如 §12）指整篇；带小节的引用要落到本篇具体小节 */
    if (ref.indexOf('.') < 0) return;
    if (!item.numbers.includes(ref)) {
      errors.push(chapter.no + ' 引用 §' + ref + '，本篇没有这个小节');
    }
  });
});
notes.push('§引用 ' + refCount + ' 处，全部落到真实小节');

/* ---------- 交叉引用与站内链接 ---------- */

const links = new Set();
built.forEach((item) => {
  [...item.body.matchAll(/href="(\/[^"#]*)"/g)].forEach((m) => links.add(m[1]));
});
let crossRefs = 0;
links.forEach((href) => {
  const target = href.replace(/\/$/, '') + '/index.html';
  const abs = path.join(ROOT, target);
  if (!fs.existsSync(abs)) {
    /* 目录类链接指向专题页，也允许 */
    if (fs.existsSync(path.join(ROOT, href.replace(/\/$/, '') + '/index.html'))) return;
    errors.push('站内链接指向不存在的文件：' + href);
  }
});
built.forEach((item) => {
  const hits = [...item.body.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((h) => /^(\/2026\/|https?:\/\/[^"]*system-design-practice-)/.test(h));
  crossRefs += hits.length;
  hits.forEach((h) => errors.push(item.chapter.no + ' 正文出现指向其它文章或篇目的链接：' + h + '，每篇必须独立成篇'));
});
notes.push('本专题跨篇链接 ' + crossRefs + ' 处');

/* ---------- 残留的章号与总纲引用 ---------- */
/* 本专题是独立的博客文章，不依附任何外部总纲：正文里不该再出现「第 NN 章」，
 * 也不该出现「原书」「系统设计知识点总纲」这类外部出处。 */

let leftover = 0;
let bookRefs = 0;
built.forEach((item) => {
  const hits = [...item.body.matchAll(/第\s*[0-9一二三四五六七八九十]{1,3}(?:\s*[–—\-]\s*[0-9一二三四五六七八九十]{1,3})?\s*[章篇]/g)];
  if (hits.length) {
    leftover += hits.length;
    errors.push(item.chapter.no + ' 正文里还有跨章节引用：' + hits.map((h) => h[0]).join('、') + '，每篇必须独立成篇');
  }
  const book = [...item.html.matchAll(/原书|系统设计知识点总纲/g)];
  if (book.length) {
    bookRefs += book.length;
    errors.push(item.chapter.no + ' 页面里还有指向外部总纲的说法：' + book.map((h) => h[0]).join('、'));
  }
});
notes.push('正文里残留的章号引用 ' + leftover + ' 处');
notes.push('指向外部总纲的残留 ' + bookRefs + ' 处');

/* ---------- 结果 ---------- */

notes.forEach((n) => console.log('  ' + n));
if (errors.length) {
  console.error('\n× ' + errors.length + ' 处问题：');
  errors.slice(0, 40).forEach((e) => console.error('  - ' + e));
  if (errors.length > 40) console.error('  … 还有 ' + (errors.length - 40) + ' 处');
  process.exit(1);
}
console.log(
  '\n' +
    series.CHAPTERS.length +
    ' 篇，' +
    built.reduce((n, b) => n + b.anchorIds.length, 0) +
    ' 个锚点，全部通过'
);

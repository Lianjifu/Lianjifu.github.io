'use strict';
/* 「软件系统设计手记」源稿体检：构建之前先把源稿本身查一遍。
 *
 * 用法：
 *   node scripts/system-design/lint-source.cjs          全部源稿
 *   node scripts/system-design/lint-source.cjs 41 42    只查这几篇（全站编号）
 *   node scripts/system-design/lint-source.cjs agent-os-00   Agent OS 设计手记按显示号写键
 *
 * 查七件事：
 *   1. 源稿在，front matter 的 title 与篇目表一致，desc 不为空；slug / section / date 不一致只提醒
 *      （构建用的是篇目表与分组日期，front matter 里这三个字段不参与渲染）
 *   2. 没有 `#` 与 `####` 标题（构建器只认 `##` 与 `###`）
 *   3. 以「小结」或按章数编号的「总结」收尾，章数在 7–13 之间
 *   4. 插图在 images/system-design/ 里真实存在
 *   5. 独立成篇：正文不得出现「组名第 NN 篇」或裸的「第 NN 篇」这类跨章节引用
 *   6. 独立成篇：Markdown 链接只允许外链，不得指向同系列篇目（slug.html）
 *   7. 没有残留的源稿相对路径
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/system-design-source');
const IMG_DIR = path.join(ROOT, 'images/system-design');

const problems = [];
const warnings = [];
const warn = (m) => warnings.push(m);
const fail = (m) => problems.push(m);

const groupNoRange = {};
series.GROUPS.forEach((g) => {
  const nos = series.listOf(g.key).map((c) => Number(c.groupNo));
  groupNoRange[g.name] = [Math.min(...nos), Math.max(...nos)];
});
const GROUP_NAMES = series.GROUPS.map((g) => g.name);
const refRe = new RegExp(
  '(' + GROUP_NAMES.join('|') + ')\\s*第\\s*([\\d、,，–\\-—\\s]+?)\\s*篇',
  'g'
);

const only = process.argv.slice(2);
const live = series.CHAPTERS.map((c) => ({
  no: c.no,
  title: c.title,
  slug: c.slug,
  file: c.source,
  groupName: series.groupByKey[c.group].name,
}));
const targets = only.length
  ? live.filter((c) => only.includes(c.no) || only.includes(String(Number(c.no))))
  : live;

const rows = [];
targets.forEach((c) => {
  const file = path.join(SRC_DIR, c.file + '.md');
  const tag = c.no + ' ' + c.title;
  if (!fs.existsSync(file)) {
    fail(tag + '：缺源稿 ' + path.relative(ROOT, file));
    return;
  }
  const s = fs.readFileSync(file, 'utf8');
  const group = { name: c.groupName };

  /* 1. front matter */
  const fm = s.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!fm) {
    fail(tag + '：缺 front matter');
    return;
  }
  const meta = {};
  fm[1].split('\n').forEach((l) => {
    const i = l.indexOf(':');
    if (i > 0) meta[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  });
  if (meta.title !== c.title) fail(tag + '：front matter 的 title 是「' + meta.title + '」，篇目表是「' + c.title + '」');
  if (meta.slug !== c.slug) warn(tag + '：front matter 的 slug 是「' + meta.slug + '」，篇目表是「' + c.slug + '」');
  if (meta.section !== group.name) warn(tag + '：front matter 的 section 是「' + meta.section + '」，篇目表是「' + group.name + '」');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.date || '')) fail(tag + '：front matter 的 date 不是 YYYY-MM-DD：' + meta.date);
  if (!meta.desc) fail(tag + '：front matter 缺 desc');
  else if (meta.desc.length > 90) warn(tag + '：desc 偏长（' + meta.desc.length + ' 字）');

  const body = s.slice(fm[0].length);
  const lines = body.split('\n');

  /* 2. 标题层级（跳过围栏代码块，里面的 # 是代码内容） */
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) {
      fence = !fence;
      return;
    }
    if (fence) return;
    if (/^#\s/.test(l)) fail(tag + '：第 ' + (i + 1) + ' 行出现一级标题：' + l);
    if (/^####/.test(l)) fail(tag + '：第 ' + (i + 1) + ' 行出现四级标题：' + l);
  });
  if (fence) fail(tag + '：有未闭合的围栏代码块');

  /* 3. 章数与小结 */
  const h2 = lines.filter((l) => /^##\s+/.test(l)).map((l) => l.replace(/^##\s+/, '').trim());
  /* 末章可以叫「小结」，也可以叫「N、总结」，N 要等于章数对应的中文数字 */
  const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const cnNum = (n) => {
    if (n < 10) return CN_DIGITS[n];
    if (n === 10) return '十';
    if (n < 20) return '十' + (n % 10 ? CN_DIGITS[n % 10] : '');
    return CN_DIGITS[Math.floor(n / 10)] + '十' + (n % 10 ? CN_DIGITS[n % 10] : '');
  };
  const finalHeading = h2[h2.length - 1];
  const chapterNumber = cnNum(h2.length);
  /* 末章可以带副标题：「十、总结：Agent OS 到底应该设计什么」也认 */
  const isSummary = (s) => s === '小结' || s === chapterNumber + '、总结' || s.startsWith(chapterNumber + '、总结：');
  if (!isSummary(finalHeading)) {
    fail(tag + '：最后一章应为「小结」或按章数编号的「总结」，实际为「' + finalHeading + '」');
  }
  if (h2.length < 7 || h2.length > 13) warn(tag + '：章数 ' + h2.length + '，不在 7–13 之间');
  if (!/^>\s/.test(lines.find((l) => l.trim()) || '')) fail(tag + '：正文开头不是导读引用块');

  /* 3b. 提示块必须成对：:::key 打开、::: 关闭，缺一个就会把后面的章节吞进提示块 */
  let openCallout = 0;
  let calloutDepth = 0;
  lines.forEach((l, i) => {
    if (/^:::\s*[\w-]+\s*$/.test(l)) {
      calloutDepth++;
      openCallout++;
      return;
    }
    if (/^:::\s*$/.test(l)) {
      calloutDepth--;
      if (calloutDepth < 0) {
        fail(tag + '：第 ' + (i + 1) + ' 行有多余的「:::」');
        calloutDepth = 0;
      }
      return;
    }
  });
  if (calloutDepth > 0) fail(tag + '：有 ' + calloutDepth + ' 个提示块没有闭合');

  /* 4. 插图 */
  const figs = [];
  body.split('\n').forEach((l) => {
    const lone = l.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (!lone) return;
    const src = lone[2];
    if (!src.startsWith('figs/')) {
      fail(tag + '：插图路径不是 figs/ 开头：' + src);
      return;
    }
    const name = src.replace(/^figs\//, '');
    figs.push(name);
    if (!fs.existsSync(path.join(IMG_DIR, name))) fail(tag + '：缺图 images/system-design/' + name);
  });

  /* 5. 独立成篇：不允许跨章节引用 */
  /* AI 组名里的空格不能省：少了它引用识别不出来 */
  if (/AI时代的/.test(body)) {
    fail(tag + '：组名写成了「AI时代的…」，应为「AI 时代的…」');
  }
  let refs = 0;
  const bareRefRe = /(?<![\d])第\s*\d{1,2}(?:\s*[、,，–\-—]\s*\d{1,2})*\s*篇/g;
  const refsFound = [];
  [...body.matchAll(refRe)].forEach((m) => refsFound.push(m[0]));
  [...body.matchAll(bareRefRe)].forEach((m) => {
    if (!refsFound.some((r) => r.includes(m[0]))) refsFound.push(m[0]);
  });
  refsFound.forEach((r) => {
    refs++;
    fail(tag + '：出现跨章节引用「' + r + '」，每篇必须独立成篇，改为就地说明');
  });

  /* 6. 独立成篇：Markdown 链接只允许外链，不允许同系列篇目链接 */
  const noImg = body.replace(/!\[[^\]]*\]\([^)\s]+\)/g, '');
  [...noImg.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)].forEach((m) => {
    if (/^https?:/.test(m[2])) return;
    fail(tag + '：出现指向其它篇目的链接「' + m[1] + '」(' + m[2] + ')，每篇必须独立成篇');
  });

  /* 7. 残留路径 */
  if (/src="figs\//.test(body) || /\]\((?!figs\/|https?:)[a-z0-9-]+\.(md|svg|png|jpg)\)/i.test(noImg)) {
    fail(tag + '：有残留的源稿相对路径');
  }

  rows.push({ no: c.no, title: c.title, bytes: Buffer.byteLength(s), chapters: h2.length, figs: figs.length, refs });
});

if (rows.length) {
  const total = rows.reduce((n, r) => n + r.bytes, 0);
  console.log('源稿：' + rows.length + ' 篇，' + (total / 1024).toFixed(0) + ' KB，章 ' + rows.reduce((n, r) => n + r.chapters, 0) + '，图 ' + rows.reduce((n, r) => n + r.figs, 0) + '，跨篇引用 ' + rows.reduce((n, r) => n + r.refs, 0));
  const odd = rows.filter((r) => r.bytes < 20000 || r.bytes > 40000);
  if (odd.length) {
    console.log('字节数不在 20–40 KB 的：');
    odd.forEach((r) => console.log('  ' + r.no + ' ' + r.title + ' ' + r.bytes + ' 字节 · ' + r.chapters + ' 章 · 图 ' + r.figs));
  }
}

warnings.forEach((w) => console.warn('！ ' + w));
if (problems.length) {
  console.error('源稿体检未通过，共 ' + problems.length + ' 个问题：');
  problems.slice(0, 80).forEach((p) => console.error('  × ' + p));
  if (problems.length > 80) console.error('  … 还有 ' + (problems.length - 80) + ' 个');
  process.exit(1);
}
console.log('源稿体检：' + targets.length + ' 篇，格式、插图与独立成篇全部通过');

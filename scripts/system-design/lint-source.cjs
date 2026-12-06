'use strict';
/* 「软件系统设计笔记」源稿体检：构建之前先把源稿本身查一遍。
 *
 * 用法：
 *   node scripts/system-design/lint-source.cjs          全部源稿
 *   node scripts/system-design/lint-source.cjs 41 42    只查这几篇（全站编号）
 *
 * 查七件事：
 *   1. 源稿在，front matter 的 title 与篇目表一致，desc 不为空；slug / section / date 不一致只提醒
 *      （构建用的是篇目表与分组日期，front matter 里这三个字段不参与渲染）
 *   2. 没有 `#` 与 `####` 标题（构建器只认 `##` 与 `###`）
 *   3. 章数以 `## 小结` 收尾，章数在 7–13 之间
 *   4. 插图在 images/system-design/ 里真实存在
 *   5. 「组名第 NN 篇」交叉引用的组内号在该组范围内
 *   6. Markdown 链接只允许外链或「slug.html」形式的站内篇目，且链接文字里的「第 NN 篇」与目标篇的组内号一致
 *   7. 没有残留的源稿相对路径（figs/ 与 slug.html 之外的本地引用）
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
const refRe = new RegExp(
  '(' + series.GROUPS.map((g) => g.name).join('|') + ')\\s*第\\s*([\\d、,，–\\-—\\s]+?)\\s*篇',
  'g'
);

const only = process.argv.slice(2);
const targets = only.length
  ? series.CHAPTERS.filter((c) => only.includes(c.no) || only.includes(String(c.flat)))
  : series.CHAPTERS;

const rows = [];
targets.forEach((c) => {
  const file = path.join(SRC_DIR, c.source + '.md');
  const tag = c.no + ' ' + c.title;
  if (!fs.existsSync(file)) {
    fail(tag + '：缺源稿 ' + path.relative(ROOT, file));
    return;
  }
  const s = fs.readFileSync(file, 'utf8');
  const group = series.groupByKey[c.group];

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
  if (h2[h2.length - 1] !== '小结') fail(tag + '：最后一章不是「小结」，而是「' + h2[h2.length - 1] + '」');
  if (h2.length < 7 || h2.length > 13) warn(tag + '：章数 ' + h2.length + '，不在 7–13 之间');
  if (!/^>\s/.test(lines.find((l) => l.trim()) || '')) fail(tag + '：正文开头不是导读引用块');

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

  /* 5. 交叉引用 */
  /* AI 组名里的空格不能省：少了它引用不会换算成全站编号 */
  if (/AI时代的/.test(body)) {
    fail(tag + '：组名写成了「AI时代的…」，应为「AI 时代的…」（少了空格，交叉引用不会换算）');
  }
  let refs = 0;
  [...body.matchAll(refRe)].forEach((m) => {
    refs++;
    const range = groupNoRange[m[1]];
    m[2]
      .split(/[、,，]/)
      .map((x) => x.trim())
      .filter(Boolean)
      .forEach((x) => {
        (x.match(/\d{1,2}/g) || []).forEach((num) => {
          const n = Number(num);
          if (n < range[0] || n > range[1]) {
            fail(tag + '：交叉引用越界：' + m[1] + ' 第 ' + num + ' 篇（该组组内是 ' + range[0] + '–' + range[1] + '）');
          }
        });
      });
  });

  /* 6. Markdown 链接（图片除外）：外链或 slug.html */
  const noImg = body.replace(/!\[[^\]]*\]\([^)\s]+\)/g, '');
  let localLink = false;
  [...noImg.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)].forEach((m) => {
    if (/^https?:/.test(m[2])) return;
    const target = series.CHAPTERS.find((ch) => ch.slug === m[2].replace(/\.html$/, ''));
    if (!target || !/\.html$/.test(m[2])) {
      fail(tag + '：Markdown 链接「' + m[1] + '」(' + m[2] + ') 既不是外链也不是已知的篇目 slug.html');
      return;
    }
    localLink = true;
    /* 链接文字写成「组名第 NN 篇」时，组名与组内号要和目标篇对得上 */
    const ref = m[1].match(new RegExp(refRe.source));
    if (ref) {
      const nums = (ref[0].match(/\d{1,2}/g) || []).map(Number);
      const targetGroup = series.groupByKey[target.group].name;
      if (ref[1] !== targetGroup || nums.length !== 1 || nums[0] !== Number(target.groupNo)) {
        fail(tag + '：链接文字「' + m[1] + '」与目标 ' + target.no + '（' + targetGroup + ' 第 ' + target.groupNo + ' 篇）对不上');
      }
    }
  });

  /* 7. 残留路径 */
  if (/src="figs\//.test(body) || (!localLink && /\]\((?!figs\/|https?:)[a-z0-9-]+\.(md|svg|png|jpg)\)/i.test(noImg))) {
    fail(tag + '：有残留的源稿相对路径');
  }

  rows.push({ no: c.no, title: c.title, bytes: Buffer.byteLength(s), chapters: h2.length, figs: figs.length, refs });
});

if (rows.length) {
  const total = rows.reduce((n, r) => n + r.bytes, 0);
  console.log('源稿：' + rows.length + ' 篇，' + (total / 1024).toFixed(0) + ' KB，章 ' + rows.reduce((n, r) => n + r.chapters, 0) + '，图 ' + rows.reduce((n, r) => n + r.figs, 0) + '，交叉引用 ' + rows.reduce((n, r) => n + r.refs, 0));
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
console.log('源稿体检：' + targets.length + ' 篇，格式、插图与交叉引用全部通过');

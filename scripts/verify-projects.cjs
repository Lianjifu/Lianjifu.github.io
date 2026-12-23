'use strict';
/* 项目区体检：首页的项目卡与「关于我」的实践清单必须是同一批项目、同一句话。
 *
 * 用法：node scripts/verify-projects.cjs
 *
 * 两处都是手写 HTML，最容易各写各的：首页给项目卡写了「读代码、改代码、跑命令」，
 * 关于我写的是「在代码工作区里动手」。这个脚本把两边逐条对齐，标题、描述、仓库地址
 * 三样都必须一致。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

/* 把一段 HTML 压成纯文本：换行与 <br> 都算空格 */
const plain = (html) =>
  String(html)
    .replace(/<br\s*\/?>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z]+;/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/* 比较用：去掉全部空白，中文文案里换行与空格不该有区别 */
const tight = (t) => String(t).replace(/\s+/g, '');

/* 首页的项目卡：project-card → h3 + 描述 + 标签 */
function projectsOnHome() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const out = [];
  const cardRe = /<a\s+class="project-card[^"]*"\s+href="([^"]+)"[\s\S]*?<h3>([^<]+)<\/h3>\s*<p>([\s\S]*?)<\/p>/g;
  for (const m of html.matchAll(cardRe)) {
    out.push({ href: m[1], title: plain(m[2]), desc: plain(m[3]) });
  }
  return out;
}

/* 关于我的实践清单：practice-number + h3 + 描述 */
function projectsOnAbout() {
  const html = fs.readFileSync(path.join(ROOT, 'about/index.html'), 'utf8');
  const out = [];
  const itemRe = /<a\s+href="([^"]+)"[\s\S]*?<h3>([^<]+)<\/h3>\s*<p>([\s\S]*?)<\/p>/g;
  for (const m of html.matchAll(itemRe)) {
    if (!m[1].startsWith('https://github.com/')) continue;
    out.push({ href: m[1], title: plain(m[2]), desc: plain(m[3]) });
  }
  return out;
}

/* 关于我页的专题链接：五个关注方向里的 /categories/<cat>/ 链接 */
function seriesOnAbout() {
  const html = fs.readFileSync(path.join(ROOT, 'about/index.html'), 'utf8');
  const out = [];
  const re = /<a class="text-link" href="\/categories\/([^/]+)\/"[^>]*>\s*<span class="series-link-name">([^<]*)<\/span>/g;
  for (const m of html.matchAll(re)) out.push({ cat: m[1], name: plain(m[2]) });
  return out;
}

const home = projectsOnHome();
const about = projectsOnAbout();

const problems = [];

if (home.length !== 5) problems.push('首页项目卡是 ' + home.length + ' 个，应为 5 个');
if (about.length !== 5) problems.push('关于我实践清单是 ' + about.length + ' 个，应为 5 个');

home.forEach((h, i) => {
  const a = about[i];
  if (!a) return;
  if (h.title !== a.title) problems.push(h.title + '：标题不一致（关于我写的是「' + a.title + '」）');
  if (tight(h.desc) !== tight(a.desc))
    problems.push(h.title + '：描述不一致（关于我写的是「' + a.desc + '」）');
  if (h.href !== a.href) problems.push(h.title + '：仓库地址不一致（' + a.href + '）');
});

/* 十二个专题必须都在关于我页出现，名称与篇数都要对得上 */
const catalog = require('./series-catalog.cjs');
const onAbout = seriesOnAbout();
const linked = new Set(onAbout.map((x) => x.cat));
if (linked.size !== catalog.SERIES.length)
  problems.push('关于我页链接了 ' + linked.size + ' 个专题，应为 ' + catalog.SERIES.length + ' 个');
catalog.SERIES.forEach((s) => {
  const hit = onAbout.find((x) => x.cat === s.cat);
  if (!hit) {
    problems.push('关于我页缺少专题：' + s.name);
    return;
  }
  if (hit.name !== s.name) problems.push('关于我页的专题名不一致：「' + hit.name + '」应为「' + s.name + '」');
});

console.log('首页项目卡 ' + home.length + ' 个 · 关于我实践清单 ' + about.length + ' 个 · 专题 ' + onAbout.length + ' 个');
home.forEach((h) => console.log('  ' + h.title + ' → ' + h.href.replace('https://github.com/', '')));

if (problems.length) {
  console.error('\n× ' + problems.length + ' 处问题：');
  problems.forEach((p) => console.error('  - ' + p));
  process.exit(1);
}
console.log('\n两处的项目名称、描述与仓库地址全部一致；关于我页的十二个专题链接与名称也对得上');

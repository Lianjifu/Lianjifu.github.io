'use strict';
/* 把重写后的 31 篇摘要同步进搜索索引与 Atom 订阅。
 *
 * 用法：node scripts/observable-security/integrate.cjs
 *
 * 只改 observable-security 的 31 条：search.xml 的 content、atom.xml 的 summary。
 * 专题页、归档页与首页的标题/顺序未变，不需要重排。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/observable-security-source');

function descOf(file) {
  const text = fs.readFileSync(path.join(SRC_DIR, file + '.md'), 'utf8');
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const m = fm && fm[1].match(/^desc:\s*(.+)$/m);
  if (!m) throw new Error('源稿缺少 desc：' + file);
  return m[1].trim().replace(/^['"]|['"]$/g, '');
}

const escXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, ' ');

const metas = series.CHAPTERS.map((c) => ({
  url: series.urlOf(c.no),
  desc: descOf(c.source),
}));

/* search.xml */
{
  const file = path.join(ROOT, 'search.xml');
  let s = fs.readFileSync(file, 'utf8');
  let changed = 0;
  metas.forEach(({ url, desc }) => {
    const re = new RegExp(
      '(<url>' + url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</url>\\s*<content><!\\[CDATA\\[)([\\s\\S]*?)(\\]\\]></content>)'
    );
    if (!re.test(s)) throw new Error('search.xml 找不到条目：' + url);
    s = s.replace(re, '$1' + desc + '$3');
    changed++;
  });
  fs.writeFileSync(file, s);
  console.log('search.xml 更新 ' + changed + ' 条');
}

/* atom.xml */
{
  const file = path.join(ROOT, 'atom.xml');
  let s = fs.readFileSync(file, 'utf8');
  let changed = 0;
  metas.forEach(({ url, desc }) => {
    const link = 'http://lianjifu.cn' + url;
    const re = new RegExp(
      '(<link href="' + link.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"/>[\\s\\S]*?<summary type="html">)([\\s\\S]*?)(</summary>)'
    );
    if (!re.test(s)) throw new Error('atom.xml 找不到条目：' + url);
    s = s.replace(re, '$1' + escHtml(desc) + '$3');
    changed++;
  });
  fs.writeFileSync(file, s);
  console.log('atom.xml 更新 ' + changed + ' 条');
}

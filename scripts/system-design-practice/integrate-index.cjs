'use strict';
/* 「系统设计实战手记」的索引与订阅：search.xml、atom.xml、正文基准、校验脚本期望篇数。
 *
 * 由 integrate.cjs 在最后调用（传入上下文），也可以单独跑：
 *   node scripts/system-design-practice/integrate-index.cjs
 *
 * 条目沿用既有格式：拿站内已有的一条当模板，按字段替换后插到锚点前。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');

const xmlEsc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* 把 str 里 open 与 close 之间的内容换成 value */
function swap(str, open, close, value) {
  const a = str.indexOf(open);
  if (a < 0) throw new Error('模板里找不到 ' + open);
  const b = str.indexOf(close, a + open.length);
  if (b < 0) throw new Error('模板里找不到 ' + close);
  return str.slice(0, a + open.length) + value + str.slice(b);
}

function descOf(c) {
  const f = path.join(ROOT, 'docs/system-design-practice-source', c.source + '.md');
  if (!fs.existsSync(f)) return '';
  const m = fs.readFileSync(f, 'utf8').match(/^---\n([\s\S]*?)\n---/);
  if (!m) return '';
  const d = m[1].split('\n').find((l) => l.startsWith('desc:'));
  return d ? d.slice(5).trim() : '';
}

/* 专题改编号后，旧地址的条目要清掉，否则索引里会留下打不开的链接 */
function dropStale(text, isAtom) {
  const urls = new Set(series.CHAPTERS.map((c) => series.urlOf(c.no)));
  if (isAtom) {
    return text
      .split('\n')
      .filter((line) => {
        const m = line.match(/<url>([^<]+)<\/url>|<link href="([^"]+)"/);
        if (!m) return true;
        const u = (m[1] || m[2] || '').replace('http://lianjifu.cn', '');
        if (u.indexOf('/system-design-practice-') < 0) return true;
        return urls.has(u);
      })
      .join('\n');
  }
  return text.replace(/  <entry>\n[\s\S]*?  <\/entry>\n/g, (block) => {
    const m = block.match(/<url>([^<]+)<\/url>/);
    if (!m) return block;
    const u = m[1];
    if (u.indexOf('/system-design-practice-') < 0) return block;
    return urls.has(u) ? block : '';
  });
}

function run(ctx) {
  const built =
    ctx && ctx.built
      ? ctx.built
      : series.CHAPTERS.filter((c) => fs.existsSync(path.join(ROOT, series.fileOf(c.no))));
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const write = (rel, s) => {
    fs.mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, rel), s);
    console.log('  ' + rel + ' 已更新');
  };

  /* 标记：拼出来是为了避免源码里出现 CDATA 的结束符 */
  const LT = '<' + '/';
  const CDATA_END = ']' + ']>' + LT + 'content>';
  const CDATA_OPEN = '<' + 'content><![CDATA[';
  const TITLE = '<' + 'title>';
  const TITLE_END = LT + 'title>';
  const URL = '<' + 'url>';
  const URL_END = LT + 'url>';
  const CAT = '<' + 'category>';
  const CAT_END = LT + 'category>';
  const TAG = '<' + 'tag>';
  const TAG_END = LT + 'tag>';
  const SUMMARY = '<' + 'summary type="html">';
  const SUMMARY_END = LT + 'summary>';
  /* 条目里两个 category term：专题名与标签，整段换掉 */
  const TERMS_RE = /<category term="[^"]*"\/><category term="[^"]*"\/>/;
  const TERMS_NEW =
    '<category term="' + series.SERIES + '"/><category term="system-design-practice"/>';
  /* 模板条目用的地址：换了就整体替换（link 与 id 都指同一篇） */
  const TEMPLATE_URL = '/2026/12/23/system-design-01-what-is-architecture/';

  /* ---------- 1. 搜索索引 ---------- */
  {
    let s = dropStale(read('search.xml'), false);
    const anchor = '  <entry>\n    ' + TITLE + 'OpenClaw 是什么——概览与心智模型' + TITLE_END;
    const at = s.indexOf(anchor);
    if (at < 0) throw new Error('search.xml 找不到锚点');
    /* 模板：软件系统设计笔记的第一条 */
    const tAt = s.indexOf('/2026/12/23/system-design-01-what-is-architecture/');
    if (tAt < 0) throw new Error('search.xml 里找不到模板条目');
    const tStart = s.lastIndexOf('  <entry>', tAt);
    const tEnd = s.indexOf('  </entry>', tAt) + '  </entry>'.length;
    const template = s.slice(tStart, tEnd);
    let added = 0;
    let updated = 0;
    built.forEach((c) => {
      const desc = xmlEsc(descOf(c));
      const url = series.urlOf(c.no);
      const title = c.title;
      /* 按地址认条目：改标题时原地更新，不会多出一条 */
      const uAt = s.indexOf('<url>' + url + '</url>');
      if (uAt >= 0) {
        const eStart = s.lastIndexOf('  <entry>', uAt);
        const eEnd = s.indexOf('  </entry>', uAt) + '  </entry>'.length;
        let entry = s.slice(eStart, eEnd);
        entry = swap(entry, TITLE, TITLE_END, title);
        entry = swap(entry, CDATA_OPEN, CDATA_END, desc);
        entry = swap(entry, CAT, CAT_END, series.SERIES);
        entry = swap(entry, TAG, TAG_END, 'system-design-practice');
        s = s.slice(0, eStart) + entry + s.slice(eEnd);
        updated++;
        return;
      }
      let entry = swap(template, TITLE, TITLE_END, title);
      entry = swap(entry, URL, URL_END, url);
      entry = swap(entry, CDATA_OPEN, CDATA_END, desc);
      entry = swap(entry, CAT, CAT_END, series.SERIES);
      entry = swap(entry, TAG, TAG_END, 'system-design-practice');
      s = s.slice(0, at) + entry + '\n' + s.slice(at);
      added++;
    });
    write('search.xml', s);
    console.log('  搜索索引新增 ' + added + ' 条，更新 ' + updated + ' 条');
  }

  /* ---------- 2. 订阅文件 ---------- */
  {
    let s = dropStale(read('atom.xml'), true);
    const anchor = '<entry>' + TITLE + 'OpenClaw 是什么——概览与心智模型' + TITLE_END;
    const at = s.indexOf(anchor);
    if (at < 0) throw new Error('atom.xml 找不到锚点');
    const tAt = s.indexOf('/2026/12/23/system-design-01-what-is-architecture/');
    if (tAt < 0) throw new Error('atom.xml 里找不到模板条目');
    const tStart = s.lastIndexOf('<entry>', tAt);
    const tEnd = s.indexOf('</entry>', tAt) + '</entry>'.length;
    const template = s.slice(tStart, tEnd);
    let added = 0;
    let updated = 0;
    built.forEach((c) => {
      const desc = xmlEsc(descOf(c));
      const url = series.urlOf(c.no);
      const date = series.dateOf(c.no);
      const title = c.title;
      const uAt = s.indexOf('http://lianjifu.cn' + url + '</id>');
      if (uAt >= 0) {
        const eStart = s.lastIndexOf('<entry>', uAt);
        const eEnd = s.indexOf('</entry>', uAt) + '</entry>'.length;
        let entry = s.slice(eStart, eEnd);
        entry = swap(entry, TITLE, TITLE_END, title);
        entry = swap(entry, SUMMARY, SUMMARY_END, desc);
        entry = entry.replace(TERMS_RE, TERMS_NEW);
        entry = entry.replace(/2026-12-2[0-9]T10:00:00.000Z/g, date + 'T10:00:00.000Z');
        entry = entry.replace(/2026-12-2[0-9]T12:00:00.000Z/g, date + 'T12:00:00.000Z');
        s = s.slice(0, eStart) + entry + s.slice(eEnd);
        updated++;
        return;
      }
      let entry = swap(template, TITLE, TITLE_END, title);
      entry = entry.split(TEMPLATE_URL).join(url);
      entry = swap(entry, SUMMARY, SUMMARY_END, desc);
      entry = entry.replace(TERMS_RE, TERMS_NEW);
      entry = entry.replace(/2026-12-23T10:00:00.000Z/g, date + 'T10:00:00.000Z');
      entry = entry.replace(/2026-12-23T12:00:00.000Z/g, date + 'T12:00:00.000Z');
      s = s.slice(0, at) + entry + '\n' + s.slice(at);
      added++;
    });
    write('atom.xml', s);
    console.log('  订阅文件新增 ' + added + ' 条，更新 ' + updated + ' 条');
  }

  /* ---------- 3. 正文基准 ---------- */
  {
    const manifestPath = path.join(ROOT, 'docs/article-manifest.json');
    let rows = JSON.parse(read('docs/article-manifest.json'));
    const keep = rows.filter((r) => {
      if (r.series !== series.CAT) return true;
      return series.CHAPTERS.some((c) => series.urlOf(c.no) === r.url);
    });
    if (keep.length !== rows.length) {
      console.log('  正文基准清掉本专题旧行 ' + (rows.length - keep.length) + ' 条');
      rows = keep;
    }
    /* 标题改了，正文基准里的 title 也要跟着改 */
    let renamed = 0;
    rows.forEach((r) => {
      if (r.series !== series.CAT) return;
      const c = series.byNo[String(r.order).padStart(2, '0')];
      if (c && r.title !== c.title) {
        r.title = c.title;
        renamed++;
      }
    });
    if (renamed) console.log('  正文基准更新标题 ' + renamed + ' 条');
    const wired = new Set(
      rows.filter((r) => r.series === series.CAT).map((r) => String(r.order).padStart(2, '0'))
    );
    const todo = built.filter((c) => !wired.has(c.no)).map((c) => c.no);
    if (todo.length) {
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
      rows.push(...newRows);
      console.log('  正文基准插入 ' + todo.length + ' 条（哈希待重算）');
    }
    /* 标题改了或补了新条目，都要把清单写回去 */
    if (todo.length || renamed) {
      fs.writeFileSync(manifestPath, JSON.stringify(rows, null, 2) + '\n');
    }
  }

  /* ---------- 4. 校验脚本的期望篇数 ---------- */
  {
    const rows = JSON.parse(read('docs/article-manifest.json'));
    const expected = rows.length;
    const files = [
      ['scripts/verify-articles.cjs', /if\(rows\.length!==\d+\)/, 'if(rows.length!==' + expected + ')'],
      [
        'scripts/verify-articles.cjs',
        /console\.log\("\d+ exact article-body/,
        'console.log("' + expected + ' exact article-body',
      ],
      ['scripts/update-manifest.cjs', /const EXPECTED = \d+;/, 'const EXPECTED = ' + expected + ';'],
    ];
    files.forEach(([f, re, to]) => {
      const p = path.join(ROOT, f);
      let s = fs.readFileSync(p, 'utf8');
      if (!re.test(s)) throw new Error('期望篇数那行没找到：' + f);
      fs.writeFileSync(p, s.replace(re, to));
    });
    console.log('  期望篇数改为 ' + expected);
  }
}

module.exports = run;

if (require.main === module) run(null);

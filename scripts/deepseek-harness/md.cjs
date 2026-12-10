'use strict';
/* Markdown → HTML（「DeepSeek Harness 源码剖析」专题）。
 *
 * 源稿是干净的 Markdown：段落、表格、代码块、引用、列表、粗体、行内代码，
 * 外加两种自造块：
 *   :::key / :::tip / :::note / :::warn   提示块
 *   <div class="dsh-lab">…</div>         交互台（原样保留，里面的代码已转义）
 * 另有独立成段的图 ![说明](figs/x.svg)，渲染成带图注的 figure。
 */

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ---------- 行内元素 ---------- */

/* 一次扫描切出行内代码、图片、链接与粗体。 */
const INLINE_RE = new RegExp(
  [
    '`([^`\\n]+)`', // 1 行内代码
    '!\\[([^\\]]*)\\]\\(([^)\\s]+)\\)', // 2 图片说明，3 图片地址
    '\\[([^\\]\\n]+)\\]\\(([^)\\s]+)\\)', // 4 链接文字，5 链接地址
    '\\*\\*([^*]+)\\*\\*', // 6 粗体
  ].join('|'),
  'g'
);

function inline(text, ctx) {
  const src = String(text);
  const out = [];
  let last = 0;
  let m;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(src)) !== null) {
    if (m.index > last) out.push(esc(src.slice(last, m.index)));
    if (m[1] !== undefined) {
      out.push('<code>' + esc(m[1]) + '</code>');
    } else if (m[2] !== undefined) {
      const href = ctx.imgHref ? ctx.imgHref(m[3]) : m[3];
      out.push('<img src="' + href + '" alt="' + esc(m[2]) + '">');
    } else if (m[4] !== undefined) {
      const href = ctx.linkHref ? ctx.linkHref(m[5]) : m[5];
      const ext = /^https?:/.test(href) ? ' target="_blank" rel="noopener noreferrer"' : '';
      out.push('<a href="' + href + '"' + ext + '>' + esc(m[4]) + '</a>');
    } else {
      out.push('<strong>' + esc(m[6]) + '</strong>');
    }
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push(esc(src.slice(last)));
  return out.join('');
}

/* ---------- 块级元素 ---------- */

const isTableSep = (l) => /^\|[\s:|-]+\|$/.test(l.trim());
const isTableRow = (l) => l.trim().startsWith('|') && l.trim().endsWith('|') && l.includes('|');

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function renderTable(header, rows, ctx) {
  const th = header.map((c) => '<th scope="col">' + inline(c, ctx) + '</th>').join('');
  const body = rows
    .map((r) => '      <tr>' + r.map((c) => '<td>' + inline(c, ctx) + '</td>').join('') + '</tr>')
    .join('\n');
  return ['<table>', '  <thead>', '    <tr>' + th + '</tr>', '  </thead>', '  <tbody>', body, '  </tbody>', '</table>'].join('\n');
}

function isBlockStart(l) {
  return (
    /^```/.test(l) ||
    /^:::\s*\w/.test(l) ||
    /^>\s?/.test(l) ||
    /^#{1,6}\s/.test(l) ||
    isTableRow(l) ||
    /^\s*[-*]\s+/.test(l) ||
    /^\s*\d+\.\s+/.test(l) ||
    /^<div\b/.test(l)
  );
}

/* 列表项：普通项、"[ ] 待办"、"[x] 已办" */
const CHECK_RE = /^\[([ xX])\]\s+(.*)$/;

function parseList(lines, i, ctx) {
  const ordered = /^\s*\d+\.\s+/.test(lines[i]);
  const re = ordered ? /^\s*(\d+)\.\s+(.*)$/ : /^\s*[-*]\s+(.*)$/;
  const items = [];
  let checks = false;
  while (i < lines.length) {
    const m = lines[i].match(re);
    if (!m) break;
    let text = ordered ? m[2] : m[1];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      text += ' ' + lines[i].trim();
      i++;
    }
    const check = text.match(CHECK_RE);
    if (check) {
      checks = true;
      const done = check[1].toLowerCase() === 'x';
      items.push(
        '<li class="dsh-check' + (done ? ' is-done' : '') + '">' +
          '<span class="dsh-check-box" aria-hidden="true"></span>' +
          inline(check[2], ctx) +
          '</li>'
      );
    } else {
      items.push('<li>' + inline(text, ctx) + '</li>');
    }
  }
  const tag = ordered ? 'ol' : 'ul';
  const attr = checks && !ordered ? ' class="dsh-checklist"' : '';
  return { html: '<' + tag + attr + '>\n' + items.join('\n') + '\n</' + tag + '>', next: i };
}

const CALLOUT_LABELS = { key: '要点', tip: '提示', note: '说明', warn: '注意' };

/* mdToHtml：把一段 Markdown 行渲染成 HTML */
function mdToHtml(lines, ctx) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    /* 提示块：:::key … ::: */
    const callout = line.match(/^:::\s*([\w-]+)\s*$/);
    if (callout) {
      const name = callout[1];
      const buf = [];
      i++;
      let depth = 1;
      while (i < lines.length) {
        const l = lines[i];
        if (/^:::\s*[\w-]+\s*$/.test(l)) {
          depth++;
          buf.push(l);
          i++;
          continue;
        }
        if (/^:::\s*$/.test(l)) {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
          buf.push(l);
          i++;
          continue;
        }
        buf.push(l);
        i++;
      }
      const label = CALLOUT_LABELS[name] || name;
      const inner = mdToHtml(buf, ctx);
      out.push(
        '<aside class="dsh-callout dsh-callout--' + name + '">' +
          '<p class="dsh-callout-label">' + label + '</p>\n' +
          inner +
          '\n</aside>'
      );
      continue;
    }

    /* 原样保留的 HTML 块（交互台） */
    if (/^<div\b/.test(line)) {
      const buf = [];
      let depth = 0;
      while (i < lines.length) {
        const l = lines[i];
        buf.push(l);
        depth += (l.match(/<div\b/g) || []).length;
        depth -= (l.match(/<\/div>/g) || []).length;
        i++;
        if (depth <= 0) break;
      }
      out.push(buf.join('\n'));
      continue;
    }

    /* 代码块 */
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim().toLowerCase();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      const cls = lang ? ' class="language-' + lang + '"' : '';
      out.push('<pre><code' + cls + '>' + esc(buf.join('\n')) + '</code></pre>');
      continue;
    }

    /* 表格 */
    if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const header = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      out.push(renderTable(header, rows, ctx));
      continue;
    }

    /* 引用 */
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      out.push('<blockquote>\n' + mdToHtml(buf, ctx).replace(/^/gm, '  ') + '\n</blockquote>');
      continue;
    }

    /* 标题由 build.cjs 处理，这里出现说明结构写错了 */
    if (/^#{1,6}\s/.test(line)) {
      throw new Error('源稿里有标题未进入章节结构：' + line);
    }

    /* 列表 */
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const r = parseList(lines, i, ctx);
      out.push(r.html);
      i = r.next;
      continue;
    }

    /* 分隔线 */
    if (/^-{3,}$/.test(line.trim())) {
      out.push('<hr>');
      i++;
      continue;
    }

    /* 独立成段的图 → 带图注的 figure */
    const lone = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (lone) {
      const href = ctx.imgHref ? ctx.imgHref(lone[2]) : lone[2];
      const caption = lone[1];
      out.push(
        '<figure class="dsh-figure"><img src="' + href + '" alt="' + esc(caption) + '" loading="lazy">' +
          '<figcaption>' + esc(caption) + '</figcaption></figure>'
      );
      i++;
      continue;
    }

    /* 段落 */
    const buf = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      buf.push(lines[i]);
      i++;
    }
    out.push('<p>' + inline(buf.join(' '), ctx) + '</p>');
  }
  return out.join('\n');
}

module.exports = { mdToHtml, inline, esc };

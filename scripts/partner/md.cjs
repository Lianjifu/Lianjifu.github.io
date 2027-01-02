'use strict';
/* Markdown → HTML（「企智搭 · 数字伙伴」专题）。
 *
 * 源稿是干净的 Markdown：段落、表格、代码块、mermaid 图、引用、列表、
 * 粗体、行内代码与 Markdown 链接，外加独立成段的插图：
 *   ![图注](figs/x.svg)   渲染成带图注的 figure
 *
 * 标题由 build.cjs 单独处理（要生成锚点 id）。
 */

const esc = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(text) {
  /* 先摘出行内代码，避免代码里的 * 和 _ 被当成强调 */
  const codes = [];
  let s = text.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(c);
    return '\u0000C' + (codes.length - 1) + '\u0000';
  });
  /* 再摘出行内链接，避免链接里的括号与下划线被误处理 */
  const links = [];
  /* 图片语法只允许独立成段；行内遇到时退化成文字，不留半个尖括号 */
  s = s.replace(/!\[([^\]\n]*)\]\(([^)\s]+)\)/g, (_, alt) => alt);
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_, t, href) => {
    links.push('<a href="' + href + '">' + t + '</a>');
    return '\u0000L' + (links.length - 1) + '\u0000';
  });
  s = esc(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\u0000C(\d+)\u0000/g, (_, i) => '<code>' + esc(codes[+i]) + '</code>');
  s = s.replace(/\u0000L(\d+)\u0000/g, (_, i) => links[+i]);
  return s;
}

const isTableSep = (l) => /^\|[\s:|-]+\|$/.test(l.trim());
const isTableRow = (l) => l.trim().startsWith('|') && l.trim().endsWith('|') && l.includes('|');

function splitRow(line) {
  /* 行内代码里的竖线不是列分隔符：`{id}/pause|resume|run` 是一格，不该被拆开。
   * 代码里写 `\|` 时还原成 `|`——反斜杠只是为了在 Markdown 源里活过切分。 */
  const s = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let buf = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '`') {
      inCode = !inCode;
      buf += ch;
      continue;
    }
    if (ch === '\\' && inCode && s[i + 1] === '|') {
      buf += '|';
      i++;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

function renderTable(header, rows) {
  const th = header.map((c) => '<th scope="col">' + inline(c) + '</th>').join('');
  const body = rows
    .map((r) => '      <tr>' + r.map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>')
    .join('\n');
  return ['<table>', '  <thead>', '    <tr>' + th + '</tr>', '  </thead>', '  <tbody>', body, '  </tbody>', '</table>'].join('\n');
}

function isBlockStart(l) {
  return (
    /^```/.test(l) ||
    /^>\s?/.test(l) ||
    /^#{1,6}\s/.test(l) ||
    isTableRow(l) ||
    /^\s*[-*]\s+/.test(l) ||
    /^\s*\d+\.\s+/.test(l) ||
    /^!\[[^\]]*\]\([^)\s]+\)$/.test(l.trim())
  );
}

function parseList(lines, i) {
  const ordered = /^\s*\d+\.\s+/.test(lines[i]);
  const re = ordered ? /^\s*(\d+)\.\s+(.*)$/ : /^\s*[-*]\s+(.*)$/;
  const items = [];
  while (i < lines.length) {
    const m = lines[i].match(re);
    if (!m) break;
    const buf = [ordered ? m[2] : m[1]];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      buf.push(lines[i].trim());
      i++;
    }
    let nested = '';
    while (i < lines.length && /^\s{2,}[-*]\s+/.test(lines[i])) {
      const sub = [];
      while (i < lines.length && /^\s{2,}[-*]\s+/.test(lines[i])) {
        sub.push(lines[i].replace(/^\s{2,}[-*]\s+/, ''));
        i++;
      }
      nested += '\n<ul>\n' + sub.map((x) => '  <li>' + inline(x) + '</li>').join('\n') + '\n</ul>';
    }
    items.push('<li>' + inline(buf.join(' ')) + nested + '</li>');
  }
  const tag = ordered ? 'ol' : 'ul';
  return { html: '<' + tag + '>\n' + items.join('\n') + '\n</' + tag + '>', next: i };
}

function mdToHtml(lines, ctx = {}) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    /* 代码块：mermaid 走 div，普通语言走 pre */
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim().toLowerCase();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      if (lang === 'mermaid') {
        out.push('<div class="mermaid">\n' + buf.join('\n') + '\n</div>');
      } else {
        const cls = lang ? ' class="language-' + lang + '"' : '';
        out.push('<pre><code' + cls + '>' + esc(buf.join('\n')) + '</code></pre>');
      }
      continue;
    }
    /* 独立成段的插图 → 带图注的 figure */
    const lone = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (lone) {
      const href = ctx.imgHref ? ctx.imgHref(lone[2]) : lone[2];
      const cls = ctx.imgClass ? ctx.imgClass(lone[2]) : '';
      out.push(
        '<figure class="partner-figure' + cls + '"><img src="' + esc(href) + '" alt="' + esc(lone[1]) + '" loading="lazy">' +
          '<figcaption>' + esc(lone[1]) + '</figcaption></figure>'
      );
      i++;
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
      out.push(renderTable(header, rows));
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
    /* 标题：源稿里的标题由 build.cjs 单独处理，这里出现说明结构写错了 */
    if (/^#{1,6}\s/.test(line)) {
      throw new Error('源稿里有标题未进入章节结构：' + line);
    }
    /* 列表 */
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const r = parseList(lines, i);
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
    /* 段落 */
    const buf = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      buf.push(lines[i]);
      i++;
    }
    out.push('<p>' + inline(buf.join(' ')) + '</p>');
  }
  return out.join('\n');
}

module.exports = { mdToHtml, inline, esc };

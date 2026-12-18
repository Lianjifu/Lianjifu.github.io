'use strict';
/* Markdown → HTML（「系统设计实战手记」专题）。
 *
 * 源稿是干净的 Markdown：段落、表格、代码块、引用、列表、粗体、行内代码、
 * ```mermaid 图块与独立成段的 SVG 插图 `![图注](figs/x.svg)`；
 * 不写链接与内联 HTML。标题由 build.cjs 处理并自动编号。
 */

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => esc(s).replace(/"/g, '&quot;');

function inline(text) {
  const codes = [];
  let s = String(text).replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(c);
    return '\u0000C' + (codes.length - 1) + '\u0000';
  });
  s = esc(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\u0000C(\d+)\u0000/g, (_, i) => '<code>' + esc(codes[+i]) + '</code>');
  return s;
}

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
    /^!\[[^\]]*\]\([^)]+\)\s*$/.test(l) ||
    isTableRow(l) ||
    /^\s*[-*]\s+/.test(l) ||
    /^\s*\d+\.\s+/.test(l)
  );
}

function parseList(lines, i) {
  const ordered = /^\s*\d+\.\s+/.test(lines[i]);
  const re = ordered ? /^\s*(\d+)\.\s+(.*)$/ : /^\s*[-*]\s+(.*)$/;
  const items = [];
  while (i < lines.length) {
    const m = lines[i].match(re);
    if (!m) break;
    let text = ordered ? m[2] : m[1];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      text += ' ' + lines[i].trim();
      i++;
    }
    items.push('<li>' + inline(text) + '</li>');
  }
  const tag = ordered ? 'ol' : 'ul';
  return { html: '<' + tag + '>\n' + items.join('\n') + '\n</' + tag + '>', next: i };
}

function mdToHtml(lines, opts) {
  opts = opts || {};
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const image = line.match(/^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
    if (image) {
      const rawSrc = image[2];
      const href = opts.imgHref ? opts.imgHref(rawSrc) : rawSrc;
      const alt = image[1];
      out.push(
        '<figure class="sdp-figure"><img src="' + escAttr(href) + '" alt="' + escAttr(alt) + '" loading="lazy">' +
          (alt ? '<figcaption>' + esc(alt) + '</figcaption>' : '') +
          '</figure>'
      );
      i++;
      continue;
    }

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
        out.push('<div class="mermaid">' + esc(buf.join('\n')) + '</div>');
      } else {
        const cls = lang ? ' class="language-' + lang + '"' : '';
        out.push('<pre><code' + cls + '>' + esc(buf.join('\n')) + '</code></pre>');
      }
      continue;
    }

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

    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      out.push('<blockquote>\n' + mdToHtml(buf, opts).replace(/^/gm, '  ') + '\n</blockquote>');
      continue;
    }

    if (/^#{1,6}\s/.test(line)) {
      throw new Error('标题未进入章节结构：' + line);
    }

    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const r = parseList(lines, i);
      out.push(r.html);
      i = r.next;
      continue;
    }

    if (/^-{3,}$/.test(line.trim())) {
      out.push('<hr>');
      i++;
      continue;
    }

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

'use strict';
/* Markdown → HTML。
   源稿是干净的 Markdown：无链接、无内联 HTML，
   支持段落、表格、代码块、引用、列表、粗体、行内代码、
   ```mermaid 图块与独立成段的 SVG 插图 `![图注](figs/x.svg)`。 */

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => esc(s).replace(/"/g, '&quot;');

function inline(text) {
  // 先摘出行内代码，换成占位符，避免代码里的 * 和 _ 被当成强调
  const codes = [];
  let s = text.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(c);
    return '\u0000C' + (codes.length - 1) + '\u0000';
  });
  // 再摘出行内 HTML（fixups 写进来的锚点链接）：不摘出来的话，转义会把 < > 变成文本
  const tags = [];
  s = s.replace(/<\/?a\b[^>]*>/gi, (t) => {
    tags.push(t);
    return '\u0000T' + (tags.length - 1) + '\u0000';
  });
  s = esc(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\u0000C(\d+)\u0000/g, (_, i) => '<code>' + esc(codes[+i]) + '</code>');
  s = s.replace(/\u0000T(\d+)\u0000/g, (_, i) => tags[+i]);
  return s;
}

const isTableSep = (l) => /^\|[\s:|-]+\|$/.test(l.trim());
const isTableRow = (l) => l.trim().startsWith('|') && l.trim().endsWith('|') && l.includes('|');

function splitRow(line) {
  const t = line.trim();
  return t
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function renderTable(header, rows) {
  const th = header.map((c) => '<th scope="col">' + inline(c) + '</th>').join('');
  const body = rows
    .map((r) => {
      const cells = r.map((c) => '<td>' + inline(c) + '</td>').join('');
      return '      <tr>' + cells + '</tr>';
    })
    .join('\n');
  return [
    '<div class="ad-table-wrap">',
    '<table>',
    '  <thead>',
    '    <tr>' + th + '</tr>',
    '  </thead>',
    '  <tbody>',
    body,
    '  </tbody>',
    '</table>',
    '</div>',
  ].join('\n');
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
    const buf = [ordered ? m[2] : m[1]];
    i++;
    // 续行：缩进但不是新的列表项
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      buf.push(lines[i].trim());
      i++;
    }
    // 嵌套列表（缩进的 - / 1.）
    let nested = '';
    while (i < lines.length && /^\s{2,}[-*]\s+/.test(lines[i])) {
      const sub = [];
      while (i < lines.length && /^\s{2,}[-*]\s+/.test(lines[i])) {
        sub.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i++;
      }
      nested +=
        '\n<ul>\n' + sub.map((x) => '  <li>' + inline(x) + '</li>').join('\n') + '\n</ul>';
    }
    items.push('<li>' + inline(buf.join(' ')) + nested + '</li>');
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
        '<figure class="ad-figure"><img src="' + escAttr(href) + '" alt="' + escAttr(alt) + '" loading="lazy">' +
          (alt ? '<figcaption>' + esc(alt) + '</figcaption>' : '') +
          '</figure>'
      );
      i++;
      continue;
    }
    // 代码块
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      if (lang.toLowerCase() === 'mermaid') {
        out.push('<div class="mermaid">' + esc(buf.join('\n')) + '</div>');
      } else {
        const cls = lang ? ' class="language-' + lang + '"' : '';
        out.push('<pre><code' + cls + '>' + esc(buf.join('\n')) + '</code></pre>');
      }
      continue;
    }
    // 表格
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
    // 表格行但后面没有分隔行：按普通文本处理，否则下面的段落分支会原地打转
    if (isTableRow(line)) {
      out.push('<p>' + inline(line.trim()) + '</p>');
      i++;
      continue;
    }
    // 引用
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      out.push('<blockquote>\n' + mdToHtml(buf, opts).replace(/^/gm, '  ') + '\n</blockquote>');
      continue;
    }
    // 标题（分段处理时已剥离，此处兜底）
    if (/^#{1,6}\s/.test(line)) {
      out.push(line);
      i++;
      continue;
    }
    // 列表
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const r = parseList(lines, i);
      out.push(r.html);
      i = r.next;
      continue;
    }
    // 分隔线
    if (/^-{3,}$/.test(line.trim())) {
      out.push('<hr>');
      i++;
      continue;
    }
    // 段落
    const buf = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      buf.push(lines[i]);
      i++;
    }
    if (!buf.length) {
      // 这一行是块起始但没有被任何分支消费：跳过它，避免原地打转
      i++;
      continue;
    }
    out.push('<p>' + inline(buf.join(' ')) + '</p>');
  }
  return out.join('\n');
}

module.exports = { mdToHtml, inline, esc, escAttr };

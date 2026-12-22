'use strict';
/* Markdown → HTML（「智能系统运维产品设计手记」专题）。
 *
 * 源稿是干净的 Markdown：段落、表格、代码块、引用、列表、粗体、行内代码，
 * 外加两种自造块：
 *   :::key / :::tip / :::note / :::warn   提示块
 *   ![图注](figs/x.svg)                   独立成段的图，附图注
 *
 * 图片路径写在源稿里是 figs/<id>.svg，生成页面时由 build.cjs 换成
 * /images/observable-ops/<id>.svg。
 */

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(text, ctx) {
  // 先摘出行内代码，换成占位符，避免代码里的 * 和 _ 被当成强调
  const codes = [];
  let s = String(text).replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(c);
    return '\u0000C' + (codes.length - 1) + '\u0000';
  });
  // 再摘出行内 HTML（fixups 写进来的锚点链接）：不摘出来的话，转义会把 < > 变成文本
  const tags = [];
  s = s.replace(/<\/?a\b[^>]*>/gi, (t) => {
    tags.push(t);
    return '\u0000T' + (tags.length - 1) + '\u0000';
  });
  // 图片：行内的图渲染成 <img>，独立成段的图由下面的块级分支渲染成 <figure>
  const imgs = [];
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => {
    const href = ctx && ctx.imgHref ? ctx.imgHref(src) : src;
    imgs.push('<img src="' + href + '" alt="' + esc(alt) + '" loading="lazy">');
    return '\u0000I' + (imgs.length - 1) + '\u0000';
  });
  s = esc(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\u0000C(\d+)\u0000/g, (_, i) => '<code>' + esc(codes[+i]) + '</code>');
  s = s.replace(/\u0000T(\d+)\u0000/g, (_, i) => tags[+i]);
  s = s.replace(/\u0000I(\d+)\u0000/g, (_, i) => imgs[+i]);
  return s;
}

const isTableSep = (l) => /^\|[\s:|-]+\|$/.test(l.trim());
const isTableRow = (l) => l.trim().startsWith('|') && l.trim().endsWith('|') && l.includes('|');

const isLoneImage = (l) => /^!\[[^\]]*\]\([^)\s]+\)\s*$/.test(l.trim());

function splitRow(line) {
  const t = line.trim();
  return t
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
  return [
    '<table>',
    '  <thead>',
    '    <tr>' + th + '</tr>',
    '  </thead>',
    '  <tbody>',
    body,
    '  </tbody>',
    '</table>',
  ].join('\n');
}

function isBlockStart(l) {
  return (
    /^```/.test(l) ||
    /^:::\s*\w/.test(l) ||
    /^>\s?/.test(l) ||
    /^#{1,6}\s/.test(l) ||
    isTableRow(l) ||
    isLoneImage(l) ||
    /^\s*[-*]\s+/.test(l) ||
    /^\s*\d+\.\s+/.test(l)
  );
}

function parseList(lines, i, ctx) {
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
        '\n<ul>\n' + sub.map((x) => '  <li>' + inline(x, ctx) + '</li>').join('\n') + '\n</ul>';
    }
    items.push('<li>' + inline(buf.join(' '), ctx) + nested + '</li>');
  }
  const tag = ordered ? 'ol' : 'ul';
  return { html: '<' + tag + '>\n' + items.join('\n') + '\n</' + tag + '>', next: i };
}

const CALLOUT_LABELS = { key: '要点', tip: '提示', note: '说明', warn: '注意' };

function mdToHtml(lines, ctx) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    // 提示块：:::key … :::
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
      out.push(
        '<aside class="oc-callout oc-callout--' + name + '">' +
          '<p class="oc-callout-label">' + label + '</p>\n' +
          mdToHtml(buf, ctx) +
          '\n</aside>'
      );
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
      if (lang === 'mermaid') {
        out.push('<div class="mermaid">' + esc(buf.join('\n')) + '</div>');
        continue;
      }
      const cls = lang ? ' class="language-' + lang + '"' : '';
      out.push('<pre><code' + cls + '>' + esc(buf.join('\n')) + '</code></pre>');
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
      out.push(renderTable(header, rows, ctx));
      continue;
    }
    // 引用
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      out.push('<blockquote>\n' + mdToHtml(buf, ctx).replace(/^/gm, '  ') + '\n</blockquote>');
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
      const r = parseList(lines, i, ctx);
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
    // 独立成段的图 → 带图注的 figure
    if (isLoneImage(line)) {
      const m = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      const href = ctx && ctx.imgHref ? ctx.imgHref(m[2]) : m[2];
      out.push(
        '<figure class="oc-figure"><img src="' + href + '" alt="' + esc(m[1]) + '" loading="lazy">' +
          '<figcaption>' + esc(m[1]) + '</figcaption></figure>'
      );
      i++;
      continue;
    }
    // 段落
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

'use strict';
/* Markdown → HTML（「软件系统设计笔记」专题）。
 *
 * 源稿是干净的 Markdown：段落、表格、代码块、引用、列表、粗体、行内代码、
 * 图片与 Markdown 链接，外加三种自造块：
 *   :::key / :::tip / :::note / :::warn   提示块
 *   ![说明](figs/x.svg)                   独立成段的图，附图注
 *   <div class="layers">…</div>          分层对照卡（原样保留）
 *
 * 两处按全站编号做的换算：
 *   rewriteRefs   「分布式系统第 08 篇」→「分布式系统第 28 篇」（组名保留，编号换成连续号）
 *   linkHref      「(distributed-id.html)」→「(/2026/12/25/system-design-23-distributed-id/)」
 */

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ---------- 编号换算 ---------- */

const GROUP_ALIAS = {
  架构设计基础: 'arch',
  架构系统案例: 'case',
  分布式系统: 'dist',
  微服务系统: 'ms',
};

/* 一组编号：单个 NN、区间 NN–MM，或用、分隔的若干个 */
const LIST_RE = /(架构设计基础|架构系统案例|分布式系统|微服务系统)(\s*第\s*)(\d{1,2}(?:\s*[、,，]\s*\d{1,2})*(?:\s*[–\-—]\s*\d{1,2})?)(\s*篇)?/g;

const pad2 = (n) => String(n).padStart(2, '0');

/* 把一段编号列表里的每个号换成全站连续编号，保留原来的分隔符 */
function rewriteNumberList(text, key, flatOf) {
  const parts = text.split(/([、,，])/);
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) continue; // 分隔符原样保留
    const m = parts[i].match(/^(\d{1,2})(\s*[–\-—]\s*(\d{1,2}))?$/);
    if (!m) return null;
    const a = flatOf(key, Number(m[1]));
    if (!a) return null;
    if (m[3] === undefined) {
      parts[i] = pad2(a);
      continue;
    }
    const b = flatOf(key, Number(m[3]));
    if (!b) return null;
    parts[i] = pad2(a) + m[2].replace(/\d+/, pad2(b));
  }
  return parts.join('');
}

/* 「架构设计基础第 08 篇」「分布式系统第 07、08 篇」「分布式系统第 04–06 篇」
 * → 保留组名，编号换成全站连续号 */
function rewriteRefs(text, flatOf) {
  return text.replace(LIST_RE, (m, name, di, nums, unit) => {
    const key = GROUP_ALIAS[name];
    if (!key) return m;
    const rewritten = rewriteNumberList(nums, key, flatOf);
    if (rewritten === null) return m;
    return name + di + rewritten + (unit || '');
  });
}

/* ---------- 行内元素 ---------- */

/* 一次扫描切出行内代码、图片、链接与粗体；不做占位符替换。 */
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
  const src = ctx.rewriteRefs ? ctx.rewriteRefs(String(text)) : String(text);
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

const CHECKBOX = /^\[( |x|X)\]\s*/;

function parseList(lines, i, ctx) {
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
    const box = text.match(CHECKBOX);
    if (box) {
      const mark = box[1] === ' ' ? '☐' : '☑';
      items.push(
        '<li class="sd-check"><span class="sd-tick" aria-hidden="true">' + mark + '</span> ' +
          inline(text.replace(CHECKBOX, ''), ctx) +
          '</li>'
      );
    } else {
      items.push('<li>' + inline(text, ctx) + '</li>');
    }
  }
  const tag = ordered ? 'ol' : 'ul';
  return { html: '<' + tag + '>\n' + items.join('\n') + '\n</' + tag + '>', next: i };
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
        '<aside class="sd-callout sd-callout--' + name + '">' +
          '<p class="sd-callout-label">' + label + '</p>\n' +
          inner +
          '\n</aside>'
      );
      continue;
    }

    /* 原样保留的 HTML 块（分层对照卡） */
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
      out.push(
        '<figure class="sd-figure"><img src="' + href + '" alt="' + esc(lone[1]) + '" loading="lazy">' +
          '<figcaption>' + esc(lone[1]) + '</figcaption></figure>'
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

module.exports = { mdToHtml, inline, esc, rewriteRefs, GROUP_ALIAS };

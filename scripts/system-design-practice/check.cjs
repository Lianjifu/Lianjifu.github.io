'use strict';
/* 「系统设计实战手记」专题结构体检：源稿文体、页面外壳、锚点、图文与独立成篇。
 *
 * 用法：node scripts/system-design-practice/check.cjs
 *
 * 查五件事：
 *   1. 25 篇文章页齐全，外壳（标题、面包屑、目录、上一篇/下一篇）完整
 *   2. 源稿按两类文体各守六段结构：method（方法论）/ design（独立系统设计）
 *   3. 图示、表格、小节数量与篇幅符合约束；图示数量按内容配置，不设固定配额
 *   4. 正文不出现跨篇编号引用、外部总纲说法与同系列链接
 *   5. 篇内 § 引用只指向本篇真实小节
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/system-design-practice-source');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const targets = args.length
  ? series.CHAPTERS.filter((c) => args.includes(c.no) || args.includes(String(c.flat)))
  : series.CHAPTERS;

const errors = [];
const notes = [];

const METHOD_PREFIXES = ['现场与误区', '方法本体', '操作步骤', '完整走一遍', '误用与失效前提', '一页纸速查'];
const DESIGN_PREFIXES = ['业务场景与边界', '核心矛盾与容量', '系统架构与链路', '数据模型与接口', '方案取舍与兜底', '演进路线与验收'];

function parseFrontMatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  m[1].split('\n').forEach((l) => {
    const i = l.indexOf(':');
    if (i > 0) meta[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  });
  return { meta, body: text.slice(m[0].length) };
}

function bodyOf(html) {
  const i = html.indexOf('<div class="post-body"');
  const j = html.indexOf('<aside class="article-toc-aside">', i);
  return html.slice(i, j > i ? j : undefined);
}

function headingMatches(title, prefix) {
  if (prefix === '一页纸速查') return title === prefix || title.startsWith(prefix + '：') || title.startsWith(prefix + ':');
  return title === prefix || title.startsWith(prefix + '：') || title.startsWith(prefix + ':');
}

const built = [];

targets.forEach((chapter) => {
  const rel = path.join('docs/system-design-practice-source', chapter.source + '.md');
  const srcFile = path.join(ROOT, rel);
  if (!fs.existsSync(srcFile)) {
    errors.push(chapter.no + ' 缺源稿：' + rel);
    return;
  }
  const raw = fs.readFileSync(srcFile, 'utf8');
  const { meta, body: text } = parseFrontMatter(raw);
  if (!meta.desc) errors.push(chapter.no + ' front matter 缺 desc');
  if (!meta.type || !['method', 'design'].includes(meta.type)) {
    errors.push(chapter.no + ' front matter 的 type 必须是 method 或 design');
  }
  const type = meta.type === 'method' ? 'method' : 'design';
  const prefixes = type === 'method' ? METHOD_PREFIXES : DESIGN_PREFIXES;

  /* 源稿标题解析：只看围栏外的 ## / ### */
  const lines = text.split('\n');
  let inFence = false;
  const h2 = [];
  const h3 = [];
  const lead = [];
  let seenH2 = false;
  lines.forEach((l) => {
    if (/^```/.test(l)) inFence = !inFence;
    if (inFence) return;
    if (!seenH2) {
      if (/^##\s+/.test(l) && !/^###/.test(l)) {
        seenH2 = true;
      } else {
        lead.push(l);
        return;
      }
    }
    let m;
    if ((m = l.match(/^##\s+(.+?)\s*$/)) && !/^###/.test(l)) h2.push(m[1]);
    else if ((m = l.match(/^###\s+(.+?)\s*$/)) && !/^####/.test(l)) h3.push(m[1]);
  });

  if (!lead.join('\n').includes('>')) errors.push(chapter.no + ' 缺少引言引用块');
  if ((lead.join('\n').match(/^>/gm) || []).length < 3) errors.push(chapter.no + ' 引言不足 3 行引用');
  h2.concat(h3).forEach((t) => {
    if (/^\d+(?:\.\d+)*[.、\s]/.test(t)) errors.push(chapter.no + ' 源稿标题里残留编号：' + t);
  });
  if (h2.length !== 6) errors.push(chapter.no + ' 应有 6 个 ## 小节，实际 ' + h2.length + ' 个');
  h2.slice(0, 6).forEach((title, i) => {
    if (!headingMatches(title, prefixes[i])) {
      errors.push(chapter.no + ' 第 ' + (i + 1) + ' 段标题应以「' + prefixes[i] + '」开头：' + title);
    }
  });
  if (h3.length < 8 || h3.length > 26) errors.push(chapter.no + ' ### 小节 ' + h3.length + ' 个，应为 8–26 个');

  /* 图表与篇幅：图示数量由内容决定，不设固定配额 */
  const mermaid = [...text.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1]);
  mermaid.forEach((m, i) => {
    if (!m.trim()) errors.push(chapter.no + ' 第 ' + (i + 1) + ' 张 Mermaid 图为空');
    if (/\b(style|classDef|class|click)\b/.test(m)) errors.push(chapter.no + ' 第 ' + (i + 1) + ' 张 Mermaid 不要写样式或点击指令');
  });
  const figureRefs = [...text.matchAll(/^!\[([^\]]*)\]\((figs\/[^)\s]+)\)\s*$/gm)].map((m) => ({ alt: m[1].trim(), src: m[2] }));
  if (mermaid.length + figureRefs.length === 0) errors.push(chapter.no + ' 没有任何图示');
  if (figureRefs.length !== (text.match(/!\[[^\]]*\]\(/g) || []).length) {
    errors.push(chapter.no + ' 有插图未写成独立一行的 ![图注](figs/xxx.svg) 格式');
  }
  if (/!\[[^\]]*\]\((?!figs\/)/.test(text)) errors.push(chapter.no + ' 插图路径必须以 figs/ 开头');
  figureRefs.forEach(({ alt, src }) => {
    if (!alt) errors.push(chapter.no + ' 插图缺少图注：' + src);
    const f = path.join(ROOT, 'images/system-design-practice', src.replace(/^figs\//, ''));
    if (!fs.existsSync(f)) errors.push(chapter.no + ' 缺 SVG 插图文件：' + src);
  });
  const dupAlts = figureRefs.map(({ alt }) => alt).filter((v, i, a) => v && a.indexOf(v) !== i);
  if (dupAlts.length) errors.push(chapter.no + ' 插图图注重复：' + [...new Set(dupAlts)].slice(0, 2).join('、'));
  const tableCount = lines.filter((l) => /^\|[^\n]+\|\s*$/.test(l) && !/^\|[\s:|-]+\|$/.test(l.trim())).length;
  const minTable = type === 'method' ? 2 : 2;
  if (tableCount < minTable) errors.push(chapter.no + ' 表格行 ' + tableCount + ' 行，至少需要 ' + minTable + ' 行');
  const plainLen = raw.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/```[\s\S]*?```/g, '').replace(/\s/g, '').length;
  if (plainLen < 5500) errors.push(chapter.no + ' 正文约 ' + plainLen + ' 字，低于 5500 字');
  if (plainLen > 18000) errors.push(chapter.no + ' 正文约 ' + plainLen + ' 字，超过 18000 字');

  /* 编号引用与禁用痕迹 */
  const validNos = new Set();
  let sNo = 0;
  let subNo = 0;
  let subsubNo = 0;
  inFence = false;
  lines.forEach((l) => {
    if (/^```/.test(l)) inFence = !inFence;
    if (inFence) return;
    if (/^##\s+/.test(l) && !/^###/.test(l)) {
      sNo += 1;
      subNo = 0;
      subsubNo = 0;
      validNos.add(String(sNo));
    } else if (/^###\s+/.test(l) && !/^####/.test(l)) {
      subNo += 1;
      subsubNo = 0;
      validNos.add(sNo + '.' + subNo);
    } else if (/^####\s+/.test(l)) {
      subsubNo += 1;
      validNos.add(sNo + '.' + subNo + '.' + subsubNo);
    }
  });
  [...text.matchAll(/§(\d+(?:\.\d+)*)/g)].forEach((m) => {
    if (!validNos.has(m[1])) errors.push(chapter.no + ' 引用了本篇不存在的 §' + m[1]);
  });

  const forbid = [
    [/第\s*[0-9一二三四五六七八九十]{1,3}\s*[篇章]/g, '跨章节引用'],
    [/原书|系统设计知识点总纲|本章/g, '外部总纲/旧称呼'],
    [/\]\((https?:|\/2026\/|\/categories\/)/g, '正文链接'],
  ];
  forbid.forEach(([re, label]) => {
    const hits = text.match(re);
    if (hits) errors.push(chapter.no + ' 源稿残留' + label + '：' + [...new Set(hits)].slice(0, 3).join('、'));
  });

  /* 页面外壳 */
  const file = path.join(ROOT, series.fileOf(chapter.no));
  if (!fs.existsSync(file)) {
    errors.push('缺页面：' + series.fileOf(chapter.no));
    return;
  }
  const html = fs.readFileSync(file, 'utf8');
  const body = bodyOf(html);
  if (!html.includes('<title>') || !html.includes(series.SERIES)) errors.push(chapter.no + ' 页面没写专题名');
  if (!html.includes('href="/categories/' + series.CAT + '/"')) errors.push(chapter.no + ' 没有回到专题页的链接');
  if (!html.includes('class="article-kicker">' + series.groupOfNo(chapter.no).name + ' ' + chapter.no)) {
    errors.push(chapter.no + ' 缺少分组与编号的 kicker');
  }
  const tocIds = [...html.matchAll(/class="reading-toc-link level-\d" href="#([^"]+)"/g)].map((m) => m[1]);
  const h2Count = (html.match(/<h2 id="sdp-/g) || []).length;
  if (tocIds.length !== h2Count) errors.push(chapter.no + ' 目录条目 ' + tocIds.length + ' 条，正文小节 ' + h2Count + ' 个');
  if (h2Count !== 6) errors.push(chapter.no + ' 页面 h2 ' + h2Count + ' 个，应为 6 个');
  const anchorIds = [...html.matchAll(/<(?:h2|h3|h4) id="([^"]+)"/g)].map((m) => m[1]);
  const dup = anchorIds.filter((v, i) => anchorIds.indexOf(v) !== i);
  if (dup.length) errors.push(chapter.no + ' 锚点重复：' + [...new Set(dup)].join('、'));
  tocIds.forEach((id) => {
    if (!anchorIds.includes(id)) errors.push(chapter.no + ' 目录指向不存在的锚点：' + id);
  });
  const builtFigs = (body.match(/class="mermaid"/g) || []).length;
  if (builtFigs !== mermaid.length) errors.push(chapter.no + ' 页面图 ' + builtFigs + ' 张，与源稿 ' + mermaid.length + ' 张不一致');
  const builtFigures = (body.match(/class="sdp-figure"/g) || []).length;
  if (builtFigures !== figureRefs.length) errors.push(chapter.no + ' 页面 SVG 插图 ' + builtFigures + ' 张，与源稿 ' + figureRefs.length + ' 张不一致');
  if (/src="figs\//.test(body)) errors.push(chapter.no + ' 页面残留未改写的 figs/ 路径');
  const crossLinks = [...body.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((h) => /^\/(2026|categories\/system-design-practice)/.test(h));
  if (crossLinks.length) errors.push(chapter.no + ' 页面出现指向其它文章或专题的链接：' + crossLinks[0]);
  const book = body.match(/原书|系统设计知识点总纲|第\s*\d+\s*[篇章]/g);
  if (book) errors.push(chapter.no + ' 页面残留跨篇或总纲说法：' + [...new Set(book)].slice(0, 2).join('、'));

  built.push({ chapter, html, body, type, mermaid: mermaid.length, svg: figureRefs.length, plainLen });
});

const counts = built.reduce(
  (acc, b) => {
    acc[b.type] += 1;
    acc.figs += b.mermaid;
    acc.svgs += b.svg || 0;
    acc.anchors += 1;
    return acc;
  },
  { method: 0, design: 0, figs: 0, svgs: 0, anchors: 0 }
);

notes.push('方法论篇 ' + counts.method + ' 篇，独立系统设计篇 ' + counts.design + ' 篇');
notes.push('Mermaid 图合计 ' + counts.figs + ' 张，SVG 插图合计 ' + counts.svgs + ' 张');
notes.push('源稿与页面外壳逐篇核对完成');

notes.forEach((n) => console.log('  ' + n));
if (errors.length) {
  console.error('\n× ' + errors.length + ' 处问题：');
  errors.slice(0, 60).forEach((e) => console.error('  - ' + e));
  if (errors.length > 60) console.error('  … 还有 ' + (errors.length - 60) + ' 处');
  process.exit(1);
}
console.log('\n' + targets.length + ' 篇，两类文体与独立成篇检查全部通过');

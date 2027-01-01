'use strict';
/* 自检：node scripts/agent-design/check.cjs <篇号>
 *
 * 检查生成的页面是否满足本系列的结构约束：
 *   1. 正文里不残留源稿的 §编号，也不出现「本章 / 章级 / 第 N 章」的旧称呼
 *   2. 标题与正文里没有 undefined / null
 *   3. 侧栏目录条目数 = 页面里带 id 的 h2/h3 数
 *   4. 开头的引言块存在，旧的要点/思考笔记/段标面板全部移除
 *   5. 段数符合 series.cjs 的登记（场景篇四段，方法论篇按 segments），最后一段是总结；正文末尾有 CTA 提问
 *   6. 列表数量受控（无序列表至多 2 组）
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const no = process.argv[2];
if (!no) throw new Error('用法：node scripts/agent-design/check.cjs <篇号>');
const chapter = series.byNo[no];
if (!chapter) throw new Error('没有这一篇：' + no);

const file = path.join(ROOT, series.dateOf(no).replace(/-/g, '/'), series.slugOf(no), 'index.html');
const src = fs.readFileSync(file, 'utf8');
const bodyStart = src.indexOf('<div class="post-body');
const bodyEnd = src.indexOf('<aside class="article-toc-aside">');
const body = src.slice(bodyStart, bodyEnd);

const problems = [];
const notes = [];

// 1. 残留的源稿编号与旧称呼
const stale = [...new Set((body.match(/§\d+(?:\.\d+)*/g) || []))];
if (stale.length) problems.push('残留源稿编号：' + stale.join(' '));
const oldTerms = [...new Set((body.match(/本章|章级|下一篇[^<]{0,4}章|第\s*\d+\s*章/g) || []))];
if (oldTerms.length) problems.push('正文里出现旧称呼：' + oldTerms.join(' '));

// 2. 空字段
if (/>\s*(undefined|null|NaN)\s*</.test(body)) problems.push('正文里有空的标题或面板');
if (/\b(undefined|null)\b/.test(body.replace(/[a-z-]*(?:\.js|\.css)[^"'\s]*/g, '')))
  problems.push('正文里出现 undefined / null');

// 3. 目录条目数 = 带 id 的 h2/h3
const tocCount = (src.match(/class="reading-toc-link /g) || []).length;
const headingCount = [...body.matchAll(/<h([23])\b([^>]*)>/g)].filter(
  (m) => /\bid="([^"]+)"/.test(m[2]) && !m[2].includes('data-toc-skip')
).length;
if (tocCount !== headingCount)
  problems.push('目录 ' + tocCount + ' 条 ≠ 带 id 的 h2/h3 ' + headingCount + ' 个');

// 4. 引言块与旧面板
if (!body.includes('<div class="oc-lead">')) problems.push('缺少开头的引言块（.oc-lead）');
if (/本篇要点|思考笔记|oc-keypoint|thinking-note|oc-part-lead|本篇全景|oc-overview|oc-cards|guide-card|引导思考/.test(body))
  problems.push('旧的要点 / 思考笔记 / 段标 / 全景面板不得再出现');

// 5. 段数 + 总结 + CTA
const h2s = [...body.matchAll(/<h2 id="seg-(\d+)">([^<]+)<\/h2>/g)].map((m) => ({ id: +m[1], text: m[2] }));
const expectedSegs = chapter.segments || 4;
if (h2s.length !== expectedSegs)
  problems.push('h2 段数是 ' + h2s.length + '，应为 ' + expectedSegs + (expectedSegs === 4 ? '（场景 / 机制 / 落地 / 总结）' : ''));
if (h2s.length && !/总结|结语/.test(h2s[h2s.length - 1].text))
  problems.push('最后一段标题不是总结：' + h2s[h2s.length - 1].text);
const tail = body.slice(-1600);
if (!/<blockquote>[\s\S]*？[\s\S]*<\/blockquote>/.test(tail))
  problems.push('结尾 1600 字符内缺少带问号的 CTA 引用块');

// 6. 列表数量
const ulCount = (body.match(/<ul>/g) || []).length;
if (ulCount > 2) problems.push('无序列表 ' + ulCount + ' 组，超过 2 组（改用段落或表格）');
const listItems = (body.match(/<li>/g) || []).length;

// 7. SVG 插图与 Mermaid 图块：源稿与页面一致，插图文件存在
const srcFile = path.join(ROOT, 'docs/agent-design-source', chapter.source + '.md');
const source = fs.readFileSync(srcFile, 'utf8');
const srcFigures = [...source.matchAll(/^!\[[^\]]*\]\((figs\/[^)]+)\)\s*$/gm)].map((m) => m[1]);
const builtFigures = (body.match(/class="ad-figure"/g) || []).length;
if (builtFigures !== srcFigures.length)
  problems.push('页面插图 ' + builtFigures + ' 张 ≠ 源稿 ' + srcFigures.length + ' 张');
srcFigures.forEach((ref) => {
  const img = path.join(ROOT, 'images/agent-design', ref.replace(/^figs\//, ''));
  if (!fs.existsSync(img)) problems.push('缺少 SVG 插图：' + ref);
});
const srcMermaid = (source.match(/^```mermaid\s*$/gm) || []).length;
const builtMermaid = (body.match(/class="mermaid"/g) || []).length;
if (builtMermaid !== srcMermaid)
  problems.push('页面 Mermaid ' + builtMermaid + ' 张 ≠ 源稿 ' + srcMermaid + ' 张');
if (body.includes('![') || /```mermaid/.test(body)) problems.push('正文里有未渲染的 Markdown 图块');

notes.push(
  '目录 ' +
    tocCount +
    ' 条 · 段落 ' +
    h2s.length +
    ' · 正文 ' +
    body.length +
    ' 字符 · 列表项 ' +
    listItems
);
if (problems.length) {
  console.log('✗ ' + no + ' ' + chapter.title);
  problems.forEach((p) => console.log('  · ' + p));
  process.exitCode = 1;
} else {
  console.log('✓ ' + no + ' ' + chapter.title + ' · ' + notes.join(' · '));
}

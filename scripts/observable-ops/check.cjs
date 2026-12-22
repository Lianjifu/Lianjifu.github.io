'use strict';
/* 自检：node scripts/observable-ops/check.cjs <篇号…|--all>
 *
 * 检查生成的页面是否满足本系列的结构约束：
 *   1. 正文里不残留源稿的 §编号，也不出现「本章 / 章级 / 第 N 章」的旧称呼与旧模板标题
 *   2. 标题与正文里没有 undefined / null
 *   3. 侧栏目录条目数 = 页面里带 id 的 h2/h3 数
 *   4. 开头的引言块存在
 *   5. 一篇固定五段：业务流程篇为「痛点与现场 → 核心架构设计 → 关键机制拆解 → 工程落地与反思 → 总结」，
 *      功能逻辑篇为「职责边界与接口契约 → 数据模型与存储设计 → 处理链路与核心算法 → 部署架构与性能指标 → 技术选型与演进取舍」，
 *      参考资料篇为「定义与范围 → 核心模型与公式 → 方法分类与对比 → 工程实现与评估口径 → 速查表与延伸」
 *   6. 正文末尾有 CTA 提问引用块
 *   7. 列表组数受控（ul + ol 至多 2 组），表格至多 5 张，Mermaid 图 4–6 张
 *   8. H3 小节 6–10 个，每节下有 1–4 个 H4 子小节，全篇 H4 不少于 6 个
 *   9. 中文可见字数 5000–6600
 *  10. 插图 3–5 张：页面里的图与 scripts/observable-ops/figs/<source>.json 清单逐张对齐，
 *      图注与清单一致，图片文件存在
 *  11. 提示块（:::key / :::tip / :::note / :::warn）至多 6 个
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const FIGS_DIR = path.join(ROOT, 'scripts/observable-ops/figs');
const IMG_DIR = path.join(ROOT, 'images/observable-ops');
const args = process.argv.slice(2);
const nos = args.includes('--all') || !args.length ? series.CHAPTERS.map((c) => c.no) : args;

const SEGMENT_RULES = [
  /痛点|现场/,
  /架构|模型/,
  /机制/,
  /落地|反思/,
  /总结|结语/,
];

const MODULE_SEGMENT_RULES = [
  /职责|边界|契约/,
  /数据模型|模型|存储|接口/,
  /处理|算法|引擎|链路/,
  /部署|性能|可靠/,
  /选型|演进|取舍|权衡/,
];

const REFERENCE_SEGMENT_RULES = [
  /定义|术语|范围|概念/,
  /模型|公式|原理/,
  /方法|算法|分类|谱系|对比/,
  /工程|实现|评估|实践/,
  /速查|清单|延伸|索引/,
];

const segmentRulesOf = (no) => {
  const n = parseInt(no, 10);
  if (n >= 12 && n <= 22) return MODULE_SEGMENT_RULES;
  if (n >= 23) return REFERENCE_SEGMENT_RULES;
  return SEGMENT_RULES;
};

const STRUCTURE_LABEL = new Map([
  [SEGMENT_RULES, '痛点 / 架构 / 机制 / 落地 / 总结'],
  [MODULE_SEGMENT_RULES, '职责 / 模型 / 处理 / 部署 / 选型'],
  [REFERENCE_SEGMENT_RULES, '定义 / 模型公式 / 方法对比 / 工程评估 / 速查延伸'],
]);

const CALLOUT_KINDS = ['key', 'tip', 'note', 'warn'];

const unescape = (s) =>
  String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

let failed = 0;

nos.forEach((no) => {
  const chapter = series.byNo[no];
  if (!chapter) throw new Error('没有这一篇：' + no);

  const file = path.join(ROOT, series.dateOf(no).replace(/-/g, '/'), series.slugOf(no), 'index.html');
  if (!fs.existsSync(file)) {
    console.log('✗ ' + no + ' 尚未生成：' + path.relative(ROOT, file));
    failed++;
    return;
  }
  const src = fs.readFileSync(file, 'utf8');
  const bodyStart = src.indexOf('<div class="post-body');
  const bodyEnd = src.indexOf('<aside class="article-toc-aside">');
  const body = src.slice(bodyStart, bodyEnd);
  const sourcePath = path.join(ROOT, 'docs/observable-ops-source', chapter.source + '.md');
  const source = fs.existsSync(sourcePath) ? fs.readFileSync(sourcePath, 'utf8') : '';

  const problems = [];

  // 1. 残留的源稿编号、旧称呼与旧模板标题
  const stale = [...new Set(body.match(/§\d+(?:\.\d+)*/g) || [])];
  if (stale.length) problems.push('残留源稿编号：' + stale.join(' '));
  const oldTerms = [...new Set(body.match(/本章|章级|第\s*\d+\s*章/g) || [])];
  if (oldTerms.length) problems.push('正文里出现旧称呼：' + oldTerms.join(' '));
  const oldTemplates = [
    '痛点问题',
    '业务目标',
    '关键能力',
    '核心技术',
    '用户体验',
    '系统质量',
    '特性运营',
    '本章小结',
    '📑 目录',
  ].filter((t) => body.includes(t));
  if (oldTemplates.length) problems.push('残留旧模板标题：' + oldTemplates.join('、'));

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

  // 4. 引言块
  if (!body.includes('<div class="oc-lead">')) problems.push('缺少开头的引言块（.oc-lead）');
  if (/本篇要点|思考笔记|oc-keypoint|thinking-note|oc-part-lead|本篇全景|oc-overview|oc-cards|guide-card|引导思考/.test(body))
    problems.push('旧的要点 / 思考笔记 / 段标 / 全景面板不得再出现');

  // 5. 五段结构 + CTA
  const segmentRules = segmentRulesOf(no);
  const h2s = [...body.matchAll(/<h2 id="seg-(\d+)">([^<]+)<\/h2>/g)].map((m) => ({ id: +m[1], text: m[2] }));
  const structureLabel = STRUCTURE_LABEL.get(segmentRules);
  if (h2s.length !== 5) problems.push('h2 段数是 ' + h2s.length + '，应为 5（' + structureLabel + '）');
  h2s.forEach((h, i) => {
    if (segmentRules[i] && !segmentRules[i].test(h.text))
      problems.push('第 ' + (i + 1) + ' 段标题未落在规定环节（' + structureLabel + '）：' + h.text);
  });
  const tail = body.slice(-1600);
  if (!/<blockquote>[\s\S]*[？?][\s\S]*<\/blockquote>/.test(tail))
    problems.push('结尾 1600 字符内缺少带问号的 CTA 引用块');

  // 6. 列表数量与表格数量
  const ulCount = (body.match(/<ul>/g) || []).length;
  const olCount = (body.match(/<ol>/g) || []).length;
  if (ulCount + olCount > 2) problems.push('列表 ' + (ulCount + olCount) + ' 组（ul ' + ulCount + ' / ol ' + olCount + '），超过 2 组（改用段落或表格）');
  const tableCount = (body.match(/<table>/g) || []).length;
  if (tableCount > 5) problems.push('表格 ' + tableCount + ' 张，超过 5 张');
  const mermaidBlocks = [...body.matchAll(/<div class="mermaid">([\s\S]*?)<\/div>/g)];
  const mermaidCount = mermaidBlocks.length;
  if (mermaidCount < 4 || mermaidCount > 6)
    problems.push('Mermaid 图 ' + mermaidCount + ' 张，应为 4–6 张');
  if (mermaidBlocks.some((m) => !m[1].trim())) problems.push('存在空的 Mermaid 图块');

  // 7. 小节层级与字数
  const h3Count = h2s.length ? [...body.matchAll(/<h3 id="sec-/g)].length : 0;
  if (h3Count < 6 || h3Count > 10) problems.push('h3 小节 ' + h3Count + ' 个，应为 6–10 个');

  /* 逐个小节数 H4：每节 1–4 个，全篇不少于 6 个 */
  const headingSeq = [...body.matchAll(/<h([234])\b/g)].map((m) => +m[1]);

  /* 每段（h2）下的 h3 数量 1–4：一段独大或只挂一个小节都不好看 */
  let segH3 = 0;
  let seenSeg = false;
  const segH3Counts = [];
  headingSeq.forEach((level) => {
    if (level === 2) {
      if (seenSeg) segH3Counts.push(segH3);
      seenSeg = true;
      segH3 = 0;
    } else if (level === 3) {
      segH3++;
    }
  });
  if (seenSeg) segH3Counts.push(segH3);
  const badSeg = segH3Counts.map((n, i) => ({ n, i })).filter((x) => x.n < 1 || x.n > 4);
  if (badSeg.length)
    problems.push(
      '各段的小节数应为 1–4，实际是 ' + segH3Counts.join(' / ') + '（对应第 1–5 段）'
    );
  let h4Total = 0;
  let sectionH4 = 0;
  let sectionsWithoutH4 = 0;
  let sectionOpen = false;
  const overfull = [];
  const closeSection = () => {
    if (!sectionOpen) return;
    if (sectionH4 === 0) sectionsWithoutH4++;
    if (sectionH4 > 4) overfull.push(sectionH4);
    sectionOpen = false;
  };
  headingSeq.forEach((level) => {
    if (level === 3) {
      closeSection();
      sectionOpen = true;
      sectionH4 = 0;
    } else if (level === 4) {
      sectionH4++;
      h4Total++;
    }
  });
  closeSection();
  if (sectionsWithoutH4) problems.push(sectionsWithoutH4 + ' 个小节下面没有 H4 子小节（每节至少 1 个）');
  if (overfull.length) problems.push(overfull.length + ' 个小节的 H4 超过 4 个');
  if (h4Total < 6) problems.push('H4 子小节全篇 ' + h4Total + ' 个，少于 6 个');

  const text = body.replace(/<[^>]+>/g, '');
  const cjk = (text.match(/[一-鿿]/g) || []).length;
  if (cjk < 5000) problems.push('中文可见字数 ' + cjk + '，少于 5000（目标 5000–6600）');
  if (cjk > 6600) problems.push('中文可见字数 ' + cjk + '，超过 6600（目标 5000–6600）');

  // 8. 插图：页面与清单逐张对齐
  const figsPath = path.join(FIGS_DIR, chapter.source + '.json');
  if (!fs.existsSync(figsPath)) {
    problems.push('缺少图示清单：scripts/observable-ops/figs/' + chapter.source + '.json');
  } else {
    const declared = (JSON.parse(fs.readFileSync(figsPath, 'utf8')).figures || []);
    const pageFigs = [...body.matchAll(/<figure class="oc-figure"><img src="([^"]+)" alt="([^"]*)"/g)].map((m) => ({
      src: m[1],
      caption: unescape(m[2]),
      id: path.basename(m[1]).replace(/\.svg$/, ''),
    }));
    if (declared.length < 3 || declared.length > 5)
      problems.push('图示清单 ' + declared.length + ' 张，应为 3–5 张');
    if (pageFigs.length !== declared.length)
      problems.push('页面里的图 ' + pageFigs.length + ' 张，与清单的 ' + declared.length + ' 张不一致');
    pageFigs.forEach((pf) => {
      const decl = declared.find((d) => d.id === pf.id);
      if (!decl) {
        problems.push('页面里的图 ' + pf.id + ' 不在清单里');
        return;
      }
      if (decl.caption !== pf.caption) problems.push('图 ' + pf.id + ' 的图注与清单不一致');
      if (!fs.existsSync(path.join(IMG_DIR, pf.id + '.svg')))
        problems.push('缺插图文件：images/observable-ops/' + pf.id + '.svg');
    });
    declared.forEach((d) => {
      if (!pageFigs.some((pf) => pf.id === d.id)) problems.push('清单里的图 ' + d.id + ' 没有出现在页面里');
    });
  }

  // 9. 提示块
  const callouts = [...body.matchAll(/<aside class="oc-callout oc-callout--([\w-]+)">/g)].map((m) => m[1]);
  if (callouts.length > 6) problems.push('提示块 ' + callouts.length + ' 个，超过 6 个');
  const badKinds = [...new Set(callouts.filter((k) => !CALLOUT_KINDS.includes(k)))];
  if (badKinds.length) problems.push('未知的提示块类型：' + badKinds.join('、'));

  if (!source) problems.push('缺少源稿：docs/observable-ops-source/' + chapter.source + '.md');

  if (problems.length) {
    failed++;
    console.log('✗ ' + no + ' ' + chapter.kicker + ' ' + chapter.title);
    problems.forEach((p) => console.log('  · ' + p));
  } else {
    console.log(
      '✓ ' + no + ' ' + chapter.kicker + ' ' + chapter.title +
        ' · 目录 ' + tocCount + ' 条 · 段落 ' + h2s.length + ' · 小节 ' + h3Count +
        ' · 子小节 ' + h4Total + ' · 中文 ' + cjk + ' 字 · 表格 ' + tableCount +
        ' · 列表 ' + (ulCount + olCount) + ' · Mermaid ' + mermaidCount
    );
  }
});

if (failed) {
  console.log('\n共 ' + failed + ' 篇未通过结构自检。');
  process.exitCode = 1;
}

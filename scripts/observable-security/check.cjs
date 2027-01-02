'use strict';
/* 自检：node scripts/observable-security/check.cjs [篇号…]
 *
 * 检查生成的页面是否满足本系列的结构约束：
 *   1. 正文里不残留源稿的 §编号，也不出现「本章 / 章级 / 第 N 章」的旧称呼
 *   2. 标题与正文里没有 undefined / null
 *   3. 侧栏目录条目数 = 页面里带 id 的 h2/h3 数
 *   4. 开头的引言块存在
 *   5. 业务流程固定四段且最后一段是总结；功能逻辑与参考资料各自固定五段结构
 *   6. 正文末尾有 CTA 提问；列表数量受控（无序列表至多 2 组）
 *   7. 每篇有 4–8 张图示（Mermaid 或 SVG 插图）
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const nos = process.argv.slice(2);
const targets = nos.length ? nos : series.CHAPTERS.map((c) => c.no);
const MODULE_H2 = ['模块边界与接口契约', '数据模型与存储选型', '核心处理链路与算法实现', '状态、可靠性与降级', '性能、容量与工程取舍'];
const REF_H2 = ['定义、来源与适用边界', '核心模型与结构拆解', '关键条目速查', '与 AISOC 的映射关系', '局限、版本与常见误用'];
/* 架构综述是全系列唯一按「总-分-总」展开的篇章：十三章覆盖六层、
   十个模块、三条链路、治理与演进，小节标题沿用原稿一字未改。 */
const ARCH_H2 = [
  '总体架构与设计原则', '架构分层与模块划分', '核心业务链路与运行机制', 'Agent 协作与任务编排',
  '数据模型与存储架构', '接口契约与服务协同', '安全治理与执行控制', '可靠性与故障降级',
  '性能、容量与服务目标', '技术选型与组件架构', '可观测性与效果评估', '架构演进与实施路径', '总结',
];

let bad = 0;
targets.forEach((no) => {
  const chapter = series.byNo[no];
  if (!chapter) throw new Error('没有这一篇：' + no);
  const file = path.join(ROOT, series.dateOf(no).replace(/-/g, '/'), series.slugOf(no), 'index.html');
  if (!fs.existsSync(file)) {
    console.log('— ' + no + ' 尚未生成');
    bad++;
    return;
  }
  const src = fs.readFileSync(file, 'utf8');
  const bodyStart = src.indexOf('<div class="post-body');
  const bodyEnd = src.indexOf('<aside class="article-toc-aside">');
  const body = src.slice(bodyStart, bodyEnd);

  const problems = [];

  const stale = [...new Set((body.match(/§\d+(?:\.\d+)*/g) || []))];
  if (stale.length) problems.push('残留源稿编号：' + stale.join(' '));
  const oldTerms = [...new Set((body.match(/本章|章级|下一篇[^<]{0,4}章|第\s*\d+\s*章/g) || []))];
  if (oldTerms.length) problems.push('正文里出现旧称呼：' + oldTerms.join(' '));

  if (/>\s*(undefined|null|NaN)\s*</.test(body)) problems.push('正文里有空的标题或面板');
  /* 示例代码里的 null 是 JSON 的合法取值，别把它当成没填上的占位符 */
  const bodyNoCode = body.replace(/<pre[\s\S]*?<\/pre>/g, '');
  if (/\b(undefined|null)\b/.test(bodyNoCode.replace(/[a-z-]*(?:\.js|\.css)[^"'\s]*/g, '')))
    problems.push('正文里出现 undefined / null');

  const tocCount = (src.match(/class="reading-toc-link /g) || []).length;
  const headingCount = [...body.matchAll(/<h([23])\b([^>]*)>/g)].filter(
    (m) => /\bid="([^"]+)"/.test(m[2]) && !m[2].includes('data-toc-skip')
  ).length;
  if (tocCount !== headingCount)
    problems.push('目录 ' + tocCount + ' 条 ≠ 带 id 的 h2/h3 ' + headingCount + ' 个');

  if (!body.includes('<div class="oc-lead">')) problems.push('缺少开头的引言块（.oc-lead）');

  const h2s = [...body.matchAll(/<h2 id="seg-(\d+)">([^<]+)<\/h2>/g)].map((m) => ({ id: +m[1], text: m[2] }));
  const isModule = /^02-/.test(chapter.source);
  const isReference = /^03-/.test(chapter.source);
  const isArch = chapter.source === '02-00-arch-overview';
  if (isArch) {
    const titles = h2s.map((h) => h.text.replace(/^\d+\.\s*/, ''));
    if (h2s.length !== ARCH_H2.length)
      problems.push('h2 章数是 ' + h2s.length + '，架构综述应为 ' + ARCH_H2.length);
    ARCH_H2.forEach((want, i) => {
      if (titles[i] !== want) problems.push('第 ' + (i + 1) + ' 章应为「' + want + '」，实际是「' + (titles[i] || '缺失') + '」');
    });
  } else if (isModule || isReference) {
    const expected = isModule ? MODULE_H2 : REF_H2;
    const kind = isModule ? '功能逻辑' : '参考资料';
    const titles = h2s.map((h) => h.text.replace(/^\d+\.\s*/, ''));
    if (h2s.length !== 5) problems.push('h2 段数是 ' + h2s.length + '，' + kind + '应为 5');
    expected.forEach((want, i) => {
      if (titles[i] !== want) problems.push('第 ' + (i + 1) + ' 段应为「' + want + '」，实际是「' + (titles[i] || '缺失') + '」');
    });
  } else {
    if (h2s.length !== 4) problems.push('h2 段数是 ' + h2s.length + '，应为 4（痛点 / 机制 / 落地 / 总结）');
    if (h2s.length && !/总结|结语/.test(h2s[h2s.length - 1].text))
      problems.push('最后一段标题不是总结：' + h2s[h2s.length - 1].text);
  }
  const tail = body.slice(-2000);
  if (!/<blockquote>[\s\S]*？[\s\S]*<\/blockquote>/.test(tail))
    problems.push('结尾 2000 字符内缺少带问号的 CTA 引用块');

  const ulCount = (body.match(/<ul>/g) || []).length;
  if (ulCount > 2) problems.push('无序列表 ' + ulCount + ' 组，超过 2 组（改用段落或表格）');

  const mermaidCount = (body.match(/<div class="mermaid">/g) || []).length;
  const svgCount = (body.match(/<figure class="oc-figure(?: |")/g) || []).length;
  const figCount = mermaidCount + svgCount;
  /* 架构综述一章一图，图示数量比其它篇章多：总述部分就要分层结构图与主链流程图 */
  const figMin = isArch ? 12 : 4;
  const figMax = isArch ? 16 : 8;
  if (figCount < figMin) problems.push('图示 ' + figCount + ' 张，少于 ' + figMin + ' 张');
  if (figCount > figMax) problems.push('图示 ' + figCount + ' 张，超过 ' + figMax + ' 张');

  if (problems.length) {
    bad++;
    console.log('✗ ' + no + ' ' + chapter.title);
    problems.forEach((p) => console.log('  · ' + p));
  } else {
    console.log(
      '✓ ' + no + ' ' + chapter.title + ' · 目录 ' + tocCount + ' 条 · 段落 ' + h2s.length +
        ' · 正文 ' + body.length + ' 字符 · 图示 ' + figCount + ' 张 · 列表组 ' + ulCount
    );
  }
});
if (bad) process.exitCode = 1;

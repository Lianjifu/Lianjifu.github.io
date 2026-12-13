'use strict';
/* 正文体检：AI 味表达、同篇重复、章首同构、跨篇重复。
 *
 * 用法：
 *   node scripts/deepseek-harness/audit-prose.cjs            汇总
 *   node scripts/deepseek-harness/audit-prose.cjs 07 08      指定篇目，打印细节
 *   node scripts/deepseek-harness/audit-prose.cjs --all      逐篇打印细节
 *
 * 判据来自 docs/deepseek-harness-writing-spec.md：
 *   1. 不许把同一件事在多个章节里换说法再说一遍
 *   2. 不用 AI 味的套话与连接词
 *   3. 章节开头不要同构
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const showAll = args.includes('--all');
const picked = args.filter((a) => !a.startsWith('--'));
const list = picked.length ? picked : series.CHAPTERS.map((c) => c.no);

/* ---------- 一、AI 味表达 ---------- */
const TELLS = [
  [/值得注意的是/g, '转折套话', '直接说结论'],
  [/需要强调的是|必须强调的是|尤其需要指出/g, '强调套话', '删掉'],
  [/换句话说|换而言之|也就是说/g, '复述套话', '前后留一句'],
  [/简单来说|简而言之|一言以蔽之/g, '概括套话', '直接给那句话'],
  [/总而言之|综上所述|总的来说/g, '收尾套话', '删掉'],
  [/本质上(是|就是)/g, '本质套话', '直接说它是什么'],
  [/在这个意义上|从这个意义上讲|在某种意义上/g, '限定套话', '多数可直接删'],
  [/不仅(仅)?(是)?[^。]{0,30}(而且|更是|还)/g, '递进套话', '拆成两句'],
  [/这正是[^。]{0,30}的原因/g, '解释套话', '把因果写清楚'],
  [/让我们|我们来看|我们可以看到/g, '代入套话', '删掉主语'],
  [/首先[^。]{0,40}其次|首先[^。]{0,60}然后/g, '列举套话', '用结构代替'],
  [/值得(一提|关注)的是/g, '提示套话', '删掉'],
  [/不得不说|毋庸置疑|毫无疑问/g, '判断套话', '删掉'],
  [/这一(小节|节|章|篇)(将|会|要)(讲|介绍|说明|讨论)/g, '自指套话', '直接讲'],
  [/在本(小节|节|章)中/g, '自指套话', '直接讲'],
  [/赋能|抓手|闭环打通|拉通|对齐颗粒度|沉淀为能力/g, '空词', '换成具体动作'],
  [/助力|助推|赋予[^。]{0,10}能力/g, '空词', '换成具体动作'],
  [/全方位|一站式|端到端地|深层次地|系统性地/g, '程度副词堆叠', '删掉副词'],
  [/不仅仅是[^。]{0,20}而是/g, '对仗套话', '改成直陈'],
  [/既[^。]{0,15}又[^。]{0,15}[，。]/g, '对仗套话', '拆成两句'],
  [/不难发现|可以看出|由此可见/g, '推论套话', '直接给结论'],
  [/至关重要|尤为关键|尤为重要/g, '评价套话', '说清为什么重要'],
  [/层层递进|层层深入|一环扣一环/g, '结构自评', '不要评价自己的结构'],
  [/深度(探讨|解析)|全面(剖析|解读)|系统(剖析|解读)/g, '空词', '删掉'],
  [/众所周知|不言而喻/g, '前提套话', '删掉'],
  [/深入(理解|分析|探讨)/g, '空词', '说清做了什么'],
  [/最值得学的地方|最贵的地方/g, '评价套话', '把判断落到机制与代价'],
  [/这一层做的就[两三]/g, '结构自评', '删掉'],
  [/值得停一下|停一下/g, '提示套话', '删掉'],
  [/(?:^|[。！？\n])\s*(一句话|说到底|归根结底)[，,]/g, '概括套话', '直接给那句话'],
];

/* ---------- 二、重复 ---------- */
function sentences(text) {
  return text
    .split(/[。！？\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 18 && !/^[-*]\s*\[/.test(s) && !/^!?\[/.test(s));
}

function grams(s) {
  /* 行内代码多半是路径引用（`packages/...:123`），骨架一样但内容不同，
     留着会让「X 在 `路径`：」这种句子互相判成重复 */
  const t = s.replace(/`[^`]*`/g, '').replace(/[\s，、；：（）「」『』—·*`|#>=-]/g, '');
  const g = new Set();
  for (let i = 0; i + 3 <= t.length; i++) g.add(t.slice(i, i + 3));
  return g;
}

function jaccard(a, b) {
  let inter = 0;
  a.forEach((x) => {
    if (b.has(x)) inter++;
  });
  return a.size + b.size - inter === 0 ? 0 : inter / (a.size + b.size - inter);
}

/* ---------- 三、章首同构 ---------- */
const OPENERS = [
  [/^这一(章|节)(讲|要|是)/, '「这一章讲/要…」'],
  [/^本(章|节)(讲|要|是)/, '「本章讲/要…」'],
  [/^这里(的|要说的是)/, '「这里…」'],
  [/^要理解[^，。]{0,20}，/, '「要理解 X，…」'],
  [/^问题在于/, '「问题在于…」'],
  [/^答案是/, '「答案是…」'],
  [/^(一句话|说到底|归根结底)/, '「一句话/说到底…」'],
  [/^之所以/, '「之所以…」'],
  [/^先说/, '「先说…」'],
];

/* ---------- 读取 ---------- */
function readSource(c) {
  const f = path.join(ROOT, 'docs/deepseek-harness-source', c.source + '.md');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
}

/* 切章：按 ## 切 */
function sectionsOf(text) {
  const lines = text.split('\n');
  const out = [];
  let cur = { no: '导语', title: '导语', lines: [] };
  let inCode = false;
  for (const l of lines) {
    if (/^```/.test(l)) inCode = !inCode;
    if (!inCode) {
      const m = l.match(/^##\s+(.+?)\s*$/);
      if (m) {
        out.push(cur);
        cur = { no: m[1], title: m[1], lines: [] };
        continue;
      }
    }
    cur.lines.push(l);
  }
  out.push(cur);
  return out.filter((s) => s.lines.join('').trim().length > 0);
}

function proseOnly(text) {
  let inCode = false;
  let depth = 0; /* 原样保留的 HTML 块（交互台）内部不计正文 */
  return text
    .split('\n')
    .filter((l) => {
      if (/^```/.test(l)) {
        inCode = !inCode;
        return false;
      }
      if (inCode) return false;
      const t = l.trim();
      depth += (l.match(/<div\b/g) || []).length;
      depth -= (l.match(/<\/div>/g) || []).length;
      if (depth > 0) return false;
      if (t.startsWith('|') || t.startsWith('#') || t.startsWith('![')) return false;
      return true;
    })
    .join('\n');
}

/* ---------- 体检 ---------- */
const totals = { tells: 0, dup: 0, opener: 0 };
const rows = [];

list.forEach((no) => {
  const c = series.byNo[no];
  if (!c) return;
  const text = readSource(c);
  if (!text) return;
  const secs = sectionsOf(text);
  const findings = [];

  /* 1. AI 味 */
  const tellHits = [];
  TELLS.forEach(([re, kind, advice]) => {
    const g = new RegExp(re.source, 'g');
    let m;
    while ((m = g.exec(text))) {
      const at = text.slice(0, m.index).split('\n').length;
      tellHits.push({ line: at, phrase: m[0], kind, advice });
    }
  });

  /* 2. 同篇重复：跨章两两比较 */
  const bySec = secs.map((s) => ({
    no: s.no,
    title: s.title,
    sents: sentences(proseOnly(s.lines.join('\n'))).map((t) => ({ text: t, g: grams(t) })),
  }));
  const dup = [];
  for (let i = 0; i < bySec.length; i++) {
    for (let j = i + 1; j < bySec.length; j++) {
      bySec[i].sents.forEach((a) => {
        bySec[j].sents.forEach((b) => {
          const sim = jaccard(a.g, b.g);
          if (sim >= 0.45) {
            dup.push({ a: bySec[i].no, b: bySec[j].no, sim: +sim.toFixed(2), sa: a.text, sb: b.text });
          }
        });
      });
    }
  }

  /* 3. 章首同构 */
  const openers = [];
  const seen = {};
  secs.forEach((s) => {
    const first = proseOnly(s.lines.join('\n'))
      .split('\n')
      .map((x) => x.trim())
      .find((x) => x.length > 0);
    if (!first) return;
    OPENERS.forEach(([re, label]) => {
      if (re.test(first)) {
        openers.push({ no: s.no, label, text: first.slice(0, 40) });
        seen[label] = (seen[label] || 0) + 1;
      }
    });
  });
  const openerBad = Object.entries(seen)
    .filter(([, n]) => n >= 3)
    .map(([label, n]) => ({ label, n }));

  totals.tells += tellHits.length;
  totals.dup += dup.length;
  totals.opener += openerBad.length;

  rows.push({ no, title: c.title, tellHits, dup, openers, openerBad });
});

/* ---------- 输出 ---------- */
if (showAll || picked.length) {
  rows.forEach((r) => {
    if (!r.tellHits.length && !r.dup.length && !r.openerBad.length) {
      console.log('✓ ' + r.no + ' ' + r.title + ' · 干净');
      return;
    }
    console.log('\n=== ' + r.no + ' ' + r.title + ' ===');
    if (r.tellHits.length) {
      const byKind = {};
      r.tellHits.forEach((h) => {
        byKind[h.phrase] = (byKind[h.phrase] || 0) + 1;
      });
      console.log(
        '  AI 味 ' +
          r.tellHits.length +
          ' 处：' +
          Object.entries(byKind)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([p, n]) => p + '×' + n)
            .join('、')
      );
      r.tellHits.slice(0, 4).forEach((h) => console.log('    L' + h.line + ' 「' + h.phrase + '」 ' + h.advice));
    }
    if (r.dup.length) {
      console.log('  同篇重复 ' + r.dup.length + ' 对（相似度 ≥ 0.45）');
      r.dup.slice(0, 3).forEach((d) =>
        console.log(
          '    ' + d.a + ' ↔ ' + d.b + ' (' + d.sim + ')\n      A: ' + d.sa.slice(0, 60) + '\n      B: ' + d.sb.slice(0, 60)
        )
      );
    }
    if (r.openerBad.length) {
      console.log('  章首同构：' + r.openerBad.map((o) => o.label + '×' + o.n).join('、'));
    }
  });
} else {
  console.log('篇号  标题                              AI味  重复对  章首同构');
  rows.forEach((r) => {
    const w = r.title.length - r.title.replace(/[^\x00-\xff]/g, '').length;
    console.log(
      r.no + '  ' + r.title.slice(0, 20).padEnd(22 - w) + String(r.tellHits.length).padStart(4) + String(r.dup.length).padStart(7) + String(r.openerBad.length).padStart(9)
    );
  });
}

/* ---------- 跨篇重复 ---------- */
{
  const all = [];
  rows.forEach((r) => {
    const c = series.byNo[r.no];
    const text = readSource(c);
    if (!text) return;
    sentences(proseOnly(text)).forEach((t) => {
      /* 篇末预告是设计（「下一篇转到 X：……」），跨篇与下一篇首句重样不算重复 */
      if (/^下一篇(转到|讲|说)/.test(t)) return;
      all.push({ no: r.no, text: t, g: grams(t) });
    });
  });
  const cross = [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      if (all[i].no === all[j].no) continue;
      const sim = jaccard(all[i].g, all[j].g);
      if (sim >= 0.7) cross.push({ a: all[i], b: all[j], sim: +sim.toFixed(2) });
    }
  }
  if (cross.length) {
    console.log('\n跨篇重复 ' + cross.length + ' 对（相似度 ≥ 0.7）：');
    cross.slice(0, 10).forEach((c) =>
      console.log('  ' + c.a.no + ' ↔ ' + c.b.no + ' (' + c.sim + ')\n    A: ' + c.a.text.slice(0, 60) + '\n    B: ' + c.b.text.slice(0, 60))
    );
  } else {
    console.log('\n跨篇重复：0 对');
  }
}

console.log(
  '\n合计：AI 味 ' + totals.tells + ' 处 · 同篇重复 ' + totals.dup + ' 对 · 章首同构 ' + totals.opener + ' 处'
);

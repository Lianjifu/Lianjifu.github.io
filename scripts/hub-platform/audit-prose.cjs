'use strict';
/* 正文体检：AI 味表达、同篇重复、小节开头的同构句。
 *
 * 用法：
 *   node scripts/hub-platform/audit-prose.cjs            全系列汇总
 *   node scripts/hub-platform/audit-prose.cjs 01 05      指定篇目，打印细节
 *   node scripts/hub-platform/audit-prose.cjs --all      全系列逐篇打印细节
 *
 * 判据来自写作规范（scripts/hub-platform/README.md「写作要求」）：
 *   1. 小节之间要递进，不许把同一件事在多个小节里换说法再说一遍
 *   2. 不用 AI 味的套话与连接词
 *   3. 小节开头不要同构
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const showAll = args.includes('--all');
const list = args.filter((a) => !a.startsWith('--')).length
  ? args.filter((a) => !a.startsWith('--'))
  : series.CHAPTERS.map((c) => c.no);

/* ---------- 一、AI 味表达 ---------- */
/* 每条：正则 + 为什么算 AI 味 + 建议改法 */
const TELLS = [
  [/值得注意的是/g, '转折套话', '直接说结论，不要预告「值得注意」'],
  [/需要强调的是|必须强调的是|尤其需要指出/g, '强调套话', '删掉，结论本身够重就不需要强调'],
  [/换句话说|换而言之|也就是说/g, '复述套话', '前后两句留一句，另一句删掉'],
  [/简单来说|简而言之|一言以蔽之/g, '概括套话', '直接给那句话'],
  [/总而言之|综上所述|总的来说/g, '收尾套话', '删掉，让结论自己收'],
  [/本质上(是|就是)/g, '本质套话', '直接说它是什么'],
  [/在这个意义上|从这个意义上讲|在某种意义上/g, '限定套话', '多数情况可直接删'],
  [/不仅(仅)?(是)?[^。]{0,30}(而且|更是|还)/g, '递进套话', '拆成两句陈述'],
  [/这正是[^。]{0,30}的原因/g, '解释套话', '把因果写清楚，不要用「这正是…」'],
  [/让我们|我们来看|我们可以看到/g, '代入套话', '删掉主语，直接陈述'],
  [/首先[^。]{0,40}其次|首先[^。]{0,60}然后/g, '列举套话', '用结构或表格代替「首先/其次」'],
  [/值得(一提|关注)的是/g, '提示套话', '删掉'],
  [/不得不说|毋庸置疑|毫无疑问/g, '判断套话', '删掉'],
  [/这一(小节|节|章|篇)(将|会|要)(讲|介绍|说明|讨论)/g, '自指套话', '直接讲，不要宣布要讲什么'],
  [/在本(小节|节|章)中/g, '自指套话', '直接讲'],
  [/赋能|抓手|闭环打通|拉通|对齐颗粒度|沉淀为能力/g, '空词', '换成具体动作'],
  [/助力|助推|赋予[^。]{0,10}能力/g, '空词', '换成具体动作'],
  [/全方位|一站式|端到端地|深层次地|系统性地/g, '程度副词堆叠', '删掉副词，说做了什么'],
  [/不仅仅是[^。]{0,20}而是/g, '对仗套话', '改成直陈'],
  [/既[^。]{0,15}又[^。]{0,15}[，。]/g, '对仗套话', '拆成两句，或只留一侧'],
  [/不难发现|可以看出|由此可见/g, '推论套话', '删掉，直接给结论'],
  [/至关重要|尤为关键|尤为重要/g, '评价套话', '说清为什么重要，而不是评价它重要'],
  [/层层递进|层层深入|一环扣一环/g, '结构自评', '不要评价自己的结构'],
];

/* ---------- 二、同篇重复 ---------- */
/* 按句切分，取字符 3-gram 集合，相似度 ≥ 0.55 视为「换说法再说一遍」 */
function sentences(text) {
  return text
    .split(/[。！？\n]/)
    .map((s) => s.trim())
    /* 导航条目是骨架（链接 + 一句话定位），跨篇重复是设计，不算雷同 */
    .filter((s) => s.length >= 18 && !/^[-*]\s*\[/.test(s));
}

function grams(s) {
  const t = s.replace(/[\s，、；：（）「」『』—·*`|#>-]/g, '');
  const g = new Set();
  for (let i = 0; i + 3 <= t.length; i++) g.add(t.slice(i, i + 3));
  return g;
}

function jaccard(a, b) {
  let inter = 0;
  a.forEach((x) => {
    if (b.has(x)) inter++;
  });
  return inter / (a.size + b.size - inter);
}

/* ---------- 三、小节开头的同构 ---------- */
const OPENERS = [
  [/^这一(小节|节)(讲|要|是)/, '「这一节讲/要…」'],
  [/^本(小节|节)(讲|要|是)/, '「本小节讲/要…」'],
  [/^这里的(核心|关键|问题|重点)/, '「这里的核心是…」'],
  [/^要理解[^，。]{0,20}，/g, '「要理解 X，…」'],
  [/^问题在于/, '「问题在于…」'],
  [/^答案是/, '「答案是…」'],
  [/^(一句话|说到底|归根结底)/, '「一句话/说到底…」'],
  [/^之所以/, '「之所以…」'],
];

/* ---------- 三之二、段落开头句式的同构 ----------
 * 机器抓不到的那层 AI 味：同一篇里反复用同一种句式起头（「判断：…」「一句话：…」）。
 * 一次两次是自然的，同一种超过三次就是套路。 */
const PREFIXES = [
  [/^判断[：:]/, '「判断：…」起头'],
  [/^一句话[：:]/, '「一句话：…」起头'],
  [/^结论[是为：:]/, '「结论是…」起头'],
  [/^本质上/, '「本质上…」起头'],
  [/^说到底/, '「说到底…」起头'],
  [/^本质上就是/, '「本质上就是…」起头'],
];

/* ---------- 读取 ---------- */
function readSource(c) {
  const f = path.join(ROOT, 'docs/hub-platform-source', c.source + '.md');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
}

/* 切小节：按 ### 切，保留小节号与标题 */
function sectionsOf(text) {
  const lines = text.split('\n');
  const out = [];
  let cur = { no: '导语', title: '导语', lines: [] };
  let inCode = false;
  for (const l of lines) {
    if (/^```/.test(l)) inCode = !inCode;
    if (!inCode) {
      const m = l.match(/^###\s+(\d+\.\d+)\s+(.+)$/);
      if (m) {
        out.push(cur);
        cur = { no: m[1], title: m[2].trim(), lines: [] };
        continue;
      }
    }
    cur.lines.push(l);
  }
  out.push(cur);
  return out.filter((s) => s.lines.join('').trim().length > 0);
}

/* 正文（去掉代码块、表格行） */
function proseOnly(text) {
  let inCode = false;
  return text
    .split('\n')
    .filter((l) => {
      if (/^```/.test(l)) {
        inCode = !inCode;
        return false;
      }
      if (inCode) return false;
      const t = l.trim();
      return !t.startsWith('|') && !t.startsWith('#');
    })
    .join('\n');
}

/* ---------- 体检 ---------- */
let totals = { tells: 0, dup: 0, opener: 0, prefix: 0 };
const rows = [];

list.forEach((no) => {
  const c = series.byNo[no];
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

  /* 2. 同篇重复：跨小节两两比较 */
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

  /* 3. 小节开头同构 */
  const openers = [];
  const seen = {};
  secs.forEach((s) => {
    const first = proseOnly(s.lines.join('\n')).split('\n').map((x) => x.trim()).find((x) => x.length > 0);
    if (!first) return;
    OPENERS.forEach(([re, label]) => {
      if (re.test(first)) {
        openers.push({ no: s.no, label, text: first.slice(0, 40) });
        seen[label] = (seen[label] || 0) + 1;
      }
    });
  });
  /* 同一种开头在这一篇里出现三次以上，算同构 */
  const openerBad = Object.entries(seen)
    .filter(([, n]) => n >= 3)
    .map(([label, n]) => ({ label, n }));

  /* 3b. 段落开头句式的同构：同一篇里同一种起头超过三次 */
  const prefixSeen = {};
  proseOnly(text)
    .split('\n')
    .map((x) => x.trim())
    .filter((x) => x.length > 0)
    .forEach((line) => {
      PREFIXES.forEach(([re, label]) => {
        if (re.test(line)) prefixSeen[label] = (prefixSeen[label] || 0) + 1;
      });
    });
  const prefixBad = Object.entries(prefixSeen)
    .filter(([, n]) => n >= 3)
    .map(([label, n]) => ({ label, n }));

  totals.tells += tellHits.length;
  totals.dup += dup.length;
  totals.opener += openerBad.length;
  totals.prefix += prefixBad.length;

  rows.push({ no, title: c.title, tellHits, dup, openers, openerBad, prefixBad });
});

/* ---------- 输出 ---------- */
function pct(n) {
  return n ? String(n) : '·';
}

if (showAll || args.filter((a) => !a.startsWith('--')).length) {
  rows.forEach((r) => {
    if (!r.tellHits.length && !r.dup.length && !r.openerBad.length && !r.prefixBad.length) {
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
      console.log('  同篇重复 ' + r.dup.length + ' 对（相似度 ≥ 0.55）');
      r.dup.slice(0, 3).forEach((d) =>
        console.log(
          '    ' + d.a + ' ↔ ' + d.b + ' (' + d.sim + ')\n      A: ' + d.sa.slice(0, 60) + '\n      B: ' + d.sb.slice(0, 60)
        )
      );
    }
    if (r.openerBad.length) {
      console.log('  小节开头同构：' + r.openerBad.map((o) => o.label + '×' + o.n).join('、'));
    }
    if (r.prefixBad.length) {
      console.log('  段落起头同构：' + r.prefixBad.map((o) => o.label + '×' + o.n).join('、'));
    }
  });
} else {
  console.log('篇号  标题                                     AI味  重复对  开头同构  起头同构');
  rows.forEach((r) => {
    console.log(
      r.no +
        '  ' +
        r.title.slice(0, 22).padEnd(24 - (r.title.length - r.title.replace(/[^\x00-\xff]/g, ' ').length) / 2) +
        String(r.tellHits.length).padStart(5) +
        String(r.dup.length).padStart(7) +
        String(r.openerBad.length).padStart(8) +
        String(r.prefixBad.length).padStart(9)
    );
  });
}

/* ---------- 四、跨篇重复 ---------- */
{
  const all = [];
  rows.forEach((r) => {
    const c = series.byNo[r.no];
    const text = readSource(c);
    if (!text) return;
    sentences(proseOnly(text)).forEach((t) => all.push({ no: r.no, text: t, g: grams(t) }));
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
  '\n合计：AI 味 ' +
    totals.tells +
    ' 处 · 同篇重复 ' +
    totals.dup +
    ' 对 · 开头同构 ' +
    totals.opener +
    ' 处 · 段落起头同构 ' +
    totals.prefix +
    ' 处'
);

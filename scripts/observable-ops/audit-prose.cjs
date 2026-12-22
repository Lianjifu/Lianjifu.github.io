'use strict';
/* 正文体检：AI 味表达、同篇重复、段首同构、跨篇重复。
 *
 * 用法：
 *   node scripts/observable-ops/audit-prose.cjs              汇总
 *   node scripts/observable-ops/audit-prose.cjs 07 08        指定篇目，打印细节
 *   node scripts/observable-ops/audit-prose.cjs --all        逐篇打印细节
 *
 * 判据来自 docs/observable-ops-writing-spec.md。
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
  [/正如前文所述|接下来我们看|我们先来看|下面进入|下面来看/g, '导航套话', '删掉'],
  [/赋能|无缝|颠覆|画卷|智能革命|新篇章|组合拳|护城河|里程碑/g, '空词', '换成具体动作'],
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
  [/本(小节|节|章|篇)(将|会|要)/g, '自指套话', '直接讲'],
  [/在本(小节|节|章|篇)中/g, '自指套话', '直接讲'],
  [/读到这里/g, '自指套话', '删掉'],
  [/赋能|抓手|闭环打通|拉通|对齐颗粒度|沉淀为能力/g, '空词', '换成具体动作'],
  [/助力|助推|赋予[^。]{0,10}能力/g, '空词', '换成具体动作'],
  [/全方位|一站式|端到端地|深层次地|系统性地/g, '程度副词堆叠', '删掉副词'],
  [/不仅仅是[^。]{0,20}而是/g, '对仗套话', '改成直陈'],
  [/不仅[^。]{0,15}更是/g, '对仗套话', '改成直陈'],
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
  [/无缝|颠覆|重塑|画卷|智能革命|新篇章|里程碑|护城河|组合拳/g, '空词', '换成具体动作'],
  [/正如前文所述|如前所述|接下来我们看|接下来看|我们先来看/g, '导航套话', '删掉'],
  [/随着[^。]{0,12}的发展/g, '背景套话', '直接说事'],
  [/本章|章级|第\s*\d+\s*章/g, '旧称呼', '改成「篇」或直接说事'],
];

/* ---------- 二、重复 ---------- */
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
      if (t.startsWith('|') || t.startsWith('![')) return false;
      // 标题是小节标签，不是正文句子：跨篇近重复、同篇重复都不该拿标题比
      if (/^#{1,6}\s+/.test(t)) return false;
      return true;
    })
    .join('\n');
}

function sentences(text) {
  return text
    .split(/[。！？\n]/)
    .map((s) => s.replace(/[#>*`_]/g, '').trim())
    .filter((s) => s.length >= 16);
}

function grams(s) {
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

/* ---------- 三、段首同构 ---------- */
const OPENERS = [
  [/^这一(篇|节|段)(讲|要|是|按)/, '「这一篇讲/按…」'],
  [/^本(篇|节)(讲|要|是)/, '「本篇讲/要…」'],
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
  const f = path.join(ROOT, 'docs/observable-ops-source', c.source + '.md');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
}

function sectionsOf(text) {
  const lines = text.split('\n');
  const out = [];
  let cur = { title: '引言', lines: [] };
  let inCode = false;
  for (const l of lines) {
    if (/^```/.test(l)) inCode = !inCode;
    if (!inCode) {
      const m = l.match(/^##\s+(.+?)\s*$/);
      if (m) {
        out.push(cur);
        cur = { title: m[1], lines: [] };
        continue;
      }
    }
    cur.lines.push(l);
  }
  out.push(cur);
  return out.filter((s) => s.lines.join('').trim().length > 0);
}

/* ---------- 体检 ---------- */
const rows = [];
const sentenceMap = new Map();
const allSources = list.map((no) => series.byNo[no]).filter(Boolean);
allSources.forEach((c) => {
  const text = readSource(c);
  if (!text) return;
  sentences(proseOnly(text)).forEach((s) => {
    const key = s.replace(/\s/g, '');
    if (!sentenceMap.has(key)) sentenceMap.set(key, []);
    sentenceMap.get(key).push(c.no);
  });
});

list.forEach((no) => {
  const c = series.byNo[no];
  if (!c) return;
  const text = readSource(c);
  if (!text) return;
  const prose = proseOnly(text);
  const findings = [];

  /* 1. AI 味 */
  const tellHits = [];
  TELLS.forEach(([re, kind, advice]) => {
    const g = new RegExp(re.source, 'g');
    const m = prose.match(g);
    if (m) tellHits.push({ kind, advice, text: [...new Set(m)].join(' / '), n: m.length });
  });
  if (tellHits.length) {
    findings.push(
      'AI 味 ' + tellHits.reduce((n, x) => n + x.n, 0) + ' 处：' +
        tellHits.map((x) => x.kind + '「' + x.text + '」').join('；')
    );
  }

  /* 2. 同篇重复句 */
  const seen = new Map();
  const dupWithin = [];
  sentences(prose).forEach((s) => {
    const k = s.replace(/\s/g, '');
    if (seen.has(k)) dupWithin.push(k);
    seen.set(k, 1);
  });
  if (dupWithin.length) findings.push('同篇重复句 ' + dupWithin.length + ' 处：' + dupWithin[0].slice(0, 36));

  /* 3. 跨篇重复句与近重复 */
  const crossDup = [];
  const crossNear = [];
  const mine = sentences(prose);
  for (const s of mine) {
    const k = s.replace(/\s/g, '');
    const where = sentenceMap.get(k) || [];
    if (where.some((x) => x !== no)) crossDup.push(k);
  }
  const otherGrams = [];
  allSources.forEach((o) => {
    if (o.no === no) return;
    const t = readSource(o);
    if (!t) return;
    sentences(proseOnly(t)).forEach((s) => otherGrams.push({ no: o.no, s, g: grams(s) }));
  });
  mine.forEach((s) => {
    if (s.length < 20) return;
    const g = grams(s);
    if (g.size < 8) return;
    otherGrams.forEach((o) => {
      const j = jaccard(g, o.g);
      if (j >= 0.62) crossNear.push({ j, s, o });
    });
  });
  crossNear.sort((a, b) => b.j - a.j);
  if (crossDup.length) findings.push('跨篇完全重复句 ' + crossDup.length + ' 处：' + crossDup[0].slice(0, 36));
  if (crossNear.length)
    findings.push(
      '跨篇近重复 ' + crossNear.length + ' 处（最高 ' + crossNear[0].j.toFixed(2) + '）：' +
        crossNear[0].s.slice(0, 30) + ' ↔ ' + crossNear[0].o.s.slice(0, 30)
    );

  /* 4. 段首同构 */
  const secs = sectionsOf(text);
  const badOpeners = [];
  secs.forEach((sec) => {
    const h3idx = sec.lines.findIndex((l) => /^###\s+/.test(l));
    const chunks = [];
    let cur = [];
    let inCode = false;
    sec.lines.forEach((l) => {
      if (/^```/.test(l)) inCode = !inCode;
      if (/^#{3,4}\s+/.test(l) && !inCode) {
        if (cur.length) chunks.push(cur.join(' '));
        cur = [];
        return;
      }
      if (!inCode && l.trim() && !l.trim().startsWith('|') && !l.trim().startsWith('>')) cur.push(l.trim());
      else if (cur.length) {
        chunks.push(cur.join(' '));
        cur = [];
      }
    });
    if (cur.length) chunks.push(cur.join(' '));
    chunks.forEach((p) => {
      OPENERS.forEach(([re, kind]) => {
        if (re.test(p)) badOpeners.push(kind);
      });
    });
  });
  if (badOpeners.length) findings.push('段首同构 ' + badOpeners.length + ' 处：' + [...new Set(badOpeners)].join(' '));

  if (findings.length || showAll) {
    rows.push({ no, title: c.title, findings, tells: tellHits });
  }
});

if (rows.length) {
  console.log('体检明细：');
  rows.forEach((r) => {
    console.log('  ' + (r.findings.length ? '✗ ' : '✓ ') + r.no + ' ' + r.title);
    r.findings.forEach((f) => console.log('    · ' + f));
  });
  const bad = rows.filter((r) => r.findings.length);
  if (bad.length) {
    console.log('\n共 ' + bad.length + ' 篇有发现。');
    process.exitCode = 1;
  } else {
    console.log('\n✓ 正文体检：' + list.length + ' 篇，AI 味、同篇重复、跨篇重复、段首同构全部为 0');
  }
} else {
  console.log('✓ 正文体检：' + list.length + ' 篇，AI 味、同篇重复、跨篇重复、段首同构全部为 0');
}

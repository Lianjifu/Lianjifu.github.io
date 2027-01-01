'use strict';
/* 正文体检：AI 味表达、同篇重复、小节开头的同构句、跨篇重复。
 *
 * 用法：
 *   node scripts/system-design/audit-prose.cjs            全系列汇总
 *   node scripts/system-design/audit-prose.cjs 41 42      指定篇目，打印细节
 *   node scripts/system-design/audit-prose.cjs agent-os-00  Agent OS 设计手记按显示号写键
 *   node scripts/system-design/audit-prose.cjs --all      全系列逐篇打印细节
 *
 * 判据与「企智搭」两个专题的 audit-prose.cjs 同一套：
 *   1. 小节之间要递进，不许把同一件事换个说法再说一遍
 *   2. 不用 AI 味的套话与连接词
 *   3. 小节开头不要同构
 *   4. 跨篇不要整句照抄
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'docs/system-design-source');

const args = process.argv.slice(2);
const showAll = args.includes('--all');
const picked = args.filter((a) => !a.startsWith('--'));

const list = picked.length ? picked : series.CHAPTERS.map((c) => c.no);

function resolve(no) {
  const c = series.byNo[no];
  return c ? { no, title: c.title, file: c.source } : null;
}

/* ---------- 一、AI 味表达 ---------- */
const TELLS = [
  [/值得注意的是/g, '转折套话', '直接说结论，不要预告「值得注意」'],
  [/需要强调的是|必须强调的是|尤其需要指出|不难强调/g, '强调套话', '删掉，结论本身够重就不需要强调'],
  [/换句话说|换而言之|也就是说/g, '复述套话', '前后两句留一句'],
  [/简单来说|简而言之|一言以蔽之/g, '概括套话', '直接给那句话'],
  [/总而言之|综上所述|总的来说/g, '收尾套话', '删掉，让结论自己收'],
  [/本质上(是|就是|在于)/g, '本质套话', '直接说它是什么'],
  [/在这个意义上|从这个意义上讲|在某种意义上/g, '限定套话', '多数情况可直接删'],
  [/不仅(仅)?(是)?[^。]{0,30}(而且|更是|还)/g, '递进套话', '拆成两句陈述'],
  [/这正是[^。]{0,30}的原因/g, '解释套话', '把因果写清楚'],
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
  [/在这一(节|章)(里|中)/g, '自指套话', '直接讲'],
];

/* ---------- 二、同篇重复 ---------- */
function sentences(text) {
  return text
    .split(/[。！？\n]/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length >= 18 &&
        !/^[-*]\s*\[/.test(s) &&
        /* 编号条目是标题：平行结构的两篇（如老八谬误与新八谬误）逐条同名是设计 */
        !/^\d+[.、]\s*/.test(s) &&
        /* 纯交叉引用不是散文 */
        !/^见\s*[^，。]{0,30}篇/.test(s) &&
        /* 图注末尾的句号会把 markdown 的链接尾巴切成一句，
         * 于是任意两张图的「](figs/x.svg)」被判成同一句话。
         * 链接尾巴不是散文，排除掉；图注正文仍参与比对。 */
        !/^\]\([^)]*\)$/.test(s) &&
        !/^!?\[[^\]]*\]\([^)]*\)$/.test(s)
    );
}

function grams(s) {
  const t = s.replace(/[\s，、；：（）「」『』—·*`|#>\-]/g, '');
  const g = new Set();
  for (let i = 0; i + 3 <= t.length; i++) g.add(t.slice(i, i + 3));
  return g;
}

function jaccard(a, b) {
  let inter = 0;
  a.forEach((x) => {
    if (b.has(x)) inter++;
  });
  return a.size + b.size - inter ? inter / (a.size + b.size - inter) : 0;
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

/* ---------- 读取与切分 ---------- */
function readSource(c) {
  const f = path.join(SRC, c.file + '.md');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
}

/* 切小节：按 ## 与 ### 两级标题切 */
function sectionsOf(text) {
  const lines = text.split('\n');
  const out = [];
  let cur = { no: '导语', title: '导读', lines: [] };
  let inCode = false;
  for (const l of lines) {
    if (/^```/.test(l)) inCode = !inCode;
    if (!inCode) {
      const h2 = l.match(/^##\s+(.+)$/);
      const h3 = l.match(/^###\s+(.+)$/);
      if (h2 || h3) {
        out.push(cur);
        const title = (h2 || h3)[1].trim();
        cur = { no: title.split(/\s+/)[0], title, lines: [] };
        continue;
      }
    }
    cur.lines.push(l);
  }
  out.push(cur);
  return out.filter((s) => s.lines.join('').trim().length > 0);
}

function proseOnly(text) {
  /* front matter 不是正文 */
  const body = text.replace(/^---\n[\s\S]*?\n---\n?/, '');
  let inCode = false;
  let inHtml = 0;
  return body
    .split('\n')
    .filter((l) => {
      if (/^```/.test(l)) {
        inCode = !inCode;
        return false;
      }
      if (inCode) return false;
      /* 分层对照卡是原样 HTML，不算散文 */
      const opens = (l.match(/<div\b/g) || []).length;
      const closes = (l.match(/<\/div>/g) || []).length;
      if (inHtml > 0 || opens > 0) {
        inHtml += opens - closes;
        if (inHtml < 0) inHtml = 0;
        return false;
      }
      const t = l.trim();
      if (t.startsWith('<')) return false;
      return !t.startsWith('|') && !t.startsWith('#');
    })
    .join('\n');
}

/* ---------- 体检 ---------- */
const totals = { tells: 0, dup: 0, opener: 0 };
const rows = [];

list.forEach((no) => {
  const c = resolve(no);
  if (!c) return;
  const text = readSource(c);
  if (!text) return;
  const secs = sectionsOf(text);

  const tellHits = [];
  TELLS.forEach(([re, kind, advice]) => {
    const g = new RegExp(re.source, 'g');
    let m;
    while ((m = g.exec(text))) {
      const at = text.slice(0, m.index).split('\n').length;
      tellHits.push({ line: at, phrase: m[0], kind, advice });
    }
  });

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
          if (sim >= 0.55) {
            dup.push({ a: bySec[i].no, b: bySec[j].no, sim: +sim.toFixed(2), sa: a.text, sb: b.text });
          }
        });
      });
    }
  }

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
      r.tellHits.slice(0, 6).forEach((h) => console.log('    L' + h.line + ' 「' + h.phrase + '」 ' + h.advice));
    }
    if (r.dup.length) {
      console.log('  同篇重复 ' + r.dup.length + ' 对（相似度 ≥ 0.55）');
      r.dup.slice(0, 4).forEach((d) =>
        console.log(
          '    ' + d.a + ' ↔ ' + d.b + ' (' + d.sim + ')\n      A: ' + d.sa.slice(0, 70) + '\n      B: ' + d.sb.slice(0, 70)
        )
      );
    }
    if (r.openerBad.length) {
      console.log('  小节开头同构：' + r.openerBad.map((o) => o.label + '×' + o.n).join('、'));
    }
  });
} else {
  console.log('篇号  标题                        AI味  重复对  开头同构');
  rows.forEach((r) => {
    const w = r.title.length;
    console.log(
      r.no +
        '  ' +
        r.title +
        ' '.repeat(Math.max(2, 26 - w)) +
        String(r.tellHits.length).padStart(4) +
        String(r.dup.length).padStart(7) +
        String(r.openerBad.length).padStart(9)
    );
  });
}

/* ---------- 四、跨篇重复 ----------
 * 只在选了多篇时才跑：这一段是逐对算相似度，全专题 91 篇要两两比，
 * 一轮要几分钟。只查一篇时它必然是 0 对，写出来还会让人误以为跨篇查过了。
 */
if (rows.length < 2) {
  console.log('\n跨篇重复：未检查（只选了一篇；跑全专题或给出多篇篇号才做这项比对）');
} else {
  const all = [];
  rows.forEach((r) => {
    const c = resolve(r.no);
    if (!c) return;
    const text = readSource(c);
    if (!text) return;
    sentences(proseOnly(text)).forEach((t) => all.push({ no: r.no, text: t, g: grams(t) }));
  });
  const cross = [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      if (all[i].no === all[j].no) continue;
      const sim = jaccard(all[i].g, all[j].g);
      if (sim >= 0.72) cross.push({ a: all[i], b: all[j], sim: +sim.toFixed(2) });
    }
  }
  if (cross.length) {
    console.log('\n跨篇重复 ' + cross.length + ' 对（相似度 ≥ 0.72）：');
    cross.slice(0, 12).forEach((c) =>
      console.log(
        '  ' + c.a.no + ' ↔ ' + c.b.no + ' (' + c.sim + ')\n    A: ' + c.a.text.slice(0, 70) + '\n    B: ' + c.b.text.slice(0, 70)
      )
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
    ' 处'
);

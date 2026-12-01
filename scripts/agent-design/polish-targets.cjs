'use strict';
/* 润色工作清单：把各篇里「正文撞开头」的地方挑出来，剔掉骨架标签。
 *
 * 用法：node scripts/agent-design/polish-targets.cjs [--json] [篇号…]
 *
 * 骨架标签（全系列刻意对齐，不改）：
 *   route[].k            路线图卡片标题
 *   seg*.title           小节标题
 *   closing.next         「下一章 <strong>…</strong>：…」的整句结构
 *   closing.reading[].k  相关阅读的条目标题
 *   closing.points[].k   本章结论的条目标题
 *
 * 骨架句式（同一副骨架 + 一处本篇特有的内容）：见 FRAME。
 * FRAME 里的函数从整句里挑出「本篇特有的那一截」，挑不出来就返回 null，
 * 该字段跳过；跳过的字段会在结尾列出来——不列出来就会把「没匹配上」
 * 误读成「没有雷同」。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const list = args.filter((a) => a !== '--json').length ? args.filter((a) => a !== '--json') : series.CHAPTERS.map((c) => c.no);

const norm = (s) => (typeof s === 'string' ? s : '').replace(/\s+/g, ' ').trim();

/* 结构性前缀：比较时剥掉 */
const STRIP = [
  [/^这一段回答：/, ''],
  [/^下一章\s*(<strong>.*?<\/strong>)?[：:]\s*/, ''],
];

/* 骨架句式：位置 → 提取函数。函数返回数组（要比对的内容），返回 null 表示跳过。 */
const FRAME = {
  /* route[0].v：<篇名> 管哪几件事、给谁用、与<谁>差在哪、边界划在哪里，以及哪些决策…
   * 去掉框架词后留下的就是「本篇与别篇的差别」那一截。 */
  'route[0].v': (t) => {
    const r = t
      .replace(/管哪几件事|给谁用|边界划在哪里|边界在哪/g, '')
      .replace(/以及哪些决策做错了要停机迁移|以及哪些决策一旦做错就要停机迁移/g, '')
      .replace(/管的是钱、库存与订单状态|以及哪些指标是硬约束而不是目标值/g, '')
      .replace(/差在哪/g, '')
      .replace(/[、，；。：]/g, '')
      .replace(/与/g, '');
    return r ? [r] : null;
  },
  /* route[2].v：<框架>推到容量与成本：<治法>各怎么治。冒号后是本篇特有的。 */
  'route[2].v': (t) => {
    const i = t.indexOf('：');
    if (i >= 0) return t.slice(i + 1) ? [t.slice(i + 1)] : null;
    const r = t.replace(/从|把|让|这|七项|前置锚点|锚点|一路|推完之后|推到|落到|再算|再落到|容量与成本|各怎么治|[、，；。]/g, '');
    return r ? [r] : null;
  },
  /* route[3].v：<篇名> 的方法论落到链路上要一环一环接住：<护栏> */
  'route[3].v': (t) => {
    const i = t.indexOf('：');
    return i >= 0 && t.slice(i + 1) ? [t.slice(i + 1)] : null;
  },
  /* route[5].v：从<L0>走到<L5>的六级演进路线、六层指标，以及 N 条最贵的误区。 */
  'route[5].v': (t) => {
    const m = t.match(/^从(.+?)走到(.+?)的.+?级演进路线、(.+?)，以及\s*([0-9一二三四五六七八九十百]+)\s*条最贵的误区。$/);
    return m ? [m[1], m[2], m[3], m[4]] : null;
  },
  /* route[6].v：一页纸版：<篇名> 的结论、边界与下一章。 */
  'route[6].v': (t) => {
    const m = t.match(/^一页纸版：(.+?)\s*的结论、边界与下一章。$/);
    return m ? [m[1]] : null;
  },
  /* seg1.part：这一段回答：<篇名>究竟是什么、给谁用…… */
  'seg1.part': (t) => {
    const m = t.match(/^(.*?)(究竟是什么|究竟管的是)/);
    return m ? [m[1]] : null;
  },
  /* seg2.part：这一段回答：<矛盾>到底隔着什么 / 到底有多大…… */
  'seg2.part': (t) => {
    const m = t.match(/^(.*?)到底(隔着什么|有多大)/);
    return m ? [m[1]] : null;
  },
  /* seg3.part：这一段回答：从<篇名>的七项前置锚点出发……；<治法> */
  'seg3.part': (t) => {
    const i = t.indexOf('；');
    if (i >= 0 && t.slice(i + 1)) return [t.slice(i + 1)];
    const j = t.indexOf('出发，');
    return j >= 0 && t.slice(j + 3) ? [t.slice(j + 3)] : null;
  },
  /* seg4.part：这一段回答：方法论在<篇名>链路上怎么一环一环接住——<护栏> */
  'seg4.part': (t) => {
    const i = t.indexOf('——');
    return i >= 0 && t.slice(i + 2) ? [t.slice(i + 2)] : null;
  },
  /* seg5.part：这一段回答：一个真实的<场景>怎么走完整条链路…… */
  'seg5.part': (t) => {
    const m = t.match(/^(.*?)(怎么走完整条链路|，)/);
    return m ? [m[1]] : null;
  },
  /* seg6.part：这一段回答：<篇名>这套系统怎么一步步长大…… */
  'seg6.part': (t) => {
    const m = t.match(/^(.*?)这套系统怎么一步步长大/);
    return m ? [m[1]] : null;
  },
};

const skipped = [];

function fieldsOf(no) {
  const plan = require(path.join(ROOT, 'scripts/agent-design/plan-' + no + '.cjs'))[no];
  const out = [];
  const add = (where, text, kind) => {
    let t = norm(text);
    if (kind === 'seg.part' || kind === 'closing.next') STRIP.forEach(([re]) => (t = t.replace(re, '')));
    const fr = FRAME[where];
    let key;
    if (fr) {
      const parts = fr(t);
      if (!parts) {
        skipped.push({ no, where });
        return;
      }
      key = parts.map((x) => norm(x)).filter(Boolean).join('｜');
      if (!key) {
        skipped.push({ no, where });
        return;
      }
    } else {
      key = t.slice(0, 8);
    }
    if (t.length >= 10) out.push({ where, text: t, kind, key });
  };
  add('lead', plan.lead, 'lead');
  (plan.guide || []).forEach((g, i) => g.forEach((x, j) => add('guide[' + i + '][' + j + ']', x, 'guide')));
  (plan.overview || []).forEach((r, i) => {
    add('overview[' + i + '].k', r[0], 'ovkey');
    add('overview[' + i + '].v', r[1], 'ovval');
  });
  (plan.route || []).forEach((r, i) => {
    add('route[' + i + '].k', r[0], 'routekey');
    add('route[' + i + '].v', r[1], 'routeval');
  });
  (plan.segs || []).forEach((s, si) => {
    add('seg' + (si + 1) + '.part', s.part, 'seg.part');
    (s.secs || []).forEach((c, ci) => {
      add('seg' + (si + 1) + '.sec' + (ci + 1) + '.title', c.title, 'title');
      add('seg' + (si + 1) + '.sec' + (ci + 1) + '.key', c.key, 'key');
      add('seg' + (si + 1) + '.sec' + (ci + 1) + '.note', c.note, 'note');
    });
  });
  const cl = plan.closing || {};
  add('closing.summary', cl.summary, 'summary');
  (cl.points || []).forEach((p, i) => {
    add('closing.points[' + i + '].k', p[0], 'pointkey');
    add('closing.points[' + i + '].v', p[1], 'pointval');
  });
  (cl.reading || []).forEach((r, i) => {
    add('closing.reading[' + i + '].k', r[0], 'readkey');
    add('closing.reading[' + i + '].v', r[1], 'readval');
  });
  return out;
}

/* 只比较正文类 */
const BODY = new Set(['lead', 'guide', 'ovkey', 'ovval', 'routeval', 'seg.part', 'key', 'note', 'summary', 'pointval', 'readval']);

const all = {};
list.forEach((no) => (all[no] = fieldsOf(no)));

const index = {};
list.forEach((no) =>
  all[no].forEach((f) => {
    if (!BODY.has(f.kind)) return;
    const k = f.key;
    (index[k] = index[k] || {})[no] = (index[k][no] || 0) + 1;
  })
);

const out = {};
list.forEach((no) => {
  const rows = [];
  all[no].forEach((f) => {
    if (!BODY.has(f.kind)) return;
    const k = f.key;
    const others = Object.keys(index[k] || {}).filter((x) => x !== no);
    if (others.length) rows.push({ where: f.where, kind: f.kind, key: k, others, text: f.text });
  });
  out[no] = rows;
});

if (asJson) {
  fs.writeFileSync('/tmp/polish-targets.json', JSON.stringify(out, null, 2));
  console.log('已写出 /tmp/polish-targets.json');
}

let total = 0;
list.forEach((no) => {
  const rows = out[no];
  total += rows.length;
  console.log('\n===== ' + no + ' ' + series.byNo[no].title + '：' + rows.length + ' 处 =====');
  rows.forEach((r) => {
    console.log('  ' + r.where.padEnd(22) + '[' + r.kind + ']  与 ' + r.others.join(',') + ' 撞「' + r.key + '」');
    console.log('      ' + r.text.slice(0, 100));
  });
});
console.log('\n合计 ' + total + ' 处');

if (skipped.length) {
  const byWhere = {};
  skipped.forEach((s) => {
    byWhere[s.where] = byWhere[s.where] || [];
    byWhere[s.where].push(s.no);
  });
  console.log('\n跳过的骨架字段（提取不出本篇特有的内容，未参与比对）：');
  Object.keys(byWhere)
    .sort()
    .forEach((w) => console.log('  ' + w.padEnd(16) + byWhere[w].join('、')));
}

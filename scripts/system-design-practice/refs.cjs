'use strict';
/* 编号换算：把源稿里按总纲原章号写的小节号「§2.3.8」换成本专题的「§4.3.8」。
 *
 * 当前每篇已独立自足，正文不再写跨章节的「第 NN 章 / 第 NN 篇」引用，
 * 只用篇内 § 小节引用；rewriteRefs / rewriteShorthand 仅作历史机制保留。
 * 源稿按总纲的原章号写小节号，本专题篇号与总纲章号不同——总纲末尾的两篇
 * 方法论附录插在第 02、03 篇，总纲第 02 章往后整体后移两位。换算靠 series.FLAT_OF_SRC：
 *
 *   「第 c 章」   → 「[第 f 篇](站内 URL)」，f = FLAT_OF_SRC[c]
 *   「§c.x.y」   → 「§f.x.y」，小节层级不变，只换章号
 *   区间         → 两端各自换算，右端截到总纲收录的最后一章
 *   落在总纲收录范围之外（「第 24 章」之后）→ 写成「原书第 NN 章」「原书 §NN.x」，指的是后续章节
 */

const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function cnToInt(s) {
  if (CN_NUM[s]) return CN_NUM[s];
  if (s.startsWith('十')) return 10 + (CN_NUM[s[1]] || 0);
  if (s.includes('十')) {
    const [a, b] = s.split('十');
    return CN_NUM[a] * 10 + (b ? CN_NUM[b] : 0);
  }
  return null;
}

const pad2 = (n) => String(n).padStart(2, '0');

/* 一组编号：单个 NN、区间 NN–MM */
const REF_RE =
  /第\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})(?:\s*[–\-—]\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3}))?\s*章/g;

function toInt(token) {
  if (/^\d+$/.test(token)) return Number(token);
  return cnToInt(token);
}

/* 链接文字：单个写成「第 NN 篇」，区间写成「第 NN–MM 篇」 */
function makeLink(series, from, to) {
  const target = series.byNo[pad2(from)];
  const text = to === from ? '第 ' + pad2(from) + ' 篇' : '第 ' + pad2(from) + '–' + pad2(to) + ' 篇';
  return '[' + text + '](' + series.urlOf(pad2(from)) + ')';
}

/* 总纲收录到的最后一章 */
function lastSrc(series) {
  const nums = Object.keys(series.FLAT_OF_SRC).map(Number);
  return Math.max.apply(null, nums);
}

/* 章号 → 篇号 */
function rewriteRefs(text, series) {
  const max = lastSrc(series);
  return String(text).replace(REF_RE, (m, a, b) => {
    const from = toInt(a);
    if (!from) return m;
    if (b === undefined) {
      /* 总纲收录范围之外的章（第 24 章之后）：标成「原书第 NN 章」，别跟本专题的篇号混 */
      if (from < 1 || from > max) return '原书第 ' + from + ' 章';
      return makeLink(series, series.FLAT_OF_SRC[from], series.FLAT_OF_SRC[from]);
    }
    const to = toInt(b);
    if (!to) return m;
    /* 区间：左端照旧，右端截到总纲收录的最后一章 */
    const hi = Math.min(to, max);
    if (from < 1 || from > max || hi < from) return '原书第 ' + from + '–' + hi + ' 章';
    return makeLink(series, series.FLAT_OF_SRC[from], series.FLAT_OF_SRC[hi]);
  });
}

/* 小节引用：§2.3.8 → §4.3.8（章号换成篇号，小节层级不动） */
const SEC_RE = /§(\d{1,2})(\.\d+(?:\.\d+)*)/g;

function rewriteSecs(text, series) {
  return String(text).replace(SEC_RE, (m, chapter, rest) => {
    const c = Number(chapter);
    const flat = series.FLAT_OF_SRC[c];
    /* 总纲收录范围之外的小节：标成「原书 §NN.x」，别跟本专题的篇号混 */
    if (!flat) return '原书 ' + m;
    return '§' + flat + (rest || '');
  });
}

/* 源稿里的章号简写：ch02 是读放大 → 第 04 篇是读放大 */
const SHORT_RE = /\bch(\d{1,2})\b/g;

function rewriteShorthand(text, series) {
  return String(text).replace(SHORT_RE, (m, n) => {
    const c = Number(n);
    const flat = series.FLAT_OF_SRC[c];
    if (!flat) return '原书第 ' + c + ' 章';
    return '第 ' + String(flat).padStart(2, '0') + ' 篇';
  });
}

/* 自称：源稿是书的口吻，自称「本章」；本专题把每一章讲成一篇，
 * 页面上的自称统一改成「本篇」，跟「第 NN 篇」「本系列」一致。 */
const SELF_RE = /本章/g;

function rewriteSelf(text) {
  return String(text).replace(SELF_RE, '本篇');
}

module.exports = { rewriteRefs, rewriteSecs, rewriteShorthand, rewriteSelf, cnToInt };

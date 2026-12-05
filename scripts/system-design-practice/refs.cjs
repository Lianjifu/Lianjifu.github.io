'use strict';
/* 交叉引用换算：把源稿里的「第 21 章」换成带链接的「第 21 篇」。
 *
 * 源稿按原书编号写引用（中文数字与阿拉伯数字混用，还有「第 02–42 章」这种区间）。
 * 本专题收录第 01–23 篇，编号与原书一一对应，所以换算规则是：
 *   落在 01–23 内   → 换成「[第 NN 篇](站内 URL)」，指向本专题对应文章
 *   落在 01–23 外   → 保留原文（「第 25 章」），指向总纲的后续章节，专题页有一句说明
 *   区间            → 区间右端截到 23，左端照旧
 *
 * §x.y.z 这类小节引用原样保留：小节编号在各篇里没有变，锚点由构建脚本生成。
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

/* 本专题只收录第 01–23 篇。第 24 章以后的引用改成书名号里的短标题：
 * 读者能看出指向哪道题，又不会点到站内不存在的文章。 */
const OUT_OF_RANGE = {
  24: '问答 AI Agent',
  25: '问数 AI Agent',
  26: '客服 AI Agent',
  27: '办公文档写作 Agent',
  28: '合同审查 Agent',
  29: '营销 Agent',
  30: '电商 Agent',
  31: '供应链 Agent',
  32: '文旅 Agent',
  33: '系统运维 Agent（AIOps）',
  34: '安全运营 Agent（SecOps）',
  35: 'AIGC 内容生成平台',
  36: '虚拟数字律师',
  37: '虚拟数字医生',
  38: '虚拟数字导购',
  39: '虚拟数字导游',
  40: '虚拟数字教师',
  41: '虚拟数字 HR',
  42: '虚拟数字财务',
};

const pad2 = (n) => String(n).padStart(2, '0');

/* 一组编号：单个 NN、区间 NN–MM，或用、分隔的若干个 */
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

/* series 需要提供 byNo 与 urlOf */
function rewriteRefs(text, series) {
  const max = series.CHAPTERS.length;
  return String(text).replace(REF_RE, (m, a, b) => {
    const from = toInt(a);
    if (!from) return m;
    if (b === undefined) {
      /* 落在本辑之外的引用保留原样（「第 25 章」），专题页有一句说明这些指向后续章节 */
      if (from < 1 || from > max) return m;
      return makeLink(series, from, from);
    }
    const to = toInt(b);
    if (!to) return m;
    /* 区间：左端照旧，右端截到本专题最后一篇 */
    const hi = Math.min(to, max);
    if (from < 1 || from > max || hi < from) return m;
    return makeLink(series, from, hi);
  });
}

module.exports = { rewriteRefs, cnToInt, OUT_OF_RANGE };

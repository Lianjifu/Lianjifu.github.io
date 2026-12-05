'use strict';
/* 术语统一：这个专题把每一篇称作「篇」，不叫「章」。
 *
 * 源稿与手写稿沿用书的口吻（本章、第 3 章、章级原则、下一章），生成时统一换掉。
 * 「文章」「章节」两个常用词还原。 */

function renameTerms(html) {
  return String(html)
    .replace(/章/g, '篇')
    .replace(/文篇/g, '文章')
    .replace(/篇节/g, '章节');
}

module.exports = { renameTerms };

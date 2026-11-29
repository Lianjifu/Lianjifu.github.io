'use strict';
/* 冻结《系统设计知识点总纲》里的虚拟数字人七章到 docs/agent-design-source/。
 *
 * 用法：node scripts/agent-design/freeze-digital-human.cjs
 *
 * 总纲由另一个会话持续维护，边读边改会拿到不一致的快照，所以按章切出来
 * 单独存一份，并记下 sha1 供日后核对。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'docs/agent-design-source');
const OUTLINE = '/Users/lian/claude_work/system-design-notes/系统设计知识点总纲.md';

/* 总纲章号 → 冻结文件名与博客篇号 */
const MAP = [
  { ch: 36, no: '12', slug: 'digital-lawyer', title: '虚拟数字律师——法律服务的 AI 数字员工' },
  { ch: 37, no: '13', slug: 'digital-doctor', title: '虚拟数字医生——分诊、用药安全与健康服务' },
  { ch: 38, no: '14', slug: 'digital-shopping-guide', title: '虚拟数字导购——跨品牌顾问式导购' },
  { ch: 39, no: '15', slug: 'digital-tour-guide', title: '虚拟数字导游——讲解叙事与在场陪伴' },
  { ch: 40, no: '16', slug: 'digital-teacher', title: '虚拟数字教师——引导式教学' },
  { ch: 41, no: '17', slug: 'digital-hr', title: '虚拟数字 HR——员工服务台与雇佣关系' },
  { ch: 42, no: '18', slug: 'digital-finance', title: '虚拟数字财务——单据审核、对账与结账' },
];

const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function cnNum(n) {
  if (n < 10) return CN[n];
  if (n === 10) return '十';
  if (n < 20) return '十' + CN[n - 10];
  return CN[Math.floor(n / 10)] + '十' + (n % 10 ? CN[n % 10] : '');
}

const text = fs.readFileSync(OUTLINE, 'utf8');
const lines = text.split('\n');

/* 章标题行索引 */
const heads = [];
lines.forEach((l, i) => {
  const m = l.match(/^## 第([^\s]+)章\s*(.+)$/);
  if (m) heads.push({ i, cn: m[1], title: m[2] });
});

MAP.forEach((m) => {
  const head = heads.find((h) => h.cn === cnNum(m.ch));
  if (!head) throw new Error('总纲里找不到第 ' + m.ch + ' 章');
  const next = heads.find((h) => h.i > head.i);
  const body = lines.slice(head.i, next ? next.i : lines.length).join('\n');
  if (body.indexOf('\n### ' + m.ch + '.1 ') < 0) throw new Error('第 ' + m.ch + ' 章缺少 ' + m.ch + '.1 节');

  const file = path.join(OUT, m.ch + '-' + m.slug + '.md');
  fs.writeFileSync(file, body);
  const sha1 = crypto.createHash('sha1').update(body).digest('hex');
  console.log(
    '第 ' + m.ch + ' 章 → ' + path.basename(file) +
      '  ' + String(body.length).padStart(7) + ' 字符  sha1 ' + sha1.slice(0, 12)
  );
});

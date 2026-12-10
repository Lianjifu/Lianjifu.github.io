'use strict';
/* 把「架构基础」笔记站源码剖析组的六篇源稿，冻结成本专题的源稿。
 *
 * 用法：
 *   node scripts/deepseek-harness/import-source.cjs /path/to/arch-basics-blog
 *
 * 输入：独立笔记站的 src/posts/NN-dsh-*.md
 * 输出：docs/deepseek-harness-source/NN-<slug>.md
 *
 * 冻结时做的三类改动：
 *   1. front matter 换成博客口径（title / desc / date / section / slug）；
 *   2. 去掉源稿末尾的 <script src="../assets/dsh-walkthrough.js">——
 *      博客这边改成整页引 /js/deepseek-harness.js；
 *   3. 少量措辞：源站是单站视角，「全系列五篇」在博客这个专题里会与六篇的实际篇数冲突，
 *      改成「前五篇」；第一篇补一句第 06 篇是动态导览。
 *
 * 每条替换都要求原文里存在，匹配不到就报错，避免静默漏改。
 * 源稿冻结之后，正文改动直接改 docs/ 下的文件，不再回读上游。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'docs/deepseek-harness-source');

/* [博客篇号, 源站文件名, slug, 发布日期] */
const FILES = [
  ['01', '01-dsh-cordis-kernel.md', 'cordis-kernel', '2026-12-10'],
  ['02', '02-dsh-boot-composition.md', 'boot-composition', '2026-12-11'],
  ['03', '03-dsh-session-log.md', 'session-log', '2026-12-12'],
  ['04', '04-dsh-agent-loop.md', 'agent-loop', '2026-12-13'],
  ['05', '05-dsh-tool-pipeline.md', 'tool-pipeline', '2026-12-14'],
  ['06', '06-dsh-runtime-walkthrough.md', 'runtime-walkthrough', '2026-12-15'],
];

const SECTION = '源码剖析';

/* 措辞替换：[源文件, 原文, 改后] —— 原文匹配不到就报错 */
const REPLACEMENTS = [
  [
    '01-dsh-cordis-kernel.md',
    '内核机制（这一篇）→ 运行时怎么装配（02）→ 状态存在哪（03）→ 循环怎么跑（04）→ 能力怎么交出去（05）。',
    '内核机制（这一篇）→ 运行时怎么装配（02）→ 状态存在哪（03）→ 循环怎么跑（04）→ 能力怎么交出去（05）；第 06 篇是把这五篇合起来走一遍的动态导览。',
  ],
  [
    '05-dsh-tool-pipeline.md',
    '全系列五篇连起来是一条自上而下的线',
    '前五篇连起来是一条自上而下的线',
  ],
];

function parseFrontMatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) throw new Error('源稿缺 front matter');
  const meta = {};
  m[1].split('\n').forEach((l) => {
    const i = l.indexOf(':');
    if (i > 0) meta[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  });
  return { meta, body: text.slice(m[0].length) };
}

function applyReplacements(file, text) {
  let out = text;
  for (const [f, from, to] of REPLACEMENTS) {
    if (f !== file) continue;
    if (!out.includes(from)) throw new Error('替换原文匹配不到：' + from);
    out = out.replace(from, to);
  }
  return out;
}

function run(srcRoot) {
  if (!srcRoot) throw new Error('用法：node scripts/deepseek-harness/import-source.cjs <arch-basics-blog 路径>');
  const postsDir = path.join(srcRoot, 'src', 'posts');
  if (!fs.existsSync(postsDir)) throw new Error('找不到源稿目录：' + postsDir);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  FILES.forEach(([no, file, slug, date]) => {
    const from = path.join(postsDir, file);
    if (!fs.existsSync(from)) throw new Error('缺源稿：' + from);
    const { meta, body } = parseFrontMatter(fs.readFileSync(from, 'utf8'));
    if (!meta.title || !meta.desc) throw new Error('源稿 front matter 缺 title 或 desc：' + file);

    let text = applyReplacements(file, body);
    /* 源站末尾的脚本标签去掉：博客整页统一引 /js/deepseek-harness.js */
    text = text.replace(/<script src="\.\.\/assets\/dsh-walkthrough\.js" defer><\/script>\s*/g, '');
    text = text.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';

    const front = [
      '---',
      'title: ' + meta.title,
      'desc: ' + meta.desc,
      'date: ' + date,
      'section: ' + SECTION,
      'slug: ' + slug,
      '---',
      '',
    ].join('\n');
    const out = path.join(OUT_DIR, no + '-' + slug + '.md');
    fs.writeFileSync(out, front + text);
    console.log('写入 ' + path.relative(ROOT, out));
  });
}

module.exports = { run, FILES, SECTION };

if (require.main === module) run(process.argv[2]);

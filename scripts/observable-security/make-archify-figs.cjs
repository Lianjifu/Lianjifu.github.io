'use strict';
/* 把 archify 导出的 SVG 加工成可以直接嵌进文章的插图。
 *
 * 用法：
 *   node scripts/observable-security/make-archify-figs.cjs <导出的.svg> <输出名>
 *   例：node scripts/observable-security/make-archify-figs.cjs .archify/os-arch/01-layers.svg 01-layers
 *
 * 做四件事：
 *   1. 剥掉内嵌字体。导出里带了 JetBrains Mono 与手写体的 base64 字体，
 *      占到文件体积的三分之二；正文里的中文本来就用系统字体，剥掉不影响。
 *   2. 把主题色重映射到「智能安全运营产品设计手记」的 ochre 色系。
 *      archify 自带 emerald / sky / violet 配色，与专题主色 #97743c 不一致。
 *   3. 补回流动动画。静态导出里没有 trace 动画（那是查看器用脚本加的），
 *      这里给每条连线叠一层流动虚线，读起来是一道沿着主链推进的流；
 *      prefers-reduced-motion 下停掉。
 *   4. 把图里的字体落到站点正文用的中文字体栈。
 *
 * 前置：先用 archify 技能把候选 JSON finalize 成 HTML，再 export-svg 导出。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'images/observable-security');

/* ochre 色系：主色取专题的 #97743c，异常色用砖红，外部来源用石板灰 */
const THEME = `
svg[data-theme="light"]{
  --arrow-emphasis:#97743c;
  --backend-stroke:#97743c;
  --backend-fill:rgba(151,116,60,0.12);
  --backend-card-fill:rgba(151,116,60,0.12);
  --frontend-stroke:#4f6d86;
  --frontend-fill:rgba(79,109,134,0.12);
  --frontend-card-fill:rgba(79,109,134,0.12);
  --security-stroke:#a2452f;
  --security-fill:rgba(162,69,47,0.12);
  --security-card-fill:rgba(162,69,47,0.12);
  --database-stroke:#7d6a35;
  --database-fill:rgba(125,106,53,0.12);
  --database-card-fill:rgba(125,106,53,0.12);
  --messagebus-stroke:#97743c;
  --messagebus-fill:rgba(151,116,60,0.12);
  --messagebus-card-fill:rgba(151,116,60,0.12);
  --cloud-stroke:#4f6d86;
  --cloud-fill:rgba(79,109,134,0.12);
  --external-stroke:#6b7280;
  --external-fill:rgba(107,114,128,0.12);
  --arrow-security:#a2452f;
  --arrow-dashed:#7d6a35;
}
`;

/* 流动动画：叠在实线之上的一层短虚线，颜色取画布底色，读起来是流动的光点 */
const FLOW = `
@keyframes oc-flow{to{stroke-dashoffset:-56}}
/* 流动层是压在实线之上的一颗亮色珠子：只看得到移动，看不到实线被「画成虚线」 */
.oc-flow{
  fill:none !important;
  stroke:#f4f5f7 !important;
  stroke-width:3.2 !important;
  stroke-linecap:round !important;
  stroke-dasharray:9 47 !important;
  animation:oc-flow 1.9s linear infinite !important;
  filter:drop-shadow(0 0 2px rgba(151,116,60,.6));
}
@media (prefers-reduced-motion:reduce){
  .oc-flow{animation:none !important;stroke-dasharray:none !important;stroke-width:0 !important}
}
`;

/* 站点正文用的中文字体栈：剥掉内嵌字体后，图里的中英文都走这一套 */
const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif";

/* 连线上的 class：强调流、异常流、普通流。树形图的连线还带 tree-edge 之类的附加 class，
   这里取整串 class，追加 oc-flow 时把原来的那些留着。 */
const EDGE_CLASS = /class="([^"]*\ba-[a-z]+[^"]*)"/;

function addFlow(svg) {
  /* 每条连线复制一份流动层，按 data-edge-key 错开延迟 */
  let count = 0;
  const out = svg.replace(/<path\b[^>]*data-edge-key="[^"]*"[^>]*>/g, (tag) => {
    const m = tag.match(EDGE_CLASS);
    if (!m) return tag;
    const key = Number((tag.match(/data-edge-key="(\d+)"/) || [])[1] || count);
    count++;
    const delay = (-(key % 8) * 0.24).toFixed(2);
    let overlay = tag
      .replace(EDGE_CLASS, (_, cls) => 'class="' + cls + ' oc-flow"')
      .replace(/marker-end="[^"]*"/, '')
      .replace(/data-edge-[a-z-]+="[^"]*"/g, '')
      .replace(/data-composition-[a-z-]+="[^"]*"/g, '')
      /* 原路径已经带 style（--step），只能往里合并，不能再写一个 style 属性：
       * 同一标签里出现两个 style，XML 解析器直接报错，整张图不显示 */
      .replace(/style="([^"]*)"/, (_, v) => 'style="' + v + ';animation-delay:' + delay + 's"');
    if (!/style="/.test(overlay)) {
      overlay = overlay.replace('<path ', '<path style="animation-delay:' + delay + 's" ');
    }
    return tag + overlay;
  });
  return { svg: out, edges: count };
}

function writeFig(src, name) {
  let svg = fs.readFileSync(src, 'utf8');
  /* 1. 剥掉内嵌字体 */
  svg = svg.replace(/@font-face\s*\{[^}]*\}/g, '');
  /* 2. 主题色重映射 */
  svg = svg.replace('</style>', '</style>\n<style>' + THEME + '</style>', 1);
  /* 3. 流动动画 */
  const res = addFlow(svg);
  svg = res.svg.replace('</style>', '</style>\n<style>' + FLOW + '</style>', 1);
  /* 4. 字体落到站点正文用的中文字体栈（剥掉内嵌字体后 ASCII 也走同一套） */
  svg = svg.replace(/font-family:[^;{}]*JetBrains[^;{}]*/g, 'font-family: ' + FONT_STACK);
  svg = svg.replace(/font-family:[^;{}]*Excalifont[^;{}]*/g, 'font-family: ' + FONT_STACK);
  svg = svg.replace(/font-family="[^"]*"/g, 'font-family="' + FONT_STACK.replace(/"/g, '') + '"');
  svg = svg.replace(/\/\*\s*JetBrains Mono variable WOFF2[\s\S]*?\*\//g, '');
  /* 5. 去掉行尾空白：git diff --check 会把它报成 trailing whitespace */
  svg = svg.replace(/[ \t]+$/gm, '');

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const out = path.join(OUT_DIR, name + '.svg');
  fs.writeFileSync(out, svg);
  console.log(
    '写入 ' + path.relative(ROOT, out) + '（' + res.edges + ' 条连线带流动动画，' +
      (svg.length / 1024).toFixed(0) + ' KB）'
  );
}

const [src, name] = process.argv.slice(2);
if (!src || !name) {
  console.error('用法：node scripts/observable-security/make-archify-figs.cjs <导出的.svg> <输出名>');
  process.exit(1);
}
if (!fs.existsSync(src)) {
  console.error('找不到导出的 SVG：' + src);
  process.exit(1);
}
writeFig(src, name);

'use strict';
/* 升静态资源的版本号：改了 CSS/JS 之后，页面上的 ?v= 要跟着升，否则浏览器继续用旧缓存。
 *
 * 用法：
 *   node scripts/bump-assets.cjs portal.css      # 把所有页面里的 portal.css?v=N 统一升到当前最大值 +1
 *   node scripts/bump-assets.cjs portal.css 19   # 指定目标版本
 *
 * 扫描仓库里所有 .html（scripts/ 下的模板除外），把该资源的版本号统一替换。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = ['.git', 'node_modules', 'output', '.playwright-cli', 'live2dw', 'lib', 'scripts'];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

const [asset, explicit] = process.argv.slice(2);
if (!asset) {
  console.error('用法：node scripts/bump-assets.cjs <资源名，如 portal.css> [目标版本]');
  process.exit(1);
}

const files = walk(ROOT);
const pattern = new RegExp('(/' + asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\?v=)(\\d+)', 'g');

let current = 0;
files.forEach((file) => {
  const html = fs.readFileSync(file, 'utf8');
  for (const m of html.matchAll(pattern)) current = Math.max(current, Number(m[2]));
});

const target = explicit ? Number(explicit) : current + 1;
if (!Number.isInteger(target) || target < current) {
  console.error('目标版本无效：当前最大 ' + current + '，目标 ' + target);
  process.exit(1);
}

let changed = 0;
files.forEach((file) => {
  const html = fs.readFileSync(file, 'utf8');
  const next = html.replace(pattern, '$1' + target);
  if (next !== html) {
    fs.writeFileSync(file, next);
    changed++;
  }
});

console.log(asset + '：' + current + ' → ' + target + '，改了 ' + changed + ' 个页面');

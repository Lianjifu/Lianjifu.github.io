'use strict';
/* 全站链接体检：站内路径与锚点是否都还指向真实位置。
 *
 * 用法：node scripts/verify-links.cjs
 *
 * 查两类问题：
 *   1. 失效路径——链接指向的目录或文件不存在（改地址、加专题后最容易漏）
 *   2. 失效锚点——链接带 #fragment，但目标页面里没有这个 id（改目录锚点体系后最容易漏）
 *
 * 扫描前先去掉 <script> 与 <style> 块：里面的 #${...} 是脚本模板，不是链接。
 * 外链（http/https/mailto）不检查。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = ['.git', 'node_modules', 'output', '.playwright-cli', 'live2dw', 'lib', 'scripts'];

/* scripts/ 里是生成器与页面模板（关于我页的外壳），不是站点页面，不参与链接体检 */
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

const files = walk(ROOT);
const idCache = new Map();

function idsOf(file) {
  if (!idCache.has(file)) {
    const html = fs.readFileSync(file, 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    idCache.set(file, new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1])));
  }
  return idCache.get(file);
}

/* 站内路径 → 真实文件；找不到返回 null */
function resolve(url) {
  const clean = url.split('#')[0].split('?')[0];
  if (!clean.startsWith('/')) return null;
  const base = path.join(ROOT, decodeURIComponent(clean).replace(/\/$/, ''));
  for (const c of [base, path.join(base, 'index.html'), base + '.html']) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

const badPath = [];
const badAnchor = [];

files.forEach((file) => {
  const html = fs.readFileSync(file, 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const rel = path.relative(ROOT, file);

  for (const m of html.matchAll(/href="([^"]+)"/g)) {
    const raw = m[1];
    if (/^(https?:|mailto:|tel:|javascript:)/.test(raw)) continue;
    if (raw === '#' || raw === '') continue;

    const hashAt = raw.indexOf('#');
    const urlPart = hashAt < 0 ? raw : raw.slice(0, hashAt);
    const hash = hashAt < 0 ? '' : raw.slice(hashAt + 1);

    let target = file;
    if (urlPart) {
      target = resolve(urlPart);
      if (!target) {
        badPath.push(rel + ' → ' + raw);
        continue;
      }
    }
    if (hash && !idsOf(target).has(decodeURIComponent(hash))) {
      badAnchor.push(rel + ' → ' + raw);
    }
  }
});

console.log('扫描 ' + files.length + ' 个页面');
console.log('失效路径 ' + badPath.length + ' 处');
badPath.slice(0, 20).forEach((b) => console.log('  ✗ ' + b));
console.log('失效锚点 ' + badAnchor.length + ' 处');
badAnchor.slice(0, 20).forEach((b) => console.log('  ✗ ' + b));

if (badPath.length || badAnchor.length) {
  console.error('\n全站链接体检未通过');
  process.exit(1);
}
console.log('\n全站链接与锚点全部有效');

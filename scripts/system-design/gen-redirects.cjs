'use strict';
/* 生成重排前的旧 URL 跳转。
 *
 * 用法：node scripts/system-design/gen-redirects.cjs
 *
 * 专题重排把六十四篇的编号整体挪位，slug 不变、日期目录也不变，变的只有 URL 里的篇号。
 * 旧链接来自搜索结果、书签与外链，得留住。两种落地方式一起给：
 *   1. 旧路径下写一张静态跳转页（meta refresh + canonical），任何静态托管都认，
 *      GitHub Pages 不支持 Netlify 风格的 _redirects，这一张是真正兜底的那一张；
 *   2. 仓库根目录的 _redirects，给 Netlify / Cloudflare Pages 这类原生支持它的托管用。
 *
 * 目标表在 series.cjs，映射关系不用手写。
 */
const fs = require('fs');
const path = require('path');
const series = require('./series.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const redirects = series.legacyRedirects();

const stub = (to) => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>页面已重排 | ${series.SERIES}</title>
  <link rel="canonical" href="https://www.lianjifu.cn${to}">
  <meta http-equiv="refresh" content="0; url=${to}">
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #f7f8fa;
      color: #1f2933;
      font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB',
        'Microsoft YaHei', sans-serif;
    }
    .box { max-width: 30rem; padding: 2rem; text-align: center; }
    .eyebrow { margin: 0 0 .6rem; font-size: .72rem; letter-spacing: .18em; color: #6f79d4; }
    h1 { margin: 0 0 .8rem; font-size: 1.35rem; }
    p { margin: 0 0 1.2rem; color: #52606d; line-height: 1.7; }
    a { color: #1f5c8b; }
  </style>
</head>
<body>
  <div class="box">
    <p class="eyebrow">${series.SERIES}</p>
    <h1>这篇已经重排到新的位置</h1>
    <p>专题按知识地图重排后，篇号变了。正在带你到新地址：</p>
    <p><a href="${to}">${to}</a></p>
  </div>
</body>
</html>
`;

let written = 0;
redirects.forEach((r) => {
  const dir = path.join(ROOT, r.from.replace(/^\//, ''));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), stub(r.to));
  written++;
});

const netlify = redirects.map((r) => r.from + ' ' + r.to).join('\n') + '\n';
fs.writeFileSync(path.join(ROOT, '_redirects'), netlify);

console.log('旧 URL 跳转：' + written + ' 张静态跳转页，_redirects 同步 ' + written + ' 条');

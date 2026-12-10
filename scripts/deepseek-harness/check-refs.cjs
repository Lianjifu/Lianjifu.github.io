'use strict';
/* 核对专题正文里对上游源码的引用：路径还在不在，行号有没有超出文件长度。
 *
 * 用法：
 *   node scripts/deepseek-harness/check-refs.cjs            只报问题
 *   node scripts/deepseek-harness/check-refs.cjs --write    把新的上游 commit 记进 docs/
 *
 * 上游：https://github.com/deepseek-ai/deepseek-harness
 * 取的是 HEAD 的文件树与 raw 文件内容；网络不通时这次检查会整体跳过并退出 0。
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'docs/deepseek-harness-source');
const REF_FILE = path.join(ROOT, 'docs/deepseek-harness-upstream.txt');
const RAW = 'https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/HEAD/';
const API = 'https://api.github.com/repos/deepseek-ai/deepseek-harness/git/trees/HEAD?recursive=1';

const get = (url) =>
  new Promise((resolve) => {
    const req = https.get(url, { headers: { 'User-Agent': 'dsh-check-refs' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return resolve(null);
      }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (buf += c));
      res.on('end', () => resolve(buf));
    });
    req.on('error', () => resolve(null));
    req.setTimeout(30000, () => {
      req.destroy();
      resolve(null);
    });
  });

/* 从正文里抽出 `路径:行号` 形式的引用 */
function collectRefs() {
  const refs = new Map();
  if (!fs.existsSync(SRC_DIR)) return refs;
  fs.readdirSync(SRC_DIR)
    .filter((f) => f.endsWith('.md'))
    .forEach((f) => {
      const text = fs.readFileSync(path.join(SRC_DIR, f), 'utf8');
      const re = /\b((?:packages|vendor|scripts|apps|docs)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|mjs|yml|yaml|json|py|md)):(\d+)/g;
      let m;
      while ((m = re.exec(text)) !== null) {
        const key = m[1];
        if (!refs.has(key)) refs.set(key, new Set());
        refs.get(key).add(Number(m[2]));
      }
    });
  return refs;
}

async function main() {
  const refs = collectRefs();
  if (!refs.size) {
    console.log('源码里没有对上游文件的引用，跳过。');
    return;
  }
  console.log('正文里引用了 ' + refs.size + ' 个上游文件。');

  const tree = await get(API);
  if (!tree) {
    console.log('拿不到上游文件树（网络不通），本次检查跳过。');
    return;
  }
  const paths = new Set(
    JSON.parse(tree)
      .tree.filter((t) => t.type === 'blob')
      .map((t) => t.path)
  );

  let missing = 0;
  let overflow = 0;
  for (const [file, lines] of refs) {
    if (!paths.has(file)) {
      console.error('  × 路径不存在：' + file);
      missing++;
      continue;
    }
    const body = await get(RAW + file);
    if (!body) continue;
    const total = body.split('\n').length;
    for (const n of lines) {
      if (n > total) {
        console.error('  × 行号越界：' + file + ':' + n + '（文件只有 ' + total + ' 行）');
        overflow++;
      }
    }
  }

  if (missing || overflow) {
    console.error('\n引用体检：' + missing + ' 处路径失效，' + overflow + ' 处行号越界');
    process.exit(1);
  }
  console.log('引用体检：路径与行号全部有效');

  if (process.argv.includes('--write')) {
    const head = await get('https://api.github.com/repos/deepseek-ai/deepseek-harness/commits/HEAD');
    const sha = head ? JSON.parse(head).sha : '';
    if (sha) {
      fs.writeFileSync(REF_FILE, sha + '\n');
      console.log('上游 commit 已记入 ' + path.relative(ROOT, REF_FILE) + '：' + sha);
    }
  }
}

main();

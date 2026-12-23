'use strict';
/* 修改受保护专题的访问密码：
 *   node scripts/set-protected-password.cjs <专题目录名> <新密码>
 * 只写入新的随机盐与 PBKDF2 哈希，不保存明文。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'js', 'protected-access-config.js');
const [category, password] = process.argv.slice(2);

if (!category || !password) {
  console.error('用法: node scripts/set-protected-password.cjs <ai-agent|agent-design|system-design|system-design-practice> <新密码>');
  process.exit(1);
}

const source = fs.readFileSync(file, 'utf8');
const match = source.match(/window\.PROTECTED_SERIES\s*=\s*(\{[\s\S]*\});/);
if (!match) throw new Error('找不到 js/protected-access-config.js 中的配置对象');

const configuration = JSON.parse(match[1]);
if (!configuration[category]) {
  console.error('未知专题：' + category + '。可选：' + Object.keys(configuration).join('、'));
  process.exit(1);
}

const salt = crypto.randomBytes(16).toString('hex');
const iterations = 120000;
const hash = crypto.pbkdf2Sync(password, Buffer.from(salt, 'hex'), iterations, 32, 'sha256').toString('hex');

configuration[category] = { ...configuration[category], salt, iterations, hash };
fs.writeFileSync(file, 'window.PROTECTED_SERIES = ' + JSON.stringify(configuration, null, 2) + ';\n');

/* 资源版本号 +1 并重刷门禁页：浏览器会重新拉取密码配置，旧密码随即失效 */
const gatePath = require.resolve('./protected-gate.cjs');
const gateSource = fs.readFileSync(gatePath, 'utf8');
const current = Number((gateSource.match(/const ASSET_VERSION = '(\d+)'/) || [])[1] || 4);
const next = current + 1;
fs.writeFileSync(
  gatePath,
  gateSource.replace(/const ASSET_VERSION = '\d+';/, "const ASSET_VERSION = '" + next + "';")
);

/* js/portal.js 在非门禁页注入同一套资源，版本号要跟着走 */
const portalPath = path.join(__dirname, '..', 'js', 'portal.js');
const portalSource = fs.readFileSync(portalPath, 'utf8');
fs.writeFileSync(
  portalPath,
  portalSource.replace(/var PROTECTED_ASSET_VERSION = \d+;/, 'var PROTECTED_ASSET_VERSION = ' + next + ';')
);

delete require.cache[gatePath];
require('./protected-gate.cjs').applyProtectedGates();

console.log('已更新「' + configuration[category].name + '」的访问密码。');

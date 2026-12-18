'use strict';
/* 静态体检：四个受保护专题页是否都接入隐藏门禁，配置是否完整。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { PROTECTED, ARCHIVE_SERIES, injectGate, injectArchivesGate } = require('./protected-gate.cjs');

const ROOT = path.resolve(__dirname, '..');
const problems = [];

const configSource = fs.readFileSync(path.join(ROOT, 'js', 'protected-access-config.js'), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(configSource, sandbox);
const configs = sandbox.window.PROTECTED_SERIES || {};

for (const category of PROTECTED) {
  const file = path.join(ROOT, 'categories', category, 'index.html');
  if (!fs.existsSync(file)) {
    problems.push(`${category}: 缺少专题页`);
    continue;
  }
  const html = fs.readFileSync(file, 'utf8');
  if (!/class="[^"]*protected-locked/.test(html)) problems.push(`${category}: 缺少 protected-locked 类`);
  if (!html.includes('id="protected-gate"')) problems.push(`${category}: 缺少门禁表单`);
  if (!html.includes(`data-protected-series="${category}"`)) problems.push(`${category}: 缺少 data-protected-series`);
  if (!html.includes('/css/protected-access.css')) problems.push(`${category}: 缺少门禁样式`);
  if (!html.includes('/js/protected-access-config.js')) problems.push(`${category}: 缺少门禁配置脚本`);
  if (!html.includes('/js/protected-access.js')) problems.push(`${category}: 缺少门禁逻辑脚本`);
  if (injectGate(html, category) !== html) problems.push(`${category}: 门禁注入不幂等`);

  const config = configs[category];
  if (!config) problems.push(`${category}: 缺少密码配置`);
  else {
    if (!config.name) problems.push(`${category}: 缺少专题名称`);
    if (!/^[0-9a-f]{32}$/.test(config.salt)) problems.push(`${category}: salt 格式不正确`);
    if (!/^[0-9a-f]{64}$/.test(config.hash)) problems.push(`${category}: hash 格式不正确`);
    if (!Number.isInteger(config.iterations) || config.iterations < 10000) problems.push(`${category}: 迭代次数过低`);
  }
}

for (const asset of ['js/protected-access.js', 'js/protected-access-config.js', 'css/protected-access.css']) {
  if (!fs.existsSync(path.join(ROOT, asset))) problems.push(`缺少资源文件 ${asset}`);
}

const archivesFile = path.join(ROOT, 'archives', 'index.html');
if (!fs.existsSync(archivesFile)) {
  problems.push('archives: 缺少阅读目录页');
} else {
  const html = fs.readFileSync(archivesFile, 'utf8');
  if (!html.includes('/css/protected-access.css')) problems.push('archives: 缺少门禁样式');
  if (!html.includes('/js/protected-access-config.js')) problems.push('archives: 缺少门禁配置脚本');
  if (!html.includes('/js/protected-access.js')) problems.push('archives: 缺少门禁逻辑脚本');
  for (const [sectionId, category] of Object.entries(ARCHIVE_SERIES)) {
    const sectionPattern = new RegExp(`<section\\b[^>]*\\bid=["']${sectionId}["'][^>]*>`, 'i');
    const tag = (html.match(sectionPattern) || [''])[0];
    if (!tag) problems.push(`archives: 缺少分区 #${sectionId}`);
    else {
      if (!tag.includes('protected-archive-section')) problems.push(`archives: #${sectionId} 缺少 protected-archive-section`);
      if (!tag.includes(`data-protected-archive="${category}"`)) problems.push(`archives: #${sectionId} 缺少 data-protected-archive`);
    }
    if (!html.includes(`data-protected-gate="${category}"`)) problems.push(`archives: ${category} 缺少分区门禁表单`);
  }
  if (injectArchivesGate(html) !== html) problems.push('archives: 门禁注入不幂等');
}

if (problems.length) {
  console.error('受保护专题门禁体检失败：\n  - ' + problems.join('\n  - '));
  process.exit(1);
}
console.log(`受保护专题门禁体检：${PROTECTED.length} 个专题页、归档页阅读目录与密码配置全部通过`);

'use strict';
/* 为指定专题页与归档页阅读目录注入隐藏门禁标记、样式与脚本。 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ASSET_VERSION = '11';
const PROTECTED = ['ai-agent', 'agent-design', 'system-design', 'agent-os', 'system-design-practice'];
const ARCHIVE_SERIES = {
  'series-engineering': 'ai-agent',
  'series-agent-design': 'agent-design',
  'series-system-design': 'system-design',
  'series-agent-os': 'agent-os',
  'series-system-design-practice': 'system-design-practice',
};

const ASSET_TAGS = [
  `  <link rel="stylesheet" href="/css/protected-access.css?v=${ASSET_VERSION}">`,
  `  <script src="/js/protected-access-config.js?v=${ASSET_VERSION}"></script>`,
  `  <script src="/js/protected-access.js?v=${ASSET_VERSION}"></script>`,
  '',
].join('\n');

const GATE_MARKUP = `    <section class="protected-gate" id="protected-gate" aria-labelledby="protected-gate-title">
      <div class="protected-gate-card">
        <div class="protected-gate-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <rect x="5" y="10" width="14" height="10" rx="2.5"></rect>
            <path d="M8 10V7.5a4 4 0 0 1 8 0V10"></path>
            <path d="M12 14.5v2"></path>
          </svg>
        </div>
        <p class="eyebrow">PROTECTED SERIES</p>
        <p class="protected-gate-series" data-protected-series-name></p>
        <h1 id="protected-gate-title">该专题受密码保护</h1>
        <p class="protected-gate-lead">输入访问密码后查看专题介绍与文章目录。</p>
        <form class="protected-gate-form" id="protected-gate-form" autocomplete="off">
          <label for="protected-gate-password">访问密码</label>
          <div class="protected-gate-row">
            <input
              id="protected-gate-password"
              name="password"
              type="password"
              autocomplete="current-password"
              required
            />
            <button type="submit" class="protected-gate-submit">解锁专题</button>
          </div>
          <p class="protected-gate-error" id="protected-gate-error" role="alert" hidden></p>
        </form>
        <p class="protected-gate-note">解锁状态仅在当前浏览器标签页内有效，关闭标签页后自动重新锁定。</p>
      </div>
    </section>`;

function archiveGateMarkup(category) {
  return `        <div class="protected-gate protected-gate--inline" data-protected-gate="${category}">
          <div class="protected-gate-card">
            <div class="protected-gate-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <rect x="5" y="10" width="14" height="10" rx="2.5"></rect>
                <path d="M8 10V7.5a4 4 0 0 1 8 0V10"></path>
                <path d="M12 14.5v2"></path>
              </svg>
            </div>
            <p class="eyebrow">PROTECTED SERIES</p>
            <p class="protected-gate-series" data-protected-series-name></p>
            <h2>该专题受密码保护</h2>
            <p class="protected-gate-lead">输入访问密码后查看该专题的阅读目录。</p>
            <form class="protected-gate-form" data-protected-form autocomplete="off">
              <p class="protected-gate-field-label">访问密码</p>
              <div class="protected-gate-row">
                <input
                  name="password"
                  type="password"
                  autocomplete="current-password"
                  aria-label="访问密码"
                  required
                />
                <button type="submit" class="protected-gate-submit">解锁专题</button>
              </div>
              <p class="protected-gate-error" role="alert" hidden></p>
            </form>
            <p class="protected-gate-note">解锁状态仅在当前浏览器标签页内有效，关闭标签页后自动重新锁定。</p>
          </div>
        </div>`;
}

function ensureAssets(html) {
  if (!html.includes('/css/protected-access.css')) {
    html = html.replace(/<\/head>/i, ASSET_TAGS + '</head>');
  }
  return html.replace(
    /(\/css\/protected-access\.css|\/js\/protected-access-config\.js|\/js\/protected-access\.js)\?v=\d+/g,
    `$1?v=${ASSET_VERSION}`
  );
}

function injectGate(html, category) {
  if (!PROTECTED.includes(category)) return html;

  if (!/<html[^>]*class="[^"]*protected-locked/.test(html)) {
    html = html.replace(/<html(\s[^>]*)?>/i, (match, attrs = '') => {
      if (/class="[^"]*"/.test(attrs)) {
        return `<html${attrs.replace(/class="([^"]*)"/, 'class="$1 protected-locked"')}>`;
      }
      return `<html${attrs} class="protected-locked">`;
    });
  }

  html = ensureAssets(html);

  if (!/data-protected-series=/.test(html)) {
    html = html.replace(/<body([^>]*)>/i, `<body$1 data-protected-series="${category}">`);
  }

  if (!html.includes('id="protected-gate"')) {
    html = html.replace(/([ \t]*)<main id="main"/, (match) => `${GATE_MARKUP}\n${match}`);
  }

  return html;
}

function injectArchivesGate(html) {
  html = ensureAssets(html);
  for (const [sectionId, category] of Object.entries(ARCHIVE_SERIES)) {
    const sectionPattern = new RegExp(`<section\\b[^>]*\\bid=["']${sectionId}["'][^>]*>`, 'i');
    if (!sectionPattern.test(html)) continue;

    html = html.replace(sectionPattern, (tag) => {
      let updated = tag;
      if (!/class="[^"]*protected-archive-section/.test(updated)) {
        updated = updated.replace(/class="([^"]*)"/, 'class="$1 protected-archive-section"');
      }
      if (!/data-protected-archive=/.test(updated)) {
        updated = updated.replace(/>$/, ` data-protected-archive="${category}">`);
      }
      return updated;
    });

    if (!html.includes(`data-protected-gate="${category}"`)) {
      html = html.replace(sectionPattern, (tag) => `${tag}\n${archiveGateMarkup(category)}`);
    }
  }
  return html;
}

function applyProtectedGates() {
  for (const category of PROTECTED) {
    const file = path.join(ROOT, 'categories', category, 'index.html');
    const before = fs.readFileSync(file, 'utf8');
    const after = injectGate(before, category);
    if (after !== before) fs.writeFileSync(file, after);
    console.log(`  categories/${category}/index.html ${after === before ? '已是最新' : '已注入门禁'}`);
  }

  const archivesFile = path.join(ROOT, 'archives', 'index.html');
  const archivesBefore = fs.readFileSync(archivesFile, 'utf8');
  const archivesAfter = injectArchivesGate(archivesBefore);
  if (archivesAfter !== archivesBefore) fs.writeFileSync(archivesFile, archivesAfter);
  console.log(`  archives/index.html ${archivesAfter === archivesBefore ? '已是最新' : '已注入门禁'}`);
}

if (require.main === module) {
  applyProtectedGates();
}

module.exports = { ASSET_VERSION, PROTECTED, ARCHIVE_SERIES, injectGate, injectArchivesGate, applyProtectedGates };

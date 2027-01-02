'use strict';
/* 生成「关于我」页面。
 *
 * 用法：node scripts/about/build.cjs
 *
 * 输入：
 *   scripts/about/shell.html   页面外壳（head、导航、页脚），中间留 <!--MAIN--> 标记
 *   scripts/about/data.cjs     页面文案与结构
 *   scripts/series-catalog.cjs 十二个专题的名称与顺序（唯一事实源）
 *   docs/article-manifest.json 各专题的篇数（正文基准）
 *
 * 输出：
 *   about/index.html
 *
 * 版式沿用原来的编辑式结构：hero、问题演进、五个关注方向、做事方式、工具箱、
 * 实践清单与联系。十二个专题按五类问题收在卡片里，不逐条展开。
 */

const fs = require('fs');
const path = require('path');
const data = require('./data.cjs');
const catalog = require('../series-catalog.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SHELL = path.join(ROOT, 'scripts/about/shell.html');
const MANIFEST = path.join(ROOT, 'docs/article-manifest.json');
const OUT = path.join(ROOT, 'about/index.html');

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const nl = (s) => s.replace(/\n/g, '<br />');

/* ---------- 数据 ---------- */

const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const counts = {};
manifest.forEach((r) => {
  counts[r.series] = (counts[r.series] || 0) + 1;
});
const totalArticles = manifest.length;
const totalSeries = catalog.SERIES.length;
const totalProjects = data.practice.list.length;

/* 受保护专题：来自 protected-gate.cjs 的唯一清单 */
const { PROTECTED, ASSET_VERSION } = require('../protected-gate.cjs');
const isProtected = (cat) => PROTECTED.includes(cat);

const seriesByCat = {};
catalog.SERIES.forEach((s) => {
  seriesByCat[s.cat] = s;
});

/* ---------- 片段 ---------- */

const rail = (index) =>
  '<div class="section-rail">\n' +
  '            <span class="section-index">' + esc(index) + '</span\n' +
  '            ><span class="rail-line"></span>\n' +
  '          </div>';

const heading = (title, lead, extra) =>
  '<div class="section-heading">\n' +
  '            <div>\n' +
  '              <h2 id="' + esc(title.id) + '">' + title.text + '</h2>\n' +
  (lead ? '              <p>' + esc(lead) + '</p>\n' : '') +
  '            </div>\n' +
  (extra || '') +
  '          </div>';

const arrowIcon = '<svg class="icon" aria-hidden="true"><use href="#i-arrow" /></svg>';
const lockIcon = () =>
  '<svg class="icon series-link-lock" aria-hidden="true"><use href="#i-lock" /></svg>';

/* ---------- 各段 ---------- */

function heroBlock() {
  const h = data.hero;
  const statOf = (key) => data.hero.stats.find((s) => s.key === key).label;
  const stats = [
    { n: totalArticles, label: statOf('articles') },
    { n: totalSeries, label: statOf('series') },
    { n: totalProjects, label: statOf('platforms') },
  ];
  return (
    '<section class="hero profile-hero" aria-labelledby="profile-title">\n' +
    '        <div class="content-width profile-opening">\n' +
    '          <div class="profile-intro">\n' +
    '            <p class="hero-eyebrow"><span></span> ' + esc(h.eyebrow) + '</p>\n' +
    '            <h1 id="profile-title">' + esc(h.title) + '<span>' + esc(h.titleAccent) + '</span></h1>\n' +
    '            <p class="profile-motto">' + h.motto.join('<br />') + '</p>\n' +
    '            <p class="profile-description">\n' +
    '              ' + h.description.join('<br />') + '\n' +
    '            </p>\n' +
    '            <div class="hero-actions">\n' +
    '              <a class="button button-primary" href="' + esc(h.primaryCta.href) + '"\n' +
    '                >' + esc(h.primaryCta.label) + '\n' +
    '                <svg class="icon" aria-hidden="true">\n' +
    '                  <use href="#i-external" /></svg></a\n' +
    '              ><a class="button button-text" href="' + esc(h.secondaryCta.href) + '"\n' +
    '                >' + esc(h.secondaryCta.label) + '\n' +
    '                <svg class="icon" aria-hidden="true"><use href="#i-arrow" /></svg\n' +
    '              ></a>\n' +
    '            </div>\n' +
    '            <dl class="profile-stats">\n' +
    stats
      .map(
        (s) =>
          '              <div><dt>' + s.n + '</dt><dd>' + esc(s.label) + '</dd></div>'
      )
      .join('\n') +
    '\n' +
    '            </dl>\n' +
    '          </div>\n' +
    '          <div class="portrait-space">\n' +
    '            <div class="portrait-orbits" aria-hidden="true">\n' +
    '              <i></i><i></i><i></i><span class="portrait-star">✦</span>\n' +
    '            </div>\n' +
    '            <img\n' +
    '              src="/uploads/avatar.webp"\n' +
    '              width="160"\n' +
    '              height="160"\n' +
    '              alt="JiFu Lian 的头像"\n' +
    '            /><span class="portrait-caption">ALWAYS ASK WHY.</span>\n' +
    '          </div>\n' +
    '        </div>\n' +
    '        <div class="profile-bottom content-width">\n' +
    '          <span>' + esc(h.bottom) + '</span\n' +
    '          ><a href="#journey">继续了解 ↓</a>\n' +
    '        </div>\n' +
    '      </section>'
  );
}

function journeyBlock() {
  const j = data.journey;
  const paragraphs = j.paragraphs.map((p) => '              <p>' + esc(p) + '</p>\n').join('');
  return (
    '<section\n' +
    '        class="section-space content-width"\n' +
    '        id="journey"\n' +
    '        aria-labelledby="journey-title"\n' +
    '      >\n' +
    '        ' + rail(j.index) + '\n' +
    '        <div class="profile-split">\n' +
    '          <div>\n' +
    '            <h2 id="journey-title">' + nl(j.title.join('\n')) + '</h2>\n' +
    '            <p class="profile-aside">' + esc(j.aside) + '</p>\n' +
    '          </div>\n' +
    '          <div class="profile-story">\n' +
    '            <p class="profile-lead">' + nl(j.lead.join('\n')) + '</p>\n' +
    paragraphs +
    '            <a class="text-link" href="' + esc(j.link.href) + '"\n' +
    '              >' + esc(j.link.label) + '\n' +
    '              <svg class="icon" aria-hidden="true"><use href="#i-arrow" /></svg\n' +
    '            ></a>\n' +
    '          </div>\n' +
    '        </div>\n' +
    '      </section>'
  );
}

function interestsBlock() {
  const it = data.interests;
  const rows = it.groups
    .map((g, i) => {
      const links = g.series
        .map((cat) => {
          const s = seriesByCat[cat];
          const guarded = isProtected(cat);
          return (
            '<a class="text-link" href="/categories/' + esc(cat) + '/"\n' +
            (guarded ? '                    data-protected-series-link="' + esc(cat) + '"\n' : '') +
            '                    ><span class="series-link-name">' + esc(s.name) + '</span>' +
            (guarded ? lockIcon() : '') +
            ' ↗</a\n' +
            '                  >'
          );
        })
        .join('');
      return (
        '              <div class="focus-row">\n' +
        '                <span class="focus-number">' + String(i + 1).padStart(2, '0') + '</span>\n' +
        '                <div>\n' +
        '                  <span class="eyebrow">' + esc(g.eyebrow) + '</span>\n' +
        '                  <h3>' + esc(g.title) + '</h3>\n' +
        '                  <p>\n' +
        '                    ' + esc(g.text) + '\n' +
        '                  </p>\n' +
        '                  <div class="focus-links">\n' +
        '                    ' + links + '\n' +
        '                  </div>\n' +
        '                </div>\n' +
        '              </div>'
      );
    })
    .join('\n');
  return (
    '<section\n' +
    '        class="profile-interests section-space"\n' +
    '        aria-labelledby="interests-title"\n' +
    '      >\n' +
    '        <div class="content-width">\n' +
    '          ' + rail(it.index) + '\n' +
    '          ' + heading({ id: 'interests-title', text: esc(it.title) }, it.lead) + '\n' +
    '          <div class="focus-list">\n' + rows + '\n' +
    '          </div>\n' +
    '        </div>\n' +
    '      </section>'
  );
}

function methodBlock() {
  const m = data.method;
  const steps = m.steps
    .map(
      (s, i) =>
        '          <article>\n' +
        '            <span class="method-index">' + String(i + 1).padStart(2, '0') + ' / ' + esc(s.en) + '</span>\n' +
        '            <h3>' + esc(s.title) + '</h3>\n' +
        '            <p>' + nl(s.q) + '</p>\n' +
        '            <div>' + esc(s.text) + '</div>\n' +
        '          </article>'
    )
    .join('\n');
  return (
    '<section\n' +
    '        class="section-space content-width"\n' +
    '        id="method"\n' +
    '        aria-labelledby="method-title"\n' +
    '      >\n' +
    '        ' + rail(m.index) + '\n' +
    '        ' + heading({ id: 'method-title', text: esc(m.title) }, m.lead) + '\n' +
    '        <div class="method-grid">\n' + steps + '\n' +
    '        </div>\n' +
    '      </section>'
  );
}

function toolkitBlock() {
  const t = data.toolkit;
  const rows = t.rows
    .map(
      (r) =>
        '              <div>\n' +
        '                <dt>' + esc(r.dt) + '</dt>\n' +
        '                <dd>' + esc(r.dd) + '</dd>\n' +
        '              </div>'
    )
    .join('\n');
  return (
    '<section\n' +
    '        class="profile-tools section-space"\n' +
    '        aria-labelledby="tools-title"\n' +
    '      >\n' +
    '        <div class="content-width">\n' +
    '          ' + rail(t.index) + '\n' +
    '          <div class="profile-split">\n' +
    '            <div>\n' +
    '              <h2 id="tools-title">' + esc(t.title) + '</h2>\n' +
    '              <p class="profile-aside">' + esc(t.aside) + '</p>\n' +
    '            </div>\n' +
    '            <dl class="tool-list">\n' + rows + '\n' +
    '            </dl>\n' +
    '          </div>\n' +
    '        </div>\n' +
    '      </section>'
  );
}

function practiceBlock() {
  const p = data.practice;
  const list = p.list
    .map(
      (item, i) =>
        '          <a\n' +
        '            href="' + esc(item.href) + '"\n' +
        '            target="_blank"\n' +
        '            rel="noopener noreferrer"\n' +
        '            ><span class="practice-number">' + String(i + 1).padStart(2, '0') + '</span>\n' +
        '            <div>\n' +
        '              <h3>' + esc(item.title) + '</h3>\n' +
        '              <p>' + esc(item.desc) + '</p>\n' +
        (item.solves ? '              <p class="practice-solves">' + esc(item.solves) + '</p>\n' : '') +
        '            </div>\n' +
        '            <span class="practice-tag">' + esc(item.tag) + '</span\n' +
        '            ><span aria-hidden="true">↗</span></a\n' +
        '          >'
    )
    .join('\n');
  const link =
    '          <a class="text-link" href="' + esc(p.link.href) + '"\n' +
    '            >' + esc(p.link.label) + '\n' +
    '            <svg class="icon" aria-hidden="true"><use href="#i-arrow" /></svg\n' +
    '          ></a>';
  return (
    '<section\n' +
    '        class="section-space content-width"\n' +
    '        id="practice"\n' +
    '        aria-labelledby="practice-title"\n' +
    '      >\n' +
    '        ' + rail(p.index) + '\n' +
    '        ' + heading({ id: 'practice-title', text: esc(p.title) }, p.lead, link) + '\n' +
    '        <div class="practice-list">\n' + list + '\n' +
    '        </div>\n' +
    '      </section>'
  );
}

function contactBlock() {
  const c = data.contact;
  const links = c.links
    .map(
      (l) =>
        '            <a\n' +
        '              href="' + esc(l.href) + '"\n' +
        '              target="_blank"\n' +
        '              rel="noopener noreferrer"\n' +
        '              >' + esc(l.label) + ' <span aria-hidden="true">↗</span></a\n' +
        '            >'
    )
    .join('\n');
  return (
    '<section\n' +
    '        class="profile-contact section-space"\n' +
    '        aria-labelledby="contact-title"\n' +
    '      >\n' +
    '        <div class="content-width">\n' +
    '          <span class="section-index">' + esc(c.index) + '</span>\n' +
    '          <h2 id="contact-title">' + nl(c.title.join('\n')) + '</h2>\n' +
    '          <p>\n' +
    '            ' + esc(c.text) + '\n' +
    '          </p>\n' +
    '          <div class="contact-links">\n' + links + '\n' +
    '          </div>\n' +
    '        </div>\n' +
    '      </section>'
  );
}

/* ---------- 组装 ---------- */

const main = [
  heroBlock(),
  journeyBlock(),
  interestsBlock(),
  methodBlock(),
  toolkitBlock(),
  practiceBlock(),
  contactBlock(),
].join('\n      ');

const shell = fs.readFileSync(SHELL, 'utf8');
if (!shell.includes('<!--MAIN-->')) throw new Error('外壳里没有 <!--MAIN--> 标记');

/* 受保护专题的链接需要门禁脚本与密码配置 */
const gateAssets =
  '  <link rel="stylesheet" href="/css/protected-access.css?v=' + ASSET_VERSION + '">\n' +
  '  <script src="/js/protected-access-config.js?v=' + ASSET_VERSION + '"></script>\n' +
  '  <script src="/js/protected-access.js?v=' + ASSET_VERSION + '"></script>\n';

let page = shell.replace('<!--MAIN-->', '<main id="main">\n      ' + main + '\n    </main>');
page = page.replace('</head>', gateAssets + '</head>');

/* 博客面板的专题入口直接由专题清单生成：外壳里那一份只是占位，
 * 改专题名或顺序时不必再手工改 shell.html。 */
{
  const open = '<div class="blog-panel-grid">';
  const from = page.indexOf(open);
  if (from < 0) throw new Error('外壳里找不到博客面板');
  const to = page.indexOf('</div>', from + open.length);
  if (to < 0) throw new Error('博客面板没有闭合');
  page = page.slice(0, from + open.length) + '\n' + catalog.panelGrid() + '\n              ' + page.slice(to);
}

fs.writeFileSync(OUT, page);
console.log(
  '写入 about/index.html · 专题 ' + totalSeries + ' 个 · 文章 ' + totalArticles +
    ' 篇 · 项目 ' + totalProjects + ' 个'
);

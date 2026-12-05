/* Run with playwright-cli run-code --filename=scripts/verify-series-order.js after opening the local site.
 *
 * 十个专题的名称与展示顺序必须在四处一致：首页专题卡、博客面板、归档页的
 * 品类链接与阅读路径、专题页的「探索其他专题」。
 *
 * 期望值从 scripts/series-catalog.cjs 直接读——那是专题名称与顺序的唯一事实源，
 * 改完那里重跑 integrate 脚本，再跑这个检查确认四处已经一致。
 */
async (page) => {
  const base = 'http://127.0.0.1:4000';
  const catalog = await (await page.request.get(base + '/scripts/series-catalog.cjs')).text();
  const EXPECT = [...catalog.matchAll(/name: '([^']+)'/g)].map((m) => m[1]);
  if (EXPECT.length !== 10) throw new Error('专题清单读出来是 ' + EXPECT.length + ' 条，不是 10 条');

  const out = [];
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
    out.push(message);
  };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  /* 1. 首页「十条路径」专题卡 */
  await page.goto(base + '/', { waitUntil: 'load' });
  const cards = await page.locator('.series-grid .series-card h4').allTextContents();
  check(same(cards, EXPECT), '首页专题卡顺序：' + cards.join(' / '));

  /* 2. 每页右上角的博客面板 */
  await page.locator('.blog-disclosure summary').click();
  const panel = await page.locator('.blog-panel-grid strong').allTextContents();
  check(same(panel, EXPECT), '博客面板顺序：' + panel.join(' / '));
  await page.keyboard.press('Escape');

  /* 3. 归档页品类链接与 4. 归档页阅读路径小节 */
  await page.goto(base + '/archives/', { waitUntil: 'load' });
  const topics = await page.locator('nav[aria-label="专题导航"] .topic-link span').allTextContents();
  check(same(topics, EXPECT), '归档品类链接顺序：' + topics.join(' / '));
  const sections = await page.locator('.archive-series-section .reading-section-head h2').allTextContents();
  check(same(sections, EXPECT), '归档阅读路径顺序：' + sections.join(' / '));

  /* 5. 十个专题页的「探索其他专题」 */
  const cats = [...catalog.matchAll(/cat: '([a-z-]+)'/g)].map((m) => m[1]);
  for (const cat of cats) {
    await page.goto(base + '/categories/' + cat + '/', { waitUntil: 'load' });
    const names = (await page.locator('.agent-related-grid h3').allTextContents()).map((t) =>
      t.split('↗')[0].trim()
    );
    const want = EXPECT.filter((n, i) => cats[i] !== cat);
    check(same(names, want), '/categories/' + cat + '/ 探索其他专题顺序：' + names.join(' / '));
    check(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      '/categories/' + cat + '/ 无横向溢出'
    );
  }

  /* 6. 文章页的面包屑、分类归属与「返回专题」 */
  for (const [url, name] of [
    ['/2026/08/06/ai-programming-engineering/', 'AI 编程工程实践手记'],
    ['/2026/11/26/agent-design-01-text2sql/', 'AI 智能体系统设计手记'],
    ['/2026/11/07/openclaw-01-overview/', 'OpenClaw 源码手记'],
    ['/2026/05/21/claude-code-01-overview/', 'Claude Code 源码手记'],
    ['/2026/06/10/observable-security-01-00-intro-brief/', '智能安全运营产品设计手记'],
    ['/2026/06/13/observable-ops-01-01-product-overview/', '智能系统运维产品设计手记'],
    ['/2026/12/02/partner-01-product-positioning/', '企智搭 · 数字伙伴产品设计手记'],
    ['/2026/12/10/platform-01-module-map/', '企智搭 · 智能中台产品设计手记'],
    ['/2026/12/23/system-design-01-what-is-architecture/', '软件系统设计笔记'],
    ['/2026/12/27/system-design-practice-01-methodology-playbook/', '系统设计实战手记'],
  ]) {
    await page.goto(base + url, { waitUntil: 'load' });
    const crumb = (await page.locator('.article-breadcrumb a').last().textContent()).trim();
    check(crumb === name, url + ' 面包屑：' + crumb);
    const back = (await page.locator('.article-series-return').textContent()).trim();
    check(back.includes(name), url + ' 返回链接：' + back);
    const category = (await page.locator('.post-meta a[href^="/categories/"]').first().textContent()).trim();
    check(category === name, url + ' 分类：' + category);
  }

  return { passed: out.length, out };
}

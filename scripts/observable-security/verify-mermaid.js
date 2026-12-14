async (page) => {
  const base = 'http://127.0.0.1:4000';
  const manifest = await (await page.request.get(base + '/docs/article-manifest.json')).json();
  const urls = manifest.filter((r) => r.series === 'observable-security').map((r) => r.url);
  const failures = [];
  const errors = [];
  const rows = [];
  page.on('pageerror', (e) => errors.push({ url: page.url(), message: e.message }));
  /* 用本地 /lib/mermaid.min.js，避免 CDN 抖动拖慢逐页验证 */
  await page.route('https://cdn.jsdelivr.net/**', (route) => route.abort());
  for (const url of urls) {
    try {
      await page.goto(base + url, { waitUntil: 'domcontentloaded' });
      await page.setViewportSize({ width: 1440, height: 900 });
      const total = await page.locator('.mermaid').count();
      if (total === 0) {
        failures.push({ url, issue: 'no mermaid diagram' });
        continue;
      }
      await page.evaluate(async () => {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
          const pending = [...document.querySelectorAll('.mermaid')].filter(
            (n) => !n.querySelector('svg') && !n.classList.contains('mermaid-error')
          );
          if (!pending.length) break;
          for (const el of pending) {
            el.scrollIntoView({ block: 'center' });
            await new Promise((r) => setTimeout(r, 80));
          }
          await new Promise((r) => setTimeout(r, 150));
        }
      });
      const drawn = await page.locator('.mermaid svg').count();
      const errored = await page.locator('.mermaid-error').count();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      rows.push({ url, total, drawn, errored, overflow });
      if (total !== drawn) failures.push({ url, issue: 'mermaid not drawn', total, drawn });
      if (errored > 0) failures.push({ url, issue: 'mermaid error', errored });
      if (overflow) failures.push({ url, issue: 'horizontal overflow' });
    } catch (e) {
      failures.push({ url, issue: 'page error', message: e.message });
      break;
    }
  }
  return { rows, failures, errors };
}

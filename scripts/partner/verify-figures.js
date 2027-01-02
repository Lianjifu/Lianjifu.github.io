async(page)=>{
  const base = 'http://127.0.0.1:4000';
  const url = base + '/2026/12/05/partner-14-overall-architecture/';
  const failures = [];
  const errors = [];

  await page.goto(url, { waitUntil: 'load' });

  /* 插图是 lazy 加载的：先滚到底，把所有图都触发出来 */
  await page.evaluate(async () => {
    let last = -1;
    for (let i = 0; i < 200; i++) {
      window.scrollBy(0, Math.round(window.innerHeight * 0.8));
      await new Promise((r) => setTimeout(r, 150));
      const y = Math.round(window.scrollY);
      if (y === last) break;
      last = y;
    }
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(
    () => [...document.querySelectorAll('.partner-figure img')].every((i) => i.complete),
    null,
    { timeout: 20000 }
  );
  await page.waitForTimeout(500);

  /* 1. 插图全部加载出来，且都有图注 */
  const figures = await page.$$eval('.partner-figure', (els) =>
    els.map((el) => {
      const img = el.querySelector('img');
      const cap = el.querySelector('figcaption');
      return {
        src: img ? img.getAttribute('src') : null,
        w: img ? img.naturalWidth : 0,
        h: img ? img.naturalHeight : 0,
        cap: cap ? cap.textContent.trim() : '',
        cls: el.className,
      };
    })
  );
  figures.forEach((f) => {
    if (!f.src) failures.push('插图没有 src');
    else if (!f.w || !f.h) failures.push('插图没有加载出来：' + f.src);
    if (!f.cap) failures.push('插图没有图注：' + f.src);
  });

  /* 2. 两张 archify 密图按自然宽度绘制，其余铺满栏宽 */
  figures.forEach((f) => {
    const wide = f.cls.includes('partner-figure--wide');
    if (wide && f.w < 900) failures.push('标成宽图但画布不宽：' + f.src);
    if (!wide && f.w > 1100) failures.push('标成窄图但画布很宽：' + f.src);
  });

  /* 3. 密图是动的：两次截图必须不同 */
  const wideFigures = await page.$$('.partner-figure--wide img');
  for (const img of wideFigures) {
    const src = await img.getAttribute('src');
    const a = await img.screenshot();
    await page.waitForTimeout(700);
    const b = await img.screenshot();
    if (a.equals(b)) failures.push('密图没有动画（两次截图相同）：' + src);
  }

  /* 4. 1440 与 390 都没有横向溢出 */
  for (const w of [1440, 390]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => {
      const de = document.documentElement;
      const wide = [];
      document.querySelectorAll('.post-body *').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.right > de.clientWidth + 1 || r.left < -1) {
          wide.push(el.tagName + '.' + (el.className || '').toString().slice(0, 40) + ' right=' + Math.round(r.right));
        }
      });
      return { scroll: de.scrollWidth, client: de.clientWidth, wide: wide.slice(0, 6) };
    });
    if (overflow.scroll > overflow.client + 1) {
      failures.push(w + 'px 横向溢出：' + overflow.scroll + ' > ' + overflow.client + ' · ' + overflow.wide.join(' | '));
    }
  }

  /* 5. 目录条数与正文标题数一致 */
  const tocCount = await page.$$eval('.reading-toc-link', (els) => els.length);
  const headCount = await page.$$eval('.post-body h2[id], .post-body h3[id], .post-body h4[id]', (els) => els.length);
  if (tocCount !== headCount) failures.push('目录 ' + tocCount + ' 条 ≠ 标题 ' + headCount + ' 个');

  return { figures: figures.length, tocCount, headCount, failures, errors };
}

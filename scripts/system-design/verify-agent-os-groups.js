async (page) => {
  /* Agent OS 设计手记的分组导航体检：
   *   1. 专题页是不是六组，组 id、组名、组序号（01–06）与组内篇号是否对得上
   *   2. 侧栏分组导航点下去，滚动位置是不是落到对应那一组
   *   3. 归档页的分篇卡是不是同样六张、名称与顺序一致
   *   4. 每篇文章页的 kicker 与所属分组是否一致
   *   5. 1440px 与 390px 下有没有横向溢出
   *
   * 专题页带密码门禁，未解锁时 main#main 是 display:none，量不到布局；
   * 这里把 protected-locked 摘掉再量——解锁路径做的正是同一件事。
   */
  const base = 'http://127.0.0.1:4000';
  const groups = [
    { key: 'agent-os-method', name: '设计方法论', serial: '01', first: '00', last: '04' },
    { key: 'agent-os-core', name: '总览与内核能力', serial: '02', first: '05', last: '09' },
    { key: 'agent-os-runtime', name: '平台资产与执行运行时', serial: '03', first: '10', last: '14' },
    { key: 'agent-os-access', name: '接入与治理', serial: '04', first: '15', last: '18' },
    { key: 'agent-os-collab', name: '协作与事件', serial: '05', first: '19', last: '20' },
    { key: 'agent-os-evolution', name: '能力演进与自我优化', serial: '06', first: '21', last: '21' },
  ];
  const failures = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push({ message: e.message }));

  const unlock = async () => {
    await page.evaluate(() => document.documentElement.classList.remove('protected-locked'));
  };

  /* 1. 专题页 */
  await page.goto(base + '/categories/agent-os/', { waitUntil: 'load' });
  await unlock();
  const sections = await page.evaluate(() =>
    [...document.querySelectorAll('.code-chapters .code-chapter')].map((s) => ({
      id: s.id,
      title: (s.querySelector('h2') || {}).textContent || '',
      count: (s.querySelector('.code-chapter-head span') || {}).textContent || '',
      nums: [...s.querySelectorAll('.code-entry-number')].map((n) => n.textContent.trim()),
    }))
  );
  if (sections.length !== groups.length) {
    failures.push({ issue: 'group count', expected: groups.length, actual: sections.length });
  }
  groups.forEach((g, i) => {
    const s = sections[i];
    if (!s) {
      failures.push({ issue: 'group missing', key: g.key });
      return;
    }
    if (s.id !== g.key) failures.push({ issue: 'group id', expected: g.key, actual: s.id });
    if (s.title.trim() !== g.name) failures.push({ issue: 'group name', expected: g.name, actual: s.title.trim() });
    if (s.nums.length === 0) failures.push({ issue: 'group empty', key: g.key });
    if (s.nums[0] !== g.first) failures.push({ issue: 'group first number', expected: g.first, actual: s.nums[0] });
    if (s.nums[s.nums.length - 1] !== g.last) failures.push({ issue: 'group last number', expected: g.last, actual: s.nums[s.nums.length - 1] });
  });

  /* 侧栏序号与组名 */
  const nav = await page.evaluate(() =>
    [...document.querySelectorAll('.code-sidebar .chapter-link')].map((a) => ({
      href: a.getAttribute('href'),
      serial: (a.querySelector('span') || {}).textContent || '',
      name: a.childNodes[1] ? a.childNodes[1].textContent.trim() : '',
      count: (a.querySelector('small') || {}).textContent || '',
    }))
  );
  if (nav.length !== groups.length) failures.push({ issue: 'nav count', expected: groups.length, actual: nav.length });
  groups.forEach((g, i) => {
    const n = nav[i];
    if (!n) return;
    if (n.href !== '#' + g.key) failures.push({ issue: 'nav href', expected: '#' + g.key, actual: n.href });
    if (n.serial.trim() !== g.serial) failures.push({ issue: 'nav serial', expected: g.serial, actual: n.serial.trim() });
    if (n.name !== g.name) failures.push({ issue: 'nav name', expected: g.name, actual: n.name });
  });

  /* 2. 点侧栏导航，滚动位置要落到对应那一组（侧栏只在桌面宽度下出现） */
  const target = groups[3];
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(200);
  await page.evaluate(() => window.scrollTo(0, 0));
  /* 平滑滚动要滚完整段距离，等它落定再量 */
  await page.click(`.code-sidebar .chapter-link[href="#${target.key}"]`);
  await page.waitForTimeout(1500);
  const landed = await page.evaluate((key) => {
    const el = document.getElementById(key);
    if (!el) return { ok: false, reason: 'no section' };
    const r = el.getBoundingClientRect();
    return { ok: Math.abs(r.top) < 220, top: Math.round(r.top) };
  }, target.key);
  if (!landed.ok) failures.push({ issue: 'nav anchor does not land', key: target.key, detail: landed });

  /* 3. 归档页的六张分篇卡 */
  await page.goto(base + '/archives/', { waitUntil: 'load' });
  const cards = await page.evaluate(() => {
    const sec = document.getElementById('series-agent-os');
    if (!sec) return null;
    return [...sec.querySelectorAll('.archive-card')].map((c) => ({
      title: (c.querySelector('.archive-card-title span') || {}).textContent || '',
      sub: (c.querySelector('.archive-card-sub') || {}).textContent || '',
      nums: [...c.querySelectorAll('.archive-num')].map((n) => n.textContent.trim()),
    }));
  });
  if (!cards) failures.push({ issue: 'archives section missing' });
  else {
    if (cards.length !== groups.length) failures.push({ issue: 'archives card count', expected: groups.length, actual: cards.length });
    groups.forEach((g, i) => {
      const c = cards[i];
      if (!c) return;
      if (!c.title.includes(g.name)) failures.push({ issue: 'archives card name', expected: g.name, actual: c.title });
      if (c.nums[0] !== g.first) failures.push({ issue: 'archives card first number', expected: g.first, actual: c.nums[0] });
    });
  }

  /* 4–5. 22 篇文章页：kicker 与分组一致，且没有横向溢出 */
  const manifest = await (await page.request.get(base + '/docs/article-manifest.json')).json();
  const urls = manifest
    .filter((r) => r.series === 'agent-os' && /agent-os-(?:0\d|[12]\d)-/.test(r.url))
    .sort((a, b) => a.order - b.order)
    .map((r) => r.url);
  const kickerOf = { '00': groups[0], '01': groups[0], '02': groups[0], '03': groups[0], '04': groups[0] };
  ['05', '06', '07', '08', '09'].forEach((n) => (kickerOf[n] = groups[1]));
  ['10', '11', '12', '13', '14'].forEach((n) => (kickerOf[n] = groups[2]));
  ['15', '16', '17', '18'].forEach((n) => (kickerOf[n] = groups[3]));
  ['19', '20'].forEach((n) => (kickerOf[n] = groups[4]));
  ['21'].forEach((n) => (kickerOf[n] = groups[5]));
  const rows = [];
  for (const url of urls) {
    const num = (url.match(/agent-os-(\d\d)-/) || [])[1];
    await page.goto(base + url, { waitUntil: 'load' });
    await unlock();
    const kicker = await page.evaluate(() => {
      const el = document.querySelector('.article-kicker');
      return el ? el.textContent.trim() : '';
    });
    const expected = kickerOf[num] ? kickerOf[num].name + ' ' + num + ' ·' : '';
    if (kicker !== expected) failures.push({ issue: 'kicker mismatch', url, expected, actual: kicker });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(120);
    const over1440 = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(180);
    const over390 = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    rows.push({ url, kicker, overflow1440: over1440, overflow390: over390 });
    if (over1440) failures.push({ issue: 'horizontal overflow at 1440px', url });
    if (over390) failures.push({ issue: 'horizontal overflow at 390px', url });
  }

  /* 专题页自身的溢出 */
  await page.goto(base + '/categories/agent-os/', { waitUntil: 'load' });
  await unlock();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(150);
  const cat1440 = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  const cat390 = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  if (cat1440) failures.push({ issue: 'category page overflow at 1440px' });
  if (cat390) failures.push({ issue: 'category page overflow at 390px' });

  return { groups: groups.length, pages: urls.length, sections, nav, cards, rows, failures, errors };
}

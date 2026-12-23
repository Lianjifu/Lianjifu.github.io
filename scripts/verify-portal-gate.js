async(page)=>{
 const base='http://127.0.0.1:4000';
 const failures=[],errors=[];
 page.on('pageerror',e=>errors.push({url:page.url(),message:e.message}));

 /* 1. 首页专题卡：受保护的先弹密码框 */
 await page.goto(base+'/?t='+Date.now(),{waitUntil:'load'});
 await page.waitForTimeout(600);
 const cardGuarded=await page.locator('.series-grid a[data-protected-series-link]').count();
 const cardPlain=await page.locator('.series-grid a:not([data-protected-series-link])').count();
 let cardDialog=false, cardStayed=true;
 if(cardGuarded){
  await page.locator('.series-grid a[data-protected-series-link]').first().click();
  await page.waitForTimeout(400);
  cardDialog=await page.evaluate(()=>{const d=document.getElementById('protected-dialog');return !!d&&!d.hidden;});
  cardStayed=await page.evaluate(()=>location.pathname==='/');
  if(cardDialog){
   await page.fill('#protected-dialog-password','wrong-password-for-check');
   await page.click('.protected-dialog button[type=submit]');
   await page.waitForTimeout(900);
   const rejected=await page.evaluate(()=>{const e=document.querySelector('#protected-dialog .protected-gate-error');return !!(e&&!e.hidden);});
   if(!rejected)failures.push({issue:'homepage card: wrong password not rejected'});
   await page.click('.protected-dialog-close');
   await page.waitForTimeout(200);
  }
 }
 if(!cardDialog)failures.push({issue:'homepage card: password dialog not shown'});
 if(!cardStayed)failures.push({issue:'homepage card: navigated before unlock'});

 /* 未受保护的专题卡直接进入 */
 if(cardPlain){
  await page.locator('.series-grid a:not([data-protected-series-link])').first().click();
  await page.waitForTimeout(1200);
  const plainPath=page.url();
  if(!/\/categories\/[a-z-]+\/$/.test(plainPath))failures.push({issue:'plain card did not navigate',plainPath});
 }else failures.push({issue:'no plain series card on homepage'});

 /* 2. 博客面板：受保护入口先弹密码框 */
 await page.goto(base+'/archives/?t='+Date.now(),{waitUntil:'load'});
 await page.waitForTimeout(600);
 const panelGuarded=await page.locator('.blog-panel-grid a[data-protected-series-link]').count();
 const panelPlain=await page.locator('.blog-panel-grid a:not([data-protected-series-link])').count();
 let panelDialog=false, panelStayed=true;
 if(panelGuarded){
  const link=page.locator('.blog-panel-grid a[data-protected-series-link]').first();
  await page.locator('details.blog-disclosure').first().evaluate(d=>{d.open=true;});
  await page.waitForTimeout(200);
  await link.scrollIntoViewIfNeeded();
  await link.click();
  await page.waitForTimeout(400);
  panelDialog=await page.evaluate(()=>{const d=document.getElementById('protected-dialog');return !!d&&!d.hidden;});
  panelStayed=await page.evaluate(()=>location.pathname==='/archives/');
  if(panelDialog){
   await page.click('.protected-dialog-close');
   await page.waitForTimeout(200);
  }
 }
 if(!panelDialog)failures.push({issue:'blog panel: password dialog not shown'});
 if(!panelStayed)failures.push({issue:'blog panel: navigated before unlock'});

 return {cardGuarded,cardPlain,panelGuarded,panelPlain,cardDialog,panelDialog,failures,errors};
}

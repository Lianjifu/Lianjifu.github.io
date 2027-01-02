async(page)=>{
 const base='http://127.0.0.1:4000';
 const manifest=await (await page.request.get(base+'/docs/article-manifest.json')).json();
 const urls=manifest
  .filter(r=>r.series==='agent-os'&&/agent-os-(?:0\d|[12]\d)-/.test(r.url))
  .sort((a,b)=>a.order-b.order)
  .map(r=>r.url);
 const failures=[],errors=[],rows=[];
 if(urls.length!==22)failures.push({url:'manifest',issue:'count',count:urls.length});
 /* 浏览器会把加载失败的图缓存下来：修好文件后不关缓存，重跑仍然报「没加载」。 */
 try{const cdp=await page.context().newCDPSession(page);await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});}catch(e){}
 page.on('pageerror',e=>errors.push({url:page.url(),message:e.message}));
 for(const url of urls){
  await page.goto(base+url,{waitUntil:'load'});
  await page.setViewportSize({width:1440,height:900});
  const figureTotal=await page.locator('.post-body .sd-figure img').count();
  for(let i=0;i<figureTotal;i++){
   await page.locator('.post-body .sd-figure img').nth(i).scrollIntoViewIfNeeded();
   await page.waitForTimeout(150);
  }
  if(figureTotal){
   await page.waitForFunction(
    ()=>[...document.querySelectorAll('.post-body .sd-figure img')].every(i=>i.complete&&i.naturalWidth>0),
    null,
    {timeout:20000}
   ).catch(()=>{});
  }
  const figureBroken=await page.evaluate(()=>[...document.querySelectorAll('.post-body .sd-figure img')].filter(i=>!(i.complete&&i.naturalWidth>0)).map(i=>i.getAttribute('src')));
  const overflow1440=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(250);
  const overflow390=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
  rows.push({url,figures:figureTotal,brokenFigures:figureBroken.length,overflow1440,overflow390});
  if(figureTotal<2)failures.push({url,issue:'too few figures',figures:figureTotal});
  if(figureBroken.length)failures.push({url,issue:'svg figure not loaded',files:figureBroken});
  if(overflow1440)failures.push({url,issue:'horizontal overflow at 1440px'});
  if(overflow390)failures.push({url,issue:'horizontal overflow at 390px'});
 }
 return {pages:urls.length,rows,failures,errors};
}

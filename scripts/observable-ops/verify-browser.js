async(page)=>{
 const base='http://127.0.0.1:4000';
 const manifest=await (await page.request.get(base+'/docs/article-manifest.json')).json();
 const urls=manifest.filter(r=>r.series==='observable-ops').map(r=>r.url);
 const failures=[],errors=[],rows=[];
 page.on('pageerror',e=>errors.push({url:page.url(),message:e.message}));
 if(urls.length!==27)failures.push({url:'manifest',issue:'count',count:urls.length});
 for(const url of urls){
  await page.goto(base+url,{waitUntil:'load'});
  await page.setViewportSize({width:1440,height:900});
  const total=await page.locator('.mermaid').count();
  for(let i=0;i<total;i++){
   await page.locator('.mermaid').nth(i).scrollIntoViewIfNeeded();
   await page.waitForTimeout(300);
  }
  await page.waitForFunction(
   t=>document.querySelectorAll('.mermaid svg').length>=t,
   total,
   {timeout:90000}
  ).catch(()=>{});
  const drawn=await page.locator('.mermaid svg').count();
  const errored=await page.locator('.mermaid-error').count();
  const figureTotal=await page.locator('.post-body .oc-figure img').count();
  for(let i=0;i<figureTotal;i++){
   await page.locator('.post-body .oc-figure img').nth(i).scrollIntoViewIfNeeded();
   await page.waitForTimeout(150);
  }
  if(figureTotal){
   await page.waitForFunction(
    ()=>[...document.querySelectorAll('.post-body .oc-figure img')].every(i=>i.complete&&i.naturalWidth>0),
    null,
    {timeout:15000}
   ).catch(()=>{});
  }
  const figureBroken=await page.evaluate(()=>[...document.querySelectorAll('.post-body .oc-figure img')].filter(i=>!(i.complete&&i.naturalWidth>0)).map(i=>i.getAttribute('src')));
  const callouts=await page.locator('.oc-callout').count();
  const h4=await page.locator('.post-body h4').count();
  const overflow1440=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(200);
  const overflow390=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
  rows.push({url,total,drawn,errored,figures:figureTotal,brokenFigures:figureBroken.length,callouts,h4,overflow1440,overflow390});
  if(total!==drawn)failures.push({url,issue:'mermaid not drawn',total,drawn});
  if(errored>0)failures.push({url,issue:'mermaid error',errored});
  if(figureTotal<3)failures.push({url,issue:'too few figures',figures:figureTotal});
  if(figureBroken.length)failures.push({url,issue:'svg figure not loaded',files:figureBroken});
  if(h4<6)failures.push({url,issue:'too few sub-sections',h4});
  if(overflow1440)failures.push({url,issue:'horizontal overflow at 1440px'});
  if(overflow390)failures.push({url,issue:'horizontal overflow at 390px'});
 }
 return {pages:urls.length,rows,failures,errors};
}

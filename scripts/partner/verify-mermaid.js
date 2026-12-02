async(page)=>{
 const base='http://127.0.0.1:4000';
 const manifest=await (await page.request.get(base+'/docs/article-manifest.json')).json();
 const urls=manifest.filter(r=>r.series==='digital-partner').map(r=>r.url);
 const failures=[],errors=[],rows=[];
 page.on('pageerror',e=>errors.push({url:page.url(),message:e.message}));
 for(const url of urls){
  await page.goto(base+url,{waitUntil:'load'});
  await page.setViewportSize({width:1440,height:900});
  const total=await page.locator('.mermaid').count();
  /* 按需加载：图示靠 IntersectionObserver 触发，滚过视口才画。
     逐张图滚进视口，而不是滚固定像素数——长文里靠后的图会被漏掉。 */
  for(let i=0;i<total;i++){
   await page.locator('.mermaid').nth(i).scrollIntoViewIfNeeded();
   await page.waitForTimeout(400);
  }
  /* Mermaid 走 CDN 优先、本地资源回退：CDN 慢的时候图示会晚些才画出来，
     等它画完再统计，别用固定等待，否则慢网下会误判成没画出来 */
  await page.waitForFunction(
   t=>document.querySelectorAll('.mermaid svg').length>=t,
   total,
   {timeout:90000}
  ).catch(()=>{});
  const drawn=await page.locator('.mermaid svg').count();
  const errored=await page.locator('.mermaid-error').count();
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
  rows.push({url,total,drawn,errored,overflow});
  if(total!==drawn)failures.push({url,issue:'mermaid not drawn',total,drawn});
  if(errored>0)failures.push({url,issue:'mermaid error',errored});
  if(overflow)failures.push({url,issue:'horizontal overflow'});
 }
 return {rows,failures,errors};
}

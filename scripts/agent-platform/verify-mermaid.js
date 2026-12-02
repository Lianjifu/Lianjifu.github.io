async(page)=>{
 const base='http://127.0.0.1:4000';
 const manifest=await (await page.request.get(base+'/docs/article-manifest.json')).json();
 const urls=manifest.filter(r=>r.series==='agent-platform').map(r=>r.url);
 const failures=[],errors=[],rows=[];
 page.on('pageerror',e=>errors.push({url:page.url(),message:e.message}));
 for(const url of urls){
  await page.goto(base+url,{waitUntil:'load'});
  await page.setViewportSize({width:1440,height:900});
  const total=await page.locator('.mermaid').count();
  /* 按需加载：真实滚轮滚到底，逼出 IntersectionObserver 的绘制 */
  for(let i=0;i<16;i++){await page.mouse.wheel(0,600);await page.waitForTimeout(150);}
  await page.waitForTimeout(2500);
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

async(page)=>{
 const base='http://127.0.0.1:4000';
 const targets=[
   {no:'01', slug:'/2027/01/01/agent-design-01-methodology/'},
   {no:'02', slug:'/2027/01/01/agent-design-02-agent-architecture/'},
   {no:'03', slug:'/2027/01/01/agent-design-03-agent-patterns/'},
   {no:'04', slug:'/2026/11/26/agent-design-04-text2sql/'},
   {no:'05', slug:'/2026/11/26/agent-design-05-rag/'},
   {no:'06', slug:'/2026/11/26/agent-design-06-customer-service/'},
   {no:'07', slug:'/2026/11/26/agent-design-07-marketing/'},
 ];
 const failures=[],errors=[];
 page.on('pageerror',e=>errors.push({url:page.url(),message:e.message}));
 const summary=[];
 for(const t of targets){
   const url=base+t.slug;
   await page.goto(url,{waitUntil:'load'});
   await page.waitForTimeout(1500);
   const height=await page.evaluate(()=>document.body.scrollHeight);
   for(let y=0;y<height;y+=500){await page.evaluate(v=>window.scrollTo(0,v),y);await page.waitForTimeout(250);}
   await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
   await page.waitForTimeout(3000);
   for(let i=0;i<6;i++){
     await page.waitForTimeout(2500);
     const pending=await page.evaluate(()=>[...document.querySelectorAll('.ad-figure img')].filter(i=>!i.naturalWidth).length+document.querySelectorAll('.mermaid:not(:has(svg))').length);
     if(!pending)break;
   }
   const figs=await page.evaluate(()=>[...document.querySelectorAll('.ad-figure img')].map(i=>({src:i.getAttribute('src'),w:i.naturalWidth})));
   figs.forEach(f=>{if(!f.w)failures.push({no:t.no,issue:'svg not loaded',src:f.src});});
   const mermaid=await page.evaluate(()=>[...document.querySelectorAll('.mermaid')].map(m=>({svg:!!m.querySelector('svg'),text:m.textContent.slice(0,30)})));
   mermaid.forEach(m=>{if(!m.svg)failures.push({no:t.no,issue:'mermaid not rendered',text:m.text});});
   for(const width of [1440,390]){
     await page.setViewportSize({width,height:900});
     await page.waitForTimeout(500);
     if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))
       failures.push({no:t.no,issue:'horizontal overflow',width});
   }
   const toc=await page.locator('.reading-toc a').count();
   const heads=await page.locator('.post-body h2[id],.post-body h3[id]').count();
   if(toc!==heads)failures.push({no:t.no,issue:'toc mismatch',toc,heads});
   summary.push({no:t.no,figures:figs.length,mermaid:mermaid.length,toc,heads});
 }
 return {articles:summary,failures,errors};
}

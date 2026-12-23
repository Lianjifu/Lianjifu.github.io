async(page)=>{
 const base='http://127.0.0.1:4000';
 const failures=[],errors=[];
 page.on('pageerror',e=>errors.push({url:page.url(),message:e.message}));
 await page.setViewportSize({width:1280,height:900});
 await page.goto(base+'/about/?t='+Date.now(),{waitUntil:'load'});
 const sections=await page.locator('main section').count();
 const focusRows=await page.locator('.focus-row').count();
 const practice=await page.locator('.practice-list > a').count();
 const stats=await page.locator('.profile-stats > div').count();
 
 const overflow1440=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
 await page.setViewportSize({width:390,height:844});
 await page.waitForTimeout(300);
 const overflow390=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
 if(sections!==7)failures.push({issue:'section count',sections});
 if(focusRows!==5)failures.push({issue:'focus rows',focusRows});
 if(practice!==5)failures.push({issue:'practice items',practice});
 if(stats!==3)failures.push({issue:'hero stats',stats});

 if(overflow1440)failures.push({issue:'horizontal overflow at 1440px'});
 if(overflow390)failures.push({issue:'horizontal overflow at 390px'});
 return {sections,focusRows,practice,stats,failures,errors};
}

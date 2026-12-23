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
 
 /* 受保护专题：链接带锁标记，点击先出密码框而不是直接进入 */
 const guarded=await page.locator('.focus-links [data-protected-series-link]').count();
 const locks=await page.locator('.series-link-lock').count();
 let dialogShown=false, dialogError='', stayed=false;
 if(guarded){
  await page.locator('.focus-links [data-protected-series-link]').first().click();
  await page.waitForTimeout(400);
  dialogShown=await page.evaluate(()=>{const d=document.getElementById('protected-dialog');return !!d&&!d.hidden;});
  stayed=await page.evaluate(()=>location.pathname==='/about/');
  if(dialogShown){
   await page.fill('#protected-dialog-password','wrong-password-for-check');
   await page.click('.protected-dialog button[type=submit]');
   await page.waitForTimeout(900);
   dialogError=await page.evaluate(()=>{const e=document.querySelector('#protected-dialog .protected-gate-error');return e&&!e.hidden?e.textContent:'';});
   await page.click('.protected-dialog-close');
   await page.waitForTimeout(200);
  }
 }
 const overflow1440=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
 await page.setViewportSize({width:390,height:844});
 await page.waitForTimeout(300);
 const overflow390=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
 if(sections!==7)failures.push({issue:'section count',sections});
 if(focusRows!==5)failures.push({issue:'focus rows',focusRows});
 if(practice!==5)failures.push({issue:'practice items',practice});
 if(stats!==3)failures.push({issue:'hero stats',stats});

 if(guarded!==4)failures.push({issue:'guarded series links',guarded});
 if(locks!==guarded)failures.push({issue:'lock icons',locks});
 if(!dialogShown)failures.push({issue:'password dialog not shown'});
 if(!stayed)failures.push({issue:'navigation happened before unlock'});
 if(dialogShown&&!/密码不正确/.test(dialogError))failures.push({issue:'wrong password not rejected',dialogError});
 if(overflow1440)failures.push({issue:'horizontal overflow at 1440px'});
 if(overflow390)failures.push({issue:'horizontal overflow at 390px'});
 return {sections,focusRows,practice,stats,guarded,dialogShown,dialogError,failures,errors};
}

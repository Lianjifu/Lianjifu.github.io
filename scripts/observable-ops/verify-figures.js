async(page)=>{
 const base='http://127.0.0.1:4000';
 const res=await page.request.get(base+'/scripts/observable-ops/figs/');
 const list=await (await page.request.get(base+'/docs/observable-ops-figures.json')).json().catch(()=>null);
 const files=await page.evaluate(async(base)=>{
  const r=await fetch(base+'/scripts/observable-ops/figs/index.json').catch(()=>null);
  return r?r.json():[];
 },base).catch(()=>[]);
 const failures=[];
 const rows=[];
 const ids=files.map(f=>f.id);
 await page.goto(base+'/');
 for(const id of ids){
  const url=base+'/images/observable-ops/'+id+'.svg';
  const svgText=await (await page.request.get(url)).text();
  const r=await page.evaluate(({svgText})=>{
   const host=document.createElement('div');
   host.style.cssText='position:absolute;left:-9999px;top:0;width:1200px';
   host.innerHTML=svgText;
   document.body.appendChild(host);
   const svg=host.querySelector('svg');
   const vb=svg.getAttribute('viewBox').trim().split(/[\s,]+/).map(Number);
   const rects=[...svg.querySelectorAll('rect')].map(el=>{
    const b=el.getBBox();
    return {x:b.x,y:b.y,w:b.width,h:b.height,full:b.width>=vb[2]-1&&b.height>=vb[3]-1};
   });
   const problems=[];
   const texts=[...svg.querySelectorAll('text')].map(el=>{
    const b=el.getBBox();
    return {s:el.textContent.trim(),x:b.x,y:b.y,w:b.width,h:b.height};
   });
   texts.forEach(t=>{
    if(t.x<vb[0]-0.5||t.y<vb[1]-0.5||t.x+t.w>vb[0]+vb[2]+0.5||t.y+t.h>vb[1]+vb[3]+0.5){
     problems.push('文本超出画布：「'+t.s+'」x '+t.x.toFixed(0)+'–'+(t.x+t.w).toFixed(0)+' y '+t.y.toFixed(0));
     return;
    }
    const cx=t.x+t.w/2, cy=t.y+t.h/2;
    const inside=rects.filter(q=>!q.full&&cx>q.x+2&&cx<q.x+q.w-2&&cy>q.y+2&&cy<q.y+q.h-2).sort((a,b)=>a.w*a.h-b.w*b.h)[0];
    if(!inside)return;
    if(t.x<inside.x+1||t.x+t.w>inside.x+inside.w-1){
     problems.push('文本超出方框：「'+t.s+'」宽 '+t.w.toFixed(0)+'，框宽 '+inside.w.toFixed(0));
    }
   });
   host.remove();
   return {problems};
  },{svgText});
  rows.push({id,problems:r.problems.length});
  if(r.problems.length)failures.push({id,problems:r.problems});
 }
 return {figures:ids.length,rows,failures};
}

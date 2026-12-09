import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const paths=['index.html','assets/js/game.js','assets/js/i18n.js','assets/js/online-client.js','assets/js/online-config.js','assets/css/game.css','assets/css/utilities.css','assets/workers/cpu.js'];
const files=new Map(await Promise.all(paths.map(async p=>[p,await readFile(p,'utf8')])));
const hook=`window.fitFixture={
 languages:LANG_ORDER.map(l=>l.code),
 show(lang,mode,unlocked,waiting=false){
   saveLang(lang);applyTranslations();setScreen('home');
   Object.assign(state,{protoAlphaUnlocked:unlocked,protoBetaUnlocked:unlocked,protoOmegaUnlocked:unlocked});
   syncHomeUI();
   document.querySelector('[data-home-mode="'+mode+'"]').click();
   if(waiting){
      document.getElementById('btn-online-resume').classList.remove('hidden');
      const leave=document.getElementById('btn-online-leave');leave.classList.remove('hidden');leave.hidden=false;
      document.getElementById('online-status-note').textContent=cloudMessage('peer_missing');
   }
 }
};`;
files.set('assets/js/game.js',files.get('assets/js/game.js').replace('    })();',hook+'    })();'));
const b=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE});
const origin='https://rotation-mobile.test';
try{
 const ctx=await b.newContext({hasTouch:true,isMobile:true,deviceScaleFactor:2,serviceWorkers:'block'});
 await ctx.route('**/*',r=>{const u=new URL(r.request().url()),p=u.pathname.slice(1)||'index.html';assert.equal(u.origin,origin);
 return r.fulfill({contentType:p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':'text/html',body:files.get(p)||''});});
 const page=await ctx.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(origin);
 await page.waitForFunction(()=>!!window.fitFixture);
 const data=[];
 for(const [width,height] of [[402,655],[393,630],[390,608],[390,586],[393,619],[360,619],[375,560],[320,480],[430,720],[402,700],[667,305],[700,402],[1280,800]]){
   await page.setViewportSize({width,height});
   await page.waitForFunction(h=>parseFloat(document.documentElement.style.getPropertyValue('--rr-viewport-height'))===h,height);
   const entry=await page.evaluate(({width,height})=>{
     const checks=[];
     for(const language of fitFixture.languages)for(const mode of ['cpu','pvp','online'])for(const alternate of [false,true]){
       fitFixture.show(language,mode,alternate,mode==='online'&&alternate);
       const controls=[...document.querySelectorAll('#screen-home button,#screen-home input')].filter(e=>e.checkVisibility());
       for(const e of controls){
         const r=e.getBoundingClientRect();
         if(r.top<0||r.bottom>height+1||r.left<0||r.right>width+1||e.scrollWidth>e.clientWidth+2){
           checks.push({language,mode,alternate,id:e.id||e.textContent.trim(),xy:[r.x,r.y,r.width,r.height].map(Math.round),textWidth:[e.scrollWidth,e.clientWidth]});
         }
       }
     }
     fitFixture.show('ja','cpu',false);
     const box=s=>{const r=document.querySelector(s).getBoundingClientRect();return {y:r.y,h:r.height,x:r.x,w:r.width};};
     return {width,height,checks,control:box('#btn-diff-normal'),main:box('#btn-start-game'),panel:box('.home-panel'),grid:box('.home-grid-choice'),mode:box('.home-mode-choice'),tools:box('#home-btn-lang')};
   },{width,height});
   if(process.env.MOBILE_SHOT&&width===402&&height===655)await page.screenshot({path:process.env.MOBILE_SHOT});
   data.push(entry);
   if(!process.env.REPORT_ONLY){
     assert.deepEqual(entry.checks.slice(0,6),[],JSON.stringify({width,height,count:entry.checks.length}));
     if((width===402&&height===655)||(width===393&&height===630)||width===430){
       assert.ok(entry.control.h>=44&&entry.main.h>=48&&entry.tools.h>=42,JSON.stringify(entry));
       assert.ok(entry.mode.y>=entry.grid.y+entry.grid.h+5,JSON.stringify(entry));
       assert.ok(entry.panel.h>=height*.57,JSON.stringify(entry));
     }
   }
 }
 await page.setViewportSize({width:402,height:655});
 await page.waitForFunction(()=>parseFloat(document.documentElement.style.getPropertyValue('--rr-viewport-height'))===655);
 const inset=await page.addStyleTag({content:'#screen-home { padding-top:44px; padding-bottom:34px; }'});
 const safe=await page.evaluate(()=>{
   const failures=[];
   for(const lang of fitFixture.languages){
     for(const mode of ['cpu','online']){
       fitFixture.show(lang,mode,true,mode==='online');
       const tools=document.getElementById('home-btn-lang').getBoundingClientRect();
       const button=document.getElementById(mode==='cpu'?'btn-start-game':'btn-online-leave').getBoundingClientRect();
       if(tools.top<44 || button.bottom>innerHeight-33)failures.push({lang,mode,top:tools.top,bottom:button.bottom});
     }
   }
   return failures;
 });
 assert.deepEqual(safe,[]);
 await inset.evaluate(x=>x.remove());
 await page.evaluate(()=>fitFixture.show('ja','cpu',false));
 await page.locator('[data-home-size="8"]').tap();
 await page.locator('#btn-start-game').tap();
 assert.equal(await page.locator('#screen-game').isVisible(),true);
 assert.equal(await page.locator('#screen-home').isVisible(),false);
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify(data));
}finally{await b.close();}

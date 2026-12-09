import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const game = 'https://rotation-home.test';
const lab = 'https://chameleonjp-lab.github.io/chameleonjp_lab/';
const pathList = ['index.html','assets/css/game.css','assets/css/utilities.css','assets/js/game.js','assets/js/i18n.js','assets/js/online-client.js','assets/js/online-config.js'];
const assets = new Map(await Promise.all(pathList.map(async name => [name, await readFile(name,'utf8')])));
const languages = [...assets.get('assets/js/i18n.js').matchAll(/\{ code: "([^"]+)"/g)].map(x => x[1]);
assert.equal(languages.length,15);
assets.set('assets/js/game.js',assets.get('assets/js/game.js').replace('    })();',
  'window.homeReview={locale(code){saveLang(code);applyTranslations();}};\n    })();'));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox']});
try{
 const ctx=await browser.newContext({locale:'ja-JP',serviceWorkers:'block'});
 const requested=[];
 await ctx.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.href===lab&&route.request().isNavigationRequest()){
   requested.push(url.href);
   return route.fulfill({contentType:'text/html',body:'<title>Experiment Lab navigation fixture</title>'});
  }
  if(url.origin!==game)return route.abort();
  const key=url.pathname.slice(1)||'index.html';
  const body=assets.get(key);
  const type=key.endsWith('.css')?'text/css':key.endsWith('.js')?'text/javascript':'text/html';
  return route.fulfill({status:body?200:404,contentType:type,body:body||''});
 });
 const page=await ctx.newPage();
 const errors=[]; page.on('pageerror',e=>errors.push(e.message));
 await page.goto(game);
 await page.waitForFunction(()=>!!window.homeReview);
 const button=page.locator('#home-more-games');
 assert.equal(await button.count(),1,'additional games link must exist on Home');
 assert.equal(await button.getAttribute('href'),lab);
 assert.equal(await button.textContent(),'その他のゲーム');
 const labels=new Set();
 let checked=0;
 for(const [width,height] of [[320,420],[390,520],[402,655],[402,700],[667,305],[700,402],[1440,900]]){
  await page.setViewportSize({width,height});
  for(const language of languages){
   await page.evaluate(lang=>homeReview.locale(lang),language);
   if(language==='ja' && width===402 && height===655){
    const title=page.locator('#home-title-main'), emblem=page.locator('#home-emblem-canvas');
    assert.ok(await title.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)>=28),'title must be enlarged');
    assert.ok((await emblem.boundingBox()).width>=54,'rotating emblem must be enlarged');
    const frame=await emblem.evaluate(canvas=>canvas.toDataURL());
    await page.waitForFunction(previous=>document.querySelector('#home-emblem-canvas').toDataURL()!==previous,frame);
   }
   for(const mode of ['cpu','pvp','online']){
    const controls=await page.evaluate(()=>{
     const size=document.querySelector('.home-grid-choice');
     const mode=document.querySelector('.home-mode-choice');
     const side=document.querySelector('#home-side-group');
     const view=document.querySelector('#home-bottom-options > :last-child');
     const box=el=>el.getBoundingClientRect();
     return {separated:box(size).bottom<=box(mode).top+1 && (!box(side).height || box(side).bottom<=box(view).top+1),
      measures:[...size.querySelectorAll('button'),...mode.querySelectorAll('button')].map(b=>[box(b).width,box(b).height,parseFloat(getComputedStyle(b).fontSize)])};
    });
    const standard=height>=500;
    assert.ok(controls.separated && controls.measures.every(([w,h,font])=>w>=44&&h>=(standard?44:34)&&font>=(standard?13:11)),
      JSON.stringify({width,height,language,mode,controls}));
    await page.locator('#btn-mode-'+mode).click();
    const sample=await button.evaluate(el=>{
     const r=el.getBoundingClientRect(), styles=getComputedStyle(el),
     panel=el.parentElement,start=document.querySelector('#btn-start-game');
     return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height,
       r:styles.backgroundColor, last:el===panel.lastElementChild,
       start:start.getClientRects().length?start.getBoundingClientRect().bottom:null,
       text:el.textContent,scroll:document.documentElement.scrollHeight,vh:innerHeight,overflow:el.scrollHeight-el.clientHeight};
    });
    assert.ok(sample.last && sample.left>=0 && sample.right<=width+1 && sample.top>=0 &&
       sample.bottom<=height+1 && sample.height>=28 && sample.overflow<=1 &&
       sample.scroll<=sample.vh+1 && (sample.start===null||sample.top>=sample.start+10), JSON.stringify({width,height,language,mode,sample}));
    assert.match(sample.r,/^rgb\((\d+), \1, \1\)$/, 'button background must be neutral gray');
    assert.ok(sample.text.trim());
    labels.add(sample.text);
    checked++;
   }
  }
 }
 assert.equal(labels.size,15);
 await page.evaluate(()=>homeReview.locale('ja'));
 await page.locator('#btn-mode-cpu').click();
 await page.setViewportSize({width:402,height:655});
 if(process.env.MORE_GAMES_SCREENSHOT) await page.screenshot({path:process.env.MORE_GAMES_SCREENSHOT});
 await button.focus();
 await Promise.all([page.waitForURL(lab),page.keyboard.press('Enter')]);
 assert.deepEqual(requested,[lab]);
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({testedLayouts:checked,locales:languages.length,keyboardNavigation:true,externalRoute:lab}));
}finally{await browser.close();}

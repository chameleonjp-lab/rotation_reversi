import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base='https://rotation-display.test/';
let main=await readFile('./assets/js/game.js','utf8');
const hook=`
window.fixture={locale(locale){saveLang(locale);applyTranslations();},
 preparedGame(viewMode,boardSize,difficulty){Object.assign(state,{mode:difficulty==='normal'?'pvp':'cpu',difficulty,boardSize,viewMode});scheduleCpuIfNeeded=()=>{};startNewMatch();
 state.board.forEach((r,i)=>r.fill(i%2===0?1:2));advanceTurn();state.tilt=state.targetTilt;},
};`;
main=main.replace('    })();',hook+'    })();');
const paths={'':'text/html','assets/js/online-client.js':'text/javascript','assets/js/online-config.js':'text/javascript','assets/js/i18n.js':'text/javascript','assets/css/utilities.css':'text/css','assets/css/game.css':'text/css'};
const local=Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([path,type])=>[path,{contentType:type,body:await readFile(path||'index.html','utf8')}])));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox']});
try{
 const ctx=await browser.newContext({serviceWorkers:'block'});
 const languages=Array.from(local['assets/js/i18n.js'].body.matchAll(/\{ code: "([^"]+)"/g),m=>m[1]);
 assert.equal(languages.length,15);
 await ctx.route('**/*',r=>{
  const u=new URL(r.request().url()),p=u.pathname.slice(1);
  if(u.origin===new URL(base).origin){
   if(p==='assets/js/game.js')return r.fulfill({contentType:'text/javascript',body:main});
   if(local[p])return r.fulfill(local[p]);
   if(p==='favicon.ico')return r.fulfill({status:204});
  }
  return r.abort();
 });
 const page=await ctx.newPage(), errors=[];
 page.setDefaultTimeout(4500);
 page.on('pageerror',e=>errors.push(e.message));
 const passes=[],failures=[];
 for(const [width,height] of [[390,520],[320,480],[320,420],[667,305],[700,350],[402,700],[700,402],[1440,900]]){
  for(const language of (process.env.ALL_LOCALES
    ? languages
    : ['ja','de','ru'])){
   try{
    await page.setViewportSize({width,height});
    await page.goto(base);await page.waitForFunction(()=>!!window.fixture);
    await page.locator('#home-btn-lang').click();
    const languageFits=await page.locator('#lang-grid').evaluate(el=>[...el.children].every(btn=>{
      const rect=btn.getBoundingClientRect();
      return rect.left>=0&&rect.top>=0&&rect.right<=innerWidth+1&&rect.bottom<=innerHeight+1&&btn.scrollWidth<=btn.clientWidth+1;
    }));
    assert.equal(languageFits,true,'Language menu must show all options');
    await page.locator('#btn-lang-ok').click();
    await page.evaluate((locale)=>{window.fixture.locale(locale);window.fixture.preparedGame('angled',10,'proto_omega');},language);
    await page.waitForTimeout(60);
    assert.equal(await page.locator('html').getAttribute('lang'),language);
    const allVisible=async(which,selectors,width,height)=>page.evaluate(({selectors,width,height,which})=>{
      const failures=[];
      for(const selector of selectors){
       const item=document.querySelector(selector);
       if(!item||!item.checkVisibility()){failures.push([selector,'not visible']);continue;}
       const b=item.getBoundingClientRect();
       if(b.x<-1||b.y<-1||b.right>width+1||b.bottom>height+1||b.width<20||b.height<12)failures.push([selector,[b.x,b.y,b.right,b.bottom].map(Math.round), 'off viewport']);
       if(selector!=='#rules-pages'&&(item.clientWidth&&item.scrollWidth>item.clientWidth+1||item.clientHeight&&item.scrollHeight>item.clientHeight+3))failures.push([selector,'clipped or scrollable',item.scrollWidth,item.clientWidth,item.scrollHeight,item.clientHeight]);
      }
      if(document.documentElement.scrollHeight>height+1||document.documentElement.scrollWidth>width+1)failures.push(['document-scroll',document.documentElement.scrollWidth,document.documentElement.scrollHeight]);
      return failures.length?{which,failures}:null;
    },{selectors,width,height,which});
    const game=await allVisible('game',['.game-topbar','#game-btn-home','#view-angled','#view-top','#btn-guide','#btn-sound','#game-btn-reset','#game-btn-undo','#game-btn-rules','.game-hud-panel','#turn-text','#board-wrapper','#result-wait-bar','#btn-open-result'],width,height);
    assert.equal(game,null,JSON.stringify(game));
    await page.locator('#game-btn-rules').click();
    const pages=page.locator('#rules-pages');
    if(await page.locator('#rules-page-nav').isVisible()){
      for(let n=1;n<=4;n++){
        await page.locator(`[data-rules-page="${n}"]`).click();
        assert.equal(await page.locator('#rules-pages .rules-page:visible').count(),1);
        assert.equal(await page.locator(`#rules-page-${n}`).isVisible(),true);
        assert.equal(await page.locator(`[data-rules-page="${n}"]`).getAttribute('aria-pressed'),'true');
        const fitting=await pages.evaluate(el=>el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1);
        assert.equal(fitting,true,`Rule ${n} overflows its page (${language})`);
      }
    }
    const rules=await allVisible('rules',['#modal-rules > div','#rules-modal-title','#rules-pages','#btn-close-rules','#btn-rules-ok'],width,height);
    assert.equal(rules,null,JSON.stringify(rules));
    await page.locator('#btn-rules-ok').click();
    await page.locator('#btn-open-result').click();await page.waitForTimeout(60);
    const result=await allVisible('result',['#result-snapshot-canvas','.result-panel','#result-title','#res-stat-size','#res-stat-mode','#res-undo-stat','#btn-play-again','#btn-inspect-board','#btn-result-home'],width,height);
    assert.equal(result,null,JSON.stringify(result));
    if(process.env.DISPLAY_SCREENSHOTS&&language==='de')await page.screenshot({path:`compact-${width}x${height}.png`});
    await page.locator('#btn-inspect-board').click();
    if(process.env.DISPLAY_SCREENSHOTS&&language==='de')await page.screenshot({path:`compact-game-${width}x${height}.png`});
    passes.push([width,height,language]);
   }catch(e){failures.push([width,height,language,e.message]);console.error(width,height,language,e.message);}
  }
 }
 console.log(JSON.stringify({passes,failures,errors},null,2));
 assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
}finally{await browser.close();}

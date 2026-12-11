import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {extname,resolve,sep} from 'node:path';

const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const engine=process.env.START_COUNT_ENGINE||'chromium';
const selected=engine==='webkit'?webkit:chromium;
const executablePath=engine==='webkit'?process.env.WEBKIT_PATH:process.env.CHROMIUM_PATH;
const browser=await selected.launch(executablePath?{executablePath}:undefined);
const context=await browser.newContext({viewport:{width:402,height:700},hasTouch:true,locale:'ja-JP',serviceWorkers:'block'});
const home='https://chameleonjp-lab.github.io/rotation_reversi/';
const pageErrors=[], starts=[], otherRequests=[];
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.jpg':'image/jpeg','.svg':'image/svg+xml'};
const hook=`
  window.startCountProbe={
    online(status,white=false,matchId='12345678-1234-4234-8234-123456789aaa'){
      state.mode='online';state.online.waiting=status==='waiting';
      applyCloudBoard({status,matchId,youColor:white?WHITE:BLACK,boardSize:6,rotationMode:state.rotationMode,
        board:createInitialBoard(6),turn:BLACK,moveCount:0,shiftCount:0},status==='active');
    },
    screen(){return state.screen;},
  };
`;
try {
 await context.exposeFunction('recordFixtureStart',(slug,receipt)=>{starts.push({slug,receipt});return true;});
 await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname==='/chameleonjp_lab/play-start.js'&&url.origin===new URL(home).origin)
     return route.fulfill({contentType:'text/javascript',body:`
       export const ROTATION_PLAY_START_LIST=1;
       export const recordPlayStart={durable:(slug,receipt)=>window.recordFixtureStart(slug,receipt)};
     `});
   if(!url.href.startsWith(home)||route.request().method()!=='GET'){
     otherRequests.push(url.href);
     return route.abort();
   }
   const name=url.pathname.slice('/rotation_reversi/'.length)||'index.html';
   const file=resolve(name);
   if(!file.startsWith(resolve('.')+sep))return route.abort();
   const contentType=mime[extname(file)];
   if(!contentType)return route.fulfill({status:404});
   try {
     let body=await readFile(file);
     if(name==='assets/js/game.js') body=Buffer.from(body.toString().replace(/\}\)\(\);\s*$/,hook+'})();'));
     return route.fulfill({contentType,body});
   } catch(error){if(error.code!=='ENOENT')throw error;return route.fulfill({status:404});}
 });
 async function waitFor(count,page){
   await page.waitForFunction(()=>Object.keys(localStorage).every(k=>!k.startsWith('rotation-reversi:pending-start:')));
   assert.equal(starts.length,count);
 }
 const page=await context.newPage();
 page.on('pageerror',error=>pageErrors.push(error.message));
 page.on('requestfailed',request=>otherRequests.push(request.url()+': '+request.failure()?.errorText));
 await page.goto(home);
 await page.waitForFunction(()=>window.startCountProbe?.screen()==='home',null,{timeout:5000}).catch(e=>{console.error({pageErrors,otherRequests});throw e;});
 await waitFor(0,page);
 await page.locator('#btn-start-game').click();
 await waitFor(1,page);
 await page.locator('#game-btn-reset').click();
 await waitFor(2,page);
 await page.locator('#game-btn-home').click();
 await page.locator('[data-home-mode=pvp]').click();
 await page.locator('#btn-start-game').click();
 await waitFor(3,page);
 await page.locator('#game-btn-reset').click();
 await waitFor(4,page);
 await page.evaluate(()=>window.startCountProbe.online('waiting'));
 await waitFor(4,page);
 await page.evaluate(()=>window.startCountProbe.online('active',true));
 await waitFor(4,page);
 await page.evaluate(()=>{window.startCountProbe.online('active');window.startCountProbe.online('active');});
 await waitFor(5,page);
 await page.evaluate(()=>window.startCountProbe.online('active',false,'12345678-1234-4234-8234-123456789aab'));
 await waitFor(6,page);
 assert.equal(new Set(starts.map(({receipt})=>receipt.id)).size,6);
 assert.ok(starts.every(({slug,receipt})=>slug==='rotation_reversi'&&receipt.mode==='default'&&Number.isSafeInteger(receipt.startedAt)));
 assert.deepEqual(pageErrors,[]);
 assert.ok(otherRequests.every(url=>!url.includes('supabase.co')),'fixture must not attempt a production RPC');
 console.log(engine+': CPU start + restart, local two-player start + restart, online black start + rematch. Home, waiting, white and repeated snapshot do not count.');
} finally { await browser.close(); }

import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const engine=process.env.START_COUNT_ENGINE||'chromium';
const executablePath=engine==='webkit'?process.env.WEBKIT_PATH:process.env.CHROMIUM_PATH;
const browser=await (engine==='webkit'?webkit:chromium).launch(executablePath?{executablePath}:undefined);
const ctx=await browser.newContext({viewport:{width:402,height:700},hasTouch:true,serviceWorkers:'block'});
const origin='https://chameleonjp-lab.github.io';
const readStartedAt=1797037080000;
const id='7e338239-ffaf-4c17-959f-31388e70ce77';
const moduleBody=await readFile(process.env.COUNT_MODULE||new URL('../assets/js/play-count.js',import.meta.url),'utf8');
let commonAvailable=false;
const receipts=[];
const attempts=[];
try {
  await ctx.exposeFunction('collectStart', (game,receipt)=>{receipts.push({game,receipt});return true;});
  await ctx.addInitScript(()=>{
    Object.defineProperty(window,'localStorage',{get:()=>{throw new DOMException('Unusable in fixture','SecurityError')}});
  });
  await ctx.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin||route.request().method()!=='GET'){
      attempts.push(u.href);
      return route.abort();
    }
    if(u.pathname==='/rotation_reversi/')return route.fulfill({contentType:'text/html',body:'<!doctype html><script type="module">import {countMatch} from "./play-count.js";window.countMatch=countMatch;</script>'});
    if(u.pathname==='/rotation_reversi/play-count.js')return route.fulfill({contentType:'text/javascript',body:moduleBody});
    if(u.pathname==='/chameleonjp_lab/play-start.js')return commonAvailable
      ? route.fulfill({contentType:'text/javascript',body:'export const ROTATION_PLAY_START_LIST=1; export const recordPlayStart={durable:(game,receipt)=>collectStart(game,receipt)};'})
      : route.fulfill({status:503,contentType:'text/javascript',body:''});
    return route.fulfill({status:404});
  });
  const open=async(now)=>{
    const page=await ctx.newPage();
    await page.addInitScript(now=>{Date.now=()=>now;},now);
    await page.goto(origin+'/rotation_reversi/');
    await page.waitForFunction(()=>typeof countMatch==='function');
    return page;
  };
  const first=await open(readStartedAt);
  await first.evaluate(id=>countMatch(id),id);
  // Reopen in the same browser profile; all memory from the first tab is gone.
  await first.close();
  commonAvailable=true;
  const second=await open(readStartedAt+86400000);
  await second.waitForFunction(()=>document.readyState==='complete');
  for(let n=0;n<30 && receipts.length===0;n++) await new Promise(resolve=>setTimeout(resolve,40));
  assert.deepEqual(receipts,[{game:'rotation_reversi',receipt:{id,startedAt:readStartedAt,mode:'default'}}]);
  const remaining=async()=>await second.evaluate(async id=>{
    const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('rotation-reversi-pending-start-v1',1);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
    const value=await new Promise((resolve,reject)=>{const q=db.transaction('receipts').objectStore('receipts').get(id);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
    db.close();return value;
  },id);
  await second.waitForFunction(()=>document.readyState==='complete');
  for(let n=0;n<30 && await remaining()!==undefined;n++) await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(await remaining(),undefined);
  assert.deepEqual(attempts,[]);
  console.log(engine+': same receipt after both the sender and LocalStorage fail and the original page is closed');
} finally {await browser.close();}

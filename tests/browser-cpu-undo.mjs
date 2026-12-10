import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=process.argv[2]||new URL('../',import.meta.url).pathname;
const origin='https://rotation-undo.test',files=new Map();
for(const f of ['index.html','assets/css/game.css','assets/css/utilities.css','assets/js/i18n.js','assets/js/game.js','assets/js/online-client.js','assets/js/online-config.js','assets/workers/cpu.js']){
 let body=await readFile(root+'/'+f,'utf8');
 if(f==='assets/js/online-config.js')body='export const ONLINE_ENDPOINT = "";';
 if(f==='assets/js/game.js')body=body.replace('    })();','window.probe={state,startNewMatch,executeMove,getLegalMoves,advanceTurn,populateResultData,setScreen,undoCpuMove,stale(){return {onmessage:cpuWorker?.onmessage,onerror:cpuWorker?.onerror,reqId:cpuWorkerReqId,sessionId:cpuWorkerSession};},setLang(code){saveLang(code);applyTranslations();},langs:LANG_ORDER.map(x=>x.code),snapshot:()=>structuredClone({board:state.board,t:state.turn,m:state.moveCount,s:state.shiftCount,last:state.lastMove})};\n    })();');
 files.set(f,body);
}
const launch=process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox']}:{};
const b=await chromium.launch(launch),ctx=await b.newContext({viewport:{width:402,height:700},serviceWorkers:'block'}),errors=[],external=[],cases=[];
await ctx.route('**/*',route=>{
 const u=new URL(route.request().url());
 if(u.origin!==origin){external.push(u.origin);return route.abort('blockedbyclient');}
 const key=u.pathname.slice(1)||'index.html';
 if(!files.has(key))return route.fulfill({status:404,body:''});
 return route.fulfill({body:files.get(key),contentType:key.endsWith('.html')?'text/html':key.endsWith('.css')?'text/css':'text/javascript'});
});
const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));
const undo=p.locator('#game-btn-undo');
const snap=()=>p.evaluate(()=>probe.snapshot());
const count=()=>p.evaluate(()=>probe.state.cpuUndoCount);
const idle=async (turn,moves)=>p.waitForFunction(([turn,moves])=>probe.state.turn===turn&&!probe.state.busy&&probe.state.moveCount>=moves,[turn,moves]);
const start=(playerColor=1,mode='cpu',boardSize=6,rotationMode='alt')=>p.evaluate(([playerColor,mode,boardSize,rotationMode])=>{
 Object.assign(probe.state,{playerColor,mode,boardSize,rotationMode,difficulty:'normal',viewMode:'top'});probe.startNewMatch();
},[playerColor,mode,boardSize,rotationMode]);
const play=()=>p.evaluate(()=>{const m=probe.getLegalMoves(probe.state.board,probe.state.turn)[0];return probe.executeMove(m.r,m.c);});
try{
 await p.goto(origin);await p.waitForFunction(()=>window.probe);
 await start(2);
 assert.equal(await undo.isEnabled(),false);
 await idle(2,1);
 assert.equal(await undo.isEnabled(),false,'CPU opening must not create human undo history');
 assert.equal(await p.evaluate(()=>probe.state.cpuUndoHistory.length),0);
 const afterOpening=await snap();assert.equal(afterOpening.m,1);
 assert.ok(await play());await undo.click();assert.deepEqual(await snap(),afterOpening);assert.equal(await count(),1);
 cases.push('white-opening-retained');
 await start(1);const first=await snap();
 assert.equal(await p.evaluate(()=>probe.executeMove(0,0)),false);
 assert.equal(await undo.isEnabled(),false,'illegal moves do not create history');
 assert.ok(await play());await idle(1,2);
 const second=await snap();assert.notDeepEqual(first.board,second.board);
 assert.ok(await play());await idle(1,4);assert.ok((await snap()).s>second.s,'CPU replies and a rotation occurred');
 await undo.click();assert.deepEqual(await snap(),second);assert.equal(await count(),1);
 await undo.click();assert.deepEqual(await snap(),first);assert.equal(await count(),2);
 assert.equal(await undo.isEnabled(),false);assert.equal(await p.evaluate(()=>probe.undoCpuMove()),false);assert.equal(await count(),2);
 cases.push('whole-turn-reverses-moves-shifts-and-marker','invalid-and-empty-do-not-increment');
 // Keep a CPU worker in flight by changing only the transport in a fresh fixture page.
 const q=await ctx.newPage();q.on('pageerror',e=>errors.push(e.message));
 await q.addInitScript(()=>{window.Worker=class{postMessage(payload){window.queuedCpu={worker:this,payload};}terminate(){this.didTerminate=true;}};});
 await q.goto(origin);await q.waitForFunction(()=>window.probe);
 const before=await q.evaluate(()=>{
  Object.assign(probe.state,{playerColor:1,mode:'cpu',boardSize:8,rotationMode:'alt',difficulty:'normal',viewMode:'top'});probe.startNewMatch();
  const val=probe.snapshot(),m=probe.getLegalMoves(probe.state.board,1)[0];
  if(!probe.executeMove(m.r,m.c))throw Error('human move not applied');
  window.oldFlip=probe.state.anim.onDone;return val;
 });
 await q.waitForFunction(()=>!!window.queuedCpu);
 assert.equal(await q.evaluate(()=>{window.previous=probe.stale();return window.previous.sessionId!==null;}),true);
 await q.locator('#game-btn-undo').click();
 assert.equal(await q.evaluate(()=>queuedCpu.worker.didTerminate),true);
 const afterStale=await q.evaluate(()=>{
  oldFlip();
  previous.onmessage({data:{ok:true,move:{r:0,c:0},reqId:previous.reqId,sessionId:previous.sessionId}});
  previous.onerror();
  return {pos:probe.snapshot(),busy:probe.state.busy,anim:probe.state.anim,c:probe.state.cpuUndoCount};
 });
 assert.deepEqual(afterStale,{pos:before,busy:false,anim:null,c:1});
 await q.evaluate(()=>{window.oldTransport=queuedCpu.worker;window.queuedCpu=null;const m=probe.getLegalMoves(probe.state.board,1)[0];probe.executeMove(m.r,m.c);});
 await q.waitForFunction(()=>!!window.queuedCpu&&queuedCpu.worker!==window.oldTransport);

 cases.push('cancel-inflight-and-discard-old-flip-worker-message');
 // A legal black play with a second isolated black-only capture forces a pass.
 await start();
 const passBefore=await p.evaluate(()=>{
   const s=probe.state;s.board=Array.from({length:6},()=>Array(6).fill(1));
   s.board[0][1]=s.board[5][1]=2;s.board[0][2]=s.board[5][2]=0;
   const val=probe.snapshot(); if(!probe.executeMove(0,2))throw Error('pass shot rejected');
   s.anim.onDone();return val;
 });
 assert.equal(await p.locator('#pass-overlay').isVisible(),true);
 await undo.evaluate(el=>el.click());
 assert.deepEqual(await snap(),passBefore);assert.equal(await p.locator('#pass-overlay').isVisible(),false);
 await p.waitForTimeout(1500);assert.deepEqual(await snap(),passBefore);assert.equal(await count(),1);
 cases.push('rewind-pass-and-cancel-delayed-pass-callback');
 await p.evaluate(()=>{
  const s=probe.state;s.board[5][1]=s.board[5][2]=1;
  if(!probe.executeMove(0,2))throw Error('terminal move rejected');
  s.anim.onDone();
 });
 assert.equal(await p.evaluate(()=>probe.state.gameOver),true);
 assert.equal(await undo.isEnabled(),false);
 assert.equal(await p.evaluate(()=>probe.undoCpuMove()),false);
 await p.locator('#res-undo-stat').waitFor({state:'visible'});
 assert.equal(await p.locator('#res-undo-stat').isVisible(),true);
 assert.equal(await p.locator('#res-stat-undo').textContent(),'1');
 await p.locator('#btn-play-again').click();
 assert.equal(await count(),0);
 cases.push('finished-result-count-and-restart-reset');
 await p.evaluate(()=>{
  const labels=probe.langs.map(lang=>{
   probe.setLang(lang);
   return ['game-btn-undo','res-undo-label'].map(id=>document.getElementById(id).getAttribute('aria-label')||document.getElementById(id).textContent);
  });
  if(labels.length!==15||labels.some(row=>row.some(s=>!s?.trim()||s==='undefined')))throw Error('undo translation missing');
  probe.setLang('ja');
 });
 for(const mode of ['pvp','online']){
  await start(1,mode);assert.ok(await play());
  assert.equal(await p.evaluate(()=>probe.state.cpuUndoHistory.length),0);
  assert.equal(await undo.isVisible(),false);assert.equal(await p.evaluate(()=>probe.undoCpuMove()),false);
  await p.evaluate(()=>probe.populateResultData());
  assert.equal(await p.locator('#res-undo-stat').evaluate(e=>e.classList.contains('hidden')),true);
 }
 cases.push('15-locales-and-no-effect-other-modes');
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log(JSON.stringify({cases,errors,external}));
}finally{await b.close();}

import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
const playwright=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const engine=process.env.REVEAL_ENGINE||'chromium';
async function waitFor(page,predicate,timeout=7000){
 const until=Date.now()+timeout;
 do {
   const value=await page.evaluate(predicate);
   if(value)return value;
   await new Promise(resolve=>setTimeout(resolve,35));
 } while(Date.now()<until);
 assert.fail('Browser condition timed out: '+predicate);
}
const paths=['index.html','assets/css/game.css','assets/css/utilities.css','assets/js/game.js','assets/js/i18n.js','assets/js/online-client.js','assets/js/online-config.js','assets/workers/cpu.js'];
const files=new Map(await Promise.all(paths.map(async f=>[f,await readFile(f,'utf8')])));
const versionedScript=files.get('index.html').match(/src="([^"]*game\.js[^"]*)"/)?.[1];
const hook=`
 let cues=[], actualLastShift=null;
 AudioFX.playPlace=()=>cues.push('place');
 AudioFX.playShift=()=>cues.push('shift');
 AudioFX.playWin=win=>cues.push(win?'win':'loss');
 AudioFX.playDraw=()=>cues.push('draw');
 window.revealTest={
   start(n,kind,rotationMode="ccw",lastMoveCount=n*n-4){
      cues=[];
      Object.assign(state,{mode:'pvp',boardSize:n,viewMode:'top',rotationMode});
      startNewMatch();
      state.board=Array.from({length:n},(_,r)=>Array.from({length:n},(_,c)=>(kind==='sparse'&&(r+c)%3===0 || kind==='aborted'&&(r<n/2-1||r>n/2||c<n/2-1||c>n/2)) ? EMPTY : 1+((c%2)^(r%2))));
      state.moveCount=lastMoveCount;
      state.gameOver=true;populateResultData();
      return {board:cloneBoard(state.board),cues:[...cues]};
   },
   open(){setScreen('result');return resultReveal;},
   finalLocalMove(mode,n){
      cues=[];
      Object.assign(state,{mode,boardSize:n,playerColor:BLACK,viewMode:'top',rotationMode:'ccw'});
      startNewMatch();
      state.board=Array.from({length:n},()=>Array(n).fill(BLACK));
      state.board[0][0]=EMPTY;state.board[0][1]=WHITE;state.moveCount=n*n-5;
      return executeMove(0,0);
   },
   finalOnline(n){
      cues=[];
      Object.assign(state,{mode:'online',boardSize:n});
      setScreen('game');
      const s={matchId:'fixture-'+n,boardSize:n,rotationMode:'ccw',youColor:BLACK,status:'finished',
        turn:BLACK,board:Array.from({length:n},()=>Array(n).fill(BLACK)),
        moveCount:n*n-4,shiftCount:0,endedReason:'board'};
      applyCloudBoard(s);
      const original=resultReveal;
      applyCloudBoard(s);
      const screen=state.screen, unchanged=original===resultReveal;
      setScreen('game');
      applyCloudBoard(s);
      const inspectionPreserved=state.screen==='game';
      setScreen('result');
      return {unchanged,screen,inspectionPreserved,restarted:original!==resultReveal&&!resultReveal.finished};
   },
   finishUnderRules(n){
      cues=[];
      Object.assign(state,{mode:'online',boardSize:n});
      setScreen('game');
      gameBtnRules.click();
      const snapshot={matchId:'rules-'+n,boardSize:n,rotationMode:'cw',youColor:BLACK,status:'finished',
        turn:BLACK,board:Array.from({length:n},()=>Array(n).fill(BLACK)),
        moveCount:n*n-4,shiftCount:0,endedReason:'board'};
      applyCloudBoard(snapshot);
      const plan=resultReveal;
      applyCloudBoard(snapshot);
      renderResultSnapshot(plan.start+plan.end+500,true);
      return {screen:state.screen,rules:!modalRules.classList.contains('hidden'),
        started:plan.started,finished:plan.finished,samePlan:resultReveal===plan,cues:[...cues]};
   },
   rulesClosedWhileHidden(){
      const pending=this.finishUnderRules(10);
      Object.defineProperty(document,'hidden',{value:true,configurable:true});
      try {
        document.dispatchEvent(new Event('visibilitychange'));
        document.getElementById('btn-rules-ok').click();
        renderResultSnapshot(performance.now()+10000,true);
        return {pending,closed:modalRules.classList.contains('hidden'),
          started:resultReveal.started,finished:resultReveal.finished,cues:[...cues]};
      } finally {
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      }
   },
   completeCurrent(){
      if(resultReveal.started&&!resultReveal.finished)renderResultSnapshot(resultReveal.start+resultReveal.end+20,true);
      return {finished:resultReveal.finished,cues:[...cues]};
   },
   hasStarted(){return state.screen==='result'&&!!resultReveal?.started;},
   frame(ms){return getResultRevealFrame(resultReveal,ms);},
   at(ms){ renderResultSnapshot(resultReveal.start+ms,true);return [...cues]; },
   board(){return cloneBoard(state.board);},
   cues(){return [...cues];},
   mute(){ AudioFX.enabled=false; },
   unmute(){ AudioFX.enabled=true; },
   isFinished(){return resultReveal?.finished;},
   pixelHash(){const c=resultSnapshotCanvas;const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let hash=0;for(const byte of d)hash=(Math.imul(hash,31)+byte)>>>0;return hash;},
   compareSettled(){const old=resultReveal;const prev=this.pixelHash();resultReveal=null;renderResultSnapshot();resultReveal=old;return {prev,next:this.pixelHash()};},
   returnFromBoard(){setScreen('game');setScreen('result');return resultReveal;},

   pauseAcrossAppSwitch(){
     this.start(6,'full'); this.unmute(); const plan=this.open(), start=plan.start;
     const show=(hidden,now)=>{
       Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
       Object.defineProperty(performance,'now',{value:()=>now,configurable:true});
       try { document.dispatchEvent(new Event('visibilitychange')); }
       finally { delete performance.now; }
     };
     try {
       this.at(70);
       const before=this.pixelHash();
       show(true,start+70);
       renderResultSnapshot(start+plan.end+300,true);
       const whileHidden={finished:plan.finished,hash:this.pixelHash(),cues:this.cues()};
       show(false,start+plan.end+400);
       renderResultSnapshot(start+plan.end+400,true);
       const resumed={finished:plan.finished,hash:this.pixelHash(),cues:this.cues()};
       const shiftedStart=plan.start;
       renderResultSnapshot(shiftedStart+plan.spins[0].start+20,true);
       renderResultSnapshot(shiftedStart+plan.end,true);
       renderResultSnapshot(shiftedStart+plan.end+200,true);
       return {before,whileHidden,resumed,final:this.cues()};
     } finally { delete document.hidden; }
   },
   pauseAcrossCanvasResize(){
     this.start(6,'full'); this.unmute(); const plan=this.open(), start=plan.start;
     this.at(75);
     resultSnapshotCanvas.style.display='none';
     try { renderResultSnapshot(start+75,true); }
     finally { resultSnapshotCanvas.style.removeProperty('display'); }
     renderResultSnapshot(start+plan.end+200,true);
     return {paused:!plan.finished&&plan.start>start,cues:[...cues]};
   },
   liveInput(){
     if(state.anim?.type==='shift')actualLastShift={board:cloneBoard(state.anim.fromBoard),dir:state.anim.dir,move:state.moveCount};
     if(state.screen!=='game'||state.busy||state.gameOver)return null;
     const m=getLegalMoves(state.board,state.turn)[0];
     if(!m)return null;
     const {bx,by}=cellCenter(m.r,m.c),p=project3D(bx,by,0,getCameraParams()),r=canvas.getBoundingClientRect();
     return {point:[r.left+p.x,r.top+p.y],moves:state.moveCount};
   },
   diagnostic(){return {screen:state.screen,busy:state.busy,over:state.gameOver,hidden:document.hidden,rules:!modalRules.classList.contains("hidden"),box:resultSnapshotCanvas.getBoundingClientRect().toJSON(),plan:resultReveal?.started,anim:state.anim?.type};},
   lastShift(){return actualLastShift;},
   placementFrame(){return getResultRevealFrame(resultReveal,resultReveal.placeEnd);},
   resultMeta(){return resultReveal&&{started:resultReveal.started,finished:resultReveal.finished,reduceMotion:resultReveal.reduceMotion};},
   hide(){setScreen('home');},
   setTilt(value){state.targetTilt=value;renderResultSnapshot();},
 };
    })();`;
files.set('assets/js/game.js',files.get('assets/js/game.js').replace('    })();',hook));
const browser=await playwright[engine].launch(engine==='chromium'?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
const base='https://rotation-reveal.test';
try{
 const ctx=await browser.newContext({viewport:{width:402,height:700},locale:'ja-JP',serviceWorkers:'block'});
 await ctx.route('**/*',r=>{
  const u=new URL(r.request().url()),name=u.pathname.slice(1)||'index.html';
  assert.equal(u.origin,base);
  return r.fulfill({contentType:name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html',body:files.get(name)||''});
 });
 const p=await ctx.newPage(),errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.goto(base);
 await waitFor(p,()=>!!window.revealTest);

 for(const [mode,size] of [['cpu',6],['pvp',8],['pvp',10]]){
   assert.equal(await p.evaluate(([mode,size])=>revealTest.finalLocalMove(mode,size),[mode,size]),true);
   await waitFor(p,()=>revealTest.hasStarted()).catch(async error=>{console.error({mode,size,diagnostic:await p.evaluate(()=>revealTest.diagnostic()),errors});throw error;});
   assert.equal(await p.locator('#btn-result-replay').isVisible(),false);
 }
 const online=await p.evaluate(()=>revealTest.finalOnline(6));
 assert.deepEqual(online,{screen:'result',unchanged:true,inspectionPreserved:true,restarted:true});
 await waitFor(p,()=>revealTest.hasStarted());

 for (const reducedMotion of ['no-preference','reduce']) {
   await p.emulateMedia({reducedMotion});
   const blocked=await p.evaluate(n=>revealTest.finishUnderRules(n),reducedMotion==='reduce'?8:6);
   assert.deepEqual(blocked,{screen:'result',rules:true,started:false,finished:false,samePlan:true,cues:[]},
     'online finish must not consume cues or animation under the rules dialog');
   await p.locator('#btn-close-rules').click();
   await waitFor(p,()=>revealTest.hasStarted());
   const played=await p.evaluate(()=>revealTest.completeCurrent());
   assert.equal(played.finished,true);
   assert.equal(played.cues.filter(c=>c==='win').length,1);
   if(reducedMotion==='reduce')assert.equal(played.cues.at(-1),'win');
 }
 await p.emulateMedia({reducedMotion:'no-preference'});
 const hiddenRules=await p.evaluate(()=>revealTest.rulesClosedWhileHidden());
 assert.deepEqual(hiddenRules.pending,{screen:'result',rules:true,started:false,finished:false,samePlan:true,cues:[]});
 assert.deepEqual({closed:hiddenRules.closed,started:hiddenRules.started,finished:hiddenRules.finished,cues:hiddenRules.cues},
   {closed:true,started:false,finished:false,cues:[]},'closing the dialog while hidden does not consume the reveal');
 await waitFor(p,()=>revealTest.hasStarted());
 assert.equal((await p.evaluate(()=>revealTest.completeCurrent())).cues.filter(c=>c==='win').length,1);

 const paused=await p.evaluate(()=>revealTest.pauseAcrossAppSwitch());
 assert.deepEqual([paused.whileHidden.finished,paused.resumed.finished],[false,false],'leaving the foreground must not consume the reveal');
 assert.equal(paused.whileHidden.hash,paused.before);
 assert.equal(paused.resumed.hash,paused.before);
 assert.equal(paused.whileHidden.cues.includes('draw'),false);
 assert.equal(paused.resumed.cues.includes('draw'),false);
 assert.equal(paused.final.filter(x=>x==='shift').length,1);
 assert.equal(paused.final.filter(x=>x==='draw').length,1);
 const canvasResumed=await p.evaluate(()=>revealTest.pauseAcrossCanvasResize());
 assert.equal(canvasResumed.paused,true,'a transient non-drawable board must not consume a reveal');
 assert.equal(canvasResumed.cues.some(c=>['win','loss','draw'].includes(c)),false);
 assert.notEqual(versionedScript,'./assets/js/game.js?v=auto-result-reveal-20261210','do not reuse the old browser cache key');
 const results=[];
 const triples=frame=>frame.pieces.map(x=>[x.r,x.c,x.color]).sort();
 const cells=board=>board.flatMap((row,r)=>row.flatMap((color,c)=>color?[[r,c,color]]:[])).sort();
 const expected=(plan,board,done)=>plan.rings.flatMap((ring,layer)=>ring.flatMap(([r,c],i)=>{
   const [rr,cc]=done.includes(layer)?[r,c]:ring[(i+plan.dir+ring.length)%ring.length];
   return board[rr][cc]?[[r,c,board[rr][cc]]]:[];
 })).sort();
 for(const [size,kind,mode,moves,dir] of [[6,'full','cw',32,1],[8,'sparse','ccw',60,-1],
   [10,'full','alt',96,-1],[8,'sparse','alt',59,1],[6,'sparse','alt',0,1]]){
  const data=await p.evaluate(([size,kind,mode,moves])=>{
   const a=window.revealTest,base=a.start(size,kind,mode,moves),plan=a.open();
   const cues0=a.at(0), first=a.frame(70),pre=a.frame(plan.placeEnd),finalFrame=a.frame(plan.end);
   const rhythm=[],frames=[];
   const settle=[];
   for(const step of plan.spins){
     rhythm.push(a.at(step.start+10));
     frames.push(a.frame(step.start+step.duration*0.25));
     const k=frames.length-1;
     if(k<plan.spins.length-1){
     const end=step.start+step.duration;
     const expectedNext=plan.spins[k+1].start;
     const cuesBefore=a.cues(), cuesAtEnd=a.at(end);
     const frame=a.frame(end+80);
     settle.push({gap:expectedNext-end,cuesBefore,cuesAtEnd,frame,done:plan.spins.slice(0,k+1).map(x=>x.ring)});
     }
   }
   const almost=a.at(plan.end-1),done=a.at(plan.end),extra=a.at(plan.end+200);
   return {base,plan,cues0,first,pre,finalFrame,rhythm,frames,settle,almost,done,extra,actual:a.board(),resumed:a.returnFromBoard()};
  },[size,kind,mode,moves]);
  const {base,plan,cues0,first,pre,finalFrame,rhythm,frames,settle,almost,done,extra,actual,resumed}=data;
  assert.deepEqual(base.cues,[]);
  assert.deepEqual(plan.rings[0].slice(0,3),[[0,0],[0,1],[0,2]]);
  assert.equal(plan.rings.flat().length,size*size);
  assert.equal(new Set(plan.rings.flat().map(a=>a.join(','))).size,size*size);
  assert.deepEqual(plan.spins.map(x=>x.ring),Array.from({length:size/2},(_,k)=>size/2-1-k));
  assert.ok(first.pieces.length>0&&first.pieces.length<plan.placements.length);
  assert.equal(pre.pieces.length,base.board.flat().filter(Boolean).length);
    assert.equal(plan.dir,dir);
  assert.deepEqual(triples(pre),expected(plan,base.board,[]),'place the reverse-rotated, not final, board');
  assert.deepEqual(triples(finalFrame),cells(base.board),'completion may not snap to a different arrangement');
  assert.notDeepEqual(triples(pre),triples(finalFrame));
  assert.ok(plan.placements.every((p,i)=> i===0 ||
    p.layer>plan.placements[i-1].layer || (p.layer===plan.placements[i-1].layer&&p.position>plan.placements[i-1].position)));
  const settled=triples(pre);
  for(let k=0;k<frames.length;k++){
   assert.equal(frames[k].spinIndex,k);
   assert.equal(frames[k].pieces.length,settled.length);
   const ring=plan.rings[plan.spins[k].ring];
   const piece=plan.placements.find(x=>x.layer===plan.spins[k].ring);
   if(piece){
    const [r,c]=ring[(piece.position+dir+ring.length)%ring.length], t=0.0625;
    assert.ok(frames[k].pieces.some(x=>x.color===piece.color &&
      Math.abs(x.r-(piece.r+(r-piece.r)*t))<1e-6&&Math.abs(x.c-(piece.c+(c-piece.c)*t))<1e-6),
      'the active ring moves only toward its immediate neighbor');
   }
   assert.equal(rhythm[k].filter(x=>x==='shift').length,k+1);
  }
    for(const stop of settle){
   assert.ok(stop.gap>=160,'every completed circuit must visibly settle before the next starts');
   assert.equal(stop.frame.spinIndex,-1);
   assert.deepEqual(triples(stop.frame),expected(plan,base.board,stop.done));
   assert.ok(stop.frame.pieces.every(x=>x.lift===0&&x.alpha===1));
   assert.deepEqual(stop.cuesAtEnd,stop.cuesBefore);

  }
  assert.ok(cues0.includes('place'));
  assert.ok(!almost.some(x=>['win','loss','draw'].includes(x)));
  assert.ok(['win','loss','draw'].includes(done.at(-1)));
  assert.deepEqual(extra,done);
  assert.deepEqual(actual,base.board);
  assert.equal(resumed.finished,false,'returning from the board replays the result');
  assert.equal(resumed.started,true);
  results.push({size,kind,mode,dir,rings:plan.spins.length,duration:plan.end,ending:done.at(-1)});
 }
 const empty=await p.evaluate(()=>{
   const a=revealTest, start=a.start(10,'aborted'),plan=a.open();
   const checks=plan.spins.map(x=>a.frame(x.start+x.duration*0.25));
   a.hide();
   return {start,cue:a.cues(),follows:checks.map(x=>!!x.emptyRingMarker),finished:a.isFinished()};
 });
 assert.deepEqual(empty.follows,[false,true,true,true,true]);
 assert.equal(empty.finished,true);
 assert.deepEqual(empty.cue,['place']);
 const live=await p.evaluate(()=>{const a=revealTest;a.start(6,'full');a.mute();const plan=a.open();return {first:a.pixelHash(),duration:plan.end};});
 const snap=await p.evaluate(()=>revealTest.pixelHash());
 await waitFor(p,()=>revealTest.isFinished(),live.duration+3000);
 const final=await p.evaluate(()=>({compare:revealTest.compareSettled(),cues:revealTest.cues()}));
 assert.notEqual(live.first,final.compare.prev);
 assert.equal(final.compare.prev,final.compare.next);
 assert.deepEqual(final.cues,[]);
 if(process.env.REVEAL_SCREENSHOT)await p.screenshot({path:process.env.REVEAL_SCREENSHOT});
 // Result and the replay use a fixed top camera, independent of the match view.
 const views=await p.evaluate(()=>{
   const a=revealTest;
   a.setTilt(0);const top=a.pixelHash();
   a.setTilt(1);return {top,angledMatch:a.pixelHash()};
 });
 assert.equal(views.top,views.angledMatch);
 await p.emulateMedia({reducedMotion:'reduce'});
 const reduce=await p.evaluate(()=>{const a=revealTest;a.start(6,'full');a.unmute();const s=a.open();return {finished:s.finished,end:s.end,first:a.pixelHash(),plan:s};});
 assert.equal(reduce.finished,false,'Reduce Motion must not require a replay click');
 assert.ok(reduce.end>0,'there must be an automatic sequence in reduced motion');
 assert.equal(await p.locator('#btn-result-replay').isVisible(),false);
 const lowMotion=await p.evaluate(({spins})=>[revealTest.frame(90),revealTest.frame(spins[0].start+spins[0].duration*0.5)],reduce.plan);
 assert.ok(lowMotion[0].pieces.length>0&&lowMotion[0].pieces.length<36);
 assert.ok(lowMotion[0].pieces.every(piece=>Number.isInteger(piece.r)&&Number.isInteger(piece.c)));
 assert.ok(lowMotion.flatMap(frame=>frame.pieces).every(piece=>piece.lift===0&&piece.alpha===1),'reduced motion omits the drops, hops and fading');
 assert.ok(lowMotion[1].pieces.some(piece=>!Number.isInteger(piece.r)||!Number.isInteger(piece.c)),
   'auto-reveal with reduced motion must still visibly slide discs between cells');
 await waitFor(p,()=>revealTest.isFinished(),reduce.end+3000);
 assert.notEqual(await p.evaluate(()=>revealTest.pixelHash()),reduce.first);
 assert.equal(await p.evaluate(()=>revealTest.cues().filter(x=>x==='draw').length),1);

 // Check the actual painted board between the cell centers, not just whether
 // the final colors and score are right. Use the same mobile layout as autoplay.
 for (const [size,mode,moves] of [[6,'cw',32],[8,'ccw',60],[10,'alt',96],[10,'alt',95]]) {
  const capture=await p.evaluate(([size,mode,moves])=>{
   const a=revealTest,final=a.start(size,'full',mode,moves).board,plan=a.open();
   const samples=plan.spins.map(step=>[0.25,0.5,0.75].map(frac=>{
    const ms=step.start+step.duration*frac;
    a.at(ms);
    return {frac,frame:a.frame(ms),hash:a.pixelHash()};
   }));
   const target=a.frame(plan.end);
   return {plan,samples,target,final};
  },[size,mode,moves]);
  const {plan,final,target,samples}=capture;
  assert.deepEqual(triples(target),cells(final));
  for(let k=0;k<samples.length;k++){
   const {ring:layer}=plan.spins[k], ring=plan.rings[layer];
   const group=samples[k];
   assert.equal(new Set(group.map(s=>s.hash)).size,3,'the painted canvas must show three visibly different positions');
   for(const {frame,frac} of group){
    const wanted=plan.placements.map(p=>{
      const [r,c]=plan.rings[p.layer][(p.position+plan.dir+plan.rings[p.layer].length)%plan.rings[p.layer].length];
      const before=plan.spins.findIndex(step=>step.ring===p.layer);
      const f=before<k?1:p.layer===layer?frac:0;
      return [p.r+(r-p.r)*f,p.c+(c-p.c)*f,p.color];
    }).sort();
    assert.deepEqual(triples(frame),wanted,'only the active ring should move toward its adjacent cell');
    assert.ok(frame.pieces.every(p=>p.lift===0&&p.alpha===1),'no added movement perpendicular to the board');
   }
   assert.ok(ring.length>=4);
  }
 }
 await p.evaluate(()=>{revealTest.start(6,'full');revealTest.open();});
 await waitFor(p,()=>revealTest.hasStarted());
 await p.evaluate(()=>revealTest.completeCurrent());
 await p.setViewportSize({width:402,height:655});
 const board = p.locator('#result-snapshot-canvas');
 const panel = p.locator('.result-panel');
 const replay = p.locator('#btn-result-replay');
 const shapes = await Promise.all([board.boundingBox(),panel.boundingBox()]);
 assert.ok(shapes[0].width>=325 && shapes[1].height<=270, JSON.stringify(shapes));
 assert.equal(await replay.getAttribute('aria-label'),'演出をもう一度見る');
 await replay.click();
 assert.equal(await replay.isVisible(),false);
 assert.equal(await p.evaluate(()=>revealTest.isFinished()),false);
 await waitFor(p,()=>revealTest.isFinished());
 assert.equal(await replay.isVisible(),true);
 assert.equal(await p.evaluate(()=>revealTest.cues().filter(x=>x==='draw').length),2);
 if(process.env.REVEAL_MOBILE_SHOT)await p.screenshot({path:process.env.REVEAL_MOBILE_SHOT});
 const q=await ctx.newPage(), loadedScripts=[];
 q.on('request',req=>{if(new URL(req.url()).pathname.endsWith('/game.js'))loadedScripts.push(req.url());});
 q.on('pageerror',e=>errors.push(e.message));
 await q.emulateMedia({reducedMotion:'reduce'});
 await q.goto(base);
 await waitFor(q,()=>!!window.revealTest);
 assert.equal(loadedScripts.length,1);
 assert.equal(loadedScripts[0],new URL(versionedScript,base).href);
 await q.locator('[data-home-size="6"]').click();
 await q.locator('#btn-mode-pvp').click();
 await q.locator('#btn-home-view-top').click();
 await q.locator('#btn-start-game').click();
 let userMoves=0;
 for (;userMoves<32;userMoves++){
   const input=await waitFor(q,()=>revealTest.resultMeta()?'finished':revealTest.liveInput());
   if(input==='finished')break;
   assert.equal(input.moves,userMoves);
   await q.mouse.click(...input.point);
 }
 assert.ok(userMoves>=4);
 await waitFor(q,()=>{revealTest.liveInput();return revealTest.resultMeta()?.started;});
 const actualStart=await q.evaluate(()=>({last:revealTest.lastShift(),pre:revealTest.placementFrame()}));
 assert.equal(actualStart.last.move,userMoves);
 assert.deepEqual(triples(actualStart.pre),cells(actualStart.last.board),'reveal recovers the actual last pre-shift board');
 const entering=await q.evaluate(()=>revealTest.resultMeta());
 assert.deepEqual(entering,{started:true,finished:false,reduceMotion:true});
 assert.equal(await q.locator('#btn-result-replay').isVisible(),false);
 await q.locator('#btn-result-replay').waitFor({state:'visible',timeout:5000});
 const real=await q.evaluate(()=>({hash:revealTest.compareSettled(),cues:revealTest.cues().filter(c=>['win','loss','draw'].includes(c))}));
 assert.equal(real.hash.prev,real.hash.next);
 assert.equal(real.cues.length,1);
 await q.close();
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({results,emptyRings:empty.follows,finalFrameMatchesStatic:true,mute:true,reducedMotion:{duration:reduce.end},replay:true,actualPvpMoves:userMoves,drawablePause:true,versionedScript,topView:true,mobileSize:shapes,errors}));
}finally{await browser.close();}

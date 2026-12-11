import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
const playwright=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const engine=process.env.OMEGA_ENGINE||'chromium';
const record=process.env.OMEGA_RECORD;
const browser=await playwright[engine].launch(engine==='chromium'&&process.env.CHROMIUM_PATH?{
 executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']
}:{});
const origin='http://omega-fixture.test';
const root=resolve('.');
const hook=`
 const omegaAudio=[];
 for(const name of ['startOmegaAlertLoop','stopOmegaAlertLoop','playIronWallSlam','playPachinkoKyuin','playRockCrumbleFall','playGoldButtonCrash','playOmegaFanfare']){
  const real=AudioFX[name];
  AudioFX[name]=function(...args){omegaAudio.push([name,performance.now()]);return real.apply(this,args);};
 }
 window.omegaProbe={
  win(){
    Object.assign(state,{mode:'cpu',boardSize:6,difficulty:'proto_beta',playerColor:BLACK,viewMode:'top'});
    state.protoAlphaUnlocked=state.protoBetaUnlocked=true;
    startNewMatch();
    state.board=Array.from({length:6},()=>Array(6).fill(BLACK));
    state.board[0][0]=EMPTY;state.board[0][1]=WHITE;state.moveCount=31;
    return executeMove(0,0);
  },
  info(){return {screen:state.screen,difficulty:state.difficulty,waiting:state.unlockAnim?.awaitingTap,
    done:state.protoOmegaUnlocked&&!state.unlockAnim,
    unlocked:localStorage.getItem(PROTO_OMEGA_UNLOCK_KEY),audio:omegaAudio,
    audioState:AudioFX.ctx?.state,suppressed:AudioFX.bgmSuppressed,alert:!!AudioFX.omegaAlertTimer};},
  dismissAudio(){AudioFX.enabled=false;AudioFX.bgmEnabled=false;},
 };
`;
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.jpg':'image/jpeg'};
async function run({label,width,height,turn,lang='ja',touch=false,quiet=false,reducedMotion='no-preference'}){
 const context=await browser.newContext({viewport:{width,height},hasTouch:touch,locale:lang==='ja'?'ja-JP':'en-US',reducedMotion});
 const errors=[];
 try {
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin!==origin||route.request().method()!=='GET')return route.abort();
   const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
   const file=resolve(name);
   if(!file.startsWith(root+sep))return route.abort();
   const contentType=mime[name.match(/\.[a-z]+$/)?.[0]];
   if(!contentType)return route.fulfill({status:404});
   try {
    let body=await readFile(file);
    if(name==='assets/js/game.js')body=Buffer.from(body.toString().replace(/\}\)\(\);\s*$/,hook+'})();'));
    return route.fulfill({body,contentType});
   } catch(error){if(error.code!=='ENOENT')throw error;return route.fulfill({status:404});}
  });
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  let cap=null,frames=[],captureDir;
  if(record){
   captureDir=resolve(record,label);
   await mkdir(captureDir,{recursive:true});
   await page.addInitScript(()=>{
    const mirror=new WeakMap();
    const original=AudioNode.prototype.connect;
    let audio=null;
    AudioNode.prototype.connect=function(dest,...args){
     const result=original.call(this,dest,...args);
     if(dest===this.context.destination){
      const node=mirror.get(this.context)??this.context.createMediaStreamDestination();
      mirror.set(this.context,node);original.call(this,node,...args);
      if(!audio){
       const rec=new MediaRecorder(node.stream,{mimeType:'audio/webm;codecs=opus'}),parts=[];
       rec.ondataavailable=e=>parts.push(e.data);
       const ready=new Promise(resolve=>rec.onstop=()=>resolve(new Blob(parts,{type:rec.mimeType})));
       audio={rec,ready,start:Date.now()};rec.start();
      }
     }
     return result;
    };
    window.finishOmegaRecording=async()=>{
     if(!audio)return null;
     audio.rec.stop();const blob=await audio.ready;
     const bytes=new Uint8Array(await blob.arrayBuffer());
     return {audio:Array.from(bytes),start:audio.start};
    };
   });
  }
  await page.goto(origin+'/');
  await page.waitForFunction(()=>window.omegaProbe);
  const bg=page.locator('#screen-home');
  await bg.waitFor({state:'visible'});
  if(record){
   cap=await context.newCDPSession(page);
   cap.on('Page.screencastFrame',e=>{
    frames.push({time:e.metadata.timestamp,data:e.data});
    cap.send('Page.screencastFrameAck',{sessionId:e.sessionId}).catch(()=>{});
   });
   await cap.send('Page.startScreencast',{format:'jpeg',quality:90,maxWidth:1400,maxHeight:1000,everyNthFrame:1});
  }
  if(quiet)await page.evaluate(()=>omegaProbe.dismissAudio());
  else await page.mouse.click(6,6);
  await page.evaluate(()=>omegaProbe.win());
  await page.locator('#btn-result-home').waitFor({state:'visible'});
  await page.waitForFunction(()=>omegaProbe.info().unlocked==='1');
  if(record)await page.waitForTimeout(1750);
  await page.locator('#btn-result-home').click();
  const red=page.locator('#btn-omega-enemy');
  await red.waitFor({state:'visible',timeout:6000});
  const visible=await red.boundingBox();
  assert.ok(visible.x>=0&&visible.y>=0&&visible.x+visible.width<=width&&visible.y+visible.height<=height,`${label}: warning within viewport`);
  await page.waitForFunction(()=>omegaProbe.info().waiting===true);
  // Observe inside the document, not across a driver sleep near the hiding boundary.
  // This also preserves the samples when a compositor runs more slowly than the driver.
  await page.evaluate(()=>{
   const stage=document.getElementById('omega-unlock-stage'), wall=document.getElementById('omega-iron-wall');
   window.omegaExitSamples=[];
   let started=false;
   function sample(){
    const hidden=wall.classList.contains('hidden');
    if(!hidden && wall.style.transform==='translateY(112%)'){
     started=true;
     window.omegaExitSamples.push(wall.getBoundingClientRect().top-stage.getBoundingClientRect().top);
    }
    if(!started||!hidden)requestAnimationFrame(sample);
   }
   requestAnimationFrame(sample);
  });
  if(record)await page.waitForTimeout(360);
  if(reducedMotion==='reduce'){
   await page.keyboard.press('Tab');
   assert.equal(await page.evaluate(()=>document.activeElement?.id),'btn-omega-enemy','keyboard focus cannot fall behind the alert');
   await page.keyboard.press('Shift+Tab');
   assert.equal(await page.evaluate(()=>document.activeElement?.id),'btn-omega-enemy');
   await page.keyboard.press('Enter');
  }
  else {
   const at=await red.boundingBox();
   if(touch)await page.touchscreen.tap(at.x+at.width/2,at.y+at.height/2);
   else await red.click({force:true});
  }
  try {
   await page.waitForFunction(()=>omegaProbe.info().waiting===false,undefined,{timeout:3200});
  } catch(error) {
   const detail=await red.evaluate(e=>{
    const b=e.getBoundingClientRect();
    const hit=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);
    return {bounds:b.toJSON(),hit:hit?.id,screen:omegaProbe.info()};
   });
   throw new Error(`${label}: warning input did not start the wall: ${JSON.stringify(detail)}`,{cause:error});
  }
  if(turn)await page.setViewportSize({width:height,height:width});
  const falling=page.locator('#omega-falling-gold-btn');
  await page.waitForFunction(()=>!!document.getElementById('omega-falling-gold-btn').style.left);
  assert.equal(await falling.evaluate(e=>getComputedStyle(e).position),'absolute',`${label}: gold uses the stage coordinate system`);
  await page.waitForFunction(()=>getComputedStyle(document.getElementById('btn-proto-omega')).visibility==='visible');
  if(reducedMotion==='no-preference'){
   await page.waitForFunction(()=>!document.getElementById('omega-fx-canvas').classList.contains('hidden'));
   await page.waitForFunction(()=>{
    const c=document.getElementById('omega-fx-canvas'), b=c.getBoundingClientRect(), d=Math.min(devicePixelRatio,2);
    return b.width>0&&Math.abs(c.width-b.width*d)<=1&&Math.abs(c.height-b.height*d)<=1;
   });

  }
  const target=page.locator('#btn-proto-omega');
  const landed=await target.boundingBox();
  const view=page.viewportSize();
  assert.ok(landed.x>=0&&landed.y>=0&&landed.x+landed.width<=view.width&&landed.y+landed.height<=view.height,
   `${label}: landing stays visible after layout changes: ${JSON.stringify(landed)}`);
  await page.waitForFunction(()=>omegaProbe.info().done);
  if(reducedMotion==='no-preference'){
   const heights=await page.evaluate(()=>omegaExitSamples);
   assert.ok(heights.some(y=>y>7),`${label}: wall moved below its previous position before hiding; samples=${JSON.stringify(heights)}`);
  }
  const info=await page.evaluate(()=>omegaProbe.info());
  assert.equal(info.difficulty,'proto_omega');assert.equal(info.suppressed,false);assert.equal(info.alert,false);
  assert.deepEqual(errors,[]);
  if(!quiet)assert.equal(info.audioState,'running');
  else assert.notEqual(info.audioState,'running','the muted sequence does not start the audio engine');
  const sounds=info.audio.map(x=>x[0]);
  const order=['playIronWallSlam','playPachinkoKyuin','playRockCrumbleFall','playGoldButtonCrash','playOmegaFanfare'];
  assert.deepEqual(sounds.filter(x=>order.includes(x)),order);
  if(record){
   await page.waitForTimeout(550);
   const audio=await page.evaluate(()=>finishOmegaRecording());
   assert.ok(audio?.audio?.length);
   await cap.send('Page.stopScreencast');
   assert.ok(frames.length>60);
   await Promise.all(frames.map((f,i)=>writeFile(resolve(captureDir,String(i).padStart(5,'0')+'.jpg'),Buffer.from(f.data,'base64'))));
   await writeFile(resolve(captureDir,'times.json'),JSON.stringify({frames:frames.map(f=>f.time),audioStart:audio.start,cues:info.audio}));
   await writeFile(resolve(captureDir,'audio.webm'),Buffer.from(audio.audio));
  }
  console.log(JSON.stringify({label,landed,view,sounds}));
 }finally{await context.close();}
}
try {
 const cases=[{label:'portrait',width:402,height:700,touch:true},
  {label:'landscape',width:700,height:402,touch:true},
  {label:'desktop',width:1280,height:800},
  {label:'short-resize',width:390,height:430,turn:true,lang:'en',touch:true},
  {label:'reduced',width:320,height:440,quiet:true,reducedMotion:'reduce'}];
 const selected=process.env.OMEGA_CASE?.split(',');
 const tasks=cases.filter(x=>selected?selected.includes(x.label):(!record||['portrait','landscape','desktop'].includes(x.label)));
 if(record||engine==="webkit"){for(const task of tasks)await run(task);}
 else await Promise.all(tasks.map(run));
} finally { await browser.close(); }

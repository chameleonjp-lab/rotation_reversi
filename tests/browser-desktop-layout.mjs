import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const paths=['index.html','assets/js/game.js','assets/js/i18n.js','assets/js/online-client.js','assets/js/online-config.js','assets/css/game.css','assets/css/utilities.css','assets/workers/cpu.js'];
const files=new Map(await Promise.all(paths.map(async p=>[p,await readFile(p,'utf8')])));
const hook=`window.desktopFixture={
  locales:LANG_ORDER.map(x=>x.code),
  home(lang,mode,unlocked){
    setScreen('home'); saveLang(lang); applyTranslations();
    Object.assign(state,{protoAlphaUnlocked:unlocked,protoBetaUnlocked:unlocked,protoOmegaUnlocked:unlocked});
    syncHomeUI();
    document.querySelector('[data-home-mode="'+mode+'"]').click();
  },
  end(mode,scenario){
    Object.assign(state,{mode,boardSize:10,rotationMode:'alt',viewMode:'top',difficulty:'proto_omega'});
    startNewMatch();state.gameOver=true;state.moveCount=96;state.shiftCount=96;state.cpuUndoCount=12;
    state.board=state.board.map((row,i)=>row.map(()=>i<5?BLACK:WHITE));
    if(scenario==='unlock')state.justUnlockedKey='unlockOmega';
    if(scenario==='disconnect')remoteState={status:'finished',endedReason:'disconnect',winner:BLACK};
    populateResultData();setScreen('result');
  },
};`;
files.set('assets/js/game.js',files.get('assets/js/game.js').replace('    })();',hook+'    })();'));
const b=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE});
const origin='https://rotation-desktop.test';
try{
 const c=await b.newContext({reducedMotion:'reduce',serviceWorkers:'block'});
 await c.route('**/*',r=>{const u=new URL(r.request().url()),p=u.pathname.slice(1)||'index.html';
 assert.equal(u.origin,origin);
 return r.fulfill({contentType:p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':'text/html',body:files.get(p)||''});});
 // The separate browser-result-share suite exercises actual PNG generation.
 await c.addInitScript(()=>{HTMLCanvasElement.prototype.toBlob=function(cb){cb(null);};});
 const p=await c.newPage(),errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.goto(origin);
 await p.waitForFunction(()=>!!window.desktopFixture);
 const layouts=[[1024,650],[1280,720],[1366,768],[1440,900],[1536,864],[1920,1080],[2560,1440],[1280,560],[1280,480],[402,700],[320,420],[667,305]];
 const logs=[];
 for(const [width,height] of layouts){
  await p.setViewportSize({width,height});
  const data=await p.evaluate(({width,height})=>{
   const a=window.desktopFixture,errors=[],read=(s)=>document.querySelector(s);
   const size=(s)=>{const d=read(s),b=d.getBoundingClientRect();return [Math.round(b.width),Math.round(b.height),parseFloat(getComputedStyle(d).fontSize)];};
   const within=(screen,lang,mode)=>{
    for(const d of document.querySelectorAll(screen+' button,'+screen+' input,'+screen+' canvas,'+screen+' .result-panel,'+screen+' .home-panel,'+screen+' #result-title,'+screen+' #res-stat-mode')){
      if(!d.checkVisibility())continue;
      const b=d.getBoundingClientRect();
      const textClipped=(d.id==='result-title'||d.id==='res-stat-mode')&&d.scrollHeight>d.clientHeight+3;
      if(textClipped||b.width<=0||b.height<=0||b.top < -1||b.bottom>height+1||b.left < -1||b.right>width+1||d.scrollWidth>d.clientWidth+2)errors.push([lang,mode,d.id||d.textContent.trim().slice(0,28),[b.x,b.y,b.width,b.height].map(Math.round),d.scrollWidth,d.clientWidth]);
    }
   };
   for(const l of a.locales)for(const mode of ['cpu','pvp','online']){
    for(const unlocked of [false,true]){
      a.home(l,mode,unlocked);
      within('#screen-home',l,mode);
    }
    a.end(mode,mode==='online'?'disconnect':'unlock');
    within('#screen-result',l,mode);
   }
   a.home('ja','cpu',true);
   const home=size('.home-panel'), title=size('#home-title-main'), start=size('#btn-start-game'), setting=size('#btn-mode-cpu');
   a.end('cpu','unlock');
   const result=size('#result-snapshot-canvas'), score=size('#final-black'), action=size('#btn-result-share');
   return {errors,home,title,start,setting,result,score,action};
  },{width,height});
  if(process.env.DESKTOP_SCREENSHOTS&&width===1440){
   await p.screenshot({path:process.env.DESKTOP_SCREENSHOTS+'-result.png'});
   await p.evaluate(()=>desktopFixture.home('ja','cpu',true));
   await p.screenshot({path:process.env.DESKTOP_SCREENSHOTS+'-home.png'});
  }
  if(!process.env.REPORT_ONLY) {
   assert.equal(data.errors.length,0,JSON.stringify({width,height,failures:data.errors.slice(0,6)}));
   if(width>=1024&&height>=650){
    assert.ok(data.home[0]>=Math.min(900,width*0.72),JSON.stringify({width,height,home:data.home}));
    assert.ok(data.setting[1]>=44&&data.setting[2]>=14&&data.start[1]>=46&&data.title[2]>=32,JSON.stringify(data));
    assert.ok(data.result[0]>=Math.min(width*.48,height*.72,825)&&data.score[2]>=42&&data.action[1]>=42,JSON.stringify(data));
   }
  }
  logs.push({viewport:[width,height],...data});
 }
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify(logs));
}finally{await b.close();}

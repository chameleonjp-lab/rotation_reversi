import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

// Read the actual application. Inject only clock, DOM/Canvas and Worker boundaries.
// No browser, online client, render device, disk storage or telemetry is used.
const source = readFileSync(new URL("../assets/js/game.js", import.meta.url), "utf8");
const noop = () => {};
function section(first, last) {
  const a = source.indexOf(first);
  const b = source.indexOf(last, a + first.length);
  assert.ok(a >= 0 && b >= 0, first);
  return source.slice(a, b);
}
function func(name) {
  const code = source.match(new RegExp("^      function " + name + "\\([\\s\\S]*?^      }$", "m"));
  assert.ok(code, name);
  return code[0];
}
function run(snippets, value, scope) {
  return runInNewContext(snippets.join("\n") + "\n" + value, scope);
}
const el = (name = "") => {
  const set = new Set();
  return {
    dataset: { homeDiff: name }, style: {}, hidden: false,
    classList: { add: k => set.add(k), remove: k => set.delete(k), contains: k => set.has(k),
      toggle: (k,on) => on ? set.add(k) : set.delete(k) },
  };
};

test("play canvas changes backing size only on real resize and reinstates its CSS-pixel transform", () => {
  const writes = [];
  const transforms = [];
  const paints = [];
  const height = {px:750};
  let side = 360, widthPx = 300, heightPx = 150;
  const canvas = { getBoundingClientRect: () => ({ width: side, height: side }),
    get width() { return widthPx; }, set width(px) { writes.push(["w",px]); widthPx=px; },
    get height() { return heightPx; }, set height(px) { writes.push(["h",px]); heightPx=px; }};
  const ambient = { width:0, height:0 };
  const win = { devicePixelRatio:2.75, visualViewport:{scale:1,width:390,get height() {return height.px;}} };
  const state = { screen:"game" };
  const env = { canvas, ambientCanvas:ambient, ambientCtx: {setTransform:noop},
    ctx:{setTransform:x=>transforms.push(x)}, canvasCssSize:480, document:{hidden:false,documentElement:{style:{setProperty:noop}}},
    window:win, elBoardSlot:{getBoundingClientRect:canvas.getBoundingClientRect}, elBoardWrapper:el(),
    performance:{now:()=>5}, state, renderGameBoard:(t, advance)=>paints.push([t,advance]), renderResultSnapshot:noop };
  const resize = run([section("      let viewportWidth = 0;", "      function easeInOutCubic")], "resizeCanvas",env);
  resize();
  assert.deepEqual(writes,[["w",720],["h",720]]);
  assert.deepEqual(paints,[[5,false]]);
  writes.length=0; paints.length=0;
  for (height.px of [749,748,750]) resize();
  assert.deepEqual(writes,[]);
  assert.deepEqual(paints,[]);
  // Both DPRs round to the same backing size, but the logical transform must still change.
  win.devicePixelRatio = 1.999;
  resize(); assert.equal(widthPx,719); writes.length=0; paints.length=0;
  win.devicePixelRatio = 1.998;
  resize();
  assert.deepEqual(writes,[]);
  assert.equal(transforms.at(-1),1.998);
  assert.deepEqual(paints,[[5,false]]);
  win.devicePixelRatio=2;
  side=359;writes.length=0;
  resize();
  assert.deepEqual(writes,[["w",718],["h",718]]);
  assert.equal(env.canvasCssSize,359);
  writes.length=0;paints.length=0;side=0;
  resize();
  assert.deepEqual(writes,[]);
  assert.deepEqual(paints,[]);
  side=359;
  resize(true); // The context was restored without a resize.
  assert.deepEqual(writes,[]);
  assert.deepEqual(paints,[[5,false]]);
  assert.equal(transforms.at(-1),2);
});

test("pointer acceptance and hint markers agree for both online colors, without changing actual move rules", () => {
  const markers=[],moves=[];
  const state={ screen:"game",busy:false,gameOver:false,mode:"online",turn:1, targetTilt:0,tilt:0,
    online:{active:true,myColor:2},board:[[0]],hoverCell:null,anim:null };
  const scope={state,boardFrameAt:null,boardHiddenAt:null,document:{hidden:false},BOARD_SIZE:1,EMPTY:0,BLACK:1,canvasCssSize:360,
    isOmegaBattle:()=>false,syncOmegaBoardChassis:noop,getCameraParams:()=>({cosT:1}),
    getCellUnit:()=>1,cellCenter:()=>({bx:0,by:0}),project3D:()=>({scale:1,x:1,y:1}),drawBoard3D:noop,
    drawSettledDiscs:noop,ctx:{save:noop,restore:noop,beginPath:noop,clearRect:noop,fill:noop,stroke:noop,
      ellipse:()=>markers.push(1)},getLegalMoves:()=>[{r:0,c:0}],getFlips:()=>[[0,0]],
    getCpuColor:()=>2,cloud:{move:(r,c)=>moves.push([r,c])},executeMove:()=>moves.push("local") };
  const api=run([func("renderGameBoard"),func("boardMove")],"({ renderGameBoard, boardMove })",scope);
  for(const turn of [1,2]){
    state.turn=turn;state.online.myColor=3-turn;
    api.renderGameBoard(100);api.boardMove({r:0,c:0});
    assert.equal(markers.length,0);
    assert.equal(moves.length,0);
    state.online.myColor=turn;
    api.renderGameBoard(116);api.boardMove({r:0,c:0});
    assert.equal(markers.length,1);
    assert.deepEqual(moves,[[0,0]]);
    markers.length=moves.length=0;
  }
  state.mode="cpu";state.turn=2;
  api.renderGameBoard(130);api.boardMove({r:0,c:0});
  assert.equal(markers.length,0);assert.equal(moves.length,0);
  state.mode="pvp";
  api.renderGameBoard(146);api.boardMove({r:0,c:0});
  assert.equal(markers.length,1);assert.deepEqual(moves,["local"]);
});

function timer() {
  let now=0;
  const jobs=[];
  const set=(fn,delay)=>{const job={fn,at:now+delay};jobs.push(job);return job;};
  const clear=job=>{if(job)job.cancelled=true;};
  return {now:()=>now,set,clear,run(until) {
    for(;;){jobs.sort((a,b)=>a.at-b.at);if(!jobs.length||jobs[0].at>until)break;
      const job=jobs.shift();now=job.at;if(!job.cancelled)job.fn();}
    now=until;
  }};
}
function screenFixture() {
  const clock=timer(),starts=[],renders=[],shares=[];
  const state={screen:"result",sessionId:1,mode:"cpu",gameOver:true,moveCount:32,board:[[1]],
    pendingUnlockAnim:null,unlockVisualHold:null,unlockAnim:null};
  const resultShareDialog={open:false,close(){this.open=false;}};
  const env={state,ripples:[],unlockRays:[],unlockSparks:[],document:{body:el(),hidden:false},AudioFX:{bgmEnabled:false},screenHome:el(),screenGame:el(),
    screenResult:el(),resizeCanvas:noop,requestAnimationFrame:noop,performance:clock,setTimeout:clock.set,
    clearTimeout:clock.clear,resultReveal:{finished:true},resultSnapshotTime:0,resultShareDialog,
    clearResultShare:()=>shares.push("dispose"),prepareResultShare:()=>shares.push("prepare"),
    resultBoardKey:()=>state.board.join() + ":"+state.moveCount,
    beginResultReveal:()=>{if(!env.resultReveal)env.resultReveal={finished:false};},
    renderResultSnapshot:(t,sound)=>renders.push([env.resultReveal?.finished,sound]),
    triggerHomeUnlockSequence:type=>{starts.push(type);state.unlockAnim={type};state.unlockVisualHold=null;}};
  const setScreen=run([section("      function setScreen(", "      function createInitialBoard")], "({setScreen,queueUnlock:typeof scheduleHomeUnlock === 'function' ? scheduleHomeUnlock : ()=>{}})",env);
  return { clock,starts,renders,shares,state,env,setScreen:setScreen.setScreen,queueUnlock:setScreen.queueUnlock };
}

test("α, β and Ω reservations survive a 60ms home exit, and only one runs on re-entry", () => {
  for(const kind of ["alpha","beta","omega"]){
    const f=screenFixture();
    f.state.pendingUnlockAnim=f.state.unlockVisualHold=kind;
    f.setScreen("home");
    f.clock.run(60);f.state.sessionId++;f.setScreen("game");f.clock.run(100);
    assert.deepEqual(f.starts,[]);
    assert.equal(f.state.pendingUnlockAnim,kind);
    f.setScreen("home");f.setScreen("home");
    f.clock.run(400);
    assert.deepEqual(f.starts,[kind]);
    assert.equal(f.state.pendingUnlockAnim,null);
  }
});
test("leaving and returning before an old home timer expires does not run that visit's timer", () => {
  const f=screenFixture();f.state.pendingUnlockAnim=f.state.unlockVisualHold="omega";
  f.setScreen("home");f.clock.run(50);f.setScreen("game");f.clock.run(70);f.setScreen("home");
  f.clock.run(90);assert.deepEqual(f.starts,[]);
  f.clock.run(160);assert.deepEqual(f.starts,["omega"]);
});
test("pending unlock does not start in a hidden tab and can start once resumed", () => {
  const f=screenFixture();f.state.pendingUnlockAnim=f.state.unlockVisualHold="alpha";
  f.setScreen("home");f.clock.run(60);f.env.document.hidden=true;f.clock.run(100);
  assert.deepEqual(f.starts,[]);assert.equal(f.state.pendingUnlockAnim,"alpha");
  f.env.document.hidden=false;f.queueUnlock();f.clock.run(190);
  assert.deepEqual(f.starts,["alpha"]);
});
test("result board inspection does not recreate the reveal or share, and home clears its resources", () => {
  const f=screenFixture();f.state.screen="game";f.env.resultReveal=null;
  f.setScreen("result");
  assert.deepEqual(f.shares,["prepare"]);
  const initial=f.env.resultReveal;
  initial.finished=true;f.env.resultShareDialog.open=true;
  f.setScreen("game");
  assert.equal(f.env.resultShareDialog.open,false);
  f.setScreen("result");
  assert.equal(f.env.resultReveal,initial);
  assert.deepEqual(f.renders,[[false,true],[true,false]]);
  assert.deepEqual(f.shares,["prepare"]);
  f.setScreen("game");f.setScreen("home");
  assert.deepEqual(f.shares,["prepare","dispose"]);
});
test("opening a fresh result still has first reveal and share, for a new board value", () => {
  const f=screenFixture();f.state.screen="game";f.env.resultReveal=null;
  f.setScreen("result");const initial=f.env.resultReveal;
  f.setScreen("game");f.state.board=[[2,1]];f.state.moveCount++;
  f.env.resultReveal=null;
  f.setScreen("result");
  assert.notEqual(f.env.resultReveal,initial);
  assert.deepEqual(f.renders,[[false,true],[false,true]]);
});

function cpuFixture() {
  const clock=timer(),starts=[],moves=[],instances=[],calculations=[];
  const state={sessionId:0,screen:"game",boardSize:8,turn:1,mode:"cpu",playerColor:2,
    difficulty:"proto_omega",rotationMode:"cw",cpuTimer:null,passTimer:null,cpuUndoHistory:[],viewMode:"top"};
  const env={state,URL,document:{hidden:false},boardHiddenAt:null,resultReveal:null, resultPresentationKey:null, resultSharePrepared:false, clearResultShare:noop, console,
    getCpuColor:()=>1,updateGameUI:noop,setScreen:()=>{state.screen="game";},syncViewButtons:noop,countMatch:noop,
    elPassOverlay:el(),elResultWaitBar:el(),shiftFlash:el(),advanceTurn:()=>{state.turn=2;},
    buildBoardGeometry:noop,createInitialBoard:()=>[[0]],getFlips:()=>[[0,0]],EMPTY:0,BLACK:1,BOARD_SIZE:8,
    chooseCpuMove:()=>{calculations.push([state.sessionId,clock.now()]);return {r:0,c:0};},executeMove:(r,c)=>{moves.push([state.sessionId,clock.now(),r,c]);state.turn=2;return true;},
    setTimeout:clock.set,clearTimeout:clock.clear};
  const control={mode:"normal"};
  env.Worker=class {
    constructor(){if(control.mode==="constructorThrows")throw new Error("injected constructor error");this.tail=clock.now();this.dead=false;instances.push(this);}
    terminate(){this.dead=true;}
    postMessage(msg){
      const cb=this.onmessage,err=this.onerror,decodeErr=this.onmessageerror;const kind=control.mode;
      if(kind==="postThrows")throw new Error("injected worker transport error");
      if(kind==="silence")return;
      const start=Math.max(clock.now(),this.tail);this.tail=start+1000;
      clock.set(()=>{if(!this.dead)starts.push([msg.sessionId,clock.now()]);},start-clock.now());
      clock.set(()=>{ // a delivery already queued at reset may still be observed
        if(kind==="failure"){if(!this.dead)err();return;}
        if(kind==="messageerror"){if(!this.dead)decodeErr();return;}
        if(kind==="errorRace"){err();decodeErr();} // both deliveries were already queued
        if(kind==="falseThenSuccess")cb({data:{sessionId:msg.sessionId,reqId:msg.reqId,ok:false}});
        cb({data:{sessionId:msg.sessionId,reqId:msg.reqId,ok:kind!=="okFalse",
          move:kind==="illegalMove"?{r:0,c:5}:{r:0,c:0}}});
      },this.tail-clock.now());
    }
  };
  const api=run([section("      let cpuWorker = null;", "      function populateResultData").replace("import.meta.url", '"file:///isolation/assets/js/game.js"'),func("startNewMatch")],
    "({ start:startNewMatch, pause:typeof pauseCpuReplyTimer==='function'?pauseCpuReplyTimer:()=>{}, arm:typeof armCpuReplyTimer==='function'?armCpuReplyTimer:()=>{}, flush:typeof flushCpuTurn==='function'?flushCpuTurn:()=>{} })",env);
  return {...api,clock,state,control,starts,moves,instances,env,calculations};
}
test("reset cancels an in-flight CPU job without letting its late result touch the next match", () => {
  const f=cpuFixture();
  f.start();f.clock.run(230);f.start();f.clock.run(1450);
  assert.deepEqual(f.starts,[[1,220],[2,450]]);
  assert.deepEqual(f.moves,[[2,1450,0,0]]);
  assert.equal(f.instances[0].dead,true);
  f.clock.run(9000);
  assert.equal(f.moves.length,1);
});
test("CPU explicit error, synchronous post failure and silence recover once in the current match", () => {
  for(const kind of ["failure","postThrows","silence"]){
    const f=cpuFixture();f.control.mode=kind;
    f.start();f.clock.run(12000);
    assert.equal(f.moves.length,1,kind);
    assert.equal(f.moves[0][0],1,kind);
    assert.equal(f.state.busy,false,kind);
  }
});

test("CPU watchdog cannot fall back while hidden and allows a fresh visible reply window", () => {
  const f=cpuFixture();f.control.mode="silence";f.start();f.clock.run(300);
  f.env.document.hidden=true;f.pause();f.clock.run(15000);
  assert.deepEqual(f.moves,[]);
  f.env.document.hidden=false;f.arm();f.clock.run(20999);
  assert.deepEqual(f.moves,[]);
  f.clock.run(21000);assert.deepEqual(f.moves,[[1,21000,0,0]]);
});
test("offline visual time excludes a hidden interval; replacement, online, and game fields are not rewound", () => {
  const restored={},surface=id=>({addEventListener:(event,fn)=>{assert.equal(event,"contextrestored");restored[id]=fn;}}),jobs=[];
  const scope={canvas:surface("board"),ambientCanvas:surface("ambient"),resultSnapshotCanvas:surface("result"),
    emblemCanvas:surface("emblem"),resizeCanvas:x=>jobs.push(x),renderHomeEmblem:()=>jobs.push("home"),
    boardFrameAt:123,pauseCpuReplyTimer:noop,armCpuReplyTimer:noop,flushCpuTurn:noop,scheduleHomeUnlock:noop,state:{screen:"game",sessionId:2,mode:"pvp",anim:{startTime:100},turn:1,moveCount:7},
    document:{hidden:false},window:{addEventListener:noop},performance:{now:()=>0},cloud:{reconnect:noop},syncResultRevealVisibility:noop};
  const hooks=section('      document.addEventListener("visibilitychange"', '      // Online status and long localized labels');
  const all = source.includes("      let boardHiddenAt")
    ? section("      let boardHiddenAt", '      document.addEventListener("visibilitychange"') + hooks : hooks;
  scope.document.addEventListener=(key,fn)=>{scope.visibility=fn;};
  let now=140;scope.performance.now=()=>now;scope.document.hidden=true;scope.visibilityState="hidden";
  run([all],"true",scope);
  scope.visibility();now=1140;scope.document.hidden=false;scope.visibility();
  assert.equal(scope.state.anim.startTime,1100);
  assert.equal(scope.state.turn,1);assert.equal(scope.state.moveCount,7);
  now=1200;scope.document.hidden=true;scope.visibility();
  scope.state.anim={startTime:1700};now=2200;scope.document.hidden=false;scope.visibility();
  assert.equal(scope.state.anim.startTime,2200);
  scope.state.mode="online";scope.state.anim={startTime:2310};
  now=2350;scope.document.hidden=true;scope.visibility();now=4350;scope.document.hidden=false;scope.visibility();
  assert.equal(scope.state.anim.startTime,2310);
  assert.equal(scope.boardFrameAt,null);
  assert.deepEqual(Object.keys(restored),["board","ambient","result","emblem"]);
  assert.deepEqual(jobs,[false,false,false]);
  jobs.length=0;
  scope.document.hidden=true;restored.board();assert.deepEqual(jobs,[]);
  scope.document.hidden=false;scope.visibility();restored.board();restored.result();restored.emblem();
  assert.deepEqual(jobs,[true,true,true]);
  scope.state.screen="home";restored.emblem();assert.deepEqual(jobs,[true,true,true,"home"]);
});

test("restorative paint cannot finish a turn; settled play still completes once", () => {
  const state={screen:"game",mode:"pvp",turn:1,busy:true,gameOver:false,tilt:0,targetTilt:0};
  let commits=0,paint=0;
  state.anim={type:"shift",startTime:0,duration:440,dir:1,fromBoard:[[1]],onDone(){
    commits++;state.anim=null;
  }};
  const env={state,boardFrameAt:0,boardHiddenAt:null,document:{hidden:false},EMPTY:0,BOARD_SIZE:1,canvasCssSize:360,ctx:{clearRect:noop},
    isOmegaBattle:()=>false,syncOmegaBoardChassis:noop,getCameraParams:()=>({}),getCellUnit:()=>1,
    getNextMap:()=>[[[0,0]]],cellCenter:()=>({bx:0,by:0}),drawBoard3D:noop,
    drawSettledDiscs:()=>paint++,drawDisc3D:()=>paint++};
  const render=run([func("renderGameBoard"),func("easeInOutCubic")],"renderGameBoard",env);
  render(600,false);
  assert.equal(paint,1);assert.equal(commits,0);
  render(600);
  render(616);
  assert.equal(paint,3);assert.equal(commits,1);
});
test("camera inclination at the same elapsed time matches 60Hz and 120Hz", () => {
  function measure(rate) {
    const state={screen:"game",mode:"pvp",busy:true,gameOver:false,tilt:0,targetTilt:1,anim:null};
    const env={state,boardFrameAt:0,boardHiddenAt:null,document:{hidden:false},canvasCssSize:360,ctx:{clearRect:noop},isOmegaBattle:()=>false,
      syncOmegaBoardChassis:noop,getCameraParams:()=>({}),getCellUnit:()=>1,drawBoard3D:noop,drawSettledDiscs:noop};
    const render=run([func("renderGameBoard")],"renderGameBoard",env);
    for(let i=1;i<=rate/10;i++)render(i*1000/rate);
    return state.tilt;
  }
  assert.ok(Math.abs(measure(60)-0.648701968384) < 1e-10);
  assert.ok(Math.abs(measure(120)-measure(60)) < 1e-10);
});
test("explicit result replay stays available and does not rebuild share data", () => {
  const state={screen:"result",gameOver:true};let trigger;
  const shown=[],renders=[];
  const scope={state,resultReveal:{finished:true},resultReplayButton:{addEventListener(_,f){trigger=f;}},
    performance:{now:()=>210},beginResultReveal:(now,manual)=>shown.push([now,manual]),
    renderResultSnapshot:(now,sound)=>renders.push([now,sound])};
  run([section('      resultReplayButton?.addEventListener("click"', '      function updateGameUI')],"true",scope);
  trigger();
  assert.deepEqual(shown,[[210,true]]);assert.deepEqual(renders,[[210,true]]);
  scope.state.screen="game";trigger();assert.equal(shown.length,1);
});

for (const kind of ["failure","messageerror","okFalse","illegalMove","postThrows","absent","constructorThrows","silence","normal"]) {
  test("background CPU " + kind + " settles once, only in the visible current turn", () => {
    const f=cpuFixture();
    f.control.mode=kind;
    if (kind==="absent") f.env.Worker=undefined;
    f.start();
    f.clock.run(200);
    f.env.document.hidden=true;f.pause();
    f.clock.run(3000);
    assert.deepEqual(f.moves,[],kind + " moved while hidden");
    assert.deepEqual(f.calculations,[],kind + " searched on the main thread while hidden");
    assert.equal(f.state.busy,true);
    f.env.boardHiddenAt=200;f.env.document.hidden=false;f.flush();
    assert.deepEqual(f.moves,[],kind+" moved before the visible event");
    f.env.boardHiddenAt=null;f.arm();f.flush();
    f.clock.run(3000);
    if(kind==="silence") {
      assert.deepEqual(f.moves,[]);
      f.clock.run(9000);
    }
    assert.equal(f.moves.length,1,kind);
    assert.equal(f.moves[0][0],1,kind);
    assert.deepEqual(f.moves[0].slice(2),[0,0]);
    assert.equal(f.calculations.length,kind==="normal" ? 0 : 1,kind);
    f.arm();f.flush();f.clock.run(15000);
    assert.equal(f.moves.length,1,kind);
  });
}

test("queued fallback from a previous hidden match loses to reset; queued event races don't affect the new turn", () => {
  const f=cpuFixture();
  f.control.mode="okFalse";
  f.start();f.clock.run(200);f.env.document.hidden=true;f.pause();
  f.clock.run(1300);assert.equal(f.moves.length,0);
  f.control.mode="normal";
  f.start();f.clock.run(1600);
  f.env.document.hidden=false;f.arm();f.flush();f.clock.run(1600);
  assert.equal(f.moves.length,0);
  f.clock.run(2520);
  assert.deepEqual(f.moves,[[2,2520,0,0]]);
  assert.equal(f.calculations.length,0);
});

test("twice-failed Worker and a late same-request success don't duplicate fallback or the active turn", () => {
  const f=cpuFixture();
  f.control.mode="errorRace";
  f.start();f.clock.run(200);f.env.document.hidden=true;f.pause();
  f.clock.run(1300);assert.equal(f.moves.length,0);
  assert.equal(f.calculations.length,0);
  f.env.document.hidden=false;f.arm();f.flush();f.clock.run(15000);
  assert.deepEqual(f.moves,[[1,1300,0,0]]);
  assert.deepEqual(f.calculations,[[1,1300]]);
});

test("late background rAF cannot finalize a local turn before the visible event; online timing is unchanged", () => {
  for (const mode of ["pvp","cpu","online"]) {
    let commits=0,paint=0;
    const state={screen:"game",mode,turn:1,busy:true,gameOver:false,tilt:0,targetTilt:0};
    state.anim={type:"shift",startTime:100,duration:440,dir:1,fromBoard:[[1]],onDone(){
      commits++;state.turn=2;state.anim=null;
    }};
    const env={state,boardFrameAt:0,boardHiddenAt:140,document:{hidden:true},resultReveal:null,rafId:null,
      renderAmbient:noop,renderHomeEmblem:noop,requestAnimationFrame:noop,
      EMPTY:0,BOARD_SIZE:1,canvasCssSize:360,ctx:{clearRect:noop},isOmegaBattle:()=>false,
      syncOmegaBoardChassis:noop,getCameraParams:()=>({}),getCellUnit:()=>1,getNextMap:()=>[[[0,0]]],
      cellCenter:()=>({bx:0,by:0}),drawBoard3D:noop,drawSettledDiscs:()=>paint++,drawDisc3D:()=>paint++};
    const tick=run([func("renderGameBoard"),func("tick"),func("easeInOutCubic")],"tick",env);
    tick(600);
    if(mode==="online"){assert.equal(commits,1);assert.equal(state.turn,2);continue;}
    assert.equal(commits,0);assert.equal(paint,0);assert.equal(state.turn,1);
    env.document.hidden=false;tick(1100); // dispatched before its visibilitychange handler
    assert.equal(commits,0);assert.equal(state.turn,1);
    state.anim.startTime+=960;env.boardHiddenAt=null;
    tick(1499);assert.equal(commits,0);assert.equal(state.turn,1);
    tick(1500);tick(1516);assert.equal(commits,1);assert.equal(state.turn,2);
  }
});

test("an accepted failure is not replaced by a later success from the same live Worker", () => {
  const f=cpuFixture();
  f.control.mode="falseThenSuccess";
  f.start();f.clock.run(200);f.env.document.hidden=true;f.pause();
  f.clock.run(3000);
  assert.deepEqual(f.moves,[]);
  assert.deepEqual(f.calculations,[]);
  f.env.document.hidden=false;f.arm();f.flush();
  assert.deepEqual(f.moves,[[1,3000,0,0]]);
  assert.deepEqual(f.calculations,[[1,3000]]);
  assert.equal(f.instances[0].dead,false);
});


function homeLifecycleFixture(src) {
  const f = name => src.match(new RegExp("^      function " + name + "\\([\\s\\S]*?^      }$", "m"))?.[0];
  const begin=src.indexOf('      document.addEventListener("visibilitychange"');
  const end=src.indexOf('      // Online status and long localized labels',begin);
  if(begin<0||end<0) throw Error("visibility extraction");
  const hooks=src.slice(begin,end);
  const funcs=["finishHomeUnlockSequence","clearHomeUnlockSafety","armHomeUnlockSafety","isTimedHomeUnlock","homeUnlockFrameBlocked","syncHomeUnlockVisibility",
    "triggerHomeUnlockSequence","setScreen","scheduleHomeUnlock","sampleRoundedRectPerimeter","renderAmbient","renderHomeEmblem","easeInOutCubic","tick"].map(f).filter(Boolean);
  const burstScript=f("spawnUnlockBurst").replace("function spawnUnlockBurst", "function realSpawnUnlockBurst");
  const clock={now:0,sequence:0,jobs:new Map(),cancelled:[]};
  clock.set=(callback,delay)=>{const id=++clock.sequence;clock.jobs.set(id,{callback,due:clock.now+delay});return id;};
  clock.clear=id=>{const j=clock.jobs.get(id);if(j)clock.cancelled.push(j);clock.jobs.delete(id);};
  clock.to=t=>{for(;;){const upcoming=[...clock.jobs].filter(([,x])=>x.due<=t).sort((a,b)=>a[1].due-b[1].due||a[0]-b[0])[0];if(!upcoming)break;
    const [id,j]=upcoming;clock.now=j.due;clock.jobs.delete(id);j.callback();}clock.now=t;};
  const log={burst:[],ctx:[],homeUI:[],opa:[],board:[],emblem:[],bgm:[],rafs:0};
  const box=()=>{const classes=new Set();return {offsetWidth:200,style:{},classList:{add:(...v)=>v.forEach(k=>classes.add(k)),remove:(...v)=>v.forEach(k=>classes.delete(k)),toggle:(k,v)=>v?classes.add(k):classes.delete(k),contains:k=>classes.has(k)},getBoundingClientRect:()=>({left:10,top:20,width:30,height:40})};};
  const state={screen:"home",mode:"cpu",unlockAnim:null,unlockVisualHold:null,pendingUnlockAnim:null,unlockSafetyTimer:null,cancelUnlock:null,
    homePerimeterTarget:0,homePerimeterPos:0,homePerimeterPulse:0,homePerimeterRedUntil:0};
  const document={hidden:false,visibilityState:"visible",body:box(), addEventListener(n,fn){if(n==="visibilitychange")this.visible=fn;}};
  const noop=()=>{};
  const aux={addEventListener:noop,width:260,height:260};const env={WHITE:2,BLACK:1,state,document,canvas:aux,ambientCanvas:aux,resultSnapshotCanvas:aux,emblemCanvas:aux,window:{innerWidth:390,innerHeight:844,addEventListener:noop},performance:{now:()=>clock.now},T:()=>({}),
    AudioFX:{bgmEnabled:false,ctx:null,stopBgm:()=>log.bgm.push("stop"),startBgmIfEnabled:noop,playUnlockAlertAlpha:noop,playUnlockAlertBeta:noop},
    syncHomeUI:()=>log.homeUI.push([state.screen,clock.now]),log,clock, setTimeout:clock.set,clearTimeout:clock.clear,
    requestAnimationFrame:()=>++log.rafs,renderGameBoard:n=>log.board.push([state.screen,n]),resizeCanvas:noop,
    syncResultRevealVisibility:noop,pauseCpuReplyTimer:noop,armCpuReplyTimer:noop,flushCpuTurn:noop,cloud:{reconnect:noop},
    clearResultShare:noop,renderResultSnapshot:noop,beginResultReveal:noop,resultBoardKey:()=>1,prepareResultShare:noop,resultShareDialog:{open:false},
    triggerOmegaUnlockSequence:()=>{state.unlockAnim={type:"omega",startTime:clock.now,duration:60000};},
    unlockRays:[],unlockSparks:[],ripples:[],omegaBgLightning:{nextAt:0},isOmegaBattle:()=>false,
    ambientCtx:new Proxy({clearRect:()=>log.ctx.push([state.screen,clock.now])},{get:(o,k)=>o[k]??noop}),
    emblemCtx:new Proxy({clearRect:()=>log.emblem.push([state.screen,clock.now]),createLinearGradient:()=>({addColorStop:noop})},{get:(o,k)=>o[k]??noop}),
  };
  for (const id of ["screenHome","screenGame","screenResult","elUnlockOverlay","elUnlockFlashVeil","btnProtoAlpha","btnProtoBeta","elUnlockBanner","elUnlockBannerKicker","elUnlockBannerTitle","elUnlockBannerSub"])env[id]=box();
  const compiled=Function(...Object.keys(env),["let resultReveal=null,resultSnapshotTime=0,rafId=null,homeUnlockTimer=null,homeUnlockVisit=0,resultSharePrepared=false,resultPresentationKey=null,boardFrameAt=null,boardHiddenAt=null,canvasRestorePending=false,emblemRestorePending=false;",...funcs,burstScript,"function spawnUnlockBurst(el,b){log.burst.push([b,clock.now]);realSpawnUnlockBurst(el,b);}",hooks,"return {triggerHomeUnlockSequence,setScreen,tick};"].join("\n"))(...Object.values(env));
  function hidden(value, at, dispatch=true) {
    clock.to(at);document.hidden=value;document.visibilityState=value?"hidden":"visible";if(dispatch)document.visible();
  }
  return {...compiled,env,clock,state,log,hidden, start(type,at=100){clock.to(at);compiled.triggerHomeUnlockSequence(type);},
    frame(now,when=now){clock.to(when);compiled.tick(now);}, overlay:env.elUnlockOverlay, veil:env.elUnlockFlashVeil};
}
function homeLifecycleChecks(fixture, src) {
 const check=(b,t)=>{if(!b)throw Error(t);};
 const tests=[
  ["alpha queued hidden rAF and visible event ordering",() => {
    const f=fixture(src);f.start("alpha");f.frame(1040);const count=f.log.ctx.length;
    f.hidden(true,1100);f.frame(2500);check(f.state.unlockAnim&&!f.state.unlockAnim.revealed,"hidden rAF reveals/consumes");
    check(f.log.ctx.length===count&&f.log.emblem.length===count,"hidden effect clears canvas");
    f.hidden(false,4100,false);f.frame(4100);check(f.state.unlockAnim&&!f.state.unlockAnim.revealed,"rAF before visible handler advances");
    f.env.document.visible();f.frame(1080,4100);check(f.log.ctx.length===count&&f.log.emblem.length===count,"old timestamp clears new frame");
    f.frame(4449);check(f.log.burst.length===0,"early alpha reveal");
    f.frame(4450);check(f.log.burst.length===1&&!f.overlay.classList.contains("hidden"),"lost alpha break after resume");
    f.frame(6100);check(!f.state.unlockAnim&&f.log.burst.length===1,"alpha cutoff or replay");
  }],
  ["no hidden rAF: real safety timer alone",()=>{
    const f=fixture(src);f.start("alpha");f.hidden(true,700);f.clock.to(5000);
    check(f.state.unlockAnim&&!f.overlay.classList.contains("hidden"),"hidden safety timer consumes animation");
    f.hidden(false,5000);f.frame(5750);check(f.log.burst.length===1&&!!f.state.unlockAnim,"resume never rendered reveal");
    f.frame(7400);check(!f.state.unlockAnim,"resume never completes");
  }],
  ["beta flash does not mutate a later alpha instance",()=>{
    const f=fixture(src);f.start("beta");f.frame(1650);check(f.log.burst.length===1,"beta reveal missing");
    f.clock.to(1700);f.setScreen("game");f.clock.to(1720);f.setScreen("home");f.start("alpha",1740);
    const current=f.veil.style.background;const detached=f.clock.cancelled[0];
    f.clock.to(1870);check(f.veil.style.background===current,"registered older beta timer mutated newer alpha");
    if(detached)detached.callback(); // additionally inject a callback already taken by a scheduler
    check(f.state.unlockAnim?.type==="alpha","old safety callback cleared newer alpha");
  }],
  ["leaving Home never unlocks over a game or stale frame",()=>{
    const f=fixture(src);f.start("alpha");f.hidden(true,800);f.setScreen("game");const ui=f.log.homeUI.length;
    f.hidden(false,4500);f.frame(820,4510);
    check(f.state.screen==="game"&&!f.state.unlockAnim&&f.log.burst.length===0&&f.log.homeUI.length===ui,"post-exit Home mutation");
  }],
  ["revealed beta particles do not reach a game canvas; ordinary ripple remains",()=>{
    const f=fixture(src);f.start("beta");f.frame(1650);check(f.env.unlockRays.length>0&&f.env.unlockSparks.length>0&&f.env.ripples.length>0,"no real beta particles");
    const ordinary={x:10,y:10,r:10,maxR:100,alpha:1,color:"red"};f.env.ripples.push(ordinary);
    f.clock.to(1700);f.setScreen("game");f.frame(1740);
    check(f.env.unlockRays.length===0&&f.env.unlockSparks.length===0&&f.env.ripples.length===1,"stale Home particles reach another screen");
    check(f.env.ripples[0]===ordinary&&ordinary.r>10,"ordinary ambient ripple dropped");
  }],
  ["visible alpha and beta still reveal once and terminate",()=>{
    for(const [type,reveal,end] of [["alpha",1450,3100],["beta",1650,4100]]){
      const f=fixture(src);f.start(type);f.frame(reveal-1);check(f.log.burst.length===0,"early reveal");
      f.frame(reveal);f.frame(reveal+221);check(f.log.burst.length===1,"wrong reveal count");
      f.frame(end);check(!f.state.unlockAnim,"did not finish at expected duration");
    }
  }],
  ["visible safety remains when frame delivery is absent",()=>{
    const f=fixture(src);f.start("alpha");f.clock.to(3159);check(!!f.state.unlockAnim,"premature safety");f.clock.to(3160);check(!f.state.unlockAnim,"safety did not clean up");
  }],
  ["beta veil waits its own remaining visual interval through hide",()=>{
    const f=fixture(src);f.start("beta");f.frame(1650);const bright=f.veil.style.background;
    f.hidden(true,1700);f.clock.to(6100);check(f.veil.style.background===bright,"hidden beta fade");
    f.hidden(false,6100);f.frame(6269);check(f.veil.style.background===bright,"early resumed beta fade");
    f.frame(6270);check(f.veil.style.background!==bright,"missing resumed beta fade");
  }],
  ["repeated visibility and detached safety never double complete active alpha",()=>{
    const f=fixture(src);f.start("alpha");f.hidden(true,800);f.hidden(true,1000);f.hidden(false,2800);f.hidden(false,2800);
    const stale=f.clock.cancelled[0];if(stale)stale.callback();
    check(f.state.unlockAnim?.type==="alpha","detached safety killed live alpha");
    f.frame(3450);check(f.log.burst.length===1,"repeat visibility shifted break time");
    f.hidden(true,3500);f.hidden(false,4500);f.frame(6099);check(!!f.state.unlockAnim,"second hide counted as elapsed");
    f.frame(6100);f.frame(6260);check(!f.state.unlockAnim&&f.log.burst.length===1,"repeated resume duplicated reveal or forgot cleanup");
  }],
  ["omega remains its own sequence on visibility",()=>{
    const f=fixture(src);f.start("omega");f.hidden(true,500);f.hidden(false,5000);
    check(f.state.unlockAnim?.type==="omega"&&f.state.unlockAnim.startTime===100,"omega clock changed");
  }],
 ];
 return tests.map(([name,fn])=>{try{fn();return {name,pass:true};}catch(e){return {name,pass:false,why:e.message};}});
}
// Exercise the frozen app's individual Home functions with injected DOM/Canvas/clock only.
for (const outcome of homeLifecycleChecks(homeLifecycleFixture, source)) {
  test("active Home unlock: " + outcome.name, () => assert.ok(outcome.pass, outcome.why));
}

function restoredBoardFixture() {
  const listeners = {}, page = {}, paints = [], transforms = [];
  const canvas = { width:300, height:150, addEventListener:noop, getBoundingClientRect:()=>({width:360,height:360}) };
  const document = { hidden:false, documentElement:{style:{setProperty:noop}},
    addEventListener:(type,fn)=>{ listeners[type] = fn; } };
  const window = { devicePixelRatio:1, innerWidth:390, innerHeight:750,
    addEventListener:(type,fn)=>{ page[type] = fn; } };
  const state = { screen:"game", mode:"pvp", turn:1, moveCount:7, anim:null };
  const otherSurface = { addEventListener:noop };
  const ambientCanvas = { width:0,height:0,addEventListener:noop };
  const scope = {canvas, document, window, state, canvasCssSize:480, boardFrameAt:null,
    elBoardSlot:canvas, elBoardWrapper:el(), ctx:{setTransform:value=>transforms.push(value)},
    ambientCanvas, ambientCtx:{setTransform:noop}, resultSnapshotCanvas:otherSurface, emblemCanvas:otherSurface,
    performance:{now:()=>400}, renderGameBoard:(_time,advance)=>paints.push(advance), renderResultSnapshot:noop,
    renderHomeEmblem:noop, syncResultRevealVisibility:noop, syncHomeUnlockVisibility:noop,
    pauseCpuReplyTimer:noop,armCpuReplyTimer:noop,flushCpuTurn:noop,scheduleHomeUnlock:noop,cloud:{reconnect:noop} };
  const hooks = section("      let boardHiddenAt", "      // Online status and long localized labels");
  const initialSize = run([func("resizeCanvas"), "let viewportWidth=0, viewportHeight=0, boardBackingDpr=0;", hooks], "resizeCanvas", scope);
  initialSize(); paints.length = 0; transforms.length = 0;
  return {canvas,window,document,visibility:()=>listeners.visibilitychange(),dispatchPageShow:persisted=>page.pageshow?.({persisted}),
    state,paints,transforms};
}

test("return to a visible tab restores board DPR even without a resize or context event", () => {
  const f=restoredBoardFixture();
  assert.equal(f.canvas.width,360);
  f.document.hidden=true; f.visibility();
  f.window.devicePixelRatio=2;
  assert.equal(f.canvas.width,360);
  f.document.hidden=false; f.visibility();
  assert.equal(f.canvas.width,720);
  assert.equal(f.canvas.height,720);
  assert.deepEqual(f.transforms,[2]);
  assert.deepEqual(f.paints,[false]);
  assert.deepEqual([f.state.turn,f.state.moveCount],[1,7]);
});

test("persisted pageshow reconciles board pixels; cold load does not duplicate sizing", () => {
  const f=restoredBoardFixture();
  f.window.devicePixelRatio=2;
  f.dispatchPageShow(false);
  assert.equal(f.canvas.width,360);
  assert.deepEqual(f.paints,[]);
  f.dispatchPageShow(true);
  assert.equal(f.canvas.width,720);
  assert.deepEqual(f.paints,[false]);
});

test("persisted pageshow received while hidden does not paint before visibility", () => {
  const f=restoredBoardFixture();
  f.document.hidden=true; f.visibility(); f.window.devicePixelRatio=2;
  f.dispatchPageShow(true);
  assert.equal(f.canvas.width,360);
  assert.deepEqual(f.paints,[]);
  f.document.hidden=false; f.visibility();
  assert.equal(f.canvas.width,720);
  assert.deepEqual(f.paints,[false]);
});

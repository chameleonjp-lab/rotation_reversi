import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {GameRoomProtocol} from '../worker/room.mjs';
import {handleRequest} from '../worker/gateway.mjs';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const b=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE});
const contexts=await Promise.all([b.newContext(),b.newContext(),b.newContext()]);
const orig='https://rotation.test',api='https://rooms.example.test',rooms=new Map(),ownerFiles=new Map(),errors=[];
let clockOffset=0,clock=()=>Date.now()+clockOffset;
function room(id){
 if(rooms.has(id))return rooms.get(id);
 const sockets=[],data=new Map();let alarm;
 const ctx={storage:{
  get:async k=>structuredClone(data.get(k)),put:async(k,v)=>{data.set(k,structuredClone(v));},
  delete:async k=>data.delete(k),getAlarm:async()=>alarm??null,setAlarm:async t=>{alarm=t;},deleteAlarm:async()=>{alarm=undefined;}
 },acceptWebSocket:ws=>{sockets.push(ws);},getWebSockets:()=>sockets};
 const m={protocol:new GameRoomProtocol(ctx,clock),sockets};rooms.set(id,m);return m;
}
const env={ALLOWED_ORIGIN:orig,ROTATION_ONLINE_ENABLED:'1',ROOMS:{getByName(id){const o=room(id);return {fetch:async req=>{
 const x=new URL(req.url).pathname;
 const r=x==='/create'?await o.protocol.create(id,await req.json()):await o.protocol.join(id);
 return Response.json(r.payload,{status:r.status});
}}}}};
const files=['index.html','assets/css/game.css','assets/css/utilities.css','assets/js/i18n.js','assets/js/game.js','assets/js/online-client.js','assets/js/online-config.js','assets/workers/cpu.js'];
for(const k of files){
 let s=await readFile(new URL('../'+k,import.meta.url),'utf8');
 // Force the isolated handshake endpoint even when the PR contains the deployed URL.
 if(k==='assets/js/online-config.js')s='export const ONLINE_ENDPOINT = '+JSON.stringify(api)+';';
 if(k==='assets/js/game.js')s=s.replace('    })();','window.t={state,cellCenter,project3D,getCameraParams,getLegalMoves,cloud};\n    })();');
 ownerFiles.set(k,s);
}
const wsFor=[];let createResponseGate;const holdCreate=new Promise(resolve=>{createResponseGate=resolve;});
async function prepare(context){
 await context.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(u.origin===orig){
   const k=u.pathname.replace(/^\/rotation_reversi\//,'')||'index.html';const body=ownerFiles.get(k);
   if(!body)return r.fulfill({status:404,body:'fixture missing'});
   return r.fulfill({body,contentType:k.endsWith('.css')?'text/css':k.endsWith('.js')?'text/javascript':'text/html'});
  }
  if(u.origin!==api)throw Error('Unexpected network '+u.origin);
  if(u.pathname==='/api/rooms'&&r.request().method()==='POST')await holdCreate;
  const resp=await handleRequest(new Request(u, {method:r.request().method(),headers:{...r.request().headers(),origin:orig},body:r.request().postData()??undefined}),env);
  return r.fulfill({status:resp.status,headers:Object.fromEntries(resp.headers),body:await resp.text()});
 });
 await context.routeWebSocket(/wss:\/\/rooms\.example\.test\/api\/rooms\/\d{4}\/socket$/,async w=>{
  const id=w.url().match(/rooms\/(\d{4})\/socket/)[1],o=room(id);
  let attachment;
  const s={readyState:1,send:x=>w.send(x),close:(code=1000)=>{if(s.readyState!==1)return;s.readyState=3;w.close({code});},serializeAttachment:x=>{attachment=structuredClone(x);},deserializeAttachment:()=>structuredClone(attachment)};
  w.onMessage(m=>{o.protocol.webSocketMessage(s,m).catch(e=>errors.push(e.message));});
  w.onClose((code)=>{s.readyState=3;o.protocol.webSocketClose(s,code).catch(e=>errors.push(e.message));});
  const r=await o.protocol.acceptSocket(id,()=>[{},s]);if(r.status!==101)s.close(1008);
  wsFor.push({id,s,w});
 });
 const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));await p.goto(orig+'/rotation_reversi/');await p.waitForFunction(()=>!!window.t);return p;
}
const wait=(p,condition,args)=>p.waitForFunction(condition,args,{timeout:5500});
const mode=p=>p.locator('#btn-mode-online').click();
const snap=p=>p.evaluate(()=>({board:t.state.board,move:t.state.moveCount,size:t.state.boardSize,turn:t.state.turn,screen:t.state.screen,remote:t.cloud.state?.status,connected:t.cloud.connected}));
const move=async p=>{
 const pt=await p.evaluate(()=>{const state=t.state,m=t.getLegalMoves(state.board,state.turn)[0],{bx,by}=t.cellCenter(m.r,m.c),q=t.project3D(bx,by,0,t.getCameraParams()),r=document.getElementById('othello-canvas').getBoundingClientRect();return [q.x+r.left,q.y+r.top];});
 await p.mouse.click(...pt);
};
try{
 const [h,g,g2]=await Promise.all(contexts.map(prepare));await Promise.all([h,g,g2].map(mode));
 await h.locator('[data-home-size="6"]').click();await h.locator('#btn-rot-alt').click();await h.locator('#btn-online-create').click();await h.locator('#btn-pick-online-black').click();
 // A slow create can finish while the requester views another mode.
 await h.locator('#btn-mode-pvp').click();
 createResponseGate();
 await wait(h,()=>t.cloud.state?.status==='waiting');
 await h.locator('#btn-mode-online').click();
 assert.ok(await h.locator('#modal-online-wait').isVisible());
 const roomId=(await h.locator('#btn-copy-room-id').innerText()).match(/\d{4}/)?.[0];assert.ok(roomId);
 await h.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new DOMException('Denied','NotAllowedError');}}}));
 await h.locator('#btn-copy-room-id').click();
 assert.match(await h.locator('#online-wait-hint').innerText(),/コピーできません|Could not copy/);
 for(const p of [g,g2])await p.locator('#online-room-input').fill(roomId);
 await Promise.all([g,g2].map(p=>p.locator('#btn-online-join').click()));
 await wait(h,()=>t.cloud.state?.status==='active'&&t.state.screen==='game');
 const limit=Date.now()+5000;let guest,dist;
 while(!guest&&Date.now()<limit){
  const states=await Promise.all([g,g2].map(snap));guest=states[0].remote==='active'?g:states[1].remote==='active'?g2:null;
  if(guest)dist=guest===g?g2:g;else await new Promise(r=>setTimeout(r,60));
 }
 assert.ok(guest);assert.match(await dist.locator('#online-status-note').innerText(),/満員|full/);
 await move(h);for(const p of [h,guest])await wait(p,()=>t.state.moveCount===1&&!t.state.busy);
 assert.deepEqual((await snap(h)).board,(await snap(guest)).board);
 await move(guest);for(const p of [h,guest])await wait(p,()=>t.state.moveCount===2&&!t.state.busy);
 await guest.reload();
 await wait(h,()=>t.cloud.state?.opponentConnected===true);
 await wait(guest,()=>t.cloud.state?.moveCount===2&&t.cloud.connected);
 await guest.locator('#btn-online-resume').click();
 assert.deepEqual((await snap(h)).board,(await snap(guest)).board);
 await guest.locator('#game-btn-home').click();await guest.locator('#btn-online-leave').click();
 await wait(h,()=>t.cloud.state?.status==='finished'&&t.state.gameOver);
 assert.equal(await h.evaluate(()=>t.cloud.state.winner),1);
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({isolatedContexts:3,exactlyTwoSeats:true,copyFailureShown:true,bothBoardsEqual:true,resume:true,leaveWinner:1,waitPanelRestoredAfterSlowRequest:true,errors}));
}finally{await b.close();}

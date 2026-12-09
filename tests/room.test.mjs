import test from 'node:test';
import assert from 'node:assert/strict';
import {GameRoomProtocol} from '../worker/room.mjs';
import {legalMoves} from '../worker/rules.mjs';

function setup() {
  let now=100_000;
  const sockets=[], values=new Map();
  let alarm=null;
  const ctx={
    getWebSockets:()=>sockets.filter(x=>x.readyState===1),
    storage:{
      async get(k){return structuredClone(values.get(k));},
      async put(k,v){values.set(k,structuredClone(v));},
      async delete(k){values.delete(k);},
      async getAlarm(){return alarm;},async setAlarm(x){alarm=x;},async deleteAlarm(){alarm=null;}
    }
  };
  let protocol=new GameRoomProtocol(ctx,()=>now);
  function attach(){
    const sock={state:{pending:true,expires:now+10000},messages:[],readyState:1,
      send(s){this.messages.push(JSON.parse(s));},
      close(){this.readyState=3;}, serializeAttachment(x){this.state=structuredClone(x);},
      deserializeAttachment(){return structuredClone(this.state);},
      last(){return this.messages.at(-1);}, snapshot(){return this.messages.findLast(x=>x.type==='state')?.state;}};
    sockets.push(sock);return sock;
  }
  return {get room(){return protocol;}, newInstance(){protocol=new GameRoomProtocol(ctx,()=>now);},
    advance(ms){now+=ms;}, attach, alarmAt:()=>alarm};
}
const message=(room,sock,v)=>room.webSocketMessage(sock,JSON.stringify(v));
async function start(s){
  const setup=await s.room.create('5000',{boardSize:8,rotationMode:'alt',color:1});
  assert.equal(setup.payload.state.status,'waiting');
  const h=s.attach();await message(s.room,h,{type:'resume',token:setup.payload.token});
  const join=await s.room.join('5000');const g=s.attach();
  await message(s.room,g,{type:'resume',token:join.payload.token});
  assert.equal(h.snapshot().status,'active');assert.equal(g.snapshot().status,'active');
  assert.equal(h.snapshot().youColor,1);assert.equal(g.snapshot().youColor,2);
  return {hostToken:setup.payload.token,guestToken:join.payload.token,h,g};
}

test('create, single guest reservation, authenticated WS, turn checks, and durable resume',async()=>{
  const s=setup();const {h,g,guestToken}=await start(s);
  assert.equal((await s.room.join('5000')).payload.code,'room_full');
  const before=g.snapshot();const [r,c]=legalMoves(before.board,1)[0];
  await message(s.room,g,{type:'move',r,c,matchId:before.matchId,version:before.version});
  assert.equal(g.last().code,'not_your_turn');
  await message(s.room,h,{type:'move',r,c,matchId:before.matchId,version:before.version});
  assert.equal(h.snapshot().moveCount,1);assert.deepEqual(h.snapshot().board,g.snapshot().board);
  assert.equal(g.snapshot().lastMove.player,1);
  h.messages.length=0;
  g.close();await s.room.webSocketClose(g,1000,'');
  const disconnected=h.snapshot();
  assert.equal(disconnected.opponentConnected,false);
  assert.ok(disconnected.reconnectUntil>s.alarmAt()-1);
  s.newInstance();s.advance(5000);
  const resumed=s.attach();await message(s.room,resumed,{type:'resume',token:guestToken});
  assert.equal(resumed.snapshot().moveCount,1);assert.equal(h.snapshot().opponentConnected,true);
  assert.equal(resumed.snapshot().turn,2);
});
test('only one guest can reserve simultaneously; abandoned reservation is released',async()=>{
  const s=setup();
  await s.room.create('5000',{boardSize:6,rotationMode:'cw',color:2});
  const [first,second]=await Promise.all([s.room.join('5000'),s.room.join('5000')]);
  assert.deepEqual([first.status,second.status],[200,409]);
  s.advance(21_000);await s.room.alarm();
  const replacement=await s.room.join('5000');assert.equal(replacement.status,200);
  assert.equal(replacement.payload.state.youColor,1);
});
test('close and reconnect timeout stop a match; peer sees winner and waiting host may cancel',async()=>{
  const s=setup();const {h,g}=await start(s);
  g.close();await s.room.webSocketClose(g,1000,'');
  s.advance(20_001);await s.room.alarm();
  assert.equal(h.snapshot().status,'finished');assert.equal(h.snapshot().winner,1);assert.equal(h.snapshot().endedReason,'disconnect');
  const x=setup();const a=await x.room.create('5000',{boardSize:6,rotationMode:'ccw',color:1});
  const y=x.attach();await message(x.room,y,{type:'resume',token:a.payload.token});await message(x.room,y,{type:'leave'});
  assert.equal(y.snapshot().status,'closed');assert.equal((await x.room.join('5000')).payload.code,'room_unavailable');
});
test('a full game and two rematch votes reset both boards with a new match ID',async()=>{
  const s=setup();const {h,g}=await start(s);
  const id=h.snapshot().matchId;
  for(let n=0;h.snapshot().status==='active';n++){
    const st=h.snapshot(), [r,c]=legalMoves(st.board,st.turn)[n % legalMoves(st.board,st.turn).length];
    await message(s.room,st.turn===1?h:g,{type:'move',r,c,matchId:st.matchId,version:st.version});
  }
  assert.equal(h.snapshot().endedReason,'board');
  await message(s.room,h,{type:'rematch',matchId:id});assert.equal(g.snapshot().opponentRematchRequested,true);
  await message(s.room,g,{type:'rematch',matchId:id});
  assert.equal(h.snapshot().status,'active');assert.equal(h.snapshot().moveCount,0);
  assert.notEqual(h.snapshot().matchId,id);assert.deepEqual(h.snapshot().board,g.snapshot().board);
});
test('resuming a seat supersedes its old socket without disconnecting the new socket',async()=>{
  const s=setup();const {h,g,guestToken}=await start(s);
  const replacement=s.attach();
  await message(s.room,replacement,{type:'resume',token:guestToken});
  assert.equal(g.readyState,3);
  await s.room.webSocketClose(g,4001,'');
  assert.equal(h.snapshot().opponentConnected,true);
  assert.equal(replacement.snapshot().youColor,2);
});
test('a waiting guest can reserve before the host socket is open; two seats always gate a start',async()=>{
  const s=setup();
  const a=await s.room.create('5000',{boardSize:10,rotationMode:'ccw',color:2});
  const b=await s.room.join('5000');assert.equal(b.status,200);
  const guest=s.attach();await message(s.room,guest,{type:'resume',token:b.payload.token});
  assert.equal(guest.snapshot().status,'waiting');
  const host=s.attach();await message(s.room,host,{type:'resume',token:a.payload.token});
  assert.equal(guest.snapshot().status,'active');
  assert.equal(host.snapshot().turn,1);
});
test('both disconnected past deadline closes match without an invented winner',async()=>{
  const s=setup();const {h,g}=await start(s);
  h.close();g.close();
  await s.room.webSocketClose(h,1006,'');
  await s.room.webSocketClose(g,1006,'');
  s.advance(20_001);await s.room.alarm();
  const x=await s.room.join('5000');assert.equal(x.payload.code,'room_unavailable');
  const newCreate=await s.room.create('5000',{boardSize:6,rotationMode:'cw',color:1});
  assert.equal(newCreate.payload.code,'room_unavailable');
});

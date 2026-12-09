import test from 'node:test';
import assert from 'node:assert/strict';
import {createOnlineClient} from '../assets/js/online-client.js';

const snap=(fields={})=>({roomId:'1234',matchId:'first',version:1,status:'waiting',boardSize:6,rotationMode:'alt',board:Array.from({length:6},()=>Array(6).fill(0)),turn:1,moveCount:0,shiftCount:0,youColor:1,opponentConnected:false,reconnectUntil:null,...fields});
function fixture(){
 const events=[],incoming=[],timers=[],calls=[],sockets=[],saved=new Map();
 class Socket {
   constructor(url){this.url=url;this.readyState=0;this.msg=[];sockets.push(this);}
   send(x){this.msg.push(JSON.parse(x));}
   open(){this.readyState=1;this.onopen?.();}
   emit(data){this.onmessage?.({data:JSON.stringify(data)});}
   close(){this.readyState=3;this.onclose?.();}
 }
 const deps={
  endpoint:'https://rooms.example.test',
  fetchJson:async(path,body)=>{calls.push([path,body]);return {roomId:'1234',token:'test-seat-only',state:snap()};},
  Socket, storage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)},
  setTimer:fn=>{timers.push(fn);return fn;},clearTimer:fn=>{const i=timers.indexOf(fn);if(i>=0)timers.splice(i,1);},
  onState:x=>incoming.push(x),onStatus:x=>events.push(x)
 };
 return {deps,events,incoming,timers,calls,sockets,saved};
}
test('seat stays out of URL; no move before authentication; ignores stale snapshots',async()=>{
 const f=fixture(),x=createOnlineClient(f.deps);
 await x.create({boardSize:6,rotationMode:'alt',color:1});
 assert.deepEqual(f.calls,[['/api/rooms',{boardSize:6,rotationMode:'alt',color:1}]]);
 const w=f.sockets[0];assert.equal(w.url,'wss://rooms.example.test/api/rooms/1234/socket');
 assert.equal(x.move(0,1),false);
 w.open();assert.deepEqual(w.msg,[{type:'resume',token:'test-seat-only'}]);assert.equal(x.move(0,1),false);
 w.emit({type:'state',state:snap({status:'active',version:2,opponentConnected:true})});
 assert.equal(x.move(0,1),true);assert.equal(x.move(0,1),false);
 assert.deepEqual(w.msg.at(-1),{type:'move',r:0,c:1,matchId:'first',version:2});
 w.emit({type:'state',state:snap({version:1})});
 assert.equal(f.incoming.at(-1).version,2);
 w.emit({type:'state',state:snap({version:3,turn:2,status:'active',opponentConnected:true})});
 assert.equal(x.move(0,2),false);
});
test('reconnect restores only this tab; canceled and terminal room stay closed',async()=>{
 const f=fixture(),x=createOnlineClient(f.deps);await x.join('1234');
 f.sockets[0].open();f.sockets[0].emit({type:'state',state:snap({version:2,status:'active'})});
 f.sockets[0].close();assert.ok(f.events.includes('reconnecting'));assert.ok(f.timers.length);
 f.timers.shift()();assert.equal(f.sockets.length,2);
 const latest=f.sockets[1];latest.open();latest.emit({type:'state',state:snap({version:3,status:'closed',endedReason:'expired'})});
 assert.equal(f.saved.size,0);assert.equal(f.timers.length,0);
 assert.equal(x.restore(),false);
});
test('unconfigured endpoints and invalid room input never connect',async()=>{
 const f=fixture(),x=createOnlineClient({...f.deps,endpoint:''});assert.equal(x.configured,false);
 await assert.rejects(x.join('1234'),{message:'unavailable'});
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.sockets,[]);
});

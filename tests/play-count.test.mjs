import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPlayCounter} from '../assets/js/play-count.js';
test('failed handoff survives reload and keeps the original match ID and time',async()=>{
 const data=new Map(), ids=[], storage={setItem:(k,v)=>data.set(k,v),getItem:k=>data.get(k),removeItem:k=>data.delete(k),get length(){return data.size},key:i=>[...data.keys()][i]};
 const id='12345678-1234-4234-8234-123456789abc';
 const first=createPlayCounter({storage,now:()=>1000,loadSender:async()=>{throw Error('offline')}});
 await first.capture(id); assert.equal(data.size,1);
 const next=createPlayCounter({storage,now:()=>9999,loadSender:async()=>({ROTATION_PLAY_START_LIST:1,recordPlayStart:{durable:async(slug,item)=>{ids.push([slug,item.id,item.startedAt]);return true;}}})});
 await next.flush();await next.flush();assert.deepEqual(ids,[['rotation_reversi',id,1000]]);assert.equal(data.size,0);
});

test('old cached shared sender cannot send one match at a time; retry keeps original receipt',async()=>{
 const data=new Map(), timers=[], calls=[], imports=[];
 let ready=false, staleCalls=0;
 const id='12345678-1234-4234-8234-123456789abd';
 const store={get length(){return data.size},key:i=>[...data.keys()][i],setItem:(k,v)=>data.set(k,v),getItem:k=>data.get(k)??null,removeItem:k=>data.delete(k)};
 const p=createPlayCounter({storage:store,now:()=>1000,schedule:(fn,ms)=>{timers.push({fn,ms});return timers.length;},loadSender:async attempt=>{
   imports.push(attempt);
   return ready
     ? {ROTATION_PLAY_START_LIST:1,recordPlayStart:{durable:async (slug,item)=>{calls.push([slug,item]);return true;}}}
     : {recordPlayStart:()=>{staleCalls++;return true;}};
 }});
 await p.capture(id);
 assert.equal(staleCalls,0);assert.equal(data.size,1);
 assert.deepEqual(timers.map(x=>x.ms),[5000]);
 ready=true;timers[0].fn();await p.flush();
 await p.capture(id);
 assert.deepEqual(imports,[0,1]);assert.deepEqual(calls,[['rotation_reversi',{id,startedAt:1000,mode:'default'}]]);
 assert.equal(data.size,0);
});

test('close saves an offline start after storage recovers, but does not revive a removed receipt',async()=>{
 const values=new Map();
 let denied=true;
 const a='12345678-1234-4234-8234-123456789abe', key='rotation-reversi:pending-start:'+a;
 const storage={get length(){return values.size},key:i=>[...values.keys()][i],
  getItem:k=>values.get(k)??null,setItem:(k,v)=>{if(denied)throw Error('fixture refused');values.set(k,v);},removeItem:k=>values.delete(k)};
 const p=createPlayCounter({storage,online:()=>false,now:()=>1234,loadSender:async()=>{throw Error('no request while offline');}});
 await p.capture(a);assert.equal(values.size,0);
 denied=false;p.persistOnClose();assert.equal(values.get(key),'1234');
 values.delete(key);p.persistOnClose();assert.equal(values.size,0);
});

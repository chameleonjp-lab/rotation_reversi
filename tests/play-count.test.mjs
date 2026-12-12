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

test('resume the shared journal once without a new match, including an offline reopen',async()=>{
  const calls=[],timers=[];
  let online=false, count=0;
  const p=createPlayCounter({resumeSender:true,online:()=>online,schedule:(fn,ms)=>{timers.push({fn,ms});return timers.length;},
    loadSender:async attempt=>{
      calls.push(attempt);
      if(attempt===0)throw Error('temporary load failure');
      return {ROTATION_PLAY_START_LIST:1,recordPlayStart:{durable:async()=>{count++;return true;}}};
    }});
  await p.flush();
  assert.deepEqual(calls,[]);
  online=true;
  await Promise.all([p.flush(),p.flush()]);
  assert.deepEqual(calls,[0]);
  assert.deepEqual(timers.map(t=>t.ms),[5000]);
  timers[0].fn();
  await p.flush();
  await p.flush();
  assert.deepEqual(calls,[0,1]);
  assert.equal(count,0);
  assert.equal(timers.length,1);
});

test('simultaneous match capture during journal resume hands the id off once',async()=>{
  let ready;
  const loaded=new Promise(resolve=>{ready=resolve;});
  const id='12345678-1234-4234-8234-123456789acd', received=[];
  const p=createPlayCounter({resumeSender:true,now:()=>1234,loadSender:()=>loaded});
  const opening=p.flush();
  const match=p.capture(id);
  ready({ROTATION_PLAY_START_LIST:1,recordPlayStart:{durable:async(slug,r)=>{received.push([slug,r.id,r.startedAt]);return true;}}});
  await Promise.all([opening,match]);
  await p.capture(id);
  assert.deepEqual(received,[['rotation_reversi',id,1234]]);
});


test('independent journal keeps the exact receipt when both LocalStorage and common import fail until reopen',async()=>{
  const id='7e338239-ffaf-4c17-959f-31388e70ce77', startedAt=1797037080000;
  const emptyStorage={length:0,key:()=>null,getItem:()=>null,setItem:()=>{throw Error('quota')},removeItem:()=>{}};
  const journal=new Map(), received=[];
  const backup={list:async()=>[...journal],save:async(id,t)=>{if(!journal.has(id)) journal.set(id,t)},remove:async(id,t)=>{if(journal.get(id)===t)journal.delete(id)}};
  const first=createPlayCounter({storage:emptyStorage,backup,now:()=>startedAt,loadSender:async()=>{throw Error('not cached')}});
  await first.capture(id);
  first.persistOnClose();
  const second=createPlayCounter({storage:emptyStorage,backup,now:()=>startedAt+86400000,resumeSender:true,loadSender:async()=>({ROTATION_PLAY_START_LIST:1,recordPlayStart:{durable:async(game,receipt)=>{received.push([game,receipt]);return true}}})});
  await second.flush();
  assert.deepEqual(received,[['rotation_reversi',{id,startedAt,mode:'default'}]]);
  assert.equal(journal.size,0);
});

test('a retry can persist the original start when the backup was temporarily denied',async()=>{
  const id='7e338239-ffaf-4c17-959f-31388e70ce77', original=1234;
  let denied=true; const saved=new Map();
  const noStorage={length:0,getItem:()=>null,setItem:()=>{throw Error('denied')}};
  const backup={list:async()=>[...saved],save:async(id,time)=>{if(denied) throw Error('denied');saved.set(id,time);return true;},remove:async()=>{}};
  const counter=createPlayCounter({storage:noStorage,backup,now:()=>original,loadSender:async()=>{throw Error('module offline')}});
  await counter.capture(id);
  assert.equal(saved.size,0);
  denied=false;
  await counter.flush();
  assert.equal(saved.get(id),original);
});

test('startup and a duplicate capture preserve the first recorded day and both receipts until acknowledgement',async()=>{
  const id='7e338239-ffaf-4c17-959f-31388e70ce77', original=1797030000000, later=original+86400000;
  for (const denied of [true,false]) {
    const cache=new Map(), journal=new Map([[id,original]]), seen=[];
    const storage={length:0,getItem:k=>cache.get(k)??null,setItem:(k,v)=>{if(denied) throw Error('denied');cache.set(k,v);},removeItem:k=>cache.delete(k)};
    const backup={list:async()=>[...journal],save:async()=>journal.get(id),remove:async(id,time)=>{if(journal.get(id)===time)journal.delete(id)}};
    let accept=false;
    const counter=createPlayCounter({storage,backup,resumeSender:true,now:()=>later,loadSender:async()=>({ROTATION_PLAY_START_LIST:1,recordPlayStart:{durable:async(_,r)=>{seen.push(r.startedAt);return accept;}}})});
    await counter.capture(id);
    assert.deepEqual(seen,[original]);
    assert.equal(journal.get(id),original);
    assert.equal(cache.size,denied?0:1);
    accept=true;
    await counter.flush();
    assert.deepEqual(seen,[original,original]);
    assert.equal(journal.size,0);
    assert.equal(cache.size,0);
  }
});

test('the older receipt acknowledgement cannot remove a tab replacement',async()=>{
  const id='7e338239-ffaf-4c17-959f-31388e70ce77', key='rotation-reversi:pending-start:'+id;
  const data=new Map([[key,'1234']]);
  const storage={get length(){return data.size;},key:()=>key,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const counter=createPlayCounter({storage,loadSender:async()=>({ROTATION_PLAY_START_LIST:1,recordPlayStart:{durable:async(_,receipt)=>{
    assert.equal(receipt.startedAt,1234);
    data.set(key,'7654'); // Another tab replaced the exact stored bytes while the send was in progress.
    return true;
  }}})});
  await counter.flush();
  assert.equal(data.get(key),'7654');
});

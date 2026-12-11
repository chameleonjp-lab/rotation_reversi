import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPlayCounter} from '../assets/js/play-count.js';
test('failed handoff survives reload and keeps the original match ID and time',async()=>{
 const data=new Map(), ids=[], storage={setItem:(k,v)=>data.set(k,v),getItem:k=>data.get(k),removeItem:k=>data.delete(k),get length(){return data.size},key:i=>[...data.keys()][i]};
 const id='12345678-1234-4234-8234-123456789abc';
 const first=createPlayCounter({storage,now:()=>1000,loadSender:async()=>{throw Error('offline')}});
 await first.capture(id); assert.equal(data.size,1);
 const next=createPlayCounter({storage,now:()=>9999,loadSender:async()=>({recordPlayStart:async(slug,item)=>{ids.push([slug,item.id,item.startedAt]);return true;}})});
 await next.flush();await next.flush();assert.deepEqual(ids,[['rotation_reversi',id,1000]]);assert.equal(data.size,0);
});

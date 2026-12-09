import test from 'node:test';
import assert from 'node:assert/strict';
import {handleRequest} from '../worker/gateway.mjs';
const origin='https://chameleonjp-lab.github.io';
test('disabled Worker performs no room traffic and production origin is checked', async ()=>{
  const env={ALLOWED_ORIGIN:origin,ROTATION_ONLINE_ENABLED:'0'};
  const res=await handleRequest(new Request('https://server.test/api/rooms',{method:'POST',headers:{Origin:origin}}),env);
  assert.equal(res.status,503);
  assert.equal(res.headers.get('access-control-allow-origin'),origin);
  assert.equal((await res.json()).code,'online_unavailable');
  const bad=await handleRequest(new Request('https://server.test/api/rooms/1234/socket',{headers:{Origin:'https://example.org',Upgrade:'websocket'}}),env);
  assert.equal(bad.status,403);
});
test('create validates settings and relays bounded room code; join and socket use same room',async()=>{
  let seen=[];const env={ALLOWED_ORIGIN:origin,ROTATION_ONLINE_ENABLED:'1',ROOMS:{
    getByName(name){return {fetch:req=>{seen.push([name,new URL(req.url).pathname,req.method]);return new Response('{"ok":true}',{status:200});}};}
  }};
  const request=(path,method,body,upgrade)=>new Request('https://server.test'+path,{method,headers:{Origin:origin,'Content-Type':'application/json',...(upgrade?{Upgrade:'websocket'}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  assert.equal((await handleRequest(request('/api/rooms','POST',{boardSize:7,rotationMode:'cw',color:1}),env)).status,400);
  assert.deepEqual(seen,[]);
  assert.equal((await handleRequest(request('/api/rooms','POST',{boardSize:6,rotationMode:'cw',color:1}),env)).status,200);
  assert.ok(/^\d{4}$/.test(seen[0][0]));
  const room=seen[0][0];
  assert.equal((await handleRequest(request('/api/rooms/'+room+'/join','POST',{}),env)).status,200);
  assert.equal((await handleRequest(request('/api/rooms/'+room+'/socket','GET',undefined,true),env)).status,200);
  assert.deepEqual(seen,[[room,'/create','POST'],[room,'/join','POST'],[room,'/socket','GET']]);
});

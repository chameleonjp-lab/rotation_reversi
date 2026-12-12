import {validSettings} from './rules.mjs';

const MAX_CREATE_TRIES=5, ROOM_ID=/^[1-9]\d{3}$/;
export function json(payload,status=200,headers={}){
  return Response.json(payload,{status,headers:{'cache-control':'no-store',...headers}});
}
async function smallJson(request,max=1024) {
  if(Number(request.headers.get('Content-Length'))>max || !request.body)return null;
  const reader=request.body.getReader();
  let size=0,result='';const decoder=new TextDecoder('utf-8',{fatal:true});
  try {
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>max){await reader.cancel();return null;}
      result+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(result+decoder.decode());
  }catch{return null;}
}
function roomCode(){
  return String(1000+crypto.getRandomValues(new Uint32Array(1))[0]%9000);
}
function headersFor(origin){
  return {'access-control-allow-origin':origin,'access-control-allow-methods':'POST, GET, OPTIONS',
    'access-control-allow-headers':'Content-Type','access-control-max-age':'600','vary':'Origin'};
}
function withCors(response,extra){
  if(response.status===101)return response;
  const headers=new Headers(response.headers);
  for(const [k,v] of Object.entries(extra))headers.set(k,v);
  return new Response(response.body,{status:response.status,headers});
}
export async function handleRequest(request,env){
  const path=new URL(request.url).pathname;
  const match=path.match(/^\/api\/rooms\/([1-9]\d{3})\/(join|socket)$/);
  if(path!=='/api/rooms'&&!match)return json({code:'not_found'},404);
  const origin=request.headers.get('Origin');
  const sites = (env.ALLOWED_ORIGIN ?? '').split(',').map(site => site.trim()).filter(Boolean);
  // Support the previous single-site production binding during the migration.
  if (sites.length === 1 && sites[0] === 'https://chameleonjp-lab.github.io') sites.push('https://chameleonjp.com');
  if (!origin || !sites.includes(origin)) return json({code:'origin_not_allowed'},403);
  const cors=headersFor(origin);
  const error=(code,status)=>json({code},status,cors);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  if(env.ROTATION_ONLINE_ENABLED!=='1')return error('online_unavailable',503);
  if(path==='/api/rooms'&&request.method==='POST'){
    const value=await smallJson(request);
    if(!value||!validSettings(value.boardSize,value.rotationMode,value.color))return error('bad_request',400);
    const tried=new Set();
    for(let attempt=0;attempt<MAX_CREATE_TRIES;attempt++){
      const roomId=roomCode();
      if(tried.has(roomId))continue;
      tried.add(roomId);
      const req=new Request('https://room.internal/create',{method:'POST',headers:{'X-Rotation-Room':roomId,
        'Content-Type':'application/json'},body:JSON.stringify({boardSize:value.boardSize,rotationMode:value.rotationMode,color:value.color})});
      const result=await env.ROOMS.getByName(roomId).fetch(req);
      if(result.status!==409)return withCors(result,cors);
    }
    return error('room_unavailable',503);
  }
  if(match&&ROOM_ID.test(match[1])){
    const [id,route]=match.slice(1);
    if(route==='join'&&request.method==='POST'){
      const req=new Request('https://room.internal/join',{method:'POST',headers:{'X-Rotation-Room':id}});
      return withCors(await env.ROOMS.getByName(id).fetch(req),cors);
    }
    if(route==='socket'&&request.method==='GET'&&request.headers.get('Upgrade')?.toLowerCase()==='websocket'){
      const h=new Headers(request.headers);h.set('X-Rotation-Room',id);
      const req=new Request('https://room.internal/socket',{headers:h});
      return withCors(await env.ROOMS.getByName(id).fetch(req),cors);
    }
  }
  return error('bad_request',400);
}

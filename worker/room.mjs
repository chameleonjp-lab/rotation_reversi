import {applyMove,initialGame,validSettings} from './rules.mjs';

const ROOM_KEY='room';
const RECONNECT=20_000, WAIT_TTL=15*60_000, ACTIVE_TTL=2*60*60_000, RESULT_TTL=15*60_000, AUTH_TTL=10_000;
const ok=(payload,status=200)=>({status,payload});
const problem=(code,status=409)=>ok({code},status);
const hash=async (token)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),n=>n.toString(16).padStart(2,'0')).join('');
const secret=()=>crypto.randomUUID()+crypto.randomUUID();
const tokenShape=/^[0-9a-f-]{72}$/i;
function close(ws,code=1000) {try{ws.close(code);}catch{/* already closed */}}
function send(ws,payload){try{ws.send(JSON.stringify(payload));}catch{/* close event covers loss */}}
function end(room,now,reason,winner=null,status='finished'){
  Object.assign(room,{status,winner,endedReason:reason,expires:now+RESULT_TTL,rematch:[]});
}
function stateFor(room,color) {
  const opponent=room.seats[3-color], you=room.seats[color];
  const {roomId,matchId,version,status,boardSize,rotationMode,board,turn,moveCount,shiftCount,lastMove,endedReason,winner}=room;
  return {roomId,matchId,version,status,boardSize,rotationMode,board,turn,moveCount,shiftCount,lastMove,endedReason,winner,youColor:color,
    opponentConnected:!!opponent?.conn,reconnectUntil:status==='active'?(opponent?.until??null):null,
    rematchRequested:room.rematch.includes(color),opponentRematchRequested:room.rematch.includes(3-color),
    youConnected:!!you?.conn};
}
export class GameRoomProtocol {
  constructor(ctx,now=Date.now){this.ctx=ctx;this.now=now;this.chain=Promise.resolve();}
  serial(task){const next=this.chain.then(task);this.chain=next.catch(()=>{});return next;}
  async load(){return (await this.ctx.storage.get(ROOM_KEY))??null;}
  sockets(){return this.ctx.getWebSockets().filter(ws=>ws.readyState===1);}
  async schedule(room){
    const at=room?[room.expires]:[];
    if(room?.status==='waiting'){
      const pending=room.seats[3-room.hostColor]?.until;
      if(pending)at.push(pending);
    }
    if(room?.status==='active'){
      const now=this.now();
      for(const seat of Object.values(room.seats))if(seat.until && seat.until>now)at.push(seat.until);
    }
    for(const ws of this.sockets()){const a=ws.deserializeAttachment();if(a?.pending)at.push(a.expires);}
    const next=at.length?Math.min(...at):null;
    const prev=await this.ctx.storage.getAlarm();
    if(next===null){if(prev!==null)await this.ctx.storage.deleteAlarm();}else if(prev!==next)await this.ctx.storage.setAlarm(next);
  }
  broadcast(room){
    for(const ws of this.sockets()){
      const a=ws.deserializeAttachment();
      if(a && !a.pending && room.roomEpoch===a.epoch && room.seats[a.color]?.conn===a.conn){
        send(ws,{type:'state',state:stateFor(room,a.color)});
      }
    }
  }
  async save(room){
    room.version++;
    await this.ctx.storage.put(ROOM_KEY,room);
    await this.schedule(room);
    this.broadcast(room);
  }
  async refresh(room){
    const now=this.now();
    // Determine expired seats from persisted deadlines; an alarm and a resume can
    // arrive in either order without extending the past deadline.
    if(!room)return null;
    if(room.expires<=now){
      if(room.status==='closed'||room.status==='finished'){
        for(const ws of this.sockets())if(ws.deserializeAttachment()?.epoch===room.roomEpoch)close(ws);
        await this.ctx.storage.delete(ROOM_KEY);await this.schedule(null);return null;
      }
      end(room,now,'expired',null,'closed');await this.save(room);return room;
    }
    if(room.status==='waiting'){
      const guest=room.seats[3-room.hostColor];
      if(guest?.until && guest.until<=now && !guest.conn){
        delete room.seats[3-room.hostColor];
        await this.save(room);
      }
    }
    if(room.status==='active'){
      const a=room.seats[1],b=room.seats[2];
      const aExpired=!a.conn&&a.until!==null&&a.until<=now;
      const bExpired=!b.conn&&b.until!==null&&b.until<=now;
      if((aExpired&&b.conn)||(bExpired&&a.conn)||(aExpired&&bExpired)){
        end(room,now,'disconnect',b.conn?2:a.conn?1:null,
          aExpired&&bExpired?'closed':'finished');
        await this.save(room);
      }
    }
    return room;
  }
  async makeSeat(until=null){const token=secret();return {token,seat:{key:await hash(token),conn:null,until}};}
  create(roomId,settings){return this.serial(async()=>{
    if(!settings || !validSettings(settings.boardSize,settings.rotationMode,settings.color))return problem('bad_request',400);
    if(await this.refresh(await this.load()))return problem('room_unavailable');
    const now=this.now(), {token,seat}=await this.makeSeat();
    const room={...initialGame(settings.boardSize,settings.rotationMode),roomId,roomEpoch:crypto.randomUUID(),
      matchId:crypto.randomUUID(),version:0,status:'waiting',hostColor:settings.color,
      seats:{[settings.color]:seat},rematch:[],expires:now+WAIT_TTL};
    await this.save(room);
    return ok({roomId,token,state:stateFor(room,settings.color)},201);
  });}
  join(roomId){return this.serial(async()=>{
    const room=await this.refresh(await this.load());
    if(!room||room.roomId!==roomId||['closed','finished'].includes(room.status))return problem('room_unavailable',404);
    const color=3-room.hostColor;
    if(room.seats[color]||room.status!=='waiting')return problem('room_full');
    const {token,seat}=await this.makeSeat(this.now()+RECONNECT);room.seats[color]=seat;await this.save(room);
    return ok({roomId,token,state:stateFor(room,color)});
  });}
  acceptSocket(roomId,makePair){return this.serial(async()=>{
    const room=await this.refresh(await this.load());
    if(!room||roomId!==room.roomId||room.status==='closed')return problem('room_unavailable',404);
    if(this.sockets().length>=4)return problem('room_full');
    const [client,server]=makePair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({pending:true,expires:this.now()+AUTH_TTL});
    await this.schedule(room);
    return {status:101,client};
  });}
  webSocketMessage(ws,raw){return this.serial(async()=>{
    if(typeof raw!=='string'||raw.length>1024){close(ws,1009);return;}
    let msg;
    try { msg=JSON.parse(raw); } catch {send(ws,{type:'error',code:'bad_request'});return;}
    if(!msg||typeof msg!=='object'||Array.isArray(msg)){send(ws,{type:'error',code:'bad_request'});return;}
    const a=ws.deserializeAttachment();
    const room=await this.refresh(await this.load());
    if(!room||!a){send(ws,{type:'error',code:'room_unavailable'});close(ws,1008);return;}
    if(a.pending){
      if(this.now()>=a.expires || msg.type!=='resume'||typeof msg.token!=='string'||!tokenShape.test(msg.token)){
        send(ws,{type:'error',code:'auth_required'});close(ws,1008);return;
      }
      const compare=await hash(msg.token);
      const entry=Object.entries(room.seats).find(([,seat])=>seat.key===compare);
      if(!entry || room.status==='closed' || (entry[1].until&&entry[1].until<=this.now()&&room.status==='active')){
        send(ws,{type:'error',code:'auth_required'});close(ws,1008);return;
      }
      const [k,seat]=entry,color=Number(k),old=seat.conn;
      const conn=crypto.randomUUID();
      ws.serializeAttachment({pending:false,color,conn,epoch:room.roomEpoch});
      seat.conn=conn;seat.until=null;
      if(room.status==='waiting'&&room.seats[1]?.conn&&room.seats[2]?.conn){
        room.status='active';room.expires=this.now()+ACTIVE_TTL;
      }
      await this.save(room);
      // A superseded connection closing must not disconnect its replacement.
      if(old)for(const previous of this.sockets())if(previous!==ws&&previous.deserializeAttachment()?.conn===old)close(previous,4001);
      await this.refresh(room);
      return;
    }
    const color=a.color,seat=room.seats[color];
    const error=code=>{send(ws,{type:'error',code});if(code==='stale_state')send(ws,{type:'state',state:stateFor(room,color)});};
    if(a.epoch!==room.roomEpoch||seat?.conn!==a.conn){error('auth_required');close(ws,1008);return;}
    const peer=room.seats[3-color];
    if(msg.type==='sync'){send(ws,{type:'state',state:stateFor(room,color)});return;}
    if(msg.type==='leave'){
      if(room.status!=='waiting' && msg.matchId!==room.matchId){error('stale_state');return;}
      if(room.status==='active')end(room,this.now(),'left',3-color);
      else if(room.status==='waiting') {
        if(color===room.hostColor)end(room,this.now(),'left',null,'closed');
        else {
          const response=stateFor(room,color);response.status='closed';response.endedReason='left';
          delete room.seats[color];await this.save(room);
          response.version=room.version;send(ws,{type:'state',state:response});close(ws);return;
        }
      }else if(room.status==='finished'){
        // Preserve the result but tell the peer a rematch is no longer possible.
        seat.conn=null;room.rematch=[];await this.save(room);close(ws);return;
      }else return;
      await this.save(room);close(ws);return;
    }
    if(msg.matchId!==room.matchId){error('stale_state');return;}
    if(msg.type==='move'){
      if(msg.version!==room.version){error('stale_state');return;}
      if(room.status!=='active'){error('room_unavailable');return;}
      if(!peer?.conn){error('peer_missing');return;}
      if(room.turn!==color){error('not_your_turn');return;}
      const next=applyMove(room,msg.r,msg.c);
      if(!next){error('illegal_move');return;}
      next.expires=this.now()+(next.status==='finished'?RESULT_TTL:ACTIVE_TTL);
      await this.save(next);return;
    }
    if(msg.type==='rematch'){
      if(room.status!=='finished'||room.endedReason!=='board'||!peer?.conn){error('rematch_unavailable');return;}
      if(room.rematch.includes(color))return;
      room.rematch.push(color);
      if(room.rematch.length===2){
        Object.assign(room,initialGame(room.boardSize,room.rotationMode),{matchId:crypto.randomUUID(),rematch:[],expires:this.now()+ACTIVE_TTL});
      }
      await this.save(room);return;
    }
    error('bad_request');
  });}
  webSocketClose(ws,code){return this.serial(async()=>{
    // Reply to close frames with a sendable code, or without a code.
    if(code>=1000&&code<5000&&![1004,1005,1006,1015].includes(code))close(ws,code);
    else {try{ws.close();}catch{/* transport gone */}}
    const a=ws.deserializeAttachment(),room=await this.refresh(await this.load());
    const seat=room?.seats[a?.color];
    if(!a || a.pending || !seat || room.roomEpoch!==a.epoch || seat.conn!==a.conn){await this.schedule(room);return;}
    seat.conn=null;
    if(room.status==='active' || (room.status==='waiting'&&a.color!==room.hostColor))seat.until=this.now()+RECONNECT;
    if(room.status==='finished')room.rematch=[];
    await this.save(room);
  });}
  webSocketError(ws){return this.webSocketClose(ws,1011);}
  alarm(){return this.serial(async()=>{
    const now=this.now();
    for(const ws of this.sockets()){const a=ws.deserializeAttachment();if(a?.pending&&a.expires<=now)close(ws,1008);}
    const room=await this.refresh(await this.load());
    await this.schedule(room);
  });}
}

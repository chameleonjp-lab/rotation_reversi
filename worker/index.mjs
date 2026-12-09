import {DurableObject} from 'cloudflare:workers';
import {handleRequest,json} from './gateway.mjs';
import {GameRoomProtocol} from './room.mjs';

export default {fetch:handleRequest};
export class RotationGameRoom extends DurableObject {
  constructor(ctx,env){super(ctx,env);this.protocol=new GameRoomProtocol(ctx);}
  async fetch(request){
    const id=request.headers.get('X-Rotation-Room');
    if(!id||!/^[1-9]\d{3}$/.test(id))return json({code:'bad_request'},400);
    const route=new URL(request.url).pathname;
    let outcome;
    if(route==='/create'&&request.method==='POST')outcome=await this.protocol.create(id,await request.json());
    else if(route==='/join'&&request.method==='POST')outcome=await this.protocol.join(id);
    else if(route==='/socket'&&request.method==='GET'&&request.headers.get('Upgrade')?.toLowerCase()==='websocket'){
      outcome=await this.protocol.acceptSocket(id,()=>Object.values(new WebSocketPair()));
      if(outcome.status===101)return new Response(null,{status:101,webSocket:outcome.client});
    }else return json({code:'not_found'},404);
    return json(outcome.payload,outcome.status);
  }
  webSocketMessage(ws,message){return this.protocol.webSocketMessage(ws,message);}
  webSocketClose(ws,code){return this.protocol.webSocketClose(ws,code);}
  webSocketError(ws){return this.protocol.webSocketError(ws);}
  alarm(){return this.protocol.alarm();}
}

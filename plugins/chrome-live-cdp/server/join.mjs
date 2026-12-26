// Dial only the already running, authenticated pipe. No browser discovery,
// no TCP port, no broker launch and no reconnect/replay on request failure.
import {open,localEndpoint,write,read} from './channel.mjs';

export const unavailable='SHARED_CONNECTION_REQUIRED: 当前没有可复用的 Chrome 连接，已停止，不发起授权。';
export class Joined {
  #link; #queue=Promise.resolve(); #ended=false; #session;
  get alive(){return !!this.#link&&!this.#link.socket.destroyed&&!this.#link.socket.readableEnded}
  get ready(){return this.alive&&!!this.#session}
  get id(){return this.#session}
  close(){this.#ended=true;this.#link?.socket.destroy();this.#link=null}
  async #send(name,args={}){
    if(this.#ended)throw new Error(unavailable);
    if(!this.#link){
      try{this.#link=await open(await localEndpoint(false))}
      catch(e){
        if(!['ENOENT','ECONNREFUSED','EPIPE'].includes(e.code))throw e;
        if(name==='connection_info')return {connected:false,shared:true,session:null};
        throw new Error(unavailable);
      }
      if(this.#ended){this.close();throw new Error(unavailable)}
      this.#link.socket.once('close',()=>{this.#ended=true;this.onClose?.()});
    }
    const {socket,lines}=this.#link;
    if(!this.alive)throw new Error(unavailable);
    let reply;
    const timer=setTimeout(()=>socket.destroy(),100000);
    try{
      write(socket,{name,args});
      reply=await read(lines);
    }catch{
      this.close();
      throw new Error('SHARED_SESSION_ENDED: 已停止，不重发操作。');
    }finally{clearTimeout(timer)}
    if(reply.error)throw new Error(reply.error);
    return reply.data;
  }
  call(name,args={}){
    const run=async()=>{
      if(name==='connection_info')return this.#send(name);
      if(name==='status'){
        const info=await this.#send('connection_info');
        if(!info.connected||!info.shared||!info.session)throw new Error(unavailable);
        if(args.port!==undefined&&args.port!==info.port)throw new Error('PROFILE_MISMATCH');
        if(this.#session&&info.session!==this.#session)throw new Error('SESSION_CHANGED');
        const status=await this.#send('status');
        if(!status?.reused||status.session!==info.session){this.close();throw new Error('SESSION_CHANGED')}
        this.#session=info.session;
        this.capabilities=info.features||[];
        return status;
      }
      if(!this.ready)throw new Error(unavailable);
      return this.#send(name,args);
    };
    const result=this.#queue.then(run,run);
    this.#queue=result.catch(()=>{});
    return result;
  }
}

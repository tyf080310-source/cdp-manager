import {Joined,unavailable} from './join.mjs';
import {randomUUID} from 'node:crypto';

// Session-level API for local CDP tools, including the manager. Detached clients
// only drop their own IPC channel. No client owns the browser connection.
export class SharedChrome {
  #link; #status; #pending; #listeners=new Set(); #poll;
  #targets=new Map(); #sessions=new Map(); #owned=new Set();
  observe(fn){this.#listeners.add(fn);return ()=>this.#listeners.delete(fn)}
  #emit(m){for(const fn of this.#listeners)fn(m)}
  connected(){return !!this.#link?.ready}
  async connect(){
    if(this.connected())return;
    if(this.#pending)return this.#pending;
    if(this.#link)throw new Error(unavailable);
    const link=this.#link=new Joined();
    link.onClose=()=>{if(this.#link===link){clearTimeout(this.#poll);this.#emit({method:'transport.closed'})}};
    this.#pending=link.call('status').then(status=>{
      this.#status=status;
      if(link.capabilities?.includes('session_cdp')){
        const poll=async()=>{
          if(!link.ready)return;
          try{
            if(this.#listeners.size&&this.#sessions.size){
              const events=await link.call('session_cdp',{method:'events'});
              for(const event of events)this.#emit(event);
            }
          }catch{link.close();return}
          this.#poll=setTimeout(poll,175);this.#poll.unref();
        };
        void poll();
      }
    }).finally(()=>{this.#pending=undefined});
    return this.#pending;
  }
  disconnect(){
    clearTimeout(this.#poll);this.#link?.close();this.#link=undefined;
    this.#targets.clear();this.#sessions.clear();this.#owned.clear();
  }
  async status(){await this.connect();return this.#status}
  async pages(){
    const {targetInfos}=await this.call('Target.getTargets');
    return targetInfos.filter(t=>t.type==='page'&&!t.subtype);
  }
  async hasPageWindow(){return (await this.pages()).length>0}
  async session(targetId,fn){
    const {sessionId}=await this.call('Target.attachToTarget',{targetId,flatten:true});
    try{return await fn((method,params)=>this.call(method,params,sessionId))}
    finally{await this.call('Target.detachFromTarget',{sessionId}).catch(()=>{})}
  }
  async call(method,params={},sessionId){
    if(!this.connected())throw new Error(unavailable);
    if(this.#link.capabilities?.includes('session_cdp')){
      const data=await this.#link.call('session_cdp',{method,params,sessionId});
      if(method==='Target.attachToTarget')this.#sessions.set(data.sessionId,params.targetId);
      if(method==='Target.detachFromTarget')this.#sessions.delete(params.sessionId);
      return data;
    }
    // A pre-upgrade broker supports page operations only. Do not fake an
    // event stream or grant persistent leases without a native attachment.
    const rpc=(name,args)=>this.#link.call(name,args);
    if(method==='Browser.getVersion')return {product:this.#status.browser};
    if(method==='Target.getTargets'){
      const {pages}=await rpc('tabs',{});
      this.#targets=new Map(pages.map(t=>[t.tab,t]));
      const targetInfos=[];
      for(const t of pages){
        const addr={tab:t.tab,origin:t.origin};
        let url=t.origin+'/';
        if(this.#owned.has(t.tab)||this.#sessions.size||this.#listeners.size){
          try{
            const r=await rpc('cdp_send',{...addr,method:'Page.getFrameTree'});
            const f=r.result.frameTree.frame;
            if(new URL(f.url).origin!==t.origin)continue;
            url=f.url+(f.urlFragment||'');
          }catch{continue}
        }
        targetInfos.push({targetId:t.tab,type:'page',title:t.title,url});
      }
      return {targetInfos};
    }
    if(method==='Target.getTargetInfo'){
      const item=(await this.call('Target.getTargets')).targetInfos.find(t=>t.targetId===params.targetId);
      if(!item)throw new Error('TARGET_NOT_FOUND');
      const t=this.#targets.get(item.targetId);
      const r=await rpc('cdp_send',{tab:t.tab,origin:t.origin,method:'Page.getFrameTree'});
      const f=r.result.frameTree.frame;
      return {targetInfo:{...item,url:f.url+(f.urlFragment||'')}};
    }
    if(method==='Target.createTarget'&&params.background&&!params.newWindow&&!params.browserContextId&&/^https?:\/\//.test(params.url)){
      const r=await rpc('open_background',{url:params.url});
      this.#owned.add(r.tab);
      return {targetId:r.tab};
    }
    if(method==='Target.closeTarget'&&this.#owned.has(params.targetId)){
      const t=this.#targets.get(params.targetId);
      if(!t)throw new Error('TARGET_NOT_FOUND');
      const r=await rpc('close_owned',{tab:t.tab,origin:t.origin});
      this.#owned.delete(t.tab);
      return {success:r.closeRequested};
    }
    if(method==='Target.attachToTarget'){
      const t=this.#targets.get(params.targetId);
      if(!t)throw new Error('TARGET_NOT_FOUND');
      const id=randomUUID();
      this.#sessions.set(id,t);
      return {sessionId:id};
    }
    if(method==='Target.detachFromTarget'){this.#sessions.delete(params.sessionId);return {}}
    if(sessionId&&this.#sessions.has(sessionId)){
      const {tab,origin}=this.#sessions.get(sessionId);
      if(method==='Page.enable'&&this.#listeners.size)throw new Error('SESSION_UPGRADE_REQUIRED');
      return (await rpc('cdp_send',{tab,origin,method,params})).result;
    }
    throw new Error('SESSION_UPGRADE_REQUIRED');
  }
}

import {createHash} from 'node:crypto';
import {documentContext,httpUrl} from '../tools.mjs';
import {random} from './wire.mjs';

// Serialized only into this attachment's isolated world. No main-world bindings,
// focus, scrolling, input value reads, or page modifications. A generation counter
// catches a selected terminal switching away and back between two MCP calls.
function install(token){
  globalThis.__cdpm?.stop();
  const ids=new WeakMap();
  let next=0;
  const watcher={
    token,href:location.href,revision:0,
    id(e){if(!ids.has(e))ids.set(e,++next);return ids.get(e)},
    stop(){observer.disconnect();delete globalThis.__cdpm}
  };
  const tabs='[role=tab],.lm-TabBar-tab,.p-TabBar-tab';
  const term='.xterm,.xterm-helper-textarea,.jp-Terminal';
  const hasTerminal=n=>n?.nodeType===1&&(n.matches(term)||!!n.querySelector(term));
  const changed=r=>{
    const e=r.target;
    if(r.type==='childList'){
      if(e.closest?.(tabs))return true;
      return [...r.addedNodes,...r.removedNodes].some(hasTerminal);
    }
    if(r.type==='characterData')return !!e.parentElement?.closest(tabs);
    if(r.attributeName==='class'){
      const active=/(?:^|\s)(?:lm-mod-current|p-mod-current|lm-mod-hidden|p-mod-hidden|jp-mod-hidden|xterm-helper-textarea|jp-Terminal|xterm)(?=\s|$)/g;
      return (r.oldValue?.match(active)||[]).join()!==(e.getAttribute('class')?.match(active)||[]).join();
    }
    return e.matches(tabs)||hasTerminal(e);
  };
  const observer=new MutationObserver(records=>{if(records.some(changed))watcher.revision++});
  observer.observe(document,{subtree:true,childList:true,attributes:true,attributeOldValue:true,characterData:true,
    attributeFilter:['aria-selected','aria-controls','aria-hidden','aria-labelledby','hidden','inert','id','class']});
  globalThis.__cdpm=watcher;
  return true;
}

const digest=s=>createHash('sha256').update(s).digest('hex').slice(0,24);
const invalid=reason=>{throw new Error(reason)};
export class Watch {
  constructor(chrome,target,invalidated){
    this.chrome=chrome;
    this.tab=target.targetId;
    this.url=target.url;
    this.origin=httpUrl(target.url)?.origin;
    this.track={token:random(),revision:0};
    this.invalidated=invalidated;
  }
  assert(){if(this.reason)invalid(this.reason)}
  invalidate(reason){
    if(this.reason)return;
    this.reason=reason;
    this.invalidated(this,reason);
  }
  send=(method,params={})=>{
    this.assert();
    return this.chrome.call(method,params,this.sessionId);
  };
  async open(){
    if(!this.origin)invalid('ORIGIN_CHANGED');
    const {sessionId}=await this.chrome.call('Target.attachToTarget',{targetId:this.tab,flatten:true});
    this.sessionId=sessionId;
    this.off=this.chrome.observe(m=>{
      const p=m.params??{};
      if(m.method==='transport.closed')return this.invalidate('BROWSER_DISCONNECTED');
      if(m.method==='Target.detachedFromTarget'&&p.sessionId===sessionId)return this.invalidate('TARGET_DETACHED');
      if(m.method==='Target.targetDestroyed'&&p.targetId===this.tab)return this.invalidate('TAB_CLOSED');
      if(m.sessionId!==sessionId)return;
      if(m.method==='Inspector.detached'||m.method==='Inspector.targetCrashed')return this.invalidate('TARGET_DETACHED');
      if((m.method==='Page.frameNavigated'&&!p.frame?.parentId)||
         (m.method==='Page.documentOpened'&&!p.frame?.parentId)||
         (['Page.navigatedWithinDocument','Page.frameDetached'].includes(m.method)&&p.frameId===this.frameId))
        this.invalidate('DOCUMENT_CHANGED');
    });
    await this.send('Page.enable');
    const {frameTree:{frame}}=await this.send('Page.getFrameTree');
    this.frameId=frame.id;this.loader=frame.loaderId;
    this.checkFrame(frame);
    const {executionContextId}=await this.send('Page.createIsolatedWorld',
      {frameId:this.frameId,worldName:'chrome-live-cdp-manager-v1'});
    this.executionContextId=executionContextId;
    const response=await this.send('Runtime.evaluate',{contextId:executionContextId,returnByValue:true,
      expression:'('+install.toString()+')('+JSON.stringify(this.track.token)+')'});
    if(response.exceptionDetails||response.result?.value!==true)invalid('MONITOR_NOT_READY');
    const initial=await this.inspect();
    this.document=digest(JSON.stringify([this.frameId,this.loader,initial.timeOrigin]));
    return this;
  }
  checkFrame(frame){
    if(!frame?.id||!frame.loaderId||frame.id!==this.frameId||frame.loaderId!==this.loader||
       httpUrl(frame.url)?.origin!==this.origin||(frame.url+(frame.urlFragment??''))!==this.url||
       frame.unreachableUrl){
      this.invalidate('DOCUMENT_CHANGED');
      this.assert();
    }
  }
  async inspect(){
    this.assert();
    try{
      const {run}=await documentContext(async (method,params)=>{
        const result=await this.send(method,params);
        if(method==='Page.getFrameTree')this.checkFrame(result.frameTree?.frame);
        return result;
      },this.origin,this);
      const view=await run('checkpoint');
      if(view.href!==this.url||!Number.isFinite(view.timeOrigin))invalid('DOCUMENT_CHANGED');
      if(!Array.isArray(view.terminals)||view.terminals.length>16)invalid('TERMINAL_AMBIGUOUS');
      for(const t of view.terminals)t.node=await run('node',t.ref,t.identity);
      const signature=digest(JSON.stringify(view.terminals.map(t=>[t.node,t.identity,t.activeTabs,t.panel])));
      if(this.signature&&signature!==this.signature)invalid('TERMINAL_CHANGED');
      this.signature=signature;
      this.assert();
      return view;
    }catch(e){
      const known=['DOCUMENT_CHANGED','ORIGIN_CHANGED','TERMINAL_CHANGED','TERMINAL_AMBIGUOUS'];
      this.invalidate(known.includes(e.message)?e.message:'TARGET_UNVERIFIED');
      this.assert();
    }
  }
  terminal(view,{ref,label}={}){
    const matches=view.terminals.filter(t=>(ref==null||t.ref===ref)&&t.activeTabs.length===1&&
      t.activeTabs[0]&&(!label||t.activeTabs[0]===label));
    if(matches.length!==1)invalid('TERMINAL_NOT_UNIQUE_OR_INACTIVE');
    const {node,identity}=matches[0];
    return {tab:this.tab,origin:this.origin,loader:this.loader,node,identity};
  }
  async dispose(){
    if(this.closed)return;
    this.closed=true;
    this.off?.();
    const id=this.sessionId;
    if(!id||!this.chrome.connected())return;
    if(this.executionContextId){
      await this.chrome.call('Runtime.evaluate',{contextId:this.executionContextId,returnByValue:true,
        expression:'if(globalThis.__cdpm?.token==='+JSON.stringify(this.track.token)+')globalThis.__cdpm.stop()'},id).catch(()=>{});
    }
    await this.chrome.call('Target.detachFromTarget',{sessionId:id}).catch(()=>{});
  }
}

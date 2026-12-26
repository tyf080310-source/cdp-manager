import {statSync} from 'node:fs';
import {makeService,httpUrl} from '../tools.mjs';
import {proof} from '../chrome.mjs';
import {changesPage,creation,writes} from './protocol.mjs';
import {NEW_TAB} from './journal.mjs';

const keyboard=new Set(['type_text','press','terminal_send','terminal_key']);
const mouse=new Set(['hover','mouse_click','right_click','double_click','scroll','drag']);
const safeJS=new Set(['snapshot','find_controls','wait_for','node','document','link','point',
  'check_terminal','terminal_text','capture','guard','can_focus','file_drop','file_check']);
const safeCDP=new Set(['Page.getFrameTree','DOM.describeNode','Runtime.releaseObject']);
const fail=message=>{throw new Error(message)};
export function fingerprint(file){
  try{
    const x=statSync(file,{bigint:true});
    if(!x.isFile())throw new Error();
    return [x.dev,x.ino,x.birthtimeNs,x.mtimeNs,x.ctimeNs,x.size].join('/');
  }catch{fail('FILE_CHANGED')}
}

// The original makeService keeps the private ref cache for exactly one lease.
// The only transport it can see is this sealed, target-specific façade.
export function executor(lease){
  const w=lease.watch;
  const current=()=>{
    const tx=lease.transaction;
    if(!tx||tx.lease!==lease)fail('NO_ACTIVE_OPERATION');
    tx.guard();
    return tx;
  };
  const managed={owned:lease.owner.owned,initialLock:lease.initialLock,pollOnce:true,
    executionContextId:w.executionContextId,track:w.track,
    authorizeFile:file=>current().authorizeFile(file)};
  return makeService({
    connected:()=>w.chrome.connected(),
    connect:()=>current(),
    pages:()=>current().core.chrome.pages(),
    session:(tab,fn)=>{
      if(tab!==w.tab)fail('TARGET_LOCKED');
      const tx=current();
      return fn((method,params,action,recheck)=>tx.send(method,params,action,recheck));
    },
    call:(method,params)=>{
      const tx=current();
      if(method==='Target.createTarget'&&tx.name==='open_link_background'&&params.background===true)
        return tx.open(params.url);
      if(method==='Target.closeTarget'&&tx.name==='close_owned'&&params.targetId===w.tab)
        return tx.closeOwned();
      fail('CDP_CALL_DENIED');
    }
  },managed);
}

export class Dispatch {
  constructor(core,session,lease,name,args){
    this.core=core;this.session=session;this.lease=lease;this.name=name;this.args=args;
    this.watch=lease?.watch;
    this.grant=session.grant;
    this.slot=creation.has(name)||name==='open_link_background'?NEW_TAB:this.watch.tab;
    this.chrome=core.chrome;
    this.journal=core.journal;
  }
  guard(){
    this.core.checkGrant(this.session,this.grant);
    if(this.lease)this.core.checkLease(this.session,this.lease,this.args);
    if(changesPage(this.name)&&this.grant.mode!=='write')fail('READ_ONLY');
    if(writes.has(this.name)&&this.lease?.mode!=='write')fail('READ_ONLY');
    if(this.watch)this.watch.assert();
    if(!this.ticket&&changesPage(this.name)&&this.journal.blocked(this.slot))fail('PENDING_REVIEW');
    if(!this.ticket&&writes.has(this.name)&&this.journal.blocked(this.watch.tab))fail('PENDING_REVIEW');
  }
  authorizeFile(file){
    const permit=this.session.file;
    if(!permit||permit.lease!==this.lease||permit.action!==this.name||
       permit.file!==file||permit.until<Date.now())fail('FILE_NOT_AUTHORIZED');
    if(permit.stamp!==fingerprint(file))fail('FILE_CHANGED');
    this.file=permit;
  }
  checkFile(){
    if(!this.file||this.file.lease!==this.lease||this.file.until<Date.now()||
       (!this.fileUsed&&this.session.file!==this.file))fail('FILE_NOT_AUTHORIZED');
    if(fingerprint(this.file.file)!==this.file.stamp)fail('FILE_CHANGED');
  }
  async beforeWrite(){
    this.guard();
    if(!writes.has(this.name)&&!creation.has(this.name))fail('READ_ONLY');
    // Reserve before the last remote target check. Disk latency cannot widen
    // the gap between the final document/focus check and the actual input.
    if(!this.ticket)this.ticket=this.journal.begin(this.slot,this.name,this.session.id);
    this.guard();
    if(this.watch){
      const state=await this.watch.inspect();
      if(!state.hidden&&!this.emulated)fail('USER_TAB_VISIBLE');
      // Chrome can report hasFocus() even on a hidden page after Input.*.
      // Emulation temporarily changes document.visibilityState for the writer.
      this.guard();
    }
  }
  // No await between the final fence and calling Chrome.call, which sends synchronously.
  commit(fn){
    this.guard();
    if(!changesPage(this.name))fail('READ_ONLY');
    if(!this.ticket)fail('NO_DISPATCH_RESERVATION');
    if(this.file){
      this.checkFile();
      if(!this.fileUsed){this.session.file=undefined;this.fileUsed=true}
    }
    this.attempted=true;
    return fn();
  }
  async closeOwned(){
    const tab=this.watch.tab;
    if(!this.session.owned.has(tab)||this.session.created.get(tab)!==this.watch.origin)fail('NOT_OWNED');
    await this.beforeWrite();
    const {targetInfo:t}=await this.chrome.call('Target.getTargetInfo',{targetId:tab});
    if(t?.targetId!==tab||t.type!=='page'||t.url!==this.watch.url)fail('OWNED_TARGET_CHANGED');
    const r=await this.commit(()=>this.chrome.call('Target.closeTarget',{targetId:tab}));
    if(r.success!==true)fail('CLOSE_UNCONFIRMED');
    this.session.created.delete(tab);
    return r;
  }
  checkNew(url){
    const p=this.session.permit;
    this.guard();
    if(!p||p.id!==this.args.permit||p.until<Date.now()||p.name!==this.name||p.url!==url)
      fail('CREATE_PERMIT_REQUIRED');
    if(this.name!=='self_test'&&httpUrl(url)?.origin!==this.grant.origin)fail('ORIGIN_CHANGED');
    if(this.grant.tab)fail('TARGET_LOCKED');
    return p;
  }
  async open(url){
    this.checkNew(url);
    const pages=await this.chrome.pages();
    const matches=pages.filter(t=>t.url===url);
    if(matches.length>1)fail('AMBIGUOUS_TARGET');
    // Chrome can return a target ID before the requested URL appears in
    // Target.getTargets. Don't race another client into creating a duplicate.
    const recent=this.core.recentOpens.get(url);
    if(recent&&recent.until>Date.now()&&matches[0]?.targetId!==recent.tab)
      fail('RECENT_OPEN_VERIFY_FIRST');
    if(matches.length===1){
      // A pre-existing page never becomes plugin-owned, including link opens.
      this.checkNew(url);
      this.session.permit=undefined;
      this.reused=matches[0].targetId;
      return {targetId:this.reused,reused:true};
    }
    await this.beforeWrite();
    if(!await this.chrome.hasPageWindow())fail('NO_EXISTING_WINDOW');
    this.checkNew(url);
    this.session.permit=undefined;
    const r=await this.commit(()=>this.chrome.call('Target.createTarget',{url,background:true,newWindow:false}));
    if(!r?.targetId)fail('OPEN_UNCONFIRMED');
    this.guard();
    this.core.recentOpens.set(url,{tab:r.targetId,until:Date.now()+60000});
    this.session.owned.add(r.targetId);
    this.session.created.set(r.targetId,this.grant.origin);
    return r;
  }
  async create(){
    if(this.name==='open_background'){
      const url=httpUrl(this.args.url);
      if(!url)fail('INVALID_URL');
      const {targetId}=await this.open(url.href);
      return {tab:targetId,requestedOrigin:url.origin,reused:!!this.reused,owned:this.session.owned.has(targetId)};
    }
    if(this.name!=='self_test')fail('UNSUPPORTED_ACTION');
    this.checkNew('about:blank');
    let blank;
    // The built-in proof uses only its new blank tab, never a user's target.
    return proof({
      status:()=>{this.guard();return this.core.browserInfo},
      pages:()=>this.chrome.pages(),
      session:(id,fn)=>{
        if(!blank||id!==blank)fail('NOT_OWNED');
        return this.chrome.session(id,send=>fn((method,params)=>{
          this.guard();
          if(method!=='Runtime.evaluate')fail('CDP_CALL_DENIED');
          return send(method,params);
        }));
      },
      call:async(method,p)=>{
        if(method==='Target.createTarget'&&!blank&&p.url==='about:blank'&&p.background){
          await this.beforeWrite();
          if(!await this.chrome.hasPageWindow())fail('NO_EXISTING_WINDOW');
          this.checkNew(p.url);this.session.permit=undefined;
          const result=await this.commit(()=>this.chrome.call(method,{...p,newWindow:false}));
          blank=result.targetId;
          return result;
        }
        if(!blank||p.targetId!==blank||!['Target.getTargetInfo','Target.closeTarget'].includes(method))fail('NOT_OWNED');
        this.guard();
        return this.chrome.call(method,p);
      }
    });
  }
  async send(method,p,action,recheck){
    const w=this.watch,n=this.name;
    // Turning our own emulation OFF must be possible even just after revocation.
    if(method==='Emulation.setFocusEmulationEnabled'&&p.enabled===false&&this.emulated){
      try{return await this.chrome.call(method,{enabled:false},w.sessionId)}
      catch(e){w.invalidate('FOCUS_CLEANUP_FAILED');throw e}
      finally{this.emulated=false;delete w.track.emulated}
    }
    this.guard();
    if(safeCDP.has(method)||method==='Runtime.evaluate'&&safeJS.has(action)||
       method==='Page.getNavigationHistory'&&['back','forward'].includes(n)||
       method==='Page.captureScreenshot'&&['terminal_read','screenshot'].includes(n)){
      const r=await w.send(method,p);
      if(method==='Page.getFrameTree')w.checkFrame(r.frameTree?.frame);
      this.guard();
      return r;
    }
    const allowed=method==='Runtime.evaluate'&&(
      action==='focus'&&keyboard.has(n)||action===n&&['click','fill','reveal','select'].includes(n))||
      method==='Emulation.setFocusEmulationEnabled'&&p.enabled===true&&keyboard.has(n)||
      method==='Input.insertText'&&['terminal_send','type_text'].includes(n)||
      method==='Input.dispatchKeyEvent'&&['terminal_send','terminal_key','press'].includes(n)||
      method==='Input.dispatchMouseEvent'&&mouse.has(n)||
      method==='Input.dispatchDragEvent'&&n==='jupyter_upload'||
      method==='DOM.setFileInputFiles'&&n==='upload_file'||
      method==='Page.navigate'&&n==='navigate'&&httpUrl(p.url)?.origin===w.origin||
      method==='Page.reload'&&n==='reload'||
      method==='Page.navigateToHistoryEntry'&&['back','forward'].includes(n);
    if(!allowed)fail('CDP_CALL_DENIED');
    if(n==='jupyter_upload'||n==='upload_file')this.checkFile();
    await this.beforeWrite();
    if(recheck)await recheck();
    if(method==='Page.reload')p={loaderId:w.loader};
    if(method==='Emulation.setFocusEmulationEnabled'){
      this.emulated=true;w.track.emulated=true;
    }
    const previous=this.attempted;
    const result=await this.commit(()=>w.send(method,p));
    // A normal, explicit refusal in pageTask occurred before its DOM mutation.
    if(method==='Runtime.evaluate'&&result.result?.value?.error)this.attempted=previous;
    return result;
  }
  async cleanup(){
    if(this.emulated){
      try{await this.send('Emulation.setFocusEmulationEnabled',{enabled:false})}
      catch{this.watch.invalidate('FOCUS_CLEANUP_FAILED')}
    }
  }
  finish(value){
    if(!this.ticket)return {value};
    if(!this.session.alive||this.session.grant!==this.grant||this.core.stopped)fail('PENDING_REVIEW');
    this.journal.sent(this.ticket);
    this.session.ticket=this.ticket;
    return {value:{...value,operation:this.ticket},ticket:this.ticket};
  }
  failure(e){
    if(!this.ticket)throw e;
    if(!this.attempted){
      this.journal.cancel(this.ticket);
      throw e;
    }
    this.journal.abandon(this.ticket);
    fail('PENDING_REVIEW');
  }
}

import {approvedFile,httpUrl} from '../tools.mjs';
import {Watch} from './monitor.mjs';
import {Journal,NEW_TAB} from './journal.mjs';
import {Dispatch,executor,fingerprint} from './dispatch.mjs';
import {baseArgs,creation,fresh,navigation,reads,scoping,validateManaged,VERSION,writes} from './protocol.mjs';
import {random} from './wire.mjs';
import {setTimeout as delay} from 'node:timers/promises';

function fail(message){throw new Error(message)}
const result=value=>({value});
const isOrigin=s=>typeof s==='string'&&httpUrl(s)?.origin===s;
const short=s=>typeof s==='string'&&/^[\p{L}\p{N}_.-]{1,40}$/u.test(s);
const matches=(g,t)=>g.origin===t.origin&&(!g.tab||g.tab===t.tab);
const remaining=l=>Math.max(0,Math.floor(Math.min(l.until-Date.now(),l.deadline-performance.now())));
const setTTL=(l,ms=60000)=>{l.until=Date.now()+ms;l.deadline=performance.now()+ms};
const publicSession=s=>({session:s.id,client:s.label,pid:s.pid});
const info=l=>({lease:l.id,generation:l.generation,browser:l.browser,tab:l.watch.tab,origin:l.watch.origin,
  document:l.watch.document,mode:l.mode,remainingMs:remaining(l),lock:l.app.restriction()?.node?'terminal':l.app.restriction()?'tab':'none'});

export class Coordinator {
  constructor(chrome,directory,announce=()=>{}){
    this.chrome=chrome;
    this.announce=announce;
    this.journal=new Journal(directory);
    this.sessions=new Map();
    this.leases=new Set();
    this.aliases=new Map();
    this.recentOpens=new Map();
    this.lanes=new Map();
    this.watches=new Map();
    this.generation=0;
    this.stopped=false;
    this.off=chrome.observe(m=>{if(m.method==='transport.closed')this.lost()});
    this.timer=setInterval(()=>this.sweep(),250);
    this.timer.unref();
  }
  arrive(pid){
    if(this.stopped)fail('MANAGER_STOPPED');
    let id;
    do{id=random(5)}while(this.sessions.has(id));
    const s={id,pid,label:'待授权',alive:true,owned:new Set(),created:new Map(),past:new Map()};
    this.sessions.set(id,s);
    this.announce('接入',publicSession(s));
    return s;
  }
  depart(s){
    if(!s.alive)return;
    s.alive=false;
    this.revoke(s);
    this.sessions.delete(s.id);
    this.announce('断开',publicSession(s));
  }
  revoke(s){
    if(typeof s==='string')s=this.byId(s);
    if(s.lease)this.drop(s.lease,'ACCESS_REVOKED');
    if(s.ticket){this.journal.abandon(s.ticket);s.ticket=undefined}
    s.grant=undefined;s.file=undefined;s.permit=undefined;
    s.owned.clear();s.created.clear();
  }
  byId(id){
    const s=this.sessions.get(id);
    if(!s?.alive)fail('NO_SUCH_SESSION');
    return s;
  }
  async connect(){
    if(this.stopped)fail('MANAGER_STOPPED');
    if(this.connecting)return this.connecting;
    this.connecting=(async()=>{
      if(!this.chrome.connected()&&this.browser)this.lost();
      const view=await this.chrome.status();
      if(this.stopped||!this.chrome.connected()){this.chrome.disconnect();fail('BROWSER_DISCONNECTED')}
      if(!this.browser)this.browser=random(16);
      this.browserInfo=view;
      return {browser:view.browser,instance:this.browser,pages:view.pages};
    })().finally(()=>{this.connecting=undefined});
    return this.connecting;
  }
  lost(){
    this.browser=undefined;this.browserInfo=undefined;
    for(const s of this.sessions.values())this.revoke(s);
    this.aliases.clear();
    this.recentOpens.clear();
    for(const w of [...this.watches.values()]){
      w.invalidate('BROWSER_DISCONNECTED');
      void w.dispose().catch(()=>{});
    }
    this.watches.clear();
  }
  disconnectBrowser(){
    this.lost();
    this.chrome.disconnect();
  }
  stop(){
    if(this.stopped)return;
    this.stopped=true;
    clearInterval(this.timer);
    this.off();
    for(const s of this.sessions.values())this.depart(s);
    this.lost();
    this.chrome.disconnect();
  }
  connected(browser=this.browser){
    if(this.stopped||!this.browser||!this.chrome.connected())fail('BROWSER_DISCONNECTED');
    if(browser!==this.browser)fail('STALE_BROWSER');
  }
  checkGrant(s,g){
    if(this.stopped||!s.alive||!this.sessions.has(s.id))fail('CLIENT_DISCONNECTED');
    if(!g||g!==s.grant)fail('USER_APPROVAL_REQUIRED');
    this.connected(g.browser);
    if(g.binding?.stale)fail('ALIAS_STALE');
    if(g.binding&&this.aliases.get(g.binding.name)!==g.binding)fail('ALIAS_STALE');
  }
  checkLease(s,l,args){
    if(!l||s.lease!==l||!this.leases.has(l)||l.owner!==s||l.id!==args.lease||
       l.generation!==args.generation)fail(s.past.get(args.lease)?.reason||'STALE_LEASE');
    if(!remaining(l)){this.drop(l,'LEASE_EXPIRED');fail('LEASE_EXPIRED')}
    this.checkGrant(s,l.grant);
    if((args.tab&&args.tab!==l.watch.tab)||(args.origin&&args.origin!==l.watch.origin))fail('TARGET_MISMATCH');
    l.watch.assert();
  }
  drop(l,reason){
    if(!this.leases.delete(l))return;
    const s=l.owner;
    if(s.lease===l){s.lease=undefined;s.file=undefined}
    l.app.clearRefs();l.snapshot=undefined;
    if(s.past.size>=32)s.past.delete(s.past.keys().next().value);
    s.past.set(l.id,{generation:l.generation,reason});
    this.collect(l.watch.tab);
  }
  sweep(){
    for(const l of this.leases)if(!remaining(l))this.drop(l,'LEASE_EXPIRED');
    for(const s of this.sessions.values()){
      if(s.permit?.until<=Date.now())s.permit=undefined;
      if(s.file?.until<=Date.now())s.file=undefined;
    }
    for(const [url,opened] of this.recentOpens)if(opened.until<=Date.now())this.recentOpens.delete(url);
  }
  // The lane covers the complete operation, including asynchronous CDP dispatch
  // and the result. Different tabs never queue behind one global browser mutex.
  async serial(key,fn){
    const previous=this.lanes.get(key)??Promise.resolve();
    const job=previous.then(fn);
    const tail=job.then(()=>{},()=>{});
    this.lanes.set(key,tail);
    try{return await job}
    finally{
      if(this.lanes.get(key)===tail){this.lanes.delete(key);this.collect(key)}
    }
  }
  invalidated=(w,reason)=>{
    const closed=reason==='TAB_CLOSED'||reason==='TARGET_DETACHED';
    for(const a of this.aliases.values())if(a.watch===w||closed&&a.tab===w.tab)a.stale=true;
    if(closed){
      for(const s of this.sessions.values()){s.owned.delete(w.tab);s.created.delete(w.tab)}
      for(const [url,opened] of this.recentOpens)if(opened.tab===w.tab)this.recentOpens.delete(url);
    }
    for(const l of this.leases)if(l.watch===w)this.drop(l,reason);
    this.collect(w.tab);
  };
  collect(tab){
    const w=this.watches.get(tab);
    if(!w||this.lanes.has(tab))return;
    for(const l of this.leases)if(l.watch===w)return;
    for(const a of this.aliases.values())if(!a.stale&&a.watch===w)return;
    this.watches.delete(tab);
    void w.dispose().catch(()=>{});
  }
  async watch(t){
    const tab=t.targetId;
    let w=this.watches.get(tab);
    if(w&&(w.reason||w.url!==t.url)){
      w.invalidate('DOCUMENT_CHANGED');
      await w.dispose();
      this.watches.delete(tab);
      w=null;
    }
    if(!w){
      w=new Watch(this.chrome,t,this.invalidated);
      this.watches.set(tab,w);
      try{await w.open()}catch(e){w.invalidate('TARGET_UNVERIFIED');await w.dispose();throw e}
    }
    return w;
  }
  // Admin-only API. No route from the MCP name or arguments to any method here.
  async alias(name,tab,origin,label){
    if(!short(name)||!isOrigin(origin)||!tab||label!==undefined&&(!label.trim()||label.length>130))
      fail('INVALID_ALIAS');
    if(this.aliases.has(name))fail('ALIAS_EXISTS');
    const browser=this.browser;
    this.connected(browser);
    return this.serial(tab,async()=>{
      const t=await this.target(tab,origin);
      const a={name,tab,origin,browser};
      if(label!==undefined){
        const w=await this.watch(t);
        const view=await w.inspect();
        a.pin=w.terminal(view,{label});
        a.watch=w;
      }
      this.connected(browser);
      if(this.aliases.has(name))fail('ALIAS_EXISTS');
      this.aliases.set(name,a);
      return {alias:name,tab,origin,scope:a.pin?'terminal':'tab'};
    });
  }
  removeAlias(name){
    const a=this.aliases.get(name);
    if(!a)fail('ALIAS_MISSING');
    this.aliases.delete(name);
    for(const s of this.sessions.values())if(s.grant?.binding===a)this.revoke(s);
    this.collect(a.tab);
  }
  grant(id,mode,selector,label){
    this.connected();
    if(!short(label)||!['read','write'].includes(mode))fail('INVALID_GRANT');
    const s=this.byId(id),binding=this.aliases.get(selector);
    if(!binding&&!isOrigin(selector))fail('EXACT_SITE_OR_ALIAS_REQUIRED');
    if(binding&&(binding.stale||binding.browser!==this.browser))fail('ALIAS_STALE');
    if(s.grant)fail('REVOKE_BEFORE_CHANGING_GRANT');
    s.label=label;
    s.grant={mode,browser:this.browser,origin:binding?.origin??selector,tab:binding?.tab,binding};
    return publicSession(s);
  }
  permit(id,name,url){
    const s=this.byId(id),g=s.grant;
    this.checkGrant(s,g);
    if(g.mode!=='write'||g.tab)fail('SITE_WRITE_GRANT_REQUIRED');
    if(name==='self_test')url='about:blank';
    else{
      const dest=httpUrl(url);
      if(!['open_background','open_link_background'].includes(name)||!dest||dest.origin!==g.origin||
         dest.search||dest.hash)fail('PLAIN_SAME_SITE_URL_REQUIRED');
      url=dest.href;
    }
    s.permit={id:random(16),until:Date.now()+60000,name,url};
  }
  async permitFile(id,action,path){
    const s=this.byId(id),l=s.lease;
    if(!l||l.mode!=='write'||l.app.restriction()?.node||
       !['upload_file','jupyter_upload'].includes(action))fail('WRITE_LEASE_REQUIRED');
    const file=await approvedFile(path);
    this.checkLease(s,l,{lease:l.id,generation:l.generation});
    s.file={action,file,lease:l,stamp:fingerprint(file),until:Math.min(l.until,Date.now()+60000)};
  }
  review(id){this.journal.review(id)}
  confirm(s,ticket){
    if(s.ticket!==ticket)fail('STALE_RECEIPT');
    this.journal.confirm(s.id,ticket);
    s.ticket=undefined;
  }
  status(s){
    return {plugin:VERSION,managed:true,...publicSession(s),
      connected:!!(this.browser&&this.chrome.connected()),browser:this.browser,
      product:this.browserInfo?.browser,approved:!!s.grant&&!s.grant.binding?.stale,
      scope:s.grant?{mode:s.grant.mode,origin:s.grant.origin,tab:s.grant.tab,alias:s.grant.binding?.name,
        terminal:!!s.grant.binding?.pin}:undefined,
      permit:s.permit?{name:s.permit.name,permit:s.permit.id,remainingMs:Math.max(0,s.permit.until-Date.now())}:undefined,
      fileAction:s.file?.action,lease:s.lease?info(s.lease):undefined};
  }
  occupancy(requester){
    this.sweep();
    const rows=[];
    for(const l of this.leases){
      const w=l.watch;
      if(requester&&(!matches(requester.grant,w)||
        requester.lease?.app.restriction()&&requester.lease.watch!==w))continue;
      rows.push({...publicSession(l.owner),tab:w.tab,origin:w.origin,alias:l.alias,
        mode:l.mode==='write'?'独占操作':'只读',scope:l.app.restriction()?.node?'终端':'标签页',
        remainingMs:remaining(l),generation:l.generation,last:this.journal.last(w.tab)});
    }
    const out={occupancy:rows};
    if(!requester){
      out.sessions=Array.from(this.sessions.values(),s=>({...publicSession(s),approved:!!s.grant,
        mode:s.grant?.mode,scope:s.grant?.binding?.name??s.grant?.origin,stale:!!s.grant?.binding?.stale}));
      out.pending=this.journal.pending();
    }
    return out;
  }
  async target(tab,origin){
    const t=(await this.chrome.pages()).find(t=>t.targetId===tab);
    if(!t||httpUrl(t.url)?.origin!==origin)fail('TAB_MISSING_OR_ORIGIN_CHANGED');
    return t;
  }
  async inventory(options={},s){
    const {host,origin,alias}=options,browser=this.browser,g=s?.grant;
    this.connected(browser);
    if(s)this.checkGrant(s,g);
    if(origin&&!isOrigin(origin))fail('EXACT_ORIGIN_REQUIRED');
    const a=alias?this.aliases.get(alias):null;
    if(alias&&(!a||a.stale||a.browser!==browser))fail('ALIAS_STALE');
    const lock=s?.lease?.app.restriction();
    const pages=[];
    for(const t of await this.chrome.pages()){
      const u=httpUrl(t.url);
      if(!u||host&&u.hostname!==host.toLowerCase()||origin&&u.origin!==origin)continue;
      const p={tab:t.targetId,origin:u.origin};
      if(g&&!matches(g,p)||lock&&lock.tab!==p.tab||a&&!matches(a,p))continue;
      const aliases=Array.from(this.aliases.values()).filter(x=>!x.stale&&matches(x,p)&&
        (!g?.binding||g.binding===x)).map(x=>x.name);
      pages.push({...p,browser,aliases,owned:!!s?.owned.has(p.tab),
        title:g?.binding?.pin?'':String(t.title||'').replace(/https?:\/\/\S+|[?#].*|[\p{Cc}\p{Cf}]/gu,'').slice(0,88),
        last:this.journal.last(p.tab)});
    }
    if(s)this.checkGrant(s,g);
    this.connected(browser);
    const selected=pages.slice(0,120);
    if(host||origin||alias||g?.tab){
      await Promise.all(selected.map(async p=>{
        try{
          const {windowId}=await this.chrome.call('Browser.getWindowForTarget',{targetId:p.tab});
          if(Number.isInteger(windowId))p.window=windowId;
        }catch{/* Window IDs are hints only. Never switch or reposition. */}
      }));
    }
    if(s)this.checkGrant(s,g);
    this.connected(browser);
    return {browser,pages:selected,total:pages.length};
  }
  async resolve(s,g,args){
    this.checkGrant(s,g);
    this.connected(args.browser);
    if(!isOrigin(args.origin)||args.origin!==g.origin)fail('ORIGIN_NOT_GRANTED');
    if(args.mode==='write'&&g.mode!=='write')fail('READ_ONLY');
    const a=args.alias?this.aliases.get(args.alias):g.binding;
    if(args.alias&&(!a||a.stale||g.binding&&g.binding!==a))fail('ALIAS_STALE');
    if(a&&(a.origin!==args.origin||args.tab&&args.tab!==a.tab))fail('TARGET_MISMATCH');
    if(g.tab&&args.tab&&args.tab!==g.tab)fail('TARGET_MISMATCH');
    let tab=args.tab??a?.tab??g.tab;
    if(!tab){
      const candidates=(await this.chrome.pages()).filter(t=>httpUrl(t.url)?.origin===args.origin);
      if(candidates.length!==1)fail(candidates.length?'AMBIGUOUS_TARGET':'NO_TARGET');
      tab=candidates[0].targetId;
    }
    this.checkGrant(s,g);
    return {tab,a,unique:!args.tab&&!a&&!g.tab};
  }
  async acquire(s,args,probe){
    const g=s.grant;
    const {tab,a,unique}=await this.resolve(s,g,args);
    return this.serial(tab,async()=>{
      this.checkGrant(s,g);
      if(s.lease&&!probe)fail('RELEASE_CURRENT_LEASE_FIRST');
      const t=await this.target(tab,args.origin);
      this.checkGrant(s,g);
      const w=await this.watch(t);
      await w.inspect();
      if(unique){
        const again=(await this.chrome.pages()).filter(p=>httpUrl(p.url)?.origin===args.origin);
        if(again.length!==1||again[0].targetId!==tab||again[0].url!==t.url)fail('AMBIGUOUS_TARGET');
      }
      this.checkGrant(s,g);
      if(a&&(a.stale||this.aliases.get(a.name)!==a||a.watch&&a.watch!==w))fail('ALIAS_STALE');
      this.sweep();
      const holder=Array.from(this.leases).find(l=>l.watch.tab===tab&&l.mode==='write');
      const conflict=args.mode==='write'&&(this.journal.blocked(tab)?'PENDING_REVIEW':holder?'WRITER_BUSY':null);
      if(probe)return result({available:!conflict,conflict:conflict||null,tab,
        writer:holder?publicSession(holder.owner):undefined,last:this.journal.last(tab)});
      if(conflict)fail(conflict);
      w.assert();
      const l={id:random(),generation:++this.generation,browser:this.browser,watch:w,owner:s,grant:g,
        mode:args.mode,alias:a?.name,initialLock:a?.pin};
      setTTL(l,args.ttlMs);
      l.app=executor(l);
      this.leases.add(l);s.lease=l;
      return result(info(l));
    });
  }
  async scoped(s,l,name,args,continuation=false){
    this.checkLease(s,l,args);
    const w=l.watch;
    if(writes.has(name)&&l.mode!=='write')fail('READ_ONLY');
    if(name==='lease_release'){
      this.drop(l,'LEASE_RELEASED');
      return result({released:true});
    }
    const state=await w.inspect();
    this.checkLease(s,l,args);
    if(name==='lease_renew'){
      setTTL(l,args.ttlMs);
      return result(info(l));
    }
    if(!reads.has(name)&&!writes.has(name)&&!scoping.has(name))fail('UNSUPPORTED_ACTION');
    if(writes.has(name)&&!state.hidden)fail('USER_TAB_VISIBLE');
    if(!fresh.has(name)&&!continuation&&(!l.snapshot||l.snapshot!==args.snapshotId))fail('STALE_SNAPSHOT_ID');
    l.snapshot=undefined;
    if(name==='lock_target'&&args.ref)w.terminal(state,{ref:args.ref});
    const tx=new Dispatch(this,s,l,name,args);
    l.transaction=tx;
    try{
      tx.guard();
      const value=await l.app.call(name,baseArgs(name,args));
      if(name==='unlock_target'){
        this.drop(l,'LEASE_RELEASED');
        return result({...value,released:true});
      }
      if(navigation.has(name)){
        w.invalidate(name==='close_owned'?'TAB_CLOSED':'DOCUMENT_CHANGED');
      }else if(!writes.has(name)){
        await w.inspect();
        this.checkLease(s,l,args);
        if(name==='snapshot'||name==='find_controls'){
          l.snapshot=random(16);
          value.snapshotId=l.snapshot;
        }
      }
      return tx.finish(value);
    }catch(e){
      l.app.clearRefs();
      if(['TERMINAL_CHANGED','LOCKED_TERMINAL_CHANGED','TERMINAL_NODE_CHANGED',
        'DOCUMENT_CHANGED','PAGE_CHANGED','ORIGIN_CHANGED'].includes(e.message))
        w.invalidate('TARGET_CHANGED');
      tx.failure(e);
    }finally{await tx.cleanup();l.transaction=undefined}
  }
  async poll(s,l,name,args){
    // A viewer must not hold a 20-second lock while a writer produces the
    // output it is waiting for. Each probe is still fenced and serialized.
    const end=performance.now()+(args.timeoutMs??5000);
    let continuation=false;
    l.waiting=true;
    try{
      do{
        const reply=await this.serial(l.watch.tab,()=>this.scoped(s,l,name,args,continuation));
        if(reply.value.matched)return reply;
        continuation=true;
        await delay(Math.max(0,Math.min(name==='terminal_wait'?280:200,end-performance.now())));
        this.checkLease(s,l,args);
      }while(performance.now()<end);
      return result({matched:false});
    }finally{l.waiting=false;l.app.clearRefs()}
  }
  async call(s,name,args={}){
    validateManaged(name,args);
    if(!s.alive||this.stopped)fail('CLIENT_DISCONNECTED');
    this.sweep();
    if(name==='status')return result(this.status(s));
    if(name==='disconnect'){this.depart(s);return result({disconnected:true})}
    this.checkGrant(s,s.grant);
    if(name==='tabs'||name==='manager_targets')return result(await this.inventory(args,s));
    if(name==='lease_list')return result(this.occupancy(s));
    if(name==='lease_acquire'||name==='lease_check')return this.acquire(s,args,name==='lease_check');
    if(creation.has(name)){
      if(s.lease)fail('RELEASE_CURRENT_LEASE_FIRST');
      const tx=new Dispatch(this,s,null,name,args);
      return this.serial(NEW_TAB,async()=>{
        try{return tx.finish(await tx.create())}catch(e){tx.failure(e)}
      });
    }
    if(name==='lease_release'&&s.past.get(args.lease)?.generation===args.generation)
      return result({released:false,alreadyReleased:true});
    const l=s.lease;
    this.checkLease(s,l,args);
    if(name==='terminal_wait'||name==='wait_for')return this.poll(s,l,name,args);
    const run=()=>this.serial(l.watch.tab,()=>this.scoped(s,l,name,args));
    return name==='open_link_background'?this.serial(NEW_TAB,run):run();
  }
}

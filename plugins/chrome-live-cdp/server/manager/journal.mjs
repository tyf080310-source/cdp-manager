import {readFileSync,readdirSync,writeFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {changesPage} from './protocol.mjs';
import {random} from './wire.mjs';

// Only unanswered dispatches survive a restart. No commands, links, titles,
// terminal labels, content, file paths, credentials, or client-supplied names.
const keyOf=tab=>createHash('sha256').update('v1/tab/'+tab).digest('hex');
export const NEW_TAB='(new page)';
const fileName=k=>'pending-'+k+'.json';
const validRecord=(r,k)=>r&&r.key===k&&/^[0-9a-f]{20}$/.test(r.id)&&changesPage(r.action)
  &&Number.isSafeInteger(r.at)&&/^[0-9a-f]{10}$/.test(r.session)
  &&Object.keys(r).sort().join(',')==='action,at,id,key,session';

export class Journal {
  #directory; #pending=new Map(); #last=new Map(); #active=new Map();
  constructor(directory){
    this.#directory=directory;
    try{
      for(const f of readdirSync(directory).filter(n=>n.startsWith('pending-'))){
        const k=f.match(/^pending-([0-9a-f]{64})\.json$/)?.[1];
        if(!k)throw new Error();
        const r=JSON.parse(readFileSync(join(directory,f),'utf8'));
        if(!validRecord(r,k))throw new Error();
        this.#pending.set(k,r);
      }
    }catch{throw new Error('JOURNAL_INVALID_REVIEW_REQUIRED')}
  }
  blocked(tab){return this.#pending.has(keyOf(tab))}
  last(tab){
    const key=keyOf(tab);
    const p=this.#pending.get(key);
    if(p)return {action:p.action,receipt:'待核对',id:p.id,at:p.at};
    return this.#last.get(key)??{receipt:'尚无操作'};
  }
  pending(){
    return Array.from(this.#pending.values(),r=>({
      id:r.id,session:r.session,target:r.key===keyOf(NEW_TAB)?'新页':r.key.slice(0,12),
      action:r.action,at:r.at,receipt:'待核对',inFlight:this.#active.has(r.id)
    }));
  }
  begin(tab,action,session){
    const key=keyOf(tab);
    if(this.#pending.has(key))throw new Error('PENDING_REVIEW');
    const r={id:random(10),key,session,at:Date.now(),action};
    if(!validRecord(r,key))throw new Error('INVALID_DISPATCH');
    // Synchronous, exclusive and flushed BEFORE the irreversible CDP call.
    // If interrupted mid-record, a later launch fails closed on invalid JSON.
    try{
      writeFileSync(join(this.#directory,fileName(key)),JSON.stringify(r),
        {flag:'wx',mode:0o600,flush:true});
    }catch{throw new Error('JOURNAL_UNAVAILABLE')}
    this.#pending.set(key,r);
    this.#active.set(r.id,'dispatch');
    return r.id;
  }
  sent(id){
    if(this.#active.get(id)!=='dispatch')throw new Error('PENDING_REVIEW');
    this.#active.set(id,'receipt');
  }
  abandon(id){this.#active.delete(id)}
  #finish(r,receipt){
    try{
      const path=join(this.#directory,fileName(r.key));
      if(JSON.parse(readFileSync(path,'utf8')).id!==r.id)throw new Error();
      unlinkSync(path);
    }catch{throw new Error('PENDING_REVIEW')}
    this.#active.delete(r.id);
    this.#pending.delete(r.key);
    if(this.#last.size>=256)this.#last.delete(this.#last.keys().next().value);
    this.#last.set(r.key,{action:r.action,receipt,id:r.id,at:r.at});
  }
  cancel(id){
    const r=Array.from(this.#pending.values()).find(r=>r.id===id);
    if(!r||this.#active.get(id)!=='dispatch')throw new Error('PENDING_REVIEW');
    this.#finish(r,'未发送');
  }
  confirm(session,id){
    const r=Array.from(this.#pending.values()).find(r=>r.id===id);
    if(!r||r.session!==session||this.#active.get(id)!=='receipt')throw new Error('PENDING_REVIEW');
    this.#finish(r,'已回执');
  }
  review(id){
    const r=Array.from(this.#pending.values()).find(r=>r.id===id);
    if(!r)throw new Error('NO_PENDING_RECORD');
    if(this.#active.has(id))throw new Error('STILL_IN_FLIGHT');
    this.#finish(r,'人工已核对');
  }
}

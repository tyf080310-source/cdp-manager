import {strict as assert} from 'node:assert';
import {join} from 'node:path';
import {address,act,context,handle,locator,plugin,until} from './harness.mjs';

export const allWrites=[
  'self_test','open_background','open_link_background','click','fill','close_owned','terminal_send',
  'terminal_key','type_text','press','select','reveal','hover','mouse_click','double_click','right_click',
  'drag','scroll','navigate','reload','back','forward','upload_file','jupyter_upload'
];
export const icon=join(plugin,'assets/icon.svg');
export function summary(ms){
  const a=[...ms].sort((x,y)=>x-y);
  const at=p=>Number(a[Math.max(0,Math.ceil(p*a.length)-1)].toFixed(2));
  return {samples:a.length,p50Ms:at(.5),p95Ms:at(.95),maxMs:at(1)};
}
export async function timed(n,fn){
  const ms=[];
  for(let i=0;i<n;i++){const start=performance.now();await fn();ms.push(performance.now()-start)}
  return summary(ms);
}
export async function denyWrites(reader,lease,url){
  const snap=await reader.call('snapshot',address(lease));
  const tools=reader.tools.filter(t=>allWrites.includes(t.name));
  assert.equal(tools.length,allWrites.length);
  const blocked=[];
  for(const t of tools){
    const values={...address(lease),snapshotId:snap.snapshotId,ref:1,to:2,submit:false,
      key:'Enter',text:'演示',url,dx:6,dy:20,path:icon,permit:'unissued'};
    const args=Object.fromEntries(Object.keys(t.inputSchema.properties)
      .filter(k=>Object.hasOwn(values,k)).map(k=>[k,values[k]]));
    await assert.rejects(reader.call(t.name,args),
      e=>['READ_ONLY','RELEASE_CURRENT_LEASE_FIRST'].includes(e.message),'should reject '+t.name);
    blocked.push(t.name);
  }
  await assert.rejects(reader.call('execute',{command:'arbitrary'}),/INVALID_TOOL_OR_ARGUMENTS/);
  await assert.rejects(reader.call('snapshot',{...address(lease),extra:true}),/UNKNOWN_ARGUMENT/);
  return blocked;
}
export async function contest(a,b,origin,tab,count,readCount){
  const clients=[a,b],receipts=[];
  const before=await readCount();
  for(let i=1;i<=count;i++){
    // Alternate the order of schedule submission. No assumption about who wins.
    const order=i%2?[0,1]:[1,0];
    const attempts=await Promise.allSettled(order.map(k=>clients[k].call('lease_acquire',
      context(clients[k].status,origin,tab))));
    assert.equal(attempts.filter(v=>v.status==='fulfilled').length,1,'only one lease can win');
    const index=attempts.findIndex(v=>v.status==='fulfilled');
    assert.match(attempts[1-index].reason.message,/WRITER_BUSY/);
    const lease=attempts[index].value;
    const winner=clients[order[index]],loser=clients[order[1-index]];
    const conflict=await loser.call('lease_check',context(loser.status,origin,tab));
    assert.equal(conflict.available,false);
    assert.equal(conflict.conflict,'WRITER_BUSY');
    const reader=await loser.call('lease_acquire',context(loser.status,origin,tab,'read'));
    const [sa,sb]=await Promise.all([winner.call('snapshot',address(lease)),loser.call('snapshot',address(reader))]);
    await assert.rejects(loser.call('click',locator(lease,sa,'记一次')),/STALE_LEASE/);
    const clicks=await Promise.allSettled([winner.call('click',locator(lease,sa,'记一次')),
      loser.call('click',locator(reader,sb,'记一次'))]);
    if(clicks[0].status!=='fulfilled')throw clicks[0].reason;
    assert.equal(clicks[1].status,'rejected');
    assert.match(clicks[1].reason.message,/READ_ONLY/);
    const after=await readCount();
    assert.equal(after,before+i,'one and only one actual page mutation per round');
    const occupancy=(await winner.call('lease_list')).occupancy.filter(s=>s.tab===tab);
    assert.equal(occupancy.filter(r=>r.mode==='独占操作').length,1);
    assert.equal(occupancy.filter(r=>r.mode==='只读').length,1);
    assert.equal(occupancy[0].last.receipt,'已回执');
    receipts.push({round:i,winner:winner===a?'A':'B',writers:1,blocked:1,delta:after-before-i+1});
    await Promise.all([winner.call('lease_release',handle(lease)),loser.call('lease_release',handle(reader))]);
    if(i===1)assert.equal((await winner.call('lease_release',handle(lease))).alreadyReleased,true);
  }
  return {rounds:count,mutations:(await readCount())-before,receipts};
}
export async function creation(core,c,url){
  const who=c.status.session;
  core.permit(who,'open_background',url);
  const permit=(await c.call('status')).permit.permit;
  const result=await c.call('open_background',{url,permit});
  await until(()=>!core.byId(who).ticket);
  return result;
}
export async function otherTab(core,c1,c2,origin,one,two){
  const a=await c1.call('lease_acquire',context(c1.status,origin,one,'read'));
  const b=await c2.call('lease_acquire',context(c2.status,origin,two));
  let ended=false;
  const waiter=c1.call('wait_for',{...address(a),text:'never-matches-in-this-fixture',timeoutMs:2000})
    .then(r=>{ended=true;return r});
  await until(()=>core.byId(c1.status.session).lease?.waiting);
  const start=performance.now();
  const change=await act(c2,b,'click','记一次');
  const elapsedMs=Math.round(performance.now()-start);
  const overlapped=!ended;
  assert.equal(change.dispatched,'click');
  assert.equal((await waiter).matched,false);
  assert.ok(overlapped,'the second page must finish before the first page wait');
  await c1.call('lease_release',handle(a));await c2.call('lease_release',handle(b));
  return {waitMs:2000,elapsedMs,overlapped};
}

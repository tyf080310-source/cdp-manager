import {test,before,after} from 'node:test';
import {strict as assert} from 'node:assert';
import {fork,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {writeFileSync,readFileSync,readdirSync,unlinkSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {FakeChrome,origin} from './fake.mjs';
import {sandbox,host,client,address,context,handle,locator,act,until,plugin} from './harness.mjs';
import {contest,denyWrites,creation,otherTab,allWrites,icon} from './scenarios.mjs';
import {tools} from '../../plugins/chrome-live-cdp/server/tools.mjs';
import {managedTools,writes,creation as createNames} from '../../plugins/chrome-live-cdp/server/manager/protocol.mjs';
import {Journal} from '../../plugins/chrome-live-cdp/server/manager/journal.mjs';
import {FixtureChrome,recoverDemos} from './site.mjs';
import {runLive} from './live.mjs';

const box=sandbox();
const report={kind:'Windows named pipes + independent MCP processes + simulated Chrome',
  started:new Date().toISOString(),node:process.version,platform:process.platform};
let server,c,m;
const peers=new Set();
const term='Terminal input';
async function start(){
  c=new FakeChrome();
  server=await host(box,c);m=server.core;
}
async function peer(label,mode='write',selector=origin){
  const x=await client(box);peers.add(x);
  if(label)m.grant(x.status.session,mode,selector,label);
  return x;
}
const acquire=(x,tab='one',mode='write',args={})=>x.call('lease_acquire',{...context(x.status,origin,tab,mode),...args});
const release=(x,l)=>x.call('lease_release',handle(l));
const renew=(x,l)=>x.call('lease_renew',handle(l));
async function cleanup(){
  await Promise.all(Array.from(peers,x=>x.close()));
  peers.clear();
  await until(()=>!m.sessions.size);
  for(const a of m.aliases.keys())m.removeAlias(a);
  assert.equal(m.journal.pending().length,0,'no unresolved records may be silently ignored');
  c.intercept=null;
  m.recentOpens.clear();
  for(const id of c.targets.keys())if(!['one','two','other'].includes(id))c.closeTab(id);
  c.add('one',origin+'/one?ticket=TEST_LINK_REDACT');c.add('two',origin+'/two');c.trace.length=0;
}
function check(title,fn){
  test(title,{timeout:85000},async()=>{
    try{await fn()}finally{await cleanup()}
  });
}
before(async()=>{await start()});
after(async()=>{
  await server?.close();
  box.cleanup();
  report.finished=new Date().toISOString();
  if(process.env.CDPM_REPORT_DIR)writeFileSync(join(process.env.CDPM_REPORT_DIR,'simulated.json'),
    JSON.stringify(report,null,2)+'\n','utf8');
});

check('restricted transport is singleton, ACL-protected, current-user only, no stdio downgrade',async()=>{
  await assert.rejects(host(box,new FakeChrome()),/PIPE_START_FAILED_OR_ALREADY_RUNNING/);
  const verify=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',
      '$ErrorActionPreference="Stop"; $u=[Security.Principal.WindowsIdentity]::GetCurrent().User; '+
      '$dir=[IO.Directory]::GetAccessControl($env:CDPM_DIR); $f=[IO.File]::GetAccessControl([IO.Path]::Combine($env:CDPM_DIR,"endpoint.json")); '+
      'foreach($a in @($dir,$f)){$r=$a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]); '+
      'if($r.Count -ne 1 -or $r[0].IdentityReference -ne $u){exit 3}}; if(!$dir.AreAccessRulesProtected){exit 4}'],
    {env:{...process.env,CDPM_DIR:box.directory},windowsHide:true,timeout:18000});
  assert.equal(verify.status,0,'only the current SID should have access');
  const offline=await client({base:join(box.base,'absent')},{initOnly:true});
  try{
    await assert.rejects(offline.call('status'),/MANAGER_UNAVAILABLE/);
    await assert.rejects(offline.call('click',{tab:'one',origin,lease:'x',generation:1,snapshotId:'y',ref:1}),/MANAGER_OFFLINE/);
  }finally{await offline.close()}
  const legacy=await client(box,{managed:false,initOnly:true});
  report.single={version:legacy.server.version,names:legacy.tools.map(t=>t.name)};
  assert.deepEqual(report.single.names,tools.map(t=>t.name));await legacy.close();
  const a=await peer();
  report.managed={version:a.server.version,names:a.tools.map(t=>t.name)};
  assert.deepEqual(report.managed.names,managedTools.map(t=>t.name));
  assert.deepEqual(new Set([...writes,...createNames]),new Set(allWrites));
  assert.equal(new Set(report.managed.names).size,42);
  for(const n of ['evaluate','activate','Target.closeTarget','cookie','grant','revoke','review','__proto__'])
    await assert.rejects(a.call(n),/INVALID_TOOL_OR_ARGUMENTS/);
  const bad=spawnSync(process.execPath,[join(plugin,'server','main.mjs'),'--manged'],
    {input:'',windowsHide:true,encoding:'utf8'});
  assert.notEqual(bad.status,0);
  report.transport={singleton:true,privateDirectory:true,actualPipeAclCheckedAtCreation:true,wrongFlagRejected:true};
});

check('same MCP client name and identical user label grant no authority, filter aliases and exact site',async()=>{
  const a=await peer('同名'),b=await peer();
  assert.notEqual(a.pid,b.pid);assert.notEqual(a.status.session,b.status.session);
  await assert.rejects(b.call('manager_targets'),/USER_APPROVAL_REQUIRED/);
  await assert.rejects(b.call('status',{client:'同名'}),/UNKNOWN_ARGUMENT/);
  await assert.rejects(a.call('lease_acquire',context(a.status,origin)),/AMBIGUOUS_TARGET/);
  await assert.rejects(a.call('lease_acquire',context(a.status,'https://other.invalid','other')),/ORIGIN_NOT_GRANTED/);
  assert.equal((await a.call('manager_targets',{host:'demo.invalid'})).total,2);
  assert.equal((await a.call('manager_targets',{host:'invalid'})).total,0);
  await m.alias('页面','one',origin);
  m.grant(b.status.session,'read','页面','同名');
  const list=await b.call('manager_targets');
  assert.equal(list.total,1);assert.equal(list.pages[0].tab,'one');
  assert.equal(JSON.stringify(list).includes('TEST_LINK_REDACT'),false);
  await assert.rejects(acquire(b,'two','read'),/TARGET_MISMATCH/);
  await assert.rejects(acquire(b),/READ_ONLY/);
  const l=await acquire(a);
  const s=await a.call('snapshot',address(l));
  await assert.rejects(b.call('click',locator(l,s,'记一次')),/STALE_LEASE/);
  await assert.rejects(a.call('snapshot',{...address(l),tab:'two'}),/TARGET_MISMATCH/);
  await assert.rejects(a.call('snapshot',{...address(l),origin:'https://other.invalid'}),/TARGET_MISMATCH/);
  m.revoke(a.status.session);
  await assert.rejects(a.call('click',locator(l,s,'记一次')),/USER_APPROVAL_REQUIRED/);
  assert.equal(c.get('one').count,0);
  m.removeAlias('页面');assert.equal((await b.call('status')).approved,false);
});

check('multiple MCP clients and the live verifier borrow one socket, no automatic approval or reconnect',async()=>{
  const actualConnect=c.connect.bind(c),actualStatus=c.status.bind(c);
  let opened=0,statusCalls=0;
  c.connect=async()=>{opened++;return actualConnect()};
  c.status=async()=>{statusCalls++;return actualStatus()};
  try{
    const [a,b]=await Promise.all([peer('甲'),peer('乙')]);
    for(const x of [a,b])await x.call('status');
    const borrowed=new FixtureChrome({urls:new Map()},c);
    assert.equal((await borrowed.status()).browser,'Simulated/1');
    borrowed.disconnect();
    assert.ok(c.connected());
    assert.equal(opened,0);assert.equal(statusCalls,0);
    const offline=new FakeChrome();
    await assert.rejects(runLive({existing:offline}),/EXISTING_CONNECTION_REQUIRED/);
    assert.equal(offline.connected(),false);
    assert.throws(()=>new FixtureChrome({urls:new Map()},offline),/EXISTING_CONNECTION_REQUIRED/);
    assert.equal(offline.connected(),false);
    report.sharedSocket={newConnectionsFromTwoPeers:opened,newBrowserStatusCalls:statusCalls,verifierDisconnectsOwner:false};
  }finally{c.connect=actualConnect;c.status=actualStatus}
});

check('an isolated verification service uses the owner transport end-to-end and leaves it connected',async()=>{
  const tmp=sandbox(),url=origin+'/borrow';
  const isolated=new FixtureChrome({urls:new Map([['one',url]])},c);
  let h,x;
  try{
    h=await host(tmp,isolated);
    x=await client(tmp);
    h.core.grant(x.status.session,'write',origin,'验收');
    const opened=await creation(h.core,x,url);
    const list=await x.call('manager_targets');
    assert.deepEqual(list.pages.map(p=>p.tab),[opened.tab]);
    await assert.rejects(acquire(x,'one'),/TAB_MISSING_OR_ORIGIN_CHANGED/);
    const l=await acquire(x,opened.tab);
    await act(x,l,'click','记一次');
    assert.equal(c.get(opened.tab).count,1);
    await act(x,l,'close_owned');
    assert.equal(await isolated.remaining(),0);
    assert.ok(c.get('one')&&c.get('two')&&c.get('other'));
  }finally{await x?.close();await h?.close();tmp.cleanup()}
  assert.ok(c.connected()&&m.browser);
});

check('manual demo recovery skips visible pages, lookalikes and all unrelated targets',async()=>{
  const src=readFileSync(new URL('./site.mjs',import.meta.url),'utf8').replace(/\r/g,'');
  const text='('+src.match(/function fixtureScript\(\)\{[\s\S]+?\n\}/)[0]+')()';
  const nonce='f'.repeat(48);
  for(const [key,hidden,valid] of [['one',true,true],['two',false,true],['link',true,false]]){
    const p=c.add('demo-'+key,'http://127.0.0.1:32569/'+'9'.repeat(48)+'/'+key);
    Object.assign(p.doc,{title:'CDPM demo '+key,hidden,
      scripts:[{nonce,textContent:valid?text:'different script'}],
      querySelector:()=>({nonce}),getElementById:id=>id==='fixture'?{dataset:{test:nonce}}:
        {innerText:({inc:'记一次',t1:'终端 1',t2:'终端 2'})[id]}});
  }
  assert.deepEqual(await recoverDemos(m),{found:3,closeRequested:1});
  assert.ok(!c.get('demo-one')&&c.get('demo-two')&&c.get('demo-link')&&c.get('other'));
  assert.equal(c.trace.filter(n=>n==='Target.closeTarget').length,1);
});

check('one-shot file authorization is tied to the exact file state and lease',async()=>{
  const a=await peer('甲'),file=join(box.base,'fixture.txt');
  const l=await acquire(a);
  try{
    writeFileSync(file,'fixture');
    await m.permitFile(a.status.session,'upload_file',file);
    writeFileSync(file,'changed fixture');
    await assert.rejects(act(a,l,'upload_file','选择文件',{path:file}),/FILE_CHANGED/);
    await m.permitFile(a.status.session,'upload_file',file);
    await release(a,l);
    const next=await acquire(a);
    await assert.rejects(act(a,next,'upload_file','选择文件',{path:file}),/FILE_NOT_AUTHORIZED/);
    assert.ok(!c.trace.includes('DOM.setFileInputFiles'));
  }finally{unlinkSync(file)}
});

check('60 contests through two independent MCP pipes, each with exactly one observed mutation',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('乙')]);
  report.competition=await contest(a,b,origin,'one',60,()=>c.get('one').count);
  assert.equal(report.competition.mutations,60);
});

check('MCP reinitialization forces a new connection with no inherited grants or refs',async()=>{
  const a=await peer('甲');
  const l=await acquire(a);
  const old=a.status.session;
  const snap=await a.call('snapshot',address(l));
  await a.reinitialize();
  const fresh=await a.call('status');
  assert.equal(fresh.approved,false);assert.notEqual(fresh.session,old);
  await until(()=>!m.sessions.has(old));
  await assert.rejects(a.call('click',locator(l,snap,'记一次')),/USER_APPROVAL_REQUIRED/);
  assert.equal(c.get('one').count,0);
});

check('a pending navigation is never mistaken for a reason to open a second tab',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('乙')]);
  const url=origin+'/loading';
  const {tab}=await creation(m,a,url);
  c.get(tab).url='about:blank';
  await assert.rejects(creation(m,b,url),/RECENT_OPEN_VERIFY_FIRST/);
  assert.equal(c.trace.filter(n=>n==='Target.createTarget').length,1);
  c.get(tab).url=url;
  assert.equal((await creation(m,b,url)).reused,true);
  c.add('dup',url);await assert.rejects(creation(m,b,url),/AMBIGUOUS_TARGET/);
  assert.equal(c.trace.filter(n=>n==='Target.createTarget').length,1);
});

check('unknown actions and invalid keyboard or file data do not even focus a hidden field',async()=>{
  const a=await peer('甲');
  const l=await acquire(a);
  await assert.rejects(act(a,l,'type_text','普通字段',{text:'bad\nsecond'}),/INVALID_SINGLE_LINE_TEXT/);
  await assert.rejects(act(a,l,'press','普通字段',{key:'Tab',modifiers:2}),/UNSUPPORTED_KEY_COMBINATION/);
  await assert.rejects(act(a,l,'upload_file','选择文件',{path:icon}),/FILE_NOT_AUTHORIZED/);
  await assert.rejects(act(a,l,'navigate',null,{url:'https://other.invalid/'}),/SAME_ORIGIN_REQUIRED/);
  await assert.rejects(act(a,l,'close_owned'),/NOT_OWNED/);
  assert.equal(c.get('one').focus,0);
  assert.ok(!c.trace.some(n=>n.startsWith('Emulation.')||n.startsWith('Input.')));
});

check('terminal writer plus read-only original creator: 24 mutators denied; reads cannot move focus or scroll',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('乙')]);
  const page=await creation(m,b,origin+'/fresh');
  const tab=page.tab;
  const x=await acquire(a,tab);
  await act(a,x,'lock_target');
  await act(a,x,'lock_target',term);
  const r=await acquire(b,tab,'read');
  const start=c.trace.length;
  report.deniedWrites=await denyWrites(b,r,origin+'/next');
  assert.equal((await act(b,r,'screenshot','记一次')).mode,'text');
  assert.ok((await act(b,r,'screenshot','记一次',{requireImage:true})).type==='image');
  await act(b,r,'lock_target',term);
  for(const op of ['terminal_read','terminal_text'])await act(b,r,op,term);
  assert.ok((await act(b,r,'terminal_wait',term,{text:'进度',timeoutMs:200})).matched);
  const seen=c.trace.slice(start);
  assert.ok(!seen.some(x=>/^(Emulation\.|Input\.|Page\.navigate|Page\.reload|DOM\.setFile|Target\.close|Target\.create)/.test(x)));
  const p=c.get(tab);
  assert.deepEqual([p.scroll,p.focus,p.domEvents,p.clicks,p.buffer],[0,0,0,0,'']);
  await act(a,x,'terminal_send',term,{text:'示例',submit:false});
  await act(a,x,'terminal_key',term,{key:'Enter'});
  assert.ok((await act(b,r,'terminal_text',term)).lines.includes('提交 示例'));
  assert.equal(p.emulated,false);
  const narrowed=await a.call('snapshot',address(x));
  assert.equal(narrowed.controls.length,1);assert.equal(narrowed.text,'');
  for(const name of ['reload','close_owned','back','forward']){
    await assert.rejects(act(a,x,name),/TERMINAL_LOCKED|TARGET_LOCKED/);
  }
  await assert.rejects(act(a,x,'click',term),/TERMINAL_LOCKED/);
  assert.equal((await a.call('unlock_target',address(x))).released,true);
  await assert.rejects(renew(a,x),/LEASE_RELEASED/);
  assert.equal(c.targets.has(tab),true);
});

check('every original mutating browser tool has a positive path with explicit scope and file permission',async()=>{
  const a=await peer('甲'),b=await peer('乙');
  const allowed=new Set();
  const go=async(x,name,label,args)=>{const out=await act(a,x,name,label,args);allowed.add(name);return out};
  await assert.rejects(a.call('open_background',{url:origin+'/fresh',permit:'fake'}),/CREATE_PERMIT_REQUIRED/);
  assert.throws(()=>m.permit(a.status.session,'open_background',origin+'/fresh?x=1'),/PLAIN_SAME_SITE/);
  m.permit(a.status.session,'self_test');
  const proof=await a.call('self_test',{permit:(await a.call('status')).permit.permit});
  assert.ok(proof.created&&proof.clicked&&proof.readBack&&proof.closed);allowed.add('self_test');
  const fresh=await creation(m,a,origin+'/fresh');allowed.add('open_background');
  const dup=await creation(m,b,origin+'/fresh');
  assert.equal(dup.reused,true);assert.equal(dup.owned,false);
  const wrong=await acquire(b,fresh.tab);
  await assert.rejects(act(b,wrong,'close_owned'),/NOT_OWNED/);
  await release(b,wrong);
  let l=await acquire(a,fresh.tab);
  m.permit(a.status.session,'open_link_background',origin+'/link');
  const link=await go(l,'open_link_background','静态链接',{permit:(await a.call('status')).permit.permit});
  assert.equal(link.owned,true);
  await go(l,'click','记一次');
  await go(l,'fill','普通字段',{text:'普通字段'});
  await go(l,'type_text','普通字段',{text:'测试'});
  await go(l,'press','普通字段',{key:'End'});
  await go(l,'select','选项',{text:'B'});
  for(const name of ['hover','mouse_click','right_click','double_click','reveal'])await go(l,name,'记一次');
  await go(l,'scroll','记一次',{dy:20});
  const to=(await a.call('snapshot',address(l))).controls.find(x=>x.label==='终点').ref;
  await go(l,'drag','记一次',{to});
  for(const [name,label] of [['upload_file','选择文件'],['jupyter_upload','示例文件']]){
    await assert.rejects(act(a,l,name,label,{path:icon}),/FILE_NOT_AUTHORIZED/);
    await assert.rejects(m.permitFile(a.status.session,name,'C:\\secrets\\credentials.txt'),/UNSUPPORTED_LOCAL_FILE/);
    await m.permitFile(a.status.session,name,icon);
    await go(l,name,label,{path:icon});
    await assert.rejects(act(a,l,name,label,{path:icon}),/FILE_NOT_AUTHORIZED/);
  }
  assert.equal(c.get(fresh.tab).drops,1);
  await act(a,l,'lock_target',term);
  await go(l,'terminal_send',term,{text:'演示中文',submit:true});
  await go(l,'terminal_key',term,{key:'ArrowLeft'});
  await release(a,l);
  for(const name of ['navigate','reload','back','forward','close_owned']){
    l=await acquire(a,fresh.tab);
    await go(l,name,null,name==='navigate'?{url:origin+'/next'}:{});
    await assert.rejects(renew(a,l),/DOCUMENT_CHANGED|TAB_CLOSED|TARGET_DETACHED/);
  }
  assert.equal(c.targets.has(fresh.tab),false);
  assert.deepEqual(allowed,new Set(allWrites));
  assert.ok(!c.trace.some(n=>/bringToFront|activateTarget|setWindowBounds|Browser\.close/.test(n)));
  report.allowedWrites=Array.from(allowed).sort();
});

check('fresh one-use handles, previous generation replay, active terminal ABA and node replacement fail closed',async()=>{
  const a=await peer('甲');
  const l=await acquire(a);
  const old=await a.call('snapshot',address(l));
  const fresh=await a.call('snapshot',address(l));
  await assert.rejects(a.call('click',locator(l,old,'记一次')),/STALE_SNAPSHOT_ID/);
  await a.call('click',locator(l,fresh,'记一次'));
  await assert.rejects(a.call('click',locator(l,fresh,'记一次')),/STALE_SNAPSHOT_ID/);
  const delayed=locator(l,await a.call('snapshot',address(l)),'记一次');
  await release(a,l);
  const later=await acquire(a);
  await assert.rejects(a.call('click',delayed),/LEASE_RELEASED/);
  await assert.rejects(renew(a,{...later,generation:l.generation}),/STALE_LEASE/);
  assert.equal((await release(a,l)).alreadyReleased,true);
  assert.equal((await renew(a,later)).generation,later.generation);
  await act(a,later,'lock_target',term);
  c.switchTerminal('one',2);c.switchTerminal('one',1);
  await assert.rejects(a.call('snapshot',address(later)),/TERMINAL_CHANGED/);
  await m.alias('视频终端','one',origin,'终端 1');
  const f=await peer('只看','read','视频终端');
  const scoped=await acquire(f,'one','read');
  assert.equal(scoped.lock,'terminal');
  assert.equal((await f.call('snapshot',address(scoped))).controls.length,1);
  c.get('one').terms[0].field.backend+=10000;
  await assert.rejects(renew(f,scoped),/TERMINAL_CHANGED/);
  await assert.rejects(acquire(f,'one','read'),/ALIAS_STALE/);
  assert.equal(c.get('one').count,1);
});

check('separate page has no head-of-line blocking; visible user tab rejects actions but permits passive reads',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('乙')]);
  report.parallel=await otherTab(m,a,b,origin,'one','two');
  const l=await acquire(a);
  c.get('one').visible=true;
  await assert.rejects(act(a,l,'click','记一次'),/USER_TAB_VISIBLE/);
  await act(a,l,'lock_target',term);
  await assert.rejects(act(a,l,'terminal_send',term,{text:'演示',submit:true}),/USER_TAB_VISIBLE/);
  assert.ok((await act(a,l,'terminal_text',term)).lines.length);
  assert.equal(c.get('one').focus,0);
  assert.deepEqual(c.get('one').fires,[0,0]);
});

check('terminal_wait yields between checks so the writer on the very same terminal can supply the output',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('乙','read')]);
  const l=await acquire(a),r=await acquire(b,'one','read');
  await act(a,l,'lock_target',term);await act(b,r,'lock_target',term);
  const wait=act(b,r,'terminal_wait',term,{text:'提交 示例成品',timeoutMs:3500});
  await until(()=>m.byId(b.status.session).lease.waiting);
  await act(a,l,'terminal_send',term,{text:'示例成品',submit:true});
  assert.equal((await wait).matched,true);
  assert.deepEqual(c.get('one').fires,[1,0]);
});

check('a second tab can commit while the first tab is awaiting a browser receipt',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('丙')]);
  const one=await acquire(a),two=await acquire(b,'two');
  const gate=c.pauseOnce((method,p)=>method==='Runtime.evaluate'&&p.expression.includes(')("click",'));
  const first=act(a,one,'click','记一次');
  await gate.waiting;
  const timer=setTimeout(gate.release,4000);
  try{
    await act(b,two,'click','记一次');
    assert.equal(c.get('two').count,1);
    assert.ok(m.byId(a.status.session).lease.transaction,'first tab must still be in-flight');
  }finally{clearTimeout(timer);gate.release();await first}
});

check('expiry while queued or validating prevents late dispatch, release of old handle cannot affect replacement',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('乙')]);
  const l=await acquire(a,'one','write',{ttlMs:800});
  const snap=await a.call('snapshot',address(l));
  const gate=c.pauseOnce(method=>method==='Page.getFrameTree');
  const late=assert.rejects(a.call('click',locator(l,snap,'记一次')),/LEASE_EXPIRED/);
  await gate.waiting;
  const next=acquire(b);
  await delay(900);
  gate.release();await late;
  const replacement=await next;
  assert.equal(c.get('one').count,0);
  assert.equal((await release(a,l)).alreadyReleased,true);
  await act(b,replacement,'click','记一次');
  assert.equal(c.get('one').count,1);
});

check('in-flight write remains serialized through revocation and unknown receipt; no new writer until review',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('乙')]);
  const l=await acquire(a);
  const snap=await a.call('snapshot',address(l));
  const gate=c.pauseOnce((method,p)=>method==='Runtime.evaluate'&&p.expression.includes(')("click",'));
  const actual=assert.rejects(a.call('click',locator(l,snap,'记一次')),/PENDING_REVIEW/);
  await gate.waiting;
  assert.equal(c.get('one').count,1);
  m.revoke(a.status.session);
  const hold=m.journal.pending()[0];
  assert.throws(()=>m.review(hold.id),/STILL_IN_FLIGHT/);
  let settled=false;
  const competitor=assert.rejects(acquire(b),/PENDING_REVIEW/).then(()=>{settled=true});
  await delay(180);
  assert.equal(settled,false);
  gate.release();
  await Promise.all([actual,competitor]);
  assert.equal(c.get('one').count,1);
  const r=await acquire(b,'one','read');
  assert.equal((await b.call('lease_list')).occupancy[0].last.receipt,'待核对');
  await release(b,r);
  m.review(hold.id);
  const recovered=await acquire(b);
  await act(b,recovered,'click','记一次');
  assert.equal(c.get('one').count,2);
});

check('TTL expires between text and Enter: no submit, no retry, no content in journal',async()=>{
  const a=await peer('甲');
  const l=await acquire(a,'one','write',{ttlMs:1100});
  await act(a,l,'lock_target',term);
  const gate=c.pauseOnce(method=>method==='Input.insertText');
  const sent=assert.rejects(act(a,l,'terminal_send',term,{text:'禁止记录的测试行',submit:true}),/PENDING_REVIEW/);
  await gate.waiting;
  await delay(1150);gate.release();await sent;
  assert.equal(c.get('one').emulated,false);
  assert.deepEqual(c.get('one').fires,[0,0]);
  assert.equal(c.trace.filter(n=>n==='Input.insertText').length,1);
  assert.equal(c.trace.filter(n=>n==='Input.dispatchKeyEvent').length,0);
  const holds=readdirSync(box.directory).filter(f=>f.startsWith('pending-'));
  assert.equal(holds.length,1);
  const data=readFileSync(join(box.directory,holds[0]),'utf8');
  assert.doesNotMatch(data,/禁止记录|TEST_LINK_REDACT|https|\.svg|cookie|secret|演示进度|甲/i);
  assert.deepEqual(Object.keys(JSON.parse(data)).sort(),['action','at','id','key','session']);
  m.review(m.journal.pending()[0].id);
});

check('client process crash frees lease; disconnect of a reader leaves writer and browser untouched',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('乙')]);
  const x=await acquire(a);
  await acquire(b,'one','read');
  const oldSession=b.status.session;
  await b.call('disconnect');
  await until(()=>!m.sessions.has(oldSession));
  b.status=await b.call('status');
  assert.notEqual(oldSession,b.status.session);assert.ok(!b.status.approved);
  m.grant(b.status.session,'write',origin,'乙');
  await renew(a,x);
  await a.kill();
  await until(()=>!m.sessions.has(a.status.session));
  await acquire(b);
  assert.equal(c.connected(),true);
  assert.ok(!c.trace.includes('Target.closeTarget'));
});

check('same-origin reload, origin change, closed tab, transport loss and Chrome reconnect fence old authorizations',async()=>{
  const a=await peer('甲');
  const x=await acquire(a);
  c.navigate('one',c.get('one').url,'reload');
  await assert.rejects(renew(a,x),/DOCUMENT_CHANGED/);
  const y=await acquire(a);
  c.navigate('one','https://other.invalid/new');
  await assert.rejects(renew(a,y),/DOCUMENT_CHANGED/);
  await assert.rejects(acquire(a),/ORIGIN_CHANGED/);
  const next=await acquire(a,'two');
  c.closeTab('two');
  await assert.rejects(renew(a,next),/TARGET_DETACHED/);
  c.add('two',origin+'/two');await m.alias('别名','two',origin);
  const z=await acquire(a,'two');
  c.disconnect();await m.connect();
  const current=await a.call('status');
  assert.notEqual(a.status.browser,current.browser);assert.equal(current.approved,false);
  await assert.rejects(renew(a,z),/USER_APPROVAL_REQUIRED/);
  m.grant(a.status.session,'write',origin,'甲');
  await assert.rejects(acquire(a,'two'),/STALE_BROWSER/);
  assert.equal(m.aliases.size,0);
  assert.equal(m.leases.size,0);
});

check('coordinator pipe killed during a write: fail closed across service restart, durable pending, manual review',async()=>{
  const [a,b]=await Promise.all([peer('甲'),peer('乙')]);
  const l=await acquire(a);
  const snap=await a.call('snapshot',address(l));
  const saved=locator(l,snap,'记一次');
  const gate=c.pauseOnce((method,p)=>method==='Runtime.evaluate'&&p.expression.includes(')("click",'));
  const unknown=assert.rejects(a.call('click',saved),/MANAGER_LOST_RECEIPT_UNKNOWN/);
  await gate.waiting;
  assert.equal(c.get('one').count,1);
  process.kill(server.relayPid);
  await server.exited;
  await unknown;
  await until(()=>m.stopped);
  gate.release();
  await until(()=>!m.lanes.size);
  await assert.rejects(b.call('click',saved),/MANAGER_OFFLINE|MANAGER_LOST/);
  await assert.rejects(a.call('status'),/MANAGER_UNAVAILABLE/);
  const prior=a.status.session;
  server=await host(box,c);m=server.core;
  a.status=await a.call('status');
  assert.notEqual(prior,a.status.session);assert.ok(!a.status.approved);
  await assert.rejects(a.call('click',saved),/USER_APPROVAL_REQUIRED/);
  m.grant(a.status.session,'write',origin,'甲');
  await assert.rejects(a.call('click',saved),/STALE_LEASE/);
  await assert.rejects(acquire(a),/PENDING_REVIEW/);
  const r=await acquire(a,'one','read');
  assert.ok((await a.call('snapshot',address(r))).text.includes('累计 1'));
  await release(a,r);
  const [p]=m.journal.pending();
  assert.ok(p&&!p.inFlight);
  assert.equal(p.action,'click');
  m.review(p.id);
  assert.equal(c.get('one').count,1);
  await acquire(a);
  report.recovery={unknownClicks:1,automaticRetries:0,manualReviewRequired:true,oldSessionRejected:true};
});

test('a torn pending record blocks startup instead of silently clearing it',()=>{
  const tmp=sandbox();
  mkdirSync(tmp.directory);
  const path=join(tmp.directory,'pending-'+'1'.repeat(64)+'.json');
  try{
    writeFileSync(path,'{"uncommitted":');
    assert.throws(()=>new Journal(tmp.directory),/JOURNAL_INVALID/);
  }finally{unlinkSync(path);tmp.cleanup()}
});

test('actual coordinator process killed after send: orphan pipe exits, restart preserves review and never retries',
  {timeout:35000},async()=>{
    const tmp=sandbox();
    const child=fork(new URL('./crash-worker.mjs',import.meta.url),[],{
      execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
    const exited=once(child,'exit');
    const timer=setTimeout(()=>child.kill(),19000);
    let a,restarted;
    try{
      const hello=once(child,'message');
      child.send({base:tmp.base,directory:tmp.directory,testSuffix:tmp.testSuffix});
      const [ready]=await hello;assert.equal(ready.event,'ready');
      a=await client(tmp);
      const approved=once(child,'message');
      child.send({event:'approve',session:a.status.session});
      assert.equal((await approved)[0].event,'approved');
      const l=await acquire(a);
      const applied=once(child,'message');
      const waiting=assert.rejects(act(a,l,'click','记一次'),/MANAGER_LOST_RECEIPT_UNKNOWN/);
      assert.deepEqual((await applied)[0],{event:'applied',count:1});
      child.kill();await exited;await waiting;
      await until(()=>{try{process.kill(ready.relayPid,0);return false}catch{return true}});
      await assert.rejects(a.call('status'),/MANAGER_UNAVAILABLE/);
      const browser=new FakeChrome();
      restarted=await host(tmp,browser);
      a.status=await a.call('status');
      restarted.core.grant(a.status.session,'write',origin,'重新授权');
      await assert.rejects(acquire(a),/PENDING_REVIEW/);
      assert.equal(browser.get('one').count,0);
      const held=restarted.core.journal.pending();
      assert.equal(held.length,1);
      restarted.core.review(held[0].id);
      await acquire(a);
      report.processCrash={actualManagerKilled:true,orphanPipeExited:true,durableFence:true};
    }finally{
      clearTimeout(timer);
      if(child.exitCode===null&&!child.killed)child.kill();
      await exited;await a?.close();await restarted?.close();tmp.cleanup();
    }
  });

// Explicit existing-browser mode only. Never launch a browser or change profiles.
import {strict as assert} from 'node:assert';
import {setTimeout as delay} from 'node:timers/promises';
import {site,FixtureChrome} from './site.mjs';
import {client,host,sandbox,act,address,locator,context,handle,until} from './harness.mjs';
import {creation,contest,otherTab,denyWrites,icon,timed} from './scenarios.mjs';
import {foreground} from './foreground.mjs';
import {code} from '../../plugins/chrome-live-cdp/server/manager/protocol.mjs';
import {makeService} from '../../plugins/chrome-live-cdp/server/tools.mjs';

const terminal='Terminal input';
function eq(a,b){assert.equal(a,b)}
export async function runLive({rounds=12,log=()=>{},benchmark=true,existing}={}){
  if(!existing?.connected())throw new Error('EXISTING_CONNECTION_REQUIRED');
  const report={kind:'authorized Chrome, loopback demo only',started:new Date().toISOString(),
    node:process.version,checks:[],pass:false};
  const stages=[];
  const stage=name=>{stages.push({at:Date.now(),name});report.stage=name;log('LIVE '+name)};
  const pass=(name,data=true)=>{report.checks.push({name,data});log('PASS '+name)};
  const box=sandbox(),f=await site(),c=new FixtureChrome(f,existing);
  const {origin,urls}=f;
  const sessions=new Set();
  let server,sample;
  async function peer(options){
    const x=await client(box,options);sessions.add(x);return x;
  }
  try{
    stage('复用控制台已授权连接，启动独立测试管道');
    const startup=performance.now();
    server=await host(box,c);
    report.startupMs=Math.round(performance.now()-startup);
    const m=server.core;
    report.chrome=server.connected.browser;
    const [a,b,d]=await Promise.all([peer(),peer(),peer()]);
    assert.equal(new Set([a.pid,b.pid,d.pid]).size,3);
    assert.equal(new Set([a.status.session,b.status.session,d.status.session]).size,3);
    report.tools=a.tools.length;
    eq(a.status.approved,false);
    await assert.rejects(a.call('tabs',{host:'127.0.0.1'}),/USER_APPROVAL_REQUIRED/);
    m.grant(a.status.session,'write',origin,'甲');
    m.grant(b.status.session,'write',origin,'乙');
    m.grant(d.status.session,'write',origin,'丙');
    sample=await foreground();
    stage('两个临时后台页、精确复用和歧义拒绝');
    const {tab:one}=await creation(m,a,urls.get('one'));
    await c.waitPage(one,'one');
    const {tab:two}=await creation(m,d,urls.get('two'));
    await c.waitPage(two,'two');
    const reused=await creation(m,b,urls.get('one'));
    eq(reused.tab,one);eq(reused.reused,true);eq(reused.owned,false);
    await assert.rejects(b.call('lease_acquire',context(b.status,origin,undefined)),/AMBIGUOUS_TARGET/);
    const targets=await a.call('manager_targets',{host:'127.0.0.1'});
    eq(targets.total,2);
    pass('精确复用不转移关闭权，两个候选不猜',{windowsReported:targets.pages.filter(p=>p.window).length});
    stage('两个独立 MCP 进程逐轮竞争写入');
    report.competition=await contest(a,b,origin,one,rounds,async()=>(await c.probe(one)).count);
    pass('每轮页面实际只增加一次',{rounds,mutations:report.competition.mutations});
    stage('跨页并行和旧控件');
    pass('丙在另一后台页独立写入',await otherTab(m,b,d,origin,one,two));
    const grab=(client,tab,mode='write',more={})=>client.call('lease_acquire',{...context(client.status,origin,tab,mode),...more});
    const release=(client,l)=>client.call('lease_release',handle(l));
    const first=await grab(a,one);
    const before=await a.call('snapshot',address(first));
    const fresh=await a.call('snapshot',address(first));
    await assert.rejects(a.call('click',locator(first,before,'记一次')),/STALE_SNAPSHOT_ID/);
    await c.probe(one,'clone');
    await assert.rejects(a.call('click',locator(first,fresh,'终点')),/STALE_SNAPSHOT/);
    await release(a,first);
    pass('过期快照和同名替换节点均被拒绝');
    stage('目标锁与所有写工具的只读负例');
    const l=await grab(b,one);
    await act(b,l,'lock_target',terminal);
    // A really owns the tab. Even that right cannot bypass B's terminal lock.
    const r=await grab(a,one,'read');
    const previous=await c.probe(one);
    const writeTrace=c.trace.length;
    report.deniedWrites=await denyWrites(a,r,urls.get('next'));
    assert.deepEqual(await c.probe(one),previous);
    assert.equal(c.trace.slice(writeTrace).filter(x=>!x.startsWith('Browser.')).length,0);
    pass('只读客户端含原创建者无法关闭、导航、输入和上传',{denied:report.deniedWrites.length});
    const shot=await act(a,r,'screenshot','记一次');
    eq(shot.mode,'text');
    await act(a,r,'lock_target',terminal);
    const pageRead=await act(a,r,'terminal_read',terminal);
    eq(pageRead.mode,'text');
    assert.ok((await act(a,r,'terminal_wait',terminal,{text:'演示进度',timeoutMs:1000})).matched);
    await act(a,r,'terminal_text',terminal);
    assert.deepEqual(await c.probe(one),previous);
    eq(c.trace.slice(writeTrace).filter(x=>/^(Emulation|Input)/.test(x)).length,0);
    pass('只读无焦点、滚动、隐式输入或可见性变化',{hidden:previous.hidden,extraEvents:0,focusEmulation:0});
    stage('后台中文输入、单独回车、一次提交和读回');
    const pre=await c.probe(one);
    const typed=await act(b,l,'terminal_send',terminal,{text:'测试乙',submit:false});
    eq(typed.submitted,false);
    const show=async()=> (await act(a,r,'terminal_text',terminal)).lines.join(' ');
    assert.ok((await show()).includes('测试乙'));
    await act(b,l,'terminal_key',terminal,{key:'Enter'});
    assert.ok((await show()).includes('提交 1 测试乙'));
    await act(b,l,'terminal_send',terminal,{text:'测试丙',submit:true});
    assert.ok((await show()).includes('提交 2 测试丙'));
    const post=await c.probe(one);
    assert.deepEqual(post.fires,[2,0]);eq(post.hidden,true);
    report.keyboard={beforeHidden:pre.hidden,afterHidden:post.hidden,submissions:post.fires,
      pageFocusEvents:post.focus-pre.focus,visibilityEvents:post.visibility-pre.visibility,
      afterDocumentFocus:post.focused,scrollDelta:post.y-pre.y};
    pass('后台提交两行，第二终端零输入',report.keyboard);
    stage('人工切换终端、切回、别名与旧代次');
    await c.probe(one,'roundtrip');
    await assert.rejects(b.call('snapshot',address(l)),/TERMINAL_CHANGED|TARGET_CHANGED/);
    await assert.rejects(a.call('snapshot',address(r)),/TERMINAL_CHANGED|TARGET_CHANGED/);
    await m.alias('视频终端',one,origin,'终端 1');
    await m.alias('评审页面',two,origin);
    const alias=await grab(a,undefined,'write',{alias:'视频终端'});
    eq(alias.tab,one);eq(alias.lock,'terminal');
    const snap=await a.call('snapshot',address(alias));
    eq(snap.controls.length,1);eq(snap.text,'');
    await c.probe(one,'flip');
    await assert.rejects(a.call('terminal_key',locator(alias,snap,terminal,{key:'Enter'})),/TERMINAL_CHANGED|TARGET_CHANGED/);
    await assert.rejects(a.call('lease_renew',handle(alias)),/TERMINAL_CHANGED|TARGET_CHANGED/);
    await c.probe(one,'restore');
    await assert.rejects(grab(a,one,'write',{alias:'视频终端'}),/ALIAS_STALE/);
    m.removeAlias('视频终端');
    pass('切换及切回均作废，旧终端别名不会自动转移');
    const exp=await grab(a,one,'write',{ttlMs:750});
    const delayed=locator(exp,await a.call('snapshot',address(exp)),'记一次');
    await delay(805);
    const replacement=await grab(a,one);
    await assert.rejects(a.call('click',delayed),/LEASE_EXPIRED|STALE_LEASE/);
    eq((await release(a,exp)).alreadyReleased,true);
    const renewed=await a.call('lease_renew',{...handle(replacement),ttlMs:80000});
    eq(renewed.generation,replacement.generation);assert.ok(renewed.remainingMs>70000);
    await release(a,replacement);
    pass('超时、续期、迟到指令、重复释放');
    stage('本地文件选择、导航、刷新、前进、后退');
    let nav=await grab(a,one);
    await assert.rejects(act(a,nav,'upload_file','选择文件',{path:icon}),/FILE_NOT_AUTHORIZED/);
    await m.permitFile(a.status.session,'upload_file',icon);
    await act(a,nav,'upload_file','选择文件',{path:icon});
    assert.ok((await a.call('snapshot',address(nav))).text.includes('本地选择 1'));
    await assert.rejects(act(a,nav,'upload_file','选择文件',{path:icon}),/FILE_NOT_AUTHORIZED/);
    pass('仅选取获批的演示图标一次，测试页无上传接口');
    for(const [name,key] of [['navigate','next'],['reload','next'],['back','one'],['forward','next']]){
      const action=name==='navigate'?{url:urls.get(key)}:{};
      await act(a,nav,name,null,action);
      await assert.rejects(a.call('snapshot',address(nav)),/DOCUMENT_CHANGED|TARGET_DETACHED|TAB_CLOSED/);
      await delay(240);
      await c.waitPage(one,key);
      nav=await grab(a,one);
    }
    await c.probe(one,'route');
    await assert.rejects(a.call('lease_renew',handle(nav)),/DOCUMENT_CHANGED/);
    pass('同源导航、刷新、前进、后退、同地址 pushState 均作废旧租约');
    stage('持有者进程退出与重新申请');
    const dying=await grab(b,one);
    await assert.rejects(act(b,dying,'close_owned'),/NOT_OWNED/);
    await b.kill();
    await until(()=>!m.sessions.has(b.status.session));
    const afterCrash=await grab(a,one);
    await release(a,afterCrash);
    pass('持有者进程被终止后可重新申请，未关闭用户页');
    if(benchmark){
      stage('同一已授权连接测量单人与管理模式耗时');
      // Reuse this one authorized WebSocket. A second debugger authorization can
      // itself cause a browser-owned consent window. No extra browser connections.
      const single=makeService(c);
      const raw={tab:one,origin};
      // Direct original executor, with no simultaneous managed lease on this tab.
      const baseline=async()=>{
        const snap=await single.call('snapshot',raw);
        const button=snap.controls.find(x=>x.label==='记一次');
        assert.ok(snap.background&&snap.title==='CDPM demo next'&&button);
        await single.call('click',{...raw,ref:button.ref});
      };
      await baseline();
      const direct=await timed(10,baseline);
      single.clearRefs();
      const measured=await grab(a,one);
      const internal={call:async(name,args)=>{
        const s=m.byId(a.status.session);
        const {value,ticket}=await m.call(s,name,args);
        if(ticket)m.confirm(s,ticket);
        return value;
      }};
      const coordinated=await timed(10,()=>act(internal,measured,'click','记一次'));
      const pair=()=>act(a,measured,'click','记一次');
      await pair();
      const managed=await timed(10,pair);
      await release(a,measured);
      const leaseRoundtrip=await timed(8,async()=>{const x=await grab(a,one);await release(a,x)});
      report.benchmark={operation:'snapshot + click',direct,coordinated,managed,leaseRoundtrip,
        controllerMedianAddedMs:Number((coordinated.p50Ms-direct.p50Ms).toFixed(2)),
        medianAddedMs:Number((managed.p50Ms-direct.p50Ms).toFixed(2))};
      pass('同一标签页的单人执行器、管理内核及完整 stdio 路径',report.benchmark);
    }
    stage('核对并只关闭两张自建页');
    for(const [owner,id] of [[a,one],[d,two]]){
      const owned=await grab(owner,id);
      const close=await act(owner,owned,'close_owned');
      eq(close.closeRequested,true);
      await until(async()=>!(await c.pages()).some(t=>t.targetId===id));
      await assert.rejects(owner.call('snapshot',address(owned)),/TAB_CLOSED|TARGET_DETACHED|DOCUMENT_CHANGED/);
    }
    eq((await c.pages()).length,0);
    report.foreground=await sample();sample=undefined;
    eq(report.foreground.toChrome,0);
    eq(m.journal.pending().length,0);
    pass('未发现 Chrome 切入前台，两张自建页均关闭',report.foreground);
    report.pass=true;
    delete report.stage;
  }catch(e){
    report.error=e.code==='ERR_ASSERTION'?'ASSERTION_FAILED':code(e);
    if(e.actual instanceof Error)report.actual=code(e.actual);
    if(process.env.CDPM_TEST_TRACE==='1'&&e.actual instanceof Error)console.error('actual',code(e.actual));
    if(process.env.CDPM_TEST_TRACE==='1')console.error(String(e.stack).split('\n').filter(s=>s.includes('test/manager/')).join('\n'));
  }finally{
    try{
      if(sample)report.foreground=await sample();
      report.extraFixtureCleanups=await c.clean();
    }catch(e){report.pass=false;report.cleanupError=code(e)}
    report.remainingTestTabs=await c.remaining().catch(()=>null);
    if(report.remainingTestTabs!==0)report.pass=false;
    for(const x of sessions)await x.close();
    await server?.close();await f.close();box.cleanup();
  }
  if(report.foreground)for(const e of report.foreground.events){
    e.stage=stages.findLast(s=>s.at<=e.at)?.name;
    delete e.at;
  }
  report.finished=new Date().toISOString();
  return report;
}

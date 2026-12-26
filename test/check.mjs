import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {spawnSync} from 'node:child_process';
import {endpointFromRecord,proof} from '../plugins/chrome-live-cdp/server/chrome.mjs';
import {makeService,validate,tools} from '../plugins/chrome-live-cdp/server/tools.mjs';

function fixture(){
  const state={targets:[{type:'page',title:'Test page',targetId:'user',url:'https://test.invalid/page?sensitive=abc'},
    {type:'page',title:'Settings',targetId:'internal',url:'chrome://settings/'}],log:[]};
  const element={localName:'button',id:'try',innerText:'Try',getAttribute(){return null},getClientRects(){return [1]},
    closest(){return null},matches(){return false},click(){state.clicked=(state.clicked||0)+1}};
  state.element=element;
  const mock={
    connected(){return true},connect(){},disconnect(){},
    status(){return {connected:true,browser:'Mock/1',pages:state.targets.length}},
    pages(){return state.targets},
    call(method,args){
      state.log.push([method,args]);
      if(method==='Target.createTarget'){
        assert.equal(args.background,true);
        state.targets.push({type:'page',title:'',targetId:'new',url:args.url});
        return {targetId:'new'};
      }
      if(method==='Target.getTargetInfo')return {targetInfo:state.targets.find(t=>t.targetId===args.targetId)};
      if(method==='Target.closeTarget'){
        assert.equal(args.targetId,'new');
        state.targets=state.targets.filter(t=>t.targetId!==args.targetId);return {success:true};
      }
      throw new Error('unhandled '+method)
    },
    async session(id,fn){
      const item=state.targets.find(t=>t.targetId===id);
      const location=new URL(item.url);
      const doc={title:'Example',createElement(){return {click(){this.onclick()}}},
        body:{children:[],append(e){this.children.push(e)}},querySelector(){return this.body.children[0]},
        querySelectorAll(){return [element]},createTreeWalker(){return {nextNode(){return null}}}};
      class HTMLInputElement {set value(v){this.valueState=v}get value(){return this.valueState}}
      if(element.localName==='input')Object.setPrototypeOf(element,HTMLInputElement.prototype);
      const context={document:doc,location,innerWidth:1024,innerHeight:768,scrollX:0,scrollY:0,performance:{timeOrigin:1},getComputedStyle(){return {visibility:'visible'}},
        NodeFilter:{SHOW_TEXT:4},HTMLTextAreaElement:class{},HTMLInputElement,HTMLAnchorElement:class{},Event:class{}};
      return fn((method,args)=>{
        if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'f'}}};
        if(method==='Page.createIsolatedWorld')return {executionContextId:3};
        assert.equal(method,'Runtime.evaluate');
        if(state.fail)throw new Error('fixture failure');
        return {result:{value:runInNewContext(args.expression,context,{timeout:1500})}};
      });
    }
  };
  return {state,mock,app:makeService(mock)};
}
const addr={tab:'user',origin:'https://test.invalid'};
test('target lock excludes other pages and does not permit new ones',async()=>{
  const {app}=fixture();
  await app.call('snapshot',addr);
  assert.equal((await app.call('lock_target',addr)).lock,'tab');
  await assert.rejects(app.call('open_background',{url:'https://test.invalid/'}),/LOCKED/);
  await assert.rejects(app.call('snapshot',{...addr,tab:'second'}),/LOCKED/);
  await assert.rejects(app.call('unlock_target',{...addr,tab:'second'}),/MISMATCH/);
  assert.equal((await app.call('unlock_target',addr)).lock,'none');
  await assert.rejects(app.call('click',{...addr,ref:1}),/FRESH/);
});
test('a hidden tab reports only the requested control and never claims an image',async()=>{
  const {state,app}=fixture();
  state.element.getBoundingClientRect=()=>({left:0,top:0,right:100,bottom:30});
  await app.call('snapshot',addr);
  const result=await app.call('screenshot',{...addr,ref:1});
  assert.equal(result.mode,'text');
  assert.equal(result.control.label,'Try');
  assert.ok(!result.image&&!result.identities&&!result.text);
  assert.equal(state.log.length,0);
});
test('filtered controls do not authorize invisible refs',async()=>{
  const {app}=fixture();
  assert.equal((await app.call('find_controls',{...addr,text:'try'})).matches,1);
  assert.equal((await app.call('find_controls',{...addr,text:'try',exact:true})).matches,0);
  await assert.rejects(app.call('click',{...addr,ref:1}),/FRESH/);
  assert.equal((await app.call('find_controls',{...addr,text:'Try',exact:true})).matches,1);
  assert.equal((await app.call('click',{...addr,ref:1})).dispatched,'click');
});
test('terminal edits require a terminal lock and explicit submit',async()=>{
  const {app}=fixture();
  await app.call('snapshot',addr);
  await assert.rejects(app.call('terminal_send',{...addr,ref:1,text:'demo'}),/MISSING_SUBMIT/);
  await assert.rejects(app.call('terminal_send',{...addr,ref:1,text:'demo',submit:'false'}),/INVALID_ARGUMENT/);
  await assert.rejects(app.call('terminal_send',{...addr,ref:1,text:'demo',submit:false}),/LOCK_TERMINAL_FIRST/);
  await app.call('snapshot',addr);
  await assert.rejects(app.call('lock_target',{...addr,ref:1}),/TERMINAL_REQUIRED/);
});
test('discovery is loopback only',()=>{
  assert.equal(endpointFromRecord('16101\r\n/devtools/browser/test-one'),'ws://127.0.0.1:16101/devtools/browser/test-one');
  for(const record of ['0\n/devtools/browser','65536\n/devtools/browser','123\n//elsewhere/','9222\n/devtools/browser/x?url=a','1\n/devtools/page/h'])assert.throws(()=>endpointFromRecord(record));
});
test('no generic javascript, CDP, file or shell dispatch',()=>{
  for(const name of ['activate','evaluate','exec','get_cookies','__proto__'])assert.throws(()=>validate(name,{}));
  assert.throws(()=>validate('status',{method:'Browser.close'}));
  assert.throws(()=>validate('click',{...addr,ref:0}));
  assert.equal(new Set(tools.map(t=>t.name)).size,tools.length);
  for(const n of ['terminal_send','terminal_read','lock_target','hover','press','screenshot','select'])assert.ok(tools.some(t=>t.name===n));
});
test('self-test creates, clicks, verifies and closes an owned blank target',async()=>{
  const {state,mock}=fixture(); const out=await proof(mock);
  assert.ok(out.readBack&&out.closed&&out.clicked);assert.equal(state.targets.length,2);
  assert.equal(state.log[0][1].url,'about:blank');
});
test('self-test failure still cleans temporary tab',async()=>{
  const {state,mock}=fixture();state.fail=true;
  await assert.rejects(proof(mock),/fixture failure/);assert.equal(state.targets.length,2);
});
test('filtered inventory omits queries and internal pages',async()=>{
  const {app}=fixture();const x=await app.call('tabs',{host:'test.invalid'});
  assert.equal(x.total,1);assert.ok(!JSON.stringify(x).includes('sensitive'));
  assert.equal((await app.call('tabs',{host:'other.invalid'})).total,0);
});
test('snapshot then single-use click',async()=>{
  const {app,state}=fixture();
  await assert.rejects(app.call('click',{...addr,ref:1}),/FRESH/);
  const x=await app.call('snapshot',addr);
  assert.equal(x.controls[0].label,'Try');assert.ok(!x.identities);
  await app.call('click',{...addr,ref:1});assert.equal(state.clicked,1);
  await assert.rejects(app.call('click',{...addr,ref:1}),/FRESH/);
});
test('navigation and changed controls invalidate clicks',async()=>{
  const {app,state}=fixture();await app.call('snapshot',addr);
  state.element.innerText='Different';await assert.rejects(app.call('click',{...addr,ref:1}),/STALE/);
  await app.call('snapshot',addr);state.targets[0].url='https://test.invalid/different';
  await assert.rejects(app.call('click',{...addr,ref:1}),/FRESH/);
  state.targets[0].url='https://elsewhere.invalid';await assert.rejects(app.call('snapshot',addr),/ORIGIN/);
  assert.ok(!state.clicked);
});
test('fill treats text as data, does not return its value',async()=>{
  const {app,state}=fixture();Object.assign(state.element,{localName:'input',type:'text',dispatchEvent(){}});
  await app.call('snapshot',addr);
  const text='hello "); (throw 123) //';const r=await app.call('fill',{...addr,ref:1,text});
  assert.equal(r.matches,true);assert.equal(state.element.valueState,text);assert.ok(!JSON.stringify(r).includes('hello'));
});
test('deny non-web URLs, embedded credentials and closing preexisting tabs',async()=>{
  const {app}=fixture();
  for(const url of ['chrome://version','file:///tmp','javascript:alert(1)','https://x:y@example.org'])await assert.rejects(app.call('open_background',{url}),/INVALID_URL/);
  await assert.rejects(app.call('close_owned',addr),/NOT_OWNED/);
  const opened=await app.call('open_background',{url:'https://test.invalid/new'});
  const x=await app.call('close_owned',{...addr,tab:opened.tab});assert.ok(x.closeRequested);
});
test('MCP framing, ping, invalid requests and discovery without touching Chrome',()=>{
  const input=['{invalid',...['initialize','notifications/initialized','tools/list','ping','tools/call','bad-method'].map((method,i)=>JSON.stringify({jsonrpc:'2.0',method,id:i===1?undefined:i+1,params:{name:'evaluate'}}))].join('\n')+'\n';
  const r=spawnSync(process.execPath,['plugins/chrome-live-cdp/server/main.mjs'],{input,encoding:'utf8',timeout:15000});
  assert.equal(r.status,0);const msgs=r.stdout.trim().split('\n').map(x=>JSON.parse(x));
  assert.equal(msgs.length,6);assert.equal(msgs[0].error.code,-32700);assert.equal(msgs[2].result.tools.length,tools.length);
  assert.equal(msgs[4].result.isError,true);assert.equal(msgs[5].error.code,-32601);
});

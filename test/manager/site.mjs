import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {Chrome} from '../../plugins/chrome-live-cdp/server/chrome.mjs';
import {until} from './harness.mjs';
const nonce=()=>randomBytes(24).toString('hex');

function documentFor(mark,route,key){
  const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>CDPM demo '+key+'</title>'+
    '<meta id="fixture" data-test="'+mark+'">'+
    '<style nonce="'+mark+'">'+
    'body{font:16px/1.4 system-ui;margin:16px;color:#21445c}button,input,select{font:inherit} .xterm{position:relative;height:130px;padding:10px;background:#223246;color:#fff}.xterm-helper-textarea{position:absolute;left:4px;top:4px;width:2px;height:2px;opacity:.01}.xterm-screen{white-space:pre-wrap}.jp-DirListing{border:1px solid blue;width:230px;height:70px}#bottom{margin-top:120vh}'+
    '</style><body><div>本机测试，无命令执行和网络提交</div>'+
    '<div role="tablist"><button role="tab" id="t1" aria-controls="p1" aria-selected="true">终端 1</button>'+
    '<button role="tab" id="t2" aria-controls="p2" aria-selected="false">终端 2</button></div>'+
    [1,2].map(i=>'<div class="jp-Terminal" id="p'+i+'" aria-labelledby="t'+i+'" '+(i===2?'hidden':'')+'>'+
      '<div class="xterm"><div class="xterm-screen"><div class="xterm-rows"><div>演示进度 40%</div><div id="r'+i+'"></div><div id="buf'+i+'"></div></div></div>'+
      '<textarea class="xterm-helper-textarea" id="term'+i+'" aria-label="Terminal input" autocomplete="off"></textarea></div></div>').join('')+
    '<button id="inc">记一次</button> <span id="count">累计 0</span> <button id="dest">终点</button>'+
    '<input type="text" aria-label="普通字段" id="field" autocomplete="off"><span id="value"></span>'+
    '<select aria-label="选项"><option>A</option><option>B</option></select>'+
    '<a href="'+route+'link">静态链接</a>'+
    '<input type="file" id="upload" aria-label="选择文件"><span id="result"></span>'+
    '<div class="jp-DirListing"><div class="jp-DirListing-item">示例文件</div></div>'+
    '<button id="bottom">下方按钮</button>'+
    '<script nonce="'+mark+'">('+fixtureScript.toString()+')()</script></body></html>';
  return Buffer.from(html,'utf8');
}

// An isolated static page. Counters, textareas and buttons only. No shell, no upload handler.
function fixtureScript(){
  const el=id=>document.getElementById(id);
  const state=window.demo={visibility:0,focus:0,blur:0,focusin:0,input:0,keys:0,scroll:0,count:0,
    fires:[0,0],drops:0,clicks:0};
  document.addEventListener('visibilitychange',()=>state.visibility++);
  for(const e of ['focus','blur','scroll'])window.addEventListener(e,()=>state[e]++);
  for(const e of ['focusin','input'])document.addEventListener(e,()=>state[e]++);
  document.addEventListener('keydown',()=>state.keys++);
  document.addEventListener('contextmenu',e=>e.preventDefault());
  document.addEventListener('click',()=>state.clicks++);
  for(const i of [1,2]){
    el('t'+i).onclick=()=>{
      for(const j of [1,2]){
        el('p'+j).hidden=i!==j;
        el('t'+j).setAttribute('aria-selected',String(i===j));
      }
    };
    const input=el('term'+i),buffer=el('buf'+i),row=el('r'+i);
    input.oninput=()=>{buffer.textContent+=input.value;input.value=''};
    input.onkeydown=e=>{
      if(e.key==='Enter'&&!e.isComposing){
        e.preventDefault();state.fires[i-1]++;
        row.textContent='提交 '+state.fires[i-1]+' '+buffer.textContent;
        buffer.textContent='';
      }
    };
  }
  el('inc').onclick=()=>{el('count').textContent='累计 '+(++state.count)};
  el('field').oninput=()=>{el('value').textContent=el('field').value};
  el('upload').onchange=()=>{el('result').textContent='本地选择 '+el('upload').files.length};
  const area=document.querySelector('.jp-DirListing');
  area.ondragenter=area.ondragover=e=>e.preventDefault();
  area.ondrop=e=>{e.preventDefault();state.drops++};
}

export async function site(){
  const mark=nonce(),route='/'+nonce()+'/';
  const urls=new Map();
  const server=createServer((req,res)=>{
    const key=req.url?.slice(route.length);
    if(req.headers.host!=='127.0.0.1:'+server.address().port||req.method!=='GET'||
        !req.url?.startsWith(route)||!urls.has(key)){
      res.writeHead(404,{'Cache-Control':'no-store'});res.end();return;
    }
    const html=documentFor(mark,route,key);
    res.writeHead(200,{'Cache-Control':'no-store','Content-Type':'text/html; charset=utf-8',
      'Content-Length':html.length,'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+mark+"'; style-src 'nonce-"+mark+
        "'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
    res.end(html);
  });
  await new Promise((ok,bad)=>{server.once('error',bad);server.listen(0,'127.0.0.1',ok)});
  const origin='http://127.0.0.1:'+server.address().port;
  for(const k of ['one','two','next','link'])urls.set(k,origin+route+k);
  return {origin,urls,mark,async close(){await new Promise(ok=>{server.close(ok);server.closeAllConnections()})}};
}

// Manual recovery for *this suite's* interrupted demos only. Not an MCP tool.
// Match the opaque local route, page title, independent nonce, full original
// fixture script, a hidden tab and no lease. No real page content is returned.
function isDemo(url,source){
  const mark=document.getElementById('fixture')?.dataset.test;
  const script=document.scripts[0];
  return location.href===url&&document.hidden&&/^[a-f0-9]{48}$/.test(mark)&&
    document.scripts.length===1&&script.nonce===mark&&document.querySelector('style')?.nonce===mark&&
    script.textContent.replace(/\r/g,'')===source&&document.getElementById('inc')?.innerText==='记一次'&&
    document.getElementById('t1')?.innerText==='终端 1'&&document.getElementById('t2')?.innerText==='终端 2';
}
export async function recoverDemos(m){
  m.connected();
  const browser=m.browser,chrome=m.chrome;
  const pattern=/^http:\/\/127\.0\.0\.1:\d{1,5}\/[0-9a-f]{48}\/(one|two|link|next)$/;
  const candidates=(await chrome.pages()).filter(t=>{
    const match=t.url.match(pattern);
    return match&&t.title==='CDPM demo '+match[1];
  });
  const source='('+fixtureScript.toString().replace(/\r/g,'')+')()';
  let closed=0;
  for(const t of candidates)await m.serial(t.targetId,async()=>{
    m.connected(browser);
    if(m.journal.blocked(t.targetId)||Array.from(m.leases).some(l=>l.watch.tab===t.targetId))return;
    if(Array.from(m.sessions.values()).some(s=>s.owned.has(t.targetId)))return;
    const {targetInfo:current}=await chrome.call('Target.getTargetInfo',{targetId:t.targetId});
    if(current?.url!==t.url||current.title!==t.title||current.type!=='page')return;
    await chrome.session(t.targetId,async send=>{
      const {frameTree:{frame}}=await send('Page.getFrameTree');
      if(frame.url!==t.url)return;
      const {executionContextId}=await send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'cdpm-test-recovery'});
      const expression='('+isDemo.toString()+')('+JSON.stringify(t.url)+','+JSON.stringify(source)+')';
      const r=await send('Runtime.evaluate',{contextId:executionContextId,expression,returnByValue:true});
      if(r.exceptionDetails||r.result?.value!==true)return;
      m.connected(browser);
      const result=await chrome.call('Target.closeTarget',{targetId:t.targetId});
      if(result.success)closed++;
    });
  });
  return {found:candidates.length,closeRequested:closed};
}

// Defense in depth: the live suite can see and attach only to targets it created
// at the random test origin. The only direct probes run against the fixture marker.
export class FixtureChrome extends Chrome {
  constructor(fixture,existing){
    super();
    if(!existing?.connected())throw new Error('EXISTING_CONNECTION_REQUIRED');
    this.existing=existing;
    this.fixture=fixture;
    this.allowed=new Set(fixture.urls.values());
    this.owned=new Set();
    this.trace=[];
  }
  // Borrow the console's already-approved socket. A failed test cannot create a
  // new debugging connection and finishing the test cannot disconnect the user.
  connected(){return this.existing.connected()}
  async connect(){if(!this.connected())throw new Error('EXISTING_CONNECTION_REQUIRED')}
  disconnect(){}
  observe(fn){return this.existing.observe(fn)}
  // Before the first fixture exists, ask the owner only for a boolean. Keep pages() scoped to fixtures.
  async hasPageWindow(){return this.existing.hasPageWindow()}
  async status(){
    await this.connect();
    const {product}=await this.call('Browser.getVersion');
    return {connected:true,browser:product,pages:(await this.pages()).length};
  }
  async pages(){
    const p=await super.pages();
    return p.filter(t=>this.owned.has(t.targetId)&&this.allowed.has(t.url));
  }
  async call(method,p={},sid){
    if(['Target.activateTarget','Page.bringToFront','Browser.setWindowBounds','Browser.close',
        'Page.setWebLifecycleState','Target.createBrowserContext'].includes(method))
      throw new Error('LIVE_FOREGROUND_METHOD_DENIED');
    if(method==='Target.createTarget'){
      if(!this.allowed.has(p.url)||p.background!==true||p.newWindow)throw new Error('LIVE_NEW_TARGET_DENIED');
      const r=await this.existing.call(method,p,sid);
      this.owned.add(r.targetId);
      this.trace.push(method);
      return r;
    }
    if(p.targetId&&!this.owned.has(p.targetId))throw new Error('LIVE_FOREIGN_ID_DENIED');
    if(['Target.attachToTarget','Target.closeTarget'].includes(method)){
      const {targetInfo:t}=await this.existing.call('Target.getTargetInfo',{targetId:p.targetId});
      if(t.targetId!==p.targetId||!this.allowed.has(t.url)||t.type!=='page')throw new Error('LIVE_PAGE_CHANGED');
    }
    if(method==='Page.navigate'&&!this.allowed.has(p.url))throw new Error('LIVE_NAVIGATION_DENIED');
    if(method.startsWith('Input.')||method.startsWith('Emulation.')||method.startsWith('Browser.')||
       ['Page.reload','Page.navigate','Target.closeTarget','Page.navigateToHistoryEntry','DOM.setFileInputFiles'].includes(method))
      this.trace.push(method+(method==='Emulation.setFocusEmulationEnabled'?':'+p.enabled:''));
    return this.existing.call(method,p,sid);
  }
  async probe(tab,kind='counters'){
    const t=(await this.pages()).find(t=>t.targetId===tab);
    if(!t)throw new Error('DEMO_PAGE_MISSING');
    const op={
      counters:'({...window.demo,hidden:document.hidden,focused:document.hasFocus(),active:document.activeElement?.id||"",y:scrollY})',
      flip:'(document.getElementById("t2").click(),true)',
      roundtrip:'(document.getElementById("t2").click(),document.getElementById("t1").click(),true)',
      clone:'((e)=>{e.replaceWith(e.cloneNode(true));return true})(document.getElementById("dest"))',
      restore:'(document.getElementById("t1").click(),true)',
      route:'(history.pushState({}, "",location.pathname),true)'
    }[kind];
    if(!op)throw new Error('UNKNOWN_FIXTURE_OPERATION');
    return this.session(tab,async send=>{
      const expr='location.href==='+JSON.stringify(t.url)+'&&document.getElementById("fixture")?.dataset.test==='+
        JSON.stringify(this.fixture.mark)+'&&!!window.demo&&('+op+')';
      const {result}=await send('Runtime.evaluate',{expression:expr,returnByValue:true});
      if(!result?.value)throw new Error('FIXTURE_MARKER_CHANGED');
      return result.value;
    });
  }
  async waitPage(tab,key){
    return until(async()=>{
      const t=(await this.pages()).find(p=>p.targetId===tab);
      if(t?.title!=='CDPM demo '+key||t.url!==this.fixture.urls.get(key))return false;
      try{return (await this.probe(tab)).hidden}catch{return false}
    },10000);
  }
  async clean(){
    if(!this.connected()&&this.owned.size)throw new Error('CANNOT_CHECK_CLEANUP');
    if(!this.connected())return 0;
    const open=(await super.pages()).filter(t=>this.owned.has(t.targetId));
    let keep;
    for(const t of open){
      if(!this.allowed.has(t.url)){keep='FIXTURE_CHANGED_RETAINED';continue}
      try{
        // Never close a tab in front of the user. Still clean other hidden
        // fixtures if the user has chosen to look at one of the test pages.
        await until(async()=>!!(await this.probe(t.targetId)).hidden,8000);
        await this.call('Target.closeTarget',{targetId:t.targetId});
      }catch{keep='VISIBLE_OR_CHANGED_FIXTURE_RETAINED'}
    }
    if(keep)throw new Error(keep);
    await until(async()=>!(await super.pages()).some(t=>this.owned.has(t.targetId)));
    return open.length;
  }
  async remaining(){
    if(!this.owned.size)return 0;
    if(!this.connected())return null;
    return (await super.pages()).filter(t=>this.owned.has(t.targetId)).length;
  }
}

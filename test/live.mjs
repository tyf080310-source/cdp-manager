// Exercise the actual MCP stdio server against a disposable local demo, never a live shell.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {strict as assert} from 'node:assert';
import {fixture} from './fixture.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
const root=dirname(dirname(fileURLToPath(import.meta.url)));
export async function connect(folder=join(root,'plugins/chrome-live-cdp')){
  const child=spawn(process.execPath,[join(folder,'server/main.mjs')],{cwd:folder,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  let id=0;
  const write=msg=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
  async function send(method,params){
    write({id:++id,method,params});
    const {value,done}=await lines.next();
    if(done)throw new Error('MCP_SERVER_EXITED');
    const reply=JSON.parse(value);
    if(reply.id!==id||reply.error)throw new Error('MCP_PROTOCOL_ERROR');
    if(reply.result?.isError)throw new Error(reply.result.content[0].text);
    return reply.result;
  }
  const call=async(name,params={})=>{
    const r=await send('tools/call',{name,arguments:params});
    const block=r.content[0];
    return block.type==='image'?block:JSON.parse(block.text);
  };
  try{
    const info=await send('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'local-chrome-verifier',version:'1.1.0'}});
    assert.equal(info.serverInfo.name,'chrome-live-cdp');
    assert.equal(info.serverInfo.version,'1.3.0');
    write({method:'notifications/initialized'});
    const {tools}=await send('tools/list',{});
    const status=await call('status');
    console.log('Chrome Live CDP',info.serverInfo.version,tools.length,'tools',status.browser,'connected',status.connected);
    return {call,close:async()=>{try{await call('disconnect')}finally{child.stdin.end()}}};
  }catch(err){child.stdin.end();throw err}
}
export async function testPage(call){
  const f=await fixture();
  let addr,locked=false,created;
  try{
    created=await call('open_background',{url:f.url});
    for(let i=0;i<30;i++){
      const page=(await call('tabs',{host:'127.0.0.1'})).pages.find(p=>p.tab===created.tab&&p.origin===created.requestedOrigin);
      if(page&&page.title.includes('JupyterLab')){addr={tab:page.tab,origin:page.origin};break}
      await sleep(100);
    }
    assert.ok(addr);
    await sleep(500);
    const snapshot=()=>call('snapshot',addr);
    const act=async(name,label,extra={})=>{
      const s=await snapshot();
      const items=s.controls.filter(c=>c.label===label);
      assert.equal(items.length,1,'Expected unique control '+label);
      return call(name,{...addr,ref:items[0].ref,...extra});
    };
    const found=await call('find_controls',{...addr,text:'Terminal input',exact:true});
    assert.equal(found.matches,1);
    const initial=await snapshot();
    assert.ok(!initial.controls.find(x=>x.label==='Password'));
    assert.ok(initial.controls.find(x=>x.terminal));
    await call('lock_target',addr);locked=true;
    await act('lock_target','Terminal input');
    assert.equal((await snapshot()).controls.length,1);
    await assert.rejects(call('open_background',{url:f.url}),/LOCKED/);
    await assert.rejects(call('click',{...addr,ref:1}),/LOCKED/);
    await act('terminal_send','Terminal input',{text:'测试中文 CDP',submit:false});
    const input=await act('terminal_text','Terminal input');
    assert.ok(input.lines.join('').includes('测试中文 CDP'),'case 1 text is visible before Enter');
    await act('terminal_key','Terminal input',{key:'Enter'});
    const submitted=await act('terminal_text','Terminal input');
    assert.ok(submitted.lines.join('').includes('提交成功1 测试中文 CDP'),'case 1 submitted');
    await act('terminal_send','Terminal input',{text:'second line',submit:true});
    const second=await act('terminal_text','Terminal input');
    assert.ok(second.lines.join('').includes('提交成功1 second line'),'case 2 submitted');
    assert.ok((await act('terminal_wait','Terminal input',{text:'提交成功1 second line',timeoutMs:600})).matched);
    let images=true,terminalImage=false;
    try{
      const shot=await act('terminal_read','Terminal input');
      if(shot.mode==='text'){
        assert.match(shot.lines.join(' '),/提交成功1 second line/);
        console.log('PASS background text fallback (no terminal PNG in this case)');
      }else{
        assert.equal(shot.mimeType,'image/png');
        assert.equal(Buffer.from(shot.data,'base64').readUInt32BE(0),0x89504e47);
        assert.ok(shot.data.length>1500);
        terminalImage=true;
      }
    }catch(e){
      if(!String(e.message).includes('TIMEOUT: Page.captureScreenshot'))throw e;
      images=false;console.log('WARNING background image unavailable, continuing text-only tests');
    }
    await call('unlock_target',addr);locked=false;
    const log=(await snapshot()).text;
    assert.ok(log.includes('提交成功1 测试中文 CDP'));
    assert.ok(log.includes('提交成功1 second line'));
    assert.equal(log.split('提交成功1').length,3);
    assert.ok(!log.includes('提交成功2'));
    console.log('PASS locked terminal, Chinese, two independent Enter operations, exact submission count, terminal text');
    await act('click','终端 2');
    assert.ok((await snapshot()).text.includes('终端 2 · 演示文字'));
    await act('lock_target','Terminal input');locked=true;
    await act('terminal_send','Terminal input',{text:'only in two',submit:true});
    await call('unlock_target',addr);locked=false;
    assert.ok((await snapshot()).text.includes('提交成功2 only in two'));
    await act('click','终端 1');
    assert.ok(!(await snapshot()).text.includes('only in two'));
    await act('type_text','Test field',{text:'普通输入测试'});
    await act('press','Test field',{key:'Home'});
    await act('select','Choice',{text:'B'});
    assert.ok((await snapshot()).text.includes('Choice B'));
    await act('reveal','Hover');
    await act('hover','Hover');
    assert.ok((await call('wait_for',{...addr,text:'Hover OK',timeoutMs:2500})).matched);
    await act('double_click','Double');
    assert.ok((await snapshot()).text.includes('Double OK'));
    await act('upload_file','Upload',{path:join(root,'plugins/chrome-live-cdp/assets/icon.svg')});
    assert.ok((await snapshot()).text.includes('icon.svg'));
    console.log('PASS separate terminal, ordinary keys, select, reveal, hover, wait, double click, fixture file');
    if(images){
      const image=await act('screenshot','Double');
      if(image.mode==='text'){
        assert.equal(image.control.label,'Double');
        console.log('PASS background element text, no PNG requested from hidden tab');
      }else{
        assert.equal(image.mimeType,'image/png');
        console.log('PASS element screenshot. Terminal PNG:',terminalImage);
      }
    }else throw new Error('BACKGROUND_IMAGE_UNAVAILABLE');
  }finally{
    if(locked)await call('unlock_target',addr).catch(()=>{});
    try{
      if(created){
        const p=(await call('tabs',{host:'127.0.0.1'})).pages.find(p=>p.tab===created.tab&&p.origin===created.requestedOrigin&&p.owned);
        if(p)await call('close_owned',{tab:p.tab,origin:p.origin});
      }
    }finally{await f.close()}
  }
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const client=await connect(process.argv[2]);
  try{await testPage(client.call)}finally{await client.close()}
}

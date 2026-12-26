import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {join,dirname,resolve} from 'node:path';
import {mkdirSync,mkdtempSync,readdirSync,unlinkSync,rmdirSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {strict as assert} from 'node:assert';
import {Coordinator} from '../../plugins/chrome-live-cdp/server/manager/coordinator.mjs';
import {listen} from '../../plugins/chrome-live-cdp/server/manager/transport.mjs';
import {random} from '../../plugins/chrome-live-cdp/server/manager/wire.mjs';
export const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
export const plugin=join(root,'plugins/chrome-live-cdp');
export const address=l=>({tab:l.tab,origin:l.origin,lease:l.lease,generation:l.generation});
export const handle=l=>({lease:l.lease,generation:l.generation});
export const context=(status,origin,tab,mode='write')=>({browser:status.browser,origin,tab,mode});
export const locator=(l,s,label,extra={})=>{
  const found=s.controls.filter(c=>c.label===label);
  assert.equal(found.length,1,'fixture control must be unique');
  return {...address(l),snapshotId:s.snapshotId,ref:found[0].ref,...extra};
};
export const act=async(client,l,name,label,extra={})=>{
  const s=await client.call('snapshot',address(l));
  return client.call(name,label?locator(l,s,label,extra):{...address(l),snapshotId:s.snapshotId,...extra});
};
export async function until(fn,ms=6000){
  const end=performance.now()+ms;
  do{
    const x=await fn();
    if(x)return x;
    await delay(25);
  }while(performance.now()<end);
  throw new Error('TEST_CONDITION_TIMEOUT');
}
export function sandbox(){
  // Never use a user's real manager state or installed plugin directories.
  const work=resolve(process.env.CDPM_TEST_WORK||join(root,'work'));
  mkdirSync(work,{recursive:true});
  const base=mkdtempSync(join(work,'cdpm-')),testSuffix=random(16);
  const directory=join(base,'ChromeLiveCDP-Manager');
  function cleanup(){
    // Only known test state files generated in this unique sandbox.
    try{
      for(const file of readdirSync(directory)){
        if(/^(?:pending-[a-f0-9]{64}\.json|endpoint\.json(?:\.[a-f0-9]{12})?)$/.test(file))
          unlinkSync(join(directory,file));
      }
      rmdirSync(directory);
    }catch(e){if(e.code!=='ENOENT')throw e}
    rmdirSync(base);
  }
  return {base,directory,testSuffix,cleanup};
}
export async function host(box,chrome,onLoss=()=>{}){
  const transport=await listen({...box,onLoss,start:dir=>new Coordinator(chrome,dir)});
  try{
    const connected=await transport.core.connect();
    return {...transport,connected,async close(){transport.stop();await transport.exited}};
  }catch(e){transport.stop();await transport.exited;throw e}
}
export async function client(box,{managed=true,file,initOnly=false}={}){
  const env={...process.env};
  if(managed)env.LOCALAPPDATA=box.base;
  delete env.CHROME_LIVE_CDP_MODE;
  const args=file?[file]:managed?[join(root,'managed-mcp.mjs')]:[join(plugin,'server','main.mjs')];
  const proc=spawn(process.execPath,args,{
    cwd:plugin,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const exited=new Promise(resolve=>proc.once('exit',resolve));
  proc.stdin.on('error',()=>{});
  let stderrSize=0;
  proc.stderr.on('data',b=>{stderrSize+=b.length});
  const lines=createInterface({input:proc.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  let seq=0,active=false;
  const write=m=>proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
  async function rpc(method,params){
    if(active)throw new Error('TEST_CLIENT_ALREADY_HAS_CALL');
    active=true;
    const id=++seq;
    const timer=setTimeout(()=>proc.kill(),78000);
    try{
      write({id,method,params});
      const {done,value}=await lines.next();
      if(done)throw new Error('MCP_EXITED');
      const m=JSON.parse(value);
      if(m.id!==id||m.error)throw new Error('MCP_PROTOCOL');
      if(m.result.isError)throw new Error(m.result.content[0].text);
      return m.result;
    }finally{clearTimeout(timer);active=false}
  }
  const call=async(name,args={})=>{
    const b=(await rpc('tools/call',{name,arguments:args})).content[0];
    return b.type==='image'?b:JSON.parse(b.text);
  };
  const kill=async()=>{proc.kill();await exited};
  const close=async()=>{
    if(proc.exitCode===null&&!proc.killed){
      if(!active)await call('disconnect').catch(()=>{});
      proc.stdin.end();
      const timer=setTimeout(()=>proc.kill(),3000);
      await exited;
      clearTimeout(timer);
    }
    assert.equal(stderrSize,0,'MCP must not emit payloads or stack traces on stderr');
  };
  try{
    const info=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},
      clientInfo:{name:'same-self-reported-name',version:'1.0.0'}});
    write({method:'notifications/initialized'});
    const {tools}=await rpc('tools/list',{});
    const status=initOnly?undefined:await call('status');
    if(status&&managed)assert.equal(status.pid,proc.pid,'native pipe peer PID');
    return {call,kill,close,status,pid:proc.pid,tools,server:info.serverInfo,exited,
      reinitialize:()=>rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{}})};
  }catch(e){await kill();throw e}
}

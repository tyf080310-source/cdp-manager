import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {endpointPath,nonce,random,sign,verify,stateDirectory} from './wire.mjs';
import {code} from './protocol.mjs';

const source=fileURLToPath(new URL('./NativePipe.cs',import.meta.url));
const command="$ErrorActionPreference='Stop'; Add-Type -LiteralPath $env:CDPM_CS; [CDPMNativePipe]::Run($env:CDPM_ROOT,$env:CDPM_SUFFIX)";

// The CLI never accepts a pipe name, alternate Chrome endpoint or a second production
// namespace. The injected test namespace uses an isolated empty directory and fixture.
export async function listen({start,onLoss=()=>{},directory=stateDirectory(),testSuffix=''}){
  if(process.platform!=='win32')throw new Error('WINDOWS_REQUIRED');
  if(!testSuffix&&directory!==stateDirectory())throw new Error('INVALID_MANAGER_ROOT');
  const relay=spawn(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-Command',command],
    {windowsHide:true,stdio:['pipe','pipe','pipe'],
      env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:process.env.TEMP,TMP:process.env.TMP,
        USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA,
        CDPM_ROOT:directory,CDPM_SUFFIX:testSuffix,CDPM_CS:source}});
  const peers=new Map(),key=random(32),endpoint=endpointPath(directory);
  const lines=createInterface({input:relay.stdout,terminal:false,crlfDelay:Infinity});
  relay.stderr.resume(); // No Powershell stack traces, usernames or installation paths in logs.
  let stopped=false,ready=false,core,resolveExit;
  const exited=new Promise(resolve=>{resolveExit=resolve});
  const forget=id=>{
    const p=peers.get(id);
    if(!p)return;
    clearTimeout(p.timer);
    peers.delete(id);
    if(p.session)core.depart(p.session);
  };
  function stop(){
    if(stopped)return;
    stopped=true;
    for(const id of peers.keys())forget(id);
    core?.stop();
    if(ready){
      try{if(JSON.parse(readFileSync(endpoint,'utf8')).key===key)unlinkSync(endpoint)}catch{}
    }
    relay.stdin.end();
    const killer=setTimeout(()=>{if(relay.exitCode===null)relay.kill()},2500);
    killer.unref();
    exited.then(()=>clearTimeout(killer));
  }
  return await new Promise((resolve,reject)=>{
    const failed=e=>{
      if(stopped)return;
      stop();
      if(!ready)reject(e||new Error('PIPE_START_FAILED_OR_ALREADY_RUNNING'));
      else onLoss();
    };
    const startup=setTimeout(()=>failed(new Error('PIPE_START_TIMEOUT')),25000);
    startup.unref();
    relay.once('error',()=>{resolveExit();failed()});
    relay.once('exit',()=>{resolveExit();failed()});
    relay.stdin.on('error',()=>failed());
    lines.once('close',()=>failed());
    function send(id,data){
      if(stopped||!peers.has(id)||!relay.stdin.writable)return;
      relay.stdin.write(id+' '+JSON.stringify(data)+'\n');
    }
    async function receive(id,p,msg){
      if(!p.session){
        if(!p.b&&nonce(msg.hello)){
          p.a=msg.hello;p.b=random();
          send(id,{challenge:p.b,proof:sign(key,'host',p.a,p.b)});
        }else if(p.b&&verify(sign(key,'peer',p.a,p.b),msg.auth)){
          clearTimeout(p.timer);
          p.session=core.arrive(p.pid);
          send(id,{ready:true});
        }else forget(id);
        return;
      }
      if(p.busy)return forget(id);
      if(p.ticket){
        if(msg.id!==p.seq||msg.ack!==p.ticket)return forget(id);
        core.confirm(p.session,p.ticket);
        p.ticket=undefined;
        return;
      }
      if(!Number.isSafeInteger(msg.id)||msg.id<=p.seq||typeof msg.name!=='string')return forget(id);
      p.busy=true;p.seq=msg.id;
      try{
        const {value,ticket}=await core.call(p.session,msg.name,msg.args);
        if(peers.get(id)!==p)return;
        p.ticket=ticket;
        send(id,{id:p.seq,result:value,ticket});
      }catch(e){
        const error=code(e);
        send(id,{id:p.seq,error:error==='PENDING_REVIEW'?error+': 待核对，请勿重发。':error});
      }finally{p.busy=false}
    }
    lines.on('line',line=>{
      if(stopped)return;
      try{
        if(!ready){
          if(!/^READY ChromeLiveCDP\.Manager\.v1\.S-[0-9-]+(?:\.test\.[0-9a-f]{32})?$/.test(line))
            return failed();
          const pipe=line.slice(6);
          core=start(directory);
          const temp=endpoint+'.'+random(6);
          writeFileSync(temp,JSON.stringify({version:1,pipe,key}),{flag:'wx',mode:0o600,flush:true});
          renameSync(temp,endpoint);
          clearTimeout(startup);
          ready=true;
          resolve({core,stop,exited,relayPid:relay.pid});
          return;
        }
        const i=line.indexOf(' ');
        if(line[0]==='-')return forget(line.slice(1));
        if(i<1)return failed();
        const id=line.slice(0,i),payload=line.slice(i+1);
        if(id[0]==='+'){
          const k=id.slice(1);
          peers.set(k,{pid:Number(payload),seq:0,timer:setTimeout(()=>forget(k),10000)});
          return;
        }
        const peer=peers.get(id);
        if(!peer)return;
        let m;
        try{m=JSON.parse(payload)}catch{return forget(id)}
        if(!m||typeof m!=='object'||Array.isArray(m))return forget(id);
        receive(id,peer,m).catch(()=>forget(id));
      }catch(e){failed(e)}
    });
  });
}

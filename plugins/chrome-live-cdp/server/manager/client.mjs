// This process never imports a fallback executor or opens Chrome in managed mode.
import {createConnection} from 'node:net';
import {readFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {endpointPath,nonce,random,sign,verify,stateDirectory} from './wire.mjs';
import {changesPage,validateManaged} from './protocol.mjs';

const fail = message=>{throw new Error(message)};
async function dial() {
  const cfg=JSON.parse(await readFile(endpointPath(stateDirectory()),'utf8'));
  if(!/^ChromeLiveCDP\.Manager\.v1\.S-[0-9-]+(?:\.test\.[a-f0-9]{32})?$/.test(cfg.pipe)||
      !/^[a-f0-9]{64}$/.test(cfg.key)||cfg.version!==1)fail('BAD_ENDPOINT');
  let socket;
  // The acceptor may be constructing its next pipe instance. Retry only this
  // unopened connection, never an MCP call, authorization, dispatch or receipt.
  for(let i=0;i<12;i++){
    socket=createConnection('\\\\.\\pipe\\'+cfg.pipe);
    socket.on('error',()=>{});
    socket.setTimeout(8000,()=>socket.destroy());
    try{await once(socket,'connect');break}
    catch(e){
      socket.destroy();
      if(e.code!=='EBUSY'||i===11)throw e;
      await delay(15+i*5);
    }
  }
  const lines=createInterface({input:socket,crlfDelay:Infinity,terminal:false});
  const iterator=lines[Symbol.asyncIterator]();
  socket.once('close',()=>lines.close());
  const send=msg=>{
    if(socket.destroyed||!socket.writable)fail('PIPE_CLOSED');
    socket.write(JSON.stringify(msg)+'\n');
  };
  const read=async()=>{
    const {value,done}=await iterator.next();
    if(done||value.length>36000000)fail('PIPE_CLOSED');
    return JSON.parse(value);
  };
  try{
    const a=random();
    send({hello:a});
    const {challenge:b,proof}=await read();
    if(!nonce(b)||!verify(sign(cfg.key,'host',a,b),proof))fail('INVALID_SERVER');
    send({auth:sign(cfg.key,'peer',a,b)});
    if((await read()).ready!==true)fail('INVALID_SERVER');
    socket.setTimeout(0);
    return {socket,send,read};
  }catch(e){socket.destroy();throw e}
}

export function managedProxy(){
  let peer,seq=0,receipt;
  function close(){peer?.socket.destroy();peer=undefined;receipt=undefined}
  async function call(name,args={}){
    validateManaged(name,args);
    if(name==='disconnect'){close();return {disconnected:true}}
    if(!peer||peer.socket.destroyed){
      close();
      if(name!=='status')fail('MANAGER_OFFLINE_CHECK_STATUS');
      try{peer=await dial()}catch{fail('MANAGER_UNAVAILABLE')}
    }
    const id=++seq;
    let r;
    try{
      peer.socket.setTimeout(65000);
      peer.send({id,name,args});
      r=await peer.read();
      if(!r||r.id!==id||(!r.error&&!r.result))fail('PIPE_PROTOCOL');
      peer.socket.setTimeout(0);
      if(r.ticket)receipt={id,ack:r.ticket};
    }catch{
      close();
      fail(changesPage(name)?'MANAGER_LOST_RECEIPT_UNKNOWN: 待核对，请勿重发。':'MANAGER_LOST');
    }
    if(r.error)fail(r.error);
    return r.result;
  }
  // Only after the stdio write callback. A crash before then leaves a durable hold.
  function accept(){
    if(!receipt)return;
    try{peer.send(receipt);receipt=undefined}catch{close()}
  }
  return {call,accept,close};
}

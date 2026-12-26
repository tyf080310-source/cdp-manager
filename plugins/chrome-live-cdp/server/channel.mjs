// Authenticated local IPC. Only the broker opens a Chrome WebSocket.
// The pipe carries validated plugin operations, never arbitrary CDP commands.
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {mkdir,lstat,readFile,writeFile} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {createConnection} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';

const win=process.platform==='win32';
export const version='1.5.0';
const hex=()=>randomBytes(32).toString('hex');
const valid=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const sign=(key,data)=>createHmac('sha256',key).update(data).digest('hex');
const match=(a,b)=>valid(a)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const invalid=()=>new Error('LOCAL_SESSION_AUTH_FAILED');
export async function localEndpoint(create=true,port){
  const base=win?(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local')):(process.env.XDG_RUNTIME_DIR||tmpdir());
  const dir=join(base,win?'ChromeLiveCDP':'chrome-live-cdp-'+process.getuid());
  const file=join(dir,'ipc-v1.key');
  if(create)await mkdir(dir,{recursive:true,mode:0o700});
  const check=async(path,isDir)=>{
    const s=await lstat(path);
    if((isDir?!s.isDirectory():!s.isFile()||s.size>64)||s.isSymbolicLink()||
      (!win&&(s.uid!==process.getuid()||(s.mode&0o077))))throw invalid();
  };
  await check(dir,true);
  if(create){
    try{await writeFile(file,hex(),{mode:0o600,flag:'wx'})}
    catch(e){if(e.code!=='EEXIST')throw e}
  }
  // A concurrent first start may have just created the file.
  let key;
  for(let i=0;i<20;i++){
    await check(file,false);
    key=await readFile(file,'utf8');
    if(valid(key))break;
    await sleep(20);
  }
  if(!valid(key))throw invalid();
  const id='chrome-live-cdp-'+sign(key,'pipe-'+version+'-'+(port||'default')).slice(0,32);
  const path=win?'\\\\.\\pipe\\'+id:process.platform==='linux'?'\0'+id:join(dir,'session-'+version+'-'+(port||'default')+'.sock');
  return {path,key};
}

export async function* frames(socket,limit){
  let line='';
  socket.setEncoding('utf8');
  for await(const chunk of socket){
    const parts=chunk.split('\n');
    for(let i=0;i<parts.length;i++){
      line+=parts[i];
      if(line.length>limit)throw new Error('IPC_FRAME_TOO_LARGE');
      if(i<parts.length-1){const msg=JSON.parse(line);line='';yield msg}
    }
  }
}
export const write=(socket,m)=>socket.write(JSON.stringify(m)+'\n');
export async function read(lines){
  const item=await lines.next();
  if(item.done)throw new Error('SESSION_ENDED');
  return item.value;
}

export async function accept(socket,key){
  const lines=frames(socket,120000);
  const {hello}=await read(lines);
  if(!valid(hello))throw invalid();
  const nonce=hex(), pair=hello+nonce;
  write(socket,{nonce,server:sign(key,'server'+pair)});
  if(!match((await read(lines)).client,sign(key,'client'+pair)))throw invalid();
  write(socket,{ready:version});
  return lines;
}
export async function open({path,key}){
  const socket=createConnection(path);
  const lines=frames(socket,64*1024*1024);
  socket.on('error',()=>{});
  socket.setTimeout(3500,()=>socket.destroy(new Error('IPC_TIMEOUT')));
  try{
    const hello=hex();
    write(socket,{hello});
    const {nonce,server}=await read(lines);
    if(!valid(nonce)||!match(server,sign(key,'server'+hello+nonce)))throw invalid();
    write(socket,{client:sign(key,'client'+hello+nonce)});
    if((await read(lines)).ready!==version)throw invalid();
    socket.setTimeout(0);
    return {socket,lines};
  }catch(e){socket.destroy();throw e}
}

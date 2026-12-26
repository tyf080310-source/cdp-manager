// Development client for the locally installed Chrome Live CDP plugin, using only its MCP tools.
import {connect,testPage} from './live.mjs';
import {createInterface} from 'node:readline';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeFile,mkdtemp,unlink,rmdir} from 'node:fs/promises';
const client=await connect(process.argv[2]);
const {call}=client;
const lines=createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false});
let folder,image;
const clean=async()=>{if(image){await unlink(image);image=null}if(folder){await rmdir(folder);folder=null}};
async function invoke({name,args={},filter}){
  if(name==='clear_image'){await clean();return {cleared:true}}
  if(name==='fixture'){await testPage(call);return {demo:true}}
  const r=await call(name,args);
  if(r.type==='image'){
    await clean();
    folder=await mkdtemp(join(tmpdir(),'cdp-review-'));
    image=join(folder,'view.png');
    await writeFile(image,Buffer.from(r.data,'base64'),{mode:0o600,flag:'wx'});
    return {image};
  }
  if(name==='tabs')return r.pages.map(p=>({tab:p.tab,origin:p.origin,owned:p.owned}));
  if(name==='snapshot'){
    const pattern=new RegExp(filter||'终端|Terminal input','iu');
    return {background:r.background,lock:r.lock,controls:r.controls.filter(c=>pattern.test(c.label)&&!/密码|令牌|登录|key|https?:|token|secret/i.test(c.label)).slice(0,28),
      progress:r.text.match(/已到 \d+ \/ 135 条|已评 \d+ \/ \d+|b12_[ACDE]\d\.zip|b12_evidence\.zip|534机|运行中|已关机|关机中|正在关机|无卡模式|已释放|开机中|正在开机|\d+天(?:\d+小时)?(?:\d+分)?后释放|余额不足24小时|CPU[ ]*\d+%|GPU[ ]*\d+%|内存[ ]*\d+%|\d+\.\d+元\/时/g)};
  }
  return r;
}
try{
 console.log('READY');
 for await(const line of lines){
  if(line.trim()==='quit')break;
  try{const v=await invoke(JSON.parse(line));const s=JSON.stringify(v).replace(/[^\x20-\x7E]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));console.log('VALUE');for(let i=0;i<s.length;i+=60)console.log('|'+s.slice(i,i+60));}
  catch(e){console.log('ERROR '+e.message.slice(0,260),e.stack?.split('\n').filter(s=>s.includes('live.mjs:')).slice(-1)[0]||'')}
  console.log('READY');
 }
}finally{await clean();await client.close();lines.close()}

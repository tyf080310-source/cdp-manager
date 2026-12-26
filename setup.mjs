import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve,dirname,join} from 'node:path';
import {writeFileSync,readFileSync,realpathSync,readdirSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
const base=dirname(fileURLToPath(import.meta.url));
process.chdir(base);
const name='chrome-live-cdp', market='local-chrome-tools';
const folder=join(base,'plugins',name);
const report={at:new Date().toISOString(),registered:false,serverStarted:false,tools:0,chrome:null};
const win=process.platform==='win32';
function cli(args){
  // All arguments are constant, the marketplace path is the working directory.
  const command=win?'cmd.exe':'codex';
  const actual=win?['/d','/c','codex.cmd',...args]:args;
  const r=spawnSync(command,actual,{encoding:'utf8',timeout:60000,windowsHide:true,maxBuffer:4e6});
  if(r.status!==0){
    const kind=/denied|拒绝|os error 5/i.test(r.stderr||'')?'CONFIG_ACCESS_DENIED':'CODEX_CLI_ERROR';
    throw new Error(kind+' '+args.slice(0,3).join(' '));
  }
  try{return JSON.parse(r.stdout)}catch{throw new Error('CODEX_INVALID_RESPONSE')}
}
const same=(x,y)=>realpathSync.native(x).toLowerCase()===realpathSync.native(y).toLowerCase();
function install(){
  console.log('Registering the local plugin with Codex...');
  const old=cli(['plugin','marketplace','list','--json']).marketplaces.find(x=>x.name===market);
  if(old&&!same(old.root,base)) throw new Error('MARKETPLACE_NAME_CONFLICT');
  cli(['plugin','marketplace','add','.','--json']);
  const p=cli(['plugin','add',name+'@'+market,'--json']);
  if(!p?.installedPath||p.pluginId!==name+'@'+market)throw new Error('INSTALL_NOT_CONFIRMED');
  const server=cli(['mcp','list','--json']).find(x=>x.name===name&&x.enabled);
  if(!server||!same(server.transport.args[0],join(p.installedPath,'server/main.mjs')))throw new Error('MCP_NOT_ENABLED');
  const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
  const managerFiles=readdirSync(join(folder,'server/manager')).filter(x=>/\.(mjs|cs)$/.test(x)).map(x=>'server/manager/'+x);
  for(const file of ['server/main.mjs','server/tools.mjs','server/chrome.mjs','server/page.mjs','server/pointer.mjs','server/terminal-canvas.mjs','server/keyboard.mjs','skills/chrome-live-cdp/SKILL.md','mcp.json','plugin.json',...managerFiles]){
    if(hash(join(p.installedPath,file))!==hash(join(folder,file)))throw new Error('INSTALLED_VERSION_DIFFERS');
  }
  report.registered=true;report.pluginVersion=p.version;
  console.log('Codex plugin registered and checked.');
  return p.installedPath;
}
async function check(root){
  const child=spawn(process.execPath,[join(root,'server/main.mjs')],{cwd:root,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const timer=setTimeout(()=>child.kill(),105000);
  let seq=0;
  const write=m=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
  async function send(method,params){
    const id=++seq;write({id,method,params});
    const {value,done}=await lines.next();
    if(done)throw new Error('MCP_EXITED');
    const m=JSON.parse(value);
    if(m.id!==id||m.error)throw new Error('MCP_INVALID_RESPONSE');
    if(m.result.isError)throw new Error(m.result.content[0].text);
    return m.result;
  }
  try{
    const init=await send('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'chrome-live-check',version:'1.0.0'}});
    if(init.serverInfo.name!==name)throw new Error('UNEXPECTED_SERVER');
    report.serverStarted=true;
    write({method:'notifications/initialized'});
    const {tools}=await send('tools/list',{});
    report.tools=tools.length;
    if(!['status','tabs','snapshot','click','fill','open_background','close_owned','self_test','disconnect','terminal_send','terminal_read','lock_target','press','hover','upload_file'].every(n=>tools.some(t=>t.name===n)))throw new Error('INCOMPLETE_TOOLS');
    console.log('MCP ready. Tools: '+tools.length);
    if(process.argv.includes('--offline'))return;
    console.log('Connecting to your running Chrome. Confirm the new Chrome prompt if you trust this test.');
    await send('tools/call',{name:'status',arguments:{}});
    const result=await send('tools/call',{name:'self_test',arguments:{}});
    const data=JSON.parse(result.content[0].text);
    report.chrome={version:data.browser,pages:data.pages,connected:data.connected,created:data.created,clicked:data.clicked,readBack:data.readBack,closed:data.closed};
    if(!['connected','created','clicked','readBack','closed'].every(k=>data[k]===true))throw new Error('PROOF_INCOMPLETE');
    console.log('LIVE TEST PASSED:',data.browser,'- created, clicked, verified and closed a temporary page.');
    await send('tools/call',{name:'disconnect',arguments:{}});
  } finally {clearTimeout(timer);child.stdin.end()}
}
try{
  const [v,m]=process.versions.node.split('.').map(Number);
  if(v<22||v===22&&m<4)throw new Error('NODE_22_4_REQUIRED');
  let root=folder;
  if(process.argv.includes('--install')){
    try{root=install()}catch(e){report.installError=e.message;console.error(e.message);process.exitCode=1}
  }
  await check(root);
}catch(e){report.error=e.message;console.error(e.message);process.exitCode=1}
finally{
  const file=process.argv.includes('--offline')?'offline-result.json':process.argv.includes('--install')?'install-result.json':'test-result.json';
  writeFileSync(join(base,file),JSON.stringify(report,null,2)+'\n','utf8');
  console.log('Local diagnostic report: '+file);
}

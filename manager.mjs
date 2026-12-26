// Local administrator console. This file is never imported by the MCP entry point.
import {createInterface} from 'node:readline';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {audit,sha} from './integrity.mjs';
import {Chrome} from './plugins/chrome-live-cdp/server/chrome.mjs';
import {Coordinator} from './plugins/chrome-live-cdp/server/manager/coordinator.mjs';
import {listen} from './plugins/chrome-live-cdp/server/manager/transport.mjs';
import {code,VERSION} from './plugins/chrome-live-cdp/server/manager/protocol.mjs';

const help=[
  '连接                                    只连接已获授权的本机 Chrome',
  '断开                                    撤销全部会话并断开调试，不关闭页面',
  '目标 lab.example.org                    精确主机名，不输入网址路径',
  '别名 评审页面 标签页ID https://lab.example.org',
  '终端 视频终端 标签页ID https://lab.example.org 终端 1',
  '解绑 别名                               同时撤销绑定该别名的授权',
  '授权 连接编号 看|写 别名或精确来源 客户端称呼',
  '占用                                    查看连接、剩余秒数、回执和待核对项',
  '验收                                    只复用当前调试连接，运行自建后台页测试',
  '清理测试页                              仅核验并关闭本测试套件遗留的隐藏演示页',
  '撤销 连接编号                           只撤销此连接的权限，保留标签页',
  '核对 操作编号 已核对                    人工查证结果后解除保护，不会重发',
  '新页 连接编号 完整网址                  允许一次 open_background',
  '链接 连接编号 完整网址                  允许一次 open_link_background',
  '自测 连接编号                           允许一次独立空白页自测',
  '文件 连接编号 upload_file|jupyter_upload 文件绝对路径',
  '帮助  /  退出',
  '别名和称呼限 1–40 个汉字、字母、数字、点、下划线或连字符。末尾的终端标签和路径允许空格。',
  '授权范围优先选别名。按来源授权可访问该来源的多个标签页。每个连接同时持有一份租约。'
].join('\n');
const hints={
  PIPE_START_FAILED_OR_ALREADY_RUNNING:'服务可能已运行，请使用已有控制台。若没有，请检查状态目录权限与 Windows PowerShell。',
  EXISTING_CONNECTION_REQUIRED:'当前没有可复用的连接。请先在管理控制台输入“连接”，不会为测试另开调试连接。',
  NO_RECORD:'未发现当前 Chrome 的本机调试入口。请在您自己的 Chrome 查看远程调试设置。',
  AUTH_TIMEOUT:'Chrome 未完成连接授权。此服务不会自动重试。',
  BROWSER_DISCONNECTED:'请先执行“连接”，断开后需重新绑定和授权。',
  JOURNAL_INVALID_REVIEW_REQUIRED:'待核对记录不完整。请先人工核查，不会继续写入。',
  USER_TAB_VISIBLE:'页面目前可见，已停止写入。请保持目标在后台。',
  ALIAS_STALE:'目标已变化。请重新核对，解绑后再绑定。',
  TERMINAL_NOT_UNIQUE_OR_INACTIVE:'未能唯一确认当前终端标签。请核对页面和标签文字。',
  REVOKE_BEFORE_CHANGING_GRANT:'已有授权。如需更换，先撤销并核对目标。',
  PENDING_REVIEW:'操作回执不明。先人工核实，切勿重发。',
  STILL_IN_FLIGHT:'此动作仍在执行或等待回执。'
};
function report(e){
  const k=code(e);
  console.log('未执行或未完成  '+k+'  '+(hints[k]??'请核对参数、连接和权限。输入“帮助”查看用法。'));
}
function show(m){
  const {sessions,occupancy,pending}=m.occupancy();
  console.log('\n连接编号      进程     称呼         授权范围');
  if(!sessions.length)console.log('暂无连接，客户端先调用 status。');
  for(const s of sessions)console.log(s.session+'    '+s.pid+'    '+s.client+'    '+
    (s.stale?'已失效':!s.approved?'待授权':(s.mode==='read'?'看 ':'写 ')+s.scope));
  console.log('\n占用   称呼 / 编号      目标      权限      剩余      上次动作');
  if(!occupancy.length)console.log('当前无租约。');
  for(const l of occupancy){
    console.log([l.client+' / '+l.session,l.alias||l.origin,l.tab,l.mode+'·'+l.scope,
      Math.ceil(l.remainingMs/1000)+' 秒',(l.last.action||'')+' '+l.last.receipt].join('    '));
  }
  for(const p of pending)console.log(['待核对',p.id,'连接 '+p.session,p.action,'目标摘要 '+p.target,
    new Date(p.at).toLocaleString('zh-CN'),p.inFlight?'仍在执行或等待回执':'请人工核实'].join('    '));
  console.log('“已回执”只表示协议返回，仍需读回页面确认结果。\n');
}
function words(line){
  return line.trim().split(/\s+/u);
}
let testing;
async function acceptance(m){
  if(!m.chrome.connected()||!m.browser)throw new Error('EXISTING_CONNECTION_REQUIRED');
  const sourceFingerprint=sha(JSON.stringify(audit()));
  const root=join(dirname(fileURLToPath(import.meta.url)),'work');
  mkdirSync(root,{recursive:true});
  const dir=mkdtempSync(join(root,'live-'));
  const {runLive}=await import('./test/manager/live.mjs');
  const r=await runLive({existing:m.chrome,log:s=>console.log(s)});
  r.sourceFingerprint=sourceFingerprint;
  if(sha(JSON.stringify(audit()))!==sourceFingerprint){r.pass=false;r.error='SOURCE_CHANGED'}
  writeFileSync(join(dir,'live.json'),JSON.stringify(r,null,2)+'\n','utf8');
  console.log(r.pass?'真机验收通过。':'真机验收未通过  '+(r.stage??'')+'  '+(r.error||r.cleanupError));
  console.log('自建测试页剩余 '+(r.remainingTestTabs??'未能确认')+'。报告  '+dir);
}
async function execute(m,line){
  const [cmd,a,b,c,d,...rest]=words(line);
  switch(cmd){
    case '':return;
    case '帮助':case 'help':case '?':console.log(help);return;
    case '连接':{
      const v=await m.connect();
      console.log('已连接  '+v.browser+'    '+v.pages+' 个标签页');return;
    }
    case '占用':case 'list':show(m);return;
    case '验收':
      if(testing)throw new Error('TEST_ALREADY_RUNNING');
      testing=acceptance(m).catch(report).finally(()=>{testing=undefined});
      return;
    case '清理测试页':{
      if(testing)throw new Error('TEST_ALREADY_RUNNING');
      m.connected();audit();
      const {recoverDemos}=await import('./test/manager/site.mjs');
      const r=await recoverDemos(m);
      console.log('匹配 '+r.found+' 个候选，已请求关闭 '+r.closeRequested+' 个。可见、占用或签名不符的页面保留。');
      return;
    }
    case '断开':m.disconnectBrowser();console.log('连接和授权已清除，Chrome 页面保留。');return;
    case '目标':{
      if(!a||b||!/^([a-z0-9.-]+|\[[0-9a-f:]+\])$/i.test(a))throw new Error('HOST_REQUIRED');
      const {pages,total}=await m.inventory({host:a});
      console.log('匹配 '+total+' 个标签页。窗口号只供辨认。');
      for(const p of pages)console.log(['窗口 '+(p.window??'?'),p.tab,p.origin,p.aliases.join('、'),p.title,
        p.last.receipt,p.last.id||''].join('    '));
      return;
    }
    case '终端':
    case '别名':{
      if(!a||!b||!c||cmd==='终端'&&!d||cmd==='别名'&&d)throw new Error('INVALID_ALIAS');
      const label=cmd==='终端'?line.trim().replace(/^\S+\s+\S+\s+\S+\s+\S+\s+/u,''):undefined;
      await m.alias(a,b,c,label);
      console.log('已绑定 '+a+'  '+(label?'仅此终端':'此标签页')+'  '+b);return;
    }
    case '解绑':
      if(!a||b)throw new Error('INVALID_ALIAS');
      m.removeAlias(a);console.log('别名已移除，关联授权已撤销。');return;
    case '授权':{
      if(!d||rest.length)throw new Error('INVALID_GRANT');
      m.grant(a,b==='看'?'read':b==='写'?'write':'',c,d);show(m);return;
    }
    case '撤销':
      if(!a||b)throw new Error('NO_SUCH_SESSION');
      m.revoke(a);console.log('已撤销，未关闭任何标签页。');return;
    case '新页':case '链接':case '自测':{
      if(!a||c||cmd==='自测'&&b)throw new Error('INVALID_PERMIT');
      m.permit(a,cmd==='新页'?'open_background':cmd==='链接'?'open_link_background':'self_test',b);
      console.log('一次性许可已发出，60 秒内由该客户端读取 status。');return;
    }
    case '文件':{
      if(!c)throw new Error('PATH_REQUIRED');
      const file=line.trim().replace(/^\S+\s+\S+\s+\S+\s+/u,'').replace(/^"(.+)"$/,'$1');
      await m.permitFile(a,b,file);console.log('已绑定当前租约及指定文件，最多 60 秒，只允许一次选取。');return;
    }
    case '核对':
      if(!a||b!=='已核对'||c)throw new Error('MANUAL_REVIEW_REQUIRED');
      m.review(a);console.log('核对记录已更新。没有重发动作。');return;
    default:throw new Error('UNKNOWN_COMMAND');
  }
}
async function main(){
  if(process.argv.slice(2).some(a=>a!=='--connect'))throw new Error('UNKNOWN_OPTION');
  let rl;
  const server=await listen({
    start:dir=>new Coordinator(new Chrome(),dir,(event,s)=>{
      console.log('\n'+event+'  连接编号 '+s.session+'  进程 '+s.pid);
      rl?.prompt(true);
    }),
    onLoss:()=>{console.log('受限管道已断开，服务停止。');process.exitCode=1;rl?.close()}
  });
  try{
    console.log('CDP Manager '+VERSION+'  |  当前 Windows 用户  |  不启动或置前浏览器');
    console.log('只协调接入此服务的客户端。人和未接入程序仍可操作 Chrome。');
    console.log('输入“帮助”查看命令。“目标 主机名”定位，客户端调用 status 后按编号授权。');
    if(server.core.journal.pending().length)show(server.core);
    rl=createInterface({input:process.stdin,output:process.stdout,historySize:0,crlfDelay:Infinity,prompt:'管理 > '});
    rl.on('SIGINT',()=>rl.close());
    const lines=rl[Symbol.asyncIterator]();
    if(process.argv.includes('--connect')){
      try{await execute(server.core,'连接')}catch(e){report(e)}
    }else console.log('尚未连接 Chrome。输入“连接”开始。');
    rl.prompt();
    for await(const line of lines){
      if(['退出','exit'].includes(line.trim()))break;
      try{await execute(server.core,line)}catch(e){report(e)}
      rl.prompt();
    }
  }finally{
    rl?.close();rl=undefined;
    server.stop();await server.exited;
    await testing;
  }
}
main().catch(e=>{report(e);process.exitCode=1});

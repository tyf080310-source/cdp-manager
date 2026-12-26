// Offline by default. No registration, npm install, browser launch, profile changes
// or network dependencies. Run live validation from an already connected console.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join,dirname,resolve} from 'node:path';
import {audit,sha} from './integrity.mjs';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync} from 'node:fs';

const root=dirname(fileURLToPath(import.meta.url));
const arg=process.argv.slice(2);
if(arg.length){console.error('仅离线自检。真机测试请在已连接的 Manager 控制台输入“验收”。');process.exit(2)}
const [v,minor]=process.versions.node.split('.').map(Number);
if(process.platform!=='win32'||v<22||v===22&&minor<4){
  console.error('需要 Windows 和 Node.js 22.4 或更新版本。');process.exit(1);
}
const work=resolve(process.env.CDPM_TEST_WORK||join(root,'work'));
mkdirSync(work,{recursive:true});
const dir=mkdtempSync(join(work,'check-'));
const report={started:new Date().toISOString(),node:process.version,platform:process.platform,
  mode:'offline only',pass:false};
const read=p=>JSON.parse(readFileSync(join(dir,p),'utf8'));
const write=(p,v)=>writeFileSync(join(dir,p),JSON.stringify(v,null,2)+'\n','utf8');
function run(args,timeout){
  const env={...process.env,CDPM_TEST_WORK:dir,CDPM_REPORT_DIR:dir};
  delete env.CDPM_TEST_TRACE;delete env.CHROME_LIVE_CDP_MODE;
  return spawnSync(process.execPath,args,{env,cwd:root,windowsHide:true,timeout,
    encoding:'utf8',maxBuffer:4*1024*1024});
}
function suite(name,files){
  const r=run(['--test','--test-reporter=tap',...files],240000);
  const text=r.stdout||'';
  const get=key=>Number(text.match(new RegExp('^# '+key+' ([0-9.]+)','m'))?.[1]??0);
  const list=text.split(/\r?\n/).filter(s=>/^(not )?ok \d+ - /.test(s));
  const out={tests:get('tests'),passed:get('pass'),failed:get('fail'),skipped:get('skipped'),
    durationMs:get('duration_ms'),cases:list};
  write(name+'.json',out);
  report[name]={tests:out.tests,passed:out.passed,failed:out.failed,skipped:out.skipped,durationMs:out.durationMs};
  console.log(name+'    '+out.passed+' / '+out.tests+'    '+Math.round(out.durationMs)+' ms');
  if(r.status!==0||out.tests===0||out.tests!==out.passed||out.failed||out.skipped){
    for(const line of list.filter(s=>s.startsWith('not ok')))console.error(line);
    throw new Error(name.toUpperCase()+'_FAILED');
  }
}
try{
  console.log('CDP Manager 自检    '+'仅离线，不连接 Chrome');
  const files=audit();
  report.sourceFingerprint=sha(JSON.stringify(files));write('source-hashes.json',files);
  suite('original',['test/check.mjs','test/keyboard.test.mjs','test/pointer.test.mjs','test/terminal-canvas.test.mjs']);
  suite('manager',['test/manager/manager.test.mjs']);
  const sim=read('simulated.json');
  if(sim.competition.rounds!==sim.competition.mutations||sim.competition.rounds<60||
     sim.deniedWrites.length!==24||sim.allowedWrites.length!==24||!sim.processCrash.durableFence)
    throw new Error('SIMULATION_INCOMPLETE');
  report.simulated={rounds:sim.competition.rounds,writes:sim.competition.mutations,
    allowed:sim.allowedWrites.length,denied:sim.deniedWrites.length};
  console.log('独立 MCP 进程竞争 '+sim.competition.rounds+' 轮，模拟页写入 '+sim.competition.mutations+' 次。');
  if(sha(JSON.stringify(audit()))!==report.sourceFingerprint)throw new Error('SOURCE_CHANGED');
  report.pass=true;
  console.log('自检通过。未注册或覆盖任何插件。');
}catch(e){
  report.error=/^[A-Z][A-Z0-9_]+$/.test(e.message)?e.message:'SELF_CHECK_FAILURE';
  console.error('自检未通过  '+report.error);
  process.exitCode=1;
}finally{
  report.finished=new Date().toISOString();write('summary.json',report);
  console.log('本次报告  '+dir);
}

import {randomUUID} from 'node:crypto';
import {SharedChrome} from './shared-chrome.mjs';

export function endpointFromRecord(record) {
  const [p, path] = record.trim().split(/\r?\n/);
  if (!/^\d{1,5}$/.test(p) || Number(p) < 1 || Number(p) > 65535 ||
      !/^\/devtools\/browser(?:\/[A-Za-z0-9_-]{1,128})?$/.test(path || ''))
    throw new Error('INVALID_RECORD: Chrome 调试记录格式异常。');
  return 'ws://127.0.0.1:' + Number(p) + path;
}

// CDP Manager and all fixture and cleanup clients join the single local broker.
export class Chrome extends SharedChrome {}

// Only the plugin's own temporary blank target can receive the test fixture.
export async function proof(chrome) {
  const initial=await chrome.status();
  const marker='cdp-'+randomUUID();
  const {targetId}=await chrome.call('Target.createTarget',{url:'about:blank',background:true});
  if(!targetId) throw new Error('NO_TEST_TAB');
  const output={...initial,created:true,clicked:false,readBack:false,closed:false};
  try {
    await chrome.session(targetId,async send=>{
      const evaluate=async expression=>{
        const r=await send('Runtime.evaluate',{expression,returnByValue:true});
        if(r.exceptionDetails) throw new Error('TEST_SCRIPT_ERROR');
        return r.result.value;
      };
      const ready=await evaluate('('+function(n){
        if(location.href!=='about:blank' || !document.body || document.body.children.length) return false;
        const b=document.createElement('button');
        b.textContent='Chrome Live CDP';
        b.onclick=()=>{document.title=n};
        document.body.append(b);
        return true;
      }.toString()+')('+JSON.stringify(marker)+')');
      if(!ready) throw new Error('TEST_TAB_CHANGED');
      output.clicked=await evaluate("location.href==='about:blank' && (document.querySelector('button').click(),true)");
      output.readBack=await evaluate('document.title')===marker;
    });
  } finally {
    const {targetInfo:t}=await chrome.call('Target.getTargetInfo',{targetId});
    if(t.targetId!==targetId||t.url!=='about:blank') throw new Error('TEST_TAB_CHANGED: 已保留发生导航的标签页。');
    await chrome.call('Target.closeTarget',{targetId});
    for(let i=0;i<12;i++){
      if(!(await chrome.pages()).some(t=>t.targetId===targetId)){output.closed=true;break}
      await new Promise(r=>setTimeout(r,80));
    }
  }
  if(!output.clicked||!output.readBack||!output.closed)throw new Error('PROOF_INCOMPLETE: '+JSON.stringify(output));
  return output;
}

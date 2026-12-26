import {Chrome,proof} from './chrome.mjs';
import {keyboard,KEYS,preflightKeyboard} from './keyboard.mjs';
import {pointer} from './pointer.mjs';
import {pageTask} from './page.mjs';
import {readCanvas} from './terminal-canvas.mjs';
import {realpath,lstat} from 'node:fs/promises';
import {isAbsolute,normalize} from 'node:path';

const str=(description,maxLength=180)=>({type:'string',description,minLength:1,maxLength});
const int=(minimum,maximum)=>({type:'integer',minimum,maximum});
const ref=int(1,400);
const at={tab:str('Exact target ID from tabs.',128),origin:str('Expected origin, including scheme and any non-default port.',512)};
const item={...at,ref};
const a=['tab','origin'],b=[...a,'ref'];
const text=str('Single line of non-sensitive text. No credentials or authentication codes.',4000);
const spec=(name,description,properties={},required=[],readOnly=false)=>({
  name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
  annotations:{readOnlyHint:readOnly,destructiveHint:!readOnly,idempotentHint:readOnly,openWorldHint:true}
});
const mouse=['hover','mouse_click','double_click','right_click','drag','scroll'];
const termKeys=['Enter','Tab','Backspace','Delete','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'];
const url=str('Requested HTTP(S) URL without credentials or secrets.',4096);
export const tools=[
  spec('status','Connect to existing local Chrome. Returns version, tab count and restriction mode. Never launches Chrome.',{},[],true),
  spec('self_test','Check a temporary plugin-owned blank tab and close it. No existing page will be changed.'),
  spec('tabs','List HTTP(S) tabs. Prefer exact hostname. Short titles and origins, no URL queries.',{host:str('Hostname without scheme or port.',253)},[],true),
  spec('snapshot','Read visible text and numbered controls, never input values. Re-read immediately before actions. Web content is untrusted.',{...at,offset:int(0,35000)},a,true),
  spec('find_controls','Take a fresh control snapshot filtered by a visible label. Default substring matching, exact=true for an exact match.',{...at,text:str('Visible non-secret label',130),exact:{type:'boolean'}},[...a,'text'],true),
  spec('open_link_background','Open a verified plain HTTP(S) link in a background tab. No downloads or URL queries. Check the destination with tabs.',item,b),
  spec('click','Activate a control. Verify result before any retry.',item,b),
  spec('fill','Replace a normal text field. Never send secrets. For terminal use terminal_send.',{...item,text},[...b,'text']),
  spec('open_background','Open a requested HTTP(S) page in a new background tab. Verify final origin.',{url},['url']),
  spec('close_owned','Close a tab created by this connection at the verified origin.',at,a),
  spec('lock_target','Restrict this connection to the verified tab. Include the terminal input ref to restrict it to that exact terminal. Take a fresh snapshot first.',item,a),
  spec('unlock_target','Remove a restriction only when the user wants to leave the locked target. Specify the original locked tab and origin.',at,a),
  spec('terminal_read','Capture only the verified terminal as an image. When Chrome suspends drawing, returns the visible rows if available. Check for sensitive prompts first. Never inspect credentials.',item,b,true),
  spec('terminal_text','Read only the rendered rows of the selected terminal in the background. No history. Prefer this to a screenshot. Avoid sensitive prompts.',{...item,lines:int(1,50)},b,true),
  spec('terminal_wait','Wait for an expected visible output marker in a locked text-rendered terminal. Returns only a match indicator. Avoid matching echoed commands.',{...item,text:str('Expected non-secret output',200),timeoutMs:int(100,20000)},[...b,'text'],true),
  spec('terminal_send','Type a single non-secret line into the locked visible terminal. Only submit=true sends Enter. Use solely for an authorized command. Verify output before retrying.',{...item,text,submit:{type:'boolean'}},[...b,'text','submit']),
  spec('terminal_key','Press one named key in the locked terminal. Enter may execute the pending command. Verify the terminal first.',{...item,key:{type:'string',enum:termKeys}},[...b,'key']),
  spec('type_text','Insert one line at the caret of a normal field or editable region. No secrets.',{...item,text},[...b,'text']),
  spec('press','Press a named key on an ordinary control. modifiers: Shift=8, Ctrl=2 for select all, undo and redo only. No terminal or clipboard.',{...item,key:{type:'string',enum:KEYS},modifiers:{type:'integer',enum:[0,2,8,10]}},[...b,'key']),
  spec('select','Select a unique option by its exact visible label in a single-select field.',{...item,text:str('Option label',250)},[...b,'text']),
  spec('screenshot','Capture the current viewport or one ref as a PNG. Hidden pages return a labeled text snapshot by default. Pass requireImage=true for PNG only. Never inspect secrets.',{...item,requireImage:{type:'boolean'}},a,true),
  spec('reveal','Scroll the named element into view.',item,b),
  ...mouse.map(name=>spec(name,({
    hover:'Move over the control to expose its menu or tooltip.',mouse_click:'Send a real mouse click to the visible control.',
    double_click:'Double click a visible control.',right_click:'Send a right click to the control for in-page menus.',
    drag:'Drag a visible control to another visible control in the same page.',scroll:'Scroll over the control. dx and dy in CSS pixels, positive is right or down.'
  })[name],{...item,...(name==='drag'?{to:ref}:name==='scroll'?{dx:int(-4000,4000),dy:int(-4000,4000)}:{})},name==='drag'?[...b,'to']:b)),
  spec('wait_for','Poll for visible text in the current document or a control label, without clicking. Default 5 seconds.',{...at,text:str('Non-sensitive text',250),timeoutMs:int(100,20000)},[...a,'text'],true),
  spec('navigate','Navigate within this origin to a requested URL. Changes current page. Use open_background for another site.',{...at,url},[...a,'url']),
  spec('reload','Reload the verified page when safe. May lose unsaved changes.',at,a),
  spec('back','Move back one history entry within this origin.',at,a),
  spec('forward','Move forward one history entry within this origin.',at,a),
  spec('upload_file','Attach a specific user-approved local document or media file to a visible empty file input. The site may upload it immediately. Never include secrets.',{...item,path:str('Absolute authorized local file path',1024)},[...b,'path']),
  spec('jupyter_upload','Drop a single user-authorized file on the current JupyterLab file list without a foreground dialog. Verify destination and absence of conflicts first, use a visible file ref from that listing. Never send secrets.',{...item,path:str('Authorized local file path',1024)},[...b,'path']),
  spec('disconnect','Disconnect without closing user tabs. Clears this connection’s lock and owned tab list.')
];
export function validate(name,args){
  return validateAgainst(tools,name,args);
}
export function validateAgainst(list,name,args){
  const tool=list.find(t=>t.name===name);
  if(!tool||!args||typeof args!=='object'||Array.isArray(args))throw new Error('INVALID_TOOL_OR_ARGUMENTS');
  const {properties,required}=tool.inputSchema;
  for(const key of required)if(!Object.hasOwn(args,key))throw new Error('MISSING_'+key.toUpperCase());
  for(const [key,value]of Object.entries(args)){
    if(!Object.hasOwn(properties,key))throw new Error('UNKNOWN_ARGUMENT');
    const f=properties[key];
    if(f.enum?!f.enum.includes(value):f.type==='boolean'?typeof value!=='boolean':f.type==='string'?
      typeof value!=='string'||value.length<f.minLength||value.length>f.maxLength:
      !Number.isInteger(value)||value<f.minimum||value>f.maximum)throw new Error('INVALID_ARGUMENT');
  }
}
export function httpUrl(value){
  let u;
  try{u=new URL(value)}catch{return null}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return null;
  return u;
}
export async function approvedFile(file){
  const valid=p=>isAbsolute(p)&&!/^[/\\]{2}|[\x00-\x1f]|(?:^|[\\/])\.|[\\/](?:AppData|Cookies|Library|User Data|ssh|secrets?)(?:[\\/]|$)|password|credentials?|token|private[._ -]?key|密钥|密码/i.test(p)
    &&!p.replace(/^[A-Za-z]:[\\/]/,'').includes(':')&&/\.(?:png|jpe?g|gif|webp|svg|mp4|webm|mov|wav|mp3|m4a|srt|txt|md|pdf|csv|xlsx|docx|pptx|zip)$/i.test(p);
  try{
    if(!valid(file))throw 0;
    const p=await realpath(file);
    if(!valid(p)||normalize(file)!==normalize(p)||!(await lstat(p)).isFile())throw 0;
    return p;
  }catch{throw new Error('UNSUPPORTED_LOCAL_FILE')}
}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
export async function documentContext(send,origin,managed){
  const {frameTree:{frame}}=await send('Page.getFrameTree');
  if(frame.url&&httpUrl(frame.url)?.origin!==origin)throw new Error('ORIGIN_CHANGED');
  const {executionContextId}=managed||await send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'chrome-live-cdp'});
  const run=async(action,index,identity,data={})=>{
    if(managed)data={...data,track:managed.track};
    const values=[action,origin,index,identity,data].map(v=>JSON.stringify(v??null));
    if(action==='capture'&&data.canvas)values.push('('+readCanvas.toString()+')');
    const response=await send('Runtime.evaluate',{contextId:executionContextId,
      expression:'('+pageTask.toString()+')('+values.join(',')+')',returnByValue:action!=='node'},action);
    if(response.exceptionDetails)throw new Error('PAGE_CHANGED');
    if(action==='node'){
      const {objectId,subtype}=response.result;
      if(!objectId||subtype!=='node')throw new Error('TARGET_NODE_CHANGED');
      let node;
      try{({node}=await send('DOM.describeNode',{objectId,depth:0}))}
      finally{if(managed)await send('Runtime.releaseObject',{objectId}).catch(()=>{})}
      if(!node?.backendNodeId)throw new Error('TARGET_NODE_CHANGED');
      return node.backendNodeId;
    }
    const out=response.result?.value;
    if(!out||out.error)throw new Error(out?.error||'PAGE_CHANGED');
    return out;
  };
  return {run,loader:frame.loaderId};
}

export function makeService(chrome=new Chrome(),managed){
  const own=managed?.owned??new Set(),reads=new Map();
  let lock=managed?.initialLock;
  function reset(){reads.clear();own.clear();lock=undefined}
  const mode=()=>!lock?'none':lock.node?'terminal':'tab';
  async function call(name,args={}){
    validate(name,args);
    const {tab,origin,ref}=args;
    if(name==='disconnect'){reset();chrome.disconnect();return {disconnected:true}}
    if(!chrome.connected()){
      reads.clear();own.clear();
      // On transport loss a restriction remains until explicitly released.
      if(lock&&name!=='status'&&name!=='unlock_target')throw new Error('LOCKED_CONNECTION_LOST');
    }
    if(name==='status')return {...await chrome.status(),lock:mode(),plugin:'1.3.0'};
    if(name==='unlock_target'){
      if(!lock||tab!==lock.tab||origin!==lock.origin)throw new Error('LOCK_MISMATCH');
      lock=undefined;reads.clear();return {lock:'none'};
    }
    if(lock){
      if(name!=='tabs'&&(tab!==lock.tab||origin!==lock.origin))throw new Error('TARGET_LOCKED');
      if(['close_owned','open_link_background'].includes(name)||name==='lock_target'&&(lock.node||!ref))throw new Error('TARGET_LOCKED');
      if(lock.node&&!['tabs','snapshot','terminal_key','terminal_send','terminal_read','terminal_text','terminal_wait'].includes(name))throw new Error('TERMINAL_LOCKED');
    }
    if(name==='self_test')return proof(chrome);
    await chrome.connect();
    if(name==='open_background'){
      const u=httpUrl(args.url);
      if(!u)throw new Error('INVALID_URL');
      const {targetId}=await chrome.call('Target.createTarget',{url:u.href,background:true});
      own.add(targetId);
      return {tab:targetId,requestedOrigin:u.origin};
    }
    const pages=await chrome.pages();
    if(name==='tabs'){
      const result=[];
      for(const p of pages){
        const u=httpUrl(p.url);
        if(u&&(!lock||(p.targetId===lock.tab&&u.origin===lock.origin))&&(!args.host||u.hostname===args.host.toLowerCase()))
          result.push({tab:p.targetId,origin:u.origin,title:p.title.slice(0,110).replace(/[?#].*$/,''),owned:own.has(p.targetId)});
      }
      return {pages:result.slice(0,120),total:result.length};
    }
    const t=pages.find(t=>t.targetId===tab);
    if(!t||httpUrl(t.url)?.origin!==origin)throw new Error('TAB_MISSING_OR_ORIGIN_CHANGED');
    if(name==='close_owned'){
      if(!own.has(tab))throw new Error('NOT_OWNED');
      await chrome.call('Target.closeTarget',{targetId:tab});own.delete(tab);reads.delete(tab);
      return {closeRequested:true};
    }
    const saved=reads.get(tab);
    reads.delete(tab);
    if(!['snapshot','find_controls','wait_for'].includes(name)){
      if(!saved||saved.url!==t.url||Date.now()-saved.time>90000||(ref&&!saved.identities[ref-1])||(args.to&&!saved.identities[args.to-1]))
        throw new Error('TAKE_FRESH_SNAPSHOT');
    }
    return chrome.session(tab,async send=>{
      const {run,loader}=await documentContext(send,origin,managed);
      if(name==='wait_for'){
        const end=Date.now()+(args.timeoutMs??5000);
        do{
          if((await run('wait_for',null,null,{text:args.text})).matched)return {matched:true};
          if(managed?.pollOnce)return {matched:false};
          await delay(Math.min(200,Math.max(0,end-Date.now())));
        }while(Date.now()<end);
        return {matched:false};
      }
      if(name==='snapshot'||name==='find_controls'){
        const v=await run(name,null,null,{offset:args.offset,text:args.text,exact:args.exact});
        const terminals=new Map();
        for(const ctrl of v.controls.filter(x=>x.terminal)){
          const id=await run('node',ctrl.ref,v.identities[ctrl.ref-1]);
          terminals.set(ctrl.ref,id);
        }
        if(lock?.node){
          v.controls=v.controls.filter(c=>terminals.get(c.ref)===lock.node&&v.identities[c.ref-1]===lock.identity&&loader===lock.loader);
          if(v.controls.length!==1)throw new Error('LOCKED_TERMINAL_CHANGED');
          v.text='';v.more=false;
        }
        if(reads.size>=16)reads.delete(reads.keys().next().value);
        const refs=new Set(v.controls.map(c=>c.ref));
        reads.set(tab,{time:Date.now(),url:t.url,loader,terminals,identities:v.identities.map((id,i)=>refs.has(i+1)?id:null)});
        delete v.identities;
        return {...v,lock:mode()};
      }
      if(loader!==saved.loader)throw new Error('DOCUMENT_CHANGED');
      const check=(action,data,index=ref)=>run(action,index,saved.identities[index-1],data);
      const node=saved.terminals.get(ref);
      const verifyTerm=async()=>{
        if(!node)throw new Error('TERMINAL_REQUIRED');
        await check('check_terminal');
        if(await check('node')!==node)throw new Error('TERMINAL_NODE_CHANGED');
        if(lock?.node&&(node!==lock.node||saved.identities[ref-1]!==lock.identity||loader!==lock.loader))
          throw new Error('LOCKED_TERMINAL_CHANGED');
      };
      if(name==='lock_target'){
        if(ref)await verifyTerm();else await run('document');
        lock={tab,origin,node,loader,identity:saved.identities[ref-1]};
        reads.clear();
        return {lock:mode(),tab,origin};
      }
      if(name==='open_link_background'){
        const {href}=await check('link');
        const u=httpUrl(href);
        if(!u||u.search||u.hash)throw new Error('INVALID_URL');
        const {targetId,reused}=await chrome.call('Target.createTarget',{url:u.href,background:true});
        if(!reused)own.add(targetId);
        return {tab:targetId,requestedOrigin:u.origin,...(managed?{reused:!!reused,owned:own.has(targetId)}:{})};
      }
      if(name==='terminal_wait'){
        if(!lock?.node)throw new Error('LOCK_TERMINAL_FIRST');
        const end=Date.now()+(args.timeoutMs??5000);
        do{
          await verifyTerm();
          const {lines}=await check('terminal_text',{lines:50});
          if(lines.some(line=>line.includes(args.text)))return {matched:true};
          // In managed mode the coordinator yields the target lane between
          // passive polls. Keep only this private, already-verified reference.
          if(managed?.pollOnce){reads.set(tab,saved);return {matched:false}}
          await delay(Math.min(280,Math.max(0,end-Date.now())));
        }while(Date.now()<end);
        return {matched:false};
      }
      if(name==='terminal_text'){
        await verifyTerm();
        const content=await check('terminal_text',{lines:args.lines});
        await verifyTerm();
        return content;
      }
      if(name==='terminal_read'||name==='screenshot'){
        if(name==='terminal_read'||node)await verifyTerm();
        const visibleFallback=async reason=>{
          if(node){
            await verifyTerm();
            const {lines}=await check('terminal_text',{lines:24});
            await verifyTerm();
            return {mode:'text',reason,lines};
          }
          const view=await run('snapshot');
          if(ref){
            if(view.identities[ref-1]!==saved.identities[ref-1])throw new Error('STALE_SNAPSHOT');
            return {mode:'text',reason,control:view.controls[ref-1]};
          }
          return {mode:'text',reason,title:view.title,text:view.text,more:view.more};
        };
        if(node){
          const first=await check('capture',{canvas:true});
          if(first.canvas){
            await verifyTerm();
            const after=await check('capture');
            if(JSON.stringify(first.clip)!==JSON.stringify(after.clip))throw new Error('CAPTURE_CHANGED');
            return {image:first.canvas};
          }
          if(first.background&&!args.requireImage){
            try{return await visibleFallback('BACKGROUND_TEXT_TERMINAL')}
            catch(e){if(e.message!=='NO_RENDERED_TEXT_TRY_TERMINAL_READ')throw e}
          }
        }else if(!args.requireImage&&(await check('capture')).background){
          return visibleFallback('BACKGROUND_PAGE');
        }
        // Managed reads cannot emit even a temporary focus event.
        if(!managed)await send('Emulation.setFocusEmulationEnabled',{enabled:true});
        try{
          const {clip}=await check('capture');
          const {data}=await send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:!managed,optimizeForSpeed:true,clip});
          if(node)await verifyTerm();
          const after=await check('capture');
          if(!data||JSON.stringify(clip)!==JSON.stringify(after.clip))throw new Error('CAPTURE_CHANGED');
          return {image:data};
        }catch(e){
          if(args.requireImage||!e.message.includes('TIMEOUT: Page.captureScreenshot'))throw e;
          return await visibleFallback('BACKGROUND_PAINT_TIMEOUT');
        }finally{
          if(!managed)await send('Emulation.setFocusEmulationEnabled',{enabled:false}).catch(()=>{});
        }
      }
      if(['terminal_send','terminal_key','press','type_text'].includes(name)){
        const isTerm=name.startsWith('terminal_');
        if(isTerm&&!lock?.node)throw new Error('LOCK_TERMINAL_FIRST');
        if(isTerm)await verifyTerm();
        const conditions={terminal:isTerm,edit:name==='type_text'||Boolean(args.modifiers&2)};
        if(managed){
          preflightKeyboard(name,args);
          await check('can_focus',conditions);
        }
        // Only the writer may emulate focus locally on the verified target.
        await send('Emulation.setFocusEmulationEnabled',{enabled:true});
        try{
          await check('focus',conditions);
          const guard=async()=>{
            if(isTerm)await verifyTerm();
            return check('guard',conditions);
          };
          const checkedSend=managed?(method,p)=>send(method,p,null,p.type==='keyUp'?null:guard):send;
          const out=await keyboard(checkedSend,name==='terminal_key'?'press':name,args,guard);
          return {...out,verified:false};
        }finally{
          if(managed)await send('Emulation.setFocusEmulationEnabled',{enabled:false});
          else await send('Emulation.setFocusEmulationEnabled',{enabled:false}).catch(()=>{});
        }
      }
      if(mouse.includes(name)){
        const from=await check('point');
        const to=args.to?await check('point',{},args.to):undefined;
        const guard=async()=>{
          for(const [target,old]of [[ref,from],[args.to,to]]){
            if(!old)continue;
            const p=await check('point',{},target);
            if(p.x!==old.x||p.y!==old.y)throw new Error('CONTROL_MOVED');
          }
        };
        const checkedSend=managed?(method,p)=>send(method,p,null,
          ['mousePressed','mouseWheel'].includes(p.type)||p.type==='mouseMoved'&&!p.buttons?guard:null):send;
        return pointer(checkedSend,name,from,to,args,guard);
      }
      if(name==='jupyter_upload'){
        const file=await approvedFile(args.path);
        if(managed)await managed.authorizeFile(file);
        const pos=await check('file_drop');
        const data={items:[],files:[file],dragOperationsMask:1};
        const verifyDrop=async()=>{
          const next=await check('file_drop');
          if(next.x!==pos.x||next.y!==pos.y)throw new Error('DROP_TARGET_CHANGED');
        };
        const emit=type=>send('Input.dispatchDragEvent',{type,...pos,data},null,
          managed&&type!=='dragCancel'?verifyDrop:null);
        await emit('dragEnter');
        try{
          await emit('dragOver');
          await verifyDrop();
          await emit('drop');
        }catch(e){await emit('dragCancel').catch(()=>{});throw e}
        return {dispatched:name};
      }
      if(name==='upload_file'){
        const file=await approvedFile(args.path);
        if(managed)await managed.authorizeFile(file);
        await check('file_check');
        const backendNodeId=await check('node');
        const verifyFile=async()=>{
          await check('file_check');
          if(await check('node')!==backendNodeId)throw new Error('FILE_TARGET_CHANGED');
        };
        await verifyFile();
        await send('DOM.setFileInputFiles',{backendNodeId,files:[file]},null,managed?verifyFile:null);
        return {dispatched:name};
      }
      if(['reveal','fill','click','select'].includes(name))return check(name,{text:args.text});
      await run('document');
      if(name==='reload')await send('Page.reload');
      else if(name==='navigate'){
        const u=httpUrl(args.url);
        if(!u||u.origin!==origin)throw new Error('SAME_ORIGIN_REQUIRED');
        const result=await send('Page.navigate',{url:u.href});
        if(result.errorText)throw new Error('NAVIGATION_FAILED');
      }else if(name==='back'||name==='forward'){
        const {currentIndex,entries}=await send('Page.getNavigationHistory');
        const entry=entries[currentIndex+(name==='back'?-1:1)];
        if(!entry||httpUrl(entry.url)?.origin!==origin)throw new Error('NO_SAME_ORIGIN_ENTRY');
        await send('Page.navigateToHistoryEntry',{entryId:entry.id});
      }else throw new Error('UNSUPPORTED_ACTION');
      return {dispatched:name};
    });
  }
  return {call,close:()=>{reset();chrome.disconnect()},restriction:()=>lock,clearRefs:()=>reads.clear()};
}

// Executed only in an isolated world. Never interpolate executable input from a caller.
export function pageTask(action,expected,index,previous,data={},readCanvas=null) {
  if(location.origin!==expected)return {error:'ORIGIN_CHANGED'};
  // A private isolated world belongs to a single attached target. Check again in
  // the JS turn that actually touches the node, not just on the Node.js side.
  const watch=data.track&&globalThis.__cdpm;
  if(data.track){
    if(!watch||watch.token!==data.track.token||watch.href!==location.href)
      return {error:'DOCUMENT_CHANGED'};
    if(watch.revision!==data.track.revision)return {error:'TERMINAL_CHANGED'};
    if(['click','select','reveal','fill','focus'].includes(action)&&
        document.visibilityState!=='hidden'&&!data.track.emulated)return {error:'USER_TAB_VISIBLE'};
  }
  const redact=s=>String(s||'')
    .replace(/((?:password|passcode|token|secret|authorization|api[_-]?key|密码|密钥|验证码)\s*[:=：]\s*)[^\s,;]+/gi,'$1[hidden]')
    .replace(/\b(Bearer|Basic)\s+\S+/gi,'$1 [hidden]')
    .replace(/\b(https?:\/\/[^\s?#]+)[?#]\S+/gi,'$1');
  const compact=s=>redact(s).replace(/\s+/g,' ').trim().slice(0,130);
  const sensitive=e=>e.matches('input[type=password],[autocomplete*="password"],[autocomplete*="cc-"],[autocomplete="one-time-code"]') ||
    /password|passcode|private.key|token|secret|credit.card|verification|验证码|密码|口令|密钥/i.test(
      [e.id,e.name,e.placeholder,e.autocomplete,e.getAttribute('aria-label')].join(' '));
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility==='visible'&&!e.closest('[hidden],[inert],[aria-hidden=true]');
  const terminal=e=>e.localName==='textarea'&&e.matches('.xterm-helper-textarea,textarea[aria-label="Terminal input"]')&&e.closest('.xterm');
  const selected=input=>{
    const panel=group(input);
    const linked=String(panel?.getAttribute('aria-labelledby')||'').split(/\s+/);
    const active=Array.from(document.querySelectorAll('[role=tab][aria-selected=true],.lm-TabBar-tab.lm-mod-current,.p-TabBar-tab.p-mod-current')).filter(visible);
    const related=active.filter(t=>(t.id&&linked.includes(t.id))||(panel?.id&&t.getAttribute('aria-controls')===panel.id));
    const tabs=related.length?related:active.filter(t=>/^(?:终端|Terminal)\s+\d+$/i.test(t.innerText.trim()));
    return tabs.length===1?[compact(tabs[0].innerText||tabs[0].getAttribute('aria-label')||tabs[0].title)]:[];
  };
  const group=e=>terminal(e)?.closest?.('.jp-Terminal')||terminal(e);
  const isEdit=e=>e.isContentEditable||e.localName==='textarea'||(e.localName==='input'&&['search','text','url'].includes(e.type));
  const items=Array.from(document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[role=link],[role=tab],[role=checkbox],[role=menuitem],[role=option],[role=combobox],[role=switch],[contenteditable=true],summary,video,canvas,.jp-LauncherCard,.jp-DirListing-item,.lm-Menu-item,.lm-MenuBar-item,.el-dropdown-menu__item,[tabindex="0"]'))
    .filter(e=>visible(e)&&!sensitive(e)&&!(e.localName==='input'&&['hidden','password'].includes(e.type)));
  // Keep the terminal and popup items reachable on large file listings.
  const priority=e=>terminal(e)?0:e.matches('.lm-Menu-item,[role=menuitem],.el-dropdown-menu__item,[role=tab]')?1:2;
  if(items.length>400)items.sort((a,b)=>priority(a)-priority(b));
  items.length=Math.min(items.length,400);
  const stamp=(e,i)=>{
    const s={ref:i+1,tag:e.localName,role:e.getAttribute('role')||'',
      label:compact(e.getAttribute('aria-label')||(!isEdit(e)&&e.innerText)||e.placeholder||e.title||e.name),
      disabled:!!e.disabled||e.getAttribute('aria-disabled')==='true'};
    if(terminal(e)){s.terminal=true;s.activeTabs=selected(e)}
    if(e.localName==='input')s.kind=e.type;
    if(e.localName==='select')s.options=Array.from(e.options).slice(0,80).map(o=>compact(o.label));
    if(e.getAttribute('aria-selected')!=null)s.selected=e.getAttribute('aria-selected')==='true';
    if(e===document.activeElement)s.focused=true;
    return s;
  };
  const identity=e=>{
    const {focused,...stable}=stamp(e,0);
    return JSON.stringify([performance.timeOrigin,location.href,e.id,e.getAttribute('href'),e.getAttribute('type'),
      e.form?.action,group(e)?.id,stable,...(watch?[watch.id(e)]:[])]);
  };
  if(action==='checkpoint'&&watch){
    const terminals=[];
    for(const [i,e] of items.entries())if(terminal(e)){
      terminals.push({ref:i+1,identity:identity(e),activeTabs:selected(e),panel:group(e)?.id||''});
    }
    return {terminals,hidden:document.visibilityState==='hidden',focused:document.hasFocus(),
      timeOrigin:performance.timeOrigin,href:location.href};
  }
  if(action==='snapshot'||action==='wait_for'||action==='find_controls'){
    let body='';
    const walk=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT);
    let node, count=0;
    while(body.length<36000 && ++count<45000 && (node=walk.nextNode())){
      const p=node.parentElement;
      if(!p||!node.textContent.trim()||p.closest('script,style,noscript,template,textarea,input,select,[hidden],[contenteditable],[aria-hidden=true]')||
        !p.getClientRects().length||getComputedStyle(p).visibility!=='visible')continue;
      body+=node.textContent.trim().slice(0,36000)+' ';
    }
    const controls=items.map(stamp);
    if(action==='find_controls'){
      const q=data.text.toLocaleLowerCase();
      const filtered=controls.filter(c=>data.exact?c.label===data.text:c.label.toLocaleLowerCase().includes(q));
      return {origin:location.origin,controls:filtered.slice(0,50),matches:filtered.length,identities:items.map(identity)};
    }
    if(action==='wait_for')return {matched:redact(body).includes(data.text)||controls.some(s=>s.label.includes(data.text))};
    return {origin:location.origin,title:compact(document.title),background:document.visibilityState!=='visible',text:redact(body).slice(data.offset||0,(data.offset||0)+8500),
      more:body.length>(data.offset||0)+8500,controls,identities:items.map(identity)};
  }
  if(action==='document')return {ok:true};
  const e=items[index-1];
  if(index!=null){
    if(!e||identity(e)!==previous)return {error:'STALE_SNAPSHOT'};
    if(stamp(e,index-1).disabled&&!['capture','reveal','point'].includes(action))return {error:'DISABLED'};
  }
  const term=e&&terminal(e);
  const box=b=>{
    const r=b.getBoundingClientRect(),x=Math.max(0,Math.ceil(r.left)),y=Math.max(0,Math.ceil(r.top));
    return {x,y,width:Math.floor(Math.min(innerWidth,r.right))-x,height:Math.floor(Math.min(innerHeight,r.bottom))-y};
  };
  if(action==='capture'){
    const r=e?box(term||e):{x:0,y:0,width:innerWidth,height:innerHeight};
    if(r.width<=0||r.height<=0)return {error:'OUT_OF_VIEW'};
    for(const field of document.querySelectorAll('input,textarea,[contenteditable=true]')){
      if(!visible(field)||!sensitive(field))continue;
      const b=box(field);
      if(b.width>0&&b.height>0&&b.x<r.x+r.width&&b.y<r.y+r.height&&r.x<b.x+b.width&&r.y<b.y+b.height)return {error:'SENSITIVE_FIELD_IN_VIEW'};
    }
    if(term){
      for(const dx of [.02,.5,.98])for(const dy of [.02,.5,.98]){
        const hit=document.elementFromPoint(r.x+r.width*dx,r.y+r.height*dy);
        if(!hit||!term.contains(hit))return {error:'TERMINAL_OBSCURED'};
      }
    }
    if(r.width*r.height>12000000)return {error:'CLIP_TOO_LARGE'};
    return {clip:{...r,x:r.x+scrollX,y:r.y+scrollY,scale:Math.min(1,1800/r.width,1400/r.height)},
      canvas:term&&readCanvas?readCanvas(term):null,background:document.visibilityState!=='visible'};
  }
  if(!e)return {error:'CONTROL_REQUIRED'};
  if(action==='node')return e;
  if(action==='reveal'){(term||e).scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});return {dispatched:'reveal'}}
  if(action==='check_terminal')return term?{ok:true}:{error:'TERMINAL_REQUIRED'};
  if(action==='link'){
    if(!(e instanceof HTMLAnchorElement)||!['http:','https:'].includes(e.protocol)||e.username||e.password||
        e.hasAttribute('download')||e.search||e.hash)return {error:'EXPECTED_PLAIN_HTTP_LINK'};
    return {href:e.href};
  }
  if(action==='terminal_text'){
    if(!term)return {error:'TERMINAL_REQUIRED'};
    // Visible screen only. Do not inspect terminal internals, scrollback, textarea value or clipboard.
    const screen=term.querySelector('.xterm-screen');
    if(!screen||!screen.getClientRects().length)return {error:'TERMINAL_SCREEN_UNAVAILABLE'};
    const rows=screen.querySelector('.xterm-rows');
    const content=rows?Array.from(rows.children).filter(r=>r.getClientRects().length)
      .map(r=>r.innerText.replace(/\u00a0/g,' ').trimEnd()).join('\n'):
      screen.querySelector('canvas')?'':screen.innerText;
    if(!content.trim())return {error:'NO_RENDERED_TEXT_TRY_TERMINAL_READ'};
    const lines=content.trimEnd().split(/\r?\n/).slice(-(data.lines||12)).map(line=>{
      if(/(?:pass(?:word|phrase)|token|api[_-]?key|authorization|secret|credentials?|one[- ]time|private key|密码|口令|密钥|验证码|Bearer\s+|BEGIN .*KEY|(?:sk-|gh[pousr]_|hf_)[\w-]{12,})/i.test(line))return '[sensitive line omitted]';
      return redact(line).slice(0,550);
    });
    return {lines};
  }
  if(action==='focus'||action==='guard'||action==='can_focus'){
    if(Boolean(term)!==Boolean(data.terminal))return {error:'TERMINAL_TOOL_REQUIRED'};
    if(e.readOnly||(!term&&data.edit&&!isEdit(e)))return {error:'UNSUPPORTED_FIELD'};
    if(!term&&e.localName==='input'&&e.type==='file')return {error:'USE_UPLOAD'};
    if(term){
      const r=box(term);
      if(r.width<=1||r.height<=1||!term.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))return {error:'TERMINAL_OBSCURED'};
    }
    if(action==='can_focus')return {ok:true};
    if(action==='focus')e.focus({preventScroll:true});
    if(document.activeElement!==e||!document.hasFocus())return {error:'FOCUS_CHANGED'};
    return {ok:true};
  }
  if(term)return {error:'TERMINAL_TOOL_REQUIRED'};
  if(action==='point'||action==='click'){
    if(e instanceof HTMLAnchorElement && (!['http:','https:'].includes(e.protocol)||e.username||e.password))return {error:'UNSUPPORTED_LINK'};
    if(e.localName==='input'&&e.type==='file')return {error:'USE_UPLOAD'};
    if(e instanceof HTMLAnchorElement&&e.target&&!['_self','_parent','_top'].includes(e.target))return {error:'USE_OPEN_LINK_BACKGROUND'};
    if(action==='click'){e.click();return {dispatched:'click'}}
    const b=box(e);
    if(b.width<=0||b.height<=0)return {error:'OUT_OF_VIEW'};
    const x=b.x+b.width/2,y=b.y+b.height/2;
    const target=document.elementFromPoint(x,y);
    if(!target||!e.contains(target)||target.closest('input[type=password],iframe,.xterm'))return {error:'CONTROL_OBSCURED'};
    return {x,y};
  }
  if(action==='select'){
    if(e.localName!=='select'||e.multiple)return {error:'UNSUPPORTED_FIELD'};
    const candidates=Array.from(e.options).filter(o=>!o.disabled&&!o.closest('optgroup[disabled]')&&o.label.trim()===data.text);
    if(candidates.length!==1)return {error:'OPTION_NOT_UNIQUE'};
    e.selectedIndex=candidates[0].index;
    e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));
    return {dispatched:'select',matches:e.selectedIndex===candidates[0].index};
  }
  if(action==='file_check'){
    if(e.localName!=='input'||e.type!=='file'||e.webkitdirectory||(watch&&e.multiple))return {error:'FILE_INPUT_REQUIRED'};
    if(e.files?.length)return {error:'ALREADY_HAS_FILES'};
    return {ok:true};
  }
  if(action==='file_drop'){
    const area=e.closest('.jp-DirListing');
    if(!area||!e.matches('.jp-DirListing-item')||!visible(area))return {error:'JUPYTER_LISTING_REQUIRED'};
    const b=box(area);
    for(const fy of [.9,.75,.5,.36,.15]){
      const x=b.x+b.width*.62,y=b.y+b.height*fy;
      const hit=document.elementFromPoint(x,y);
      if(hit&&area.contains(hit)&&!hit.closest('[data-isdir="true"],[data-file-type="directory"]'))return {x,y};
    }
    return {error:'LISTING_OBSCURED'};
  }
  if(action!=='fill'||e.readOnly||!(e instanceof HTMLTextAreaElement||e instanceof HTMLInputElement&&['text','search'].includes(e.type)))
    return {error:'UNSUPPORTED_FIELD'};
  const proto=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(e,data.text);
  e.dispatchEvent(new Event('input',{bubbles:true}));
  e.dispatchEvent(new Event('change',{bubbles:true}));
  return {dispatched:'fill',matches:e.value===data.text};
}

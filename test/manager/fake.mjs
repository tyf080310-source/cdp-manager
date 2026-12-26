// Deterministic protocol double. Runs the real pageTask and monitor in a vm using
// only our own fixture elements. It never imports Chrome, opens sockets or runs commands.
import {createContext,Script} from 'node:vm';

export const origin='https://demo.invalid';
const rect=x=>({left:x,top:10,right:x+62,bottom:50,width:62,height:40});
let backend=1;
class Element {
  constructor(page,tag,label,x,id){
    this.page=page;this.localName=tag;this.name='';this.id=id;this.innerText=label;this.nodeType=1;
    this.backend=++backend;this.x=x;this.type='';this.files=[];this.attrs={'aria-label':label};
  }
  getClientRects(){return [this.getBoundingClientRect()]}
  getBoundingClientRect(){return rect(this.x)}
  closest(q){
    if(q==='.xterm'&&this.terminal)return this;
    if(q==='.jp-Terminal'&&this.terminal)return this.panel;
    if(q==='.jp-DirListing'&&this.listing)return this;
    return null;
  }
  getAttribute(k){return this.attrs[k]??null}
  hasAttribute(k){return Object.hasOwn(this.attrs,k)}
  matches(q){
    return !!(this.terminal&&q.startsWith('.xterm-helper-textarea')||
      this.listing&&q==='.jp-DirListing-item');
  }
  contains(other){return other===this}
  querySelector(q){
    if(this.terminal&&q==='.xterm-screen')return {getClientRects:()=>[1],querySelector:()=>null,
      innerText:'演示进度 40%\n'+this.page.line+'\n'+this.page.buffer};
    return null;
  }
  querySelectorAll(){return []}
  focus(){this.page.active=this;this.page.focus++}
  click(){
    this.page.clicks++;
    if(this.id==='inc')this.page.count++;
    this.onclick?.();
  }
  dispatchEvent(){this.page.domEvents++}
  scrollIntoView(){this.page.scroll++}
}
class Input extends Element {
  set value(x){this.field=x}
  get value(){return this.field??''}
}
class Textarea extends Input {}
class Anchor extends Element {}

function reset(p,url){
  p.url=url;p.loader='loader-'+(++p.serial);p.visible=false;p.emulated=false;
  p.count=0;p.domEvents=0;p.scroll=0;p.clicks=0;p.focus=0;p.current=1;p.active=null;
  p.fires=[0,0];p.buffer='';p.line='';
  const el=(tag,label,x,id,Type=Element)=>new Type(p,tag,label,x,id);
  p.terms=[1,2].map(i=>{
    const field=el('textarea','Terminal input',10,'field'+i,Textarea);
    field.terminal=true;field.panel=el('div','',10,'p'+i);
    field.panel.attrs['aria-labelledby']='tab'+i;
    const tab=el('button','终端 '+i,10,'tab'+i);
    tab.attrs['aria-controls']='p'+i;
    return {field,tab};
  });
  const inc=el('button','记一次',90,'inc');
  const dest=el('button','终点',170,'dest');
  const field=el('input','普通字段',250,'field',Input);field.type='text';
  const select=el('select','选项',330,'select');
  select.options=[{label:'A',index:0,closest:()=>null},{label:'B',index:1,closest:()=>null}];
  const file=el('input','选择文件',410,'upload',Input);file.type='file';
  const listing=el('div','示例文件',490,'item');listing.listing=true;
  const link=el('a','静态链接',570,'link',Anchor);
  Object.assign(link,{href:origin+'/link',protocol:'https:'});
  link.attrs.href=link.href;
  p.rest=[inc,dest,field,select,file,listing,link];
  p.items=()=>[p.terms[p.current-1].field,...p.rest];
  const body={children:[],append(b){body.children.push(b)}};
  p.doc={body,title:'Local demo',
    get visibilityState(){return p.visible||p.emulated?'visible':'hidden'},
    get activeElement(){return p.active},hasFocus(){return p.emulated||p.visible},
    createElement:tag=>el(tag,'',10,'created'),
    querySelector:()=>body.children[0],
    querySelectorAll(q){
      if(q.startsWith('[role=tab][aria-selected'))return [p.terms[p.current-1].tab];
      if(q.startsWith('input,textarea,'))return p.items().filter(e=>['input','textarea'].includes(e.localName));
      return p.items();
    },
    createTreeWalker(){
      const texts=['累计 '+p.count,p.line,p.buffer];
      return {nextNode:()=>texts.length?{parentElement:inc,textContent:texts.shift()}:null};
    },
    elementFromPoint(x){return p.items().find(e=>e.x<=x&&x<=e.x+62)}
  };
}
function world(p){
  return createContext({document:p.doc,location:new URL(p.url),performance:{timeOrigin:p.serial},
    NodeFilter:{SHOW_TEXT:4},getComputedStyle:()=>({visibility:'visible'}),innerWidth:1024,innerHeight:768,
    scrollX:0,scrollY:0,HTMLTextAreaElement:Textarea,HTMLInputElement:Input,HTMLAnchorElement:Anchor,
    Event:class{},MutationObserver:class{observe(){}disconnect(){}}});
}

export class FakeChrome{
  constructor(){
    this.online=false;this.events=new Set();this.targets=new Map();this.sessions=new Map();
    this.seq=0;this.trace=[];this.scripts=new Map();
    this.add('one',origin+'/one?ticket=TEST_LINK_REDACT');
    this.add('two',origin+'/two');
    this.add('other','https://other.invalid/elsewhere');
  }
  add(id,url){
    const p={id,serial:0,history:[url],index:0};
    reset(p,url);this.targets.set(id,p);return p;
  }
  get(id){return this.targets.get(id)}
  observe(cb){this.events.add(cb);return ()=>this.events.delete(cb)}
  emit(m){for(const fn of this.events)fn(m)}
  connected(){return this.online}
  async hasPageWindow(){return this.targets.size>0}
  async connect(){this.online=true}
  async status(){this.online=true;return {browser:'Simulated/1',connected:true,pages:this.targets.size}}
  disconnect(){
    if(!this.online)return;
    this.online=false;this.sessions.clear();this.emit({method:'transport.closed'});
  }
  async pages(){
    if(!this.online)throw new Error('DISCONNECTED');
    return Array.from(this.targets.values(),p=>({type:'page',url:p.url,title:p.doc.title,targetId:p.id}));
  }
  forTab(id,fn){for(const [sid,s] of this.sessions)if(s.p.id===id)fn(sid,s)}
  switchTerminal(tab,i){
    this.get(tab).current=i;
    this.forTab(tab,(_sid,s)=>{if(s.ctx.__cdpm)s.ctx.__cdpm.revision++});
  }
  navigate(id,url,kind='navigate'){
    const p=this.get(id);
    if(kind==='navigate'){p.history.splice(++p.index);p.history.push(url)}
    reset(p,url);
    this.forTab(id,sid=>this.emit({method:'Page.frameNavigated',sessionId:sid,params:{frame:{id}}}));
  }
  closeTab(id){
    this.targets.delete(id);
    this.forTab(id,sid=>this.emit({method:'Target.detachedFromTarget',params:{sessionId:sid}}));
  }
  async session(tab,fn){
    const {sessionId}=await this.call('Target.attachToTarget',{targetId:tab});
    try{return await fn((method,p)=>this.call(method,p,sessionId))}
    finally{await this.call('Target.detachFromTarget',{sessionId})}
  }
  pauseOnce(predicate){
    let arrived,release;
    const waiting=new Promise(r=>{arrived=r}),held=new Promise(r=>{release=r});
    this.intercept=async(method,params,sid)=>{
      if(!predicate(method,params,sid))return;
      this.intercept=null;arrived();await held;
    };
    return {waiting,release};
  }
  async call(method,params={},sid){
    if(!this.online)throw new Error('DISCONNECTED');
    this.trace.push(method+(method==='Emulation.setFocusEmulationEnabled'?':'+params.enabled:''));
    const result=await this.perform(method,params,sid);
    if(this.intercept)await this.intercept(method,params,sid);
    return result;
  }
  async perform(method,a,sid){
    if(method==='Browser.getVersion')return {product:'Simulated/1'};
    if(method==='Target.getTargets')return {targetInfos:await this.pages()};
    if(method==='Target.getTargetInfo')return {targetInfo:(await this.pages()).find(t=>t.targetId===a.targetId)};
    if(method==='Browser.getWindowForTarget')return {windowId:7};
    if(method==='Target.createTarget'){
      if(!a.background||a.newWindow)throw new Error('FOREGROUND_DENIED');
      const id='test'+(++this.seq);this.add(id,a.url);return {targetId:id};
    }
    if(method==='Target.closeTarget'){this.closeTab(a.targetId);return {success:true}}
    if(method==='Target.attachToTarget'){
      const p=this.get(a.targetId),sessionId='sid'+(++this.seq);
      this.sessions.set(sessionId,{p,ctx:world(p),objects:new Map()});
      return {sessionId};
    }
    if(method==='Target.detachFromTarget'){this.sessions.delete(a.sessionId);return {}}
    const s=this.sessions.get(sid);
    if(!s)throw new Error('TARGET_DETACHED');
    const {p,ctx,objects}=s;
    switch(method){
      case 'Page.enable':return {};
      case 'Page.getFrameTree':return {frameTree:{frame:{id:p.id,url:p.url,loaderId:p.loader}}};
      case 'Page.createIsolatedWorld':return {executionContextId:42};
      case 'Runtime.evaluate':{
        let v;
        try{
          let script=this.scripts.get(a.expression);
          if(!script){
            if(this.scripts.size>450)this.scripts.clear();
            script=new Script(a.expression);
            this.scripts.set(a.expression,script);
          }
          v=script.runInContext(ctx);
        }catch{return {exceptionDetails:{},result:{}}}
        if(v instanceof Element&&!a.returnByValue){
          const objectId='n'+v.backend;objects.set(objectId,v);
          return {result:{objectId,subtype:'node'}};
        }
        return {result:{value:structuredClone(v)}};
      }
      case 'DOM.describeNode':return {node:{backendNodeId:objects.get(a.objectId).backend}};
      case 'Runtime.releaseObject':objects.delete(a.objectId);return {};
      case 'Page.captureScreenshot':return {data:'iVBORw0KGgo='};
      case 'Emulation.setFocusEmulationEnabled':p.emulated=a.enabled;return {};
      case 'Input.insertText':
        if(p.active?.terminal)p.buffer+=a.text;else p.active.value+=a.text;
        return {};
      case 'Input.dispatchKeyEvent':
        if(a.type==='keyDown'&&a.key==='Enter'&&p.active?.terminal){
          p.fires[p.current-1]++;p.line='提交 '+p.buffer;p.buffer='';
        }
        return {};
      case 'Input.dispatchMouseEvent':
        if(a.type==='mouseWheel')p.scroll++;
        if(a.type==='mouseReleased'&&a.clickCount)p.clicks++;
        return {};
      case 'Input.dispatchDragEvent':if(a.type==='drop')p.drops=(p.drops||0)+1;return {};
      case 'DOM.setFileInputFiles':p.items().find(e=>e.backend===a.backendNodeId).files=[{}];return {};
      case 'Page.reload':this.navigate(p.id,p.url,'reload');return {};
      case 'Page.navigate':this.navigate(p.id,a.url);return {};
      case 'Page.getNavigationHistory':return {currentIndex:p.index,entries:p.history.map((url,id)=>({url,id}))};
      case 'Page.navigateToHistoryEntry':p.index=a.entryId;this.navigate(p.id,p.history[p.index],'history');return {};
      default:throw new Error('UNEXPECTED_CDP');
    }
  }
}

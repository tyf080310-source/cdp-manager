import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pointer} from '../plugins/chrome-live-cdp/server/pointer.mjs';

const from = {x:10.5,y:20.25};
const to = {x:106.5,y:92.25};
function fixture({check,dispatch}={}) {
  const events=[], order=[];
  let calls=0;
  async function guard() {
    const value = await check?.(++calls);
    order.push('guard');
    return value;
  }
  async function send(method,params) {
    assert.equal(method,'Input.dispatchMouseEvent');
    order.push(params.type);
    events.push(params);
    await dispatch?.(params,events.length);
  }
  return {events,order,run:(action,args={},a=from,b=to)=>pointer(send,action,a,b,args,guard)};
}

test('hover sends one unpressed move with the supplied CSS coordinates only',async()=>{
  const f=fixture();
  assert.deepEqual(await f.run('hover',{}, {...from,button:'right',modifiers:4}), {dispatched:'hover'});
  assert.deepEqual(f.order,['guard','mouseMoved']);
  assert.deepEqual(f.events,[{type:'mouseMoved',...from,button:'none',buttons:0}]);
});

for (const [action,button,mask] of [['mouse_click','left',1],['right_click','right',2]]) {
  test(action+' uses native button states and rechecks after movement',async()=>{
    const f=fixture();
    assert.deepEqual(await f.run(action),{dispatched:action});
    assert.deepEqual(f.order,['mouseMoved','guard','mousePressed','mouseReleased']);
    assert.deepEqual(f.events.slice(1),[
      {type:'mousePressed',...from,button,buttons:mask,clickCount:1},
      {type:'mouseReleased',...from,button,buttons:0,clickCount:1}
    ]);
  });
}

test('double click uses increasing clickCount and a new guard before each press',async()=>{
  const f=fixture();
  assert.deepEqual(await f.run('double_click'),{dispatched:'double_click'});
  assert.deepEqual(f.order,['mouseMoved','guard','mousePressed','mouseReleased',
    'guard','mousePressed','mouseReleased']);
  assert.deepEqual(f.events.slice(1).map(e=>[e.buttons,e.clickCount]),[[1,1],[0,1],[1,2],[0,2]]);
});

test('stale second target cancels the second click without emitting another release',async()=>{
  const f=fixture({check:i=>{if(i===2)throw new Error('ORIGIN_CHANGED')}});
  await assert.rejects(f.run('double_click'),/ORIGIN_CHANGED/);
  assert.deepEqual(f.events.map(e=>e.type),['mouseMoved','mousePressed','mouseReleased']);
});

test('failed guard never presses or scrolls',async()=>{
  for (const action of ['hover','mouse_click','right_click','drag','scroll']) {
    for (const failure of [false,{error:'STALE_SNAPSHOT'},{ok:false}]) {
      const f=fixture({check:()=>failure});
      await assert.rejects(f.run(action,{dy:1}),/STALE_SNAPSHOT/);
      assert.deepEqual(f.events.map(e=>e.type), action==='hover'?[]:['mouseMoved']);
    }
  }
});

test('scroll accepts signed two-axis pixels, including a single specified axis',async()=>{
  for (const args of [{dx:4000,dy:-4000},{dy:1},{dx:-50}]) {
    const f=fixture();
    assert.deepEqual(await f.run('scroll',args),{dispatched:'scroll'});
    assert.deepEqual(f.order,['mouseMoved','guard','mouseWheel']);
    assert.deepEqual(f.events[1],{type:'mouseWheel',...from,button:'none',buttons:0,
      deltaX:args.dx??0,deltaY:args.dy??0});
  }
});

test('drag travels in bounded steps and releases at exactly the target',async()=>{
  for (const dest of [to,{x:0,y:0},{x:7040,y:9000}]) {
    const f=fixture();
    assert.deepEqual(await f.run('drag',{},from,dest),{dispatched:'drag'});
    assert.deepEqual(f.order.slice(0,3),['mouseMoved','guard','mousePressed']);
    const moves=f.events.slice(2,-1);
    assert.ok(moves.length>=2 && moves.length<=12);
    for (const [i,e] of moves.entries()) {
      assert.equal(e.type,'mouseMoved');
      assert.equal(e.button,'left');
      assert.equal(e.buttons,1);
      for (const axis of ['x','y'])
        assert.equal(e[axis],from[axis]+(dest[axis]-from[axis])*(i+1)/moves.length);
    }
    assert.deepEqual(f.events.at(-1),{type:'mouseReleased',...dest,button:'left',buttons:0,clickCount:1});
  }
});

test('reject invalid points, actions, missing guard and invalid scroll before dispatch',async()=>{
  const f=fixture();
  for (const invalid of [null,{},[],{x:-1,y:0},{x:0,y:NaN},{x:Infinity,y:1},{x:'3',y:2}]) {
    await assert.rejects(f.run('drag',{},from,invalid),/INVALID_POINTER_POINT/);
    await assert.rejects(f.run('hover',{},invalid),/INVALID_POINTER_POINT/);
  }
  await assert.rejects(f.run('drag',{},from,from),/EMPTY_DRAG/);
  await assert.rejects(f.run('Input.dispatchMouseEvent'),/INVALID_POINTER_ACTION/);
  await assert.rejects(pointer(()=>assert.fail(), 'mouse_click', from),/INVALID_POINTER_ACTION/);
  for (const args of [{},{dx:0,dy:0},{dx:1.2},{dx:4001},{dy:-4001},{dx:'0',dy:9},{dx:null,dy:1}])
    await assert.rejects(f.run('scroll',args),/INVALID_SCROLL_DELTA/);
  assert.deepEqual(f.order,[]);
});

test('uncertain press, drag move and release errors trigger a neutral release only',async()=>{
  for (const [action,index] of [['mouse_click',2],['right_click',3],['drag',4]]) {
    const f=fixture({dispatch:(event,i)=>{if(i===index)throw new Error('ACK_TIMEOUT')}});
    await assert.rejects(f.run(action),/ACK_TIMEOUT/);
    assert.equal(f.events.filter(e=>e.type==='mousePressed').length,1);
    const last=action==='drag'?f.events[2]:from;
    assert.deepEqual(f.events.at(-1),{type:'mouseReleased',x:last.x,y:last.y,
      button:action==='right_click'?'right':'left',buttons:0,clickCount:0});
  }
});

test('a disconnected channel reports unconfirmed release and does not retry repeatedly',async()=>{
  const f=fixture({dispatch:(event,i)=>{if(i>1)throw new Error('DISCONNECTED')}});
  await assert.rejects(f.run('drag'),e=>e.message==='POINTER_RELEASE_UNCONFIRMED' &&
    e.cause.message==='DISCONNECTED');
  assert.deepEqual(f.events.map(e=>e.type),['mouseMoved','mousePressed','mouseReleased']);
});

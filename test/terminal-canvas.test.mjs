import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { readCanvas } from '../plugins/chrome-live-cdp/server/terminal-canvas.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/axXs9sAAAAASUVORK5CYII=';
const rect = (left=10, top=12, width=120, height=60) =>
  ({left,top,width,height,right:left+width,bottom:top+height});
const visible = {visibility:'visible', display:'block', opacity:'1'};
function mock(bounds=rect()) {
  const source = [], draws = [], selectors = [];
  const screen = {style:visible, getBoundingClientRect:() => bounds,
    querySelectorAll(selector) { selectors.push(selector); return source; }};
  const term = {getBoundingClientRect:() => bounds,
    querySelector(selector) { selectors.push(selector); return screen; }};
  const add = (kind='text', image='ink', options={}) => {
    const r = options.bounds || bounds;
    const canvas = {
      parentElement:screen, width:2*r.width, height:2*r.height, image,
      className:kind ? 'xterm-'+kind+'-layer' : '',
      style:{...visible,...options.style}, getBoundingClientRect:() => r,
      getContext() { throw new Error('must not modify source'); },
    };
    source.push(canvas);
    return canvas;
  };
  let encodes = 0, image = 'blank';
  const ctx = {
    drawImage(c,...geometry) {
      draws.push([c.className,this.globalAlpha,...geometry]);
      if (c.image === 'lost') throw new Error('lost context');
      if (c.image !== 'transparent') image = c.image;
    },
    getImageData(x,y,w,h) {
      if (image === 'tainted') throw new Error('SecurityError');
      const data = new Uint8ClampedArray(w*h*4);
      // Mock two contrasting scan lines, either a single rectangle or many glyphs.
      const glyphs = image === 'ink' || image === 'opaqueInk';
      if (image === 'opaqueInk' || image === 'black')
        for(let i=3; i<data.length; i+=4) data[i]=255;
      const stroke = glyphs ? 8 : image === 'cursor' ? 12 : image === 'selection' ? 80 : 0;
      const count = glyphs ? 6 : 1;
      for (let j=2; j<4; ++j) for (let i=0; i<count; ++i) {
        const offset = (j*w + i*13 + 4)*4;
        data.fill(255,offset,offset+stroke*4);
      }
      return {data};
    }
  };
  const out = {
    getContext:type => type === '2d' ? ctx : null,
    toDataURL(type) { ++encodes; return 'data:'+type+';base64,'+png; }
  };
  const world = {term, innerWidth:5000, innerHeight:4000, getComputedStyle:item => item.style,
    document:{createElement:tag => tag === 'canvas' ? out : null}};
  // Test the standalone serialized function, with no dependencies from Node or the plugin.
  const run = () => runInNewContext('('+readCanvas.toString()+')(term)',world,{timeout:2000});
  return {run,add,out,world,draws,selectors,screen,term,encodes:() => encodes};
}

test('composes only visible screen layers by z-index and maps CSS coordinates to backing pixels', () => {
  const m = mock();
  m.add('cursor','transparent',{style:{zIndex:'3'}});
  m.add('text','ink',{style:{zIndex:'1'}});
  m.add('link','transparent',{style:{zIndex:'2',opacity:'0.5'},bounds:rect(24,18,32,12)});
  m.add('selection','transparent',{style:{zIndex:'2'}});
  for (const style of [{opacity:'0'}, {display:'none'}, {visibility:'hidden'}])
    m.add('cursor','lost',{style});
  m.add('cursor','lost',{bounds:rect(150,18,10,10)});
  assert.equal(m.run(),png);
  assert.deepEqual(m.selectors,[':scope > .xterm-screen','canvas']);
  assert.deepEqual(m.draws,[
    ['xterm-text-layer',1,0,0,240,120], ['xterm-link-layer',0.5,28,12,64,24],
    ['xterm-selection-layer',1,0,0,240,120], ['xterm-cursor-layer',1,0,0,240,120]
  ]);
  assert.equal(m.encodes(),1);
});

test('clamps both dimensions, preserves aspect ratio and clips to the viewport', () => {
  for (const [w,h,expected] of [[3000,1000,[1800,600]], [1000,2000,[700,1400]]]) {
    const m=mock(rect(0,0,w,h));
    m.add('webgl');
    assert.equal(m.run(),png);
    assert.deepEqual([m.out.width,m.out.height],expected);
  }
  const m = mock(rect(-15,-30,130,90));
  m.world.innerWidth=100;
  m.add('');
  assert.equal(m.run(),png);
  assert.deepEqual([m.out.width,m.out.height],[200,120]);
  assert.deepEqual(m.draws,[['',1,-30,-60,260,180]]);
});

test('opaque text on a dark WebGL background is visible even with constant alpha', () => {
  const m=mock();
  m.add('webgl','opaqueInk');
  assert.equal(m.run(),png);
  assert.equal(m.encodes(),1);
});

test('empty or lost WebGL buffers, tainted layers and blank images never get encoded', () => {
  for (const image of ['blank','black','lost','tainted','transparent','cursor','selection']) {
    const m=mock();
    m.add('webgl',image);
    m.add('cursor','transparent');
    assert.equal(m.run(),null,image);
    assert.equal(m.encodes(),0);
  }
});

test('rejects auxiliary layers alone, even if they appear to contain detailed strokes', () => {
  const m=mock();
  for (const kind of ['cursor','link','selection','underline']) m.add(kind);
  assert.equal(m.run(),null);
  assert.equal(m.encodes(),0);
  const hidden = mock();
  hidden.add('text');
  hidden.add('selection','selection');
  assert.equal(hidden.run(),null);
});

test('missing, hidden, nested and unusable screen layers fail closed', () => {
  for (const setup of [
    () => {}, m => {m.term.querySelector=()=>null;},
    m => {m.screen.style={...visible,display:'none'};m.add();},
    m => {m.add().parentElement={};}, m => {m.add().width=0;},
    m => {m.add().height=1000000;}, m => {m.add().style.clipPath='inset(50%)';},
    m => {m.add(); m.out.getContext=()=>null;}, m => {m.world.innerHeight=8;m.add();},
    m => {for(let i=0;i<13;i++) m.add();}
  ]) {
    const m=mock();
    setup(m);
    assert.equal(m.run(),null);
    assert.equal(m.encodes(),0);
  }
});

test('encoding failures, wrong formats and excessive data do not escape the function', () => {
  for (const encode of [()=>{throw new Error('SecurityError');}, ()=>'data:,',
    ()=>'data:image/jpeg;base64,'+png, ()=>'data:image/png;base64,invalid',
    ()=>'data:image/png;base64,'+png+'x'.repeat(5592408)]) {
    const m=mock();
    m.add();
    m.out.toDataURL=encode;
    assert.equal(m.run(),null);
  }
});

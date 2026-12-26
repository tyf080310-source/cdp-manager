import test from 'node:test';
import assert from 'node:assert/strict';
import { KEYS, keyboard } from '../plugins/chrome-live-cdp/server/keyboard.mjs';

function mock() {
  const events = [];
  const guard = async () => { events.push('guard'); };
  const send = async (method, params) => { events.push([method, params]); };
  const run = (action, args) => keyboard(send, action, args, guard);
  return {events, guard, send, run};
}

const keyEvent = 'Input.dispatchKeyEvent';
const enter = {key:'Enter', code:'Enter', modifiers:0, windowsVirtualKeyCode:13};
const enterDown = [keyEvent, {type:'keyDown', ...enter, text:'\r', unmodifiedText:'\r'}];
const enterUp = [keyEvent, {type:'keyUp', ...enter}];

test('Enter has one character event and one release on the same session', async () => {
  const {run, events} = mock();
  assert.deepEqual(await run('press', {key:'Enter'}), {dispatched:'press', submitted:true});
  assert.deepEqual(events, ['guard', enterDown, enterUp]);
});

test('every allowed non-letter key has a matching keyup, including Esc and Space', async () => {
  assert.ok(Object.isFrozen(KEYS));
  const codes = {Tab:9, Escape:27, Esc:27, Backspace:8, Delete:46, ArrowLeft:37, ArrowUp:38,
    ArrowRight:39, ArrowDown:40, Home:36, End:35, PageUp:33, PageDown:34, Space:32};
  for (const [key, vk] of Object.entries(codes)) {
    assert.ok(KEYS.includes(key));
    const {run, events} = mock();
    assert.deepEqual(await run('press', {key}), {dispatched:'press', submitted:false});
    const code = key === 'Esc' ? 'Escape' : key;
    const ev = {key:code === 'Space' ? ' ' : code, code, modifiers:0, windowsVirtualKeyCode:vk};
    const down = code === 'Space' ? {type:'keyDown', ...ev, text:' ', unmodifiedText:' '}
      : {type:'rawKeyDown', ...ev};
    assert.deepEqual(events, ['guard', [keyEvent, down], [keyEvent, {type:'keyUp', ...ev}]]);
  }
});

test('page editing shortcuts and selection use a mask without holding a modifier', async () => {
  for (const [key, modifiers, domKey, code] of [
    ['a',2,'a','KeyA'], ['Z',2,'z','KeyZ'], ['Y',2,'y','KeyY'], ['z',10,'Z','KeyZ'],
    ['ArrowLeft',8,'ArrowLeft','ArrowLeft'], ['Tab',8,'Tab','Tab']
  ]) {
    const {run, events} = mock();
    await run('press', {key, modifiers});
    assert.equal(events.length, 3);
    assert.equal(events[0], 'guard');
    for (const [i, type] of [[1,'rawKeyDown'], [2,'keyUp']]) {
      const [method, params] = events[i];
      assert.equal(method, keyEvent);
      assert.equal(params.type, type);
      assert.equal(params.key, domKey);
      assert.equal(params.code, code);
      assert.equal(params.modifiers, modifiers);
      assert.ok(!Object.hasOwn(params, 'text'));
    }
  }
});

test('clipboard, interrupts, browser actions and malformed modifiers never reach CDP', async () => {
  const {run, events} = mock();
  for (const key of ['C','D','c','d','v','x','w','l','r','t','Tab','Enter','Escape','Delete','Space'])
    await assert.rejects(run('press', {key, modifiers:2}));
  for (const [key, modifiers] of [
    ['Tab',1], ['ArrowLeft',1], ['a',0], ['z',4], ['Delete',8], ['Enter',8], ['a',10],
    ['z','2'], ['z',2.1], ['z',-2], ['z',2**32+2], ['Tab',null], ['Tab',false],
    ['F5',0], ['__proto__',0], ['constructor',0], ['Enter\n',0], [{},0]
  ]) await assert.rejects(run('press', {key, modifiers}));
  assert.deepEqual(events, []);
});

test('ordinary text and non-submitted terminal text preserve Unicode without echo', async () => {
  const text = '  晨汀 06 🌿 e\u0301  ';
  for (const [action, args] of [['type_text',{text}], ['terminal_send',{text}],
    ['terminal_send',{text,submit:false}], ['terminal_send',Object.assign(Object.create({submit:true}), {text})]]) {
    const {run, events} = mock();
    assert.deepEqual(await run(action, args), {dispatched:action, submitted:false});
    assert.deepEqual(events, ['guard', ['Input.insertText',{text}]]);
  }
});

test('only explicit Boolean true submits after a fresh focus check', async () => {
  const {run, events} = mock();
  const text = '中文参数';
  assert.deepEqual(await run('terminal_send', {text, submit:true}), {dispatched:'terminal_send', submitted:true});
  assert.deepEqual(events, ['guard', ['Input.insertText',{text}], 'guard', enterDown, enterUp]);
  events.length = 0;
  for (const submit of ['true','false',1,0,null,undefined,{},[]])
    await assert.rejects(run('terminal_send', {text, submit}), /INVALID_SUBMIT/);
  await assert.rejects(run('type_text', {text,submit:true}), /INVALID_SUBMIT/);
  assert.deepEqual(events, []);
});

test('controls, implicit newlines, hidden directions and malformed input are rejected', async () => {
  const {run, events} = mock();
  const invalid = ['\r', '\r\n', '\n', '\0', '\x1b', '\t', '\x7f', '\x85', '\u2028', '\u2029',
    '\u200B', '\u202E', '\u2067', '\uFEFF', '\uD800', '\uDC00'].map(c => '甲'+c+'乙');
  for (const text of [...invalid, '', '甲'.repeat(4001), 1, null, [], undefined])
    for (const action of ['type_text','terminal_send'])
      await assert.rejects(run(action, {text}), /INVALID_SINGLE_LINE_TEXT/);
  assert.deepEqual(events, []);
});

test('rejects obvious credential patterns without reprinting input', async () => {
  const {run, events} = mock();
  for (const text of ['密码：示例', '验证码=示例', 'token=example', 'api_key: example', 'Bearer example',
    '１２３４５６', '0000 0000 0000 0000', '-----BEGIN PRIVATE KEY-----']) {
    await assert.rejects(run('terminal_send', {text,submit:true}), {message:'SENSITIVE_TEXT_BLOCKED'});
  }
  assert.deepEqual(events, []);
});

test('a stale target blocks all input and can block submit independently', async () => {
  const {send, events} = mock();
  for (const result of [false, null, {ok:false}, {error:'stale'}]) {
    for (const [action,args] of [['press',{key:'Enter'}], ['type_text',{text:'甲'}]])
      await assert.rejects(keyboard(send, action, args, async () => result), /KEYBOARD_TARGET_CHANGED/);
  }
  assert.deepEqual(events, []);
  let checks = 0;
  await assert.rejects(keyboard(send, 'terminal_send', {text:'甲', submit:true}, async () => {
    if (++checks === 2) throw new Error('STALE_TARGET');
  }), /TEXT_INSERTED_ENTER_NOT_SENT/);
  assert.equal(checks, 2);
  assert.deepEqual(events, [['Input.insertText',{text:'甲'}]]);
});

test('uncertain dispatch attempts release once and never retries the action', async () => {
  for (const failOn of ['keyDown','keyUp']) {
    const {guard, events, send} = mock();
    await assert.rejects(keyboard(async (method, params) => {
      await send(method, params);
      if (params.type === failOn) throw new Error('untrusted details');
    }, 'press', {key:'Enter'}, guard),
    {message:failOn === 'keyDown' ? 'KEY_DOWN_RESULT_UNKNOWN' : 'KEY_RELEASE_UNCONFIRMED'});
    assert.deepEqual(events, ['guard', enterDown, enterUp]);
  }
});

test('a failed insertion never echoes its payload or sends Enter', async () => {
  const {guard, events} = mock();
  await assert.rejects(keyboard(async (method, params) => {
    events.push(method);
    throw new Error(params.text);
  }, 'terminal_send', {text:'不应回显', submit:true}, guard), {message:'TEXT_INSERT_RESULT_UNKNOWN'});
  assert.deepEqual(events, ['guard', 'Input.insertText']);
});

test('no arbitrary CDP passthrough or unguarded operation', async () => {
  const {send, events, run} = mock();
  await assert.rejects(run('Runtime.evaluate', {}), /UNSUPPORTED_KEYBOARD_ACTION/);
  await assert.rejects(run('Input.dispatchKeyEvent', {}), /UNSUPPORTED_KEYBOARD_ACTION/);
  await assert.rejects(run('press', null), /INVALID_KEYBOARD_REQUEST/);
  await assert.rejects(keyboard(send, 'press', {key:'Enter'}), /INVALID_KEYBOARD_REQUEST/);
  assert.deepEqual(events, []);
});

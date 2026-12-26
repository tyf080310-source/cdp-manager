// Only the caller knows the verified target. Recheck it immediately before every input.
// Modifier bits are part of the event; we never hold down a separate Ctrl or Shift key.
const keys = new Map([
  ['Enter',13], ['Tab',9], ['Escape',27], ['Esc',27], ['Backspace',8], ['Delete',46],
  ['ArrowLeft',37], ['ArrowUp',38], ['ArrowRight',39], ['ArrowDown',40],
  ['Home',36], ['End',35], ['PageUp',33], ['PageDown',34], ['Space',32],
  ['a',65], ['A',65], ['z',90], ['Z',90], ['y',89], ['Y',89]
]);
export const KEYS = Object.freeze([...keys.keys()]);
const shiftKeys = new Set(['Tab','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown']);
const ctrlKeys = new Set(['A','Y','Z']);
const CTRL = 2, SHIFT = 8;

function describe(key, modifiers) {
  if (!keys.has(key) || !Number.isInteger(modifiers)) throw new Error('INVALID_KEY');
  const upper = key.toUpperCase();
  const edit = ctrlKeys.has(upper);
  // Alt, Meta, app commands, clipboard keys and Ctrl+Tab are intentionally unavailable.
  const allowed = edit
    ? modifiers === CTRL || (upper === 'Z' && modifiers === (CTRL | SHIFT))
    : modifiers === 0 || (modifiers === SHIFT && shiftKeys.has(key));
  if (!allowed) throw new Error('UNSUPPORTED_KEY_COMBINATION');
  const code = edit ? 'Key' + upper : key === 'Esc' ? 'Escape' : key;
  const domKey = edit ? (modifiers & SHIFT ? upper : key.toLowerCase())
    : code === 'Space' ? ' ' : code;
  const event = {key:domKey, code, modifiers, windowsVirtualKeyCode:keys.get(key)};
  // Chromium needs the char portion for Enter in text fields. Never duplicate it via insertText.
  const text = code === 'Enter' ? '\r' : code === 'Space' ? ' ' : '';
  const down = text ? {type:'keyDown', ...event, text, unmodifiedText:text}
    : {type:'rawKeyDown', ...event};
  return {down, up:{type:'keyUp', ...event}};
}

function validateText(text) {
  if (typeof text !== 'string' || text.length < 1 || text.length > 4000 ||
      /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}\u200B\uFEFF]/u.test(text))
    throw new Error('INVALID_SINGLE_LINE_TEXT');
  // Defense in depth. The service must also exclude sensitive fields and prompts.
  const normalized = text.normalize('NFKC').replace(/\p{Cf}/gu,'');
  if (/(?:password|passwd|passcode|secret|token|api[-_ ]?key|authorization|one[-_ ]?time[-_ ]?code|otp|密码|验证码|口令|密钥)\s*["']?\s*[:=]\s*\S/i.test(normalized) ||
      /-----BEGIN [^-\r\n]*PRIVATE KEY-----|\bBearer\s+\S+|\b(?:sk-|gh[pousr]_|hf_)[\w-]{12,}|\beyJ[\w-]{10,}\.[\w-]+\.[\w-]+/i.test(normalized) ||
      /^\s*\d{4,8}\s*$|(?:^|[^\d])(?:\d[ -]?){12,18}\d(?!\d)/u.test(normalized))
    throw new Error('SENSITIVE_TEXT_BLOCKED');
}

async function check(guard) {
  const result = await guard();
  if (result === false || result === null || result?.ok === false || result?.error)
    throw new Error('KEYBOARD_TARGET_CHANGED');
}

// Managed callers reject invalid input before even a page-local focus change.
// keyboard() still checks again at its own API boundary.
export function preflightKeyboard(action,args){
  if(action==='press'||action==='terminal_key')describe(args.key,args.modifiers??0);
  else if(action==='type_text'||action==='terminal_send')validateText(args.text);
  else throw new Error('UNSUPPORTED_KEYBOARD_ACTION');
}

async function tap(send, guard, event) {
  await check(guard);
  try {
    await send('Input.dispatchKeyEvent', event.down);
  } catch {
    // A dropped response does not imply that the keyDown was not delivered.
    throw new Error('KEY_DOWN_RESULT_UNKNOWN');
  } finally {
    // Even after navigation, always attempt to release on the original CDP session.
    try {
      await send('Input.dispatchKeyEvent', event.up);
    } catch {
      throw new Error('KEY_RELEASE_UNCONFIRMED');
    }
  }
}

export async function keyboard(send, action, args, guard) {
  if (typeof guard !== 'function' || typeof send !== 'function' ||
      !args || typeof args !== 'object' || Array.isArray(args))
    throw new Error('INVALID_KEYBOARD_REQUEST');
  if (action === 'press') {
    const {key, modifiers = 0} = args;
    await tap(send, guard, describe(key, modifiers));
    return {dispatched:action, submitted:key === 'Enter'};
  }
  if (action !== 'type_text' && action !== 'terminal_send')
    throw new Error('UNSUPPORTED_KEYBOARD_ACTION');
  if (Object.hasOwn(args,'submit') &&
      (action !== 'terminal_send' || typeof args.submit !== 'boolean'))
    throw new Error('INVALID_SUBMIT');
  const submit = action === 'terminal_send' && Object.hasOwn(args,'submit') && args.submit === true;
  const {text} = args;
  validateText(text);
  await check(guard);
  try {
    await send('Input.insertText', {text});
  } catch {
    // Never include text or the transport's raw error payload in tool responses.
    throw new Error('TEXT_INSERT_RESULT_UNKNOWN');
  }
  if (submit) {
    try { await tap(send, guard, describe('Enter', 0)); }
    catch (err) {
      if (['KEY_DOWN_RESULT_UNKNOWN','KEY_RELEASE_UNCONFIRMED'].includes(err.message)) throw err;
      throw new Error('TEXT_INSERTED_ENTER_NOT_SENT: 已输入但未按回车，先核对终端。', {cause:err});
    }
  }
  return {dispatched:action, submitted:submit};
}

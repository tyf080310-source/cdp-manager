// One explicit allowlist. Adding a tool to the single-client plugin never grants it here.
import {tools, validateAgainst} from '../tools.mjs';

export const VERSION = '1.3.0-manager.1';
export const reads = new Set([
  'snapshot', 'find_controls', 'terminal_read', 'terminal_text', 'terminal_wait',
  'screenshot', 'wait_for'
]);
export const writes = new Set([
  'open_link_background', 'click', 'fill', 'close_owned', 'terminal_send', 'terminal_key',
  'type_text', 'press', 'select', 'reveal', 'hover', 'mouse_click', 'double_click',
  'right_click', 'drag', 'scroll', 'navigate', 'reload', 'back', 'forward',
  'upload_file', 'jupyter_upload'
]);
export const creation = new Set(['open_background', 'self_test']);
export const scoping = new Set(['lock_target', 'unlock_target']);
export const fresh = new Set(['snapshot', 'find_controls', 'wait_for', 'unlock_target']);
export const navigation = new Set(['navigate', 'reload', 'back', 'forward', 'close_owned']);
export const changesPage = name => writes.has(name) || creation.has(name);
const basic = new Set(['status', 'tabs', 'disconnect']);
const string = (description, maxLength=128) => ({type:'string',minLength:1,maxLength,description});
const int = (minimum,maximum) => ({type:'integer',minimum,maximum});
const lease = {
  lease: string('Opaque handle returned by lease_acquire on THIS connection.'),
  generation: int(1,Number.MAX_SAFE_INTEGER)
};
const permit = {permit:string('Single-use creation permit issued in the local console, see status.')};
const snapshot = {snapshotId:string('One-use ID of the latest snapshot or find_controls result on this lease.')};
const target = {
  browser:string('Current connection instance from status or manager_targets.'),
  tab:string('Exact CDP target ID. Omit only for a unique site match or an explicit alias.'),
  origin:string('Exact HTTP(S) origin, including a non-default port.',512),
  alias:string('Optional user-defined target alias.',40),
  mode:{type:'string',enum:['read','write']}
};
const ttl = {ttlMs:int(500,600000)};
const make = (name,description,properties,required,readOnly=false) => ({
  name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
  annotations:{readOnlyHint:readOnly,destructiveHint:!readOnly,idempotentHint:readOnly,openWorldHint:true}
});

function managedSpec(t) {
  const n=t.name;
  if (basic.has(n)) return {...t,description:({
    status:'Inspect this pipe session, browser identity and approved rights. No implicit Chrome launch or reconnect.',
    tabs:'List approved targets only. Prefer an exact hostname. No page activation.',
    disconnect:'Forget this client, its grants, leases and ownership only. No user tabs are closed.'
  })[n]};
  const scoped=reads.has(n)||writes.has(n)||scoping.has(n);
  if (!scoped&&!creation.has(n)) return null;
  const extra={
    ...(scoped?lease:{}),
    ...(scoped&&!fresh.has(n)?snapshot:{}),
    ...(creation.has(n)||n==='open_link_background'?permit:{})
  };
  const suffix = n==='unlock_target'?' This also releases the managed lease.':
    n==='lock_target'?' Narrows an existing lease only.':
    n==='open_background'?' Reuse a unique matching target. Requires a console permit.':
    writes.has(n)?' Requires exclusive write access and a hidden tab.':'';
  return make(n,t.description+suffix,{...t.inputSchema.properties,...extra},
    [...t.inputSchema.required,...Object.keys(extra)],reads.has(n));
}
export const managedTools=[
  ...tools.map(managedSpec).filter(Boolean),
  make('manager_targets','List approved targets, aliases, browser and window IDs. Never activates a tab.',
    {host:string('Exact hostname',253),alias:target.alias,origin:target.origin},[],true),
  make('lease_check','Check for a conflicting writer or unresolved dispatch without taking a lease.',
    target,['browser','origin','mode'],true),
  make('lease_acquire','Acquire one read or exclusive write lease for the verified document. Default 60 seconds. A terminal alias automatically narrows scope.',
    {...target,...ttl},['browser','origin','mode']),
  make('lease_list','Show approved occupancy, remaining time and receipts in Chinese. No lease secrets.',{},[],true),
  make('lease_renew','Renew the same unexpired grant after revalidating the target.',
    {...lease,...ttl},Object.keys(lease)),
  make('lease_release','Release this lease only. Repeated release never affects a later generation.',
    lease,Object.keys(lease))
];
export function validateManaged(name,args) {
  validateAgainst(managedTools,name,args);
}
export function baseArgs(name,args) {
  const original=tools.find(t=>t.name===name);
  if (!original) throw new Error('UNSUPPORTED_ACTION');
  return Object.fromEntries(Object.entries(args).filter(([k])=>Object.hasOwn(original.inputSchema.properties,k)));
}
export function code(e) {
  // No CDP payloads, file paths, URLs, page-generated strings or user inputs go into the wire error.
  return String(e?.message||'').match(/^([A-Z][A-Z0-9_]{1,63})(?=[:\s]|$)/)?.[1]||'MANAGER_FAILED';
}

import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';
import {homedir} from 'node:os';

export const random = (bytes=24)=>randomBytes(bytes).toString('hex');
export const nonce = s=>typeof s==='string'&&/^[a-f0-9]{48}$/.test(s);
export const sign = (secret,role,a,b) => createHmac('sha256',Buffer.from(secret,'hex'))
  .update('cdpm-v1/'+role+'/'+a+'/'+b).digest('hex');
export const verify = (expected,actual) => typeof actual==='string'&&/^[a-f0-9]{64}$/.test(actual)
  && timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(actual,'hex'));

export function stateDirectory() {
  const root=process.env.LOCALAPPDATA||join(homedir(),'AppData','Local');
  if(process.platform!=='win32'||!/^[a-z]:[\\/]/i.test(root))throw new Error('WINDOWS_LOCAL_PROFILE_REQUIRED');
  return join(root,'ChromeLiveCDP-Manager');
}
export const endpointPath = dir=>join(dir,'endpoint.json');

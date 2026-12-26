import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=dirname(fileURLToPath(import.meta.url));
export const sha=data=>createHash('sha256').update(data).digest('hex');

export function audit(){
  const files={};
  const code=['manager.mjs','managed-mcp.mjs','show-config.mjs','self-check.mjs','integrity.mjs'];
  for(const sub of ['plugins/chrome-live-cdp/server','plugins/chrome-live-cdp/server/manager','test/manager']){
    for(const name of readdirSync(join(root,sub)))if(/\.(?:cs|mjs)$/.test(name))code.push(sub+'/'+name);
  }
  for(const path of code.sort()){
    const data=readFileSync(join(root,path));
    files[path]=sha(data);
    const body=data.toString('utf8');
    if(path!=='integrity.mjs'&&/--headless|--user-data-dir|--remote-debugging-port|chrome\.exe|--profile-directory/i.test(body))
      throw new Error('ALTERNATE_BROWSER_PATH');
    if((path==='manager.mjs'||path.startsWith('plugins/'))&&/Target\.activateTarget|Page\.bringToFront|Browser\.setWindowBounds|Browser\.close/.test(body))
      throw new Error('FOREGROUND_ACTION_PRESENT');
  }
  const manifest=join(root,'SHA256.json');
  if(existsSync(manifest)){
    const expected=JSON.parse(readFileSync(manifest,'utf8'));
    for(const p of Object.keys(files))if(expected[p]!==files[p])throw new Error('BUNDLE_CHANGED');
    for(const [p,h] of Object.entries(expected)){
      if(!/^[^:\\]+$/u.test(p)||p.startsWith('/')||p.split('/').includes('..'))throw new Error('INVALID_MANIFEST');
      if(sha(readFileSync(join(root,p)))!==h)throw new Error('BUNDLE_CHANGED');
    }
  }
  return files;
}

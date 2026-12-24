import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {redact} from './privacy.mjs';
import {maskTokens,readable} from './task-output.mjs';

// Keys, passwords and tokens that the built-in rules know.
export function withoutKeys(text){
  return redact(maskTokens(text))
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,'[redacted]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,'[redacted]')
    .replace(/((?:token|password|secret|authorization)["']?\s*[:=]\s*["']?)[^"\s,]+/gi,'$1[redacted]');
}
export const diagnostic=value=>withoutKeys(readable(String(value))).slice(-3000);

// Keep the last 100 events per PR, including incomplete runs across restarts.
export function prLog(repo,root=join(homedir(),'.branch-valet','pr-logs')){
  const dir=join(root,createHash('sha256').update(repo).digest('hex'));
  function file(number){
    if(!Number.isSafeInteger(number)||number<1)throw Error('Invalid PR number');
    return join(dir,number+'.json');
  }
  function read(number){
    try{return JSON.parse(readFileSync(file(number),'utf8'));}
    catch(error){if(error.code==='ENOENT')return [];throw error;}
  }
  function record(pr,provider,role,message){
    const path=file(pr.number);
    const events=read(pr.number);
    const line=[new Date().toISOString(),provider,role,pr.headRefOid.slice(0,10),diagnostic(message)].join(' · ');
    events.unshift(line);
    mkdirSync(dir,{recursive:true,mode:0o700});
    const temp=path+'.'+process.pid+'.tmp';
    writeFileSync(temp,JSON.stringify(events.slice(0,100)),{mode:0o600});
    renameSync(temp,path);
  }
  return {read,record};
}

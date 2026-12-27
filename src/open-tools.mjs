// The dashboard and the Duet connector open once each on this computer. Each one leaves its
// process number in a small file while it is open.
import {mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join} from 'node:path';
import {bridgeRoot} from './bridge.mjs';
import {runs} from './open-consoles.mjs';
import {locked} from './resource-registry.mjs';

const folder=()=>join(process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet'),'open');
export const SINGLE={
  dashboard:{name:'The dashboard',script:/live-dashboard\.mjs/,file:()=>join(folder(),'dashboard.pid')},
  duet:{name:'BranchValet Duet',script:/duet\.mjs/,file:()=>join(bridgeRoot(),'duet.pid')}
};
const owner=file=>{try{return Number(readFileSync(file,'utf8'))||0;}catch(error){if(error.code==='ENOENT')return 0;throw error;}};

// After a crash the file stays, and another program can get the number.
export async function isOpen(tool,running=runs){
  const pid=owner(SINGLE[tool].file());
  return pid>0&&await running(pid,SINGLE[tool].script);
}

// Fails when it is already open. The file goes away when this process ends by itself.
export async function openOnce(tool,{running=runs,pid=process.pid}={}){
  const {name,script,file}=SINGLE[tool],own=file();
  for(;;){
    const before=owner(own);
    if(before&&before!==pid&&await running(before,script))throw Error(name+' is already open in another terminal.');
    // Of two that start together only one writes, and the other looks again.
    const mine=await locked(folder(),()=>{
      if(owner(own)!==before)return false;
      mkdirSync(dirname(own),{recursive:true,mode:0o700});writeFileSync(own,String(pid),{mode:0o600});
      return true;
    },name+' could not be opened. Try again.');
    if(mine)break;
  }
  const close=()=>{if(owner(own)===pid)rmSync(own,{force:true});};
  process.once('exit',close);
  return close;
}

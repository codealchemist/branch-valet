// Issues and pull requests that you set aside. Nothing starts on a paused one, by
// hand or by Auto Send, until you resume it. It is saved beside the workflow record,
// which the agent's process rewrites while it works, so it outlives the console.
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {workflow} from './workflow.mjs';

// agent is the one that pausing stopped, so that resuming continues its work.
export function itemPause(repo,number,pr=false){
  const {dir}=workflow(repo,number,pr),file=join(dir,'pause.json');
  return {
    read(){try{return JSON.parse(readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}},
    save({agent}={}){
      mkdirSync(dir,{recursive:true,mode:0o700});
      const temp=file+'.'+process.pid;
      writeFileSync(temp,JSON.stringify({at:Date.now(),agent}),{mode:0o600});renameSync(temp,file);
    },
    clear(){rmSync(file,{force:true});}
  };
}

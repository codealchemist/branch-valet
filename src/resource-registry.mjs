import {mkdirSync,readFileSync,readdirSync,writeFileSync,renameSync,unlinkSync,rmdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

export function alive(pid){
  try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}
}

// Publish a nonempty directory atomically. A contender can only remove the
// unique marker it observed for a dead owner, never a successor's marker.
// run receives a temporary file name for its own atomic writes.
export async function locked(dir,run,busy='Resource registry busy'){
  const lock=join(dir,'lock');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const token=process.pid+'-'+randomUUID(),tmp=join(dir,token);
  mkdirSync(tmp,{mode:0o700});
  writeFileSync(join(tmp,token),'');
  let acquired=false;
  try{
    for(let i=0;i<400;i++){
      try{renameSync(tmp,lock);acquired=true;break;}
      catch(e){if(!['ENOTEMPTY','EEXIST'].includes(e.code))throw e;}
      try{
        const [owner]=readdirSync(lock);
        if(owner&&!alive(Number(owner.split('-')[0])))unlinkSync(join(lock,owner));
      }catch(e){if(e.code!=='ENOENT')throw e;}
      await wait(15);
    }
    if(!acquired)throw Error(busy);
    return run(tmp);
  }finally{
    const folder=acquired?lock:tmp;
    unlinkSync(join(folder,token));
    // A competing rename can already have replaced the empty directory.
    try{rmdirSync(folder);}catch(e){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code))throw e;}
  }
}

export function registry(dir=join(process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet'),'resources')){
  const file=join(dir,'jobs.json');
  function read(){
    try{return JSON.parse(readFileSync(file,'utf8'));}
    catch(e){if(e.code==='ENOENT')return {jobs:[]};throw e;}
  }
  const update=change=>locked(dir,tmp=>{
    const state=read();
    const result=change(state);
    if(result?.then)throw Error('Registry updates must be synchronous');
    writeFileSync(tmp,JSON.stringify(state),{mode:0o600});
    renameSync(tmp,file);
    return result;
  });
  return {read,update};
}

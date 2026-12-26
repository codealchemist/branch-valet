import {createHash,randomUUID} from 'node:crypto';
import {createReadStream,openSync,closeSync,mkdirSync,readFileSync,writeFileSync,renameSync,statSync,unlinkSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {spawn} from 'node:child_process';
import {resources} from './resource-scheduler.mjs';

export const publicDatabase='https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip';
export const databaseRoot=process.env.DISPATCH_OSV_DIR||join(homedir(),'.branch-valet','osv');
const updater=process.env.AGENT_SANDBOX_IMAGE||'branch-valet-agent-sandbox:local';

export async function download(path,worker){
  // Only the fixed public archive is requested. The updater gets no mounts.
  const fd=openSync(path,'wx',0o600);
  try{
    const task=spawn('docker',['run','--pull=never','--rm','--name',worker,'--read-only','--cap-drop','ALL',
      '--security-opt','no-new-privileges','--memory','512m','--cpus','1','--pids-limit','32',
      '--entrypoint','curl',updater,'--fail','--silent','--show-error','--max-time','300',
      '--max-filesize','1073741824',publicDatabase],{stdio:['ignore',fd,'pipe'],timeout:330000});
    let err='';
    task.stderr.on('data',data=>{err=(err+data).slice(-600);});
    await new Promise((resolve,reject)=>{
      task.once('error',reject);
      task.once('close',code=>code===0?resolve():reject(Error('OSV database download failed. '+err,{cause:{cmd:'docker run',code}})));
    });
  }finally{closeSync(fd);}
}

export function database({dir=databaseRoot,downloadFile=download,validate,schedule=resources.run,refreshHours,now=Date.now}){
  const pointer=join(dir,'npm.json');
  function current(){
    try{
      const info=JSON.parse(readFileSync(pointer,'utf8'));
      if(!/^[0-9a-f]{64}$/.test(info.revision)||!Number.isFinite(info.updated))return;
      const path=join(dir,info.revision+'.zip');
      if(statSync(path).size!==info.size)return;
      return {...info,path};
    }catch(e){if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e;}
  }
  function fresh(){
    const db=current();
    if(db&&now()>=db.updated&&now()-db.updated<refreshHours*3600000)return db;
  }
  async function ensure(onWait,force=false){
    const valid=fresh();
    if(valid&&!force)return valid;
    mkdirSync(dir,{recursive:true,mode:0o700});
    return schedule('workspace',{container:'osv-db:'+dir,label:'OSV refresh',onWait},async()=>{
      const other=fresh();
      if(other&&!force)return other;
      const tmp=join(dir,randomUUID()+'.part');
      try{
        await schedule('updater',{label:'OSV npm database',onWait},job=>downloadFile(tmp,job.container));
        const hash=createHash('sha256');
        for await(const chunk of createReadStream(tmp))hash.update(chunk);
        const revision=hash.digest('hex');
        const path=join(dir,revision+'.zip');
        const info={revision,size:statSync(tmp).size};
        await validate(tmp);
        renameSync(tmp,path);
        info.updated=now();
        writeFileSync(tmp,JSON.stringify(info),{mode:0o600});
        renameSync(tmp,pointer);
        // Keep a grace period for scans admitted with the previous snapshot.
        for(const file of readdirSync(dir)){
          if(!/^(?:[a-f0-9]{64}\.zip|[a-f0-9-]{36}\.part)$/.test(file))continue;
          const old=join(dir,file);
          if(old!==path&&now()-statSync(old).mtimeMs>48*3600000)unlinkSync(old);
        }
        return {...info,path};
      }finally{try{unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}
    });
  }
  return {ensure,current,fresh};
}

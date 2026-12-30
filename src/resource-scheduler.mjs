import {backgroundSource} from './runtime-idle.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {accounting,defaults,memoryMiB,plan} from './resource-policy.mjs';
import {registry,alive} from './resource-registry.mjs';
import {noteFailure,noteStart} from './system-failure.mjs';
import {begin} from './usage.mjs';

const exec=promisify(execFile);
// A busy computer can keep Docker silent for a while. Only that is tried again, with
// more time: any other error is an answer. All these commands can run twice.
export async function patient(args,{run=exec,timeouts=[10000,20000,30000]}={}){
  for(const timeout of timeouts){
    try{return (await run('docker',args,{timeout,maxBuffer:2<<20})).stdout.trim();}
    catch(error){if(!error.killed||error.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')throw error;}
  }
  throw Object.assign(Error('Docker did not answer "docker '+args[0]+'" after '+timeouts.length+' tries, '+timeouts.reduce((a,b)=>a+b)/1000+' seconds in total. The computer may be overloaded'),{system:{kind:'docker'}});
}
const docker=args=>patient(args);
export async function measure(run=docker){
  const [capacity,stats]=await Promise.all([
    run(['info','--format','{{.MemTotal}}']),
    run(['stats','--no-stream','--format','{{.Name}}|{{.MemUsage}}'])
  ]);
  const total=Math.floor(Number(capacity)/2**20);
  if(!Number.isSafeInteger(total)||total<=0)throw Error('Docker memory capacity unavailable');
  const memory={};
  for(const line of stats.split('\n').filter(Boolean)){
    const [name,usage]=line.split('|');
    const used=usage.split('/')[0].trim();
    // Docker has no reading for a container that is starting or closing. It still
    // exists, so it stays in the list, and its reservation counts in full.
    memory[name]=used==='--'?0:memoryMiB(used);
  }
  return {total,memory,time:Date.now()};
}

// A disconnected docker exec client can leave its model process running.
// Match only the dispatcher's random per-turn identifier inside the container.
// A background service keeps the identifier of the session that started it.
const processCheck=`
const fs=require('node:fs'),background=${backgroundSource};
const marker='DISPATCH_LEASE='+process.argv[1];
for(const id of fs.readdirSync('/proc')){
  if(!/^\\d+$/.test(id))continue;
  try{
    if(fs.readFileSync('/proc/'+id+'/environ','utf8').split('\\0').includes(marker)&&
      !background(fs.readFileSync('/proc/'+id+'/cmdline','utf8').replace(/\\0$/,'').split('\\0'))){
      if(process.argv[2]==='stop')process.kill(+id,'SIGTERM');
      console.log('active');
    }
  }catch(e){if(!['ENOENT','ESRCH','EACCES'].includes(e.code))throw e;}
}`;
async function agentProcesses(job,action){
  return docker(['exec',job.container,'node','-e',processCheck,job.id,action]);
}
export function agentExec(args,id){
  return ['exec','-e','DISPATCH_LEASE='+id,...args.slice(1)];
}
export async function cancelAgent(pid,provider){
  const job=registry().read().jobs.find(j=>j.kind==='agent'&&j.running&&j.pid===pid&&j.container==='branch-valet-agent-'+provider);
  if(job)await agentProcesses(job,'stop');
}
// Stops every draft of this console.
export async function cancelDrafts(pid){
  const jobs=registry().read().jobs.filter(j=>j.kind==='draft'&&j.running&&j.pid===pid);
  await Promise.all(jobs.map(job=>agentProcesses(job,'stop')));
}
async function orphanActive(job,sample){
  if(!job.running||job.kind==='workspace')return false;
  if(!Object.hasOwn(sample.memory,job.container))return false;
  return !['agent','draft'].includes(job.kind)||Boolean(await agentProcesses(job,'check'));
}

export function scheduler({store=registry(),config=defaults,probe=measure,live=alive,
  orphan=orphanActive,pollMs=750,maxAge=4000,usage,started,failed}={}){
  let refreshing;
  async function refresh(){
    const prev=store.read();
    if(!prev.jobs.length)return prev;
    if(prev.sample&&Date.now()-prev.sample.time<maxAge&&!prev.jobs.some(j=>!live(j.pid)&&!j.orphan))return prev;
    const sample=await probe();
    const dead=new Map();
    for(const job of prev.jobs){
      if(!live(job.pid))dead.set(job.id,await orphan(job,sample));
    }
    // Preserve the checkout lock while an abandoned implementation still
    // has a process running inside the persistent provider container.
    for(const job of prev.jobs){
      if(job.kind==='workspace'&&prev.jobs.some(other=>other.pid===job.pid&&other.kind==='agent'&&dead.get(other.id)))
        dead.set(job.id,true);
    }
    return store.update(state=>{
      if(!state.sample||state.sample.time<=sample.time)state.sample=sample;
      state.jobs=state.jobs.filter(j=>{
        if(!dead.has(j.id))return true;
        j.orphan=dead.get(j.id);
        return j.orphan;
      });
      state.totals=plan(config,state.sample,state.jobs);
      return state;
    });
  }
  function snapshot(){
    refreshing??=refresh().finally(()=>{refreshing=null;});
    return refreshing;
  }
  // The place in the queue is free before the readings of a failure are taken.
  async function run(kind,options,execute){
    try{return await hold(kind,options,execute);}
    catch(error){await failed?.(error,{label:options.label,work:kind,container:options.container});throw error;}
  }
  async function hold(kind,{label,container,signal,onWait,timeoutMs,provider,reviewTarget,work,level,bucket=kind==='agent'?'development':undefined},execute){
    signal?.throwIfAborted();
    const id=randomUUID(),created=Date.now();
    const job={id,pid:process.pid,kind,created,provider,reviewTarget,bucket,work,level,label:String(label).replace(/[^a-zA-Z0-9._# /:-]/g,'').slice(0,95),
      container:container||'dispatch-'+kind+'-'+id,mib:kind==='workspace'?0:config.workers[kind].mib};
    const readings=new AbortController();
    let measured,ok=false;
    await store.update(state=>{state.jobs.push(job);});
    try{
      let last;
      for(;;){
        signal?.throwIfAborted();
        const reading=await snapshot();
        if(!reading.sample)continue;
        const current=await store.update(state=>{
          state.totals=plan(config,state.sample,state.jobs);
          return state.jobs.find(j=>j.id===id);
        });
        signal?.throwIfAborted();
        if(!current)throw Error('Resource reservation lost');
        if(current.running){
          measured=usage?.(current);
          void started?.({signal:readings.signal});
          const result=await execute(current);
          ok=result!==false;
          return result;
        }
        if(current.reason==='Exceeds Docker budget')throw Error(kind+' requires more than the configured Docker budget');
        if(timeoutMs&&Date.now()-created>=timeoutMs)throw Error('Resource wait expired: '+current.reason);
        if(last!==current.reason){last=current.reason;onWait?.(last);}
        await wait(pollMs,undefined,{signal});
      }
    }finally{
      readings.abort();
      await store.update(state=>{
        state.jobs=state.jobs.filter(j=>j.id!==id);
        if(state.sample){
          // Release immediately. The next admission checks sample freshness.
          state.totals=accounting(config,state.sample,state.jobs.filter(j=>j.running));
        }
      });
      await measured?.(ok);
    }
  }
  return {run,snapshot};
}
export const resources=scheduler({usage:begin,started:noteStart,failed:noteFailure});

// Tells the failures of the computer, Docker and the connection from those of the work,
// and looks for their cause with simple readings. It only records and shows: nothing
// here pauses, cleans or stops anything, and a problem with it never reaches a job.
// Everything stays on this computer, in ~/.branch-valet/system:
//   failures.jsonl   one line per failure, with the readings taken right after it
//   readings.jsonl   readings taken when jobs start, at most one per minute
//   last.json        the last readings, shared by all the processes
// Only numbers, dates, fixed words and the names of programs and containers are kept.
import {execFile} from 'node:child_process';
import {appendFileSync,mkdirSync,readFileSync,renameSync,statSync,writeFileSync} from 'node:fs';
import {readFile,statfs} from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {promisify} from 'node:util';
import {memoryMiB} from './resource-policy.mjs';
import {target} from './usage.mjs';

const exec=promisify(execFile);
const SECOND=1000,MINUTE=60*SECOND,HOUR=60*MINUTE,MiB=2**20,GB=1e9;
const AGENTS=['branch-valet-agent-claude','branch-valet-agent-codex'];
const HOSTS={GitHub:'https://api.github.com/',npm:'https://registry.npmjs.org/'};
export const limits=JSON.parse(readFileSync(new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url),'utf8')).system;
export const systemRoot=()=>join(process.env.DISPATCH_STATE_DIR||join(os.homedir(),'.branch-valet'),'system');

// What failed, when the command or its exit code already says it.
export const KINDS={
  docker:'Docker did not answer in time',
  disk:'There is no disk space left',
  install:'Installing the dependencies took too long',
  container:'Docker could not start a container',
  killed:'A container was killed, as when memory runs out'
};
// Our own commands. Any other failure of one of them can come from the work or from the
// system, and only the readings can tell.
const OWN=/^(?:\S*\/)?(docker|gh|git)(?: |$)/;
// They need the connection, so losing it explains their failures.
const ONLINE=['installer','scanner','updater'];
// Returns a key of KINDS, 'request' or 'unknown' when the readings have to decide, or ''
// for what is never a failure of the system. It goes by commands and exit codes, never by texts,
// because a text can come from the code of a project or from an agent.
export function kindOf(error,work){
  const chain=[];
  for(let item=error;item&&typeof item==='object'&&chain.length<6;item=item.cause)chain.push(item);
  if(chain.some(item=>item.pending||item.limit||item.name==='AbortError'))return '';
  // Someone stopped it. A command that ran out of time has killed instead.
  if(chain.some(({code,signal,killed})=>!killed&&([130,143].includes(code)||['SIGINT','SIGTERM'].includes(signal))))return '';
  let kind='';
  for(const item of chain){
    const {system,code,killed,agent}=item,own=OWN.exec(item.cmd||'')?.[1];
    if(Object.hasOwn(KINDS,system?.kind))return system.kind;
    if(code==='ENOSPC')return 'disk';
    if(killed&&code!=='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'&&(work==='installer'||own==='docker'))return work==='installer'?'install':'docker';
    if(work==='installer'&&code===124)return 'install';
    if((own==='docker'||work==='installer')&&code===125)return 'container';
    if((own==='docker'||agent)&&code===137)return 'killed';
    if(agent||['gh','git'].includes(own)||item.cmd&&ONLINE.includes(work))kind='request';
    else if(own)kind||='unknown';
  }
  return kind;
}

const number=text=>{const value=Number(text);if(String(text).trim()===''||!Number.isFinite(value))throw Error('No reading');return value;};
const swapWrites=text=>number(/^Swapouts:\s+(\d+)/m.exec(text)?.[1]??'')*number(/page size of (\d+) bytes/.exec(text)?.[1]??'');
// "{ sec = 1798221843, usec = 0 } Sat Dec 26". 0 means that it did not sleep since it started.
const wokeAt=text=>number(/sec = (\d+)/.exec(text)?.[1]??'')*SECOND;
const heaviest=list=>list.sort((a,b)=>b.mib-a.mib).slice(0,5);

// Every reading is taken at the same time as the others and has its own limit, so one
// that does not answer never hides the rest: its name ends up in missing.
// full: also the connection and the heaviest programs, only after a failure.
// only: the names of the readings to take, when not all of them are needed.
// space: also what a cleanup of Docker could free. It is slow, so it is taken apart.
export async function takeReadings({full=false,space=false,only,run=exec,platform=process.platform,request=fetch,home=os.homedir(),
  machine=os,disk=statfs,gap=5*SECOND,limit=15*SECOND,signal,now=Date.now}={}){
  const found={at:now(),missing:[]};
  const stop=AbortSignal.any([AbortSignal.timeout(limit),...(signal?[signal]:[])]);
  const out=async(file,...args)=>(await run(file,args,{timeout:limit*.9,killSignal:'SIGKILL',maxBuffer:4<<20,signal:stop})).stdout.trim();
  const sysctl=name=>out('/usr/sbin/sysctl','-n',name);
  const give=async(name,read)=>{
    let cancel;
    const late=new Promise((_,reject)=>{cancel=()=>reject(stop.reason);stop.addEventListener('abort',cancel,{once:true});});
    try{found[name]=await Promise.race([read(),late]);}catch{found.missing.push(name);}
    finally{stop.removeEventListener('abort',cancel);}
  };
  const mac=platform==='darwin'?{
    pressure:async()=>number(await sysctl('kern.memorystatus_vm_pressure_level')),
    swapMiBPerMinute:async()=>{
      const before=swapWrites(await out('/usr/bin/vm_stat')),start=performance.now();
      await wait(gap,undefined,{signal:stop});
      const after=swapWrites(await out('/usr/bin/vm_stat'));
      return Math.round(Math.max(0,after-before)/MiB/((performance.now()-start)/MINUTE));
    },
    wokeAt:async()=>wokeAt(await sysctl('kern.waketime')),
    dockerMachine:async()=>{
      const folder=join(home,'Library/Group Containers/group.com.docker');
      // Newer versions renamed the file and start its names with a capital letter.
      const text=await readFile(join(folder,'settings-store.json'),'utf8').catch(()=>readFile(join(folder,'settings.json'),'utf8'));
      const settings=Object.fromEntries(Object.entries(JSON.parse(text)).map(([name,value])=>[name.toLowerCase(),value]));
      return settings.uselibkrun===true?'Docker VMM':settings.usevirtualizationframework===true?'Apple Virtualization framework':'other';
    }
  }:{};
  const reads={
    ...mac,
    load:async()=>machine.loadavg().map(value=>Math.round(value*10)/10),
    cores:async()=>machine.cpus().length,
    diskFreeGB:async()=>{const {bavail,bsize}=await disk(home);return Math.round(bavail*bsize/GB*10)/10;},
    docker:async()=>{
      const start=performance.now();
      try{
        const [memory,cpus,version,driver]=(await out('docker','info','--format','{{.MemTotal}}|{{.NCPU}}|{{.ServerVersion}}|{{.Driver}}')).split('|');
        // Without its server, some versions print empty values and end well.
        if(!Number(memory))return {state:'down'};
        return {state:'ok',ms:Math.round(performance.now()-start),memoryMiB:Math.floor(memory/MiB),cpus:Number(cpus),version,driver};
      }catch(error){
        if(signal?.aborted)throw error;
        return {state:stop.aborted||error.killed?'silent':'down'};
      }
    },
    containers:async()=>{
      const rows=(await out('docker','stats','--no-stream','--format','{{.Name}}|{{.MemUsage}}')).split('\n').filter(Boolean).map(line=>{
        const [name,usage]=line.split('|'),used=usage.split('/')[0].trim();
        return {name,mib:used==='--'?0:memoryMiB(used)};
      });
      return {count:rows.length,usedMiB:rows.reduce((sum,row)=>sum+row.mib,0),heaviest:heaviest(rows)};
    },
    agents:async()=>{
      // One that does not exist makes the command fail, after the lines of the others.
      const text=await out('docker','inspect','--type','container','--format','{{.Name}}|{{.State.Running}}|{{.State.StartedAt}}',...AGENTS)
        .catch(error=>{if(error.code===1&&error.stdout?.trim())return error.stdout.trim();throw error;});
      return text.split('\n').map(line=>{const [name,running,started]=line.split('|');return {name:name.replace(/^\//,''),running:running==='true',startedAt:Date.parse(started)};});
    },
    // All the containers share one disk, so any of them can tell. The count of processes
    // that were killed for their memory starts again with the container.
    inside:async()=>{
      const read=async name=>{
        const text=await out('docker','exec',name,'sh','-c','df -Pk /workspace; cat /sys/fs/cgroup/memory.events /sys/fs/cgroup/memory/memory.oom_control 2>/dev/null || true');
        const kib=/^\S.*\s(\d+)\s+\d+%\s+\/\S*$/m.exec(text)?.[1];
        return {diskFreeGB:Math.round(number(kib??'')*1024/GB*10)/10,oomKills:{[name]:Number(/^oom_kill (\d+)$/m.exec(text)?.[1]||0)}};
      };
      const all=(await Promise.allSettled(AGENTS.map(read))).flatMap(item=>item.status==='fulfilled'?[item.value]:[]);
      if(!all.length)throw Error('No reading');
      return {diskFreeGB:all[0].diskFreeGB,oomKills:Object.assign({},...all.map(item=>item.oomKills))};
    },
    ...(full?{
      connection:async()=>Object.fromEntries(await Promise.all(Object.entries(HOSTS).map(async([name,url])=>
        // Any answer means that the connection works, also a refusal.
        [name,await request(url,{method:'HEAD',redirect:'manual',signal:AbortSignal.any([stop,AbortSignal.timeout(limit*2/3)])}).then(()=>true,()=>false)]))),
      programs:async()=>heaviest((await out('ps','-axo','rss=,ucomm=')).split('\n').flatMap(line=>{
        const [,kib,name]=/^\s*(\d+)\s+(.+?)\s*$/.exec(line)||[];
        return name?[{name:name.slice(0,40),mib:Math.round(kib/1024)}]:[];
      }))
    }:{}),
    ...(space?{cleanup:async()=>Object.fromEntries((await out('docker','system','df','--format','{{.Type}}|{{.Size}}|{{.Reclaimable}}')).split('\n').map(line=>{
      const [type,size,free]=line.split('|');
      return [type,{size,reclaimable:free.replace(/\s*\(.*$/,'')}];
    }))}:{})
  };
  await Promise.all(Object.entries(reads).filter(([name])=>!only||only.includes(name)).map(([name,read])=>give(name,read)));
  found.missing.sort();
  return found;
}

const gb=value=>value.toFixed(1)+' GB';
// The causes that the readings show, in the order in which they have to be solved.
// before is an earlier reading, for what only counts when it grew.
// container: the agent container that the failed work used, if any.
export function diagnose(readings,{kind='unknown',container,config=limits,before}={}){
  const {diskFreeGB,inside,swapMiBPerMinute:swap,containers,docker,load,cores,connection,agents}=readings,causes=[];
  const add=(id,text)=>causes.push({id,text});
  if(diskFreeGB<config.macDiskGB)add('mac-disk','The Mac has '+gb(diskFreeGB)+' of disk left');
  if(inside?.diskFreeGB<config.dockerDiskGB)add('docker-disk','Docker has '+gb(inside.diskFreeGB)+' of disk left');
  if(kind==='disk'&&!causes.length)add('disk',KINDS.disk);
  const share=containers&&docker?.memoryMiB?containers.usedMiB/docker.memoryMiB*100:undefined;
  const killed=Object.entries(inside?.oomKills||{}).filter(([name,count])=>count>(before?.inside?.oomKills?.[name]??Infinity)).map(([name])=>name.replace('branch-valet-agent-',''));
  const memory=[
    ...(swap>config.swapMiBPerMinute?['the Mac writes '+swap+' MiB per minute to swap']:[]),
    ...(share>config.dockerMemoryPercent?['containers use '+Math.round(share)+'% of the memory of Docker']:[]),
    ...(killed.length?['processes of '+killed.join(' and ')+' were killed for lack of memory']:[])];
  if(memory.length)add('memory','Memory is short: '+memory.join(', '));
  if(load?.[1]>cores*config.loadPerCore)add('processor','The processor is overloaded: '+load[1]+' tasks for '+cores+' cores');
  if(docker?.state==='down')add('docker-down','Docker is not running');
  // Under one of the causes above, a slow Docker is only an effect.
  else if(docker?.state==='silent'&&!causes.length)add('docker-silent','Docker still does not answer');
  else if(docker?.state==='ok'){
    if(container&&agents&&!agents.some(item=>item.name===container&&item.running))
      // It can also be missing from the list, after it was removed.
      add('agent-stopped','The container of '+container.replace('branch-valet-agent-','')+' is not running');
  }
  const lost=Object.entries(connection||{}).filter(([,ok])=>!ok).map(([name])=>name);
  if(lost.length)add('connection','No connection to '+lost.join(' and '));
  return causes;
}
// These say on their own that a failure came from the system. The others can also be
// there while a command fails for a reason of the work.
const PROOF=['docker-down','docker-silent','agent-stopped'];
const proves=(kind,{id})=>PROOF.includes(id)||id==='connection'&&kind==='request';
// Just after one of these, a failure says nothing about how the system is now.
function excuse(readings,container,config=limits){
  const recent=at=>at>0&&readings.at-at<config.settleMinutes*MINUTE;
  return recent(readings.wokeAt)?'The Mac had just woken up':
    (readings.agents||[]).some(item=>item.name===container&&item.running&&recent(item.startedAt))?'The container had just started':'';
}

const readJson=file=>{try{return JSON.parse(readFileSync(file,'utf8'));}catch{return null;}};
const LOG_BYTES=1<<20;
// Two files of each kind at most: the current one and the one before it.
function append(name,entry){
  mkdirSync(systemRoot(),{recursive:true,mode:0o700});
  const file=join(systemRoot(),name);
  try{if(statSync(file).size>LOG_BYTES)renameSync(file,file.replace(/\.jsonl$/,'.old.jsonl'));}catch{}
  appendFileSync(file,JSON.stringify(entry)+'\n',{mode:0o600});
}
function remember(value){
  mkdirSync(systemRoot(),{recursive:true,mode:0o700});
  const file=join(systemRoot(),'last.json'),temp=file+'.'+process.pid+'.tmp';
  writeFileSync(temp,JSON.stringify(value),{mode:0o600});
  renameSync(temp,file);
}
const last=()=>readJson(join(systemRoot(),'last.json'))||{};
// The newest readings that a job left, with a failure or without one.
export const lastReadings=()=>{const {readings,failure}=last();return [readings,failure].filter(Boolean).sort((a,b)=>b.at-a.at)[0];};

// Called when a job starts. The job never waits for it, and signal ends it with the job.
export async function noteStart({signal,take=takeReadings,now=Date.now}={}){
  try{
    const saved=last(),at=now();
    if(!limits.enabled||at-(saved.asked||0)<MINUTE)return;
    // Said before asking, so that jobs that start together share one reading.
    const space=at-(saved.space?.at||0)>HOUR;
    remember({...saved,asked:at});
    const readings=await take({space,signal});
    if(signal?.aborted)return;
    append('readings.jsonl',readings);
    remember({...last(),readings,...(readings.cleanup?{space:{at,...readings.cleanup}}:{})});
  }catch{}
}

// Called with every error that ends a job. It reads the system only when the error can
// come from it, and leaves the result in error.system. Safe to call twice.
export async function noteFailure(error,{label='',work='',container,take=takeReadings,now=Date.now}={}){
  try{
    if(!limits.enabled||!error||typeof error!=='object')return;
    for(let item=error,i=0;item&&i<6;item=item.cause,i++)if(item.system?.at){error.system=item.system;return;}
    const kind=kindOf(error,work);
    if(!kind)return;
    for(let item=error,i=0;item&&i<6;item=item.cause,i++)container=AGENTS.includes(container)?container:/\bbranch-valet-agent-(?:claude|codex)\b/.exec(item.cmd||'')?.[0];
    const saved=last(),at=now();
    // Several jobs often fail together, and reading again adds load to a slow computer.
    const shared=saved.failure&&at-saved.failure.at<30*SECOND?saved.failure:null;
    const readings=shared||await take({full:true});
    // The newest earlier reading that counted the killed processes.
    const before=[saved.readings,saved.failure].filter(item=>item?.inside&&item!==readings).sort((a,b)=>b.at-a.at)[0];
    const causes=diagnose(readings,{kind,container,before}),known=Object.hasOwn(KINDS,kind),system=known||causes.some(cause=>proves(kind,cause));
    const skipped=system&&excuse(readings,container);
    const text=[...(!known||causes.some(cause=>cause.id==='disk')?[]:[KINDS[kind]]),...(causes.length?causes.map(cause=>cause.text):['No clear cause was found'])].join('. ');
    append('failures.jsonl',{at,...target(label),work,kind,system,...(skipped?{skipped}:{}),causes:causes.map(cause=>cause.id),text,readings,...(shared?{shared:true}:{})});
    if(!shared)remember({...last(),failure:readings});
    error.system={at,kind,system,causes:causes.map(cause=>cause.id),text,...(skipped?{skipped}:{})};
  }catch{}
}
// What a saved state keeps of it. Nothing when the failure came from the work.
export const systemPart=error=>error?.system?.system?{system:error.system}:{};
export const systemText=system=>'System failure · '+system.text;

const cache={};
export function failures(){
  const file=join(systemRoot(),'failures.jsonl');
  try{
    const {mtimeMs,size}=statSync(file),id=[file,mtimeMs,size].join();
    // The consoles ask on every frame.
    if(cache.id!==id)Object.assign(cache,{id,list:readFileSync(file,'utf8').split('\n').flatMap(line=>{try{return line?[JSON.parse(line)]:[];}catch{return [];}})});
    return cache.list;
  }catch{return [];}
}
const clock=at=>new Date(at).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
// One line for the top of the consoles, for an hour after the last failure of the system.
export function systemLine(repo,{now=Date.now(),list=failures()}={}){
  const recent=list.filter(item=>item.system&&!item.skipped&&now-item.at<HOUR);
  if(!recent.length)return '';
  const {at,text}=recent.at(-1),items=[...new Set(recent.filter(item=>item.repo===repo&&item.number).map(item=>(item.on==='pr'?'PR #':'#')+item.number))];
  return '! System failure at '+clock(at)+(recent.length>1?' ('+recent.length+' in an hour)':'')+(items.length?' · '+items.slice(-4).join(', '):'')+' · '+text+' · nothing was paused';
}

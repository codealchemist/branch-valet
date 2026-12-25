// Measures each agent turn: how long it works, whether it still moves and what it
// probably waits for. It only records and shows. Nothing here stops, restarts or
// alerts. It runs in the process that owns the turn, so it goes on without a console.
import {execFile} from 'node:child_process';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {clean} from './pr-model.mjs';
import {withoutKeys} from './pr-log.mjs';
import {locked,registry} from './resource-registry.mjs';
import {probe} from './turn-probe.mjs';

const exec=promisify(execFile),MINUTE=60000;
export const TICK=30000;
const CHECK=2*MINUTE,CPU=5,KEPT=200;
const TYPES=['development','fix','review'];

export function limits(config){
  const {normalMinutes,minimumMinutes,maximumMinutes,runsNeeded,runsUsed,long,overdue}=config||{};
  const positive=value=>Number.isFinite(value)&&value>0;
  if(![...TYPES.map(type=>normalMinutes?.[type]),minimumMinutes,maximumMinutes,long].every(positive)||minimumMinutes>maximumMinutes||
    ![runsNeeded,runsUsed].every(value=>Number.isSafeInteger(value)&&value>0)||runsNeeded>runsUsed||!(long>=1&&overdue>long))throw Error('Invalid turn durations in dispatcher.config.json');
  return config;
}
export const defaults=limits(JSON.parse(readFileSync(new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url),'utf8')).turns);

export const stageOf=(active,normal,config=defaults)=>active>=normal*config.overdue?'overdue':active>=normal*config.long?'long':'normal';
// Half the normal duration, but long enough for a slow answer of the model.
export const quietWindow=normal=>Math.min(30*MINUTE,Math.max(10*MINUTE,normal/2));

// 9 of 10 finished runs took this long or less. A fixed value counts until there are
// enough runs. Runs that failed or ended without progress say nothing about it.
export function normalFor(type,runs,config=defaults){
  const used=runs.filter(run=>run.result==='finished').slice(-config.runsUsed).map(run=>run.ms).sort((a,b)=>a-b);
  if(used.length<config.runsNeeded)return config.normalMinutes[type]*MINUTE;
  return Math.min(config.maximumMinutes*MINUTE,Math.max(config.minimumMinutes*MINUTE,used[Math.ceil(used.length*.9)-1]));
}

// The last turns by type of work and agent: {at, ms, result, quiet}. quiet is the
// longest time without progress.
export function history(dir=join(process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet'),'durations')){
  const file=join(dir,'turns.json');
  const read=()=>{try{return JSON.parse(readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw e;}};
  return {
    runs:(type,agent)=>read()[type+':'+agent]||[],
    add:(type,agent,run)=>locked(dir,temp=>{
      const all=read(),key=type+':'+agent;
      all[key]=[...(all[key]||[]),run].slice(-KEPT);
      writeFileSync(temp,JSON.stringify(all)+'\n',{mode:0o600});
      renameSync(temp,file);
    },'The recorded durations are busy')
  };
}

// What the end of the transcript and the processes suggest. step is undefined when
// the transcript could not be understood.
export function causeOf({step,others=[]}){
  if(step==='command')return others.length?'command':'lost-command';
  if(step==='finished'&&!others.length)return 'model';
  if(step==='answered'&&others.length)return 'left-running';
  return 'unknown';
}
const oneLine=text=>clean(withoutKeys(String(text||''))).replace(/\s+/g,' ').trim().slice(0,160);

// Follows one turn. tick() runs every 30 seconds. Times are active time: when the
// computer sleeps, the next tick still adds only 30 seconds.
export function turnWatch({type,agent,ai},{look,publish,store=history(),config=defaults,now=Date.now}){
  const started=now(),normal=normalFor(type,store.runs(type,agent),config),window=quietWindow(normal);
  let last=started,active=0,checked=-Infinity,progress=0,quiet=0,misses=0,seen,cpu=[],busy=false,ended=false;
  const turn={type,started,at:started,active,normal,stage:'normal',activity:'unknown'};
  const advance=()=>{const at=now();active+=Math.min(TICK,Math.max(0,at-last));last=at;Object.assign(turn,{at,active,stage:stageOf(active,normal,config)});};
  function moved(found){
    const grew=seen!==undefined&&found.transcript!==undefined&&found.transcript!==seen;
    if(found.transcript!==undefined)seen=found.transcript;
    // Time of processes that ended can be missing from the next sum.
    if(found.cpu===undefined||cpu.length&&found.cpu<cpu.at(-1).used)cpu=[];
    if(found.cpu!==undefined)cpu.push({at:active,used:found.cpu});
    cpu=cpu.filter(item=>active-item.at<=window);
    const worked=cpu.length>1&&cpu.at(-1).used-cpu[0].used>=CPU;
    if(worked)cpu=cpu.slice(-1);
    return grew||worked;
  }
  async function check(){
    checked=active;
    let found;
    // The transcript is only read for the cause. Its size and time say if it moves.
    try{found=await look({cause:active-progress>=window});}catch{}
    if(ended)return;
    for(const key of ['cause','command','commit'])delete turn[key];
    if(found&&moved(found))progress=active;
    if(!found||found.transcript===undefined&&progress!==active){misses=0;turn.activity='unknown';delete turn.quiet;return;}
    const idle=active-progress;
    quiet=Math.max(quiet,idle);misses=idle>=window?misses+1:0;
    turn.quiet=idle;
    turn.activity=misses>=2&&turn.stage!=='normal'?'stuck':'active';
    if(found.commit)turn.commit=found.commit;
    if(turn.activity!=='stuck')return;
    turn.cause=causeOf(found);
    const command=oneLine(['command','lost-command'].includes(turn.cause)?found.command:turn.cause==='left-running'?found.others.join(', '):'');
    if(command)turn.command=command;
  }
  return {
    turn,
    async tick(){
      if(busy||ended)return;
      busy=true;
      try{
        const before=turn.stage;
        advance();
        if(active-checked>=CHECK||before==='normal'&&turn.stage!=='normal')await check();
        if(turn.activity!=='unknown')turn.quiet=active-progress;
        if(!ended)await publish(turn);
      }finally{busy=false;}
    },
    async end(finished){
      advance();ended=true;
      await store.add(type,agent,{at:new Date(started).toISOString(),ms:active,result:!finished?'failed':turn.activity==='stuck'?'stuck':'finished',quiet,...ai});
    }
  };
}

// Runs a turn and measures it. A problem with the measuring never reaches the turn.
// run resolves to false when the agent failed without throwing.
// ai is the {level, model, effort} it runs with, for the record.
export async function watched(job,{type,agent,dir,ai},run){
  const abort=new AbortController();
  let watch,timer;
  try{
    const publish=turn=>registry().update(state=>{const mine=state.jobs.find(item=>item.id===job.id);if(mine)mine.turn={...turn};});
    const look=async({cause})=>JSON.parse((await exec('docker',['exec',job.container,'node','-e',probe,job.id,agent,dir,cause?'cause':''],
      {timeout:10000,maxBuffer:1<<20,signal:abort.signal})).stdout);
    watch=turnWatch({type,agent,ai},{look,publish});
    await publish(watch.turn);
    timer=setInterval(()=>watch.tick().catch(()=>{}),TICK);
  }catch{}
  let finished=false;
  try{const result=await run();finished=result!==false;return result;}
  finally{clearInterval(timer);const saved=watch?.end(finished).catch(()=>{});abort.abort();await saved;}
}

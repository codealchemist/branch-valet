// What the agents use of their accounts: the usage windows of each agent, and the
// tokens of each run. It only records. Nothing here starts, stops or holds back work,
// and a problem with it never reaches a run. Everything stays on this computer, in
// ~/.branch-valet/usage:
//   claude.json, codex.json   the last reading of each account, and copilot.json, which
//                             copilot-usage.mjs fills
//   readings-2026-12.jsonl    every reading, for the use over time
//   runs-2026-12.jsonl        one line per run
import {spawn,execFile} from 'node:child_process';
import {appendFileSync,readdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {locked} from './resource-registry.mjs';

const MINUTE=60000,AGENTS=['claude','codex'],MONTHS=13;
const config=JSON.parse(readFileSync(new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url),'utf8')).usage;
// Several runs that start together share one reading.
const SHARED=5*MINUTE,AFTER_RUN=MINUTE;
export const IDLE=config.readingMinutes*MINUTE;
export const usageRoot=()=>join(process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet'),'usage');
const month=at=>new Date(at).toISOString().slice(0,7);
const agentOf=container=>AGENTS.find(agent=>container==='branch-valet-agent-'+agent);
// A window is known by its length, or by its period when that is a calendar month.
export const windowKey=({minutes,period})=>period||minutes;
const positive=value=>Number.isFinite(value)&&value>=0;

// The windows of an account differ by plan, so each one says how long it is.
const windowsOf=list=>(Array.isArray(list)?list:[]).filter(item=>(positive(item?.minutes)||item?.period==='month')&&positive(item.usedPercent)&&positive(item.resetsAt))
  .map(({minutes,period,usedPercent,resetsAt,credits})=>({...(period?{period}:{minutes}),usedPercent:Math.round(usedPercent*10)/10,resetsAt,
    ...(positive(credits?.included)&&positive(credits.used)?{credits:{included:credits.included,used:credits.used}}:{})}));

const QUESTIONS={
  claude:{command:['claude','-p','--input-format','stream-json','--output-format','stream-json','--verbose','--no-session-persistence','--tools',''],
    ask:[{type:'control_request',request_id:'usage',request:{subtype:'get_usage',skip_behaviors:true}}],
    read(event){
      if(event.type!=='control_response'||event.response?.request_id!=='usage')return;
      const {subscription_type:plan,rate_limits:limits}=event.response.response||{};
      return {plan,windows:windowsOf([['five_hour',300],['seven_day',10080]].map(([name,minutes])=>limits?.[name]&&
        {minutes,usedPercent:limits[name].utilization_precise??limits[name].utilization,resetsAt:Date.parse(limits[name].resets_at)}))};
    }},
  codex:{command:['codex','app-server'],
    ask:[{id:0,method:'initialize',params:{clientInfo:{name:'branch_valet',title:'BranchValet',version:'1'}}},{method:'initialized'},
      {id:1,method:'account/rateLimits/read',params:{excludeResetCreditDetails:true}}],
    read(event){
      if(event.id!==1)return;
      const {planType:plan,primary,secondary}=event.result?.rateLimits||{};
      return {plan,windows:windowsOf([primary,secondary].map(item=>item&&{minutes:item.windowDurationMins,usedPercent:item.usedPercent,resetsAt:item.resetsAt*1000}))};
    }}
};
// Asks the tool in its container. It does not call a model, so it uses nothing.
export function askLimits(agent,start=spawn){
  const {command,ask,read}=QUESTIONS[agent];
  return new Promise((resolve,reject)=>{
    const child=start('docker',['exec','-i','-w','/tmp','branch-valet-agent-'+agent,'timeout','-k','2','30',...command],{stdio:['pipe','pipe','ignore']});
    let rest='',found;
    // A console or a job that wants to end does not wait for a reading.
    for(const item of [child,child.stdin,child.stdout])item.unref?.();
    const limit=setTimeout(()=>child.kill('SIGKILL'),35000).unref();
    child.stdin.on('error',()=>{});
    child.stdin.write(ask.map(item=>JSON.stringify(item)+'\n').join(''));
    child.stdout.setEncoding('utf8').on('data',text=>{
      const lines=(rest+text).split('\n');rest=lines.pop();
      for(const line of lines)try{found||=read(JSON.parse(line));}catch{}
      if(found)child.stdin.end();
    });
    child.once('error',reject);
    child.once('close',()=>clearTimeout(limit));
    child.once('close',()=>found?.windows.length?resolve(found):reject(Error('No usage reading from '+agent)));
  });
}

// Puts agent-usage in front of an unattended turn. An image from before it has no such
// program, and the turn then runs without being measured.
export const measured=command=>['sh','-c','if command -v agent-usage >/dev/null 2>&1; then exec agent-usage "$@"; fi; exec "$@"','measured',...command];

const readFile=(root,name)=>{try{return JSON.parse(readFileSync(join(root,name),'utf8'));}catch{return undefined;}};
export const lastReading=(agent,root=usageRoot())=>readFile(root,agent+'.json');
function append(root,name,at,item){
  const file=name+'-'+month(at)+'.jsonl',old=month(at-MONTHS*31*24*60*MINUTE);
  appendFileSync(join(root,file),JSON.stringify(item)+'\n',{mode:0o600});
  for(const other of readdirSync(root))if(/^(?:readings|runs)-\d{4}-\d\d\.jsonl$/.test(other)&&other.slice(-13,-6)<old)unlinkSync(join(root,other));
}
const BUSY='The usage records are busy';
export function saveReadings(agent,list,{source,plan,root=usageRoot()}){
  const readings=list.map(({at,windows})=>({at,windows:windowsOf(windows)})).filter(({at,windows})=>positive(at)&&windows.length);
  if(!readings.length)return;
  return locked(root,temp=>{
    for(const {at,windows} of readings)append(root,'readings',at,{agent,at,source,windows});
    const {at,windows}=readings.at(-1),before=lastReading(agent,root);
    if(before&&Date.parse(before.readAt)>=at)return;
    writeFileSync(temp,JSON.stringify({agent,plan:plan||before?.plan,readAt:new Date(at).toISOString(),source,
      windows:windows.map(({usedPercent,resetsAt,credits,...length})=>({...length,usedPercent,availablePercent:Math.max(0,Math.round((100-usedPercent)*10)/10),resetsAt:new Date(resetsAt).toISOString(),...(credits?{credits}:{})}))},null,2)+'\n',{mode:0o600});
    renameSync(temp,join(root,agent+'.json'));
  },BUSY);
}
// Reads an account unless something read it, or tried to, less than maxAge ago.
export async function refresh(agent,maxAge=IDLE,{ask=askLimits,root=usageRoot(),now=Date.now}={}){
  const mine=await locked(root,temp=>{
    const tried=readFile(root,'tried.json')||{},last=Math.max(tried[agent]||0,Date.parse(lastReading(agent,root)?.readAt)||0);
    if(now()-last<maxAge)return false;
    writeFileSync(temp,JSON.stringify({...tried,[agent]:now()}),{mode:0o600});renameSync(temp,join(root,'tried.json'));
    return true;
  },BUSY);
  if(!mine)return false;
  const {plan,windows}=await ask(agent);
  await saveReadings(agent,[{at:now(),windows}],{source:'request',plan,root});
  return true;
}

const KEYS=['input','cacheRead','cacheWrite','output'];
// Cached tokens cost far less than written ones, so tokens are weighed before they are
// compared: Claude Code gives its list price, and Codex has a rate card in the config.
export function weigh(agent,models){
  let total=0;
  for(const [model,use] of Object.entries(models)){
    if(agent==='claude'){if(!positive(use.usd))return undefined;total+=use.usd;continue;}
    const [input,cached,output]=config.codexCredits[model]||config.codexCredits.default;
    total+=((use.input+use.cacheWrite)*input+use.cacheRead*cached+use.output*output)/1e6;
  }
  return total;
}
// Which work a job is about, from its label.
export function target(label){
  const [,repo,rest]=/^([\w.-]+\/[\w.-]+) (.*)$/.exec(label)||[],[,pr,id]=/(PR )?#(\d+)/.exec(rest||'')||[];
  return {repo,...(id?{on:pr?'pr':'issue',number:Number(id)}:{})};
}
const run=promisify(execFile);
// What the tools noted in the container about this turn. More than one when it ran twice.
async function collect(job){
  const {stdout}=await run('docker',['exec',job.container,'sh','-c','cat "$1" && rm -f "$1"','usage','/tmp/branch-valet-usage/'+job.id+'.jsonl'],{timeout:10000,maxBuffer:8<<20});
  return stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line));
}
export function runRecord(job,{started,ended,ok},notes){
  const agent=agentOf(job.container),models=Object.create(null);
  for(const note of notes)for(const [model,use] of Object.entries(note.models||{})){
    // The agent could write the note, so only numbers and a model name leave it.
    if(!/^[\w.:[\]-]{1,60}$/.test(model))continue;
    const mine=models[model]||={};
    for(const key of [...KEYS,...(positive(use.usd)?['usd']:[])])mine[key]=(mine[key]||0)+(positive(use[key])?use[key]:0);
  }
  const known=Object.keys(models).length>0,sum=key=>Object.values(models).reduce((total,use)=>total+use[key],0);
  return {id:job.id,agent,...target(job.label),work:job.work||'other',level:job.level,started,ended,ok,
    // Not complete: the tool ended without a full count, so it used at least this.
    complete:known&&notes.every(note=>note.complete===true),
    ...(known?{tokens:Object.fromEntries(KEYS.map(key=>[key,sum(key)])),weight:weigh(agent,models),models}:{})};
}

// For the scheduler. begin() is called when a job gets its slot, and the function that it
// returns when the job ended and its slot is free again.
export function begin(job,{notes=collect,root=usageRoot(),read=refresh,now=Date.now}={}){
  const agent=agentOf(job.container);
  if(!agent||!['agent','draft'].includes(job.kind))return async()=>{};
  const started=now(),quiet=promise=>promise.catch(()=>{});
  void quiet(read(agent,SHARED));
  return async ok=>{
    const ended=now();
    try{
      const found=await notes(job).catch(()=>[]),readings=found.flatMap(note=>note.readings||[]);
      await saveRun(runRecord(job,{started,ended,ok},found),root);
      if(readings.length)await saveReadings(agent,readings,{source:'run',root});
      else void quiet(read(agent,AFTER_RUN));
    }catch{}
  };
}

export const saveRun=(run,root=usageRoot())=>locked(root,()=>append(root,'runs',run.started,run),BUSY);

export function records(name,since=0,root=usageRoot()){
  let files=[];
  try{files=readdirSync(root).filter(file=>new RegExp('^'+name+'-\\d{4}-\\d\\d\\.jsonl$').test(file)&&file.slice(-13,-6)>=month(since)).sort();}catch(error){if(error.code!=='ENOENT')throw error;}
  return files.flatMap(file=>readFileSync(join(root,file),'utf8').split('\n').flatMap(line=>{try{return line?[JSON.parse(line)]:[];}catch{return [];}}))
    .filter(item=>(item.ended||item.at)>=since);
}

// The time between each two readings of one window: how much it rose and which runs were
// active. A window that started in between is dated from its own reset, and lost is the
// time before it, whose last use nobody read.
function spans(readings,runs,window){
  const points=readings.flatMap(({at,windows})=>{const found=windows.find(item=>windowKey(item)===window);return found?[{at,...found}]:[];}).sort((a,b)=>a.at-b.at);
  const during=(from,to)=>runs.flatMap(run=>{
    const time=Math.min(run.ended,to)-Math.max(run.started,from);
    return time>0?[{run,part:run.weight*time/(run.ended-run.started)}]:[];
  });
  // The most that was read in this window: some readings are rounded, so a later one can be lower.
  let most=points[0]?.usedPercent;
  return points.slice(1).map((b,i)=>{
    // The reset time of the same window can move by some seconds. While Codex is at 0% it
    // is always a whole window away.
    const a=points[i],reset=b.at>=a.resetsAt||b.resetsAt-a.resetsAt>10*MINUTE;
    const begins=b.minutes?b.resetsAt-b.minutes*MINUTE:a.resetsAt,from=reset?Math.min(b.at,Math.max(a.at,begins)):a.at;
    const rise=Math.max(0,reset?b.usedPercent:b.usedPercent-most),room=100-most;
    most=reset?b.usedPercent:Math.max(most,b.usedPercent);
    return {from,to:b.at,rise,active:during(from,b.at),...(reset&&from>a.at?{lost:{from:a.at,to:from,room,active:during(a.at,from)}}:{})};
  });
}

const DAY=24*60*MINUTE,NEAR=7*DAY,STEP=3,ENOUGH=4,ROOM=1.5;
// How much of the window one unit of weighed tokens uses. Your own use of the account at
// the same time only ever adds to a rise, so the times with the least rise for their
// tokens show what the runs use by themselves. Accounts report rounded percentages,
// sometimes late, so the times are joined until they rose by some points together.
// Returns a function of the time, because a plan can change. It gives undefined while too
// little is known.
export function rates(readings,runs,window){
  const blocks=[];
  let sum={rise:0,weight:0};
  for(const {to,rise,active} of spans(readings,runs,window)){
    const weight=active.reduce((total,{part})=>total+part,0);
    if(!(weight>0))continue;
    sum={at:to,rise:sum.rise+rise,weight:sum.weight+weight};
    if(sum.rise>=STEP){blocks.push({at:sum.at,rate:sum.rise/sum.weight,weight:sum.weight});sum={rise:0,weight:0};}
  }
  blocks.sort((a,b)=>a.rate-b.rate);
  return at=>{
    const near=blocks.filter(block=>Math.abs(block.at-at)<=NEAR),quarter=near.reduce((total,{weight})=>total+weight,0)/4;
    if(near.length<ENOUGH)return undefined;
    let seen=0;
    return near.find(({weight})=>(seen+=weight)>=quarter).rate;
  };
}

// Shares the rise of one window between the runs of one agent. Between two readings it is
// split by the weighed tokens of the runs that were active. A run gets at most what its
// tokens can explain at the rate of the account, with some room because that rate is not
// exact. The rest, and what rose without a run, is use outside BranchValet. unknown: a run
// without a count was active, such as a discussion.
export function share(readings,runs,window,rateAt=rates(readings,runs,window)){
  const result={runs:new Map(),outside:0,unknown:0,pieces:[]},left=new Map();
  const give=(piece,run,value)=>{
    piece.runs[run.id]=(piece.runs[run.id]||0)+value;
    result.runs.set(run.id,(result.runs.get(run.id)||0)+value);left.set(run.id,left.get(run.id)-value);
  };
  for(const run of runs){const rate=run.weight>0?rateAt(run.started):undefined;left.set(run.id,rate===undefined?Infinity:rate*run.weight*ROOM);}
  for(const {from,to,rise,active,lost} of spans(readings,runs,window)){
    if(lost){
      // Nobody read how the window before ended, so its last use comes from the tokens.
      const rate=rateAt(lost.to),parts=rate===undefined?[]:lost.active.filter(({part})=>part>0),wanted=parts.reduce((total,{part})=>total+rate*part,0);
      if(wanted>0){
        const scale=Math.min(1,lost.room/wanted),piece={from:lost.from,to:lost.to,rise:wanted*scale,read:false,runs:{}};
        for(const {run,part} of parts)give(piece,run,rate*part*scale);
        if(piece.rise>0)result.pieces.push(piece);
      }
    }
    if(!(rise>0))continue;
    const piece={from,to,rise,runs:{}},known=active.filter(({part})=>part>0),total=known.reduce((sum,{part})=>sum+part,0);
    result.pieces.push(piece);
    // Beside a run without a count, the others get only what their own tokens explain.
    const blind=active.length>known.length,rate=blind?rateAt(to):undefined;
    let rest=rise;
    if(known.length&&(!blind||rate!==undefined))for(const {run,part} of known){
      const mine=Math.max(0,Math.min(blind?Math.min(rise/total,rate)*part:rise*part/total,left.get(run.id)));
      if(mine>0){give(piece,run,mine);rest-=mine;}
    }
    if(rest<1e-9)continue;
    const kind=blind?'unknown':'outside';
    result[kind]+=rest;piece[kind]=rest;
  }
  return result;
}

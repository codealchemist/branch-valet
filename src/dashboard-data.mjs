// What the terminal dashboard shows, from the files that BranchValet saves anyway in
// ~/.branch-valet. It only reads: no file is written, no lock is taken and GitHub and
// Docker are never asked. Each part is read on its own, so that a damaged file hides
// only what depends on it.
import {readFileSync,statSync} from 'node:fs';
import {turns} from './agent-capacity.mjs';
import {activeWork} from './background.mjs';
import {bridgeFiles} from './bridge.mjs';
import {allWaiting,describeWaiting,KINDS,live} from './bridge-state.mjs';
import {exportFile} from './export.mjs';
import {STEPS,SYNC} from './push-pipeline.mjs';
import {alive,registry} from './resource-registry.mjs';
import {diagnose,failures,lastReadings,takeReadings} from './system-failure.mjs';
import {githubAgents,providers} from './agent-adapters.mjs';
import {usesAgent} from './settings.mjs';
import {lastReading} from './usage.mjs';
import {workflow} from './workflow.mjs';

const DAY=86400000;
const same=(a,b)=>a.repo===b.repo&&a.on===b.on&&a.number===b.number;
const time=value=>{const at=Date.parse(value);return Number.isFinite(at)?at:undefined;};
const byNumber=(a,b)=>a.number-b.number;

const parsed={};
// The export can be large and changes at most once a minute.
function readExport(){
  const file=exportFile();
  try{
    const {mtimeMs,size}=statSync(file),id=[file,mtimeMs,size].join();
    if(parsed.id!==id)Object.assign(parsed,{id,projects:JSON.parse(readFileSync(file,'utf8')).projects});
    return parsed.projects;
  }catch(error){if(error.code==='ENOENT')return [];throw error;}
}

// One entry per repository: its Issues console, or PR Dispatcher when there was no other.
function consoles(parts,now){
  const found=new Map();
  for(const part of parts){
    if(!part.repo)continue;
    const old=found.get(part.repo),rank=item=>(live(item,now)?2:0)+(item.console==='issues'?1:0);
    if(!old||rank(part)>rank(old)||rank(part)===rank(old)&&part.heartbeat>old.heartbeat)found.set(part.repo,part);
  }
  return [...found.values()].sort((a,b)=>a.repo<b.repo?-1:1).map(part=>({repo:part.repo,console:part.console,open:live(part,now),heard:time(part.heartbeat),
    autoSend:Boolean(part.autoSend),paused:Boolean(part.paused),githubReadAt:time(part.githubReadAt),part}));
}

function waitingItems(status,now){
  // Blocked work first, then what only needs your approval.
  const order=item=>KINDS[item.kind]?.type==='approval'?1:0;
  return allWaiting(status.consoles,now).sort((a,b)=>order(a)-order(b)).map(item=>{
    const rule=KINDS[item.kind],subject=item.on==='agent'?describeWaiting(item):(item.on==='pr'?'PR ':'issue ')+item.number;
    // Without the name of the console, which is the same for almost every item.
    const text=item.withheld||!rule||item.on==='agent'?describeWaiting(item):rule.say(subject,item.count||1)+(rule.where?' on '+rule.where:'');
    return {repo:item.repo,on:item.on,number:item.number,text,old:Boolean(item.stale)};
  });
}

const WORK={review:'Review',test:'Test analysis',discussion:'Discussion',fix:'Fixing feedback',conflicts:'Resolving conflicts',security:'Security check',draft:'Draft'};
const DRAFTS={choice:'Choosing an agent',discussion:'Discussing a draft',draft:'Writing a draft'};
const PHASES=Object.fromEntries([...STEPS,SYNC].map(step=>[step.id,step.name]));
// The saved step of an issue. Until the first one, the record still has the step of earlier work.
function savedStep(job){
  try{const {stage,updated}=workflow(job.repo,job.number,job.on==='pr').read();return updated>=job.started?stage:'';}catch{return '';}
}
function runningWork(status,now){
  const jobs=registry().read().jobs.filter(job=>alive(job.pid)),{running,waiting}=turns(jobs),found=[];
  const turnOf=item=>[...running.map(turn=>({turn})),...waiting.map(turn=>({turn,line:true}))].find(({turn})=>same(turn,item));
  const add=(item,step)=>{
    const {turn,line}=turnOf(item)||{};
    found.push({repo:item.repo,on:item.on,number:item.number,agent:item.agent||turn?.agent,started:item.started,step,turn:line?undefined:turn,
      ...(line?{inLine:turn.reason||'the next free slot'}:{})});
  };
  // Jobs that go on without a console.
  for(const {job,status:last} of activeWork())
    add({...job,agent:job.provider},job.kind==='pipeline'?PHASES[last?.flow?.step]||'Updating the PR':job.kind==='work'?savedStep(job)||'Starting':WORK[job.kind]||'Working');
  const covered=item=>found.some(other=>same(other,item));
  // Jobs of an open console, such as a discussion or a review from the PR list.
  for(const turn of [...running,...waiting]){
    const job=turn.number&&!covered(turn)&&jobs.find(job=>job.kind==='agent'&&job.label.startsWith(turn.repo+(turn.on==='pr'?' PR #':' #')+turn.number)&&Boolean(job.running)===running.includes(turn));
    if(job)add({...turn,started:job.created},WORK[job.work]||'Working');
  }
  for(const job of jobs.filter(job=>job.kind==='draft'&&job.running))
    found.push({repo:/^[\w.-]+\/[\w.-]+/.exec(job.label)?.[0],agent:AGENTS.find(name=>job.container==='branch-valet-agent-'+name),started:job.created,step:DRAFTS[job.work]||'Writing a draft'});
  // What an open console says that runs and no file shows, for example between two steps.
  for(const {open,repo,part} of consoles(status.consoles,now)){
    if(!open)continue;
    const pulls=part.pullRequests.filter(pr=>pr.running),busy=number=>covered({repo,on:'issue',number});
    for(const pr of pulls)if(!covered({repo,on:'pr',number:pr.number})&&!pr.issues?.some(busy))add({repo,on:'pr',number:pr.number},runningStep(pr));
    for(const issue of part.issues)if(issue.running&&!busy(issue.number)&&!pulls.some(pr=>pr.issues?.includes(issue.number)))
      add({repo,on:'issue',number:issue.number,agent:issue.agent},WORK[issue.running]||runningStep(issue));
  }
  return found.sort((a,b)=>Boolean(a.inLine)-Boolean(b.inLine)||(a.started||now)-(b.started||now));
}
const runningStep=record=>record.steps?.findLast(step=>step.status==='running')?.name||'Working';

function pullRequests(list){
  // Only an open console knows that a job still runs.
  const all=list.flatMap(({repo,part,open})=>part.pullRequests.filter(pr=>pr.number).map(pr=>({repo,number:pr.number,state:pr.running?open?'working':'open':pr.state}))).sort(byNumber);
  const of=state=>all.filter(pr=>pr.state===state);
  const ready=of('ready-to-merge'),conflicts=of('conflicts'),working=of('working');
  return {total:all.length,ready,conflicts,working,others:all.length-ready.length-conflicts.length-working.length};
}

function today(projects,now){
  const start=new Date(now).setHours(0,0,0,0),merged=new Set(),runs=new Set();
  for(const {repo,issues,otherPullRequests} of projects){
    // A PR that closes two issues is in both.
    for(const pr of [...issues.flatMap(issue=>issue.pullRequests),...otherPullRequests])if(time(pr.mergedAt)>=start)merged.add(repo+'#'+pr.number);
    for(const run of [...issues,...otherPullRequests].flatMap(item=>item.runs))if(time(run.ended)>=start)runs.add([repo,run.on,run.number,run.kind,run.started].join());
  }
  return {merged:merged.size,runs:runs.size,updatedAt:projects.length?Math.max(...projects.map(item=>time(item.updatedAt)||0)):undefined};
}
function titlesOf(projects){
  const found=new Map();
  for(const {repo,issues} of projects)for(const issue of issues){
    if(!issue.title)continue;
    found.set([repo,'issue',issue.number].join(),issue.title);
    for(const pr of issue.pullRequests)found.set([repo,'pr',pr.number].join(),issue.title);
  }
  return item=>found.get([item.repo,item.on,item.number].join())||'';
}

const DOCKER=['docker','containers','inside'];
const pick=(item,names)=>Object.fromEntries(names.filter(name=>item?.[name]!==undefined).map(name=>[name,item[name]]));
// computer: the light readings of this process. Those of Docker come from the last job.
function system(computer,now){
  const saved=lastReadings(),docker=saved&&{at:saved.at,...pick(saved,DOCKER)};
  const list=failures().filter(item=>item.system&&!item.skipped&&now-item.at<DAY);
  return {causes:computer?diagnose(computer).map(item=>item.text):[],computer,docker,dockerCauses:docker?diagnose(docker).map(item=>item.text):[],
    failure:list.at(-1),lastHour:list.filter(item=>now-item.at<DAY/24).length};
}

// What the consoles said last about the containers of an agent. An open one goes first.
function lastSeen(consoles,agent,now){
  const said=consoles.flatMap(item=>{const known=item.capacity?.agents?.find(other=>other.agent===agent);return known?[{...known,open:live(item,now),at:time(item.heartbeat)}]:[];})
    .sort((a,b)=>b.open-a.open||b.at-a.at);
  const seen=said.find(item=>item.containers);
  // The limit that a run hit, which can be newer than the reading.
  return {limitUntil:time(said.find(item=>item.open&&item.usageLimitUntil)?.usageLimitUntil),...(seen?{seen:{state:seen.containers,auth:seen.signedIn??null,open:seen.open,at:seen.at}}:{})};
}

// error: names of the parts that could not be read.
export function gather({computer,now=Date.now()}={}){
  const errors=[],part=(name,read,fallback)=>{try{return read();}catch{errors.push(name);return fallback;}};
  const status=part('status',()=>bridgeFiles().readStatus(),{consoles:[]});
  const projects=part('export',readExport,[]),list=part('status',()=>consoles(status.consoles,now),[]);
  return {now,errors,consoles:list,titleOf:part('export',()=>titlesOf(projects),()=>''),
    waiting:part('status',()=>waitingItems(status,now),[]),
    running:part('jobs',()=>runningWork(status,now),[]),
    pulls:part('status',()=>pullRequests(list),undefined),
    system:part('system',()=>system(computer,now),undefined),
    // An agent on GitHub has a row only once its allowance was read.
    agents:[...providers.filter(id=>usesAgent(id)||part('usage',()=>lastReading(id))),...githubAgents.filter(id=>part('usage',()=>lastReading(id)))].map(agent=>({agent,github:githubAgents.includes(agent),...part('usage',()=>lastReading(agent),undefined),
      ...lastSeen(status.consoles,agent,now)})),
    today:part('export',()=>today(projects,now),undefined)};
}

// Free disk, load and memory of this computer, without asking Docker.
export const readComputer=(take=takeReadings)=>take({only:['diskFreeGB','load','cores','pressure','swapMiBPerMinute']});

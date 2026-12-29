// The permanent record of the work on each repository, in ~/.branch-valet/history:
//   OWNER__NAME/runs.jsonl    one line per finished job. Lines are only added.
//   OWNER__NAME/github.json   what GitHub said about issues and PRs. It can be read again.
// Nothing reports to it. It collects what the consoles save anyway, before those files
// drop it, so it also has the work that ended while no console was open. Only numbers,
// dates and fixed words are kept, and the titles that GitHub has.
import {closeSync,fstatSync,mkdirSync,openSync,readFileSync,readSync,readdirSync,renameSync,appendFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {activeJobs} from './background.mjs';
import {routingRecords} from './issue-routing.mjs';
import {outcome} from './issue-status.mjs';
import {gh} from './pr-github.mjs';
import {linkedHere,local,login,names} from './pr-model.mjs';
import {alive,locked,registry} from './resource-registry.mjs';
import {jobLogs,repoKey} from './task-output.mjs';
import {statuses} from './status-labels.mjs';
import {shownReview} from './trust.mjs';
import {target} from './usage.mjs';
import {workflow} from './workflow.mjs';
import {stateRoot} from './state-root.mjs';

const MINUTE=60000,LIMIT=1000;
export const validRepo=repo=>/^[\w.-]+\/[\w.-]+$/.test(repo||'');
export const historyDir=repo=>{
  if(!validRepo(repo))throw Error('Invalid repository: '+repo);
  return join(stateRoot(),'history',repo.replace('/','__'));
};
const missing=error=>error.code==='ENOENT';
const readJson=(file,fallback)=>{try{return JSON.parse(readFileSync(file,'utf8'));}catch(e){if(missing(e))return fallback;throw e;}};
const list=dir=>{try{return readdirSync(dir);}catch(e){if(missing(e))return [];throw e;}};
const iso=at=>new Date(at).toISOString();

// Work with an agent. The other jobs of a PR are steps of its update.
const KINDS=['work','review','discussion','fix'];
export const RESULTS=['published','finished','needs-decision','needs-you','usage-limit','stopped','interrupted','failed'];
// A later look can only say more about a run, never less.
const rank=result=>!result?0:result==='finished'?1:2;

// The end of a log says how its job ended: [Process ended · exit 0 · TIME].
function endOf(file){
  const fd=openSync(file,'r');
  try{
    const {size,mtimeMs}=fstatSync(fd),data=Buffer.alloc(Math.min(300,size));
    const text=data.toString('utf8',0,readSync(fd,data,0,data.length,size-data.length));
    const [,code,signal,at]=/\[Process ended · (?:exit (-?\d+)|signal (\w+)) · ([\dTZ:.-]+)\]\s*$/.exec(text)||[];
    return {ended:Date.parse(at)||mtimeMs,known:Boolean(code||signal),code,signal};
  }finally{closeSync(fd);}
}
function fromLogs(repo,busy,now){
  const name=new RegExp('^branch-valet-'+repoKey(repo)+'-(pr)?(\\d+)-(\\d+)-('+KINDS.join('|')+')-('+local.join('|')+')-[0-9a-f-]+\\.log$'),dir=jobLogs();
  return list(dir).flatMap(file=>{
    const [,pr,number,started,kind,agent]=name.exec(file)||[];
    if(!kind)return [];
    const run={on:pr?'pr':'issue',number:Number(number),kind,agent,started:Number(started)};
    let end;
    // Another process can have just removed an old log.
    try{end=endOf(join(dir,file));}catch(e){if(missing(e))return [];throw e;}
    if(!end.known&&(busy(run)||now-end.ended<10*MINUTE))return [];
    // Work of an issue also ends with an error when it waits for you.
    return [{...run,ended:end.ended,result:!end.known?'interrupted':end.signal?'stopped':end.code==='0'?'finished':kind==='work'?null:'failed'}];
  });
}

const DECISION=/^(Privacy review|Security review|Dependency approval|Versions diverged)$/;
const ENDS={published:'published',decision:'needs-decision',limit:'usage-limit',stopped:'stopped',failed:'failed',ended:'finished'};
// The saved record of an issue or PR has the last 100 stages. Each piece of work starts
// with Dependencies. Only the last one still has its agent and the reason of its end.
export function fromStages(on,number,state,busy){
  const events=state.events||[],starts=events.flatMap((event,i)=>event.name==='Dependencies'?[i]:[]);
  return starts.flatMap((first,i)=>{
    const last=i===starts.length-1,end=events[(starts[i+1]??events.length)-1];
    if(last&&busy({on,number}))return [];
    const now=last?outcome(state):'';
    const result=end.name==='Published'?'published':DECISION.test(end.name)?'needs-decision':/^Discussion ended/.test(end.name)?'finished':
      last&&state.limit?'usage-limit':{failed:'failed','needs-you':'needs-you',interrupted:state.interrupted?.by==='you'?'stopped':'interrupted'}[now]||null;
    return [{on,number,kind:/^Discussion ended/.test(end.name)?'discussion':on==='pr'?'fix':'work',
      agent:last&&local.includes(state.provider)?state.provider:null,started:events[first].time,ended:end.time,result}];
  });
}
const same=(a,b)=>a.on===b.on&&a.number===b.number;
// A stage is saved some seconds after its job started.
const covers=(run,part)=>same(run,part)&&run.kind!=='review'&&part.started>=run.started-1000&&part.started<=Math.max(run.ended,run.started+MINUTE);

// Every finished run that the saved files still know. known: runs already in the history,
// so that the stages of one whose log is gone do not count as another run.
export function collect(repo,{known=[],now=Date.now(),active=activeItems(repo)}={}){
  const busy=run=>active.some(item=>same(item,run)),runs=fromLogs(repo,busy,now).map(run=>({...run}));
  for(const {on,number,state} of savedRecords(repo))for(const part of fromStages(on,number,state,busy)){
    const run=[...runs,...known].find(item=>covers(item,part));
    if(!run){runs.push(part);continue;}
    if(rank(part.result)>rank(run.result)&&['work','fix'].includes(run.kind)){
      const mine=runs.find(item=>key(item)===key(run));
      if(mine)mine.result=part.result;else runs.push({...run,result:part.result});
    }
  }
  for(const [number,record] of Object.entries(routingRecords(repo,stateRoot()).read()))for(const end of record.ends||[]){
    const result=ENDS[end.result],run=result&&runs.find(item=>item.on==='issue'&&item.number===Number(number)&&item.kind==='work'&&end.at>=item.started&&Math.abs(end.at-item.ended)<2*MINUTE);
    if(run&&rank(result)>=rank(run.result))run.result=result;
  }
  return runs;
}
function savedRecords(repo){
  const probe=workflow(repo,1).dir;
  return list(join(probe,'..')).flatMap(name=>{
    const [,kind,number]=/^(issue|pr)-(\d+)$/.exec(name)||[];
    if(!kind)return [];
    // A record that cannot be read says nothing. The others still count.
    try{return [{on:kind,number:Number(number),state:workflow(repo,number,kind==='pr').read()}];}catch{return [];}
  });
}
// What an agent, a test or a check works on right now.
export function activeItems(repo){
  const jobs=registry().read().jobs.filter(job=>job.running&&alive(job.pid)).map(job=>target(job.label||'')).filter(job=>job.repo===repo&&job.number);
  return [...activeJobs(repo).filter(job=>job.number),...jobs].map(({on,number})=>({on,number}));
}

const key=run=>[run.on,run.number,run.kind,run.started].join(' ');
export function readRuns(repo){
  let text='';
  try{text=readFileSync(join(historyDir(repo),'runs.jsonl'),'utf8');}catch(e){if(!missing(e))throw e;}
  const found=new Map();let since=null;
  for(const line of text.split('\n')){
    let item;
    // A computer that lost power can leave half a line.
    try{item=JSON.parse(line);}catch{continue;}
    if(item.since)since??=item.since;
    else found.set(key(item),{...item,started:Date.parse(item.started),ended:Date.parse(item.ended)});
  }
  return {since,runs:[...found.values()].sort((a,b)=>a.started-b.started)};
}
// Adds what is new. Returns all runs.
export function saveRuns(repo,options={}){
  const dir=historyDir(repo);
  return locked(dir,()=>{
    const file=join(dir,'runs.jsonl'),{since,runs}=readRuns(repo),old=new Map(runs.map(run=>[key(run),run]));
    const added=collect(repo,{...options,known:runs}).filter(run=>!old.has(key(run))||rank(run.result)>rank(old.get(key(run)).result));
    const lines=[...(since?[]:[{since:iso(options.now||Date.now()),repo}]),...added.map(run=>({...run,started:iso(run.started),ended:iso(run.ended)}))];
    // The first line break ends a line that was cut.
    if(lines.length)appendFileSync(file,(since?'\n':'')+lines.map(line=>JSON.stringify(line)).join('\n')+'\n',{mode:0o600});
    return readRuns(repo);
  },'The history is busy');
}

const ISSUE='number,title,state,createdAt,closedAt,labels';
const PULL='number,state,isDraft,isCrossRepository,headRefName,author,createdAt,mergedAt,closedAt,additions,deletions,changedFiles,closingIssuesReferences,reviews';
const verdict=review=>/^\*\*(?:Claude|Codex) review · (APPROVE|REQUEST_CHANGES)\*\*/.exec(review.body||'')?.[1]||
  {APPROVED:'APPROVE',CHANGES_REQUESTED:'REQUEST_CHANGES'}[review.state]||(login(review.author)==='copilot-pull-request-reviewer'?'COMMENT':'');
const issueFacts=({number,title,state,createdAt,closedAt,...item})=>({number,title,state,createdAt,closedAt:closedAt||null,labels:statuses.read(names(item)).filter(name=>/^(agent|status):/.test(name))});
const pullFacts=(repo,pr)=>{
  const found=(pr.reviews||[]).filter(shownReview).map(verdict).filter(Boolean),branch=!pr.isCrossRepository&&Number(/^agent\/issue-(\d+)$/.exec(pr.headRefName||'')?.[1])||null;
  return {number:pr.number,state:pr.state,draft:Boolean(pr.isDraft),branchIssue:branch,copilot:['copilot','copilot-swe-agent'].includes(login(pr.author).replace(/^app\//,'')),
    issues:pr.isCrossRepository?[]:(pr.closingIssuesReferences||[]).filter(ref=>linkedHere(ref,repo)).map(ref=>ref.number),
    createdAt:pr.createdAt,mergedAt:pr.mergedAt||null,closedAt:pr.closedAt||null,additions:pr.additions,deletions:pr.deletions,changedFiles:pr.changedFiles,
    reviews:{total:found.length,changesRequested:found.filter(item=>item==='REQUEST_CHANGES').length}};
};
export const readGithub=repo=>readJson(join(historyDir(repo),'github.json'),null);
// all reads everything again. Otherwise only what changed since the last time.
export async function saveGithub(repo,{all=false,run=gh,now=Date.now}={}){
  const dir=historyDir(repo),asked=now(),before=readGithub(repo),full=all||!before;
  // GitHub's search can take a moment to know about a change.
  const changed=full?[]:['--search','updated:>='+iso(Date.parse(before.readAt)-10*MINUTE).slice(0,19)+'Z'];
  const read=async(kind,fields)=>JSON.parse(await run([kind,'list','-R',repo,'--state','all','--limit',String(LIMIT),...changed,'--json',fields]));
  const labeled=async()=>(await run(['api','repos/'+repo+'/issues/events?per_page=100','--paginate','--jq',
    '.[]|select(.event=="labeled" and (.label.name=="status:in-progress" or .label.name=='+JSON.stringify(statuses.shown('status:in-progress'))+'))|[.issue.number,.created_at]|@tsv'])).split('\n').filter(Boolean).map(line=>line.split('\t'));
  const [issues,pulls,labels]=await Promise.all([read('issue',ISSUE),read('pr',PULL),full?labeled():[]]);
  return locked(dir,temp=>{
    const old=readGithub(repo),keep=full?{}:old||{};
    // The oldest start counts. GitHub lists the newest first.
    const started={...old?.started};
    for(const [number,at] of labels)if(!started[number]||at<started[number])started[number]=at;
    const next={version:1,repo,readAt:iso(asked),complete:full?issues.length<LIMIT&&pulls.length<LIMIT:Boolean(old?.complete)&&issues.length<LIMIT&&pulls.length<LIMIT,
      issues:{...keep.issues,...Object.fromEntries(issues.map(item=>[item.number,issueFacts(item)]))},
      pulls:{...keep.pulls,...Object.fromEntries(pulls.map(item=>[item.number,pullFacts(repo,item)]))},started};
    // Another console can have read GitHub after this one.
    if(old&&Date.parse(old.readAt)>asked)return old;
    writeFileSync(temp,JSON.stringify(next)+'\n',{mode:0o600});renameSync(temp,join(dir,'github.json'));
    return next;
  },'The history is busy');
}
export const recordedRepos=()=>list(join(stateRoot(),'history')).flatMap(name=>{
  const repo=name.replace('__','/');
  return validRepo(repo)?[repo]:[];
});
export {savedRecords};

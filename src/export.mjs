#!/usr/bin/env node
// Writes what BranchValet did in each repository to one file for a dashboard,
// ~/.branch-valet/export/dashboard.json. docs/dashboard-export.md describes it and
// docs/dashboard.schema.json is its format. The Issues console keeps its repository up
// to date, and branch-valet export rebuilds all of them. The file stays on this computer.
import {readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {bridgeFiles} from './bridge.mjs';
import {activeItems,readGithub,readRuns,recordedRepos,saveGithub,saveRuns,savedRecords,validRepo} from './history.mjs';
import {stateRoot} from './state-root.mjs';
import {routingRecords} from './issue-routing.mjs';
import {outcome} from './issue-status.mjs';
import {requireMigrated} from './migrate.mjs';
import {withoutKeys} from './pr-log.mjs';
import {clean} from './pr-model.mjs';
import {detect} from './privacy.mjs';
import {locked} from './resource-registry.mjs';
import {records} from './usage.mjs';

export const SCHEMA=1;
const MINUTE=60000;
export const exportFile=()=>join(stateRoot(),'export','dashboard.json');
const iso=at=>at?new Date(at).toISOString():null;
const first=list=>{const times=list.filter(Boolean).map(at=>new Date(at).getTime());return times.length?iso(Math.min(...times)):null;};
const LEVELS=['light','standard','deep'];
const link=(repo,on,number)=>'https://github.com/'+repo+'/'+(on==='pr'?'pull':'issues')+'/'+number;

// A title is the only free text. One that looks like private data is left out.
function titleOf(item){
  const title=clean(item.title).replace(/\s+/g,' ').trim();
  return detect(title).length||withoutKeys(title)!==title?{title:null,titleWithheld:true}:{title,titleWithheld:false};
}
const pullOf=(repo,pr)=>({number:pr.number,url:link(repo,'pr',pr.number),state:pr.state.toLowerCase(),draft:pr.draft,
  createdAt:iso(pr.createdAt),mergedAt:iso(pr.mergedAt),closedAt:iso(pr.closedAt),
  additions:pr.additions,deletions:pr.deletions,changedFiles:pr.changedFiles,reviews:pr.reviews});
const runOf=run=>({kind:run.kind,agent:run.agent,on:run.on,number:run.number,started:iso(run.started),ended:iso(run.ended),result:run.result});

function stateOf({issue,pulls,saved,running,waits}){
  if(running)return 'working';
  const merged=pulls.some(pr=>pr.state==='MERGED'),open=pulls.some(pr=>pr.state==='OPEN'),has=name=>issue.labels.includes('status:'+name);
  if(issue.state==='CLOSED')return merged?'merged':'closed';
  const end=outcome(saved);
  if(has('in-progress')&&['failed','interrupted'].includes(end))return end;
  if(waits||['decision','resume'].includes(end)||has('in-progress')&&end==='needs-you')return 'waiting-for-you';
  if(open)return 'in-review';
  if(has('ready'))return 'queued';
  return merged?'merged':'open';
}

// github: the facts of saveGithub. records: the saved workflow of issues and PRs.
// waiting: what the consoles say that waits for you.
export function project({repo,github,history,records:saved=[],routing={},active=[],waiting=[]}){
  const issues=Object.values(github.issues),pulls=Object.values(github.pulls),{runs}=history;
  const on=(list,kind,number)=>list.filter(item=>item.on===kind&&item.number===number);
  const worked=(kind,number)=>on(runs,kind,number).length||on(saved,kind,number).some(({state})=>state.stage)||on(active,kind,number).length;
  // Others can write "Fixes #12" too, so such a PR counts only once an agent worked on it.
  const ours=pulls.filter(pr=>pr.branchIssue||pr.copilot||worked('pr',pr.number)),used=new Set();
  const list=issues.flatMap(issue=>{
    const mine=ours.filter(pr=>pr.branchIssue===issue.number||pr.issues.includes(issue.number)),record=on(saved,'issue',issue.number)[0]?.state||{},route=routing[issue.number]||{};
    // The label can come from BranchValet on another computer.
    if(!mine.length&&!github.started?.[issue.number]&&!worked('issue',issue.number))return [];
    for(const pr of mine)used.add(pr.number);
    const about=[...on(runs,'issue',issue.number),...mine.flatMap(pr=>on(runs,'pr',pr.number))].sort((a,b)=>a.started-b.started);
    const developed=about.filter(run=>run.on==='issue'&&run.kind==='work'),labels=issue.labels.filter(name=>name.startsWith('agent:')).map(name=>name.slice(6));
    const agents=[...developed.map(run=>run.agent),...(route.starts||[]).map(start=>start.agent),record.provider,...(mine.some(pr=>pr.copilot)?['copilot']:[])].filter(Boolean);
    const waits=waiting.filter(item=>item.on==='issue'&&item.number===issue.number||item.on==='pr'&&mine.some(pr=>pr.number===item.number&&pr.state==='OPEN'));
    const running=on(active,'issue',issue.number).length>0||mine.some(pr=>on(active,'pr',pr.number).length),state=stateOf({issue,pulls:mine,saved:record,running,waits:waits.length>0});
    const level=route.starts?.at(-1)?.level;
    return [{number:issue.number,...titleOf(issue),url:link(repo,'issue',issue.number),state,waitingFor:state==='waiting-for-you'?waits[0]?.kind||record.pending?.kind||null:null,
      // The label says who has the issue when nothing else does.
      agents:[...new Set(agents.length?agents:labels)],level:LEVELS.includes(level)?level:null,
      times:{created:iso(issue.createdAt),started:first([developed[0]?.started,github.started?.[issue.number],route.starts?.[0]?.at]),prOpened:first(mine.map(pr=>pr.createdAt)),
        merged:first(mine.map(pr=>pr.mergedAt)),closed:iso(issue.closedAt)},
      pullRequests:mine.map(pr=>pullOf(repo,pr)),runs:about.map(runOf)}];
  });
  return {repo,url:'https://github.com/'+repo,updatedAt:github.readAt,historyComplete:github.complete,recordedSince:history.since,issues:list,
    otherPullRequests:ours.filter(pr=>!used.has(pr.number)).map(pr=>({...pullOf(repo,pr),runs:on(runs,'pr',pr.number).map(runOf)}))};
}

function read(){
  try{const data=JSON.parse(readFileSync(exportFile(),'utf8'));return data.schemaVersion===SCHEMA?data:null;}
  catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return null;throw e;}
}
// Replaces the given projects and keeps the others.
export function write(projects,now=Date.now()){
  return locked(join(stateRoot(),'export'),temp=>{
    const mine=new Set(projects.map(item=>item.repo)),old=read()?.projects||[],next=[...old.filter(item=>!mine.has(item.repo)),...projects].sort((a,b)=>a.repo<b.repo?-1:1);
    if(isDeepStrictEqual(old,JSON.parse(JSON.stringify(next))))return;
    writeFileSync(temp,JSON.stringify({schemaVersion:SCHEMA,generatedAt:iso(now),projects:next},null,1)+'\n',{mode:0o600});
    renameSync(temp,exportFile());
  },'The export is busy');
}

function build(repo,github,history){
  const waiting=bridgeFiles().readStatus().waitingOnYou.filter(item=>item.repo===repo);
  return project({repo,github,history,records:savedRecords(repo),routing:routingRecords(repo,stateRoot()).read(),active:activeItems(repo),waiting});
}
// Brings the history of one repository up to date and returns its part of the file.
export async function refresh(repo,{all=false,ask=true,save=saveGithub}={}){
  // Before GitHub, so that a problem with the network loses no run.
  const history=await saveRuns(repo),github=ask||!readGithub(repo)?await save(repo,{all}):readGithub(repo);
  return build(repo,github,history);
}

// Keeps the project of an open console up to date: the work every minute, and GitHub
// every five minutes or when a job ended. A problem is reported once and never stops
// anything.
export function startExport({repo,say=()=>{},every=MINUTE,now=Date.now,run=refresh,put=write}){
  let busy=false,problem='',asked=-Infinity,count=0;
  async function tick(){
    if(busy)return;
    busy=true;
    try{
      const ended=readRuns(repo).runs.length,ask=now()-asked>=5*MINUTE||ended!==count;
      // Also after a failure, so that it does not ask every minute.
      if(ask)asked=now();
      const part=await run(repo,{ask});
      await put([part]);
      count=ended;problem='';
    }catch(error){
      if(problem!==error.message)say('The dashboard export was not updated: '+clean(error.message));
      problem=error.message;
    }finally{busy=false;}
  }
  const timer=every?setInterval(tick,every):null;
  timer?.unref();
  if(every)void tick();
  return {tick,stop:()=>clearInterval(timer)};
}

// Every repository that any saved file names.
export function knownRepos(){
  const found=[...recordedRepos(),...bridgeFiles().readStatus().consoles.map(part=>part.repo),...records('runs').map(run=>run.repo)];
  return [...new Set(found.filter(validRepo))].sort();
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const asked=process.argv.slice(2);
  if(asked.some(repo=>!validRepo(repo))){console.error('Usage: branch-valet export [owner/name ...]');process.exit(2);}
  requireMigrated();
  const repos=[...new Set([...asked,...(asked.length?[]:knownRepos())])];
  if(!repos.length){console.error('No repository is known yet. Name it: branch-valet export owner/name');process.exit(2);}
  for(const repo of repos)try{
    const part=await refresh(repo,{all:true});
    await write([part]);
    console.log(repo+': '+part.issues.length+' issues, '+(part.issues.flatMap(issue=>issue.pullRequests).length+part.otherPullRequests.length)+' pull requests, '+
      (part.issues.flatMap(issue=>issue.runs).length+part.otherPullRequests.flatMap(pr=>pr.runs).length)+' runs');
  }catch(error){console.error(repo+': '+clean(error.message));process.exitCode=1;}
  if(read())console.log('Written to '+exportFile());
}

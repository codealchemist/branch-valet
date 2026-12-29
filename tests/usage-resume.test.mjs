import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {dashboard as s,linkedPrs,poll} from '../src/dispatcher.mjs';
import {consolePart} from '../src/bridge-state.mjs';
import {resumesItself} from '../src/agent-end.mjs';
import {failures} from '../src/failure.mjs';
import {nextStep} from '../src/issue-flow.mjs';
import {issueStatus} from '../src/issue-status.mjs';
import {workflow} from '../src/workflow.mjs';

const MINUTE=60000,claude='agent:claude',codex='agent:codex',going='status:in-progress';
const stopped=(minutes,more={},provider='claude')=>({stage:'Awaiting user review',held:true,provider,reason:'x',updated:Date.now(),history:[],failures:0,events:[{time:1,name:'Implementation'}],
  limit:{provider,window:'5-hour',...(minutes===undefined?{}:{resetsAt:Date.now()+minutes*MINUTE}),...more}});

// The real console with stand-ins for GitHub and Docker. The agents end at once.
function setup(t,issues){
  const dir=fs.mkdtempSync(join(tmpdir(),'usage-resume-')),saved={PATH:process.env.PATH,DISPATCH_STATE_DIR:process.env.DISPATCH_STATE_DIR};
  const script=(name,text)=>fs.writeFileSync(join(dir,name),'#!/bin/sh\n'+text+'\n',{mode:0o755});
  const list=issues.map(([number,...labels])=>({number,title:'T'+number,url:'u',updatedAt:'1',body:'',state:'OPEN',assignees:[],labels:labels.map(name=>({name}))}));
  for(const item of list)fs.writeFileSync(join(dir,'issue-'+item.number),JSON.stringify(item));
  fs.writeFileSync(join(dir,'list'),JSON.stringify(list));
  script('gh','cd "'+dir+'"\necho "$*" >> gh.log\ncase "$1 $2" in "issue list") cat list;; "issue view") cat "issue-$3";; "issue edit") ;; "pr list") cat prs 2>/dev/null || echo "[]";; "pr view") echo "{\\"baseRefName\\":\\"main\\",\\"headRefOid\\":\\"h\\",\\"comments\\":[],\\"reviews\\":[]}";; api*issues/*) echo "{\\"author_association\\":\\"OWNER\\"}";; api*) echo "[]";; *) echo "no $*" >&2; exit 1;; esac');
  script('docker','case "$1" in info) echo 17179869184; exit;; esac\ncase "$1 $2" in "exec -w"*) echo "no docker" >&2; exit 1;; "container inspect") case "$*" in *State.Status*) echo running;; *.Mounts*) case "$*" in *codex*) echo branch-valet-codex-auth;; *) echo branch-valet-claude-auth;; esac;; esac;; "image inspect") echo same;; "volume inspect") case "$3" in issue-dispatcher-*) exit 1;; esac;; esac');
  Object.assign(process.env,{PATH:dir+':'+saved.PATH,DISPATCH_STATE_DIR:dir});
  Object.assign(s,{repo:'o/r',sel:0,autoDispatch:true,paused:false,launching:false,approval:null,recovered:true,issues:[]});
  s.runners.clear();s.containerStates={};s.sessionIssues.clear();s.recoveryIssues.clear();linkedPrs().set([]);
  const quiet=async()=>{for(let i=0;i<400&&(s.launching||s.autoScheduling||[...s.runners.values()].some(r=>['running','reviewing'].includes(r.status)));i++)await wait(25);await wait(50);};
  t.after(async()=>{s.autoDispatch=false;await quiet();for(const [name,value] of Object.entries(saved))if(value===undefined)delete process.env[name];else process.env[name]=value;
    s.runners.clear();s.issues=[];s.containerStates={};linkedPrs().set([]);fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,store:number=>workflow('o/r',number),
    // Which work a round of Auto Send started.
    async round(){s.runners.clear();await poll();await quiet();return [...s.runners.values()].map(r=>[r.issue,r.agent,r.kind]);}};
}

test('Auto Send resumes the work once, five minutes after the reset, and holds the rest of that agent',async t=>{
  const {store,round}=setup(t,[[42,claude,going],[43,claude,'status:ready','model:standard'],[44,codex,'status:ready','model:standard']]);
  // It ran before, so it stays with its agent.
  store(43).save({stage:'Published',provider:'claude',failures:0,events:[],history:[]});
  store(42).save(stopped(30));
  assert.deepEqual(await round(),[[44,codex,'work']],'the other agent goes on');
  store(44).save({...stopped(undefined,{},'codex'),limit:undefined});
  store(42).save(stopped(-2));
  assert.deepEqual(await round(),[],'the margin after the reset');
  store(42).save(stopped(-6));
  assert.deepEqual(await round(),[[42,claude,'work'],[43,claude,'work']],'before new work, which takes the other slot');
  assert.match(store(42).read().reason,/repo view/,'the run ended for another reason');assert.equal(store(42).read().limit,undefined);
  assert.ok(!(await round()).some(([number])=>number===42),'the same limit never starts it again');
});

test('the record says that the work was resumed before its agent starts',async t=>{
  const {dir,store,round}=setup(t,[[42,claude,going]]);
  // Stands in for the agent process and keeps the records it finds.
  fs.writeFileSync(join(dir,'node'),'#!/bin/sh\ncase "$1" in *implementation.mjs) grep -rho \'"used": *true\' "'+dir+'" --include=*.json > "'+dir+'/found"; exit 1;; esac\nexec "'+process.execPath+'" "$@"\n',{mode:0o755});
  store(42).save(stopped(-6));
  assert.deepEqual(await round(),[[42,claude,'work']]);
  assert.match(fs.readFileSync(join(dir,'found'),'utf8'),/true/,'closing the console now does not start it again');
});

test('it needs Auto Send, a time, the same agent and no decision pending, and a manual resume counts',async t=>{
  const {store,round}=setup(t,[[42,claude,going]]);
  for(const [change,state] of [[{autoDispatch:false},stopped(-6)],[{paused:true},stopped(-6)],[{},stopped()],[{},stopped(-6,{used:true})],[{},stopped(-6,{},'codex')],
    [{},{...stopped(-6),pending:{kind:'security',id:'p',items:['x']}}]]){
    Object.assign(s,{autoDispatch:true,paused:false},change);store(42).save(state);
    assert.deepEqual(await round(),[],JSON.stringify([change,state.limit]));
  }
  Object.assign(s,{autoDispatch:true,paused:false});store(42).save(stopped(-6));
  assert.equal((await round()).length,1,'the same issue starts without those reasons');
});

test('a review that reaches the limit is not started again before the reset',async t=>{
  const {dir,round}=setup(t,[[50,codex,'status:in-review']]);
  fs.writeFileSync(join(dir,'prs'),JSON.stringify([{number:60,url:'u',headRefName:'agent/issue-50',headRefOid:'h',labels:[],reviews:[],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[]}]));
  const at=new Date(Date.now()+2*3600000),hour=at.getUTCHours(),text="You've hit your 5-hour limit · resets "+(hour%12||12)+':'+String(at.getUTCMinutes()).padStart(2,'0')+(hour<12?'am':'pm')+' (UTC)';
  // agent-runtime.sh starts the review with this one.
  fs.writeFileSync(join(dir,'node'),'#!/bin/sh\ncase "$1" in *scheduled-agent.mjs) echo "'+text+'"; exit 1;; esac\nexec "'+process.execPath+'" "$@"\n',{mode:0o755});
  assert.deepEqual(await round(),[[50,claude,'review']]);
  assert.deepEqual(await round(),[]);
});

test('the console and Duet say that it resumes by itself, and it waits for you only if it could not',()=>{
  const labels=[claude,going],status=(state,auto)=>issueStatus({labels,state,work:{},auto}).text;
  assert.match(status(stopped(30),true),/resets .+ · Auto Send resumes it a few minutes later$/);
  assert.match(status(stopped(30),false),/· w resumes after that$/);
  assert.match(status(stopped(),true),/did not say when it resets · w resumes$/);
  assert.match(nextStep({labels,work:{},state:stopped(30),auto:true,canDiscuss:true}),/Auto Send continues it/);
  assert.match(nextStep({labels,work:{},state:stopped(30),canDiscuss:true}),/when the limit has reset · w/);
  const waiting=(state,change={})=>consolePart({console:'issues',repo:'o/r',auto:true,issues:[{number:42,labels,state}],...change}).waitingOnYou.length;
  assert.deepEqual([waiting(stopped(30)),waiting(stopped(-6)),waiting(stopped(-11)),waiting(stopped()),waiting(stopped(30),{auto:false}),waiting(stopped(30),{paused:true})],[0,0,1,1,1,1]);
  const [record]=failures({auto:true,issues:[{number:42,state:stopped(30)}]});
  assert.equal(record.limit.resumesByItself,true);
  assert.equal(resumesItself(stopped(30),false),false);
});

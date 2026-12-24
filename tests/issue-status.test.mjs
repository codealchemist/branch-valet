import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {stripVTControlCharacters as plain} from 'node:util';
import {dashboard as s,duetActions,linkedPrs,poll,progress,workEnded} from '../src/dispatcher.mjs';
import {consolePart} from '../src/bridge-state.mjs';
import {workState} from '../src/dashboard.mjs';
import {issueFlowLines} from '../src/issue-flow.mjs';
import {issueStatus,outcome} from '../src/issue-status.mjs';
import {capture} from '../src/task-output.mjs';
import {verifyLoop,workflow} from '../src/workflow.mjs';

const codex='agent:codex',providers=['agent:claude',codex],going=[codex,'status:in-progress'],inReview=[codex,'status:in-review'];
const show=(labels,state={},more={})=>issueStatus({labels,state,work:workState(labels,providers),...more});
const ran=(...names)=>({events:names.map((name,i)=>({time:i+1,name})),stage:names.at(-1),updated:names.length,history:[],failures:0});

test('finished work says what ended and what comes next',()=>{
  const state=ran('Implementation','Publication','Published'),pr={number:61};
  const text=(next,labels=inReview)=>show(labels,state,{pr,next,prsRead:9}).text;
  assert.equal(text('Get an independent review · v'),'✓ PR #61 opened · review next');
  assert.equal(text('Get an independent review · v',[...inReview,'review:pending']),'✓ PR #61 opened · review in progress');
  assert.equal(text(''),'✓ PR #61 opened · checks or review in progress');
  assert.equal(text('Approve and merge on GitHub · f, then o'),'✓ PR #61 ready · waiting for your merge');
  assert.equal(text('Fix the conflicts · P, then x'),'! PR #61 needs you · Fix the conflicts · P, then x');
  assert.equal(show(inReview,state,{prsRead:1}).text,'✓ PR opened · review next','the PRs were read before it opened');
  assert.equal(show(inReview,state,{prsRead:9}).short,'No open PR');
  assert.equal(show(going,state).short,'✓ PR opened','GitHub still has the old label');
  assert.equal(show(inReview,state,{pr,next:'Get an independent review · v',reviewFailed:true}).short,'✗ Review');
});

test('interrupted, failed and waiting for you are different',()=>{
  const cut=ran('Dependencies','Implementation'),held=reason=>({...ran('Implementation','Verification 1/3','Awaiting user review'),held:true,reason});
  assert.deepEqual(show(going,cut),{short:'Interrupted',text:'Interrupted during Implementation · the console closed · w resumes',tone:'33'});
  assert.match(show(going,{...cut,interrupted:{by:'you'}}).text,/you stopped it/);
  assert.match(show(going,{...held('Agent exited 137'),interrupted:{by:'container'}}).text,/^Interrupted during Verification 1\/3 · its container stopped or restarted/);
  assert.deepEqual(show(going,held('npm test failed\nmore')),{short:'✗ Failed',text:'✗ Failed at Verification 1/3 · npm test failed · D fixes it with the agent, w resumes',tone:'31'});
  assert.equal(show(going,held('Agent stopped without submitting. Inspect agent output before resuming.')).short,'! Needs you');
  assert.equal(show(going,{...cut,held:true,pending:{kind:'security',items:[1]}}).text,'! 1 finding waiting for you · U decides');
  assert.equal(show(going).short,'Not running','no record here: it may run on another computer');
  assert.equal(show([codex,'status:ready'],ran('Published')).short,'queued');
  assert.equal(show(inReview,held('x'),{pr:{number:61}}).short,'✗ Failed','a hold stays visible in review');
  const long=Object.values({a:show(going,cut),b:show(going,held('x')),c:show(inReview,{},{prsRead:1}),d:show(going)}).filter(item=>item.short.length>11);
  assert.deepEqual(long,[],'fits the column');
});

test('two used up rework rounds need you, and a new run forgets an interruption',async()=>{
  let saved={...ran('Published'),rework:2,interrupted:{by:'you'}};
  const store={read:()=>structuredClone(saved),save:state=>{saved=JSON.parse(JSON.stringify(state));}};
  await assert.rejects(verifyLoop(store,{provider:'codex'}));
  assert.equal(outcome({...saved,interrupted:undefined}),'needs-you');
  await verifyLoop(store,{provider:'codex',resume:true,implement:async()=>({published:true})});
  assert.equal(saved.interrupted,undefined);assert.equal(outcome(saved),'published');
});

test('the flow does not show interrupted work as running',()=>{
  const state=ran('Dependencies','Implementation'),base={number:7,title:'x',labels:going,work:workState(going,providers),state,prs:[],prsLoaded:true,prLines:[]};
  const text=plain(issueFlowLines({...base,running:'',status:show(going,state)},120).join('\n'));
  assert.match(text,/^#7 · x\nInterrupted during Implementation · the console closed[\s\S]*! +Implementation +Interrupted during Implementation/);
  assert.match(plain(issueFlowLines({...base,running:'codex · running'},120).join('\n')),/▶ +Implementation/);
});

// A run as the console starts it: a real process, its log and its end.
function setup(t,docker='exit 1'){
  const dir=fs.mkdtempSync(join(tmpdir(),'work-ended-')),saved={PATH:process.env.PATH,DISPATCH_STATE_DIR:process.env.DISPATCH_STATE_DIR};
  const script=(name,text)=>fs.writeFileSync(join(dir,name),'#!/bin/sh\n'+text+'\n',{mode:0o755});
  const old=JSON.stringify([{number:7,title:'Door',url:'u',updatedAt:'1',assignees:[],labels:going.map(name=>({name}))}]);
  script('gh','case "$1 $2" in "issue list") sleep 0.4; echo \''+old+'\';; "issue view") echo "{}";; *) echo "[]";; esac');
  script('docker',docker);
  Object.assign(process.env,{PATH:dir+':'+saved.PATH,DISPATCH_STATE_DIR:dir});
  s.repo='o/r';s.sel=0;s.runners.clear();s.autoDispatch=false;s.paused=s.launching=false;s.approval=null;
  s.containerStates={[codex]:{agent:'running',proxy:'running'}};
  s.issues=[{number:7,title:'Door',url:'u',updatedAt:'1',labels:[...going]}];linkedPrs().set([]);
  t.after(()=>{for(const [name,value] of Object.entries(saved))if(value===undefined)delete process.env[name];else process.env[name]=value;
    s.runners.clear();s.issues=[];s.containerStates={};linkedPrs().set([]);fs.rmSync(dir,{recursive:true,force:true});});
  const store=workflow('o/r',7);
  return {dir,store,async run(command,{status='running',during}={}){
    const child=spawn('sh',['-c',command],{stdio:['ignore','pipe','pipe']});
    const r={id:'7-'+Date.now()+Math.random(),issue:7,agent:codex,kind:'work',started:Date.now(),child,pid:child.pid,status,logfile:join(dir,'log-'+Math.random())};
    capture(r,()=>{});s.runners.set(r.id,r);during?.();
    await new Promise((done,fail)=>child.on('close',(code,signal)=>workEnded(r,code,signal).then(done,fail)));
    return r;
  }};
}
const now=()=>show(s.issues[0].labels.map(x=>x.name||x),workflow('o/r',7).read()),part=()=>consolePart(progress());

test('when the PR opens the issue is in review at once, also after an older poll',async t=>{
  const {store,run}=setup(t);
  const reading=poll();
  await run('exit 0',{during:()=>store.save({...ran('Publication','Published'),updated:Date.now()})});
  assert.deepEqual(s.issues[0].labels,inReview);
  assert.match(s.msg,/^Issue #7 · ✓ PR opened · review next/);
  assert.ok(!duetActions().some(item=>item.action==='resume'),'Duet cannot resume finished work');
  await reading;
  assert.deepEqual(s.issues[0].labels,inReview,'the poll had the old labels');
  await poll();
  assert.deepEqual(s.issues[0].labels.map(x=>x.name),going,'a later poll counts');
});

test('a failure before the workflow starts is saved with its cause',async t=>{
  const {store,run}=setup(t);
  await run('echo "Workflow stopped: Docker memory capacity unavailable, token=abc123" >&2; exit 1');
  const state=store.read();
  assert.equal(state.held,true);assert.equal(state.provider,'codex');
  assert.match(state.reason,/^Workflow stopped: Docker memory capacity unavailable/);assert.doesNotMatch(state.reason,/abc123/);
  assert.match(now().text,/^✗ Failed · Docker memory capacity unavailable/);
  assert.deepEqual([part().waitingOnYou.map(item=>item.kind),part().issues[0].outcome],[['stopped'],'failed']);
  assert.doesNotMatch(JSON.stringify(part()),/capacity/,'the cause stays on this computer');
  const first=part().waitingOnYou[0].waitId;await wait(5);
  await run('kill -9 $$');
  assert.match(store.read().reason,/without a message \(signal SIGKILL\)/);
  assert.notEqual(part().waitingOnYou[0].waitId,first,'a second failure is news');
});

test('a failure keeps the undecided request, and the cause the workflow saved',async t=>{
  const {store,run}=setup(t);
  const pending={kind:'security',id:'p',sha:'a',items:['x']};
  store.save({...ran('Security review'),held:true,reason:'Decision saved. Resume with the original provider.',pending,decision:{id:'p',allowed:[]}});
  await run('echo "Codex is not signed in." >&2; exit 2');
  assert.deepEqual([store.read().stage,store.read().pending.id],['Security review','p']);
  assert.match(now().text,/Your decision is saved, but the work did not start · Codex is not signed in ·/);
  await run('echo noise; exit 1',{during:()=>store.save({...ran('Verification','Awaiting user review'),held:true,reason:'Real cause',updated:Date.now()+50})});
  assert.equal(store.read().reason,'Real cause');
});

test('stopping work, or its container, interrupts it',async t=>{
  const {store,run}=setup(t,'echo "true 2999-01-01T00:00:00.123456789Z"');
  const working=()=>store.save({...ran('Implementation'),updated:Date.now()+50});
  await run('exit 143',{status:'stopping',during:working});
  assert.match(now().text,/^Interrupted during Implementation · you stopped it/);
  assert.deepEqual([part().waitingOnYou,part().issues[0].outcome],[[],'interrupted'],'you know that you stopped it');
  await run('echo "No space left" >&2; exit 1');
  assert.match(now().text,/^✗ Failed at Implementation · No space left/,'a later failure replaces the interruption');
  const r=await run('exit 1',{during:()=>store.save({...ran('x'),stage:'Awaiting user review',events:[{time:Date.now()+20,name:'Dependencies'},{time:Date.now()+20,name:'Implementation'}],held:true,reason:'Agent exited 137',updated:Date.now()+50})});
  assert.equal(r.status,'interrupted');
  assert.match(now().text,/^Interrupted during Implementation · its container stopped or restarted/);
  assert.deepEqual(part().waitingOnYou.map(item=>item.kind),['stopped'],'it needs you to continue');
});

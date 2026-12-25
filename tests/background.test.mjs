import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fakePosts} from './fake-check.mjs';
import {adoptJobs,otherJobs,startJob} from '../src/background.mjs';
import {consoleJobs} from '../src/background-work.mjs';
import {dashboard as s,linkedPrs,poll,pullWork,rowStatus} from '../src/dispatcher.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {TEST} from '../src/pr-model.mjs';
import {alive} from '../src/resource-registry.mjs';
import {holding,pullJobs,quitNotice,stillRunning} from '../src/running-work.mjs';
import {testRecord} from '../src/test-labels.mjs';
import {workflow} from '../src/workflow.mjs';

const repo='o/r',source=name=>new URL('../src/'+name,import.meta.url).href;
const until=async(ready,what)=>{for(let i=0;i<400;i++){if(await ready())return;await wait(25);}assert.fail('Timed out: '+what);};
const files=(dir,name='background')=>{try{return fs.readdirSync(join(dir,name)).filter(item=>/^[0-9a-f-]{36}$/.test(item));}catch{return [];}};

// Stand-ins for GitHub and Docker. work is what the agent process does.
function setup(t,{work='exit 0',gh=''}={}){
  const dir=fs.mkdtempSync(join(tmpdir(),'background-')),saved={};
  for(const name of ['PATH','DISPATCH_STATE_DIR','HOME'])saved[name]=process.env[name];
  const script=(name,text)=>fs.writeFileSync(join(dir,name),'#!/bin/sh\n'+text+'\n',{mode:0o755});
  script('gh','echo "$*" >> "'+dir+'/gh.log"\n'+gh+'\ncase "$1 $2" in *) echo "[]";; esac');
  script('docker','case "$1 $2" in "container inspect") case "$*" in *State.Status*) echo running;; *.Mounts*) case "$*" in *codex*) echo branch-valet-codex-auth;; esac;; esac;; "image inspect") echo same;; "volume inspect") case "$3" in issue-dispatcher-*) exit 1;; esac;; inspect*) echo "true 2020-01-01T00:00:00Z";; esac');
  // agent-runtime.sh starts the agent process with the node it finds.
  script('node','case "$1" in *implementation.mjs) cd "'+dir+'"; '+work+';; esac\nexec "'+process.execPath+'" "$@"');
  Object.assign(process.env,{PATH:dir+':'+saved.PATH,DISPATCH_STATE_DIR:dir,HOME:dir});
  t.after(async()=>{
    for(const folder of files(dir))try{process.kill(-JSON.parse(fs.readFileSync(join(dir,'background',folder,'status.json'))).pid,'SIGKILL');}catch{}
    for(const [name,value] of Object.entries(saved))if(value===undefined)delete process.env[name];else process.env[name]=value;
    s.runners.clear();pullWork.busy.clear();s.issues=[];s.containerStates={};linkedPrs().set([]);await wait(50);fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,asked:()=>{try{return fs.readFileSync(join(dir,'gh.log'),'utf8');}catch{return '';}}};
}
// Runs code as another console, in its own terminal session, until it says "ready".
const opened=new Set();
test.afterEach(()=>{for(const pid of opened)try{process.kill(-pid,'SIGKILL');}catch{}opened.clear();});
async function otherConsole(code){
  const child=spawn(process.execPath,['--input-type=module','-e',code+';console.log("ready");setInterval(()=>{},1000);',new URL('../src/dispatcher.mjs',import.meta.url).pathname],{detached:true,stdio:['ignore','pipe','inherit']});
  opened.add(child.pid);
  await new Promise((resolve,reject)=>{child.stdout.once('data',resolve);child.once('close',()=>reject(Error('The other console ended')));});
  // Closing the window ends everything that belongs to the terminal.
  return {pid:child.pid,close:()=>new Promise(resolve=>{child.removeAllListeners('close');child.once('close',resolve);process.kill(-child.pid,'SIGHUP');})};
}
const start=(job,work)=>'const {startJob}=await import('+JSON.stringify(source('background.mjs'))+');startJob('+JSON.stringify({repo,...job})+','+JSON.stringify(work)+')';
const adopt=()=>adoptJobs(repo,{running:async()=>true});

test('a job goes on after its console closes, and the next console gets its output and its end',async t=>{
  const {dir}=setup(t),logfile=join(dir,'job.log');
  const first=await otherConsole(start({on:'issue',number:7,kind:'work',provider:'codex',logfile},{command:'sh',args:['-c','echo one; sleep 1; echo two; exit 3']}));
  await until(()=>fs.existsSync(logfile)&&/one/.test(fs.readFileSync(logfile,'utf8')),'the first line');
  assert.deepEqual(await adopt(),[],'it belongs to the open console');
  assert.deepEqual(otherJobs(repo).map(job=>job.number),[7]);assert.deepEqual(otherJobs('o/other'),[]);
  await first.close();
  const [job]=await adopt();
  assert.equal(job.number,7);assert.ok(alive(job.pid),'still running');assert.deepEqual(otherJobs(repo),[]);
  assert.deepEqual(await adopt(),[],'only once');
  assert.equal(fs.existsSync(join(dir,'background',job.id,'work.json')),false,'the prompt does not stay on disk');
  assert.deepEqual(await job.ended,{code:3,signal:null});
  assert.match(fs.readFileSync(logfile,'utf8'),/one\ntwo\n[\s\S]*exit 3/);
  job.close();assert.deepEqual(files(dir),[]);
});

test('of two consoles that open together only one gets the job',async t=>{
  const {dir}=setup(t);
  const first=await otherConsole(start({on:'issue',number:7,kind:'work',provider:'codex',logfile:join(dir,'x.log')},{command:'sleep',args:['2']}));
  await until(()=>files(dir).length&&fs.existsSync(join(dir,'background',files(dir)[0],'status.json')),'the job');await first.close();
  const code='const {adoptJobs}=await import('+JSON.stringify(source('background.mjs'))+');const jobs=await adoptJobs("o/r",{running:async()=>true});(await import("node:fs")).appendFileSync('+JSON.stringify(join(dir,'taken'))+',jobs.length+"\\n")';
  const both=await Promise.all([otherConsole(code),otherConsole(code)]);
  assert.deepEqual(fs.readFileSync(join(dir,'taken'),'utf8').trim().split('\n').sort(),['0','1']);
  await Promise.all(both.map(item=>item.close()));
});

test('a job whose process died is lost, not running',async t=>{
  const {dir}=setup(t);
  const job=startJob({repo,on:'issue',number:7,kind:'work',provider:'codex',logfile:join(dir,'x.log')},{command:'sleep',args:['20']});
  await until(()=>job.status().child,'the job');
  process.kill(-job.pid,'SIGTERM');
  assert.deepEqual(await job.ended,{code:null,signal:'SIGTERM'},'its process stays to save the end');job.close();
  const second=startJob({repo,on:'issue',number:7,kind:'work',provider:'codex',logfile:join(dir,'y.log')},{command:'sleep',args:['20']});
  await until(()=>second.status().child,'the second job');
  process.kill(-second.pid,'SIGKILL');
  assert.equal((await second.ended).lost,true);second.close();
});

// The Issues console, opened again on the state of a closed one.
function open(labels){
  Object.assign(s,{repo,sel:0,autoDispatch:false,paused:false,launching:false,approval:null,review:null,issues:[]});
  s.runners.clear();s.containerStates={};s.sessionIssues.clear();linkedPrs().set([]);
  return 'case "$1 $2" in "issue list") echo \''+JSON.stringify([{number:7,title:'Door',url:'u',updatedAt:'1',assignees:[],labels:labels.map(name=>({name}))}])+'\'; exit;; "issue view") echo "{}"; exit;; esac';
}
const done=()=>until(()=>[...s.runners.values()].every(r=>!['running','reviewing','stopping'].includes(r.status)),'the work to end');

test('the console shows issue work of a closed one as running, can stop it, and does not start it twice',async t=>{
  const labels=['agent:codex','status:in-progress'],{dir}=setup(t,{gh:open(labels)});
  const first=await otherConsole(start({on:'issue',number:7,kind:'work',provider:'codex',agent:'agent:codex',logfile:join(dir,'x.log')},{command:'sleep',args:['20']}));
  await poll();
  const {duetActions}=await import('../src/dispatcher.mjs');
  assert.equal(s.runners.size,0,'the other console is open');
  await first.close();
  await poll();
  const [r]=s.runners.values();
  assert.equal(r.status,'running');assert.match(s.msg,/Work of the closed console: issue #7/);
  assert.doesNotMatch(rowStatus(s.issues[0],workflow(repo,7).read()).short,/Interrupted|Not running/);
  const stop=duetActions().find(item=>item.action==='stop');
  assert.ok(stop&&!duetActions().some(item=>item.action==='resume'));
  await until(()=>r.job.status().child,'the job');
  await stop.run();await done();
  assert.equal(r.status,'stopped');assert.deepEqual(workflow(repo,7).read().interrupted,{by:'you'});
  await until(()=>!files(dir).length,'the job is forgotten');
});

test('a review that ended without a console is posted when it opens, once',async t=>{
  const labels=['agent:codex','status:in-review','review:pending'],{dir,asked}=setup(t,{gh:open(labels)}),logfile=join(dir,'x.log');
  const text='<<<DISPATCHER REVIEW\nAPPROVE\nThe door opens.\nDISPATCHER REVIEW>>>';
  const first=await otherConsole(start({on:'issue',number:7,kind:'review',provider:'claude',agent:'agent:claude',logfile,pr:{number:9},context:{head:'h',base:'main'}},{command:'echo',args:[text]}));
  await until(()=>fs.existsSync(logfile)&&/exit 0/.test(fs.readFileSync(logfile,'utf8')),'the review');await first.close();
  const {useReviewPosts}=await import('../src/dispatcher.mjs');useReviewPosts(fakePosts(repo));
  await poll();await done();await until(()=>!files(dir).length,'the job is forgotten');await poll();
  assert.equal(asked().split('\n').filter(line=>/pulls\/9\/reviews/.test(line)).length,1);
  assert.match(asked(),/issue edit 7 .*--add-label review:complete/);
});

test('a review is not posted when its issue moved on',async t=>{
  const {dir,asked}=setup(t,{gh:open(['agent:codex','status:ready'])}),logfile=join(dir,'x.log');
  const first=await otherConsole(start({on:'issue',number:7,kind:'review',provider:'claude',agent:'agent:claude',logfile,pr:{number:9},context:{head:'h',base:'main'}},{command:'true',args:[]}));
  await first.close();await poll();await done();
  assert.doesNotMatch(asked(),/pulls\/9\/reviews|issue edit/);assert.match(s.msg,/no longer waits for it/);
});

const pr={number:36,repo,title:'Grid',url:'u',state:'OPEN',labels:[],owners:['codex'],headRefOid:'a'.repeat(40),baseRefOid:'base',headRefName:'agent/issue-1',baseRefName:'main',isCrossRepository:false,
  mergeable:'MERGEABLE',reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[],reviews:[{authorAssociation:'OWNER',state:'COMMENTED',commit:{oid:'a'.repeat(40)},submittedAt:'2026-12-20T10:00:00Z',body:'x'}]};
const p={sha:'b'.repeat(40),expected:pr.headRefOid,provider:'codex',branch:pr.headRefName,base:'base'};
const closedConsole=(call,view={})=>'const {createConsole}=await import('+JSON.stringify(source('pr-console.mjs'))+'),{consoleJobs}=await import('+JSON.stringify(source('background-work.mjs'))+');'+
  'const pr='+JSON.stringify({...pr,...view})+',app=createConsole({repo:"o/r",posts:{has:()=>false},paint(){},background:consoleJobs("o/r"),rework(){},git:{list:async()=>[pr],view:async()=>pr,takeLabel:async()=>true}});'+
  'await app.refresh();'+call+';';
function reopened(options={}){
  const pushed=[],labels=[];
  const app=createConsole({repo,posts:fakePosts(repo),paint(){},background:consoleJobs(repo),rework(){},
    git:{list:async()=>[pr],view:async()=>pr,putLabel:async(...args)=>labels.push(args),takeLabel:async()=>true},embed:{pushed:async item=>pushed.push(item.number)},...options});
  return {app,pushed,labels};
}

test('the checks and the push of an update go on without the console',async t=>{
  const {dir}=setup(t,{work:'echo $DISPATCH_PROPOSAL_ACTION >> steps; echo "::stage Looking"; sleep 0.6; echo fine; exit 0'}),steps=()=>{try{return fs.readFileSync(join(dir,'steps'),'utf8').trim().split('\n');}catch{return [];}};
  workflow(repo,36,true).save({proposal:p,history:[],failures:0});
  const first=await otherConsole(closedConsole('app.remote(pr).find(item=>item.action==="push").run()'));
  await until(()=>steps().length===1,'the first step');await first.close();
  const [job]=await adopt(),{app,pushed}=reopened();
  const ending=app.resume(job);
  const [shown]=pullJobs(app.s.busy);
  assert.deepEqual([shown.number,shown.role,holding(app.s.busy).size],[36,'pipeline',0]);assert.match(shown.phase,/^(Privacy|Security|Isolated tests)/);
  assert.equal(app.s.overlay,null,'it does not cover what you look at');
  await ending;
  assert.deepEqual(steps(),['privacy','security','tests','push']);assert.deepEqual(pushed,[36]);
  assert.match(app.s.message,/^Pushed bbbbbbbb/);assert.equal(app.s.busy.size,0);assert.deepEqual(files(dir),[]);
});

test('an update whose process died halts at its step and does not push again',async t=>{
  const {dir}=setup(t,{work:'echo $DISPATCH_PROPOSAL_ACTION >> steps; sleep 20'});
  workflow(repo,36,true).save({proposal:p,history:[],failures:0});
  const first=await otherConsole(closedConsole('app.remote(pr).find(item=>item.action==="push").run()'));
  await until(()=>fs.existsSync(join(dir,'steps')),'the first step');await first.close();
  process.kill(-JSON.parse(fs.readFileSync(join(dir,'background',files(dir)[0],'status.json'))).pid,'SIGKILL');await wait(50);
  const [job]=await adopt(),{app,pushed}=reopened();
  await app.resume(job);
  assert.match(app.s.message,/^#\d+ · Pipeline halted at Privacy · The process of this step ended/);
  assert.deepEqual([pushed,files(dir)],[[],[]]);
  assert.match(workflow(repo,36,true).read().check.reason,/ended without a result/);
});

test('feedback work goes on without the console, and an unsolved test report comes back only at its end',async t=>{
  const {dir}=setup(t,{work:'echo working >> fix; sleep 1; echo "Nothing changed"; exit 0'}),tested={labels:[{name:TEST.changes}]};
  const first=await otherConsole(closedConsole('app.sendTested(pr,"codex")',{...tested}).replace('takeLabel:','discussion:async()=>({comments:[{body:"It is broken",author:{login:"o"},authorAssociation:"OWNER"}],inline:[]}),takeLabel:'));
  await until(()=>fs.existsSync(join(dir,'fix')),'the agent');await first.close();
  assert.ok(alive(testRecord(repo,36).read().fix.pid),'so no other console thinks that the fix was cut off');
  const [job]=await adopt(),{app,labels}=reopened();
  const ending=app.resume(job);
  assert.deepEqual([pullJobs(app.s.busy)[0].role,labels],['fix',[]]);
  await ending;
  assert.deepEqual(labels,[[36,TEST.changes]]);assert.match(app.s.message,/no new commits/);assert.deepEqual(files(dir),[]);
});

test('quitting waits only for work that ends with the console, and names what goes on',()=>{
  const job={number:58,issues:[45],role:'pipeline',phase:'Isolated tests · running',started:Date.now()};
  const busy=new Map([['codex',{...job,background:true}],['claude-review-58',{...job,provider:'claude',role:'review',phase:'Reviewing diff'}]]);
  assert.match(quitNotice(pullJobs(holding(busy)),200),/^Can't quit yet: Claude is working on PR #58 \(Reviewing diff\)\. /);
  assert.equal(stillRunning([]),'');
  assert.match(stillRunning(pullJobs(busy)),/go on without the console[\s\S]*Codex · PR #58 · Isolated tests\n/);
});

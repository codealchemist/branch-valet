import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {dashboard as s,key,linkedPrs,pullWork,rowStatus} from '../src/dispatcher.mjs';
import {issueJobs,jobLines,nextJob,pullJobs,quitNotice,rowStart} from '../src/running-work.mjs';
import {consoleWork,createConsole} from '../src/pr-console.mjs';

const job=(number,provider='claude',extra={})=>({on:'pr',number,provider,phase:'Isolated tests',started:Date.now()-65000,...extra});
const plain=text=>text.replace(/\x1b\[[0-9;]*m/g,'');

test('each job has a line with its agent, place, step and time, and only the step is cut',()=>{
  const [line]=jobLines([job(61)],100,{frame:'*'});
  assert.match(line,/^\* Claude · PR #61 · Isolated tests · 1:05 +\[g\] Go to it$/);
  const [short]=jobLines([job(61,'claude',{phase:'Push · '+'x'.repeat(200)})],80);
  assert.ok(short.length<=80);assert.match(short,/…  ?.*1:05 +\[g\] Go to it$/);
  const many=[1,2,3,4,5].map(n=>job(n));
  assert.deepEqual([jobLines(many,100).length,jobLines(many,100).at(-1)],[3,'  +3 more running']);
  assert.match(jobLines(many,100,{limit:1})[0],/\+5 more running/);
  assert.doesNotMatch(jobLines([job(undefined,'codex',{phase:'restart'})],100)[0],/\[g\]/,'containers have no row');
});

test('issue agents and PR work are read the same way',()=>{
  const runners=[{issue:7,agent:'agent:codex',kind:'work',status:'running'},{issue:8,agent:'agent:claude',kind:'review',status:'stopping'}];
  assert.deepEqual(issueJobs(runners,()=>'Self-review').map(x=>[x.on,x.number,x.provider,x.phase]),[['issue',7,'codex','Self-review'],['issue',8,'claude','stopping']]);
  assert.deepEqual(pullJobs(new Map([['review-1',{provider:'claude',number:5,role:'review',phase:''}]])).map(x=>[x.provider,x.number,x.phase]),[['claude',5,'review']]);
});

test('the jump key goes round the jobs',()=>{
  const jobs=[job(61),job(58,'codex'),job(61,'codex'),{...job(7),on:'issue'}];
  assert.equal(nextJob(jobs).number,61);
  assert.equal(nextJob(jobs,jobs[0]).number,58);
  assert.equal(nextJob(jobs,jobs[1]).on,'issue','a PR with two jobs is one stop');
  assert.equal(nextJob(jobs,jobs[3]).number,61);
  assert.equal(nextJob([job(undefined)]),undefined);
});

test('the quit notice names what runs, in the room there is',()=>{
  assert.equal(quitNotice([job(61,'claude',{phase:'Isolated tests · npm test'})],120),"Can't quit yet: Claude is working on PR #61 (Isolated tests). Press g to see it.");
  assert.match(quitNotice([job(61),job(58,'codex')],140),/Claude is working on PR #61 .*Codex is working on PR #58 .*see them\./);
  assert.equal(quitNotice([job(61),job(58,'codex')],70),"Can't quit yet: 2 PR jobs running. Press g to see them.");
  assert.equal(quitNotice([job(undefined,'codex')],120),"Can't quit yet: the containers of Codex are changing.");
  assert.match(quitNotice([],120),/has finished\. Press q to quit/);
});

const pr=number=>({number,title:'PR '+number,url:'u',state:'OPEN',repo:'o/r',isDraft:false,isCrossRepository:false,labels:[],owners:['claude'],headRefName:'topic-'+number,headRefOid:'head'+number,
  baseRefOid:'base',baseRefName:'main',author:{login:'x'},mergeable:'MERGEABLE',reviews:[],reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[]});

test('the PR list keeps the notice until the work ends, and g shows each job',async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'running-')),before=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;fs.rmSync(dir,{recursive:true,force:true});});
  const work=consoleWork(),prs=[pr(61),pr(60),pr(58)];
  const app=createConsole({repo:'o/r',work,paint(){},quit(){},open(){},git:{list:async()=>prs,view:async n=>prs.find(x=>x.number===n),discussion:async()=>({comments:[],inline:[]})}});
  await app.refresh();
  const frame=()=>plain(app.render(150,40)),at=()=>app.s.prs[app.s.index].number;
  app.key('g');assert.match(app.s.message,/No PR work is running/);
  work.busy.set('claude',{number:60,role:'fix',phase:'Addressing reviews'});work.busy.set('codex',{number:58,role:'pipeline',phase:'Push'});
  app.focus(61);work.leaving=true;app.key('J');
  assert.match(frame(),/Can't quit yet: Claude is working on PR #60 \(Addressing reviews\), Codex/);
  app.key('g');assert.equal(at(),60);assert.equal(app.s.overlay,null,'the open view gives way');
  app.key('g');assert.equal(at(),58);app.key('g');assert.equal(at(),60);
  work.busy.clear();assert.match(frame(),/has finished\. Press q to quit/);
  app.key('j');assert.doesNotMatch(frame(),/has finished/);
});

test('the issue list goes to a running issue, and first to what holds up quitting',async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'running-')),state=process.env.DISPATCH_STATE_DIR,path=process.env.PATH;
  t.after(()=>{process.env.PATH=path;if(state===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=state;
    pullWork.busy.clear();pullWork.leaving=false;s.runners.clear();s.review=null;s.issues=[];linkedPrs().set([]);fs.rmSync(dir,{recursive:true,force:true});});
  fs.writeFileSync(join(dir,'list.json'),JSON.stringify([pr(61),pr(60)]));
  fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\ncase "$1 $2" in "pr list") cat "'+dir+'/list.json";; "pr view") echo "{}";; "issue list") echo "[]";; *) echo "[]";; esac\n',{mode:0o755});
  fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});
  process.env.PATH=dir+':'+path;process.env.DISPATCH_STATE_DIR=dir;
  s.repo='o/r';s.menuMode='main';s.sel=0;s.review=null;s.runners.clear();s.issues=[42,43].map(number=>({number,title:'T',url:'u',labels:['agent:codex']}));
  key('g');assert.match(s.msg,/Nothing is running/);
  s.runners.set(1,{issue:43,agent:'agent:codex',kind:'work',status:'running',started:Date.now()});
  key('g');assert.equal(s.issues[s.sel].number,43);
  pullWork.busy.set('claude',{number:60,issues:[],role:'pipeline',phase:'Isolated tests',started:Date.now()});
  key('q');assert.equal(pullWork.leaving,true);
  await key('g');
  const app=s.review.app;
  assert.equal(app.s.prs[app.s.index].number,60);
  assert.match(plain(app.render(150,40)),/Can't quit yet: Claude is working on PR #60 \(Isolated tests\)/);
  pullWork.leaving=false;app.key('g');
  assert.equal(s.review,null,'the next job is on an issue');assert.equal(s.issues[s.sel].number,43);
});

test('the animation of a row takes a free cell and never moves the row',()=>{
  const issues={width:6,right:true},pulls={width:8};
  assert.deepEqual([rowStart(42,false,'*',issues),rowStart(42,true,'*',issues),rowStart(42,true,false,issues)],[' *  42','>*  42','>   42']);
  assert.deepEqual([rowStart(61,false,'*',pulls),rowStart(61,true,'*',pulls),rowStart(61,false,false,pulls)],[' * 61   ','>* 61   ','   61   ']);
  for(const layout of [issues,pulls])for(const number of [7,123,1234,12345])for(const selected of [true,false])for(const frame of [false,'*']){
    const start=rowStart(number,selected,frame,layout);
    assert.equal(start.length,layout.width);assert.ok(start.includes(number));
    if(selected)assert.equal(start[0],'>');
    if(frame&&!(selected&&number>9999))assert.ok(start.includes('*'));
  }
});

test('the PR list animates a PR with a job or with work on its issue, and only those',async()=>{
  const work=consoleWork(),prs=[pr(61),pr(60),pr(58)];let issueWork=false;
  const app=createConsole({repo:'o/r',work,paint(){},quit(){},open(){},embed:{list:true,close(){},reviewRequest:()=>null,issueWork:item=>issueWork&&item.number===58?{kind:'work',text:'Issue #7'}:null},
    git:{list:async()=>prs,view:async n=>prs.find(x=>x.number===n)}});
  await app.refresh();
  const moving=()=>plain(app.render(150,40)).split('\n').filter(line=>/^[> ][⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] \d/.test(line)).map(line=>Number(line.slice(3,8)));
  assert.deepEqual([moving(),app.running()],[[],false]);
  work.busy.set('claude',{number:60,role:'fix',phase:'x'});assert.deepEqual(moving(),[60]);
  work.busy.clear();issueWork=true;assert.deepEqual([moving(),app.running()],[[58],true],'the frames keep coming');
});

test('the Agent column shows the work on the PR of an issue, not how the last work ended',t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'running-')),state=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(state===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=state;
    pullWork.busy.clear();s.runners.clear();s.issues=[];linkedPrs().set([]);fs.rmSync(dir,{recursive:true,force:true});});
  const issue={number:40,title:'T',url:'u',labels:['agent:claude','status:in-review']},short=(saved={})=>rowStatus(issue,saved).short;
  s.repo='o/r';s.runners.clear();s.issues=[issue];linkedPrs().set([{...pr(64),headRefName:'agent/issue-40'}]);
  assert.equal(short(),'✓ PR opened');
  for(const [role,text] of [['fix','feedback'],['review','reviewing'],['test','testing'],['discussion','discussing'],['pipeline','updating PR'],['proposal','updating PR']]){
    pullWork.busy.set('claude',{number:64,issues:[40],role,phase:'x'});
    assert.equal(short(),text);assert.ok(text.length<=11,'fits the column');
  }
  assert.doesNotMatch(short({pending:{kind:'security',items:[]}}),/updating/,'a decision that waits stays visible');
  s.runners.set(1,{issue:40,agent:'agent:claude',kind:'work',status:'running'});
  assert.equal(short({stage:'Self-review'}),'Self-review');
  s.runners.clear();pullWork.busy.set('claude',{number:9,issues:[7],role:'fix'});assert.equal(short(),'✓ PR opened','work on another PR does not count');
  pullWork.busy.clear();assert.equal(short(),'✓ PR opened');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {dashboard as s,key,linkedPrs,pullWork,rowStatus} from '../src/dispatcher.mjs';
import {allWork,headerLines,issueJobs,jobLines,jobState,nextJob,pullJobs,pullStatus,quitNotice,rowStart,stateLines} from '../src/running-work.mjs';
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

test('every agent is in the header, with its container',()=>{
  const uuid='3f2a1b2c-1111-4222-8333-444455556666',base={live:()=>true,repo:'o/r'},entry=(kind,label,container,extra={})=>({kind,label,container,pid:5,running:true,created:Date.now()-1000,...extra});
  const saved=[entry('agent','o/r PR #61 review','branch-valet-agent-claude'),entry('test','o/r PR #58 tests','pr-tests-'+uuid),entry('draft','o/r choosing an agent for #12','branch-valet-agent-claude'),
    entry('draft','o/r release notes','branch-valet-agent-codex',{pid:9}),entry('draft','x/y reading notes','branch-valet-agent-codex'),entry('workspace','o/r #7','dispatch-workspace-1')];
  const all=allWork([job(61),job(58,'codex')],{...base,saved,release:{on:'release',version:'1.2.0',provider:'codex',phase:'Write the notes',pid:9,started:Date.now()}});
  assert.deepEqual(all.map(item=>[item.on,item.provider,item.container]),[['pr','claude','branch-valet-agent-claude'],['pr','codex','pr-tests-'+uuid],['release','codex','branch-valet-agent-codex'],['other','claude','branch-valet-agent-claude']]);
  const lines=jobLines(all,140,{limit:9});
  assert.match(lines[1],/^Codex · PR #58 · Isolated tests · 1:05 · pr-tests-3f2a$/);
  assert.match(lines[2],/^Codex · Release v1\.2\.0 · Write the notes · \d:\d\d · agent-codex$/);
  assert.match(lines[3],/^Claude · choosing an agent for #12 · /);
  assert.doesNotMatch(jobLines(all,60)[0],/agent-claude/,'the container goes first when there is no room');assert.match(jobLines(all,60)[0],/Isolated tests/);
  assert.equal(allWork([],{...base,saved,live:()=>false}).length,0,'a job whose process ended does not count');
  assert.match(headerLines({jobs:all},140).join('\n'),/agents 4/);
  assert.match(headerLines({jobs:all},140).join('\n'),/Claude · PR #61/);
  assert.doesNotMatch(headerLines({jobs:all,list:false},140).join('\n'),/Claude · PR #61|\[g\] Go to it/);
  assert.match(headerLines({jobs:all,list:false},140).join('\n'),/agents 4/);
  assert.equal(nextJob(all,all[1]).on,'release');assert.equal(nextJob(all,all[2]).number,61,'other work has no row');
  assert.match(jobLines([{on:'release',phase:'Tests'}],100)[0],/^BranchValet · Release · Tests +\[g\]/,'a step without an agent');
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

test('only the merge step of a conflict job says that conflicts are being resolved',()=>{
  const of=step=>pullStatus(pullJobs(new Map([['claude',{number:59,role:'pipeline',step}]]))[0]);
  assert.deepEqual(of('sync'),{short:'Resolving conflicts',wide:true,tone:'33'});
  assert.equal(of('tests').short,'updating PR');assert.equal(of().short,'updating PR');
});

test('the state of an agent takes more rows when one is too short, and loses nothing',()=>{
  const wrap=(text,width)=>{const out=[''];for(const word of text.split(' ')){const next=(out.at(-1)+' '+word).trim();if(next.length>width)out.push(word);else out[out.length-1]=next;}return out;};
  const files='codex is resolving src/world/shelter.ts, src/world/weather.ts, tests/weather.test.ts';
  const parts=jobState({on:'pr',provider:'codex',number:59,phase:'Merge base branch · '+files,started:Date.now()-65000},'*');
  assert.deepEqual(stateLines(parts,200,wrap),['* Codex · PR #59 · Merge base branch · '+files+' · 1:05   [g] Go to it']);
  assert.deepEqual(stateLines(parts,90,wrap),['* Codex · PR #59 · Merge base branch · 1:05   [g] Go to it','  '+files]);
  const narrow=stateLines(parts,50,wrap);
  assert.equal(narrow[0],'* Codex · PR #59 · 1:05   [g] Go to it');
  assert.equal(narrow.slice(1).map(line=>line.trim()).join(' '),'Merge base branch · '+files);
  assert.ok(narrow.every(line=>line.length<=50));
  assert.match(stateLines(parts,50,wrap,2)[1],/…$/,'the rest of the screen keeps its rows');
  assert.equal(stateLines(parts,50,wrap,2).length,2);
  assert.deepEqual(stateLines({before:'* codex · work',phase:'',after:' · 1:05   e Output'},12,wrap).length,1);
});

test('a conflict job started from the PR list tells its issue, with the whole description',async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'running-')),before=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;fs.rmSync(dir,{recursive:true,force:true});});
  const work=consoleWork(),seen=[],conflicted={...pr(59),mergeable:'CONFLICTING',headRefName:'agent/issue-40'},long='codex is resolving '+'src/file.ts, '.repeat(40).trim();
  const app=createConsole({repo:'o/r',work,paint(){},quit(){},open(){},ready:async()=>{},talk:async()=>{},
    runProposal:async(_pr,_p,step,_file,say)=>{say(long);const [job]=pullJobs(work.busy);seen.push([step,job.issues[0],pullStatus(job).short,job.phase.endsWith(long)]);throw Error('stop here');},
    git:{list:async()=>[conflicted],view:async()=>conflicted}});
  await app.refresh();app.key('x');app.key('2');app.key('h');
  for(let i=0;i<100&&!seen.length;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(seen,[['sync',40,'Resolving conflicts',true]]);
});

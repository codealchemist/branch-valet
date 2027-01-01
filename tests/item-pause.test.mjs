import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {dashboard as s,duetActions,footerLines,key,linkedPrs,menuRows,progress,pullWork,rowStatus,statusFor} from '../src/dispatcher.mjs';
import {itemPause} from '../src/item-pause.mjs';
import {failures} from '../src/failure.mjs';

const codex='agent:codex',esc='\x1b',plain=text=>text.replace(/\x1b\[[0-9;]*m/g,'');
const issue=(number,...labels)=>({number,title:'T'+number,url:'u',labels});
const pr=(number,headRefName)=>({number,title:'PR '+number,url:'u'+number,state:'OPEN',isDraft:false,isCrossRepository:false,headRefName,headRefOid:'head'+number,baseRefOid:'base',baseRefName:'main',
  author:{login:'x'},labels:[],owners:['codex'],closingIssuesReferences:[],mergeable:'MERGEABLE',changedFiles:0,additions:0,deletions:0,reviews:[],reviewRequests:[],statusCheckRollup:[],files:[]});
function setup(t,issues,prs=[]){
  const dir=fs.mkdtempSync(join(tmpdir(),'item-pause-')),{PATH,DISPATCH_STATE_DIR:state}=process.env;
  fs.writeFileSync(join(dir,'list.json'),JSON.stringify(prs));
  for(const item of prs)fs.writeFileSync(join(dir,item.number+'.json'),JSON.stringify(item));
  fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\ncase "$1 $2" in "pr list") cat "'+dir+'/list.json";; "pr view") cat "'+dir+'/$3.json";; *) echo "[]";; esac\n',{mode:0o755});
  fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});
  process.env.PATH=dir+':'+PATH;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{process.env.PATH=PATH;if(state===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=state;
    key(esc);key(esc);pullWork.busy.clear();s.runners.clear();linkedPrs().set([]);Object.assign(s,{issues:[],review:null,paused:false,autoDispatch:false,containerStates:{}});fs.rmSync(dir,{recursive:true,force:true});});
  Object.assign(s,{repo:'o/r',issues,sel:0,menuMode:'main',menuRow:0,menuIndexes:[0,0,0],paused:false,launching:false,autoDispatch:false,flow:false,reading:false,review:null,approval:null,containerStates:{}});
  s.runners.clear();linkedPrs().set(prs);
}
const button=label=>menuRows().flat().find(item=>item.label===label);

test('Space pauses the selected issue after y, and nothing starts on it until it resumes',t=>{
  setup(t,[issue(42,codex,'status:ready'),issue(43,codex,'status:ready')]);
  assert.match(plain(footerLines(300).join('\n')),/\[Space\] Pause .*\n.*\[P\] Pause all/);
  key(' ');assert.equal(s.menuMode,'confirm');assert.match(s.confirm.title,/^Pause issue #42\? Nothing starts/);
  key(esc);assert.equal(itemPause('o/r',42).read(),null,'Esc changes nothing');
  key(' ');key('y');
  assert.ok(itemPause('o/r',42).read(),'saved, so a new console knows it');
  assert.match(statusFor(s.issues[0]).reason,/Paused\. Press Space/);assert.equal(statusFor(s.issues[1]).reason,undefined);
  assert.equal(rowStatus(s.issues[0],{}).short,'Paused');
  assert.match(rowStatus(s.issues[0],{pending:{kind:'security',items:['x']}}).short,/U\]/,'a decision that waits stays visible');
  const start=number=>duetActions().find(item=>item.action==='start'&&item.number===number);
  assert.match(start(42).blocked,/^Paused/);assert.equal(start(43).blocked,undefined);
  key(' ');assert.match(s.confirm.title,/^Resume issue #42\?/);key('y');
  assert.equal(itemPause('o/r',42).read(),null);assert.equal(statusFor(s.issues[0]).reason,undefined);
});

test('Auto Send does not count a paused issue as waiting work',t=>{
  setup(t,[issue(42,codex,'status:ready'),issue(43,codex,'status:ready','model:light')]);
  itemPause('o/r',42).save();
  const question=plain(duetActions().find(item=>item.action==='auto-on').details);
  assert.match(question,/#43 codex/);assert.doesNotMatch(question,/#42/);
  const limit={provider:'codex',resetsAt:Date.now()+60000},state={held:true,stage:'Implementation',limit,history:[],failures:0};
  const resumes=paused=>failures({auto:true,issues:[{number:42,state,paused}]})[0].limit.resumesByItself;
  assert.deepEqual([resumes(false),resumes(true)],[true,false]);
});

test('pausing stops the agent of the issue and remembers it',async t=>{
  setup(t,[issue(42,codex,'status:in-progress')]);
  const child=spawn('sleep',['30'],{detached:true,stdio:'ignore'}),ended=new Promise(resolve=>child.on('exit',(code,signal)=>resolve(signal)));
  const runner={id:'x',issue:42,agent:codex,kind:'work',status:'running',pid:child.pid,child,started:Date.now()};s.runners.set('x',runner);
  key(' ');assert.match(s.confirm.title,/codex stops and its work is kept/);assert.equal(runner.status,'running','not before y');
  key('y');assert.equal(runner.status,'stopping');assert.equal(await ended,'SIGTERM');
  assert.equal(itemPause('o/r',42).read().agent,codex);
  assert.match(button('Resume').reason,/still stopping/);
  runner.status='interrupted';key(' ');assert.match(s.confirm.title,/codex continues its work/);
});

test('P pauses everything, also after y',t=>{
  setup(t,[issue(42,codex,'status:ready')]);
  key('P');assert.equal(s.paused,false);key('y');assert.equal(s.paused,true);
  assert.match(statusFor(s.issues[0]).reason,/Press P/);
  key('P');key('y');assert.equal(s.paused,false);
});

test('Space in the PR list pauses the PR with its issue, or a PR on its own',async t=>{
  setup(t,[issue(42,codex,'status:in-review')],[pr(37,'someone/idea'),pr(36,'agent/issue-42')]);
  await key('2');
  const {app}=s.review,frame=()=>plain(app.render(150,40));
  assert.match(frame(),/\[Space\] Pause/);
  await key(' ');assert.match(frame(),/Pause issue #42 and PR #36\?/);assert.equal(itemPause('o/r',42).read(),null);
  await key('y');assert.ok(itemPause('o/r',42).read());
  assert.match(frame(),/> +36 .* paused +\? PR 36[\s\S]*Paused · Space resumes it[\s\S]*\[Space\] Resume/);
  await key('D');await key('1');await key('1');assert.match(app.s.message,/PR #36 is paused/);assert.equal(pullWork.busy.size,0);
  await key(esc);await key(esc);await key(' ');await key('y');assert.equal(itemPause('o/r',42).read(),null);
  app.focus(37);await key(' ');await key('y');
  assert.ok(itemPause('o/r',37,true).read());assert.equal(itemPause('o/r',42).read(),null);
  assert.match(frame(),/37 .* paused +\? PR 37/);
  key('1');assert.equal(s.review,null);
  assert.deepEqual(progress().issues.map(item=>item.paused),[false]);
});

test('the PR list counts the agents in the header and makes room for the conflicts',async t=>{
  setup(t,[issue(42,codex,'status:in-progress'),issue(7,codex,'status:in-progress')],[pr(36,'agent/issue-42')]);
  await key('2');
  s.runners.set(1,{issue:7,agent:codex,kind:'work',status:'running',started:Date.now()});
  pullWork.busy.set('claude',{number:36,issues:[42],role:'pipeline',step:'sync',phase:'Merge base branch · claude is resolving '+'src/world/shelter.ts, '.repeat(9),started:Date.now()});
  const frame=plain(s.review.app.render(110,40)),lines=frame.split('\n');
  assert.match(frame,/Poll .*auto OFF .*dispatch enabled .*U approvals · J jobs .*agents 2\n─/,'the header counts the agents and leaves their lines to J');
  assert.doesNotMatch(frame,/\[g\] Go to it/);
  assert.match(frame,/REVIEW {14}TITLE\n>. 36 .*Resolving conflicts \? PR 36/);
  const at=lines.findIndex(line=>/pipeline · Merge base branch · 0:0\d {3}O Activity/.test(line));
  assert.ok(at>0);assert.match(lines[at+1],/claude is resolving/);assert.match(lines[at+2],/shelter\.ts/,'the whole description');
  assert.ok(lines.every(line=>line.length<=110));
});

test('w fixes the conflicts of the PR of an issue in review, after P or h',async t=>{
  const conflicting={...pr(36,'agent/issue-42'),labels:[{name:codex}],mergeable:'CONFLICTING'};
  setup(t,[issue(42,codex,'status:in-review'),issue(43,codex,'status:in-review')],[conflicting,pr(37,'agent/issue-43')]);
  const work=()=>menuRows().flat().find(item=>item.shortcut==='w');
  assert.deepEqual([work().label,work().disabled],['Start work · fix conflicts',false]);
  s.sel=1;assert.deepEqual([work().label,work().disabled],['Start work',true],'no conflicts, as before');s.sel=0;
  s.issues[0].labels=[codex,'status:ready'];assert.equal(work().label,'Start work','the agent of a ready issue merges the base branch itself');
  s.issues[0].labels=[codex,'status:in-review'];
  s.paused=true;assert.match(work().reason,/Press P/);await key('d');assert.equal(s.review,null);s.paused=false;
  const choices=()=>menuRows()[0].map(item=>item.shortcut+' '+item.label);
  key('w');
  assert.equal(s.review,null,'the issues stay on screen');
  assert.match(s.confirm.title,/^Codex merges main into #36, then the privacy and security checks and the tests run$/);
  assert.deepEqual(choices(),['Esc Back','P Push when all pass','h Hold for my review before pushing']);
  assert.equal(pullWork.busy.size,0,'nothing starts before P or h');
  key(esc);assert.equal(s.menuMode,'main');
  // Choosing an agent on the issue chooses who fixes them.
  key('W');key('1');key('1');assert.match(s.confirm.title,/^Claude merges main into #36/);
  key(esc);key(esc);key(esc);
  pullWork.busy.set('claude',{number:36,issues:[42],role:'fix',started:Date.now()});
  assert.match(work().reason,/being worked on/);pullWork.busy.clear();
});

test('x on an issue asks which agent fixes the conflicts, as in the PR list',async t=>{
  const conflicting={...pr(36,'agent/issue-42'),labels:[{name:codex}],mergeable:'CONFLICTING'};
  setup(t,[issue(42,codex,'status:in-review'),issue(43,codex,'status:in-review')],[conflicting,pr(37,'agent/issue-43')]);
  const items=()=>menuRows()[0].map(item=>item.shortcut+' '+item.label);
  assert.equal(button('Fix conflicts').shortcut,'x');
  s.sel=1;assert.equal(button('Fix conflicts'),undefined);s.sel=0;
  s.issues[0].labels=[codex,'status:ready'];assert.equal(button('Fix conflicts').disabled,false,'any status, as in the PR list');
  s.flow=true;key('x');
  assert.equal(s.confirm.title,'Fix conflicts of #36 with main');assert.deepEqual(items(),['Esc Back','2 Codex · author','1 Claude']);
  key('1');assert.match(s.confirm.title,/^Claude merges main into #36/);assert.deepEqual(items().slice(1),['P Push when all pass','h Hold for my review before pushing']);
  assert.deepEqual([s.review,s.flow],[null,true],'the view stays');
  key(esc);assert.deepEqual([s.menuMode,s.flow],['main',true],'also when you leave the question');s.flow=false;
  // The same questions in the PR list.
  await key('2');const frame=()=>plain(s.review.app.render(150,40));
  key('x');assert.match(frame(),/\[2\] Codex · author.*\[1\] Claude/);
  key('1');assert.match(frame(),/Claude merges main into #36/);assert.equal(pullWork.busy.size,0);
  key(esc);key(esc);
});

test('w lets you choose the agent when nobody here wrote the PR',async t=>{
  setup(t,[issue(42,codex,'status:in-review')],[{...pr(36,'agent/issue-42'),labels:[{name:'agent:human'}],owners:['human'],mergeable:'CONFLICTING'}]);
  key('w');assert.equal(s.confirm.title,'Fix conflicts of #36 with main');
  assert.deepEqual(menuRows()[0].map(item=>item.label),['Back','Claude','Codex']);
  key('2');assert.match(s.confirm.title,/^Codex merges main into #36/);assert.equal(s.review,null);
});

test('w says so when the conflicts are gone by the time the PR is read',async t=>{
  setup(t,[issue(42,codex,'status:in-review')],[pr(36,'agent/issue-42')]);
  linkedPrs().set([{...pr(36,'agent/issue-42'),mergeable:'CONFLICTING'}]);
  key('w');await key('P');
  assert.match(s.msg,/no conflicts now/);assert.deepEqual([s.review,s.menuMode,pullWork.busy.size],[null,'main',0]);
});

test('the conflict fix runs with the issues on screen',async t=>{
  setup(t,[issue(42,codex,'status:in-review')],[{...pr(36,'agent/issue-42'),labels:[{name:codex}],mergeable:'CONFLICTING'}]);
  const started=[];
  t.mock.method(pullWork.busy,'set',function(key,job){
    started.push([job.number,job.role,s.review,s.menuMode]);
    return Map.prototype.set.call(this,key,job);
  });
  key('w');await key('P');
  assert.deepEqual(started,[[36,'pipeline',null,'main']]);
  assert.equal(s.review,null);assert.match(s.msg,/#36 · Pipeline halted/,'docker is missing here');
});

test('the PR steps of an issue show the review and the checks that this console runs',t=>{
  setup(t,[issue(42,codex,'status:in-review')]);
  const pr={number:7,title:'Fix',url:'u',headRefOid:'h'.repeat(40),headRefName:'agent/issue-42',baseRefName:'main',reviews:[],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[]};
  const steps=()=>{linkedPrs().set([pr]);return plain(linkedPrs().lines(42,'status:in-review',100).join('\n'));};
  t.after(()=>{linkedPrs().set([]);pullWork.busy.clear();});
  assert.match(steps(),/○ +Review +Not reviewed yet/);
  s.runners.set('r',{id:'r',issue:42,agent:'agent:claude',kind:'review',pr:7,status:'reviewing',started:Date.now()});
  assert.match(steps(),/Review +running · Claude · Independent review/);
  s.runners.clear();
  pullWork.busy.set('codex test 7',{provider:'codex',number:7,role:'test',phase:'Running tests',started:Date.now()});
  assert.match(steps(),/Tests +Running tests · 0:/);
});

test('D asks for the mode and the agent of a discussion on any issue, and s asks before it stops an agent',()=>{
  s.review=null;s.menuMode='main';s.menuRow=0;s.menuIndexes=[0,0,0];s.sel=0;s.paused=false;s.runners.clear();
  s.issues=[{number:42,title:'T',labels:[{name:'status:ready'}]}];
  const labels=()=>menuRows()[0].map(item=>item.shortcut+' '+item.label);
  assert.ok(labels().includes('D Discuss'));
  key('D');assert.deepEqual(labels(),['Esc Back','1 Read-only','e Edit mode']);assert.equal(s.menuIndexes[0],1);
  key('e');assert.deepEqual(labels(),['Esc Back','1 Claude','2 Codex']);assert.match(s.confirm.title,/issue #42 · edit mode/);
  key('\x1b');assert.equal(s.menuMode,'main');
  const runner={issue:42,agent:'agent:claude',kind:'work',status:'running',started:Date.now()};s.runners.set(1,runner);
  key('s');assert.match(s.confirm.title,/^Stop Claude on issue #42\?/);assert.deepEqual(labels(),['Esc Back','y Stop']);
  key('\r');assert.equal(s.menuMode,'main');assert.equal(runner.status,'running');s.runners.clear();s.issues=[];
});

import test from 'node:test';
import {readRepository} from '../src/repositories.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {dashboard as s,duetActions,key,linkedPrs,menuRows,footerLines,progress,pullWork,reviewAgain,statusFor} from '../src/dispatcher.mjs';
import {workflow} from '../src/workflow.mjs';
import {FITS} from '../src/duet-actions.mjs';
import {issueRecord} from '../src/bridge-state.mjs';
import {containerLabel,workState,fitButtons} from '../src/dashboard.mjs';
const esc='\x1b',claude='agent:claude',codex='agent:codex';
const issue=(...labels)=>({number:42,labels});
const button=()=>menuRows()[0][0];

test('assigned ready and interrupted actions, external and review states',()=>{
 s.issues=[issue(claude,'status:ready')];
 assert.equal(button().label,'Start work');
 assert.equal(button().disabled,false);
 s.issues=[issue(codex,'status:in-progress')];
 assert.equal(button().label,'Resume work');
 assert.equal(button().disabled,false);
 assert.ok(statusFor(s.issues[0],claude).reason);
 s.runners.set(1,{issue:43,agent:codex,kind:'work',status:'running'});s.runners.set(2,{issue:44,agent:codex,kind:'review',status:'reviewing'});
 assert.equal(button().reason||'','','one development slot is free, and reviews do not count');
 s.runners.set(3,{issue:45,agent:codex,kind:'work',status:'running'});
 assert.equal(button().reason,'Codex is busy with issue 43 and issue 45, and it takes 2 development jobs at a time.');
 s.runners.clear();
 for(const [labels,state] of [
  [[claude,codex,'status:ready'],'conflict'],[['agent:copilot','status:ready'],'external'],
  [[codex,'status:in-review'],'review'],[[claude,'status:ready','status:in-progress'],'conflict']
 ]){
  const result=workState(labels,[claude,codex]);
  assert.equal(result.state,state);
  assert.ok(result.reason);
 }
});

test('Esc backs out of details, container, agent, picker and labels',()=>{
 s.issues=[issue('status:ready')];
 s.menuMode='work-agent';key(esc);
 assert.equal(s.menuMode,'main');
 key('1');assert.equal(s.menuMode,'main','1 is the view of the issues');
 key('W');assert.equal(s.menuMode,'agent-mode');
 assert.match(footerLines()[0],/─ Pick agent /);
 assert.deepEqual(menuRows()[0].map(item=>item.shortcut+' '+item.label),['1 Claude','2 Codex']);
 key('2');assert.match(footerLines()[0],/─ Pick agent › Codex /);
 assert.deepEqual(menuRows()[0].map(item=>item.shortcut+' '+item.label),['1 Start work','2 Discuss']);
 key(esc);assert.equal(s.menuMode,'agent-mode');assert.deepEqual(menuRows()[0].map(item=>item.label),['Claude','Codex']);
 key('2');key('2');assert.match(s.confirm.title,/issue #42 with codex/);key(esc);
 while(s.menuMode!=='main')key(esc);
 key('a');assert.match(footerLines()[0],/─ Agents /);
 key('2');assert.match(footerLines()[0],/Agents › Codex containers/);
 key(esc);assert.match(footerLines()[0],/─ Agents /);
 key('1');assert.equal(s.menuMode,'container-mode');
 assert.match(footerLines()[0],/Agents › Claude containers/);
 s.containerDetails={agent:claude,text:'test'};
 key(esc);assert.equal(s.containerDetails,null);assert.equal(s.menuMode,'container-mode');
 key(esc);assert.equal(s.menuMode,'agents');
 key(esc);assert.equal(s.menuMode,'main');
 s.labelPicker={focus:'options'};key(esc);assert.equal(s.labelPicker,null);
 s.errorViewer={};key(esc);assert.equal(s.errorViewer,null);
 key('\x1b[Z');assert.equal(s.menuRow,2);
 key('\t');assert.equal(s.menuRow,0);
 key('\x1b[D');assert.equal(s.menuIndexes[0],menuRows()[0].length-1);
 key('\x1b[C');assert.equal(s.menuIndexes[0],0);
});

test('the list of the agents takes the lower pane, then the whole screen, and leaves the rest alone',()=>{
 s.menuMode='main';s.menuRow=0;s.menuIndexes=[0,0,0];s.flow=s.jobsView=s.reading=false;s.issues=[issue('status:ready'),issue('status:ready',43)];s.sel=0;
 key('a');assert.deepEqual([s.menuMode,s.agentsView.full],['agents',false]);
 for(const k of ['f','J','z'])key(k);
 assert.deepEqual([s.flow,s.jobsView,s.reading,s.menuMode],[false,false,false,'agents']);
 key('\x1b[B');assert.deepEqual([s.sel,s.agentsView.at],[0,1],'the arrows choose an agent, not an issue');
 key('\r');assert.deepEqual([s.menuMode,s.pendingAgent],['container-mode',codex]);key(esc);assert.equal(s.menuMode,'agents');
 key('a');assert.equal(s.agentsView.full,true);key('a');assert.equal(s.menuMode,'main');
 s.flow=true;key('a');key(esc);assert.deepEqual([s.menuMode,s.flow],['main',true],'the flow is still there');s.flow=false;
});

test('stopped containers override cached auth and Blender remains visible',()=>{
 s.claudeAuthReady=s.codexAuthReady=true;
 for(const agent of [claude,codex])s.containerStates[agent]={agent:'exited',proxy:'exited'};
 s.menuMode='container-mode';s.pendingAgent=claude;
 const footer=footerLines().join(' ');
 assert.doesNotMatch(footer,/READY|Signed in/);
 assert.match(footer,/○ Claude/);
 assert.match(footer,/○ Codex/);
 assert.match(footer,/Blender/);
 assert.equal(containerLabel({agent:'running',proxy:'exited'}),'PARTIAL');
 s.containerStates[claude]={agent:'running',proxy:'running',outdated:true};
 assert.match(containerLabel(s.containerStates[claude]),/OUTDATED/);
 assert.match(statusFor(issue(claude,'status:ready')).reason,/Outdated/);
 assert.equal(fitButtons(['one','two','three'],2,9,x=>x.length),'two three');
});

test('narrow terminal keeps the work action and the agents visible',()=>{
 s.menuMode='main';s.menuRow=0;s.menuIndexes=[0,0,0];
 s.issues=[issue(claude,'status:ready')];
 const lines=footerLines(42);
 assert.match(lines[1],/Start work/);
 for(const name of ['Claude','Codex'])assert.ok(lines.some(line=>line.includes(name)));
 assert.ok(lines.slice(0,-1).every(line=>line.length<=42));
});

test('issue stats menu toggles each section independently and restores main menu',()=>{
 key('m');
 assert.match(footerLines()[0],/Stats/);
 const titles=()=>menuRows()[0].map(item=>item.label);
 assert.deepEqual(titles(),['Machine On','Agents Off','Containers Off']);
 for(const k of ['1','2','3'])key(k);
 assert.deepEqual(titles(),['Machine Off','Agents On','Containers On']);
 key(esc);assert.equal(s.menuMode,'main');
 key('m');assert.equal(titles()[0],'Machine Off');
 for(const k of ['1','2','3'])key(k);
 key(esc);
});
test('shared job details toggle without changing issue selection',()=>{
 const index=s.sel;
 key('J');assert.equal(s.jobsView,true);
 key(esc);assert.equal(s.jobsView,false);
 assert.equal(s.sel,index);
});

test('an issue in review offers an independent review by the other provider',()=>{
 s.runners.clear();s.menuMode='main';s.sel=0;s.paused=false;s.launching=false;
 s.issues=[issue(codex,'status:in-review')];
 const review=()=>menuRows()[0].find(item=>item.shortcut==='v');
 assert.equal(review().label,'Review · claude');assert.equal(review().disabled,false);
 s.issues=[issue(claude,'status:in-review','review:complete')];
 assert.equal(review().label,'Review again · codex');
 for(const [id,issue,kind] of [[1,43,'work'],[2,44,'work'],[3,45,'review']])s.runners.set(id,{issue,agent:codex,kind,status:'running'});
 assert.equal(review().reason,'','development does not hold up a review');
 s.runners.set(4,{issue:46,agent:codex,kind:'review',status:'reviewing'});
 assert.match(review().reason,/busy with issue 45 and issue 46, and it takes 2 reviews at a time/);
 s.runners.clear();s.issues=[issue(codex,'status:ready')];
 assert.equal(review(),undefined);
});

test('new issues open from the issue list',()=>{
 s.runners.clear();s.menuMode='main';s.issues=[];
 const item=menuRows().flat().find(entry=>entry.shortcut==='n');
 assert.equal(item.label,'New issues');
});

test('turning Auto on or off needs a confirmation',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'auto-')),before=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=root;
 t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;fs.rmSync(root,{recursive:true,force:true});});
 s.repo='o/r';s.runners.clear();s.issues=[];s.autoDispatch=false;s.menuMode='main';
 for(const keys of [['A','\r'],['A',esc],['A','A',esc]]){
  for(const k of keys)key(k);
  assert.deepEqual([s.autoDispatch,s.menuMode,fs.readdirSync(root).length],[false,'main',0],'not turned on by '+JSON.stringify(keys));
 }
 key('A');
 assert.deepEqual(menuRows()[0].map(item=>item.label),['Back','Turn Auto on']);
 assert.match(footerLines()[0],/Turn Auto on/);
 key('y');
 assert.deepEqual([s.autoDispatch,s.menuMode,readRepository('o/r').autoSend],[true,'main',true]);
 key('A');key('\r');assert.deepEqual([s.autoDispatch,s.menuMode],[true,'main'],'Enter is Back');
 key('A');assert.deepEqual(menuRows()[0].map(item=>item.label),['Back','Turn Auto off']);key('y');
 assert.deepEqual([s.autoDispatch,readRepository('o/r').autoSend],[false,false]);
});

test('unchecking a label removes it, and only changes are sent',async t=>{
 const dir=fs.mkdtempSync(join(tmpdir(),'labels-')),log=join(dir,'log'),path=process.env.PATH;
 t.after(()=>{process.env.PATH=path;fs.rmSync(dir,{recursive:true,force:true});});
 // The list still answers with the old labels, like a poll that started earlier.
 const old=JSON.stringify([{number:32,title:'x',url:'u',updatedAt:'1',assignees:[],labels:[{name:claude},{name:codex},{name:'status:ready'}]}]);
 fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\ncase "$1 $2" in "issue edit") echo "$@" >> "'+log+'";; "issue list") echo \''+old+'\';; *) echo "[]";; esac\n',{mode:0o755});
 fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});
 process.env.PATH=dir+':'+path;
 s.autoDispatch=false;s.repo='o/r';s.sel=0;s.issues=JSON.parse(old);
 const names=[claude,codex,'priority:high'];
 const open=()=>{s.labelPicker={names,before:new Set([claude,codex]),checked:new Set([claude,codex]),index:0,issue:32,focus:'options'};};
 open();key('a');
 assert.equal(s.labelPicker,null);assert.equal(s.msg,'No label changes.');
 open();
 for(const k of [' ','j','j',' ','a'])key(k);
 for(let i=0;i<100&&!/^#32: /.test(s.msg);i++)await wait(50);
 assert.equal(s.msg,'#32: added priority:high · removed agent:claude.');
 assert.equal(fs.readFileSync(log,'utf8'),'issue edit 32 --repo o/r --add-label priority:high --remove-label agent:claude\n');
 assert.deepEqual(s.issues[0].labels.map(x=>x.name||x),[codex,'status:ready','priority:high']);
});

test('a reviewed PR can be read, and work on it blocks its issue',t=>{
 t.after(()=>{pullWork.busy.clear();linkedPrs().set([]);s.issues=[];});
 s.runners.clear();s.menuMode='main';s.sel=0;s.paused=false;s.launching=false;s.issues=[issue(codex,'status:ready')];
 const read=()=>menuRows()[0].find(item=>item.shortcut==='V');
 const pr={number:36,headRefName:'agent/issue-42',headRefOid:'a',reviews:[]};
 linkedPrs().set([pr]);assert.equal(read(),undefined);
 linkedPrs().set([{...pr,reviews:[{authorAssociation:'OWNER',state:'COMMENTED',body:'x'}]}]);assert.equal(read().label,'Read review');
 assert.ok(!statusFor(s.issues[0]).reason);
 pullWork.busy.set('codex',{number:9,issues:[7],role:'discussion'});
 assert.ok(!statusFor(s.issues[0]).reason,'work on another PR does not block it');
 pullWork.busy.set('claude',{number:36,issues:[42],role:'discussion'});
 assert.match(statusFor(s.issues[0]).reason,/pull request is being worked on/);
 s.issues=[issue(codex,'status:in-review')];
 assert.match(menuRows()[0].find(item=>item.shortcut==='v').reason,/being worked on/);
 pullWork.busy.clear();
 assert.equal(menuRows()[0].find(item=>item.shortcut==='v').disabled,false);
});

test('fixes pushed from the review return the issue to review',async t=>{
 const dir=fs.mkdtempSync(join(tmpdir(),'review-labels-')),log=join(dir,'log'),path=process.env.PATH;
 t.after(()=>{process.env.PATH=path;s.issues=[];fs.rmSync(dir,{recursive:true,force:true});});
 fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\ncase "$1 $2" in "issue edit") echo "$@" >> "'+log+'";; *) echo "[]";; esac\n',{mode:0o755});
 process.env.PATH=dir+':'+path;s.repo='o/r';
 s.issues=[{number:42,labels:[codex,'status:ready','review:complete']}];
 await reviewAgain(42);
 assert.deepEqual(s.issues[0].labels,[codex,'status:in-review']);
 assert.match(fs.readFileSync(log,'utf8'),/--add-label status:in-review --remove-label status:ready,review:complete/);
});

test('the status file gets the state of this console, and nothing while it loads',t=>{
 const dir=fs.mkdtempSync(join(tmpdir(),'progress-')),before=process.env.DISPATCH_STATE_DIR;
 process.env.DISPATCH_STATE_DIR=dir;
 t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;linkedPrs().set([]);s.issues=[];s.runners.clear();s.containerStates={};s.claudeAuthReady=null;fs.rmSync(dir,{recursive:true,force:true});});
 s.repo='o/r';s.runners.clear();s.autoDispatch=true;s.paused=false;s.issues=[issue(codex,'status:ready')];
 linkedPrs().set([{number:36,headRefName:'agent/issue-42',headRefOid:'a',reviews:[],reviewRequests:[],statusCheckRollup:[],owners:['codex']},{number:37,headRefName:'topic',headRefOid:'b',reviews:[],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[{number:42}],owners:['human']}]);
 s.containerStates={'agent:claude':{agent:'running'}};s.claudeAuthReady=false;
 let state=progress();
 assert.deepEqual(state.pulls.map(item=>[item.pr.number,item.issue,item.auto]),[[36,42,true]],'only pull requests of the agents');
 assert.deepEqual(state.signIn,['claude']);assert.equal(state.issues[0].running,undefined);
 s.runners.set('x',{issue:42,agent:codex,kind:'work',status:'running'});
 state=progress();
 assert.equal(state.issues[0].running,'work');assert.equal(state.pulls[0].running,true);
 s.autoDispatch=false;
});

test('2 lists all PRs over the issues while issue work goes on',async t=>{
 const dir=fs.mkdtempSync(join(tmpdir(),'pull-list-')),log=join(dir,'log'),path=process.env.PATH,state=process.env.DISPATCH_STATE_DIR;
 const pr=(number,headRefName,extra={})=>({number,title:'PR '+number,url:'u'+number,state:'OPEN',isDraft:false,isCrossRepository:false,headRefName,headRefOid:'head'+number,
  baseRefOid:'base',baseRefName:'main',author:{login:'x'},labels:[{name:codex}],closingIssuesReferences:[],mergeable:'MERGEABLE',changedFiles:1,additions:1,deletions:0,reviews:[],reviewRequests:[],statusCheckRollup:[],files:[],...extra});
 const prs=[pr(37,'someone/idea'),pr(36,'agent/issue-42')];
 t.after(()=>{key(esc);process.env.PATH=path;if(state===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=state;
  pullWork.busy.clear();s.runners.clear();linkedPrs().set([]);s.issues=[];s.review=null;fs.rmSync(dir,{recursive:true,force:true});});
 fs.writeFileSync(join(dir,'list.json'),JSON.stringify(prs));
 for(const item of prs)fs.writeFileSync(join(dir,item.number+'.json'),JSON.stringify(item));
 fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\necho "$@" >> "'+log+'"\ncase "$1 $2" in "pr list") cat "'+dir+'/list.json";; "pr view") cat "'+dir+'/$3.json";; *) echo "[]";; esac\n',{mode:0o755});
 fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});
 process.env.PATH=dir+':'+path;process.env.DISPATCH_STATE_DIR=dir;
 s.repo='o/r';s.menuMode='main';s.menuRow=0;s.menuIndexes=[0,0,0];s.sel=0;s.paused=s.launching=s.flow=false;s.issues=[{...issue(codex,'status:in-review'),title:'T',url:'u'}];
 linkedPrs().set([prs[1]]);
 const plain=text=>text.replace(/\x1b\[[0-9;]*m/g,''),app=()=>s.review.app,frame=()=>plain(app().render(150,40));
 await key('2');
 assert.match(frame(),/Pull requests {2}o\/r {2}\| {2}2 open\n[\s\S]*Poll .*auto OFF .*dispatch enabled .*agents 0[\s\S]*37[\s\S]*PR 37[\s\S]*> +36[\s\S]*PR 36/,'starts on the PR of the selected issue');
 assert.match(frame(),/\[v\] Review /);
 key('v');assert.match(frame(),/\[1\] Claude[\s\S]*\[3\] Copilot/,'the review of the issue, or Copilot');key(esc);
 const [one]=menuRows()[0].filter(item=>item.shortcut==='v');assert.equal(one.disabled,false);

 s.runners.set(1,{issue:42,agent:codex,kind:'work',status:'running',started:Date.now()});
 assert.match(frame(),/agents 1[\s\S]*issue work[\s\S]*Issue #42 · codex · work/);
 assert.doesNotMatch(frame(),/Codex · Issue #42|\[g\] Go to it/);
 key('D');key('1');await key('1');
 assert.match(app().s.message,/Issue #42 has an active agent/);assert.equal(pullWork.busy.size,0);
 assert.equal(progress().issues[0].running,'work');
 s.runners.clear();key(esc);key(esc);

 // The other way round: work on the PR keeps its issue from starting.
 pullWork.busy.set('claude',{number:36,issues:[42],role:'fix',started:Date.now()});
 s.issues[0].labels=[codex,'status:ready'];
 assert.match(statusFor(s.issues[0]).reason,/2 shows it/);
 assert.deepEqual(progress().pulls.map(item=>[item.pr.number,item.issue,Boolean(item.running)]),[[37,undefined,false],[36,42,true]],'the status file has PRs without an issue too');
 s.menuMode='container-mode';s.pendingAgent=claude;s.containerStates={[claude]:{agent:'running',proxy:'running'}};
 assert.equal(menuRows()[0].find(item=>item.label==='Stop containers').disabled,true);
 s.menuMode='main';pullWork.busy.clear();

 key('1');assert.equal(s.review,null);
 assert.equal(linkedPrs().of(42)[0].number,36);
 for(const k of ['p','P','R'])await key(k);
 assert.equal(s.review,null,'only the numbers of the first line change the view');
});

test('u opens the usage page from the issues',()=>{
 assert.ok(menuRows().flat().some(item=>item.label==='Usage'&&item.shortcut==='u'));
});

test('issues, pull requests and releases are one key apart, and each keeps its place',async t=>{
 const dir=fs.mkdtempSync(join(tmpdir(),'views-')),before=process.env.DISPATCH_STATE_DIR,path=process.env.PATH;process.env.DISPATCH_STATE_DIR=dir;
 fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\necho "[]"\n',{mode:0o755});fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});process.env.PATH=dir+':'+path;
 t.after(()=>{process.env.PATH=path;if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;s.review=null;s.paused=false;s.issues=[];fs.rmSync(dir,{recursive:true,force:true});});
 s.repo='o/r';s.review=null;s.menuMode='main';s.paused=true;s.issues=[issue('status:ready'),{number:43,labels:[]}];s.sel=1;
 const frame=()=>s.review.app.render(140,40).replace(/\x1b\[[0-9;]*[A-Za-z]/g,'');
 await key('3');
 assert.match(frame(),/ \[1\] Issues \(2\) │ \[2\] Pull requests[^│]*│‹\[3\] Releases \(0\)›/);
 assert.match(frame(),/\[w\] Prepare release · not now/);
 s.review.app.key('w');assert.match(s.review.app.s.message,/paused/,'nothing starts while paused');assert.equal(s.review.app.s.menu,null);
 s.paused=false;s.review.app.key('w');assert.match(frame(),/Who writes the notes\?/);assert.match(frame(),/\[1\] Claude[^\n]*\[2\] Codex/);
 s.review.app.key(esc);await s.review.app.key(esc);assert.equal(s.review,null,'Esc goes back to where you were');assert.equal(s.sel,1);
 await key('3');assert.match(frame(),/‹\[3\] Releases/);
 await s.review.app.key('2');assert.match(frame(),/‹\[2\] Pull requests/);
 await s.review.app.key('2');assert.match(frame(),/‹\[2\] Pull requests/);
 await s.review.app.key('3');assert.match(frame(),/‹\[3\] Releases/);
 await s.review.app.key(esc);assert.match(frame(),/‹\[2\] Pull requests/);
 await s.review.app.key('1');assert.equal(s.review,null);assert.equal(s.sel,1);s.sel=0;
});

test('the menus of the three views follow the same rules',async t=>{
 const dir=fs.mkdtempSync(join(tmpdir(),'menus-')),before=process.env.DISPATCH_STATE_DIR,path=process.env.PATH;process.env.DISPATCH_STATE_DIR=dir;
 const pr={number:36,title:'PR 36',state:'OPEN',isDraft:false,headRefName:'agent/issue-42',headRefOid:'a'.repeat(40),baseRefName:'main',updatedAt:'2026-01-01T00:00:00Z',url:'u',mergeable:'MERGEABLE',labels:[],reviews:[],reviewRequests:[],baseRefOid:'base',changedFiles:1,additions:1,deletions:0,files:[],statusCheckRollup:[],closingIssuesReferences:[],isCrossRepository:false,author:{login:'o'}};
 fs.writeFileSync(join(dir,'list.json'),JSON.stringify([pr]));fs.writeFileSync(join(dir,'pr.json'),JSON.stringify(pr));
 fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\ncase "$1 $2" in "pr list") cat "'+dir+'/list.json";; "pr view") cat "'+dir+'/pr.json";; *) echo "[]";; esac\n',{mode:0o755});fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});process.env.PATH=dir+':'+path;
 t.after(()=>{process.env.PATH=path;if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;s.review=null;s.issues=[];fs.rmSync(dir,{recursive:true,force:true});});
 s.repo='o/r';s.review=null;s.menuMode='main';s.menuRow=0;s.menuIndexes=[0,0,0];s.flow=s.paused=false;s.sel=0;s.issues=[{...issue(codex,'status:in-review'),title:'T',url:'u'}];
 const plain=text=>text.replace(/\x1b\[[0-9;]*[A-Za-z]/g,''),menus={issues:plain(footerLines(400).join('\n'))},headers={};
 // The menu is under the last rule.
 for(const [view,k] of [['pulls','2'],['releases','3']]){
  await (s.review?s.review.app:{key}).key(k);
  const lines=plain(s.review.app.render(400,40)).split('\n'),first=lines.findLastIndex(line=>line.startsWith('─'));
  menus[view]=lines.slice(first).join('\n');headers[view]=lines[0];
 }
 const help={},items=Object.fromEntries(Object.entries(menus).map(([view,text])=>{
  help[view]=text.split('\n').find(line=>line.startsWith('↑↓ ')).trimEnd();
  return [view,[...text.matchAll(/\[(Space|Esc|.)\] (.+?)(?= {2}|$)/gm)].map(([,k,label])=>({k,label}))];
 }));
 for(const header of Object.values(headers))assert.match(header,/\[1\] Issues.*\[2\] Pull requests.*\[3\] Releases/);
 for(const [view,list] of Object.entries(items)){
  assert.deepEqual(list.filter(({k,label})=>/^[123]$/.test(k)||/^(Issues|Pull requests|Releases)$/.test(label)),[],view+' repeats a view of the first line');
  assert.equal(new Set(list.map(({k})=>k)).size,list.length,view+' uses a key twice');
 }
 // The same action has one key and one name, and comes in the same order.
 const shared=['o Open on GitHub','m Stats','r Refresh','q Quit'];
 for(const view of ['issues','pulls'])assert.deepEqual(items[view].map(({k,label})=>k+' '+label).filter(text=>shared.includes(text)),shared,view);
 assert.deepEqual(items.releases.map(({k,label})=>k+' '+label).filter(text=>shared.includes(text)),shared.slice(-2));
 // The agents are the last row, with the key that opens their list.
 for(const [view,list] of Object.entries(items))assert.deepEqual(list.slice(-1).map(({k,label})=>k+' '+label),['a Agents'],view);
 assert.equal(new Set(Object.values(menus).map(text=>text.split('\n').find(line=>/ Claude/.test(line)).trim().replace(/[○▲●]/g,'·'))).size,1,'the same row in every view');
 const order=view=>items[view].map(({k})=>k).filter(k=>['v','D','Space','l','f','o','m','r','q'].includes(k));
 assert.deepEqual(order('pulls'),order('issues'));

 // The menu of an agent: the same keys, names and reasons, and a question before it stops.
 s.containerStates={[claude]:{agent:'running',proxy:'running'},[codex]:{agent:'running',proxy:'running'}};s.claudeAuthReady=true;s.codexAuthReady=false;
 t.after(()=>{s.containerStates={};s.claudeAuthReady=s.codexAuthReady=null;s.menuMode='main';});
 const shown=text=>[...text.matchAll(/\[(Esc|.)\] (.+?)(?= {2}|$)/gm)].map(([,k,label])=>k+' '+label.replace(/ ›$/,'')).filter(text=>!text.startsWith('w '));
 const under=text=>{const lines=plain(text).split('\n');return lines.slice(lines.findLastIndex(line=>line.startsWith('─')));};
 const agentMenus={},questions={};
 const states=()=>{s.containerStates={[claude]:{agent:'running',proxy:'running'},[codex]:{agent:'running',proxy:'running'}};s.claudeAuthReady=true;s.codexAuthReady=false;};
 for(const [view,k] of [['pulls','2'],['releases','3'],['issues','1']]){
  const press=k=>s.review?s.review.app.key(k):key(k);
  await press(k);if(view==='pulls')await s.review.app.poll();
  const frame=()=>{states();return under(s.review?s.review.app.render(400,40):footerLines(400).join('\n'));};
  states();press('a');assert.match(frame()[0],/─ Agents ─/);assert.match(frame().join('\n'),/\n↑↓ agent   1-3 or Enter open   a full screen   Esc back/);press('2');agentMenus[view]=shown(frame().join('\n'));assert.match(frame()[0],/Codex containers/);
  press('2');questions[view]=shown(frame().join('\n')).slice(0,2);assert.match(frame()[0],/Codex containers/);
  press('\r');assert.deepEqual(shown(frame().join('\n')),agentMenus[view],'Enter goes back in '+view);
  press(esc);press(esc);
 }
 const wanted=['1 Start containers','2 Stop containers','r Restart containers','3 Details','4 Open shell','5 Agent activity','6 Sign in required','7 Update account','8 Sign out','Esc Back'];
 assert.deepEqual(agentMenus,{pulls:wanted,releases:wanted,issues:wanted});
 assert.deepEqual(questions,{pulls:['Esc Back','y Stop containers'],releases:['Esc Back','y Stop containers'],issues:['Esc Back','y Stop containers']});
 const keys=Object.values(help).map(line=>line.replace(/^↑↓ \S+/,''));
 assert.equal(new Set(keys).size,1);assert.match(keys[0],/1 2 3 views$/);
});

test('Duet is offered what the menus allow, and a stopped issue its decision',async t=>{
 const dir=fs.mkdtempSync(join(tmpdir(),'offers-')),before=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=dir;
 t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;fs.rmSync(dir,{recursive:true,force:true});s.runners.clear();s.issues=[];s.paused=false;s.containerStates={};});
 const kinds=()=>duetActions().filter(item=>!item.derived).map(item=>[item.action,item.agent,item.number].filter(Boolean).join(' '));
 s.repo='o/r';s.paused=false;s.autoDispatch=false;s.launching=false;s.runners.clear();s.containerStates={[codex]:{agent:'running',proxy:'running'}};
 s.issues=[issue('status:ready')];
 assert.deepEqual(kinds(),['refresh','pause','auto-on','release','release claude','release codex','test-button','containers-stop codex','containers-restart codex','choose-types','choose-type 42','start claude 42','start codex 42','choose-agent 42']);
 assert.ok(duetActions().find(item=>item.action==='auto-on').button);
 duetActions().find(item=>item.action==='pause').run();assert.equal(s.paused,true);
 assert.ok(kinds().includes('unpause'));
 const starts=()=>duetActions().filter(item=>['start','resume'].includes(item.action));
 assert.ok(starts().length===2&&starts().every(item=>!item.run&&item.blocked==='BranchValet is paused, so no work starts'));
 s.paused=false;const [free]=starts();assert.ok(free.run);
 s.runners.set(1,{id:'x',issue:52,agent:claude,kind:'work',status:'running'});pullWork.busy.set('claude',{number:62,role:'fix'});
 const [held,open]=starts();
 assert.equal(held.line,free.line,'a refusal keeps the line, so that it can say why');
 assert.equal(held.blocked,'Claude is busy with issue 52 and PR 62, and it takes 2 development jobs at a time');assert.equal(open.blocked,undefined);
 s.runners.clear();pullWork.busy.clear();
 s.paused=false;s.issues=[issue(codex,'status:in-progress')];
 assert.ok(kinds().includes('resume codex 42'));
 for(const [labels,state] of [[['status:ready',codex],'ready'],[['status:in-progress',codex],'in-progress'],[['status:in-review',codex],'in-review'],[['status:done'],'done'],[[],'new']]){
  s.issues=[issue(...labels)];
  const fits=[...FITS.issue[state],'stop','choose-type'];
  assert.equal(issueRecord('o/r',{number:42,labels}).record.state,state);
  for(const item of duetActions().filter(item=>item.number===42&&!/^(add|remove) (agent|priority|model|type):/.test(item.name)))assert.ok(fits.includes(item.name),state+' '+item.name);
 }
 s.issues=[issue(codex,'status:in-progress')];
 s.runners.set(1,{id:'x',issue:42,agent:codex,kind:'work',status:'running'});
 assert.deepEqual(kinds().slice(7),['choose-types','choose-type 42','stop 42'],'no container power while it works');s.runners.clear();
 workflow('o/r',42).save({stage:'Security review',held:true,provider:'codex',failures:0,history:[],pending:{kind:'security',id:'p',sha:'a'.repeat(40),items:['CI file a/x b/x']}});
 const [accept,reject]=duetActions().filter(item=>item.number===42&&!item.derived&&item.name!=='choose-type');
 assert.deepEqual([accept.action,accept.button,reject.action,reject.button],['accept',true,'reject',undefined]);
 // A decision made elsewhere closes the screen here.
 key('U');assert.ok(s.approval);s.paused=true;
 await reject.run();key('x');
 assert.equal(s.approval,null);assert.match(workflow('o/r',42).read().decision.message,/Fix these findings/);
});

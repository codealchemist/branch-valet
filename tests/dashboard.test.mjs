import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {dashboard as s,key,linkedPrs,menuRows,footerLines,reviewAgain,reviews,statusFor} from '../src/dispatcher.mjs';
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
 s.runners.set(1,{issue:43,agent:codex,status:'running'});
 assert.match(button().reason,/busy/);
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
 key('w');assert.equal(s.menuMode,'work-agent');key(esc);
 assert.equal(s.menuMode,'main');
 key('1');assert.equal(s.menuMode,'agent-mode');
 assert.match(footerLines()[0],/─ Claude /);
 key('C');assert.match(footerLines()[0],/Claude › Codex containers/);
 key(esc);assert.match(footerLines()[0],/─ Claude /);
 key('c');assert.equal(s.menuMode,'container-mode');
 assert.match(footerLines()[0],/Claude › Containers/);
 s.containerDetails={agent:claude,text:'test'};
 key(esc);assert.equal(s.containerDetails,null);assert.equal(s.menuMode,'container-mode');
 key(esc);assert.equal(s.menuMode,'agent-mode');
 key(esc);assert.equal(s.menuMode,'main');
 s.labelPicker={focus:'options'};key(esc);assert.equal(s.labelPicker,null);
 s.errorViewer={};key(esc);assert.equal(s.errorViewer,null);
 key('\x1b[Z');assert.equal(s.menuRow,2);
 key('\t');assert.equal(s.menuRow,0);
 key('\x1b[D');assert.equal(s.menuIndexes[0],menuRows()[0].length-1);
 key('\x1b[C');assert.equal(s.menuIndexes[0],0);
});

test('stopped containers override cached auth and Blender remains visible',()=>{
 s.claudeAuthReady=s.codexAuthReady=true;
 for(const agent of [claude,codex])s.containerStates[agent]={agent:'exited',proxy:'exited'};
 s.menuMode='container-mode';s.pendingAgent=claude;
 const footer=footerLines().join(' ');
 assert.doesNotMatch(footer,/READY|Signed in/);
 assert.match(footer,/claude · STOPPED/);
 assert.match(footer,/codex · STOPPED/);
 assert.match(footer,/Blender/);
 assert.equal(containerLabel({agent:'running',proxy:'exited'}),'PARTIAL');
 s.containerStates[claude]={agent:'running',proxy:'running',outdated:true};
 assert.match(containerLabel(s.containerStates[claude]),/OUTDATED/);
 assert.match(statusFor(issue(claude,'status:ready')).reason,/Outdated/);
 assert.equal(fitButtons(['one','two','three'],2,9,x=>x.length),'two three');
});

test('narrow terminal keeps the work action and all three runtime indicators visible',()=>{
 s.menuMode='main';s.menuRow=0;s.menuIndexes=[0,0,0];
 s.issues=[issue(claude,'status:ready')];
 const lines=footerLines(42);
 assert.match(lines[1],/Start work/);
 for(const name of ['claude','codex','Blender'])assert.ok(lines.some(line=>line.includes(name)));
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
 s.runners.set(1,{issue:43,agent:codex,status:'running'});
 assert.match(review().reason,/busy/);
 s.runners.clear();s.issues=[issue(codex,'status:ready')];
 assert.equal(review(),undefined);
});

test('new issues open from the issue list',()=>{
 s.runners.clear();s.menuMode='main';s.issues=[];
 const item=menuRows().flat().find(entry=>entry.shortcut==='n');
 assert.equal(item.label,'New issues');
});

test('turning Auto on needs a confirmation, turning it off does not',t=>{
 const saved=[];
 t.mock.method(fs,'writeFileSync',(_,text)=>{saved.push(JSON.parse(text).autoDispatch);});
 t.mock.method(fs,'renameSync',()=>{});
 s.runners.clear();s.issues=[];s.autoDispatch=false;s.menuMode='main';
 for(const keys of [['a','\r'],['a',esc],['a','a',esc]]){
  for(const k of keys)key(k);
  assert.deepEqual([s.autoDispatch,s.menuMode,saved.length],[false,'main',0],'not turned on by '+JSON.stringify(keys));
 }
 key('a');
 assert.deepEqual(menuRows()[0].map(item=>item.label),['Back','Turn Auto on']);
 assert.match(footerLines()[0],/Turn Auto on/);
 key('y');
 assert.deepEqual([s.autoDispatch,s.menuMode,saved],[true,'main',[true]]);
 key('a');
 assert.deepEqual([s.autoDispatch,saved],[false,[true,false]]);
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
 t.after(()=>{reviews.clear();linkedPrs().set([]);s.issues=[];});
 s.runners.clear();s.menuMode='main';s.sel=0;s.paused=false;s.launching=false;s.issues=[issue(codex,'status:ready')];
 const read=()=>menuRows()[0].find(item=>item.shortcut==='V');
 const pr={number:36,headRefName:'agent/issue-42',headRefOid:'a',reviews:[]};
 linkedPrs().set([pr]);assert.equal(read(),undefined);
 linkedPrs().set([{...pr,reviews:[{state:'COMMENTED',body:'x'}]}]);assert.equal(read().label,'Read review');
 assert.ok(!statusFor(s.issues[0]).reason);
 const busy=new Map([['claude',{role:'discussion'}]]);
 reviews.set(36,{issue:42,app:{s:{busy}}});
 assert.match(statusFor(s.issues[0]).reason,/pull request is being worked on/);
 s.issues=[issue(codex,'status:in-review')];
 assert.match(menuRows()[0].find(item=>item.shortcut==='v').reason,/being worked on/);
 busy.clear();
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

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripVTControlCharacters as plain} from 'node:util';
import {COPILOT,GRACE,localBlock,startLog,startOf,startStatus,startStep} from '../src/agent-start.mjs';
import {workState} from '../src/dashboard.mjs';
import {issueFlowLines} from '../src/issue-flow.mjs';
import {dashboard as s,key,linkedPrs,menuRows,poll,rowStatus,statusFor} from '../src/dispatcher.mjs';

const bot={login:'Copilot',type:'Bot'},owner={login:'ana',type:'User'},T=Date.parse('2026-12-01T10:00:00Z'),S=1000;
const label=(at,name)=>({event:'labeled',at:T+at*S,label:name}),assign=(at,person=bot)=>({event:'assigned',at:T+at*S,person}),unassign=at=>({event:'unassigned',at:T+at*S,person:bot});
const says=(at,text,person=bot)=>({event:'commented',at:T+at*S,person,body:text});
const INTRO='The agent encountered an error and was unable to start working on this issue: ';
const CREDITS=INTRO+"You don't have sufficient GitHub AI Credits to start a session. Review your usage in your [Copilot settings](https://example.com), then try again. (Request id: AB:12)";
const given=[label(0,COPILOT),label(0,'status:ready')];
const at=(events,seconds,more)=>startOf(events,{now:T+seconds*S,...more});

test('each answer of Copilot has its own status',()=>{
  const twice=[...given,assign(10),says(18,CREDITS),unassign(22),assign(40),says(45,CREDITS),unassign(47)];
  assert.equal(at(given,5).status,'starting');
  assert.equal(at(twice.slice(0,4),20).status,'credits');
  assert.equal(at(twice.slice(0,6),41).status,'starting','a new assignment is a new attempt');
  const start=at(twice,2000);
  assert.deepEqual([start.status,start.assigned],['credits',false]);
  assert.deepEqual(startStatus(start,'Claude or Codex'),{short:'No credits',text:'✗ Copilot did not start · no GitHub AI Credits left · w gives it to Claude or Codex',tone:'31'});
  assert.match(startStep(start).detail,/^Copilot · no GitHub AI Credits left · .+ · 2 attempts$/);
  assert.match(startLog(start),/Did not start: You don't have sufficient GitHub AI Credits to start a session\. Review your usage in your Copilot settings, then try again\.\n[\s\S]*Credits and budget: https:/);
  assert.equal(at([...given,assign(10),says(18,INTRO+'Actions are off here. Ask an admin.')],20).reason,'Actions are off here');
  assert.equal(at(given,GRACE/S+1).status,'untaken');assert.equal(at([...given,assign(3),unassign(9)],GRACE/S+10).reason,'it was unassigned');
  assert.equal(at([...given,assign(3)],GRACE/S+10).status,'running');assert.equal(at([...given,assign(3)],20,{working:true}).status,'running');
  assert.equal(at([...given,assign(3),{event:'cross-referenced',at:T+9000,person:bot,pr:9,state:'open'}],20).pr,9);
  for(const status of ['starting','running','credits','refused','untaken'])assert.ok(startStatus({status,reason:'x',log:[]}).short.length<=11,'fits the column');
});

test('only the Copilot app counts, and only since the issue was given to it',()=>{
  assert.equal(at([...given,assign(3),says(5,CREDITS,owner),says(6,CREDITS,{login:'other-app',type:'Bot'}),says(7,CREDITS,{login:'copilot',type:'User'})],20).status,'starting');
  assert.equal(at([...given,assign(3),says(5,CREDITS),label(900,'status:ready')],910).status,'starting','ready again is a retry');
  assert.equal(at([says(-9,CREDITS),...given,assign(3)],20).log.length,1);
  assert.doesNotMatch(startStatus(at([...given,assign(3),says(5,INTRO+'bad \x1b[31mred')],20)).text,/\x1b/);
});

test('a queued issue says what keeps Claude or Codex from starting',()=>{
  const up={agent:'running',proxy:'running'},why=more=>localBlock({name:'Codex',key:'a → Codex',container:up,signedIn:true,...more});
  assert.equal(why(),null);assert.equal(why({container:{agent:'exited'}}),null,'work starts a stopped container');
  assert.equal(why({signedIn:null}),null,'not known yet');
  assert.deepEqual([why({signedIn:false}).short,why({container:{...up,outdated:true}}).short,why({container:{agent:'unknown'}}).short,why({container:{...up,other:'a/b'},held:true}).short],['Sign in','Outdated','No Docker','Container']);
  const limit=why({limitedUntil:Date.now()+60000,auto:true});
  assert.match(why({limitedUntil:Date.now()+60000,auto:true,other:'Codex'}).text,/Auto Send gives it to Codex/);
  assert.equal(limit.short,'Usage limit');assert.match(limit.text,/Auto Send starts it then · W picks another agent$/);
  assert.match(why({name:'Claude',key:'a → Claude',signedIn:false,routing:true}).text,/^! Agent Routing needs Claude, but Claude is not signed in · a → Claude, then 6$/);
});

test('the flow shows the refusal between Ready and the work, and what to do',()=>{
  const labels=[COPILOT,'status:ready'],start=at([...given,assign(3),says(5,CREDITS)],20);
  const text=plain(issueFlowLines({number:7,title:'x',labels,work:{state:'external',resume:false},state:{},start,others:'Claude or Codex',status:startStatus(start,'Claude or Codex'),prs:[],prsLoaded:true,prLines:[]},120).join('\n'));
  assert.match(text,/Next: Give it to Claude or Codex · w/);assert.match(text,/Ready[\s\S]*✗ +Start +Copilot · no GitHub AI Credits left[\s\S]*Prepare/);
});

// The console with a simulated gh and docker, and an issue that Copilot refused.
async function setup(t,events,{assignees=[],removed=[]}={}){
  const dir=fs.mkdtempSync(join(tmpdir(),'agent-start-')),saved={PATH:process.env.PATH,DISPATCH_STATE_DIR:process.env.DISPATCH_STATE_DIR};
  const file=(name,value)=>fs.writeFileSync(join(dir,name),typeof value==='string'?value:JSON.stringify(value));
  const issue=(names,updatedAt='1')=>({number:7,title:'Door',url:'u',body:'',state:'OPEN',updatedAt,assignees,labels:names.map(name=>({name}))});
  const lines=list=>file('timeline',list.map(event=>JSON.stringify({...event,at:new Date(event.at).toISOString()})).join('\n'));
  file('list',[issue([COPILOT,'status:ready','model:standard'])]);file('view',issue([COPILOT,'status:ready','model:standard']));lines(events);file('removed',{assignees:removed});
  fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\ncd "'+dir+'"\necho "$*" >> calls\ncase "$*" in *timeline*) cat timeline;; "issue list"*) cat list;; "issue view"*) cat view;; *"-X DELETE"*) cat removed;; "pr list"*) echo "[]";; *"issues?state=open"*) echo \'{"number":7,"author_association":"OWNER","user":{"login":"ana","type":"User"}}\';; *"issues/7 --jq"*) echo \'{"number":7,"author_association":"OWNER","user":{"login":"ana","type":"User"}}\';; *) echo "[]";; esac\n',{mode:0o755});
  fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});
  Object.assign(process.env,{PATH:dir+':'+saved.PATH,DISPATCH_STATE_DIR:dir});
  s.repo='o/start-'+Math.random().toString(36).slice(2);s.sel=0;s.runners.clear();s.autoDispatch=s.paused=s.launching=false;s.approval=null;s.menuMode='main';s.issues=[];s.detailCache.clear();s.containerStates={};s.errorViewer=null;
  t.after(()=>{for(const [name,value] of Object.entries(saved))if(value===undefined)delete process.env[name];else process.env[name]=value;
    s.issues=[];s.containerStates={};s.menuMode='main';s.confirm=null;s.errorViewer=null;s.codexAuthReady=null;linkedPrs().set([]);fs.rmSync(dir,{recursive:true,force:true});});
  linkedPrs().set([]);
  const calls=()=>fs.readFileSync(join(dir,'calls'),'utf8').split('\n'),until=async(done,what)=>{for(let i=0;i<200;i++){if(done())return;await new Promise(go=>setTimeout(go,20));}assert.fail(what);};
  await poll();
  return {calls,until,lines,row:()=>rowStatus(s.issues[0],{})};
}
const now=Date.now(),recent=events=>events.map(event=>({...event,at:event.at-T+now-3600000}));

test('w offers the local agents, and the one you pick replaces Copilot',async t=>{
  const {calls,until,row}=await setup(t,recent([...given,assign(3),says(5,CREDITS)]));
  await until(()=>row().short==='No credits','the list shows it');
  assert.equal(statusFor(s.issues[0]).reason,undefined);
  await key('w');
  assert.equal(s.menuMode,'confirm');assert.deepEqual(menuRows()[0].map(item=>item.label),['Back','Claude','Codex']);
  assert.ok(!calls().some(line=>/issue edit/.test(line)),'nothing changes before you choose');
  await key('2');
  await until(()=>calls().some(line=>/issue edit/.test(line)),'the labels change');
  const list=calls(),edit=list.findIndex(line=>/issue edit/.test(line));
  assert.match(list[edit],/--add-label agent:codex --remove-label agent:copilot$/);
  assert.ok(list.findIndex(line=>/-X DELETE .*issues\/7\/assignees .*copilot-swe-agent\[bot\]/.test(line))<edit,'Copilot is unassigned first');
  await until(()=>!s.launching,'the start ended');
  assert.ok(s.issues[0].labels.map(x=>x.name||x).includes('agent:codex'));
});

test('nothing changes when Copilot took the issue meanwhile or stays assigned',async t=>{
  const refused=recent([...given,assign(3),says(5,CREDITS)]);
  const one=await setup(t,refused,{removed:[bot]});
  await one.until(()=>one.row().short==='No credits','the list shows it');
  await key('w');await key('1');
  await one.until(()=>/Copilot is still assigned/.test(s.msg||''),'it says why');
  one.lines([...refused,{...assign(0),at:Date.now()}]);
  await key('w');await key('1');
  await one.until(()=>/Copilot has it now/.test(s.msg||''),'it says why');
  assert.ok(!one.calls().some(line=>/issue edit/.test(line)));
});

test('Last output shows the attempts on GitHub, and other issues ask nothing',async t=>{
  const {calls,until,row}=await setup(t,recent([...given,assign(3),says(5,CREDITS)]));
  await until(()=>row().short==='No credits','the list shows it');
  await key('e');await until(()=>s.errorViewer,'the output opens');
  assert.match(s.errorViewer.text,/Assigned to Copilot\n.*Did not start: You don't have/);
  const asked=calls().filter(line=>/timeline/.test(line)).length;
  await poll();await new Promise(go=>setTimeout(go,100));
  assert.equal(calls().filter(line=>/timeline/.test(line)).length,asked,'an unchanged issue is not read again');
  s.issues[0].labels=['agent:codex','status:ready','model:standard'];s.containerStates={'agent:codex':{agent:'running',proxy:'running'}};s.codexAuthReady=false;
  assert.equal(row().short,'Sign in');
  assert.equal(workState(['agent:codex','status:ready'],['agent:codex']).state,'queued');
});

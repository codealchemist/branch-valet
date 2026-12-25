import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bridgeFiles,startBridge} from '../src/bridge.mjs';
import {KINDS,consolePart} from '../src/bridge-state.mjs';
import {VALET,clearLabels,labelFiles,labelSync,labelWriter,labelsFor} from '../src/github-labels.mjs';
import {prSteps} from '../src/pr-flow.mjs';

const T0=Date.parse('2026-12-24T10:00:00Z'),head='a'.repeat(40);
const verdict=decision=>({authorAssociation:'OWNER',state:'COMMENTED',commit:{oid:head},submittedAt:'2026-12-22T10:00:00Z',body:'**Claude review · '+decision+'** · x'});
const pull=(extra={},{jobs,...more}={})=>{
  const pr={number:31,headRefOid:head,baseRefOid:'b'.repeat(40),headRefName:'agent/issue-7',owners:['codex'],reviews:[],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[{number:7}],...extra},state=more.state||{};
  return {pr,state,steps:prSteps({pr,state,jobs}),issue:7,...more};
};
const issue=(state={},extra={})=>({number:7,labels:['status:in-progress','agent:codex'],state,...extra});
const held=(kind,extra={})=>({stage:'Security review',held:true,updated:T0,pending:{kind,id:kind+'-1',items:[{}]},...extra});
const part=(input,now=T0)=>({...consolePart({console:'issues',repo:'o/r',...input}),heartbeat:new Date(now).toISOString()});
const labels=(...parts)=>Object.fromEntries(Object.entries(labelsFor(parts,'o/r',T0).items).map(([key,item])=>[key,item.label.slice(6)]));
function folder(t){const dir=mkdtempSync(join(tmpdir(),'labels-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;}

test('an issue has a label while it has no pull request',()=>{
  const label=(...args)=>labels(part({issues:[issue(...args)]}))['issue 7'];
  assert.equal(label({stage:'Implementation'},{running:'work'}),'working');
  assert.equal(label({stage:'Verification'},{running:'work'}),'checking');
  assert.equal(label({},{running:'discussion'}),'working');
  for(const kind of ['privacy','security','secrets','dependencies','diverged'])assert.equal(label(held(kind)),'needs-you',kind);
  assert.equal(label({stage:'Awaiting user review',held:true}),'needs-you','stopped');
  assert.equal(label({...held('privacy'),decision:{}}),'needs-you','decided, not resumed');
  assert.equal(label({}),'idle','started, and nothing runs');
  assert.equal(label({},{labels:['status:ready']}),undefined);
  assert.deepEqual(labels(part({issues:[issue(held('privacy'))],pulls:[pull()]})),{'pr 31':'needs-you'},'a stop of the issue shows on its pull request');
  assert.deepEqual(labels(part({issues:[issue(held('privacy'))],pulls:[pull({closingIssuesReferences:[]})]})),{'pr 31':'needs-you'},'linked by its branch');
});

test('a pull request says what happens to it',()=>{
  const label=(extra,more,work)=>labels(part({issues:[issue({},work)],pulls:[pull(extra,more)]}))['pr 31'];
  const approved={reviews:[verdict('APPROVE')]},changes={reviews:[verdict('REQUEST_CHANGES')]},job=role=>({jobs:[['codex',{role,phase:'x'}]],running:true});
  assert.equal(label(approved),'ready-to-merge');
  assert.equal(label({}),'idle');
  assert.equal(label(changes),'needs-you');
  assert.equal(label(changes,{auto:true}),'working','Auto Send returns it');
  assert.equal(label(changes,{},{running:'work'}),'working');
  assert.equal(label({},{},{running:'review'}),'reviewing');
  assert.equal(label({},job('review')),'reviewing');
  assert.equal(label({},job('test')),'checking');
  assert.equal(label({statusCheckRollup:[{status:'IN_PROGRESS'}]}),'checking');
  assert.equal(label(approved,{running:true}),'working');
  assert.equal(label({isDraft:true}),'needs-you');
  assert.equal(label({mergeable:'CONFLICTING'}),'needs-you');
  assert.equal(label({statusCheckRollup:[{conclusion:'FAILURE'}]}),'needs-you');
  assert.equal(label({},{state:{proposal:{sha:'c'.repeat(40),expected:head}}}),'needs-you','an update to push');
  assert.equal(label({},{reports:{test:{complete:true}}}),'needs-you');
  assert.equal(label({},{heldReview:'x'}),'needs-you');
});

test('two consoles agree on one label',()=>{
  const approved=pull({reviews:[verdict('APPROVE')]}),prs=pulls=>({...part({console:'prs',pulls})});
  assert.deepEqual(labels(part({issues:[issue({},{running:'work'})],pulls:[approved]}),prs([approved])),{'pr 31':'working'});
  assert.equal(labelsFor([prs([approved])],'o/r',T0).knowsIssues,false);
  assert.equal(labelsFor([part({},T0-120000)],'o/r',T0),null,'closed console');
  assert.equal(labelsFor([part({})],'o/other',T0),null);
  assert.deepEqual(labels(part({signIn:['claude']})),{},'a sign-in has no issue or pull request');
});

test('a label never says why work stopped',()=>{
  const text=JSON.stringify(VALET);
  for(const kind of Object.keys(KINDS).filter(kind=>kind!=='merge'))assert.doesNotMatch(text,new RegExp('valet:'+kind));
  assert.doesNotMatch(text,/privacy|security|credential|sign.?in/i);
  assert.ok(VALET.every(label=>label.description.length<=100),'the limit of GitHub');
});

// A console that writes to an imaginary GitHub.
function setup(t,{fail=()=>false,pid=process.pid,dir=folder(t)}={}){
  const wrote=[],said=[],state={now:T0,on:true};
  const sync=labelSync({repo:'o/r',root:dir,pid,now:()=>state.now,enabled:()=>state.on,say:text=>said.push(text),
    write:async(key,label,{again}={})=>{if(fail())throw Error('no network\nmore');wrote.push([key,label?.slice(6),...(again?['again']:[])]);}});
  const see=async(input,seconds=0)=>{state.now+=seconds*1000;await sync(input?[part(input,state.now)]:[]);};
  return {dir,wrote,said,state,see,hold:async input=>{await see(input);await see(input,30);}};
}

test('a label is written once it holds for 30 seconds',async t=>{
  const {wrote,see,hold}=setup(t),working={issues:[issue({stage:'Implementation'},{running:'work'})]},stopped={issues:[issue(held('privacy'))]};
  await see(working);await see(working,29);assert.deepEqual(wrote,[]);
  await see(working,1);assert.deepEqual(wrote,[['issue 7','working']]);
  await see(working,60);assert.equal(wrote.length,1);
  await see(stopped);await see(working,10);await see(working,60);assert.equal(wrote.length,1,'a short stop is no news');
  await hold(stopped);assert.deepEqual(wrote.at(-1),['issue 7','needs-you']);
  await hold({issues:[issue(held('security'))]});assert.deepEqual(wrote.at(-1),['issue 7','needs-you','again'],'another stop with the same label');
  const more={issues:[],pulls:[pull()]};
  await hold(more);assert.deepEqual(wrote.slice(-2).sort(),[['issue 7',undefined],['pr 31','idle']],'the label moves to the pull request');
  await hold({});assert.deepEqual(wrote.at(-1),['pr 31',undefined]);
  const count=wrote.length;await see(null,60);assert.equal(wrote.length,count,'an unknown state changes nothing');
});

test('a restart corrects labels without announcing them again',async t=>{
  const first=setup(t),stopped={issues:[issue(held('privacy'))]};
  await first.hold(stopped);
  const second=setup(t,{dir:first.dir});
  await second.hold(stopped);await second.see(stopped,60);
  assert.deepEqual(second.wrote,[['issue 7','needs-you']]);
});

test('only one console writes, and another takes over when it closes',async t=>{
  const first=setup(t),stopped={issues:[issue(held('privacy'))]};
  await first.hold(stopped);
  // The parent of this process is alive too.
  const second=setup(t,{dir:first.dir,pid:process.ppid});
  await second.hold(stopped);assert.deepEqual(second.wrote,[]);
  await labelFiles(first.dir).update(all=>{all['o/r'].owner=2**30;});
  await second.hold(stopped);assert.equal(second.wrote.length,1);
});

test('PR Dispatcher alone leaves the labels of issues',async t=>{
  const first=setup(t);await first.hold({issues:[issue(held('privacy'))]});
  await first.hold({console:'prs'});await first.see({console:'prs'},60);
  assert.equal(first.wrote.length,1);
});

test('a failed write is reported once and tried again',async t=>{
  let broken=true;
  const {wrote,said,see,hold}=setup(t,{fail:()=>broken}),stopped={issues:[issue(held('privacy'))]};
  await hold(stopped);await see(stopped,10);await see(stopped,60);
  assert.deepEqual(said,['GitHub labels: no network']);
  broken=false;await see(stopped,60);
  assert.deepEqual(wrote,[['issue 7','needs-you']]);
});

test('labels are off until you turn them on',async t=>{
  const {wrote,state,hold}=setup(t);state.on=false;
  await hold({issues:[issue(held('privacy'))]});assert.deepEqual(wrote,[]);
  const files=bridgeFiles(folder(t)),asked=[];
  const bridge=startBridge({read:()=>({console:'issues',repo:'o/r'}),files,every:0,labels:({enabled})=>()=>{asked.push(enabled());}});
  await bridge.tick();files.saveSettings({githubLabels:['o/r']});await bridge.tick();
  assert.deepEqual(asked,[false,true]);
});

test('the commands for GitHub create the labels, swap them and take them away',async t=>{
  const ran=[],write=labelWriter('o/r',async args=>{ran.push(args);return '[{"name":"valet:idle"}]';});
  await write('pr 31','valet:needs-you',{again:true});await write('issue 7');
  assert.equal(ran.filter(args=>args[1]==='create').length,VALET.length-1);
  const edits=ran.filter(args=>args[1]==='edit');
  assert.deepEqual(edits[0],['pr','edit','31','-R','o/r','--remove-label','valet:needs-you']);
  assert.deepEqual(edits[1].slice(0,7),['pr','edit','31','-R','o/r','--add-label','valet:needs-you']);
  assert.doesNotMatch(edits[1].at(-1),/needs-you/);assert.equal(edits[1].at(-1).split(',').length,5);
  assert.deepEqual(edits[2].slice(0,5),['issue','edit','7','-R','o/r']);assert.equal(edits[2].at(-1).split(',').length,6);
  assert.ok(edits.every(args=>args.at(-1).split(',').every(name=>name.startsWith('valet:'))),'other labels are left alone');
  const dir=folder(t),gone=[];
  await labelFiles(dir).update(all=>{all['o/r']={owner:1,seen:0,items:{'pr 31':{label:'valet:idle',waits:[]}}};});
  await clearLabels('o/r',dir,async(...args)=>gone.push(args));
  assert.deepEqual(gone,[['pr 31']]);assert.deepEqual(labelFiles(dir).read()['o/r'].items,{});
});

test('one command turns them on and off for a repository',t=>{
  const dir=folder(t),program=fileURLToPath(new URL('../src/duet-labels.mjs',import.meta.url));
  const run=(...args)=>spawnSync(process.execPath,[program,...args],{encoding:'utf8',env:{...process.env,DISPATCH_STATE_DIR:dir}});
  const saved=()=>JSON.parse(readFileSync(join(dir,'bridge/settings.json'),'utf8')).githubLabels;
  assert.match(run().stdout,/are off/);
  assert.equal(run('on','not a repo').status,1);
  run('on','o/r');run('on','o/r');assert.deepEqual(saved(),['o/r']);assert.match(run().stdout,/on for o\/r/);
  assert.equal(run('off','o/r').status,0);assert.deepEqual(saved(),[]);
});

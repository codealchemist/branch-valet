import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripVTControlCharacters as plain} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {fakePosts} from './fake-check.mjs';
import {consolePart,describeAll,howTo} from '../src/bridge-state.mjs';
import {dashboard as s,linkedPrs,poll,progress,pullWork} from '../src/dispatcher.mjs';
import {pullContext} from '../src/issue-context.mjs';
import {nextForIssue} from '../src/issue-prs.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {changesOf,prSteps} from '../src/pr-flow.mjs';
import {takeLabel} from '../src/pr-github.mjs';
import {TEST} from '../src/pr-model.mjs';
import {claimReport,hasReport,releaseReport,settleTests,testRecord} from '../src/test-labels.mjs';
import {workflow} from '../src/workflow.mjs';

const repo='o/r',A='a'.repeat(40),B='b'.repeat(40),label=name=>({name});
const make=(changes={})=>({number:64,title:'T',url:'u',state:'OPEN',isDraft:false,isCrossRepository:false,headRefOid:A,baseRefOid:'c'.repeat(40),headRefName:'agent/issue-40',baseRefName:'main',mergeable:'MERGEABLE',
  owners:['claude'],labels:[label('agent:claude'),label(TEST.changes)],reviews:[],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[],files:[],...changes});
function stateFolder(t){
  const dir=fs.mkdtempSync(join(tmpdir(),'test-labels-')),before=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;fs.rmSync(dir,{recursive:true,force:true});});
  return dir;
}
// GitHub with one PR.
function hub(pr,{comments=[{body:'The door does not open'}],times={},committed=0}={}){
  const calls=[],has=name=>pr.labels.some(item=>item.name===name);
  return {calls,comments,times,list:async()=>[structuredClone(pr)],view:async()=>structuredClone(pr),discussion:async()=>({comments,inline:[]}),
    labelTimes:async()=>times,commitTime:async()=>committed,
    async takeLabel(_,name){if(!has(name))return false;pr.labels=pr.labels.filter(item=>item.name!==name);calls.push('- '+name);return true;},
    async putLabel(_,name){if(!has(name))pr.labels=[...pr.labels,label(name)];calls.push('+ '+name);}};
}
const later=()=>Date.now()+1000;

test('one console takes a report, and it goes back unless there are new commits',async t=>{
  stateFolder(t);
  const pr=make(),git=hub(pr),record=()=>testRecord(repo,64).read().fix;
  assert.deepEqual(await Promise.all([claimReport(repo,pr,git),claimReport(repo,pr,git)]).then(all=>all.sort()),[false,true]);
  assert.deepEqual([git.calls,record().state],[['- '+TEST.changes],'running']);
  await claimReport(repo,make(),{takeLabel:async()=>true});
  await releaseReport(repo,make(),git);
  assert.deepEqual([git.calls.at(-1),record().state],['+ '+TEST.changes,'failed']);
  pr.headRefOid=B;await releaseReport(repo,make(),git);
  assert.equal(record(),undefined);
  assert.equal(git.calls.length,2,'new commits need a new test');
  await assert.rejects(claimReport(repo,pr,{takeLabel:async()=>{throw Error('offline');}}),/offline/);
  assert.equal(record(),undefined);
});

test('a report that was cut off goes back to GitHub',async t=>{
  stateFolder(t);
  const pr=make({labels:[]}),git=hub(pr),record=testRecord(repo,64),settle=async asked=>(await settleTests(repo,await git.list(),git,asked))[0];
  record.save({fix:{head:A,at:1,pid:process.pid,state:'running'}});
  await settle();assert.deepEqual(git.calls,[],'this console still works on it');
  record.save({fix:{head:A,at:1,pid:2**30,state:'running'}});
  assert.deepEqual((await settle()).labels,[label(TEST.changes)]);
  assert.equal(record.read().fix.state,'failed','it does not start by itself again');
  pr.labels=[];await settle(record.read().fix.at);assert.ok(record.read().fix,'an older read says nothing');
  await settle(later());assert.equal(record.read().fix,undefined,'taking the label off and putting it again starts it');
  record.save({fix:{head:A,at:1,state:'lost'}});pr.headRefOid=B;
  await settle();assert.deepEqual([record.read().fix,pr.labels],[undefined,[]]);
  await releaseReport(repo,make(),{view:async()=>{throw Error('offline');}});
  assert.equal(record.read().fix.state,'lost');
});

test('test:passed stays with the version that was tested',async t=>{
  stateFolder(t);
  const passed=()=>[label(TEST.passed)],pr=make({labels:passed()}),git=hub(pr,{times:{[TEST.passed]:500},committed:400});
  const settle=async()=>(await settleTests(repo,await git.list(),git))[0].labels.length;
  assert.equal(await settle(),1);assert.equal(await settle(),1);
  pr.headRefOid=B;assert.equal(await settle(),0,'a commit made before the label can be pushed after it');
  assert.deepEqual(git.calls,['- '+TEST.passed]);
  pr.labels=passed();git.times[TEST.passed]=900;assert.equal(await settle(),1,'the new version was tested too');
  // No console was open when the commits came.
  testRecord(repo,64).save({passed:undefined});git.commitTime=async()=>950;
  assert.equal(await settle(),0);
  git.labelTimes=async()=>{throw Error('offline');};pr.labels=passed();
  assert.equal(await settle(),1,'without an answer nothing changes');
});

test('with both labels the newest one counts',async t=>{
  stateFolder(t);
  for(const [first,second,left] of [[1,2,TEST.passed],[2,1,TEST.changes]]){
    const pr=make({labels:[label(TEST.changes),label(TEST.passed)]}),git=hub(pr,{times:{[TEST.changes]:first,[TEST.passed]:second}});
    await settleTests(repo,await git.list(),git);
    assert.deepEqual(pr.labels,[label(left)]);
  }
});

test('GitHub says who took the label',async()=>{
  const answer=message=>async args=>{assert.deepEqual(args,['api','-X','DELETE','repos/o/r/issues/64/labels/test%3Achanges-needed']);if(message)throw Error(message);};
  assert.equal(await takeLabel(answer(),repo,64,TEST.changes),true);
  assert.equal(await takeLabel(answer('gh: Label does not exist (HTTP 404)'),repo,64,TEST.changes),false);
  await assert.rejects(takeLabel(answer('gh: Forbidden (HTTP 403)'),repo,64,TEST.changes),/403/);
});

test('long reviews do not push out the report, and a push summary is not one',async()=>{
  const by=body=>({author_association:'OWNER',user:{login:'bert'},body});
  const text=await pullContext('o/r',3,'b',async args=>JSON.stringify([/reviews/.test(args.at(-1))?[by('x'.repeat(50000))]:/issues/.test(args.at(-1))?[by('The door does not open')]:[]]));
  assert.match(text,/The door does not open/);assert.ok(text.length<41000);
  const pr=make(),comments=[{body:'Done.\n\nDispatcher verification passed for '+A+'.'}];
  assert.equal(await hasReport(pr,hub(pr,{comments})),false);
  assert.equal(await hasReport(pr,hub(pr)),true);
});

test('R sends a tested PR back with only a comment',async t=>{
  stateFolder(t);
  const pr=make(),git=hub(pr),asked=[],states=[];
  let work=async()=>'';
  const app=createConsole({repo,posts:fakePosts(repo),paint(){},git,rework:async(...args)=>{asked.push([args[0],args[2]]);states.push(pr.labels.map(item=>item.name));return work();}});
  const frame=()=>plain(app.render(150,45)),send=async()=>{for(const key of 'R1y')await app.key(key);};
  await app.refresh();
  assert.ok(app.remote(pr).some(item=>item.action==='send-back'&&item.agent==='claude'),'also from Duet');
  assert.match(frame(),/test: fix/);assert.match(frame(),/R Send back · your test found problems/);
  await send();
  assert.deepEqual([asked,states],[[['claude',{tested:true}]],[['agent:claude']]],'the label is off while it works');
  assert.match(app.s.overlay.text,/test report still stands/);app.key('\x1b');
  assert.ok(pr.labels.some(item=>item.name===TEST.changes));
  work=async()=>{throw Error('Docker stopped');};await send();app.key('\x1b');
  assert.ok(pr.labels.some(item=>item.name===TEST.changes),'also after a failure');
  work=async()=>{pr.headRefOid=B;};await send();
  assert.deepEqual(pr.labels,[label('agent:claude')]);
  assert.doesNotMatch(frame(),/\[R\]/,'without a review or the label there is nothing to send back');
  pr.labels=[label(TEST.changes)];git.comments.length=0;await app.refresh();await send();
  assert.equal(asked.length,3);assert.match(app.s.message,/Write what to fix in a comment/);
});

test('the console and Duet show both results',()=>{
  const part=(pr,change={})=>consolePart({console:'issues',repo,pulls:[{pr,state:{},steps:prSteps({pr}),...change}]});
  const waits=part(make());
  assert.deepEqual([waits.pullRequests[0].test,waits.pullRequests[0].state],['changes-needed','test-changes-needed']);
  assert.equal(describeAll(waits.waitingOnYou.map(item=>({...item,console:'issues'}))),'send PR 64, which needs changes after your test, back to its agent in the Issues console');
  assert.equal(howTo({...waits.waitingOnYou[0],console:'issues'}),'p, then R');
  const returns=part(make(),{returns:true});
  assert.deepEqual([returns.pullRequests[0].test,returns.waitingOnYou],['changes-needed',[]]);
  const passed=make({labels:[label(TEST.passed)]});
  assert.deepEqual([part(passed).pullRequests[0].test,part(passed).waitingOnYou],['passed',[]]);
  const next=returns=>nextForIssue(make(),{},prSteps({pr:make()}),'status:in-review',returns);
  assert.match(next(false),/p, then R/);assert.match(next(true),/Auto Send/);
  const failed='2026-12-24T10:00:00.000Z · claude · fix · '+A.slice(0,10)+' · Failed during x · y';
  assert.equal(changesOf(prSteps({pr:make(),log:[failed]})).status,'failed');
  assert.equal(changesOf(prSteps({pr:passed,log:[failed]})),undefined,'the label is gone, and so is the stop');
});

// The real Issues console with stand-ins for GitHub, Docker and the agent.
function setup(t,{issue='status:in-review',labels=['agent:claude',TEST.changes],comments=[{user:{login:'bert'},body:'The door does not open'}]}={}){
  const dir=stateFolder(t),path=process.env.PATH,write=(name,value)=>fs.writeFileSync(join(dir,name),JSON.stringify(value)),read=name=>JSON.parse(fs.readFileSync(join(dir,name),'utf8'));
  const {owners,...pr}=make({labels:labels.map(label)});
  write('pr',pr);write('comments',comments);write('works',true);fs.writeFileSync(join(dir,'log'),'');
  write('issue',{number:40,title:'T',url:'u',updatedAt:'1',body:'',state:'OPEN',assignees:[],comments:[],labels:['agent:claude',issue,'review:complete'].map(label)});
  const script=(name,text)=>fs.writeFileSync(join(dir,name),text,{mode:0o755});
  script('gh',`#!${process.execPath}
const fs=require('fs'),dir=${JSON.stringify(dir)}+'/',read=name=>JSON.parse(fs.readFileSync(dir+name)),args=process.argv.slice(2),all=args.join(' '),pr=read('pr');
fs.appendFileSync(dir+'log',all+'\\n');
const save=()=>fs.writeFileSync(dir+'pr',JSON.stringify(pr)),out=value=>console.log(JSON.stringify(value));
if(/^api -X DELETE/.test(all)){const name=decodeURIComponent(args[3].split('/').at(-1)),left=pr.labels.filter(x=>x.name!==name);if(left.length===pr.labels.length){console.error('gh: Label does not exist (HTTP 404)');process.exit(1);}pr.labels=left;save();}
else if(/labels -X POST/.test(all)){pr.labels.push({name:all.split('labels[]=')[1]});save();}
else if(/^issue list/.test(all))out([read('issue')]);
else if(/^issue view/.test(all))out(read('issue'));
else if(/^pr list/.test(all))out(/merged/.test(all)?[]:[pr]);
else if(/^pr view/.test(all))out(pr);
else if(/issues.64.comments/.test(all))out([read('comments').map(x=>({author_association:'OWNER',...x}))]);
else if(/^api repos.o.r.issues.\\d+ /.test(all))out({author_association:'OWNER'});
else if(/^api/.test(all))out([]);
`);
  script('docker','#!/bin/sh\ncase "$1" in info) echo 17179869184; exit;; esac\ncase "$1 $2" in "container inspect") case "$*" in *State.Status*) echo running;; *.Mounts*) case "$*" in *codex*) echo branch-valet-codex-auth;; *) echo branch-valet-claude-auth;; esac;; esac;; "image inspect") echo same;; "volume inspect") case "$3" in issue-dispatcher-*) exit 1;; esac;; esac\n');
  // Stands in for the agent process, which pushes when "works" says so.
  script('node',`#!/bin/sh
case "$1" in *implementation.mjs)
  echo "agent $*" | tr '\\n' ' ' >> '${dir}/log'; echo >> '${dir}/log'
  [ "$(cat '${dir}/works')" = true ] && sed -i.old 's/${A}/${B}/' '${dir}/pr'; exit 0;;
esac
exec '${process.execPath}' "$@"
`);
  process.env.PATH=dir+':'+path;
  Object.assign(s,{repo,sel:0,autoDispatch:true,paused:false,launching:false,approval:null,review:null,recovered:true,issues:[],cleanPrs:false});
  s.runners.clear();s.containerStates={};s.sessionIssues.clear();s.recoveryIssues.clear();linkedPrs().set([]);
  const quiet=async()=>{for(let i=0;i<400&&(s.launching||s.autoScheduling||pullWork.busy.size);i++)await wait(25);await wait(100);};
  t.after(async()=>{s.autoDispatch=false;await quiet();process.env.PATH=path;s.runners.clear();s.issues=[];s.containerStates={};linkedPrs().set([]);});
  const agents=()=>fs.readFileSync(join(dir,'log'),'utf8').split('\n').filter(line=>line.startsWith('agent '));
  return {write,read,agents,names:()=>read('pr').labels.map(item=>item.name),
    async round(){const before=agents().length,on=s.autoDispatch;s.autoDispatch=false;await poll();await quiet();s.autoDispatch=on;await poll();await quiet();return agents().length-before;}};
}

test('Auto Send takes a report to the author once, and takes the label off GitHub',async t=>{
  const {round,agents,names,read}=setup(t);
  assert.equal(await round(),1);
  assert.match(agents()[0],/pr-work claude o\/r 64 .*A person tested this version/);
  assert.deepEqual([names(),read('pr').headRefOid],[['agent:claude'],B]);
  assert.equal(await round(),0);
});

test('an attempt without new commits waits for you, and a new label starts it again',async t=>{
  const {round,names,write,read}=setup(t);
  write('works',false);
  assert.equal(await round(),1);
  assert.ok(names().includes(TEST.changes),'GitHub still says that it needs changes');
  assert.equal(await round(),0);
  assert.deepEqual(consolePart(progress()).waitingOnYou.map(item=>item.kind),['test-changes']);
  const pr=read('pr');write('pr',{...pr,labels:[label('agent:claude')]});assert.equal(await round(),0);
  write('pr',pr);assert.equal(await round(),1);
});

test('without Auto Send, a comment or a local author nothing starts by itself',async t=>{
  const {round,names,write}=setup(t);
  s.autoDispatch=false;assert.equal(await round(),0);
  assert.deepEqual(consolePart(progress()).waitingOnYou.map(item=>item.kind),['test-changes']);
  s.autoDispatch=true;s.paused=true;assert.equal(await round(),0);s.paused=false;
  write('comments',[]);assert.equal(await round(),0);assert.match(s.msg,/no comment says what to fix/);
  write('comments',[{body:'It fails'}]);
  const {owners,...pr}=make();
  for(const change of [{isCrossRepository:true,headRefName:'x'},{isDraft:true},{labels:[label('agent:human'),label(TEST.changes)]}]){write('pr',{...pr,...change});assert.equal(await round(),0,JSON.stringify(change));}
  workflow(repo,64,true).save({pending:{kind:'security',id:'p',items:['x']},held:true});
  write('pr',pr);assert.equal(await round(),0,'a decision comes first');
  assert.ok(names().includes(TEST.changes));
});

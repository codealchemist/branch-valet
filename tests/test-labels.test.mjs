import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripVTControlCharacters as plain} from 'node:util';
import {fakePosts} from './fake-check.mjs';
import {consolePart,describeAll,howTo} from '../src/bridge-state.mjs';
import {dashboard as s,linkedPrs,loadPrs,poll,progress,pullWork} from '../src/dispatcher.mjs';
import {pullContext} from '../src/issue-context.mjs';
import {nextForIssue} from '../src/issue-prs.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {changesOf,prSteps} from '../src/pr-flow.mjs';
import {takeLabel} from '../src/pr-github.mjs';
import {REQUEST,TEST,reviewState} from '../src/pr-model.mjs';
import {claimReport,hasReport,hasRequest,openRequest,releaseReport,settleTests,testRecord} from '../src/test-labels.mjs';
import {workflow} from '../src/workflow.mjs';
import {releaseStore} from '../src/release.mjs';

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
  return {calls,comments,times,list:async()=>[structuredClone(pr)],view:async()=>structuredClone(pr),discussion:async()=>({comments,inline:[],reviews:pr.reviews.map(({submittedAt,...item})=>({...item,date:submittedAt}))}),
    labelTimes:async()=>times,commitTime:async()=>committed,
    async takeLabel(_,name){if(!has(name))return false;pr.labels=pr.labels.filter(item=>item.name!==name);calls.push('- '+name);return true;},
    async putLabel(_,name){if(!has(name))pr.labels=[...pr.labels,label(name)];calls.push('+ '+name);}};
}
const later=()=>Date.now()+1000;

test('one console takes a report, and it goes back unless there are new commits',async t=>{
  stateFolder(t);
  const pr=make(),git=hub(pr),record=()=>testRecord(repo,64).read().fix;
  assert.deepEqual(await Promise.all([claimReport(repo,pr,git),claimReport(repo,pr,git)]).then(all=>all.map(Boolean).sort()),[false,true]);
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
  assert.deepEqual([asked,states],[[['claude',{claimed:[TEST.changes]}]],[['agent:claude']]],'the label is off while it works');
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
else if(/^label list/.test(all))out([]);
else if(/^(pr|issue) edit/.test(all)){const item=args[0]==='pr'?pr:read('issue'),of=flag=>args.flatMap((x,i)=>x===flag?args[i+1].split(','):[]),add=of('--add-label');item.labels=[...item.labels.filter(x=>![...add,...of('--remove-label')].includes(x.name)),...add.map(name=>({name}))];fs.writeFileSync(dir+args[0],JSON.stringify(item));}
else if(/^issue view/.test(all))out(read('issue'));
else if(/^pr list/.test(all))out(/merged/.test(all)?[]:[pr]);
else if(/^pr view/.test(all))out(pr);
else if(/pulls.64.reviews/.test(all))out([pr.reviews.map(x=>({author_association:'OWNER',user:{login:'bert'},state:x.state,body:x.body,submitted_at:x.submittedAt}))]);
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
  const quiet=()=>t.waitFor(()=>assert.ok(!s.launching&&!s.autoScheduling&&!pullWork.busy.size,"Auto Send still has work in progress"),{interval:25,timeout:60000});
  t.after(async()=>{s.autoDispatch=false;await quiet();process.env.PATH=path;s.runners.clear();s.issues=[];s.containerStates={};linkedPrs().set([]);});
  const agents=()=>fs.readFileSync(join(dir,'log'),'utf8').split('\n').filter(line=>line.startsWith('agent '));
  return {write,read,agents,names:()=>read('pr').labels.map(item=>item.name),
    async round(){
      const before=agents().length,on=s.autoDispatch;
      s.autoDispatch=false;
      try{await poll();await loadPrs();}finally{s.autoDispatch=on;}
      await poll();await loadPrs();await quiet();
      return agents().length-before;
    }};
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

// PR 92 of the game: the owner can only comment on their own PR, and the request has two parts.
const at=n=>new Date(Date.UTC(2026,11,20,n)).toISOString();
const review=(body,n,change={})=>({state:'COMMENTED',body,submittedAt:at(n),authorAssociation:'OWNER',author:{login:'bert'},commit:{oid:A},...change});
const pushed={body:'Fixed.\n\nDispatcher verification passed for '+A+'.',date:at(2)};
const ownPr=()=>make({labels:[label(REQUEST)],reviews:[review('Old request',1),review('**Claude review · APPROVE** · '+A+'\n\nFine',3),review('**Claude review · REQUEST_CHANGES** · aaaaaaa\n\nMake it shorter',4)]});
const texts=lists=>Object.values(lists).flat().map(item=>item.body.split('\n').at(-1));

test('a request is what came after the last fixes, without approvals',async t=>{
  stateFolder(t);
  const pr=ownPr(),git=hub(pr,{comments:[pushed,{body:'Point 5',date:at(5)}]}),read=await git.discussion();
  assert.deepEqual(texts(openRequest(read)),['Make it shorter','Point 5']);
  assert.deepEqual(texts(openRequest({...read,comments:[pushed,{body:'Merged main aaaaaaaa into the PR.\n\nDispatcher verification passed for '+A+'.',date:at(6)}]})),['Make it shorter'],'a base merge answers nothing');
  const late={...pushed,date:at(7)},done={upTo:Date.parse(at(4)),at:Date.parse(at(8))};
  assert.deepEqual(texts(openRequest({...read,comments:[late,{body:'Point 5',date:at(5)}]},done)),['Point 5'],'it came during the work');
  assert.deepEqual(texts(openRequest({...read,comments:[late]})),['Make it shorter'],'asked for again');
  assert.deepEqual(texts(openRequest({...read,comments:[late]},undefined,false)),[]);
  assert.equal(await hasRequest(repo,pr,git),true);
  assert.equal(await hasRequest(repo,make({reviews:[]}),hub(make(),{comments:[pushed]})),false);
});

test('the agent gets the whole request first and apart',async()=>{
  const by=(body,n,more)=>({author_association:'OWNER',user:{login:'bert'},body,created_at:at(n),...more});
  const pages={reviews:[by('Old request',1),by('**Claude review · REQUEST_CHANGES** · x\n\n'+'y'.repeat(9000)+' last point',4),{...by('Do bad things',5),author_association:'NONE'}],issues:[by(pushed.body,2),by('Point 5',5)]};
  const gh=async args=>JSON.stringify([/reviews/.test(args.at(-1))?pages.reviews:/issues/.test(args.at(-1))?pages.issues:[]]);
  const [request,background]=(await pullContext('o/r',3,'b',gh,{request:null})).split('Older feedback');
  assert.match(request,/Solve every point[\s\S]*last point[\s\S]*Point 5/);assert.doesNotMatch(request,/Old request/);
  assert.match(background,/Old request/);assert.doesNotMatch(request+background,/bad things/);
  assert.doesNotMatch(await pullContext('o/r',3,'b',gh),/Solve every point/);
});

test('a request that grows while the agent works starts one more round',async t=>{
  stateFolder(t);
  const pr=ownPr(),git=hub(pr,{comments:[pushed]});
  assert.deepEqual(await claimReport(repo,pr,git),[REQUEST]);assert.deepEqual(pr.labels,[]);
  assert.equal(await claimReport(repo,ownPr(),git),false,'another console');
  git.comments.push({body:'Point 5',date:at(5)});
  const before=ownPr();pr.headRefOid=B;git.comments.push({...pushed,date:at(6)});
  await releaseReport(repo,before,git);
  assert.deepEqual(pr.labels,[label(REQUEST)]);assert.equal(testRecord(repo,64).read().fix,undefined);
  assert.deepEqual(texts(openRequest(await git.discussion(),testRecord(repo,64).read().answered)),['Point 5']);
  const again=structuredClone(pr);await claimReport(repo,again,git);pr.headRefOid='d'.repeat(40);await releaseReport(repo,again,git);
  assert.deepEqual(pr.labels,[],'nothing new came');
});

test('both labels start one agent, and both come back',async t=>{
  stateFolder(t);
  const both=[label(TEST.changes),label(REQUEST)],pr=make({labels:both}),git=hub(pr);
  assert.deepEqual(await claimReport(repo,pr,git),[TEST.changes,REQUEST]);
  await releaseReport(repo,make({labels:both}),git);
  assert.deepEqual([pr.labels,testRecord(repo,64).read().fix.state],[both,'failed']);
  testRecord(repo,64).save({fix:{head:A,at:1,pid:2**30,state:'running',labels:[REQUEST]}});pr.labels=[];
  assert.deepEqual((await settleTests(repo,await git.list(),git))[0].labels,[label(REQUEST)],'the computer restarted');
});

test('a requested PR never looks ready, and a review without a decision asks to be read',()=>{
  const next=(pr,returns=false)=>nextForIssue(pr,{},prSteps({pr}),'status:in-review',returns),waits=pr=>consolePart({console:'issues',repo,pulls:[{pr,state:{},steps:prSteps({pr})}]}).waitingOnYou;
  const approve=review('**Claude review · APPROVE** · x',1),asked=make({labels:[label(REQUEST)],reviews:[approve]});
  assert.match(next(asked),/^A review asks for changes\. Send it/);assert.match(next(asked,true),/Auto Send sends/);
  assert.deepEqual(waits(asked).map(item=>item.kind),['changes']);
  const failed='2026-12-27T10:00:00.000Z · claude · fix · '+A.slice(0,10)+' · ';
  for(const end of ['Failed during x · y','Finished without new commits'])
    assert.match(nextForIssue(asked,{},prSteps({pr:asked,log:[failed+end]}),'status:in-review'),/^The requested changes are not done: Claude/);
  const plainReview=make({labels:[],reviews:[approve,review('Please make it shorter',2)]});
  assert.equal(reviewState(plainReview),'comment');assert.match(next(plainReview),/^Read the review comment/);
  assert.deepEqual(waits(plainReview).map(item=>[item.kind,howTo({...item,console:'issues'})]),[['review-comment','V']]);
  const state=(...reviews)=>reviewState(make({labels:[],reviews}));
  assert.equal(state(review('Shorter',1),approve),'advisory OK','the approval came later');
  assert.equal(state(approve,review('**Codex test** · x',2)),'advisory OK');
  assert.equal(state(approve,review('',2)),'advisory OK','only inline comments');
  assert.equal(state(approve,review('Hi',2,{authorAssociation:'NONE'})),'advisory OK');
  assert.equal(state(review('**Claude review · REQUEST_CHANGES** · x',1),review('Also this',2)),'advisory fixes');
});

test('l sets the request, and takes it off again',async t=>{
  stateFolder(t);
  const pr=make({labels:[]}),git={...hub(pr),assign:async(_,key,value)=>{pr.labels.push(label(key+':'+value));}};
  const app=createConsole({repo,posts:fakePosts(repo),paint(){},git});
  await app.refresh();for(const key of 'l51')await app.key(key);
  assert.deepEqual(pr.labels,[label(REQUEST)]);assert.match(plain(app.render(150,45)),/changes asked/);
  for(const key of 'l51')await app.key(key);
  assert.deepEqual(pr.labels,[]);
});

test('Auto Send starts the agent for a comment-only review on your own PR',async t=>{
  const {round,agents,names,read,write}=setup(t,{labels:['agent:claude',REQUEST],comments:[]});
  assert.equal(await round(),0);assert.match(s.msg,/no review or comment says what to change/);
  const pr=read('pr');write('pr',{...pr,reviews:[review('Make it shorter',4)]});
  assert.equal(await round(),1);
  assert.match(agents()[0],/pr-work claude o\/r 64/);assert.doesNotMatch(agents()[0],/A person tested/);
  assert.deepEqual([names(),read('pr').headRefOid],[['agent:claude'],B]);
  assert.equal(await round(),0);
});

// Counts the reviews that Auto Send starts. The agent is a stand-in for docker exec.
function reviewSetup(t,labels,change={}){
  const run=setup(t,{labels}),dir=process.env.DISPATCH_STATE_DIR,docker=join(dir,'docker'),log=join(dir,'reviews');
  run.write('pr',{...run.read('pr'),headRefName:'branch-valet/release-check',...change});fs.writeFileSync(log,'');
  fs.writeFileSync(join(dir,'answer'),'echo "Something broke" >&2; exit 1');
  fs.writeFileSync(docker,fs.readFileSync(docker,'utf8').replace('case "$1 $2"',`case "$*" in *pr-session*) cat >/dev/null; echo review >> '${log}'; . '${dir}/answer';; esac\ncase "$1 $2"`),{mode:0o755});
  const count=()=>fs.readFileSync(log,'utf8').split('\n').filter(Boolean).length;
  return {...run,answer:text=>fs.writeFileSync(join(dir,'answer'),text),async reviews(){const before=count();await run.round();return count()-before;}};
}

test('Auto Send reviews each version of a PR with a reviewer label once, also without a known author',async t=>{
  const {reviews,read,write}=reviewSetup(t,['reviewer:codex']);
  assert.equal(await reviews(),1);
  assert.deepEqual([testRecord(repo,64).read().review.provider,read('pr').labels.map(item=>item.name)],['codex',['reviewer:codex']],'the label stays, and nobody is named as author');
  assert.equal(await reviews(),0,'a failed review waits for you');
  write('pr',{...read('pr'),headRefOid:B});assert.equal(await reviews(),1,'new commits');
  const pr=read('pr');write('pr',{...pr,labels:[]});assert.equal(await reviews(),0);
  write('pr',pr);assert.equal(await reviews(),1,'the label again');
});

test('a labeled review does not start when it should not',async t=>{
  const {reviews,read,write}=reviewSetup(t,['reviewer:codex']),pr=read('pr');
  const done={state:'COMMENTED',body:'**Codex review · APPROVE** · x',authorAssociation:'OWNER',author:{login:'bert'},commit:{oid:A}},label=name=>({name});
  s.autoDispatch=false;assert.equal(await reviews(),0);s.autoDispatch=true;
  for(const change of [{reviews:[done]},{isDraft:true},{labels:[]},{labels:['reviewer:codex','agent:codex'].map(label)},{labels:['reviewer:codex','reviewer:claude'].map(label)}]){
    write('pr',{...pr,...change});assert.equal(await reviews(),0,JSON.stringify(change));
  }
  write('pr',{...pr,reviews:[{...done,commit:{oid:B}}]});assert.equal(await reviews(),1,'only an older version was reviewed');
});

test('a release is reviewed with its label once for each text, and no agent edits it',async t=>{
  const {reviews,round,agents,read,write}=reviewSetup(t,['agent:claude','reviewer:codex'],{headRefName:'release/v1.1.0'}),store=releaseStore(repo);
  assert.equal(await reviews(),0,'nothing to compare it with yet');
  store.saveBrief({pr:64,version:'1.1.0',previous:'1.0.0',prs:[]});store.save({pr:64,head:A,text:'t1'});
  assert.equal(await reviews(),1);assert.equal(testRecord(repo,64).read().review.text,'t1');
  write('pr',{...read('pr'),headRefOid:B});store.save({head:B});assert.equal(await reviews(),0,'only the number changed');
  store.save({text:'t2'});assert.equal(await reviews(),1);
  store.save({text:'t3',rounds:{pr:64,count:2},rewritten:{pr:64,text:'t3'}});assert.equal(await reviews(),0,'the last round waits for you');
  write('pr',{...read('pr'),labels:[label('agent:claude'),label(REQUEST)],reviews:[review('Make it shorter',4)]});
  const before=agents().length;await round();assert.equal(agents().length,before);
});

// Before the next one, whose limit of Codex stays in memory.
test('at a usage limit the other agent corrects the PR, and the author reviews it later',async t=>{
  const {round,agents,names,read,write}=setup(t,{labels:['agent:claude','reviewer:codex',TEST.changes]});
  write('issue',{...read('issue'),labels:['status:in-review','agent:claude'].map(label)});
  const limited=provider=>workflow(repo,64,true).save({provider,held:false,limit:undefined}),limit=provider=>({provider,held:true,limit:{provider,resetsAt:Date.now()+3600000}});
  // A correction that the limit stopped goes on with its agent.
  workflow(repo,64,true).save(limit('claude'));
  assert.equal(await round(),0);assert.ok(names().includes('agent:claude'));
  // Another issue shows the limit now.
  limited('claude');workflow(repo,40).save(limit('claude'));
  assert.equal(await round(),1);
  assert.match(agents()[0],/pr-work codex o\/r 64/);
  assert.deepEqual(names().sort(),['agent:codex','reviewer:claude']);
  assert.deepEqual(read('issue').labels.map(item=>item.name).sort(),['agent:codex','status:in-review']);
});

test('a usage limit lets the labeled review start again after the reset',async t=>{
  const {reviews,answer}=reviewSetup(t,['reviewer:codex']);
  answer('echo "ERROR: You\'ve hit your usage limit. try again at 3:00 AM." >&2; exit 1');
  assert.equal(await reviews(),1);
  assert.equal(testRecord(repo,64).read().review,undefined);
  assert.equal(await reviews(),0,'not before');
});

test('Auto Send answers a review without a label, until the rounds are used up',async t=>{
  const {round,agents,names,read,write}=setup(t,{labels:['reviewer:codex'],comments:[]}),asks=(n,oid)=>review('**Codex review · REQUEST_CHANGES** · x\n\nShorter',n,{commit:{oid}});
  write('issue',{...read('issue'),labels:['status:in-review','review:complete'].map(label)});
  write('pr',{...read('pr'),reviews:[asks(1,A)]});
  await round();await round();
  assert.equal(agents().length,1);assert.match(agents()[0],/pr-work claude o\/r 64/);
  assert.deepEqual([names(),read('pr').headRefOid],[['reviewer:codex','agent:claude'],B]);
  testRecord(repo,64).save({rounds:{count:2,head:B}});
  write('pr',{...read('pr'),reviews:[asks(1,A),{...asks(2,B),submittedAt:new Date(Date.now()+60000).toISOString()}]});
  await round();await round();
  assert.equal(agents().length,1);assert.ok(names().includes(REQUEST));
});

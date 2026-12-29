import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {consolePart,howTo} from '../src/bridge-state.mjs';
import {nextForIssue} from '../src/issue-prs.mjs';
import {flowLines} from '../src/flow.mjs';
import {prSteps} from '../src/pr-flow.mjs';
import {REQUEST,names} from '../src/pr-model.mjs';
import {agentFor,askForChanges,resetRounds,roundsOf} from '../src/review-rounds.mjs';
import {parsePersonal,settings} from '../src/settings.mjs';
import {claimReport,releaseReport,settleTests,testRecord} from '../src/test-labels.mjs';
import {workflow} from '../src/workflow.mjs';

const repo='o/r',sha=n=>String(n).repeat(40),label=name=>({name}),at=n=>new Date(Date.UTC(2026,0,1,10,n)).toISOString();
const review=(decision,n,head=sha(1),change={})=>({state:'COMMENTED',body:'**Codex review · '+decision+'** · x\n\nText',submittedAt:at(n),authorAssociation:'OWNER',author:{login:'bert'},commit:{oid:head},...change});
const make=(change={})=>({number:64,title:'T',url:'u',state:'OPEN',isDraft:false,isCrossRepository:false,headRefOid:sha(1),baseRefOid:'c'.repeat(40),headRefName:'docs/x',baseRefName:'main',mergeable:'MERGEABLE',
  owners:[],labels:[],reviews:[review('REQUEST_CHANGES',1)],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[],files:[],...change});
function folder(t){
  const dir=fs.mkdtempSync(join(tmpdir(),'rounds-')),before=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;fs.rmSync(dir,{recursive:true,force:true});});
}
function hub(pr){
  const calls=[],times={};
  const git={calls,times,pr,view:async()=>structuredClone(pr),labelTimes:async()=>times,
    discussion:async()=>({comments:[],inline:[],reviews:pr.reviews.map(({submittedAt,...item})=>({...item,date:submittedAt}))}),
    async assign(_,key,value){calls.push(key+':'+value);pr.labels=[...pr.labels,label(key+':'+value)];pr.owners=[value];},
    async takeLabel(_,name){if(!names(pr).includes(name))return false;pr.labels=pr.labels.filter(item=>item.name!==name);calls.push('- '+name);return true;},
    async putLabel(_,name){pr.labels=[...pr.labels,label(name)];times[name]=Math.max(...pr.reviews.map(item=>Date.parse(item.submittedAt)));calls.push('+ '+name);}};
  // One read of the list, as the Issues console does it.
  git.read=async options=>{const [read]=await askForChanges(repo,await settleTests(repo,[structuredClone(pr)],git,Date.now()+1000),git,options);return read;};
  // The agent takes the label and pushes a new version.
  git.fix=async(head,automatic=true)=>{const old=structuredClone(pr);assert.ok(await claimReport(repo,old,git,{automatic}));pr.headRefOid=head;await releaseReport(repo,old,git);};
  return git;
}

test('a review that asks for changes gets the label once, with the agent that did not review',async t=>{
  folder(t);
  const git=hub(make()),read=await git.read();
  assert.deepEqual(git.calls,['agent:claude','+ '+REQUEST]);
  assert.deepEqual([read.owners,names(read)],[['claude'],['agent:claude',REQUEST]],'the list shows it at once');
  await git.read();assert.equal(git.calls.length,2);
  git.pr.labels=[label('agent:claude')];
  await git.read();await git.read();
  assert.deepEqual([git.calls.length,testRecord(repo,64).read().ours],[2,undefined],'you took it off');
  git.pr.reviews.push(review('REQUEST_CHANGES',7));
  await git.read();assert.equal(git.calls.length,3,'a newer review asks again');
});

test('a label from after the review already was the answer to it',async t=>{
  folder(t);
  const git=hub(make());git.times[REQUEST]=Date.parse(at(2));
  await git.read();assert.deepEqual(git.calls,[]);
});

test('other reviews and pull requests stay as they are',async t=>{
  folder(t);
  const asks=async change=>{const git=hub(make(change));await git.read();return git.calls;};
  for(const change of [{reviews:[]},{reviews:[review('APPROVE',1)]},{reviews:[review('REQUEST_CHANGES',1),review('APPROVE',2)]},{reviews:[review('REQUEST_CHANGES',1,sha(9))]},
    {reviews:[review('',1,sha(1),{body:'Please change this'})]},{reviews:[review('REQUEST_CHANGES',1,sha(1),{authorAssociation:'NONE'})]},
    {isDraft:true},{isCrossRepository:true},{outside:true},{other:'ana'},{legacyPending:true},{headRefName:'release/v1.3.0'}])assert.deepEqual(await asks(change),[],JSON.stringify(change));
  const git=hub(make());await git.read({busy:()=>true});assert.deepEqual(git.calls,[],'its issue takes it');
  assert.deepEqual(await asks({reviews:[review('',1,sha(1),{state:'CHANGES_REQUESTED',body:'No'})]}),['agent:claude','+ '+REQUEST],'a person');
});

test('a known author keeps the work, and a person or two agents wait for you',t=>{
  folder(t);
  const by=review('REQUEST_CHANGES',1),claude={...by,body:by.body.replace('Codex','Claude')},person={...by,state:'CHANGES_REQUESTED',body:'No'};
  for(const owners of [['claude'],['human'],['copilot'],['claude','codex']])assert.equal(agentFor(repo,make({owners}),by),undefined);
  assert.equal(agentFor(repo,make(),claude),'codex');assert.equal(agentFor(repo,make(),person),'claude');
  workflow(repo,64,true).save({provider:'codex'});
  assert.equal(agentFor(repo,make(),person),'codex','it worked on it last');
});

test('after two corrections it is your turn, and what you do starts the count again',async t=>{
  folder(t);
  const git=hub(make()),used=()=>roundsOf(repo,git.pr);
  await git.read();await git.fix(sha(2));assert.deepEqual([used().used,used().done],[1,false]);
  git.pr.reviews.push(review('REQUEST_CHANGES',5,sha(2)));
  await git.read();await git.fix(sha(3));assert.deepEqual([used().used,used().done],[2,true],'the last changes get no review by themselves');
  const read=await git.read(),steps=prSteps({pr:read}),next=nextForIssue(read,{},steps,'status:in-review');
  assert.match(next,/^Your turn after 2 rounds of changes\. v reviews the last changes, or merge/);
  const [wait]=consolePart({console:'issues',repo,pulls:[{pr:read,state:{},steps}]}).waitingOnYou;
  assert.equal(wait.kind,'review-limit');assert.ok(howTo({...wait,console:'issues'}));
  git.pr.reviews.push(review('REQUEST_CHANGES',7,sha(3)));
  const more=await git.read();assert.ok(names(more).includes(REQUEST));assert.equal(more.rounds.blocked,true,'the label says it, and starts nothing');
  assert.match(nextForIssue(more,{},prSteps({pr:more}),'status:in-review'),/^Your turn after 2 rounds of changes\. A review asks for more changes/);
  await git.fix(sha(4),false);assert.equal(used().used,0,'your own start');
  testRecord(repo,64).save({rounds:{count:2,head:sha(4)}});git.pr.reviews.push(review('APPROVE',9,sha(4)));
  await git.read();assert.equal(used().used,0,'an approval');
});

test('a failed attempt is no round, and a label of yours stays yours',async t=>{
  folder(t);
  const git=hub(make());
  await git.read();await git.fix(sha(1));
  assert.deepEqual([roundsOf(repo,git.pr).used,Boolean(testRecord(repo,64).read().ours)],[0,true]);
  await git.fix(sha(2));assert.equal(roundsOf(repo,git.pr).used,1);
  await git.putLabel(64,REQUEST);await git.fix(sha(3));assert.equal(roundsOf(repo,git.pr).used,0);
});

test('the corrections of the issue count too',t=>{
  folder(t);
  const pr=make({headRefName:'agent/issue-40'}),store=workflow(repo,40);
  store.save({stage:'Published',rework:2,history:[{sha:sha(1),result:'Passed'}]});
  assert.deepEqual([roundsOf(repo,pr).used,roundsOf(repo,pr).done],[2,true]);
  assert.equal(roundsOf(repo,{...pr,headRefOid:sha(2)}).done,false,'newer work gets its review');
  assert.equal(roundsOf(repo,pr,3).done,false);assert.equal(roundsOf(repo,make(),0).done,false);
  resetRounds(repo,pr);assert.deepEqual([store.read().rework,store.read().stage],[0,'Published']);
});

test('reviewRounds is a whole number from 0 to 10',()=>{
  assert.equal(settings.reviewRounds,2);
  assert.equal(parsePersonal('{"reviewRounds":0}').settings.reviewRounds,0);
  for(const value of ['-1','11','1.5','"2"'])assert.throws(()=>parsePersonal('{"reviewRounds":'+value+'}'),/reviewRounds/);
});

test('the flow counts the rounds on one line, with the time of each',()=>{
  const time=n=>new Date(2026,0,1,10,n).toISOString(),pr=make({headRefOid:sha(2),reviews:[review('REQUEST_CHANGES',1),review('APPROVE',9,sha(2))].map((item,i)=>({...item,submittedAt:time(i*9+1)}))});
  const log=[time(5)+' · claude · fix · 11111111 · New head '+sha(2)];
  const steps=prSteps({pr,log}),line=name=>flowLines(steps,{width:110,styled:false}).find(text=>text.includes(name));
  assert.match(line('Review'),/Review ×2 .*Jan 1 10:01, 10:10$/);
  assert.equal(steps.find(step=>step.name==='Review').count,2,'other parts still find the step by its name');
});

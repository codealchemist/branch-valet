import test from 'node:test';
import assert from 'node:assert/strict';
import {prSteps} from '../src/pr-flow.mjs';

const pr={number:1,headRefOid:'headsha12345',baseRefOid:'b',reviews:[],reviewRequests:[],statusCheckRollup:[]};
const statuses=input=>prSteps({pr,...input}).map(step=>step.status);

test('steps without a record are not reported as passed',()=>{
  assert.deepEqual(statuses({}),['skipped','skipped','skipped','passed','pending','pending']);
});
test('results of another commit do not count for the current head',()=>{
  assert.deepEqual(statuses({state:{proposal:{sha:'other',pushed:true,security:true,tests:true},history:[{sha:'other',result:'Passed'}]}}).slice(0,3),['skipped','skipped','skipped']);
});
test('verification recorded by the linked issue counts for the same commit',()=>{
  assert.deepEqual(statuses({issues:[{history:[{sha:pr.headRefOid,result:'Passed'}]}]}).slice(0,3),['passed','passed','passed']);
});
test('an unpushed update, a failed test and a pending decision are visible',()=>{
  const proposal={sha:'local',expected:pr.headRefOid,security:true,tests:false};
  assert.deepEqual(statuses({state:{proposal}}),['passed','passed','failed','pending','pending','pending']);
  assert.deepEqual(statuses({state:{proposal:{...proposal,privacy:false}}}).slice(0,2),['pending','passed']);
  // Each request belongs to one step. Security only starts after Privacy.
  const asks=kind=>statuses({state:{proposal:{sha:'local',expected:pr.headRefOid},pending:{kind,items:['x']}}}).slice(0,4).join(' ');
  assert.equal(asks('privacy'),'held pending pending pending');
  for(const kind of ['secrets','security','dependencies'])assert.equal(asks(kind),'passed held pending pending',kind);
  assert.equal(asks('diverged'),'pending pending pending held');
});
test('CI failure outranks a local pass, and logged test runs survive restarts',()=>{
  const log=['2026-12-22T00:00:00.000Z · codex · test · headsha123 · Tests exited 0'];
  assert.equal(statuses({log})[2],'passed');
  assert.equal(prSteps({pr:{...pr,statusCheckRollup:[{conclusion:'FAILURE'}]},log})[2].status,'failed');
});

const at=minute=>new Date(Date.UTC(2026,11,22,10,minute)).toISOString(),ms=minute=>Date.parse(at(minute));
const reviewed={...pr,reviews:[{authorAssociation:'OWNER',state:'CHANGES_REQUESTED',submittedAt:at(0),commit:{oid:pr.headRefOid}}]};
const event=(minute,role,message)=>at(minute)+' · claude · '+role+' · headsha123 · '+message;
const feedback=input=>prSteps({pr:reviewed,now:ms(10),...input})[4].children?.[0];
const begun=[event(3,'fix','Addressing reviews and comments'),event(2,'fix','Checking PR')];

test('feedback appears below Review only when there is something to address',()=>{
  assert.equal(prSteps({pr})[4].children,undefined);
  assert.deepEqual([feedback({}).status,feedback({}).detail],['pending','Not started · R Send back']);
  const approved={...reviewed,reviews:[...reviewed.reviews,{authorAssociation:'OWNER',state:'APPROVED',submittedAt:at(5),commit:{oid:pr.headRefOid}}]};
  assert.equal(feedback({pr:approved,log:[event(4,'fix','New head headsha12345')]}),undefined);
});
test('addressing feedback shows the live agent step in both consoles',()=>{
  const state={stage:'Installing dependencies',updated:ms(4)};
  const recorded=feedback({log:begun,state});
  assert.deepEqual([recorded.status,recorded.detail,recorded.started],['running','Claude · Installing dependencies',ms(2)]);
  const live=feedback({log:begun,state,jobs:[['claude',{role:'fix',started:ms(2),phase:'Addressing reviews and comments'}]]});
  assert.deepEqual([live.status,live.detail],['running','Claude · Installing dependencies']);
  // A stage saved by an earlier run says nothing about this one.
  assert.equal(feedback({log:begun,state:{stage:'Published',updated:ms(1)}}).detail,'Claude · Addressing reviews and comments');
  assert.equal(feedback({log:[event(3,'discussion','Interactive discussion · edit')]}).detail,'Claude · edit discussion');
  assert.equal(feedback({log:[event(4,'discussion','Discussion ended'),event(3,'discussion','Interactive discussion · edit')]}).status,'pending');
});
test('the outcome of addressing feedback stays visible until the next review',()=>{
  const after=(message,state)=>feedback({log:[event(6,'fix',message),...begun],state});
  assert.deepEqual([after('New head abcdef1234567').status,after('New head abcdef1234567').detail],['passed','Claude pushed fixes · abcdef12']);
  assert.match(after('Finished without new commits').detail,/nothing to change/);
  const failed=after('Failed during Addressing reviews and comments · PR work exited 1',{held:true,reason:'Agent exited 1\nmore'});
  assert.deepEqual([failed.status,failed.detail],['failed','Claude · Agent exited 1']);
  assert.equal(after('Failed during x · y',{held:true,reason:'added 26 packages in 3m\nnpm notice\nFailed npm preparation: exited 124\ntar: EOF'}).detail,'Claude · Failed npm preparation: exited 124');
  assert.equal(after('Failed during x · y',{held:true,pending:{kind:'security',items:[1]}}).status,'held');
  const again={...reviewed,reviews:[...reviewed.reviews,{authorAssociation:'OWNER',state:'CHANGES_REQUESTED',submittedAt:at(8),commit:{oid:pr.headRefOid}}]};
  assert.equal(feedback({pr:again,log:[event(6,'fix','New head abc'),...begun]}).status,'pending');
});
test('fixes pushed from an edit discussion replace an earlier failed attempt',()=>{
  const session=[event(5,'discussion','Discussion ended'),event(4,'discussion','Interactive discussion · edit'),event(3,'fix','Failed during x · y'),event(2,'fix','Checking PR')];
  assert.equal(feedback({log:session}).status,'failed');
  const done=feedback({log:[event(6,'pipeline','Push and comment passed'),...session]});
  assert.deepEqual([done.status,done.detail],['passed','Claude pushed fixes from a discussion']);
  // A push without an edit session, such as a conflict fix, addresses nothing.
  assert.equal(feedback({log:[event(6,'pipeline','Push and comment passed')]}).status,'pending');
});
test('work that stopped without a result is not shown as running',()=>{
  assert.match(feedback({log:begun,jobs:[]}).detail,/stopped before finishing/);
  assert.match(feedback({log:begun,now:ms(3)+3*3600000}).detail,/no update for 3 h/);
});
test('a new run of the linked issue counts, its original implementation does not',()=>{
  const run=(minute,stage)=>({number:16,provider:'codex',stage,updated:ms(minute),events:[{time:ms(minute),name:'Dependencies'}]});
  assert.equal(feedback({issues:[run(4,'Implementation')]}).detail,'Codex on issue #16 · Implementation');
  assert.equal(feedback({issues:[run(4,'Published')]}).status,'passed');
  assert.equal(feedback({issues:[run(-30,'Published')]}).status,'pending');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {changesOf,compactSteps,prSteps} from '../src/pr-flow.mjs';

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
const feedback=input=>changesOf(prSteps({pr:reviewed,now:ms(10),...input}));
const child=(step,name)=>step.children.find(item=>item.name===name);
const begun=[event(3,'fix','Addressing reviews and comments'),event(2,'fix','Checking PR')];

test('requested changes follow Review only when there is something to address',()=>{
  assert.equal(changesOf(prSteps({pr})),undefined);
  assert.deepEqual([feedback({}).status,feedback({}).detail],['pending','Not started · R Send back']);
  const approved={...reviewed,reviews:[...reviewed.reviews,{authorAssociation:'OWNER',state:'APPROVED',submittedAt:at(5),commit:{oid:pr.headRefOid}}]};
  assert.equal(feedback({pr:approved,log:[event(4,'fix','New head headsha12345')]}),undefined);
});
test('addressing feedback shows the live agent step in both consoles',()=>{
  const state={stage:'Installing dependencies',updated:ms(4)};
  const recorded=feedback({log:begun,state});
  assert.deepEqual([recorded.status,recorded.detail,recorded.started],['running','Claude',ms(2)]);
  assert.deepEqual([child(recorded,'Prepare').status,child(recorded,'Prepare').detail],['running','Installing dependencies']);
  const live=feedback({log:begun,state,jobs:[['claude',{role:'fix',started:ms(2),phase:'Addressing reviews and comments'}]]});
  assert.deepEqual([live.status,live.detail,child(live,'Prepare').detail],['running','Claude','Installing dependencies']);
  // A stage saved by an earlier run says nothing about this one.
  const starting=feedback({log:begun,state:{stage:'Published',updated:ms(1)}});
  assert.deepEqual([child(starting,'Prepare').detail,child(starting,'Push to the PR').status],['Starting the agent','pending']);
  assert.equal(feedback({log:[event(3,'discussion','Interactive discussion · edit')]}).detail,'Claude · edit discussion');
  assert.equal(feedback({log:[event(4,'discussion','Discussion ended'),event(3,'discussion','Interactive discussion · edit')]}).status,'pending');
});
test('the outcome of addressing feedback stays visible until the next review',()=>{
  const after=(message,state)=>feedback({log:[event(6,'fix',message),...begun],state});
  assert.deepEqual([after('New head abcdef1234567').status,after('New head abcdef1234567').detail],['passed','Claude pushed fixes · abcdef12']);
  assert.match(after('Finished without new commits').detail,/nothing to change/);
  const failed=after('Failed during Addressing reviews and comments · PR work exited 1',{held:true,reason:'Agent exited 1\nmore'});
  assert.deepEqual([failed.status,failed.detail,failed.children],['failed','Claude · Agent exited 1',undefined],'it stopped before it recorded a step');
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
  assert.equal(feedback({issues:[run(4,'Implementation')]}).detail,'Codex on issue #16');
  assert.equal(feedback({issues:[run(4,'Published')]}).status,'passed');
  assert.equal(feedback({issues:[run(-30,'Published')]}).status,'pending');
});

const ran=(...names)=>names.map(([minute,name])=>({time:ms(minute),name}));
const setup=[[3,'Dependencies'],[3,'Privacy scan · x'],[3,'Security scan · x'],[3,'Installing dependencies'],[4,'Implementation']];
const run=(names,extra={})=>({provider:'claude',stage:names.at(-1)[1],updated:ms(names.at(-1)[0]),events:ran(...names),...extra});
const jobs=[['claude',{role:'fix',started:ms(2),phase:'Addressing reviews and comments'}]];
const letters=step=>step.children.map(item=>item.status[0]).join('');
test('each step of the agent shows below the requested changes',()=>{
  const at=(names,extra)=>feedback({log:begun,jobs,state:run([...setup,...names],extra)});
  assert.deepEqual(at([]).children.map(item=>item.name),['Prepare','Make the changes','Self-review','Privacy','Security','Tests','Push to the PR','New review']);
  assert.equal(letters(at([])),'prpppppp');
  assert.equal(child(at([]),'Make the changes').detail,undefined);
  const looking=at([[6,'Self-review'],[7,'Development tests']]);
  assert.deepEqual([child(looking,'Make the changes').ended,child(looking,'Self-review').status,child(looking,'Self-review').detail],[ms(6),'running','Development tests'],'the project checks run again after the self-review');
  const checking=at([[6,'Privacy scan · x'],[7,'Security scan · x'],[8,'Verification 1/3']]);
  assert.deepEqual([child(checking,'Tests').status,child(checking,'Tests').started,child(checking,'Self-review').status],['running',ms(8),'skipped']);
  const images=at([[6,'Self-review'],[8,'Implementation · optimizing images']]);
  assert.deepEqual([child(images,'Make the changes').started,child(images,'Self-review').status,child(images,'Self-review').detail],[ms(4),'running','optimizing images']);
  const repair=at([[5,'Self-review'],[6,'Privacy scan · x'],[7,'Security scan · x'],[8,'Verification 1/3'],[9,'Repair 1/2']]);
  assert.deepEqual([child(repair,'Make the changes').detail,child(repair,'Self-review').status,child(repair,'Tests').status],['Repair 1/2','passed','pending']);
});
test('a stop names its step, and a request is not one of the version on GitHub',()=>{
  const log=[event(9,'fix','Failed during Addressing reviews and comments · PR work exited 1'),...begun];
  const tests=feedback({log,state:run([...setup,[6,'Verification 3/3'],[8,'Awaiting user review']],{held:true,reason:'Verification failed three times. Awaiting user review.'})});
  assert.deepEqual([tests.status,tests.detail,child(tests,'Tests').status,child(tests,'Tests').detail],['failed','Claude · stopped at Tests','failed','Verification failed three times']);
  const state=run([...setup,[6,'Privacy scan · x'],[8,'Privacy review']],{held:true,reason:'x',pending:{kind:'privacy',items:[1],submission:{ready:true}},history:[{sha:pr.headRefOid,result:'Passed'}]});
  const steps=prSteps({pr:reviewed,now:ms(10),log,state});
  assert.equal(child(changesOf(steps),'Privacy').status,'held');assert.equal(steps[0].status,'passed');
  assert.equal(compactSteps(steps)[0].name,'Checks');
});
test('work that stopped names the step it was in',()=>{
  const cut=feedback({log:begun,jobs:[],state:run([...setup,[6,'Self-review']])});
  assert.deepEqual([cut.status,cut.detail,child(cut,'Self-review').detail],['failed','Claude · stopped at Self-review','Interrupted during Self-review']);
});
test('pushed fixes wait for their review, and finished checks take one line',()=>{
  const state=run([...setup,[5,'Self-review'],[7,'Verification 1/3'],[8,'Publication'],[9,'Published']],{history:[{sha:pr.headRefOid,result:'Passed'}]});
  const input={pr:reviewed,now:ms(10),log:[event(9,'fix','New head headsha12345'),...begun],state};
  const done=changesOf(prSteps(input));
  assert.deepEqual([done.status,letters(done)],['passed','pppppppp']);assert.equal(child(done,'New review').status,'pending');
  const again=changesOf(prSteps({...input,jobs:[['codex',{role:'review',phase:'Reviewing',started:ms(10)}]]}));
  assert.deepEqual([again.status,child(again,'New review').status],['passed','running']);
  const steps=prSteps(input),short=compactSteps(steps);
  assert.deepEqual(short.map(step=>step.name),['Checks','Review','Changes requested','Merge']);
  assert.match(short[0].detail,/^Privacy, Security, Tests and Push passed/);
  const plain=prSteps({pr});assert.equal(compactSteps(plain),plain,'only requested changes shorten the flow');
  const failed=prSteps({...input,pr:{...reviewed,statusCheckRollup:[{conclusion:'FAILURE'}]}});
  assert.equal(compactSteps(failed),failed,'a failed check stays visible');
});

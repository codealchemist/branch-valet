import test from 'node:test';
import assert from 'node:assert/strict';
import {prSteps} from '../src/pr-flow.mjs';

const pr={number:1,headRefOid:'headsha12345',baseRefOid:'b',reviews:[],reviewRequests:[],statusCheckRollup:[]};
const statuses=input=>prSteps({pr,...input}).map(step=>step.status);

test('steps without a record are not reported as passed',()=>{
  assert.deepEqual(statuses({}),['skipped','skipped','passed','pending','pending']);
});
test('results of another commit do not count for the current head',()=>{
  assert.deepEqual(statuses({state:{proposal:{sha:'other',pushed:true,security:true,tests:true},history:[{sha:'other',result:'Passed'}]}}).slice(0,2),['skipped','skipped']);
});
test('verification recorded by the linked issue counts for the same commit',()=>{
  assert.deepEqual(statuses({issues:[{history:[{sha:pr.headRefOid,result:'Passed'}]}]}).slice(0,2),['passed','passed']);
});
test('an unpushed update, a failed test and a pending decision are visible',()=>{
  const proposal={sha:'local',expected:pr.headRefOid,security:true,tests:false};
  assert.deepEqual(statuses({state:{proposal}}),['passed','failed','pending','pending','pending']);
  assert.equal(statuses({state:{pending:{kind:'security',items:['x']}}})[0],'held');
});
test('CI failure outranks a local pass, and logged test runs survive restarts',()=>{
  const log=['2026-12-22T00:00:00.000Z · codex · test · headsha123 · Tests exited 0'];
  assert.equal(statuses({log})[1],'passed');
  assert.equal(prSteps({pr:{...pr,statusCheckRollup:[{conclusion:'FAILURE'}]},log})[1].status,'failed');
});

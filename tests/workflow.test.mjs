import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workflow,verifyLoop,graph} from '../src/workflow.mjs';

function setup(t,results){
  const dir=mkdtempSync(join(tmpdir(),'workflow-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=workflow('owner/repo',8,false,dir);
  const requests=[],published=[];
  const options={
    provider:'codex',
    async implement(message){requests.push(message);return 'commit-'+requests.length;},
    async verify(sha){
      const next=results.shift();
      if(next instanceof Error)throw next;
      return {ok:next,log:'diagnostics for '+sha};
    },
    async publish(sha){published.push(sha);}
  };
  return {store,requests,published,options,dir};
}
test('two repairs receive the latest diagnostics and only the passing revision publishes',async t=>{
  const {store,requests,published,options}=setup(t,[false,false,true]);
  await verifyLoop(store,options);
  assert.equal(requests.length,3);
  assert.match(requests[1],/diagnostics for commit-1/);
  assert.match(requests[2],/diagnostics for commit-2/);
  assert.deepEqual(published,['commit-3']);
  assert.equal(store.read().stage,'Published');
});
test('third failure survives restart and requires explicit user action',async t=>{
  const {store,options,dir,published,requests}=setup(t,[false,false,false,true]);
  await assert.rejects(verifyLoop(store,options),/three times/);
  const restored=workflow('owner/repo',8,false,dir);
  await assert.rejects(verifyLoop(restored,options),/Resume manually/);
  assert.equal(requests.length,3);
  assert.equal(published.length,0);
  assert.match(graph(restored.read()),/3\/3/);
  await verifyLoop(restored,{...options,resume:true});
  assert.deepEqual(published,['commit-4']);
  assert.equal(restored.read().history.length,4);
  assert.deepEqual(workflow('owner/repo',8,true,dir).read().history,[]);
});
test('infrastructure retries do not consume repairs',async t=>{
  const {store,options,requests}=setup(t,[Error('Docker'),Error('Docker'),true]);
  await verifyLoop(store,options);
  assert.equal(requests.length,1);
  assert.equal(store.read().failures,0);
});
test('infrastructure outages and publication errors hold instead of restarting',async t=>{
  const {store,options,requests}=setup(t,[Error('offline'),Error('offline'),Error('offline'),true]);
  await assert.rejects(verifyLoop(store,options),/offline/);
  assert.equal(store.read().held,true);
  assert.equal(requests.length,1);
  await assert.rejects(verifyLoop(store,{...options,resume:true,publish(){throw Error('head moved');}}),/head moved/);
  assert.equal(store.read().held,true);
  assert.equal(store.read().failures,0);
});
test('automatic review work pauses after two follow-ups',async t=>{
  const {store,options,published}=setup(t,[true,true,true,true]);
  for(let i=0;i<3;i++)await verifyLoop(store,options);
  await assert.rejects(verifyLoop(store,options),/rework cycles/);
  assert.equal(published.length,3);
  await verifyLoop(store,{...options,resume:true});
  assert.equal(published.length,4);
});

test('ending an edit discussion without submission skips verification and publication',async t=>{
  const {store,options,published}=setup(t,[]);
  await verifyLoop(store,{...options,implement:async()=>null,verify:assert.fail});
  assert.deepEqual(published,[]);
  assert.equal(store.read().stage,'Discussion ended without publication');
});

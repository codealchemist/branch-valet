// Exercise crash recovery against a real engine without a provider login or network.
import {scheduler,agentExec} from '../../../src/resource-scheduler.mjs';
import {registry} from '../../../src/resource-registry.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';

const docker=(...args)=>promisify(execFile)('docker',args,{timeout:15000});
const dir=mkdtempSync(join(tmpdir(),'scheduler-smoke-'));
const store=registry(dir);
const name='dispatch-fixture-'+randomUUID();
const id=randomUUID();
const jobs=scheduler({store,maxAge:0,live:()=>false});
let started=false;
try{
  await docker('run','-d','--name',name,'--rm','--pull=never','--network','none','--read-only',
    '--cap-drop','ALL','--memory','128m','--entrypoint','sleep','issue-dispatcher-agent-sandbox:local','60');
  started=true;
  await docker(...agentExec(['exec','-d',name,'sleep','40'],id));
  await store.update(state=>{
    for(const lease of [id,randomUUID()])state.jobs.push({id:lease,container:name,pid:42,kind:'agent',running:true,mib:128});
  });
  const state=await jobs.snapshot();
  assert.deepEqual(state.jobs.map(j=>j.id),[id]);
  assert.equal(state.jobs[0].orphan,true);
  console.log('Retained the surviving exec process only. Docker budget',state.totals.budget,'MiB');
  await docker('stop','--time','1',name);
  started=false;
  assert.deepEqual((await jobs.snapshot()).jobs,[]);
  console.log('Released reservation after container exit.');
}finally{
  if(started)await docker('stop','--time','1',name).catch(()=>{});
  rmSync(dir,{recursive:true,force:true});
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {accounting,defaults,memoryMiB,plan,policy} from '../src/resource-policy.mjs';
import {registry} from '../src/resource-registry.mjs';
import {scheduler,measure} from '../src/resource-scheduler.mjs';
import {queueLines} from '../src/resource-stats.mjs';

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'scheduler-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {dir,store:registry(dir)};
}
const sample=(memory={},total=8192)=>({time:Date.now(),memory,total});
const job=(kind,container)=>({kind,container,mib:defaults.workers[kind].mib,label:'demo #4',created:Date.now()});

test('Docker measurements include unrelated containers and normalize units',async()=>{
  const result=await measure(async args=>args[0]==='info'?String(8*2**30):'db|1.5GiB / 4GiB\nagent|200MiB / 6GiB');
  assert.deepEqual(result.memory,{db:1536,agent:200});
  assert.equal(result.total,8192);
  assert.equal(memoryMiB('53KiB'),1);
  assert.equal(memoryMiB('0B'),0);
  assert.throws(()=>memoryMiB('--'));
  assert.throws(()=>policy({...defaults,headroomMiB:-1}));
});
test('a container without a reading does not stop the measurement and still exists',async()=>{
  const {memory}=await measure(async args=>args[0]==='info'?String(8*2**30):'closing|-- / --\nagent|200MiB / 6GiB');
  assert.deepEqual(memory,{closing:0,agent:200});
  assert.equal(accounting(defaults,sample(memory),[{...job('test','closing')}]).reserved,1024);
  await assert.rejects(measure(async args=>args[0]==='info'?String(8*2**30):'agent|strange / 6GiB'),/Unknown Docker memory unit/);
});
test('use lower of configured budget and VM less headroom, avoiding double-counting',()=>{
  const agent=job('agent','codex');
  assert.deepEqual(accounting(defaults,sample({codex:800,other:256},6000),[agent]),
    {budget:4464,used:1056,reserved:224,free:3184});
  assert.equal(accounting(defaults,sample({codex:1400}),[agent]).free,4744);
  const jobs=[job('test','first'),job('test','second'),job('installer','third')];
  const stats=sample({other:4300});
  const totals=plan(defaults,stats,jobs);
  assert.ok(jobs[0].running&&jobs[2].running);
  assert.match(jobs[1].reason,/Needs 1024 MiB/);
  assert.match(queueLines({jobs,totals,sample:stats}).join('\n'),/2 running · 1 queued.*Waiting · test.*Needs/s);
});
test('enforce per-class and provider limits even when the VM is empty',()=>{
  for(const kind of Object.keys(defaults.workers).filter(kind=>kind!=='agent')){
    const limit=defaults.workers[kind].limit;
    const jobs=Array.from({length:limit+1},(_,i)=>job(kind,kind+i));
    plan(defaults,sample(),jobs);
    assert.equal(jobs.filter(x=>x.running).length,limit);
    assert.equal(jobs.at(-1).reason,kind+' limit');
  }
  const turn=(container,bucket,reviewTarget)=>({...job('agent',container),bucket,reviewTarget}),states=jobs=>{plan(defaults,sample({},32768),jobs);return jobs.map(x=>x.running?'':x.reason);};
  const each=container=>[turn(container,'development'),turn(container,'development'),turn(container,'development'),turn(container,'review','o/r#1'),turn(container,'review','o/r#1'),turn(container,'review','o/r#2'),turn(container,'review','o/r#3')];
  const waits=['','','development limit','','Already under review','','review limit'];
  const large={...defaults,budgetMiB:16384},jobs=[...each('codex'),...each('claude')];
  plan(large,sample({},32768),jobs);
  assert.deepEqual(jobs.map(x=>x.running?'':x.reason),[...waits,...waits]);
  // A console opened before the limits were separate marks only its PR reviews.
  assert.deepEqual(states([turn('codex'),turn('codex',undefined,'o/r#1'),turn('codex','development'),turn('codex','development')]),['','','','development limit']);
  assert.throws(()=>policy({...defaults,workers:{...defaults.workers,agent:{review:0,development:2,mib:1024}}}),/agent/);
});
test('memory still decides how many turns run, whatever their kind',()=>{
  const jobs=['codex','claude'].flatMap(container=>['development','development','review','review'].map((bucket,i)=>({...job('agent',container),bucket,reviewTarget:bucket==='review'?'o/r#'+i:undefined})));
  plan(defaults,sample({codex:200,claude:200}),jobs);
  assert.equal(jobs.filter(x=>x.running).length,6);
  assert.match(jobs[6].reason,/^Needs \d+ MiB/);assert.equal(jobs[7].reason,'Earlier agent waiting');
  for(const item of jobs)item.container='branch-valet-agent-'+item.container;
  assert.match(queueLines({jobs,sample:sample()}).join('\n'),/Claude · development 2 of 2 · reviews 0 of 2\nCodex · development 2 of 2 · reviews 2 of 2/);
});
test('queued work runs once after pressure drops and releases on task failure',async t=>{
  const {store}=fixture(t);
  let pressure=6100,entered=0;
  const s=scheduler({store,probe:async()=>sample({other:pressure}),pollMs:2,maxAge:0});
  await assert.rejects(s.run('test',{label:'first',onWait:reason=>{
    assert.match(reason,/Needs/);pressure=1000;
  }},()=>{entered++;throw Error('test failed');}),/test failed/);
  assert.equal(entered,1);
  assert.equal(store.read().jobs.length,0);
});
test('cancelling a queued provider leaves its active sibling intact',async t=>{
  const {store}=fixture(t);
  const s=scheduler({store,probe:async()=>sample(),pollMs:1});
  const ctrl=new AbortController();
  await s.run('agent',{label:'issue',container:'codex',bucket:'review',reviewTarget:'o/r#1'},async()=>{
    await assert.rejects(s.run('agent',{label:'review',container:'codex',bucket:'review',reviewTarget:'o/r#1',signal:ctrl.signal,
      onWait:()=>ctrl.abort()},()=>assert.fail()),{name:'AbortError'});
    assert.deepEqual(store.read().jobs.map(j=>j.label),['issue']);
  });
  assert.equal(store.read().jobs.length,0);
});
test('retain live orphan containers and recover dead owners and stale lock',async t=>{
  const {dir,store}=fixture(t);
  mkdirSync(join(dir,'lock'));
  writeFileSync(join(dir,'lock','99999999-obsolete'),'');
  await store.update(state=>{state.jobs=['gone','survived'].map((id)=>({
    ...job('scanner',id),id,pid:99999999,running:true
  }));});
  let active=true;
  const s=scheduler({store,probe:async()=>sample(),maxAge:0,orphan:async j=>active&&j.id==='survived'});
  const state=await s.snapshot();
  assert.equal(state.jobs.length,1);
  assert.equal(state.jobs[0].orphan,true);
  active=false;
  assert.equal((await s.snapshot()).jobs.length,0);
});
test('metrics failure never admits a worker or retains the ticket',async t=>{
  const {store}=fixture(t);
  const s=scheduler({store,probe:async()=>{throw Error('no Docker');}});
  await assert.rejects(s.run('installer',{label:'job'},()=>assert.fail()),/no Docker/);
  assert.deepEqual(store.read().jobs,[]);
});
test('separate Node processes serialize installers and recover after contention',async t=>{
  const {dir}=fixture(t);
  const module=new URL('../src/resource-scheduler.mjs',import.meta.url).href;
  const code=`
    import {scheduler} from ${JSON.stringify(module)};
    import {mkdirSync,rmdirSync} from 'node:fs';
    const shared=process.env.DISPATCH_STATE_DIR+'/exclusive';
    const s=scheduler({probe:async()=>({total:8192,memory:{},time:Date.now()}),pollMs:5});
    await s.run('installer',{label:'job'},async()=>{
      mkdirSync(shared);
      await new Promise(r=>setTimeout(r,70));
      rmdirSync(shared);
    });
  `;
  await Promise.all(Array.from({length:5},()=>promisify(execFile)(process.execPath,['--input-type=module','-e',code],
    {env:{...process.env,DISPATCH_STATE_DIR:dir},timeout:10000})));
  assert.equal(registry(join(dir,'resources')).read().jobs.length,0);
});
test('jobs that cannot fit a small Docker VM fail without entering an infinite queue',async t=>{
  const {store}=fixture(t);
  const s=scheduler({store,probe:async()=>sample({},2048)});
  await assert.rejects(s.run('test',{label:'small VM'},()=>assert.fail()),/Docker budget/);
  assert.equal(store.read().jobs.length,0);
});
test('queued jobs keep their order while an independent class makes progress',()=>{
  const jobs=[job('installer','one'),job('installer','two'),job('installer','three'),job('test','test')];
  plan(defaults,sample(),jobs);
  assert.deepEqual(jobs.filter(j=>j.running).map(j=>j.container),['one','test']);
  jobs.shift();
  plan(defaults,sample(),jobs);
  assert.deepEqual(jobs.filter(j=>j.running).map(j=>j.container),['two','test']);
});

test('drafting has its own limit and never waits for or blocks agent work on the same provider',()=>{
  const jobs=[job('agent','codex'),job('draft','codex'),job('draft','codex'),job('draft','claude'),job('agent','claude'),job('agent','codex'),job('agent','codex')];
  plan(defaults,sample(),jobs);
  assert.deepEqual(jobs.map(x=>Boolean(x.running)),[true,true,true,false,true,true,false]);
  assert.deepEqual([jobs[3].reason,jobs[6].reason],['draft limit','development limit']);
});

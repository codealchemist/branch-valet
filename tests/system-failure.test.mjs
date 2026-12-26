import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {agentError} from '../src/agent-end.mjs';
import {causeLine,failureLines} from '../src/failure.mjs';
import {tracked} from '../src/pr-checks.mjs';
import {patient,scheduler} from '../src/resource-scheduler.mjs';
import {registry} from '../src/resource-registry.mjs';
import {headerLines} from '../src/running-work.mjs';
import {diagnose,failures,kindOf,noteFailure,noteStart,systemLine,takeReadings} from '../src/system-failure.mjs';
import {failureLine,readingLines} from '../src/system-report.mjs';
import {verifyLoop,workflow} from '../src/workflow.mjs';

const CLAUDE='branch-valet-agent-claude',CODEX='branch-valet-agent-codex';
const command=(cmd,extra)=>Object.assign(Error('Command failed: '+cmd),{cmd,...extra});
function state(t){
  const dir=mkdtempSync(join(tmpdir(),'system-')),before=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;rmSync(dir,{recursive:true,force:true});});
  return dir;
}
// A calm computer, as measured on a Mac with 12 cores.
const calm=(change={})=>({at:Date.now(),missing:[],pressure:1,swapMiBPerMinute:0,load:[2.2,2.2,2],cores:12,diskFreeGB:20,docker:{state:'ok',ms:80,memoryMiB:7955},
  containers:{count:4,usedMiB:900,heaviest:[{name:CLAUDE,mib:500}]},inside:{diskFreeGB:35,oomKills:{[CLAUDE]:0}},
  agents:[CLAUDE,CODEX].map(name=>({name,running:true,startedAt:Date.now()-3600000})),connection:{GitHub:true,npm:true},...change});
const ids=(...args)=>diagnose(...args).map(cause=>cause.id);

test('the kind comes from the command and its exit code, never from a text',()=>{
  assert.equal(kindOf(command('docker info',{killed:true})),'docker');
  assert.equal(kindOf(command('node builder',{code:124}),'installer'),'install');
  assert.equal(kindOf(command('docker run x',{code:125})),'container');
  assert.equal(kindOf(command('docker exec x',{code:137})),'killed');
  assert.equal(kindOf(Object.assign(Error('full'),{code:'ENOSPC'})),'disk');
  assert.equal(kindOf(command('docker exec x git status',{code:1})),'unknown');
  assert.equal(kindOf(command('gh api x',{code:1})),'request');
  assert.equal(kindOf(agentError('claude',1,'API Error: Connection error.')),'request');
  assert.equal(kindOf(Error('Wrapped',{cause:command('docker run',{code:125})})),'container');
  for(const error of [Error('Docker did not answer, no space left on device, ECONNREFUSED'),Error('Verification failed three times.'),
    agentError('claude',1,"You've hit your 5-hour limit · resets 10:25pm (UTC)"),
    Object.assign(command('docker exec x',{killed:true}),{pending:{kind:'security'}}),
    command('docker exec x',{code:143}),command('docker exec x',{signal:'SIGTERM'}),Object.assign(command('docker info'),{name:'AbortError'}),undefined,'text'])assert.equal(kindOf(error),'');
});

test('the three tries of a silent Docker are marked where they fail',async()=>{
  const error=await patient(['stats'],{run:async()=>{throw command('docker stats',{killed:true});}}).catch(error=>error);
  assert.equal(kindOf(error),'docker');
});

test('each cause has its own limit, and the ones to solve first come first',()=>{
  assert.deepEqual(ids(calm()),[]);
  assert.deepEqual(ids(calm({diskFreeGB:9.9})),['mac-disk']);
  assert.deepEqual(ids(calm({inside:{diskFreeGB:4}})),['docker-disk']);
  assert.deepEqual(ids(calm({swapMiBPerMinute:51})),['memory']);
  assert.deepEqual(ids(calm({containers:{usedMiB:5600,heaviest:[]}})),['memory']);
  assert.deepEqual(ids(calm({load:[30,24.1,20]})),['processor']);
  assert.deepEqual(ids(calm({load:[60,24,20]})),[]);
  assert.deepEqual(ids(calm({docker:{state:'down'}})),['docker-down']);
  assert.deepEqual(ids(calm({docker:{state:'silent'}})),['docker-silent']);
  assert.deepEqual(ids(calm({connection:{GitHub:true,npm:false}})),['connection']);
  // A slow Docker is only an effect of the others. All of them are said.
  assert.deepEqual(ids(calm({docker:{state:'silent'},swapMiBPerMinute:900,load:[90,70,40],diskFreeGB:3})),['mac-disk','memory','processor']);
  assert.deepEqual(ids({missing:['load'],at:0}),[]);
});

test('killed processes count only when there are more than before, and a stopped container only for its own work',()=>{
  const now=calm({inside:{diskFreeGB:35,oomKills:{[CLAUDE]:3}}});
  assert.deepEqual(ids(now),[]);
  assert.deepEqual(ids(now,{before:now}),[]);
  assert.match(diagnose(now,{before:calm({inside:{oomKills:{[CLAUDE]:2}}})})[0].text,/processes of claude were killed for lack of memory/);
  const stopped=calm({agents:[{name:CLAUDE,running:true},{name:CODEX,running:false}]});
  assert.deepEqual(ids(stopped,{container:CLAUDE}),[]);
  assert.deepEqual(ids(stopped,{container:CODEX}),['agent-stopped']);
});

const PAGES=n=>'Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages free:      100.\nSwapouts:   '+n+'.\n';
const INSIDE='Filesystem     1024-blocks     Used Available Capacity Mounted on\n/dev/vda1         61664012 24000000  35000000      41% /workspace\noom_kill 2\n';
function mac({silent=false}={}){
  let swaps=0;const calls=[];
  return {calls,run:async(file,args,options)=>{
    const line=[file.split('/').at(-1),...args].join(' ');calls.push(line);
    const answer=text=>({stdout:text+'\n'});
    if(file==='docker'&&silent){await new Promise(resolve=>setTimeout(resolve,options.timeout));throw command(line,{killed:true});}
    if(line.startsWith('docker info'))return answer('8341762048|12|24.0.6|overlay2');
    if(line.startsWith('docker stats'))return answer(CLAUDE+'|500MiB / 6GiB\nother-db|1.5GiB / 7.7GiB\nclosing|-- / --');
    if(line.startsWith('docker inspect'))throw Object.assign(command(line,{code:1}),{stdout:'/'+CLAUDE+'|true|2026-12-26T10:00:00.5Z\n'});
    if(line.startsWith('docker exec '+CLAUDE))return answer(INSIDE);
    if(line.startsWith('docker exec'))throw command(line,{code:1});
    if(line.startsWith('docker system df'))return answer('Images|7.97GB|5.1GB (64%)\nBuild Cache|7.78GB|7.78GB');
    if(line==='vm_stat')return answer(PAGES(1000+256*swaps++));
    if(line.endsWith('pressure_level'))return answer('1');
    if(line.endsWith('waketime'))return answer('{ sec = 1798221843, usec = 0 } Sat Dec 26 18:04:03 2026');
    if(file==='ps')return answer(' 2048 Google Chrome He\n  512 node');
    throw Error('Unexpected '+line);
  }};
}
const machine={loadavg:()=>[2.16,2.04,1.98],cpus:()=>Array(12).fill({})};
const from=(fake,extra={})=>({run:fake.run,platform:'darwin',home:'/nowhere',machine,disk:async()=>({bavail:5e6,bsize:4096}),gap:20,...extra});

test('all the readings of a Mac, without changing anything',async()=>{
  const fake=mac(),asked=[];
  const r=await takeReadings(from(fake,{full:true,space:true,request:async url=>{asked.push(url);if(/npmjs/.test(url))throw Error('offline');return {status:403};}}));
  assert.deepEqual([r.docker.state,r.docker.memoryMiB,r.docker.driver],['ok',7955,'overlay2']);
  assert.deepEqual([r.containers.count,r.containers.usedMiB,r.containers.heaviest[0].name],[3,2036,'other-db']);
  assert.deepEqual(r.agents,[{name:CLAUDE,running:true,startedAt:Date.parse('2026-12-26T10:00:00.5Z')}]);
  assert.deepEqual(r.inside,{diskFreeGB:35.8,oomKills:{[CLAUDE]:2}});
  assert.deepEqual([r.diskFreeGB,r.load,r.cores,r.pressure,r.wokeAt],[20.5,[2.2,2,2],12,1,1798221843000]);
  // One MiB in 20 ms or a little more.
  assert.ok(r.swapMiBPerMinute>300&&r.swapMiBPerMinute<=3000,String(r.swapMiBPerMinute));
  assert.deepEqual(r.connection,{GitHub:true,npm:false});assert.equal(asked.length,2);
  assert.deepEqual(r.programs[0],{name:'Google Chrome He',mib:2});
  assert.deepEqual(r.cleanup.Images,{size:'7.97GB',reclaimable:'5.1GB'});
  assert.deepEqual(r.missing,['dockerMachine']);
  assert.ok(fake.calls.every(line=>/^(sysctl -n|vm_stat|ps -axo|docker (info|stats --no-stream|inspect|system df|exec \S+ sh -c df -Pk) ?)/.test(line)),fake.calls.join('\n'));
  assert.match(readingLines(r).join('\n'),/Mac disk +20\.5 GB free[\s\S]*npm FAILED[\s\S]*No answer from +dockerMachine/);
});

test('with Docker silent the readings of the Mac are still there, within the limit',async()=>{
  const start=Date.now(),r=await takeReadings(from(mac({silent:true}),{limit:300}));
  assert.ok(Date.now()-start<2000);
  assert.deepEqual(r.docker,{state:'silent'});
  assert.deepEqual(r.missing,['agents','containers','dockerMachine','inside']);
  assert.equal(r.diskFreeGB,20.5);assert.equal(r.connection,undefined);
});

test('on other systems the readings of the Mac are left out',async()=>{
  const r=await takeReadings(from(mac(),{platform:'linux'}));
  assert.deepEqual(r.missing,[]);assert.equal(r.swapMiBPerMinute,undefined);
});

test('a failure is written once with its cause, and private texts stay out',async t=>{
  const dir=state(t),error=Error('SECRET-TEXT',{cause:command('docker exec '+CLAUDE+' SECRET-ARG',{killed:true,stderr:'SECRET-OUT'})});
  let reads=0;const take=async()=>{reads++;return calm({swapMiBPerMinute:900});};
  await noteFailure(error,{label:'o/r #82',work:'agent',take});
  await noteFailure(Error('outer',{cause:error}),{label:'o/r #82',take});
  const file=join(dir,'system','failures.jsonl'),text=readFileSync(file,'utf8');
  assert.equal(reads,1);assert.equal(text.trim().split('\n').length,1);assert.doesNotMatch(text,/SECRET/);
  assert.equal(statSync(file).mode&0o777,0o600);
  const [saved]=failures();
  assert.deepEqual([saved.repo,saved.on,saved.number,saved.kind,saved.system,saved.causes],['o/r','issue',82,'docker',true,['memory']]);
  assert.match(error.system.text,/^Docker did not answer in time\. Memory is short: the Mac writes 900 MiB per minute to swap$/);
  // The next failure, seconds later, uses the same readings.
  await noteFailure(command('docker info',{killed:true}),{label:'o/r PR #90',take});
  assert.equal(reads,1);assert.equal(failures().at(-1).shared,true);
});

test('a command that failed for an unknown reason counts only when the readings prove it',async t=>{
  state(t);
  const run=async(change,error,container)=>{rmSync(join(process.env.DISPATCH_STATE_DIR,'system','last.json'),{force:true});await noteFailure(error,{container,take:async()=>calm(change)});return error.system;};
  const git=()=>command('docker exec '+CLAUDE+' git merge',{code:1}),gh=()=>command('gh api',{code:1});
  assert.equal((await run({},git())).system,false);
  assert.equal((await run({swapMiBPerMinute:900},git())).system,false);
  assert.equal((await run({connection:{GitHub:false,npm:true}},git())).system,false);
  assert.equal((await run({connection:{GitHub:false,npm:true}},gh())).system,true);
  assert.equal((await run({docker:{state:'down'}},git())).text,'Docker is not running');
  assert.equal((await run({agents:[{name:CLAUDE,running:false}]},git())).system,true);
  assert.equal((await run({wokeAt:Date.now()-60000},command('docker info',{killed:true}))).skipped,'The Mac had just woken up');
  assert.equal(systemLine('o/r',{list:failures().slice(-1)}),'');
});

test('a problem while recording never replaces the error of the work',async t=>{
  const dir=state(t);
  writeFileSync(join(dir,'system'),'a file where the folder should be');
  const error=command('docker info',{killed:true});
  await noteFailure(error,{take:async()=>calm()});
  await noteFailure(error,{take:async()=>{throw Error('broken');}});
  await noteStart({take:async()=>calm()});
  assert.equal(error.system,undefined);
});

test('jobs that start together share one reading, and the space is measured once an hour',async t=>{
  const dir=state(t),asked=[];let time=Date.now();
  const take=async({space})=>{asked.push(space);return calm(space?{cleanup:{Images:{size:'1GB',reclaimable:'0B'}}}:{});},now=()=>time;
  await Promise.all([noteStart({take,now}),noteStart({take,now})]);
  time+=61000;await noteStart({take,now});
  assert.deepEqual(asked,[true,false]);
  assert.equal(readFileSync(join(dir,'system','readings.jsonl'),'utf8').trim().split('\n').length,2);
  assert.equal(existsSync(join(dir,'system','failures.jsonl')),false);
});

test('a job starts without waiting for the readings, frees its place first and keeps its error',async t=>{
  const dir=state(t),store=registry(join(dir,'jobs')),error=command('docker run',{code:125}),seen=[];
  const {run}=scheduler({store,probe:async()=>({time:Date.now(),memory:{},total:8192}),pollMs:5,
    started:({signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>{seen.push('readings ended');resolve();})),
    failed:async(found,about)=>{seen.push([found===error,about.label,about.work,store.read().jobs.length]);}});
  await assert.rejects(run('test',{label:'o/r #7'},async()=>{throw error;}),found=>found===error);
  assert.deepEqual(seen,['readings ended',[true,'o/r #7','test',0]]);
});

const SYSTEM={at:1,kind:'docker',system:true,causes:['memory'],text:'Docker did not answer in time. Memory is short'};
test('the issue, the pull request and both lists show the cause, and the next run clears it',async t=>{
  const store=workflow('o/r',82,false,state(t)),error=Object.assign(command('docker info',{killed:true}),{system:SYSTEM});
  await assert.rejects(verifyLoop(store,{provider:'codex',implement:async()=>{throw error;}}));
  const saved=store.read();
  assert.equal(saved.held,true);assert.deepEqual(saved.system,SYSTEM);
  assert.equal(causeLine(saved),'System failure · '+SYSTEM.text);
  assert.ok(failureLines(saved).includes('System failure · '+SYSTEM.text));
  await verifyLoop(store,{provider:'codex',resume:true,implement:async()=>({published:true})});
  assert.equal(store.read().system,undefined);
  const pull=tracked(workflow('o/r',90,true,process.env.DISPATCH_STATE_DIR));
  pull.start('security',{sha:'a',expected:'b'});pull.failed(error);
  assert.match(causeLine(pull.read()),/^System failure · Docker did not/);
  const now=Date.now(),list=[{...SYSTEM,at:now-7200000,repo:'o/r',number:1},...[82,85].map(number=>({...SYSTEM,at:now,repo:'o/r',on:'issue',number})),{...SYSTEM,at:now,system:false}];
  const line=systemLine('o/r',{now,list});
  assert.match(line,/^! System failure at \d\d:\d\d \(2 in an hour\) · #82, #85 · Docker did not .* · nothing was paused$/);
  assert.ok(headerLines({title:'x',jobs:[],updated:'now',seconds:60,system:line},300)[1].includes('#82, #85'));
  assert.equal(headerLines({title:'x',jobs:[],updated:'now',seconds:60},300).length,2);
  assert.match(failureLine(list[1]),/#82 {2}Docker did not/);
});

test('a failure of the work says nothing about the system',async t=>{
  const dir=state(t),store=workflow('o/r',5,false,dir);
  await assert.rejects(verifyLoop(store,{provider:'codex',implement:async()=>'c'.repeat(40),verify:async()=>({ok:false,log:'ECONNREFUSED no space left on device'})}));
  assert.equal(store.read().system,undefined);assert.equal(existsSync(join(dir,'system')),false);
});

test('a stopped container is not taken for one that had just started, and its memory is compared with the last reading',async t=>{
  state(t);
  const now=Date.now(),inside=count=>({diskFreeGB:35,oomKills:{[CODEX]:count}}),run=()=>command('docker exec '+CODEX+' x',{code:137});
  await noteStart({take:async()=>calm({at:now-60000,inside:inside(1)})});
  const first=run();await noteFailure(first,{now:()=>now,take:async()=>calm({at:now,inside:inside(2)})});
  assert.deepEqual(first.system.causes,['memory']);
  const second=run();await noteFailure(second,{now:()=>now+60000,take:async()=>calm({at:now+60000,inside:inside(2),agents:[{name:CODEX,running:false,startedAt:now}]})});
  assert.deepEqual([second.system.causes,second.system.skipped],[['agent-stopped'],undefined]);
});

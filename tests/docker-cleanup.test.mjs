import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {discard,finish,held,hold,inUse,keepClean,sweep,sweepText,trimCache} from '../src/docker-cleanup.mjs';
import {providers} from '../src/agent-adapters.mjs';
import {recordPull,replaced,scannerImage} from '../src/tool-images.mjs';
import {patient} from '../src/resource-scheduler.mjs';
import {cleanClosedIssue} from '../src/pr-cleanup.mjs';

const ID='11111111-1111-4111-8111-111111111111',LIVE='live-'+ID,OLD='ghcr.io/google/osv-scanner@sha256:'+'a'.repeat(64);
const HOUR=3600000;
function state(t){
  const dir=mkdtempSync(join(tmpdir(),'cleanup-')),before=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;rmSync(dir,{recursive:true,force:true});});
  return dir;
}
const failure=(stderr,more)=>Object.assign(Error('Command failed'),{stderr,code:1,...more});
// Docker with these resources: {kind: {name: lease}}. broken fails for a command.
function fake(resources,{broken=()=>null,images={}}={}){
  const calls=[],all={ps:{...resources.containers},network:{...resources.networks},volume:{...resources.volumes}};
  const run=async args=>{
    calls.push(args.join(' '));
    const problem=broken(args);
    if(problem)throw problem;
    if(args[0]==='ps'||args[1]==='ls'&&args[0]!=='image')return Object.entries(all[args[0]]).map(([name,lease])=>name+'|'+lease).join('\n')+'\n';
    if(args[0]==='image')return args[1]==='ls'?(images[args.find(arg=>arg.startsWith('label=')).slice(6)]||[]).join('\n'):'';
    const kind=args[0]==='rm'?'ps':args[0];
    for(const name of args.slice(2)){if(!(name in all[kind]))throw failure('Error: No such '+(kind==='ps'?'container':kind)+': '+name);delete all[kind][name];}
    return '';
  };
  return {run,calls,all};
}

test('a sweep removes what lost its owner and leaves what is in use',async t=>{
  state(t);hold('live-used');
  const docker=fake({containers:{[LIVE+'-app']:LIVE,[LIVE+'-browser']:LIVE,'live-used-app':'live-used'},networks:{[LIVE]:LIVE,'live-used':'live-used'},volumes:{'pr-tests-x':'pr-tests-x'}});
  const result=await sweep({run:docker.run,trim:async()=>''});
  assert.deepEqual(docker.all,{ps:{'live-used-app':'live-used'},network:{'live-used':'live-used'},volume:{}});
  assert.match(sweepText(result),/^Removed 4 Docker resources that nothing used\.$/);
  assert.ok(held('live-used'));
  // Docker only lists what has the label of this state folder, whatever its name.
  assert.ok(docker.calls.filter(call=>/^ps|^(network|volume) ls/.test(call)).every(call=>/--filter label=io\.branch-valet\.state=[0-9a-f]{16} /.test(call)));
});
test('an owner that died, or whose number another program has now, does not count',async t=>{
  const dir=state(t);hold(LIVE);
  assert.equal(await inUse(LIVE),true);
  assert.equal(await inUse('live-unknown'),false);
  writeFileSync(join(dir,'leases',LIVE+'.json'),JSON.stringify({pid:99999999}));
  assert.equal(await inUse(LIVE),false);
  const other=spawn('sleep',['30']);t.after(()=>other.kill());
  writeFileSync(join(dir,'leases',LIVE+'.json'),JSON.stringify({pid:other.pid}));
  assert.equal(await inUse(LIVE),false);
  // A lease that cannot be read protects its resource.
  writeFileSync(join(dir,'leases',LIVE+'.json'),'{');
  assert.equal(await inUse(LIVE),true);
});
test('the sweep forgets leases of processes that ended before they created anything',async t=>{
  const dir=state(t);hold('live-used');
  writeFileSync(join(dir,'leases','live-dead.json'),JSON.stringify({pid:99999999}));
  await sweep({run:fake({}).run,trim:async()=>''});
  assert.deepEqual(readdirSync(join(dir,'leases')),['live-used.json']);
});
test('closing tries again when Docker does not answer, and what is already gone is fine',async t=>{
  state(t);
  let slow=1;
  const docker=fake({containers:{a:'x'},networks:{n:'x'}},{broken:args=>args[0]==='rm'&&slow-->0?failure('',{killed:true,code:null}):null});
  await discard({containers:['a','b'],networks:['n']},{run:docker.run,pauses:[1]}).catch(()=>{});
  assert.deepEqual([docker.all.ps,docker.all.network],[{},{}]);
  await assert.rejects(discard({networks:['n']},{run:async()=>{throw failure('Error: network n has active endpoints');},pauses:[1]}));
  await assert.rejects(discard({containers:['a']},{run:async()=>{throw failure('Current context "x" is not found');},pauses:[]}));
});
test('what a failed close leaves is removed by the next sweep',async t=>{
  state(t);
  let down=true;
  const docker=fake({containers:{a:LIVE},networks:{n:LIVE}},{broken:()=>down?failure('',{killed:true}):null});
  hold(LIVE);await finish(LIVE,{containers:['a'],networks:['n']},{run:docker.run,pauses:[]});
  assert.equal(held(LIVE),false);assert.deepEqual(Object.keys(docker.all.ps),['a']);
  await assert.rejects(sweep({run:docker.run,trim:async()=>''}));
  down=false;await sweep({run:docker.run,trim:async()=>''});
  assert.deepEqual([docker.all.ps,docker.all.network],[{},{}]);
});
test('only nameless images that BranchValet built and downloads it replaced are removed',async t=>{
  state(t);
  const docker=fake({},{images:{'io.branch-valet.agent-source':['one','one'],'io.issue-dispatcher.proxy-source':['two']},
    broken:args=>args.join(' ')==='image rm two'?failure('conflict: image is being used by stopped container'):null});
  recordPull(OLD,0);recordPull(scannerImage,0);
  assert.deepEqual((await sweep({run:docker.run,trim:async()=>''})).images,['one']);
  assert.ok(docker.calls.filter(call=>call.startsWith('image ls')).every(call=>/dangling=true --filter label=io\./.test(call)));
  assert.ok(!docker.calls.some(call=>/ -f |prune/.test(call)));
  // An open console may still use the version it replaced for two days.
  assert.deepEqual(replaced(undefined,Date.now()+47*HOUR),[]);
  assert.deepEqual(replaced(undefined,Date.now()+49*HOUR),[OLD]);
  // An older console that is still open uses it.
  assert.deepEqual(replaced([OLD],Date.now()+49*HOUR),[]);
  recordPull('blender:1',0);replaced([],0);
  assert.ok(!replaced([],Date.now()).includes('blender:1'));
});
test('the console reports what it removed and does not repeat a failure',async()=>{
  const said=[];let result=Promise.resolve({removed:['a'],images:[],left:[]});
  const again=keepClean(text=>said.push(text),{run:()=>result});
  await again();
  result=Promise.reject(failure('',{killed:true}));await again();await again();
  result=Promise.resolve({removed:[],images:[],left:[]});await again();
  result=Promise.reject(failure('Cannot connect to the Docker daemon'));await again();
  assert.deepEqual(said,['Removed 1 Docker resource that nothing used.','Docker cleanup did not finish. It tries again in 10 minutes.']);
});
test('the build cache loses only its old excess, once a day and while nothing runs',async t=>{
  state(t);
  const calls=[],rule={enabled:true,keepGB:4,keepDays:3},run=async(args,timeout)=>{calls.push(args.join(' '));assert.ok(timeout>30000);return 'ID\tSIZE\nTotal:\t2.1GB\n';};
  assert.equal(await trimCache({run,rule,busy:()=>true}),'');
  assert.equal(await trimCache({run,rule:{...rule,enabled:false},busy:()=>false}),'');
  assert.deepEqual(calls,[]);
  assert.equal(await trimCache({run,rule,busy:()=>false}),'2.1GB');
  assert.deepEqual(calls,['builder prune --force --filter until=72h --max-used-space 4GB']);
  assert.equal(await trimCache({run,rule,busy:()=>false}),'');
  assert.equal(await trimCache({run,rule,busy:()=>false,now:Date.now()+25*HOUR}),'2.1GB');
  const older=async args=>{if(args.includes('--max-used-space'))throw failure('unknown flag: --max-used-space');calls.push(args.join(' '));return 'Total reclaimed space: 0B\n';};
  assert.equal(await trimCache({run:older,rule,busy:()=>false,force:true}),'');
  assert.match(calls.at(-1),/--keep-storage 4GB$/);
  assert.equal(sweepText({removed:[],images:[],left:[],cache:'2.1GB'}),'Freed 2.1GB of old Docker build cache.');
});
test('Docker gets more time when it is slow, and other errors are not repeated',async()=>{
  const times=[],slow=left=>async(file,args,{timeout})=>{times.push(timeout);if(left-->0)throw failure('',{killed:true});return {stdout:'ok\n'};};
  assert.equal(await patient(['info'],{run:slow(2)}),'ok');
  assert.deepEqual(times,[10000,20000,30000]);
  await assert.rejects(patient(['stats'],{run:slow(3)}),/Docker did not answer "docker stats" after 3 tries, 60 seconds in total/);
  let calls=0;
  await assert.rejects(patient(['info'],{run:async()=>{calls++;throw failure('Cannot connect');}}),/Command failed/);
  assert.equal(calls,1);
});

// A docker that only writes down what it is asked.
function recorder(dir){
  mkdirSync(join(dir,'bin'));
  writeFileSync(join(dir,'bin','docker'),'#!/bin/sh\necho "$*" >> "'+dir+'/calls"\n',{mode:0o755});
  return {env:{...process.env,DISPATCH_STATE_DIR:dir,PATH:join(dir,'bin')+':'+process.env.PATH},calls:()=>existsSync(join(dir,'calls'))?readFileSync(join(dir,'calls'),'utf8'):''};
}
// Stop signals the whole group of the agent's process, and its watchdog was in it.
test('stopping an agent closes its browser, also when its whole group is killed',async t=>{
  const dir=state(t),{env,calls}=recorder(dir);
  const session=new URL('../src/browser-session.mjs',import.meta.url).href;
  // The first command that this docker cannot answer for leaves the session starting.
  writeFileSync(join(dir,'bin','docker'),'#!/bin/sh\necho "$*" >> "'+dir+'/calls"\ncase "$1" in exec) case "$*" in *--relay*) echo \'["open"]\'; exec sleep 60;; esac;; run) exec sleep 60;; esac\n',{mode:0o755});
  writeFileSync(join(dir,'owner.mjs'),
    `import {browserSession} from ${JSON.stringify(session)};browserSession('branch-valet-agent-codex','/x',${JSON.stringify(ID)},{},{schedule:(kind,options,run)=>run({})});setInterval(()=>{},1000);`);
  const owner=spawn(process.execPath,[join(dir,'owner.mjs')],{env,detached:true,stdio:'ignore'});
  t.after(()=>{try{process.kill(-owner.pid,'SIGKILL');}catch{}});
  for(let i=0;i<100&&!/^run /m.test(calls());i++)await wait(50);
  assert.match(calls(),/^network create --label io\.branch-valet\.lease=live-/m);
  assert.ok(held(LIVE));
  process.kill(-owner.pid,'SIGKILL');
  for(let i=0;i<100&&held(LIVE);i++)await wait(50);
  assert.match(calls(),new RegExp('^rm -f '+LIVE+'-app '+LIVE+'-browser$','m'));
  assert.match(calls(),new RegExp('^network rm '+LIVE+'$','m'));
  assert.equal(held(LIVE),false);
});

test('a closed issue keeps a checkout with work that was never pushed',async()=>{
  const setup=({keep='',running='true',missing=[]}={})=>{
    const cleaned=[];
    const run=async(file,args)=>{
      const name=args.find(arg=>arg.startsWith('branch-valet-agent-'));
      if(missing.includes(name))throw failure('Error: No such container: '+name);
      if(args[0]==='container')return {stdout:running+'\n'};
      if(args.includes('cleanup'))cleaned.push(name);
      return {stdout:args.includes('check')&&name.endsWith(keep||'-')?'keep\n':''};
    };
    return {cleaned,go:jobs=>cleanClosedIssue('o/r',7,9,{run,github:async()=>JSON.stringify({headRefOid:'f'.repeat(40),commits:[]}),jobs:()=>jobs||[]})};
  };
  let it=setup();assert.equal(await it.go(),'removed');assert.equal(it.cleaned.length,providers.length);
  it=setup({keep:'codex'});assert.equal(await it.go(),'kept');assert.deepEqual(it.cleaned,[]);
  it=setup({running:'false'});assert.equal(await it.go(),'later');
  it=setup({missing:['branch-valet-agent-codex']});assert.equal(await it.go(),'removed');assert.equal(it.cleaned.length,providers.length-1);
  it=setup();
  const {repoKey}=await import('../src/task-output.mjs');
  assert.equal(await it.go([{container:'workspace:/workspace/'+repoKey('o/r')+'/issue-7-work'}]),'later');
});

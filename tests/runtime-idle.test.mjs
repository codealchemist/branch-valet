import test from 'node:test';
import assert from 'node:assert/strict';
import {background,blocker,describe} from '../src/runtime-idle.mjs';
import {chmodSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {createConsole} from '../src/pr-console.mjs';
import {dashboard as s,key,menuRows,footerLines} from '../src/dispatcher.mjs';

const codex='/home/agent/.codex/packages/app-server-daemon/releases/1.2.3-x/bin/codex';
test('only services that do no work on their own are ignored',()=>{
  assert.ok(background([codex,'app-server','--listen','unix://','--managed-daemon']));
  assert.ok(background([codex,'app-server','daemon','pid-update-loop']));
  assert.ok(background(['/usr/bin/python3','-I','/opt/dispatcher/blender-relay.py']));
  for(const args of [['codex'],['codex','exec','-'],[codex,'exec','--managed-daemon'],[codex,'app-server'],['bash'],['/usr/bin/python3','-I','/opt/dispatcher/blender-relay.py','x'],['']])
    assert.equal(background(args),false,args.join(' '));
});
test('leftover processes can be overruled, a task of an open console cannot',()=>{
  const exec=args=>args[0]==='exec'?JSON.stringify([{name:'ba\x1b[31msh',seconds:7300}]):'running\n';
  const jobs=[{pid:1,container:'branch-valet-agent-codex',label:'o/r PR #3 discussion'}];
  assert.deepEqual(blocker('codex',{jobs:[],exec}),{code:3,text:'codex container still has: ba31msh (2 h)'});
  assert.equal(blocker('codex',{jobs:[],exec,force:true}),null);
  assert.equal(blocker('codex',{jobs,live:()=>false,exec,force:true}),null,'its console is gone');
  for(const force of [false,true]){
    const found=blocker('codex',{jobs,live:()=>true,exec,force});
    assert.equal(found.code,1);assert.match(found.text,/PR #3 discussion/);
  }
  assert.equal(blocker('claude',{jobs,live:()=>true,exec:()=>'exited'}),null);
  assert.match(describe(Array.from({length:6},()=>({name:'node',seconds:5}))),/node \(under 1 min\) and 2 more$/);
});
test('force stop is a separate step and Esc returns to the container menu',()=>{
  s.issues=[];s.menuMode='container-mode';s.pendingAgent='agent:codex';
  s.forceStop={label:'Force stop',text:'codex container still has: bash (2 h)',run(){}};s.menuRow=0;s.menuIndexes=[0,0,0];
  assert.deepEqual(menuRows()[0].map(item=>item.label),['Back','Force stop'],'Enter goes back');
  key('\x1b');
  assert.equal(s.forceStop,null);assert.equal(s.menuMode,'container-mode');
  assert.ok(menuRows().flat().some(item=>item.label==='Stop containers'));
  assert.ok(footerLines().length);
  key('\x1b');
});
test('the PR console offers a force stop only for leftover processes',async()=>{
  const calls=[];let code=3;
  const app=createConsole({repo:'o/r',git:{list:async()=>[]},paint(){},status:async()=>({agent:'running',proxy:'running',auth:true}),
    manage:async(provider,action)=>{calls.push(action);if(action==='stop')throw Object.assign(Error('failed'),{code,stderr:'codex container still has: bash (2 h)\n'});}});
  await app.refresh();await app.poll();
  for(const k of ['a','2','2','y'])await app.key(k);
  assert.match(app.render(120,30),/still has: bash \(2 h\)\. Stop anyway\?/);
  await app.key('y');
  assert.deepEqual(calls,['stop','force-stop']);
  code=1;
  await app.key('2');await app.key('y');
  assert.doesNotMatch(app.render(120,30),/Stop anyway/);
  assert.deepEqual(calls,['stop','force-stop','stop']);
});
test('the runtime script stops only when idle or forced',t=>{
  const dir=mkdtempSync(join(tmpdir(),'idle-')),log=join(dir,'log');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'docker'),'#!/bin/sh\ncase "$1" in container) echo running;; exec) echo \'[{"name":"bash","seconds":9}]\';; stop) echo "$@" >> "'+log+'";; esac\n');
  chmodSync(join(dir,'docker'),0o755);
  const run=action=>spawnSync('sh',['tools/agent-sandbox/bin/agent-runtime.sh',action,'codex'],{encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,DISPATCH_STATE_DIR:dir}});
  const refused=run('stop');
  assert.equal(refused.status,3);assert.match(refused.stderr,/bash \(under 1 min\)/);
  assert.throws(()=>readFileSync(log),/ENOENT/);
  assert.equal(run('force-stop').status,0);
  assert.match(readFileSync(log,'utf8'),/stop --time 2 branch-valet-agent-codex branch-valet-proxy-codex/);
});

// Containers run until stopped. Images always look changed, so every start builds.
function fakeDocker(t){
  const dir=mkdtempSync(join(tmpdir(),'restart-')),file=name=>join(dir,name);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file('docker'),`#!/bin/sh
cd '${dir}'
case "$1 $2" in
  "container inspect") case "$*" in *State.Status*) for name; do :; done; if [ -e "stopped-$name" ]; then echo exited; else echo running; fi;; *.Mounts*) echo branch-valet-codex-auth;; *.Image*) echo same;; esac;;
  "image inspect") case "$*" in *.Id*) echo same;; esac;;
  "volume inspect") case "$3" in issue-dispatcher-*) exit 1;; esac;;
  exec*) case "$*" in *" node -e "*) if [ -e leftover ]; then echo '[{"name":"bash","seconds":9}]'; else echo '[]'; fi;; esac;;
  build*) echo build >> log; if [ -e broken ]; then echo 'build failed' >&2; exit 1; fi; if [ -e shell-opens ]; then touch leftover; fi;;
  stop*) echo "stop $4" >> log; if [ -e stuck ]; then exit 1; fi; touch "stopped-$4";;
  start*) echo "start $2" >> log; rm -f "stopped-$2";;
esac
`);
  chmodSync(file('docker'),0o755);
  return {dir,path:dir+':'+process.env.PATH,set:name=>writeFileSync(file(name),''),unset:name=>rmSync(file(name),{force:true}),
    log(){let text='';try{text=readFileSync(file('log'),'utf8');}catch{}rmSync(file('log'),{force:true});return text.trim().split('\n').filter(Boolean);}};
}
const stopped=['stop branch-valet-agent-codex','stop branch-valet-proxy-codex'];
test('restart builds first, then stops and starts both containers',t=>{
  const docker=fakeDocker(t);
  const run=action=>spawnSync('sh',['tools/agent-sandbox/bin/agent-runtime.sh',action,'codex'],{encoding:'utf8',env:{...process.env,PATH:docker.path,DISPATCH_STATE_DIR:docker.dir}});
  const done=run('restart'),log=docker.log();
  assert.equal(done.status,0,done.stderr);
  assert.deepEqual(log.slice(0,5),['build','build','build',...stopped]);
  assert.ok(log.lastIndexOf('start branch-valet-agent-codex')>4);assert.ok(log.lastIndexOf('start branch-valet-proxy-codex')>4);

  docker.set('broken');
  assert.notEqual(run('restart').status,0);
  assert.deepEqual(docker.log(),['build'],'a failed build stops nothing');
  docker.unset('broken');

  docker.set('shell-opens');
  assert.equal(run('restart').status,3,'something started during the build');
  assert.deepEqual(docker.log(),['build','build','build']);
  docker.unset('shell-opens');

  assert.equal(run('restart').status,3);
  assert.deepEqual(docker.log(),[],'leftover processes are found before the build');
  assert.equal(run('force-restart').status,0);
  assert.ok(docker.log().includes(stopped[0]));

  docker.unset('leftover');docker.set('stuck');
  assert.notEqual(run('restart').status,0,'a container that does not stop is not reported as restarted');
  assert.deepEqual(docker.log(),['build','build','build',stopped[0]]);
});
test('Restart containers asks about leftover processes and refuses during work',async t=>{
  const docker=fakeDocker(t),agent='agent:codex',before={path:process.env.PATH,state:process.env.DISPATCH_STATE_DIR};
  process.env.PATH=docker.path;process.env.DISPATCH_STATE_DIR=docker.dir;
  t.after(()=>{
    process.env.PATH=before.path;if(before.state===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before.state;
    s.runners.clear();s.containerStates={};s.menuMode='main';
  });
  const settle=async()=>{for(let i=0;s.containerOps.size&&i<400;i++)await wait(25);await wait(50);};
  const item=()=>menuRows()[0].find(item=>item.shortcut==='r');
  s.issues=[];s.autoDispatch=false;s.forceStop=null;s.menuMode='container-mode';s.pendingAgent=agent;s.menuRow=0;s.menuIndexes=[0,0,0];
  s.containerStates={[agent]:{agent:'exited',proxy:'exited'}};
  assert.equal(item().disabled,true,'nothing to restart');
  s.containerStates={'agent:claude':{agent:'exited',proxy:'exited'},[agent]:{agent:'running',proxy:'running'}};
  assert.equal(item().label,'Restart containers');assert.equal(item().disabled,false);
  s.runners.set(1,{issue:42,agent,kind:'work',status:'running'});
  assert.equal(item().disabled,true);key('r');
  assert.equal(s.containerOps.size,0);s.runners.clear();

  docker.set('leftover');key('r');
  assert.match(s.forceStop.text,/^Restart the containers of Codex\?/);assert.equal(s.containerOps.size,0,'it asks first');key('y');
  assert.equal(s.containerStates[agent].operation,'restarting');await settle();
  assert.match(s.forceStop.text,/still has: bash.* Restart anyway\?$/);assert.deepEqual(docker.log(),[]);
  assert.deepEqual(menuRows()[0].map(item=>item.label),['Back','Force restart']);
  key('y');await settle();
  assert.equal(s.forceStop,null);assert.ok(docker.log().includes(stopped[0]));
  assert.deepEqual([s.containerStates[agent].agent,s.containerStates[agent].proxy],['running','running']);
  // It reads the state once more before it says so.
  for(let i=0;!/restarted/.test(s.msg)&&i<200;i++)await wait(25);
  assert.match(s.msg,/codex containers restarted/);
});
test('the PR console confirms a restart and offers to force it',async()=>{
  const calls=[];
  const app=createConsole({repo:'o/r',git:{list:async()=>[]},paint(){},status:async()=>({agent:'running',proxy:'running',auth:true}),
    manage:async(provider,action)=>{calls.push(action);if(action==='restart')throw Object.assign(Error('failed'),{code:3,stderr:'codex container still has: bash (2 h)\n'});}});
  await app.refresh();await app.poll();
  await app.key('a');await app.key('2');await app.key('r');
  assert.deepEqual(calls,[]);
  assert.match(app.render(120,30),/Restart the containers of Codex\?/);
  await app.key('y');
  assert.match(app.render(120,30),/still has: bash \(2 h\)\. Restart anyway\?/);
  await app.key('y');
  assert.deepEqual(calls,['restart','force-restart']);
});

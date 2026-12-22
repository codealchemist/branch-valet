import test from 'node:test';
import assert from 'node:assert/strict';
import {background,blocker,describe} from '../src/runtime-idle.mjs';
import {chmodSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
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
  const jobs=[{pid:1,container:'issue-dispatcher-agent-codex',label:'o/r PR #3 discussion'}];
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
  s.forceStop='codex container still has: bash (2 h)';s.menuRow=0;s.menuIndexes=[0,0,0];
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
  for(const k of ['C','2','y'])await app.key(k);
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
  assert.match(readFileSync(log,'utf8'),/stop --time 2 issue-dispatcher-agent-codex issue-dispatcher-proxy-codex/);
});

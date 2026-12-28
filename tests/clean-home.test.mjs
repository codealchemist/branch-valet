import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const url=name=>new URL(name,import.meta.url).href;
const run=(code,env,...args)=>JSON.parse(execFileSync(process.execPath,[...args,'--input-type=module','-e',code],{encoding:'utf8',env:{...process.env,...env}}));

test('the personal settings of whoever runs the tests do not reach them',t=>{
  const home=mkdtempSync(join(tmpdir(),'personal-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  mkdirSync(join(home,'.branch-valet'));
  writeFileSync(join(home,'.branch-valet/config.json'),'{"resources":{"workers":{"agent":{"review":1,"development":1}}}}');
  const code=`const {settings}=await import('${url('../src/settings.mjs')}');const {homedir}=await import('node:os');
    console.log(JSON.stringify({agent:settings.resources.workers.agent,home:homedir()}));`;
  const env={HOME:home,DISPATCH_STATE_DIR:join(home,'.branch-valet')};
  assert.equal(run(code,env).agent.review,1,'read without the clean home');
  const clean=run(code,env,'--import',fileURLToPath(url('./clean-home.mjs')));
  assert.equal(clean.agent.review,2);assert.notEqual(clean.home,home);assert.equal(existsSync(clean.home),false,'removed at the end');
});

test('with a chosen data folder, nothing is written to the home folder',t=>{
  const dir=mkdtempSync(join(tmpdir(),'chosen-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const home=join(dir,'home'),state=join(dir,'state');mkdirSync(home);
  const code=`const {prLog}=await import('${url('../src/pr-log.mjs')}'),{workflow}=await import('${url('../src/workflow.mjs')}');
    prLog('o/r').record({number:7,headRefOid:'a'.repeat(40)},'claude','review','done');
    const record=workflow('o/r',7);record.save({history:[]});
    console.log(JSON.stringify({log:prLog('o/r').read(7).length,record:record.dir}));`;
  const chosen=run(code,{HOME:home,DISPATCH_STATE_DIR:state});
  assert.equal(chosen.log,1);assert.deepEqual(readdirSync(home),[]);
  assert.ok(existsSync(join(state,'pr-logs')));assert.equal(chosen.record.startsWith(state+'/'),true);
  // The default places stay as they were.
  const usual=run(code,{HOME:home,DISPATCH_STATE_DIR:''});
  assert.ok(existsSync(join(home,'.branch-valet/pr-logs')));assert.equal(usual.record.startsWith(join(home,'.branch-valet/verification/')),true);
});

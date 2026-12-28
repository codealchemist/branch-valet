import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {askShell,notFound} from '../src/new-terminal.mjs';
import {checks} from '../src/setup-checks.mjs';

const nvm='/Users/x/.nvm/versions/node/v26.15.1/bin/branch-valet';
test('with nvm, a new terminal on another version gets the exact fix',()=>{
  const found=notFound('branch-valet',nvm,{command:'',node:'22.1.0'},{node:'26.15.1'});
  assert.match(found.problem,/uses Node\.js 22\.1\.0, and this was installed for 26\.15\.1/);assert.match(found.fix,/nvm alias default 26\n/);
  assert.match(notFound('branch-valet',nvm,{command:'',node:''}).problem,/uses no Node\.js/);
  assert.match(notFound('branch-valet','/opt/x/bin/branch-valet',{command:'',node:'26.0.0'}).fix,/Add \/opt\/x\/bin to the PATH/);
  assert.match(notFound('branch-valet',nvm,{command:'/usr/local/bin/branch-valet',node:'26.0.0'}).problem,/another copy: \/usr\/local/);
  assert.equal(notFound('branch-valet',nvm,{command:nvm,node:'26.15.1'}),null);
  assert.equal(notFound('branch-valet',nvm,null),null,'a shell that does not answer is not a problem');
});

test('the shell answers as in a new terminal, without what this one added',async t=>{
  const home=mkdtempSync(join(tmpdir(),'shell-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const env={HOME:home,PATH:join(home,'bin')+':/usr/bin:/bin'},tool=join(home,'some-tool'),rc=text=>writeFileSync(join(home,'.bash_profile'),text);
  writeFileSync(tool,'#!/bin/sh\n');chmodSync(tool,0o755);
  rc('echo welcome\n');assert.equal((await askShell('some-tool',{shell:'/bin/bash',env})).command,'');
  rc('echo welcome\nPATH='+home+':$PATH\n');assert.equal((await askShell('some-tool',{shell:'/bin/bash',env})).command,tool);
  rc('sleep 20\n');assert.equal(await askShell('some-tool',{shell:'/bin/bash',env,wait:300}),null,'it never waits for long');
  assert.equal(await askShell('some-tool',{shell:'/no/shell',env}),null);assert.equal(await askShell('some-tool',{shell:''}),null);
});

test('the first-time screen warns about it and goes on',async()=>{
  const check=checks({command:nvm,terminal:async()=>({command:'',node:'22.1.0'})});
  const found=await check('node');assert.equal(found.state,'warning');assert.match(found.detail,/new terminals need: nvm alias default/);
  assert.equal((await checks({command:nvm,terminal:async()=>null})('node')).state,'ok');
});

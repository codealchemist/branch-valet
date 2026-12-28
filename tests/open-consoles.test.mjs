import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {nextKey,openConsole,openWarning} from '../src/open-consoles.mjs';

const folder=t=>{const dir=mkdtempSync(join(tmpdir(),'consoles-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};

test('a second Issues console on a repository is noticed, until the first one closes',async t=>{
  const dir=folder(t),open=(pid,repo,running=()=>true)=>openConsole({repo,folder:'/p'+pid,pid,dir,running,now:()=>0});
  const first=await open(1,'org/app');
  assert.deepEqual(first.others,[]);
  assert.deepEqual((await open(2,'org/other')).others,[],'another repository');
  const second=await open(3,'Org/App');
  assert.deepEqual(second.others.map(item=>item.folder),['/p1']);
  assert.match(openWarning(second.others),/already open on org\/app, for \/p1[\s\S]*Press y/);
  first.close();second.close();
  assert.deepEqual((await open(4,'org/app')).others,[]);
});

test('a console that crashed does not count, also when its number is used again',async t=>{
  const dir=folder(t);
  await openConsole({repo:'org/app',folder:'/a',pid:process.pid,dir});
  // This test process is alive, but it is no console.
  const {others}=await openConsole({repo:'org/app',folder:'/b',pid:1,dir});
  assert.deepEqual(others,[]);assert.deepEqual(readdirSync(dir),['1.json']);
  writeFileSync(join(dir,'7.json'),'{');
  assert.deepEqual((await openConsole({repo:'org/app',folder:'/c',pid:8,dir,running:()=>true})).others.map(item=>item.folder),['/b'],'a damaged file is left out');
});

test('one key answers, and the terminal goes back to normal',async()=>{
  const input=new EventEmitter(),raw=[];
  Object.assign(input,{setRawMode:on=>raw.push(on),setEncoding(){},resume(){},pause(){}});
  const answer=nextKey(input);input.emit('data','y');
  assert.equal(await answer,'y');assert.deepEqual(raw,[true,false]);
});

test('npm start opens the Issues console, and npm run logs reads a PR that is no longer listed',t=>{
  const {scripts}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url)));
  assert.equal(scripts.start,'node src/cli.mjs --dev');assert.equal(scripts.issues,'node src/cli.mjs --dev issues');
  const dir=folder(t),events=join(dir,'.branch-valet','pr-logs',createHash('sha256').update('org/app').digest('hex'));
  mkdirSync(events,{recursive:true});writeFileSync(join(events,'30.json'),'["newest","oldest"]');
  writeFileSync(join(dir,'gh'),'#!/bin/sh\necho org/app\n',{mode:0o755});
  const env={...process.env,HOME:dir,PATH:dir+':'+process.env.PATH},script=new URL('../src/pr-logs.mjs',import.meta.url).pathname;
  const run=number=>execFileSync(process.execPath,[script,dir,number],{env,encoding:'utf8'});
  assert.equal(run('30'),'newest\n\noldest\n');
  assert.match(run('31'),/No recorded events for PR #31 of org\/app/);
  assert.equal(spawnSync(process.execPath,[script,dir,'x'],{env}).status,2);
});

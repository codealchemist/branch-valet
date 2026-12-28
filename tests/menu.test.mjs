import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {TOOLS,menuLines,press,usable} from '../src/menu.mjs';
import {openFor} from '../src/open-consoles.mjs';

const down='\x1b[B',up='\x1b[A';
test('the menu starts on the Issues console, and only Enter or a letter opens',()=>{
  assert.deepEqual(TOOLS.map(tool=>tool.name),['Issues console','Dashboard','Duet connector','Release check']);
  for(const {script} of TOOLS)assert.ok(existsSync(fileURLToPath(new URL('../src/'+script,import.meta.url))));
  assert.deepEqual(press('\r',0,'o/game'),{selected:0,open:true});
  assert.equal(press(down,0,'o/game').selected,1);assert.ok(!press(down,0,'o/game').open);
  assert.equal(press(up,0,'o/game').selected,3);assert.equal(press(down,3,'o/game').selected,0);
  assert.deepEqual(press('D',0,'o/game'),{selected:1,open:true});assert.deepEqual(press('c',0,'o/game'),{selected:2,open:true});
  assert.ok(!press('x',0,'o/game').open);
  assert.equal(press('q',1).quit,true);assert.equal(press('\x03',1).quit,true);
});

test('without a repository, only the Issues console is unavailable',()=>{
  assert.equal(press('i',1,undefined).open,false);assert.equal(press('\r',0,undefined).open,false);assert.equal(press('d',0,undefined).open,true);
  assert.deepEqual(TOOLS.map(tool=>usable(tool)),[false,true,true,true]);
  assert.match(menuLines({selected:1,problem:'~/x is not inside a Git repository.'}).join('\n'),/Issues console .* · needs a GitHub repository[\s\S]*~\/x is not inside a Git repository/);
  assert.deepEqual(TOOLS.map(tool=>Boolean(tool.project)),[true,false,false,true]);
});

test('it says what is already open',async t=>{
  const text=menuLines({repo:'o/game',selected:0,open:['c']}).join('\n');
  assert.match(text,/BranchValet · o\/game/);assert.match(text,/Duet connector .* · already open/);assert.doesNotMatch(text,/Issues console .*already open/);
  const dir=mkdtempSync(join(tmpdir(),'menu-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'7.json'),JSON.stringify({repo:'o/r',folder:'/x/game'}));writeFileSync(join(dir,'8.json'),'{');
  assert.equal(await openFor('/x/game',{dir,running:async id=>id===7}),true);
  assert.equal(await openFor('/x/game',{dir,running:async()=>false}),false);assert.ok(existsSync(join(dir,'7.json')),'it only looks');
  assert.equal(await openFor('/x/other',{dir,running:async()=>true}),false);assert.equal(await openFor('/x/game',{dir:join(dir,'none')}),false);
});

test('the dashboard and the connector cannot be chosen again while they are open',()=>{
  const open=['i','d','c'],lines=menuLines({repo:'o/game',selected:0,open});
  assert.equal(press('d',0,'o/game',open).open,false);assert.equal(press('\r',2,'o/game',open).open,false);
  assert.equal(press('d',0,'o/game',['c']).open,true);assert.equal(press('c',0,'o/game',['d']).open,true);
  assert.equal(press('i',1,'o/game',open).open,true,'the Issues console asks by itself');
  assert.equal(lines.filter(line=>line.includes(' · already open')).length,3);
});

test('each needs a terminal',()=>{
  for(const script of ['cli.mjs','live-dashboard.mjs','install-check.mjs']){
    const {status,stderr}=spawnSync(process.execPath,[fileURLToPath(new URL('../src/'+script,import.meta.url))],{encoding:'utf8'});
    assert.equal(status,2);assert.match(stderr,/Interactive terminal required/);
  }
});

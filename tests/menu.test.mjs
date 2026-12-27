import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {TOOLS,argsFor,menuLines,press,usable} from '../src/menu.mjs';
import {openFor} from '../src/open-consoles.mjs';

const down='\x1b[B',up='\x1b[A';
test('the menu starts on the Issues console, and only Enter or a letter opens',()=>{
  assert.deepEqual(TOOLS.map(tool=>tool.name),['Issues console','Dashboard','Duet connector','Usage charts']);
  for(const {script} of TOOLS)assert.ok(existsSync(fileURLToPath(new URL('../src/'+script,import.meta.url))));
  assert.deepEqual(press('\r',0,'/game'),{selected:0,open:true});
  assert.equal(press(down,0,'/game').selected,1);assert.ok(!press(down,0,'/game').open);
  assert.equal(press(up,0,'/game').selected,3);assert.equal(press(down,3,'/game').selected,0);
  assert.deepEqual(press('D',0,'/game'),{selected:1,open:true});assert.deepEqual(press('c',0,'/game'),{selected:2,open:true});assert.deepEqual(press('u',0,'/game'),{selected:3,open:true});
  assert.ok(!press('x',0,'/game').open);
  assert.equal(press('q',1).quit,true);assert.equal(press('\x03',1).quit,true);
});

test('without a project folder, only the Issues console is unavailable',()=>{
  assert.equal(press('i',1,undefined).open,false);assert.equal(press('\r',0,undefined).open,false);assert.equal(press('d',0,undefined).open,true);
  assert.deepEqual(TOOLS.map(tool=>usable(tool)),[false,true,true,true]);
  assert.match(menuLines({selected:1}).join('\n'),/Issues console .* · needs a project folder[\s\S]*npm start -- <project-folder>/);
  assert.deepEqual(TOOLS.map(tool=>argsFor(tool,['/game'])),[['/game'],[],[],[]]);
});

test('it says what is already open',async t=>{
  const text=menuLines({folder:'/x/game',selected:0,open:['c']}).join('\n');
  assert.match(text,/BranchValet · game/);assert.match(text,/Duet connector .* · already open/);assert.doesNotMatch(text,/Issues console .*already open/);
  const dir=mkdtempSync(join(tmpdir(),'menu-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'7.json'),JSON.stringify({repo:'o/r',folder:'/x/game'}));writeFileSync(join(dir,'8.json'),'{');
  assert.equal(await openFor('/x/game',{dir,running:async id=>id===7}),true);
  assert.equal(await openFor('/x/game',{dir,running:async()=>false}),false);assert.ok(existsSync(join(dir,'7.json')),'it only looks');
  assert.equal(await openFor('/x/other',{dir,running:async()=>true}),false);assert.equal(await openFor('/x/game',{dir:join(dir,'none')}),false);
});

test('the dashboard and the connector cannot be chosen again while they are open',()=>{
  const open=['i','d','c'],lines=menuLines({folder:'/x/game',selected:0,open});
  assert.equal(press('d',0,'/game',open).open,false);assert.equal(press('\r',2,'/game',open).open,false);
  assert.equal(press('d',0,'/game',['c']).open,true);assert.equal(press('c',0,'/game',['d']).open,true);
  assert.equal(press('i',1,'/game',open).open,true,'the Issues console asks by itself');
  assert.equal(lines.filter(line=>line.includes(' · already open')).length,3);
});

test('both need a terminal',()=>{
  for(const script of ['menu.mjs','live-dashboard.mjs']){
    const {status,stderr}=spawnSync(process.execPath,[fileURLToPath(new URL('../src/'+script,import.meta.url))],{encoding:'utf8'});
    assert.equal(status,2);assert.match(stderr,/Interactive terminal required/);
  }
});

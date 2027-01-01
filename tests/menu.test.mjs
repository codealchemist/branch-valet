import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import stringWidth from 'string-width';
import {fileURLToPath} from 'node:url';
import {TOOLS,menuLines,press,usable} from '../src/menu.mjs';
import {saveAgents} from '../src/settings.mjs';
import {openFor} from '../src/open-consoles.mjs';

const down='\x1b[B',up='\x1b[A';
test('the menu starts on the Issues console, and only Enter or a letter opens',()=>{
  assert.deepEqual(TOOLS.map(tool=>tool.name),['Issues console','Dashboard','Duet connector','Release check','Docker runner','Setup']);
  for(const {script} of TOOLS.filter(tool=>!tool.setup))assert.ok(existsSync(fileURLToPath(new URL('../src/'+script,import.meta.url))));
  assert.deepEqual(press('\r',0,'o/game'),{selected:0,open:true});
  assert.equal(press(down,0,'o/game').selected,1);assert.ok(!press(down,0,'o/game').open);
  assert.equal(press(up,0,'o/game').selected,5);assert.equal(press(down,5,'o/game').selected,0);
  assert.deepEqual(press('D',0,'o/game'),{selected:1,open:true});assert.deepEqual(press('c',0,'o/game'),{selected:2,open:true});
  assert.ok(!press('x',0,'o/game').open);
  assert.equal(press('q',1).quit,true);assert.equal(press('\x03',1).quit,true);
});

test('without a repository, what works on one is unavailable',()=>{
  assert.equal(press('i',1,undefined).open,false);assert.equal(press('\r',0,undefined).open,false);assert.equal(press('d',0,undefined).open,true);
  assert.deepEqual(TOOLS.map(tool=>usable(tool)),[false,true,true,false,false,true]);assert.equal(press('s',0,'').open,true);
  assert.match(menuLines({selected:1,problem:'~/x is not inside a Git repository.'}).join('\n'),/Issues console .* · needs a GitHub repository[\s\S]*~\/x is not inside a Git repository/);
  assert.deepEqual(TOOLS.map(tool=>Boolean(tool.project)),[true,false,false,true,true,false]);
});

test('the detail follows the selection, and gives way in a small terminal',()=>{
  const show=(selected,width,height)=>menuLines({repo:'o/game',selected,width,height}),text=(...args)=>show(...args).join('\n').replace(/\n *│ /g,' ');
  assert.match(text(3,100,30),/add it to this project[^]*protects the releases of this project[^]*pull request with two files/);
  assert.doesNotMatch(text(1,100,30),/protects the releases/);assert.match(text(1,100,30),/every repository that you use[^]*waits for you, the running jobs/);
  assert.match(text(3,80,18),/protects the releases/);assert.doesNotMatch(text(3,80,14),/two files/);
  for(const width of [40,60,80,120])for(let height=8;height<40;height++){
    const sizes=TOOLS.map((_,i)=>show(i,width,height).length);
    assert.ok(sizes[0]<=height,width+'x'+height+': '+sizes[0]);assert.equal(new Set(sizes).size,1,'nothing moves');
    for(const line of show(3,width,height))assert.ok(stringWidth(line)<=width,line);
  }
});

test('it says what is already open',async t=>{
  const text=menuLines({repo:'o/game',selected:0,open:['c']}).join('\n');
  assert.match(text,/BranchValet v\d+\.\d+\.\d+ · o\/game/);assert.match(text,/Duet connector .* · already open/);assert.doesNotMatch(text,/Issues console .*already open/);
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

test('the menu names the agents that you chose, also after Setup changes them',t=>{
  const dir=mkdtempSync(join(tmpdir(),'menu-')),before=process.env.DISPATCH_STATE_DIR,text=repo=>menuLines({repo,selected:0,width:200,height:40}).join('\n').replace(/\n *\x1b\S*│\S* /g,' ');
  process.env.DISPATCH_STATE_DIR=dir;t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;rmSync(dir,{recursive:true,force:true});});
  saveAgents(['codex']);assert.match(text('o/game'),/hand issues to Codex,/);
  saveAgents(['claude'],'o/game');assert.match(text('o/game'),/hand issues to Claude,/);assert.match(text('o/other'),/hand issues to Codex,/);
});

test('each needs a terminal',()=>{
  for(const script of ['cli.mjs','live-dashboard.mjs','install-check.mjs','install-live-test.mjs','live-test-cli.mjs']){
    const {status,stderr}=spawnSync(process.execPath,[fileURLToPath(new URL('../src/'+script,import.meta.url))],{encoding:'utf8'});
    assert.equal(status,2);assert.match(stderr,/Interactive terminal required/);
  }
});

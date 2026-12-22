import test from 'node:test';
import assert from 'node:assert/strict';
import {screen} from '../src/dashboard.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {approvalView} from '../src/review-screen.mjs';
import {withWheel} from '../src/wheel.mjs';

const up='\x1b[<64;10;20M',down='\x1b[<65;10;20M';

test('wheel events scroll, keys pass through and clicks are ignored',()=>{
  const keys=[],lines=[],input=withWheel(k=>keys.push(k),n=>lines.push(n));
  input(down+down);input(up);input('j');input('\x1b');input('\x1b[A');
  assert.deepEqual([keys.splice(0),lines.splice(0)],[['j','\x1b','\x1b[A'],[6,-3]]);
  input('\x1b[<0;5;5M\x1b[<0;5;5m\x1b[<66;5;5M\x1b[<67;5;5M');
  assert.deepEqual([keys,lines],[[],[]],'clicks and sideways scrolling');
  input('\x1b[<69;10;20Mq');
  assert.deepEqual([keys.splice(0),lines.splice(0)],[['q'],[3]],'with Shift held, followed by a key');
  input(down+'\x1b[<65;1');input('0;20M');
  assert.deepEqual([keys,lines],[[],[3,3]],'an event cut in two');
});

test('wheel reporting is switched only when it changes',()=>{
  const out=[],terminal=screen(text=>out.push(text));
  for(const on of [false,true,true,false,false])terminal.wheel(on);
  assert.deepEqual(out,['\x1b[?1000h\x1b[?1006h','\x1b[?1006l\x1b[?1000l']);
});

test('the wheel scrolls the diff of a security decision, not its file list',async()=>{
  let data={provider:'codex',held:true,pending:{id:'wheel',kind:'security',sha:'abcdef1234',base:'base5678',
    items:['a/src/a.ts b/src/a.ts execSync(command)','a/src/b.ts b/src/b.ts execSync(command)']}};
  const view=approvalView({read:()=>structuredClone(data),save:value=>{data=value;}},{target:'PR #1',paint(){},
    loadDiff:async path=>'diff --git a/'+path+' b/'+path+'\n@@ -0,0 +1,80 @@\n'+Array.from({length:80},(_,i)=>'+line '+i).join('\n')});
  view.render(90,30);await new Promise(resolve=>setTimeout(resolve,5));
  const frame=()=>view.render(90,30).replace(/\x1b\[[0-9;]*m/g,'');
  assert.match(frame(),/· 1–\d+ of/);
  view.wheel(6);
  assert.match(frame(),/> ○ decide +src\/a\.ts/);assert.match(frame(),/· 7–\d+ of/);
});

test('the wheel scrolls a diff but leaves the PR list alone',async()=>{
  const pr={number:1,title:'x',state:'OPEN',repo:'o/r',labels:[],owners:['codex'],headRefOid:'h',baseRefOid:'b',
    reviews:[],reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[]};
  const diff='diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -0,0 +1,80 @@\n'+Array.from({length:80},(_,i)=>'+line '+i).join('\n');
  const app=createConsole({repo:'o/r',paint(){},git:{list:async()=>[pr],view:async()=>pr,diff:async()=>diff}});
  await app.refresh();
  app.wheel(3);assert.deepEqual([app.scrolls(),app.s.scroll],[false,0]);
  await app.key('d');
  assert.equal(app.scrolls(),true);
  app.wheel(3);app.render(100,24);assert.equal(app.s.scroll,3);
  app.wheel(-9);assert.equal(app.s.scroll,0);
  app.wheel(9999);app.render(100,24);assert.ok(app.s.scroll<90,'stops at the end');
  app.key('\x1b');
  app.s.menus.push({title:'Changed files',items:[],files:{paths:['a.js','b.js'],index:0,request:0,diff,load:async()=>diff}});
  app.s.scroll=0;app.wheel(6);app.render(100,24);
  assert.deepEqual([app.s.scroll,app.s.menus[0].files.index],[6,0],'scrolls the diff, keeps the file');
});

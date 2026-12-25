import test from 'node:test';
import assert from 'node:assert/strict';
import {screen} from '../src/dashboard.mjs';
import {dashboard as s,key,wheel} from '../src/dispatcher.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {approvalView} from '../src/review-screen.mjs';
import {withWheel} from '../src/wheel.mjs';

const up='\x1b[<64;10;20M',down='\x1b[<65;10;20M';

test('the wheel says which row the pointer is on, and a cut event is never an Esc',async()=>{
  const keys=[],turns=[],input=withWheel(k=>keys.push(k),(...turn)=>turns.push(turn));
  input('\x1b[<65;10;7M');assert.deepEqual(turns.splice(0),[[3,7]]);
  for(const cut of ['\x1b','\x1b[','\x1b[<65;1']){input(down+cut);input('\x1b[<65;1;9M'.slice(cut.length));}
  assert.deepEqual([keys,turns.splice(0)],[[],[[3,20],[3,9],[3,20],[3,9],[3,20],[3,9]]]);
  input(down+'\x1b');assert.deepEqual(keys,[]);
  await pause(80);assert.deepEqual(keys,['\x1b'],'a real Esc arrives a moment later');
});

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

const pull=number=>({number,title:'x',state:'OPEN',repo:'o/r',labels:[],owners:['codex'],headRefOid:'h',baseRefOid:'b',body:Array.from({length:80},(_,i)=>'- point '+i).join('\n'),
  reviews:[],reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[]});
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('the wheel moves along the PR list or scrolls the details, by where the pointer is',async()=>{
  const prs=[1,2,3,4,5,6].map(pull),read=[];
  const app=createConsole({repo:'o/r',paint(){},git:{list:async()=>prs,view:async number=>{read.push(number);return prs[number-1];}}});
  await app.refresh();app.render(100,30);read.length=0;
  const at=()=>[app.s.index,app.s.scroll];
  app.wheel(6,app.s.paneTop+3);assert.deepEqual(at(),[0,6]);
  app.wheel(3,app.s.paneTop);app.wheel(3,app.s.paneTop);assert.deepEqual(at(),[2,0]);
  assert.deepEqual(read,[],'PRs that pass by are not read');
  await pause(200);assert.deepEqual([read,app.s.details?.number],[[3],3]);
  app.wheel(300,app.s.paneTop);assert.equal(app.s.index,5);
  app.wheel(3,app.s.paneTop);assert.equal(app.s.index,5,'stops at the end');
  app.key('m');app.wheel(-3,1);assert.equal(app.s.index,5,'an open menu keeps its PR');
  await pause(200);
});

test('the wheel moves along the issues or scrolls the pane below',async t=>{
  t.after(()=>{s.issues=[];s.sel=0;s.detailScroll=0;s.jobsView=s.flow=s.reading=false;s.detailCache.clear();});
  s.issues=[1,2,3,4,5].map(number=>({number,title:'Issue '+number,labels:[],updatedAt:'u'}));
  for(const q of s.issues)s.detailCache.set(q.number,{...q,body:''});
  s.sel=0;s.detailScroll=0;s.paneTop=10;s.panePage=8;
  const at=()=>[s.sel,s.detailScroll];
  wheel(6,11);assert.deepEqual(at(),[0,6]);
  wheel(6,10);assert.deepEqual(at(),[2,0],'another issue starts at the top');
  key('f');wheel(9,20);assert.deepEqual(at(),[2,9],'the flow scrolls too');
  key('J');wheel(3,2);assert.deepEqual(at(),[2,3],'the shared jobs are not about an issue');
  key('\x1b[B');assert.deepEqual(at(),[2,4]);
});

test('z moves the arrows into the pane below the issues and Esc or z takes them back',t=>{
  t.after(()=>{s.issues=[];s.sel=0;s.detailScroll=0;s.flow=s.reading=false;s.detailCache.clear();});
  s.issues=[1,2,3].map(number=>({number,title:'Issue '+number,labels:[],updatedAt:'u'}));
  for(const q of s.issues)s.detailCache.set(q.number,{...q,body:''});
  s.sel=0;s.detailScroll=0;s.panePage=8;
  const at=()=>[s.sel,s.detailScroll];
  key('f');key('\x1b[B');assert.deepEqual(at(),[1,0]);
  key('z');key('\x1b[B\x1b[B');assert.deepEqual(at(),[1,2],'repeated arrows arrive together');
  key(' ');assert.deepEqual(at(),[1,10]);
  key('\x1b[A');key('\x1b[5~');assert.deepEqual(at(),[1,1]);
  key('\x1b[F');assert.equal(s.detailScroll,Infinity);key('\x1b[H');assert.equal(s.detailScroll,0);
  key('z');assert.deepEqual([s.reading,s.flow],[false,true],'the flow stays open');
  key('\x1b[B');assert.deepEqual(at(),[2,0]);
  key('\x1b[6~');assert.deepEqual(at(),[2,8],'PgDn works without z');
  key('z');assert.equal(s.reading,true);key('z');assert.equal(s.reading,false);
  key('z');key('\x1b');assert.deepEqual([s.reading,s.flow],[false,false],'Esc closes the flow at once');
});

test('z moves the arrows into the details of a PR, and another PR starts at the top',async()=>{
  const prs=[1,2,3].map(pull),app=createConsole({repo:'o/r',paint(){},git:{list:async()=>prs,view:async number=>prs[number-1]}});
  await app.refresh();
  const frame=()=>app.render(100,30).replace(/\x1b\[[0-9;]*m/g,''),at=()=>[app.s.index,app.s.scroll];
  assert.match(frame(),/─ PR details · 1–\d+ of \d+ ─/);
  app.key('z');app.key('\x1b[B\x1b[B');assert.deepEqual(at(),[0,2]);
  assert.match(frame(),/PR details · 3–\d+ of[\s\S]*z\/Esc choose PR/);
  app.key(' ');assert.ok(app.s.scroll>10);app.key('\x1b[H');assert.equal(app.s.scroll,0);
  app.key('\x1b');app.key('j');assert.deepEqual(at(),[1,0]);
  app.key('z');app.wheel(3,app.s.paneTop);assert.deepEqual([app.s.index,app.s.reading],[2,false],'the wheel over the list chooses');
  await pause(200);
});

test('the wheel scrolls a diff',async()=>{
  const pr=pull(1);
  const diff='diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -0,0 +1,80 @@\n'+Array.from({length:80},(_,i)=>'+line '+i).join('\n');
  const app=createConsole({repo:'o/r',paint(){},git:{list:async()=>[pr],view:async()=>pr,diff:async()=>diff}});
  await app.refresh();
  await app.key('d');
  app.wheel(3);app.render(100,24);assert.equal(app.s.scroll,3);
  app.wheel(-9);assert.equal(app.s.scroll,0);
  app.wheel(9999);app.render(100,24);assert.ok(app.s.scroll<90,'stops at the end');
  app.key('\x1b');
  app.s.menus.push({title:'Changed files',items:[],files:{paths:['a.js','b.js'],index:0,request:0,diff,load:async()=>diff}});
  app.s.scroll=0;app.wheel(6);app.render(100,24);
  assert.deepEqual([app.s.scroll,app.s.menus[0].files.index],[6,0],'scrolls the diff, keeps the file');
});

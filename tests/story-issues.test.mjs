import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readStories} from '../src/bmad-stories.mjs';
import {consolePart} from '../src/bridge-state.mjs';
import {offer,parseRequest,requestLine} from '../src/duet-actions.mjs';
import {offered} from '../src/duet-tools.mjs';
import {readStoryIssues,storyConsole,storyRows} from '../src/story-issues.mjs';
import {createStoriesView} from '../src/stories-view.mjs';

const plain=text=>text.replace(/\x1b\[[0-9;]*[A-Za-z]/g,'');
const EPICS='## Epic 2: Video\n### Story 2.1: Draw it\nA\n### Story 2.2: Render it\nB\n### Story 2.3: Show it\nC\n## Epic 3: Balance\n### Story 3.1: Tune it\nD\n### Story 3.2: Later\nE\n';
const file=(number,title,status='ready-for-dev',text='As a player, I want it.',more='Change: feature\n')=>({path:'out/'+number.replace('.','-')+'-x.md',text:'# Story '+number+': '+title+'\n\nStatus: '+status+'\n'+more+'\n## Story\n\n'+text+'\n'});
const FILES=()=>[file('2.1','Draw it'),file('2.2','Render it'),file('2.3','Show it'),file('3.1','Tune it')];
// A GitHub that only exists here. fail() can throw before or after an issue is created.
function world({files=FILES(),check=async()=>({items:[],problems:[]}),before=()=>{},after=()=>{}}={}){
  const github={issues:[],files,commit:'a'.repeat(40),calls:0};
  const add=issue=>{const number=github.issues.length+10,item={number,html_url:'https://github.com/o/r/issues/'+number,state:'open',author_association:'OWNER',labels:[],...issue};github.issues.push(item);return item;};
  const ask=async path=>{github.calls++;const page=Number(/&page=(\d+)/.exec(path)[1]);return structuredClone(github.issues.slice((page-1)*100,page*100));};
  const plan=async()=>({commit:github.commit,plan:{},...readStories({epics:[{path:'docs/epics.md',text:EPICS}],files:github.files})});
  const create=async({title,body,labels})=>{before(title);const item=add({title,body,labels:labels.map(name=>({name}))});after(title);return {number:item.number,url:item.html_url};};
  const open=()=>storyConsole({repo:'o/r',ask,plan,check,create});
  return {github,add,open,app:open()};
}
const state=app=>Object.fromEntries(app.rows().map(row=>[row.number,row.state]));

test('stories become issues once, in order, and only the next of each epic can start',async()=>{
  const {github,open,app}=world();
  await app.refresh();
  assert.deepEqual(state(app),{'2.1':'ready','2.2':'waiting','2.3':'waiting','3.1':'ready','3.2':'detail'});
  assert.deepEqual(app.next().map(row=>row.number),['2.1','3.1']);
  assert.match(app.said(await app.publish(['3.1','2.2','2.1'])),/^Created #10 \(story 2\.1\), #11 \(story 2\.2\), #12 \(story 3\.1\)\.$/);
  assert.deepEqual(github.issues.map(item=>[item.title,item.labels.map(label=>label.name).join()]),[['Draw it','status:ready,type:feature'],['Render it','type:feature'],['Tune it','status:ready,type:feature']]);
  assert.match(github.issues[1].body,/^<!-- branch-valet:story v1 story=2\.2 [^\n]+ -->\n> Generated from \[story 2\.2\][\s\S]*\n\nDepends on #10\n$/);
  assert.doesNotMatch(github.issues[0].body,/Depends on|Status:|Change:/);
  // Another run, also on another computer, finds them.
  const other=open();await other.refresh();
  assert.equal(state(other)['2.1'],'published');assert.deepEqual(other.next(),[]);
  await assert.rejects(other.publish(['2.1']),/already has issue #10/);
  assert.equal(github.issues.length,3);
});

test('an interrupted run is continued without duplicates',async()=>{
  let cut=true;
  const {github,open,app}=world({after:title=>{if(cut&&title==='Render it')throw Error('connection lost');}});
  await assert.rejects(app.publish(['2.1','2.2','3.1']),/Created #10 \(story 2\.1\), then stopped: connection lost/);
  assert.equal(github.issues.length,2,'GitHub has the second one, although no answer came');
  cut=false;const again=open();await again.refresh();
  assert.deepEqual(state(again),{'2.1':'published','2.2':'published','2.3':'waiting','3.1':'ready','3.2':'detail'});
  await again.publish(['2.3','3.1']);
  assert.deepEqual(github.issues.map(item=>item.title),['Draw it','Render it','Show it','Tune it']);
});

test('nothing is created if one of them cannot be, or changed since it was confirmed',async()=>{
  const {github,app}=world();await app.refresh();
  await assert.rejects(app.publish(['2.1','3.2']),/3\.2 cannot be published: BMAD still has to write/);
  await assert.rejects(app.publish(['2.1','2.3']),/2\.3 cannot be published yet\. Story 2\.2 comes first/);
  await assert.rejects(app.publish(['9.9']),/not in the default branch/);
  const marks=Object.fromEntries(app.rows().map(row=>[row.number,row.mark]));
  github.commit='b'.repeat(40);
  github.files=[file('2.1','Draw it','ready-for-dev','Another text.'),...FILES().slice(1)];
  await assert.rejects(app.publish(['2.1'],marks),/2\.1 changed meanwhile/);
  assert.equal(github.issues.length,0);
  await app.publish(['3.1'],marks);assert.equal(github.issues.length,1,'another commit with the same text is fine');
});

test('only people with a role link an issue to a story, and copies are shown',async()=>{
  const {github,add,app}=world(),body='<!-- branch-valet:story v1 story=2.1 path=x.md commit='+'a'.repeat(40)+' -->\nText';
  add({author_association:'NONE',title:'x',body});add({title:'x',body:'See:\n'+body});add({title:'x',body,pull_request:{}});add({title:'x',body:null});
  await app.refresh();assert.equal(state(app)['2.1'],'ready');
  add({title:'x',body});add({title:'x',body,state:'closed'});await app.refresh();
  assert.equal(state(app)['2.1'],'check');assert.match(app.rows()[0].why,/several issues: #14, #15/);
  for(let i=0;i<120;i++)add({title:'n'+i,body:''});
  add({title:'x',body:body.replace('2.1','3.1')});github.calls=0;
  assert.equal((await readStoryIssues('o/r',async path=>{github.calls++;const page=Number(/&page=(\d+)/.exec(path)[1]);return github.issues.slice((page-1)*100,page*100);})).at(-1).story,'3.1');
  assert.equal(github.calls,2);
});

test('an issue that no longer matches its story, and the next one, are shown',async()=>{
  const {github,app}=world();await app.publish(['2.1','2.2']);
  const row=number=>app.rows().find(item=>item.number===number);
  github.commit='c'.repeat(40);for(const item of github.issues)item.body=item.body.replaceAll('\n','\r\n');
  await app.refresh();assert.deepEqual([row('2.1').changed,row('2.2').changed,row('2.2').next],[false,false,false]);
  github.files=[file('2.1','Draw it','done'),...FILES().slice(1)];github.issues[0].state='closed';
  await app.refresh();assert.equal(row('2.1').state,'done');assert.equal(row('2.2').next,true);assert.equal(row('2.2').changed,false);
  github.issues[1].body+='\nEdited';await app.refresh();assert.equal(row('2.2').changed,true);
});

test('private data holds back its issue and the ones after it, until you accept it',async()=>{
  const finding={key:'k1',type:'email',title:'Email',path:'Issue text',line:3,count:1,preview:'a…'},asked=[];
  const {github,app}=world({check:async({texts,cleared})=>{asked.push(cleared);return {items:texts[0].text==='Draw it'&&!cleared.includes('k1')?[finding]:[],problems:[]};}});
  const result=await app.publish(['2.1','2.2','3.1']);
  assert.deepEqual([result.made.length,result.held,result.later],[1,['2.1'],['2.2']]);
  assert.match(app.said(result),/Created #10 \(story 3\.1\)\. 1 story held back for private data: 2\.1\. Press U.*earlier story has no issue: 2\.2/);
  assert.ok(app.held.has('2.1'));assert.deepEqual(app.next(),[]);
  app.accept('2.1',['k1']);await app.publish(['2.1','2.2']);
  assert.deepEqual(github.issues.map(item=>item.title),['Tune it','Draw it','Render it']);
});

test('the view lists, selects, asks first and creates',async()=>{
  const {github,app}=world(),went=[],view=createStoriesView({repo:'o/r',app,go:where=>went.push(where),open:url=>went.push(url),
    header:()=>({jobs:[],tabs:{active:'stories',items:[['issues','Issues'],['pulls','Pull requests'],['releases','Releases'],['stories','Stories']]}})});
  const frame=(width=120,height=40)=>plain(view.render(width,height));
  assert.match(frame(),/Reading the stories/);await view.refresh();
  assert.match(frame(),/‹\[4\] Stories›[\s\S]*Epic 2: Video\n[^\n]*2\.1 +Draw it +Ready +—[\s\S]*2\.2 +Render it +Ready, waits for 2\.1[\s\S]*3\.2 +Later +Needs detail/);
  assert.match(frame(),/1 2 3 4 views/);assert.match(frame(),/Labels: status:ready, type:feature[\s\S]*Generated from/);assert.doesNotMatch(frame(),/<!--/);
  view.key(' ');view.key(' ');assert.match(frame(),/2 selected[\s\S]*✓ +2\.1[\s\S]*\[p\] Create 2 issues/);
  view.key('p');assert.match(frame(),/This creates on GitHub:[\s\S]*2\.1 +Draw it\n +Labels: status:ready, type:feature\n[\s\S]*2\.2 +Render it\n +Labels: type:feature\. No status:ready, because story 2\.1 comes first[\s\S]*Auto Send is off/);
  assert.equal(github.issues.length,0);view.key('\x1b');view.key('p');
  await view.key('y');assert.equal(github.issues.length,2);
  assert.match(frame(),/2\.1 +Draw it +Issue: ready +#10[\s\S]*2\.2 +Render it +Issue waits for 2\.1 +#11[\s\S]*Created #10/);
  view.key('\x1b[B');view.key('\x1b[B');assert.match(frame(),/Needs detail[\s\S]*\[Space\] Select · not now/);
  view.key('p');assert.equal(view.s.asking,null);assert.match(view.s.message,/BMAD still has to write/);
  view.key('2');for(let i=0;i<9;i++)view.key('\x1b[A');view.key('o');assert.deepEqual(went,['2','https://github.com/o/r/issues/10']);
  for(const [width,height] of [[40,12],[60,20],[200,60]]){const lines=frame(width,height).split('\n');assert.equal(lines.length,height);assert.ok(lines.every(line=>line.length<=width||line.startsWith('Poll ')),width+'');}
});

test('a story without a type asks for it, and the choice becomes its label',async()=>{
  const files=[file('2.1','Draw it','ready-for-dev','A','Release: patch\n'),file('2.2','Render it','ready-for-dev','B','Change: docs\n'),file('2.3','Show it','ready-for-dev','C','')];
  const {github,app}=world({files}),view=createStoriesView({repo:'o/r',app});
  await view.refresh();
  await assert.rejects(app.publish(['2.1']),/2\.1 does not say its type of change/);assert.equal(github.issues.length,0);
  for(let i=0;i<3;i++)view.key(' ');
  view.key('p');assert.equal(view.s.asking,null);
  assert.match(plain(view.render(120,40)),/What type of change is story 2\.1\?|\[1\] Feature[\s\S]*\[5\] Chore/);
  view.key('\x1b');assert.equal(view.s.choosing,null);
  view.key('p');view.key('3');assert.match(plain(view.render(120,40)),/type of change is story 2\.3/,'2.2 says its own');
  view.key('2');assert.match(plain(view.render(120,40)),/Labels: status:ready, type:refactor, release:patch[\s\S]*Labels: type:docs\. No[\s\S]*Labels: type:fix\. No/);
  await view.key('y');
  assert.deepEqual(github.issues.map(item=>item.labels.map(label=>label.name).join()),['status:ready,type:refactor,release:patch','type:docs','type:fix']);
});

test('a decision on private data in the view creates the issue, or leaves the story to correct',async()=>{
  const finding={key:'k1',type:'email',title:'Email',path:'Issue text',line:3,count:1,preview:'a…'};
  for(const [yes,made] of [[true,1],[false,0]]){
    const {github,app}=world({check:async({cleared})=>({items:cleared.includes('k1')?[]:[finding],problems:[]})}),view=createStoriesView({repo:'o/r',app});
    await view.refresh();view.key('p');await view.key('y');
    assert.match(plain(view.render(120,40)),/Private data to decide[\s\S]*\[U\] Decide private data/);
    const {store}=app.held.get('2.1');view.key('U');assert.match(plain(view.render(120,40)),/issue of story 2\.1/);
    const {decide}=await import('../src/approvals.mjs');
    // The keys of the decision screen have their own tests.
    decide(store,store.read().pending.id,new Set(yes?[0]:[]),yes?'':'no');view.s.privacy.view={key:()=>'saved',render:()=>''};
    await view.key('x');
    assert.equal(github.issues.length,made);assert.equal(app.held.size,0);assert.match(view.s.message,yes?/Created #10/:/Correct story 2\.1 in out\/2-1-x\.md/);
  }
});

test('Duet publishes with the button, and only what it saw',()=>{
  const line='Do publish on story 2.1 of o/r, seen ready.';
  assert.deepEqual(parseRequest(line),{name:'publish',agent:undefined,on:'story',number:'2.1',repo:'o/r',seen:'ready'});
  assert.equal(requestLine({name:'publish',on:'story',number:'2.1',repo:'o/r'},'ready'),line);
  assert.equal(parseRequest('Do publish on issue 2.1 of o/r, seen ready.'),undefined);
  assert.equal(parseRequest('Do resume on issue 12 of o/r, seen failed.').number,12);
  const make=mark=>offer('o/r',{action:'publish',on:'story',number:'2.1',state:[mark],run(){}});
  assert.ok(make('a').button);assert.notEqual(make('a').line,make('b').line);
  assert.match(offer('o/r',{action:'publish-stories',stories:2,run(){}}).line,/issues of 2 stories of o\/r/);
  const part=consolePart({console:'issues',repo:'o/r',stories:[{number:'2.1',state:'ready',title:'Secret'},{number:'2.2',state:'published',issue:{number:7}}]});
  assert.deepEqual(part.stories,[{type:'none',number:'2.1',state:'ready'},{type:'none',number:'2.2',state:'published',issue:7,url:'https://github.com/o/r/issues/7'}]);
  assert.equal(consolePart({console:'issues',repo:'o/r'}).stories,undefined);
  const {run,...item}=make('a');
  assert.equal(offered({consoles:[{...part,heartbeat:new Date().toISOString(),actions:[item]}]}).find(found=>found.name==='publish').number,'2.1');
});

test('the console shows the stories only when the project plans with BMAD',async t=>{
  const {dashboard:s,duetActions,footerLines,key}=await import('../src/dispatcher.mjs'),{settings}=await import('../src/settings.mjs');
  const dir=fs.mkdtempSync(join(tmpdir(),'stories-')),path=process.env.PATH,state=process.env.DISPATCH_STATE_DIR,before=settings.planning;
  fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\necho "[]"\n',{mode:0o755});fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});fs.writeFileSync(join(dir,'git'),'#!/bin/sh\nexit 1\n',{mode:0o755});
  process.env.PATH=dir+':'+path;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{process.env.PATH=path;if(state===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=state;settings.planning=before;s.review=null;fs.rmSync(dir,{recursive:true,force:true});});
  s.repo='o/r';s.review=null;s.menuMode='main';s.issues=[];settings.planning=undefined;
  await key('4');assert.equal(s.review,null);assert.match(plain(footerLines(200).join('\n')),/1 2 3 views/);
  settings.planning={method:'bmad'};await key('4');
  assert.match(plain(s.review.app.render(140,40)),/\[3\] Releases[^│]*│‹\[4\] Stories›[\s\S]*Could not read the stories/);
  assert.match(plain(footerLines(200).join('\n')),/1 2 3 4 views/);
  assert.ok(!duetActions().some(item=>/^publish/.test(item.action)));
  await s.review.app.key('3');assert.match(plain(s.review.app.render(140,40)),/‹\[3\] Releases/);
  await s.review.app.key('\x1b');assert.match(plain(s.review.app.render(140,40)),/‹\[4\] Stories/);
  await s.review.app.key('\x1b');assert.equal(s.review,null);
});

test('Decide first opens the selected story with the chosen discussion agent',async()=>{
  const {app}=world(),calls=[];
  await app.refresh();
  const row=app.rows()[0];
  Object.assign(row,{state:'decide',can:false,open:'Choose the assets.'});
  const view=createStoriesView({repo:'o/r',app,agents:()=>['claude','ollama'],
    discuss:async(...args)=>{calls.push(args);return 'Updated the story.';}});
  view.key('d');
  assert.match(plain(view.render(120,40)),/Choose an agent to decide story 2.1/);
  view.key('\x1b');
  assert.deepEqual(calls,[]);
  view.key('d');
  await view.key('2');
  assert.deepEqual(calls,[['ollama',row,app.s.commit]]);
  assert.equal(view.s.message,'Updated the story.');
});

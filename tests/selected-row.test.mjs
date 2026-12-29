// The selected row keeps its background whatever the row says.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Colors are decided when the module loads, so this comes before the imports below.
process.stdout.isTTY=true;process.env.TERM='xterm-256color';delete process.env.NO_COLOR;
const {consoleWork,createConsole}=await import('../src/pr-console.mjs');
const {cellWidth,fitWidth}=await import('../src/dashboard.mjs');

const make=(number,changes={})=>({number,title:'PR '+number,url:'https://example.invalid/'+number,state:'OPEN',repo:'org/project',labels:[],owners:['codex'],
  headRefOid:'head'+number,baseRefOid:'base',headRefName:'topic-'+number,baseRefName:'main',isCrossRepository:false,mergeable:'MERGEABLE',
  reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[],reviews:[],...changes});

test('the selected pull request keeps its background while a step runs and with wide characters in its title',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'selected-row-')),previous=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(previous===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=previous;rmSync(dir,{recursive:true,force:true});});
  const prs=[make(31),make(32,{statusCheckRollup:[{name:'ci',status:'IN_PROGRESS'}]}),make(33,{title:'Fix ✅ the 日本 map'})];
  const git={list:async()=>prs,view:async number=>prs.find(pr=>pr.number===number),linkedIssues:async()=>[],discussion:async()=>({inline:[],comments:[]})};
  const app=createConsole({repo:'org/project',work:consoleWork(),git,paint(){},quit(){},open(){},embed:{list:true,close(){},reviewRequest:()=>null}});
  await app.refresh();
  for(const width of [80,150])for(const [index,pr] of prs.entries()){
    app.s.index=index;
    const lines=app.render(width,45).split('\n'),row=number=>lines.find(line=>new RegExp('^\\x1b\\[[0-9;]+m[> ] . ?'+number+' ').test(line)||new RegExp('^[> ] {2}'+number+' ').test(line));
    if(pr.number===32)assert.match(row(32),/▶/,'its Tests step runs');
    assert.match(row(pr.number),/^\x1b\[30;103m> .*\x1b\[0m$/,'#'+pr.number+' at '+width);
    assert.equal(cellWidth(row(pr.number)),width,'the background reaches the edge');
    for(const other of prs.filter(item=>item!==pr))assert.match(row(other.number),/^\x1b\[(?!30;103)[0-9;]+m {3}.*\x1b\[0m$/,'#'+other.number+' keeps its own color at '+width);
  }
});

test('the mark of a running step takes one cell',()=>{
  assert.deepEqual(['▶','✓','✅','日'].map(cellWidth),[1,1,2,2]);
  assert.equal(fitWidth('▶ abc',5),'▶ abc');assert.equal(fitWidth('▶ abcd',5),'▶ ab…');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fakePosts} from './fake-check.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {reviewMarkdown} from '../src/pr-review.mjs';
import {workflow} from '../src/workflow.mjs';

const head='a'.repeat(40);
const pr={number:36,title:'Fix the grid',url:'https://example.invalid/36',state:'OPEN',repo:'org/project',labels:[],owners:['codex'],
  headRefOid:head,baseRefOid:'base',headRefName:'agent/issue-1',baseRefName:'main',isCrossRepository:false,mergeable:'MERGEABLE',
  reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[],reviews:[
    {state:'COMMENTED',commit:{oid:'b'.repeat(40)},author:{login:'copilot'},submittedAt:'2026-12-20T10:00:00Z',body:'An older note'},
    {authorAssociation:'OWNER',state:'COMMENTED',commit:{oid:head},author:{login:'owner'},submittedAt:'2026-12-22T10:00:00Z',body:'**Claude review · REQUEST_CHANGES** · '+head+'\n\nThe **grid** is wrong.\x1b[2J'}]};
const inline=[{author:'copilot',body:'Off by one',path:'src/grid.js',line:12,commit:head}];
const plain=frame=>frame.replace(/\x1b\[[0-9;]*m/g,'');
const settle=()=>new Promise(resolve=>setTimeout(resolve,10));

async function fixture(t,options={}){
  const dir=mkdtempSync(join(tmpdir(),'pr-review-')),previous=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{
    if(previous===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  const calls=[],store=workflow(pr.repo,pr.number,true);
  const app=createConsole({repo:pr.repo,posts:fakePosts(pr.repo),paint(){},open:item=>calls.push('open '+item.number),
    openText:async(name,text,type)=>{calls.push(['sublime',name+type,text]);return 'Opened it';},
    git:{list:async()=>[pr],view:async()=>pr,diff:async()=>'+x',linkedIssues:async()=>[],discussion:async()=>({inline,comments:[]})},...options});
  await app.refresh();await settle();
  return {app,calls,store,frame:()=>plain(app.render(140,45))};
}

test('the review text puts the newest review first and names its commit',()=>{
  const text=reviewMarkdown(pr,{inline,comments:[{author:'owner',body:'Thanks'}]});
  assert.match(text,/## Claude · requests changes\n\nnewest commit aaaaaaaa[\s\S]*The \*\*grid\*\* is wrong\.[\s\S]*## @copilot · comment\n\nolder commit bbbbbbbb/);
  assert.match(text,/### src\/grid\.js:12 · @copilot[\s\S]*Off by one[\s\S]*## Conversation[\s\S]*Thanks/);
  assert.ok(!text.includes('\x1b'));
  assert.match(reviewMarkdown(pr,null),/Loading inline comments/);
  assert.match(reviewMarkdown(pr,{error:'offline'}),/Could not load inline comments: offline/);
});

test('the PR console opens a review, in Sublime and on GitHub too',async t=>{
  const {app,calls,frame}=await fixture(t,{talk:async()=>{}});
  await app.key('V');await settle();
  assert.match(frame(),/Claude · requests changes[\s\S]*The grid is wrong[\s\S]*src\/grid\.js:12/);
  await app.key('o');await app.key('g');
  assert.equal(calls[0][1],'pr-36-review.md');assert.match(calls[0][2],/Off by one/);
  assert.equal(calls[1],'open 36');
  await app.key('d');app.key('\x1b');
  assert.match(frame(),/The grid is wrong/,'the diff returns to the review');
  app.key('D');assert.match(frame(),/Edit mode/);
  app.key('\x1b');assert.equal(app.s.overlay,null);
});

test('inside the Issues console an edit discussion is checked, pushed and returns to the review',async t=>{
  const steps=[],pushed=[],talks=[];let closed=0,asked=0,request=null;
  const {app,store,frame}=await fixture(t,{
    talk:async(provider,_pr,context,mode)=>{talks.push([provider,mode,context.inline.length]);
      store.save({proposal:{sha:'edit1234',provider,branch:pr.headRefName,expected:head,requested:true}});},
    runProposal:async(_pr,_p,action)=>{steps.push(action);const state=store.read();state.proposal[action==='push'?'pushed':action]=true;store.save(state);return 'ok';},
    embed:{heading:'Issue #1 · PR #36',close:()=>{closed++;},reviewRequest:()=>request,pushed:async item=>{pushed.push(item.number);
      request={title:'Review again · claude',reason:'',action:()=>{asked++;}};}}});
  assert.match(frame(),/Issue #1 · PR #36[\s\S]*The grid is wrong/,'the review is the first view');
  assert.doesNotMatch(frame(),/\[v\]|Send back|Quit/);
  app.key('D');app.key('\x1b');
  assert.match(frame(),/The grid is wrong/);assert.equal(closed,0);
  app.key('D');app.key('\x1b');app.key('\x1b');assert.equal(closed,1,'closes without a repaint in between');closed=0;
  app.key('D');app.key('e');await app.key('1');
  assert.deepEqual(talks,[['claude','edit',1]]);
  assert.deepEqual([steps,pushed],[['privacy','security','tests','push'],[36]]);
  assert.match(frame(),/✓ Pushed edit1234[\s\S]*\[v\] Review again · claude/);
  app.key('\x1b');assert.match(frame(),/Review update/);
  app.key('\x1b');assert.match(frame(),/The grid is wrong/);
  await app.key('v');assert.equal(asked,1);
  app.key('\x1b');assert.equal(closed,1);
});

test('commits left unpushed stay visible in the review',async t=>{
  const {app,store,frame}=await fixture(t,{embed:{heading:'x',close(){},reviewRequest:()=>null,pushed(){}}});
  store.save({proposal:{sha:'edit1234',provider:'claude',branch:pr.headRefName,expected:head}});
  assert.match(frame(),/Local update edit1234 is not pushed yet · u Review update/);
  await app.key('u');
  assert.match(frame(),/\[P\] Run checks and push/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fakePosts} from './fake-check.mjs';
import {consoleWork,createConsole} from '../src/pr-console.mjs';
import {workflow} from '../src/workflow.mjs';

const make=(number,changes={})=>({number,title:'PR '+number,url:'https://example.invalid/'+number,state:'OPEN',repo:'org/project',labels:[],owners:['codex'],
  headRefOid:'head'+number,baseRefOid:'base',headRefName:'topic-'+number,baseRefName:'main',isCrossRepository:false,mergeable:'MERGEABLE',
  reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[],reviews:[],...changes});
const plain=frame=>frame.replace(/\x1b\[[0-9;]*m/g,'');
const settle=()=>new Promise(resolve=>setTimeout(resolve,10));

function fixture(t,prs){
  const dir=mkdtempSync(join(tmpdir(),'pr-list-')),previous=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{
    if(previous===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  const work=consoleWork(),posts=fakePosts('org/project'),calls=[];
  const git={list:async()=>prs,view:async number=>prs.find(pr=>pr.number===number),verify:async pr=>pr,assign:async(pr,key,value)=>{pr.labels.push({name:key+':'+value});},
    diff:async()=>'+x',linkedIssues:async()=>[],discussion:async()=>({inline:[],comments:[]}),review:async()=>{calls.push('posted');return 'COMMENT';},requestCopilot:async pr=>{calls.push('copilot '+pr.number);}};
  const open=(embed={},options={})=>{
    const app=createConsole({repo:'org/project',work,posts,git,paint(){},quit(){calls.push('quit');},open(){},talk:async()=>{calls.push('talk');},
      rework:async()=>{calls.push('rework');},analyze:async()=>{calls.push('analyze');return 'APPROVE\nFine';},
      runProposal:async(_pr,_p,action)=>{calls.push(action);return 'ok';},...options,
      embed:{list:true,close(){calls.push('close');},reviewRequest:()=>null,pushed(pr){calls.push('pushed '+pr.number);},...embed}});
    return Object.assign(app,{frame:()=>plain(app.render(150,45))});
  };
  return {work,calls,open};
}

test('the list shows every open PR with the actions of PR Dispatcher and returns to the issues',async t=>{
  const {calls,open}=fixture(t,[make(31,{headRefName:'agent/issue-7'}),make(32)]);
  const app=open({header:()=>({auto:true,paused:false,seconds:60,jobs:[],error:''})});
  app.focus(32);await app.refresh();
  assert.match(app.frame(),/Pull requests {2}org\/project {2}\| {2}2 open\nPoll .* \/ 60s .*AUTO ON .*dispatch enabled .*agents 0[\s\S]*PR 31[\s\S]*> +32[\s\S]*PR 32/,'no review opens by itself');
  assert.match(app.frame(),/\[v\] Review[\s\S]*\[D\] Discuss[\s\S]*\[t\] Test[\s\S]*\[b\] Live test[\s\S]*\[i\] Issues/);
  await app.key('d');app.key('\x1b');assert.deepEqual(calls,[],'Esc closes what is open first');
  app.key('\x1b');app.key('i');app.key('q');
  assert.deepEqual(calls,['close','close','quit']);
  app.key('v');await app.key('1');
  assert.deepEqual(calls.slice(3),['analyze','posted'],'a PR without an issue is reviewed here');
});

test('the review of an issue in review stays with the Issues console',async t=>{
  const {calls,open}=fixture(t,[make(31,{headRefName:'agent/issue-7',labels:[{name:'reviewer:claude'}]}),make(32,{labels:[{name:'reviewer:claude'}]})]);
  let reason='';
  const app=open({reviewRequest:pr=>pr.number===31?{title:'Review · claude',provider:'claude',reason,action:()=>calls.push('issue review')}:null});
  await app.refresh();
  assert.doesNotMatch(app.frame(),/\[w\] Assigned/,'assigned work does not go around it');
  await app.key('v');assert.deepEqual(calls,[]);
  await app.key('1');assert.deepEqual(calls,['issue review']);
  app.key('v');reason='claude is busy.';await app.key('1');
  assert.deepEqual(calls,['issue review'],'it became busy meanwhile');assert.equal(app.s.message,'claude is busy.');
  app.key('v');assert.doesNotMatch(app.frame(),/\[1\] Claude/);assert.match(app.frame(),/\[3\] Copilot/,'Copilot does not wait for a local agent');app.key('\x1b');
  app.key('j');await settle();
  assert.match(app.frame(),/\[w\] Assigned/);
});

test('Copilot can review the PR of an issue in review',async t=>{
  const {calls,open}=fixture(t,[make(31,{headRefName:'agent/issue-7'})]);
  let busy='';
  const app=open({busy:()=>busy,reviewRequest:()=>({title:'Review again · claude',provider:'claude',reason:'',action:()=>calls.push('issue review')})});
  await app.refresh();
  assert.deepEqual(app.remote(app.s.prs[0]).filter(item=>item.action==='review').map(item=>[item.agent,Boolean(item.blocked)]),[['claude',true],['copilot',false]],'Duet can ask for it too');
  busy='Issue #7 has an active agent.';
  assert.match(app.frame(),/\[v\] Review again · claude/,'no choice while an agent has the PR');
  busy='';app.key('v');await app.key('3');
  assert.deepEqual(calls,['copilot 31'],'only GitHub is asked');
  assert.doesNotMatch(app.frame(),/\[3\] Copilot/);
  await app.key('v');assert.deepEqual(calls,['copilot 31','issue review'],'not asked twice');
});

test('no PR work starts while an issue agent has the PR',async t=>{
  const reviews=[{state:'COMMENTED',body:'x',commit:{oid:'head31'}}];
  const {work,calls,open}=fixture(t,[make(31,{headRefName:'agent/issue-7',reviews})]);
  workflow('org/project',31,true).save({proposal:{sha:'edit1234',provider:'codex',branch:'agent/issue-7',expected:'head31'}});
  let reason='Issue #7 has an active agent.';
  const app=open({busy:()=>reason,issueWork:()=>reason?{kind:'work',text:'Issue #7 · codex · work'}:null});
  await app.refresh();
  assert.match(app.frame(),/issue work[\s\S]*Issue #7 · codex · work/);
  for(const keys of ['v1','t1','D1','De1','uP']){
    for(const key of keys)await app.key(key);
    assert.match(app.s.message,/Issue #7 has an active agent/,keys);
    while(app.s.menus.length)app.key('\x1b');
  }
  assert.deepEqual([calls,work.busy.size],[[],0]);
  reason='';
  for(const key of 'uP')await app.key(key);
  assert.deepEqual(calls,['security','tests','push','pushed 31']);
});

test('two views share their work, so neither starts what the other runs',async t=>{
  const pr=make(31,{headRefName:'agent/issue-7',closingIssuesReferences:[{number:8}]});
  const {work,calls,open}=fixture(t,[pr,make(32)]);
  let finish;
  const list=open({},{analyze:()=>new Promise(resolve=>{finish=()=>resolve('APPROVE\nFine');})});
  const review=open({list:false,heading:'Issue #7 · PR #31'});
  await list.refresh();await review.refresh();
  list.key('v');const running=list.key('1');await settle();
  assert.deepEqual([...work.busy.values()][0].issues,[8,7],'both issues of the PR know about it');
  assert.match(review.frame(),/Claude review/);
  await assert.rejects(review.dispatch(pr,'review','claude'),/already/i);
  finish();await running;
  assert.equal(work.busy.size,0);
  assert.equal(review.about(pr).reports.review.decision,'APPROVE');
  assert.deepEqual(calls,['posted']);
});

test('a decision taken in one view closes in the other',async t=>{
  const {open}=fixture(t,[make(31)]);
  const store=workflow('org/project',31,true);
  store.save({held:true,provider:'codex',pending:{id:'one',sha:'abcdef',kind:'dependencies',items:[{name:'pkg',version:'1.0.0'}]}});
  const app=open();await app.refresh();
  app.key('U');assert.ok(app.s.approval);app.frame();assert.ok(app.s.approval);
  store.save({...store.read(),decision:{allowed:[]}});
  app.frame();assert.equal(app.s.approval,null);
});

test('the request of its issue can be decided from the PR',async t=>{
  const {calls,open}=fixture(t,[make(31,{headRefName:'agent/issue-7'})]);
  const app=open({decision:()=>({title:'Review private data · issue #7',action:()=>calls.push('decide')})});
  await app.refresh();
  assert.match(app.frame(),/\[U\] Review private data · issue #7/);
  app.key('U');assert.deepEqual(calls,['decide']);
});

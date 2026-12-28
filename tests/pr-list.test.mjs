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
      rework:async()=>{calls.push('rework');},analyze:async()=>{calls.push('analyze');return '<<<DISPATCHER REVIEW\nAPPROVE\nFine\nDISPATCHER REVIEW>>>';},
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
  assert.match(app.frame(),/\[v\] Review[\s\S]*\[D\] Discuss[\s\S]*\[t\] Test[\s\S]*\[b\] Live test[\s\S]*\[q\] Quit/);assert.doesNotMatch(app.frame(),/\[[iJ]\]/,'the first lines of the screen have the views and the jobs');
  app.key('J');assert.match(app.frame(),/Shared jobs/);app.key('\x1b');
  await app.key('d');app.key('\x1b');assert.deepEqual(calls,[],'Esc closes what is open first');
  app.key('\x1b');app.key('i');app.key('q');
  assert.deepEqual(calls,['close','quit'],'i does not leave');
  app.key('v');await app.key('1');
  assert.deepEqual(calls.slice(2),['analyze','posted'],'a PR without an issue is reviewed here');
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
  const reviews=[{authorAssociation:'OWNER',state:'COMMENTED',body:'x',commit:{oid:'head31'}}];
  const {work,calls,open}=fixture(t,[make(31,{headRefName:'agent/issue-7',reviews})]);
  workflow('org/project',31,true).save({proposal:{sha:'edit1234',provider:'codex',branch:'agent/issue-7',expected:'head31'}});
  let reason='Issue #7 has an active agent.';
  const app=open({busy:()=>reason,issueWork:()=>reason?{kind:'work',text:'Issue #7 · codex · work'}:null});
  await app.refresh();
  assert.match(app.frame(),/issue work[\s\S]*Issue #7 · codex · work/);
  for(const keys of ['v1','t1','D11','De1','uP']){
    for(const key of keys)await app.key(key);
    assert.match(app.s.message,/Issue #7 has an active agent/,keys);
    while(app.s.menus.length)app.key('\x1b');
  }
  assert.deepEqual([calls,work.busy.size],[[],0]);
  reason='';
  for(const key of 'uP')await app.key(key);
  assert.deepEqual(calls,['privacy','security','tests','push','pushed 31']);
});

test('two views share their work, so neither starts what the other runs',async t=>{
  const pr=make(31,{headRefName:'agent/issue-7',closingIssuesReferences:[{number:8}]});
  const {work,calls,open}=fixture(t,[pr,make(32)]);
  let finish;
  const list=open({},{analyze:()=>new Promise(resolve=>{finish=()=>resolve('<<<DISPATCHER REVIEW\nAPPROVE\nFine\nDISPATCHER REVIEW>>>');})});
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

test('the columns say who reviewed, how the tests went and that there is no CI',async t=>{
  const review=(who,number,changes={})=>({author:{login:'bert'},authorAssociation:'OWNER',state:'COMMENTED',body:'**'+who+' review · APPROVE** · head'+number+'\n\nFine',commit:{oid:'head'+number},...changes});
  const prs=[
    make(31,{headRefName:'agent/issue-7',closingIssuesReferences:[{number:7}],reviews:[review('Claude',31)]}),
    make(32,{reviews:[review('Codex',32,{commit:{oid:'older'}})],statusCheckRollup:[{name:'build',conclusion:'SUCCESS'}]}),
    make(33,{labels:[{name:'reviewer:codex'},{name:'tester:claude'}],reviews:[review('Claude',33)]}),
    make(34,{reviews:[{author:{login:'bert'},authorAssociation:'OWNER',state:'COMMENTED',body:'A note',commit:{oid:'head34'}}]}),
    make(35,{reviews:[{author:{login:'someone-with-a-long-name'},authorAssociation:'OWNER',state:'APPROVED',body:'',commit:{oid:'head35'}}]}),
    make(36,{reviewRequests:[{login:'Copilot'}],closingIssuesReferences:[{number:8}]})
  ];
  const {open}=fixture(t,prs);
  workflow('org/project',7).save({history:[{sha:'head31',result:'Passed'}]});
  workflow('org/project',8).save({history:[{sha:'head36',result:'Failed'}]});
  let reviewing=false;
  const app=open({issueWork:pr=>reviewing&&pr.number===34?{kind:'review',pull:34,provider:'claude',text:'Issue #9 · claude · review'}:null});
  await app.refresh();await settle();
  const row=number=>app.frame().split('\n').find(line=>line.includes('PR '+number)&&/^[ >]/.test(line)&&!line.includes('#'+number));
  assert.match(app.frame(),/AUTHOR +REVIEWER +TESTS +CI +Y S T P R/);
  assert.match(row(31),/codex +claude +passed +no CI +✓ ✓ ✓/,'a review from the Issues console sets no label');
  assert.match(row(32),/codex +codex +passed +passed/,'the last review still says who, and CI is apart');
  assert.match(row(33),/codex +codex +— +no CI/,'an assigned reviewer goes first');
  assert.match(row(34),/codex +— +— +no CI/,'a plain comment is not a review');
  assert.match(row(35),/codex +@someone-\S+ +— /);
  assert.match(row(36),/codex +copilot +failed +no CI/);
  assert.match(app.frame(),/CI · GitHub reports no checks for this commit/);
  reviewing=true;
  assert.match(row(34),/codex +claude +—/,'who is reviewing now');
  assert.match(row(34),/ ▶ /,'and its Review step runs');
  const narrow=plain(app.render(80,45));
  assert.match(narrow,/REVIEWER +Y S T P R/);assert.match(narrow,/> +31 +claude +✓/);
});

test('f opens the flow below the PR list, then over it, then closes it, and Esc closes it at any point',async t=>{
  const app=fixture(t,[make(31),make(32)]).open({});
  await app.refresh();
  const list=/PR 31[\s\S]*PR 32[\s\S]*─ Flow/,title=()=>app.s.overlay?.title;
  app.key('f');assert.match(app.frame(),list);assert.match(app.frame(),/f full screen/);
  app.key('j');await settle();
  assert.match(app.frame(),list);assert.equal(title(),'Flow #32 · PR 32','the flow follows the selected PR');
  app.key('z');app.key('j');assert.equal(app.s.index,1,'the arrows scroll the flow after z');
  app.key('f');assert.doesNotMatch(app.frame(),list);assert.match(app.frame(),/Flow #32[\s\S]*f\/Esc close flow/);
  app.key('k');assert.equal(app.s.index,1);
  app.key('f');assert.equal(app.s.overlay,null);assert.match(app.frame(),/PR details/);
  for(const keys of ['f','fz','ff']){for(const key of keys)app.key(key);app.key('\x1b');assert.deepEqual([app.s.overlay,app.s.reading],[null,false],keys);}
});

test('Review is always there: without a known author it asks who wrote the PR',async t=>{
  const pr=make(109,{owners:[]}),{calls,open}=fixture(t,[pr]);
  const app=open();
  await app.refresh();
  assert.match(app.frame(),/\[v\] Review/);
  app.key('v');assert.match(app.frame(),/Who wrote #109\?[\s\S]*\[1\] Claude[\s\S]*\[4\] A person, not an agent/);
  app.key('\x1b');assert.deepEqual([calls,pr.labels],[[],[]],'Esc changes nothing');
  const push=pr.labels.push.bind(pr.labels);pr.labels.push=item=>{if(item.name.startsWith('agent:'))pr.owners=[item.name.slice(6)];return push(item);};
  app.key('v');await app.key('4');
  assert.deepEqual(pr.labels.map(item=>item.name),['agent:human']);
  assert.match(app.frame(),/\[1\] Claude[\s\S]*\[2\] Codex/,'then it goes on to the reviewer');
  await app.key('2');assert.deepEqual(calls,['analyze','posted']);
});

test('a reviewer label on a PR without a known author is enough, and a blocked Review says why',async t=>{
  const prs=[make(1,{owners:[],labels:[{name:'reviewer:codex'}]}),make(2,{owners:['codex'],labels:[{name:'reviewer:codex'}]}),make(3,{isDraft:true}),make(4,{owners:['codex','claude']})];
  const {calls,open}=fixture(t,prs),app=open();await app.refresh();
  app.focus(1);await app.key('v');assert.deepEqual(calls,['analyze','posted']);
  for(const [number,shown,reason] of [[2,/\[v\] Review · codex · not possible/,/cannot be the author/],[3,/\[v\] Review · draft/,/non-draft/],[4,/\[v\] Review · not possible/,/authorship/]]){
    app.focus(number);assert.match(app.frame(),shown);await app.key('v');assert.match(app.s.message,reason);
  }
  assert.equal(calls.length,2);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stripVTControlCharacters as plain} from 'node:util';
import {fakePosts} from './fake-check.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {usage,container} from '../src/pr-runtime.mjs';

const fixtures=()=>({number:7,title:'Visible work',author:{login:'human'},repo:'owner/game',state:'OPEN',
  labels:[{name:'reviewer:claude'},{name:'tester:codex'}],owners:['human'],headRefOid:'abcd',
  baseRefOid:'1234',closingIssuesReferences:[],reviews:[],reviewRequests:[],statusCheckRollup:[],files:[]});
const pause=()=>{
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
};
async function setup(options={}){
  const pr=fixtures();
  const app=createConsole({
    repo:pr.repo,posts:fakePosts(pr.repo),paint(){},status:async()=>({agent:'running',proxy:'running',auth:true}),
    git:{review:async()=>{},list:async()=>[pr],view:async()=>pr,verify:async()=>pr,diff:async()=>'+change'},
    usage:async names=>new Map(names.map(name=>[name,{cpu:'13.5%',ram:'150MiB'}])),
    ...options
  });
  await app.refresh();await app.poll();
  return {pr,app,screen:(w=135,h=26)=>plain(app.render(w,h)),showAgents:async()=>{app.key('m');await app.key('2');app.key('\x1b');}};
}

test('Docker stats sample names are restricted and parse only used memory',async()=>{
  const name=container('claude');
  const data=await usage([name,name,'bad','--help'],async(cmd,args)=>{
    assert.equal(cmd,'docker');
    assert.deepEqual(args.slice(4),[name]);
    return {stdout:name+'|125.83%|27.88MiB / 6GiB\nbad|1%|3GiB / 6GiB\n'};
  });
  assert.deepEqual([...data],[[name,{cpu:'125.8%',ram:'27.88MiB'}]]);
});
test('active review offers activity and independent testing, then reports and re-review',async()=>{
  const started=pause(),finish=pause();
  const {app,screen}=await setup({analyze:()=>{started.resolve();return finish.promise;}});
  const work=app.key('v');await started.promise;
  assert.match(screen(),/Claude review/);
  assert.doesNotMatch(screen(),/Claude #7 review/);
  assert.doesNotMatch(screen(),/Claude shared/);
  assert.match(screen(),/\[O\] Activity/);
  assert.match(screen(),/\[t\] Test/);
  assert.match(screen(),/\[v\] Review · claude · busy/);
  await app.key('v');
  assert.match(app.s.message,/already running/);
  assert.equal(app.s.busy.size,1);
  assert.doesNotMatch(screen(),/\[l\] Labels|\[e\] Reports/);
  app.key('O');
  assert.match(screen(),/Reviewing diff/);
  assert.match(screen(),/Commit abcd/);
  app.key('\x1b');
  app.key('w');assert.match(screen(),/test · codex/);assert.doesNotMatch(screen(),/\[1\] review · claude/);
  app.key('\x1b');
  finish.resolve('<<<DISPATCHER REVIEW\nAPPROVE\nDone\nDISPATCHER REVIEW>>>');await work;
  assert.match(screen(),/\[e\] Reports/);
  assert.match(screen(),/\[v\] Re-review/);
  assert.doesNotMatch(screen(),/\[O\] Activity/);
});
test('parallel review and test show both providers and isolated worker usage',async()=>{
  const worker='pr-tests-00112233-4455-6677-8899-aabbccddeeff';
  const {app,screen}=await setup({usage:async names=>new Map((names??[worker]).map(x=>[x,{cpu:x===worker?'72.1%':'1.0%',ram:'2MiB'}]))});
  app.s.busy.set('claude',{role:'review',number:7,phase:'Reviewing diff'});
  app.s.busy.set('codex',{role:'test',number:7,phase:'Running tests',worker});
  app.key('m');await app.key('3');app.key('\x1b');
  assert.match(screen(),/Codex test/);
  assert.doesNotMatch(screen(),/Codex #7 test/);
  assert.match(screen(),/pr-tests-00112233.*72.1%/);
  assert.match(screen(),/review \+ test/);
  assert.doesNotMatch(screen(),/\[(t|w|l)\]/);
  app.key('O');assert.match(screen(),/Running tests/);assert.match(screen(),/Reviewing diff/);
  app.key('\x1b');
  const narrow=screen(42,16).split('\n');
  assert.equal(narrow.length,16);assert.ok(narrow.every(line=>line.length<=42));
});
test('draft and pending PRs restrict actions. A completed Copilot review allows re-review',async()=>{
  const {pr,app,screen}=await setup();
  pr.isDraft=true;
  assert.doesNotMatch(screen(),/\[(R|t|w|e)\]/);
  assert.match(screen(),/\[v\] Review · claude · draft/);
  pr.isDraft=false;pr.legacyPending=true;
  assert.match(screen(),/\[O\] Activity/);
  assert.match(screen(),/\[v\] Review · claude · busy/);
  pr.legacyPending=false;
  app.s.pending.add('7/abcd/1234');
  assert.match(screen(),/\[v\] Review · claude · busy/);
  pr.reviews=[{author:{login:'copilot-pull-request-reviewer[bot]'},commit:{oid:'abcd'},state:'COMMENTED'}];
  await app.refresh();
  assert.match(screen(),/Re-review/);
});
test('stale stats are cleared after failure and polling cannot overlap',async()=>{
  let calls=0;const hold=pause();
  const {app,screen,showAgents}=await setup({usage:async names=>{
    calls++;
    if(calls===1)return new Map([[names[0],{cpu:'21.3%',ram:'30MiB'}]]);
    await hold.promise;throw Error('Docker offline');
  }});
  await showAgents();
  assert.match(screen(),/21.3%/);
  const current=app.sample();await app.sample();assert.equal(calls,2);
  hold.resolve();await current;
  assert.doesNotMatch(screen(),/21.3%/);
  assert.match(screen(),/CPU —/);
});

test('the list of the agents keeps the selected PR, takes the whole screen and closes',async()=>{
  const {app,screen}=await setup({manage:async()=>'ok'});
  app.s.busy.set('claude',{role:'review',number:7,phase:'Reviewing diff',started:Date.now()});
  await app.key('a');assert.match(screen(),/─ Agents ─+\n +1 . Claude +working +PR #7 · Reviewing diff · 0:00|>1 . Claude +working +PR #7 · Reviewing diff · 0:00/);
  assert.match(screen(),/branch-valet setup changes which agents you use\.\s*$/);assert.match(screen(),/REVIEWER/);
  await app.refresh();assert.match(screen(),/─ Agents ─/,'a refresh leaves it open');
  await app.key('\x1b[B');await app.key('f');assert.equal(app.s.overlay,null);
  await app.key('a');assert.doesNotMatch(screen(),/REVIEWER/);assert.match(screen(),/>2 . Codex/);
  await app.key('a');assert.match(screen(),/REVIEWER[\s\S]*\[O\] Activity/);
  await app.key('f');await app.key('a');assert.match(screen(),/─ Agents ─/);await app.key('\x1b');assert.ok(app.s.overlay.flow,'the flow is still there');
});

test('the controls of a working agent dim what would stop it and never stop a shared session',async()=>{
  const calls=[];
  const {app,screen}=await setup({manage:async(p,action)=>{calls.push(action);return 'ok';}});
  app.s.busy.set('claude',{role:'review',number:7});
  await app.key('a');await app.key('1');
  assert.match(screen(),/\[3\] Details/);
  assert.match(screen(),/\[2\] Stop containers[\s\S]*\[5\] Agent activity/);
  await app.key('2');await app.key('y');assert.deepEqual(calls,[]);
  assert.match(app.s.message,/Claude is working/);
  await app.key('5');assert.deepEqual(calls,['activity']);
});

test('stats toggles are local to the console and avoid hidden Docker sampling',async()=>{
 let samples=0;
 const {app,screen}=await setup({usage:async()=>{samples++;return new Map();}});
 const other=await setup();
 assert.doesNotMatch(screen(),/Claude shared|Machine  CPU/);
 assert.doesNotMatch(other.screen(),/Claude shared/);
 app.key('m');await app.key('2');await app.key('1');app.key('\x1b');
 assert.match(screen(),/Machine  CPU .*RAM/);
 assert.match(screen(),/Claude shared/);
 assert.doesNotMatch(other.screen(),/Claude shared|Machine  CPU/);
 app.key('m');await app.key('1');await app.key('2');app.key('\x1b');
 const hidden=samples;
 await app.sample();
 assert.equal(samples,hidden);
 assert.doesNotMatch(screen(),/CPU|RAM/);
});

test('container stats include dispatcher workers only and avoid repeating agent readings',async()=>{
 const {app,screen}=await setup({usage:names=>usage(names,async()=>({stdout:[
   'branch-valet-agent-codex','branch-valet-proxy-claude','branch-valet-blender','other-service'
 ].map(n=>n+'|2%|50MiB / 2GiB').join('\n')}))});
 app.key('m');await app.key('3');
 assert.match(screen(),/proxy-claude .*50MiB/);
 assert.match(screen(),/blender .*50MiB/);
 assert.match(screen(),/agent-codex .*50MiB/);
 assert.doesNotMatch(screen(),/other-service|Codex shared/);
 await app.key('2');
 assert.match(screen(),/Codex shared/);
 assert.doesNotMatch(screen(),/agent-codex/);
});
test('J opens shared job details and Esc returns to PR selection',async()=>{
 const {app,screen}=await setup();
 app.key('J');
 assert.match(screen(),/Shared jobs/);
 assert.equal(app.s.overlay.jobs,true);
 app.key('\x1b');
 assert.equal(app.s.overlay,null);
});

for(const provider of ['claude','codex'])test(provider+' can review two distinct PRs while duplicate review stays blocked',async()=>{
  const prs=[7,8].map(number=>({...fixtures(),number,labels:[{name:'reviewer:'+provider}]}));
  const holds=prs.map(pause),started=prs.map(pause);
  const {app}=await setup({
    git:{list:async()=>prs,view:async n=>prs.find(p=>p.number===n),verify:async p=>p,diff:async()=>'+change',review:async()=>{}},
    analyze:async(_provider,p)=>{const i=p.number-7;started[i].resolve();await holds[i].promise;return '<<<DISPATCHER REVIEW\nAPPROVE\nLooks good.\nDISPATCHER REVIEW>>>';}
  });
  const first=app.dispatch(prs[0],'review',provider);await started[0].promise;
  const second=app.dispatch(prs[1],'review',provider);await started[1].promise;
  assert.equal(app.s.busy.size,2);
  await assert.rejects(app.dispatch(prs[0],'review',provider),/already/i);
  holds[0].resolve();await first;assert.equal(app.s.busy.size,1);
  holds[1].resolve();await second;assert.equal(app.s.busy.size,0);
});

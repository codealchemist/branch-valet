import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bridgeFiles,startBridge,waitingLine} from '../src/bridge.mjs';
import {agentPull,allWaiting,consolePart,describeAll,howTo,pullRecord,screen,statusLine} from '../src/bridge-state.mjs';
import {alertYou,notify} from '../src/alerts.mjs';
import {prSteps} from '../src/pr-flow.mjs';

const head='a'.repeat(40),T0=Date.parse('2026-12-24T10:00:00Z');
const verdict=decision=>({authorAssociation:'OWNER',state:'COMMENTED',commit:{oid:head},submittedAt:'2026-12-22T10:00:00Z',body:'**Claude review · '+decision+'** · x'});
const pull=(number,extra={},more={})=>{
  const pr={number,title:'Secret title',url:'https://example.invalid',headRefOid:head,baseRefOid:'b'.repeat(40),headRefName:'agent/issue-7',baseRefName:'main',owners:['codex'],
    reviews:[],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[{number:7}],...extra},state=more.state||{};
  return {pr,state,steps:prSteps({pr,state}),issue:7,...more};
};
const issue=(number,state={},extra={})=>({number,labels:['status:in-progress','agent:codex'],state,...extra});
const held=(kind,items=[{}],extra={})=>({stage:'Security review',held:true,provider:'codex',updated:T0,failures:0,pending:{kind,id:kind+'-1',items},...extra});
const part=input=>consolePart({console:'issues',repo:'o/r',...input});
const kinds=input=>part(input).waitingOnYou.map(item=>item.kind);
function folder(t){const dir=mkdtempSync(join(tmpdir(),'bridge-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;}

test('a stopped issue says what it needs, without the findings',()=>{
  const state=held('security',[{path:'src/private-name.js',title:'Leaked thing'},{}]);
  const result=part({issues:[issue(12,state)]});
  assert.deepEqual(result.waitingOnYou.map(({waitId,...item})=>item),[{kind:'security',type:'blocked',on:'issue',number:12,url:'https://github.com/o/r/issues/12',count:2}]);
  assert.doesNotMatch(JSON.stringify(result),/private-name|Leaked/);
  assert.deepEqual(kinds({issues:[issue(1,{...state,decision:{}})]}),['resume']);
  assert.deepEqual(kinds({issues:[issue(1,{stage:'Awaiting user review',held:true})]}),['stopped']);
  assert.deepEqual(kinds({issues:[issue(1,state,{running:'work'})]}),[],'an agent works on it');
  assert.deepEqual(kinds({issues:[issue(1,{},{heldReview:[31,'x']})]}),['held-review']);
  assert.deepEqual(kinds({issues:[issue(1,{stage:'Implementation'})]}),[]);
});

test('each pull request reports its next step for you',()=>{
  const kind=(extra,more)=>pullRecord('o/r',pull(31,extra,more)).waiting?.kind;
  assert.equal(kind({}),undefined,'not reviewed yet');
  assert.equal(kind({reviews:[verdict('APPROVE')]}),'merge');
  assert.equal(kind({reviews:[verdict('REQUEST_CHANGES')]}),'changes');
  assert.equal(kind({reviews:[verdict('REQUEST_CHANGES')]},{auto:true}),undefined,'Auto Send returns it');
  assert.equal(kind({isDraft:true}),'draft');
  assert.equal(kind({mergeable:'CONFLICTING'}),'conflicts');
  assert.equal(kind({statusCheckRollup:[{conclusion:'FAILURE'}]}),'tests');
  assert.equal(kind({},{state:{proposal:{sha:'c'.repeat(40),expected:head}}}),'push');
  assert.equal(kind({},{state:held('privacy')}),'privacy');
  assert.equal(kind({},{reports:{test:{complete:true}}}),'report');
  assert.equal(kind({},{reports:{test:{complete:true,published:true}}}),undefined);
  assert.equal(kind({reviews:[verdict('APPROVE')]},{running:true}),undefined);
});

test('only pull requests of the agents count',()=>{
  assert.ok(agentPull(pull(1)));
  assert.ok(agentPull(pull(1,{owners:['human']})),'agent branch');
  assert.ok(!agentPull(pull(1,{owners:['human'],headRefName:'topic'})));
  assert.ok(!agentPull(pull(1,{owners:[],isCrossRepository:true})));
});

test('only known words, numbers and links are published',()=>{
  const result=part({issues:[{number:3,labels:['status:my secret plan','agent:someone','a title'],state:{stage:'/Users/jane/x',reason:'boom',provider:'x',events:[]}}],
    pulls:[pull(31,{title:'Jane Doe',headRefOid:'not a sha',author:{login:'jane'}})],signIn:['claude','/etc/passwd']});
  assert.doesNotMatch(JSON.stringify(result),/secret|someone|title|jane|boom|not a sha|passwd/i);
  assert.equal(result.waitingOnYou.at(-1).agent,'claude');
  assert.throws(()=>part({repo:'o/r; rm'}),/repository name/);
});

test('a record that looks like private data is withheld',()=>{
  assert.deepEqual(screen({number:1,note:'jane@company.com'}),{withheld:true});
  assert.deepEqual(screen({number:1}),{number:1});
  // A repository can carry such a name, and every link repeats it.
  const result=consolePart({console:'issues',repo:'o/10.2.3.4',issues:[issue(1,held('privacy'))]});
  assert.doesNotMatch(JSON.stringify(result),/10\.2\.3\.4/);
  assert.equal(describeAll(allWaiting([{...result,heartbeat:new Date(T0).toISOString()}],T0)),'look at an item in the Issues console that was withheld for privacy');
});

test('both consoles report into one file, and each stop counts once',async t=>{
  const dir=folder(t),files=bridgeFiles(dir),at=new Date(T0).toISOString(),merge=pull(31,{reviews:[verdict('APPROVE')]});
  const first=await files.publishStatus(part({issues:[issue(7)],pulls:[merge]}),{startedAt:at,now:T0});
  assert.deepEqual(first.began.map(item=>item.kind),['merge']);
  const second=await files.publishStatus(consolePart({console:'prs',repo:'o/r',pulls:[merge]}),{startedAt:at,now:T0+1000});
  assert.equal(second.began.length,0);assert.equal(second.waiting.length,1);
  const done=await files.publishStatus(part({issues:[issue(7)]}),{startedAt:at,now:T0+2000});
  assert.equal(done.waiting.length,1,'PR Dispatcher still lists it');
  await files.publishStatus(consolePart({console:'prs',repo:'o/r'}),{startedAt:at,now:T0+3000});
  const events=files.readEvents();
  assert.deepEqual(events.map(item=>item.event),['console-opened','waiting-began','console-opened','waiting-ended']);
  assert.equal(events[1].waitId,events[3].waitId);
  assert.equal(statSync(join(dir,'out/status.json')).mode&0o777,0o600);
  assert.deepEqual(readdirSync(dir),['out'],'no lock or temporary file left');
});

test('simultaneous writers keep both parts',async t=>{
  const files=bridgeFiles(folder(t)),repos=Array.from({length:8},(_,i)=>'o/r'+i);
  await Promise.all(repos.map(repo=>files.publishStatus(part({repo,issues:[issue(1,held('privacy'))]}),{startedAt:'x',now:T0})));
  assert.deepEqual(files.readStatus().consoles.map(item=>item.repo).sort(),repos);
  assert.equal(files.readEvents().filter(item=>item.event==='waiting-began').length,8);
});

test('a closed console leaves its work waiting, but not what was only in memory',async t=>{
  const files=bridgeFiles(folder(t)),input=part({issues:[issue(12,held('security')),issue(13,{},{heldReview:[31,'r']})]});
  await files.publishStatus(input,{startedAt:'a',now:T0});
  const late=T0+120000,parts=files.readStatus().consoles;
  assert.deepEqual(allWaiting(parts,late).map(item=>[item.kind,item.stale]),[['security',true]]);
  assert.match(statusLine(files.readStatus(),late),/^Waiting on you, as of 10:02 UTC\. No BranchValet console is open\. This is what the last one knew at 2026-12-24 10:00 UTC\. I can't continue until you do this: decide on 1 security finding in issue 12 in the Issues console\.$/);
  // Opening it again is not a new stop.
  const again=await files.publishStatus(part({issues:[issue(12,held('security'))]}),{startedAt:'b',now:late});
  assert.equal(again.began.length,0);
  await files.publishStatus(consolePart({console:'prs',repo:'o/other'}),{startedAt:'c',now:late+120000});
  assert.equal(files.readEvents().filter(item=>item.event==='console-closed').length,1);
});

test('work on an issue hides the state of its pull request',()=>{
  const at={heartbeat:new Date(T0).toISOString()},changes=pull(31,{reviews:[verdict('REQUEST_CHANGES')]});
  const prs={...consolePart({console:'prs',repo:'o/r',pulls:[changes]}),...at},seen=extra=>allWaiting([prs,{...part({issues:[issue(7,...extra)],auto:true}),...at}],T0).map(item=>item.kind);
  assert.deepEqual(allWaiting([prs],T0).map(item=>item.kind),['changes']);
  assert.deepEqual(seen([]),[],'the Issues console knows that Auto Send returns it');
  assert.deepEqual(seen([held('security')]),['security']);
});

test('the log says what changed and starts a new file when it is large',async t=>{
  const dir=folder(t),files=bridgeFiles(dir),publish=(input,now)=>files.publishStatus(part(input),{startedAt:'a',now});
  await publish({issues:[issue(1,{stage:'Implementation'},{running:'work'})]},T0);
  await publish({issues:[{...issue(1,{stage:'Published'}),labels:['status:in-review','agent:codex']}]},T0+1);
  assert.deepEqual(files.readEvents().slice(1).map(item=>[item.event,item.step||item.status||item.work]),
    [['status','in-review'],['ended','work'],['step','Implementation'],['step','Privacy'],['step','Security'],['step','Verification'],['step','Publication']]);
  appendFileSync(join(dir,'out/events.jsonl'),(JSON.stringify({event:'x',pad:'y'.repeat(1000)})+'\n').repeat(1100));
  await publish({issues:[issue(1,held('privacy'))]},T0+2);
  assert.ok(readdirSync(join(dir,'out')).includes('events.1.jsonl'));
  assert.ok(statSync(join(dir,'out/events.jsonl')).size<3000);
  assert.equal(files.readEvents(20).length,20,'reads across both files');
});

test('several stops become one alert after 30 seconds, and none if they end before',async t=>{
  const alerts=[],said=[];let now=T0,input=null,changed=0;
  const files=bridgeFiles(folder(t)),bridge=startBridge({read:()=>input,files,now:()=>now,every:0,alert:(...args)=>alerts.push(args),say:text=>said.push(text),changed:()=>changed++});
  await bridge.tick();
  assert.equal(files.readStatus().consoles.length,0,'nothing is written while it loads');
  const base={console:'issues',repo:'o/r'};
  input={...base,issues:[issue(1,held('privacy'))]};await bridge.tick();
  assert.equal(waitingLine(bridge.waiting()),'● Waiting on you (1): decide on 1 privacy finding in issue 1 in the Issues console');
  assert.equal(changed,1);
  now+=10000;input={...base,issues:[issue(1,held('privacy')),issue(2,held('dependencies'))]};await bridge.tick();
  assert.equal(alerts.length,0);
  now+=20000;await bridge.tick();now+=60000;await bridge.tick();
  assert.deepEqual(alerts,[['decide on 1 privacy finding in issue 1 in the Issues console; decide on 1 package request for issue 2 in the Issues console',{notification:true,sound:true,githubLabels:[]}]]);
  input={...base,issues:[issue(3,held('security'))]};await bridge.tick();
  now+=5000;input=base;await bridge.tick();now+=40000;await bridge.tick();
  assert.equal(alerts.length,1);assert.deepEqual(said,[]);assert.equal(waitingLine(bridge.waiting()),'');
});

test('a problem with the files is reported once and does not reach the console',async t=>{
  const dir=folder(t),said=[],file=join(dir,'not-a-folder');writeFileSync(file,'');
  const bridge=startBridge({read:()=>({console:'issues',repo:'o/r'}),files:bridgeFiles(file),every:0,say:text=>said.push(text)});
  await bridge.tick();await bridge.tick();
  assert.equal(said.length,1);assert.match(said[0],/^Status for Duet was not saved/);
});

test('the text of an alert is an argument of the script, and every channel can be turned off',()=>{
  const options=(env={})=>{const ran=[],wrote=[];return {ran,wrote,run:(...args)=>ran.push(args),write:text=>wrote.push(text),env,platform:'darwin'};};
  const mac=options();alertYou('approve "PR 31"',{},mac);
  assert.deepEqual(mac.ran.map(([command])=>command),['afplay','osascript']);
  const args=mac.ran[1][1];
  assert.equal(args.at(-2),'approve "PR 31"');assert.ok(args.slice(0,-2).every(arg=>!arg.includes('PR 31')));
  assert.deepEqual(mac.wrote,['\x07']);
  const off=options();alertYou('x',{notification:false,sound:false},off);
  assert.deepEqual([off.ran,off.wrote],[[],['\x07']]);
  const iterm=options({TERM_PROGRAM:'iTerm.app'});notify('approve\x07PR 31',iterm);
  assert.deepEqual([iterm.ran,iterm.wrote],[[],['\x1b]9;BranchValet needs you: approve PR 31\x07']]);
  const linux={...options(),platform:'linux'};alertYou('x',{},linux);assert.equal(linux.ran.length,0);
});

test('every kind has a key or a place to resolve it',()=>{
  for(const [kind,on] of [['stopped','issue'],['resume','pr'],['changes','pr'],['merge','pr']])for(const name of ['issues','prs'])assert.ok(howTo({kind,on,console:name}));
  // The Issues console reaches a PR through its list.
  const how=(kind,on,name)=>howTo({kind,on,console:name});
  assert.deepEqual([how('push','pr','issues'),how('push','pr','prs'),how('conflicts','pr','issues'),how('security','pr','issues'),how('security','issue','issues'),how('stopped','pr','issues'),how('merge','pr','issues')],
    ['p, then u, then P','u, then P','p, then x','p, then U, then resume','U, then resume','p, then D or R','merge']);
  const settings=bridgeFiles(join(tmpdir(),'none-'+process.pid));assert.deepEqual(settings.readSettings(),{notification:true,sound:true,githubLabels:[]});
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {github} from '../src/pr-github.mjs';
import {keepMergeable} from '../src/pr-model.mjs';
import {prSteps,stepOf} from '../src/pr-flow.mjs';
import {consolePart,pullRecord} from '../src/bridge-state.mjs';
import {dashboard as s,duetActions,linkedPrs,menuRows,poll,progress,rowStatus} from '../src/dispatcher.mjs';

const A='a'.repeat(40),B='b'.repeat(40),MIN=60000;
const approve=sha=>({authorAssociation:'OWNER',author:{login:'x'},state:'COMMENTED',commit:{oid:sha},submittedAt:'2026-12-22T10:00:00Z',body:'**Claude review · APPROVE** · x'});
const make=(number,mergeable,head=A,more={})=>({repo:'o/r',number,title:'T',url:'u',state:'OPEN',isDraft:false,isCrossRepository:false,headRefOid:head,baseRefOid:B,headRefName:'agent/issue-7',baseRefName:'main',
  author:{login:'x'},labels:[{name:'agent:codex'}],owners:['codex'],mergeable,reviews:[approve(head)],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[],changedFiles:1,additions:1,deletions:0,...more});
const seen=(pr,now)=>{const {mergeable,mergeCheck}=keepMergeable(pr,now);return [mergeable,mergeCheck];};
const kind=pr=>pullRecord('o/r',{pr,state:{},steps:prSteps({pr,state:{}}),issue:7}).waiting?.kind;

test('a PR with conflicts keeps them until GitHub says otherwise',()=>{
  assert.deepEqual(seen(make(1,'CONFLICTING'),0),['CONFLICTING',undefined]);
  assert.deepEqual(seen(make(1,'UNKNOWN'),MIN),['CONFLICTING','checking']);
  assert.deepEqual(seen(make(1,'UNKNOWN'),99*MIN),['CONFLICTING','late'],'for as long as it takes');
  assert.deepEqual(seen(make(1,'MERGEABLE'),100*MIN),['MERGEABLE',undefined]);
});

test('a PR without conflicts stays ready until GitHub says otherwise',()=>{
  seen(make(2,'MERGEABLE'),0);
  assert.deepEqual(seen(make(2,'UNKNOWN'),MIN),['MERGEABLE','checking']);
  assert.deepEqual(seen(make(2,'UNKNOWN'),99*MIN),['MERGEABLE','late']);
  assert.deepEqual(seen(make(2,'CONFLICTING'),100*MIN),['CONFLICTING',undefined]);
});

test('a new commit does not change the state, and each PR has its own',()=>{
  seen(make(3,'CONFLICTING'),0);
  assert.deepEqual(seen(make(3,'UNKNOWN',B),1),['CONFLICTING','checking'],'only GitHub knows whether they are fixed');
  assert.deepEqual(seen(make(4,'UNKNOWN'),1),['UNKNOWN','checking'],'never known');
  assert.deepEqual(seen({...make(3,'UNKNOWN',B),repo:'o/other'},1),['UNKNOWN','checking']);
  assert.deepEqual(seen({...make(3,'UNKNOWN'),state:'MERGED'},1),['UNKNOWN',undefined]);
});

test('an unknown PR is not ready to merge anywhere',()=>{
  const pr=keepMergeable(make(5,'UNKNOWN'),0),late=keepMergeable(make(5,'UNKNOWN'),6*MIN);
  assert.equal(kind(pr),undefined);assert.equal(kind(late),undefined);
  assert.equal(kind(make(5,'MERGEABLE')),'merge');assert.equal(kind({...make(5,'CONFLICTING'),mergeCheck:'checking'}),'conflicts');
  const merge=pr=>stepOf(prSteps({pr,state:{}}),'Merge');
  assert.deepEqual([merge(pr).status,merge(pr).detail],['pending','GitHub is checking for conflicts']);
  assert.match(merge(late).detail,/has not said/);
  assert.equal(merge({...make(5,'CONFLICTING'),mergeCheck:'checking'}).detail,'Conflicts with main · GitHub is checking again · x Fix conflicts');
});

test('an unknown PR is asked for on its own, which starts the check',async()=>{
  const calls=[];let answer={mergeable:null,head:{sha:A}};
  const git=github('o/ask',async args=>{calls.push(args.join(' '));if(args[0]==='api')return JSON.stringify(answer);
    return JSON.stringify(args[0]==='pr'?[make(8,'UNKNOWN'),make(9,'MERGEABLE')]:[]);});
  const read=async()=>(await git.list([]))[0].mergeable;
  assert.equal(await read(),'UNKNOWN');
  assert.deepEqual(calls.filter(call=>call.startsWith('api')),['api repos/o/ask/pulls/8']);
  answer={mergeable:false,head:{sha:B}};assert.equal(await read(),'UNKNOWN','about another commit');
  answer={mergeable:false,head:{sha:A}};assert.equal(await read(),'CONFLICTING');
  answer={mergeable:null};assert.equal(await read(),'CONFLICTING');
  answer={mergeable:true,head:{sha:A}};assert.equal(await read(),'MERGEABLE');
});

test('the issues, the menu and Duet keep the conflicts after another PR is merged',async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'merge-check-')),saved={PATH:process.env.PATH,DISPATCH_STATE_DIR:process.env.DISPATCH_STATE_DIR};
  const file=name=>join(dir,name),labels=['agent:codex','status:in-review'].map(name=>({name}));
  fs.writeFileSync(file('issues'),JSON.stringify([{number:7,title:'Door',url:'u',updatedAt:'1',assignees:[],labels}]));
  fs.writeFileSync(file('one'),'{"mergeable":null}');
  for(const name of ['authors','slow'])fs.writeFileSync(file(name),'');
  fs.writeFileSync(file('gh'),`#!/bin/sh
case "$1 $2" in "issue list") cat '${file('issues')}'; . '${file('slow')}';; "issue view") echo "{}";; "pr list") cat '${file('prs')}';; "api repos/o/shown/pulls/61") cat '${file('one')}';; "api --paginate"|"api repos/o/shown/issues/7") . '${file('authors')}'; echo '{"number":7,"author_association":"OWNER","user":{"login":"x","type":"User"}}';; *) echo "[]";; esac
`,{mode:0o755});
  fs.writeFileSync(file('docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});
  Object.assign(process.env,{PATH:dir+':'+saved.PATH,DISPATCH_STATE_DIR:dir});
  Object.assign(s,{repo:'o/shown',sel:0,autoDispatch:false,paused:false,launching:false,approval:null,review:null,issues:[],cleanPrs:false,containerStates:{'agent:codex':{agent:'running',proxy:'running'}}});
  s.runners.clear();
  t.after(()=>{for(const [name,value] of Object.entries(saved))if(value===undefined)delete process.env[name];else process.env[name]=value;
    s.issues=[];s.containerStates={};linkedPrs().set([]);fs.rmSync(dir,{recursive:true,force:true});});
  const put=(mergeable,head)=>fs.writeFileSync(file('prs'),JSON.stringify([make(61,mergeable,head)]));
  const state=()=>{const q=s.issues[0];return {short:rowStatus(q,{}).short,x:menuRows().flat().some(item=>item.shortcut==='x'&&/Fix conflicts/.test(item.label)),
    waits:consolePart(progress()).waitingOnYou.filter(item=>item.on==='pr').map(item=>item.kind),fixes:duetActions().some(item=>item.action==='conflicts')};};
  const after=async(mergeable,head)=>{put(mergeable,head);await poll();for(let i=0;i<100;i++){await wait(20);if(linkedPrs().of(7)[0]?.headRefOid===(head||A)&&i>25)break;}return state();};
  const conflicts={short:'! Check PR',x:true,waits:['conflicts'],fixes:true};
  assert.deepEqual(await after('CONFLICTING'),conflicts);
  assert.deepEqual(await after('UNKNOWN'),conflicts,'GitHub has no answer yet');
  assert.deepEqual(await after('CONFLICTING'),conflicts);
  assert.deepEqual(await after('UNKNOWN',B),conflicts,'a new commit');
  // The early read brings the answer, without another poll.
  fs.writeFileSync(file('one'),JSON.stringify({mergeable:true,head:{sha:B}}));
  for(let i=0;i<120&&state().short!=='✓ Ready';i++)await wait(200);
  assert.deepEqual(state(),{short:'✓ Ready',x:false,waits:['merge'],fixes:false});
  // Merged: the PR leaves the list while the issue is still open.
  const merged=async()=>{await poll();await wait(600);return rowStatus(s.issues[0],{}).short;};
  fs.writeFileSync(file('prs'),'[]');
  assert.equal(await merged(),'✓ Ready','the issues were read before the merge');
  assert.equal(await merged(),'No open PR','read again, and still open');
  // The authors cannot be read: what was known of each issue stays.
  s.issues[0].outside='someone';fs.writeFileSync(file('authors'),'exit 1');
  await poll();assert.match(s.error,/Issue authors/);assert.equal(s.issues[0].outside,'someone');
  fs.writeFileSync(file('authors'),'');await poll();assert.equal(s.issues[0].outside,null);
  // A read that started before a change of labels does not undo it.
  fs.writeFileSync(file('slow'),'sleep 0.6');
  const reading=poll();await wait(200);
  await duetActions().find(item=>item.name==='add model:light').run();
  assert.ok(s.issues[0].labels.includes('model:light'));
  await reading;assert.ok(s.issues[0].labels.includes('model:light'));
});

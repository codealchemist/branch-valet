import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripVTControlCharacters as plain} from 'node:util';
import {createConsole} from '../src/pr-console.mjs';
import {dashboard as s,key,menuRows,postReview,useReviewPosts} from '../src/dispatcher.mjs';
import {fakeCheck,fakePosts} from './fake-check.mjs';

const secret='hunter2-'+'z'.repeat(12),mail='ana@corp.org',found=()=>fakeCheck({[secret]:'credential',[mail]:'email'});
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};

test('clean text is posted as it is, a failed check posts nothing',async()=>{
  const sent=[],message={text:'fine',place:'Review',provider:'claude',target:'PR #1',post:text=>sent.push(text)};
  assert.deepEqual(await fakePosts('o/r').send('a',message),{result:1});
  await assert.rejects(fakePosts('o/r',async()=>{throw Error('no scanner');}).send('a',message),/no scanner/);
  assert.deepEqual(sent,['fine']);
});
test('a held text can be decided again when posting fails',async()=>{
  let fail=true;const sent=[],posts=fakePosts('o/r',found());
  const post=text=>{if(fail)throw Error('HTTP 502');sent.push(text);};
  assert.equal((await posts.send('a',{text:'x '+secret+' '+mail,place:'Review',provider:'claude',target:'PR #1',post})).held.length,2);
  const decide=keys=>{const view=posts.view('a');return [...keys].map(k=>view.key(k)).at(-1);};
  assert.equal(decide('xasy'),'saved');
  await assert.rejects(posts.resume('a'),/502/);
  assert.ok(posts.has('a'));fail=false;
  assert.equal(decide('xasy'),'saved');
  await posts.resume('a');
  assert.deepEqual([sent,posts.has('a')],[['x [removed] '+mail],false]);
});

test('the PR console holds a review with private data until U decides it',async()=>{
  const sha='b'.repeat(40),bodies=[],calls=found();
  const pr={number:5,title:'PR',body:'',repo:'o/outbox',url:'u',state:'OPEN',headRefOid:sha,baseRefOid:'a'.repeat(40),baseRefName:'main',headRefName:'topic',labels:[{name:'reviewer:claude'}],
    author:{login:'x'},owners:['codex'],closingIssuesReferences:[],reviewRequests:[],reviews:[],statusCheckRollup:[],files:[],isDraft:false,isCrossRepository:false};
  const app=createConsole({repo:'o/outbox',posts:fakePosts('o/outbox',calls),paint(){},analyze:async()=>'<<<DISPATCHER REVIEW\nAPPROVE\nUses '+secret+' of '+mail+'\nDISPATCHER REVIEW>>>',
    git:{list:async()=>[pr],view:async()=>pr,verify:async()=>pr,diff:async()=>'+x',review:async(_,body,role,provider,event)=>{bodies.push(body);return event;}}});
  await app.refresh();await app.dispatch(pr,'review','claude');
  assert.equal(bodies.length,0);
  assert.deepEqual([calls.calls[0].branch,calls.calls[0].pull,calls.calls[0].texts[0].scope],['main',5,'github:reviews']);
  assert.match(plain(app.render(120,40)),/Privacy review · PR #5 review · 2 findings/);
  app.key('\x1b');
  assert.match(plain(app.render(120,40)),/Privacy \[U\]/);
  app.key('U');for(const k of 'xas')app.key(k);
  assert.match(plain(app.render(120,40)),/Remove 1 and post/);
  await app.key('y');await settle();
  assert.equal(bodies.length,1);
  assert.match(bodies[0],/Claude review · APPROVE[\s\S]*Uses \[removed\] of ana@corp\.org/);
});

test('the Issues console posts a held review only after the decision, and keeps it pending until then',async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'held-')),log=join(dir,'gh.log'),path=process.env.PATH;
  t.after(()=>{process.env.PATH=path;useReviewPosts(null);fs.rmSync(dir,{recursive:true,force:true});});
  fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\necho "$*" >> "'+log+'"\ncase "$1" in api) cat >> "'+log+'";; esac\necho "[]"\n',{mode:0o755});
  process.env.PATH=dir+':'+path;
  const read=()=>fs.existsSync(log)?fs.readFileSync(log,'utf8'):'';
  const q={number:7,title:'x',labels:['agent:codex','status:in-review','review:pending']};
  Object.assign(s,{repo:'o/r',issues:[q],sel:0,menuMode:'main',approval:null,drafting:false,review:null});s.runners.clear();
  const calls=found();useReviewPosts(fakePosts('o/r',calls));
  const run=async(decision,text)=>{
    const logfile=join(dir,decision+'.log');
    fs.writeFileSync(logfile,'BRANCH\n'+s.block.start+'\n'+decision+'\n'+text+'\n'+s.block.end+'\n');
    const r={issue:7,agent:'agent:claude',kind:'review',status:'finished',logfile};
    await postReview(q,{number:9},'agent:claude',r,{head:'c'.repeat(40),base:'main'});
    return r;
  };
  s.block=(await import('../src/task-output.mjs')).reviewBlock;
  const r=await run('REQUEST_CHANGES','Remove '+secret+' of '+mail);
  assert.equal(read(),'','nothing is posted and no label changes');
  assert.equal(r.status,'waiting for your privacy decision');
  assert.deepEqual([calls.calls[0].branch,calls.calls[0].pull],['main',9]);
  assert.match(plain(s.approval.render(120,40)),/PR #9 review · 2 findings/);
  key('\x1b');
  assert.equal(menuRows()[0][0].label,'Review private data');
  assert.match(menuRows()[0].find(item=>item.shortcut==='v').reason,/privacy decision/);
  key('U');for(const k of 'xas')key(k);
  await key('y');
  assert.match(read(),/pulls\/9\/reviews/);
  assert.match(read(),/Remove \[removed\] of ana@corp\.org/);
  assert.doesNotMatch(read(),new RegExp(secret));
  assert.deepEqual(q.labels.toSorted(),['agent:codex','review:complete','status:ready']);
  assert.equal(r.status,'finished');
});

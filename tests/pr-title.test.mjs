import test from 'node:test';
import assert from 'node:assert/strict';
import {issueTitle,publishPr} from '../src/pr-github.mjs';

const setup=()=>{const calls=[];return {calls,gh:async args=>{calls.push(args);return '{"title":"Victory: climb"}';}};};
const pr={repo:'o/r',issue:'1',title:'Victory: climb',branch:'agent/issue-1',base:'main',body:'Summary'};

test('a new PR takes the title of its issue',async()=>{
  const {calls,gh}=setup();
  assert.equal(await issueTitle(gh,'o/r',1),'Victory: climb');
  await publishPr(gh,pr);
  assert.deepEqual(calls[0],['issue','view','1','-R','o/r','--json','title']);
  assert.deepEqual(calls.slice(1),[['pr','create','-R','o/r','--head','agent/issue-1','--base','main','--title','Victory: climb','--body','Summary\n\nFixes #1']]);
  await assert.rejects(issueTitle(async()=>'{}','o/r',1),/title of issue #1/);
});
test('a later push matches the title again, other PRs keep theirs',async()=>{
  const {calls,gh}=setup();
  await publishPr(gh,{...pr,existing:36});
  assert.deepEqual(calls.map(args=>args.slice(0,3)),[['pr','edit','36'],['pr','comment','36']]);
  assert.equal(calls[0].at(-1),'Victory: climb');
  await publishPr(gh,{...pr,existing:40,issue:undefined,title:undefined});
  assert.deepEqual(calls.slice(2).map(args=>args[1]),['comment']);
});

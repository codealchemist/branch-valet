import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePublication,publishDiscussion} from '../src/discussion-publish.mjs';

const old='a'.repeat(40),next='b'.repeat(40);
function fixture(kind='update'){
  const calls=[];
  const args={repo:'org/project',number:3,branch:'topic',expected:old,lease:'session',state:{},
    request:{kind,commit:kind==='update'?next:old,comment:'![Scene](https://example.org/scene.png)'},
    save:()=>calls.push('save'),guard:async()=>calls.push('guard'),
    prepare:use=>use('A\tart/scene.png',async()=>calls.push('push')),check:async()=>calls.push('checks'),
    confirm:async preview=>{calls.push(preview);return true;},post:async body=>calls.push(body)};
  return {args,calls};
}
test('comments require confirmation and post the exact preview without creating a commit',async()=>{
  const {args,calls}=fixture('comment');
  const result=await publishDiscussion(args);
  assert.equal(result.published,true);
  assert.deepEqual(calls.map(item=>typeof item==='object'?item.request.comment:item),
    ['guard',args.request.comment,'guard',args.request.comment,'save']);
  await assert.rejects(publishDiscussion(args),/already been published/);
});
test('updates verify before confirmation, recheck target and push the previewed commit',async()=>{
  const {args,calls}=fixture();
  await publishDiscussion(args);
  assert.deepEqual(calls,['guard','checks',{request:args.request,repo:args.repo,number:3,branch:'topic',files:'A\tart/scene.png'},
    'guard','push','save',args.request.comment,'save']);
});
test('decline, failed checks, and stale targets never publish',async()=>{
  for(const failure of ['decline','checks','stale']){
    const {args,calls}=fixture();
    if(failure==='decline'){args.confirm=async()=>false;assert.equal((await publishDiscussion(args)).published,false);}
    if(failure==='checks'){args.check=async()=>{throw Error('tests failed');};await assert.rejects(publishDiscussion(args),/tests failed/);}
    if(failure==='stale'){
      let guards=0;args.guard=async()=>{if(++guards===2)throw Error('PR changed');};
      await assert.rejects(publishDiscussion(args),/PR changed/);
    }
    assert.ok(!calls.includes('push')&&!calls.includes(args.request.comment));
  }
});
test('a pushed commit with a failed comment can retry the comment separately',async()=>{
  const {args,calls}=fixture();
  args.post=async()=>{throw Error('comment failed');};
  await assert.rejects(publishDiscussion(args),/comment failed/);
  args.expected=next;args.post=async body=>calls.push(body);
  await publishDiscussion(args);
  assert.equal(calls.filter(x=>x==='push').length,1);
  assert.equal(calls.filter(x=>x==='checks').length,1);
  assert.equal(args.state.discussionPublication.posted,true);
});
test('requests reject control sequences and invalid revisions',()=>{
  const {args}=fixture();
  assert.deepEqual(parsePublication(JSON.stringify(args.request)),args.request);
  for(const change of [{comment:'unsafe\x1b[2J'},{comment:'secret\u202Etext'},{commit:'HEAD'},{kind:'merge'}]){
    assert.throws(()=>parsePublication(JSON.stringify({...args.request,...change})));
  }
});

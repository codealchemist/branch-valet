import test from 'node:test';
import assert from 'node:assert/strict';
import {claim,otherOwner,otherPullOwner,people,readPeople} from '../src/owners.mjs';
import {publishPr} from '../src/pr-github.mjs';
import {block} from '../src/pr-model.mjs';
import {issueStatus} from '../src/issue-status.mjs';

const on=(...names)=>({assignees:names.map(login=>({login}))}),me={me:'Ana',several:true};

test('without other people everything is yours and nothing is assigned',async()=>{
  const alone={me:'Ana',several:false};
  assert.equal(otherOwner(on('ben'),alone),'');assert.equal(otherPullOwner({author:{login:'ben'}},[],alone),'');
  assert.equal(await claim('o/r',1,()=>assert.fail('GitHub is not needed'),alone),'');
});

test('you take your issues and the free ones, not the ones of others',()=>{
  assert.deepEqual([on(),on('ana'),on('ben'),on('ben','ana'),on('Copilot')].map(item=>otherOwner(item,me)),['','','ben','','']);
  assert.match(issueStatus({labels:['status:ready'],work:{},other:'ben'}).text,/@ben has it/);
});

test('a pull request belongs to its assignee, then to the owner of its issue, then to its author',()=>{
  const author={login:'ben'};
  assert.equal(otherPullOwner({...on('ana'),author},[on('ben')],me),'');assert.equal(otherPullOwner({...on(),author},[on('ana')],me),'');
  assert.equal(otherPullOwner({...on(),author},[on()],me),'ben');assert.equal(otherPullOwner({...on(),author:{login:'app/copilot-swe-agent',is_bot:true}},[],me),'');
  const pr={number:3,state:'OPEN',isDraft:false,owners:['claude'],labels:[],reviewRequests:[],other:'ben'};
  assert.match(block(pr,'review','codex'),/belongs to @ben/);assert.equal(block({...pr,other:''},'review','codex'),'');
});

test('several people are the ones who can push, and an unknown answer counts as several',async t=>{
  t.after(()=>Object.assign(people,{me:'',several:false,read:0}));
  await assert.rejects(readPeople('o/r',async()=>{throw Error('offline');}));assert.equal(people.several,true);
  const answer=names=>async args=>args[1]==='user'?'ana\n':names;
  await readPeople('o/r',answer('Ana\n'),5);assert.deepEqual({...people},{me:'ana',several:false,read:5});
  await readPeople('o/r',answer('ana\nben\n'),6);assert.equal(people.several,true);
});

// GitHub with one issue. meanwhile runs right after the first assignment of ana.
function issue(assigned=[],meanwhile=()=>{}){
  const now=[...assigned],events=assigned.map((login,i)=>({id:i+1,event:'assigned',assignee:{login}})),calls=[];
  const add=login=>{now.push(login);events.push({id:events.length+1,event:'assigned',assignee:{login}});};
  const run=async args=>{
    if(args.includes('POST')){calls.push('add');meanwhile(add,'before');add('ana');meanwhile(add,'after');return '';}
    if(args.includes('DELETE')){calls.push('remove');now.splice(now.indexOf('ana'),1);return '';}
    if(args.some(arg=>arg.includes('/events')))return JSON.stringify([events]);
    return JSON.stringify(now);
  };
  return {run,calls,now,events};
}
test('a free issue is assigned before the work, and one of another person is left alone',async()=>{
  let github=issue();assert.equal(await claim('o/r',1,github.run,me),'');assert.deepEqual([github.calls,github.now],[['add'],['ana']]);
  github=issue(['ben']);assert.equal(await claim('o/r',1,github.run,me),'ben');assert.deepEqual(github.calls,[]);
  github=issue(['ana']);assert.equal(await claim('o/r',1,github.run,me),'');assert.deepEqual(github.calls,[]);
});

test('of two that take it at once the first one keeps it, and the other removes itself',async()=>{
  let github=issue([],(add,when)=>when==='before'&&add('ben'));
  assert.equal(await claim('o/r',1,github.run,me),'ben');assert.deepEqual([github.calls,github.now],[['add','remove'],['ben']]);
  github=issue([],(add,when)=>when==='after'&&add('ben'));
  assert.equal(await claim('o/r',1,github.run,me),'');assert.deepEqual(github.calls,['add']);
  // Assigned to both by hand: nobody is removed.
  github=issue(['ben','ana']);assert.equal(await claim('o/r',1,github.run,me),'ben');assert.deepEqual(github.calls,[]);
});

test('a new pull request goes to who has the issue',async t=>{
  const calls=[],gh=async args=>{calls.push(args.join(' '));return '';};
  t.after(()=>{delete process.env.BRANCH_VALET_ASSIGN;});
  process.env.BRANCH_VALET_ASSIGN='ana';await publishPr(gh,{repo:'o/r',issue:1,title:'t',branch:'b',base:'main',body:'x'});
  assert.match(calls[0],/^pr create --assignee ana /);
});

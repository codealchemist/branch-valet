import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readShared} from '../src/shared-settings.mjs';

test('the shared settings come from the default branch, and the last ones stay without internet',async t=>{
  const root=mkdtempSync(join(tmpdir(),'shared-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const calls=[],project={repo:'o/game',base:'main'};
  let answer=async()=>({stdout:'{"agents":{"review":1},"autoSend":true}'});
  const read=(from=project)=>readShared(from,{root,run:async(file,args)=>{calls.push(args.join(' '));return answer();}});
  let found=await read();
  assert.match(calls[0],/^api repos\/o\/game\/contents\/\.branch-valet\/config\.json\?ref=main /);
  assert.deepEqual([found.shared.agents,found.problems.length],[{review:1},1]);assert.match(found.problems[0],/"autoSend" is not a setting/);
  assert.match(readFileSync(found.file,'utf8'),/"review":1/);
  answer=async()=>{throw Object.assign(Error('x'),{stderr:'error connecting to api.github.com'});};
  found=await read();assert.deepEqual(found.shared.agents,{review:1});assert.match(found.problems[0],/The last ones are used/);
  assert.match((await read({repo:'o/new',base:'main'})).problems[0],/The defaults are used/);
  answer=async()=>{throw Object.assign(Error('x'),{stderr:'gh: Not Found (HTTP 404)'});};
  found=await read();assert.deepEqual([found.shared.agents,found.problems],[{},[]]);
  assert.equal(calls.length,4);await read({repo:'o/empty',base:''});assert.equal(calls.length,4);
});

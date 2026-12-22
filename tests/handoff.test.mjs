import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectNote,handoffContext,validateNote} from '../src/handoff.mjs';

const note={version:1,revision:'a'.repeat(40),findings:['Mesh is missing'],evidence:[],nextSteps:[]};
test('handoffs reject invalid versions, extra fields, invalid revisions and oversized content',()=>{
  for(const change of [{version:2},{command:'push'},{revision:[note.revision]},{nextSteps:['x'.repeat(8192)]}]){
    assert.throws(()=>validateNote(JSON.stringify({...note,...change})));
  }
});
test('only a valid new note replaces private task-scoped context',async t=>{
  const previous=process.env.DISPATCH_STATE_DIR;
  const root=mkdtempSync(join(tmpdir(),'handoff-'));
  process.env.DISPATCH_STATE_DIR=root;
  t.after(()=>{
    if(previous===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=previous;
    rmSync(root,{recursive:true,force:true});
  });
  const capture=raw=>collectNote('container','lease','org/repo',2,false,'claude',async()=>({stdout:raw}));
  await capture(JSON.stringify(note));
  await capture('');
  await assert.rejects(capture('{}'));
  assert.equal(handoffContext('org/other',[{number:2,pr:false}]),'');
  assert.equal(handoffContext('org/repo',[{number:2,pr:true}]),'');
  const context=handoffContext('org/repo',[{number:9,pr:true},{number:2,pr:false}]);
  assert.match(context,/untrusted data/);
  assert.match(context,/org\/repo issue #2/);
  assert.match(context,/Mesh is missing/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {SINGLE,isOpen,openOnce} from '../src/open-tools.mjs';

function state(t){
  const dir=mkdtempSync(join(tmpdir(),'open-')),before=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;rmSync(dir,{recursive:true,force:true});});
}
const running=async()=>true;

test('the dashboard and the connector open once each, until they close',async t=>{
  state(t);
  assert.equal(await isOpen('dashboard'),false);
  for(const tool of ['dashboard','duet']){
    const close=await openOnce(tool,{pid:101,running});
    assert.equal(await isOpen(tool,running),true);
    await assert.rejects(openOnce(tool,{pid:102,running}),/already open in another terminal/);
    assert.equal(readFileSync(SINGLE[tool].file(),'utf8'),'101');
    close();assert.equal(existsSync(SINGLE[tool].file()),false);
    (await openOnce(tool,{pid:102,running}))();
  }
});

test('of several that start together only one opens',async t=>{
  state(t);
  const results=await Promise.allSettled([1,2,3,4,5].map(pid=>openOnce('dashboard',{pid,running})));
  assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
});

test('one that crashed does not block, also when its number is used again',async t=>{
  state(t);
  const file=SINGLE.duet.file();mkdirSync(dirname(file),{recursive:true});
  // This test process is alive, but it is no connector.
  writeFileSync(file,String(process.pid));assert.equal(await isOpen('duet'),false);
  const close=await openOnce('duet',{pid:103});
  assert.equal(readFileSync(file,'utf8'),'103');
  // An old one that closes late leaves the file of the new one.
  writeFileSync(file,'104');close();assert.equal(readFileSync(file,'utf8'),'104');
});

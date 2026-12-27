import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSize,cutsLargePushes,gitWarning,refused,sizeNote} from '../src/push-size.mjs';
import {explain,failureRecord} from '../src/failure.mjs';
import {errorText} from '../src/workflow.mjs';

const file=(path,bytes)=>({path,bytes});
test('only a push over the limit, or with a file GitHub refuses, is stopped',()=>{
  checkSize({bytes:50e6,files:[file('a',60e6)]});
  assert.throws(()=>checkSize({bytes:50e6+1,files:[file('a.glb',41e6),file('b.png',500000)]}),/50\.0 MB, and the limit is 50 MB\. Largest new files: a\.glb 41\.0 MB, b\.png 0\.5 MB\./);
  assert.throws(()=>checkSize({bytes:1000,files:[file('zeros.bin',(100<<20)+1)]}),/files over 100 MB\. Too large: zeros\.bin 104\.9 MB/);
  assert.throws(()=>checkSize({bytes:128<<20,atLeast:true,files:[]}),/Push too large: over 134\.2 MB/);
});
test('the size is only mentioned when it is more than usual',()=>{
  assert.equal(sizeNote({bytes:1<<20,files:[]}),'');
  assert.equal(sizeNote(undefined),'');
  assert.equal(sizeNote({bytes:1290302,files:[file('docs/a.png',530402),file('b',3e5),file('c',2e5),file('d',1e5)]}),'Push size 1.3 MB · largest new files: docs/a.png 0.5 MB, b 0.3 MB, c 0.2 MB');
});
test('git versions that cut large pushes are recognized',()=>{
  const curl='curl 8.7.1 (x86_64-apple-darwin23.0) libcurl/8.7.1 (SecureTransport) LibreSSL/3.3.6 zlib/1.2.12 nghttp2/1.64.0\n';
  for(const version of ['2.40.1','2.39.3','2.44.0','2.41','2.30.9'])assert.match(cutsLargePushes('git version '+version+'\n',curl),/cannot send a push over 1 MiB\. Update git/,version);
  for(const version of ['2.40.2','2.39.4','2.45.0','2.52.0','2.39.5 (Apple Git-154)','3.0.0'])assert.equal(cutsLargePushes('git version '+version+'\n',curl),'',version);
  assert.equal(cutsLargePushes('git version 2.40.1',curl.replaceAll('8.7.1','8.8.0')),'');
  assert.equal(cutsLargePushes('',''),'');
});
test('the check reads the library of macOS and never fails',async()=>{
  const asked=[],run=async name=>{asked.push(name);return {stdout:name==='git'?'git version 2.40.1':'curl 8.7.1 libcurl/8.7.1'};};
  assert.match(await gitWarning(run,'darwin'),/git 2\.40\.1 with curl 8\.7\.1/);
  assert.deepEqual(asked,['git','/usr/bin/curl']);
  assert.equal(await gitWarning(async()=>{throw Error('missing');}),'');
});
test('a refused upload says its size, and other errors stay as they are',async()=>{
  const stderr='error: RPC failed; HTTP 400 curl 22 The requested URL returned error: 400\nfatal: the remote end hung up unexpectedly\n';
  const error=Object.assign(Error('Command failed'),{stderr,cmd:'git push'}),big={bytes:1290302,files:[]};
  const shown=await refused(error,big,async()=>'git 2.40.1 is old');
  assert.match(errorText(shown),/^GitHub refused the upload \(HTTP 400\)\. The push was 1\.3 MB, within the limit of 50 MB\. git 2\.40\.1 is old\.\nerror: RPC failed/);
  const other=Object.assign(Error('x'),{stderr:'! [rejected] topic (fetch first)'});
  assert.equal(await refused(other,big),other);
});
test('the console and Duet get push-size as the cause',()=>{
  const reason='Push too large: 63.4 MB, and the limit is 50 MB. Largest new files: art/robot.glb 41.0 MB. Nothing was sent to GitHub.';
  const state={provider:'codex',stage:'Awaiting user review',held:true,reason,updated:1,failures:0,history:[],events:[{time:1,name:'Privacy scan'},{time:1,name:'Awaiting user review'}]};
  assert.equal(explain(state).cause,'push-size');
  const record=failureRecord({on:'issue',number:91,state});
  assert.equal(record.cause,'push-size');
  assert.match(record.message,/63\.4 MB.*art\/robot\.glb/);
});

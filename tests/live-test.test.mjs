import test from 'node:test';
import assert from 'node:assert/strict';
import {openIsolated} from '../src/live-test.mjs';

test('live test opens a Chromium-family browser with a throwaway profile',async()=>{
  const calls=[];
  const run=async(command,args)=>{calls.push([command,...args]);if(args[1]==='Google Chrome')throw Error('missing');};
  const browser=await openIsolated('http://127.0.0.1:5000/','/tmp/profile',{platform:'darwin',run,env:{}});
  assert.equal(browser,'Chromium');
  assert.deepEqual(calls[1],['open','-na','Chromium','--args','--user-data-dir=/tmp/profile','--no-first-run','--no-default-browser-check','--new-window','http://127.0.0.1:5000/']);
  assert.equal(await openIsolated('http://x/','/tmp/p',{platform:'linux',run:async()=>{throw Error('none');},env:{}}),null);
});

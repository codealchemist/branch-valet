import test from 'node:test';
import assert from 'node:assert/strict';
import {createRunnerInstaller} from '../src/install-live-test.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('the Docker runner installer offers install and back as menu choices',async()=>{
  const calls=[],app=createRunnerInstaller({folder:'/x/game',write:async()=>{calls.push('install');return {already:false};},quit:now=>calls.push(now?'interrupt':'back')});
  assert.match(app.lines(100).join('\n'),/> Install the Docker runner[^]*Back to the menu/);
  app.key('\x1b[B');assert.match(app.lines(100).join('\n'),/  Install the Docker runner[^]*> Back to the menu/);
  app.key('\r');assert.deepEqual(calls,['back']);
  app.key('\x1b[A');app.key('\r');await tick();
  assert.deepEqual(calls,['back','install']);assert.match(app.lines(100).join('\n'),/Installed: \.branch-valet\/run-in-docker\.sh[^]*Run it with \.branch-valet\/run-in-docker\.sh[^]*Back to the menu/);
  app.key('\r');assert.equal(calls.at(-1),'back');
});

test('a failed install can be retried or left for the menu',async()=>{
  let tries=0;const calls=[],app=createRunnerInstaller({folder:'/x/game',write:async()=>{tries++;if(tries===1)throw Error('File exists.');return {already:true};},quit:()=>calls.push('back')});
  app.key('\r');await tick();assert.match(app.lines(100).join('\n'),/File exists\.[^]*> Try again[^]*Back to the menu/);
  app.key('\r');await tick();assert.match(app.lines(100).join('\n'),/Already installed/);assert.equal(tries,2);
  app.key('\r');assert.deepEqual(calls,['back']);
});

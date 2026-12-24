// Uses disposable local containers. Run from the repository root after building the agent image.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import {browserSession} from '../../../src/browser-session.mjs';
const exec=promisify(execFile);
const docker=async(...args)=>(await exec('docker',args,{timeout:240000})).stdout.trim();
const id=randomUUID(),agent='browser-fixture-'+id;
const image=process.env.AGENT_SANDBOX_IMAGE||'branch-valet-agent-sandbox:local';
await docker('run','-d','--rm','--network','none','--name',agent,'-v',resolve('tools/agent-sandbox/container/browser-tool')+':/usr/local/bin/browser-tool:ro','--entrypoint','sleep',image,'infinity');
let finish;
try{
  await docker('exec','-w','/tmp',agent,'sh','-ec',`mkdir project; cd project; git init; mkdir node_modules; echo '{"scripts":{"dev":"node server.cjs","check":"echo checked"}}' >package.json
echo "require('http').createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end('<button onclick=\\"this.innerText=42\\">try</button>')}).listen(4173,'0.0.0.0')" >server.cjs`);
  finish=browserSession(agent,'/tmp/project',id);
  const command=async(...args)=>JSON.parse(await docker('exec','-e','DISPATCH_LEASE='+id,agent,'browser-tool',...args));
  await docker('exec',agent,'sh','-ec','while ! test -S /tmp/browser-'+id+'.sock; do sleep .1; done');
  await command('open');await command('click','button');assert.equal((await command('text')).text,'42');
  await docker('exec','-w','/tmp/project',agent,'sh','-ec','echo updated > changed.txt');
  await command('sync');
  assert.equal(await docker('exec','live-'+id+'-app','cat','/tmp/app/changed.txt'),'updated');
  await docker('exec','-w','/tmp/project',agent,'rm','changed.txt');
  await command('sync');
  await docker('exec','live-'+id+'-app','test','!','-e','/tmp/app/changed.txt');
  assert.equal((await command('text')).text,'42');
  assert.equal((await command('eval','1+1')).value,'2');
  const tool=(...args)=>docker('exec','-e','DISPATCH_LEASE='+id,agent,'browser-tool',...args);
  assert.match(await tool('run','check'),/checked[\s\S]*exit code 0$/);
  // The agent reads the file that the relay saved.
  assert.match(await docker('exec',agent,'head','-c','4',await tool('screenshot')),/PNG/);
  console.log('Interactive session retained page state. WebGL probe:',await command('webgl'));
}finally{
  try{await finish?.();}finally{await docker('rm','-f',agent);}
}

assert.equal(await docker('ps','-aq','--filter','name=live-'+id),'');
assert.equal(await docker('network','ls','-q','--filter','name=live-'+id),'');

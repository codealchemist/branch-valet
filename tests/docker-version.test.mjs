import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {providers} from '../src/agent-adapters.mjs';
import {MINIMUM,dockerProblem,versionProblem} from '../src/docker-version.mjs';

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
test('a Docker with known ways out of a container is refused',async()=>{
  for(const [engine,platform,old] of [['29.7.0','',false],['29.10.2','Docker Engine - Community',false],['30.0.0-rc.1','',false],['29.6.2','Docker Engine - Community',true],['9.99.9','',true],
    ['29.6.0','Docker Desktop 4.86.0 (1)',false],['29.9.0','Docker Desktop 4.85.1 (1)',true],['','',false]])
    assert.equal(Boolean(versionProblem(engine,platform)),old,engine+' '+platform);
  assert.match(versionProblem('29.6.2'),/29\.6\.2 is too old.*Update it to 29\.7\.0/);
  assert.equal(await dockerProblem(async()=>{throw Error('no docker');}),'');
  const guide=read('tools/agent-sandbox/README.md');
  for(const version of Object.values(MINIMUM))assert.ok(guide.includes(version),'the install guide names '+version);
});
test('images and agent tools have exact versions, and the agents no way to GitHub',()=>{
  for(const file of ['Dockerfile','browser.Dockerfile','proxy.Dockerfile']){
    const text=read('tools/agent-sandbox/'+file);
    assert.match(text,/^FROM [\w.:-]+@sha256:[a-f0-9]{64}$/m,file);assert.doesNotMatch(text,/npm install/,file);
  }
  assert.match(read('tools/agent-sandbox/agent.Dockerfile'),/npm ci /,'the layer of an agent takes its lock file');
  for(const folder of ['browser',...providers.map(id=>'agents/adapters/'+id)]){
    const wanted=JSON.parse(read('tools/agent-sandbox/'+folder+'/package.json')).dependencies,lock=JSON.parse(read('tools/agent-sandbox/'+folder+'/package-lock.json')).packages;
    for(const [name,version] of Object.entries(wanted)){assert.match(version,/^\d+\.\d+\.\d+$/);assert.equal(lock['node_modules/'+name].version,version);}
    for(const [path,item] of Object.entries(lock))if(path)assert.match(item.integrity,/^sha512-/,path);
  }
  assert.doesNotMatch(read('tools/agent-sandbox/proxy/squid.conf'),/github/i);
  for(const id of providers)assert.ok(read('.github/dependabot.yml').includes('/tools/agent-sandbox/agents/adapters/'+id+'\n'),'Dependabot proposes new versions of '+id);
  assert.equal(read('.github/dependabot.yml').match(/default-days: 3/g).length,2);
});

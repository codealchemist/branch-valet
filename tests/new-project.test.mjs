// Work on a repository that has no package.json yet. Runs the real host runner, with local stand-ins for gh, Docker and the agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {noManifests,validateChange} from '../src/approvals.mjs';
import {trustedManifests} from '../src/browser-session.mjs';
import {setup} from './work-runner.mjs';

const real=(version='1.0.0')=>({version,resolved:'https://registry.npmjs.org/x',integrity:'sha512-x'});
const text=pair=>pair.map(item=>JSON.stringify(item));
const project=({pkg={},packages={},deps={three:'1.0.0'}}={})=>text([{name:'g',private:true,type:'module',scripts:{test:'vitest'},dependencies:deps,...pkg},
  {name:'g',lockfileVersion:3,requires:true,packages:{'':{name:'g',dependencies:deps},'node_modules/three':real(),...packages}}]);
const approved=()=>{const [pkg,lock]=noManifests('o/g').map(JSON.parse);pkg.dependencies=lock.packages[''].dependencies={three:'1.0.0'};lock.packages['node_modules/three']=real();return text([pkg,lock]);};

test('the first story of a repository without package.json runs from the request to the pull request',{timeout:120000},async t=>{
  const work=await setup(t,{npm:false,agent:String.raw`
if [ ! -f package.json ]; then
  echo '[{"name":"three","version":"1.0.0","reason":"The 3D scene"}]' > .git/dispatcher-dependencies.json
else
  '${process.execPath}' -e 'const pkg=JSON.parse(fs.readFileSync("package.json"));fs.writeFileSync("package.json",JSON.stringify({...pkg,type:"module",scripts:{test:"vitest"}}))'
  git add -A; git $ID commit -qm 'Set up the project'; echo Done > .git/dispatcher-ready
fi
`});
  await assert.rejects(work.run(),error=>{assert.match(error.stderr,/Dependency approval required/);assert.doesNotMatch(error.stderr,/does not exist/);return true;});
  assert.equal(work.read('installs.log'),'','there was nothing to install before the first package');
  work.accept();
  await assert.rejects(work.run(),/Security review required/);
  assert.deepEqual(work.store.read().pending.items.filter(item=>/^npm script/.test(item)),['npm script test (absent) → vitest']);
  work.accept();await work.run();
  assert.match(await work.published(),/^[0-9a-f]{40}$/);assert.equal(work.read('tests.log'),'tested\n');
});

test('packages that do not fit together go back to the agent with what npm said',{timeout:120000},async t=>{
  const work=await setup(t,{npm:false,agent:`git add -A; git $ID commit -qm Work --allow-empty; echo '[{"name":"three","version":"1.0.0","reason":"The 3D scene"}]' > .git/dispatcher-dependencies.json\n`});
  await assert.rejects(work.run(),/Dependency approval required/);
  writeFileSync(join(work.root,'npm-error'),'npm error code ERESOLVE\nnpm error peer typescript@"<6.1.0" from lint@8.0.0\nnpm error A complete log of this run can be found in: /tmp/_logs/x.log\n');
  work.accept();
  await assert.rejects(work.run(),/Dependency approval required/,'the agent asks again, and the work does not stop on the same error');
  const [first,second]=work.prompts();
  assert.match(first,/no network and no browser/);
  assert.match(second,/none was added[^]*peer typescript@"<6\.1\.0" from lint/);assert.doesNotMatch(second,/_logs/);
  assert.equal(work.store.read().authorized,undefined);
  work.accept();
  await assert.rejects(work.run(),/Dependency approval required/);
  assert.match(work.prompts()[2],/Authorized packages \["three@1\.0\.0"\]/);
});

test('work without package.json at the end goes back to the agent with the reason',{timeout:120000},async t=>{
  const work=await setup(t,{npm:false,agent:'echo more >> notes.txt; git add -A; git $ID commit -qm Notes; echo Done > .git/dispatcher-ready\n'});
  await assert.rejects(work.run());
  assert.match(work.store.read().history[0].log,/no package\.json and no package-lock\.json/);assert.equal(work.read('tests.log'),'');
  assert.match(work.prompts()[1],/no package\.json/);
});

test('a new project may write its manifest, but every registry package needs approval',()=>{
  validateChange(noManifests('o/g'),project({deps:{},packages:{'node_modules/three':undefined}}),{fresh:true});
  validateChange(approved(),project(),{fresh:true});
  const refused=(options,why)=>assert.throws(()=>validateChange(approved(),project(options),{fresh:true}),why);
  refused({deps:{three:'1.0.0',evil:'1.0.0'}},/Request dependency additions/);
  refused({packages:{'node_modules/evil':real()}},/Unexpected manifest or lockfile/);
  refused({packages:{'node_modules/three':real('2.0.0')}},/Unexpected manifest or lockfile/);
  refused({pkg:{overrides:{a:'npm:evil@1'}}},/overrides/);
  refused({pkg:{workspaces:['packages/*']}},/npm workspaces/);
  assert.throws(()=>validateChange(approved(),project()),/Unexpected manifest/,'only while the base branch has none');
});

test('a review can start the app of a new project with the packages that you approved',async()=>{
  const api=async()=>{throw Object.assign(Error('gh'),{stderr:'gh: Not Found (HTTP 404)'});},state=number=>number==="7"?{authorized:{pair:approved()}}:{};
  const ask=found=>trustedManifests(found,{repo:'o/g',pr:8,base:'b',head:'h',branch:'agent/issue-7'},{api,state});
  assert.deepEqual(await ask(project()),project());
  await assert.rejects(ask(project({packages:{'node_modules/evil':real()}})),/were not approved/);
});

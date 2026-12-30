// Work on a repository that has no package.json yet. Runs the real host runner, with local stand-ins for gh, Docker and the agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {decide,noManifests,overrideItems,validateChange} from '../src/approvals.mjs';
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

// The agent asks for one package, in the version of the round: versions[0] first, and so on.
const asks=versions=>`git add -A; git $ID commit -qm Work --allow-empty
round=$(grep -c '^=====$' "$ROOT/agent.log")
set -- ${versions.join(' ')}; shift $((round-1))
echo '[{"name":"three","version":"'$1'","reason":"The 3D scene"}]' > .git/dispatcher-dependencies.json
`;
const vulnerable=(work,list)=>writeFileSync(join(work.root,'vulnerable.json'),JSON.stringify(list));
const needsPackages=work=>assert.rejects(work.run(),/Dependency approval required/);

test('approved packages with known problems go back to the agent, and the next list is approved and checked again',{timeout:120000},async t=>{
  const work=await setup(t,{npm:false,agent:asks(['1.0.0','1.0.1','1.0.2'])});
  vulnerable(work,{'three@1.0.0':{id:'GHSA-aaaa-bbbb-cccc',fixed:'1.0.1'}});
  await needsPackages(work);work.accept();
  await needsPackages(work);
  assert.match(work.prompts()[1],/known problems and none was added[^]*three@1\.0\.0[^]*Reported fixes for three · 1\.0\.1/);
  assert.equal(work.read('installs.log'),'','the vulnerable version was never installed');
  assert.equal(work.store.read().pending.items[0].version,'1.0.1','you approve the new list');
  work.accept();await needsPackages(work);
  const state=work.store.read();
  assert.equal(state.vulnerable,undefined,'the next request starts from zero');
  assert.match(state.authorized.pair[0],/"three": "1\.0\.1"/);assert.equal(work.read('installs.log'),'installed\n');
});

test('what the agent cannot fix reaches you with the reason, and you can still accept it',{timeout:120000},async t=>{
  const bad=id=>({id,fixed:''}),run=async(versions,list,returns)=>{
    const work=await setup(t,{npm:false,agent:asks(versions)});
    vulnerable(work,list);
    await needsPackages(work);
    for(let round=0;round<returns;round++){work.accept();await needsPackages(work);}
    work.accept();
    await assert.rejects(work.run(),/Security review required/);
    assert.equal(work.prompts().length,returns+1);assert.equal(work.read('installs.log'),'');
    return work;
  };
  // The same list again: nothing to gain from a second round.
  const same=await run(['1.0.0','1.0.0','1.0.0'],{'three@1.0.0':bad('GHSA-aaaa-bbbb-cccc')},1);
  const {items}=same.store.read().pending;
  assert.match(items[0],/No fix version reported/);assert.match(items.at(-1),/already had 1 of 2 rounds/);
  same.accept();await needsPackages(same);
  assert.equal(same.read('installs.log'),'installed\n');
  // Always another problem: two rounds, then you.
  await run(['1.0.0','1.0.1','1.0.2','1.0.3'],{'three@1.0.0':bad('GHSA-aaaa-bbbb-cccc'),'three@1.0.1':bad('GHSA-aaaa-bbbb-dddd'),'three@1.0.2':bad('GHSA-aaaa-bbbb-ffff')},2);
  // Malicious code is always your decision, at once.
  await run(['1.0.0'],{'three@1.0.0':bad('MAL-2026-1')},0);
});

test('overrides are approved one by one with the packages, and only then used',{timeout:120000},async t=>{
  const agent=versions=>`round=$(grep -c '^=====$' "$ROOT/agent.log"); set -- ${versions.join(' ')}; shift $((round-1))
if [ "$1" = done ]; then echo Done > .git/dispatcher-ready
else
  '${process.execPath}' -e 'const pkg=fs.existsSync("package.json")?JSON.parse(fs.readFileSync("package.json")):{name:"r",private:true};if(process.argv[1]==="none")delete pkg.overrides;else pkg.overrides={parent:{".":"7.0.0",child:process.argv[1]}};fs.writeFileSync("package.json",JSON.stringify(pkg,null,2))' "$1"
  echo '[{"name":"three","version":"1.0.0","reason":"The 3D scene"}]' > .git/dispatcher-dependencies.json
fi
git add -A; git $ID commit -qm Work --allow-empty
`;
  const names=work=>work.store.read().pending.items.map(item=>item.name+'@'+item.version);
  const work=await setup(t,{npm:false,agent:agent(['4.1.2','done'])});
  await needsPackages(work);
  assert.deepEqual(names(work),['three@1.0.0','parent@7.0.0','parent > child@4.1.2']);
  work.accept();await work.run();
  assert.match(work.store.read().authorized.pair[0],/"child": "4\.1\.2"/);assert.equal(work.read('installs.log'),'installed\n');
  // Declined: nothing is installed, and the agent has to take it out.
  const no=await setup(t,{npm:false,agent:agent(['4.1.2','none'])});
  await needsPackages(no);
  decide(no.store,no.store.read().pending.id,new Set([0]),'Without overrides');
  await needsPackages(no);
  assert.match(no.prompts()[1],/declined these overrides: parent@7\.0\.0, parent > child@4\.1\.2/);
  assert.deepEqual(names(no),['three@1.0.0']);
  // Like issue 6: the work stopped with overrides in a commit. It goes on from there.
  const old=await setup(t,{npm:false,agent:agent(['4.1.2','4.1.2'])});
  await needsPackages(old);
  const state=old.store.read();delete state.pending;old.store.save(state);
  await needsPackages(old);
  assert.match(old.prompts()[1],/not approved yet/);assert.equal(names(old).length,3);
  // Finished work cannot bring overrides that nobody approved.
  const sneaky=await setup(t,{npm:false,agent:agent(['4.1.2','4.1.2']).replace(/echo '\[.*dependencies\.json/,'echo Done > .git/dispatcher-ready')});
  await assert.rejects(sneaky.run(),/"overrides" of package\.json were not approved/);
  assert.equal(sneaky.prompts().length,2);
  // Another package under the same name goes back with the reason, once, and you never see it.
  const swap=await setup(t,{npm:false,agent:agent(['npm:evil@1.0.0','4.1.2'])});
  await needsPackages(swap);
  assert.match(swap.prompts()[1],/cannot go on like this[^]*Aliases, ranges, addresses and files are refused/);
  assert.equal(names(swap)[2],'parent > child@4.1.2');
  const stubborn=await setup(t,{npm:false,agent:agent(['npm:evil@1.0.0','npm:evil@1.0.0','4.1.2'])});
  await assert.rejects(stubborn.run(),/exact versions/);
  await needsPackages(stubborn);
  assert.match(stubborn.prompts()[2],/exact versions/,'and a resume can still correct it');
});

test('overrides take only exact versions of the registry',()=>{
  assert.deepEqual(overrideItems({a:'1.0.0','b@^2':{c:'2.0.0-rc.1'}}).map(item=>item.name+'@'+item.version),['a@1.0.0','b@^2 > c@2.0.0-rc.1']);
  for(const bad of [{a:'^1.0.0'},{a:'npm:evil@1.0.0'},{a:'git+https://x.test/a'},{a:'$b'},{a:'file:../a'},{a:null},{a:['1.0.0']},[],{'.':'1.0.0'},{'a > b':'1.0.0'}])assert.throws(()=>overrideItems(bad),/exact versions/,JSON.stringify(bad));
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
  refused({pkg:{overrides:{a:'npm:evil@1'}}},/exact versions/);
  refused({pkg:{overrides:{a:'1.0.0'}}},/not approved/);
  refused({pkg:{workspaces:['packages/*']}},/npm workspaces/);
  assert.throws(()=>validateChange(approved(),project()),/Unexpected manifest/,'only while the base branch has none');
});

test('a review can start the app of a new project with the packages that you approved',async()=>{
  const api=async()=>{throw Object.assign(Error('gh'),{stderr:'gh: Not Found (HTTP 404)'});},state=number=>number==="7"?{authorized:{pair:approved()}}:{};
  const ask=found=>trustedManifests(found,{repo:'o/g',pr:8,base:'b',head:'h',branch:'agent/issue-7'},{api,state});
  assert.deepEqual(await ask(project()),project());
  await assert.rejects(ask(project({packages:{'node_modules/evil':real()}})),/were not approved/);
});

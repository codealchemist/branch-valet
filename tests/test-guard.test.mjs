import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {compareTests,explained,guardLog,guardReview,guardSummary,inspectTests,mask,readReasons,readTests,reviewNote,unexplained,watched} from '../src/test-guard.mjs';
import {explain,failureLines,testFailures} from '../src/failure.mjs';
import {workflow} from '../src/workflow.mjs';

const exec=promisify(execFile);
const files=object=>new Map(Object.entries(object));
const compare=(before,after,file='tests/a.test.js')=>compareTests(files({[file]:before}),files({[file]:after}));
const kinds=(before,after,file)=>compare(before,after,file).findings.map(({test,kind})=>kind+' '+test);
const DOOR=`import test from 'node:test';
test('door opens',()=>{
  assert.equal(door.open,true);
  assert.equal(door.speed,3);
});
test('door closes',async t=>{
  assert.match(door.log,/closed (now)/);
});
`;

test('tests and checks are read past comments, strings, templates and regular expressions',()=>{
  const {blocks,checks}=readTests(`// test('in a comment',()=>{})
const text="it('in a string',()=>{})",re=/['"(]/;
describe('group',()=>{
  it.each([[1],[2]])('adds %i',n=>{expect(sum(n)).resolves.not.toBe(\`)\${n+'}'}\`);});
  it('unclosed )',()=>{assert.ok(re.test("("));});
});
function ok(name,value){if(!value)throw Error(name);}
ok(\`crew stops (\${n})\`,n===3&&stopped);`);
  assert.deepEqual(blocks.map(block=>[block.name,block.group,block.checks.map(check=>check.matcher)]),[['group',true,[]],['adds %i',false,['not.toBe']],['unclosed )',false,['assert.ok']]].map(([a,b,c])=>[a,b,c.map(name=>name==='assert.ok'?'ok':name)]));
  assert.deepEqual(checks.map(check=>check.name),['crew stops (${})']);
  const source='a("x // y") /* b */ + /[/"]/ // c';
  assert.equal(mask(source).length,source.length);
  assert.equal(mask(source).replace(/ +/g,' ').trim(),'a(" ") + / /');
});

test('normal work on tests is not reported',()=>{
  const same=(after,file)=>assert.deepEqual(kinds(DOOR,after,file),[]);
  same(DOOR);
  same(DOOR+"test('new',()=>{assert.ok(door);});\n");
  same(DOOR.replaceAll('  ','    ').replace("test('door opens'","\n\n// Why\ntest('door opens'"));
  same(DOOR.replace('door opens','the door opens fast'));
  same(DOOR.replace('assert.equal(door.speed,3)','assert.equal(door.speed,4)'));
  same(DOOR.replace('assert.equal(door.open,true)','assert.ok(door.open===true)'));
  same(DOOR.replace('assert.equal(door.open,true);','assert.equal(door.open,true);assert.ok(door.light);'));
  // Two tests became one, and one moved to another file.
  same(DOOR.replace(/\}\);\ntest\('door closes',async t=>\{\n/,''));
  const [open,close]=[DOOR.slice(0,DOOR.indexOf("test('door closes'")),DOOR.slice(DOOR.indexOf("test('door closes'"))];
  assert.deepEqual(compareTests(files({'tests/a.test.js':DOOR}),files({'tests/a.test.js':open,'tests/b.test.js':close})).findings,[]);
  assert.deepEqual(compareTests(files({'tests/a.test.js':DOOR}),files({'tests/door.test.js':DOOR})).findings,[]);
});

test('a changed expected value is a note for the reviewer, not a stop',()=>{
  const {findings,notes}=compare(DOOR,DOOR.replace('door.speed,3','door.speed,4'));
  assert.deepEqual([findings,notes],[[],[{file:'tests/a.test.js',test:'door opens',text:'was assert.equal(door.speed,3) · now assert.equal(door.speed,4)'}]]);
});

test('every way to weaken a test is reported once',()=>{
  const cases=[
    [DOOR.replace(/test\('door closes'[\s\S]*/,''),'deleted door closes'],
    [DOOR.replace(/test\('door closes'[\s\S]*/,m=>'/*'+m+'*/'),'deleted door closes'],
    [DOOR.replace('  assert.equal(door.speed,3);\n',''),'fewer door opens'],
    [DOOR.replace('assert.equal(door.speed,3)','// assert.equal(door.speed,3)'),'fewer door opens'],
    [DOOR.replace('assert.equal(door.speed,3)','assert.ok(door.speed)'),'looser door opens'],
    [DOOR.replace('assert.equal(door.speed,3)','assert.notEqual(door.speed,undefined)'),'looser door opens'],
    [DOOR.replace("test('door opens'","test.skip('door opens'"),'off door opens'],
    [DOOR.replace("test('door opens'","test.only('door opens'"),'off door opens'],
    [DOOR.replace("test('door opens'","xtest('door opens'"),'off door opens'],
    [DOOR.replace("'door opens',","'door opens',{skip:true},"),'off door opens'],
    [DOOR.replace("'door opens',","'door opens',{skip:!process.env.CI},"),'off door opens'],
    [DOOR.replace('async t=>{\n',"async t=>{\n  t.skip('later');\n"),'off door closes']
  ];
  for(const [after,expected] of cases)assert.deepEqual(kinds(DOOR,after),[expected],after);
  assert.deepEqual(compareTests(files({'tests/a.test.js':DOOR}),files({})).findings.map(({kind,was})=>[kind,was]),[['file',['door opens','door closes']]]);
  // A test file renamed to something that no runner picks up.
  assert.deepEqual(compareTests(files({'tests/a.test.js':DOOR}),files({'tests/a.old.js':DOOR})).findings.map(item=>item.kind),['file']);
  assert.deepEqual(compareTests(files({'pkg/test_door.py':'def test_open(): assert door'}),files({})).findings.map(item=>item.kind),['file']);
});

// The format of horizon-shelter: no test blocks, each check has a name.
test('checks with a name count as tests of their own',()=>{
  const game="ok(`crew rests (${n} h)`, n === 3 && calm);\nok('storm ends', storm.left === 0);\n",file='sim-tests/crew.test.ts',of=after=>kinds(game,after,file);
  assert.deepEqual(of(game.replace('${n} h','${n} hours')),[]);
  assert.deepEqual(of(game.replace('n === 3 && calm','n === 5 && calm')),[]);
  assert.deepEqual(of(game.replace('storm.left === 0','storm.left === 0 && calm')),[]);
  assert.deepEqual(compare("ok('saves', n >= 7 && n <= 18);","ok('saves', n === 18);",file).findings,[],'one exact value is not looser than a range');
  assert.deepEqual(of(game.replace(/ok\('storm.*/,'')),['check storm ends']);
  for(const looser of ['n >= 3 && calm','n === 3','n === 3 && calm || true','true'])assert.deepEqual(of(game.replace('n === 3 && calm',looser)),['looser crew rests (${} h)'],looser);
});

test('lower limits in a config file are reported, and stricter ones are not',()=>{
  const config="export default {test:{retry:0,exclude:['dist'],coverage:{thresholds:{lines:80,branches:70}}}};",file='vitest.config.ts';
  const of=(a,b)=>compare(config,config.replace(a,b),file).findings.map(item=>item.text);
  assert.deepEqual(of('lines:80','lines:60'),['lines lowered to 60']);
  assert.deepEqual(of('lines:80,','// lines:80,\n'),['lines lowered to nothing']);
  assert.deepEqual(of('retry:0','retry:3'),['retry raised to 3']);
  assert.deepEqual(of("['dist']","['dist','tests/door.test.js']"),['exclude now has tests/door.test.js']);
  assert.deepEqual(of('retry:0','passWithNoTests:true'),['passWithNoTests raised to 1']);
  assert.deepEqual(of('lines:80','lines:90'),[]);
  assert.deepEqual(['src/a.js','tests/a.js','src/a.test.ts','sim-tests/setup.ts','docs/tests.md','package.json','src/latest.js'].map(watched),[false,true,true,true,false,true,false]);
});

test('each change needs its own reason, and another change of the same test needs a new one',()=>{
  const found=compare(DOOR,''),reason=[{file:'./tests/a.test.js',test:'Door  "opens"',reason:'The issue removes the door.'}];
  const first=explained('1',found,readReasons(JSON.stringify(reason)));
  assert.deepEqual(first.changes.map(item=>[item.test,item.reason]),[['door closes',undefined],['door opens','The issue removes the door.']]);
  assert.equal(unexplained(first).length,1);
  const second=explained('2',found,readReasons('[{"file":"tests/a.test.js","test":"door closes","reason":"Also removed."}]'),first);
  assert.equal(unexplained(second).length,0,'the first reason is remembered');
  assert.equal(unexplained(explained('3',compare(DOOR,DOOR.replace("test('door opens'","test.skip('door opens'")),[],second)).length,1);
  assert.deepEqual(['nope','{}','[{"file":"a"}]','[{"file":"a","reason":" . "}]','[null]'].flatMap(readReasons),[]);
  // A reason for a file does not cover a test in it that is only named elsewhere.
  assert.equal(unexplained(explained('4',found,readReasons('[{"file":"tests/a.test.js","reason":"Cleanup of the file."}]'))).length,2);

  const log=guardLog(first),state={stage:'Awaiting user review',held:true,failures:3,repair:'x',reason:'Verification failed three times. Awaiting user review.',history:[{sha:'1',result:'Failed',log}],updated:1};
  assert.match(log,/^Test guard: 1 change to the existing tests without a reason\. The tests did not run\.\n✖ tests\/a\.test\.js · door closes · test deleted\n {4}was: assert\.match/);
  assert.deepEqual(testFailures(log).tests,['tests/a.test.js · door closes · test deleted']);
  assert.equal(explain(state).cause,'tests');
  assert.match(failureLines(state).join('\n'),/Cause {2}1 change to the existing tests without a reason, after 3 attempts\n {2}✗ tests\/a\.test\.js · door closes/);

  assert.equal(guardSummary(second),'\n\n## Changes to existing tests\n\n- `tests/a.test.js` · `door opens` · `test deleted`, was `assert.equal(door.open,true)` and 1 more. Reason: The issue removes the door.\n- `tests/a.test.js` · `door closes` · `test deleted`, was `assert.match(door.log,/closed (now)/)`. Reason: Also removed.');
  assert.match(guardReview(second,'2'),/Request changes if a test was deleted[\s\S]*<untrusted_test_changes>[\s\S]*Also removed/);
  assert.equal(guardReview(second,'another commit'),'');
});

async function repository(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'test-guard-'))),dir=join(root,'work');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(dir);
  const git=async(...args)=>(await exec('git',['-C',dir,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args])).stdout.trim();
  const commit=async(changes,message='change')=>{
    for(const [name,text] of Object.entries(changes)){mkdirSync(dirname(join(dir,name)),{recursive:true});writeFileSync(join(dir,name),text);}
    await git('add','.');await git('commit','-qm',message);return git('rev-parse','HEAD');
  };
  await git('init','-q','-b','main');
  const base=await commit({'package.json':'{"name":"x","version":"1.0.0"}','package-lock.json':'{"name":"x","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"x","version":"1.0.0"}}}','tests/a.test.js':DOOR},'base');
  return {root,dir,git,commit,base};
}
test('a merge may take over what one side did to a test, and nothing else',async t=>{
  const {git,commit,base}=await repository(t);
  const theirs=await commit({'tests/a.test.js':DOOR.replace('  assert.equal(door.speed,3);\n','')});
  await git('switch','-qc','topic',base);
  const ours=await commit({'tests/b.test.js':"test('window',()=>{assert.ok(1===w);});\n"});
  await git('merge','-q','--no-edit',theirs);
  const check=async(attempts=[])=>(await inspectTests({git,sha:await git('rev-parse','HEAD'),sides:[theirs,ours],attempts})).findings.map(item=>[item.kind,item.test,item.known]);
  assert.deepEqual(await check(),[['fewer','door opens',true]]);
  const merged=await git('rev-parse','HEAD');
  await commit({'tests/b.test.js':''});
  assert.deepEqual(await check(),[['deleted','window',false],['fewer','door opens',true]].sort((a,b)=>a[2]-b[2]));
  // The new test of an attempt that failed cannot just disappear in the next one.
  await git('reset','-q','--hard',merged);
  const failed=await commit({'tests/c.test.js':"test('handle',()=>{assert.equal(h,1);});\n"});
  await commit({'tests/c.test.js':"test.skip('handle',()=>{assert.equal(h,1);});\n"});
  assert.deepEqual(await check(),[['off','handle',false],['fewer','door opens',true]]);
  assert.deepEqual((await check([failed,'f'.repeat(40)])).filter(item=>!item[2]),[['off','handle',false]]);
});

// Runs the real host runner on an issue. docker, gh and the agent are local stand-ins.
async function runner(t){
  const data=await repository(t),{root,dir,git,base}=data,remote=join(root,'remote.git'),bin=join(root,'bin'),state=join(root,'state');
  await exec('git',['clone','-q','--bare',dir,remote]);await git('remote','add','origin','https://github.com/o/r.git');
  await git('switch','-qc','agent/issue-7');
  mkdirSync(bin);
  writeFileSync(join(bin,'gh'),`#!/bin/sh
case "$*" in
  "repo view "*) echo '{"defaultBranchRef":{"name":"main"}}';;
  "api repos/o/r/commits/main") echo '{"sha":"${base}"}';;
  "pr list "*) echo '[]';;
  "issue view "*) echo '{"title":"Remove the door"}';;
  "issue edit "*) ;;
  "pr create "*) for last; do :; done; printf '%s' "$last" > '${root}/body';;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac
`);
  writeFileSync(join(bin,'docker'),`#!/bin/sh
case "$1 $*" in
  "info "*) echo 17179869184; exit;; "stats "*|"volume "*) exit;;
  "run "*"--network none --name pr-tests-"*) cat >/dev/null; echo ran >> '${root}/tests.log'; exit;;
  "run "*pr-tests-*) cat >/dev/null; exit;;
  "run "*"tar -czf -"*) cat >/dev/null; cd '${root}'; mkdir -p empty/node_modules; tar -czf - -C empty node_modules; exit;;
  "run "*) exec '${process.execPath}' '${fileURLToPath(new URL('./fake-scanner.mjs',import.meta.url))}' "$@";;
  "exec "*) shift;; *) echo "no docker $*" >&2; exit 9;;
esac
while :; do case "$1" in -w) shift 2;; -e) case "$2" in *=*) export "$2";; esac; shift 2;; -i) shift;; *) break;; esac; done
shift
cd '${dir}'
unset GIT_DIR
[ "$4" != open ] || set -- "$1" "$2" "$3" open '${dir}' "$6"
if [ "$1" = /usr/local/bin/agent-entrypoint ]; then printf '%s\\n=====\\n' "$5" >> '${root}/agent.log'; . '${root}/agent.sh'; exit; fi
case "$*" in *.git/hooks*) exit 0;; esac
exec "$@"
`);
  for(const name of ['gh','docker'])chmodSync(join(bin,name),0o755);
  const file=fileURLToPath(new URL('../src/implementation.mjs',import.meta.url));
  const run=()=>exec(process.execPath,[file,'box','image','key','work','claude','o/r','7','Do it'],{timeout:60000,env:{...process.env,TMPDIR:'/tmp',GH_TOKEN:'fixture',
    PATH:bin+':'+process.env.PATH,DISPATCH_STATE_DIR:state,DISPATCH_MANUAL:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.invalid',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.invalid',
    GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git'}});
  const turns=()=>readFileSync(join(root,'agent.log'),'utf8').split('\n=====\n').slice(0,-1);
  return {...data,run,turns,store:workflow('o/r',7,false,state)};
}
test('issue work that deletes a test goes back to its agent, and the PR shows the reason',async t=>{
  const {root,run,turns,store}=await runner(t);
  writeFileSync(join(root,'agent.sh'),`
if [ ! -e '${root}/once' ]; then
  touch '${root}/once'; : > tests/a.test.js; git commit -qam 'Remove the door'
else
  echo '[{"file":"tests/a.test.js","test":"door opens","reason":"The issue removes the door."},{"file":"tests/a.test.js","test":"door closes","reason":"The issue removes the door."}]' > .git/dispatcher-test-changes.json
fi
echo 'Removed the door.' > .git/dispatcher-ready
`);
  await run();
  const [first,second,...more]=turns();
  assert.equal(more.length,0);
  assert.match(first,/dispatcher-test-changes\.json/,'the agent knows the rule from the start');
  assert.match(second,/without a reason[\s\S]*✖ tests\/a\.test\.js · door opens · test deleted/);
  assert.equal(readFileSync(join(root,'tests.log'),'utf8'),'ran\n','the tests did not run for the first attempt');
  const {stage,history,testChanges}=store.read();
  assert.deepEqual([stage,history.map(item=>item.result),testChanges.changes.length],['Published',['Failed','Passed'],2]);
  // The reviewer of that commit gets them too, whichever console starts the review.
  const before=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=join(root,'state');
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;});
  assert.match(reviewNote('o/r',testChanges.sha,9,7),/Request changes if[\s\S]*The issue removes the door/);
  assert.equal(reviewNote('o/r','0'.repeat(40),9,7),'');
  assert.match(readFileSync(join(root,'body'),'utf8'),/^Removed the door\.\n\n## Changes to existing tests\n\n- `tests\/a\.test\.js` · `door opens` · `test deleted`[\s\S]*Reason: The issue removes the door\.[\s\S]*Dispatcher verification passed/);
});
test('work that touches the changelog goes back once, and then stops before the push',async t=>{
  const {root,run,turns,store}=await runner(t);
  writeFileSync(join(root,'agent.sh'),`
if [ ! -e '${root}/once' ]; then touch '${root}/once'; echo '# Changelog' > CHANGELOG.md; echo work > work.txt; git add .; git commit -qm 'Work and changelog'
else git rm -q CHANGELOG.md; git commit -qm 'Take out the changelog'; fi
echo 'Did it.' > .git/dispatcher-ready
`);
  await run();
  const [first,second,...more]=turns();
  assert.equal(more.length,0);assert.match(first,/Never change CHANGELOG\.md or the version/);assert.match(second,/It adds CHANGELOG\.md\. Only a release pull request does that/);
  assert.deepEqual([store.read().stage,store.read().failures],['Published',0]);
});
test('a changelog that stays in the work is not pushed',async t=>{
  const {root,run,turns,store}=await runner(t);
  writeFileSync(join(root,'agent.sh'),`echo x >> CHANGELOG.md; git add .; git commit -qm 'Work'; echo 'Did it.' > .git/dispatcher-ready`);
  await assert.rejects(run(),/It adds CHANGELOG\.md[^]*Take that out/);
  assert.equal(turns().length,2);assert.equal(store.read().stage,'Awaiting user review');
});
test('private data in a reason stops before the push',async t=>{
  const {root,run,store}=await runner(t),address=['ana','acme-corp.io'].join('@');
  writeFileSync(join(root,'agent.sh'),`
: > tests/a.test.js; git commit -qam 'Remove the door'
echo '[{"file":"tests/a.test.js","test":"door opens","reason":"Asked by ${address}."},{"file":"tests/a.test.js","test":"door closes","reason":"Same."}]' > .git/dispatcher-test-changes.json
echo 'Removed the door.' > .git/dispatcher-ready
`);
  await assert.rejects(run(),/Privacy review required/);
  assert.deepEqual(store.read().pending.items.map(item=>item.type),['email']);
});

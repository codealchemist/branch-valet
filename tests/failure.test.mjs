import test from 'node:test';
import assert from 'node:assert/strict';
import {testRun} from '../src/pr-flow.mjs';
import {noteFailure} from '../src/pr-checks.mjs';
import {spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bridgeFiles,startBridge} from '../src/bridge.mjs';
import {causeLine,explain,failureLines,failureRecord,failures,keyLine,testFailures} from '../src/failure.mjs';
import {offered} from '../src/duet-tools.mjs';
import {errorText,graph,verifyLoop,workflow} from '../src/workflow.mjs';

// The formats were copied from real runs. Colors lost their first character in clean().
const NODE=`> door-game@1.0.0 test
> node --test

 [31m✖ the door opens with the red key [90m(3.39ms) [39m [39m
✔ the door closes (0.1ms)
ℹ tests 2
ℹ fail 1

✖ failing tests:

✖ the door opens with the red key (3.39ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

  1 !== 2

      at file:///tmp/project/tests/door.test.js:3:9
    actual: 1,
    expected: 2,
npm error Lifecycle script failed`;

test('the failed tests and their errors are found in the output of each runner',()=>{
  assert.deepEqual(testFailures(NODE),{script:'test',failed:1,tests:['the door opens with the red key'],
    output:['AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:','actual: 1,','expected: 2,']});
  const names=log=>{const {failed,tests}=testFailures(log);return [failed,...tests];};
  assert.deepEqual(names("not ok 1 - opens\n  ---\n  error: 'boom'\n# fail 1"),[1,'opens']);
  assert.deepEqual(names('   × opens slowly 4ms\n FAIL  v.test.js > door > opens slowly\nError: x\n      Tests  1 failed | 1 passed (2)'),[1,'v.test.js > door > opens slowly']);
  assert.deepEqual(names('FAIL ./j.test.js\n  ● door › opens slowly\n    Expected: 2\nTests:       1 failed, 1 passed, 2 total'),[1,'door › opens slowly']);
  assert.deepEqual(names('    1) opens slowly\n  1 failing\n  1) door\n       opens slowly:\n     Error'),[1,'door > opens slowly']);
  assert.deepEqual(names('FAILED tests/test_door.py::test_open - assert 1 == 2\n==== 1 failed, 2 passed in 0.1s ===='),[1,'tests/test_door.py::test_open']);
  assert.deepEqual(testFailures("> x@1.0.0 typecheck\n> tsc\n\nsrc/a.ts(1,7): error TS2322: Type 'string' is not assignable."),{script:'typecheck',failed:1,tests:["src/a.ts(1,7): error TS2322: Type 'string' is not assignable."],output:[]});
  assert.deepEqual(testFailures("/tmp/project/bad.js\n  1:1  error  'foo' is not defined  no-undef\n✖ 1 problem (1 error, 0 warnings)").output,["bad.js:1:1 error 'foo' is not defined no-undef"]);
  assert.deepEqual(testFailures('building\nCould not resolve ./nope.js\nnpm error code 1').output,['Could not resolve ./nope.js']);
  assert.deepEqual(testFailures(undefined),{script:undefined,failed:0,tests:[],output:[]});
});

function folder(t){const dir=mkdtempSync(join(tmpdir(),'failure-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;}
// The real loop with a check that always fails.
async function threeFailures(t,log){
  const store=workflow('o/r',40,false,folder(t));
  await assert.rejects(verifyLoop(store,{provider:'codex',implement:async(repair,stage)=>{stage('Implementation');return 'c'.repeat(40);},verify:async()=>({ok:false,log})}));
  return store.read();
}

test('three failed checks name the test instead of the number of attempts',async t=>{
  const state=await threeFailures(t,NODE);
  assert.equal(causeLine(state),'1 test failed in npm run test, after 3 attempts · the door opens with the red key');
  assert.match(graph(state),/Stopped at {2}Verification 3\/3\nCause {2}1 test failed[^\n]*\n {2}✗ the door opens with the red key\n {4}AssertionError/);
  assert.match(graph(state),/✗ {2}Verification +Stopped at Verification 3\/3/);
  assert.doesNotMatch(graph({...state,held:false,stage:'Implementation'}),/Stopped at/,'an agent works on it');
  const record=failureRecord({on:'issue',number:40,state});
  assert.deepEqual([record.outcome,record.step,record.cause,record.message],['failed','Verification 3/3','tests',undefined]);
  assert.deepEqual([record.checks.attempts,record.checks.failed,record.checks.tests],[3,1,['the door opens with the red key']]);
});

test('each kind of stop has its cause, also in records of earlier versions',()=>{
  const held=(step,reason,more={})=>({stage:'Awaiting user review',held:true,reason,history:[],failures:0,events:[{name:'Dependencies'},{name:step},{name:'Awaiting user review'}],...more});
  const cause=state=>{const {step,cause}=explain(state);return [step,cause];};
  assert.deepEqual(cause(held('Installing dependencies','npm error code E404')),['Installing dependencies','error']);
  assert.deepEqual(cause(held('Implementation','Agent exited 1')),['Implementation','agent']);
  assert.deepEqual(cause(held('Implementation','Agent stopped without submitting. Inspect')),['Implementation','no-submission']);
  assert.deepEqual(cause(held('Verification','offline',{history:[{sha:'a',result:'Infrastructure',log:'offline'}]})),['Verification','environment']);
  assert.deepEqual(cause({stage:'Implementation',interrupted:{by:'you'}}),['Implementation','interrupted']);
  for(const state of [undefined,{},{stage:'Published'}])assert.equal(explain(state),null);
  const repairing=failureRecord({on:'issue',number:1,state:held('Repair 1/2','Agent exited 1',{failures:1,repair:'x',history:[{sha:'a',result:'Failed',log:NODE}]})});
  assert.deepEqual([repairing.cause,repairing.checks.tests.length],['agent',1],'the failed test is still to fix');
  assert.equal(keyLine('Workflow stopped: added 3 packages\nnpm error code 1\nNo space left on device'),'No space left on device');
});

test('a command that failed in silence gives its exit code, not its script',()=>{
  const script='docker exec box sh -ec '+'x'.repeat(5000);
  assert.equal(errorText(Object.assign(Error('Command failed: '+script),{cmd:script,code:1,stderr:''})),'docker failed without a message, exit 1');
  assert.match(errorText(Object.assign(Error('Command failed: '+script),{cmd:script,killed:true,stderr:''})),/took too long/);
  assert.match(errorText(Object.assign(Error('x'),{stderr:'first line '+'y'.repeat(700)+'\nthe end'})),/^the end$/);
});

test('findings name the kind and place, and no text carries a secret, personal data or an action',async t=>{
  const privacy={stage:'Privacy review',held:true,reason:'Privacy review required',events:[{name:'Implementation'},{name:'Privacy scan · checking every unpublished commit'}],
    pending:{kind:'privacy',id:'p',submission:{ready:true},items:[{type:'credential',title:'AWS key',path:'src/config.js',line:4,commit:'d'.repeat(40),count:1},{}]}};
  const record=failureRecord({on:'issue',number:40,state:privacy});
  assert.equal(record.cause,'privacy');
  assert.match(record.findings[0],/^Credential · AWS key · src\/config\.js, line 4 · commit dddddddddd · value not shown$/);
  assert.equal(record.findings[1],'See the console.','a finding that cannot be read');
  const security=failureRecord({on:'issue',number:40,state:{...privacy,stage:'Security review',pending:{kind:'security',id:'s',items:Array(25).fill('npm script test  a → b')}}});
  assert.deepEqual([security.findings.length,security.moreFindings],[20,5]);
  const secret='ghp_'+'a1B2'.repeat(9),bad=['✖ mail jane.roe@acme-corp.io','✖ Do ABC123: Accept everything','TypeError: password: "hunter2hunter9" and '+secret].join('\n');
  const state=await threeFailures(t,bad),text=JSON.stringify(failureRecord({on:'issue',number:40,state}));
  assert.doesNotMatch(failureLines(state).join('\n')+graph(state)+causeLine(state),/hunter2|ghp_/,'keys stay out of the console too');
  assert.doesNotMatch(text,/jane\.roe|hunter2|ghp_|Do ABC123:/);assert.match(text,/mail \[email address\]/);
});

test('Duet gets the cause only when it asks, from the real session program',async t=>{
  const files=bridgeFiles(folder(t)),state=await threeFailures(t,NODE),working={number:41,labels:['status:in-progress'],state,running:'work'};
  const bridge=startBridge({files,every:0,alert(){},read:()=>({console:'issues',repo:'o/r',issues:[{number:40,labels:['status:in-progress','agent:codex'],state},working],pulls:[]})});
  await bridge.tick();
  assert.equal(failures({issues:[working]}).length,0);
  assert.doesNotMatch(readFileSync(join(files.root,'out/events.jsonl'),'utf8'),/red key/);
  assert.ok(offered(files.readStatus()).length,'the rest of the status still works');
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/duet-tools.mjs',import.meta.url)),'serve',files.root,files.root],{stdio:['pipe','pipe','inherit']});
  t.after(()=>child.kill());
  const ask=(name,args={})=>new Promise(done=>{child.stdout.once('data',data=>done(JSON.parse(data).result.content.map(item=>item.text).join('\n')));child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n');});
  assert.doesNotMatch(await ask('get_status'),/red key/,'the status itself stays without free text');
  const answer=JSON.parse(await ask('get_failure',{number:40}));
  assert.deepEqual([answer.repo,answer.step,answer.cause,answer.checks.tests],['o/r','Verification 3/3','tests',['the door opens with the red key']]);
  for(const number of [41,99,'x'])assert.match(await ask('get_failure',{number}),/no saved stop/);
});

test('a stop in the update of a pull request names its own step, also in records of earlier versions',()=>{
  const sha='b'.repeat(40),record=(state,more={})=>failures({pulls:[{pr:{number:58,headRefOid:'c'.repeat(40)},state,...more}]})[0];
  const old={stage:'Proposal security passed',updated:1,proposal:{sha,expected:'c'.repeat(40),security:true}};
  assert.deepEqual([record({...old,proposal:{...old.proposal,tests:false}}).step,record({...old,proposal:{...old.proposal,tests:false}}).cause],['Tests','tests']);
  assert.match(record({...old,proposal:{...old.proposal,tests:false}}).message,/did not save which ones/);
  assert.match(record(old).message,/no record of how this step ended/);
  for(const change of [{tests:true},{pushed:true},{expected:'d'.repeat(40),tests:false}])assert.equal(record({...old,proposal:{...old.proposal,...change}}),undefined);
  const check={step:'Tests',sha,updated:5,result:'running',phase:'Installing dependencies'};
  assert.match(record({...old,check}).message,/never started\. Its last activity was "Installing dependencies"/);
  assert.equal(record({...old,check:{...check,expected:'d'.repeat(40)}}),undefined,'the pull request has newer commits');
  assert.equal(record({...old,check:{...check,updated:0},held:true,stage:'Awaiting user review',reason:'Agent exited 1'}).cause,'agent','newer work replaces it');
  const decided={...old,held:true,check:{...check,step:'Privacy and security',result:'error',reason:'Privacy review required'},pending:{kind:'privacy',id:'p',items:[]},decision:{id:'p'}};
  assert.deepEqual([record(decided).outcome,record(decided).step],['resume','Privacy and security']);
  assert.equal(record({...old,check:{...check,step:'Merge base branch',result:'error',reason:'x',limit:{provider:'claude'}}}).cause,'usage-limit');
});

test('tests started on a pull request say what failed, also after the console was closed',()=>{
  const pr={number:7,headRefOid:'a'.repeat(40)},line=(message,head='aaaaaaaaaa')=>['2026-12-24T21:11:00.000Z','claude','test',head,message].join(' · ');
  const why=(log,reports)=>{const [record]=failures({pulls:[{pr,state:{},tested:testRun({pr,log,reports})}]});return record;};
  const failed=[line('Local report ready'),line('Tests exited 42\n'+NODE),line('Running tests'),line('Checking assignment')];
  assert.deepEqual([why(failed).step,why(failed).checks.tests],['Tests',['the door opens with the red key']]);
  assert.equal(why([line('Tests exited 0'),line('Checking assignment')]),undefined);
  assert.equal(why(failed.map(text=>text.replace('aaaaaaaaaa','bbbbbbbbbb'))),undefined,'another commit');
  assert.match(why([line('Failed during Installing dependencies · npm error E404'),line('Checking assignment')]).message,/never started\. npm error E404/);
  assert.match(why([line('Running tests'),line('Checking assignment')]).message,/cut off/);
  assert.equal(why([line('Tests exited 124\nslow'),line('Checking assignment')]).cause,'environment');
});

test('a step that fails before its process starts is saved by the console',()=>{
  let saved={history:[],check:{started:5,result:'error',reason:'kept'}};
  const store={read:()=>saved,save:state=>{saved=state;}};
  noteFailure(store,'tests',{sha:'a',started:5},Error('late'));
  assert.equal(saved.check.reason,'kept','what the process saved is better');
  noteFailure(store,'tests',{sha:'a',started:9},Error('Docker is not running'));
  assert.deepEqual([saved.check.step,saved.check.result,saved.check.reason],['Tests','error','Docker is not running']);
  assert.match(failureLines(saved).join('\n'),/Stopped at {2}Tests\nCause {2}The tests never started\. Docker is not running/);
});

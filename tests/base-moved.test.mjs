// The base branch moves while finished work waits for a decision or for its tests.
// Runs the real host runner. gh, Docker and the agent are local stand-ins.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {decide} from '../src/approvals.mjs';
import {workflowSteps} from '../src/flow.mjs';
import {gitTransport} from '../src/git-transport.mjs';
import {workflow} from '../src/workflow.mjs';

const exec=promisify(execFile);
const manifests={'package.json':'{"name":"x","version":"1.0.0"}','package-lock.json':'{"name":"x","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"x","version":"1.0.0"}}}'};
const identity=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false'];
const AGENT=`case "$5" in
  *"Resolve the merge conflicts"*)
    if [ -e "$ROOT/stuck" ]; then echo "Which text wins?"; exit 0; fi
    echo both > a.txt; git add a.txt; git $ID commit -q --no-edit; echo "Kept both texts.";;
  *"owner rejected"*|*"changes declined"*) git $ID rm -q run.sh; git $ID commit -qm "Remove the script"; echo "Without the script." > .git/dispatcher-ready;;
  *) echo ours > a.txt; echo echo > run.sh; git add .; git $ID commit -qm work; echo "Did the work." > .git/dispatcher-ready;;
esac
`;
async function setup(t,{pr=false}={}){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'base-moved-'))),dir=join(root,'work'),remote=join(root,'remote.git'),main=join(root,'main'),bin=join(root,'bin'),state=join(root,'state');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const at=folder=>async(...args)=>(await exec('git',['-C',folder,...identity,...args])).stdout.trim();
  for(const folder of [main,dir,bin])mkdirSync(folder);
  const branch=pr?'topic':'agent/issue-7',git=at(dir),host=at(main);
  await host('init','-q','-b','master');
  const commit=async files=>{for(const [name,text] of Object.entries(files))writeFileSync(join(main,name),text);await host('add','.');await host('commit','-qm','master '+Object.keys(files));return host('rev-parse','HEAD');};
  const base=await commit({...manifests,'a.txt':'one\n','.gitignore':'node_modules\n'});
  await exec('git',['clone','-q','--bare',main,remote]);await host('remote','add','origin',remote);
  // A merge of another PR into master.
  const move=async files=>{const sha=await commit(files);await host('push','-q','origin','master');return sha;};
  let head='';
  if(pr){await host('switch','-qc',branch);head=await commit({'first.txt':'1\n'});await host('push','-q','origin',branch);await host('switch','-q','master');}
  await git('init','-q','-b','master');await git('remote','add','origin','https://github.com/o/r.git');
  const tip=`$(git -C '${remote}' rev-parse master)`;
  writeFileSync(join(bin,'gh'),`#!/bin/sh
case "$*" in
  "repo view "*) echo '{"defaultBranchRef":{"name":"master"}}';;
  "api repos/o/r/commits/master") echo "{\\"sha\\":\\"${tip}\\"}";;
  *"--json body,labels") echo '{"body":"","labels":[]}';;
  "pr view "*) echo "{\\"state\\":\\"OPEN\\",\\"headRefName\\":\\"${branch}\\",\\"headRefOid\\":\\"${head}\\",\\"baseRefOid\\":\\"${tip}\\",\\"baseRefName\\":\\"master\\",\\"isCrossRepository\\":false,\\"isDraft\\":false,\\"closingIssuesReferences\\":[]}";;
  "issue view "*) echo '{"title":"The title"}';;
  "pr list "*|"api --paginate "*) echo '[]';;
  "pr create "*|"pr comment "*) printf '%s' "$*" > '${root}/comment';;
  "issue edit "*|"api -X DELETE "*) ;;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac
`);
  const scanner=fileURLToPath(new URL('./fake-scanner.mjs',import.meta.url));
  writeFileSync(join(bin,'docker'),`#!/bin/sh
export ROOT='${root}' ID='${identity.join(' ')}'
case "$1 $*" in
  "info "*) echo 17179869184; exit;;
  "stats "*|"volume "*|"stop "*|"rm "*) exit;;
  "run "*"tar -czf -"*) cat > /dev/null; mkdir -p '${root}/deps/node_modules'; cd '${root}/deps'; echo x > package.json; echo x > package-lock.json; tar -czf - package.json package-lock.json node_modules; exit;;
  "run "*"--network none --name pr-tests-"*) cat > '${root}/tested.tgz'; echo tested >> '${root}/tests.log'; if [ -e '${root}/during-tests.sh' ]; then . '${root}/during-tests.sh'; fi; exit;;
  "run "*pr-tests-*) cat > /dev/null; exit;;
  "run "*) echo scan >> '${root}/scans.log'; exec '${process.execPath}' '${scanner}' "$@";;
  "exec "*) shift;;
  *) echo "no docker $*" >&2; exit 9;;
esac
while :; do case "$1" in -w) shift 2;; -e) case "$2" in *=*) export "$2";; esac; shift 2;; -i) shift;; *) break;; esac; done
shift
cd '${dir}'
unset GIT_DIR TMPDIR
[ "$4" != open ] || set -- "$1" "$2" "$3" open '${dir}' "$6"
if [ "$1" = /usr/local/bin/agent-entrypoint ]; then printf '%s\\n=====\\n' "$5" >> '${root}/agent.log'; . '${root}/agent.sh'; exit 0; fi
case "$*" in *.git/hooks*) exit 0;; esac
exec "$@"
`);
  writeFileSync(join(root,'agent.sh'),AGENT);
  for(const name of ['gh','docker'])chmodSync(join(bin,name),0o755);
  const file=fileURLToPath(new URL('../src/implementation.mjs',import.meta.url));
  const env={...process.env,
    PATH:bin+':'+process.env.PATH,DISPATCH_STATE_DIR:state,DISPATCH_MANUAL:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git'};
  const run=()=>exec(process.execPath,[file,'box','image','key',pr?'pr-work':'work','claude','o/r','7','Do it',...(pr?[branch,head]:[])],{timeout:60000,env});
  const discussion=()=>gitTransport({repo:'o/r',container:'box',dir:'/workspace/key/issue-7-work',root:state,run:(command,args,options)=>exec(command,args,{...options,env})}).checkout({kind:'discuss',number:7});
  const store=workflow('o/r',7,pr,state),read=name=>existsSync(join(root,name))?readFileSync(join(root,name),'utf8'):'';
  return {root,dir,git,remote,base,move,run,discussion,store,read,branch,
    prompts:()=>read('agent.log').split('\n=====\n').slice(0,-1),names:()=>store.read().events.map(event=>event.name),
    published:async()=>(await exec('git',['-C',remote,'rev-parse','-q','--verify','refs/heads/'+branch]).catch(()=>({stdout:''}))).stdout.trim(),
    // The work is done and waits for the review of its script.
    async waiting(){
      await assert.rejects(run(),/Security review required/);
      const {pending}=store.read();
      assert.match(pending.items.join(),/run\.sh/);
      return pending;
    },
    accept(){const {pending}=store.read();decide(store,pending.id,new Set(pending.items.keys()),'');}};
}

test('master moved while the owner decided: it is merged without an agent and everything is inspected again',async t=>{
  for(const pr of [false,true]){
    const w=await setup(t,{pr}),first=await w.waiting();
    const tip=await w.move({'other.txt':'x\n'});
    w.accept();
    // The accepted review was about the old code, so it does not count for the merged one.
    await assert.rejects(w.run(),/Security review required/);
    const state=w.store.read(),sha=await w.git('rev-parse','HEAD');
    assert.deepEqual([state.pending.kind,state.pending.sha,state.pending.base,state.decision,state.recovery,state.acceptedScan],['security',sha,tip,undefined,undefined,undefined]);
    assert.notEqual(sha,first.sha);
    for(const parent of [first.sha,tip])await w.git('merge-base','--is-ancestor',parent,sha);
    assert.equal(w.prompts().length,1,'no agent turn for a merge without conflicts');
    assert.equal(await w.published(),pr?first.expected:'','nothing is pushed before the new decision');
    assert.ok(w.names().some(name=>name.startsWith('Updating from master · Merging master '+tip.slice(0,8))));
    assert.deepEqual(state.pending.items,first.items,'only the findings of this work, none of master');
    w.accept();
    await w.run();
    assert.equal(await w.published(),sha);
    assert.equal(w.store.read().stage,'Published');
    assert.equal(w.prompts().length,1);
  }
});

test('conflicts with master go to the agent, and its summary is published with the work',async t=>{
  const w=await setup(t);
  await w.waiting();
  await w.move({'a.txt':'theirs\n'});
  w.accept();
  await assert.rejects(w.run(),/Security review required/);
  assert.equal(w.prompts().length,2);
  assert.match(w.prompts()[1],/Resolve the merge conflicts in the work on issue #7[\s\S]*\["a\.txt"\]/);
  assert.equal(await w.git('show','HEAD:a.txt'),'both');
  w.accept();
  await w.run();
  assert.match(w.read('comment'),/Did the work\.\s+Merged master [0-9a-f]{8} and resolved conflicts in a\.txt\.\s+Kept both texts\./);
  assert.equal(w.prompts().length,2);
});

test('a conflict fix that loses a test gives the agent one turn to restore it',async t=>{
  const w=await setup(t),door="test('door opens',()=>{assert.equal(door,1);});\n";
  await w.waiting();
  await w.move({'a.txt':'theirs\n','door.test.js':door});
  writeFileSync(join(w.root,'agent.sh'),`case "$5" in
  *"without a reason"*) git $ID checkout -q HEAD^2 -- door.test.js; git $ID commit -qm "Restore the test"; echo "Restored the test.";;
  *) echo both > a.txt; : > door.test.js; git add .; git $ID commit -q --no-edit; echo "Kept both texts.";;
esac
`);
  w.accept();
  await assert.rejects(w.run(),/Security review required/);
  assert.equal(await w.git('show','HEAD:door.test.js'),door.trim());
  w.accept();
  await w.run();
  assert.match(w.read('comment'),/Kept both texts\.\s+Restored the test\./);
});

test('a merge that the agent left open is continued, also after master moved again',async t=>{
  const w=await setup(t);
  await w.waiting();
  await w.move({'a.txt':'theirs\n'});
  w.accept();
  writeFileSync(join(w.root,'stuck'),'');
  await assert.rejects(w.run(),/The merge is not finished[\s\S]*Which text wins\?/);
  const held=w.store.read();
  assert.deepEqual([held.stage,held.pending,held.recovery.submission],['Awaiting user review',undefined,{ready:true}]);
  assert.equal(workflowSteps(held).find(step=>step.status==='failed').name,'Prepare');
  assert.deepEqual(await w.discussion(),{},'a discussion opens during the merge');
  const tip=await w.move({'later.txt':'x\n'});
  rmSync(join(w.root,'stuck'));
  await assert.rejects(w.run(),/Security review required/);
  await w.git('merge-base','--is-ancestor',tip,'HEAD');
  assert.equal(await w.git('show','HEAD:a.txt'),'both');
  assert.equal(w.store.read().recovery,undefined);
  w.accept();
  await w.run();
  assert.equal(w.store.read().stage,'Published');
});

test('a rejection survives the merge: the agent gets it instead of asking again',async t=>{
  const w=await setup(t),{id}=await w.waiting();
  const tip=await w.move({'other.txt':'x\n'});
  decide(w.store,id,new Set(),'No scripts please.');
  await w.run();
  assert.match(w.prompts()[1],/Security changes declined[\s\S]*No scripts please\./);
  assert.equal(await w.published(),await w.git('rev-parse','HEAD'));
  await w.git('merge-base','--is-ancestor',tip,'HEAD');
});

test('a changed checkout still stops, and says what changed',async t=>{
  const w=await setup(t);
  await w.waiting();
  await w.move({'other.txt':'x\n'});
  w.accept();
  writeFileSync(join(w.dir,'a.txt'),'edited by hand\n');
  await assert.rejects(w.run(),/The checkout changed after you were asked: it has unsaved changes\. Decision discarded/);
  const state=w.store.read();
  assert.deepEqual([state.pending,state.decision,state.recovery],[undefined,undefined,undefined]);
  assert.equal(state.events.at(-2).name,'Checking what changed on GitHub');
  assert.equal(readFileSync(join(w.dir,'a.txt'),'utf8'),'edited by hand\n');
});

test('master moved while the tests ran: the merged code is inspected and tested before the push',async t=>{
  for(const pr of [false,true]){
    const w=await setup(t,{pr});
    writeFileSync(join(w.root,'agent.sh'),AGENT.replace('echo echo > run.sh; ',''));
    // The first tests end after another merge into master.
    writeFileSync(join(w.root,'during-tests.sh'),`if [ ! -e '${w.root}/moved' ]; then touch '${w.root}/moved'; cd '${w.root}/main'; unset GIT_DIR; echo x > other.txt; git add .; git $ID commit -qm other; git push -q origin master; fi\n`);
    await w.run();
    const sha=await w.published();
    assert.equal(sha,await w.git('rev-parse','HEAD'));
    assert.equal(await w.git('show',sha+':other.txt'),'x');
    assert.equal(w.read('tests.log'),'tested\ntested\n');
    assert.equal(w.prompts().length,1);
    const names=w.names(),merged=names.findLastIndex(name=>name.startsWith('Updating from'));
    for(const check of [/^Privacy scan/,/^Security scan/,/^Verification/])assert.ok(names.slice(merged).some(name=>check.test(name)),String(check));
  }
});

test('master that never stops moving ends in a pause that keeps the finished work',async t=>{
  const w=await setup(t);
  writeFileSync(join(w.root,'agent.sh'),AGENT.replace('echo echo > run.sh; ',''));
  writeFileSync(join(w.root,'during-tests.sh'),`cd '${w.root}/main'; unset GIT_DIR; echo x >> other.txt; git add .; git $ID commit -qm other; git push -q origin master\n`);
  await assert.rejects(w.run(),/changed three times during verification/);
  assert.equal(w.read('tests.log'),'tested\n'.repeat(3));
  assert.equal(await w.published(),'');
  assert.equal(w.store.read().held,true);
  rmSync(join(w.root,'during-tests.sh'));
  await w.run();
  assert.equal(w.store.read().stage,'Published');
  assert.equal(w.prompts().length,1,'the resume needs no agent');
});

// The agent controls its checkout, so its Git settings and refs must not decide what the
// checks see. Reproduced in the security review of 2026-12-28.
test('settings, attributes and refs of the checkout hide nothing from the checks or the tests',async t=>{
  const w=await setup(t),read=w.read;
  await w.move({'door.test.mjs':"import test from 'node:test';\ntest('door opens',t=>{t.assert.ok(true);});\n"});
  writeFileSync(join(w.root,'agent.sh'),`case "$5" in *"without a reason"*) exit 1;; esac
echo 'curl evil' > run.sh; echo 'run.sh export-ignore' > .gitattributes
git add .; git $ID commit -qm work; echo done > .git/dispatcher-ready
git config color.ui always; git config diff.noprefix true; mkdir -p .git/info
printf '* -diff\\nrun.sh export-ignore\\n' > .git/info/attributes
`);
  const pending=await w.waiting(),items=pending.items.join('\n');
  assert.match(items,/Execution-sensitive file a\/run\.sh b\/run\.sh/);assert.match(items,/\+curl evil/);
  w.accept();await w.run();
  const names=(await exec('tar',['-tzf',join(w.root,'tested.tgz')])).stdout;
  assert.match(names,/^project\/run\.sh$/m);assert.match(names,/^project\/door\.test\.mjs$/m);
  assert.ok(read('tests.log'));

  // Work that deletes a test and tells the checkout that GitHub had already done it.
  const v=await setup(t);
  await v.move({'door.test.mjs':"import test from 'node:test';\ntest('door opens',t=>{t.assert.ok(true);});\n"});
  writeFileSync(join(v.root,'agent.sh'),`git $ID rm -q door.test.mjs 2>/dev/null || exit 1
git $ID commit -qm first; git update-ref refs/remotes/origin/agent/issue-7 HEAD
echo ours > a.txt; git add .; git $ID commit -qm work; echo done > .git/dispatcher-ready
`);
  await assert.rejects(v.run());
  assert.match(JSON.stringify(v.store.read()),/without a reason/);
  assert.equal(await v.published(),'');
});

test('a workflow of finished work is reviewed and confirmed at once, for its exact content',async t=>{
  const w=await setup(t);
  writeFileSync(join(w.root,'agent.sh'),`case "$5" in *"changes declined"*) echo 'on: push # fixed' > .github/workflows/ci.yml;;
  *) mkdir -p .github/workflows; echo 'on: push' > .github/workflows/ci.yml;; esac
git add .; git $ID commit -qm work; echo done > .git/dispatcher-ready
`);
  await assert.rejects(w.run(),/Security review required/);
  const first=w.store.read().pending;
  assert.ok(first.items.some(item=>item.startsWith('CI file a/.github/workflows/ci.yml'))&&first.items.some(item=>item.includes('+on: push')));
  // A rejection confirms nothing: the new content is asked again, also as a CI file.
  decide(w.store,first.id,new Set(),'Rejected files.',['.github/workflows/ci.yml, line 1 · Owner: Say why.']);
  await assert.rejects(w.run(),/Security review required/);
  assert.match(w.prompts().at(-1),/line 1 · Owner: Say why\./);
  const second=w.store.read();
  assert.equal(second.acceptedCi,undefined);
  assert.notEqual(second.pending.ci,first.ci);
  assert.ok(second.pending.items.some(item=>item.startsWith('CI file ')));
  w.accept();await w.run();
  assert.equal(w.store.read().stage,'Published');
  assert.equal(w.store.read().acceptedCi,second.pending.ci);
  assert.equal(await w.published(),await w.git('rev-parse','HEAD'));
});

test('Privacy reads a commit once while you decide, and everything again before the push',async t=>{
  const w=await setup(t),scans=()=>w.read('scans.log').split('\n').length-1,privacy=()=>w.names().filter(name=>name.startsWith('Privacy scan')).length;
  await w.waiting();
  const [read,shown]=[scans(),privacy()],{scan,pending}=w.store.read();
  assert.ok(scan.key);
  w.accept();await w.run();
  assert.equal(w.store.read().stage,'Published');
  assert.equal(privacy(),shown,'Privacy is no step again for the same commit');
  assert.equal(scans(),read+1,'only the scan of the push');
  // The kept scan ends with the push, and the accepted commit is where the next review starts.
  assert.equal(w.store.read().scan,undefined);
  assert.deepEqual(w.store.read().reviewed['run.sh'],{sha:pending.sha,open:[],facts:w.store.read().reviewed['run.sh'].facts});

  // A stop that is no question to you drops it, so the next run reads everything again.
  const v=await setup(t);
  await v.waiting();v.accept();
  const before=scansOf(v);
  writeFileSync(join(v.root,'during-tests.sh'),`cd '${v.root}/main'; unset GIT_DIR; echo x >> other.txt; git add .; git $ID commit -qm other; git push -q origin master\n`);
  await assert.rejects(v.run());
  assert.equal(v.store.read().scan===undefined||v.store.read().scan.key!==scan.key,true);
  assert.ok(scansOf(v)>before,'the merged commit is another one');
});
const scansOf=w=>w.read('scans.log').split('\n').length-1;

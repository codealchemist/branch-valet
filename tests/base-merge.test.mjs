import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {mergeBase} from '../src/base-merge.mjs';
import {proposalAction} from '../src/pr-runtime.mjs';
import {workflow} from '../src/workflow.mjs';

const exec=promisify(execFile);
const manifest={'package.json':'{"name":"x","version":"1.0.0"}','package-lock.json':'{"name":"x","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"x","version":"1.0.0"}}}'};

// A PR branch and a base branch that moved on. conflict: both edit the same line.
async function repository(t,conflict=true){
  const root=mkdtempSync(join(tmpdir(),'base-merge-')),dir=join(root,'work');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(dir);
  const git=async(...args)=>(await exec('git',['-C',dir,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args])).stdout.trim();
  const commit=async(files,message)=>{
    for(const [name,text] of Object.entries(files))writeFileSync(join(dir,name),text);
    await git('add','.');await git('commit','-qm',message);return git('rev-parse','HEAD');
  };
  await git('init','-q','-b','master');
  const base=await commit({...manifest,'a.txt':'one\n','b.txt':'b\n'},'base');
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
test('the host runner saves the merge as a local update compared with the new base',async t=>{
  const {root,dir,git,base,expected,onto}=await repository(t);
  const remote=join(root,'remote.git'),bin=join(root,'bin');
  await git('clone','-q','--bare',dir,remote);await exec('git',['-C',remote,'symbolic-ref','HEAD','refs/heads/master']);await git('remote','add','origin',remote);
  mkdirSync(bin);
  writeFileSync(join(bin,'gh'),`#!/bin/sh
case "$*" in
  "pr view "*) echo '${JSON.stringify({state:'OPEN',headRefName:'topic',headRefOid:expected,baseRefOid:base,baseRefName:'master',isCrossRepository:false,isDraft:false,closingIssuesReferences:[]})}';;
  "api repos/o/r/commits/master") echo '{"sha":"${onto}"}';;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac
`);
  writeFileSync(join(bin,'docker'),`#!/bin/sh
case "$1" in info) echo 17179869184; exit;; stats) exit;; exec) shift;; *) echo "no docker $*" >&2; exit 9;; esac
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
  echo both > a.txt; git add a.txt; git -c user.name=t -c user.email=t@example.invalid commit -q --no-edit; echo "Kept both values."; exit 0
fi
# The hook scan uses GNU find, which macOS lacks.
case "$*" in *.git/hooks*) exit 0;; esac
exec "$@"
`);
  for(const name of ['gh','docker'])chmodSync(join(bin,name),0o755);
  const state=join(root,'state');
  const runner=fileURLToPath(new URL('../src/implementation.mjs',import.meta.url));
  const run=(action,sha='')=>exec(process.execPath,[runner,'box','image','key','pr-work','claude','o/r','5','x','topic',expected],
    {timeout:60000,env:{...process.env,PATH:bin+':'+process.env.PATH,GH_TOKEN:'fixture',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git',DISPATCH_STATE_DIR:state,
      GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.invalid',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.invalid',
      DISPATCH_PR_EDIT:base,DISPATCH_PROPOSAL_ACTION:action,DISPATCH_PROPOSAL_SHA:sha}});
  const {stdout}=await run('sync');
  assert.match(stdout,/::stage claude is resolving a\.txt/);
  const store=workflow('o/r',5,true,state),{proposal}=store.read();
  assert.equal(proposal.sha,await git('rev-parse','HEAD'));
  assert.deepEqual([proposal.base,proposal.onto,proposal.expected],[base,onto,expected]);
  assert.match(proposal.summary,/resolved conflicts in a\.txt\.\n\nKept both values/);
  // run.sh came from the base branch, so it is not a finding of this PR.
  await run('security',proposal.sha);
  assert.equal(store.read().proposal.security,true);
  // The same commit compared with the outdated base would be held for it.
  store.save({...store.read(),proposal:{...proposal,onto:undefined}});
  await assert.rejects(run('security',proposal.sha),/Security review required/);
  assert.match(store.read().pending.items.join(),/run\.sh/);

  const view=(command,args)=>exec('git',['-C',dir,...args.slice(args.indexOf('git')+1)]);
  const p={...proposal,provider:'claude'};
  assert.deepEqual(await proposalAction({number:5},p,'files',null,null,view),['a.txt']);
  assert.match(await proposalAction({number:5},p,'diff',null,null,view),/-<<<<<<< [\s\S]*\+both/);
});

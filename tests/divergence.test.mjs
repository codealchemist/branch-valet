import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify,stripVTControlCharacters as plain} from 'node:util';
import {compareVersions,reconcile} from '../src/divergence.mjs';
import {decisionView} from '../src/divergence-view.mjs';
import {cleanMergedPrs,cleanupText,unpublishedCheck} from '../src/pr-cleanup.mjs';
import {pause} from '../src/approvals.mjs';
import {workflow} from '../src/workflow.mjs';

const exec=promisify(execFile);
const settle=(ms=5)=>new Promise(resolve=>setTimeout(resolve,ms));
const manifest={'package.json':'{"name":"x","version":"1.0.0"}','package-lock.json':'{"name":"x","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"x","version":"1.0.0"}}}'};
const branch='agent/issue-7';
// A checkout and a GitHub branch that both moved on from the same commit.
async function diverged(t,conflict=true){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'diverged-'))),dir=join(root,'work'),remote=join(root,'remote.git');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(dir);
  const raw=async(...args)=>(await exec('git',['-C',dir,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args])).stdout;
  const git=async(...args)=>(await raw(...args)).trim();
  const commit=async(files,message)=>{
    for(const [name,text] of Object.entries(files))writeFileSync(join(dir,name),text);
    await git('add','.');await git('commit','-qm',message);return git('rev-parse','HEAD');
  };
  await git('init','-q','-b','main');
  const base=await commit({...manifest,'a.txt':'one\n','b.txt':'b\n'},'base');
  await git('switch','-qc',branch);
  const shared=await commit({'c.txt':'c\n'},'first attempt');
  const theirs=await commit(conflict?{'a.txt':'github\n','their.txt':'t\n'}:{'their.txt':'t\n'},'fixed in the PR console');
  await exec('git',['clone','-q','--bare',dir,remote]);await exec('git',['-C',remote,'symbolic-ref','HEAD','refs/heads/main']);
  await git('update-ref','refs/remotes/origin/'+branch,theirs);
  await git('reset','-q','--hard',shared);
  const ours=await commit({'a.txt':'checkout\n','our.txt':'o\n'},'local work');
  return {root,dir,remote,raw,git,commit,base,shared,ours,theirs,options:{git,ours,theirs,branch}};
}
const read=(dir,name)=>existsSync(join(dir,name))?readFileSync(join(dir,name),'utf8'):null;

test('the comparison lists commits and files, conflicts first',async t=>{
  const {raw,ours,theirs}=await diverged(t);
  const result=await compareVersions(raw,{ours,theirs});
  assert.deepEqual([result.mine.map(c=>c.subject),result.remote.map(c=>c.subject)],[['local work'],['fixed in the PR console']]);
  assert.deepEqual(result.files,[{path:'a.txt',ours:'M',theirs:'M',conflict:true},{path:'our.txt',ours:'A',theirs:'',conflict:false},{path:'their.txt',ours:'',theirs:'A',conflict:false}]);
  assert.deepEqual(result.conflicts,['a.txt']);
});

test('every choice can be pushed without force and keeps a backup',async t=>{
  for(const [choice,a,our,their] of [['theirs','github\n',null,'t\n'],['ours','checkout\n','o\n',null],['merge','both\n','o\n','t\n']]){
    const {dir,git,ours,theirs,options}=await diverged(t);
    await reconcile({...options,choice,resolve:async files=>{
      assert.deepEqual(files,['a.txt']);writeFileSync(join(dir,'a.txt'),'both\n');await git('add','.');await git('commit','-q','--no-edit');}});
    assert.deepEqual([read(dir,'a.txt'),read(dir,'our.txt'),read(dir,'their.txt')],[a,our,their],choice);
    await git('merge-base','--is-ancestor',theirs,'HEAD');
    assert.equal(await git('rev-parse','refs/dispatcher/backup/'+ours.slice(0,12)),ours);
    assert.equal(await git('status','--porcelain'),'');
  }
});

test('an unfinished merge can still be replaced by either version',async t=>{
  for(const [choice,text] of [['theirs','github\n'],['ours','checkout\n']]){
    const {dir,options}=await diverged(t);
    await assert.rejects(reconcile({...options,choice:'merge',resolve:async()=>'Which text wins?'}),/Which text wins\?/);
    await reconcile({...options,choice});
    assert.equal(read(dir,'a.txt'),text);
  }
});

function view(t,data,extra={}){
  let state={provider:'claude',held:true,pending:{kind:'diverged',id:'id',items:['x'],branch,ours:data.ours,theirs:data.theirs,sha:data.ours}};
  const store={read:()=>structuredClone(state),save:next=>{state=structuredClone(next);}};
  return {screen:decisionView(store,{target:'Issue #7',git:data.raw,discuss:true,openText:async()=>'Opened',...extra}),state:()=>state};
}
test('the versions screen compares, explains and saves only a confirmed choice',async t=>{
  const data=await diverged(t),{screen,state}=view(t,data);
  screen.render(120,40);await settle(400);screen.render(120,40);await settle(200);
  let text=plain(screen.render(120,40));
  assert.match(text,/Versions diverged · Issue #7 · agent\/issue-7/);
  assert.match(text,/Ours, this checkout: 1 new commit · Theirs, GitHub: 1 new commit · 1 file in conflict/);
  assert.match(text,/> ✗ conflict +changed +changed +a\.txt/);
  assert.match(text,/github[\s\S]*checkout/);
  for(const label of ['Merge both','Accept theirs','Accept ours','Compare','Commits','Read diff','Sublime','Discuss','Decide later'])assert.ok(text.includes(label),label);
  screen.key('l');assert.match(plain(screen.render(120,40)),/local work[\s\S]*fixed in the PR console/);screen.key('\x1b');
  screen.key('c');screen.render(120,40);await settle(200);
  assert.match(plain(screen.render(120,40)),/What ours changed · - common start · \+ ours/);
  screen.key('u');
  assert.match(plain(screen.render(120,40)),/Accept ours[\s\S]*nothing is force-pushed/);
  // Enter is on Back, and never confirms when moved to the choice.
  screen.key('\r');assert.match(plain(screen.render(120,40)),/Decide later/);
  screen.key('u');screen.key('\x1b[D');screen.key('\r');assert.equal(state().decision,undefined);
  assert.match(plain(screen.render(120,40)),/Press y to confirm/);
  assert.equal(screen.key('y'),'saved');
  assert.equal(state().decision.choice,'ours');
  for(const [w,h] of [[60,20],[90,30]]){
    const lines=plain(view(t,data).screen.render(w,h)).split('\n');
    assert.equal(lines.length,h);assert.ok(lines.every(line=>line.length<=w));
  }
});

// Runs the real host runner. docker and gh are local stand-ins.
async function runner(t){
  const data=await diverged(t),{root,dir,remote,git}=data,bin=join(root,'bin'),state=join(root,'state'),scanner=fileURLToPath(new URL('./fake-scanner.mjs',import.meta.url));
  await git('remote','add','origin','https://github.com/o/r.git');
  mkdirSync(bin);
  writeFileSync(join(bin,'gh'),`#!/bin/sh
case "$*" in
  "repo view "*) echo '{"defaultBranchRef":{"name":"main"}}';;
  "api repos/o/r/commits/main") echo '{"sha":"${data.base}"}';;
  "pr list "*) if [ -e '${root}/agent.sh' ]; then echo '[]'; else echo "stop here $*" >&2; exit 1; fi;;
  *) echo "stop here $*" >&2; exit 1;;
esac
`);
  writeFileSync(join(bin,'docker'),`#!/bin/sh
case "$1" in info) echo 17179869184; exit;; stats) exit;; run) exec '${process.execPath}' '${scanner}' "$@";; exec) shift;; *) echo "no docker $*" >&2; exit 9;; esac
while :; do case "$1" in -w) shift 2;; -e) case "$2" in *=*) export "$2";; esac; shift 2;; -i) shift;; *) break;; esac; done
shift
cd '${dir}'
unset GIT_DIR
[ "$4" != open ] || set -- "$1" "$2" "$3" open '${dir}' "$6"
if [ "$1" = /usr/local/bin/agent-entrypoint ]; then echo "\${5}" >> '${root}/agent.log'; if [ -e '${root}/agent.sh' ]; then . '${root}/agent.sh'; fi; exit 0; fi
case "$*" in *.git/hooks*) exit 0;; esac
exec "$@"
`);
  for(const name of ['gh','docker'])chmodSync(join(bin,name),0o755);
  const file=fileURLToPath(new URL('../src/implementation.mjs',import.meta.url));
  const run=(extra={})=>exec(process.execPath,[file,'box','image','key','work','claude','o/r','7','Do it'],{timeout:60000,env:{...process.env,...extra,
    PATH:bin+':'+process.env.PATH,DISPATCH_STATE_DIR:state,DISPATCH_MANUAL:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git'}});
  return {...data,run,store:workflow('o/r',7,false,state)};
}
const answer=(store,choice)=>{const state=store.read();store.save({...state,decision:{id:state.pending.id,choice,allowed:state.pending.items}});};

test('resumed issue work stops before the agent starts, then applies the choice',async t=>{
  const {root,dir,git,ours,theirs,run,store}=await runner(t);
  writeFileSync(join(dir,'draft.txt'),'unsaved\n');
  await assert.rejects(run(),/both have new commits/);
  const {pending,stage,held}=store.read();
  assert.deepEqual([pending.kind,pending.theirs,stage,held],['diverged',theirs,'Versions diverged',true]);
  assert.equal(await git('rev-parse',pending.ours+'^'),ours,'unsaved work became a commit');
  assert.equal(await git('show',pending.ours+':draft.txt'),'unsaved');
  assert.equal(read(root,'agent.log'),null);
  answer(store,'theirs');
  // Reconciled, then the run goes on until the first unrelated step.
  await assert.rejects(run());
  assert.equal(store.read().pending,undefined);
  assert.equal(await git('rev-parse','HEAD'),theirs);
});

test('keeping the checkout version works without any host Git identity',async t=>{
  const {dir,git,theirs,run,store}=await runner(t);
  await assert.rejects(run());
  answer(store,'ours');
  await assert.rejects(run());
  assert.equal(store.read().pending,undefined);
  assert.equal(read(dir,'a.txt'),'checkout\n');assert.equal(read(dir,'their.txt'),null);
  await git('merge-base','--is-ancestor',theirs,'HEAD');
});

test('a choice made for versions that moved since is asked again',async t=>{
  const {git,commit,run,store}=await runner(t);
  await assert.rejects(run());
  const first=store.read().pending;
  answer(store,'theirs');
  const moved=await commit({'late.txt':'late\n'},'later work');
  await assert.rejects(run(),/both have new commits/);
  assert.equal(await git('rev-parse','HEAD'),moved);
  assert.deepEqual([store.read().pending.ours,store.read().decision],[moved,undefined]);
  assert.notEqual(store.read().pending.id,first.id);
});

test('a checkout that is only behind catches up without asking',async t=>{
  const {git,shared,theirs,run,store}=await runner(t);
  await git('reset','-q','--hard',shared);
  await assert.rejects(run());
  assert.equal(store.read().pending,undefined);
  assert.equal(await git('rev-parse','HEAD'),theirs);
});

test('only merged PR checkouts without unpublished work are removed',async()=>{
  const calls=[];
  const run=async(file,args)=>{
    calls.push(args.join(' '));
    if(args.includes('list'))return {stdout:args.includes('branch-valet-agent-claude')?[1,2,3,4].map(n=>'/workspace/k-pr/issue-'+n+'-work').join('\n')+'\n':''};
    return {stdout:args.includes('check')&&args.some(arg=>arg.endsWith('issue-2-work'))?'keep\n':''};
  };
  const result=await cleanMergedPrs('o/r',{run,github:async args=>JSON.stringify({state:args[2]==='3'?'OPEN':'MERGED',headRefOid:'f'.repeat(40)}),jobs:()=>[{container:'workspace:/workspace/k-pr/issue-4-work'}]});
  assert.deepEqual([result.removed.map(x=>x.number),result.kept.map(x=>x.number)],[[1],[2]]);
  assert.equal(calls.filter(call=>/ cleanup /.test(call)).length,1);
  assert.match(cleanupText(result),/Removed .*#1 \(Claude\)\. Kept.*never pushed: #2 \(Claude\)/);
});

test('an agent that reaches its usage limit is held with the reason, in both places where agents work',async t=>{
  const {root,git,theirs,run,store}=await runner(t),limited="You've hit your 5-hour limit · resets 10:25pm (UTC)";
  writeFileSync(join(root,'agent.sh'),'echo "'+limited+'"; exit 1\n');
  await assert.rejects(run());
  answer(store,'merge');
  // The agent that resolves the conflict stops: the versions still wait for a choice.
  await assert.rejects(run());
  assert.match(store.read().pending.note,/5-hour limit/);
  await git('merge','--abort').catch(()=>{});await git('reset','-q','--hard',theirs);
  const head=await git('rev-parse','HEAD'),{base}=store.read().pending;
  // A rejected finding goes straight to the agent, without an installation.
  store.save({...store.read(),stage:'Security review',held:true,provider:'claude',pending:{kind:'security',id:'s',base,branch,sha:head,items:['x']},decision:{id:'s',allowed:[],message:'Fix it'}});
  await assert.rejects(run(),error=>error.stdout.includes(limited)&&error.stderr.includes('Workflow stopped: '+limited));
  const state=store.read();
  assert.deepEqual([state.stage,state.limit.provider,state.limit.window,state.reason],['Awaiting user review','claude','5-hour',limited]);
  assert.ok(state.limit.resetsAt>Date.now()-60000);
});

test('work submitted in a discussion goes to the checks without another agent turn',async t=>{
  const {root,dir,git,commit,base,theirs,run,store}=await runner(t),submit={DISPATCH_SUBMITTED:'1'};
  await git('reset','-q','--hard',theirs);
  const sha=await commit({'fix.txt':'fixed\n'},'Fix agreed in the discussion');
  // The rejected finding of before was the reason for the discussion.
  store.save({history:[],failures:0,stage:'Security review',held:true,provider:'claude',pending:{kind:'security',id:'s',base,branch:'agent/issue-7',sha:theirs,items:['x']},decision:{id:'s',allowed:[],message:'Fixing this in a discussion'}});
  writeFileSync(join(dir,'.git/dispatcher-ready'),'Fixed it. Tests pass.');
  // This fixture has no installer, so the run ends there.
  await assert.rejects(run(submit),error=>!/Decision discarded/.test(error.stderr));
  assert.equal(store.read().decision,undefined);
  assert.equal(read(root,'agent.log'),null,'no new agent turn');
  assert.equal(await git('rev-parse','HEAD'),sha);
  assert.ok(store.read().events.some(event=>/^Privacy scan/.test(event.name))&&store.read().events.some(event=>/^Security scan/.test(event.name)),'the checks run');
  assert.equal(store.read().submitted,true,'so the flow shows Privacy and Security, not Prepare');
});

test('a paused divergence has its own message',()=>{
  assert.throws(()=>pause('diverged',{},['x']),/both have new commits/);
});

test('unsaved, stashed or unpublished work keeps a checkout',async t=>{
  const {dir,git,shared,ours,theirs}=await diverged(t);
  const check=join(dir,'..','unpublished-check.sh');writeFileSync(check,unpublishedCheck);
  const kept=async(...shas)=>(await exec('sh',[check,dir,...(shas.length?shas:[theirs])])).stdout.trim()==='keep';
  assert.equal(await kept(),true,'a commit only in the checkout');
  assert.equal(await kept(ours),false,'the PR contains it');
  assert.equal(await kept('f'.repeat(40),ours),false,'the PR contains it, but its newest commit was never fetched');
  await git('branch','aside');await git('reset','-q','--hard',theirs);
  assert.equal(await kept(),true,'another local branch');
  await git('update-ref','refs/heads/main',shared);
  await git('branch','-D','aside');
  assert.equal(await kept(),false,'everything is published');
  assert.equal(await kept('f'.repeat(40)),false,'the PR head was never fetched');
  writeFileSync(join(dir,'a.txt'),'draft\n');assert.equal(await kept(),true,'unsaved');
  await git('stash','-q');assert.equal(await kept(),true,'stashed');
});

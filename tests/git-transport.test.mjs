import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {gitTransport,ciChanges} from '../src/git-transport.mjs';
import {issueContext} from '../src/issue-context.mjs';

const exec=promisify(execFile);
// Real Git on both sides. docker is a stand-in that drops the token from the
// environment, as docker exec does, and records what it was asked to run.
async function setup(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'transport-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const remote=join(root,'remote.git'),seed=join(root,'seed'),bin=join(root,'bin'),log=join(root,'docker.log'),dir=join(root,'workspace','issue-7-work');
  mkdirSync(seed);mkdirSync(bin);
  const git=async(cwd,...args)=>(await exec('git',['-C',cwd,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args])).stdout.trim();
  const commit=async(cwd,files,message)=>{
    for(const [name,text] of Object.entries(files)){mkdirSync(join(cwd,name,'..'),{recursive:true});writeFileSync(join(cwd,name),text);}
    await git(cwd,'add','.');await git(cwd,'commit','-qm',message);return git(cwd,'rev-parse','HEAD');
  };
  await git(seed,'init','-q','-b','main');
  const base=await commit(seed,{'a.txt':'one\n'},'base');
  await git(seed,'switch','-qc','topic');
  const head=await commit(seed,{'a.txt':'two\n'},'topic');
  await git(seed,'switch','-q','main');
  await git(seed,'clone','-q','--bare',seed,remote);
  await git(remote,'update-ref','refs/pull/9/head',head);
  writeFileSync(join(bin,'docker'),`#!/bin/sh
echo "$*" >> '${log}'
shift
while :; do case "$1" in -i) shift;; -e) export "$2"; shift 2;; -w) cd "$2"; shift 2;; *) break;; esac; done
shift
unset GIT_DIR
exec env -u GH_TOKEN "$@"
`);
  chmodSync(join(bin,'docker'),0o755);
  const run=(file,args,options={})=>exec(file,args,{...options,env:{...(options.env||process.env),PATH:bin+':'+process.env.PATH,GH_TOKEN:'secretvalue',
    GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git'}});
  const at=folder=>gitTransport({repo:'o/r',container:'box',dir:folder,run,root:join(root,'state')});
  return {root,remote,seed,dir,git,commit,base,head,at,transport:at(dir),log:()=>readFileSync(log,'utf8')};
}

test('issue work is prepared, collected and pushed without a token in the container',async t=>{
  const {remote,dir,git,commit,base,transport,log}=await setup(t);
  await transport.checkout({kind:'work',number:7});
  assert.equal(await git(dir,'branch','--show-current'),'agent/issue-7');
  assert.equal(await git(dir,'rev-parse','HEAD'),base);
  assert.equal(await git(dir,'symbolic-ref','--short','refs/remotes/origin/HEAD'),'origin/main');
  const sha=await commit(dir,{'b.txt':'new\n'},'work');
  await transport.checkout({kind:'work',number:7});
  assert.equal(await git(dir,'rev-parse','HEAD'),sha);
  await transport.push({sha,branch:'agent/issue-7',base});
  assert.equal(await git(remote,'rev-parse','agent/issue-7'),sha);
  assert.doesNotMatch(log(),/secretvalue|GH_TOKEN/);
  assert.doesNotMatch(readFileSync(join(dir,'.git/config'),'utf8'),/secretvalue|credential/);
});

test('PR work follows the branch and refuses moved heads, lost work and the default branch',async t=>{
  const {root,remote,seed,git,commit,base,head,at}=await setup(t);
  const dir=join(root,'workspace','issue-9-work'),transport=at(dir),work={kind:'pr-work',number:9,branch:'topic',expected:head};
  await transport.checkout(work);
  assert.equal(await git(dir,'rev-parse','HEAD'),head);
  await assert.rejects(transport.checkout({...work,branch:'main',expected:base}),/Refusing default branch/);
  writeFileSync(join(dir,'a.txt'),'unsaved\n');
  await assert.rejects(transport.checkout(work),/unsaved changes/);
  await transport.checkout({...work,edit:true});
  assert.equal(readFileSync(join(dir,'a.txt'),'utf8'),'unsaved\n');
  await git(dir,'checkout','a.txt');
  await git(seed,'switch','-q','topic');
  const next=await commit(seed,{'c.txt':'c\n'},'someone else');
  await git(seed,'push','-q',remote,'topic');
  await assert.rejects(transport.checkout(work),/PR branch moved/);
  // A push never overwrites commits it does not contain.
  const mine=await commit(dir,{'d.txt':'d\n'},'mine');
  await assert.rejects(transport.push({sha:mine,branch:'topic',base,expected:head}));
  assert.equal(await git(remote,'rev-parse','topic'),next);
});

test('a review checks out the PR head and discards what an earlier review left',async t=>{
  const {root,remote,seed,git,commit,head,at}=await setup(t);
  const dir=join(root,'workspace','issue-7-review'),transport=at(dir);
  await transport.checkout({kind:'review',number:9});
  assert.equal(await git(dir,'rev-parse','HEAD'),head);
  assert.equal(await git(dir,'diff','--name-only','origin/main...HEAD'),'a.txt');
  writeFileSync(join(dir,'a.txt'),'scribble\n');
  await git(seed,'switch','-q','topic');
  const next=await commit(seed,{'c.txt':'c\n'},'more');
  await git(seed,'push','-q',remote,'topic:refs/pull/9/head');
  await transport.checkout({kind:'review',number:9});
  assert.equal(await git(dir,'rev-parse','HEAD'),next);
  assert.equal(await git(dir,'status','--porcelain'),'');
});

test('a read checkout is always a clean copy of the default branch',async t=>{
  const {root,remote,seed,git,commit,at}=await setup(t);
  const dir=join(root,'workspace','analysis'),transport=at(dir);
  await transport.checkout({kind:'read',number:0});
  writeFileSync(join(dir,'a.txt'),'scribble\n');writeFileSync(join(dir,'left.txt'),'x');
  const next=await commit(seed,{'c.txt':'c\n'},'newer');
  await git(seed,'push','-q',remote,'main');
  await transport.checkout({kind:'read',number:0});
  assert.equal(await git(dir,'rev-parse','HEAD'),next);
  assert.equal(await git(dir,'status','--porcelain'),'');
});

test('CI files need an approval of their exact content before a push',async t=>{
  const {remote,dir,git,commit,base,transport}=await setup(t);
  await transport.checkout({kind:'work',number:7});
  const file='.github/workflows/ci.yml',push={branch:'agent/issue-7',base};
  const sha=await commit(dir,{[file]:'on: push\n'},'ci');
  await assert.rejects(transport.push({...push,sha}),/CI files changed without your approval: \.github\/workflows\/ci\.yml/);
  await assert.rejects(git(remote,'rev-parse','--verify','-q','agent/issue-7'));
  const raw=await git(dir,'diff','--raw','--no-abbrev','--no-renames','-z',base,sha);
  const {files,key}=ciChanges(raw);
  assert.deepEqual(files,[file]);
  const other=await commit(dir,{[file]:'on: pull_request_target\n'},'different');
  await assert.rejects(transport.push({...push,sha:other,approved:key}),/without your approval/);
  await transport.push({...push,sha,approved:key});
  assert.equal(await git(remote,'rev-parse','agent/issue-7'),sha);
});

test('CI files already in the PR or merged from the base are not asked about again',()=>{
  const row=(name,id)=>':100644 100644 0 '+id+' M\0'+name+'\0';
  assert.deepEqual(ciChanges(row('ci.yml','1'),'').files,[]);
  assert.deepEqual(ciChanges('',row('ci.yml','1')),{files:[],key:''});
  assert.deepEqual(ciChanges(row('ci.yml','1'),row('ci.yml','1')).files,['ci.yml']);
});

test('agents without GitHub access get the issue and PR context, newest comments first to stay',async()=>{
  const comments=Array.from({length:20},(_,i)=>({author:{login:'u'},createdAt:'d'+i,body:i+' '+'x'.repeat(3000)}));
  const run=async args=>JSON.stringify(args[0]==='issue'?{comments}:args[0]==='pr'?
    {number:9,title:'T',body:'B',baseRefName:'main',reviews:[],comments:[]}:[[{user:{login:'r'},path:'a.txt',line:3,body:'here'}]]);
  const {base,text}=await issueContext('o/r',7,9,run),data=JSON.parse(text.split('\n')[2]);
  assert.equal(base,'main');
  assert.equal(data.issueComments.entries.at(-1).at,'d19');
  assert.equal(data.issueComments.omittedOlder+data.issueComments.entries.length,20);
  assert.equal(data.pullRequest.inlineComments[0].path,'a.txt');
  assert.ok(text.length<60000);
  assert.equal((await issueContext('o/r',7,undefined,run)).base,undefined);
});

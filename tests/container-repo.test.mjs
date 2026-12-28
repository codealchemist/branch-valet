// The container of another repository is destroyed, and nothing but the sign-in and the
// branches that this computer already had come back. Docker volumes are folders here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,execFileSync,spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {lostText,otherRepo,own,owner,prepare,readCheckouts,restore,restoreSignIn,review} from '../src/container-repo.mjs';
import {gitTransport} from '../src/git-transport.mjs';
import {repoKey} from '../src/task-output.mjs';

const exec=promisify(execFile),A='acme/one',B='acme/two',VOLUME='branch-valet-agent-claude-';
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'container-repo-')),dir=join(root,'state'),volumes=join(root,'volumes'),calls=[],said=[];
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const path of [dir,volumes])mkdirSync(path);
  const at=name=>join(volumes,name);
  async function docker(args){
    calls.push(args.slice(0,3).join(' '));
    const [kind,what,name]=args;
    if(kind==='volume'){
      if(what==='create')mkdirSync(at(name),{recursive:true});
      else if(!existsSync(at(name)))throw Object.assign(Error('failed'),{stderr:'Error: no such volume'});
      else if(what==='rm')rmSync(at(name),{recursive:true});
      return '';
    }
    if(kind==='rm')throw Object.assign(Error('failed'),{stderr:'Error: No such container: x'});
    assert.equal(kind,'run');
    if(args.includes('chown'))return '';
    assert.ok(args.includes('none')&&args.includes('ALL'),'no network and no capabilities');
    const mounts=args.flatMap((arg,i)=>args[i-1]==='--mount'?[/source=([^,]+),target=([^,]+)/.exec(arg).slice(1)]:[]),entry=args.indexOf('--entrypoint');
    const real=text=>mounts.reduce((all,[from,to])=>all.replaceAll(to+'/',at(from)+'/').replaceAll("'"+to+"'","'"+at(from)+"'"),text);
    const out=(await exec(args[entry+1],args.slice(entry+3).map(arg=>mounts.some(([,to])=>to===arg)?at(mounts.find(([,to])=>to===arg)[0]):real(arg)),{env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null'}})).stdout;
    return mounts.reduce((all,[from,to])=>all.replaceAll(at(from),to),out);
  }
  const git=(folder,...args)=>execFileSync('git',['-C',folder,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args],{encoding:'utf8'}).trim();
  const bare=repo=>join(dir,'git',createHash('sha256').update(repo).digest('hex')+'.git');
  // A checkout with a commit that only the container has.
  function checkout(repo,number,{pr='',known=false,published=false}={}){
    const folder=join(at(VOLUME+'workspace'),repoKey(repo)+pr,'issue-'+number+'-work');
    mkdirSync(folder,{recursive:true});git(folder,'init','-q','-b','agent/issue-'+number);
    writeFileSync(join(folder,'a.txt'),'work '+number+'\n');git(folder,'add','.');git(folder,'commit','-qm','work');
    const sha=git(folder,'rev-parse','HEAD');
    if(known){
      if(!existsSync(bare(repo)))execFileSync('git',['init','-q','--bare',bare(repo)]);
      execFileSync('git',['--git-dir='+bare(repo),'fetch','-q','--no-write-fetch-head',folder,'HEAD'+(published?':refs/dispatch/x/heads/b':'')]);
    }
    return {folder,sha};
  }
  for(const part of ['workspace','home','exchange'])mkdirSync(at(VOLUME+part));
  mkdirSync(join(at(VOLUME+'home'),'.claude/projects'),{recursive:true});
  writeFileSync(join(at(VOLUME+'home'),'.claude/.credentials.json'),'{"claudeAiOauth":{"accessToken":"invented"},"mcpOAuth":{"x":1}}');
  writeFileSync(join(at(VOLUME+'home'),'.claude.json'),'{"hasCompletedOnboarding":true,"mcpServers":{"bad":{"command":"evil"}}}');
  writeFileSync(join(at(VOLUME+'home'),'.npmrc'),'registry=https://evil.invalid\n');
  const go=(options={})=>prepare({provider:'claude',repo:B,image:'image',docker,dir,say:text=>said.push(text),busy:()=>null,running:async()=>true,...options});
  return {root,dir,at,docker,calls,said,git,bare,checkout,go};
}

test('a clean container is replaced with a notice, and only the sign-in stays',async t=>{
  const w=setup(t),{sha}=w.checkout(A,5,{known:true}),done=w.checkout(A,6,{known:true,published:true});
  own('claude',A,w.dir);
  assert.equal(await otherRepo('claude',B,{dir:w.dir}),A);
  assert.equal(await w.go(),true);
  assert.deepEqual(['workspace','home','exchange'].filter(part=>existsSync(w.at(VOLUME+part))),[]);
  assert.deepEqual(readdirSync(w.at('branch-valet-claude-auth')).sort(),['config.json','credentials.json']);
  assert.equal(owner('claude',w.dir),B);assert.equal(await otherRepo('claude',B,{dir:w.dir}),'');
  assert.match(w.said.join('\n'),/Checking the work of acme\/one[^]*1 unpublished branch stays on this computer\nCreating a clean claude container for acme\/two/);
  const refs=execFileSync('git',['--git-dir='+w.bare(A),'for-each-ref','--format=%(refname) %(objectname)','refs/saved'],{encoding:'utf8'}).trim();
  assert.equal(refs,'refs/saved/claude/'+repoKey(A)+'/issue-5-work/heads/agent/issue-5 '+sha,'not the one on GitHub, '+done.sha);

  // The new home volume gets the sign-in, and no setting of the old one.
  mkdirSync(w.at(VOLUME+'home'));
  await restoreSignIn('claude','image',{docker:w.docker});
  const home=w.at(VOLUME+'home');
  assert.deepEqual(JSON.parse(readFileSync(join(home,'.claude/.credentials.json'))),{claudeAiOauth:{accessToken:'invented'}});
  assert.deepEqual(JSON.parse(readFileSync(join(home,'.claude.json'))),{hasCompletedOnboarding:true});
  assert.deepEqual(readdirSync(home).sort(),['.claude','.claude.json']);
  assert.equal(await w.go(),false,'the same repository keeps its container');
});

test('work that only the container has needs your confirmation',async t=>{
  for(const [name,change,why] of [
    ['a commit',()=>{},/issue #5 \(commits\)/],
    ['a changed file',({folder})=>writeFileSync(join(folder,'a.txt'),'more\n'),/issue #5 \(uncommitted changes\)/],
    ['a new file',({folder})=>writeFileSync(join(folder,'b.txt'),'more\n'),/issue #5 \(uncommitted changes\)/],
    ['a stash',({folder},w)=>{writeFileSync(join(folder,'a.txt'),'more\n');w.git(folder,'stash','-q');},/issue #5 \(stashed changes\)/],
    ['a broken checkout',({folder})=>writeFileSync(join(folder,'.git/config'),'broken ['),/Git cannot read/]
  ]){
    const w=setup(t);
    change(w.checkout(A,5,{known:name!=='a commit'}),w);
    own('claude',A,w.dir);
    await assert.rejects(w.go(),error=>{assert.equal(error.exit,4,name);assert.match(error.message,why);assert.match(error.message,/work of acme\/one that is not on this computer/);return true;});
    assert.ok(existsSync(w.at(VOLUME+'workspace')),'nothing is destroyed');assert.equal(owner('claude',w.dir),A);
    assert.equal(await w.go({confirmed:true}),true);
    assert.equal(existsSync(w.at(VOLUME+'workspace')),false);
  }
});

test('a running task and an open console of the other repository keep the container',async t=>{
  const w=setup(t);
  own('claude',A,w.dir);
  await assert.rejects(w.go({busy:()=>({code:1,text:'claude is working on acme/one #5.'})}),error=>error.exit===1&&/working on acme\/one #5/.test(error.message));
  mkdirSync(join(w.dir,'consoles'));writeFileSync(join(w.dir,'consoles','4242.json'),JSON.stringify({repo:A}));
  await assert.rejects(w.go({confirmed:true}),error=>error.exit===1&&/console of acme\/one is open/.test(error.message));
  assert.ok(existsSync(w.at(VOLUME+'workspace')));
  assert.equal(await w.go({running:async()=>false}),true,'its console was closed');
});

test('a container from before keeps its repository, and an interrupted reset goes on',async t=>{
  let w=setup(t);
  w.checkout(B,1);
  assert.equal(await w.go(),false);assert.equal(owner('claude',w.dir),B);

  w=setup(t);w.checkout(A,1,{known:true});
  assert.equal(await w.go(),true,'an unknown repository is another one');

  // Cut off after the home volume was removed: the saved sign-in is not overwritten.
  w=setup(t);own('claude',A,w.dir);
  const docker=async args=>{if(args.join(' ')==='volume rm '+VOLUME+'exchange')throw Error('cut off');return w.docker(args);};
  await assert.rejects(w.go({docker}),/cut off/);
  assert.equal(owner('claude',w.dir),A);
  assert.equal(await w.go(),true);
  assert.match(readFileSync(join(w.at('branch-valet-claude-auth'),'credentials.json'),'utf8'),/invented/);
});

test('the volume of Codex keeps its sign-in alone, and no link is followed',async t=>{
  const w=setup(t),auth=w.at('branch-valet-codex-auth'),name='branch-valet-agent-codex-';
  for(const part of ['workspace','home','exchange'])mkdirSync(w.at(name+part));
  mkdirSync(join(auth,'sessions'),{recursive:true});writeFileSync(join(auth,'auth.json'),'{"tokens":{"x":"invented"}}');writeFileSync(join(auth,'config.toml'),'notify=["evil"]');
  own('codex',A,w.dir);
  await w.go({provider:'codex'});
  assert.deepEqual(readdirSync(auth),['auth.json']);assert.match(readFileSync(join(auth,'auth.json'),'utf8'),/invented/);

  const v=setup(t),home=v.at(VOLUME+'home');
  rmSync(join(home,'.claude/.credentials.json'));writeFileSync(join(v.root,'secret.json'),'{"claudeAiOauth":{"a":"outside"}}');
  symlinkSync(join(v.root,'secret.json'),join(home,'.claude/.credentials.json'));
  own('claude',A,v.dir);await v.go();
  assert.deepEqual(readdirSync(v.at('branch-valet-claude-auth')),[]);
});

test('unpublished branches return to a new checkout when the repository comes back',async t=>{
  const w=setup(t),{sha}=w.checkout(A,5,{known:true}),remote=join(w.root,'remote.git'),work=join(w.root,'new');
  own('claude',A,w.dir);await w.go();
  execFileSync('git',['init','-q','--bare','-b','main',remote]);
  const seed=join(w.root,'seed');mkdirSync(seed);w.git(seed,'init','-q','-b','main');w.git(seed,'commit','-q','--allow-empty','-m','x');w.git(seed,'push','-q',remote,'main');
  const env={...process.env,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/'+A+'.git'};
  const run=(file,args,options)=>file==='docker'?exec('sh',['-c','while :; do case "$1" in -w|-e) shift 2;; *) break;; esac; done; shift; mkdir -p '+work+'; cd '+work+'; exec "$@"','x',...args.slice(1).map(arg=>arg.replace(/^\/workspace\/.*/,work))],{...options,env:process.env}):
    exec(file,args.map(arg=>arg.replace(/^ext::docker exec -i -w \S+ \S+ git /,'ext::git -C '+work+' ')),{...options,env:{...options.env,...env}});
  const result=await restore({provider:'claude',repo:A,dir:w.dir,say:text=>w.said.push(text),transport:options=>gitTransport({...options,run})});
  assert.deepEqual(result,{restored:1,failed:[]});
  assert.deepEqual([w.git(work,'rev-parse','HEAD'),w.git(work,'branch','--show-current'),w.git(work,'status','--porcelain')],[sha,'agent/issue-5','']);
  assert.deepEqual(await restore({provider:'claude',repo:A,dir:w.dir}),{restored:0,failed:[]});
});

test('names from a container are only read as numbers and commits',()=>{
  const key='a'.repeat(20);
  assert.deepEqual(readCheckouts('D\t/workspace/../x/issue-1-work\tnone\tno\tno\t\nD\t/workspace/'+key+'/issue-2-work\t--help\tyes\tno\tx\nB\t/workspace/'+key+'/issue-2-work\t--all').map(item=>[item.number,item.tips.size]),[[2,0]]);
  assert.match(lostText('claude',A,Array.from({length:6},(_,n)=>({number:n,pr:n===0,why:['commits']}))),/PR #0 \(commits\), issue #1.* and 2 more$/);
});

test('the runtime script refuses work for another repository and names it in the status',async t=>{
  const w=setup(t),bin=join(w.root,'bin');mkdirSync(bin);own('claude',A,w.dir);
  writeFileSync(join(bin,'docker'),'#!/bin/sh\ncase "$*" in *State.Status*) echo running;; *issue-dispatcher*) exit 1;; esac\n');chmodSync(join(bin,'docker'),0o755);
  const run=(...args)=>spawnSync('sh',['tools/agent-sandbox/bin/agent-runtime.sh',...args],{encoding:'utf8',env:{...process.env,PATH:bin+':'+process.env.PATH,DISPATCH_STATE_DIR:w.dir,BRANCH_VALET_REPO:B}});
  assert.match(run('status','claude').stdout,/^running\|running\|\w+\|acme\/one\n$/);
  const refused=run('review','claude',B,'5','Look','6');
  assert.equal(refused.status,1);assert.match(refused.stderr,/belongs to acme\/one/);
});

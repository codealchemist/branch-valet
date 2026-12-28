import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {COMMANDS,helpText,parse} from '../src/commands.mjs';
import {githubProblem,locate} from '../src/project.mjs';
import {VERSION,readProject} from '../src/start.mjs';

const cli=fileURLToPath(new URL('../src/cli.mjs',import.meta.url));
function setup(t,gh){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'cli-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root=join(dir,'game'),bin=join(dir,'bin');
  mkdirSync(join(root,'src/deep'),{recursive:true});mkdirSync(bin);
  const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'});
  git('init','-q');git('-c','user.name=x','-c','user.email=x@example.com','commit','-q','--allow-empty','-m','x');git('worktree','add','-q',join(dir,'tree'));
  writeFileSync(join(bin,'gh'),'#!/bin/sh\n'+gh,{mode:0o755});
  const run=(args,cwd=root)=>spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',env:{...process.env,HOME:join(dir,'home'),DISPATCH_STATE_DIR:join(dir,'state'),PATH:bin+':'+process.env.PATH}});
  return {dir,root,bin,run};
}
const answers=`pwd >> "$HOME.calls"\ncase "$*" in *--jq*) echo o/game;; *) echo '{"nameWithOwner":"o/game","defaultBranchRef":{"name":"main"},"viewerPermission":"WRITE"}';; esac\n`;

test('a command, its folder and what follows are read',()=>{
  assert.deepEqual(parse([]),{command:'',folder:undefined,args:[],dev:false});
  assert.deepEqual(parse(['-C','../x','logs','12']),{command:'logs',folder:'../x',args:['12'],dev:false});
  assert.match(parse(['../x']).error,/no command "\.\.\/x"/);assert.match(parse(['-C']).error,/needs a folder/);assert.match(parse(['--fast']).error,/no option --fast/);
  assert.equal(parse(['release','--help']).command,'release');assert.ok(parse(['--version']).version);
  // npm start -- folder and npm run logs -- folder 12
  assert.deepEqual(parse(['--dev','../x']),{command:'',folder:'../x',args:[],dev:true});
  assert.deepEqual(parse(['--dev','logs','../x','12']),{command:'logs',folder:'../x',args:['12'],dev:true});
  assert.deepEqual(parse(['--dev','usage','7']),{command:'usage',folder:undefined,args:['7'],dev:true});
});

test('the help names every command, and each one has its program',()=>{
  for(const {name,script} of COMMANDS){assert.ok(helpText().includes('\n  '+name),name);if(script)assert.ok(existsSync(new URL('../src/'+script,import.meta.url)),script);}
  assert.match(helpText('logs'),/^Usage: branch-valet logs <PR>/);
});

test('the repository is found from a subfolder and from a worktree',async t=>{
  const {dir,root}=setup(t,'exit 1');
  assert.equal((await locate(join(root,'src/deep'))).root,root);
  assert.equal((await locate(join(dir,'tree'))).root,join(dir,'tree'));
  assert.equal((await locate(dir)).root,'');
  await assert.rejects(locate(join(dir,'none')),/There is no folder/);
  assert.match((await readProject(dir)).problem.text,/not inside a Git repository/);
});

test('it says what is missing for GitHub',()=>{
  const kind=error=>githubProblem(error,'/x/game').kind;
  assert.deepEqual([kind({code:'ENOENT'}),kind({stderr:'To get started with GitHub CLI, please run:  gh auth login'}),kind({stderr:'no git remotes found'}),
    kind({stderr:'none of the git remotes configured for this repository point to a known GitHub host.'}),kind({stderr:"GraphQL: Could not resolve to a Repository with the name 'o/x'."}),kind({stderr:'error connecting to api.github.com'}),kind({stderr:'odd'})],
  ['gh','sign-in','remote','remote','access','offline','other']);
});

test('a command works from a subfolder and with -C, without a path',t=>{
  const {dir,root,run}=setup(t,answers);
  for(const result of [run(['logs','12'],join(root,'src/deep')),run(['-C','game','logs','12'],dir),run(['--dev','logs','game','12'],dir)]){
    assert.equal(result.stdout.trim(),'No recorded events for PR #12 of o/game.',result.stderr);assert.equal(result.status,0);
  }
  assert.match(run(['logs','12'],dir).stderr,/not inside a Git repository/);
  assert.equal(run(['logs','x']).status,2);
  assert.equal(run(['--version']).stdout.trim(),VERSION);
});

test('without access it stops and names the reason',t=>{
  const {run}=setup(t,'echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4');
  const {status,stderr}=run(['logs','12']);
  assert.equal(status,1);assert.match(stderr,/not signed in\. Run: gh auth login/);
});

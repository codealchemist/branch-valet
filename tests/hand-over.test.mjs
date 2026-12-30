// Two folders stand in for the volumes of the two agents, and a script for Docker.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {workspace} from '../src/review-tools.mjs';
import {handOver} from '../tools/hand-over.mjs';

function setup(t,{second=true}={}){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hand-over-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const at=agent=>join(root,'branch-valet-agent-'+agent)+workspace('o/r','6');
  const git=(agent,...args)=>execFileSync('git',['-C',at(agent),'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args],{encoding:'utf8'}).trim();
  const write=(agent,name,text)=>{mkdirSync(dirname(join(at(agent),name)),{recursive:true});writeFileSync(join(at(agent),name),text);};
  mkdirSync(at('codex'),{recursive:true});git('codex','init','-q','-b','main');write('codex','.gitignore','node_modules\ndist\n');git('codex','add','.');git('codex','commit','-qm','Base');
  if(second){mkdirSync(dirname(at('claude')),{recursive:true});execFileSync('git',['clone','-q',at('codex'),at('claude')]);git('claude','switch','-qc','agent/issue-6');}
  git('codex','config','user.name','BranchValet');git('codex','config','user.email','bot@example.invalid');git('codex','switch','-qc','agent/issue-6');
  write('codex','package.json','{}');git('codex','add','.');git('codex','commit','-qm','Start');
  write('codex','package.json','{"a":1}');write('codex','src/new.ts','new');write('codex','dist/x','built');write('codex','node_modules/a/x','package');
  const docker=join(root,'docker');
  // docker exec [-i] -w <folder> <container> <command>. Folders of a container are under its name.
  writeFileSync(docker,`#!/bin/sh
shift; [ "$1" != -i ] || shift
folder=$2; box='${root}/'$3; shift 3
if [ "$1" = sh ]; then script=$3; dir=$5; shift 5; cd "$box"; exec sh -ec "$script" hand-over "$box$dir" "$@"; fi
cd "$box$folder"; exec "$@"
`,{mode:0o755});
  const calls=[],state={held:true},run=(more={})=>handOver({repo:'o/r',number:'6',from:'codex',to:'claude',docker,records:()=>({state:{...state,...more},owner:agent=>agent==='claude'&&more.other||'o/r'}),gh:async args=>{calls.push(args);},say(){}});
  return {git,write,at,run,calls};
}

test('the other agent gets the commits and the unsaved work, and the first one keeps its own',async t=>{
  for(const second of [true,false]){
    const {git,at,run,calls}=setup(t,{second}),head=git('codex','rev-parse','HEAD'),status=git('codex','status','--porcelain'),sha=await run();
    assert.equal(git('claude','rev-parse','HEAD'),sha);assert.equal(git('claude','rev-parse','HEAD^'),head);
    assert.equal(git('claude','branch','--show-current'),'agent/issue-6');assert.equal(git('claude','status','--porcelain'),'');
    assert.equal(readFileSync(join(at('claude'),'src/new.ts'),'utf8'),'new');assert.equal(readFileSync(join(at('claude'),'package.json'),'utf8'),'{"a":1}');
    for(const name of ['dist','node_modules'])assert.equal(existsSync(join(at('claude'),name)),false);
    assert.equal(git('codex','rev-parse','HEAD'),head);assert.equal(git('codex','status','--porcelain'),status);
    assert.deepEqual(calls,[['issue','edit','6','--repo','o/r','--add-label','agent:claude','--remove-label','agent:codex']]);
    assert.equal(await run(),sha,'it can run again');
  }
});

test('nothing changes when the other agent has work of its own or a decision is open',async t=>{
  const {git,write,run,calls}=setup(t);
  await assert.rejects(run({pending:{}}),/decision/);await assert.rejects(run({held:false}),/not stopped/);
  await assert.rejects(run({other:'o/game'}),/claude container belongs to o\/game/);
  write('claude','own.txt','own');await assert.rejects(run(),/unsaved work of its own/);
  git('claude','add','.');git('claude','commit','-qm','Own');const own=git('claude','rev-parse','HEAD');
  await assert.rejects(run(),/commits of its own/);
  assert.equal(git('claude','rev-parse','HEAD'),own);assert.deepEqual(calls,[]);
});

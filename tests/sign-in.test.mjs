import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {signedIn} from '../src/sign-in.mjs';
import {patient} from '../src/resource-scheduler.mjs';
import {checks} from '../src/setup-checks.mjs';
import {draftAgent} from '../src/draft-agent.mjs';
import {dashboard as s,authNeeded,checkAuth,linkedPrs,menuRows,progress} from '../src/dispatcher.mjs';

const fail=(change)=>async()=>{throw Object.assign(Error('Command failed'),change);};

test('only the agent can say that it is not signed in',async()=>{
  const calls=[];
  assert.equal(await signedIn('claude',async args=>{calls.push(args.join(' '));return '';}),true);
  assert.equal(await signedIn('codex',async args=>{calls.push(args.join(' '));return '';}),true);
  assert.deepEqual(calls,['exec branch-valet-agent-claude claude auth status','exec branch-valet-agent-codex codex login status']);
  assert.equal(await signedIn('codex',fail({code:1,stderr:'Not logged in\n'})),false);
  assert.equal(await signedIn('claude',fail({code:1,stderr:''})),false);
  for(const [why,change] of Object.entries({
    'out of time':{killed:true,code:null,signal:'SIGTERM'},'no Docker program':{code:'ENOENT'},'Docker is closed':{code:1,stderr:'Cannot connect to the Docker daemon at unix:///x'},
    'the container stopped':{code:1,stderr:'Error response from daemon: container x is not running'},'no program inside':{code:127,stderr:'exec failed'},'killed':{code:137}}))
    assert.equal(await signedIn('claude',fail(change)),null,why);
});

test('a slow Docker is asked again before giving up',async()=>{
  let tries=0;
  const slow=times=>args=>patient(args,{run:async()=>{if(tries++<times)throw Object.assign(Error('slow'),{killed:true});return {stdout:'ok'};}});
  assert.equal(await signedIn('claude',slow(2)),true);assert.equal(tries,3);
  tries=0;assert.equal(await signedIn('claude',slow(3)),null);
});

test('without an answer, nothing asks for a new sign-in',async t=>{
  // The first-time screen.
  const check=error=>checks({run:async(file,args)=>{if(args[0]==='exec')throw Object.assign(Error('x'),error);return 'running';}})('claude');
  assert.deepEqual(await check({killed:true}),{state:'warning',detail:'Docker did not answer, so the sign-in was not checked'});
  assert.deepEqual(await check({code:1}),{state:'missing',detail:'not signed in'});
  // New issues.
  const draft=auth=>draftAgent('o/r',{state:async()=>({agent:'running',proxy:'running',auth}),ask:async()=>''}).extract('claude',{name:'x',text:'y'});
  await assert.rejects(draft(null),/Docker did not answer, so the claude sign-in could not be checked/);
  await assert.rejects(draft(false),/Sign in to claude first/);
  // The Issues console, with a container that runs and a Docker that fails.
  const dir=mkdtempSync(join(tmpdir(),'sign-in-')),path=process.env.PATH;
  t.after(()=>{process.env.PATH=path;linkedPrs().set([]);s.containerStates={};s.claudeAuthReady=null;s.menuMode='main';s.pendingAgent='';rmSync(dir,{recursive:true,force:true});});
  const docker=script=>{writeFileSync(join(dir,'docker'),'#!/bin/sh\n'+script+'\n');chmodSync(join(dir,'docker'),0o755);};
  process.env.PATH=dir+':'+path;s.repo='o/r';s.issues=[];linkedPrs().set([]);
  s.containerStates={'agent:claude':{agent:'running',proxy:'running'}};
  s.menuMode='container-mode';s.pendingAgent='agent:claude';
  const button=()=>menuRows().flat().find(item=>item.shortcut==='6').label;
  docker('echo "Cannot connect to the Docker daemon at unix:///x" >&2; exit 1');
  assert.equal(await checkAuth('agent:claude'),null);
  assert.match(authNeeded('agent:claude'),/^Docker did not answer, so the Claude sign-in/);
  assert.equal(button(),'Sign in');assert.deepEqual(progress().signIn,[],'no alert in Duet');
  docker('exit 1');
  assert.equal(await checkAuth('agent:claude'),false);
  assert.equal(authNeeded('agent:claude'),'Complete Claude sign-in from the container menu first.');
  assert.equal(button(),'Sign in required');assert.deepEqual(progress().signIn,['claude']);
  docker('exit 0');
  assert.equal(await checkAuth('agent:claude'),true);assert.equal(button(),'Sign in again');
});

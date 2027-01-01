import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {execFileSync} from 'node:child_process';
import {stripVTControlCharacters} from 'node:util';
import {accountModels,forAccount,modelsAreOld,readModels} from '../src/account-models.mjs';
import {adapters} from '../src/agent-adapters.mjs';
import {modelLines,modelNames,turnModel} from '../src/agent-models.mjs';
import {agentsLines} from '../src/agents-view.mjs';
import {askTool} from '../src/ask-tool.mjs';
import {checks,stepsFor} from '../src/setup-checks.mjs';

// A tool that prints these events when it was asked.
const tool=(...events)=>(agent,how)=>askTool(agent,how,()=>{
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){}});
  child.stdin.resume();setImmediate(()=>{child.stdout.end(events.map(event=>JSON.stringify(event)+'\n').join(''));child.stdout.on('end',()=>child.emit('close',0));});
  return child;
});
const levels=(...names)=>names.map(value=>({value,label:value}));
const grok=(...models)=>tool({usual:models[0].id,models});
function folder(t){
  const dir=mkdtempSync(join(tmpdir(),'models-')),before=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;rmSync(dir,{recursive:true,force:true});});
}

test('each tool lists the models and efforts of its account',async t=>{
  folder(t);
  const all=['low','medium','high','xhigh','max'];
  await readModels('claude',{ask:tool({type:'system'},{type:'control_response',response:{request_id:'models',response:{models:[
    {value:'default',resolvedModel:'claude-opus-5-6',displayName:'Default (recommended)',supportedEffortLevels:all},{value:'opus',resolvedModel:'claude-opus-5-6',displayName:'Opus 5.6',supportedEffortLevels:all},
    {value:'sonnet',resolvedModel:'claude-sonnet-5-6',displayName:'Sonnet 5.6',supportedEffortLevels:all},{value:'claude-haiku-4-5-20251001',displayName:'Haiku 4.5'}]}}})});
  assert.deepEqual(accountModels('claude').models,[{id:'claude-opus-5-6',name:'Opus 5.6',efforts:all,usual:true},{id:'claude-sonnet-5-6',name:'Sonnet 5.6',efforts:all},{id:'claude-haiku-4-5-20251001',name:'Haiku 4.5',efforts:[]}]);
  const codex=(model,hidden,isDefault)=>({id:model,model,displayName:model.toUpperCase(),hidden,isDefault,supportedReasoningEfforts:['low','high','ultra'].map(reasoningEffort=>({reasoningEffort}))});
  await readModels('codex',{ask:tool({id:0,result:{}},{id:1,result:{data:[codex('gpt-6.3-astra',false,true),codex('gpt-reserve',true,false)]}})});
  assert.deepEqual(accountModels('codex').models,[{id:'gpt-6.3-astra',name:'GPT-6.3-ASTRA',efforts:['low','high'],usual:true}],'without hidden models and efforts that BranchValet does not know');
  await readModels('grok',{ask:grok({id:'grok-4.7',name:'Grok 4.7',reasoning_efforts:levels('xhigh','high','medium','low')})});
  assert.deepEqual(accountModels('grok').models,[{id:'grok-4.7',name:'Grok 4.7',efforts:['low','medium','high','xhigh'],usual:true}]);
  assert.equal(modelsAreOld('grok'),false);assert.equal(modelsAreOld('grok',Date.now()+2*864e5),true);
});

test('a problem keeps the last list, and a name that is no model never gets in',async t=>{
  folder(t);
  await readModels('grok',{ask:grok({id:'grok-9',name:'Grok 9'},{id:'x; rm -rf ~',name:'bad'})});
  assert.deepEqual(accountModels('grok').models.map(item=>item.id),['grok-9']);
  for(const ask of [tool(),tool({usual:'',models:[]}),async()=>{throw Error('no Docker');}])await assert.rejects(readModels('grok',{ask}));
  assert.deepEqual(accountModels('grok').models.map(item=>item.id),['grok-9']);
  mkdirSync(join(process.env.DISPATCH_STATE_DIR,'models'),{recursive:true});writeFileSync(join(process.env.DISPATCH_STATE_DIR,'models','codex.json'),'{"models":[{"id":"a b"}]}');
  assert.equal(accountModels('codex'),undefined);
});

test('work uses what the account offers, and a model of your settings stays',()=>{
  const list={models:[{id:'new-1',efforts:['low','high']},{id:'new-2',efforts:['medium'],usual:true},{id:'plain',efforts:[]}]},turn=(model,effort,own)=>forAccount('x',{model,effort},own,list);
  assert.deepEqual(forAccount('x',{model:'old',effort:'low'},false,null),{model:'old',effort:'low'},'nothing changes without a list');
  assert.deepEqual(turn('new-1','high',false),{model:'new-1',effort:'high'});
  assert.deepEqual(turn('new-1','medium',false),{model:'new-1',effort:'low'},'the nearest lower effort');
  assert.deepEqual(turn('new-2','low',true),{model:'new-2',effort:'medium'});
  assert.deepEqual(turn('new-1[1m]','low',false),{model:'new-1[1m]',effort:'low'});
  assert.deepEqual(turn('plain','max',false),{model:'plain',effort:'max'},'it does not say its efforts');
  assert.deepEqual(turn('old','high',false),{model:'new-2',effort:'medium',insteadOf:'old'});
  assert.deepEqual(turn('old','high',true),{model:'old',effort:'high',unlisted:true});
});

test('the next turn and the list of the agents show it at once',async t=>{
  folder(t);
  const {model}=adapters.get('grok').models.deep,text=()=>agentsLines([{id:'grok',name:'Grok',state:{agent:'running',proxy:'running'},auth:true,lists:true,models:modelLines('grok')}],0,120).map(stripVTControlCharacters).join('\n');
  assert.equal(turnModel('grok','deep').model,model);assert.match(text(),/were not read yet\. Open it, then 7\./);
  await readModels('grok',{ask:grok({id:'grok-9',name:'Grok 9',reasoning_efforts:levels('low','medium')})});
  assert.deepEqual(turnModel('grok','deep'),{level:'deep',model:'grok-9',effort:'medium'});assert.equal(modelNames('grok'),'Grok 9');
  assert.match(text(),/does not offer Grok [\d.]+, so Grok 9 takes its place\.\nlight {5}Grok 9 · low effort\nstandard {2}Grok 9 · medium effort\ndeep {6}Grok 9 · medium effort\nYour account offers, read at .+:\n {2}Grok 9 · low, medium$/);
});

test('the setup reads them after the sign-in, and never stops because of them',async()=>{
  const steps=stepsFor(['grok','copilot'],'o/game');
  assert.deepEqual(steps.slice(-3).map(({id,needs})=>[id,needs]),[['grok','images'],['grok:models','grok'],['labels','gh']]);
  const check=(state,models)=>checks({agents:['grok'],run:async()=>state,models})('grok:models');
  assert.match((await check('running',async()=>({models:[{},{}]}))).detail,/^Grok [\d.]+ · your account offers 2$/);
  const failed=await check('running',async()=>{throw Error('x');});assert.equal(failed.state,'warning');assert.match(failed.detail,/were not read/);
  const stopped=await check('exited',()=>assert.fail('it is not started to look'));assert.equal(stopped.state,'ok');assert.match(stopped.detail,/read when it starts/);
});

test('the command of Grok reads a new list, and puts the old one back without an answer',t=>{
  const home=mkdtempSync(join(tmpdir(),'grok-home-')),bin=join(home,'bin'),cache=join(home,'.grok/models_cache.json');t.after(()=>rmSync(home,{recursive:true,force:true}));
  mkdirSync(bin);mkdirSync(join(home,'.grok'));writeFileSync(cache,JSON.stringify({models:{old:{info:{id:'old'}}}}));
  const [,...args]=adapters.get('grok').listModels.command,run=()=>execFileSync('sh',args,{env:{HOME:home,PATH:bin+':'+process.env.PATH},encoding:'utf8',stdio:['ignore','pipe','ignore']});
  const fake=body=>writeFileSync(join(bin,'grok'),'#!/bin/sh\n'+body,{mode:0o755});
  fake('echo "Default model: grok-9"');assert.throws(run);
  fake('[ ! -f ~/.grok/models_cache.json ] || exit 1\necho \'{"models":{"grok-9":{"info":{"id":"grok-9","name":"Grok 9"}}}}\' > ~/.grok/models_cache.json\necho "Default model: grok-9"');
  assert.deepEqual(adapters.get('grok').listModels.read(JSON.parse(run())),[{id:'grok-9',name:'Grok 9',usual:true,efforts:[]}]);
});

test('the local model picker saves only the personal standard model and applies it to the next turn',async t=>{
  folder(t);
  const {chooseStandardModel}=await import('../src/local-models.mjs');
  const {personalFile,readPersonal}=await import('../src/settings.mjs');
  writeFileSync(personalFile(),JSON.stringify({updates:{checkHours:12},models:{standard:{ollama:{effort:'low'}}}}));
  const pick=async keys=>{
    const input=new PassThrough();input.setRawMode=raw=>{input.isRaw=raw;};input.pause();
    const output=new PassThrough();output.columns=80;
    const result=chooseStandardModel('ollama',{input,output,list:async()=>['first:3b','second:7b']});
    await new Promise(resolve=>setImmediate(resolve));
    for(const key of keys)input.write(key);
    try{return await result;}finally{
      assert.equal(input.isRaw,false);
      assert.equal(input.isPaused(),true);
      assert.equal(output.listenerCount('resize'),0);
    }
  };
  const light=turnModel('ollama','light');
  await pick('\x1b[B\r');
  assert.equal(await pick('2\x1b'),'Selection cancelled.');
  const own=readPersonal();
  assert.equal(own.updates.checkHours,12);
  assert.deepEqual(own.settings.models.standard.ollama,{model:'second:7b',effort:'low'});
  assert.deepEqual(turnModel('ollama'),{level:'standard',model:'second:7b',effort:'low'});
  assert.deepEqual(turnModel('ollama','light'),light);
  await pick('1\r');
  assert.equal(turnModel('ollama').model,'first:3b');
  writeFileSync(personalFile(),'{');
  await assert.rejects(pick('2\r'));
});

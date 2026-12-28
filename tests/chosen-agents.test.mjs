import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

// The choice is read when a tool opens, so each case is a process of its own.
function ask(t,config,code,repo='o/game'){
  const dir=mkdtempSync(join(tmpdir(),'chosen-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'config.json'),JSON.stringify(config));
  return JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',env:{...process.env,HOME:dir,DISPATCH_STATE_DIR:dir,BRANCH_VALET_REPO:repo}}).trim().split('\n').at(-1));
}
const pr="{number:1,state:'OPEN',isDraft:false,owners:['claude'],labels:[],reviewRequests:[],headRefOid:'a',repo:'o/game'}";

test('an agent that was not chosen is not offered, picked or sent a review',t=>{
  const model=`const {block,chosen}=await import('./src/pr-model.mjs'),{settle}=await import('./src/issue-routing.mjs');
    const pick=agent=>settle({labels:[],body:'',number:1,found:{agent,level:'light',files:[]},others:[],free:()=>1,waiting:()=>0,limited:()=>true}).agent;
    console.log(JSON.stringify([chosen,['codex','copilot'].map(name=>block(${pr},'review',name)),pick('codex'),pick('either')]))`;
  const [chosen,blocked,named,either]=ask(t,{agents:['claude','copilot']},model);
  assert.deepEqual([chosen,named,either],[['claude'],'claude','claude']);assert.match(blocked[0],/did not choose Codex/);assert.equal(blocked[1],'');
  assert.deepEqual(ask(t,{agents:['claude'],repositories:{'o/game':{agents:['codex']}}},model)[0],['codex']);
});

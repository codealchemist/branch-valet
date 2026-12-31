import test from 'node:test';
import assert from 'node:assert/strict';
import {readAccount,signOut} from '../src/account.mjs';
import {agentMenu,powerQuestion} from '../src/dashboard.mjs';

const up={agent:'running',proxy:'running'};
const menu=facts=>Object.fromEntries(agentMenu('Grok',{state:up,...facts},()=>{}).flat().map(item=>[item.shortcut,item]));
test('the menu of an agent signs in again, reads the account and signs out',()=>{
  const on=menu({auth:true});
  assert.deepEqual(['6','7','8'].map(k=>[on[k].label,on[k].disabled]),[['Sign in again',false],['Update account',false],['Sign out',false]]);
  const working=menu({auth:true,working:true});
  assert.deepEqual(['6','7','8'].map(k=>working[k].disabled),[true,false,true],'a turn keeps its sign-in');
  const out=menu({auth:false});
  assert.deepEqual([out['6'].label,out['6'].disabled,out['7'].disabled,out['8'].reason],['Sign in required',false,true,'Grok is not signed in.']);
  assert.match(powerQuestion('Grok','signout'),/^Sign out Grok\?/);
});
test('signing out uses the command of the adapter, and never while another console works',async()=>{
  const ran=[],run=async args=>ran.push(args.join(' '));
  for(const id of ['claude','codex','grok','ollama'])await signOut(id,{run,busy:()=>null});
  assert.deepEqual(ran,['exec branch-valet-agent-claude claude auth logout','exec branch-valet-agent-codex codex logout','exec branch-valet-agent-grok grok logout','exec branch-valet-agent-ollama sh /opt/agent-guides/adapters/ollama/sign-out.sh']);
  await assert.rejects(signOut('grok',{run,busy:()=>({code:1,text:'grok is working on #6.'})}),/working on #6/);assert.equal(ran.length,4);
});
test('reading the account says the plan, or what to do when the tool does not know it',async()=>{
  const models=async()=>({models:[{}]});
  assert.match(await readAccount('codex',{models,usage:async()=>true,last:()=>({plan:'plus'})}),/^Codex works with .+\. Your account offers 1 model\. Plan: plus\.$/);
  assert.match(await readAccount('grok',{models}),/does not say your plan\. If you changed it, sign in again with 6\.$/);
  assert.equal(await readAccount('claude',{models:async()=>{throw Error('x');},usage:async()=>{throw Error('x');}}),'The models of Claude were not read. The plan was not read.');
});

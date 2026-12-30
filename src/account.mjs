// The account of an agent: sign out, and read again what it offers. Signing in is
// tools/agent-sandbox/bin/sign-in.sh, and it can run again while the old sign-in still works.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {listsModels,readModels} from './account-models.mjs';
import {adapters,agentName} from './agent-adapters.mjs';
import {modelNames} from './agent-models.mjs';
import {blocker} from './runtime-idle.mjs';
import {lastReading,refresh,reportsUsage} from './usage.mjs';

const exec=promisify(execFile);
export async function signOut(agent,{run=args=>exec('docker',args,{timeout:60000}),busy=blocker}={}){
  // Another console can be working with it.
  const work=busy(agent,{force:true});
  if(work)throw Error(work.text);
  await run(['exec','branch-valet-agent-'+agent,...adapters.get(agent).signIn.signOut]);
}
// Reads the models, the plan and the usage again, and says what it found. It calls no model.
export async function readAccount(agent,{models=readModels,usage=refresh,last=lastReading}={}){
  const [offer,limits]=await Promise.allSettled([listsModels(agent)?models(agent):null,reportsUsage(agent)?usage(agent,0):null]),name=agentName(agent);
  const plan=limits.status==='fulfilled'&&last(agent)?.plan;
  return [offer.status==='rejected'?'The models of '+name+' were not read.':offer.value?name+' works with '+modelNames(agent)+'. Your account offers '+offer.value.models.length+(offer.value.models.length===1?' model.':' models.'):name+' cannot list its models.',
    plan?'Plan: '+plan+'.':limits.status==='rejected'?'The plan was not read.':'It does not say your plan. If you changed it, sign in again with 6.'].join(' ');
}

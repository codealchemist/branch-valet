// The models and efforts that each account offers, as the tool of the agent lists them. They
// differ by plan and change over time. Reading them uses nothing. The last list of each agent
// stays on this computer, in ~/.branch-valet/models. agent-models.mjs works with it.
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {EFFORTS,adapters} from './agent-adapters.mjs';
import {askTool} from './ask-tool.mjs';
import {stateRoot} from './state-root.mjs';

const DAY=864e5,HOUR=36e5,file=agent=>join(stateRoot(),'models',agent+'.json');
// The name reaches a command line, so it has the same form as one in the settings.
export const validModel=name=>typeof name==='string'&&/^[\w.:[\]-]{1,100}$/.test(name);

export const listsModels=agent=>Boolean(adapters.get(agent)?.listModels);
// A frame and a turn ask for it several times. Another process can have read a new one.
const kept=new Map();
export function accountModels(agent,now=Date.now()){
  const path=file(agent),old=kept.get(path);
  if(old&&Math.abs(now-old.at)<5000)return old.list;
  let list;try{list=JSON.parse(readFileSync(path,'utf8'));if(!list.models?.length||!list.models.every(item=>validModel(item.id)))list=undefined;}catch{}
  kept.set(path,{at:now,list});return list;
}

const tried=new Map();
// Asks the tool and saves its answer. Without an answer, the last list stays.
export async function readModels(agent,{ask=askTool,now=Date.now}={}){
  if(!listsModels(agent))throw Error('Its tool cannot list its models.');
  tried.set(agent,now());
  const found=await ask(agent,adapters.get(agent).listModels),models=[];
  for(const {id,name,efforts,usual} of Array.isArray(found)?found:[]){
    if(!validModel(id))continue;
    const same=models.find(item=>item.id===id);
    if(same){if(usual)same.usual=true;continue;}
    models.push({id,name:String(name||id).slice(0,60),efforts:EFFORTS.filter(effort=>Array.isArray(efforts)&&efforts.includes(effort)),...(usual?{usual:true}:{})});
  }
  if(!models.length)throw Error('Its tool did not list any model.');
  const list={agent,readAt:new Date(now()).toISOString(),models},path=file(agent),temp=path+'.'+process.pid;
  mkdirSync(join(stateRoot(),'models'),{recursive:true,mode:0o700});
  writeFileSync(temp,JSON.stringify(list,null,2)+'\n',{mode:0o600});renameSync(temp,path);
  kept.set(path,{at:now(),list});
  return list;
}
// Once a day is enough by itself, and after a problem once an hour.
export const modelsAreOld=(agent,now=Date.now())=>listsModels(agent)&&now-(tried.get(agent)||0)>HOUR&&now-(Date.parse(accountModels(agent,now)?.readAt)||0)>DAY;

// What an account really runs for a model and effort of the settings. A model that you or the
// repository wrote stays, because a list is not always complete. A model that only comes with
// the program gives way to the usual one of the account. The effort then goes to the nearest
// lower one that the model has.
export function forAccount(agent,{model,effort},own,list=accountModels(agent)){
  const base=model.replace(/\[[^\]]*\]$/,''),listed=list?.models.find(item=>item.id===model||item.id===base);
  if(!list||own&&!listed)return {model,effort,...(list?{unlisted:true}:{})};
  const item=listed||list.models.find(item=>item.usual)||list.models[0],able=item.efforts;
  const next=!able.length||able.includes(effort)?effort:able.findLast(name=>EFFORTS.indexOf(name)<EFFORTS.indexOf(effort))||able[0];
  return {model:listed?model:item.id,effort:next,...(listed?{}:{insteadOf:model})};
}

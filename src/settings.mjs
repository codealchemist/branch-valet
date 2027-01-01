// What BranchValet does by default, and what changes it. The defaults come with the program,
// in dispatcher.config.json, and nobody edits that file: an update replaces it. On top go:
// 1. The project's own file, .branch-valet/config.json, for everyone who works on it. The
//    start reads it from the default branch on GitHub, see shared-settings.mjs, never from
//    the open folder. It only has labels, models and limits of the agents, and where the
//    project plans its work.
// 2. The personal file of this computer, ~/.branch-valet/config.json.
// See docs/settings.md.
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {EFFORTS,adapters,agentIds,defaultAgents,isDomain,isGithub,providers} from './agent-adapters.mjs';
import {METHODS} from './bmad-stories.mjs';
import {stateRoot} from './state-root.mjs';

export const SHARED_FILE='.branch-valet/config.json';
export const personalFile=()=>join(stateRoot(),'config.json');
export const PROVIDERS=providers,AGENTS=agentIds;
export const DEFAULTS=JSON.parse(readFileSync(new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url),'utf8'));

DEFAULTS.models={light:{},standard:{},deep:{}};
DEFAULTS.agentCommands={};
// The adapters say which model each level uses.
for(const [id,adapter] of adapters){
  for(const level of Object.keys(DEFAULTS.models))DEFAULTS.models[level][id]=adapter.models[level];
  const args=['{repo}','{issue}','{prompt}'];
  DEFAULTS.agentCommands['agent:'+id]={command:'{tooling}/tools/agent-sandbox/bin/agent-runtime.sh',
    args:['work',id,...args],discussionArgs:['discuss',id,...args],reviewArgs:['review',id,...args,'{pr}']};
}

const LEVELS=['light','standard','deep'];
// A path of the repository, never one that leaves it.
const inside=path=>typeof path==='string'&&path.length<=300&&/^[^/\\\x00-\x1f\x7f:][^\\\x00-\x1f\x7f:]*$/.test(path)&&!path.split('/').includes('..');
const isObject=value=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const whole=(value,least)=>Number.isSafeInteger(value)&&value>=least;
// Only the program chooses the commands that it runs.
const FIXED=['agentCommands'];
// Objects whose keys are names that you choose.
const OPEN=providers.map(id=>'usage.'+id+'Credits');
const REPO=/^[-\w.]+\/[-\w.]+$/;

function parse(text,file){
  let data;
  try{data=JSON.parse(text);}catch(error){throw Error(file+' is not valid JSON: '+error.message);}
  if(!isObject(data))throw Error(file+' must be a JSON object.');
  return data;
}
// Puts change over base. Every name must exist in base, with the same kind of value.
function merge(base,change,file,path=''){
  const out={...base};
  for(const [name,value] of Object.entries(change)){
    const at=path?path+'.'+name:name,known=base[name];
    if(!Object.hasOwn(base,name)&&!OPEN.includes(path))throw Error(file+': there is no setting "'+at+'".');
    if(Object.hasOwn(base,name)&&(isObject(value)!==isObject(known)||Array.isArray(value)!==Array.isArray(known)||typeof value!==typeof known))
      throw Error(file+': "'+at+'" must be '+(Array.isArray(known)?'a list':isObject(known)?'an object':'a '+typeof known)+'.');
    out[name]=isObject(value)?merge(known,value,file,at):value;
  }
  return out;
}

// The project's file. What it cannot decide is left out and named in problems, so that a
// mistake in a repository never stops the console.
export function parseShared(text){
  const problems=[],shared={labels:[],models:{},agents:{}};
  if(!text?.trim())return {shared,problems};
  let data;
  try{data=parse(text,SHARED_FILE);}catch(error){return {shared,problems:[error.message]};}
  const no=reason=>void problems.push(SHARED_FILE+': '+reason);
  for(const name of Object.keys(data))if(!['labels','models','agents','planning'].includes(name))no('"'+name+'" is not a setting that a repository can have. It was left out.');
  if(data.models!==undefined){
    if(!isObject(data.models))no('"models" must be an object.');
    else for(const [level,agents] of Object.entries(data.models)){
      if(!LEVELS.includes(level)||!isObject(agents)){no('"models" has levels: '+LEVELS.join(', ')+'.');continue;}
      for(const [agent,value] of Object.entries(agents)){
        if(!PROVIDERS.includes(agent)||!isObject(value)||!/^[\w.:[\]-]{1,100}$/.test(value.model||'')||!EFFORTS.includes(value.effort)){no('the model of '+agent+' for '+level+' needs "model" and "effort" ('+EFFORTS.join(', ')+').');continue;}
        (shared.models[level]||={})[agent]={model:value.model,effort:value.effort};
      }
    }
  }
  if(data.agents!==undefined){
    if(!isObject(data.agents))no('"agents" must be an object.');
    else for(const [name,value] of Object.entries(data.agents)){
      if(!['review','development'].includes(name)||!whole(value,1)||value>10)no('"agents" takes review and development, from 1 to 10.');
      else shared.agents[name]=value;
    }
  }
  if(data.planning!==undefined){
    const {method,...paths}=isObject(data.planning)?data.planning:{},own=Object.entries(paths);
    if(!METHODS.includes(method))no('"planning" needs "method": '+METHODS.join(' or ')+'.');
    else if(own.some(([name,path])=>!['epics','stories'].includes(name)||!inside(path)))no('"planning" takes "epics" and "stories", each a path inside the repository.');
    else shared.planning={method,...Object.fromEntries(own.map(([name,path])=>[name,path.replace(/^\.\//,'').replace(/\/+$/,'')]))};
  }
  if(data.labels!==undefined){
    if(!Array.isArray(data.labels))no('"labels" must be a list.');
    else for(const item of data.labels.slice(0,100)){
      const {name,color,description=''}=isObject(item)?item:{};
      if(typeof name!=='string'||!name.trim()||name.length>50||/[,\x00-\x1f\x7f]/.test(name)||color!==undefined&&!/^[0-9a-f]{6}$/i.test(color)||typeof description!=='string'||description.length>100||/[\x00-\x1f\x7f]/.test(description))no('a label needs a name of up to 50 characters, a color such as 2DA44E and a description of up to 100.');
      else shared.labels.push({name:name.trim(),...(color?{color:color.toUpperCase()}:{}),...(item.description!==undefined?{description}:{})});
    }
  }
  return {shared,problems};
}

const chosen=(value,at,file)=>{
  if(!Array.isArray(value)||value.some(name=>!AGENTS.includes(name)))throw Error(file+': "'+at+'" must be a list of '+AGENTS.join(', ')+'.');
  return AGENTS.filter(name=>value.includes(name));
};
// The personal file. A mistake stops the start with its reason: guessing could start an
// agent that you turned off.
export function parsePersonal(text,file=personalFile()){
  const own={agents:undefined,repositories:{},network:{allow:[]},updates:{checkHours:8},settings:{}};
  if(!text?.trim())return own;
  const {agents,repositories,network,updates,...settings}=parse(text,file);
  if(agents!==undefined)own.agents=chosen(agents,'agents',file);
  if(repositories!==undefined){
    if(!isObject(repositories))throw Error(file+': "repositories" must be an object.');
    for(const [repo,value] of Object.entries(repositories)){
      if(!REPO.test(repo)||!isObject(value)||Object.keys(value).some(name=>name!=='agents'))throw Error(file+': "repositories" takes names such as owner/name, each with "agents".');
      own.repositories[repo.toLowerCase()]=value.agents===undefined?{}:{agents:chosen(value.agents,'repositories.'+repo+'.agents',file)};
    }
  }
  if(network!==undefined){
    if(!isObject(network)||Object.keys(network).some(name=>name!=='allow')||!Array.isArray(network.allow))throw Error(file+': "network" takes "allow", a list of domains.');
    own.network.allow=[...new Set(network.allow.map(name=>String(name).trim().toLowerCase()))].sort();
    for(const name of own.network.allow){
      if(!isDomain(name))throw Error(file+': "'+name+'" is not a domain name such as api.example.com.');
      if(isGithub(name))throw Error(file+': agents cannot reach '+name+'. BranchValet checks their work and pushes it for them.');
    }
  }
  if(updates!==undefined){
    if(!isObject(updates)||Object.keys(updates).some(name=>name!=='checkHours')||!Number.isFinite(updates.checkHours)||updates.checkHours<0||updates.checkHours>0&&updates.checkHours<1||updates.checkHours>24*30)throw Error(file+': "updates.checkHours" must be 0, which turns it off, or from 1 to 720.');
    own.updates={checkHours:updates.checkHours};
  }
  if(settings.reviewRounds!==undefined&&(!whole(settings.reviewRounds,0)||settings.reviewRounds>10))throw Error(file+': "reviewRounds" must be a whole number from 0, which turns it off, to 10.');
  for(const name of FIXED)if(Object.hasOwn(settings,name))throw Error(file+': "'+name+'" cannot be changed.');
  merge(DEFAULTS,settings,file);
  const analyst=settings.analyzer?.agent;
  if(analyst!==undefined&&!adapters.get(analyst)?.analysis)throw Error(file+': "analyzer.agent" must be an agent that can do the analysis: '+providers.filter(id=>adapters.get(id).analysis).join(', ')+'.');
  own.settings=settings;
  return own;
}

// Everything together. A shared limit says how many agents may work, and the personal one
// how many this computer takes: the lower one counts.
export function combine(shared,own,file=personalFile()){
  const models=structuredClone(DEFAULTS.models);
  for(const [level,agents] of Object.entries(shared.models))Object.assign(models[level],agents);
  const limits={...DEFAULTS.resources.workers.agent,...shared.agents};
  const base={...DEFAULTS,models,resources:{...DEFAULTS.resources,workers:{...DEFAULTS.resources.workers,agent:limits}}};
  const all=merge(base,own.settings,file),mine=own.settings.resources?.workers?.agent||{};
  for(const name of ['review','development'])if(whole(mine[name],1)&&shared.agents[name])all.resources.workers.agent[name]=Math.min(mine[name],shared.agents[name]);
  return {...all,labels:shared.labels,...(shared.planning?{planning:shared.planning}:{})};
}

const readText=file=>{try{return readFileSync(file,'utf8');}catch(error){if(error.code==='ENOENT')return '';throw error;}};
// The start saves the project's file and passes its place on to every tool that it opens.
export const readShared=()=>parseShared(process.env.BRANCH_VALET_SHARED?readText(process.env.BRANCH_VALET_SHARED):'');
export const readPersonal=()=>parsePersonal(readText(personalFile()));

const {shared,problems}=readShared();
export const sharedProblems=problems;
export let personal,settings,settingsError='';
try{personal=readPersonal();settings=combine(shared,personal);}
catch(error){
  // The start shows the reason and stops. A tool that opens without it must not go on either.
  settingsError=error.message;personal=parsePersonal('');settings=combine(shared,personal);
}
export function requireSettings(){
  if(!settingsError)return;
  console.error(settingsError);process.exit(2);
}

// The agents that you chose, for one repository or for all. Without a choice, those that
// everyone has: a new agent never turns itself on.
export const agentsFor=(repo,own=personal)=>own.repositories[String(repo||'').toLowerCase()]?.agents||own.agents||defaultAgents;
export const usesAgent=(agent,repo=process.env.BRANCH_VALET_REPO)=>agentsFor(repo).includes(agent);
// Writes your choice into the personal file and keeps the rest of it. Without a repository
// it counts for all of them.
export function saveAgents(agents,repo=''){
  const data=personalData();
  if(repo){
    const known=Object.keys(data.repositories||{}).find(name=>name.toLowerCase()===repo.toLowerCase())||repo;
    data.repositories={...data.repositories,[known]:{...data.repositories?.[known],agents}};
  }else data.agents=agents;
  writePersonal(data);
}
function personalData(){
  const text=readText(personalFile());
  return text.trim()?parse(text,personalFile()):{};
}
export function saveStandardModel(provider,model){
  if(!adapters.get(provider)?.localModels||!model)throw Error('Choose an installed local model.');
  const data=personalData();
  const levels=data.models||={},standard=levels.standard||={};
  standard[provider]={...standard[provider],model};
  writePersonal(data);
}
function writePersonal(data){
  const next=JSON.stringify(data,null,2)+'\n';
  const own=parsePersonal(next),combined=combine(shared,own);
  mkdirSync(stateRoot(),{recursive:true,mode:0o700});
  const temp=personalFile()+'.'+randomUUID();
  writeFileSync(temp,next,{mode:0o600});renameSync(temp,personalFile());
  personal=own;settings=combined;
}

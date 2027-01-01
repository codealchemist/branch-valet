// Which model and effort each agent turn uses. The level comes from the model: label
// of the issue, and the values from the settings. Nothing is left to the
// defaults of the command line tools, which change with their versions.
import {accountModels,forAccount,validModel} from './account-models.mjs';
import {EFFORTS,adapters,agentName,providers} from './agent-adapters.mjs';
import {DEFAULTS,personal,settings} from './settings.mjs';

export const LEVELS=['light','standard','deep'];

export function modelConfig(models){
  for(const level of LEVELS)for(const provider of providers){
    const {model,effort}=models?.[level]?.[provider]||{};
    if(!/^[\w.:[\]-]+$/.test(model||'')||!EFFORTS.includes(effort))throw Error('Invalid model of '+provider+' for '+level+' in the settings');
  }
  return models;
}
modelConfig(settings.models);
// Whether you or the repository wrote this model. The others come with the program.
const own=(provider,level)=>Boolean(personal.settings.models?.[level]?.[provider]?.model)||settings.models[level][provider].model!==adapters.get(provider).models[level].model;
const configured=settings.analyzer||{enabled:false};
export const analyzer=configured.model?{...configured,...forAccount(configured.agent,configured,configured.model!==DEFAULTS.analyzer.model)}:configured;
// The model that chooses, without its version, for texts such as "Opus reads the issue".
export const analystName=()=>modelName(analyzer.model||'').replace(/ [\d.]+$/,'');

export const levelsOf=labels=>LEVELS.filter(level=>labels.includes('model:'+level));
// Undefined without a label. Of several, the strongest one counts.
export const highestLevel=labels=>levelsOf(labels).at(-1);

// {level, model, effort}. Work without a level is standard.
export function turnModel(provider,level,selectedModel){
  if(!LEVELS.includes(level))level='standard';
  if(adapters.get(provider)?.localModels&&validModel(selectedModel))return {level,...forAccount(provider,{...settings.models[level][provider],model:selectedModel},true)};
  const {model,effort}=forAccount(provider,settings.models[level][provider],own(provider,level));
  return {level,model,effort};
}
// The name that people know, such as Opus 5.6. Others stay as they are.
export const modelName=model=>[...adapters.values()].map(adapter=>adapter.modelName?.(model)).find(Boolean)||model;
// Who works and how, in one line.
export function turnName(provider,level){
  const turn=turnModel(provider,level);
  return [agentName(provider),turn.level,modelName(turn.model),turn.effort+' effort'].join(' · ');
}
export const modelArgs=(provider,{model,effort})=>adapters.get(provider).model({model,effort});
// The models of an agent for its list in the console: what each level runs, what gave way to
// what the account offers, and the rest of the offer.
export function modelLines(provider,now=Date.now()){
  const list=accountModels(provider,now),turns=LEVELS.map(level=>turnModel(provider,level)),notes=new Set();
  for(const level of LEVELS){
    const wanted=settings.models[level][provider],{insteadOf,unlisted,model,effort}=forAccount(provider,wanted,own(provider,level),list);
    if(insteadOf)notes.add('Your account does not offer '+modelName(insteadOf)+', so '+modelName(model)+' takes its place.');
    else if(unlisted)notes.add(modelName(model)+' comes from your settings, and your account does not list it. Its work can fail.');
    else if(effort!==wanted.effort)notes.add(modelName(model)+' has no '+wanted.effort+' effort, so it works with '+effort+'.');
  }
  return {levels:turns.map(({level,model,effort})=>level.padEnd(10)+modelName(model)+' · '+effort+' effort'),notes:[...notes],
    offer:list?.models.map(({name,efforts})=>name+(efforts.length?' · '+efforts.join(', '):''))||[],readAt:list?.readAt};
}
// The models of an agent, each once, such as "Sonnet 5.6, Opus 5.6".
export const modelNames=provider=>[...new Set(LEVELS.map(level=>modelName(turnModel(provider,level).model)))].join(', ');
// The tools take these options right after their name.
export const withModel=([tool,...args],provider,level,model)=>[tool,...modelArgs(provider,turnModel(provider,level,model)),...args];
// For agent-entrypoint.sh in the container.
export const modelEnv=({model,effort})=>['-e','AGENT_MODEL='+model,'-e','AGENT_EFFORT='+effort];
// For a program on this computer that starts the turn.
export const levelEnv=level=>({...process.env,DISPATCH_LEVEL:level||''});

// The label shown while a provider works, when its selected model matters.
export const workModelName=(provider,level)=>adapters.get(provider)?.localModels?turnName(provider,level||'standard'):undefined;

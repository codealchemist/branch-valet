// Which model and effort each agent turn uses. The level comes from the model: label
// of the issue, and the values from the settings. Nothing is left to the
// defaults of the command line tools, which change with their versions.
import {EFFORTS,adapters,agentName,providers} from './agent-adapters.mjs';
import {settings} from './settings.mjs';

export const LEVELS=['light','standard','deep'];

export function modelConfig(models){
  for(const level of LEVELS)for(const provider of providers){
    const {model,effort}=models?.[level]?.[provider]||{};
    if(!/^[\w.:[\]-]+$/.test(model||'')||!EFFORTS.includes(effort))throw Error('Invalid model of '+provider+' for '+level+' in the settings');
  }
  return models;
}
const models=modelConfig(settings.models);
export const analyzer=settings.analyzer||{enabled:false};
// The model that chooses, without its version, for texts such as "Opus reads the issue".
export const analystName=()=>modelName(analyzer.model||'').replace(/ [\d.]+$/,'');

export const levelsOf=labels=>LEVELS.filter(level=>labels.includes('model:'+level));
// Undefined without a label. Of several, the strongest one counts.
export const highestLevel=labels=>levelsOf(labels).at(-1);

// {level, model, effort}. Work without a level is standard.
export function turnModel(provider,level){
  if(!LEVELS.includes(level))level='standard';
  return {level,...models[level][provider]};
}
// The name that people know, such as Opus 5.6. Others stay as they are.
export const modelName=model=>[...adapters.values()].map(adapter=>adapter.modelName?.(model)).find(Boolean)||model;
// Who works and how, in one line.
export function turnName(provider,level){
  const turn=turnModel(provider,level);
  return [agentName(provider),turn.level,modelName(turn.model),turn.effort+' effort'].join(' · ');
}
export const modelArgs=(provider,{model,effort})=>adapters.get(provider).model({model,effort});
// The tools take these options right after their name.
export const withModel=([tool,...args],provider,level)=>[tool,...modelArgs(provider,turnModel(provider,level)),...args];
// For agent-entrypoint.sh in the container.
export const modelEnv=({model,effort})=>['-e','AGENT_MODEL='+model,'-e','AGENT_EFFORT='+effort];
// For a program on this computer that starts the turn.
export const levelEnv=level=>({...process.env,DISPATCH_LEVEL:level||''});

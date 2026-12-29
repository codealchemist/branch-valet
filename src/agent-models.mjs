// Which model and effort each agent turn uses. The level comes from the model: label
// of the issue, and the values from the settings. Nothing is left to the
// defaults of the command line tools, which change with their versions.
import {settings} from './settings.mjs';

const PROVIDERS=['claude','codex'],EFFORTS=['low','medium','high','xhigh','max'];
export const LEVELS=['light','standard','deep'];

export function modelConfig(models){
  for(const level of LEVELS)for(const provider of PROVIDERS){
    const {model,effort}=models?.[level]?.[provider]||{};
    if(!/^[\w.:[\]-]+$/.test(model||'')||!EFFORTS.includes(effort))throw Error('Invalid model of '+provider+' for '+level+' in the settings');
  }
  return models;
}
const models=modelConfig(settings.models);
export const analyzer=settings.analyzer||{enabled:false};

export const levelsOf=labels=>LEVELS.filter(level=>labels.includes('model:'+level));
// Undefined without a label. Of several, the strongest one counts.
export const highestLevel=labels=>levelsOf(labels).at(-1);

// {level, model, effort}. Work without a level is standard.
export function turnModel(provider,level){
  if(!LEVELS.includes(level))level='standard';
  return {level,...models[level][provider]};
}
// claude-opus-5-6 is Opus 5.6 and gpt-6.3-astra is GPT-6.3 Astra. Others stay as they are.
export function modelName(model){
  const [,family,major,minor]=/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/.exec(model)||[],[,version,kind]=/^gpt-([\d.]+)(?:-([a-z]+))?$/.exec(model)||[];
  const word=text=>text?text[0].toUpperCase()+text.slice(1):'';
  return family?word(family)+' '+major+(minor?'.'+minor:''):version?['GPT-'+version,word(kind)].filter(Boolean).join(' '):model;
}
// Who works and how, in one line.
export function turnName(provider,level){
  const turn=turnModel(provider,level);
  return [provider.replace(/^./,c=>c.toUpperCase()),turn.level,modelName(turn.model),turn.effort+' effort'].join(' · ');
}
export const modelArgs=(provider,{model,effort})=>provider==='claude'?['--model',model,'--effort',effort]:['-c','model="'+model+'"','-c','model_reasoning_effort="'+effort+'"'];
// Both tools take these options right after their name.
export const withModel=([tool,...args],provider,level)=>[tool,...modelArgs(provider,turnModel(provider,level)),...args];
// For agent-entrypoint.sh in the container.
export const modelEnv=({model,effort})=>['-e','AGENT_MODEL='+model,'-e','AGENT_EFFORT='+effort];
// For a program on this computer that starts the turn.
export const levelEnv=level=>({...process.env,DISPATCH_LEVEL:level||''});

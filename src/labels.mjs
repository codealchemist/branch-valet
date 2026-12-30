// Standard labels, shared by issue work, new issues and tests of pull requests.
import {agentName,describe,githubAgents,providers} from './agent-adapters.mjs';

export const labelDefinitions=[
  ...providers.map(id=>({name:'agent:'+id,color:describe(id).color,description:'Route work to the local '+agentName(id)+' agent.',manual:true})),
  ...githubAgents.map(id=>({name:'agent:'+id,color:describe(id).color,description:'Route work to GitHub '+agentName(id)+' Coding Agent.',manual:true})),
  {name:'status:ready',color:'2DA44E',description:'Ready for an agent to start work.',manual:true},
  {name:'status:in-progress',color:'D29922',description:'An agent has started work.'},
  {name:'status:in-review',color:'1F6FEB',description:'An agent has opened or updated a pull request for review.'},
  {name:'status:done',color:'6E7781',description:'Work is complete and accepted.'},
  {name:'review:pending',color:'FBCA04',description:'A second agent is reviewing the pull request.'},
  {name:'review:complete',color:'0E8A16',description:'The second-agent code review is complete.'},
  {name:'review:changes-requested',color:'D93F0B',description:'On a pull request: a review asks for changes. Its agent makes them.'},
  {name:'test:changes-needed',color:'D93F0B',description:'Tested by a person. It needs the fixes in the comments.'},
  {name:'test:passed',color:'0E8A16',description:'Tested by a person. This version works.'},
  {name:'model:light',color:'BFD4F2',description:'Small or mechanical work. Agents use their lighter model.',manual:true},
  {name:'model:standard',color:'5B8DEF',description:'Normal work. Agents use their usual model.',manual:true},
  {name:'model:deep',color:'1D3F91',description:'Hard or risky work. Agents use their strongest settings.',manual:true},
  {name:'type:feature',color:'0E8A16',description:'Something new. In the changelog under Features.',manual:true},
  {name:'type:fix',color:'D73A4A',description:'Something that worked wrong. In the changelog under Fixes.',manual:true},
  {name:'type:refactor',color:'C5DEF5',description:'Reorganized code. In the changelog under Maintenance.',manual:true},
  {name:'type:docs',color:'0075CA',description:'Only documentation. In the changelog under Maintenance.',manual:true},
  {name:'type:chore',color:'FEF2C0',description:'Tools, tests or dependencies. In the changelog under Maintenance.',manual:true},
  {name:'release:major',color:'B60205',description:'Breaking change. The next release raises the major version.',manual:true},
  {name:'release:minor',color:'0E8A16',description:'New feature. The next release raises the minor version.',manual:true},
  {name:'release:patch',color:'BFD4F2',description:'Fix or upkeep. The next release raises the patch version.',manual:true},
  {name:'release:none',color:'D4C5F9',description:'Listed in the changelog, but does not change the version.',manual:true},
  {name:'priority:critical',color:'B60205',description:'Highest priority issue.',manual:true},
  {name:'priority:high',color:'D93F0B',description:'High priority issue.',manual:true},
  {name:'priority:medium',color:'FBCA04',description:'Normal priority issue.',manual:true},
  {name:'priority:low',color:'0E8A16',description:'Low priority issue.',manual:true}
];

// The labels that BMAD 7 puts on GitHub, with the names of the project. See bmad-repo.mjs.
export function bmadLabels({types,status}){
  const kinds={epic:'Several stories. No agent starts it.',story:'A story of the plan.',spike:'A question to answer before building.',bug:'Something works wrong.'};
  return [
    {name:status.backlog,color:'EDEDED',description:'Not started yet.'},
    {name:status['in-progress'],color:'D29922',description:'Work has started.'},
    {name:status.review,color:'1F6FEB',description:'Built, and waiting for its review and merge.'},
    ...Object.entries(kinds).filter(([kind])=>types[kind]).map(([kind,description])=>({name:types[kind],color:kind==='bug'?'D73A4A':'8250DF',description,manual:kind!=='epic'})),
    {name:'hitl',color:'D93F0B',description:'A person has to take part. No agent starts it by itself.',manual:true},
    {name:'risk:low',color:'0E8A16',description:'Little harm if it goes wrong.',manual:true},
    {name:'risk:medium',color:'FBCA04',description:'Some harm if it goes wrong.',manual:true},
    {name:'risk:high',color:'B60205',description:'Serious harm if it goes wrong.',manual:true}
  ];
}
const REPLACED=['status:in-progress','status:in-review','status:done'];

// The labels of one repository: the standard ones, with the colors and descriptions that its
// own settings change, and the ones they add. The names of the standard ones stay, because
// the work depends on them. names: the ones of BMAD 7, which replace three of them.
export function repositoryLabels(own=[],names=null){
  const list=[...labelDefinitions.filter(label=>!names||!REPLACED.includes(label.name)),...(names?bmadLabels(names):[])].map(label=>({...label})),find=name=>list.find(label=>label.name.toLowerCase()===name.toLowerCase());
  for(const label of own){
    const known=find(label.name),{name,...changes}=label;
    if(known)Object.assign(known,changes,{own:Object.keys(changes)});
    else list.push({color:'EDEDED',description:'',...label,manual:true,own:Object.keys(changes)});
  }
  return list;
}
const readLabels=async(repo,run)=>JSON.parse(await run(['label','list','--repo',repo,'--limit','1000','--json','name,color,description']));
// What opening the repository would change: labels to create, and labels whose color or
// description the settings of the repository say otherwise.
export async function labelPlan(repo,run,own=[],names=null){
  const existing=await readLabels(repo,run),create=[],edit=[];
  for(const label of repositoryLabels(own,names)){
    const found=existing.find(item=>item.name.toLowerCase()===label.name.toLowerCase());
    if(!found)create.push(label);
    else if(label.own?.some(key=>(found[key]||'').toLowerCase()!==label[key].toLowerCase()))edit.push({...label,name:found.name});
  }
  return {existing,create,edit};
}
// Returns the names of all labels of the repository.
export async function applyLabels(repo,run,own=[],names=null){
  const {existing,create,edit}=await labelPlan(repo,run,own,names);
  for(const [action,list] of [['create',create],['edit',edit]])for(const label of list)
    await run(['label',action,label.name,'--repo',repo,'--color',label.color,'--description',label.description]);
  return [...existing,...create].map(label=>label.name);
}

// Looks things up in the data of the server. The use of each run is already worked out in
// src/usage.mjs: here it is only added up.
import {HOUR} from './format.js';

const AGENTS=['claude','codex','copilot'];
// What a run was for. The order gives the colors, and keeps two that look alike apart.
export const KINDS=[
  {key:'development',text:'Development',about:'Work on issues',color:'var(--s1)',works:['development','work']},
  {key:'review',text:'Review',about:'Reviews of pull requests',color:'var(--s2)',works:['review']},
  {key:'fixes',text:'Fixes',about:'Changes that a review or a test asked for',color:'var(--s3)',works:['fix']},
  {key:'tests',text:'Tests',about:'Analysis of tests',color:'var(--s4)',works:['test']},
  {key:'discussion',text:'Discussion',about:'Discussions with an agent',color:'var(--s5)',works:['discussion']},
  {key:'security',text:'Security',about:'Checks before a push',color:'var(--s6)',works:['security']},
  {key:'conflicts',text:'Conflicts',about:'Conflicts with the base branch',color:'var(--s7)',works:['conflicts']},
  {key:'preparation',text:'Preparation',about:'Drafts, choice of the agent and release notes',color:'var(--s8)',works:[]}
];
export const kindOf=run=>KINDS.find(item=>item.works.includes(run?.work))||KINDS.at(-1);

// Between two readings the use is spread over the time that the run was active, or over
// the whole time when no run was.
function byHour(pieces,runs){
  const found=new Map();
  const add=(from,to,value,key,id)=>{
    if(!(value>0))return;
    for(let at=new Date(from).setMinutes(0,0,0);at<to;at+=HOUR){
      const part=value*(Math.min(to,at+HOUR)-Math.max(from,at))/(to-from);
      if(!(part>0))continue;
      const cell=found.get(at)||{total:0,parts:new Map(),runs:new Map()};
      cell.total+=part;
      cell.parts.set(key,(cell.parts.get(key)||0)+part);
      if(id)cell.runs.set(id,(cell.runs.get(id)||0)+part);
      found.set(at,cell);
    }
  };
  for(const piece of pieces){
    for(const [id,value] of Object.entries(piece.runs)){
      const run=runs.get(id);
      let from=Math.max(piece.from,run?.started??0),to=Math.min(piece.to,run?.ended??Infinity);
      if(!(to>from)){from=piece.from;to=piece.to;}
      add(from,to,value,run?.task||'none',id);
    }
    add(piece.from,piece.to,piece.outside,'outside');
    add(piece.from,piece.to,piece.unknown,'unknown');
  }
  return found;
}

export function lookup(data){
  const {tasks,windows,accounts}=data,runs=new Map(data.runs.map(run=>[run.id,run])),hours={};
  const windowOf=agent=>{
    const all=windows[agent]||[];
    return all.find(item=>item.window===300)||all[0];
  };
  return {
    tasks,accounts,runs,windowOf,
    agents:AGENTS.filter(agent=>windows[agent]?.length||data.runs.some(run=>run.agent===agent)),
    repos:[...new Set(Object.values(tasks).map(task=>task.repo))].sort(),
    label(key){
      const task=tasks[key];
      if(!task)return 'No issue or PR';
      return (task.on==='pr'?'PR ':'')+'#'+task.number+(task.title?' '+task.title:'');
    },
    hoursOf:agent=>hours[agent]??=byHour(windowOf(agent)?.pieces||[],runs)
  };
}

// The colors of a day belong to its tasks with the most use.
export function tasksOfDay(cells,label){
  const sum=new Map(),apart=['outside','unknown'];
  for(const {parts} of cells)for(const [key,value] of parts)sum.set(key,(sum.get(key)||0)+value);
  const list=[...sum].filter(([key])=>![...apart,'none'].includes(key)).sort((a,b)=>b[1]-a[1]);
  const top=list.slice(0,5).map(([key])=>key);
  const place=key=>top.includes(key)?key:apart.includes(key)?'outside':'rest';
  const all=[
    ...top.map((key,i)=>({key,text:label(key),color:'var(--s'+(i+1)+')'})),
    {key:'rest',text:'Other tasks',color:'var(--rest)'},
    {key:'outside',text:'Outside BranchValet',color:'var(--outside)'}
  ];
  const split=parts=>all.map(item=>({
    ...item,
    value:[...parts].reduce((total,[key,value])=>total+(place(key)===item.key?value:0),0)
  })).filter(item=>item.value>0);
  return {series:split(sum),of:cell=>split(cell.parts)};
}

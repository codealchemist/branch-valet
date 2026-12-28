// What the usage was spent on, in the categories of usage.js.
import {addDays,midnight} from './format.js';
import {KINDS,kindOf} from './usage.js';

export const PERIODS=[[1,'Today'],[7,'7 days'],[30,'30 days'],[90,'90 days']];
const OUTSIDE={key:'outside',text:'Outside BranchValet',brief:'Outside',about:'Your own use of the accounts',color:'var(--outside)'};

// Copilot counts in credits, so it is never added to the others.
export const measured=usage=>usage.agents.filter(agent=>agent!=='copilot');
export const everyone=usage=>measured(usage).length>1?'all':usage.agents[0];

// What rose while a run without a count was active belongs to the kind of that run. Most
// of them are discussions.
function unmeasured(usage,agent,piece){
  const kinds=[...usage.runs.values()]
    .filter(run=>run.agent===agent&&!(run.tokens?.output>0)&&run.started<piece.to&&run.ended>piece.from)
    .map(run=>kindOf(run).key);
  return kinds.length?kinds:[OUTSIDE.key];
}

// who: an agent, or all. Returns the total in the unit of the window and its parts.
export function spending(usage,who,days,now){
  const since=addDays(midnight(now),1-days),agents=who==='all'?measured(usage):[who];
  const found=new Map([...KINDS,OUTSIDE].map(item=>[item.key,{...item,value:0,by:{},runs:0,output:0}]));
  const add=(key,agent,value)=>{
    if(!(value>0))return;
    const part=found.get(key);
    part.value+=value;
    part.by[agent]=(part.by[agent]||0)+value;
  };
  for(const agent of agents)for(const piece of usage.windowOf(agent)?.pieces||[]){
    if(piece.to<=since)continue;
    // Of a piece that began before the period, only the time inside it counts.
    const inside=(piece.to-Math.max(piece.from,since))/(piece.to-piece.from||1);
    for(const [id,value] of Object.entries(piece.runs))add(kindOf(usage.runs.get(id)).key,agent,value*inside);
    add(OUTSIDE.key,agent,piece.outside*inside);
    if(piece.unknown>0){
      const kinds=unmeasured(usage,agent,piece);
      for(const key of kinds)add(key,agent,piece.unknown*inside/kinds.length);
    }
  }
  for(const run of usage.runs.values()){
    if(run.ended<since||!agents.includes(run.agent))continue;
    const part=found.get(kindOf(run).key);
    part.runs++;
    part.output+=run.tokens?.output||0;
  }
  const parts=[...found.values()],total=parts.reduce((sum,part)=>sum+part.value,0);
  return {agents,total,parts:parts.filter(part=>part.value>0||part.runs>0).map(part=>({...part,share:total?part.value/total:0}))};
}

// How much the agents can take at the same time, for Claude Duet: who is busy,
// with what, and which turns wait in line. It holds only fixed words, numbers,
// agents and repository names.
import {providerName} from './pr-model.mjs';
import {defaults} from './resource-policy.mjs';
import {registry} from './resource-registry.mjs';

export const TURNS=defaults.workers.agent.limit;
const AGENTS=['claude','codex'];
const WORK={work:'work',review:'review',test:'test',discussion:'discussion',fix:'send-back',pipeline:'update',proposal:'update'};
const number=value=>Number.isSafeInteger(value)&&value>0;

// Why an agent cannot start another job. held is {number} or undefined.
export function busyText(agent,on,held){
  const name=providerName(agent);
  if(!number(held?.number))return on==='pr'?'The containers of '+name+' are changing':name+' is busy';
  return name+' is busy with '+(on==='pr'?'PR ':'issue ')+held.number+', and it takes one '+(on==='pr'?'PR job':'issue')+' at a time';
}

const REASONS=[[/^Worker in use$/,'its agent is on another turn'],[/^(agent limit|Earlier agent waiting)$/,'all turns are taken'],[/^(Needs \d+ MiB|Exceeds)/,'not enough memory for Docker']];
// The turns of every console on this computer, from the shared scheduler.
export function turns(jobs){
  const found=jobs.filter(job=>job.kind==='agent').map(job=>{
    const [,repo,pr,id]=/^([\w.-]+\/[\w.-]+) (?:(PR )|issue )?#(\d+)/.exec(job.label)||[];
    const agent=AGENTS.find(name=>job.container==='branch-valet-agent-'+name);
    return {running:Boolean(job.running),agent,...(id?{on:pr?'pr':'issue',number:Number(id),repo}:{}),...(job.running?{}:{reason:REASONS.find(([rule])=>rule.test(job.reason||''))?.[1]})};
  });
  const list=running=>found.filter(item=>item.running===running).map(({running,...item})=>item);
  return {limit:TURNS,running:list(true),waiting:list(false)};
}
const jobsNow=()=>{try{return registry().read().jobs;}catch{return [];}};

// agents: [{agent, issues, pulls, until}]. issues and pulls are the {number, work}
// that the agent does. issues is missing in PR Dispatcher, which starts none.
export function capacity(agents,jobs=jobsNow()){
  const list=(items,word)=>items.filter(item=>number(item.number)).map(item=>({number:item.number,work:WORK[item.work]||word}));
  return {
    agents:agents.filter(({agent})=>AGENTS.includes(agent)).map(({agent,issues,pulls=[],until})=>({agent,
      ...(issues?{issues:list(issues,'work'),canTakeIssue:!issues.length}:{}),
      pullRequests:list(pulls,'update'),canTakePullRequest:!pulls.length,
      ...(until?{usageLimitUntil:new Date(until).toISOString()}:{})})),
    turns:turns(jobs)
  };
}

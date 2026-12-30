// How much the agents can take at the same time. Each agent has separate slots for
// reviews and for development, so neither waits for the other. For Claude Duet it
// also says who is busy with what and which turns wait in line, only in fixed words,
// numbers, agents and repository names.
import {providerName,local as AGENTS} from './pr-model.mjs';
import {bucketOf as turnBucket,defaults} from './resource-policy.mjs';
import {registry} from './resource-registry.mjs';
import {jobTarget,turnFigures} from './turn-view.mjs';

const {review,development}=defaults.workers.agent;
export const SLOTS={review,development};
const WORK={work:'work',review:'review',test:'test',discussion:'discussion',fix:'send-back',pipeline:'update',proposal:'update'};
const number=value=>Number.isSafeInteger(value)&&value>0;

// What changes code takes a development slot: issue work, send-backs, conflicts and
// pushes, and discussions that can edit. What only reads takes a review slot: reviews,
// the analysis of test results and read-only discussions, which carry their bucket.
export const bucketOf=({work,role=work,bucket})=>bucket||(['review','test'].includes(role)?'review':'development');
// jobs are all jobs of one agent, as {on, number, work}. One without a number changes
// its containers, which holds up everything.
const inBucket=(jobs,bucket)=>jobs.filter(job=>number(job.number)&&bucketOf(job)===bucket);
export const freeSlots=(jobs,bucket)=>jobs.some(job=>!number(job.number))?0:Math.max(0,SLOTS[bucket]-inBucket(jobs,bucket).length);

// Why an agent cannot start another job of this kind now.
export function busyText(agent,bucket,jobs){
  const name=providerName(agent);
  if(jobs.some(job=>!number(job.number)))return 'The containers of '+name+' are changing';
  const list=inBucket(jobs,bucket).map(job=>(job.on==='pr'?'PR ':'issue ')+job.number),limit=SLOTS[bucket];
  return name+' is busy with '+list.join(' and ')+', and it takes '+limit+' '+(bucket==='review'?'review':'development job')+(limit===1?'':'s')+' at a time';
}

const REASONS=[[/^(review|development) limit$/,'its agent has all turns of this kind taken'],[/^Already under review$/,'another review of the same pull request runs'],
  [/^(Needs \d+ MiB|Exceeds|Earlier agent waiting)/,'not enough memory for Docker']];
// The turns of every console on this computer, from the shared scheduler.
export function turns(jobs){
  const found=jobs.filter(job=>job.kind==='agent').map(job=>{
    const agent=AGENTS.find(name=>job.container==='branch-valet-agent-'+name);
    return {running:Boolean(job.running),agent,kind:turnBucket(job),...jobTarget(job),...turnFigures(job),...(job.running?{}:{reason:REASONS.find(([rule])=>rule.test(job.reason||''))?.[1]})};
  });
  const list=running=>found.filter(item=>item.running===running).map(({running,...item})=>item);
  return {limitPerAgent:SLOTS,running:list(true),waiting:list(false)};
}
const jobsNow=()=>{try{return registry().read().jobs;}catch{return [];}};

// agents: [{agent, jobs, until}]. jobs are the {on, number, work} that the agent does.
export function capacity(agents,jobs=jobsNow()){
  const slots=(list,bucket)=>({limit:SLOTS[bucket],free:freeSlots(list,bucket),jobs:inBucket(list,bucket).map(({on,number,work})=>({on:on==='pr'?'pr':'issue',number,work:WORK[work]||'work'}))});
  return {
    agents:agents.filter(({agent})=>AGENTS.includes(agent)).map(({agent,jobs:list=[],until,state,auth,held})=>({agent,
      development:slots(list,'development'),reviews:slots(list,'review'),
      // For the dashboard, which asks Docker nothing.
      ...(state?{containers:{agent:state.agent,proxy:state.proxy,...(state.outdated?{outdated:true}:{}),...(state.operation?{operation:state.operation}:{}),...(held&&state.other?{other:true}:{})}}:{}),
      ...(typeof auth==='boolean'?{signedIn:auth}:{}),
      ...(until?{usageLimitUntil:new Date(until).toISOString()}:{})})),
    turns:turns(jobs)
  };
}

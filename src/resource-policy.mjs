import {readFileSync} from 'node:fs';

export function policy(config){
  for(const value of [config.budgetMiB,config.headroomMiB])
    if(!Number.isSafeInteger(value)||value<0)throw Error('Invalid scheduler memory budget');
  for(const kind of ['agent','draft','installer','scanner','test','browser','blender','updater']){
    const entry=config.workers[kind];
    // Agent turns have one limit for reviews and one for development, per agent.
    const limits=kind==='agent'?[entry?.review,entry?.development]:[entry?.limit];
    if(limits.some(limit=>!Number.isSafeInteger(limit)||limit<1)||
       !Number.isSafeInteger(entry.mib)||entry.mib<1||entry.mib>config.budgetMiB)
      throw Error('Invalid scheduler policy for '+kind);
  }
  return config;
}
export const defaults=policy(JSON.parse(readFileSync(
  new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url),'utf8')).resources);

export function memoryMiB(value){
  const match=/^([0-9.]+)\s*([KMGT]?i?B)$/i.exec(value.trim());
  if(!match||!Number.isFinite(Number(match[1])))throw Error('Unknown Docker memory unit: '+value);
  const unit=match[2].toUpperCase();
  const power=unit==='B'?0:1+'KMGT'.indexOf(unit[0]);
  return Math.ceil(Number(match[1])*(unit.includes('I')?1024:1000)**power/2**20);
}

export function accounting(config,sample,running){
  const budget=Math.max(0,Math.min(config.budgetMiB,sample.total-config.headroomMiB));
  const used=Object.values(sample.memory).reduce((a,b)=>a+b,0);
  // Add only the portion of a reservation that Docker hasn't measured yet.
  const reservations=new Map();
  for(const j of running)reservations.set(j.container,(reservations.get(j.container)||0)+j.mib);
  const reserved=[...reservations].reduce((sum,[name,mib])=>sum+Math.max(0,mib-(sample.memory[name]||0)),0);
  return {budget,used,reserved,free:budget-used-reserved};
}

// Which limit an agent turn counts towards. A console opened before the limits were
// separate only marks the reviews of pull requests.
export const bucketOf=job=>job.bucket||(job.reviewTarget?'review':'development');

// Admit in ticket order within a class. Independent classes can bypass blocked
// work, so a waiting implementation can't prevent its blocker from finishing.
export function plan(config,sample,jobs){
  const active=jobs.filter(j=>j.running);
  const blocked=new Set();
  for(const job of jobs){
    if(job.running)continue;
    const {kind,container,mib}=job;
    const {free,budget}=accounting(config,sample,active);
    const peers=active.filter(x=>x.container===container);
    const reserved=peers.reduce((sum,x)=>sum+x.mib,0);
    const needed=Math.max(0,mib-Math.max(0,(sample.memory[container]||0)-reserved));
    job.reason='';
    // The work of an agent shares its container: reviews, development and drafts of new
    // issues each have their own limit, and none waits for the other two.
    if(kind==='agent'){
      const turns=peers.filter(x=>x.kind==='agent'),bucket=bucketOf(job);
      if(job.reviewTarget&&turns.some(x=>x.reviewTarget===job.reviewTarget))job.reason='Already under review';
      else if(turns.filter(x=>bucketOf(x)===bucket).length>=config.workers.agent[bucket])job.reason=bucket+' limit';
    }else if(kind!=='draft'&&peers.some(x=>!['agent','draft'].includes(x.kind)))job.reason='Worker in use';
    if(!job.reason&&kind!=='workspace'){
      if(kind!=='agent'&&active.filter(x=>x.kind===kind).length>=config.workers[kind].limit)
        job.reason=kind+' limit';
      else if(blocked.has(kind))job.reason='Earlier '+kind+' waiting';
      else if(mib>budget)job.reason='Exceeds Docker budget';
      else if(needed>free)job.reason='Needs '+needed+' MiB, '+Math.max(0,free)+' available';
    }
    if(job.reason){
      if(job.reason.startsWith('Needs'))blocked.add(kind);
      continue;
    }
    job.running=true;
    active.push(job);
  }
  return accounting(config,sample,active);
}

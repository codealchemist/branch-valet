import {agentName} from './agent-adapters.mjs';
import {resources} from './resource-scheduler.mjs';
import os from 'node:os';
import {container} from './pr-runtime.mjs';
import {offered,providerName} from './pr-model.mjs';
import {bucketOf,defaults} from './resource-policy.mjs';

const local=offered.tester;
const gib=n=>(n/2**30).toFixed(1);
function ticks(){
  let idle=0,total=0;
  for(const {times} of os.cpus()){
    idle+=times.idle;
    total+=Object.values(times).reduce((a,b)=>a+b,0);
  }
  return {idle,total};
}

export function resourceStats(initial,usage,paint){
  const enabled=new Set(initial);
  const agents=local.map(container);
  let queue;
  let previous=ticks(),cpu='—',busy=false,readings=new Map(),failed=false;
  async function sample(extra=[]){
    if(busy)return;
    if(enabled.has('Machine')){
      const now=ticks(),delta=now.total-previous.total;
      if(delta>0)cpu=(100*(1-(now.idle-previous.idle)/delta)).toFixed(1)+'%';
      previous=now;
    }
    busy=true;
    const monitor=resources.snapshot().then(value=>{queue=value;},()=>{queue={error:'Check Docker and the resource registry'};});
    try{
      const targets=enabled.has('Containers')?null:[...(enabled.has('Agents')?agents:[]),...extra];
      readings=usage&&(targets===null||targets.length)?await usage(targets):new Map();
      failed=false;
    }catch{readings=new Map();failed=true;}
    finally{await monitor;busy=false;paint();}
  }
  function metrics(name){
    const value=readings.get(name);
    return 'CPU '+(value?.cpu||'—')+'  RAM '+(value?.ram||'—');
  }
  function lines(limit){
    const rows=[];
    if(queue?.error||queue?.jobs.some(j=>j.kind!=='workspace'||!j.running))
      rows.push('[J] '+queueLines(queue)[0]);
    if(enabled.has('Machine')){
      const total=os.totalmem();
      rows.push('Machine  CPU '+cpu+'  RAM '+gib(total-os.freemem())+'/'+gib(total)+' GiB');
    }
    if(enabled.has('Agents'))for(const provider of local){
      rows.push(agentName(provider)+' shared  '+metrics(container(provider)));
    }
    if(enabled.has('Containers')){
      if(!readings.size)rows.push(failed?'Docker stats unavailable':'No running dispatcher containers');
      for(const name of [...readings.keys()].sort()){
        if(enabled.has('Agents')&&agents.includes(name))continue;
        const label=name.replace(/^branch-valet-/,'').replace(/^(pr-tests-.{8}).{28}/,'$1');
        rows.push(label+'  '+metrics(name));
      }
    }
    if(rows.length<=limit)return rows;
    if(limit<1)return [];
    return [...rows.slice(0,limit-1),'+'+(rows.length-limit+1)+' stats · enlarge terminal'];
  }
  function options(){
    return ['Machine','Agents','Containers'].map((name,i)=>({
      key:String(i+1),title:name+(enabled.has(name)?' On':' Off'),
      toggle(){
        if(enabled.has(name))enabled.delete(name);
        else{
          enabled.add(name);
          if(name==='Machine'){previous=ticks();cpu='—';}
        }
      }
    }));
  }
  return {sample,metrics,lines,options,queue:()=>queueLines(queue).join("\n")};
}

export function queueLines(state){
  if(!state)return ['Reading scheduler…'];
  if(state.error)return ['Resource readings unavailable · '+state.error];
  const jobs=state.jobs.filter(j=>j.kind!=='workspace'||!j.running);
  if(!jobs.length)return ['No active or queued workers'];
  const waiting=jobs.filter(j=>!j.running);
  const {budget,used,reserved}=state.totals||{};
  const summary=state.totals?
    'Docker '+used+' MiB used + '+reserved+' reserved / '+budget+' budget':
    'Measuring Docker usage';
  const lines=[summary+' · '+(jobs.length-waiting.length)+' running · '+waiting.length+' queued'];
  for(const provider of local){
    const turns=jobs.filter(j=>j.kind==='agent'&&j.running&&j.container===container(provider));
    if(turns.length)lines.push(providerName(provider)+' · '+[['development','development'],['review','reviews']]
      .map(([bucket,name])=>name+' '+turns.filter(j=>bucketOf(j)===bucket).length+' of '+defaults.workers.agent[bucket]).join(' · '));
  }
  for(const j of [...waiting,...jobs.filter(x=>x.running)]){
    const age=Math.max(0,Math.floor((Date.now()-j.created)/1000));
    const measured=state.sample?.memory[j.container];
    const kind=['agent','draft'].includes(j.kind)?j.container.replace(/^branch-valet-agent-/,'')+' '+(j.kind==='draft'?'draft':bucketOf(j)):j.kind;
    const status=j.orphan?'Recovering':j.running?'Running':'Waiting';
    const info=j.running?(measured===undefined?'starting':measured+' MiB measured'):(j.reason||'checking capacity');
    lines.push(status+' · '+kind+' · '+j.label+' · '+age+'s · '+info+' · '+j.mib+' MiB estimate');
  }
  return lines;
}

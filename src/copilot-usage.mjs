// The monthly allowance of GitHub Copilot, and the reviews that it did on the PRs of a
// console. Copilot works on GitHub, so there are no tokens: only what is left of the
// month, and when each review was asked for and arrived. Like usage.mjs, it only records.
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {gh} from './pr-github.mjs';
import {copilotRequested,login} from './pr-model.mjs';
import {locked} from './resource-registry.mjs';
import {refresh,saveRun,usageRoot} from './usage.mjs';

const MINUTE=60000,HOUR=60*MINUTE;
const {copilotMinutes}=JSON.parse(readFileSync(new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url),'utf8')).usage;
// A month begins at midnight in UTC, wherever you are.
export const monthEnd=at=>{const day=new Date(at);return Date.UTC(day.getUTCFullYear(),day.getUTCMonth()+1);};

// GitHub has no documented way to read this for an own account. This is what Copilot's
// tools ask, with the sign-in of gh: no model is called, and nothing but these numbers is
// kept. If GitHub changes it, the last reading stays with its time.
export async function askCopilot(run=gh,now=Date.now){
  const {copilot_plan:plan,quota_snapshots:quota}=JSON.parse(await run(['api','copilot_internal/user']));
  const {unlimited,entitlement,percent_remaining:left}=quota?.premium_interactions||{};
  if(unlimited||!(entitlement>0)||!Number.isFinite(left))throw Error('Copilot has no monthly allowance to read');
  const remaining=quota.premium_interactions.remaining??entitlement*left/100;
  return {plan:/^[\w -]{1,40}$/.test(plan||'')?plan:undefined,windows:[{period:'month',usedPercent:Math.max(0,100-left),resetsAt:monthEnd(now()),
    credits:{included:entitlement,used:Math.max(0,Math.round(entitlement-remaining))}}]};
}
// copilotMinutes 0 in the config turns it off.
export const refreshCopilot=async(maxAge=copilotMinutes*MINUTE,{minutes=copilotMinutes,...options}={})=>
  minutes>0&&refresh('copilot',maxAge,{ask:()=>askCopilot(),...options});

const FILE='copilot-reviews.json';
const read=root=>{try{return JSON.parse(readFileSync(join(root,FILE),'utf8'));}catch{return {};}};
// Compares the PRs that a console just read with the reviews that were still to come. It
// also sees a review that was asked for on GitHub. A request that ends without a review
// leaves no record.
export async function followReviews(repo,prs,{root=usageRoot(),now=Date.now,look=refreshCopilot}={}){
  const mine=key=>key.startsWith(repo+'#');
  if(!prs.some(copilotRequested)&&!Object.keys(read(root)).some(mine))return;
  const done=[];let asked=false;
  await locked(root,temp=>{
    const before=read(root),next={...before};
    for(const key of Object.keys(before).filter(mine)){
      const {started,seen}=before[key],number=Number(key.split('#')[1]),pr=prs.find(item=>item.number===number);
      const review=(pr?.reviews||[]).find(item=>['copilot','copilot-pull-request-reviewer'].includes(login(item.author))&&Date.parse(item.submittedAt)>started);
      if(review)done.push({id:'copilot '+key+' '+started,agent:'copilot',repo,on:'pr',number,work:'review',started,ended:Date.parse(review.submittedAt),ok:true,complete:false});
      if(review||now()-seen>2*HOUR)delete next[key];
    }
    for(const pr of prs.filter(copilotRequested)){
      const key=repo+'#'+pr.number;
      asked||=!next[key];next[key]={started:next[key]?.started||now(),seen:now()};
    }
    writeFileSync(temp,JSON.stringify(next),{mode:0o600});renameSync(temp,join(root,FILE));
  },'The usage records are busy');
  for(const run of done)await saveRun(run,root);
  if(asked||done.length)await look(done.length?MINUTE:5*MINUTE);
}

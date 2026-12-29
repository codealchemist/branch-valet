// Why an agent did not take an issue. Copilot runs on GitHub, so the answer is in the
// timeline of the issue. Claude and Codex run here, so it is in their container, their
// sign-in or their usage limit.
import {isCopilot} from './trust.mjs';

export const COPILOT='agent:copilot',COPILOT_BOT='copilot-swe-agent[bot]';
export const COPILOT_SETTINGS='https://github.com/settings/copilot/features';
// The workflow of the repository and Copilot itself need a moment to answer.
export const GRACE=5*60000;
const EVENTS=['labeled','assigned','unassigned','commented','cross-referenced'];
const REFUSED=/unable to start|sufficient GitHub AI Credits/i,CREDITS=/sufficient GitHub AI Credits/i;

// Reads only what startOf() needs. Comments of people stay out.
export async function readTimeline(repo,number,run){
  const out=await run(['api','--paginate','repos/'+repo+'/issues/'+number+'/timeline?per_page=100','--jq',
    '.[]|select(.event as $e|'+JSON.stringify(EVENTS)+'|index($e))|{event,at:.created_at,label:.label.name,person:((.assignee//.user//.source.issue.user)|{login,type}),body:(if .event=="commented" and .user.type=="Bot" then .body[0:2000] else null end),pr:(if .source.issue.pull_request then .source.issue.number else null end),state:.source.issue.state}']);
  return out.split('\n').filter(Boolean).map(line=>JSON.parse(line)).map(event=>({...event,at:Date.parse(event.at)})).filter(event=>event.at);
}

// The answer of Copilot without its introduction, the id of the request and the links.
const answer=body=>String(body||'').replace(/^[\s\S]*?unable to start[^:\n]*:\s*/i,'').replace(/\(Request id:[^)]*\)?/gi,'').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/[\x00-\x1f\x7f-\x9f]+/g,' ').replace(/\s+/g,' ').trim();
const sentence=text=>(/^.*?[.!?](?=\s|$)/.exec(text)?.[0]||text).replace(/\.$/,'').slice(0,160);

// Returns {status, since, reason, assigned, pr, log}. status is one of: starting, credits,
// refused, untaken, running. Every time the issue gets agent:copilot or status:ready is a
// new attempt, and so is every assignment.
export function startOf(events,{working=false,now=Date.now()}={}){
  const last=test=>events.findLast(test)?.at||0,mine=event=>isCopilot(event.person);
  const given=last(event=>event.event==='labeled'&&event.label===COPILOT);
  const since=Math.max(given,last(event=>event.event==='labeled'&&event.label==='status:ready'));
  const log=events.filter(event=>event.at>=given&&mine(event)&&(['assigned','unassigned'].includes(event.event)||event.event==='commented'&&REFUSED.test(event.body)))
    .map(event=>({at:event.at,kind:event.event==='commented'?'refused':event.event,...(event.event==='commented'?{text:answer(event.body),credits:CREDITS.test(event.body)}:{})}));
  const recent=log.filter(item=>item.at>=since),at=kind=>recent.findLast(item=>item.kind===kind)?.at||0;
  const refused=recent.findLast(item=>item.kind==='refused'),assigned=at('assigned')>at('unassigned');
  const pr=events.findLast(event=>event.event==='cross-referenced'&&event.pr&&event.state==='open'&&mine(event))?.pr;
  const base={log,assigned,pr};
  if(pr)return {...base,status:'running',since:at('assigned')||since};
  if(refused&&refused.at>=at('assigned'))return {...base,status:refused.credits?'credits':'refused',since:refused.at,reason:refused.credits?'no GitHub AI Credits left':sentence(refused.text)||'it gave no reason'};
  if(working)return {...base,status:'running',since:at('assigned')||since};
  if(now-Math.max(since,at('assigned'),at('unassigned'))<GRACE)return {...base,status:'starting',since};
  return assigned?{...base,status:'running',since:at('assigned')}:{...base,status:'untaken',since,reason:at('unassigned')?'it was unassigned':'nobody assigned it'};
}
// Another agent can take the issue only when Copilot does not have it.
export const didNotStart=start=>['credits','refused','untaken'].includes(start?.status);

const clock=(at,now=Date.now())=>{
  const day=new Date(at),time=day.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
  return day.toDateString()===new Date(now).toDateString()?time:day.toLocaleDateString([],{month:'short',day:'numeric'})+' '+time;
};
const SHORT={credits:'No credits',refused:'Not started',untaken:'Not taken',starting:'Starting',running:'On GitHub'};
// For the Agent column and the line above the details. others names who can take it.
export function startStatus(start,others=''){
  const short=SHORT[start.status],give=others?' · w gives it to '+others:' · l changes its agent';
  if(start.status==='starting')return {short,text:'Waiting for Copilot to start on GitHub',tone:'33'};
  if(start.status==='running')return {short,text:'Copilot has it on GitHub'+(start.pr?' · PR #'+start.pr:start.since?' since '+clock(start.since):'')+' · o opens the issue',tone:'36'};
  if(start.status==='untaken')return {short,text:'✗ Copilot did not start · '+start.reason+' · check the workflow of the repository that assigns Copilot'+give,tone:'31'};
  return {short,text:'✗ Copilot did not start · '+start.reason+give,tone:'31'};
}
// The step of the flow between Ready and the work.
export function startStep(start){
  if(start.status==='starting')return {name:'Start',status:'running',detail:'Waiting for Copilot'};
  if(start.status==='running')return {name:'Start',status:'passed',detail:'Copilot has it on GitHub'+(start.pr?' · PR #'+start.pr:'')};
  const tries=start.log.filter(item=>item.kind==='refused').length;
  return {name:'Start',status:'failed',detail:'Copilot · '+start.reason+(start.since?' · '+clock(start.since):'')+(tries>1?' · '+tries+' attempts':'')};
}
// Last output of an issue that Copilot has or refused.
export function startLog(start){
  const say={assigned:()=>'Assigned to Copilot',unassigned:()=>'Copilot was unassigned',refused:item=>'Did not start: '+(item.text||'no reason given')};
  return ['Copilot runs on GitHub, so this computer has no log of it.','',
    ...(start.log.length?start.log.map(item=>clock(item.at)+'  '+say[item.kind](item)):['Copilot was not assigned since the issue got its label.']),
    ...(start.pr?['','Its pull request: #'+start.pr]:[]),
    ...(start.log.some(item=>item.credits)?['','Credits and budget: '+COPILOT_SETTINGS]:[])].join('\n');
}

// Why Claude or Codex cannot start a queued issue now. agent is the one that has to act:
// the one of the issue, or Claude when Agent Routing comes first. Returns null when nothing
// is in the way. Stopped containers are not: they start with the work.
export function localBlock({name,key,container,signedIn,limitedUntil=0,held=false,auto=false,routing=false,other=''}){
  const need=(short,text)=>({short,text:'! '+(routing?'Agent Routing needs '+name+', but '+text:text[0].toUpperCase()+text.slice(1)),tone:'31'});
  if(container?.operation)return null;
  if(container?.agent==='unknown')return need('No Docker','Docker does not answer · start Docker, then press r');
  if(container?.other&&held)return need('Container','the '+name+' container has unsaved work of '+container.other+' · '+key+', then 1 to decide');
  if(container?.outdated&&container.agent==='running'&&!container.other)return need('Outdated','the '+name+' container has an old image · '+key+', then r restarts it');
  if(container?.agent==='running'&&signedIn===false)return need('Sign in',name+' is not signed in · '+key+', then 6');
  if(limitedUntil&&!routing)return {short:'Usage limit',text:'! '+name+' reached its usage limit · it can go on at '+clock(limitedUntil)+(auto?other?' · Auto Send gives it to '+other:' · Auto Send starts it then':'')+' · W picks another agent',tone:'33'};
  return null;
}

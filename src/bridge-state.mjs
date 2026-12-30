// What BranchValet tells the outside about its work: which steps are done and
// what waits for you. Records are built from fixed words, numbers, dates, commit
// ids and GitHub links. Titles, branch and file names, findings, error messages
// and agent output never enter.
import {createHash} from 'node:crypto';
import {agentIds as AGENTS,agentName} from './agent-adapters.mjs';
import {ci,requested,reviewState,testResult} from './pr-model.mjs';
import {detect} from './privacy.mjs';
import {workflowSteps} from './flow.mjs';
import {resumeAt,resumesItself} from './agent-end.mjs';
import {outcome} from './issue-status.mjs';
import {FITS,manualLabels} from './duet-actions.mjs';
import {CHANGE_TYPES,typeOf} from './change-types.mjs';
import {awaitingUpdate,changesOf,stepOf} from './pr-flow.mjs';

export const STALE=60000;
const CONSOLES={issues:'Issues console',prs:'PR Dispatcher'};
const count=(n,word)=>n+' '+word+(n===1?'':'s');
// type: blocked work cannot continue, approval is a step only you take.
// say gets the subject, such as "PR 31", and the number of findings.
// weak kinds describe the pull request as it is, so work on its issue hides them.
export const KINDS={
  privacy:{type:'blocked',say:(on,n)=>'decide on '+count(n,'privacy finding')+' in '+on,resolve:'U, then resume'},
  security:{type:'blocked',say:(on,n)=>'decide on '+count(n,'security finding')+' in '+on,resolve:'U, then resume'},
  secrets:{type:'blocked',say:(on,n)=>'decide on '+n+(n===1?' key or credential':' keys or credentials')+' in '+on,resolve:'U, then resume'},
  dependencies:{type:'blocked',say:(on,n)=>'decide on '+count(n,'package request')+' for '+on,resolve:'U, then resume'},
  diverged:{type:'blocked',say:on=>'choose which version of '+on+' to keep',resolve:'U, then resume'},
  'held-review':{type:'blocked',memory:true,say:on=>'decide on private data in the review of '+on,resolve:'U'},
  stopped:{type:'blocked',say:on=>'check why the work on '+on+' stopped',resolve:{issues:'D or w',prs:'D or R'}},
  resume:{type:'blocked',say:on=>'resume '+on+', which has your decision',resolve:{issues:'w',prs:'U'}},
  push:{type:'approval',say:on=>'check and push the update of '+on,resolve:'u, then P'},
  report:{type:'approval',memory:true,say:on=>'post the report on '+on,resolve:'e'},
  'test-changes':{type:'approval',weak:true,say:on=>'send '+on+', which needs changes after your test, back to its agent',resolve:'R'},
  conflicts:{type:'blocked',weak:true,say:on=>'fix the conflicts of '+on,resolve:'x'},
  tests:{type:'blocked',weak:true,say:on=>'fix the failing tests of '+on,resolve:'D'},
  changes:{type:'approval',weak:true,say:on=>'read the review of '+on+', which asks for changes',resolve:{issues:'V, or w to send it back',prs:'V, or R to send it back'}},
  'review-comment':{type:'approval',weak:true,say:on=>'read the review comment on '+on,resolve:{issues:'V',prs:'V'}},
  'review-limit':{type:'approval',weak:true,say:on=>'decide on '+on+', which used up its automatic rounds of changes',resolve:{issues:'v, or merge',prs:'v, or merge'}},
  draft:{type:'approval',weak:true,where:'GitHub',say:on=>'mark '+on+' as ready',resolve:'Ready for review'},
  merge:{type:'approval',weak:true,where:'GitHub',say:on=>'approve and merge '+on,resolve:'merge'},
  decisions:{type:'blocked',say:on=>'answer what '+on+' needs from you before it gets an issue',resolve:'4 and read the story, or ask Duet to go through it with you'},
  'sign-in':{type:'blocked',say:on=>'sign in to '+on,resolve:'a, the number of the agent, then 6'}
};
const PENDING=['privacy','security','secrets','dependencies','diverged'];
const STEPS=['Prepare','Implementation','Verification','Publication','Privacy','Security','Tests','Push','Review','Changes requested','Merge'];
const STATUS=['pending','running','passed','failed','held','skipped'];
// How the last work on an issue in progress ended. The cause stays on this computer.
const OUTCOMES=['failed','interrupted','needs-you'];
// Auto Send resumes work after a usage limit. If it could not, the work waits for you.
const LATE=5*60000;
const LABELS=['ready','in-progress','in-review','done','blocked'];
// One word for the whole situation, which a request from Duet repeats. FITS in
// duet-actions.mjs lists what each one allows.
const WORDS={secrets:'security',dependencies:'packages',stopped:'failed',resume:'decided',push:'update-ready',report:'report-ready',tests:'tests-failed','test-changes':'test-changes-needed',changes:'changes-requested',merge:'ready-to-merge'};
const word=stop=>stop&&(WORDS[stop.kind]||stop.kind);
const RUNNING={work:'working',review:'reviewing',discussion:'discussing'};
const known=(list,value)=>list.includes(value)?value:undefined;
const number=value=>Number.isSafeInteger(value)&&value>0?value:undefined;
const sha=value=>/^[0-9a-f]{40}$/.test(value||'')?value:undefined;
const date=value=>Number.isFinite(value)?new Date(value).toISOString():undefined;
const repoName=value=>/^[\w.-]+\/[\w.-]+$/.test(value||'')?value:undefined;
const steps=list=>(list||[]).filter(step=>STEPS.includes(step.name)&&STATUS.includes(step.status)).map(({name,status})=>({name,status}));
const link=(repo,on,id)=>'https://github.com/'+repo+'/'+(on==='pr'?'pull':'issues')+'/'+id;

// saved is what caused the stop, so that a restart keeps the id and a new stop
// gets another one.
function waiting(repo,on,id,kind,saved,{agent,items,issue}={}){
  const waitId=createHash('sha256').update(JSON.stringify([repo,on,id,kind,saved])).digest('hex').slice(0,16);
  return {waitId,kind,type:KINDS[kind].type,on,...(on==='agent'?{agent}:on==='story'?{number:id}:{number:id,url:link(repo,on,id)}),
    ...(number(items)?{count:items}:{}),...(number(issue)?{issue}:{})};
}
function decision(repo,on,id,state,extra){
  const p=state.pending;
  if(p&&!state.decision&&PENDING.includes(p.kind))return waiting(repo,on,id,p.kind,p.id,{...extra,items:p.items?.length});
  if(p&&state.held)return waiting(repo,on,id,'resume',p.id,extra);
}

// issue: {number, labels, state, running, heldReview}. running is what an agent
// does right now, heldReview names the review that was not posted.
export function issueRecord(repo,{number:id,labels,state={},running,heldReview,auto}){
  const status=labels.filter(name=>name.startsWith('status:')).map(name=>name.slice(7)),agents=labels.filter(name=>name.startsWith('agent:')).map(name=>name.slice(6));
  const stop=running?undefined:heldReview?waiting(repo,'issue',id,'held-review',heldReview):
    decision(repo,'issue',id,state)||(state.held&&state.interrupted?.by!=='you'&&!(resumesItself(state,auto)&&resumeAt(state.limit)+LATE>Date.now())?waiting(repo,'issue',id,'stopped',[state.updated,state.failures]):undefined);
  const label=status.length===1?known(LABELS,status[0]):undefined,ended=stop||status.includes('in-progress')?known(OUTCOMES,outcome(state)):undefined;
  const now=running?RUNNING[running]||'working':stop&&stop.kind!=='stopped'?word(stop):ended||word(stop)||label||(status.length?'blocked':'new');
  return {record:{number:id,url:link(repo,'issue',id),state:now,status:label,agent:agents.length===1?known(AGENTS,agents[0]):undefined,
    running:known(['work','review','discussion'],running),labels:manualLabels(labels),type:typeOf(labels)||'none',updated:date(state.updated),
    outcome:running||!status.includes('in-progress')?undefined:known(OUTCOMES,outcome(state)),steps:steps(workflowSteps(state,{live:Boolean(running)}))},waiting:stop};
}

// pull: {pr, state, steps, issue, heldReview, reports, running, auto, returns}. auto
// says that requested changes go back to the agent without you, returns that the
// problems of your test do.
export function pullRecord(repo,{pr,state={},steps:all,issue,heldReview,reports,running,auto,returns}){
  const id=pr.number,head=pr.headRefOid,find=(kind,saved,items)=>waiting(repo,'pr',id,kind,saved,{issue,items});
  const [tests,review,merge]=['Tests','Review','Merge'].map(name=>stepOf(all,name)),changes=changesOf(all),p=state.proposal;
  function stop(){
    if(running)return;
    if(heldReview)return find('held-review',heldReview);
    const own=decision(repo,'pr',id,state,{issue});
    if(own)return own;
    if(awaitingUpdate(pr,p)&&(!p.expected||p.expected===head))return find('push',p.sha);
    const report=['review','test'].find(role=>reports?.[role]?.complete&&!reports[role].published);
    if(report)return find('report',[head,report]);
    if([tests,review,changes].some(step=>step?.status==='running'))return;
    if(returns)return;
    if(['failed','held'].includes(changes?.status))return find('stopped',[head,state.updated]);
    if(pr.isDraft)return find('draft',head);
    if(requested(pr))return find('changes',[head,'label']);
    if(testResult(pr)==='changes-needed')return find('test-changes',head);
    if(merge.status==='failed')return find('conflicts',[head,pr.baseRefOid]);
    if(tests.status==='failed')return find('tests',head);
    if(pr.rounds?.done&&reviewState(pr)==='new commits')return find('review-limit',[head,pr.rounds.used]);
    if(review.status==='failed')return auto?undefined:find('changes',head);
    if(review.status==='held'&&reviewState(pr)==='comment')return find('review-comment',[head,pr.reviews.length]);
    // Not ready while GitHub has not said whether it has conflicts.
    if(review.status==='passed'&&pr.mergeable!=='UNKNOWN')return find('merge',head);
  }
  const waits=stop();
  return {record:{number:id,url:link(repo,'pr',id),state:running?'working':word(waits)||'open',head:sha(head),draft:Boolean(pr.isDraft),issues:[...new Set([...(pr.closingIssuesReferences||[]).map(ref=>ref.number),branchIssue(pr)])].filter(number),
    ci:ci(pr),test:testResult(pr),running:Boolean(running),steps:steps(all)},waiting:waits};
}
const branchIssue=pr=>!pr.isCrossRepository&&Number(/^agent\/issue-(\d+)$/.exec(pr.headRefName||'')?.[1])||undefined;
export const issueOf=pr=>branchIssue(pr)||pr.closingIssuesReferences?.[0]?.number;
// Pull requests of the agents or with saved work. Others are not BranchValet's.
export const agentPull=({pr,state})=>Boolean(pr.owners?.some(owner=>AGENTS.includes(owner))||state.stage||state.proposal||state.pending||branchIssue(pr));
export const signIn=(repo,agent)=>waiting(repo,'agent',agent,'sign-in','',{agent});

// A story of a project that plans with BMAD: {number, state, issue, type}. Its title stays here.
export const storyRecord=(repo,{number:id,state,issue,type})=>({type:known(CHANGE_TYPES,type)||'none',number:/^\d+\.\d+[a-z]?$/.test(id)?id:undefined,state:known(Object.keys(FITS.story),state),
  ...(number(issue?.number)?{issue:issue.number,url:link(repo,'issue',issue.number)}:{})});

// A story whose turn has come waits for you. The later ones only show in getDecisions.
const storyWaits=(repo,{number:id,state,due,mark})=>state==='decide'&&due&&/^\d+\.\d+[a-z]?$/.test(id)?waiting(repo,'story',id,'decisions',mark):undefined;
// What Duet gets when it asks what a story needs from you, or when its issue is refused. These
// are texts of the project, so like the failures they stay out of the normal status.
export const storyDecisions=(stories=[],clean=text=>text)=>stories.filter(({state,points})=>state==='decide'&&points?.length).slice(0,40).map(({number,path,points,later=[],asks=[],due})=>{
  const list=texts=>texts.slice(0,20).map(text=>text.split('\n').map(line=>clean(line)).join('\n').slice(0,3000));
  return {story:number,file:clean(path),itsTurn:Boolean(due),open:list(points),...(later.length?{afterTheBuild:list(later)}:{}),...(asks.length?{mayAlsoAsk:list(asks)}:{})};});

// The part of one console. input: {console, repo, auto, paused, issues, pulls,
// signIn: [agents], readAt}. auto, paused and readAt, when GitHub was last read,
// exist only in the Issues console.
export function consolePart({console:name,repo,readAt,auto,paused,issues=[],pulls=[],stories,signIn:agents=[]}){
  if(!CONSOLES[name]||!repoName(repo))throw Error('Unknown console or repository name.');
  const work=issues.map(item=>issueRecord(repo,{...item,auto:auto&&!paused&&!item.paused})),prs=pulls.map(item=>pullRecord(repo,item));
  return screened({console:name,repo,...(name==='issues'?{autoSend:Boolean(auto),paused:Boolean(paused),githubReadAt:readAt?date(readAt):undefined}:{}),
    issues:work.map(item=>item.record),pullRequests:prs.map(item=>item.record),...(stories?{stories:stories.map(item=>storyRecord(repo,item))}:{}),
    waitingOnYou:[...work,...prs].map(item=>item.waiting).concat((stories||[]).map(item=>storyWaits(repo,item)),agents.filter(agent=>AGENTS.includes(agent)).map(agent=>signIn(repo,agent))).filter(Boolean)});
}

// The same rules as the check before a push, without its scanner container.
export const screen=record=>detect(JSON.stringify(record)).length?{withheld:true,...(record.waitId?{waitId:record.waitId}:{})}:record;
function screened(part){
  const {issues,pullRequests,stories,waitingOnYou,...rest}=JSON.parse(JSON.stringify(part));
  const head=screen(rest);
  // Without its header a part belongs to no repository. Its console still counts.
  return {...(head.withheld?{console:part.console,withheld:true}:head),issues:issues.map(screen),pullRequests:pullRequests.map(screen),...(stories?{stories:stories.map(screen)}:{}),waitingOnYou:waitingOnYou.map(screen)};
}
export const withheld=part=>[part,...part.issues,...part.pullRequests,...(part.stories||[]),...part.waitingOnYou].filter(item=>item.withheld).length;

export const live=(part,now=Date.now())=>now-Date.parse(part.heartbeat)<STALE;
// Everything that waits for you, once each. Both consoles can report the same
// pull request. A closed console keeps its entries as stale, because the work
// still waits, except what existed only in its memory.
export function allWaiting(parts,now=Date.now()){
  const found=new Map(),open=parts.filter(part=>live(part,now));
  const here=(part,test)=>open.some(other=>other.repo===part.repo&&test(other));
  for(const part of [...parts].sort((a,b)=>live(b,now)-live(a,now))){
    const stale=!live(part,now);
    for(const item of part.waitingOnYou){
      if(found.has(item.waitId)||stale&&KINDS[item.kind]?.memory)continue;
      if(item.on==='pr'){
        if(here(part,other=>other.pullRequests.some(pr=>pr.number===item.number&&pr.running)))continue;
        const issueBusy=other=>other.issues.some(issue=>issue.number===item.issue&&issue.running)||other.waitingOnYou.some(wait=>wait.on==='issue'&&wait.number===item.issue);
        if(item.issue&&KINDS[item.kind]?.weak&&here(part,issueBusy))continue;
        // Only the Issues console knows whether Auto Send returns the work.
        if(item.kind==='changes'&&part.console==='prs'&&here(part,other=>other.console==='issues'&&other.issues.some(issue=>issue.number===item.issue)))continue;
      }
      // A console that is open knows better than one that was closed.
      if(stale&&here(part,other=>other.console===part.console||other[item.on==='pr'?'pullRequests':'issues'].some(record=>record.number===item.number)))continue;
      found.set(item.waitId,{...item,...(part.repo?{repo:part.repo}:{}),console:part.console,...(stale?{stale:true}:{})});
    }
  }
  return [...found.values()];
}

// "approve and merge PR 31 on GitHub". It can appear on a locked screen and in
// the Duet session.
export function describeWaiting(item,{many=false}={}){
  if(item.withheld)return 'look at an item in the '+CONSOLES[item.console]+' that was withheld for privacy';
  const rule=KINDS[item.kind],subject=item.on==='agent'?agentName(item.agent):({pr:'PR ',story:'story '}[item.on]||'issue ')+item.number+(many?' of '+item.repo:'');
  // A console with newer code can report a kind that this process does not know.
  if(!rule)return 'look at '+subject+' in the '+CONSOLES[item.console];
  const place=rule.where||CONSOLES[item.console];
  return rule.say(subject,item.count||1)+(rule.where?' on ':' in ')+(place===CONSOLES.issues?'the '+place:place);
}
// The Issues console reaches a pull request through its PR list, which has the keys of PR Dispatcher.
export function howTo(item){
  const {resolve:how,where}=KINDS[item.kind]||{};
  if(typeof how==='object'&&(item.on!=='pr'||item.console==='prs'||['changes','review-comment','review-limit'].includes(item.kind)))return how[item.console];
  const key=typeof how==='object'?how.prs:how;
  return key&&item.on==='pr'&&item.console==='issues'&&!where?'p, then '+key:key;
}
export function describeAll(items){
  const many=new Set(items.map(item=>item.repo)).size>1;
  return items.map(item=>describeWaiting(item,{many})).join('; ');
}

const clock=now=>new Date(now).toISOString().slice(11,16)+' UTC';
// The line the session repeats. Claude Code decides from an answer whether the
// session is finished or needs you, so it says that the work cannot continue.
export function statusLine(status,now=Date.now()){
  const parts=status.consoles||[],open=parts.filter(part=>live(part,now)),items=allWaiting(parts,now);
  const last=Math.max(...parts.map(part=>Date.parse(part.heartbeat)));
  const closed=open.length?'':parts.length?' No BranchValet console is open. This is what the last one knew at '+new Date(last).toISOString().slice(0,10)+' '+clock(last)+'.':' No BranchValet console has been opened yet.';
  return items.length?'Waiting on you, as of '+clock(now)+'.'+closed+' I can\'t continue until you do this: '+describeAll(items)+'.':
    'Nothing is waiting on you, as of '+clock(now)+'.'+closed;
}

// What changed between two versions of a console's part, for the event log.
export function changes(before,after){
  const found=[],list=key=>[...after[key]].filter(record=>!record.withheld);
  for(const [key,on] of [['issues','issue'],['pullRequests','pr']])for(const record of list(key)){
    const old=before?.[key].find(item=>item.number===record.number);
    // Work found on the first look is not news.
    if(!old)continue;
    const about={on,number:record.number,url:record.url};
    if(old.status!==record.status&&record.status)found.push({event:'status',...about,status:record.status});
    if(old.running!==record.running)found.push({event:record.running?'started':'ended',...about,...(record.running||old.running)===true?{}:{work:record.running||old.running}});
    if(record.test&&old.test!==record.test)found.push({event:'test',...about,test:record.test});
    if(record.head&&old.head!==record.head)found.push({event:'new-commit',...about,head:record.head});
    for(const step of record.steps)if((['passed','failed','held'].includes(step.status)||step.status==='running'&&['Tests','Verification'].includes(step.name))&&old.steps.find(item=>item.name===step.name)?.status!==step.status)
      found.push({event:'step',...about,step:step.name,status:step.status});
  }
  return found;
}

// The journey of one PR: which steps its newest commit completed, and what
// happened along the way. Built from the saved workflow state, the PR log and
// GitHub, so it survives console restarts.
import {pendingText} from './approvals.mjs';
import {color,fitWidth} from './dashboard.mjs';
import {ci,clean,providerName,reviewState} from './pr-model.mjs';

const MISSING='No record for this commit';
const short=sha=>String(sha||'').slice(0,8);

export const awaitingUpdate=(pr,proposal)=>Boolean(proposal&&!proposal.pushed&&proposal.sha!==pr.headRefOid);

// Log lines are "time · provider · role · head · message".
function parseLog(line){
  const [time,provider,role,head,...message]=String(line).split(' · ');
  return {time:Date.parse(time),provider,role,head,message:message.join(' · ')};
}

function reviewStep(pr,local,reports){
  if(local)return {status:'pending',detail:'After the update is pushed'};
  if(reports?.review?.complete&&!reports.review.published)return {status:'held',detail:'Local report is not posted · e Reports'};
  const state=reviewState(pr);
  const last=pr.reviews?.findLast(review=>review.commit?.oid)?.commit.oid;
  return {
    draft:{status:'pending',detail:'Draft'},
    'issue review':{status:'running',detail:'Issue Dispatcher review pending'},
    'Copilot queued':{status:'running',detail:'Copilot review requested'},
    requested:{status:'pending',detail:'Review requested on GitHub'},
    'new commits':{status:'pending',detail:'Needs re-review'+(last?' · last review covered '+short(last):'')},
    'advisory OK':{status:'passed',detail:'Advisory review recommends approval'},
    'advisory fixes':{status:'failed',detail:'Advisory review requests changes'},
    changes:{status:'failed',detail:'Changes requested'},
    approved:{status:'passed',detail:'Approved'},
    reviewed:{status:'passed',detail:'Reviewed without a decision'}
  }[state]||{status:'pending',detail:'Not reviewed yet'};
}

// jobs: [[provider,job]]. pipeline: the current push pipeline of this PR, if any.
export function prSteps({pr,state={},issues=[],reports,log=[],jobs=[],pipeline}){
  const p=state.proposal;
  const local=awaitingUpdate(pr,p)&&(!p.expected||p.expected===pr.headRefOid);
  const sha=local?p.sha:pr.headRefOid;
  const proposal=p?.sha===sha?p:null;
  const runs=[state,...issues].flatMap(item=>item.history||[]).filter(run=>run.sha===sha);
  const verified=runs.some(run=>run.result==='Passed');
  const job=role=>jobs.find(([,item])=>item.role===role);
  const live=id=>{
    const step=pipeline&&pipeline.p.sha===sha&&!pipeline.done&&pipeline.steps.find(item=>item.id===id);
    return step&&['running','failed','held'].includes(step.status)?step:null;
  };

  function security(){
    if(live('security'))return live('security');
    if(state.pending&&!state.decision){
      return {status:'held',detail:pendingText(state.pending)+' · U'};
    }
    if(proposal?.security||verified)return {status:'passed',detail:'No blocking findings'};
    return local?{status:'pending'}:{status:'skipped',detail:MISSING};
  }
  function tests(){
    if(live('tests'))return live('tests');
    const running=job('test');
    if(running)return {status:'running',detail:running[1].phase,started:running[1].started};
    const remote=local?'none':ci(pr);
    const exit=local?null:log.map(parseLog).find(event=>pr.headRefOid.startsWith(event.head||'?')&&/^Tests exited -?\d+/.test(event.message));
    const passed=reports?.test?reports.test.tests?.ok:
      proposal?.tests??(verified?true:runs.some(run=>run.result==='Failed')?false:exit?/^Tests exited 0\b/.test(exit.message):undefined);
    if(remote==='failed')return {status:'failed',detail:'CI failed'+(passed?' · isolated tests passed':'')};
    if(passed!==undefined)return {status:passed?'passed':'failed',detail:'Isolated tests '+(passed?'passed':'failed')+(remote==='none'?'':' · CI '+remote)};
    if(remote==='passed')return {status:'passed',detail:'CI passed'};
    if(remote==='pending')return {status:'running',detail:'CI running'};
    return local?{status:'pending'}:{status:'skipped',detail:MISSING};
  }
  function review(){
    const running=job('review');
    return running?{status:'running',detail:providerName(running[0])+' · '+running[1].phase,started:running[1].started}:reviewStep(pr,local,reports);
  }
  const push=live('push')||(local?{status:'pending',detail:'Local update '+short(sha)+' · u Review update'}:{status:'passed',detail:short(sha)+' is on GitHub'});
  const sync=pipeline&&!pipeline.done&&pipeline.steps.find(step=>step.id==='sync'&&['running','failed','held'].includes(step.status));
  const merge=sync?{...sync,detail:'Fixing conflicts · '+(sync.detail||'Starting')}:
    local&&p.onto?{status:'pending',detail:'Conflicts are fixed in local update '+short(sha)+' · push it first'}:
    pr.mergeable==='CONFLICTING'?{status:'failed',detail:'Conflicts with '+(pr.baseRefName||'the base branch')+' · x Fix conflicts'}:
    {status:'pending',detail:'You approve and merge on GitHub'};
  return [
    {name:'Security checks',short:'Security',...pickStep(security())},
    {name:'Tests',short:'Tests',...pickStep(tests())},
    {name:'Push',short:'Push',...pickStep(push)},
    {name:'Review',short:'Review',...pickStep(review())},
    {name:'Merge',short:'Merge',...pickStep(merge)}
  ];
}
const pickStep=({status,detail,started,ended})=>({status,detail,started,ended});

// Newest first: {time, who, text, tone}. issues: [{number, events, provider}].
export function prTimeline({pr,state={},issues=[],log=[]}){
  const events=log.map(parseLog).map(({time,provider,role,head,message})=>
    ({time,who:provider+' '+role,text:message.split('\n')[0]+' · '+short(head)}));
  for(const run of [state,...issues])for(const event of run.events||[])
    events.push({time:event.time,who:(run.provider||'agent')+(run.number?' issue #'+run.number:' workflow'),text:event.name});
  for(const review of pr.reviews||[]){
    const decision=/^\*\*(\w+) review · (\w+)\*\*/.exec(review.body||'');
    events.push({time:Date.parse(review.submittedAt),who:decision?decision[1].toLowerCase()+' review':'@'+(review.author?.login||'?'),
      text:'GitHub review · '+(decision?.[2]||review.state)+' · '+short(review.commit?.oid)});
  }
  return events.filter(event=>Number.isFinite(event.time)).sort((a,b)=>b.time-a.time).map(event=>({...event,
    who:clean(event.who),text:clean(event.text).replace(/\s+/g,' '),
    tone:/fail|halted|error|REQUEST_CHANGES|CHANGES_REQUESTED|exited (?!0\b)/i.test(event.text)?'31':
      /passed|pushed|published|posted|APPROVE|exited 0\b/i.test(event.text)?'32':undefined}));
}

// The history grouped by day.
export function timelineLines(events,columns,limit=80){
  const lines=[];
  let day='';
  for(const event of events.slice(0,limit)){
    const time=new Date(event.time),date=time.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'});
    if(date!==day)lines.push(color(day=date,'90'));
    const line=fitWidth('  '+time.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'})+'  '+event.who.padEnd(18)+'  '+event.text,columns);
    lines.push(event.tone?color(line,event.tone):line);
  }
  if(!events.length)lines.push('No recorded events yet.');
  if(events.length>limit)lines.push(color((events.length-limit)+' older events not shown.','90'));
  return lines;
}

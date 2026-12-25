// The journey of one PR: which steps its newest commit completed, and what
// happened along the way. Built from the saved workflow state, the PR log and
// GitHub, so it survives console restarts.
import {pendingText} from './approvals.mjs';
import {color,fitWidth} from './dashboard.mjs';
import {ci,clean,privacyPassed,providerName,reviewState,testResult} from './pr-model.mjs';

const MISSING='No record for this commit';
const short=sha=>String(sha||'').slice(0,8);

export const awaitingUpdate=(pr,proposal)=>Boolean(proposal&&!proposal.pushed&&proposal.sha!==pr.headRefOid);

// Log lines are "time · provider · role · head · message".
function parseLog(line){
  const [time,provider,role,head,...message]=String(line).split(' · ');
  return {time:Date.parse(time),provider,role,head,message:message.join(' · ')};
}

// The last run of the tests of the current commit, unless it passed. reports has
// the whole output while the console is open, and the log its end.
export function testRun({pr,log=[],reports}){
  const events=log.map(parseLog).filter(event=>event.role==='test'&&event.head&&pr.headRefOid.startsWith(event.head));
  const at=events.findIndex(event=>/^Tests exited -?\d+/.test(event.message)||/^Checking assignment/.test(event.message)),event=events[at];
  if(!event)return undefined;
  const base={sha:pr.headRefOid,time:event.time},code=/^Tests exited (-?\d+)/.exec(event.message)?.[1];
  if(code!==undefined){
    if(code==='0')return undefined;
    const run=reports?.test?.tests;
    return {...base,result:'failed',code:Number(code),phase:'Running tests',reason:code==='124'?'The checks took more than 5 minutes and were stopped.':'',log:run&&!run.ok?run.log:event.message.split('\n').slice(1).join('\n')};
  }
  const last=events[0],stop=/^Failed during ([\s\S]+?) · ([\s\S]*)$/.exec(last.message);
  return stop?{...base,time:last.time,result:'error',phase:stop[1],reason:stop[2]}:{...base,time:last.time,result:'running',phase:last.message};
}

function reviewStep(pr,local,reports){
  if(local)return {status:'pending',detail:'After the update is pushed'};
  if(reports?.review?.complete&&!reports.review.published)return {status:'held',detail:'Local report is not posted · e Reports'};
  const state=reviewState(pr);
  const last=pr.reviews?.findLast(review=>review.commit?.oid)?.commit.oid;
  return {
    draft:{status:'pending',detail:'Draft'},
    'issue review':{status:'running',detail:'Issues console review pending'},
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

const QUIET=2*60*60*1000;

// Work on review feedback, from either console: a fix or edit discussion of the
// PR, or a new run of its issue. Returns null when there is nothing to address.
// jobs lists the live jobs of this console; without it only the records tell.
function feedbackStep({pr,state,issues,log,jobs,now}){
  const tested=testResult(pr)==='changes-needed';
  const times=(pr.reviews||[]).filter(review=>review.state!=='PENDING').map(review=>Date.parse(review.submittedAt)).filter(Number.isFinite);
  // A report from your test can be the only feedback. Work on the issue then says nothing about it.
  const reviewed=times.length>0;
  if(!reviewed&&!tested&&!jobs?.some(([,job])=>job.role==='fix')&&!log.some(line=>parseLog(line).role==='fix'))return null;
  const first=reviewed?Math.min(...times):0,latest=reviewed?Math.max(...times):0;
  // Tool output often precedes the line that states the failure.
  const line=text=>{
    const lines=String(text||'').split('\n').map(item=>item.trim()).filter(item=>item&&!/^(npm notice|added \d+)/.test(item));
    return clean(lines.find(item=>/fail|error|exited/i.test(item))||lines[0]||'');
  };
  const quiet=(who,started,updated)=>now-updated>QUIET?
    {status:'held',detail:who+' · no update for '+Math.floor((now-updated)/3600000)+' h, it may have stopped'}:null;
  const stopped=(who,run,reason,key)=>run.pending&&!run.decision?{status:'held',detail:who+' · paused for your decision'+key}:
    {status:'failed',detail:who+' · '+(line(run.held&&run.reason)||reason)};

  function fromPr(){
    const events=log.map(parseLog).filter(event=>['fix','discussion','pipeline'].includes(event.role));
    const live=jobs?.find(([,job])=>job.role==='fix'||job.role==='discussion'&&/ edit$/.test(job.phase||''));
    const event=events[0];
    const isEdit=item=>item.role==='discussion'&&item.message==='Interactive discussion · edit';
    const talking=event&&isEdit(event);
    // Fixes from an edit discussion reach the PR through Review update.
    const pushed=events.findIndex(item=>item.role==='pipeline'&&item.message==='Push and comment passed');
    const edited=pushed<0?-1:events.findIndex((item,i)=>i>pushed&&isEdit(item)),fixed=events.findIndex(item=>item.role==='fix');
    if(!live&&!talking&&edited>=0&&(fixed<0||edited<fixed))
      return {status:'passed',detail:providerName(events[edited].provider)+' pushed fixes from a discussion',time:events[edited].time,ended:true};
    const fix=talking?event:events.find(item=>item.role==='fix');
    if(!live&&!fix)return null;
    const who=providerName(live?live[0]:fix.provider);
    // The start is the first event after the previous attempt.
    let started=live?live[1].started:fix.time;
    if(!live)for(const item of events.slice(events.indexOf(fix)+1)){
      if(item.role!==fix.role||/^(Finished|New head|Failed|Discussion ended)/.test(item.message))break;
      started=item.time;
    }
    const ended=!live&&/^(Finished without|New head|Failed during)/.exec(fix.message)?.[1];
    if(ended){
      const result=ended==='New head'?{status:'passed',detail:who+' pushed fixes · '+short(fix.message.slice(9))}:
        ended==='Finished without'?{status:'passed',detail:who+' found nothing to change'}:
        stopped(who,state,line(fix.message),' · U');
      return {...result,time:started,ended:true};
    }
    if(!live&&jobs)return {status:'failed',detail:who+' · stopped before finishing',time:started,ended:true};
    const phase=live?.[1].role==='discussion'||talking?'edit discussion':
      state.updated>=started&&state.stage?state.stage:live?live[1].phase:fix.message;
    return {...(!live&&quiet(who,started,Math.max(fix.time,state.updated||0))||{status:'running',detail:who+' · '+phase,started}),time:started};
  }
  function fromIssue(run){
    const started=run.events?.findLast(event=>event.name==='Dependencies')?.time;
    if(!started||!run.stage)return null;
    const who=providerName(run.provider||'agent')+' on issue #'+run.number;
    if(run.stage==='Published'||/pushed by agent/i.test(run.stage))return {status:'passed',detail:who+' pushed fixes',time:started,ended:true};
    if(/ended without/.test(run.stage))return null;
    if(run.interrupted&&!run.pending)return {status:'failed',detail:who+' · interrupted',time:started,ended:true};
    if(run.held)return {...stopped(who,run,run.stage,''),time:started,ended:true};
    return {...(quiet(who,started,run.updated||started)||{status:'running',detail:who+' · '+run.stage,started}),time:started};
  }
  // A finished attempt only answers the reviews that came before it.
  const attempt=[fromPr(),...(reviewed?issues.map(fromIssue):[])].filter(item=>item&&item.time>=(item.ended?latest:first))
    .sort((a,b)=>(a.ended?1:0)-(b.ended?1:0)||b.time-a.time)[0];
  // Without the label nothing asks for more, whatever became of an earlier attempt.
  if(!reviewed&&!tested&&attempt?.ended)return null;
  // The label comes back when an attempt changed nothing, and with a new report.
  if(attempt&&!(tested&&attempt.status==='passed'))return {name:'Address feedback',...pickStep(attempt),ended:undefined};
  if(tested)return {name:'Address feedback',status:'pending',detail:'Your test found problems · R Send back'};
  return ['changes','advisory fixes'].includes(reviewState(pr))?{name:'Address feedback',status:'pending',detail:'Not started · R Send back'}:null;
}

// jobs: [[provider,job]]. pipeline: the current push pipeline of this PR, if any.
export function prSteps({pr,state={},issues=[],reports,log=[],jobs,pipeline,now=Date.now()}){
  const p=state.proposal;
  const local=awaitingUpdate(pr,p)&&(!p.expected||p.expected===pr.headRefOid);
  const sha=local?p.sha:pr.headRefOid;
  const proposal=p?.sha===sha?p:null;
  const runs=[state,...issues].flatMap(item=>item.history||[]).filter(run=>run.sha===sha);
  const verified=runs.some(run=>run.result==='Passed');
  const job=role=>jobs?.find(([,item])=>item.role===role);
  const live=id=>{
    const step=pipeline&&pipeline.p.sha===sha&&!pipeline.done&&pipeline.steps.find(item=>item.id===id);
    return step&&['running','failed','held'].includes(step.status)?step:null;
  };

  // The step that a request for you belongs to.
  const asks=state.pending&&!state.decision?{privacy:'privacy',diverged:'push'}[state.pending.kind]||'security':'';
  const held=()=>({status:'held',detail:pendingText(state.pending)+' · U'});
  const missing=()=>local?{status:'pending'}:{status:'skipped',detail:MISSING};
  function privacy(){
    if(live('privacy'))return live('privacy');
    if(asks==='privacy')return held();
    // Security only starts once nothing private is left to decide.
    return privacyPassed(proposal)||verified||asks==='security'?{status:'passed',detail:'No open findings'}:missing();
  }
  function security(){
    if(live('security'))return live('security');
    if(asks==='security')return held();
    return proposal?.security||verified?{status:'passed',detail:'No blocking findings'}:missing();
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
  const push=live('push')||(asks==='push'?held():local?{status:'pending',detail:'Local update '+short(sha)+' · u Review update'}:{status:'passed',detail:short(sha)+' is on GitHub'});
  const sync=pipeline&&!pipeline.done&&pipeline.steps.find(step=>step.id==='sync'&&['running','failed','held'].includes(step.status));
  const merge=sync?{...sync,detail:'Fixing conflicts · '+(sync.detail||'Starting')}:
    local&&p.onto?{status:'pending',detail:'Conflicts are fixed in local update '+short(sha)+' · push it first'}:
    pr.mergeable==='CONFLICTING'?{status:'failed',detail:'Conflicts with '+(pr.baseRefName||'the base branch')+(pr.mergeCheck?' · GitHub is checking again':'')+' · x Fix conflicts'}:
    pr.mergeable==='UNKNOWN'?{status:'pending',detail:pr.mergeCheck==='late'?'GitHub has not said whether it has conflicts':'GitHub is checking for conflicts'}:
    {status:'pending',detail:'You approve and merge on GitHub'};
  const feedback=feedbackStep({pr,state,issues,log,jobs,now});
  return [
    {name:'Privacy',short:'Privacy',...pickStep(privacy())},
    {name:'Security',short:'Security',...pickStep(security())},
    {name:'Tests',short:'Tests',...pickStep(tests())},
    {name:'Push',short:'Push',...pickStep(push)},
    {name:'Review',short:'Review',...pickStep(review()),...(feedback?{children:[feedback]}:{})},
    {name:'Merge',short:'Merge',...pickStep(merge)}
  ];
}
export const stepOf=(steps,name)=>steps.find(step=>step.name===name);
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

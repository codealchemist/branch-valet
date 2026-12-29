// The state of an issue in words: what ended, what comes next and who acts.
// "Interrupted" is only for work that something cut short, "Failed" only for errors.
import {limitText,resetText,resumesItself} from './agent-end.mjs';
import {startStatus} from './agent-start.mjs';
import {pendingText,status as pendingStatus} from './approvals.mjs';

const WAITS=/^(Awaiting user review|Privacy review|Security review|Versions diverged|Dependency approval)$/;
// The agent or a limit stopped the work on purpose, so nothing broke.
const NOT_AN_ERROR=/^Agent stopped without submitting|^Amelia stopped|^\w+ automatic review rework|Decision discarded|^The base branch changed three times/;
const CAUSES={you:'you stopped it',container:'its container stopped or restarted',console:'the console closed',process:'its process ended without a result, for example because the computer restarted'};

// The last step that really ran. A hold such as "Awaiting user review" is not one.
export const lastStep=state=>[...(state.events||[]).map(event=>event.name),WAITS.test(state.stage)?'':state.stage].filter(name=>name&&!WAITS.test(name)).at(-1)||'';

// How the saved work ended when no agent runs. Empty while nothing ended.
export function outcome(state={}){
  if(state.pending)return state.decision?'resume':'decision';
  if(state.interrupted)return 'interrupted';
  if(state.held&&state.limit)return 'needs-you';
  if(state.held)return NOT_AN_ERROR.test(state.reason||'')?'needs-you':'failed';
  if(!state.stage)return '';
  // Every end is saved, so work without one stopped together with its console.
  return state.stage==='Published'?'published':'interrupted';
}

const line=text=>String(text||'').replace(/\s+/g,' ').trim();
const firstLine=text=>line(String(text||'').replace(/^Workflow stopped: /,'').split('\n').find(item=>item.trim())).replace(/\.$/,'');

// Returns {short, text, tone}. short fits the table, text is the whole sentence.
// labels are the ones of the issue, work comes from workState, pr is its open pull
// request and next the next step of that one. prsRead is when the PRs were read.
// start is what agent-start.mjs says of Copilot, others who can take the issue from it, and
// blocked why the agent of a queued issue cannot start.
// cause is the line that failure.mjs found, auto says that Auto Send is on.
export function issueStatus({labels,state={},work,pr,next='',prsRead=0,reviewFailed=false,cause='',auto=false,outside='',other='',start,others,blocked}){
  if(outside)return {short:'Outside',text:'Opened by someone who is not a collaborator · agents do not work on it',tone:'35'};
  if(other)return {short:'@'+other,text:'@'+other+' has it · it runs on their computer, change its assignee on GitHub to take it over',tone:'90'};
  const has=name=>labels.includes('status:'+name),end=outcome(state),step=lastStep(state);
  if(end==='decision')return {short:pendingStatus(state),text:'! '+pendingText(state.pending)+' · U decides',tone:'35'};
  if(end==='resume'){
    const reason=/^Decision saved/.test(state.reason||'')?'':firstLine(state.reason);
    return {short:'Resume',text:'! Your decision is saved'+(reason?', but the work did not start · '+reason:'')+' · w continues',tone:'35'};
  }
  // Work that an agent here left before belongs to the past once Copilot has the issue.
  if(work.state==='external'&&start)return startStatus(start,others);
  if(end==='interrupted'&&(state.held||has('in-progress')||state.interrupted&&!has('in-review')))return {short:'Interrupted',tone:'33',
    text:'Interrupted'+(step?' during '+step:'')+' · '+CAUSES[state.interrupted?.by||'console']+' · w resumes'};
  if(end==='failed')return {short:'✗ Failed',text:'✗ Failed'+(step?' at '+step:'')+' · '+(cause||firstLine(state.reason)||'no cause was recorded, e shows the output')+' · D fixes it with the agent, w resumes',tone:'31'};
  if(end==='needs-you'&&state.limit)return {short:'Usage limit',text:'! '+limitText(state.limit)+(step?' during '+step:'')+' · '+resetText(state.limit)+(resumesItself(state,auto)?' · Auto Send resumes it a few minutes later':' · w resumes'+(state.limit.resetsAt>Date.now()?' after that':'')),tone:'33'};
  if(end==='needs-you')return {short:'! Needs you',text:'! '+firstLine(state.reason)+' · e shows the output, w resumes',tone:'33'};
  if(has('in-review')){
    if(reviewFailed)return {short:'✗ Review',text:'✗ The review failed · e shows its output, v tries again',tone:'31'};
    if(pr){
      const name='PR #'+pr.number;
      if(/^Approve and merge/.test(next))return {short:'✓ Ready',text:'✓ '+name+' ready · waiting for your merge',tone:'32'};
      if(/^Wait for GitHub/.test(next))return {short:'Checking',text:name+' passed its review · GitHub is checking for conflicts',tone:'33'};
      if(/^A review asks for changes\. Auto Send/.test(next))return {short:'Changes queued',text:name+' · '+next,tone:'33'};
      if(/^A review asks for changes/.test(next))return {short:'! Changes asked',text:'! '+name+' · '+next,tone:'33'};
      if(/^Your turn/.test(next))return {short:'! Your turn',text:'! '+name+' · '+next,tone:'33'};
      if(/^The requested changes are not done/.test(next))return {short:'! Needs you',text:'! '+name+' · '+next,tone:'33'};
      if(/^Read the review comment/.test(next))return {short:'! Read comment',text:'! '+name+' · '+next,tone:'33'};
      if(/^Your test found problems/.test(next))return {short:'! Test: fix',text:'! '+name+' · '+next,tone:'33'};
      if(labels.includes('review:pending'))return {short:'✓ PR opened',text:'✓ '+name+' opened · review in progress',tone:'32'};
      if(!next)return {short:'✓ PR opened',text:'✓ '+name+' opened · checks or review in progress',tone:'32'};
      if(/^(Get an independent review|Review the new commits)/.test(next))return {short:'✓ PR opened',text:'✓ '+name+' opened · review next',tone:'32'};
      return {short:'! Check PR',text:'! '+name+' needs you · '+next,tone:'33'};
    }
    // The list of PRs is read a moment after the agent opened this one.
    if(end==='published'&&prsRead<=(state.updated||0))return {short:'✓ PR opened',text:'✓ PR opened · review next',tone:'32'};
    return prsRead?{short:'No open PR',text:'! In review, but it has no open pull request · o opens the issue',tone:'33'}:{short:'review',text:'',tone:''};
  }
  // No agent of this console has it: it may run on another computer.
  if(has('in-progress')&&work.state==='interrupted')return end==='published'?{short:'✓ PR opened',text:'✓ PR opened · updating its labels',tone:'32'}:
    {short:'Not running',text:'In progress on GitHub, but nothing runs here · w resumes',tone:'33'};
  return blocked||{short:work.state,text:'',tone:''};
}

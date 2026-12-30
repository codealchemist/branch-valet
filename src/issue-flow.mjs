// The whole path of one issue: ready, agent work, pull request, review, merge.
import {color} from './dashboard.mjs';
import {flowLines,nowLine,workflowSteps} from './flow.mjs';
import {textLines} from './markdown.mjs';
import {agentName} from './agent-adapters.mjs';
import {analystName} from './agent-models.mjs';
import {resumesItself} from './agent-end.mjs';
import {startStep} from './agent-start.mjs';
import {graph} from './workflow.mjs';

const WORK=['Prepare','Implementation','Privacy','Security','Verification','Publication'];
const name=agent=>agentName(agent.replace(/^agent:/,''));

// What to do now, with the key that does it. Empty while an agent works.
export function nextStep({labels,work,state,running,auto,hasPr,prNext,canDiscuss,paused,choice,outside,start,others,blocked}){
  if(running||choice==='now')return '';
  if(outside)return outside;
  if(state.pending&&!state.decision)return 'Decide how the work continues · U';
  if(paused)return 'Resume it · Space';
  if(work.state==='external'&&start)return others?'Give it to '+others+' · w':'';
  if(state.held&&state.limit)return resumesItself(state,auto)?'Wait: Auto Send continues it after the limit resets, or continue it now · w':'Continue the work when the limit has reset · w';
  if(state.held)return (canDiscuss?'Fix it with the agent · D, or continue the work · w':'Continue the work · w');
  const agents=labels.filter(x=>x.startsWith('agent:')),has=status=>labels.includes('status:'+status);
  if(agents.length>1)return agents.length+' agents are assigned: '+agents.map(name).join(' and ')+'. Keep one · l';
  if(work.state==='not ready')return (agents.length?'Mark it ready':'Mark it ready and choose an agent')+' · l';
  if(has('in-review')&&!hasPr)return 'In review, but it has no open pull request. Check it on GitHub · o';
  if(hasPr&&!has('ready')&&!has('in-progress'))return (prNext||'').replace('f, then o','o');
  if(work.reason)return work.reason;
  if(work.resume)return 'Resume the work · w';
  // The line above says what is in the way and the key for it.
  if(blocked)return '';
  if(auto&&choice==='next')return 'Auto Send runs Agent Routing first and then starts the work. To start it before others · w';
  if(auto&&work.agent)return 'Auto starts it on the next poll, or start it now · w';
  if(choice==='first')return 'Start '+(work.agent?name(work.agent):'the work')+' · w. Agent Routing runs first. To only choose · i';
  return (state.stage?'Send it back to its agent':work.agent?'Start '+name(work.agent):'Choose an agent and start')+' · w'+(choice?', or let '+analystName()+' choose · i':'');
}

// Whether the steps up to the pull request can take one line.
export const canCollapse=({state,changes,number})=>Boolean(changes)&&(state.stage==='Published'||/pushed by agent/i.test(state.stage||'')||changes.issue===number);

// What the agent of the issue does now. agent and since are those of its process.
// Work on requested changes is a step of the pull request, which says it better.
export function issueNow({state,agent,since,changes,number},options){
  if(changes?.issue===number&&changes.status==='running')return null;
  const recorded=Boolean(state.stage)&&state.updated>=since;
  const step=recorded?workflowSteps(state).find(step=>step.status==='running'):{name:WORK[0],status:'running',detail:'Starting the agent'};
  return step?nowLine([{...step,agent:name(agent),started:recorded?state.updated:undefined,since}],options):null;
}

export function issueFlowLines(input,columns){
  const {number,title,labels,work,state,running,prs,prsLoaded,prLines,status,routing,since,reviewing,changes,allSteps,start}=input,hasPr=prs.length>0;
  const next=nextStep({...input,hasPr}),started=Boolean(state.stage),agents=labels.filter(x=>x.startsWith('agent:'));
  // since is when the agent process started. Until it records a stage, the saved
  // ones are from an earlier run.
  const starting=Boolean(running&&since)&&!(started&&state.updated>=since);
  const inWork=['status:in-progress','status:in-review'].some(x=>labels.includes(x));
  const blocked=agents.length>1||work.state==='conflict',ready=labels.includes('status:ready')||inWork;
  // While its pull request gets requested changes, the first version is history.
  // The steps of a new run for them are below the pull request.
  const first=canCollapse({state,changes,number})&&!allSteps&&!starting;
  // Agent Routing comes before the agent, so a ready issue waits for it.
  const routed=!routing||started||inWork||!['pending','running'].includes(routing.status);
  const steps=[
    ...(routing?[routing]:[]),
    ...(first?[{name:'First version',status:'passed',detail:'Published · E shows its steps'}]:[
    {name:'Ready',status:blocked?'failed':ready&&routed||started?'passed':'pending',
      detail:blocked?(agents.length>1?'more than one agent assigned':work.reason):!ready&&!started?'not marked ready yet':!routed?'marked ready, starts after Agent Routing':agents.length?name(agents[0]):'no agent chosen yet'},
    ...(start?[startStep(start)]:[]),
    ...(starting?WORK.map((step,i)=>i?{name:step,status:'pending'}:{name:step,status:'running',detail:'Starting the agent',started:since}):
      started?workflowSteps(state,{live:Boolean(running)&&!reviewing}):WORK.map(step=>inWork?{name:step,status:'skipped',detail:'no record on this computer'}:{name:step,status:'pending'}))]),
    hasPr?{name:'Pull request',status:'passed',detail:prs.map(pr=>'#'+pr.number).join(', ')+' open'}:
      {name:'Pull request',status:'pending',detail:prsLoaded?'opens when the work passes the checks':'loading'},
    // An open pull request shows these with their details below.
    ...(hasPr?[]:[{name:'Review',status:'pending'},{name:'Merge',status:'pending',detail:'you merge on GitHub'}])
  ];
  const heading=text=>color(text,'1;36');
  const details=started?['',heading('Agent work'),...textLines(graph(state,{diagram:false}),columns)]:[];
  const pull=hasPr?['',...prLines]:[];
  return [heading(('#'+number+' · '+title).slice(0,columns)),
    ...(running?[color(running,'1;33')]:status?.text?textLines(status.text,columns).map(line=>color(line,status.tone)):[]),
    ...(next?textLines('Next: '+next,columns).map(line=>heading(line)):[]),'',
    ...flowLines(steps,{width:columns,frame:'▶'}),
    // Whatever needs attention comes first.
    ...(!first&&(running||state.held||!hasPr)?[...details,...pull]:[...pull,...details])];
}

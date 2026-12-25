// The steps that bring a local update to its pull request: merging the base branch,
// the checks and the push. They run in the console or in a background job, which
// goes on after the console closes. flow holds only data, so that it can be saved.
import {oneByOne,pendingText} from './approvals.mjs';
import {noteFailure} from './pr-checks.mjs';
import {diagnostic} from './pr-log.mjs';
import {clean} from './pr-model.mjs';
import {proposalAction} from './pr-runtime.mjs';
import {workflow} from './workflow.mjs';

export const STEPS=[
  {id:'privacy',name:'Privacy',short:'Privacy',hint:'y Privacy',done:'No open findings'},
  {id:'security',name:'Security',short:'Security',hint:'s Security',done:'No blocking findings'},
  {id:'tests',name:'Isolated tests',short:'Tests',hint:'t Tests',done:'Tests passed'},
  {id:'push',name:'Push and comment',short:'Push',hint:'P Run checks and push',done:'Pushed and summary posted'}
];
// Everything that has to pass before a push.
export const CHECKS=STEPS.map(step=>step.id).filter(id=>id!=='push');
export const SYNC={id:'sync',name:'Merge base branch',short:'Merge base',done:'Merged, conflicts resolved'};

// flow: {pr, p, steps, actions, log, halt, done}. While it runs, phase says what
// happens now and step which one it is. changed() follows every change.
export async function runSteps(flow,{repo,ready,runProposal=proposalAction,record=()=>{},changed=()=>{}}){
  const {pr}=flow,{provider}=flow.p,store=workflow(repo,pr.number,true);
  for(const step of flow.steps){
    if(step.status!=='pending')continue;
    Object.assign(step,{status:'running',started:Date.now(),ended:undefined,detail:'Starting'});
    Object.assign(flow,{log:'',phase:step.name,step:step.id});record(pr,provider,'pipeline',step.name+' started');changed();
    try{
      if(step.id==='sync'&&ready)await ready(provider);
      flow.log=clean(await runProposal(pr,flow.p,step.id,null,line=>{
        const detail=clean(line).replace(/\s+/g,' ').slice(0,2000);
        step.detail=detail.slice(0,200);flow.phase=step.name+' · '+detail;changed();
      }));
      Object.assign(step,{status:'passed',ended:Date.now(),detail:step.done});
      if(step.id==='sync'){
        // Later steps check and push the commit this merge produced.
        const merged=store.read().proposal;
        if(!merged?.onto||merged.expected!==pr.headRefOid)throw Error('The merge did not produce a local update.');
        flow.p=merged;
      }
      record(pr,provider,'pipeline',step.name+' passed');
    }catch(error){haltAt(flow,step,error,store);record(pr,provider,'pipeline',step.name+' halted · '+flow.halt.reason);break;}
  }
  flow.done=!flow.halt;changed();
}
function haltAt(flow,step,error,store){
  const {pr,p}=flow;
  step.ended=Date.now();
  try{noteFailure(store,step.id,{sha:p.sha,expected:pr.headRefOid,started:step.started},error);}catch{}
  const state=store.read();
  if(state.pending&&!state.decision){
    const versions=state.pending.kind==='diverged',{kind}=state.pending,single=oneByOne(kind);
    Object.assign(step,{status:'held',detail:versions||single?pendingText(state.pending):'Security review required · '+state.pending.items.length+' finding'+(state.pending.items.length===1?'':'s')});
    flow.halt={step:step.name,reason:single?'Press U to decide on the '+(kind==='secrets'?'keys and credentials':'private data')+' that this push would publish. Accepting everything reruns this check and continues the pipeline. Rejecting anything sends the update back to '+p.provider+'.':versions?'This checkout and GitHub both have new commits. Press U to compare them and choose how to continue.':'Press U to review the findings. Accepting them reruns the security checks and continues the pipeline. Requesting changes sends the update back to '+p.provider+'.'};
  }else{
    Object.assign(step,{status:'failed',detail:'Stopped'});
    flow.halt={step:step.name,reason:diagnostic(error.stderr||error.message)};
  }
  flow.log=clean(error.stdout||'');
}
// For a background run whose process ended without finishing the flow. A push may
// have reached GitHub, so nothing runs again by itself.
export function haltLost(flow,repo,reason){
  if(flow.done||flow.halt)return;
  const step=flow.steps.find(item=>item.status==='running')||flow.steps.find(item=>item.status==='pending')||flow.steps.at(-1);
  haltAt(flow,step,Error(reason),workflow(repo,flow.pr.number,true));
}

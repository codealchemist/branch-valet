// What the last step on a pull request's update did: merging the base branch, the
// privacy and security checks, the tests and the push. It is saved while the step runs, so a
// step that was cut off can be told from one that failed.
import {errorText} from './workflow.mjs';
import {privacyPassed} from './pr-model.mjs';
import {systemPart} from './system-failure.mjs';

export const STEPS={sync:'Merge base branch',privacy:'Privacy',security:'Security',tests:'Tests',push:'Push'};
const failed=(error,now)=>({result:error.log!==undefined&&error.failed?'failed':'error',updated:now,...(error.log===undefined?{}:{log:error.log}),...(error.limit?{limit:error.limit}:{}),...systemPart(error),reason:errorText(error)});

// Wraps the record of a pull request. Every save keeps the current step, whoever
// holds the rest of the record.
export function tracked(store){
  let check;
  const save=state=>store.save(check?{...state,check}:state),note=change=>{check={...check,...change,updated:Date.now()};save(store.read());};
  return {...store,save,
    start:(action,{sha,expected})=>{check=undefined;note({step:STEPS[action],sha,expected,started:Date.now(),result:'running'});},
    phase:phase=>{if(check)note({phase});},
    passed:()=>note({result:'passed'}),
    // A finding that waits for you is a stop too, with its own request.
    failed:error=>note(failed(error,Date.now()))};
}
// For a step that ended before its process could save anything, such as an agent
// that could not start.
export function noteFailure(store,action,{sha,expected,started},error){
  const state=store.read();
  if(state.check?.started>=started&&state.check.result!=='running')return;
  const phase=state.check?.started>=started?state.check.phase:undefined;
  store.save({...state,check:{step:STEPS[action],sha,expected,started,phase,...failed(error,Date.now())}});
}

// The step that explains why the update of a pull request stopped, or null. head
// is the newest commit on GitHub. Newer work replaces it.
export function lastCheck(state,head){
  const {check,proposal:p}=state;
  if(check&&check.updated>=(state.updated||0))return check.expected&&head&&check.expected!==head?{result:'passed'}:check;
  // Records of earlier versions kept only whether the tests passed.
  if(!p||state.held||state.pending||state.interrupted||!/^Proposal/.test(state.stage||''))return null;
  if(p.pushed||privacyPassed(p)&&p.security&&p.tests||p.expected&&head&&p.expected!==head)return {result:'passed'};
  if(p.tests===false)return {step:STEPS.tests,sha:p.sha,updated:state.updated,result:'failed'};
  return {step:!privacyPassed(p)?STEPS.privacy:p.security?STEPS.tests:STEPS.security,sha:p.sha,updated:state.updated,result:'unknown'};
}

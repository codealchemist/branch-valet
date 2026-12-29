// Open PRs of an issue and how far they are, for the Issues console. Uses the
// same steps and history as the PR console.
import {color} from './dashboard.mjs';
import {flowIcons,flowLines,flowSummary,nowLine} from './flow.mjs';
import {prLog} from './pr-log.mjs';
import {awaitingUpdate,changesOf,compactSteps,stepOf,prSteps,prTimeline,timelineLines} from './pr-flow.mjs';
import {clean,requested,reviewState,testResult} from './pr-model.mjs';
import {textLines} from './markdown.mjs';
import {workflow} from './workflow.mjs';

// A PR belongs to the issues it closes, or to the issue its agent branch names.
export const branchIssue=pr=>!pr.isCrossRepository&&Number(/^agent\/issue-(\d+)$/.exec(pr.headRefName||'')?.[1])||undefined;
export const issuesOf=pr=>[...new Set([...(pr.closingIssuesReferences||[]).map(ref=>ref.number),branchIssue(pr)])].filter(Boolean);
export function linkPrs(prs){
  const map=new Map();
  for(const pr of [...prs].sort((a,b)=>b.number-a.number))
    for(const number of issuesOf(pr))map.set(number,[...(map.get(number)||[]),pr]);
  return map;
}

export const roundsText=({used,limit})=>limit+' round'+(limit===1?'':'s')+' of changes'+(used>limit?' ('+used+' done)':'');
// Step details name keys of the PR list, which mean something else here.
const withoutKey=text=>text?.replace(/ · [a-zA-Z](?: [A-Z][\w ]*)?$/,'');

// The review view of an issue has these keys too, once there is a review.
// returns: Auto Send takes the problems of your test to the agent.
export function nextForIssue(pr,state,steps,status,returns=false){
  const inPrs=(key,text)=>text+' · '+(pr.reviews?.length&&key!=='v'?'V':'p')+', then '+key;
  const [tests,review,merge]=['Tests','Review','Merge'].map(name=>stepOf(steps,name));
  if(state.pending&&!state.decision)return inPrs('U','Decide how the PR work continues');
  if(awaitingUpdate(pr,state.proposal)&&(!state.proposal.expected||state.proposal.expected===pr.headRefOid))return inPrs('u','Check and push the local update');
  if(changesOf(steps)?.status==='running')return '';
  if(pr.isDraft)return 'Mark the draft ready on GitHub';
  if(pr.rounds?.blocked&&pr.rounds.used)return 'Your turn after '+roundsText(pr.rounds)+'. A review asks for more changes · p, then R sends it back';
  if(requested(pr)){
    if(returns)return 'A review asks for changes. Auto Send sends it to its agent';
    const changes=changesOf(steps);
    return ['failed','held'].includes(changes?.status)?'The requested changes are not done: '+changes.detail+' · p, then R':'A review asks for changes. Send it to its agent · p, then R';
  }
  if(testResult(pr)==='changes-needed')return returns?'Your test found problems. Auto Send sends it back to its agent':'Your test found problems. Send it back to its agent · p, then R';
  if(merge.status==='failed')return 'Fix the conflicts · x';
  if(tests.status==='failed')return inPrs('D','Fix the failing tests');
  if(review.status==='failed')return 'A review asks for changes · V reads it, '+(status==='status:ready'?'w sends it to its agent':'then R sends it back');
  if(reviewState(pr)==='comment')return 'Read the review comment · V, then merge or send it back';
  if(pr.rounds?.done&&reviewState(pr)==='new commits')return 'Your turn after '+roundsText(pr.rounds)+'. '+(status==='status:in-review'?'v reviews the last changes':inPrs('v','Review the last changes'))+', or merge';
  if(review.status==='running'||tests.status==='running')return '';
  if(review.status==='passed'&&pr.mergeable==='UNKNOWN')return pr.mergeCheck==='late'?'Check on GitHub whether it has conflicts · f, then o':'Wait for GitHub to check for conflicts';
  if(review.status==='passed')return 'Approve and merge on GitHub · f, then o';
  const again=reviewState(pr)==='new commits'?'Review the new commits':'Get an independent review';
  return status==='status:in-review'?again+' · v':inPrs('v',again);
}

// store(number,pr) returns the saved workflow state. live(pr) returns {jobs,
// pipeline}, the work of this console on a PR, which the saved records don't have.
export function issuePrs(repo,{log=prLog(repo),store=(number,pr)=>workflow(repo,number,pr).read(),now=Date.now,returns=()=>false,live=()=>({})}={}){
  let map=null,all=[],cache=new Map();
  const safe=(read,fallback)=>{try{return read();}catch{return fallback;}};
  // Saved records are read again after two seconds, not on every frame.
  function info(pr){
    const saved=cache.get(pr.number);
    if(saved&&now()-saved.time<2000)return saved;
    const state=safe(()=>store(pr.number,true),{});
    const source={pr,state,log:safe(()=>log.read(pr.number),[]),
      issues:(pr.closingIssuesReferences||[]).flatMap(ref=>safe(()=>[{...store(ref.number,false),number:ref.number}],[]))};
    const plain=step=>({...step,detail:withoutKey(step.detail),...(step.children?{children:step.children.map(plain)}:{})});
    const saw=prSteps(source).map(plain),{jobs,pipeline}=live(pr);
    // Without jobs, the records alone say whether another console still works on it.
    const steps=jobs?.length||pipeline?prSteps({...source,jobs:jobs?.length?jobs:undefined,pipeline}).map(plain):saw;
    const entry={time:now(),state,saw,steps,events:prTimeline(source)};
    cache.set(pr.number,entry);
    return entry;
  }
  const of=number=>map?.get(number)||[];
  return {
    set(prs){all=[...prs];map=linkPrs(prs);cache=new Map();},
    of,
    // The saved state and steps of every open PR, for the status file.
    details:()=>all.map(pr=>{const {state,saw}=info(pr);return {pr,state,steps:saw};}),
    loaded:()=>Boolean(map),
    // Table cell: "#31 ✓ ✓ ✓ ✓ ○", with "+1" when more PRs are open.
    cell(number,icons=true){
      const [pr,...more]=of(number);
      if(!pr)return map?'—':'';
      return ('#'+pr.number+(more.length?'+'+more.length:'')).padEnd(icons?7:0)+(icons?flowIcons(info(pr).steps.slice(0,5)):'');
    },
    // An edit discussion left commits that still need the checks and the push.
    unpushed:number=>of(number).some(pr=>{const p=info(pr).state.proposal;return awaitingUpdate(pr,p)&&(!p.expected||p.expected===pr.headRefOid);}),
    summary(number,status){
      const pr=of(number)[0];
      if(!pr)return null;
      const {steps,state}=info(pr);
      return {flow:'PR #'+pr.number+'  '+flowSummary(steps,{frame:'▶'}),next:nextForIssue(pr,state,steps,status,returns(pr,state))};
    },
    // The requested changes of the first pull request, once there are any.
    changes(number){const pr=of(number)[0];return pr&&changesOf(info(pr).steps);},
    now(number,options){for(const pr of of(number)){const line=nowLine(info(pr).steps,options);if(line)return line;}return null;},
    // Whether lines() leaves out finished checks.
    collapses:number=>of(number).some(pr=>{const {steps}=info(pr);return compactSteps(steps)!==steps;}),
    lines(number,status,columns,all=false){
      return of(number).flatMap((pr,i)=>{
        const {steps,state,events}=info(pr),next=nextForIssue(pr,state,steps,status,returns(pr,state));
        return [...(i?['']:[]),color('PR #'+pr.number+' · '+clean(pr.title).replace(/\s+/g,' ').slice(0,columns-20),'1;36'),
          clean(pr.headRefName+' → '+pr.baseRefName+' · '+pr.changedFiles+' file'+(pr.changedFiles===1?'':'s')+' +'+pr.additions+' -'+pr.deletions),pr.url,'',
          ...flowLines(all?steps:compactSteps(steps),{width:columns}),'',
          // The flow shows the next step of the first pull request at the top.
          ...(i&&next?[...textLines('Next: '+next.replace('f, then o','o'),columns).map(line=>color(line,'1;36')),'']:[]),
          color('History · newest first','1;36'),...timelineLines(events,columns)];
      });
    }
  };
}

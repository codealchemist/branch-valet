// Sends a pull request back to an agent when a review asks for changes, whoever ran the
// review: it puts review:changes-requested on it, and test-labels.mjs does the rest.
// settings.reviewRounds limits how often that happens without you.
import {settings} from './settings.mjs';
import {chosen,changesReview,names,requested,reviewDecision,route,writer,REQUEST} from './pr-model.mjs';
import {issuesOf} from './issue-prs.mjs';
import {testRecord} from './test-labels.mjs';
import {isReleasePr} from './release-plan.mjs';
import {workflow} from './workflow.mjs';

const time=review=>Date.parse(review?.submittedAt)||0;

// used: finished corrections since you last acted, on the pull request and on its issue.
// done: the newest commit is the last correction that the limit allows. It gets no review
// by itself. blocked: BranchValet put the label, and only you can start it.
export function roundsOf(repo,pr,limit=settings.reviewRounds){
  const {rounds,ours}=testRecord(repo,pr.number).read(),issues=issuesOf(pr).map(number=>workflow(repo,number).read());
  const used=(rounds?.count||0)+issues.reduce((sum,state)=>sum+(state.rework||0),0),full=used>=limit;
  const last=[rounds?.head,...issues.filter(state=>state.rework).map(state=>state.history?.at(-1)?.sha)];
  return {used,limit,done:full&&used>0&&last.includes(pr.headRefOid),blocked:full&&Boolean(ours)&&requested(pr)};
}
// You started a round, or a review approved: the count starts again.
export function resetRounds(repo,pr){
  const record=testRecord(repo,pr.number),{rounds,ours}=record.read();
  if(rounds||ours)record.save({rounds:undefined,ours:undefined});
  for(const number of issuesOf(pr)){
    const store=workflow(repo,number),state=store.read();
    if(state.rework)store.save({...state,rework:0});
  }
}

// Without a known author: the agent that did not review. After a review by a person, the
// one that last worked on the pull request here, or else the first one that you chose.
export function agentFor(repo,pr,review){
  if(pr.owners.length)return;
  const by=[writer(review),...route(pr,'reviewer')],free=chosen.filter(agent=>!by.includes(agent)),last=workflow(repo,pr.number,true).read().provider;
  return free.includes(last)?last:free[0];
}

// Looks at the pull requests that were just read. busy(pr) says that an agent works on it,
// or that its issue takes the review. A problem waits for the next read.
export async function askForChanges(repo,prs,git,{busy=()=>false}={}){
  for(const pr of prs){
    try{await ask(repo,pr,git,busy);}catch{}
    if(!isReleasePr(pr))try{pr.rounds=roundsOf(repo,pr);}catch{}
  }
  return prs;
}
// A release has its own rounds, see release-review.mjs: an update there replaces what an
// agent commits.
async function ask(repo,pr,git,busy){
  if(pr.state!=='OPEN'||pr.isDraft||pr.isCrossRepository||pr.outside||pr.other||pr.legacyPending||isReleasePr(pr)||busy(pr))return;
  const record=testRecord(repo,pr.number),review=changesReview(pr),at=time(review);
  if(!review){
    if(reviewDecision(pr)&&roundsOf(repo,pr).used)resetRounds(repo,pr);
    return;
  }
  if(requested(pr)||!at||record.read().asked>=at)return;
  // A label from after the review was the answer to it. Taking it off is your word.
  if((await git.labelTimes(pr.number))[REQUEST]>=at)return record.save({asked:at});
  const agent=agentFor(repo,pr,review);
  if(agent){
    await git.assign(pr,'agent',agent);
    pr.owners=[agent];pr.labels=[...pr.labels.filter(label=>!label.name.startsWith('agent:')),{name:'agent:'+agent}];
  }
  // Saved first: a label that is there without this would count as yours.
  record.save({ours:Date.now()});
  await git.putLabel(pr.number,REQUEST);
  record.save({asked:at});
  if(!names(pr).includes(REQUEST))pr.labels=[...pr.labels,{name:REQUEST}];
}

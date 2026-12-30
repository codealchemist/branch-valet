import {agentIds,agentName,defaultAgents} from './agent-adapters.mjs';
import {usesAgent,PROVIDERS} from './settings.mjs';
import {hasRole} from './trust.mjs';
export const local = PROVIDERS;
// Of those, the ones that you chose for this repository.
export const chosen = local.filter(agent=>usesAgent(agent));
export const providerName = agentName;
export const reviewers = agentIds;
export const assignments = {reviewer:reviewers,tester:local,agent:[...reviewers,'human'],test:['changes-needed','passed'],review:['changes-requested']};
// What the menus show: not the agents that came later and that you did not choose.
const shown = agent => defaultAgents.includes(agent)||usesAgent(agent);
export const offered = {...assignments,reviewer:reviewers.filter(shown),tester:local.filter(shown),agent:[...reviewers.filter(shown),'human']};
// Your own test of a PR: see test-labels.mjs.
export const TEST = {changes:'test:changes-needed',passed:'test:passed'};
export const testResult = pr => assignments.test.find(value=>names(pr).includes('test:'+value));
// A review asks for changes, whoever wrote it and whatever GitHub calls it. On your own
// PR, GitHub only allows a comment.
export const REQUEST = 'review:changes-requested';
export const requested = pr => names(pr).includes(REQUEST);
// Either label sends the PR back to its agent.
export const needsChanges = pr => requested(pr)||testResult(pr)==='changes-needed';
// Whether the privacy check passed for a local update. Records of earlier versions
// have one result for both checks, under security.
export const privacyPassed = proposal => Boolean(proposal?.privacy??proposal?.security);
export const roleKey = role => role==='review'?'reviewer':'tester';
export const bot = 'copilot-pull-request-reviewer[bot]';
export const names = item => (item.labels || []).map(label=>label.name);
export const route = (pr,key) => names(pr).filter(x=>x.startsWith(key+':')).map(x=>x.slice(key.length+1));
export const login = person => (person?.login || '').toLowerCase().replace(/\[bot\]$/, '');
export const copilotRequested = pr => pr.reviewRequests?.some(x=>['copilot','copilot-pull-request-reviewer'].includes(login(x)));

export function linkedHere(ref,repo) {
  const source=ref.repository;
  if(!source)return true;
  const name=source.nameWithOwner || (source.owner?.login+'/'+source.name);
  return name.toLowerCase()===repo.toLowerCase();
}

export function authors(pr, issues) {
  const found = new Set(route(pr,'agent'));
  if (['copilot','copilot-swe-agent'].includes(login(pr.author))) found.add('copilot');
  for (const ref of pr.closingIssuesReferences || []) {
    if (!linkedHere(ref,pr.repo)) continue;
    for (const owner of route(issues.get(ref.number) || {},'agent')) found.add(owner);
  }
  return [...found];
}

export const otherPrText=pr=>'PR #'+pr.number+' belongs to @'+pr.other+'. Its reviews and fixes run on their computer. Change its assignee on GitHub to take it over.';
export const OUTSIDE_PR='Its author is not a collaborator, so agents do not work on this PR.';
export function block(pr,role,provider) {
  if (pr.state !== 'OPEN' || pr.isDraft) return 'Only open, non-draft PRs can be dispatched.';
  if (!(role==='review'?reviewers:local).includes(provider)) return 'Choose an eligible provider.';
  if (!usesAgent(provider)) return 'You did not choose '+providerName(provider)+'. Add it with branch-valet setup.';
  if (pr.outside) return OUTSIDE_PR;
  if (pr.other) return otherPrText(pr);
  // Whoever puts a reviewer label on a PR without a known author chose who reviews it.
  if (role==='review' && !pr.owners.length && route(pr,'reviewer').join()===provider) {}
  else if (pr.owners.length!==1 || !assignments.agent.includes(pr.owners[0]))
    return 'Verify authorship. Set one agent label on the PR and resolve any linked issue conflicts.';
  if (pr.owners.includes(provider)) return 'Choose a provider other than the author.';
  if (role==='review' && copilotRequested(pr)) return 'Copilot review is already requested.';
  if (role==='review' && pr.legacyPending) return 'The Issues console already has a pending review.';
  return '';
}

// Only its missing author keeps an agent from reviewing this PR, so the owner can say who
// wrote it. PRs without an issue have no author until then.
export const needsAuthor=pr=>!pr.owners.length&&!route(pr,'reviewer').length&&reviewers.some(provider=>!block({...pr,owners:['human']},'review',provider));

export function ci(pr) {
  const results=(pr.statusCheckRollup || []).map(x=>x.conclusion || x.state || x.status);
  if (!results.length) return 'none';
  if (results.some(x=>['FAILURE','ERROR','CANCELLED','TIMED_OUT','ACTION_REQUIRED','STARTUP_FAILURE'].includes(x))) return 'failed';
  if (results.some(x=>!['SUCCESS','SKIPPED','NEUTRAL'].includes(x))) return 'pending';
  return results.every(x=>x==='SUCCESS')?'passed':'mixed';
}

// What the first line of an agent's review recommends.
const providerPattern=local.map(providerName).join('|');
const reviewHeader=new RegExp(String.raw`^\*\*(${providerPattern}) review · (APPROVE|REQUEST_CHANGES)\*\*`);
const testHeader=new RegExp(String.raw`^\*\*(?:${providerPattern}) test\*\*`);
export const advises=review=>reviewHeader.exec(review.body||'')?.[2];
// Someone wrote a review without a decision, so only a person can tell what it asks for.
// The test reports of agents are no reviews.
const undecided=review=>hasRole(review)&&review.state==='COMMENTED'&&Boolean(review.body?.trim())&&!testHeader.test(review.body);
const onHead=pr=>(pr.reviews||[]).filter(x=>x.commit?.oid===pr.headRefOid && !['DISMISSED','PENDING'].includes(x.state));
// The review that decides on the newest version. Only people with a role in the repository decide.
const deciding=reviews=>reviews.filter(hasRole).findLast(x=>['APPROVED','CHANGES_REQUESTED'].includes(x.state) ||
  (x.state==='COMMENTED' && advises(x)));
export const reviewDecision=pr=>deciding(onHead(pr));
export function changesReview(pr) {
  const review=reviewDecision(pr);
  return review&&(review.state==='CHANGES_REQUESTED'||advises(review)==='REQUEST_CHANGES')?review:undefined;
}
export function reviewState(pr) {
  if (pr.isDraft) return 'draft';
  if (pr.legacyPending) return 'issue review';
  if (copilotRequested(pr)) return 'Copilot queued';
  if (pr.reviewRequests?.length) return 'requested';
  const reviews=pr.reviews||[];
  const current=onHead(pr),decision=deciding(current);
  if(reviews.length&&!current.length)return 'new commits';
  if(!(decision&&(decision.state==='CHANGES_REQUESTED'||advises(decision)==='REQUEST_CHANGES'))&&current.slice(current.indexOf(decision)+1).some(undecided))return 'comment';
  if(decision?.state==='COMMENTED')return advises(decision)==='APPROVE'?'advisory OK':'advisory fixes';
  const state=decision?.state||(!reviews.length?pr.reviewDecision:null);
  if(state==='CHANGES_REQUESTED')return 'changes';
  if(state==='APPROVED')return 'approved';
  if(current.length)return 'reviewed';
  return pr.reviews?.length?'new commits':'unattended';
}

// Claude and Codex post under your account, so the first line of a review says who wrote it.
export function writer(review) {
  const name=login(review.author);
  return reviewHeader.exec(review.body||'')?.[1].toLowerCase()||
    (['copilot','copilot-pull-request-reviewer'].includes(name)?'copilot':
      name&&['APPROVED','CHANGES_REQUESTED'].includes(review.state)?'@'+name:'');
}
// Whether this agent already posted its review of the newest version.
export const reviewedBy=(pr,provider)=>(pr.reviews||[]).some(x=>x.commit?.oid===pr.headRefOid&&!['DISMISSED','PENDING'].includes(x.state)&&writer(x)===provider);
// The reviews that say something about this PR, oldest first: {at, who}.
export const reviewsOf=pr=>(pr.reviews||[]).filter(x=>x.state!=='PENDING'&&hasRole(x)&&(writer(x)||undecided(x))).map(x=>({at:Date.parse(x.submittedAt)||0,who:writer(x)||'@'+login(x.author)})).filter(x=>x.at).sort((a,b)=>a.at-b.at);
// Who reviews this PR: the assigned one, or else who wrote the last review. Reviews
// from the Issues console set no label. Plain comments are not a review.
export function reviewerOf(pr) {
  const assigned=route(pr,'reviewer');
  if (assigned.length) return assigned.join();
  if (copilotRequested(pr)) return 'copilot';
  const reviews=(pr.reviews||[]).filter(x=>!['DISMISSED','PENDING'].includes(x.state) && writer(x));
  const last=reviews.findLast(x=>x.commit?.oid===pr.headRefOid)||reviews.at(-1);
  return last?writer(last):'';
}

// GitHub checks every open PR again when its base branch moves, for example after you
// merge another one, and says UNKNOWN meanwhile. That is not an answer, so the last one
// stays until GitHub gives another. mergeCheck says that it has not: "checking", or
// "late" after five minutes. Without any answer yet, a PR is not ready to merge.
const LATE=5*60000,answers=new Map();
export function keepMergeable(pr,now=Date.now()) {
  delete pr.mergeCheck;
  if (pr.state && pr.state!=='OPEN') return pr;
  const key=pr.repo+'#'+pr.number,last=answers.get(key)||{};
  if (pr.mergeable!=='UNKNOWN') {
    if (pr.mergeable) answers.set(key,{answer:pr.mergeable});
    return pr;
  }
  last.since??=now;answers.set(key,last);
  pr.mergeCheck=now-last.since>LATE?'late':'checking';
  if (last.answer) pr.mergeable=last.answer;
  return pr;
}

export function sameRevision(a,b) {
  return a.number===b.number && a.headRefOid===b.headRefOid && a.baseRefOid===b.baseRefOid;
}

export function clean(text) {
  return String(text??'').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ');
}

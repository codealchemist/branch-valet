// Labels that you, or Claude Duet for you, set on a pull request. Two of them send the
// PR back to its agent: test:changes-needed after your test, review:changes-requested
// after a review. test:passed only says that you tested this version.
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {names,REQUEST,TEST} from './pr-model.mjs';
import {alive} from './resource-registry.mjs';
import {workflow} from './workflow.mjs';

// What this computer knows, apart from the workflow record, which the agent's
// process rewrites while it works.
// fix: {head, at, pid, state, labels, upTo} is the last work on your report or request.
// labels are off GitHub while it runs. "failed" means that they are back and only you, a
// new commit or a new label start it again. "lost" means that they still have to go back.
// upTo is the time of the newest feedback before the work started.
// passed: {head, at} is the version that test:passed belongs to.
// review: {head, provider, at} is the last review that Auto Send started for a reviewer label.
// answered: {upTo, at} is what the last such work solved, and when it ended.
// asked: the time of the last review that got its label by itself. ours: when BranchValet
// put the label that is there now, instead of you. rounds: {count, head} counts the corrections that
// started that way, and head is the version that the last one made. See review-rounds.mjs.
export function testRecord(repo,number){
  const {dir}=workflow(repo,number,true),file=join(dir,'test.json');
  return {
    read(){try{return JSON.parse(readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw e;}},
    save(change){
      mkdirSync(dir,{recursive:true,mode:0o700});
      const temp=file+'.'+process.pid;
      writeFileSync(temp,JSON.stringify({...this.read(),...change}),{mode:0o600});renameSync(temp,file);
    }
  };
}

// BranchValet's own summary after each push is not a report.
const summary=/Dispatcher verification passed for [0-9a-f]{40}\.\s*$/,merged=/^Merged \S+ [0-9a-f]{8} into the PR/;
const written=item=>Boolean(item.body?.trim())&&!summary.test(item.body),time=item=>Date.parse(item.date)||0;
// Approvals and the test reports of agents ask for nothing.
const quiet=review=>['APPROVED','PENDING','DISMISSED'].includes(review.state)||/^\*\*[\w-]+ (review · APPROVE|test)\*\*/.test(review.body||'');
const newest=items=>Math.max(0,...items.map(time));
const anything=lists=>Object.values(lists).some(list=>list.length>0);
// What a review and the comments with it ask for: everything since the last work that
// answered feedback. Merging the base answers nothing. again: with nothing new, you ask
// for the newest review, or else the newest comment, once more. It can have come while
// other work was about to push.
export function openRequest({reviews=[],comments=[],inline=[]},answered,again=true){
  const pushed=newest(comments.filter(item=>summary.test(item.body||'')&&!merged.test(item.body)));
  // Feedback that came during that work is older than its summary, but still open.
  const since=answered&&pushed<=answered.at?answered.upTo:pushed;
  const after=from=>{
    const open=item=>written(item)&&time(item)>from;
    return {reviews:reviews.filter(item=>open(item)&&!quiet(item)),comments:comments.filter(open),inline:inline.filter(open)};
  };
  const open=after(since);
  if(!again||anything(open))return open;
  const all=after(-1);
  return after((newest([...all.reviews,...all.inline])||newest(all.comments))-1);
}
export async function hasRequest(repo,pr,git){
  return anything(openRequest(await git.discussion(pr),testRecord(repo,pr.number).read().answered));
}
export async function hasReport(pr,git){
  if(pr.reviews.length)return true;
  const {comments,inline}=await git.discussion(pr);
  return Boolean(inline.length||comments.some(item=>item.body?.trim()&&!summary.test(item.body)));
}

// Takes the label off GitHub when the work starts. GitHub lets only one console
// remove it, so the same report never starts two agents.
// Returns the labels that this console took, or false.
// automatic: Auto Send starts it. Your own start does not count as a round.
export async function claimReport(repo,pr,git,{automatic=false}={}){
  const wanted=[TEST.changes,REQUEST].filter(name=>names(pr).includes(name)),labels=[];
  // Read first, so that feedback which comes later counts as new.
  const upTo=wanted.includes(REQUEST)?newest(Object.values(await git.discussion(pr)).flat()):undefined;
  const record=testRecord(repo,pr.number),ours=automatic&&wanted.includes(REQUEST)&&Boolean(record.read().ours);
  const save=()=>record.save({ours:undefined,fix:{head:pr.headRefOid,at:Date.now(),pid:process.pid,state:'running',labels,...(ours?{ours}:{}),...(upTo?{upTo}:{})}});
  for(const name of wanted){
    let taken;
    try{taken=await git.takeLabel(pr.number,name);}
    catch(error){if(!labels.length)throw error;break;}
    if(taken){labels.push(name);save();}
    // Another console has the first one, and takes the second too.
    else if(!labels.length)return false;
  }
  return labels.length>0&&labels;
}
// A review or comment that came while the agent worked is not in its commits, so the
// request goes back and one more round starts.
async function finished(repo,pr,git,fix,head){
  const record=testRecord(repo,pr.number),answered=fix.upTo?{upTo:fix.upTo,at:Date.now()}:undefined;
  // A report of your own test says nothing about the rounds of reviews.
  const count=fix.ours?(record.read().rounds?.count||0)+1:0,rounds=fix.ours?{count,head}:undefined;
  record.save({fix:undefined,...(fix.labels?.includes(REQUEST)?{rounds}:{}),...(answered?{answered}:{})});
  if(!answered||!fix.labels?.includes(REQUEST))return false;
  const late=anything(openRequest(await git.discussion(pr),answered,false));
  if(late){record.save({ours:Date.now()});await git.putLabel(pr.number,REQUEST);}
  return late;
}
// Without new commits your report still stands, so its label goes back.
export async function releaseReport(repo,pr,git,after){
  const record=testRecord(repo,pr.number),last=record.read().fix||{},labels=last.labels||[TEST.changes];
  const fix=state=>({head:pr.headRefOid,at:Date.now(),pid:process.pid,state,labels,...(last.ours?{ours:true}:{})});
  let pushed=false;
  try{
    const {headRefOid}=after||await git.view(pr.number);
    pushed=headRefOid!==pr.headRefOid;
    if(pushed)return void await finished(repo,pr,git,last,headRefOid);
    if(last.ours)record.save({ours:Date.now()});
    for(const name of labels)await git.putLabel(pr.number,name);
    record.save({fix:fix('failed')});
  }catch{if(!pushed)record.save({fix:fix('lost')});}
}

// Corrects the labels of the PRs that were just read. asked is when that read
// started: what changed later is not in it. A problem waits for the next read.
export async function settleTests(repo,prs,git,asked=Date.now()){
  for(const pr of prs)try{await settle(repo,pr,git,asked);}catch{}
  return prs;
}
async function settle(repo,pr,git,asked){
  const record=testRecord(repo,pr.number),{fix,passed}=record.read(),has=name=>names(pr).includes(name);
  const drop=async name=>{await git.takeLabel(pr.number,name);pr.labels=pr.labels.filter(label=>label.name!==name);};
  if(fix&&fix.at<asked){
    const cut=fix.state==='lost'||fix.state==='running'&&!alive(fix.pid),labels=fix.labels||[TEST.changes];
    const put=name=>{if(!has(name))pr.labels=[...pr.labels,{name}];};
    if(fix.head!==pr.headRefOid&&fix.state==='running'&&cut){if(await finished(repo,pr,git,fix,pr.headRefOid))put(REQUEST);}
    else if(fix.head!==pr.headRefOid&&(cut||fix.state==='failed'))record.save({fix:undefined});
    else if(cut){
      if(fix.ours)record.save({ours:Date.now()});
      for(const name of labels)if(!has(name)){await git.putLabel(pr.number,name);put(name);}
      record.save({fix:{...fix,at:Date.now(),state:'failed'}});
    // A label that came off, or another one, is your new word.
    }else if(fix.state==='failed'&&[TEST.changes,REQUEST].some(name=>has(name)!==labels.includes(name)))record.save({fix:undefined});
  }
  // You took the label off, so the next one is yours.
  if(record.read().ours<asked&&!has(REQUEST)&&!record.read().fix)record.save({ours:undefined});
  if(!has(TEST.passed)){if(passed)record.save({passed:undefined});return;}
  const both=has(TEST.changes);
  if(!both&&passed?.head===pr.headRefOid)return;
  const times=await git.labelTimes(pr.number),at=times[TEST.passed];
  // The newest of the two is your last word.
  if(both&&!(at>times[TEST.changes])){await drop(TEST.passed);return record.save({passed:undefined});}
  if(both){await drop(TEST.changes);record.save({fix:undefined});}
  if(passed?.head===pr.headRefOid)return;
  // Seen on an older version, or older than the newest commit.
  if(passed&&(!at||at===passed.at)||at&&await git.commitTime(pr.headRefOid)>at){await drop(TEST.passed);return record.save({passed:undefined});}
  record.save({passed:{head:pr.headRefOid,at}});
}

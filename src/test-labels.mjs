// The result of your own test of a pull request, as a label on GitHub. You, or
// Claude Duet for you, set it. test:changes-needed sends the PR back to its agent,
// test:passed only says that you tested this version.
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {names,TEST} from './pr-model.mjs';
import {alive} from './resource-registry.mjs';
import {workflow} from './workflow.mjs';

// What this computer knows, apart from the workflow record, which the agent's
// process rewrites while it works.
// fix: {head, at, pid, state} is the last work on your report. The label is off
// GitHub while it runs. "failed" means that the label is back and only you, a new
// commit or a new label start it again. "lost" means that it still has to go back.
// passed: {head, at} is the version that test:passed belongs to.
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
const summary=/Dispatcher verification passed for [0-9a-f]{40}\.\s*$/;
export async function hasReport(pr,git){
  if(pr.reviews.length)return true;
  const {comments,inline}=await git.discussion(pr);
  return Boolean(inline.length||comments.some(item=>item.body?.trim()&&!summary.test(item.body)));
}

// Takes the label off GitHub when the work starts. GitHub lets only one console
// remove it, so the same report never starts two agents.
export async function claimReport(repo,pr,git){
  const taken=await git.takeLabel(pr.number,TEST.changes);
  if(taken)testRecord(repo,pr.number).save({fix:{head:pr.headRefOid,at:Date.now(),pid:process.pid,state:'running'}});
  return taken;
}
// Without new commits your report still stands, so its label goes back.
export async function releaseReport(repo,pr,git,after){
  const record=testRecord(repo,pr.number),fix=state=>({head:pr.headRefOid,at:Date.now(),pid:process.pid,state});
  try{
    if((after||await git.view(pr.number)).headRefOid!==pr.headRefOid)return record.save({fix:undefined});
    await git.putLabel(pr.number,TEST.changes);
    record.save({fix:fix('failed')});
  }catch{record.save({fix:fix('lost')});}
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
    const cut=fix.state==='lost'||fix.state==='running'&&!alive(fix.pid);
    if(fix.head!==pr.headRefOid&&(cut||fix.state==='failed'))record.save({fix:undefined});
    else if(cut){
      if(!has(TEST.changes)){await git.putLabel(pr.number,TEST.changes);pr.labels=[...pr.labels,{name:TEST.changes}];}
      record.save({fix:{...fix,at:Date.now(),state:'failed'}});
    }else if(fix.state==='failed'&&!has(TEST.changes))record.save({fix:undefined});
  }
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

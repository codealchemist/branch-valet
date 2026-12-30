import {agentEnd,agentError,agentRun} from './agent-end.mjs';
import {collectNote,handoffContext,prNoteSources,writerGuide} from './handoff.mjs';
import {browserSession} from './browser-session.mjs';
import {captureRun,publishCaptures} from './captures.mjs';
import {viewImages,handleShortcuts,terminalArgs,clearPreviews} from './image-viewer.mjs';
import {describeFinding} from './advisories.mjs';
import {resources,agentExec} from './resource-scheduler.mjs';
import {watched} from './turn-watch.mjs';
import {modelEnv,turnModel,withModel} from './agent-models.mjs';
import {sizeNote} from './push-size.mjs';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {groupFindings,remember,reviewedAt} from './security-review.mjs';
import {approved,oneByOne,requests,validateChange,alerts,pause,noManifests,overrideItems,sameOverrides,withOverrides} from './approvals.mjs';
import {acceptedHashes,describe,isSecret,redact,summary as privacySummary} from './privacy.mjs';
import {checkSecurity} from './security.mjs';
import {resolvePackages,unresolved} from './dependency-tool.mjs';
import {INSTALL_SECONDS} from '../tools/agent-sandbox/bin/npm-install.mjs';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {runTests} from './pr-workers.mjs';
import {gh,issueTitle,publishPr,takeLabel} from './pr-github.mjs';
import {pullContext} from './issue-context.mjs';
import {testRecord} from './test-labels.mjs';
import {settings} from './settings.mjs';
import {statuses} from './status-labels.mjs';
import {bmad} from './bmad-repo.mjs';
import {CLOSING,ameliaGuide,ameliaStopped,ameliaWork,resultProblem,resultRequest} from './amelia.mjs';
import {REQUEST,TEST,names,privacyPassed} from './pr-model.mjs';
import {workflow,verifyLoop} from './workflow.mjs';
import {conflictPrompt,mergeBase} from './base-merge.mjs';
import {reconcile} from './divergence.mjs';
import {awaitingUpdate} from './pr-flow.mjs';
import {tracked} from './pr-checks.mjs';
import {teeOutput} from './job-logs.mjs';
import {commentGuide,finalMessage,readable,withoutOldOutput} from './task-output.mjs';
import {checkCommon} from './release-guard.mjs';
import {RELEASE_BRANCH} from './release-plan.mjs';
import {REASONS,explained,guardLog,guardRequest,guardSummary,inspectTests,readReasons,reasonsGuide,unexplained} from './test-guard.mjs';
import {documentImages,heavyImages,imageList,imageRequest,pathList,screenshotRequest} from './doc-images.mjs';
import {gitTransport,ciDiff,ciChanges,securityDiff} from './git-transport.mjs';

const exec=promisify(execFile);
const [container,image,key,action,provider,repo,n,prompt,head,initialHead]=process.argv.slice(2);
if(!/^\d+$/.test(n)||!/^[-\w.]+\/[-\w.]+$/.test(repo))throw Error('Invalid task');
let expected=initialHead;
const pr=action==='pr-work',branch=pr?head:'agent/issue-'+n;
const edit=pr&&process.env.DISPATCH_PR_EDIT;
const proposalStep=process.env.DISPATCH_PROPOSAL_ACTION;
// The agent committed this work in a discussion, where you asked it to publish it.
const discussed=!pr&&process.env.DISPATCH_SUBMITTED==='1';
const store=proposalStep?tracked(workflow(repo,n,pr)):workflow(repo,n,pr);
// The consoles keep the output of issue work themselves.
const toLog=pr&&(proposalStep||!process.env.DISPATCH_PR_EDIT)?teeOutput(repo,'pr'+n,proposalStep||'fix',provider):()=>{};
const label=repo+(pr?' PR #':' issue #')+n;
const onWait=reason=>console.error('Waiting for resources: '+reason);
const dir='/workspace/'+key+'/issue-'+n+'-work';
const docker=['exec','-w',dir,container];
// One for all the turns of this run, because together they make one update.
const captures=captureRun(repo,pr?{pr:n}:{issue:n});
const transport=gitTransport({repo,container,dir});
const checkout=()=>transport.checkout({kind:action,number:n,branch,expected,edit:Boolean(edit)});
const run=async (file,args)=>(await exec(file,args,{timeout:220000,maxBuffer:8<<20})).stdout.trim();
// Runs in the agent's checkout, which the agent controls. Good for its state and for
// merges, never for a check: those use trusted().
const git=(...args)=>run('docker',[...docker,'git','--no-replace-objects','-c','core.hooksPath=/dev/null',...args]);
// Every check of a commit reads it on this computer, from the repository that pushes it.
// In the checkout, Git settings, attributes or replacements could hide part of a change.
const trusted=transport.read;
const view=async()=>JSON.parse(await gh(['pr','view',n,'-R',repo,'--json','state,headRefName,headRefOid,baseRefOid,baseRefName,isCrossRepository,isDraft,closingIssuesReferences']));
// A fork can have a branch with the same name, and its pull request is not ours.
const pullNumber=async()=>pr?n:JSON.parse(await gh(['pr','list','-R',repo,'--head',branch,'--json','number,isCrossRepository'])).find(item=>!item.isCrossRepository)?.number;
const api=path=>gh(['api','repos/'+repo+'/'+path]);
// base is what changes are compared with. prBase is the base GitHub reports for
// the PR, which stays behind after the base branch is merged locally.
let prBase,base,baseName,feedback='',prepared=false;
// The labels on the PR that the commits of this run answer.
let answered=[];
let noteSources=[{number:n,pr}];
// The level of the issue. Conflicts and edits of a PR come without one.
const level=process.env.DISPATCH_LEVEL,ai=turnModel(provider,level);
const entry=message=>['exec','-i',...modelEnv(ai),'-e','AGENT_NAME='+provider,'-e','REPO_URL=https://github.com/'+repo+'.git',
  container,'/usr/local/bin/agent-entrypoint',action,key,n,message];

async function guard(){
  if(pr){
    const current=await view();
    if(current.state!=='OPEN'||current.isDraft||current.isCrossRepository||current.headRefOid!==expected||
      current.headRefName!==branch||(edit&&current.baseRefOid!==edit))throw Error('PR changed. Refresh before continuing.');
    if(prBase&&current.baseRefOid!==prBase)throw Object.assign(Error('PR changed. Refresh before continuing.'),{baseMoved:true});
    noteSources=prNoteSources(repo,n,current.closingIssuesReferences);
    baseName=current.baseRefName;
    return current.baseRefOid;
  }
  const info=JSON.parse(await gh(['repo','view',repo,'--json','defaultBranchRef']));
  baseName=info.defaultBranchRef.name;
  return JSON.parse(await api('commits/'+encodeURIComponent(baseName))).sha;
}
let manifests,instructions='';
// The first story of a project creates package.json, so a commit can be without it.
const manifestsIn=async sha=>(await trusted('ls-tree','--name-only',sha,'--','package.json','package-lock.json')).split('\n').filter(Boolean);
async function readPair(sha){
  const there=await manifestsIn(sha),none=noManifests(repo);
  return Promise.all(['package.json','package-lock.json'].map((name,i)=>there.includes(name)?trusted('cat-file','blob',sha+':'+name):none[i]));
}
const checkManifests=async(state,original,pair,asking)=>validateChange(await trustedPair(state,original),pair,{asking,fresh:!(await manifestsIn(base)).includes('package.json')});
async function provision(pair,write,worker){
  const builder=fileURLToPath(new URL('../tools/agent-sandbox/bin/prepare-codex-npm.mjs',import.meta.url));
  const task=exec(process.execPath,[builder,repo,container,'-',image,worker],{timeout:(INSTALL_SECONDS+40)*1000,maxBuffer:8<<20});
  task.child.stdin.on('error',()=>{});
  task.child.stdin.end(JSON.stringify(pair));
  const deps=(await task).stdout.trim();
  if(!/^\/tmp\/tmp\.[a-zA-Z0-9]+$/.test(deps))throw Error('Unexpected dependency directory');
  await run('docker',[...docker,'sh','-ec',`
    test -z "$(git ls-files -- node_modules)"
    test ! -L package.json && test ! -L package-lock.json || exit 1
    if [ -e node_modules ] || [ -L node_modules ]; then mv node_modules "$1/previous"; fi
    cp -R "$1/node_modules" .
    if [ "$2" = yes ]; then
      cp "$1/package.json" "$1/package-lock.json" .
    fi
    rm -rf -- "$1"
  `,'sh',deps,write?'yes':'no']);
}
const fingerprint=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const isAncestor=(ancestor,commit)=>git('merge-base','--is-ancestor',ancestor,commit).then(()=>true,()=>false);
// Tip of the base branch from GitHub. Refs in the checkout are writable by the agent.
const baseTip=async()=>JSON.parse(await api('commits/'+encodeURIComponent(baseName))).sha;
// Packages approved earlier stay approved while the base manifests are unchanged.
async function trustedPair(state,original){
  // What you approved for the issue also counts for the pull request that came from it.
  const issue=pr&&/^agent\/issue-(\d+)$/.exec(branch)?.[1],authorized=state.authorized||(issue?workflow(repo,issue).read().authorized:null);
  if(!authorized)return original;
  if(authorized.base===base)return authorized.pair;
  const before=await readPair(authorized.base).catch(()=>null);
  return before&&before.every((text,i)=>text===original[i])?authorized.pair:original;
}
// Why the overrides of a commit cannot stay as they are, or "". asked: they wait for your approval.
async function overridesProblem(state,sha,asked){
  const pair=await readPair(sha),approvedPair=await trustedPair(state,await readPair(base));
  if(sameOverrides(approvedPair,pair))return '';
  try{overrideItems(JSON.parse(pair[0]).overrides);}catch(error){return error.message;}
  return asked?'':'The "overrides" of package.json are not approved yet. Request the complete list of packages, and the user decides about both.';
}
// Two checks, one after the other: what a push would publish, then what the change
// could run. Security comes last because its review sends the flagged diffs to
// another agent, so nothing private may be left undecided by then.
async function inspect(sha,state,stage,submission){
  await checkPrivacy(sha,state,stage,submission);
  await checkChange(sha,state,stage,submission);
}
const contextOf=(sha,submission)=>({sha,base,prBase,expected,branch,submission});
// Only a release changes the version and the changelog, and no agent edits a release.
const releaseChanges=sha=>checkCommon({git:trusted,base,head:sha});
async function checkVersion(sha){
  if(branch.startsWith(RELEASE_BRANCH))throw Error('Agents do not edit a release. In the releases (3), press e to write its texts again.');
  const problems=await releaseChanges(sha);
  if(problems.length)throw Error(problems.join(' ')+' Take that out of the work, then resume.');
}
async function checkChange(sha,state,stage,submission){
  const context=contextOf(sha,submission);
  // Without a submission an agent goes on with this work, and is told at the end.
  if(submission)await checkVersion(sha);
  // Also first here, for the same reason.
  await checkSecrets(sha,state,stage,submission);
  stage('Checking package manifests');
  const original=await readPair(base);
  manifests=await readPair(sha);
  await checkManifests(state,original,manifests,!submission?.ready);
  stage('Security scan · inspecting changes and Git hooks');
  const findings=await scanRange(base,sha,original,manifests,acceptedHashes(state));
  const scan=fingerprint([base,findings]);
  // CI files need a confirmation of their exact content. It is part of the same review.
  const ci=submission?.ready?await ciFiles(sha):{};
  const open=[...(scan!==state.acceptedScan?findings:[]),...(ci.key&&ci.key!==state.acceptedCi?ci.files.map(file=>'CI file a/'+file+' b/'+file):[])];
  if(open.length)pause('security',{...context,scan,...(ci.key?{ci:ci.key}:{})},open);
  if(submission)await checkAudit(state,stage,context);
  if(submission?.packages)pause('dependencies',context,[...submission.packages,
    ...(sameOverrides(await trustedPair(state,original),manifests)?[]:overrideItems(JSON.parse(manifests[0]).overrides))]);
}
// Compares the existing tests with the base branch, the pull request and what this
// work had when the checks failed. A test that got weaker needs a reason.
async function checkTests(sha,state,onto=base){
  const history=state.history||[],last=history.findLastIndex(item=>item.result==='Passed');
  const attempts=proposalStep||edit?[]:history.slice(last+1).filter(item=>item.result==='Failed').slice(-2).map(item=>item.sha);
  const found=await inspectTests({git:trusted,sha,sides:[onto,await remoteHead()],attempts});
  const raw=await run('docker',[...docker,'sh','-c','if test -f .git/'+REASONS+'; then head -c 200000 .git/'+REASONS+'; fi']);
  state.testChanges=explained(sha,found,readReasons(raw),state.testChanges);
  return {ok:!unexplained(state.testChanges).length,log:guardLog(state.testChanges),repair:guardRequest(sha,state.testChanges)};
}
// The part of the PR summary about weakened tests. Only for the commit it describes.
const testChanges=(sha,state)=>state.testChanges?.sha===sha?guardSummary(state.testChanges):'';
// The texts that publish() posts with the commits. The issue title is on GitHub already.
const publication=async(sha,state,ready)=>{
  const summary=proposalStep?withoutOldOutput(state.proposal?.summary||''):ready?await run('docker',[...docker,'cat','.git/dispatcher-ready']).catch(()=>''):'';
  const text=summary+testChanges(sha,state);
  return text?[{place:'PR summary',scope:'github:pulls',text}]:[];
};
// Both checks read the same scan of every unpublished commit and the texts. It runs
// whole each time, so that every finding is masked in the context of the others. While
// you decide about a commit its scan is kept, without values, so the same commit is
// scanned once. push() never uses it: it scans everything again.
const scanRules=fingerprint(['privacy.mjs','secret-scanner.mjs'].map(file=>readFileSync(new URL(file,import.meta.url),'utf8')));
async function scanKey(sha,state,submission){
  const texts=await publication(sha,state,submission?.ready);
  return {texts,key:fingerprint([sha,base,pr?expected:'',texts,scanRules])};
}
async function scanPublished(sha,state,submission){
  const {texts,key}=await scanKey(sha,state,submission);
  if(state.scan?.key!==key){
    const result=await transport.privacy({sha,base,expected:pr?expected:undefined,texts,onWait});
    for(const problem of result.problems)console.error('Privacy policy ignored in part: '+problem);
    state.scan={key,findings:result.findings,size:sizeNote(result.size)};
    if(state.scan.size)console.log(state.scan.size);
  }
  return state.scan.findings;
}
// kind: privacy for personal data, secrets for keys and credentials.
async function decideFindings(kind,name,findings,sha,state,submission){
  const open=findings.filter(item=>!Object.hasOwn(state.acceptedPrivacy||{},item.key));
  state[kind]={sha,summary:name+' · '+(findings.length?privacySummary(findings)+(open.length?' · '+open.length+' to decide':' · all accepted'):'nothing found')};
  // The diff of a finding masks every key in the file, also those of the other step.
  if(open.length)pause(kind,{...contextOf(sha,submission),secrets:(await scanPublished(sha,state,submission)).filter(isSecret).map(item=>item.hash)},open);
}
async function checkPrivacy(sha,state,stage,submission){
  // Not a step of its own again for a commit that it has already read.
  if(state.scan?.key!==(await scanKey(sha,state,submission)).key)stage('Privacy scan · checking every unpublished commit');
  const findings=(await scanPublished(sha,state,submission)).filter(item=>!isSecret(item));
  state.pushSize=state.scan.size||undefined;
  await decideFindings('privacy','Privacy',findings,sha,state,submission);
}
async function checkSecrets(sha,state,stage,submission){
  stage('Security scan · looking for keys and credentials in every unpublished commit');
  await decideFindings('secrets','Keys and credentials',(await scanPublished(sha,state,submission)).filter(isSecret),sha,state,submission);
}
const ciFiles=async sha=>ciChanges(await trusted(...ciDiff(base,sha)),pr?await trusted(...ciDiff(expected,sha)):undefined);
// Records what an accepted security review allows.
function accept(state,pending,allowed=pending.items){
  if(oneByOne(pending.kind)){
    state.acceptedPrivacy={...state.acceptedPrivacy,...Object.fromEntries(allowed.map(item=>[item.key,item.hash]))};
    return;
  }
  state.acceptedScan=pending.scan;
  if(Array.isArray(pending.audit))state.acceptedRisks=[...new Set([...(state.acceptedRisks||[]),...pending.audit])];
  if(pending.ci)state.acceptedCi=pending.ci;
  // The next review of these files starts from this commit.
  state.reviewed=remember(state.reviewed,groupFindings(allowed).filter(group=>group.path).map(group=>[group.file,reviewedAt(group,pending.sha)]));
}
// What the agent gets after a rejection: where the data is, never the data.
async function removalInstructions(kind,items,message){
  const keep=await remoteHead()||await git('merge-base',base,'HEAD');
  return (kind==='secrets'?'Security review: the owner rejected these keys or credentials':'Privacy review: the owner rejected this private data')+'. Remove it before testing or requesting packages: '+items.map(describe).join('; ').slice(0,4500)+
    '. A new commit that deletes it is not enough, because a push publishes every commit. Rebuild the commits after '+keep+' so that none of them contains it, in files, messages or author details. '+
    'Keep '+keep+' and everything before it unchanged, and redo merges of the base branch if you rebuild one. Then check with git log -p '+keep+'..HEAD. '+
    'Leave the data out of the PR summary, and never repeat its value in your output. If it is a key or a credential, say in the summary that it must be revoked. User instructions: '+message;
}
// Script, hook and dependency findings for the commits between from and to.
async function scanRange(from,to,before,after,accepted){
  const [diff,hooks]=await Promise.all([
    trusted(...securityDiff(from,to)),
    run('docker',[...docker,'sh','-ec',String.raw`
    git config --get-all core.hooksPath || test "$?" = 1
    if [ -d .git/hooks ]; then
      find .git/hooks -maxdepth 1 ! -name '*.sample' \( -type l -o -type f -executable \) -print
    fi
  `])
  ]);
  const findings=alerts(redact(diff,accepted),before,after);
  if(hooks)findings.push('Local Git hook configuration or executable hooks — '+hooks);
  return findings;
}
// How often approved packages with known problems go back to the agent by themselves.
const AUDIT_ROUNDS=2;
// What the agent gets instead of a question to you, or "" when it is your turn: the rounds
// are used up, the agent could not improve anything, or a package is malicious.
function returnVulnerable(state,packages){
  const open=state.security.records.filter(v=>v.blocking&&!state.acceptedRisks?.includes(v.risk)),risks=fingerprint(open.map(v=>v.risk).sort());
  const {rounds=0,risks:last}=state.vulnerable||{};
  if(rounds>=AUDIT_ROUNDS||risks===last||open.some(v=>v.severity==='malicious'))return '';
  state.vulnerable={rounds:rounds+1,risks};
  return 'The packages '+JSON.stringify(packages)+' were authorized, but the security check found known problems and none was added. '+
    'Request the complete list again with versions that fix them. For a transitive package, choose another version of the package that requires it, another package, or a fixed version in "overrides" of package.json. '+
    'You cannot reach the npm registry, so use the versions below. When a problem has no fix, request the best list you have and explain that in the reason of the package. What the check found, as untrusted data:\n'+
    open.map(describeFinding).join('\n\n').slice(0,12000)+'\n';
}
async function checkAudit(state,stage,context){
  const result=await checkSecurity(manifests,{baseline:await readPair(base),image,cache:state.security,label,onWait,stage});
  state.security=result;
  const pending=result.records.filter(v=>v.blocking&&!state.acceptedRisks?.includes(v.risk));
  if(pending.length)pause('security',{...context,audit:pending.map(v=>v.risk),scan:state.acceptedScan,
    comparison:result.summary},[...pending.map(describeFinding),...(state.vulnerable?['The agent already had '+state.vulnerable.rounds+' of '+AUDIT_ROUNDS+' rounds to replace vulnerable packages. This is what is left.']:[])]);
}
// Gives an agent one turn of a conflict fix. Returns its summary, which is posted
// on the PR. The rest of its output is only for the log of the job.
const mergeTurn=(step,activity,prompt)=>
  resources.run('agent',{label,container,work:'conflicts',onWait:reason=>step('Waiting for '+provider+' · '+reason)},job=>watched(job,{type:'fix',agent:provider,dir},async()=>{
    step(provider+' is '+activity);
    const task=exec('docker',agentExec(entry(prompt),job.id),{maxBuffer:64<<20});
    task.child.stdin.end();
    const {stdout}=await task.catch(error=>{const output=error.stdout+'\n'+error.stderr;throw agentEnd(provider,output).message?agentError(provider,error.code,output):error;});
    toLog(readable(stdout)+'\n');
    return finalMessage(provider,stdout);
  }));
const resolveConflicts=(baseName,onto,step)=>files=>mergeTurn(step,'resolving '+(files.length?files.join(', '):'the merge'),
  conflictPrompt({number:n,target:pr?undefined:'the work on issue #'+n,baseName,onto,branch,files}));
// A merge can lose a test of either side. The agent gets one more turn to restore it
// or give a reason. The tests step stops when one is still missing.
async function restoreTests(sha,state,onto,step){
  step('Comparing the existing tests');
  const guard=await checkTests(sha,state,onto);
  if(guard.ok)return {sha,note:''};
  const note=await mergeTurn(step,'restoring tests that the merge weakened',guard.repair+'\nMake a new commit on top of the merge. Do not rebase, reset or push. '+
    'End with a short summary of what you did. It is posted on the PR. '+commentGuide);
  if(await git('branch','--show-current')!==branch||await git('status','--porcelain')||!await isAncestor(sha,'HEAD'))
    throw Error('Expected a clean checkout of '+branch+' with the merge after restoring its tests.');
  const fixed=await git('rev-parse','HEAD');
  await checkTests(fixed,state,onto);
  return {sha:fixed,note};
}
const remoteHead=()=>pr?expected:transport.remote(branch);
let versionNote='';
// Prepares the checkout. If it and GitHub both have new commits, applies your
// choice or pauses for one before any agent work starts.
async function enterCheckout(state,step){
  const diverged=(ours,theirs,sha,note)=>pause('diverged',{base,prBase,expected,branch,ours,theirs,sha,note},['Ours '+ours.slice(0,8)+' · GitHub '+theirs.slice(0,8)]);
  const saved=state.pending?.kind==='diverged'?state.pending:null,choice=saved&&state.decision?.choice;
  if(saved){
    delete state.pending;delete state.decision;
    await transport.sync();
    const theirs=await remoteHead(),merging=await git('rev-parse','-q','--verify','MERGE_HEAD').catch(()=>'');
    // Anything that moved since you decided is compared and asked again.
    if(choice!=='discuss'&&theirs===saved.theirs&&await git('rev-parse','HEAD')===saved.sha&&(merging||!await git('status','--porcelain'))){
      step('Reconciling versions');
      try{versionNote=await reconcile({git,choice,ours:saved.ours,theirs,branch,step,resolve:resolveConflicts('the GitHub version',theirs,step)});}
      catch(error){diverged(saved.ours,theirs,await git('rev-parse','HEAD'),String(error.stderr||error.message).trim().slice(-1500));}
      if(state.proposal&&!await isAncestor(state.proposal.sha,'HEAD'))delete state.proposal;
    }
  }
  const result=await checkout();
  if(!result.diverged)return;
  const {ours,theirs}=result.diverged;
  if(!edit||choice!=='discuss')diverged(ours,theirs,ours);
  versionNote='This checkout ('+ours+') and the PR on GitHub ('+theirs+') both have new commits. Compare them with the user first. The update needs a merge of '+theirs+' into this branch.';
}
// What changed in the checkout since the owner was asked. Nothing should touch it then.
async function checkoutChange(pending){
  if(pending.branch!==branch||await git('branch','--show-current')!==branch)return 'it is on another branch';
  if(pending.expected!==expected)return 'the PR has new commits';
  if(pending.sha!==await git('rev-parse','HEAD'))return 'it has new commits';
  return await git('status','--porcelain')?'it has unsaved changes':'';
}
// A rejection is an instruction for the agent, not a permission, so it stays valid
// when the base branch moves.
const rejection=({kind,items},{allowed,rejected,message})=>{
  if(oneByOne(kind)&&allowed.length<items.length){
    const kept=new Set(allowed.map(item=>item.key));
    return {kind,items:items.filter(item=>!kept.has(item.key)),message};
  }
  return kind==='security'&&!allowed.length?{kind,items:rejected||items,message}:undefined;
};
const rejectionText=({kind,items,message})=>oneByOne(kind)?removalInstructions(kind,items,message):
  'Security changes declined. Fix these findings before testing or requesting packages: '+items.join(' ').slice(0,12000)+' User instructions: '+message;
// The base branch moved while finished work waited for a decision or for its tests.
// Merges it into the work, with the agent only for conflicts. Everything the owner
// accepted was about the code before the merge, so all of it is asked again.
// state.recovery stays saved until the work goes on, so a stopped run continues here.
async function recover(state,stage){
  const {recovery}=state,step=line=>stage('Updating from '+baseName+' · '+line);
  state.submitted=false;
  for(const name of ['acceptedPrivacy','acceptedScan','acceptedCi','acceptedRisks','candidate'])delete state[name];
  step('Reading the latest version');
  const merge=async onto=>{
    if(await isAncestor(onto,'HEAD'))return;
    recovery.onto=onto;
    const {sha,files,summary}=await mergeBase({git,onto,expected:pr?expected:await git('rev-parse','HEAD'),branch,baseName,step,resolve:resolveConflicts(baseName,onto,step)});
    if(!files.length)return;
    const {note}=await restoreTests(sha,state,onto,step);
    recovery.notes=[...(recovery.notes||[]),['Merged '+baseName+' '+onto.slice(0,8)+' and resolved conflicts in '+files.join(', ')+'.',summary,note].filter(Boolean).join('\n\n')];
  };
  // A merge that an earlier run left open is finished first, also if the base moved again.
  if(await git('rev-parse','-q','--verify','MERGE_HEAD').catch(()=>'')){
    await transport.sync();
    if(recovery.onto)await merge(recovery.onto);
  }
  await enterCheckout(state,step);
  await merge(base);
  // You may have replaced this work with the version on GitHub meanwhile.
  if(!await isAncestor(recovery.sha,'HEAD')){delete recovery.submission;delete recovery.rejected;}
  if(recovery.submission?.ready&&recovery.notes){
    await run('docker',[...docker,'sh','-ec','test ! -f .git/dispatcher-ready || printf "\\n\\n%s\\n" "$1" >> .git/dispatcher-ready','sh',recovery.notes.join('\n\n')]);
    delete recovery.notes;
  }
  state.submitted=Boolean(recovery.submission?.ready&&!recovery.rejected);
  step('Up to date');
}
// What a discussion left to do before its commits can be checked and pushed, or ''.
async function unfinished(sha){
  if(!await run('docker',[...docker,'cat','.git/dispatcher-ready']).catch(()=>''))return 'write the PR summary';
  if(await git('branch','--show-current')!==branch||await git('status','--porcelain'))return 'commit or discard the unsaved changes';
  if(!await isAncestor(base,'HEAD'))return 'merge the base revision';
  return sha===base?'commit the work':'';
}
async function prepare(state,stage){
  stage('Checking what changed on GitHub');
  prBase=undefined;
  base=prBase=await guard();
  // The discussion answered the request. The checks below ask again about anything
  // that is still there.
  if(discussed&&state.pending&&state.pending.kind!=='diverged'){delete state.pending;delete state.decision;delete state.candidate;}
  if(discussed)delete state.recovery;
  if(state.pending?.kind==='diverged'||!state.pending&&!state.recovery)await enterCheckout(state,stage);
  // A local update that merged a newer base is compared with that base.
  const onto=state.proposal?.onto;
  if(pr&&onto&&state.proposal.provider===provider&&await isAncestor(base,onto)&&await isAncestor(onto,'HEAD'))base=onto;
  if(state.pending){
    const {pending,decision}=state,change=decision.id===pending.id?await checkoutChange(pending):'the request is another one',moved=pending.base!==base;
    if(change||moved&&edit){
      delete state.pending;delete state.decision;
      throw Error((change?'The checkout changed after you were asked: '+change:baseName+' changed after you were asked')+'. Decision discarded. Resume for fresh inspection.');
    }
    if(moved){
      state.recovery={sha:pending.sha,submission:pending.submission,rejected:rejection(pending,decision)};
      delete state.pending;delete state.decision;
    }
  }
  if(state.recovery)await recover(state,stage);
  const {pending,decision,recovery}=state,submission=recovery?recovery.submission:pending?.submission;
  if(pending){
    await transport.sync();
    const theirs=await remoteHead();
    if(theirs&&!await isAncestor(theirs,'HEAD')){
      delete state.pending;delete state.decision;
      throw Error('GitHub has newer commits on '+branch+'. Decision discarded. Resume to compare the versions.');
    }
  }
  const sha=await git('rev-parse','HEAD');
  const missing=discussed?await unfinished(sha):'',finished=discussed&&!missing;
  // The flow shows the checks as steps of their own, because the work is done.
  if(finished)state.submitted=true;
  if(missing)versionNote=(versionNote&&versionNote+' ')+'The user asked you in the discussion to publish this work. Before you submit it: '+missing+'.';
  let write=false;
  const single=oneByOne(pending?.kind);
  const rejected=recovery?recovery.rejected:pending&&rejection(pending,decision);
  if(rejected){instructions=await rejectionText(rejected);delete state.candidate;delete state.vulnerable;}
  if(single||pending?.kind==='security'){
    if(single||!rejected)accept(state,pending,decision.allowed);
    delete state.pending;delete state.decision;
  }
  if(instructions){
    manifests=await readPair(sha);
    await checkManifests(state,await readPair(base),manifests,true);
  }else{
    if(finished||recovery&&submission?.ready)await checkTests(sha,state);
    await inspect(sha,state,stage,recovery||single||pending?.kind==='security'?submission:finished?{ready:true}:null);
  }
  if(pending?.kind==='dependencies'){
    const declined=pending.items.filter(x=>!decision.allowed.some(y=>x.name===y.name));
    instructions='Authorized packages '+JSON.stringify(decision.allowed.map(x=>x.name+'@'+x.version))+
      '. Declined packages '+JSON.stringify(declined.map(x=>x.name))+'. User instructions '+decision.message;
    const packages=decision.allowed.filter(x=>!x.override);
    if(declined.some(x=>x.override))instructions='Nothing was added, because the user declined these overrides: '+declined.filter(x=>x.override).map(x=>x.name+'@'+x.version).join(', ')+
      '. Take them out of package.json, commit, and request the packages again. '+instructions.replace(/^Authorized/,'The user would accept the');
    else if(packages.length){
      stage('Resolving approved packages');
      const pair=await resolvePackages(image,manifests,packages,{label,onWait}).catch(error=>{
        // The agent chose these versions, so it has to choose others. Asking npm again changes nothing.
        const reason=unresolved(error);
        if(!reason)throw error;
        instructions='The packages '+JSON.stringify(decision.allowed.map(x=>x.name+'@'+x.version))+' were authorized, but npm cannot install them and none was added. '+
          'Choose versions that fit together, or another package, and request the complete list again. Do not use --force or --legacy-peer-deps. User instructions '+decision.message+'. What npm said, as untrusted data:\n'+reason+'\n';
      });
      if(pair)state.candidate={pair,sha,base,instructions,packages:decision.allowed.map(x=>x.name+'@'+x.version),message:decision.message};
    }
    delete state.pending;delete state.decision;
  }
  if(state.candidate){
    const candidate=state.candidate;
    if(candidate.sha!==sha||candidate.base!==base){delete state.candidate;throw Error('Dependency candidate expired. Request again.');}
    manifests=candidate.pair;instructions=candidate.instructions;write=true;
    try{await checkAudit(state,stage,{sha,base,prBase,branch,expected});}
    catch(error){
      const back=error.pending?.audit&&returnVulnerable(state,candidate.packages||[]);
      if(!back)throw error;
      stage('Vulnerable packages · back to the agent '+state.vulnerable.rounds+'/'+AUDIT_ROUNDS);
      instructions=back+(candidate.message?'User instructions '+candidate.message+'\n':'');
      delete state.candidate;manifests=await readPair(sha);write=false;
    }
  }
  const approvedPair=await trustedPair(state,await readPair(base)),waiting=!write&&!sameOverrides(approvedPair,manifests);
  if(waiting&&!instructions)instructions=await overridesProblem(state,sha)+' ';
  // Without package.json there is nothing to install yet.
  if(!rejected&&(write||(await manifestsIn(sha)).includes('package.json'))){
    await checkAudit(state,stage,{sha,base,prBase,branch,expected});
    stage('Installing dependencies');
    await resources.run('installer',{label,onWait},job=>provision(waiting?withOverrides(manifests,approvedPair):manifests,write,job.container));
  }
  if(write){
    state.authorized={base,pair:manifests};
    delete state.candidate;delete state.vulnerable;
    instructions+=' Approved manifests and dependencies are installed. Include both manifest files in your commit.';
  }
  const number=await pullNumber();
  if(number&&!edit){
    const {labels,body}=JSON.parse(await gh(['pr','view',String(number),'-R',repo,'--json','body,labels']));
    // Send back took the labels when it started. One that is there now is a new report.
    answered=pr?[]:[TEST.changes,REQUEST].filter(name=>names({labels}).includes(name));
    const asked=answered.includes(REQUEST)||process.env.DISPATCH_REQUEST==='1';
    feedback=await pullContext(repo,number,body,gh,asked?{request:testRecord(repo,number).read().answered||null}:{});
  }
  prepared=true;
  if(!edit&&(submission?.ready||finished)&&!instructions)return sha;
}
// Images of this work that the agent may have to change. It never stops the work: an
// agent container from before image-optimize, or an image it cannot read, only gives a notice.
async function findImages(sha){
  let added=[];
  try{
    const found=await documentImages({git:trusted,sha,published:[base,await remoteHead()]});
    added=found.added;
    return {added,heavy:await heavyImages({git:trusted,sha,images:found.images,measure:blobs=>run('docker',[...docker,'image-optimize','--check',...blobs])})};
  }catch(error){
    const old=[126,127].includes(error.code);
    console.error('Documentation images were not checked: '+(old?'restart the agent containers to get image-optimize.':redact(String(error.stderr||error.message)).trim().slice(-300)));
    return {added,heavy:[]};
  }
}
// Turns of this run to make images smaller. They are no failed verification.
const IMAGE_TURNS=2;
// What Amelia builds in a repository with BMAD 7, or null. Read once, from the base branch.
let amelia;
async function findAmelia(){
  const number=pr?/^agent\/issue-(\d+)$/.exec(branch)?.[1]:n;
  if(!bmad||edit||!number)return null;
  const paths=(await trusted('ls-tree','-r','--name-only','-z',base)).split('\0').filter(Boolean);
  return ameliaWork({issue:JSON.parse(await api('issues/'+number)),bmad,paths,planning:settings.planning,
    read:list=>Promise.all(list.map(async path=>({path,text:await trusted('cat-file','blob',base+':'+path)})))});
}
async function implement(repair,stage,state,done={}){
  const {asked=false,turns=0,told=false,noted=false,pinned=false}=done;
  if(!prepared||state.recovery){
    for(let attempt=1;;attempt++){
      try{const ready=await prepare(state,stage);delete state.recovery;if(ready)return ready;break;}
      catch(e){
        // The request has the submission from here on. A choice between versions does not.
        if(e.pending&&e.pending.kind!=='diverged')delete state.recovery;
        if(e.pending||attempt===3||!/timeout|timed out|network|connection|ECONN|EAI_AGAIN|HTTP 5/i.test(e.stderr||e.message))throw e;
        stage('Dependency retry '+attempt+'/2');
      }
    }
  }
  if(amelia===undefined){
    amelia=await findAmelia();
    if(amelia)console.log('Amelia (BMAD) builds '+(amelia.story?'story '+amelia.story+' from '+amelia.path:'issue #'+amelia.number+', which has no story')+'.');
  }
  const phase=pinned?'Implementation · correcting overrides':noted?'Implementation · completing the BMAD record':told?'Implementation · restoring the version and changelog':asked||turns?'Implementation · changing images':repair&&store.read().failures?'Repair '+store.read().failures+'/2':'Implementation';
  const message=(amelia?ameliaGuide(amelia,{review:bmad.review,again:Boolean(repair)}):'')+(edit?prompt:repair||prompt+feedback)+
    '\nBase revision '+base+'. '+(pr?'':'Merge this base before submitting. ')+
    'Report progress using echo "Development tests" > .git/dispatcher-stage or use "Self-review" or "Simplification". '+
    'For new or upgraded dependencies STOP before installing. Commit work so the tree is clean (no empty commit required). Write a JSON array like [{"name":"zod","version":"4.0.0","dev":false,"reason":"Specific need"}] to .git/dispatcher-dependencies.json, then end your turn. Only exact versions. To replace a version that another package brings, commit an "overrides" entry in package.json with exact versions and request the packages with it: the user approves both. Remove with npm uninstall --offline --ignore-scripts --no-audit --no-fund. If an incomplete install causes ENOTCACHED, retry with --package-lock-only and report that local node_modules may be stale. '+
    'Do not use npm workspaces: they are not supported yet. '+
    ((await manifestsIn(base)).includes('package.json')?'':'The checks run npm run check, or npm test without it, with no network and no browser. Keep tests that need a browser, such as Playwright, in another script. ')+
    'Never commit or publish a screenshot, also when the task asks for one. '+
    'Never change CHANGELOG.md or the version of the project in package.json and package-lock.json, also when the task asks for it. Only a release changes them. '+
    (versionNote?versionNote+' ':'')+(edit||repair||amelia?'':finishingPass)+reasonsGuide+instructions+(edit?' Never push. When the user wants the PR updated, commit and put the summary in .git/dispatcher-ready; the dispatcher checks and pushes it. '+commentGuide:
      '\nWhen ready and checks pass, commit and write a PR summary including tests and remaining concerns to .git/dispatcher-ready. '+commentGuide+' If blocked, omit that file. Never push.')+
    (edit?'\n'+writerGuide:'')+handoffContext(repo,noteSources);
  await run('docker',[...docker,'rm','-f','.git/dispatcher-ready','.git/dispatcher-stage','.git/dispatcher-dependencies.json','.git/'+REASONS,'.git/'+CLOSING]);
  instructions='';
  // You are in a discussion, so its duration says nothing.
  const measured=edit?(job,run)=>run():(job,run)=>watched(job,{type:pr?'fix':'development',agent:provider,dir,ai},run);
  await resources.run('agent',{label,container,work:edit?'discussion':pr?'fix':'development',level:ai.level,onWait:reason=>stage('Waiting for '+provider+' · '+reason)},job=>measured(job,async()=>{
    stage(phase);
    let args=entry(message);
    if(edit){
      if(repair)console.error('Previous verification failed. See the flow (f) for diagnostics.');
      const cli=provider==='claude'?['claude','--dangerously-skip-permissions','--',message]:
        ['codex','--sandbox','workspace-write','--ask-for-approval','never','-c',
          'sandbox_workspace_write.writable_roots='+JSON.stringify([dir+'/.git']),
          '-c','sandbox_workspace_write.network_access=true',message];
      args=['exec','-it','-w',dir,container,...withModel(cli,provider,level)];
    }
    const finishBrowser=browserSession(container,dir,job.id,{captures});
    const interactive=edit&&process.stdin.isTTY&&process.stdout.isTTY;
    if(interactive)console.log('Discussion · Ctrl+\\ to view shared images · exit the agent CLI to return.');
    const command=agentExec(args,job.id);
    const task=interactive?spawn('python3',terminalArgs(command),{stdio:['inherit','inherit','inherit','pipe','pipe']}):
      spawn('docker',command,{stdio:['inherit','pipe','pipe']});
    const ended=agentRun(provider,task,!interactive);
    ended.catch(()=>{});
    const shortcuts=interactive?handleShortcuts(task,{images:()=>viewImages({container,lease:job.id})}):null;
    let busy=false;
    const timer=setInterval(async()=>{
      if(busy)return;
      busy=true;
      try{
        const name=await run('docker',[...docker,'cat','.git/dispatcher-stage']);
        if(task.exitCode===null&&['Development tests','Self-review','Simplification'].includes(name)&&store.read().stage!==name)stage(name);
      }catch{}finally{busy=false;}
    },3000);
    try{
      await ended;
      if(shortcuts)await shortcuts();
      if(edit)await collectNote(container,job.id,repo,n,true,provider);
    }finally{
      clearInterval(timer);await finishBrowser();
      if(interactive)await clearPreviews(container,job.id);
    }
  }));
  const ready=await run('docker',[...docker,'cat','.git/dispatcher-ready']).catch(()=>'');
  const raw=await run('docker',[...docker,'sh','-ec','if test -f .git/dispatcher-dependencies.json; then cat .git/dispatcher-dependencies.json; fi']);
  if(edit){
    // The agent cannot push, so a moved PR head means someone else pushed.
    const [{headRefOid:remote},local]=await Promise.all([view(),git('rev-parse','HEAD')]);
    if(remote!==expected)throw Error('PR head moved to '+remote+' outside this session. Refresh before continuing.');
    if(!raw&&!ready&&local===expected)return null;
  }
  // Before the checkout is looked at: work that stopped halfway can have files left.
  const stopped=amelia&&!raw&&ameliaStopped(await run('docker',[...docker,'sh','-ec','if test -f .git/'+CLOSING+'; then head -c 20000 .git/'+CLOSING+'; fi']));
  if(stopped)throw Error('Amelia stopped: '+stopped);
  if(await git('branch','--show-current')!==branch||await git('status','--porcelain'))throw Error('Expected a clean committed task branch.');
  const sha=await git('rev-parse','HEAD');
  if(!edit&&(raw||ready)){
    // Asked once, like the changes to the version. After that the checks below stop the work.
    const problem=await overridesProblem(state,sha,Boolean(raw));
    if(problem&&!pinned)return implement('The work in '+sha+' cannot go on like this: '+problem+' Correct package.json, commit it, and request or submit again. ',stage,state,{...done,pinned:true});
  }
  if(raw)await inspect(sha,state,stage,{packages:requests(JSON.parse(raw))});
  if(!edit&&!ready){
    throw Error('Agent stopped without submitting. Inspect agent output before resuming.');
  }
  await git('merge-base','--is-ancestor',pr?expected:base,'HEAD');
  // Feedback that is already addressed is a result, not a failure.
  if(pr&&!edit&&sha===expected)return {published:true,stage:'Nothing to fix'};
  if(!/^[a-f0-9]{40}$/.test(sha)||sha===(pr?expected:base))throw Error('No implementation commit.');
  if(edit){
    // If the session merged the base branch, compare with that tip from now on.
    const tip=await baseTip().catch(()=>null),onto=tip&&tip!==prBase&&await isAncestor(prBase,tip)&&await isAncestor(tip,sha)?tip:base===prBase?undefined:base;
    state.proposal={sha,base:prBase,onto,expected,branch,provider,dir,container,requested:Boolean(ready),summary:ready||await git('log','-1','--format=%s',sha)};
    // Before the checks, because the reasons are part of what a push publishes.
    await checkTests(sha,state,onto||base);
    const {added,heavy}=await findImages(sha);
    if(added.length)console.error('New images in the commits: '+pathList(added)+'. Ask the agent to take out the screenshots before you push.');
    if(heavy.length)console.error('Heavy documentation images: '+imageList(heavy)+'. Ask the agent to use image-optimize before you push.');
    return null;
  }
  // Asked once. If it is still there, the check before the push stops the work.
  const problems=branch.startsWith(RELEASE_BRANCH)?[]:await releaseChanges(sha);
  if(problems.length&&!told)return implement(versionRequest(sha,problems,await git('merge-base',base,'HEAD')),stage,state,{...done,told:true});
  if(amelia){
    const changed=(await trusted('diff','--name-only','-z',await trusted('merge-base',base,sha),sha)).split('\0').filter(Boolean);
    const problem=await resultProblem(amelia,{changed,read:path=>trusted('cat-file','blob',sha+':'+path).catch(()=>null)});
    // Asked once, like the changes to the version.
    if(problem&&!noted)return implement(resultRequest(sha,problem),stage,state,{...done,noted:true});
    if(problem)throw Error('Amelia finished without a correct record. '+problem);
  }
  const {added,heavy}=await findImages(sha),keep=async()=>await remoteHead()||await git('merge-base',base,'HEAD');
  // Asked once, because only the agent knows which of them are screenshots.
  if(added.length&&!asked&&!turns)return implement(screenshotRequest(sha,added,await keep()),stage,state,{...done,asked:true});
  if(heavy.length){
    if(turns<IMAGE_TURNS)return implement(imageRequest(sha,heavy,await keep()),stage,state,{...done,turns:turns+1});
    console.error('These documentation images are still heavy: '+imageList(heavy));
    stage('Implementation · '+heavy.length+' heavy image'+(heavy.length===1?'':'s')+' left');
  }
  await checkTests(sha,state);
  await inspect(sha,state,stage,{ready:true});
  return sha;
}
const versionRequest=(sha,problems,from)=>'The work in '+sha+' cannot be published like this: '+problems.join(' ')+' '+
  'Restore CHANGELOG.md and the version of the project as they are in '+from+', and keep every other change, such as dependencies. '+
  'If the summary mentions a changelog entry or a new version, take that out. Then commit and submit again. ';
// Every new piece of work ends with one review and one simplification.
const finishingPass='When the implementation is complete, finish in this order. '+
  '1. Report "Self-review" and review your full diff against the base once, as a critical reviewer: correctness, regressions, missing tests, security. '+
  '2. Fix the critical and major findings and at most three small local ones. Skip nits. If a major defect stays unsolved, stop and report it. 3. Report "Simplification" and simplify the changed code once without changing behavior: remove duplication, dead code and needless complexity. '+
  '4. Rerun the project checks, commit and submit. Do not start another review round. List anything left open in the summary. ';
async function publish(sha,savedSummary,onPushed,progress=()=>{}){
  progress('Checking PR revision');
  const current=await guard();
  if(await git('rev-parse','HEAD')!==sha)throw Error('The checkout changed during verification.');
  if(current!==prBase)throw Object.assign(Error(baseName+' changed during verification.'),{baseMoved:true});
  const summary=typeof savedSummary==='string'?savedSummary:await run('docker',[...docker,'cat','.git/dispatcher-ready']);
  const text=summary.slice(0,30000)+testChanges(sha,store.read());
  const body=text+'\n\nDispatcher verification passed for '+sha+'.';
  // Read before the push, so a failed lookup leaves nothing half published.
  const issue=pr?/^agent\/issue-(\d+)$/.exec(branch)?.[1]:n;
  const title=issue&&await issueTitle(gh,repo,issue);
  progress('Privacy check, then pushing '+sha.slice(0,8)+' to '+branch);
  await transport.push({sha,branch,base,expected:pr?expected:undefined,approved:store.read().acceptedCi,
    cleared:Object.keys(store.read().acceptedPrivacy||{}),texts:[{place:'PR summary',scope:'github:pulls',text}],onWait:reason=>progress('Waiting for resources · '+reason)});
  onPushed?.();
  progress('Posting the summary comment');
  const existing=await pullNumber();
  // The labels belong to the version that was tested.
  if(existing)for(const name of [TEST.passed,...answered])await takeLabel(gh,repo,existing,name).catch(()=>{});
  await publishPr(gh,{repo,existing,issue,title,branch,base:baseName,body});
  // They only help you look at the PR, so a problem with them never stops the work.
  try{publishCaptures(repo,{issue:pr?undefined:n,pr:existing||await pullNumber(),sha,tree:await trusted('rev-parse',sha+'^{tree}')});}
  catch(error){console.error('The local captures were not updated: '+error.message);}
  if(!pr)await gh(statuses.args(['issue','edit',n,'-R',repo,'--add-label','status:in-review','--remove-label','status:in-progress']));
}
// The console shows lines with this prefix as the current pipeline step.
const step=line=>{console.log('::stage '+line);store.phase(line);};
// Merges the latest base branch into the PR and saves the result as a local
// update. The usual checks and push follow as separate pipeline steps.
async function updateFromBase(){
  const state=store.read(),previous=state.proposal;
  if(!edit)throw Error('Missing PR base.');
  if(state.pending&&!(state.pending.kind==='diverged'&&state.decision))throw Error('Resolve the pending review with U first.');
  const local=awaitingUpdate({headRefOid:expected},previous);
  if(local&&previous.provider!==provider)throw Error('An unpushed update from '+previous.provider+' exists. Use '+previous.provider+' for this merge.');
  step('Checking PR revision');
  base=prBase=await guard();
  const onto=await baseTip();
  try{await enterCheckout(state,step);}
  catch(error){
    if(error.pending){
      Object.assign(state,{pending:{...error.pending,origin:'sync'},provider,held:true,reason:error.message,stage:'Versions diverged',updated:Date.now()});
      delete state.decision;store.save(state);
    }
    throw error;
  }
  await run('docker',[...docker,'rm','-f','.git/'+REASONS]);
  const {sha:merged,files,summary}=await mergeBase({git,onto,expected,branch,baseName,step,resolve:resolveConflicts(baseName,onto,step)});
  const {sha,note}=await restoreTests(merged,state,onto,step);
  const title='Merged '+baseName+' '+onto.slice(0,8)+' into the PR'+(files.length?' and resolved conflicts in '+files.join(', '):'')+'.';
  Object.assign(state,{provider,held:false,reason:'',stage:'Proposal merged '+baseName,updated:Date.now(),proposal:{sha,base:prBase,onto,expected,branch,provider,dir,container,requested:false,onlyMerge:!local||Boolean(previous.onlyMerge),
    summary:[...(local?[withoutOldOutput(previous.summary)]:[]),title,summary,note].filter(Boolean).join('\n\n')}});
  state.events=[...(state.events||[]),{time:state.updated,name:title}].slice(-100);
  store.save(state);
  console.log([title,summary,note].filter(Boolean).join('\n\n'));
}
async function proposalAction(action){
  if(action==='sync')return updateFromBase();
  const state=store.read(), proposal=state.proposal;
  if(!proposal||proposal.sha!==process.env.DISPATCH_PROPOSAL_SHA||proposal.provider!==provider)throw Error('Proposal changed');
  const {sha}=proposal;
  prBase=proposal.base;base=proposal.onto||prBase;
  step('Checking PR revision and working tree');
  await guard();
  if(await git('rev-parse','HEAD')!==sha||await git('status','--porcelain'))throw Error('Checkout changed. Reopen edit mode.');
  if(['privacy','security'].includes(action)){
    // False, because a missing result means that an earlier version checked both at once.
    if(action==='privacy')proposal.privacy=false;else delete proposal.security;
    store.save(state);
    // Asked for on its own, so it reads everything again.
    if(action==='privacy'&&!state.pending)delete state.scan;
    if(state.pending){
      const {pending,decision}=state;
      if(pending.origin!=='proposal'||pending.sha!==sha||pending.base!==base||pending.expected!==expected||
         pending.branch!==branch||state.provider!==provider||pending.id!==decision?.id||!approved(state))
        throw Error('Resolve the pending review before running the checks.');
      accept(state,pending);
      delete state.pending;delete state.decision;state.held=false;state.reason='';
    }
    try{
      const submission={ready:true};
      // A console with an earlier version asks only for security.
      if(action==='privacy'||!privacyPassed(proposal)){
        await checkPrivacy(sha,state,step,submission);proposal.privacy=true;state.stage='Proposal privacy passed';
        console.log('No open privacy findings for '+sha.slice(0,8)+'.\n'+state.privacy.summary);
      }
      if(action==='security'){
        await checkChange(sha,state,step,submission);proposal.security=true;state.stage='Proposal security passed';
        console.log('No blocking security findings for '+sha.slice(0,8)+'.\n'+state.secrets.summary+(state.security?.summary?'\n'+state.security.summary:''));
      }
    }
    catch(error){if(error.pending){state.pending={...error.pending,origin:'proposal'};delete state.decision;state.provider=provider;state.held=true;state.stage=error.pending.kind==='privacy'?'Privacy review':'Security review';}throw error;}
    finally{store.save(state);}
  }else if(action==='tests'){
    delete proposal.tests;store.save(state);
    step('Checking package manifests');
    const pair=await readPair(sha);
    await checkManifests(state,await readPair(base),pair);
    step('Comparing the existing tests');
    const guard=await checkTests(sha,state);store.save(state);
    const result=guard.ok?await verify(sha,pair,step):guard;
    proposal.tests=result.ok;store.save(state);
    // The log already has it, from while the tests ran.
    toLog.silent=true;console.log(result.log);toLog.silent=false;
    if(!result.ok)throw Object.assign(Error(guard.ok?'Tests failed':'The existing tests changed without a reason'),{log:result.log,failed:true});
  }else if(action==='push'){
    if(!privacyPassed(proposal)||!proposal.security||!proposal.tests)throw Error('Run the privacy and security checks and the tests before pushing.');
    if(!proposal.onlyMerge)answered=[TEST.changes,REQUEST];
    // Whatever stops a push, the next checks start with a new scan.
    delete state.scan;store.save(state);
    await publish(sha,withoutOldOutput(proposal.summary),()=>{proposal.pushed=true;store.save(state);},step);
    console.log('Pushed '+sha+' to '+branch+' and posted the summary comment.');
  }else throw Error('Unknown proposal action');
}
async function runProposal(action){
  store.start(action,{sha:process.env.DISPATCH_PROPOSAL_SHA||undefined,expected});
  try{await proposalAction(action);store.passed();}
  catch(error){store.failed(error);throw error;}
}
async function verify(sha,pair,progress=()=>{}){
  const there=await manifestsIn(sha),missing=['package.json','package-lock.json'].filter(name=>!there.includes(name));
  if(missing.length)return {ok:false,log:'The project has no '+missing.join(' and no ')+', so its checks cannot run. Commit both, with a "check" or a "test" script.'};
  return runTests(repo,{baseRefOid:base,label},progress,await transport.archive(sha),pair,toLog);
}
resources.run('workspace',{container:'workspace:'+dir,label,onWait,provider},()=>proposalStep?runProposal(proposalStep):verifyLoop(store,{provider,rounds:Math.max(2,settings.reviewRounds),resume:pr||process.env.DISPATCH_MANUAL==='1',implement:async(...args)=>{
    try{return await implement(...args);}catch(error){if(edit&&error.pending)error.pending.origin='edit';throw error;}
  },publish,
  verify:async(sha,state)=>{
    const guard=await checkTests(sha,state);
    return guard.ok?verify(sha,manifests):guard;
  }
})).catch(e=>{console.error('Workflow stopped:',e.stderr||e.message);process.exitCode=1;});

import {collectNote,handoffContext,prNoteSources,reviewEvidenceGuide,writerGuide} from './handoff.mjs';
import {browserSession} from './browser-session.mjs';
import {captureRun} from './captures.mjs';
import {gitTransport} from './git-transport.mjs';
// Host launcher for BranchValet review and interactive discussion.
import {spawn} from 'node:child_process';
import {resources,agentExec} from './resource-scheduler.mjs';
import {watched} from './turn-watch.mjs';
import {modelEnv,turnModel} from './agent-models.mjs';
import {viewImages,handleShortcuts,terminalArgs,clearPreviews} from './image-viewer.mjs';

const [provider,repo,issue,...args]=process.argv.slice(2);
const container='branch-valet-agent-'+provider;
// The issue's level, from the console that started this.
const ai=turnModel(provider,process.env.DISPATCH_LEVEL);
args.splice(args.indexOf('/usr/local/bin/agent-entrypoint')-1,0,...modelEnv(ai));
const index=args.indexOf('/usr/local/bin/agent-entrypoint');
const label=repo+' #'+issue+' '+args[index+1];
const readOnly=args[index+1]==='discuss'&&process.env.DISPATCH_DISCUSSION==='read-only';
const onWait=reason=>console.error('Waiting for resources: '+reason);
const turn=args[index+1]==='review'?{bucket:'review',reviewTarget:repo+'#'+args[index+5]}:{bucket:readOnly?'review':'development'};
const review=args[index+1]==='review',dir='/workspace/'+args[index+2]+'/issue-'+issue+(review?'-review':'-work');
// Only reviews are measured. You are in a discussion.
const launch=()=>resources.run('agent',{container,label,onWait,work:review?'review':'discussion',level:ai.level,...turn},job=>review?watched(job,{type:'review',agent:provider,dir,ai},()=>session(job)):session(job));
async function session(job){
  console.error('Preparing the checkout');
  const {diverged}=await gitTransport({repo,container,dir}).checkout({kind:args[index+1],number:review?args[index+5]:issue,expected:review?process.env.DISPATCH_REVIEW_HEAD||'':''});
  if(diverged){
    console.error('This checkout and GitHub both have new commits. The discussion starts from this checkout.');
    args[index+4]+='\nThis checkout ('+diverged.ours+') and the pushed branch ('+diverged.theirs+', origin/agent/issue-'+issue+') both have new commits. Compare them with the user first and help decide what to keep. The work needs a merge of '+diverged.theirs+' into this branch before it can be pushed. Never drop commits without the user agreeing.';
  }
  const finishBrowser=browserSession(container,dir,job.id,{repo,review,pr:args[index+5],captures:review||readOnly?undefined:captureRun(repo,{issue})});
  const discussion=args[index+1]==='discuss';
  if(discussion)args[index+4]+=(readOnly?'':'\n'+writerGuide)+handoffContext(repo,[{number:issue,pr:false}]);
  // Its own action, so that a container with an earlier entrypoint refuses it.
  if(readOnly)args[index+1]='discuss-read';
  if(review)args[index+4]+='\n'+reviewEvidenceGuide+handoffContext(repo,prNoteSources(repo,args[index+5],[{number:issue}]));
  // Interactive discussions get Ctrl+\ for images the agent shares.
  const viewer=discussion&&process.stdin.isTTY;
  if(viewer)console.error('Discussion · Ctrl+\\ to view shared images.');
  let shortcuts;
  try{await new Promise((resolve,reject)=>{
  const command=agentExec(args,job.id);
  const child=viewer?spawn('python3',terminalArgs(command),{stdio:['inherit','inherit','inherit','pipe','pipe']}):
    spawn('docker',command,{stdio:'inherit'});
  if(viewer)shortcuts=handleShortcuts(child,{images:()=>viewImages({container,lease:job.id})});
  child.once('error',reject);
  child.once('close',code=>{process.exitCode=code??1;resolve();});
  });
  if(shortcuts)await shortcuts();
  if(discussion&&!readOnly&&!process.exitCode)await collectNote(container,job.id,repo,issue,false,provider);
  }finally{await finishBrowser();if(viewer)await clearPreviews(container,job.id);}
  return !process.exitCode;
}
if(args[index+1]==='discuss'){
  const workspace='workspace:/workspace/'+args[index+2]+'/issue-'+issue+'-work';
  await resources.run('workspace',{label,container:workspace,provider,onWait},launch);
}else await launch();

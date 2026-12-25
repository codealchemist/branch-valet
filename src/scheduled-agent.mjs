import {collectNote,handoffContext,prNoteSources,reviewEvidenceGuide,writerGuide} from './handoff.mjs';
import {browserSession} from './browser-session.mjs';
import {gitTransport} from './git-transport.mjs';
// Host launcher for BranchValet review and interactive discussion.
import {spawn} from 'node:child_process';
import {resources,agentExec} from './resource-scheduler.mjs';
import {viewImages,handleShortcuts,terminalArgs,clearPreviews} from './image-viewer.mjs';

const [provider,repo,issue,...args]=process.argv.slice(2);
const container='branch-valet-agent-'+provider;
const index=args.indexOf('/usr/local/bin/agent-entrypoint');
const label=repo+' #'+issue+' '+args[index+1];
const onWait=reason=>console.error('Waiting for resources: '+reason);
const turn=args[index+1]==='review'?{bucket:'review',reviewTarget:repo+'#'+args[index+5]}:{bucket:'development'};
const launch=()=>resources.run('agent',{container,label,onWait,...turn},async job=>{
  const dir='/workspace/'+args[index+2]+'/issue-'+issue+(args[index+1]==='review'?'-review':'-work');
  const review=args[index+1]==='review';
  console.error('Preparing the checkout');
  const {diverged}=await gitTransport({repo,container,dir}).checkout({kind:args[index+1],number:review?args[index+5]:issue,expected:review?process.env.DISPATCH_REVIEW_HEAD||'':''});
  if(diverged){
    console.error('This checkout and GitHub both have new commits. The discussion starts from this checkout.');
    args[index+4]+='\nThis checkout ('+diverged.ours+') and the pushed branch ('+diverged.theirs+', origin/agent/issue-'+issue+') both have new commits. Compare them with the user first and help decide what to keep. The work needs a merge of '+diverged.theirs+' into this branch before it can be pushed. Never drop commits without the user agreeing.';
  }
  const finishBrowser=browserSession(container,dir,job.id,{repo,review,pr:args[index+5]});
  const discussion=args[index+1]==='discuss';
  if(discussion)args[index+4]+='\n'+writerGuide+handoffContext(repo,[{number:issue,pr:false}]);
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
  if(discussion&&!process.exitCode)await collectNote(container,job.id,repo,issue,false,provider);
  }finally{await finishBrowser();if(viewer)await clearPreviews(container,job.id);}
});
if(args[index+1]==='discuss'){
  const workspace='workspace:/workspace/'+args[index+2]+'/issue-'+issue+'-work';
  await resources.run('workspace',{label,container:workspace,provider,onWait},launch);
}else await launch();

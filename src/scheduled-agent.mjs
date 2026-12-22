import {collectNote,handoffContext,prNoteSources,reviewEvidenceGuide,writerGuide} from './handoff.mjs';
import {browserSession} from './browser-session.mjs';
// Host launcher for Issue Dispatcher review and interactive discussion.
import {spawn} from 'node:child_process';
import {resources,agentExec} from './resource-scheduler.mjs';

const [provider,repo,issue,...args]=process.argv.slice(2);
const container='issue-dispatcher-agent-'+provider;
const label=repo+' #'+issue+' '+args[args.indexOf('/usr/local/bin/agent-entrypoint')+1];
const onWait=reason=>console.error('Waiting for resources: '+reason);
const launch=()=>resources.run('agent',{container,label,onWait},async job=>{
  const dir='/workspace/'+args[index+2]+'/issue-'+issue+(args[index+1]==='review'?'-review':'-work');
  const finishBrowser=browserSession(container,dir,job.id,{repo,review:args[index+1]==='review',pr:args[index+5]});
  const discussion=args[index+1]==='discuss';
  if(discussion)args[index+4]+='\n'+writerGuide+handoffContext(repo,[{number:issue,pr:false}]);
  if(args[index+1]==='review')args[index+4]+='\n'+reviewEvidenceGuide+handoffContext(repo,prNoteSources(repo,args[index+5],[{number:issue}]));
  try{await new Promise((resolve,reject)=>{
  const child=spawn('docker',agentExec(args,job.id),{stdio:'inherit'});
  child.once('error',reject);
  child.once('close',code=>{process.exitCode=code??1;resolve();});
  });
  if(discussion&&!process.exitCode)await collectNote(container,job.id,repo,issue,false,provider);
  }finally{await finishBrowser();}
});
const index=args.indexOf('/usr/local/bin/agent-entrypoint');
if(args[index+1]==='discuss'){
  const workspace='workspace:/workspace/'+args[index+2]+'/issue-'+issue+'-work';
  await resources.run('workspace',{label,container:workspace,provider,onWait},launch);
}else await launch();

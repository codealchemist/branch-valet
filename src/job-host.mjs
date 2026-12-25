// Runs one background job and outlives the console that started it. The console
// gives it a folder, see background.mjs. The work is one of:
// {command, args}  a program. Its output goes to the log of the job.
// {flow}           the steps of a pull request's update, see push-pipeline.mjs.
import {spawn} from 'node:child_process';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {readFile,writeFile} from './background.mjs';
import {connectBlender} from './blender.mjs';
import {closeLog} from './job-logs.mjs';
import {diagnostic,prLog} from './pr-log.mjs';
import {ready} from './pr-runtime.mjs';
import {runSteps} from './push-pipeline.mjs';
import {alive} from './resource-registry.mjs';
import {stayAwake} from './stay-awake.mjs';
import {capture} from './task-output.mjs';

const folder=process.argv[2];
// Stopping the job signals its whole group. This process stays to save the end.
for(const signal of ['SIGTERM','SIGINT','SIGHUP'])process.on(signal,()=>{});
let status={pid:process.pid};
const save=change=>{status={...status,...change};writeFile(folder,'status',status);};
save({});
// Without a console, only this process keeps the computer awake for the job.
stayAwake().set(true);
const {repo,provider,logfile,keepLog}=readFile(folder,'job'),work=readFile(folder,'work');
rmSync(join(folder,'work.json'),{force:true});

// Renders of the agent reach Blender through the console, or through here without one.
setInterval(()=>{
  try{const owner=readFile(folder,'owner');if(owner&&!alive(owner))connectBlender(provider);}catch{}
},10000);

async function command({command,args}){
  const child=spawn(command,args,{stdio:['ignore','pipe','pipe']}),r={child,logfile};
  save({child:child.pid});
  const ended=new Promise(resolve=>{
    child.once('error',error=>{save({failedToStart:error.message});resolve({code:-1,signal:null});});
    child.once('close',(code,signal)=>resolve({code,signal}));
  });
  capture(r,error=>save({logError:error.message}),keepLog?closeLog:undefined);
  const end=await ended;
  await r.flushed;
  return end;
}
async function pipeline(flow){
  const log=prLog(repo);
  await runSteps(flow,{repo,ready,record:(...event)=>{try{log.record(...event);}catch{}},changed:()=>save({flow})});
  return {code:0,signal:null};
}
let end;
try{end=work.flow?await pipeline(work.flow):await command(work);}
catch(error){end={code:-1,signal:null,error:diagnostic(error.message)};}
save({...end,ended:Date.now()});
process.exit(0);

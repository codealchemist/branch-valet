// Agent work that goes on after the console closes. Each job runs under its own
// process, job-host.mjs, and has a folder that a console opened later reads: what
// the job is, how far it got and how it ended. One console at a time follows a job
// and does what comes after it, such as posting a review.
import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {isConsole} from './open-consoles.mjs';
import {alive,locked} from './resource-registry.mjs';

const exec=promisify(execFile);
const host=fileURLToPath(new URL('./job-host.mjs',import.meta.url));
const root=()=>join(process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet'),'background');
const ID=/^[0-9a-f-]{36}$/;

export function readFile(folder,name){
  try{return JSON.parse(readFileSync(join(folder,name+'.json'),'utf8'));}
  catch(error){if(error.code==='ENOENT')return undefined;throw error;}
}
export function writeFile(folder,name,data){
  const temp=join(folder,name+'.'+process.pid+'.tmp');
  writeFileSync(temp,JSON.stringify(data),{mode:0o600});renameSync(temp,join(folder,name+'.json'));
}

// started, number, provider and the rest of job, with pid and:
// ended    resolves to {code, signal, lost}. lost: its process died without saying how.
// watch    calls run(status) now and whenever the job reports progress.
// close    forgets the job, once everything that follows it is done.
function follow(folder,job,pid,{every=300,starting=false}={}){
  let last='',watcher=()=>{},finish;
  const status=()=>readFile(folder,'status')||{};
  const ended=new Promise(resolve=>{finish=resolve;});
  function check(){
    // Before reading, because the process writes how it ended and then exits.
    const running=pid&&alive(pid),now=status(),text=JSON.stringify(now);
    // Its process was only just starting when the console closed.
    if(starting&&!now.ended){if(now.pid){pid=now.pid;starting=false;}else if(Date.now()-job.started<15000)return;}
    if(text!==last){last=text;watcher(now);}
    if(!now.ended&&running)return;
    clearInterval(timer);
    finish(now.ended?{code:now.code,signal:now.signal}:{code:null,signal:null,lost:true});
  }
  const timer=setInterval(()=>{try{check();}catch{}},every);
  return {...job,get pid(){return pid??(starting?status().pid:undefined);},ended,status,
    watch(run){watcher=run;const now=status();last=JSON.stringify(now);run(now);},
    stopping:()=>{if(existsSync(folder))writeFile(folder,'stopping',true);},stopped:readFile(folder,'stopping')===true,
    close(){clearInterval(timer);rmSync(folder,{recursive:true,force:true});}};
}

// job: {repo, on, number, kind, provider, logfile, ...what a later console needs}.
// work: {command, args} or {flow}, see job-host.mjs.
export function startJob(job,work,{cwd,env=process.env}={}){
  const id=randomUUID(),folder=join(root(),id);
  mkdirSync(folder,{recursive:true,mode:0o700});
  try{
    const saved={...job,id,started:job.started||Date.now()};
    writeFile(folder,'owner',process.pid);writeFile(folder,'work',work);writeFile(folder,'job',saved);
    // Its own session, so that closing the terminal does not reach it.
    const child=spawn(process.execPath,[host,folder],{cwd,env,detached:true,stdio:'ignore'});
    child.on('error',()=>{});child.unref();
    return follow(folder,saved,child.pid);
  }catch(error){rmSync(folder,{recursive:true,force:true});throw error;}
}

const folders=()=>{try{return readdirSync(root()).filter(name=>ID.test(name)).map(name=>join(root(),name));}catch(error){if(error.code==='ENOENT')return [];throw error;}};
function saved(repo){
  return folders().flatMap(folder=>{
    try{const job=readFile(folder,'job');return job&&(!repo||job.repo===repo)?[{folder,job,owner:readFile(folder,'owner')}]:[];}catch{return [];}
  });
}
// Jobs that this console does not follow: another one does, or nobody yet.
export const otherJobs=repo=>saved(repo).filter(({owner})=>owner!==process.pid).map(({job})=>job);

// Jobs that still run, whichever console follows them.
// Without a repository, those of all of them. status is what the job last reported.
export const activeWork=repo=>saved(repo).flatMap(({folder,job})=>{
  const status=readFile(folder,'status');
  return (status?!status.ended&&alive(status.pid):Date.now()-job.started<15000)?[{job,status}]:[];
});
export const activeJobs=repo=>activeWork(repo).map(({job})=>job);

// A process number can belong to another program after a restart.
async function isHost(pid,folder){
  if(!pid||!alive(pid))return false;
  try{return (await exec('ps',['-ww','-p',String(pid),'-o','args='],{timeout:5000})).stdout.includes(folder);}
  catch(error){return error.code!==1;}
}
// The jobs of consoles that closed. Each one goes to a single console.
export async function adoptJobs(repo,{running=isConsole}={}){
  const mine=[];
  // A console that ended while it was starting a job leaves only a part of it.
  for(const folder of folders())try{if(!existsSync(join(folder,'job.json'))&&Date.now()-statSync(folder).mtimeMs>3600000)rmSync(folder,{recursive:true,force:true});}catch{}
  for(const {folder,job,owner} of saved(repo)){
    if(owner===process.pid||owner&&alive(owner)&&await running(owner))continue;
    const taken=await locked(root(),()=>{
      if(!existsSync(folder)||readFile(folder,'owner')!==owner)return false;
      writeFile(folder,'owner',process.pid);return true;
    },'Background jobs are busy');
    if(!taken)continue;
    const now=readFile(folder,'status');
    mine.push(follow(folder,job,now&&await isHost(now.pid,folder)?now.pid:undefined,{starting:!now}));
  }
  return mine;
}

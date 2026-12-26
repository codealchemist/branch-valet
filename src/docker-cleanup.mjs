#!/usr/bin/env node
// Closes the temporary Docker resources that BranchValet creates: test browsers, live
// tests, scanners and the volumes of test runs. Whatever stays open because Docker did
// not answer, or because its process was killed, is removed by a later sweep.
//
// Each resource has a lease: a file with the process that uses it, written before the
// resource exists and deleted when its work ends. The labels say which lease and which
// state folder a resource belongs to. Without those labels nothing is ever removed.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {alive,registry} from './resource-registry.mjs';
import {forget,replaced} from './tool-images.mjs';

const exec=promisify(execFile);
const docker=async(args,timeout=30000)=>(await exec('docker',args,{timeout,maxBuffer:8<<20})).stdout;
const LEASE='io.branch-valet.lease',STATE='io.branch-valet.state';
export const BROWSER_IMAGE='io.branch-valet.browser-image';
// Images that BranchValet builds, also under its old name, Issue Dispatcher. A new
// version leaves the previous one without a name.
const IMAGES=[...['branch-valet','issue-dispatcher'].flatMap(name=>['io.'+name+'.agent-source','io.'+name+'.proxy-source']),BROWSER_IMAGE];
const NAME=/^[\w-][\w.-]{0,99}$/;
const MINUTES=10;

const state=()=>process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet');
const folder=()=>join(state(),'leases');
// Another installation can share this Docker, and its leases are not visible from here.
const stateLabel=()=>STATE+'='+createHash('sha256').update(state()).digest('hex').slice(0,16);
const file=name=>join(folder(),name+'.json');
function lease(name){
  try{return JSON.parse(readFileSync(file(name),'utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
export const held=name=>lease(name)!==null;
export const release=name=>rmSync(file(name),{force:true});
// Returns the labels for everything created under this name.
export function hold(name){
  if(!NAME.test(name))throw Error('Invalid resource name');
  mkdirSync(folder(),{recursive:true,mode:0o700});
  const temp=file(name)+'.tmp';
  writeFileSync(temp,JSON.stringify({pid:process.pid}),{mode:0o600});renameSync(temp,file(name));
  return ['--label',LEASE+'='+name,'--label',stateLabel()];
}
// In doubt, a resource is in use.
export async function inUse(name){
  let pid;
  try{pid=lease(name)?.pid;}catch{return true;}
  if(!pid||!alive(pid))return false;
  // After a crash, another program can get the number of the old process.
  try{return /\.mjs\b/.test((await exec('ps',['-ww','-p',String(pid),'-o','args='],{timeout:5000})).stdout);}
  catch(error){return error.code!==1;}
}

// Only that all of them are already gone. Any other error means that something may be left.
const gone=error=>{
  const lines=String(error.stderr||'').split('\n').filter(line=>line.trim());
  return lines.length>0&&lines.every(line=>/No such (?:container|network|volume)|(?:network|volume) \S+ not found/i.test(line));
};
// Containers go first: they keep their network and volumes in use.
export async function discard({containers=[],networks=[],volumes=[]},{run=docker,pauses=[2000]}={}){
  const steps=[[['rm','-f'],containers],[['network','rm'],networks],[['volume','rm'],volumes]].filter(([,names])=>names.length);
  for(let attempt=0;;attempt++){
    try{
      for(const [command,names] of steps)
        await run([...command,...names]).catch(error=>{if(!gone(error))throw error;});
      return;
    }catch(error){if(attempt>=pauses.length)throw error;}
    await wait(pauses[attempt]);
  }
}
// The end of a lease. What could not be removed now has no owner, so a sweep removes it.
export async function finish(name,resources,options){
  try{await discard(resources,options);}catch{}
  finally{release(name);}
}

const KINDS={containers:['ps','-a'],networks:['network','ls'],volumes:['volume','ls']};
export async function abandoned({run=docker,uses=inUse}={}){
  const found=new Map();
  for(const [kind,command] of Object.entries(KINDS)){
    const output=await run([...command,'--filter','label='+stateLabel(),'--format',(kind==='containers'?'{{.Names}}':'{{.Name}}')+'|{{.Label "'+LEASE+'"}}']);
    for(const line of output.split('\n').filter(Boolean)){
      const [name,owner]=line.split('|');
      if(!NAME.test(name)||!NAME.test(owner||''))continue;
      if(!found.has(owner))found.set(owner,{containers:[],networks:[],volumes:[]});
      found.get(owner)[kind].push(name);
    }
  }
  for(const owner of [...found.keys()])if(await uses(owner))found.delete(owner);
  return found;
}
// Docker refuses to remove an image that a container uses, also a stopped one.
async function oldImages(run){
  const removed=[];
  for(const label of IMAGES){
    const ids=(await run(['image','ls','--filter','dangling=true','--filter','label='+label,'--format','{{.ID}}'])).split('\n').filter(Boolean);
    for(const id of new Set(ids))try{await run(['image','rm',id]);removed.push(id);}catch{}
  }
  // Downloaded tools that a newer version replaced.
  for(const image of replaced())
    try{await run(['image','rm',image]);removed.push(image);forget(image);}
    catch(error){if(/No such image/i.test(error.stderr||''))forget(image);}
  return removed;
}
// The build cache belongs to all projects on this Docker, and nothing says which part
// is whose. So only the excess goes, and only what no build used for days. Losing it
// makes a later build slower, never wrong. At most once a day, while no job runs.
const config=JSON.parse(readFileSync(new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url),'utf8')).buildCache;
export async function trimCache({run=docker,rule=config,force=false,now=Date.now(),busy=()=>registry().read().jobs.some(job=>alive(job.pid))}={}){
  if(!rule?.enabled||busy())return '';
  const stamp=join(state(),'build-cache-trimmed');
  try{if(!force&&now-statSync(stamp).mtimeMs<24*3600000)return '';}catch(error){if(error.code!=='ENOENT')throw error;}
  mkdirSync(state(),{recursive:true,mode:0o700});writeFileSync(stamp,'');
  const prune=limit=>run(['builder','prune','--force','--filter','until='+rule.keepDays*24+'h',limit,rule.keepGB+'GB'],300000);
  const output=await prune('--max-used-space').catch(error=>{
    // Its name in earlier versions of Docker.
    if(/unknown flag/.test(error.stderr||''))return prune('--keep-storage');
    throw error;
  });
  const freed=/^Total(?: reclaimed space)?:\s*(\S+)/m.exec(output)?.[1]||'';
  return /^0B?$/.test(freed)?'':freed;
}
export async function sweep({run=docker,uses=inUse,pauses,trim=trimCache,force}={}){
  const removed=[],left=[];
  for(const [name,resources] of await abandoned({run,uses})){
    try{await discard(resources,{run,pauses});release(name);removed.push(...Object.values(resources).flat());}
    catch{left.push(...Object.values(resources).flat());}
  }
  // Leases of processes that ended before they created anything.
  let files=[];
  try{files=readdirSync(folder());}catch(error){if(error.code!=='ENOENT')throw error;}
  const waiting=new Set(left);
  for(const name of files.map(entry=>/^(.+)\.json$/.exec(entry)?.[1]).filter(Boolean))
    if(!waiting.has(name)&&!await uses(name))release(name);
  const images=await oldImages(run);
  // Last: the space of an old image stays in this cache.
  return {removed,images,left,cache:await trim({run,force}).catch(()=>'')};
}
const count=(n,word)=>n+' '+word+(n===1?'':'s');
export const sweepText=({removed,images,left,cache})=>[
  removed.length?'Removed '+count(removed.length,'Docker resource')+' that nothing used.':'',
  images.length?'Removed '+count(images.length,'old image')+'.':'',
  cache?'Freed '+cache+' of old Docker build cache.':'',
  left.length?'Docker could not remove '+count(left.length,'unused resource')+' yet.':''].filter(Boolean).join(' ');

// Sweeps now and every few minutes while a console is open. Returns a function that
// sweeps again, for example after a merge.
export function keepClean(say,{run=sweep,minutes=MINUTES}={}){
  let busy=null,failing=false;
  const now=()=>busy||=run().then(result=>{
    const text=sweepText(result);
    if(text&&(result.removed.length||result.images.length||result.cache||!failing))say(text);
    failing=result.left.length>0;
  },error=>{
    // You can browse issues and PRs without Docker.
    const off=error.code==='ENOENT'||/Cannot connect|failed to connect|daemon running/i.test(error.stderr||'');
    if(!off&&!failing)say('Docker cleanup did not finish. It tries again in '+minutes+' minutes.');
    failing=!off;
  }).finally(()=>{busy=null;});
  void now();
  setInterval(now,minutes*60000).unref();
  return now;
}

// npm run cleanup, or npm run cleanup -- --list to only show what it would remove.
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    if(process.argv[2]==='--list')
      console.log([...(await abandoned()).values()].flatMap(resources=>Object.values(resources).flat()).join('\n')||'Nothing to remove.');
    else console.log(sweepText(await sweep({force:true}))||'Nothing to remove.');
  }catch(error){console.error('Docker cleanup failed: '+(error.stderr||error.message).trim());process.exitCode=1;}
}

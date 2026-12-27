// Which Issues consoles are open on this computer, also from other checkouts of
// BranchValet. Two on one repository could start the same issue.
import {execFile} from 'node:child_process';
import {mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const root=()=>join(process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet'),'consoles');
// After a crash, another program can get the number of the old process.
export async function runs(pid,script){
  try{return script.test((await exec('ps',['-p',String(pid),'-o','args='],{timeout:5000})).stdout);}
  catch(error){return error.code!==1;}
}
export const isConsole=pid=>runs(pid,/dispatcher\.mjs/);

// Records this console until close(). others are the ones already open on the repository.
export async function openConsole({repo,folder,pid=process.pid,dir=root(),running=isConsole,now=Date.now}){
  const own=join(dir,pid+'.json'),others=[];
  mkdirSync(dir,{recursive:true,mode:0o700});
  // Before looking, so that of two that start together at least one sees the other.
  writeFileSync(own,JSON.stringify({repo,folder,opened:now()}),{mode:0o600});
  for(const name of readdirSync(dir)){
    const id=Number(/^(\d+)\.json$/.exec(name)?.[1]);
    if(!id||id===pid)continue;
    if(!await running(id)){rmSync(join(dir,name),{force:true});continue;}
    let saved;
    try{saved=JSON.parse(readFileSync(join(dir,name),'utf8'));}catch{continue;}
    if(saved.repo?.toLowerCase()===repo.toLowerCase())others.push(saved);
  }
  return {others,close:()=>rmSync(own,{force:true})};
}

// Only looks, for the start menu: is an Issues console open for this project folder?
export async function openFor(folder,{dir=root(),running=isConsole}={}){
  let names=[];
  try{names=readdirSync(dir);}catch(error){if(error.code!=='ENOENT')throw error;}
  for(const name of names){
    const id=Number(/^(\d+)\.json$/.exec(name)?.[1]);
    try{if(id&&JSON.parse(readFileSync(join(dir,name),'utf8')).folder===folder&&await running(id))return true;}catch{}
  }
  return false;
}

export const openWarning=others=>others.map(({repo,folder,opened})=>'An Issues console is already open on '+repo+', for '+folder+', since '+new Date(opened).toLocaleString()+'.').join('\n')+
  '\nTwo of them can start the same issue. With Auto Send on, this one starts work as soon as it opens.\nPress y to open it anyway. Any other key quits.\n';

// Resolves to the next key that is pressed.
export function nextKey(input=process.stdin){
  return new Promise(resolve=>{
    input.setRawMode(true);input.setEncoding('utf8');input.resume();
    input.once('data',key=>{input.setRawMode(false);input.pause();resolve(key);});
  });
}

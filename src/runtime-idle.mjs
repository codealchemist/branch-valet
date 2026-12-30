// Decides whether a shared agent container may be stopped or replaced.
// Exit codes: 1 a console is running a task there, 3 only leftover processes.
import {execFileSync} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {adapters} from './agent-adapters.mjs';
import {registry,alive} from './resource-registry.mjs';

// Services that outlive their session and do no work on their own, such as the one of
// Blender and those that an adapter names. A session using them has its own process.
const services=[...adapters.values()].map(adapter=>adapter.background).filter(Boolean);
const relay=(...args)=>args.join('\0')==='/usr/bin/python3\0-I\0/opt/dispatcher/blender-relay.py';
export const background=args=>[relay,...services].some(service=>service(...args));
// The same as a program text, for the container.
export const backgroundSource='(args=>['+[relay,...services].map(service=>'('+service+')').join(',')+'].some(service=>service(...args)))';
// Runs inside the container. Only program names leave it, never arguments.
const scan=`
const fs=require('node:fs'),background=${backgroundSource};
const uptime=Number(fs.readFileSync('/proc/uptime','utf8').split(' ')[0]),found=[];
for(const pid of fs.readdirSync('/proc')){
  if(!/^\\d+$/.test(pid)||+pid===1||+pid===process.pid)continue;
  try{
    const args=fs.readFileSync('/proc/'+pid+'/cmdline','utf8').replace(/\\0$/,'').split('\\0');
    const stat=fs.readFileSync('/proc/'+pid+'/stat','utf8'),end=stat.lastIndexOf(')'),fields=stat.slice(end+2).split(' ');
    if(fields[0]==='Z'||background(args))continue;
    found.push({name:stat.slice(stat.indexOf('(')+1,end),seconds:Math.max(0,uptime-Number(fields[19])/100)});
  }catch(e){if(!['ENOENT','ESRCH'].includes(e.code))throw e;}
}
console.log(JSON.stringify(found));`;
const age=seconds=>seconds<60?'under 1 min':seconds<3600?Math.floor(seconds/60)+' min':Math.floor(seconds/3600)+' h';
export function describe(found){
  const list=found.slice(0,4).map(({name,seconds})=>String(name).replace(/[^\w.:-]/g,'').slice(0,20)+' ('+age(Number(seconds)||0)+')');
  return list.join(', ')+(found.length>4?' and '+(found.length-4)+' more':'');
}
// force ignores leftover processes, but never a task of a console that is open.
export function blocker(provider,{force=false,jobs=registry().read().jobs,live=alive,
  exec=args=>execFileSync('docker',args,{encoding:'utf8',timeout:20000,stdio:['ignore','pipe','pipe']})}={}){
  const container='branch-valet-agent-'+provider;
  const job=jobs.find(j=>live(j.pid)&&(j.provider===provider||j.container===container));
  if(job)return {code:1,text:provider+' is working on '+(job.label||'a task')+'. Stop or finish it first. [J] lists the jobs.'};
  if(force)return null;
  let state='';
  try{state=exec(['container','inspect','--format','{{.State.Status}}',container]).trim();}catch{return null;}
  if(state!=='running')return null;
  const found=JSON.parse(exec(['exec',container,'node','-e',scan]));
  return found.length?{code:3,text:provider+' container still has: '+describe(found)}:null;
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const found=blocker(process.argv[2],{force:process.argv[3]==='force'});
  if(found){console.error(found.text);process.exit(found.code);}
}

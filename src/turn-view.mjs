// What the consoles and Claude Duet show about an agent turn, from the shared jobs.
// turn-watch.mjs measures it. The command it waits for stays on this computer.
import {defaults,stageOf,TICK} from './turn-watch.mjs';
import {registry} from './resource-registry.mjs';

const MINUTE=60000,WAITED=30*MINUTE;
const TYPES=['development','fix','review'],ACTIVITY=['active','stuck','unknown'];
const CAUSES={command:'a command that does not end','lost-command':'a command that is gone, but the agent still waits for it',model:'an answer from the model','left-running':'a program that the agent left running',unknown:'unknown'};
const minutes=ms=>Math.floor(ms/MINUTE);

// Which issue or pull request a job is about, from its label.
export function jobTarget(job){
  const [,repo,pr,id]=/^([\w.-]+\/[\w.-]+) (?:(PR )|issue )?#(\d+)/.exec(job.label)||[];
  return id?{on:pr?'pr':'issue',number:Number(id),repo}:{};
}
let saved={jobs:[],at:0};
// The screen is drawn many times a second. The file changes every 30 seconds.
export function jobsNow(){
  if(Math.abs(Date.now()-saved.at)>=1000){let jobs=[];try{({jobs}=registry().read());}catch{}saved={jobs,at:Date.now()};}
  return saved.jobs;
}
export function jobFor(repo,on,number,jobs=jobsNow()){
  const mine=jobs.filter(job=>{const target=job.kind==='agent'&&jobTarget(job);return target&&target.repo===repo&&target.on===on&&target.number===number;});
  return mine.find(job=>job.turn)||mine[0];
}
function read({turn},now){
  // Without a recent tick the computer slept, or the process that measured it ended.
  const old=now-turn.at>3*TICK,active=turn.active+Math.min(TICK,Math.max(0,now-turn.at)),activity=old||!ACTIVITY.includes(turn.activity)?'unknown':turn.activity;
  return {...turn,active,activity,stage:stageOf(active,turn.normal,defaults),quiet:activity==='unknown'||turn.quiet===undefined?undefined:turn.quiet+active-turn.active};
}

const LONG={long:'Long',overdue:'Overdue'};
// For the list. Undefined while the turn takes a normal time.
export function longStatus(job,now=Date.now()){
  const short=job?.turn&&LONG[read(job,now).stage];
  return short?{short,tone:'33'}:undefined;
}
// For the details. Empty for a job without a turn, such as a discussion.
export function turnText(job,now=Date.now()){
  if(!job)return '';
  if(!job.running)return now-job.created>=WAITED?'Waiting for '+minutes(now-job.created)+' min · '+(job.reason||'the next free slot'):'';
  if(!job.turn)return '';
  const {active,normal,stage,activity,quiet,cause,command,commit}=read(job,now),ago=ms=>minutes(ms)<1?'just now':minutes(ms)+' min ago';
  return ['Agent turn '+minutes(active)+' min','normal '+Math.round(normal/MINUTE)+' min',...(LONG[stage]?[LONG[stage]]:[]),
    activity==='unknown'?'activity unknown':activity==='stuck'?'no progress for '+minutes(quiet)+' min':'active '+ago(quiet),
    ...(activity==='stuck'?['probably waiting on '+(cause==='unknown'||!CAUSES[cause]?'something unknown':CAUSES[cause])+(command?': '+command:'')]:[]),
    ...(commit?['last commit '+ago(now-commit)]:[])].join(' · ');
}
// For Claude Duet: only numbers and fixed words.
export function turnFigures(job,now=Date.now()){
  if(!job.running||!TYPES.includes(job.turn?.type))return {};
  const {type,active,normal,stage,activity,quiet,cause}=read(job,now);
  return {type,activeMinutes:minutes(active),normalMinutes:Math.round(normal/MINUTE),stage,activity,
    ...(quiet===undefined?{}:{minutesSinceActivity:minutes(quiet)}),...(activity==='stuck'?{likelyCause:Object.hasOwn(CAUSES,cause)?cause:'unknown'}:{})};
}

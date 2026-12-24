// The output of each job, kept on this computer: work, reviews and discussions on
// issues, and the steps of a pull request. Claude Duet can only get a short
// summary of it, after the privacy check.
import {appendFileSync,closeSync,fstatSync,mkdirSync,openSync,readFileSync,readSync,readdirSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {outbound} from './duet-actions.mjs';
import {textPrivacy} from './git-transport.mjs';
import {withoutKeys} from './pr-log.mjs';
import {ended,jobLogs,logPrefix,readable,taskPath} from './task-output.mjs';

export const KEEP={bytes:1<<20,jobs:10,days:14};
const SHOWN={jobs:3,lines:30,steps:8,problems:10,line:240,text:4000};
const PROBLEM=/error|fail|denied|cannot|could not|not found|timed? ?out|refused/i;

const names=dir=>{try{return readdirSync(dir).filter(name=>name.startsWith('branch-valet-')&&name.endsWith('.log'));}catch(e){if(e.code==='ENOENT')return [];throw e;}};
// branch-valet-KEY-ITEM-TIME-KIND-PROVIDER-UUID.log, where ITEM is 12 or pr12.
function parse(name){
  const match=/^(branch-valet-[0-9a-f]+-(pr)?(\d+)-)(\d+)-([a-z]+)-([a-z0-9_]+)-/i.exec(name);
  return match&&{name,item:match[1],on:match[2]?'pr':'issue',number:Number(match[3]),time:Number(match[4]),job:match[5],agent:match[6]};
}
const newest=(a,b)=>b.time-a.time;
function drop(dir,name){for(const file of [name,name+'.json'])try{unlinkSync(join(dir,file));}catch{}}

export function newLog(repo,item,kind,agent,dir=jobLogs()){
  mkdirSync(dir,{recursive:true,mode:0o700});
  return taskPath(repo,item,kind,agent,dir);
}
function endOf(file,size){
  const fd=openSync(file,'r');
  try{
    const total=fstatSync(fd).size,data=Buffer.alloc(Math.min(size,total));
    return {text:data.toString('utf8',0,readSync(fd,data,0,data.length,total-data.length)),cut:total>size};
  }finally{closeSync(fd);}
}
// Runs once the job has ended. Keeps the end of a long output, without keys and
// passwords that the rules know, and removes old jobs.
export function closeLog(file,dir=jobLogs(),now=Date.now()){
  const {text,cut}=endOf(file,KEEP.bytes),temp=file+'.tmp';
  writeFileSync(temp,withoutKeys(cut?'[Only the end of a longer output is kept]\n'+text.slice(text.indexOf('\n')+1):text),{mode:0o600});
  renameSync(temp,file);
  prune(dir,now);
}
export function prune(dir=jobLogs(),now=Date.now()){
  const seen=new Map();
  for(const job of names(dir).map(parse).filter(Boolean).sort(newest)){
    const count=(seen.get(job.item)||0)+1;seen.set(job.item,count);
    if(count>KEEP.jobs||now-job.time>KEEP.days*86400000)drop(dir,job.name);
  }
}
// A job that ran inside the console, such as the tests of a pull request.
export function saveLog(repo,item,kind,agent,text,code){
  const file=newLog(repo,item,kind,agent);
  writeFileSync(file,text+ended(code),{mode:0o600});
  closeLog(file);
}
// Copies what this process prints to a log. write() adds text that is only for the log.
export function teeOutput(repo,item,kind,agent){
  const file=newLog(repo,item,kind,agent),write=data=>{try{appendFileSync(file,data,{mode:0o600});}catch{}};
  for(const stream of [process.stdout,process.stderr]){
    const print=stream.write.bind(stream);
    stream.write=(data,...rest)=>{if(!write.silent)write(data);return print(data,...rest);};
  }
  process.once('exit',code=>{write(ended(code));try{closeLog(file);}catch{}});
  return write;
}

// The lines that say what happened: the steps, the problems and the end.
export function summarize(raw){
  const lines=readable(raw).split('\n').map(line=>line.replace(/^::stage /,'Step · ').replace(/\s+/g,' ').trim()),result=/^\[Process ended · (exit -?\d+|signal \w+)/;
  const end=lines.findLast(line=>result.test(line)),all=lines.filter(line=>line&&!result.test(line));
  const last=(pattern,count)=>all.flatMap((line,i)=>pattern.test(line)?[i]:[]).slice(-count);
  const keep=new Set([...last(/^Step · /,SHOWN.steps),...last(PROBLEM,SHOWN.problems)]);
  for(let i=all.length-1;i>=0&&keep.size<SHOWN.lines;i--)keep.add(i);
  const chosen=[...keep].sort((a,b)=>a-b).map(i=>all[i].length>SHOWN.line?all[i].slice(0,SHOWN.line)+'…':all[i]);
  while(chosen.join('\n').length>SHOWN.text)chosen.shift();
  return {result:end?result.exec(end)[1]:'cut off',lines:chosen,skipped:all.length-chosen.length};
}

// Returns a function that gives the checked summaries for the items of a console.
// The check takes a while, so a summary appears a moment after its job ended. A
// text that could not be checked is never given.
export function jobSummaries({repo,check=textPrivacy({repo}),dir=jobLogs(),now=Date.now,retry=5*60000}){
  const ready=new Map(),waits=new Map();let busy=false;
  const about=job=>({on:job.on,number:job.number,job:job.job,agent:job.agent,started:new Date(job.time).toISOString()});
  async function prepare(job){
    const file=join(dir,job.name),saved=file+'.json';
    try{return JSON.parse(readFileSync(saved,'utf8'));}catch{}
    const {lines,...rest}=summarize(endOf(file,KEEP.bytes).text),text=lines.join('\n');
    let shown=text;
    if(text){
      const {items,remove}=await check({texts:[{place:'job log',text}]});
      shown=remove(text,items.map(item=>item.key));
    }
    const summary={...about(job),ended:statSync(file).mtime.toISOString(),...rest,lines:shown.split('\n').filter(Boolean).map(outbound)};
    writeFileSync(saved,JSON.stringify(summary),{mode:0o600});
    return summary;
  }
  async function work(jobs){
    busy=true;
    try{for(const job of jobs)try{ready.set(job.name,await prepare(job));waits.delete(job.name);}catch{waits.set(job.name,now()+retry);}}
    finally{busy=false;}
  }
  // items: [{on, number, running}]
  return function summaries(items){
    const all=names(dir).map(parse).filter(Boolean).sort(newest);
    const jobs=items.flatMap(({on,number,running})=>{
      const mine=all.filter(job=>job.item===logPrefix(repo,(on==='pr'?'pr':'')+number));
      return mine.slice(running?1:0).slice(0,SHOWN.jobs);
    });
    const next=jobs.filter(job=>!ready.has(job.name)&&!(waits.get(job.name)>now()));
    if(next.length&&!busy)void work(next);
    return jobs.map(job=>ready.get(job.name)||{...about(job),withheld:waits.has(job.name)?'The privacy check could not run, so the text stays on the computer. It tries again by itself.':'The privacy check is still running.'});
  };
}

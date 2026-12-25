import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

// Workspace folder key for a repository, matching the container scripts.
export const repoKey=repo=>createHash('sha256').update(repo).digest('hex').slice(0,20);
const key=repoKey;
const limit=64*1024;

export const jobLogs=()=>path.join(process.env.DISPATCH_STATE_DIR||path.join(os.homedir(),'.branch-valet'),'job-logs');
export const logPrefix=(repo,item)=>'branch-valet-'+key(repo)+'-'+item+'-';
// The last line of a finished log.
export const ended=(code,signal)=>'\n[Process ended · '+(signal?'signal '+signal:'exit '+code)+' · '+new Date().toISOString()+']\n';

export function taskPath(repo,issue,kind,agent,dir=os.tmpdir()){
 const provider=agent.replace(/^agent:/,'');
 if(!/^[a-z0-9_-]+$/i.test(provider))throw Error('Invalid provider');
 return path.join(dir,['branch-valet',key(repo),issue,Date.now(),kind,provider,randomUUID()].join('-')+'.log');
}

// Both pipes must drain before the file closes, even when one stream ends early.
export function capture(r,onError,close=()=>{}){
 const {child,logfile}=r;
 const log=fs.createWriteStream(logfile,{flags:'wx',mode:0o600});
 log.on('error',err=>{r.logError=err.message;onError(err);});
 log.on('finish',()=>{try{close(logfile);}catch(err){onError(err);}r.logFlushed=true;});
 r.flushed=new Promise(resolve=>{log.once('finish',resolve);log.once('error',resolve);});
 for(const stream of [child.stdout,child.stderr])stream.pipe(log,{end:false});
 child.once('error',err=>log.write('\nLaunch error: '+err.message+'\n'));
 child.once('close',(code,signal)=>{
  log.end(ended(code,signal));
 });
}

async function tail(file){
 const fd=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const stat=await fd.stat();
  if(!stat.isFile()||stat.uid!==process.getuid())throw Error('Invalid task log');
  const data=Buffer.alloc(Math.min(limit,stat.size));
  const {bytesRead}=await fd.read(data,0,data.length,stat.size-data.length);
  return {raw:data.toString('utf8',0,bytesRead),truncated:stat.size>limit,modified:stat.mtime};
 }finally{await fd.close();}
}

export const maskTokens=text=>text.replace(/(?:gh[pousr]_|github_pat_|sk-)[\w-]{10,}|Bearer\s+[^\s"]+/gi,'[redacted]');
export function readable(raw){
 const output=[];
 for(const line of raw.split('\n')){
  if(!line.trim())continue;
  let event;
  try{event=JSON.parse(line);}catch{output.push(line);continue;}
  const item=event?.item;
  if(event?.type==='item.completed'&&item?.type==='agent_message')output.push('\n'+item.text);
  else if(event?.type==='item.completed'&&item?.type==='command_execution'){
   output.push('['+item.status+'] '+item.command);
   if(item.aggregated_output)output.push(item.aggregated_output);
  }else if(event?.type==='item.completed'&&item?.type==='file_change'){
   output.push('Edit '+item.status+' · '+(item.changes||[]).map(x=>x.path).join(', '));
  }else if(event?.type==='error'||event?.type==='turn.failed')output.push(event.message||event.error?.message||line);
  else if(!['thread.started','turn.started','turn.completed','item.started','item.completed'].includes(event?.type)||item?.status==='failed')output.push(line);
 }
 return plain(output.join('\n'));
}
const plain=text=>maskTokens(text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g,'')
  .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' '));

// What people read on GitHub. The output of an agent also holds every command it
// ran, so only the message that ends its turn can become part of a comment.
export const commentGuide='People read this text on GitHub. Say what was done or found and why, which checks ran and their result, and what is still open. Never paste command output, logs, stack traces, diffs or workspace paths. If one error line explains a problem, quote only that line.';
export function finalMessage(provider,raw,limit=4000){
 let text=String(raw||'');
 // Codex prints one event per line. Claude Code prints only its last message.
 if(provider==='codex'){
  text='';
  for(const line of String(raw||'').split('\n'))try{
   const {type,item}=JSON.parse(line);
   if(type==='item.completed'&&item?.type==='agent_message')text=String(item.text||'');
  }catch{}
 }
 text=plain(text).trim();
 if(text.length<=limit)return text;
 const start=text.slice(0,limit),end=start.lastIndexOf('\n');
 return start.slice(0,end>0?end:limit).trimEnd()+'\n\n(Shortened.)';
}
// Updates saved by earlier versions can still hold the last 6,000 characters of
// the agent's output after this first line. Only the line is worth posting.
export function withoutOldOutput(summary){
 const match=/^Merged \S+ [0-9a-f]{8} into the PR.*\.\n\n/m.exec(summary);
 if(!match)return summary;
 const end=match.index+match[0].length,rest=summary.slice(end);
 return rest.length>=6000||/^\[(?:completed|failed|declined)\] /m.test(rest)?summary.slice(0,end).trimEnd():summary;
}

// Review sessions have read-only GitHub access. They end their final message
// with this block, and the host posts it. Returns the last block in the output.
export const reviewBlock={start:'<<<DISPATCHER REVIEW',end:'DISPATCHER REVIEW>>>'};
export function reviewVerdict(raw){
 const text=readable(String(raw||''));
 const at=text.lastIndexOf(reviewBlock.start);
 if(at<0)return null;
 const rest=text.slice(at+reviewBlock.start.length),stop=rest.indexOf(reviewBlock.end);
 const match=/^\s*(APPROVE|REQUEST_CHANGES)[ \t]*\n([\s\S]*)$/.exec(stop<0?'':rest.slice(0,stop));
 const body=match?.[2].trim();
 return body?{decision:match[1],body:body.slice(0,60000)}:null;
}

// Output of earlier versions is in the temporary folder.
export async function lastOutput(repo,issue,runner,dir=jobLogs()){
 const prefix=logPrefix(repo,issue);
 let file=runner?.logfile,agent=runner?.agent,kind=runner?.kind;
 if(!file){
  let files=[],name;
  for(const place of dir===jobLogs()?[dir,os.tmpdir()]:[dir]){
   files=await fs.promises.readdir(place).catch(error=>{if(error.code==='ENOENT')return [];throw error;});dir=place;
   if(name=files.filter(x=>x.startsWith(prefix)&&x.endsWith('.log')).sort().at(-1))break;
  }
  if(name){
   file=path.join(dir,name);
   const parts=name.slice(prefix.length).split('-');
   kind=parts[1];agent='agent:'+parts[2];
  }else{
   // Older filenames had no repository identity. Require the sandbox workspace marker.
   const legacy=new RegExp('^branch-valet-(review-)?'+issue+'-([0-9]{13})[.]log$');
   const matches=files.map(x=>x.match(legacy)).filter(Boolean).sort((a,b)=>Number(b[2])-Number(a[2]));
   for(const match of matches){
    const candidate=path.join(dir,match[0]);
    const result=await tail(candidate).catch(()=>null);
    if(!result?.raw.includes('/workspace/'+key(repo)+'/issue-'+issue+'-'))continue;
    file=candidate;kind=match[1]?'review':'work';agent='legacy log';break;
   }
  }
 }
 if(!file)return {issue,agent:'no log',text:'No saved output for this issue and repository.'};
 const data=await tail(file);
 const body=readable(data.raw)||'(No output captured yet.)';
 return {issue,agent,text:[kind,runner?.status,data.modified.toLocaleString(),data.truncated?'last 64 KiB':''].filter(Boolean).join(' · ')+'\n\n'+body};
}

// Why an agent process ended, from the end of its output. For a failure that the
// process could not save itself. Pass it through diagnostic() before saving it.
export async function failureText(file,code,signal){
 const lines=await tail(file).then(({raw})=>readable(raw).split('\n').filter(line=>line.trim()&&!/^\[Process ended · /.test(line)),()=>[]);
 const at=lines.findLastIndex(line=>line.startsWith('Workflow stopped:'));
 return lines.slice(at<0?-3:at).join('\n').trim()||'The agent process ended without a message ('+(signal?'signal '+signal:'exit '+code)+').';
}

// Why Claude Code or Codex ended with an error, from the end of its output. The
// texts were checked with Claude Code 2.1.358 and Codex 0.180.0. If a later version
// words them in another way, the message itself is still shown.
import {readable} from './task-output.mjs';

const zoneTime=(at,zone)=>{
  const part=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,hourCycle:'h23',year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric'}).formatToParts(at).map(({type,value})=>[type,Number(value)]));
  return Date.UTC(part.year,part.month-1,part.day,part.hour,part.minute);
};
const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const HOUR=3600000,DAY=24*HOUR;
// "10:25pm", "4am", "Dec 28, 7:55pm" or "Dec 27th, 2026 7:55 PM" in a time zone.
// A text without a date or a year means the next time it happens.
export function resetTime(text,zone='UTC',now=Date.now()){
  const match=/^(?:([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?,?(?: (\d{4}))?,? (?:at )?)?(\d{1,2})(?::(\d\d))? ?([ap])m$/i.exec(String(text).trim());
  if(!match)return undefined;
  const [,name,day,year,hour,minute='0',half]=match,month=name&&MONTHS.indexOf(name.toLowerCase());
  if(month===-1||hour>12||hour<1)return undefined;
  try{
    const here=new Date(zoneTime(now,zone)),hours=hour%12+(half.toLowerCase()==='p'?12:0);
    const wall=(y,m,d)=>{const local=Date.UTC(y,m,d,hours,minute);let at=local;for(let i=0;i<2;i++)at+=local-zoneTime(at,zone);return at;};
    // The minute that it names may have just begun.
    if(!name){const at=wall(here.getUTCFullYear(),here.getUTCMonth(),here.getUTCDate());return at<now-HOUR/60?wall(here.getUTCFullYear(),here.getUTCMonth(),here.getUTCDate()+1):at;}
    const at=wall(Number(year)||here.getUTCFullYear(),month,Number(day));
    return !year&&at<now-DAY?wall(here.getUTCFullYear()+1,month,Number(day)):at;
  }catch{return undefined;}
}

const LIMITS=[
  // Claude Code: "You've hit your 5-hour limit · resets 10:25pm (UTC)"
  [/^You['’]ve hit your (.{0,40}?)\s?limit\b(?:.*?\bresets (.+?) \(([\w/+-]+)\))?/i,match=>({window:match[1],reset:match[2],zone:match[3]})],
  [/^You['’]re out of (?:extra usage|usage credits)\b|^Credit balance is too low/i,()=>({})],
  // Codex names no zone. It uses the one of its container, which is UTC.
  [/^You['’]ve hit your usage limit\b(?:.*?\btry again at (.+?)\.?$)?/i,match=>({window:'usage',reset:match[1]})],
  [/^Your workspace is out of credits|^You hit your spend cap|^Quota exceeded|has reached its spend limit/i,()=>({})]
];
// Codex reports its own errors as events. Claude Code prints one line at the end.
// Only these count, so that a file or a test that the agent read cannot look like a limit.
function ownMessage(provider,output){
  const lines=String(output||'').split('\n').map(line=>line.trim()).filter(Boolean);
  if(provider==='codex')return lines.flatMap(line=>{try{const event=JSON.parse(line);return ['error','turn.failed'].includes(event?.type)?[event.message||event.error?.message||'']:[];}catch{return [];}}).filter(Boolean).at(-1)||'';
  return lines.slice(-3).findLast(line=>/^API Error|^(?:Invalid API key|Not logged in|Failed to authenticate|OAuth token)/i.test(line)||LIMITS.some(([pattern])=>pattern.test(line)))||'';
}

// {message, limit}. limit is {provider, window, resetsAt} when the account ran out.
export function agentEnd(provider,output,now=Date.now()){
  const message=readable(ownMessage(provider,output)).replace(/\s+/g,' ').trim().slice(0,400);
  // Both patterns can match Codex, and only the third one reads its time.
  for(const [pattern,read] of provider==='codex'?LIMITS.slice(2):LIMITS.slice(0,2)){
    const match=pattern.exec(message);
    if(!match)continue;
    const {window,reset,zone}=read(match),resetsAt=reset&&resetTime(reset,zone,now);
    return {message,limit:{provider,...(window?{window:window.replace(/[^\w -]/g,'').trim()}:{}),...(resetsAt?{resetsAt}:{})}};
  }
  return {message};
}
// The limit behind an error of a turn that only reads. Codex prints its own error there as
// "ERROR: …" at the end, not as an event.
export function limitBehind(provider,error){
  const {stdout='',stderr=''}=error?.cause||error||{},last=String(stderr).trim().split('\n').slice(-3).flatMap(line=>/^ERROR: /.test(line)?[JSON.stringify({type:'error',message:line.slice(7)})]:[]);
  return agentEnd(provider,[stdout,stderr,...last].join('\n')).limit;
}
export function agentError(provider,code,output){
  const {message,limit}=agentEnd(provider,output);
  return Object.assign(Error((limit?'':'Agent exited '+code+(message?'. ':''))+message),{limit,agent:true,code});
}

// Waits for an agent process. Its output still goes to the log, and the end of it
// says why the agent stopped. An interactive one has the terminal instead.
export function agentRun(provider,task,piped=true,[out,err]=[process.stdout,process.stderr]){
  let output='';
  if(piped)for(const [from,to] of [[task.stdout,out],[task.stderr,err]]){
    from.setEncoding('utf8').on('data',text=>{output=(output+text).slice(-65536);});
    from.pipe(to,{end:false});
  }
  return new Promise((resolve,reject)=>{
    task.once('error',reject);
    task.once('close',code=>code===0?resolve():reject(agentError(provider,code,output)));
  });
}

// Auto Send resumes the work a few minutes after the reset, once for each limit it
// reached. used says that something already resumed it. Without a time it waits for you.
const RESUME_AFTER=5*60000;
export const resumeAt=limit=>limit?.resetsAt?limit.resetsAt+RESUME_AFTER:undefined;
export const resumesItself=(state,auto)=>Boolean(auto&&state.held&&!state.pending&&resumeAt(state.limit)&&!state.limit.used);

const name=limit=>limit.provider.replace(/^./,c=>c.toUpperCase());
// "Claude reached its 5-hour limit"
export const limitText=limit=>name(limit)+' reached its '+(limit.window?limit.window+' ':'usage ')+'limit';
export function resetText(limit,now=Date.now()){
  if(!limit.resetsAt)return 'it did not say when it resets';
  const at=new Date(limit.resetsAt),time=at.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
  return limit.resetsAt<=now?'it has reset':'resets '+(at.toDateString()===new Date(now).toDateString()?'':at.toLocaleDateString([],{month:'short',day:'numeric'})+', ')+time;
}

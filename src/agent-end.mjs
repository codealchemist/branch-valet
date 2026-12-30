import {adapters,agentName} from './agent-adapters.mjs';
// Why an agent ended with an error, from the end of its output. If a later version of the
// tool words its limits in another way, the message itself is still shown.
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

// {message, limit}. limit is {provider, window, resetsAt} when the account ran out.
// The adapter knows which text is of the tool itself, and how it says that a limit is reached.
export function agentEnd(provider,output,now=Date.now()){
  const {errorMessage=()=>'',limits=[]}=adapters.get(provider)||{};
  return limitIn(provider,errorMessage(String(output||'')),limits,now);
}
function limitIn(provider,text,limits,now=Date.now()){
  const message=readable(text).replace(/\s+/g,' ').trim().slice(0,400);
  for(const [pattern,read] of limits){
    const match=pattern.exec(message);
    if(!match)continue;
    const {window,reset,zone}=read(match),resetsAt=reset&&resetTime(reset,zone,now);
    return {message,limit:{provider,...(window?{window:window.replace(/[^\w -]/g,'').trim()}:{}),...(resetsAt?{resetsAt}:{})}};
  }
  return {message};
}
// The limit behind an error of a turn that only reads.
export function limitBehind(provider,error){
  const {stdout='',stderr=''}=error?.cause||error||{},{readOnlyError,limits=[]}=adapters.get(provider)||{},last=readOnlyError?.(String(stderr));
  return last?limitIn(provider,last,limits).limit:agentEnd(provider,[stdout,stderr].join('\n')).limit;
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
export const RESUME_AFTER=5*60000;
export const resumeAt=limit=>limit?.resetsAt?limit.resetsAt+RESUME_AFTER:undefined;
export const resumesItself=(state,auto)=>Boolean(auto&&state.held&&!state.pending&&resumeAt(state.limit)&&!state.limit.used);

const name=limit=>agentName(limit.provider);
// "Claude reached its 5-hour limit"
export const limitText=limit=>name(limit)+' reached its '+(limit.window?limit.window+' ':'usage ')+'limit';
export function resetText(limit,now=Date.now()){
  if(!limit.resetsAt)return 'it did not say when it resets';
  const at=new Date(limit.resetsAt),time=at.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
  return limit.resetsAt<=now?'it has reset':'resets '+(at.toDateString()===new Date(now).toDateString()?'':at.toLocaleDateString([],{month:'short',day:'numeric'})+', ')+time;
}

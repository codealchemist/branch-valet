// What runs in this console: one line per job, where the jump key goes and why
// the console cannot quit yet.
import {duration} from './flow.mjs';
import {clean,providerName} from './pr-model.mjs';
import {color} from './dashboard.mjs';

const oneLine=text=>clean(text||'').replace(/\s+/g,' ').trim();
const cut=(text,width)=>text.length<=width?text:text.slice(0,Math.max(0,width-1))+'…';

// busy is the shared work of the PR consoles. A job without a number changes containers.
export const pullJobs=busy=>[...busy].map(([key,job])=>({on:'pr',provider:job.provider??key,number:job.number,issues:job.issues||[],
  role:job.role,step:job.step,phase:oneLine(job.phase)||job.role,started:job.started}));
export const issueJobs=(runners,stage=()=>'')=>runners.map(r=>({on:'issue',provider:r.agent.replace(/^agent:/,''),number:r.issue,
  phase:r.status==='stopping'?'stopping':r.kind==='work'&&oneLine(stage(r.issue))||r.kind,started:r.started}));

// What a job on its PR means for the issue, short enough for the table.
const DOING={fix:'feedback',review:'reviewing',test:'testing',discussion:'discussing',pipeline:'updating PR',proposal:'updating PR'};
// The table makes room for a wide one.
export const pullStatus=job=>job.step==='sync'?{short:'Resolving conflicts',wide:true,tone:'33'}:{short:DOING[job.role]||'PR work',tone:'33'};

// Work that ends with the console, so quitting waits for it.
export const holding=busy=>new Map([...busy].filter(([,job])=>!job.background));

const target=job=>job.number?(job.on==='pr'?'PR':'Issue')+' #'+job.number:'containers';
// Only the phase gives way when the line is too long.
export function jobLines(jobs,width,{frame='',limit=3}={}){
  const shown=jobs.length>limit?jobs.slice(0,Math.max(0,limit-1)):jobs;
  const lines=shown.map((job,i)=>{
    const before=(frame?frame+' ':'')+providerName(job.provider)+' · '+target(job)+' · ';
    const after=(job.started?' · '+duration(Date.now()-job.started):'')+(i===0&&jobs.some(x=>x.number)?'   [g] Go to it':'');
    return cut(before+cut(job.phase,Math.max(8,width-before.length-after.length))+after,width);
  });
  if(jobs.length>shown.length&&limit>0)lines.push(cut('  +'+(jobs.length-shown.length)+' more running'+(shown.length?'':'   [g] Go to them'),width));
  return lines;
}

// The top of both lists: what is open, what waits for you, how dispatch stands and
// one line per job. updated is when GitHub was last read, every so many seconds.
export function headerLines({title,running,auto,paused,awake,wait,system,updated,polling,seconds,jobs,error,frame,limit},width){
  return [color(cut((running?frame+' ':'')+title,width),auto?'97;105':'1;36'),
    ...(wait?[color(cut(wait,width),'1;93')]:[]),
    ...(system?[color(cut(system,width),'1;31')]:[]),
    'Poll '+updated+(polling?' (running)':'')+' / '+seconds+'s  |  '+(auto?color(' 🚀 AUTO ON ','97;105'):' auto OFF ')+'  |  dispatch '+(paused?'PAUSED':'enabled')+(awake?'  |  awake':'')+
      '  |  U approvals · J jobs  |  agents '+jobs.filter(job=>job.number).length+(error?'  |  '+cut(oneLine(error),50):''),
    ...jobLines(jobs,width,{frame,limit}).map(line=>color(line,'1;33'))];
}

// The state of an agent above the details of its issue. When one row is too short,
// the first keeps the agent, the step and the time, and the whole description follows.
export function stateLines({before,phase,after},width,wrap,limit=Infinity){
  const all=before+phase+after;
  if(all.length<=width)return [all];
  const step=phase.split(' · ')[0],fits=(before+step+after).length<=width;
  const first=fits?before+step+after:cut(before.replace(/ · $/,'')+after,width);
  const rows=wrap(fits&&step!==phase?phase.slice(step.length+3):phase,Math.max(8,width-2)).filter(Boolean).map(row=>'  '+row);
  const shown=rows.slice(0,Math.max(1,limit-1));
  if(shown.length&&shown.length<rows.length)shown.push(cut(shown.pop()+' …',width));
  return [first,...shown];
}
export const jobState=(job,frame)=>({before:frame+' '+providerName(job.provider)+' · '+target(job)+' · ',phase:job.phase,
  after:(job.started?' · '+duration(Date.now()-job.started):'')+'   [g] Go to it'});

// The start of a list row. The animation takes a free cell, so the row never moves.
export function rowStart(number,selected,frame,{width,right=false}){
  const mark=selected?'>':' ',id=String(number),room=width-1-id.length;
  if(room<1)return (frame&&!selected?frame:mark)+id;
  const cell=frame||' ';
  return mark+cell+(right?id.padStart(width-2):(room>2?' ':'')+id).padEnd(width-2);
}

// The job after the selected one, from the first again after the last.
export function nextJob(jobs,current){
  const places=jobs.filter((job,i)=>job.number&&jobs.findIndex(x=>x.on===job.on&&x.number===job.number)===i);
  const at=places.findIndex(job=>job.on===current?.on&&job.number===current?.number);
  return places[(at+1)%places.length];
}

// Stays on screen until the jobs end. go says how to reach them from the open view.
export function quitNotice(jobs,width,go='Press g'){
  if(!jobs.length)return 'The work that kept this console open has finished. Press q to quit.';
  const what=jobs.map(job=>job.number?providerName(job.provider)+' is working on PR #'+job.number+' ('+job.phase.split(' · ')[0]+')':
    'the containers of '+providerName(job.provider)+' are changing').join(', ');
  const see=jobs.some(job=>job.number)?' '+go+' to see '+(jobs.length>1?'them':'it')+'.':'';
  const full="Can't quit yet: "+what+'.'+see;
  return full.length<=width?full:"Can't quit yet: "+jobs.length+' PR job'+(jobs.length>1?'s':'')+' running.'+see;
}

// Printed after quitting, for the work that goes on without the console.
export function stillRunning(jobs){
  if(!jobs.length)return '';
  return ['These go on without the console. Open it again to see how they went:',...jobs.map(job=>'  '+providerName(job.provider)+' · '+target(job)+' · '+job.phase.split(' · ')[0])].join('\n')+'\n';
}

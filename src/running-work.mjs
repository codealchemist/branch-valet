// What runs in this console: one line per job, where the jump key goes and why
// the console cannot quit yet.
import {duration} from './flow.mjs';
import {clean,providerName} from './pr-model.mjs';

const oneLine=text=>clean(text||'').replace(/\s+/g,' ').trim();
const cut=(text,width)=>text.length<=width?text:text.slice(0,Math.max(0,width-1))+'…';

// busy is the shared work of the PR consoles. A job without a number changes containers.
export const pullJobs=busy=>[...busy].map(([key,job])=>({on:'pr',provider:job.provider??key,number:job.number,issues:job.issues||[],
  role:job.role,phase:oneLine(job.phase)||job.role,started:job.started}));
export const issueJobs=(runners,stage=()=>'')=>runners.map(r=>({on:'issue',provider:r.agent.replace(/^agent:/,''),number:r.issue,
  phase:r.status==='stopping'?'stopping':r.kind==='work'&&oneLine(stage(r.issue))||r.kind,started:r.started}));

// What a job on its PR means for the issue, short enough for the table.
const DOING={fix:'feedback',review:'reviewing',test:'testing',discussion:'discussing',pipeline:'updating PR',proposal:'updating PR'};
export const pullStatus=job=>({short:DOING[job.role]||'PR work',tone:'33'});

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

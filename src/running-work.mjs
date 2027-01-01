// What runs in this console: one line per job, where the jump key goes and why
// the console cannot quit yet.
import {providers} from './agent-adapters.mjs';
import {duration} from './flow.mjs';
import {clean,providerName} from './pr-model.mjs';
import stringWidth from 'string-width';
import {color} from './dashboard.mjs';
import {jobTarget} from './turn-view.mjs';
import {alive} from './resource-registry.mjs';

const oneLine=text=>clean(text||'').replace(/\s+/g,' ').trim();
const cut=(text,width)=>text.length<=width?text:text.slice(0,Math.max(0,width-1))+'…';

// busy is the shared work of the PR consoles. A job without a number changes containers.
export const pullJobs=busy=>[...busy].map(([key,job])=>({on:'pr',provider:job.provider??key,number:job.number,issues:job.issues||[],
  role:job.role,step:job.step,model:job.model,phase:oneLine(job.phase)||job.role,started:job.started,...(job.worker?{container:job.worker}:{})}));
export const issueJobs=(runners,stage=()=>'')=>runners.map(r=>({on:'issue',provider:r.agent.replace(/^agent:/,''),number:r.issue,model:r.model,
  phase:r.status==='stopping'?'stopping':r.kind==='work'&&oneLine(stage(r.issue))||r.kind,started:r.started}));

// Adds what the shared scheduler knows: the container of each job, the running release and
// agents that work on something else, such as a choice of agent or new issues.
// saved: the jobs of the scheduler. release: see job() in release-console.mjs.
export function allWork(jobs,{repo,saved=[],release,live=alive}){
  // Without a container of its own, the scheduler invents a name.
  const mine=saved.filter(job=>job.kind!=='workspace'&&String(job.label).startsWith(repo+' ')&&live(job.pid)),place=job=>/^dispatch-/.test(job.container)?undefined:job.container;
  const known=jobs.map(job=>({...job,container:job.container||mine.filter(item=>item.running&&(target=>target.on===job.on&&target.number===job.number)(jobTarget(item))).map(place).find(Boolean)}));
  const others=new Map();
  for(const item of mine){
    const about=jobTarget(item);
    if(!['agent','draft'].includes(item.kind)||item.pid===release?.pid||about.number&&jobs.some(job=>job.on===about.on&&job.number===about.number))continue;
    const provider=item.provider||providers.find(id=>item.container==='branch-valet-agent-'+id),id=provider+' '+item.label,old=others.get(id);
    others.set(id,{on:'other',agent:true,provider,phase:oneLine(item.label.slice(repo.length))+(item.running?'':' · waiting for '+(item.reason||'a free slot')),started:Math.min(item.created,old?.started??Infinity),container:place(item)});
  }
  return [...known,...(release?[{...release,agent:Boolean(release.provider),container:mine.filter(item=>item.pid===release.pid&&item.running).map(place).find(Boolean)}]:[]),...others.values()];
}
const shortContainer=name=>String(name||'').replace(/^branch-valet-/,'').replace(/([0-9a-f]{4})[0-9a-f]{4}-[0-9a-f-]{20,}/,'$1');

// What a job on its PR means for the issue, short enough for the table.
const DOING={fix:'feedback',review:'reviewing',test:'testing',discussion:'discussing',pipeline:'updating PR',proposal:'updating PR'};
// The table makes room for a wide one.
export const pullStatus=job=>job.step==='sync'?{short:'Resolving conflicts',wide:true,tone:'33'}:{short:DOING[job.role]||'PR work',tone:'33'};

// Work that ends with the console, so quitting waits for it.
export const holding=busy=>new Map([...busy].filter(([,job])=>!job.background));

const reachable=job=>Boolean(job.number||job.on==='release');
const who=job=>job.provider?providerName(job.provider):'BranchValet';
// Names a job, for the list of the agents too.
export const target=job=>job.on==='release'?'Release'+(job.version?' v'+job.version:''):job.number?(job.on==='pr'?'PR':'Issue')+' #'+job.number:'containers';
// Only the phase gives way when the line is too long.
export function jobLines(jobs,width,{frame='',limit=3}={}){
  const shown=jobs.length>limit?jobs.slice(0,Math.max(0,limit-1)):jobs;
  const lines=shown.map((job,i)=>{
    const before=(frame?frame+' ':'')+who(job)+' · '+(job.on==='other'?'':target(job)+' · '),time=job.started?' · '+duration(Date.now()-job.started):'',jump=i===0&&jobs.some(reachable)?'   [g] Go to it':'';
    // The container is the first to go when there is no room for all.
    const place=job.container?' · '+shortContainer(job.container):'',after=time+((before+job.phase+time+place+jump).length<=width?place:'')+jump;
    return cut(before+cut(job.phase,Math.max(8,width-before.length-after.length))+after,width);
  });
  if(jobs.length>shown.length&&limit>0)lines.push(cut('  +'+(jobs.length-shown.length)+' more running'+(shown.length||!jobs.some(reachable)?'':'   [g] Go to them'),width));
  return lines;
}

// The views, each with the number that opens it. tabs: {active, items: [[id, text]]}.
function tabLine({active,items},width){
  // The menus do not repeat the views, so a narrow terminal loses the counts first.
  if(items.reduce((sum,[,text])=>sum+text.length+7,-1)>width)items=items.map(([id,text])=>[id,text.replace(/ [(·⠁-⣿].*/,'')]);
  const cells=items.map(([id,text],i)=>[id===active,(id===active?'‹':' ')+'['+(i+1)+'] '+text+(id===active?'›':' ')]),plain=cells.map(([,text])=>text).join('│');
  if(plain.length>width)return color(cut(plain,width),'36');
  return cells.map(([on,text])=>color(text,on?'30;103':'36')).join(color('│','90'));
}
function titleLine(title,update,width,tone){
  const room=width-stringWidth(update)-3;
  if(!update||room<20)return color(cut(title,width),tone);
  return color(cut(title,room),tone)+' '.repeat(width-1-Math.min(room,cut(title,room).length)-stringWidth(update))+color(update,'1;93');
}
// The top of the three lists: what is open, what waits for you, how dispatch stands and
// one line per job. updated is when GitHub was last read, every so many seconds.
// update is the notice of a new version, at the right end of the title. keys: whether U and
// J work in this view. list: whether each job has a line under the header.
export function headerLines({update='',title,running,auto,paused,awake,wait,system,updated,polling,seconds,jobs,error,frame,limit,tabs,keys=true,list=true},width){
  return [...(tabs?[tabLine(tabs,width)]:[]),titleLine((running?frame+' ':'')+title,update,width,auto?'97;105':'1;36'),
    ...(wait?[color(cut(wait,width),'1;93')]:[]),
    ...(system?[color(cut(system,width),'1;31')]:[]),
    'Poll '+updated+(polling?' (running)':'')+' / '+seconds+'s  |  '+(auto?color(' 🚀 AUTO ON ','97;105'):' auto OFF ')+'  |  dispatch '+(paused?'PAUSED':'enabled')+(awake?'  |  awake':'')+
      (keys?'  |  U approvals · J jobs':'')+'  |  agents '+jobs.filter(job=>job.number||job.agent).length+(error?'  |  '+cut(oneLine(error),50):''),
    ...(list?jobLines(jobs,width,{frame,limit}).map(line=>color(line,'1;33')):[])];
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
  const places=jobs.filter((job,i)=>reachable(job)&&jobs.findIndex(x=>x.on===job.on&&x.number===job.number)===i);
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
export function stillRunning(all){
  // Other work, such as a choice of agent, belongs to this console and ends with it.
  const jobs=all.filter(job=>job.on!=='other');
  if(!jobs.length)return '';
  return ['These go on without the console. Open it again to see how they went:',...jobs.map(job=>'  '+who(job)+' · '+target(job)+' · '+job.phase.split(' · ')[0])].join('\n')+'\n';
}

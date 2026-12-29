// Step-by-step flow diagrams shared by the push pipeline and workflow views.
import {color,loadingFrame} from './dashboard.mjs';
import {textLines} from './markdown.mjs';
import {lastStep} from './issue-status.mjs';

const ICONS={passed:'✓',failed:'✗',held:'!',pending:'○',skipped:'–'};
const TONES={passed:'32',failed:'31',held:'35',running:'33',pending:'90',skipped:'90'};
const WORDS={passed:'passed',failed:'failed',held:'needs your decision',pending:'waiting',skipped:'skipped',running:'running'};

// A detail such as "Waiting for codex" or "Review requested" already says that
// nothing runs yet, or that it does.
const runningText=detail=>!detail?WORDS.running:/running|waiting|requested|pending/i.test(detail)?detail:WORDS.running+' · '+detail;

export function duration(ms){
  const seconds=Math.max(0,Math.floor(ms/1000));
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}

const dayOf=at=>new Date(at).toLocaleDateString('en-US',{month:'short',day:'numeric'}),clockOf=at=>new Date(at).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
// When something happened, such as "Dec 29 17:05, 17:20, Dec 30 09:10". In less room, the
// oldest ones are left out first, and then all of them.
export function moments(times,room=Infinity){
  for(let from=0;from<times.length;from++){
    const text=(from?'…, ':'')+times.slice(from).map((at,i,list)=>(i&&dayOf(list[i-1])===dayOf(at)?'':dayOf(at)+' ')+clockOf(at)).join(', ');
    if(text.length<=room)return text;
  }
  return '';
}

// steps: [{name, status, detail, started, ended}] where status is pending,
// running, passed, failed, held or skipped. times: when each round of a step that repeats
// was, instead of how long it took, and count how many there are. children are shown below their step, and
// notes, which take as many lines as they need, below both.
export function flowLines(steps,{width=80,now=Date.now(),styled=true,frame=loadingFrame()}={}){
  const paint=(text,tone)=>styled?color(text,tone):text;
  const nameOf=step=>step.name+(step.count>1?' ×'+step.count:'');
  const nameWidth=Math.min(24,Math.max(...steps.flatMap(step=>[nameOf(step).length,...(step.children||[]).map(child=>child.name.length+2)]),4)+2);
  const lines=[];
  function describe(step,indent){
    const status=step.status||'pending';
    const icon=status==='running'?frame:ICONS[status]||'○';
    const time=step.started&&!step.times?.length?' · '+duration((step.ended||now)-step.started):'';
    const detail=(status==='running'?runningText(step.detail):step.detail||WORDS[status])+(status==='pending'||status==='skipped'?'':time);
    const most=Math.max(0,width-(indent?6:1)),line=icon+(indent?' ':'  ')+nameOf(step).padEnd(nameWidth-(indent?2:0))+detail,when=step.times?.length?moments(step.times,most-line.length-3):'';
    const text=(line+(when?' · '+when:'')).slice(0,most);
    return paint(text,status==='running'?'1;'+TONES.running:TONES[status]);
  }
  steps.forEach((step,i)=>{
    const last=i===steps.length-1,tone=step.status==='passed'?TONES.passed:TONES.pending;
    lines.push(' '+describe(step));
    step.children?.forEach((child,n)=>lines.push(paint((last?'  ':' │')+'  '+(n<step.children.length-1?'├':'└')+' ',tone)+describe(child,true)));
    for(const note of step.notes||[])for(const line of textLines(note,width-7))lines.push(paint(last?'  ':' │',tone)+'    '+paint(line,TONES.pending));
    if(!last)lines.push(paint(' │',tone));
  });
  return lines;
}

// What happens now, for the fixed line above a flow: {before, phase, after}, or
// null when nothing runs. An agent's own steps count before anything else.
export function nowLine(steps,{frame=loadingFrame(),now=Date.now()}={}){
  const active=steps.filter(step=>step.status==='running');
  const step=active.find(step=>step.children)||active.find(step=>step.started)||active[0];
  if(!step)return null;
  const child=step.children?.find(item=>item.status==='running'),at=child||step;
  // The detail of a step with children, and of a review, starts with who works on it.
  const [first,...rest]=(step.detail||'').split(' · '),who=step.agent||(child||rest.length&&step.name==='Review'?first:'');
  const detail=child?child.detail:who&&!step.agent?rest.join(' · '):step.detail;
  const total=child?step.started:step.since;
  return {before:frame+' Now  '+(who?who+' · ':''),phase:[at.name,detail===at.name?'':detail].filter(Boolean).join(' · ').replace(/\s+/g,' '),
    after:(at.started?' · '+duration(now-at.started):'')+(total&&total!==at.started?' · total '+duration(now-total):'')};
}

// One-line summary such as "✓ Security ─ ⠋ Tests ─ ○ Push". Active children
// follow their step in parentheses.
export function flowSummary(steps,{frame=loadingFrame()}={}){
  const one=step=>(step.status==='running'?frame:ICONS[step.status||'pending'])+' '+(step.short||step.name);
  return steps.map(step=>[one(step),...(step.children||[]).filter(child=>['running','held'].includes(child.status)).map(child=>'('+one(child)+')')].join(' ')).join(' ─ ');
}

// Status icons only, for table columns.
export const flowIcons=steps=>steps.map(step=>step.status==='running'?'▶':ICONS[step.status||'pending']).join(' ');

// The same checks run twice: before the agent starts, as part of Prepare, and on
// what it submits. CHECK names the ones that can belong to either.
const CHECK=/^(?!Updating from ).*(?:manifest|Privacy|Security|OSV|audit|Dependency approval)/i,PRIVACY=2,SECURITY=3,VERIFICATION=4;
// These stages start a wait for you, not a check.
const WAIT=/^(Privacy review|Security review|Dependency approval)$/;
const PHASES=[
  {name:'Prepare',match:/^Updating from |^Checking what|Dependenc|manifest|Privacy|Security|OSV|audit|Installing|Resolving|Checking PR|version|Waiting for resources/i},
  {name:'Implementation',match:/Implementation|Development tests|Self-review|Simplification|Repair|Interactive|Discussion/i},
  {name:'Privacy',match:/^$/},
  {name:'Security',match:/^$/},
  {name:'Verification',match:/Verification|isolated tests/i},
  {name:'Publication',match:/Publication|Published|Push/i}
];

// Maps the recorded workflow stage onto the implementation pipeline. live:false
// says that no agent works on it, so an unfinished step was interrupted.
export function workflowSteps(state,{live=true}={}){
  if(!state?.stage)return [];
  const phaseOf=name=>/^Proposal privacy/.test(name)?SECURITY:/^Proposal/.test(name)?VERIFICATION:PHASES.findIndex(phase=>phase.match.test(name));
  // A generic hold such as "Awaiting user review" belongs to the last recorded step.
  let index=phaseOf(state.stage);
  for(const event of [...(state.events||[])].reverse()){if(index>=0)break;index=phaseOf(event.name);}
  index=Math.max(0,index);
  // The events of this run say whether the agent had already worked.
  // submitted says that it had finished in an earlier run and you accepted the findings.
  const events=(state.events||[]).slice((state.events||[]).findLastIndex(event=>event.name==='Dependencies')+1);
  if(index===0){
    const run=events.map(event=>event.name),last=[...run,state.stage].findLast(name=>phaseOf(name)===0)||'';
    if(state.pending?.submission||state.submitted||CHECK.test(last)&&run.some(name=>phaseOf(name)===1)){
      const check=[...run,state.stage].findLast(name=>CHECK.test(name))||'';
      index=!check||/privacy/i.test(check)?PRIVACY:SECURITY;
    }
  }
  // When each check of the submitted work started and ended.
  const from=events.findLastIndex(event=>phaseOf(event.name)===1||/^Updating from /.test(event.name))+1,times=new Map();
  if(from||state.submitted||state.pending?.submission)for(const [i,event] of events.slice(from).entries()){
    const phase=!CHECK.test(event.name)?0:/privacy/i.test(event.name)?PRIVACY:SECURITY;
    if(!phase||WAIT.test(event.name))continue;
    times.set(phase,{started:times.get(phase)?.started??event.time,ended:events[from+i+1]?.time??(state.held||!live||state.interrupted?state.updated:undefined)});
  }
  const cut=!state.held&&(!live||state.interrupted);
  const done=state.stage==='Published'||/pushed by agent/i.test(state.stage);
  return PHASES.map((phase,i)=>({
    name:phase.name,
    ...(done||i<=index?times.get(i):{}),
    status:done||i<index?'passed':i>index?'pending':
      state.held?(state.pending&&!state.decision?'held':'failed'):/^Nothing to fix|ended without/.test(state.stage)?'skipped':cut?'held':'running',
    detail:i===index&&!done?(state.interrupted||cut?'Interrupted during '+(lastStep(state)||state.stage):state.held&&state.stage==='Awaiting user review'&&lastStep(state)?'Stopped at '+lastStep(state):state.stage):undefined
  }));
}

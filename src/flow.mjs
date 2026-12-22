// Step-by-step flow diagrams shared by the push pipeline and workflow views.
import {color,loadingFrame} from './dashboard.mjs';

const ICONS={passed:'✓',failed:'✗',held:'!',pending:'○',skipped:'–'};
const TONES={passed:'32',failed:'31',held:'35',running:'33',pending:'90',skipped:'90'};
const WORDS={passed:'passed',failed:'failed',held:'needs your decision',pending:'waiting',skipped:'skipped',running:'running'};

export function duration(ms){
  const seconds=Math.max(0,Math.floor(ms/1000));
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}

// steps: [{name, status, detail, started, ended}] where status is pending,
// running, passed, failed, held or skipped.
export function flowLines(steps,{width=80,now=Date.now(),styled=true,frame=loadingFrame()}={}){
  const paint=(text,tone)=>styled?color(text,tone):text;
  const nameWidth=Math.min(24,Math.max(...steps.map(step=>step.name.length),4)+2);
  const lines=[];
  steps.forEach((step,i)=>{
    const status=step.status||'pending';
    const icon=status==='running'?frame:ICONS[status]||'○';
    const time=step.started?' · '+duration((step.ended||now)-step.started):'';
    const detail=(step.detail||WORDS[status])+(status==='pending'||status==='skipped'?'':time);
    const text=(' '+icon+'  '+step.name.padEnd(nameWidth)+detail).slice(0,width);
    lines.push(paint(text,status==='running'?'1;'+TONES.running:TONES[status]));
    if(i<steps.length-1)lines.push(paint(' │',status==='passed'?TONES.passed:TONES.pending));
  });
  return lines;
}

// One-line summary such as "✓ Security ─ ⠋ Tests ─ ○ Push".
export function flowSummary(steps,{frame=loadingFrame()}={}){
  return steps.map(step=>(step.status==='running'?frame:ICONS[step.status||'pending'])+' '+(step.short||step.name)).join(' ─ ');
}

// Status icons only, for table columns.
export const flowIcons=steps=>steps.map(step=>step.status==='running'?'▶':ICONS[step.status||'pending']).join(' ');

const PHASES=[
  {name:'Prepare and security',match:/Dependenc|manifest|Security|OSV|audit|Installing|Resolving|Checking PR|version|Waiting for resources/i},
  {name:'Implementation',match:/Implementation|Development tests|Self-review|Simplification|Repair|Interactive|Discussion/i},
  {name:'Verification',match:/Verification|isolated tests/i},
  {name:'Publication',match:/Publication|Published|Push/i}
];

// Maps the recorded workflow stage onto the implementation pipeline.
export function workflowSteps(state){
  if(!state?.stage)return [];
  const phaseOf=name=>/^Proposal/.test(name)?2:PHASES.findIndex(phase=>phase.match.test(name));
  // A generic hold such as "Awaiting user review" belongs to the last recorded step.
  let index=phaseOf(state.stage);
  for(const event of [...(state.events||[])].reverse()){if(index>=0)break;index=phaseOf(event.name);}
  index=Math.max(0,index);
  const done=state.stage==='Published'||/pushed by agent/i.test(state.stage);
  return PHASES.map((phase,i)=>({
    name:phase.name,
    status:done||i<index?'passed':i>index?'pending':
      state.held?(state.pending&&!state.decision?'held':'failed'):/^Nothing to fix|ended without/.test(state.stage)?'skipped':'running',
    detail:i===index&&!done?state.stage:undefined
  }));
}

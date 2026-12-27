import test from 'node:test';
import assert from 'node:assert/strict';
import {nowLine,flowLines,flowSummary,workflowSteps,duration} from '../src/flow.mjs';
import {screen} from '../src/dashboard.mjs';

test('flow lines show each step with its status, activity and elapsed time',()=>{
  const steps=[
    {name:'Security checks',status:'passed',started:1000,ended:13000,detail:'No blocking findings'},
    {name:'Isolated tests',status:'running',started:1000,detail:'Running npm test'},
    {name:'Push and comment',status:'pending'}
  ];
  const lines=flowLines(steps,{styled:false,now:66000,frame:'*'});
  assert.deepEqual(lines,[
    ' ✓  Security checks   No blocking findings · 0:12',' │',
    ' *  Isolated tests    Running npm test · 1:05',' │',
    ' ○  Push and comment  waiting']);
  assert.equal(flowSummary(steps.map((s,i)=>({...s,short:['Security','Tests','Push'][i]})),{frame:'*'}),'✓ Security ─ * Tests ─ ○ Push');
  assert.equal(duration(3725000),'62:05');
  const detail=text=>flowLines([{name:'Work',status:'running',detail:text}],{styled:false,frame:'*'})[0].trim();
  assert.deepEqual(['Self-review',undefined,'Waiting for codex · busy'].map(detail),['*  Work  running · Self-review','*  Work  running','*  Work  Waiting for codex · busy']);
});

test('workflow stages map onto the implementation pipeline, including holds',()=>{
  const status=state=>workflowSteps(state).map(s=>s.status).join(' ');
  assert.equal(status({stage:'Security scan · inspecting changes and Git hooks'}),'running pending pending pending pending pending');
  assert.equal(status({stage:'Self-review'}),'passed running pending pending pending pending');
  assert.equal(status({stage:'Verification 2/3'}),'passed passed passed passed running pending');
  assert.equal(status({stage:'Published'}),'passed passed passed passed passed passed');
  assert.equal(status({stage:'Pushed by agent'}),'passed passed passed passed passed passed');
  assert.equal(status({stage:'Security review',held:true,pending:{items:[]}}),'held pending pending pending pending pending');
  assert.equal(status({stage:'Awaiting user review',held:true,events:[{name:'Implementation'},{name:'Self-review'}]}),'passed failed pending pending pending pending');
  assert.deepEqual(workflowSteps({}),[]);
});

test('the same check belongs to Prepare before the agent works, and to its own step afterwards',()=>{
  const failed=(names,more={})=>workflowSteps({stage:'Awaiting user review',held:true,events:names.map(name=>({name})),...more}).find(step=>['failed','held'].includes(step.status))?.name;
  const scan='Security scan · inspecting changes and Git hooks',earlier=['Dependencies','Implementation',scan,'Published'];
  assert.equal(failed(['Dependencies','Checking package manifests',scan]),'Prepare');
  assert.equal(failed(['Dependencies','Implementation','Self-review','Checking package manifests',scan]),'Security');
  assert.equal(failed([...earlier,'Dependencies',scan]),'Prepare','an earlier run does not count');
  assert.equal(failed(['Dependencies','Implementation','Checking package manifests','Dependency approval'],{stage:'Dependency approval',pending:{kind:'dependencies',items:[]}}),'Security');
  assert.equal(failed(['Dependencies','Privacy review'],{stage:'Privacy review',pending:{kind:'privacy',items:[],submission:{ready:true}}}),'Privacy','submitted work that was checked again');
  assert.equal(failed(['Dependencies','Implementation','Privacy scan · checking every unpublished commit']),'Privacy');
  assert.equal(failed(['Dependencies','Installing dependencies']),'Prepare');
});

test('accepting a finding of finished work continues at its check, with the time of each one',()=>{
  const at=(time,name)=>({time,name}),privacy='Privacy scan · checking every unpublished commit',security='Security scan · inspecting changes and Git hooks';
  const events=[at(1,'Dependencies'),at(2,'Implementation'),at(1000,privacy),at(5000,'Privacy review'),at(60000,'Dependencies')];
  const steps=(stage,more=[],state={})=>workflowSteps({stage,submitted:true,events:[...events,...more],...state}).map(step=>[step.status,step.started,step.ended]);
  assert.deepEqual(steps('Dependencies').map(([status])=>status).join(' '),'passed passed running pending pending pending');
  const later=steps(security,[at(61000,privacy),at(64000,security)]);
  assert.deepEqual(later.map(([status])=>status).join(' '),'passed passed passed running pending pending');
  assert.deepEqual(later.slice(2,4),[['passed',61000,64000],['running',64000,undefined]]);
  // The wait for your decision is not part of the check.
  const held=workflowSteps({stage:'Privacy review',held:true,updated:9000,pending:{kind:'privacy',items:[],submission:{ready:true}},events:events.slice(0,4)})[2];
  assert.deepEqual([held.status,held.started,held.ended],['held',1000,5000]);
});

test('the screen writer repaints only changed rows and redraws fully after a reset or resize',()=>{
  const writes=[],terminal=screen(text=>writes.push(text));
  terminal.paint('a\nb\nc',10,3);
  assert.match(writes[0],/\x1b\[2J/);
  assert.equal(terminal.paint('a\nb\nc',10,3),0);
  assert.equal(writes.length,1);
  terminal.paint('a\nB\nc',10,3);
  assert.equal(writes[1],'\x1b[2;1HB\x1b[0m');
  terminal.paint('a\nB\nc',12,3);
  assert.match(writes[2],/\x1b\[2J/);
  terminal.reset();terminal.paint('a\nB\nc',12,3);
  assert.match(writes[3],/\x1b\[2J/);
});

test('children appear below their step, and in the summary while active',()=>{
  const steps=[{name:'Review',status:'failed',detail:'Changes requested',children:[{name:'Address feedback',status:'running',detail:'Claude · Implementation'}]},{name:'Merge',status:'pending'}];
  assert.deepEqual(flowLines(steps,{styled:false,frame:'*'}),[
    ' ✗  Review              Changes requested',' │  └ * Address feedback  running · Claude · Implementation',' │',
    ' ○  Merge               waiting']);
  assert.ok(flowLines(steps,{styled:false,frame:'*',width:30}).every(line=>line.length<=30));
  assert.equal(flowSummary(steps,{frame:'*'}),'✗ Review (* Address feedback) ─ ○ Merge');
});
test('the line above the flow says who works, on which step and for how long',()=>{
  const now=601000,say=steps=>{const line=nowLine(steps,{frame:'*',now});return line&&line.before+line.phase+line.after;};
  const review={name:'Review',status:'failed',detail:'Changes requested'},tests={name:'Tests',status:'running',detail:'CI running'};
  const changes=child=>({name:'Changes requested',status:'running',detail:'Claude',started:1000,children:[{name:'Prepare',status:'passed'},child]});
  assert.equal(say([tests,review,changes({name:'Self-review',status:'running',started:481000})]),'* Now  Claude · Self-review · 2:00 · total 10:00');
  assert.equal(say([changes({name:'Make the changes',status:'running',detail:'Repair 1/2',started:481000})]),'* Now  Claude · Make the changes · Repair 1/2 · 2:00 · total 10:00');
  assert.equal(say([changes({name:'Prepare',status:'running',started:1000})]),'* Now  Claude · Prepare · 10:00','the same time is not said twice');
  assert.equal(say([{name:'Review',status:'running',detail:'Codex · Independent review',started:1000}]),'* Now  Codex · Review · Independent review · 10:00');
  assert.equal(say([tests]),'* Now  Tests · CI running');
  assert.equal(say([review,{name:'Merge',status:'pending'}]),null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {stripVTControlCharacters as plain} from 'node:util';
import {issueFlowLines,issueNow,nextStep} from '../src/issue-flow.mjs';
import {workState} from '../src/dashboard.mjs';
import {dashboard as s,key,menuRows} from '../src/dispatcher.mjs';

const providers=['agent:claude','agent:codex'];
const input=(labels,extra={})=>({number:32,title:'Robot',labels,work:workState(labels,providers),state:{history:[]},running:'',auto:false,canDiscuss:true,prs:[],prsLoaded:true,prLines:[],...extra});
const show=(labels,extra)=>plain(issueFlowLines(input(labels,extra),100).join('\n'));

test('every issue shows its whole path and what is missing',()=>{
  const both=show(['agent:claude','agent:codex','status:ready']);
  assert.match(both,/Next: 2 agents are assigned: Claude and Codex\. Keep one · l/);
  assert.match(both,/✗ +Ready +more than one agent[\s\S]*○ +Implementation[\s\S]*○ +Pull request[\s\S]*○ +Review[\s\S]*○ +Merge/);
  assert.match(show([]),/Next: Mark it ready and choose an agent · l/);
  assert.match(show(['agent:codex']),/Next: Mark it ready · l/);
  assert.match(show(['agent:codex','status:ready']),/Next: Start Codex · w[\s\S]*✓ +Ready +Codex/);
  assert.match(show(['agent:codex','status:ready'],{auto:true}),/Auto starts it on the next poll/);
  assert.match(show(['agent:codex','status:in-review']),/no open pull request[\s\S]*– +Implementation +no record on this computer/);
  assert.match(show(['status:ready']),/Choose an agent and start · w/);
});
test('a stopped step names its reason and key, a running one asks for nothing',()=>{
  const state={provider:'codex',stage:'Security review',held:true,failures:1,history:[],updated:1,events:[],reason:'Risky script',pending:{kind:'security',items:[1]}};
  const held=show(['agent:codex','status:in-progress'],{state});
  assert.match(held,/Next: Decide how the work continues · U[\s\S]*! +Prepare +Security review[\s\S]*Agent work[\s\S]*Risky script/);
  assert.match(nextStep(input(['agent:codex','status:in-progress'],{state:{...state,pending:undefined}})),/· D, or continue the work · w/);
  const busy=show(['agent:codex','status:in-progress'],{running:'codex · running',state:{...state,held:false,pending:undefined,stage:'Implementation'}});
  assert.match(busy,/codex · running[\s\S]*▶ +Implementation/);assert.doesNotMatch(busy,/Next:/);
});
test('work that starts shows as running before it records anything',()=>{
  const flow=extra=>show(['agent:codex','status:in-progress'],{running:'codex · running',since:1000,...extra});
  assert.match(flow(),/▶ +Prepare +running · Starting the agent[\s\S]*○ +Implementation +waiting/);
  const old={provider:'codex',stage:'Published',failures:0,history:[],updated:900,events:[]};
  assert.match(flow({state:old}),/▶ +Prepare +running/,'the record is from an earlier run');
  assert.match(flow({state:{...old,stage:'Self-review',updated:1100}}),/✓ +Prepare[\s\S]*▶ +Implementation +running · Self-review/);
  assert.doesNotMatch(show(['status:in-review'],{running:'claude · independent review',reviewing:true,state:{...old,stage:'Implementation'}}),/Implementation +running/,'a review does not implement');
});
test('an open pull request follows the work with its own steps',()=>{
  const state={provider:'codex',stage:'Published',failures:0,history:[],updated:1,events:[]};
  const text=show(['agent:codex','status:in-review'],{state,prs:[{number:40}],prNext:'Approve and merge on GitHub · f, then o',prLines:['PR #40 · Robot']});
  assert.match(text,/✓ +Publication[\s\S]*✓ +Pull request +#40 open[\s\S]*PR #40 · Robot[\s\S]*Agent work/);
  assert.match(text,/^#32 · Robot\nNext: Approve and merge on GitHub · o\n/);
});
test('f opens the flow without a pull request and highlights its button',()=>{
  s.runners.clear();s.labelPicker=null;s.menuMode='main';s.sel=0;s.issues=[{number:32,title:'x',labels:['status:ready']}];
  const button=()=>menuRows().flat().find(item=>item.shortcut==='f');
  assert.deepEqual([button().label,button().active],['Flow',false]);
  key('f');assert.equal(button().active,true);key('\x1b');assert.equal(button().active,false);
  // Three presses: below the list, over the list, closed.
  key('f');assert.equal(s.flow,true);
  key('f');assert.equal(s.flow,'full');assert.equal(button().active,true);
  key('\x1b[B');assert.deepEqual([s.sel,s.detailScroll],[0,1],'the arrows scroll while the list is hidden');
  key('f');assert.deepEqual([s.flow,s.detailScroll],[false,0]);
  key('f');key('f');key('\x1b');assert.equal(s.flow,false,'Esc also closes the full flow');
});
test('requested changes collapse the first version of an issue until E',()=>{
  const state={provider:'codex',stage:'Published',failures:0,history:[],updated:1,events:[]};
  const flow=extra=>show(['agent:codex','status:in-review'],{state,prs:[{number:40}],prLines:['PR #40 · Robot'],changes:{name:'Changes requested',status:'running'},...extra});
  assert.match(flow(),/✓ +First version +Published · E shows its steps[\s\S]*✓ +Pull request +#40 open/);assert.doesNotMatch(flow(),/Verification +passed/);
  assert.match(flow({allSteps:true}),/✓ +Verification +passed/);
  assert.match(flow({changes:undefined}),/✓ +Verification +passed/);
  // Sent back with w: the new run is in the section of the pull request.
  const again={state:{...state,stage:'Implementation'},running:'codex · running'};
  assert.match(flow({...again,changes:{issue:32}}),/First version[\s\S]*PR #40 · Robot[\s\S]*Agent work/);
  assert.match(flow(again),/▶ +Implementation/,'work that is not about the changes stays visible');
  assert.match(flow({running:'codex · running',since:5,changes:{issue:32}}),/▶ +Prepare +running · Starting the agent/);
});
test('the line above the flow follows the agent of the issue',()=>{
  const say=(state,changes)=>{const line=issueNow({state,agent:'agent:codex',since:1000,changes,number:32},{frame:'*',now:61000});return line&&line.before+line.phase+line.after;};
  const state={provider:'codex',stage:'Self-review',history:[],updated:31000,events:[]};
  assert.equal(say(state),'* Now  Codex · Implementation · Self-review · 0:30 · total 1:00');
  assert.equal(say({...state,updated:900}),'* Now  Codex · Prepare · Starting the agent · total 1:00','the record is from an earlier run');
  assert.equal(say(state,{issue:32,status:'running'}),null,'the pull request shows the steps of this work');
  assert.match(say(state,{status:'pending'}),/Implementation/);
});

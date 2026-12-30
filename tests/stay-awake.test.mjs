import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {agentsWorking,choosing,dashboard as s,linkedPrs,pullWork,limitsOver,queuedWork} from '../src/dispatcher.mjs';
import {headerLines} from '../src/running-work.mjs';
import {GRACE,LONGEST,queueHold,stayAwake} from '../src/stay-awake.mjs';
import {workflow} from '../src/workflow.mjs';

function fake(){
  const calls=[];
  const run=(file,args)=>{const child=Object.assign(new EventEmitter(),{unref(){},killed:false,kill(){this.killed=true;}});calls.push({file,args,child});return child;};
  return {calls,run};
}

test('one caffeinate runs while it is needed, tied to this process',()=>{
  const {calls,run}=fake(),awake=stayAwake({platform:'darwin',wanted:true,run,pid:42});
  assert.equal(awake.set(false),false);assert.equal(calls.length,0);
  assert.equal(awake.set(true),true);awake.set(true);
  assert.deepEqual(calls.map(({file,args})=>[file,args]),[['/usr/bin/caffeinate',['-i','-w','42']]]);
  assert.equal(awake.set(false),false);assert.ok(calls[0].child.killed);
  awake.set(true);calls[0].child.emit('exit');awake.set(true);
  assert.equal(calls.length,2,'the end of the old one does not touch the new one');
  calls[1].child.emit('exit');awake.set(true);assert.equal(calls.length,3,'started again if something ended it');
});

test('other systems, the setting and a missing program leave sleep alone',()=>{
  const {calls,run}=fake(),said=[];
  assert.equal(stayAwake({platform:'linux',wanted:true,run}).set(true),false);
  assert.equal(stayAwake({platform:'darwin',wanted:false,run}).set(true),false);
  assert.equal(calls.length,0);
  const awake=stayAwake({platform:'darwin',wanted:true,run,say:text=>said.push(text)});
  awake.set(true);calls[0].child.emit('error',Error('gone'));
  assert.equal(awake.set(true),false);assert.equal(calls.length,1);assert.deepEqual(said,['The Mac can go to sleep while agents work: gone']);
});

test('waiting work counts until it is stuck, and a usage limit counts until it resets',()=>{
  let time=1e9;
  const hold=queueHold({now:()=>time}),work=[{id:'work 1',until:0}];
  assert.equal(hold(false,[]),false);assert.equal(hold(false,work),true);
  time+=GRACE-1;assert.equal(hold(false,work),true);
  time+=1;assert.equal(hold(false,work),false,'nothing started');
  assert.equal(hold(false,[...work,{id:'work 2',until:0}]),true,'the queue changed');
  time+=GRACE;assert.equal(hold(true,work),true,'an agent works again');
  const until=time+LONGEST+1,limited=[{id:'work 1',until}];
  assert.equal(hold(false,limited),false,'too far away');
  time+=1;assert.equal(hold(false,limited),true);
  time=until;assert.equal(hold(false,work),true,'time to start after the reset');
});

test('the queue is what Auto Send would start, and discussions do not count as work',t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'stay-awake-')),old=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(old===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=old;
    Object.assign(s,{issues:[],autoDispatch:false,paused:false});s.runners.clear();pullWork.busy.clear();linkedPrs().set([]);fs.rmSync(dir,{recursive:true,force:true});});
  const issue=(number,...labels)=>({number,title:'T',labels:labels.map(name=>({name}))}),ids=()=>queuedWork().map(item=>item.id);
  Object.assign(s,{repo:'o/r',autoDispatch:true,paused:false,recovered:true,issues:[
    issue(45,'agent:claude','status:ready','model:standard'),issue(46,'agent:codex','status:in-review'),issue(47,'agent:codex','status:in-review','review:complete'),
    issue(48,'status:ready'),issue(49,'agent:claude','status:in-progress')]});
  s.runners.clear();linkedPrs().set([]);
  assert.deepEqual(ids(),['choose 48 agent:claude','work 45 agent:claude','review 46 agent:claude']);
  const resetsAt=Date.now()+3600000;
  workflow('o/r',49).save({stage:'Awaiting user review',held:true,provider:'claude',reason:'x',updated:Date.now(),history:[],failures:0,events:[],limit:{provider:'claude',resetsAt}});
  assert.deepEqual(ids(),['choose 48 agent:claude','work 45 agent:codex','work 49 agent:claude','review 46 agent:claude'],'another agent takes what was not begun');
  assert.ok(queuedWork().every(item=>item.id==='work 45 agent:codex'?!item.until:item.until>=resetsAt));
  limitsOver('agent:codex');assert.equal(workflow('o/r',49).read().limit.resetsAt,resetsAt,'the limit of another agent stays');
  // After a new sign-in, which can be another plan, nothing waits for the old limit.
  limitsOver('agent:claude');
  assert.ok(queuedWork().every(item=>!item.until),'the old limit holds nothing');
  assert.deepEqual(ids(),['choose 48 agent:claude','work 45 agent:claude','work 49 agent:claude','review 46 agent:claude'],'the work it stopped goes on');
  s.paused=true;assert.deepEqual(ids(),[]);s.paused=false;s.autoDispatch=false;assert.deepEqual(ids(),[]);

  assert.equal(agentsWorking(),false);
  s.runners.set('a',{id:'a',issue:45,agent:'agent:claude',kind:'discussion',status:'discussing'});
  pullWork.busy.set('codex',{number:7,role:'discussion'});assert.equal(agentsWorking(),false);
  s.runners.set('b',{id:'b',issue:46,agent:'agent:codex',kind:'work',status:'running'});assert.equal(agentsWorking(),true);
  s.runners.clear();pullWork.busy.set('claude',{number:8,role:'review'});assert.equal(agentsWorking(),true);
  pullWork.busy.clear();choosing.set(48,{});assert.equal(agentsWorking(),true,'Opus reads an issue');choosing.clear();
});

test('the header says it',()=>{
  const line=awake=>headerLines({title:'x',jobs:[],updated:'now',seconds:60,awake},200)[1];
  assert.match(line(true),/enabled  \|  awake  \|/);assert.doesNotMatch(line(false),/awake/);
});

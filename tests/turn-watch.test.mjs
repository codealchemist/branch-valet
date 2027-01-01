import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {turns} from '../src/agent-capacity.mjs';
import {dashboard as s,linkedPrs,pullWork,rowStatus} from '../src/dispatcher.mjs';
import {consoleWork,createConsole} from '../src/pr-console.mjs';
import {registry} from '../src/resource-registry.mjs';
import {probe} from '../src/turn-probe.mjs';
import {jobFor,longStatus,turnFigures,turnText} from '../src/turn-view.mjs';
import {causeOf,defaults,history,limits,normalFor,quietWindow,stageOf,turnWatch,watched} from '../src/turn-watch.mjs';

const MIN=60000,plain=text=>text.replace(/\x1b\[[0-9;]*m/g,'');
function folder(t){
  const dir=fs.mkdtempSync(join(tmpdir(),'turns-')),saved=process.env.DISPATCH_STATE_DIR,path=process.env.PATH;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{process.env.PATH=path;if(saved===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=saved;fs.rmSync(dir,{recursive:true,force:true});});
  return dir;
}
// A turn with a simulated clock. see is what the container answers.
function simulate(type='review',runs=[]){
  let time=1000,see={transcript:'1:1',cpu:0,others:[]};
  const added=[],asked=[],published=[];
  const watch=turnWatch({type,agent:'claude'},{now:()=>time,store:{runs:()=>runs,add:async(...run)=>added.push(run)},publish:async turn=>published.push({...turn}),
    look:async options=>{asked.push(options.cause);if(see instanceof Error)throw see;return structuredClone(see);}});
  return {watch,turn:watch.turn,added,asked,published,show:next=>{see=next;},
    sleep:ms=>{time+=ms;},async pass(minutes,step=()=>{}){for(let i=0;i<minutes*2;i++){time+=30000;step(i);await watch.tick();}}};
}

test('the normal duration is fixed until there are 10 finished runs, and stays between two limits',()=>{
  const runs=(count,ms,result='finished')=>Array.from({length:count},(_,i)=>({ms:typeof ms==='function'?ms(i):ms,result}));
  assert.deepEqual(['development','fix','review'].map(type=>normalFor(type,[])/MIN),[45,30,20]);
  assert.equal(normalFor('review',runs(9,50*MIN))/MIN,20);
  assert.equal(normalFor('review',runs(10,i=>(i+20)*MIN))/MIN,28,'9 of 10 runs took this long or less');
  assert.equal(normalFor('review',[...runs(9,50*MIN),...runs(20,50*MIN,'failed'),...runs(20,50*MIN,'stuck')])/MIN,20,'only finished runs count');
  assert.equal(normalFor('review',runs(10,3*MIN))/MIN,15);assert.equal(normalFor('review',runs(10,200*MIN))/MIN,60);
  assert.equal(normalFor('review',[...runs(20,55*MIN),...runs(50,20*MIN)])/MIN,20,'older runs no longer count');
  assert.deepEqual([45,30,20,15,60].map(normal=>quietWindow(normal*MIN)/MIN),[22.5,15,10,10,30]);
  assert.deepEqual([53.9,54,89.9,90].map(active=>stageOf(active*MIN,45*MIN)),['normal','long','long','overdue']);
  assert.throws(()=>limits({...defaults,overdue:1}),/Invalid turn durations/);assert.throws(()=>limits(undefined),/Invalid/);
});

test('a silent agent that uses the CPU or writes its transcript is active at every stage',async()=>{
  let n=0;const run=simulate();
  await run.pass(45,()=>run.show({transcript:'1:1',cpu:n+=1,others:['npm']}));
  assert.deepEqual([run.turn.stage,run.turn.activity,run.turn.cause],['overdue','active',undefined]);
  const writes=simulate();await writes.pass(30,()=>writes.show({transcript:++n+':1',cpu:0,others:[]}));
  assert.deepEqual([writes.turn.stage,writes.turn.activity],['long','active']);assert.ok(writes.turn.quiet<=2*MIN);
  assert.ok(writes.asked.every(cause=>!cause),'the transcript is not read while it grows');
  await writes.watch.end(true);
  assert.deepEqual([writes.added[0].slice(0,2),writes.added[0][2].ms/MIN,writes.added[0][2].result],[['review','claude'],30,'finished']);
});

test('an agent without progress is stuck from 1.2 times the normal duration, with its likely cause',async()=>{
  const run=simulate();run.show({transcript:'1:1',cpu:0.2,others:['node'],step:'command',command:'npm run dev --token=abc123456'});
  await run.pass(23);assert.deepEqual([run.turn.stage,run.turn.activity],['normal','active']);
  await run.pass(1);assert.deepEqual([run.turn.stage,run.turn.activity,run.turn.cause],['long','stuck','command']);
  assert.match(run.turn.command,/^npm run dev/);assert.doesNotMatch(run.turn.command,/abc123456/);
  run.show({transcript:'2:2',cpu:0.2,others:[]});await run.pass(2);
  assert.deepEqual([run.turn.activity,run.turn.cause,run.turn.command],['active',undefined,undefined],'it moves again');
  run.show({transcript:'2:2',cpu:0.2,others:[],step:'finished'});await run.pass(10);assert.equal(run.turn.activity,'active','one check is not enough');
  await run.pass(2);assert.deepEqual([run.turn.activity,run.turn.cause],['stuck','model']);
  await run.watch.end(true);assert.equal(run.added[0][2].result,'stuck');assert.ok(run.added[0][2].quiet>=20*MIN);
  const slow=simulate();let used=0;await slow.pass(30,()=>slow.show({transcript:'1:1',cpu:used+=0.1,others:[]}));
  assert.equal(slow.turn.activity,'stuck','an idle program that uses a little CPU is not progress');
});

test('each cause',()=>{
  const cause=(step,...others)=>causeOf({step,others});
  assert.deepEqual([cause('command','npm'),cause('command'),cause('finished'),cause('answered','vite'),cause('finished','vite'),cause('answered'),cause(undefined,'x')],
    ['command','lost-command','model','left-running','unknown','unknown','unknown']);
});

test('no answer from Docker or no transcript is unknown, never stuck, and sleep does not count',async()=>{
  const run=simulate();run.show(Error('Docker is not running'));await run.pass(60);
  assert.deepEqual([run.turn.stage,run.turn.activity,run.turn.quiet],['overdue','unknown',undefined]);
  await run.watch.end(false);assert.equal(run.added[0][2].result,'failed');
  const none=simulate();none.show({cpu:0,others:[]});await none.pass(60);assert.equal(none.turn.activity,'unknown');
  const slept=simulate();await slept.pass(5);slept.sleep(8*60*MIN);await slept.pass(1);
  assert.equal(slept.turn.active/MIN,6);assert.equal(slept.turn.stage,'normal');
});

test('durations are kept per type and agent, only for this user',async t=>{
  const dir=join(folder(t),'durations'),store=history(dir);
  await Promise.all(Array.from({length:20},(_,i)=>store.add('review','claude',{ms:i,result:'finished'})));
  await store.add('fix','codex',{ms:7,result:'failed'});
  assert.deepEqual([store.runs('review','claude').length,store.runs('fix','codex'),store.runs('fix','claude')],[20,[{ms:7,result:'failed'}],[]]);
  assert.equal(fs.statSync(join(dir,'turns.json')).mode&0o777,0o600);
  for(let i=0;i<190;i++)await store.add('review','claude',{ms:i});
  assert.equal(store.runs('review','claude').length,200);
});

test('measuring never changes what the turn does, and publishes it for every console',async t=>{
  const dir=folder(t),job={id:'one',kind:'agent',running:true,label:'o/r issue #4',container:'branch-valet-agent-claude'},how={type:'development',agent:'claude',dir:'/workspace/k/issue-4-work'};
  await registry().update(state=>{state.jobs.push(job);});
  assert.equal(await watched(job,how,async()=>{assert.equal(registry().read().jobs[0].turn.normal,45*MIN);return 'result';}),'result');
  await assert.rejects(watched(job,how,async()=>{throw Error('Agent exited 1');}),/Agent exited 1/);
  assert.equal(await watched(job,how,async()=>false),false);
  assert.deepEqual(history().runs('development','claude').map(run=>run.result),['finished','failed','failed']);
  // A broken file of durations must not stop the work.
  fs.writeFileSync(join(dir,'durations','turns.json'),'{broken');
  assert.equal(await watched(job,how,async()=>'still works'),'still works');
});

const jobOf=(turn={},extra={})=>({id:'x',kind:'agent',running:true,created:0,label:'o/r PR #58',container:'branch-valet-agent-codex',...extra,
  turn:{type:'fix',started:0,at:Date.now(),active:40*MIN,normal:30*MIN,activity:'active',quiet:2*MIN,...turn}});
test('the console says how long, since when and on what',()=>{
  assert.match(turnText(jobOf({commit:Date.now()-12*MIN-5})),/^Agent turn 40 min · normal 30 min · Long · active 2 min ago · last commit 12 min ago$/);
  assert.match(turnText(jobOf({active:61*MIN,activity:'stuck',quiet:25*MIN,cause:'command',command:'npm run dev'})),/ · Overdue · no progress for 25 min · probably waiting on a command that does not end: npm run dev$/);
  assert.match(turnText(jobOf({active:5*MIN,at:Date.now()-10*MIN})),/^Agent turn 5 min · normal 30 min · activity unknown$/,'nobody measures it now');
  assert.equal(longStatus(jobOf({active:20*MIN})),undefined);assert.deepEqual(longStatus(jobOf()),{short:'Long',tone:'33'});
  assert.deepEqual([turnText(undefined),turnText({...jobOf(),turn:undefined})],['','']);
  const waits={...jobOf(),turn:undefined,running:false,reason:'development limit'};
  assert.equal(turnText({...waits,created:Date.now()-31*MIN}),'Waiting for 31 min · development limit');assert.equal(turnText({...waits,created:Date.now()-29*MIN}),'');
  const jobs=[jobOf(),jobOf({},{label:'o/r #58 review'}),jobOf({},{label:'o/other PR #58'})];
  assert.equal(jobFor('o/r','issue',58,jobs),jobs[1]);assert.equal(jobFor('o/r','pr',58,jobs),jobs[0]);assert.equal(jobFor('o/r','pr',5,jobs),undefined);
});

test('Duet gets numbers and fixed words, never the command',()=>{
  const [item]=turns([jobOf({active:61*MIN,activity:'stuck',quiet:25*MIN,cause:'command',command:'npm run secret-words'})]).running;
  assert.deepEqual(item,{agent:'codex',kind:'development',on:'pr',number:58,repo:'o/r',type:'fix',activeMinutes:61,normalMinutes:30,stage:'overdue',activity:'stuck',minutesSinceActivity:25,likelyCause:'command'});
  assert.deepEqual(turnFigures(jobOf({type:'my words'})),{});
  assert.equal(turnFigures(jobOf({activity:'stuck',cause:'my words'})).likelyCause,'unknown');
  assert.equal(turnFigures(jobOf({activity:'my words'})).activity,'unknown');
});

test('both lists say Long, and the details explain it',async t=>{
  folder(t);
  t.after(()=>{s.runners.clear();pullWork.busy.clear();s.issues=[];linkedPrs().set([]);});
  await registry().update(state=>{state.jobs.push(jobOf(),jobOf({type:'development',active:100*MIN,normal:45*MIN},{id:'y',label:'o/r issue #7'}));});
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  t.mock.timers.tick(1050);
  s.repo='o/r';const issue={number:7,title:'T',url:'u',labels:['status:in-progress','agent:codex']};s.issues=[issue];
  assert.notEqual(rowStatus(issue,{}).short,'Overdue','nothing runs here');
  s.runners.set(1,{issue:7,agent:'agent:codex',kind:'work',status:'running',started:Date.now()});
  assert.deepEqual(rowStatus(issue,{stage:'Implementation'}),{short:'Overdue',tone:'33'});
  const pr={number:58,title:'A change',url:'u',state:'OPEN',repo:'o/r',isDraft:false,isCrossRepository:false,labels:[],owners:['codex'],headRefName:'x',headRefOid:'h',baseRefOid:'b',baseRefName:'main',author:{login:'x'},mergeable:'MERGEABLE',reviews:[],reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[]};
  const work=consoleWork(),app=createConsole({repo:'o/r',work,paint(){},quit(){},open(){},git:{list:async()=>[pr],view:async()=>pr,discussion:async()=>({comments:[],inline:[]})}});
  await app.refresh();work.busy.set('codex',{number:58,role:'fix',phase:'Addressing reviews',started:Date.now()});
  const frame=plain(app.render(150,40));
  assert.match(frame,/58 .*Long · codex +\? A change/);assert.match(frame,/Agent turn 40 min · normal 30 min · Long · active 2 min ago/);
});

// The probe is the program that runs inside the container.
function look(home,agent,dir,lease='none'){
  const {stdout,stderr}=spawnSync(process.execPath,['-e',probe(agent),lease,agent,dir,'cause'],{encoding:'utf8',env:{...process.env,HOME:home}});
  assert.equal(stderr,'');return JSON.parse(stdout);
}
const write=(file,lines)=>{fs.mkdirSync(dirname(file),{recursive:true});fs.writeFileSync(file,lines.map(line=>JSON.stringify(line)).join('\n')+'\n');};
test('the open step of a Claude session',t=>{
  const home=folder(t),dir='/workspace/key/issue-7-work',file=join(home,'.claude/projects/-workspace/abc.jsonl');
  assert.equal(look(home,'claude',dir).transcript,undefined);
  fs.mkdirSync(join(home,'.branch-valet/key'),{recursive:true});fs.writeFileSync(join(home,'.branch-valet/key/issue-7-work.session'),'abc');
  const user=content=>({type:'user',message:{role:'user',content}}),result=id=>user([{type:'tool_result',tool_use_id:id}]);
  const says=(stop_reason,...content)=>({type:'assistant',message:{content,stop_reason}}),tool=(id,name,input)=>says('tool_use',{type:'tool_use',id,name,input});
  const step=(...lines)=>{write(file,lines);const {step,command,transcript}=look(home,'claude',dir);assert.ok(transcript);return [step,command];};
  assert.deepEqual(step(user('go'),tool('1','Bash',{command:'npm test'})),['command','npm test']);
  assert.deepEqual(step(user('go'),tool('1','Bash',{command:'a'}),tool('2','Bash',{command:'b'}),result('1')),['command','b']);
  assert.deepEqual(step(user('go'),tool('1','Bash',{command:'npm test'}),result('1')),['finished',undefined]);
  assert.deepEqual(step(user('go'),says('end_turn',{type:'text',text:'Done'}),{type:'last-prompt'}),['answered',undefined]);
  assert.deepEqual(step(user('go'),tool('1','WebFetch',{url:'u'})),[undefined,undefined],'not a command');
  assert.deepEqual(step(user('go'),tool('1','Bash',{command:'old'}),user('again')),['finished',undefined],'the earlier turn was cut off');
  assert.deepEqual(step({type:'new-format'}),[undefined,undefined]);
  const before=look(home,'claude',dir).transcript;write(join(dirname(file),'abc/subagents/one.jsonl'),[{a:1}]);
  assert.notEqual(look(home,'claude',dir).transcript,before,'the work of a helper is progress');
});
test('the open step of a Codex session, found by its folder',t=>{
  const home=folder(t),dir='/workspace/key/issue-7-review',file=name=>join(home,'.codex/sessions/2026/12/25',name+'.jsonl');
  const meta=cwd=>({type:'session_meta',payload:{id:'i',cwd}}),event=type=>({type:'event_msg',payload:{type}}),part=payload=>({type:'response_item',payload});
  const call=(id,name,args)=>part({type:'function_call',call_id:id,name,arguments:JSON.stringify(args)}),result=id=>part({type:'function_call_output',call_id:id});
  write(file('other'),[meta('/workspace/key/issue-8-review'),call('9','exec_command',{cmd:'other'})]);
  assert.equal(look(home,'codex',dir).transcript,undefined);
  const step=(...lines)=>{write(file('mine'),[meta(dir),event('task_started'),...lines]);const {step,command}=look(home,'codex',dir);return [step,command];};
  assert.deepEqual(step(call('1','exec_command',{cmd:'npm test'})),['command','npm test']);
  assert.deepEqual(step(call('1','shell',{command:['sh','-c','x']})),['command','sh -c x']);
  assert.deepEqual(step(call('1','exec_command',{cmd:'npm run dev'}),result('1'),call('2','write_stdin',{session_id:1})),['command','npm run dev'],'it waits for the earlier command');
  assert.deepEqual(step(call('1','exec_command',{cmd:'npm test'}),result('1')),['finished',undefined]);
  assert.deepEqual(step(event('task_complete')),['answered',undefined]);
  assert.deepEqual(step(call('1','exec_command',{cmd:'old'}),event('task_started')),['finished',undefined]);
});
test('only the processes of the turn count',{skip:!fs.existsSync('/proc/self/environ')&&'needs Linux, like the container'},async t=>{
  const home=folder(t),start=lease=>spawn(process.execPath,['-e','for(const end=Date.now()+400;Date.now()<end;);console.log(1);setTimeout(()=>{},20000)'],{env:{...process.env,DISPATCH_LEASE:lease},stdio:['ignore','pipe','ignore']});
  const mine=start('mine'),other=start('other');t.after(()=>{mine.kill();other.kill();});
  await Promise.all([mine,other].map(child=>new Promise(resolve=>child.stdout.once('data',resolve))));
  const found=look(home,'claude','/workspace/key/issue-7-work','mine');
  assert.equal(found.others.length,1);assert.ok(found.cpu>=0.3&&found.cpu<5);
  assert.deepEqual([look(home,'claude','/workspace/k/issue-7-work','nobody').others,look(home,'claude','/workspace/k/issue-7-work','nobody').cpu],[[],undefined]);
});

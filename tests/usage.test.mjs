import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {spawnSync,spawn} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {askLimits,begin,lastReading,measured,records,refresh,runRecord,saveReadings,share,weigh} from '../src/usage.mjs';
import {askCopilot,followReviews,refreshCopilot} from '../src/copilot-usage.mjs';
import {estimate} from '../src/usage-estimates.mjs';
import {pageData} from '../src/usage-page.mjs';
import {runsReport,status} from '../src/usage-report.mjs';
import {scheduler} from '../src/resource-scheduler.mjs';

const MINUTE=60000,T=Date.parse('2026-12-26T10:00:00Z');
const temp=t=>{const dir=mkdtempSync(join(tmpdir(),'bv-usage-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
const window=(usedPercent,resetsAt=T+300*MINUTE,minutes=300)=>({minutes,usedPercent,resetsAt});
const program=fileURLToPath(new URL('../tools/agent-sandbox/container/agent-usage',import.meta.url));

// Runs agent-usage with a made-up tool that prints these events.
function turn(t,tool,args,events,{code=0,before='',home=temp(t)}={}){
  const bin=temp(t),lease='test-'+process.pid+'-'+Math.random().toString(36).slice(2),file='/tmp/branch-valet-usage/'+lease+'.jsonl';
  writeFileSync(join(bin,'events'),events.map(event=>JSON.stringify(event)+'\n').join(''));
  writeFileSync(join(bin,tool),'#!/bin/sh\nprintf "%s\\n" "$@" > "'+bin+'/args"\n'+before+'\ncat "'+bin+'/events"\nexit '+code+'\n');chmodSync(join(bin,tool),0o755);
  const result=spawnSync('python3',[program,tool,...args],{encoding:'utf8',env:{PATH:bin+':'+process.env.PATH,HOME:home,DISPATCH_LEASE:lease}});
  t.after(()=>rmSync(file,{force:true}));
  return {...result,args:readFileSync(join(bin,'args'),'utf8').trim().split('\n'),note:existsSync(file)?JSON.parse(readFileSync(file,'utf8')):undefined};
}
const limits={type:'rate_limit_event',rate_limit_info:{status:'allowed',unifiedWindows:{five_hour:{utilization:.13,resetsAt:1798263000},seven_day:{utilization:.3,resetsAt:1798304400}}}};
const use={inputTokens:2,outputTokens:4,cacheReadInputTokens:649,cacheCreationInputTokens:3040,costUSD:.0123};

test('a Claude turn prints its answer and notes what it used, without the earlier turns',t=>{
  const result={type:'result',result:'All done',modelUsage:{'claude-opus-5-6':{...use,outputTokens:900}},model_usage_since_last_result:{'claude-opus-5-6':use}};
  const text=turn(t,'claude',['--model','claude-opus-5-6','-p','do it'],[{type:'system'},limits,result]);
  assert.equal(text.stdout,'All done\n');assert.equal(text.status,0);
  assert.deepEqual(text.args,['--output-format','stream-json','--verbose','--model','claude-opus-5-6','-p','do it']);
  assert.deepEqual(text.note.models,{'claude-opus-5-6':{input:2,cacheRead:649,cacheWrite:3040,output:4,usd:.0123}});
  assert.equal(text.note.complete,true);
  assert.deepEqual(text.note.readings[0].windows,[{minutes:300,usedPercent:13,resetsAt:1798263000000},{minutes:10080,usedPercent:30,resetsAt:1798304400000}]);
  assert.doesNotMatch(JSON.stringify(text.note),/All done|do it/);
  const json=turn(t,'claude',['-p','--output-format','json','--tools','Read'],[result]);
  assert.deepEqual(JSON.parse(json.stdout),result);
  assert.deepEqual(json.args,['--output-format','stream-json','--verbose','-p','--tools','Read']);
});
test('a Claude turn at its limit keeps its text and its exit code',t=>{
  const {stdout,status:code,note}=turn(t,'claude',['-p','x'],[limits,{type:'result',is_error:true,result:"You've hit your 5-hour limit"}],{code:1});
  assert.equal(stdout,"You've hit your 5-hour limit\n");assert.equal(code,1);assert.equal(note.complete,false);
});
test('a Claude turn that was cut short keeps what is known of it',t=>{
  const message={type:'assistant',message:{id:'m1',model:'claude-opus-5-6',usage:{input_tokens:5,cache_read_input_tokens:7,cache_creation_input_tokens:0,output_tokens:1}}};
  const {note,status:code}=turn(t,'claude',['-p','x'],[message,message],{code:143});
  assert.equal(code,143);assert.equal(note.complete,false);assert.deepEqual(note.models['claude-opus-5-6'],{input:5,cacheRead:7,cacheWrite:0,output:0});
});
const total=(input,cached,output)=>({input_tokens:input,cached_input_tokens:cached,output_tokens:output});
test('a resumed Codex turn counts only its own tokens and takes the limits of its session',t=>{
  const home=temp(t),folder=join(home,'.codex/sessions/2026/12/26'),line=(at,counts,usedPercent)=>JSON.stringify({timestamp:at,type:'event_msg',payload:{type:'token_count',info:{total_token_usage:counts},
    rate_limits:{limit_id:'codex',primary:{used_percent:usedPercent,window_minutes:300,resets_at:1798264207},secondary:null}}});
  mkdirSync(folder,{recursive:true});writeFileSync(join(folder,'rollout-abc.jsonl'),line('2020-01-01T00:00:00.000Z',total(1000,600,50),1)+'\n');
  // The file already grows while the first event is read, as it does with Codex.
  const later='sleep 0.5; echo \''+line('2099-01-01T00:00:00.000Z',total(3000,2100,90),4)+'\' >> "$HOME/.codex/sessions/2026/12/26/rollout-abc.jsonl"';
  const events=[{type:'turn.completed',usage:total(3000,2100,90)}];
  const {stdout,note,args}=turn(t,'codex',['-c','model="gpt-6.3-astra"','exec','resume','--json','abc','x'],events,{home,before:'echo \'{"type":"thread.started","thread_id":"abc"}\'\n'+later});
  assert.match(stdout,/thread.started[^]*turn.completed/);assert.ok(!args.includes('stream-json'));
  assert.deepEqual(note.models,{'gpt-6.3-astra':{input:500,cacheRead:1500,cacheWrite:0,output:40}});
  assert.deepEqual(note.readings.map(item=>item.windows),[[{minutes:300,usedPercent:4,resetsAt:1798264207000}]]);
});
test('Codex without --json still prints only its last message, and its errors on stderr',t=>{
  const good=turn(t,'codex',['-c','model="gpt-6.3-astra"','exec','--ephemeral','-'],[{type:'thread.started',thread_id:'none'},{type:'item.completed',item:{type:'agent_message',text:'First'}},
    {type:'item.completed',item:{type:'agent_message',text:'Report'}},{type:'turn.completed',usage:total(100,40,9)}]);
  assert.equal(good.stdout,'Report\n');assert.deepEqual(good.args.slice(2,5),['exec','--json','--ephemeral']);
  assert.deepEqual(good.note.models['gpt-6.3-astra'],{input:60,cacheRead:40,cacheWrite:0,output:9});
  const bad=turn(t,'codex',['exec','-'],[{type:'error',message:"You've hit your usage limit."}],{code:1});
  assert.equal(bad.stdout,'');assert.match(bad.stderr,/ERROR: You've hit your usage limit/);assert.equal(bad.status,1);
});
test('a Grok turn prints only its last message, and notes what it used',t=>{
  const text=data=>({type:'text',data}),models={'grok-4.6':{inputTokens:160,outputTokens:20,cacheReadInputTokens:40,cacheCreationInputTokens:0,modelCalls:2}};
  const good=turn(t,'grok',['--model','grok-4.6','-p','do it'],[{type:'available_commands',tools:[]},text('I will look first.'),{type:'tool_call',toolCallId:'c1'},{type:'tool_call_update',toolCallId:'c1'},text('All '),text('done'),{type:'end',modelUsage:models}]);
  assert.equal(good.stdout,'All done\n');assert.deepEqual(good.args,['--output-format','streaming-json','--model','grok-4.6','-p','do it']);
  assert.deepEqual(good.note.models,{'grok-4.6':{input:160,cacheRead:40,cacheWrite:0,output:20}});assert.equal(good.note.complete,true);
  const bad=turn(t,'grok',['-p','-'],[{type:'error',message:'rate_limit: x'}],{code:1,before:'echo "Error: rate_limit: x" >&2'});
  assert.equal(bad.stdout,'');assert.equal(bad.stderr,'Error: rate_limit: x\n');assert.equal(bad.status,1);assert.equal(bad.note.complete,false);
});
test('stopping agent-usage stops the tool',async t=>{
  const bin=temp(t),lease='stop-'+process.pid;t.after(()=>rmSync('/tmp/branch-valet-usage/'+lease+'.jsonl',{force:true}));
  writeFileSync(join(bin,'claude'),'#!/bin/sh\necho \'{"type":"result","result":"ready"}\'\nexec sleep 30\n');chmodSync(join(bin,'claude'),0o755);
  const child=spawn('python3',[program,'claude','-p','x'],{env:{PATH:bin+':'+process.env.PATH,DISPATCH_LEASE:lease}});
  child.stdout.once('data',()=>child.kill('SIGTERM'));
  assert.equal(await new Promise(resolve=>child.once('close',resolve)),143);
});
test('an image without agent-usage runs the tool as before',()=>{
  const [command,...args]=measured(['printf','%s-%s','a b','c']);
  assert.equal(spawnSync(command,args,{encoding:'utf8',env:{PATH:'/usr/bin:/bin'}}).stdout,'a b-c');
});

// A tool that answers only what the real one answered on a real account.
const tool=answer=>(command,args)=>{
  const child=new EventEmitter();child.args=args;child.stdin=new PassThrough();child.stdout=new PassThrough();child.kill=()=>{};
  child.stdin.on('finish',()=>setImmediate(()=>child.emit('close',0)));
  setImmediate(()=>{if(answer)child.stdout.write('noise\n'+JSON.stringify(answer)+'\n');else child.stdin.end();});
  return child;
};
test('both accounts are read without a run, whatever windows their plan has',async()=>{
  assert.deepEqual(await askLimits('claude',tool({type:'control_response',response:{request_id:'usage',response:{subscription_type:'pro',
    rate_limits:{five_hour:{utilization:13,utilization_precise:12.9,resets_at:'2026-12-26T05:30:00+00:00'},seven_day:null}}}})),
    {plan:'pro',windows:[{minutes:300,usedPercent:12.9,resetsAt:Date.parse('2026-12-26T05:30:00Z')}]});
  assert.deepEqual(await askLimits('codex',tool({id:1,result:{rateLimits:{planType:'plus',primary:{usedPercent:0,windowDurationMins:10080,resetsAt:1798851007},secondary:null}}})),
    {plan:'plus',windows:[{minutes:10080,usedPercent:0,resetsAt:1798851007000}]});
  await assert.rejects(askLimits('claude',tool({type:'control_response',response:{request_id:'usage',response:{rate_limits:null}}})),/No usage reading/);
  await assert.rejects(askLimits('codex',tool()),/No usage reading/);
});
test('the status of each account is a private file that an older reading never replaces',async t=>{
  const root=temp(t);
  await saveReadings('claude',[{at:T,windows:[window(12.9)]}],{source:'request',plan:'pro',root});
  await saveReadings('claude',[{at:T-MINUTE,windows:[window(5)]},{at:T-1,windows:[{minutes:'x'}]}],{source:'run',root});
  assert.deepEqual(lastReading('claude',root),{agent:'claude',plan:'pro',readAt:'2026-12-26T10:00:00.000Z',source:'request',
    windows:[{minutes:300,usedPercent:12.9,availablePercent:87.1,resetsAt:'2026-12-26T15:00:00.000Z'}]});
  assert.equal(statSync(join(root,'claude.json')).mode&0o777,0o600);assert.equal(records('readings',0,root).length,2);
  assert.match(status('claude',lastReading('claude',root),T),/87.1% left/);assert.match(status('claude',lastReading('claude',root),T+301*MINUTE),/not read since/);
});
test('readings are shared, also failed ones, and old months are removed',async t=>{
  const root=temp(t);let asked=0,now=T;
  const ask=async()=>{asked++;return {plan:'plus',windows:[window(1)]};},options={ask,root,now:()=>now};
  assert.deepEqual(await Promise.all([refresh('codex',MINUTE,options),refresh('codex',MINUTE,options)]).then(list=>list.sort()),[false,true]);assert.equal(asked,1);
  now+=2*MINUTE;await assert.rejects(refresh('codex',MINUTE,{...options,ask:async()=>{throw Error('down');}}));
  assert.equal(await refresh('codex',MINUTE,options),false);assert.equal(lastReading('codex',root).readAt,'2026-12-26T10:00:00.000Z');
  writeFileSync(join(root,'readings-2025-01.jsonl'),'');now+=2*MINUTE;await refresh('codex',MINUTE,options);
  assert.ok(!readdirSync(root).includes('readings-2025-01.jsonl'));
});
const job={id:'j1',kind:'agent',container:'branch-valet-agent-claude',label:'acme/game PR #7 review',work:'review',level:'deep'};
const note={models:{'claude-opus-5-6':{input:1,cacheRead:2,cacheWrite:3,output:4,usd:.5}},complete:true,readings:[{at:T+MINUTE,windows:[window(20)]}]};
test('each run leaves one line with its work and tokens, and nothing else of it',async t=>{
  const root=temp(t);let now=T;
  const end=begin(job,{root,now:()=>now,read:async()=>{throw Error('no Docker');},notes:async()=>[note,note]});
  now+=5*MINUTE;await end(true);
  const [run]=records('runs',0,root);
  assert.deepEqual({...run,models:undefined},{id:'j1',agent:'claude',repo:'acme/game',on:'pr',number:7,work:'review',level:'deep',started:T,ended:T+5*MINUTE,ok:true,complete:true,
    tokens:{input:2,cacheRead:4,cacheWrite:6,output:8},weight:1,models:undefined});
  assert.equal(lastReading('claude',root).windows[0].usedPercent,20);
  await begin({...job,id:'j2',label:'acme/game choosing an agent for #12'},{root,now:()=>now,read:async()=>{},notes:async()=>{throw Error('no file');}})(false);
  const other=records('runs',0,root)[1];
  assert.equal(other.number,12);assert.equal(other.on,'issue');assert.equal(other.complete,false);assert.equal(other.tokens,undefined);
});
test('a problem with the measuring never reaches the run, and tests are not measured',async t=>{
  const root=join(temp(t),'file');writeFileSync(root,'');
  await begin(job,{root,read:async()=>{throw Error('x');},notes:async()=>[note]})(true);
  let calls=0;
  await begin({...job,kind:'tests',container:'dispatch-tests-1'},{notes:async()=>{calls++;return [];},read:async()=>{calls++;}})(true);
  assert.equal(calls,0);
});
test('the scheduler measures a run and says whether it failed',async()=>{
  const seen=[];let jobs={jobs:[]};
  const store={read:()=>structuredClone(jobs),update:async change=>{const next=structuredClone(jobs),result=change(next);jobs=next;return result;}};
  const {run}=scheduler({store,probe:async()=>({time:Date.now(),memory:{},total:8192}),orphan:async()=>false,pollMs:5,usage:current=>{seen.push(current.work,current.level);return async ok=>{seen.push(ok);};}});
  const options={label:'acme/game #1 work',container:'branch-valet-agent-claude',work:'development',level:'deep'};
  assert.equal(await run('agent',options,async()=>'x'),'x');
  await assert.rejects(run('agent',options,async()=>{throw Error('failed');}),/failed/);
  assert.deepEqual(seen,['development','deep',true,'development','deep',false]);
});

const run=(id,from,to,weight)=>({id,agent:'claude',started:T+from*MINUTE,ended:T+to*MINUTE,weight});
const at=(minute,usedPercent,resetsAt)=>({at:T+minute*MINUTE,windows:[window(usedPercent,resetsAt)]});
const near=(value,wanted)=>assert.ok(Math.abs(value-wanted)<1e-6,value+' is not '+wanted);
test('a rise is shared by the tokens of the runs that were active, and the rest is outside',()=>{
  const {runs,outside,unknown}=share([at(0,10),at(10,20),at(20,24)],[run('a',0,10,3),run('b',0,10,1)],300);
  near(runs.get('a'),7.5);near(runs.get('b'),2.5);near(outside,4);near(unknown,0);
});
test('a discussion without a count is not given a percentage, nor are the runs beside it',()=>{
  const {runs,unknown}=share([at(0,10),at(10,20)],[run('a',0,10,3),run('talk',0,10,undefined)],300);
  assert.equal(runs.size,0);near(unknown,10);
});
test('a new window counts from its own start, also with the moving reset time of Codex at 0%',()=>{
  const reset=share([at(0,90,T+5*MINUTE),at(10,6,T+305*MINUTE)],[run('old',0,4,1),run('new',5,10,1)],300);
  assert.deepEqual([...reset.runs],[['new',6]]);
  const codex=share([at(0,0,T+300*MINUTE),at(20,0,T+320*MINUTE),at(60,5,T+340*MINUTE)],[run('a',40,60,1)],300);
  assert.deepEqual([...codex.runs],[['a',5]]);near(codex.outside,0);
});
test('a rounded reading does not count as use twice',()=>{
  near(share([at(0,12.9),at(1,13),at(2,12.9),at(3,13)],[],300).outside,.1);
});
test('Codex tokens are weighed by what they cost, and a Claude run without a price is not',()=>{
  near(weigh('codex',{'gpt-6.3-astra':{input:1e6,cacheRead:1e6,cacheWrite:0,output:1e6}}),1210);
  assert.equal(weigh('claude',{x:{input:1,cacheRead:0,cacheWrite:0,output:0}}),undefined);
  assert.equal(runRecord(job,{started:1,ended:2,ok:true},[{models:{'some text of an agent':{input:1}},complete:true}]).models,undefined);
  assert.equal(runRecord(job,{started:1,ended:2,ok:true},[{models:{x:{input:-5,output:'9'}},complete:true}]).tokens.output,0);
});
test('the report lists the runs with estimates and the use outside BranchValet',()=>{
  const full={...run('a',0,10,1),work:'review',on:'pr',number:7,level:'deep',ok:true,complete:true,tokens:{input:1000,cacheRead:2000,cacheWrite:500,output:300}};
  const text=runsReport([full,{...run('talk',30,40),work:'discussion',ok:false}],[at(0,10),at(10,12.5),at(20,15)].map(item=>({agent:'claude',...item})));
  assert.match(text,/deep +review +PR #7 +10 +1,500 +2,000 +300 +~2.5%/);assert.match(text,/discussion \(failed\)[^\n]*\? +\? +\? +-/);assert.match(text,/~2.5% used outside BranchValet/);
  assert.match(runsReport([],[]),/No run/);
});

// Eight runs of one unit each that rise 4 points, and then one with your own use beside it.
const steady=Array.from({length:8},(_,i)=>run('r'+i,i*30,i*30+10,1)),end=8*30;
const calm=[at(0,0),...steady.flatMap((_,i)=>[at(i*30+10,4*(i+1)),at(i*30+30,4*(i+1))])];
test('a run gets no more than its tokens explain, and your own use beside it is outside',()=>{
  const {runs,outside}=share([...calm,at(end+10,32+24)],[...steady,run('busy',end,end+10,1)],300);
  near(runs.get('r3'),4);near(runs.get('busy'),6);near(outside,18);
  // With too few readings to know the account, nothing is cut.
  near(share([at(0,0),at(10,24)],[run('busy',0,10,1)],300).runs.get('busy'),24);
});
test('beside a discussion a run gets what its tokens explain once the account is known',()=>{
  const {runs,unknown}=share([...calm,at(end+10,32+9)],[...steady,run('a',end,end+10,1),run('talk',end,end+10,undefined)],300);
  near(runs.get('a'),4);near(unknown,5);
});
test('a run during a reset keeps what it used of the window that ended unread',()=>{
  const next=T+600*MINUTE,run2=run('long',290,310,2),{runs,outside}=share([...calm,at(290,32),at(310,4,next)],[...steady,run2],300);
  near(runs.get('long'),8);near(outside,0);
});

const snapshot=(remaining,extra)=>JSON.stringify({login:'someone',copilot_plan:'individual',quota_snapshots:{premium_interactions:{entitlement:1500,remaining,percent_remaining:remaining/15,unlimited:false,...extra}}});
test('the month of Copilot comes from the sign-in of gh and resets with the calendar in UTC',async t=>{
  const root=temp(t),asked=[];let now=T;
  const ask=()=>askCopilot(async args=>{asked.push(args);return snapshot(39);},()=>now);
  assert.equal(await refreshCopilot(60*MINUTE,{ask,root,now:()=>now}),true);
  assert.deepEqual(asked,[['api','copilot_internal/user']]);
  const saved=readFileSync(join(root,'copilot.json'),'utf8');
  assert.deepEqual(JSON.parse(saved).windows,[{period:'month',usedPercent:97.4,availablePercent:2.6,resetsAt:'2027-01-01T00:00:00.000Z',credits:{included:1500,used:1461}}]);
  assert.doesNotMatch(saved,/someone/);assert.match(status('copilot',JSON.parse(saved),T),/month +2.6% left \(1,461 of 1,500 credits used\), resets/);
  now+=59*MINUTE;assert.equal(await refreshCopilot(60*MINUTE,{ask,root,now:()=>now}),false);
  assert.equal(await refreshCopilot(0,{minutes:0,ask,root}),false);assert.equal(asked.length,1);
  await assert.rejects(askCopilot(async()=>snapshot(0,{unlimited:true})),/no monthly allowance/);
  await assert.rejects(askCopilot(async()=>'{}'),/no monthly allowance/);
});
test('a Copilot review is recorded from its request to its arrival, also one asked for on GitHub',async t=>{
  const root=temp(t),looks=[];let now=T;
  const options={root,now:()=>now,look:async age=>{looks.push(age);}},bot={login:'copilot-pull-request-reviewer'};
  const pr=(number,asked,reviews=[])=>({number,reviewRequests:asked?[{login:'Copilot'}]:[],reviews});
  const old={author:bot,submittedAt:new Date(T-60*MINUTE).toISOString()},fresh={author:bot,submittedAt:new Date(T+4*MINUTE).toISOString()};
  await followReviews('acme/game',[pr(7,false,[old])],options);assert.ok(!existsSync(join(root,'copilot-reviews.json')));
  await followReviews('acme/game',[pr(7,true,[old]),pr(9,true)],options);
  now+=5*MINUTE;await followReviews('acme/other',[],options);await followReviews('acme/game',[pr(7,false,[old,fresh]),pr(9,false)],options);
  const {id,...only}=records('runs',0,root)[0];
  assert.deepEqual(only,{agent:'copilot',repo:'acme/game',on:'pr',number:7,work:'review',started:T,ended:T+4*MINUTE,ok:true,complete:false});
  assert.deepEqual(looks,[5*MINUTE,MINUTE]);
  // A request that was taken back is forgotten.
  now+=121*MINUTE;await followReviews('acme/game',[pr(9,false)],options);
  assert.equal(readFileSync(join(root,'copilot-reviews.json'),'utf8'),'{}');assert.equal(records('runs',0,root).length,1);
});
const month=(minute,used)=>({agent:'copilot',at:T+minute*MINUTE,windows:[{period:'month',usedPercent:used/15,resetsAt:Date.parse('2027-01-01T00:00:00Z'),credits:{included:1500,used}}]});
test('two Copilot reviews at once share the credits, and the report shows them as credits',()=>{
  const reviews=[1,2].map(number=>({id:'c'+number,agent:'copilot',repo:'acme/game',on:'pr',number,work:'review',started:T,ended:T+10*MINUTE,ok:true,complete:false})),readings=[month(0,100),month(11,340),month(90,350)];
  const {runs,outside}=estimate(reviews,readings).copilot.month;
  near(runs.get('c1')+runs.get('c2'),250);near(outside,0);
  assert.match(runsReport(reviews,readings),/MONTH[^]*Copilot +review +PR #1 .*~125 credits/);
});
test('the page counts PR work for its issue',()=>{
  const runs=[{...run('a',0,10,1),repo:'acme/game',on:'pr',number:8,work:'review',ok:true,complete:true,models:{'claude-opus-5-6':{}}}],readings=[at(0,10),at(10,12)].map(item=>({agent:'claude',...item}));
  const projects=[{repo:'acme/game',otherPullRequests:[],issues:[{number:7,title:'Save the game',url:'https://github.com/acme/game/issues/7',state:'in-review',pullRequests:[{number:8}]}]}];
  const data=pageData({projects,accounts:[],runs,readings,shares:estimate(runs,readings)},T+20*MINUTE);
  assert.equal(data.runs[0].task,'acme/game#7');assert.equal(data.runs[0].used[300],2);assert.equal(data.tasks['acme/game#7'].state,'open');
});

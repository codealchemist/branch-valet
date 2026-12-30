import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {agentEnd,agentRun,resetTime,resetText} from '../src/agent-end.mjs';
import {explain,failureLines,failureRecord} from '../src/failure.mjs';
import {issueStatus} from '../src/issue-status.mjs';
import {verifyLoop,workflow} from '../src/workflow.mjs';

const now=Date.parse('2026-12-24T19:55:00Z'),iso=at=>at&&new Date(at).toISOString();
// Copied from Claude Code 2.1.358 and Codex 0.180.0, which got a made-up refusal of their server.
const CLAUDE="You've hit your 5-hour limit · resets 10:25pm (UTC)",WEEK="You've hit your weekly limit · resets Dec 28, 7:55pm (UTC)";
const CODEX='You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at ';
const events=message=>[{type:'thread.started',thread_id:'x'},{type:'turn.started'},{type:'error',message},{type:'turn.failed',error:{message}}].map(item=>JSON.stringify(item)).join('\n');

test('the limit and its reset are read from what each agent says',()=>{
  const limit=(provider,text)=>{const {limit}=agentEnd(provider,text,now);return limit&&[limit.window,iso(limit.resetsAt)];};
  assert.deepEqual(limit('claude','Working on it\n'+CLAUDE+'\n'),['5-hour','2026-12-24T22:25:00.000Z']);
  assert.deepEqual(limit('claude',WEEK),['weekly','2026-12-28T19:55:00.000Z']);
  assert.deepEqual(limit('claude',"You've hit your 5-hour limit · resets 4:50pm (America/Buenos_Aires)"),['5-hour','2026-12-25T19:50:00.000Z'],'the time that passed today is tomorrow');
  assert.deepEqual(limit('claude',"You've hit your monthly spend limit"),['monthly spend',undefined]);
  assert.deepEqual(limit('claude',"You've hit your limit"),[undefined,undefined]);
  assert.deepEqual(limit('codex',events(CODEX+'8:55 PM.')),['usage','2026-12-24T20:55:00.000Z']);
  assert.deepEqual(limit('codex',events(CODEX+'Dec 27th, 2026 7:55 PM.')),['usage','2026-12-27T19:55:00.000Z']);
  assert.deepEqual(limit('codex',events('You’ve hit your usage limit. Try again later.')),['usage',undefined]);
  assert.deepEqual(limit('codex',events('Quota exceeded. Check your plan and billing details.')),[undefined,undefined]);
  // The texts of Grok Build 1.0.121. It names no time.
  for(const text of ['rate_limit: You’ve hit the rate limit for your plan. Upgrade your account or try again later.','You’ve reached your free Grok Build usage limit for now. Get SuperGrok for much higher limits','You ran out of credits'])
    assert.deepEqual(limit('grok','Working on it\nError: '+text+'\n'),['usage',undefined]);
  assert.equal(limit('grok','You ran out of credits'),undefined,'only a line of the tool itself');
  assert.equal(iso(resetTime('Jan 2, 4am','UTC',now)),'2027-01-02T04:00:00.000Z','next year');
  for(const text of ['soon','25:00pm','Foo 2, 4am'])assert.equal(resetTime(text,'UTC',now),undefined);
  assert.equal(resetTime('4am','Not/AZone',now),undefined);
});

test('other errors keep their message, and what the agent read is not a limit',()=>{
  const busy='API Error: Server is temporarily limiting requests (not your usage limit) · x';
  assert.deepEqual(agentEnd('claude',busy),{message:busy});
  assert.deepEqual(agentEnd('claude',CLAUDE+'\none\ntwo\nthree'),{message:''},'not at the end');
  assert.deepEqual(agentEnd('claude','The page says: '+CLAUDE),{message:''});
  assert.deepEqual(agentEnd('codex',JSON.stringify({type:'item.completed',item:{type:'command_execution',aggregated_output:CODEX}})+'\n'+CODEX),{message:''});
});

const sh=script=>spawn('sh',['-c',script],{stdio:['ignore','pipe','pipe']});
const text=async stream=>{let all='';stream.on('data',data=>all+=data);return ()=>all;};
test('a real process ends with its cause, and its output still reaches the log',async t=>{
  const out=new PassThrough(),err=new PassThrough(),logged=await text(out),run=script=>agentRun('claude',sh(script),true,[out,err]);
  await run('echo fine');
  await assert.rejects(run('echo working; echo "'+CLAUDE+'"; exit 1'),error=>error.message===CLAUDE&&error.limit.window==='5-hour');
  await assert.rejects(run('echo "API Error: 529 Overloaded."; exit 1'),error=>error.message==='Agent exited 1. API Error: 529 Overloaded.'&&!error.limit);
  await assert.rejects(run('exit 3'),/^Error: Agent exited 3$/);
  assert.equal(logged(),'fine\nworking\n'+CLAUDE+'\nAPI Error: 529 Overloaded.\n');

  const dir=mkdtempSync(join(tmpdir(),'limit-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=workflow('o/r',42,false,dir),options=implement=>({provider:'claude',resume:true,verify:async()=>({ok:true}),publish:async()=>{},implement});
  await assert.rejects(verifyLoop(store,options(async(repair,stage)=>{stage('Implementation');await run('echo "'+CLAUDE+'"; exit 1');})));
  const state=store.read(),shown=issueStatus({labels:['agent:claude','status:in-progress'],state,work:{state:'interrupted'}});
  assert.equal(shown.short,'Usage limit');
  assert.match(shown.text,/^! Claude reached its 5-hour limit during Implementation · resets .+ · w resumes after that$/);
  assert.deepEqual([explain(state).cause,explain(state).step,state.failures],['usage-limit','Implementation',0],'it uses up no repair');
  assert.match(failureLines(state).join('\n'),/Cause {2}Claude reached its 5-hour limit · resets/);
  const record=failureRecord({on:'issue',number:42,state});
  assert.deepEqual([record.outcome,record.cause,record.limit.agent,record.limit.window,record.limit.resetsAt],['needs-you','usage-limit','claude','5-hour',iso(state.limit.resetsAt)]);
  assert.match(issueStatus({labels:['status:in-progress'],work:{},state:{...state,limit:{...state.limit,resetsAt:1}}}).text,/it has reset · w resumes$/);
  assert.equal(resetText({}),'it did not say when it resets');
  await verifyLoop(store,options(async()=>'a'.repeat(40)));
  assert.equal(store.read().limit,undefined,'a new run forgets it');
});

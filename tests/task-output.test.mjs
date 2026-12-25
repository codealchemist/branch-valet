import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,stat,appendFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {capture,finalMessage,withoutOldOutput,lastOutput,readable,taskPath,reviewBlock,reviewVerdict} from '../src/task-output.mjs';
import {dashboard as state,key,menuRows} from '../src/dispatcher.mjs';

const repo='sample/game',agent='agent:codex';
async function directory(t){
 const dir=await mkdtemp(join(tmpdir(),'output-test-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 return dir;
}

test('captures both pipes through close and recovers finished output after restart',async t=>{
 const dir=await directory(t);
 const logfile=taskPath(repo,6,'work',agent,dir);
 const child=spawn(process.execPath,['-e','process.stdout.end("first\\n");setTimeout(()=>console.error("last"),30)']);
 const r={child,logfile};
 capture(r,assert.fail);
 await once(child,'close');
 for(let i=0;i<100&&!r.logFlushed;i++)await new Promise(resolve=>setTimeout(resolve,5));
 assert.ok(r.logFlushed);
 assert.equal((await stat(logfile)).mode&0o777,0o600);
 const data=await lastOutput(repo,6,null,dir);
 assert.match(data.text,/first\nlast/);
 assert.match(data.text,/exit 0/);
 assert.equal(data.agent,agent);
 assert.match((await lastOutput('other/project',6,null,dir)).text,/No saved/);
});
test('old output requires repository evidence and shows a blocked successful turn',async t=>{
 const dir=await directory(t),id=createHash('sha256').update(repo).digest('hex').slice(0,20);
 const text=['/workspace/'+id+'/issue-6-work/src/file.ts',
  JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Blocked.\nNo changes.'}}),
  JSON.stringify({type:'turn.completed',usage:{}})].join('\n');
 await writeFile(join(dir,'branch-valet-6-1797747031908.log'),text);
 await writeFile(join(dir,'branch-valet-6-1797747031909.log'),'other repository');
 const data=await lastOutput(repo,6,null,dir);
 assert.match(data.text,/Blocked\.\nNo changes/);
 assert.doesNotMatch(data.text,/other repository|turn.completed/);
});
test('last output opens for every status, reloads and returns to selection',async t=>{
 const dir=await directory(t),logfile=taskPath(repo,6,'review',agent,dir);
 await writeFile(logfile,'a'.repeat(70000)+'\nend of task');
 state.repo=repo;state.sel=0;state.issues=[{number:6,labels:['agent:codex','status:in-progress']}];
 for(const status of ['finished','stopped','running','failed','reviewing','discussed']){
  state.runners.set('task',{issue:6,agent,logfile,status,kind:'review'});
  assert.equal(menuRows().flat().find(x=>x.shortcut==='e').disabled,false);
  await key('e');
  assert.match(state.errorViewer.text,/last 64 KiB/);
  assert.match(state.errorViewer.text,/end of task/);
  key('\x1b');assert.equal(state.errorViewer,null);
 }
 await key('e');await appendFile(logfile,'\nmore data');await key('r');
 assert.match(state.errorViewer.text,/more data/);
});
test('terminal escapes and common credentials are masked',()=>{
 const text=readable('\x1b[31mmessage\x1b[0m Bearer example-placeholder');
 assert.equal(text,'message [redacted]');
});

test('review verdicts come from the last block in Claude text or Codex events',()=>{
  const block=(decision,body)=>reviewBlock.start+'\n'+decision+'\n'+body+'\n'+reviewBlock.end;
  assert.deepEqual(reviewVerdict('notes\n'+block('APPROVE','Looks good.')),{decision:'APPROVE',body:'Looks good.'});
  const codex=[JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Draft '+block('APPROVE','old')}}),
    JSON.stringify({type:'item.completed',item:{type:'agent_message',text:block('REQUEST_CHANGES','- Fix the null check in a.js:4\ntoken ghp_abcdefghijklmnopqrstuvwxyz')}})].join('\n');
  const verdict=reviewVerdict(codex);
  assert.equal(verdict.decision,'REQUEST_CHANGES');
  assert.match(verdict.body,/null check/);
  assert.doesNotMatch(verdict.body,/ghp_/);
  assert.equal(reviewVerdict(block('MERGE','now')),null);
  assert.equal(reviewVerdict(block('APPROVE','')),null);
  assert.equal(reviewVerdict(reviewBlock.start+'\nAPPROVE\nunterminated'),null);
});

const event=item=>JSON.stringify({type:'item.completed',item});
test('only the closing message of an agent can go into a comment',()=>{
 const raw=['Prepared.',event({type:'agent_message',text:'I will look at the conflict.'}),
  event({type:'command_execution',status:'completed',command:'npm test',aggregated_output:'Error: boom\n at /workspace/x'}),
  event({type:'agent_message',text:'Kept both sides.\n\n- `a.ts` has both rules.'}),
  event({type:'command_execution',status:'failed',command:'git status',aggregated_output:'late output'}),
  JSON.stringify({type:'turn.completed',usage:{}})].join('\n');
 assert.equal(finalMessage('codex',raw),'Kept both sides.\n\n- `a.ts` has both rules.');
 // Without a closing message there is nothing to post, not the output.
 assert.equal(finalMessage('codex',event({type:'command_execution',status:'completed',command:'ls',aggregated_output:'x'})),'');
 assert.equal(finalMessage('claude','Kept both.\n\n- one\n'),'Kept both.\n\n- one');
 const long=finalMessage('claude','First line.\n'+'word '.repeat(700)+'\n'+'more '.repeat(700));
 assert.ok(long.startsWith('First line.')&&long.endsWith('word\n\n(Shortened.)')&&long.length<4020);
});
test('an update saved with the old output posts only its first line',()=>{
 const title='Merged master 5385fad0 into the PR and resolved conflicts in a.ts.';
 assert.equal(withoutOldOutput(title+'\n\nst -n 5\n[completed] npm test\nok\n\nDone.'),title);
 assert.equal(withoutOldOutput('Earlier work.\n\n'+title+'\n\n'+'x'.repeat(6000)),'Earlier work.\n\n'+title);
 for(const text of [title+'\n\nKept both.',title,'Fixes the door.\n\n[completed] is a label here.',''])assert.equal(withoutOldOutput(text),text);
});

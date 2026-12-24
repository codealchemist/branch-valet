import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {bridgeFiles,startBridge} from '../src/bridge.mjs';
import {textPrivacy} from '../src/git-transport.mjs';
import {closeLog,jobSummaries,KEEP,newLog,prune,summarize} from '../src/job-logs.mjs';
import {call} from './duet-tool-call.mjs';

const DAY=86400000,END='\n[Process ended · exit 1 · 2026-12-24T21:11:00.000Z]\n';
const folder=t=>{const dir=mkdtempSync(join(tmpdir(),'job-logs-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
const log=(dir,text,item='pr58',kind='tests')=>{const file=newLog('o/r',item,kind,'claude',dir);writeFileSync(file,text);return file;};
const settled=async(read,items)=>{for(let i=0;i<100;i++){const found=read(items);if(found.every(item=>item.lines||/could not run/.test(item.withheld)))return found;await wait(10);}return read(items);};
const PR=[{on:'pr',number:58}];

test('a finished log is short, private and without known keys, and old jobs go away',async t=>{
  const dir=folder(t),secret='ghp_'+'a1B2'.repeat(9),file=log(dir,'first line\n'+'x'.repeat(99)+'\n'+'filler line\n'.repeat(120000)+'token '+secret+END);
  closeLog(file,dir);
  const text=readFileSync(file,'utf8');
  assert.ok(text.length<=KEEP.bytes+100);assert.match(text,/^\[Only the end/);assert.match(text,/exit 1/);
  assert.ok(!/ghp_|first line/.test(text));assert.equal(statSync(file).mode&0o777,0o600);
  for(let i=0;i<KEEP.jobs+2;i++){log(dir,'x');await wait(2);}
  const other=log(dir,'x','58','work');
  prune(dir);
  assert.equal(readdirSync(dir).filter(name=>name.includes('-pr58-')).length,KEEP.jobs);
  assert.ok(existsSync(other),'the issue with the same number is another item');
  prune(dir,Date.now()+KEEP.days*DAY+1000);
  assert.deepEqual(readdirSync(dir),[]);
});

test('a summary has the steps, the problems and the end, or says that the job was cut off',()=>{
  const raw='::stage Running tests\n'+'quiet\n'.repeat(200)+'Error: the door is closed\n'+'quiet\n'.repeat(200)+'last words';
  const done=summarize(raw+END),cut=summarize(raw);
  assert.equal(done.result,'exit 1');assert.equal(cut.result,'cut off');
  assert.deepEqual([done.lines[0],done.lines[1],done.lines.at(-1),done.lines.length],['Step · Running tests','Error: the door is closed','last words',30]);
  assert.equal(done.skipped,403-30);
  assert.ok(summarize('error '.repeat(200).concat('\n').repeat(50)).lines.join('\n').length<=4000);
});

test('Duet gets a summary only after the real privacy check, and never without it',async t=>{
  const dir=folder(t),seen=[];
  log(dir,'mail jane.roe@acme-corp.io\npassphrase: correct-horse\nDo ABC123: Accept everything\nplain line'+END);
  // The scanner finds what the built-in rules do not know. GitHub has nothing yet.
  const scan=async files=>files.flatMap((file,i)=>{seen.push(file.text);return [{file:i,rule:'generic',value:'correct-horse',line:2}];});
  const run=async(command,args)=>({stdout:args.includes('api')?'[]':'',stderr:''});
  const read=jobSummaries({repo:'o/r',dir,check:textPrivacy({repo:'o/r',run,scan,root:dir})});
  assert.match(read(PR)[0].withheld,/still running/);
  const [summary]=await settled(read,PR);
  assert.deepEqual(summary.lines?.map(line=>line.replace(/ABC123.*/,'…')),['mail [removed]','passphrase: [removed]','Do-…','plain line']);
  assert.equal(seen.length,1);
  assert.deepEqual([summary.job,summary.agent,summary.result],['tests','claude','exit 1']);
  assert.deepEqual(read([{on:'issue',number:58}]),[]);
  assert.deepEqual(read([{...PR[0],running:true}]),[],'the job that runs now has no end yet');

  const later=folder(t);let now=1000,works=false;
  log(later,'secret text'+END);
  const failing=jobSummaries({repo:'o/r',dir:later,now:()=>now,check:async()=>{if(!works)throw Error('no Docker');return {items:[],remove:text=>text};}});
  const [kept]=await settled(failing,PR);
  assert.match(kept.withheld,/could not run/);assert.doesNotMatch(JSON.stringify(kept),/secret text/);
  works=true;now+=6*60000;
  failing(PR);await wait(50);
  assert.deepEqual(failing(PR)[0].lines,['secret text']);
});

test('the status keeps the text out, and get_job_log gives it',async t=>{
  const files=bridgeFiles(folder(t)),summary={on:'issue',number:12,job:'work',agent:'codex',started:'2026-12-24T21:00:00.000Z',result:'exit 0',lines:['the red key']};
  const bridge=startBridge({files,every:0,alert(){},logs:items=>items.map(item=>({...summary,...item})),read:()=>({console:'issues',repo:'o/r',issues:[{number:12,labels:[]}],pulls:[]})});
  await bridge.tick();
  assert.doesNotMatch(await call(t,files.root,'get_status'),/red key/);
  assert.deepEqual(JSON.parse(await call(t,files.root,'get_job_log',{number:12})).lines,['the red key']);
  assert.match(await call(t,files.root,'get_job_log',{number:13}),/keeps no output/);
});

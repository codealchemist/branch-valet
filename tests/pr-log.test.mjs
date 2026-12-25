import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prLog} from '../src/pr-log.mjs';
import {fakePosts} from './fake-check.mjs';
import {createConsole} from '../src/pr-console.mjs';

test('failed publication and retry survive restart and logs reload with redaction',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'pr-log-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const repo='example/app';
 const pr={number:30,state:'OPEN',headRefOid:'abcdef123456',baseRefOid:'123',owners:['codex'],
   labels:[{name:'reviewer:claude'}],reviews:[],reviewRequests:[]};
 const git={list:async()=>[pr],view:async()=>pr,verify:async()=>pr,diff:async()=>'+private diff',
   review:async()=>{throw Error('Current grant read. Bearer sample-secret-value');}};
 const start=()=>createConsole({repo,posts:fakePosts(repo),git,paint(){},log:prLog(repo,dir),analyze:async()=>'<<<DISPATCHER REVIEW\nAPPROVE\nprivate review\nDISPATCHER REVIEW>>>'});
 const app=start();await app.refresh();await app.key('v');
 app.key('\x1b');app.key('e');app.key('1');app.key('P');await app.key('y');
 const fresh=start();await fresh.refresh();fresh.key('L');
 const text=fresh.s.overlay.text;
 assert.match(text,/Publication failed/);
 assert.match(text,/Failed during Posting APPROVE to GitHub · Current grant read/);
 assert.match(text,/claude · review · abcdef1234/);
 assert.doesNotMatch(text,/sample-secret|private diff|private review/);
 assert.deepEqual(prLog('other/app',dir).read(30),[]);
 const log=prLog(repo,dir);
 log.record(pr,'codex','test','Tests exited 1\nGH_TOKEN=secretvalue');
 fresh.key('r');assert.match(fresh.s.overlay.text,/Tests exited 1/);
 assert.doesNotMatch(fresh.s.overlay.text,/secretvalue/);
 for(let i=0;i<100;i++)log.record(pr,'claude','fix','Stage '+i);
 assert.equal(log.read(30).length,100);
 assert.match(log.read(30)[0],/Stage 99/);
});

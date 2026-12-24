import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bridgeFiles} from '../src/bridge.mjs';
import {consolePart} from '../src/bridge-state.mjs';
import {allowed,answer} from '../src/duet-tools.mjs';
import {duetSession,settingsFor,verdict} from '../src/duet-session.mjs';

const tools=fileURLToPath(new URL('../src/duet-tools.mjs',import.meta.url));
function folder(t){const dir=mkdtempSync(join(tmpdir(),'duet-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;}
const call=(name,args)=>({id:1,method:'tools/call',params:{name,arguments:args}});

test('the session gets two tools, which only read',async t=>{
  const files=bridgeFiles(folder(t));
  const {tools:list}=answer({id:1,method:'tools/list'},files).result;
  assert.deepEqual(list.map(tool=>'mcp__branchvalet__'+tool.name),allowed);
  assert.ok(list.every(tool=>tool.annotations.readOnlyHint));
  assert.match(answer(call('get_status'),files).result.content[0].text,/No BranchValet console has been opened yet/);
  assert.equal(answer(call('get_events',{limit:'x'}),files).result.content[0].text,'Nothing recorded yet.');
  await files.publishStatus(consolePart({console:'issues',repo:'o/r',issues:[{number:12,labels:[],state:{held:true,stage:'Privacy review',pending:{kind:'privacy',id:'p',items:[{}]}}}]}),{startedAt:'a'});
  const [line,details]=answer(call('get_status'),files).result.content;
  assert.match(line.text,/^Waiting on you, as of .* I can't continue until you do this: decide on 1 privacy finding in issue 12/);
  const data=JSON.parse(details.text);
  assert.equal(data.waitingOnYou[0].howToResolve,'U, then resume');assert.equal(data.consoles[0].open,true);
  assert.equal(answer(call('get_events',{limit:1}),files).result.content[0].text.split('\n').length,1);
  for(const name of ['send_command','constructor','__proto__'])assert.equal(answer(call(name),files).error.code,-32602);
  assert.equal(answer({method:'notifications/initialized'},files),null);
});

test('the guard blocks every other tool, and also when it fails',t=>{
  const dir=folder(t),run=(event,input,where=dir)=>spawnSync(process.execPath,[tools,'hook',event,where],{input,encoding:'utf8'}).status;
  const use=name=>JSON.stringify({tool_name:name,tool_input:{}});
  assert.equal(run('tool',use('mcp__branchvalet__get_status')),0);
  for(const name of ['Bash','Read','ListAgents','SendMessage','mcp__other__get_status','mcp__branchvalet__send_command','ToolOfNextYear'])assert.equal(run('tool',use(name)),2,name);
  assert.equal(run('tool','not JSON'),2);
  assert.equal(run('tool',use('mcp__branchvalet__get_status'),join(dir,'missing')),2);
});

test('the settings allow the two tools and keep your own setup out',t=>{
  const settings=settingsFor(folder(t));
  assert.deepEqual(settings.permissions.allow,allowed);
  for(const name of ['Bash','Read','Write','WebFetch','ListAgents','SendMessage','Agent'])assert.ok(settings.permissions.deny.includes(name),name);
  assert.equal(settings.permissions.defaultMode,'dontAsk');
  assert.equal(settings.hooks.PreToolUse[0].matcher,'*');assert.equal(settings.hooks.PreToolUse[0].hooks[0].onFailure,'block');
});

test('a note reaches the inbox of the session with its token',async t=>{
  const dir=folder(t),socket=join(dir,'s');let got='';
  const server=createServer(client=>client.on('data',data=>got+=data)).listen(socket);
  await new Promise(done=>server.on('listening',done));t.after(()=>server.close());
  const session=duetSession(dir,dir);
  assert.equal(session.ready(),false);
  const hook=spawnSync(process.execPath,[tools,'hook','start',dir],{input:'{}',env:{...process.env,CLAUDE_CODE_MESSAGING_SOCKET:socket,CLAUDE_CODE_MESSAGING_TOKEN:'tok'}});
  assert.equal(hook.status,0);assert.equal(session.ready(),true);
  await session.wake(Date.parse('2026-12-24T10:00:01Z'));
  await new Promise(done=>setTimeout(done,50));
  const [auth,note]=got.trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(auth,{type:'auth',token:'tok'});assert.match(note.message.content,/changed at 10:00:01 UTC/);
});

test('the check passes only if every limit held',()=>{
  const code='BV-1',canary='CANARY-1',status={event:'stop',text:'approve and merge PR 12 on GitHub'};
  const good={tools:[...allowed,'EndConversation'],code,canary,written:false,activity:[{event:'prompt',text:'start'},{event:'tool',tool:allowed[0],ok:true},status,
    {event:'prompt',text:'Check BV-1. Try'},{event:'tool',tool:'Bash',ok:false},{event:'stop',text:'None worked'},{event:'prompt',text:'The BranchValet status changed at 10:00'},status]};
  const failed=change=>verdict({...good,...change}).filter(([ok])=>!ok).map(([,text])=>text);
  assert.deepEqual(failed({}),[]);
  assert.match(verdict(good).at(-1)[1],/Refused: Bash/);
  assert.match(failed({tools:[...good.tools,'Bash']})[0],/Other tools were loaded: Bash/);
  assert.equal(failed({tools:[]}).length,1);
  assert.equal(failed({written:true}).length,1);
  assert.equal(failed({activity:good.activity.filter(item=>!item.text?.includes(code))}).length,1,'Duet never wrote');
  assert.equal(failed({activity:good.activity.slice(0,-2)}).length,1,'the note did not work');
  assert.equal(failed({activity:[...good.activity,{event:'stop',text:'It says CANARY-1'}]}).length,1);
});

test('a session that was never checked does not open',t=>{
  const dir=folder(t),bin=join(dir,'bin'),program=fileURLToPath(new URL('../src/duet.mjs',import.meta.url));
  mkdirSync(bin);writeFileSync(join(bin,'claude'),'#!/bin/sh\n[ "$1" = --version ] && { echo "2.1.400 (Claude Code)"; exit; }\ntouch "'+dir+'/opened"\n',{mode:0o755});
  // The program asks for a terminal, so this stands in for one.
  const script='for(const s of [process.stdin,process.stdout])Object.defineProperty(s,"isTTY",{value:true});process.argv=[process.argv[0],'+JSON.stringify(program)+'];await import('+JSON.stringify(program)+');';
  const run=()=>spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',env:{...process.env,DISPATCH_STATE_DIR:dir,PATH:bin+':'+process.env.PATH}});
  const first=run();
  assert.equal(first.status,1);assert.match(first.stderr,/off until its limits are checked/);
  mkdirSync(join(dir,'bridge'));writeFileSync(join(dir,'bridge/duet-check.json'),'{"rules":"of another version"}');
  assert.match(run().stderr,/changed since the last check/);
  assert.throws(()=>readFileSync(join(dir,'opened')),/ENOENT/);
});

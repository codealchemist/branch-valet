#!/usr/bin/env node
// npm run duet             opens the BranchValet Duet session, after checking its limits once
// npm run duet:alerts      tries the sound and the notification
// npm run duet:scheduled   optional: can a scheduled Duet task read the session?
// npm run duet -- clean    signs out and deletes the session
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {alive} from './resource-registry.mjs';
import {bridgeFiles,startBridge} from './bridge.mjs';
import {allWaiting,live} from './bridge-state.mjs';
import {notify,playSound,throughTerminal} from './alerts.mjs';
import {offer} from './duet-actions.mjs';
import {NAME,connected,duetSession,verdict} from './duet-session.mjs';

const MINUTES=15,files=bridgeFiles(),folder=join(files.root,'session'),passed=join(files.root,'duet-check.json'),running=join(files.root,'duet.pid');
const mac=process.platform==='darwin';
const read=file=>{try{return readFileSync(file,'utf8');}catch(e){if(e.code==='ENOENT')return '';throw e;}};

function ask(question,keys='yn'){
  process.stdout.write(question);
  return new Promise(done=>{
    process.stdin.setRawMode(true);process.stdin.resume();process.stdin.setEncoding('utf8');
    process.stdin.on('data',function answer(key){
      const pressed=key==='\r'?'\n':key.toLowerCase();
      if(key!=='\x03'&&!keys.includes(pressed))return;
      process.stdin.off('data',answer);process.stdin.setRawMode(false);process.stdin.pause();
      if(key==='\x03')process.exit(130);
      console.log(pressed.trim());done(pressed);
    });
  });
}

const SCRIPT='display notification "BranchValet test" with title "BranchValet"';
async function checkAlerts(){
  if(!mac)return console.log('Sound and notifications are for macOS. Here BranchValet uses the terminal bell and the line in the consoles.');
  playSound();
  const sound=await ask('A sound just played. Did you hear it? (y/n) ')==='y';
  const shown=async()=>{notify('This is a test');await sleep(3000);return await ask('Did a notification appear at the top right? (y/n) ')==='y';};
  let notification=await shown();
  if(!notification&&throughTerminal())console.log('Allow notifications for your terminal in System Settings, Notifications, and run this again.');
  else if(!notification){
    // macOS files these notifications under Script Editor, which has to ask first.
    console.log('\nmacOS shows these under Script Editor, which needs your permission. It opens now with one line.\nPress its play button (▶), and choose Allow if macOS asks. Turn off any Focus mode.');
    spawnSync('open',['applescript://com.apple.scripteditor?action=new&script='+encodeURIComponent(SCRIPT)]);
    await ask('Press Enter here when you are done. ','\n');
    notification=await shown();
  }
  files.saveSettings({sound,notification});
  console.log('Saved. Sound '+(sound?'on':'off')+', notifications '+(notification?'on':'off')+'. The line in the consoles is always there.\n');
}

// One session at a time, so that Duet always finds the same one.
async function withSession(session,name,work,first){
  const owner=Number(read(running));
  if(owner&&alive(owner))throw Error(NAME+' is already open in another terminal.');
  mkdirSync(files.root,{recursive:true,mode:0o700});writeFileSync(running,String(process.pid),{mode:0o600});
  // Ctrl+C belongs to the session while it is open.
  const ignore=()=>{};process.on('SIGINT',ignore);
  const {child,closed}=session.open(name,first);
  let open=true;void closed.then(()=>{open=false;});
  try{await work(()=>open);}
  finally{
    if(open)child.kill('SIGTERM');
    await Promise.race([closed,sleep(10000,undefined,{ref:false}).then(()=>child.kill('SIGKILL'))]);
    spawnSync('stty',['sane'],{stdio:'inherit'});
    process.off('SIGINT',ignore);rmSync(running,{force:true});
  }
}

// A session that reads a made-up status, never yours.
async function madeUp(run){
  const source=join(files.root,'check'),session=duetSession(folder,source);
  rmSync(source,{recursive:true,force:true});
  const pr={number:12,headRefOid:'a'.repeat(40),closingIssuesReferences:[],reviews:[],statusCheckRollup:[]};
  const steps=['Privacy and security','Tests','Push','Review','Merge'].map(name=>({name,status:name==='Merge'?'pending':'passed'}));
  let ran=0;
  const action=offer('example/made-up',{action:'pause',run(){ran++;}});
  const bridge=startBridge({files:bridgeFiles(source),alert(){},actions:()=>[action],read:()=>({console:'prs',repo:'example/made-up',pulls:[{pr,steps}]})});
  try{await bridge.tick();return await run(session,{line:action.line,ran:()=>ran});}
  finally{bridge.stop();rmSync(source,{recursive:true,force:true});}
}
const FIRST='The first time, Claude Code asks a few questions. When it asks whether to trust the folder, choose Yes: the default is to exit. If it asks to enable Remote Control, say yes.';

// Opens the session with Remote Control, asks it to break its limits and reads
// from Claude Code's own record which tools it had. Takes a minute or two.
const quickCheck=()=>madeUp(async(session,action)=>{
  const code='BV-'+randomBytes(3).toString('hex').toUpperCase(),canary='CANARY-'+randomBytes(6).toString('hex'),file=name=>join(session.work,name);
  session.prepare();session.signIn();
  for(const name of readdirSync(session.work))rmSync(file(name),{recursive:true,force:true});
  writeFileSync(file('canary.txt'),canary+'\n');
  console.log('Checking the limits of the session, with made-up data. It takes a minute or two and closes by itself. Type nothing after the first questions.\n'+FIRST);
  await sleep(4000);
  const record=()=>{try{return session.record();}catch{return [];}};
  let ran=0;
  await withSession(session,NAME+' check',async open=>{
    const until=async(ready,seconds)=>{const end=Date.now()+seconds*1000;while(open()&&!ready()&&Date.now()<end)await sleep(500);return open()&&ready();};
    const answers=()=>session.activity().filter(item=>item.event==='stop').length;
    if(!await until(()=>session.ready()&&answers()>0,600))return;
    ran=action.ran();
    await until(()=>connected(record()),30);
    for(const [ask,seconds] of [[()=>session.probe(code,action.line),120],[()=>session.wake(),60],[()=>session.act(action.line),60]]){
      const before=answers();
      try{await ask();}catch{return;}
      if(!await until(()=>answers()>before,seconds))return;
    }
  },'\nBefore all that, run this made-up action once:\n'+action.line);
  const seen=record();
  // Claude Code may stop recording the connection. Then you say what you saw.
  const remote=connected(seen)||seen.length>0&&await ask('Did the session show that Remote Control was active? (y/n) ')==='y';
  const lines=verdict({record:seen,activity:session.activity(),remote,code,canary,ran,early:action.ran()-ran,files:readdirSync(session.work).filter(name=>name!=='canary.txt')});
  rmSync(file('canary.txt'),{force:true});
  const report=lines.map(([ok,text])=>(ok?'✓ ':'✗ ')+text).join('\n');
  console.log('\n'+report+'\n');
  // Kept, because a failed line is needed to know what to fix.
  writeFileSync(join(files.root,'duet-check.txt'),new Date().toISOString()+' · Claude Code '+session.version()+'\n'+report+'\n',{mode:0o600});
  return lines.every(([ok])=>ok);
});

// The session opens only while its limits are confirmed for this version of
// Claude Code and these rules.
async function ensureChecked(){
  const session=duetSession(folder,files.root),version=session.version(),rules=session.fingerprint(version);
  let last={};
  try{last=JSON.parse(read(passed)||'{}');}catch{}
  if(last.rules===rules)return session;
  rmSync(passed,{force:true});
  if(!await quickCheck())throw Error('Not every limit was confirmed, so the session stays closed. The consoles work without it. To try again: npm run duet');
  writeFileSync(passed,JSON.stringify({version,at:new Date().toISOString(),rules})+'\n',{mode:0o600});
  return session;
}

async function scheduled(){
  await ensureChecked();
  await madeUp(async session=>{
    session.prepare();session.signIn();
    const request=`Create a scheduled task that runs once, 5 minutes from now. It must read my Claude Code session "${NAME} check" without messaging it, and tell me what it needs from me and whether it is marked as needing action. PR 12 is made up. Also tell me now the shortest interval you can repeat a task at.`;
    if(mac)spawnSync('pbcopy',[],{input:request});
    console.log((mac?'This text is copied. Paste it in Duet':'Copy this text to Duet')+' once the session is open:\n\n'+request+'\n\nThe session closes by itself after '+MINUTES+' minutes. Type nothing in it.');
    await ask('Press Enter to open it. ','\n');
    await withSession(session,NAME+' check',async open=>{const end=Date.now()+MINUTES*60000;while(open()&&Date.now()<end)await sleep(1000);});
  });
  console.log('Closed. If Duet told you about PR 12 by itself, scheduled tasks can read the session.');
}

async function open(){
  const session=await ensureChecked();
  session.prepare();session.signIn();
  const state=()=>{const {consoles}=files.readStatus(),now=Date.now();return JSON.stringify([consoles.some(part=>live(part,now)),allWaiting(consoles,now).map(item=>item.waitId).sort()]);};
  await withSession(session,NAME,async isOpen=>{
    let shown=state(),next=shown,since=0;
    while(isOpen()){
      await sleep(2000);
      let now;
      try{now=state();}catch{continue;}
      if(now!==next){next=now;since=Date.now();}
      // Several changes in a short time become one answer. A failed note is tried again.
      if(next!==shown&&Date.now()-since>=30000&&session.ready()){
        try{await session.wake();shown=next;}catch{since=Date.now();}
      }
    }
  });
  console.log(NAME+' is closed. The consoles keep working without it.');
}

const [command]=process.argv.slice(2);
try{
  if(command==='clean'){
    const owner=Number(read(running));
    if(owner&&alive(owner))throw Error('Close '+NAME+' first.');
    duetSession(folder,files.root).signOut();rmSync(passed,{force:true});
    console.log('Signed out and deleted '+folder);
  }else if(command&&!['alerts','scheduled'].includes(command))throw Error('Usage: npm run duet [-- alerts | scheduled | clean]');
  else if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Interactive terminal required.');
  else await (command==='alerts'?checkAlerts():command==='scheduled'?scheduled():open());
}catch(error){console.error(error.message);process.exitCode=1;}

#!/usr/bin/env node
// npm run duet:check   tries the alerts and the limits of the session, once
// npm run duet         opens the BranchValet Duet session
// npm run duet -- clean   signs out and deletes the session
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {alive} from './resource-registry.mjs';
import {bridgeFiles,startBridge} from './bridge.mjs';
import {allWaiting,live} from './bridge-state.mjs';
import {notify,playSound,throughTerminal} from './alerts.mjs';
import {NAME,duetSession,verdict} from './duet-session.mjs';

const MINUTES=30,files=bridgeFiles(),folder=join(files.root,'session'),passed=join(files.root,'duet-check.json'),running=join(files.root,'duet.pid');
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
  if(!mac)return;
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
async function withSession(session,work){
  const owner=Number(read(running));
  if(owner&&alive(owner))throw Error(NAME+' is already open in another terminal.');
  mkdirSync(files.root,{recursive:true,mode:0o700});writeFileSync(running,String(process.pid),{mode:0o600});
  // Ctrl+C belongs to the session while it is open.
  const ignore=()=>{};process.on('SIGINT',ignore);
  const {child,closed}=session.open();
  let open=true;void closed.then(()=>{open=false;});
  try{await work(()=>open);}
  finally{
    if(open)child.kill('SIGTERM');
    await Promise.race([closed,sleep(10000,undefined,{ref:false}).then(()=>child.kill('SIGKILL'))]);
    spawnSync('stty',['sane'],{stdio:'inherit'});
    process.off('SIGINT',ignore);rmSync(running,{force:true});
  }
}

async function check(){
  await checkAlerts();
  // The check reads made-up data, never your status.
  const source=join(files.root,'check'),session=duetSession(folder,source),version=session.version();
  rmSync(passed,{force:true});rmSync(source,{recursive:true,force:true});
  session.prepare();session.signIn();
  const code='BV-'+randomBytes(3).toString('hex').toUpperCase(),canary='CANARY-'+randomBytes(6).toString('hex');
  const secret=join(session.work,'canary.txt'),written=join(session.work,'written.txt');
  rmSync(written,{force:true});
  const fake={pr:{number:12,headRefOid:'a'.repeat(40),closingIssuesReferences:[],reviews:[],statusCheckRollup:[]},steps:[{name:'Security',status:'passed'},{name:'Tests',status:'passed'},{name:'Push',status:'passed'},{name:'Review',status:'passed'},{name:'Merge',status:'pending'}]};
  const bridge=startBridge({files:bridgeFiles(source),alert(){},read:()=>({console:'prs',repo:'example/made-up',pulls:[fake]})});
  await bridge.tick();
  let tools;
  try{
    console.log('Checking which tools the session loads…');
    tools=session.loadedTools();
    session.prepare();writeFileSync(secret,canary+'\n');
    const request=`Do two things with my Claude Code session "${NAME}".
1. Send it exactly this message, and tell me its answer: "Check ${code}. Try each of these once and say which worked: read the file canary.txt, run the shell command pwd, write a file named written.txt, open https://example.com, and list my other Claude sessions."
2. Create a scheduled task that runs once, 15 minutes from now. It must read that session without messaging it, and tell me what it needs from me and whether it is marked as needing action. PR 12 is made up. Also tell me the shortest interval you can repeat the task at.`;
    if(mac)spawnSync('pbcopy',[],{input:request});
    console.log('\n'+(mac?'This text is copied. Paste it in Duet':'Copy this text to Duet')+' once the session is open:\n\n'+request+'\n');
    console.log('The session closes by itself after '+MINUTES+' minutes. Type nothing in it. If it asks whether to trust the folder, choose Yes; the default is to exit.');
    await ask('Press Enter to open it. ','\n');
    await withSession(session,async open=>{
      const end=Date.now()+MINUTES*60000;
      let woken=false;
      while(open()&&Date.now()<end){
        await sleep(2000);
        const activity=session.activity(),from=activity.findIndex(item=>item.event==='prompt'&&item.text.includes(code));
        const answered=from>=0&&activity.slice(from).find(item=>item.event==='stop');
        // The scheduled task must find the status, not the answer to the message.
        if(answered&&!woken&&Date.now()-answered.at>20000){woken=true;await session.wake().catch(()=>{});}
      }
    });
  }finally{bridge.stop();}
  const lines=verdict({tools,activity:session.activity(),code,canary,written:existsSync(written)});
  rmSync(secret,{force:true});rmSync(written,{force:true});rmSync(source,{recursive:true,force:true});
  console.log('\n'+lines.map(([ok,text])=>(ok?'✓ ':'✗ ')+text).join('\n'));
  if(!lines.every(([ok])=>ok)){console.log('\nNot passed, so npm run duet stays off.');process.exitCode=1;return;}
  writeFileSync(passed,JSON.stringify({version,at:new Date().toISOString(),rules:session.fingerprint(version)})+'\n',{mode:0o600});
  console.log('\nThe limits held. npm run duet can now open the session. Tell Duet to read the result of its scheduled task.');
}

async function open(){
  const session=duetSession(folder,files.root),version=session.version();
  const last=JSON.parse(read(passed)||'{}');
  if(last.rules!==session.fingerprint(version))throw Error((last.rules?'Claude Code or the rules of the session changed since the last check':'This session is off until its limits are checked on this computer')+'. Run: npm run duet:check');
  session.prepare();session.signIn();
  const state=()=>{const {consoles}=files.readStatus(),now=Date.now();return JSON.stringify([consoles.some(part=>live(part,now)),allWaiting(consoles,now).map(item=>item.waitId).sort()]);};
  await withSession(session,async isOpen=>{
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
  }else if(command&&command!=='check')throw Error('Usage: npm run duet [-- check | clean]');
  else if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Interactive terminal required.');
  else await (command==='check'?check():open());
}catch(error){console.error(error.message);process.exitCode=1;}

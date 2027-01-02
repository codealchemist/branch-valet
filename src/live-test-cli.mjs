#!/usr/bin/env node
// Runs a repository locally in the disposable app container, without an agent session.
import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startLiveTest} from './live-test.mjs';

async function main(){
  const {stdin,stdout}=process,folder=resolve(process.argv[2]||process.cwd()),mode=process.argv[3]||'auto';
  if(!stdin.isTTY||!stdout.isTTY){console.error('Interactive terminal required.');process.exitCode=2;return;}
  if(!['auto','dev','prod'].includes(mode)){console.error('Mode must be dev or prod.');process.exitCode=2;return;}
  let session,stopping=false;
  const draw=message=>stdout.write('\x1b[2J\x1b[HBranchValet · Docker runner\n\n'+message+'\n');
  const stop=async()=>{if(stopping)return;stopping=true;stdin.off('data',key);try{if(session)await session.stop();}finally{if(stdin.isTTY)stdin.setRawMode(false);stdin.pause();stdout.write('\x1b[2J\x1b[H');}};
  const key=async text=>{for(const k of text){if(k==='q'||k==='\x1b'||k==='\x03'){await stop();process.exit(k==='\x03'?130:0);}if(k==='r'&&session)session.reopen();if(k==='l'&&session)draw('App log:\n\n'+await session.log()+'\n\nPress q to stop · r to reopen · l for logs');}};
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',key);
  const onSignal=()=>{void stop().finally(()=>process.exit(130));};
  process.once('SIGINT',onSignal);process.once('SIGTERM',onSignal);
  try{
    session=await startLiveTest({kind:'local',folder},{mode,onStage:draw});
    draw('App: '+session.url+'\nBrowser: '+(session.browser||'No supported browser was found; press r to try again.')+'\n\nPress q to stop · r to reopen · l for logs');
  }catch(error){await stop();console.error(error.message);process.exitCode=1;}
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});

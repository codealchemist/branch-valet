#!/usr/bin/env node
// Runs a repository locally in the disposable app container, without an agent session.
import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startLiveTest} from './live-test.mjs';
import {createInteractiveMenu} from './docker-runner/interactive-menu.mjs';

async function main(){
  const {stdin,stdout}=process,folder=resolve(process.argv[2]||process.cwd()),mode=process.argv[3]||'auto';
  if(!stdin.isTTY||!stdout.isTTY){console.error('Interactive terminal required.');process.exitCode=2;return;}
  if(!['auto','dev','prod'].includes(mode)){console.error('Mode must be dev or prod.');process.exitCode=2;return;}
  let session,menu,stopping=false;
  const draw=message=>stdout.write('\x1b[2J\x1b[H'+(menu?menu.lines(stdout.columns||80,stdout.rows||24).join('\n'):'BranchValet · Docker runner\n\n'+message+'\n'));
  const stop=async()=>{if(stopping)return;stopping=true;stdin.off('data',key);try{if(session)await session.stop();}finally{if(stdin.isTTY)stdin.setRawMode(false);stdin.pause();stdout.write('\x1b[2J\x1b[H');}};
  const key=async text=>{for(const k of text.match(/\x1b\[[A-Z]|./gsu)||[]){if(!menu){if(['q','\x1b','\x03'].includes(k)){await stop();process.exit(k==='\x03'?130:0);}continue;}if(await menu.key(k)){await stop();process.exit(0);}}};
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',key);
  const onSignal=()=>{void stop().finally(()=>process.exit(130));};
  process.once('SIGINT',onSignal);process.once('SIGTERM',onSignal);
  try{
    session=await startLiveTest({kind:'local',folder},{mode,onStage:draw});
    menu=createInteractiveMenu({url:session.url,browser:session.browser,log:()=>session.log(),reopen:()=>session.reopen(),stop:()=>session.stop(),paint:()=>draw('')});
    draw('');
  }catch(error){await stop();console.error(error.message);process.exitCode=1;}
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});

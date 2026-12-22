#!/usr/bin/env node
import {scheduleUpdates} from './security.mjs';
import {resolve} from 'node:path';
import {realpathSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {prLog} from './pr-log.mjs';
import {createConsole} from './pr-console.mjs';
import {appConfig,installation,useAppForWrites} from './pr-app.mjs';
import {gh,github} from './pr-github.mjs';
import {login,status,ready,control,usage,rework} from './pr-runtime.mjs';
import {analyze,runTests,discuss} from './pr-workers.mjs';
import {loadingAnimation,screen} from './dashboard.mjs';
import {clean} from './pr-model.mjs';

async function main(){
  const [folder,command,provider]=process.argv.slice(2);
  if(!folder||folder==='--help'){
    console.log('npm run prs -- <project-folder> [login claude|codex|check-app [PR]|logs PR]');
    return;
  }
  if(!['check-app','logs'].includes(command)&&(!process.stdin.isTTY||!process.stdout.isTTY))throw Error('Interactive terminal required.');
  if(command==='login')return login(provider);
  if(command&&!['check-app','logs'].includes(command))throw Error('Unknown PR command.');
  process.chdir(realpathSync(resolve(folder)));
  const repo=(await gh(['repo','view','--json','nameWithOwner','--jq','.nameWithOwner'])).trim();
  if(!/^[\w.-]+\/[\w.-]+$/.test(repo))throw Error('Expected a GitHub owner/repository.');
  const reviewer=async()=>installation(repo,await appConfig());
  const log=prLog(repo);
  if(command==='logs'){
    console.log(clean(log.read(Number(provider)).join('\n\n')||'No recorded events for this PR.'));
    return;
  }
  if(command==='check-app'){
    if(provider&&!/^[1-9]\d*$/.test(provider))throw Error('Expected a PR number.');
    const pr=provider&&JSON.parse(await gh(['pr','view',provider,'-R',repo,'--json','number,headRefOid']));
    try{
      const app=await reviewer();
      const message=app.login+' has pull request write access to '+repo;
      if(pr)log.record(pr,'GitHub','access check',message);
      console.log(message);
    }catch(err){
      if(pr)log.record(pr,'GitHub','access check',err.message);
      throw err;
    }
    return;
  }
  let ended=false,suspended=false;
  const animate=loadingAnimation(paint),terminal=screen();
  function paint(){
    animate(!ended&&!suspended&&app.running());
    const width=process.stdout.columns||100,height=process.stdout.rows||28;
    if(!ended&&!suspended)terminal.paint(app.render(width,height),width,height);
  }
  function quit(){
    if(suspended)return;
    if(app.s.busy.size){app.s.message='Wait for active PR tasks to finish before closing.';paint();return;}
    cleanup();process.exit(0);
  }
  function cleanup(){
    if(ended)return;
    ended=true;animate(false);
    clearInterval(timer);clearInterval(poll);clearInterval(metrics);
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  }
  function open(pr){
    const child=spawn('gh',['pr','view',String(pr.number),'-R',repo,'--web'],{stdio:'ignore'});
    child.on('error',()=>{app.s.message='Could not open the browser.';paint();});
  }
  async function manage(provider,action){
    if(!['setup','shell'].includes(action))return control(provider,action);
    return inTerminal(()=>control(provider,action));
  }
  async function inTerminal(run){
    if(suspended)throw Error('Terminal already in use.');
    suspended=true;
    process.stdin.off('data',app.key);process.stdin.setRawMode(false);process.stdin.pause();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
    try{await run();}
    finally{
      process.stdout.write('\x1b[?1049h\x1b[?25l');
      process.stdin.setRawMode(true);process.stdin.on('data',app.key);process.stdin.resume();
      suspended=false;terminal.reset();paint();
    }
  }
  const talk=(...args)=>inTerminal(()=>discuss(...args));
  // Host-side GitHub writes act as the App. Without it they use your own login, shown in the header.
  let writer={};
  await useAppForWrites(repo,{onStatus:status=>{writer=status;}});
  const app=createConsole({repo,talk,log,usage,status,ready,manage,git:github(repo,gh,reviewer),rework,analyze,runTests,paint,quit,open,writer:()=>writer});
  const poll=setInterval(app.poll,15000);
  const metrics=setInterval(app.sample,2000);
  app.poll();
  const timer=setInterval(app.refresh,60000);
  process.once('exit',cleanup);
  process.once('SIGTERM',()=>process.exit(0));
  process.on('SIGINT',quit);
  process.stdout.on('resize',paint);
  process.stdin.setRawMode(true);process.stdin.setEncoding('utf8');
  process.stdin.on('data',app.key);process.stdin.resume();
  process.stdout.write('\x1b[?1049h\x1b[?25l');
  scheduleUpdates(message=>{app.s.message=message;paint();});
  await app.refresh();
}
main().catch(err=>{console.error(clean(err.message));process.exitCode=1;});

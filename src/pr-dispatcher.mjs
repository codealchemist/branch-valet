#!/usr/bin/env node
import {capacity} from './agent-capacity.mjs';
import {requireMigrated} from './migrate.mjs';
import {scheduleUpdates} from './security.mjs';
import {resolve} from 'node:path';
import {realpathSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {prLog} from './pr-log.mjs';
import {consoleWork,createConsole} from './pr-console.mjs';
import {gh,github} from './pr-github.mjs';
import {keepClean} from './docker-cleanup.mjs';
import {keepCapturesClean} from './captures.mjs';
import {cleanMergedPrs,cleanupText} from './pr-cleanup.mjs';
import {jobSummaries,saveLog} from './job-logs.mjs';
import {followReviews} from './copilot-usage.mjs';
import {login,status,ready,control,usage,rework} from './pr-runtime.mjs';
import {analyze,runTests,discuss} from './pr-workers.mjs';
import {loadingAnimation,screen} from './dashboard.mjs';
import {withWheel} from './wheel.mjs';
import {providers} from './agent-adapters.mjs';
import {clean} from './pr-model.mjs';
import {readPeople} from './owners.mjs';
import {settleTests} from './test-labels.mjs';
import {agentPull} from './bridge-state.mjs';
import {startBridge,waitingLine} from './bridge.mjs';
import {stayAwake} from './stay-awake.mjs';

const LEAVING='npm run prs is going away. Use the Issues console of branch-valet and press 2.';
async function main(){
  const [folder,command,provider]=process.argv.slice(2);
  if(!folder||folder==='--help'){
    console.log('npm run prs -- <project-folder> [login '+providers.join('|')+'|logs PR]\n'+LEAVING);
    return;
  }
  if(command!=='logs'&&(!process.stdin.isTTY||!process.stdout.isTTY))throw Error('Interactive terminal required.');
  requireMigrated();
  if(command==='login')return login(provider);
  if(command&&command!=='logs')throw Error('Unknown PR command.');
  process.chdir(realpathSync(resolve(folder)));
  const repo=(await gh(['repo','view','--json','nameWithOwner','--jq','.nameWithOwner'])).trim();
  if(!/^[\w.-]+\/[\w.-]+$/.test(repo))throw Error('Expected a GitHub owner/repository.');
  process.env.BRANCH_VALET_REPO=repo;
  await readPeople(repo,gh);
  const log=prLog(repo);
  if(command==='logs'){
    console.log(clean(log.read(Number(provider)).join('\n\n')||'No recorded events for this PR.'));
    return;
  }
  let ended=false,suspended=false;
  const animate=loadingAnimation(paint),terminal=screen();
  function paint(){
    animate(!ended&&!suspended&&app.running());
    const width=process.stdout.columns||100,height=process.stdout.rows||28;
    if(ended||suspended)return;
    terminal.paint(app.render(width,height),width,height);
    terminal.wheel(true);
  }
  function quit(){
    if(suspended)return;
    if(app.s.busy.size){work.leaving=true;app.s.message='';paint();return;}
    cleanup();process.exit(0);
  }
  function cleanup(){
    if(ended)return;
    ended=true;animate(false);terminal.wheel(false);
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
    suspended=true;terminal.wheel(false);
    process.stdin.off('data',onInput);process.stdin.setRawMode(false);process.stdin.pause();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
    try{await run();}
    finally{
      process.stdout.write('\x1b[?1049h\x1b[?25l');
      process.stdin.setRawMode(true);process.stdin.on('data',onInput);process.stdin.resume();
      suspended=false;terminal.reset();paint();
    }
  }
  const talk=(...args)=>inTerminal(()=>discuss(...args));
  let bridge,sweepDocker,sweepShots;
  const work=consoleWork(),git=github(repo,gh);
  const list=async()=>{const asked=Date.now(),prs=await settleTests(repo,await git.list(),git,asked);void followReviews(repo,prs).catch(()=>{});return prs;};
  const app=createConsole({repo,work,notice:LEAVING,talk,inTerminal,waiting:()=>waitingLine(bridge?.waiting()||[]),cleanMerged:async()=>{void sweepDocker?.();void sweepShots?.();return cleanupText(await cleanMergedPrs(repo));},log,usage,status,ready,manage,git:{...git,list},rework,analyze,runTests,paint,quit,open,saveOutput:saveLog});
  const onInput=withWheel(app.key,app.wheel);
  const poll=setInterval(app.poll,15000);
  const metrics=setInterval(app.sample,2000);
  app.poll();
  const timer=setInterval(app.refresh,60000);
  const awake=stayAwake({say:message=>{app.s.message=message;paint();}});
  setInterval(()=>awake.set([...app.s.busy.values()].some(job=>job.role!=='discussion')),5000);
  process.once('exit',cleanup);
  process.once('SIGTERM',()=>process.exit(0));
  process.on('SIGINT',quit);
  process.stdout.on('resize',paint);
  process.stdin.setRawMode(true);process.stdin.setEncoding('utf8');
  process.stdin.on('data',onInput);process.stdin.resume();
  process.stdout.write('\x1b[?1049h\x1b[?25l');
  sweepShots=keepCapturesClean(repo);
  sweepDocker=keepClean(message=>{app.s.message=message;paint();});
  scheduleUpdates(message=>{app.s.message=message;paint();});
  // Only after the first list, so that an empty screen does not end what waits.
  bridge=startBridge({logs:jobSummaries({repo}),changed:paint,actions:app.remoteAll,say:message=>{app.s.message=message;paint();},
    read:()=>app.s.updated==='—'?null:{console:'prs',repo,pulls:app.progress().filter(agentPull),capacity:capacity(app.agents())}});
  await app.refresh();
}
main().catch(err=>{console.error(clean(err.message));process.exitCode=1;});

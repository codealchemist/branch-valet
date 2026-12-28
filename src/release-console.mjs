// The Issues console's side of a release: what R and Duet can start, and what follows by
// itself. The work runs in release.mjs, as its own process that goes on after you quit.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {api,releaseRunning,releaseStore} from './release.mjs';
import {RELEASE_LEVELS} from './release-plan.mjs';
import {chosen as local} from './pr-model.mjs';
import {cancelDrafts} from './resource-scheduler.mjs';

const program=fileURLToPath(new URL('./release.mjs',import.meta.url));
// Several merges in a row give one update of the pull request.
const QUIET=5*60000;
// Nothing on GitHub changes before these steps.
const STOPPABLE=['find','notes','summary','version','privacy','tests'];
// The process and what it started, such as docker commands, are one group.
function kill(pid){try{process.kill(-pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;process.kill(pid,'SIGTERM');}}

// agents() lists {name, reason}. reason says why the agent cannot work now, or ''.
// busy() says why no new work starts now, or ''. say shows a message.
export function releaseConsole({repo,folder,agents=()=>local.map(name=>({name,reason:''})),say=()=>{},busy=()=>'',store=releaseStore(repo),ask=api,running=releaseRunning,now=Date.now,stopAgents=cancelDrafts,end=kill,
  start=args=>spawn(process.execPath,[program,folder,...args],{stdio:'ignore',detached:true})}){
  // The screen is drawn several times a second. The file changes less often.
  let state={},stateAt=0;
  const saved=()=>{if(Math.abs(Date.now()-stateAt)>400){state=store.read();stateAt=Date.now();}return state;},reload=()=>{stateAt=0;};
  let child=null,ticking=false,step='',seen=store.read().last?.at,moved=null,ended=()=>{};
  // What was started by itself, so that a failure is not repeated on every refresh.
  const tried=new Set();
  const list=numbers=>numbers.map(number=>'PR #'+number).join(', ');
  const working=()=>Boolean(child||step);
  // The choice for the last release of this project, then Claude.
  const agent=()=>{const names=agents().map(item=>item.name),{agent:last}=store.read();return names.includes(last)?last:names[0]||'claude';};
  function run(args){
    if(working())return say('A release is already running'+(step?' · '+step:'')+'.');
    step='Starting';
    child=start(args);
    child.on('error',()=>{child=null;});
    child.on('exit',()=>{child=null;});
    child.unref?.();
    say('Release · starting');
  }
  function prepare({agent:name=agent(),version}={}){
    const reason=agents().find(item=>item.name===name)?.reason;
    if(reason)return say('Release · '+reason);
    return run(['--prepare','--agent',name,...(version?['--version',version]:[])]);
  }
  const tag=()=>run(['--finish','--anyway']);
  const canStop=()=>{const {run:now,job}=saved();return Boolean(working()&&job?.pid&&!now?.renaming&&Object.entries(now?.steps||{}).find(([id,item])=>item.status==='running'&&STOPPABLE.includes(id)));};
  async function stop(){
    const {job}=store.read();reload();
    if(!canStop()||!await running({job}))return say('The release cannot be stopped at this step.');
    // The agent works in its container, which does not notice that the process ends.
    await stopAgents(job.pid).catch(()=>{});
    // It may have moved on meanwhile.
    reload();
    if(!canStop())return say('The release cannot be stopped at this step.');
    end(job.pid);
    const {run:now}=store.read(),at=Date.now();
    for(const item of Object.values(now?.steps||{}))if(item.status==='running')Object.assign(item,{status:'failed',detail:'stopped by you',ended:at});
    store.save({job:undefined,run:now&&{...now,ended:at},last:{ok:false,at,text:'You stopped it. Notes that were written are kept.'}});
  }
  // The running release, for the header.
  function job(){
    if(!working())return null;
    const {job:now,run:steps,version,held}=saved(),on=Object.values(steps?.steps||{}).find(item=>item.status==='running');
    return {on:'release',version:held?.version||version,provider:on?.agent,phase:step.replace(/^(Claude|Codex) · /,''),started:now?.started,pid:now?.pid};
  }
  // Every two seconds: the step of a running release, and how it ended.
  let last='';
  async function watch(){
    const {job,last:result}=store.read(),active=Boolean(child)||await running({job});
    const text=active?job?.step||'Starting':'';
    if(text&&text!==last)say('Release · '+text);
    const over=Boolean(last)&&!text;
    last=step=text;
    if(active)return;
    if(result&&result.at!==seen){seen=result.at;say((result.ok?'Release · ':'✗ The release stopped · ')+result.text.split('\n')[0],30000);}
    else if(over)say('✗ The release ended without saying why. Run branch-valet release in a terminal to see more.',30000);
    if(over)ended();
  }
  // After each refresh: tags a merged release, and brings an open one up to date after
  // other merges or another release label.
  async function tick(){
    if(ticking||working()||busy())return;
    ticking=true;
    try{
      const {pr,base,forced,held,job}=store.read();
      if(!pr||held||await running({job}))return;
      const pull=await ask('repos/'+repo+'/pulls/'+pr);
      if(pull.state!=='open'){
        if(!tried.has('finish '+pr)){tried.add('finish '+pr);run(['--finish']);}
        return;
      }
      const tip=(await ask('repos/'+repo+'/commits/'+encodeURIComponent(pull.base.ref))).sha,wanted=RELEASE_LEVELS.find(level=>pull.labels.some(label=>label.name==='release:'+level))||null;
      const key=tip+' '+wanted;
      if(tip===base&&wanted===(forced||null)){moved=null;return;}
      if(moved?.key!==key)moved={key,at:now()};
      // It waits for an agent that is away, and then tries once.
      if(now()-moved.at<QUIET||tried.has(key)||agents().find(item=>item.name===agent())?.reason)return;
      tried.add(key);prepare();
    }finally{ticking=false;}
  }
  // What Duet can ask for. Without a name, the agent is the one of the last release.
  function offers(){
    const {held}=store.read(),blocked=busy()||(working()?'A release is already running':'');
    if(held)return [{action:'release-tag',version:held.version,missing:list(held.prs),blocked,run:tag}];
    const reason=name=>blocked||(agents().find(item=>item.name===name)?.reason||'').replace(/\.$/,'');
    return [{action:'release',blocked:reason(agent()),run:()=>prepare()},...agents().map(({name})=>({action:'release',agent:name,blocked:reason(name),run:()=>prepare({agent:name})}))];
  }
  return {watch,tick,offers,working,prepare,tag,stop,canStop,agent,agents,busy,saved,reload,job,step:()=>step,outdated:()=>Boolean(moved),onEnd(run){ended=run;}};
}

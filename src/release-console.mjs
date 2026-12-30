// The Issues console's side of a release: what R and Duet can start, and what follows by
// itself. The work runs in release.mjs, as its own process that goes on after you quit.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {api,releaseRunning,releaseStore} from './release.mjs';
import {RELEASE_LEVELS} from './release-plan.mjs';
import {agentName,providers} from './agent-adapters.mjs';
import {chosen as local,providerName,route} from './pr-model.mjs';
import {CHANGE_TYPES,labelledType,typeChange} from './change-types.mjs';
import {atLimit,rewriteDue} from './release-review.mjs';
import {cancelDrafts} from './resource-scheduler.mjs';

const program=fileURLToPath(new URL('./release.mjs',import.meta.url));
// Several merges in a row give one update of the pull request.
const QUIET=5*60000;
// Nothing on GitHub changes before these steps.
const STOPPABLE=['find','notes','summary','version','privacy','tests'];
// The process and what it started, such as docker commands, are one group.
function kill(pid){try{process.kill(-pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;process.kill(pid,'SIGTERM');}}

// agents() lists {name, reason, until}. reason says why the agent cannot work now, or ''.
// until is when its usage limit resets, if that is why.
// review() says how the review of the open release goes: {running, auto, failed,
// asks, approved, request, agent, same}. agent is the one of the agent: label, and same
// says that the reviewer: label names it too. request names what GitHub says that somebody asked for.
// busy() says why no new work starts now, or ''. say shows a message.
export function releaseConsole({repo,folder,agents=()=>local.map(name=>({name,reason:''})),say=()=>{},busy=()=>'',review=()=>({}),store=releaseStore(repo),ask=api,running=releaseRunning,now=Date.now,stopAgents=cancelDrafts,end=kill,
  start=args=>spawn(process.execPath,[program,folder,...args],{stdio:'ignore',detached:true})}){
  // The screen is drawn several times a second. The file changes less often.
  let state={},stateAt=0;
  const saved=()=>{if(Math.abs(Date.now()-stateAt)>400){state=store.read();stateAt=Date.now();}return state;},reload=()=>{stateAt=0;};
  let child=null,ticking=false,step='',seen=store.read().last?.at,moved=null,ended=()=>{};
  // What was started by itself, so that a failure is not repeated on every refresh.
  const tried=new Set();
  const list=numbers=>numbers.map(number=>'PR #'+number).join(', ');
  const working=()=>Boolean(child||step);
  // The agent of the agent: label on the open release, so that you can give it to the other
  // one there. Then the choice for the last release of this project, then Claude.
  const chosen=(labelled=review().agent)=>{const names=agents().map(item=>item.name),{agent:last}=store.read();return [labelled,last].find(name=>names.includes(name))||names[0]||providers[0];};
  // Work does not wait for a usage limit while another agent can do it. A full slot or a
  // stopped container changes nothing: the first is short, and the second needs you.
  const standIn=name=>{const list=agents(),item=list.find(item=>item.name===name);return item?.until&&list.find(other=>other.name!==name&&!other.reason)?.name||name;};
  const agent=labelled=>standIn(chosen(labelled));
  function run(args){
    if(working())return say('A release is already running'+(step?' · '+step:'')+'.');
    step='Starting';
    child=start(args);
    child.on('error',()=>{child=null;});
    child.on('exit',()=>{child=null;});
    child.unref?.();
    say('Release · starting');
  }
  function prepare({agent:name,labelled,version,rewrite,round}={}){
    // instead: the agent that should have done it. An agent that you pick is never replaced.
    const first=name||labelled||chosen(),until=!name&&agents().find(item=>item.name===first)?.until;
    name=name||standIn(first);
    const instead=name!==first&&first;
    const reason=agents().find(item=>item.name===name)?.reason;
    if(reason)return say('Release · '+reason);
    // Your own start gives it all its rounds again.
    if(rewrite&&!working()){const {pr}=store.read();store.save({rounds:round||{pr,count:0,request:review().request}});}
    const started=run(['--prepare','--agent',name,...(instead?['--instead-of',instead]:[]),...(version?['--version',version]:[]),...(rewrite?['--rewrite']:[])]);
    if(instead&&step==='Starting')say('Release · '+atLimit(instead,until)+', so '+providerName(name)+' does it');
    return started;
  }
  // The types that you confirmed or changed for pull requests without one, as {number, type}.
  // They become labels, and the update writes the changelog with them.
  let labeling=false;
  async function setTypes(chosen){
    if(working()||labeling)return say('A release is already running.');
    const reason=busy();
    if(reason)return say(reason+'.');
    labeling=true;
    const done=[],kept=[],same=[];
    try{
      say('Release · writing the types on '+chosen.length+(chosen.length===1?' pull request':' pull requests'));
      for(const {number,type,now:before} of chosen){
        if(!CHANGE_TYPES.includes(type))throw Error('Unknown type.');
        const path='repos/'+repo+'/issues/'+number+'/labels',now=(await ask(path)).map(label=>label.name);
        // before: the type that a label or a commit gave it, which you were asked about.
        if(before===type){same.push(number);continue;}
        // Somebody may have set one since the last update. That one counts.
        if(labelledType(now)&&labelledType(now)!==before){kept.push(number);continue;}
        const {add,remove}=typeChange(now,type);
        if(add.length)await ask(path,{method:'POST',body:{labels:add}});
        for(const name of remove)await ask(path+'/'+encodeURIComponent(name),{method:'DELETE'});
        done.push(number);
      }
    }catch(error){return say('✗ The types were not all written'+(done.length?', only on '+list(done):'')+' · '+error.message.replace(/\s+/g,' ').slice(0,160),30000);}
    finally{
      labeling=false;
      // You decided these, so no review asks you again.
      const {owner=[],settled=[]}=store.read(),decided=[...done,...same];
      if(decided.length)store.save({owner:owner.filter(item=>!decided.includes(item.number)),settled:[...new Set([...settled,...decided])]});
      reload();
    }
    if(!done.length&&!kept.length)return say('Release · '+list(same)+(same.length===1?' stays as it is':' stay as they are'));
    prepare();
    if(kept.length)say('Release · '+list(kept)+' had a type already, so that one stays');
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
    return {on:'release',version:held?.version||version,provider:on?.agent,phase:step.replace(new RegExp('^(?:'+providers.map(agentName).join('|')+') · '),''),started:now?.started,pid:now?.pid};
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
      const {pr,base,forced,held,job,last}=store.read();
      if(!pr||held||await running({job}))return;
      const pull=await ask('repos/'+repo+'/pulls/'+pr);
      if(pull.state!=='open'){
        if(!tried.has('finish '+pr)){tried.add('finish '+pr);run(['--finish']);}
        return;
      }
      const tip=(await ask('repos/'+repo+'/commits/'+encodeURIComponent(pull.base.ref))).sha,wanted=RELEASE_LEVELS.find(level=>pull.labels.some(label=>label.name==='release:'+level))||null;
      const key=tip+' '+wanted;
      // A review asks for changes. The update brings in what was merged since, too.
      const round=rewriteDue(store.read(),review()),owners=route(pull,'agent'),labelled=chosen(owners.length===1?owners[0]:''),name=standIn(labelled),away=agents().find(item=>item.name===name)?.reason;
      if(round&&!away){prepare({labelled,rewrite:true,round});say('Release · the review asks for changes, so '+providerName(name)+' writes its texts again'+(name===labelled?'':', because '+atLimit(labelled,agents().find(item=>item.name===labelled)?.until)));return;}
      if(tip===base&&wanted===(forced||null)){moved=null;return;}
      if(moved?.key!==key)moved={key,at:now()};
      // It waits for an agent that is away, and then tries once.
      if(now()-moved.at<QUIET||tried.has(key)&&!last?.limited||away)return;
      tried.add(key);prepare({labelled});
    }finally{ticking=false;}
  }
  // What Duet can ask for. Without a name, agent() chooses.
  function offers(){
    const {held}=store.read(),blocked=busy()||(working()?'A release is already running':'');
    if(held)return [{action:'release-tag',version:held.version,missing:list(held.prs),blocked,run:tag}];
    const reason=name=>blocked||(agents().find(item=>item.name===name)?.reason||'').replace(/\.$/,'');
    return [{action:'release',blocked:reason(agent()),run:()=>prepare()},...agents().map(({name})=>({action:'release',agent:name,blocked:reason(name),run:()=>prepare({agent:name})}))];
  }
  return {watch,tick,review,offers,working,prepare,setTypes,tag,stop,canStop,agent,agents,busy,saved,reload,job,step:()=>step,outdated:()=>Boolean(moved),onEnd(run){ended=run;}};
}

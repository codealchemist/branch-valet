// The Issues console's side of a release: R, what Duet can ask for, and what follows by
// itself. The work runs in release.mjs, as its own process that goes on after you quit.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {api,releaseRunning,releaseStore} from './release.mjs';
import {RELEASE_LEVELS,plainVersion} from './release-plan.mjs';

const program=fileURLToPath(new URL('./release.mjs',import.meta.url));
// Several merges in a row give one update of the pull request.
const QUIET=5*60000;

// busy() says why no new work starts now, or ''. say shows a message.
export function releaseConsole({repo,folder,agent='claude',say=()=>{},open=()=>{},busy=()=>'',store=releaseStore(repo),ask=api,running=releaseRunning,now=Date.now,
  start=args=>spawn(process.execPath,[program,folder,'--agent',agent,...args],{stdio:'ignore',detached:true})}){
  let child=null,ticking=false,step='',seen=store.read().last?.at,moved=null;
  // What was started by itself, so that a failure is not repeated on every refresh.
  const tried=new Set();
  const list=numbers=>numbers.map(number=>'PR #'+number).join(', ');
  const working=()=>Boolean(child||step);
  function run(args){
    if(working())return say('A release is already running'+(step?' · '+step:'')+'.');
    step='Starting';
    child=start(args);
    child.on('error',()=>{child=null;});
    child.on('exit',()=>{child=null;});
    child.unref?.();
    say('Release · starting');
  }
  // Every two seconds: the step of a running release, and how it ended.
  let last='';
  async function watch(){
    const {job,last:end}=store.read(),active=Boolean(child)||await running({job});
    const text=active?job?.step||'Starting':'';
    if(text&&text!==last)say('Release · '+text);
    last=step=text;
    if(active)return;
    if(end&&end.at!==seen){seen=end.at;say((end.ok?'Release · ':'✗ The release stopped · ')+end.text.split('\n')[0],30000);}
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
      if(now()-moved.at<QUIET||tried.has(key))return;
      tried.add(key);run(['--prepare']);
    }finally{ticking=false;}
  }
  // For the console's question: {title, items: [{label, shortcut, run}]}. An item with ask
  // needs a text first: {text, run(value)}.
  function question(){
    const {pr,url,version,held,last}=store.read(),failed=last&&!last.ok?' Last time it stopped: '+last.text.split('\n')[0]:'';
    if(working())return {title:'A release is running · '+step+'. It goes on after you quit.',items:pr?[{label:'Open PR #'+pr,shortcut:'o',run:()=>open(url)}]:[]};
    if(held)return {title:'v'+held.version+' is merged but not tagged: '+list(held.prs)+' came in before it and the changelog does not have '+(held.prs.length===1?'it':'them')+'. Tag it anyway and add '+(held.prs.length===1?'it':'them')+' to the notes on GitHub?',
      items:[{label:'Tag v'+held.version,shortcut:'t',run:()=>run(['--finish','--anyway'])}]};
    if(pr)return {title:'Release v'+version+' waits for you in PR #'+pr+'. Merging it creates the tag and the GitHub release.'+failed,
      items:[{label:'Open PR #'+pr,shortcut:'o',run:()=>open(url)},{label:'Change version',shortcut:'v',ask:{text:'Exact version for this release, now '+version+'. auto goes back to the calculated one',
        run:value=>value==='auto'||plainVersion(value)?run(['--prepare','--version',value]):say('A version has to be of the form 1.2.3.')}},
        {label:'Update it now',shortcut:'u',run:()=>run(['--prepare'])}]};
    return {title:'Prepare the next release? '+(agent==='codex'?'Codex':'Claude')+' describes what was merged, and a pull request opens with the version and the changelog. Nothing is merged or deployed.'+failed,
      items:[{label:'Prepare release',shortcut:'y',run:()=>run(['--prepare'])}]};
  }
  // What Duet can ask for.
  function offers(){
    const {held}=store.read(),blocked=busy()||(working()?'A release is already running':'');
    return held?[{action:'release-tag',version:held.version,missing:list(held.prs),blocked,run:()=>run(['--finish','--anyway'])}]:[{action:'release',blocked,run:()=>run(['--prepare'])}];
  }
  return {watch,tick,question,offers,working};
}

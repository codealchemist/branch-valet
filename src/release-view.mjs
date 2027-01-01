// The releases of a project, over the issue list: the open one first with its steps, then
// the earlier ones with their notes. It only shows and asks. The work is in release.mjs.
import {stripVTControlCharacters} from 'node:util';
import wrapAnsi from 'wrap-ansi';
import {color,fitWidth,footerRow,loadingFrame,menuButton,menuDivider,actionLines,containerLabel,listHelp,nextRow,scrollHelp} from './dashboard.mjs';
import {AGENT_HELP,AGENTS_HINT,agentsHelp,agentsKey,agentsLine,agentsLines,agentsMenu} from './agents-view.mjs';
import {duration,flowLines,nowLine} from './flow.mjs';
import {markdown} from './markdown.mjs';
import {providers} from './agent-adapters.mjs';
import {clean,providerName} from './pr-model.mjs';
import {RELEASE_STEPS,api} from './release.mjs';
import {RELEASE_BRANCH,chosenIn,compareVersions,listedIn,plainVersion} from './release-plan.mjs';
import {updateNotice} from './updates.mjs';
import {headerLines} from './running-work.mjs';
import {atLimit,reviewStatus,rewriteDue,roundsOf} from './release-review.mjs';
import {settings} from './settings.mjs';
import {versionPicker} from './version-picker.mjs';
import {CHANGE_TYPES,isType} from './change-types.mjs';
import {wheelRows} from './wheel.mjs';

const one=text=>clean(text||'').replace(/\s+/g,' ').trim();
const day=text=>text?new Date(text).toLocaleDateString('en-CA'):'—';
const versionOf=pull=>/^Release v(\d+\.\d+\.\d+)$/.exec(pull.title)?.[1]||pull.head.ref.slice(RELEASE_BRANCH.length);
// The notes in the description of a release pull request, without what surrounds them.
export const notesIn=body=>{const at=String(body||'').search(/^## v?\d/m);return at<0?'':body.slice(at).replace(/<!-- branch-valet-[^>]*-->/g,'').trim();};
const changesIn=notes=>(String(notes||'').match(/^- /gm)||[]).length;

// The published releases and version tags of GitHub, newest first, and the open pull request.
export async function readReleases(repo,ask=api){
  const get=path=>ask('repos/'+repo+'/'+path);
  const [releases,tags,pulls]=await Promise.all([get('releases?per_page=100'),get('git/matching-refs/tags/v?per_page=100'),get('pulls?state=all&sort=updated&direction=desc&per_page=100')]);
  const ours=pulls.filter(pull=>pull.head.ref.startsWith(RELEASE_BRANCH)&&pull.head.repo?.full_name?.toLowerCase()===repo.toLowerCase());
  const open=ours.find(pull=>pull.state==='open'),merged=new Map(ours.filter(pull=>pull.merged_at).map(pull=>[versionOf(pull),pull]));
  const commits=new Map(tags.map(tag=>[tag.ref.replace('refs/tags/',''),tag.object.type==='commit'?tag.object.sha:'']));
  const past=releases.filter(item=>!item.draft).map(item=>({tag:item.tag_name,date:item.published_at,notes:item.body||'',url:item.html_url}));
  for(const tag of commits.keys())if(/^v\d/.test(tag)&&!past.some(item=>item.tag===tag))past.push({tag,notes:'',url:'https://github.com/'+repo+'/tree/'+encodeURIComponent(tag),only:true});
  for(const item of past){const version=item.tag.replace(/^v/,''),pull=merged.get(version);Object.assign(item,{version,commit:commits.get(item.tag)||'',pr:pull?.number,date:item.date||pull?.merged_at});}
  past.sort((a,b)=>plainVersion(a.version)&&plainVersion(b.version)?compareVersions(b.version,a.version):plainVersion(b.version)-plainVersion(a.version)||Date.parse(b.date||0)-Date.parse(a.date||0));
  return {past,open:open&&{number:open.number,version:versionOf(open),url:open.html_url,body:open.body||'',created:open.created_at,count:listedIn(open.body).length}};
}

const count=n=>n+(n===1?' round':' rounds'),yourTurn=()=>'your turn after '+count(settings.reviewRounds);
// The review by the other agent, as a step and as the state of the release.
const REVIEWS={
  running:()=>({status:'running'}),
  passed:()=>({status:'passed',detail:'nothing to change'}),
  changes:()=>({status:'held',detail:'asks for changes'}),
  next:who=>({status:'pending',detail:who+' starts by itself'}),
  away:(who,until)=>({status:'pending',detail:atLimit(who.toLowerCase(),until)+' · you can merge without it'}),
  waiting:who=>({status:'pending',detail:who+' starts with Auto Send on, or with v on the pull request'}),
  failed:who=>({status:'failed',detail:who+' did not finish · v on the pull request tries again'}),
  unlabeled:()=>({status:'failed',detail:'not requested, GitHub refused the labels · w tries again'}),
  over:()=>({status:'skipped',detail:yourTurn()}),
  same:who=>({status:'pending',detail:who+' is also the reviewer · w asks the other agent'}),
  nobody:()=>({status:'skipped',detail:'no other agent was asked'}),
  old:()=>({status:'pending',detail:'asked for with the next update'})
};
// A step that repeats keeps one line, with how many times and when.
const counted=(name,list=[],running=false)=>{const n=list.length+Number(running);return {name:name+(n>1?' ×'+n:''),times:list.map(item=>item.at)};};
// What a review asks for and only a label can give.
const ownerText=owner=>'PR #'+owner[0].number+' needs type:'+owner[0].type+(owner.length>1?' and '+(owner.length-1)+' more':'');
// The corrections after a review, by the agent that wrote the texts.
export function fixesStep(review,rounds=[],{running=false,agent}={}){
  const who=agent?providerName(agent):'The writer',step=counted('Fixes after review',rounds,running);
  if(running)return {...step,status:'running',agent:who,detail:'writes the texts again'};
  if(review?.owner?.length&&!review.due)return {...step,status:'held',detail:ownerText(review.owner)+' · T changes it'};
  if(review?.id==='changes')return {...step,...(review.due?{status:'pending',detail:review.away?atLimit(agent,review.away)+' · it starts by itself then':who+' starts by itself'}:{status:'held',detail:review.over?yourTurn():'e writes the texts again'})};
  if(rounds.length)return {...step,status:'passed',detail:[...new Set(rounds.map(item=>providerName(item.who)+(item.insteadOf?' instead of '+providerName(item.insteadOf):'')))].join(', ')};
  return {...step,...(review?.id==='passed'?{status:'skipped',detail:'nothing to fix'}:{status:'pending',detail:'only if a review asks for changes'})};
}
// Who corrects the texts: the running one, or else the one of the label.
const writerOf=(state,review,running)=>running?state.agent:review?.writer||review?.agent||state.writer||state.agent;
// The review with what follows from it: due says that the writer starts by itself, and over
// that the last round is done.
function reviewOf(state,now){
  const found={...reviewStatus(state,now),listed:now?.reviews,agent:now?.agent,writer:now?.writer,away:now?.away,owner:state.owner};
  if(found.id==='changes'){
    if(rewriteDue(state,now))found.due=true;
    else if(settings.reviewRounds&&state.rounds?.pr===state.pr&&state.rounds.count>=settings.reviewRounds)found.over=true;
  }
  return found;
}
// The same corrections for the list of pull requests, where the key e means something else.
// Null for another pull request, and when no review asked for any.
export function correctionStep(state,number,now,{working=false}={}){
  if(state.pr!==number)return null;
  const review=reviewOf(state,now),{fixes}=roundsOf(state,review.listed),running=Boolean(working&&state.run?.rewrite);
  if(!running&&!fixes.length&&review.id!=='changes'&&!review.owner?.length)return null;
  const {name,...step}=fixesStep(review,fixes,{running,agent:writerOf(state,review,running)});
  return {...step,...(step.status==='held'?{detail:review.owner?.length?ownerText(review.owner)+' · 3 Releases, then T':(review.over?yourTurn()+' · ':'')+'3 Releases, then e'}:
    !running&&review.id==='over'?{status:'held',detail:yourTurn()+' · v reviews the last texts'}:step.agent?{detail:step.agent+' · '+step.detail}:{})};
}
export function reviewStep(review,rounds){
  const who=review?.provider&&providerName(review.provider),{detail,...step}=REVIEWS[review?.id]?.(who,review.until)||{status:'pending'};
  const done=['running','passed','changes'].includes(review?.id);
  return {...counted('Code review',rounds,review?.id==='running'),...step,...(done?{agent:who}:{}),...(review?.started?{started:review.started}:{}),detail:[done&&review.id!=='running'?who:'',detail].filter(Boolean).join(' · ')||undefined};
}
const reviewText=review=>review?.owner?.length&&!review.due&&review.id!=='running'?['Open · needs a label from you','35']:review?.over?['Open · your turn, changes asked','35']:review?.id==='over'?['Open · your turn, '+count(settings.reviewRounds),'35']:review?.id==='running'?[providerName(review.provider)+' is reviewing','33']:review?.id==='changes'?['Open · review asks for changes','35']:review?.id==='passed'?['Open · review passed','32']:['Open · waits for your review','36'];

// The open release for the list: what it is and who has the next move.
export function currentRelease(state,remote,{working=false,step='',outdated=false,review}={}){
  const {pr,held,run,last,job}=state,open=remote?.open,number=pr||open?.number;
  const failed=!working&&(job||last&&!last.ok);
  // An older reading does not know a pull request that was opened since.
  const gone=Boolean(remote&&pr&&open?.number!==pr&&!(last?.at>remote.at));
  const running=Object.entries(run?.steps||{}).find(([,item])=>item.status==='running');
  const [text,tone]=working?[running?(RELEASE_STEPS.find(([id])=>id===running[0])?.[1]||'Tag and GitHub release'):step||'Starting','33']:
    held?['Tag on hold','35']:gone?['Merged or closed','33']:failed?['Stopped','31']:
    outdated?['Open · update pending','33']:number?reviewText(review):['Not prepared yet','90'];
  return {current:true,pr:number,changeable:Boolean(number&&!held&&!gone&&!working),from:state.run?.from||/\*\*(\d+\.\d+\.\d+) → /.exec(open?.body)?.[1],chosen:Boolean(state.chosen||chosenIn(open?.body)),version:held?.version||(pr?state.version:open?.version),url:pr?state.url:open?.url,text,tone,working,failed,
    date:open?.created,agent:run?.agent||state.agent,count:run?.prs?.length||open?.count,body:open&&(!pr||open.number===pr)?open.body:''};
}
// Everything from finding the changes to the deploy.
export function releaseSteps(state,row,review){
  const {run,held}=state,done=row.pr&&!row.working&&!row.failed;
  const steps=RELEASE_STEPS.map(([id,name])=>{
    const saved=run?.steps?.[id];
    if(!saved)return {name,status:done&&!run?'passed':'pending',detail:done&&!run?'done':undefined};
    // Its process ended without saying so.
    return {name,...saved,agent:saved.agent&&providerName(saved.agent),...(saved.status==='running'&&!row.working?{status:'failed',ended:saved.started,detail:'interrupted'}:{}),
      detail:[saved.agent&&saved.status!=='running'?providerName(saved.agent):'',saved.status==='running'&&!row.working?'interrupted':one(saved.detail)].filter(Boolean).join(' · ')||undefined};
  });
  const tag=run?.steps?.tag,merged=held||tag,{reviews,fixes}=roundsOf(state,review?.listed),fixing=Boolean(row.working&&run?.rewrite);
  // While an update runs, the review of the new texts is still to come.
  const reviewed=!row.pr||row.failed&&review?.id!=='changes'||row.working&&!fixing?undefined:fixing?{id:'changes'}:review;
  return [...steps,reviewStep(reviewed,reviews),fixesStep(reviewed,fixes,{running:fixing,agent:writerOf(state,review,fixing)}),{name:'Your review and merge',status:merged?'passed':row.pr&&!row.working?'held':'pending',detail:merged?'merged':row.pr&&!row.working?'waits for you · PR #'+row.pr:undefined},
    tag?{name:'Tag and release',...tag,...(tag.status==='running'&&!row.working?{status:'failed',ended:tag.started}:{})}:{name:'Tag and release',status:'pending',detail:'after the merge, by itself'},
    {name:'Deploy',status:'pending',detail:'by hand'+(run?.deploy?' · '+one(run.deploy):'')}];
}

// app: see release-console.mjs. header() gives what headerLines() needs. jobs() lists the
// jobs of the running release in the shared scheduler. go(where) changes the view. agents:
// {list(): all of them, see agents-view.mjs, open(id), menu(agent): its two rows, title(agent), state(agent), blender()}.
export function createReleaseView({repo,app,header=()=>({jobs:[]}),jobs=()=>[],waiting=()=>'',system=()=>'',paint=()=>{},open=()=>{},go=()=>{},leave=()=>go('issues'),jump=()=>{},quit=()=>{},agents,ask=api,now=Date.now,read=()=>readReleases(repo,ask)}){
  const s={index:0,scroll:0,full:false,reading:false,notes:null,menu:null,picker:null,reader:null,column:0,message:'',loading:false,updated:'not read yet',error:'',remote:null,paneTop:0,page:8};
  let readAt=0;
  async function refresh(force=false){
    // Each refresh of the issues calls this. Releases change rarely.
    if(s.loading||!force&&now()-readAt<600000)return;
    s.loading=true;readAt=now();paint();
    const at=now();
    try{
      const kept=rows()[s.index]?.version;
      s.remote={...await read(),at};s.error='';s.updated=new Date().toLocaleTimeString();
      const again=rows().findIndex(row=>row.version===kept);
      if(again>=0)s.index=again;
    }catch(error){s.error=one(error.stderr||error.message).slice(0,200);readAt=0;}
    finally{s.loading=false;paint();}
  }
  const {saved,reload}=app;
  const review=()=>reviewOf(saved(),app.review?.());
  const current=()=>currentRelease(saved(),s.remote,{working:app.working(),step:app.step(),outdated:app.outdated(),review:review()});
  const rows=()=>[current(),...(s.remote?.past||[])];
  // The listed releases: the open one, unless none is prepared, and the earlier ones. A
  // release that was just tagged can be in both. Nothing until GitHub was read.
  const count=()=>s.remote?new Set(rows().map(row=>row.version).filter(Boolean)).size:undefined;
  const selected=()=>{const list=rows();return list[s.index=Math.max(0,Math.min(s.index,list.length-1))];};
  const say=text=>{s.message=one(text);paint();};
  const showsNotes=row=>s.notes??!row.current;
  // Only the release that is not merged yet has a version that can still change.
  function chooseVersion(){
    const row=selected(),highest=[row.from,...(s.remote?.past||[]).map(item=>item.version)].filter(plainVersion).sort(compareVersions).at(-1);
    s.full=s.reading=false;s.scroll=0;
    s.picker=versionPicker({version:row.version,above:highest,taken:(s.remote?.past||[]).map(item=>item.version)});
  }
  function applyVersion(version){
    // It may have been merged while you chose.
    const row=current();
    s.picker=null;
    if(!row.changeable)return say('This release cannot change any more: '+row.text.toLowerCase()+'.');
    s.notes=null;app.prepare({version});reload();
  }

  function chooseAgent(){
    s.column=0;
    s.menu={title:'Who writes the notes?',items:app.agents().map(({name,reason},i)=>({shortcut:String(i+1),label:providerName(name)+(reason?' · '+reason:name===app.agent()?' · current':''),disabled:Boolean(reason),reason,
      run(){s.menu=null;s.column=0;s.notes=null;app.prepare({agent:name});reload();}}))};
  }
  // The agent of the notes corrects them. The other one then reviews the new texts.
  function rewrite(){s.notes=null;app.prepare({rewrite:true});reload();}
  // Pull requests without a type: the changelog has them where the writer proposes, until
  // you confirm or change the type here.
  const picked=new Map(),typeOfPull=pr=>picked.get(pr.number)||pr.type;
  const untyped=row=>row.current&&row.changeable&&!row.failed?(saved().run?.prs||[]).filter(pr=>pr.guessed&&isType(pr.type)):[];
  const KEYS='123456789abcdefghijklmnopqrstuvwxz';
  // The ones that a review asks for come with the type they have now.
  const asked=row=>row.current&&row.changeable&&!row.failed?saved().owner||[]:[],toDecide=row=>[...untyped(row),...asked(row)];
  function chooseTypes(){
    const list=toDecide(selected());
    s.notes=false;s.scroll=s.column=0;
    s.menu={title:'Types of the changelog',ask:'Each key goes to the next type. y writes them as labels on the pull requests and updates the release.',
      get items(){return [...list.map((pr,i)=>({shortcut:KEYS[i]||' ',label:'#'+pr.number+' '+typeOfPull(pr),
        run(){picked.set(pr.number,CHANGE_TYPES[(CHANGE_TYPES.indexOf(typeOfPull(pr))+1)%CHANGE_TYPES.length]);}})),
        {shortcut:'y',label:'Write '+list.length+(list.length===1?' label':' labels')+' and update',run(){
          closeMenu();const chosen=list.map(pr=>({number:pr.number,type:typeOfPull(pr),...(pr.now?{now:pr.now}:{})}));
          return Promise.resolve(app.setTypes(chosen)).then(()=>{picked.clear();reload();paint();});}},
        {shortcut:'Esc',label:'Back',run:closeMenu}];}};
  }
  const closeMenu=()=>{s.menu=s.menu?.parent||null;s.column=0;};
  const panel=()=>{let menu=s.menu;while(menu&&!menu.panel)menu=menu.parent;return menu?.panel;};
  let agentAt=0;
  function openAgents(){
    const view={at:agentAt,full:false};
    s.menu={title:'Agents',panel:view,rows(){const list=agentsMenu(agents.list(),view,{open:agents.open,full:()=>key('a')});agentAt=view.at;return [list,[]];}};
    s.reading=false;s.column=s.scroll=0;s.message='';
  }
  function openAgent(agent){
    const parent=s.menu?.agent||s.menu?.ask?s.menu.parent:s.menu;
    s.menu={agent,title:agents.title(agent),rows:()=>agents.menu(agent),parent:parent?.agent?parent.parent:parent};s.reader=null;s.column=0;paint();
  }
  // A question that Enter answers with Back.
  function question(title,{label,text,run}){
    s.menu={title,ask:text,parent:s.menu,items:[{shortcut:'Esc',label:'Back',run:closeMenu},{shortcut:'y',label,run(){closeMenu();return run();}}]};s.column=0;s.message='';paint();
  }
  // Only while the menu of that agent is open. False when nobody would see the question.
  function askAgent(agent,asked){
    if(s.menu?.agent!==agent)return false;
    question(asked.label,asked);return true;
  }
  // A text over the lower pane, such as the details of the containers of an agent.
  async function showText(title,read,actions=[]){
    const reader=s.reader={title,actions,text:'Loading…'};s.scroll=0;paint();
    try{reader.text=await read();}catch(error){reader.text=one(error.message);}
    paint();
  }
  // Like the other views: first what acts on the selected release, then the rest, with the
  // agents last. The views are only on the first line of the screen.
  function groups(){
    const list=options();
    return agents&&!s.reader&&!s.picker&&!s.menu?[...list,[{shortcut:'a',label:'Agents',run:openAgents}]]:list;
  }
  function options(){
    if(s.reader)return [[...s.reader.actions,{shortcut:'Esc',label:'Back',run(){s.reader=null;s.column=s.scroll=0;}}]];
    if(s.menu?.ask)return [s.menu.items];
    if(s.menu?.rows){
      const [power,rest]=s.menu.rows().map(items=>items.map(({action,...item})=>({...item,run:action})));
      return [power,[...rest,{shortcut:'Esc',label:'Back',run:closeMenu}]];
    }
    if(s.menu)return [[...s.menu.items,{shortcut:'Esc',label:'Back',run:closeMenu}]];
    if(s.picker)return [[{shortcut:'Enter',label:'Use v'+s.picker.text(),disabled:Boolean(s.picker.problem()),reason:s.picker.problem(),run:()=>applyVersion(s.picker.text())},
      ...(selected().chosen?[{shortcut:'c',label:'Calculated version',run:()=>applyVersion('auto')}]:[]),{shortcut:'Esc',label:'Leave it as it was',run(){s.picker=null;}}]];
    const row=selected(),paused=app.busy(),off=reason=>({disabled:Boolean(reason),reason}),act=(shortcut,label,run,reason='')=>({shortcut,label,run,...off(reason)});
    const list=[];
    if(row.current){
      if(saved().held)list.push(act('t','Tag it anyway',()=>{app.tag();reload();},paused||(row.working?'A release is running.':'')));
      else if(!row.working)list.push(act('w',row.failed?'Try again':row.pr?'Update':'Prepare release',chooseAgent,paused));
      if(row.changeable&&review().id==='changes')list.push(act('e','Rewrite with the review',rewrite,paused));
      if(row.changeable||row.pr&&row.working)list.push(act('v','Change version',chooseVersion,paused||(row.working?'Wait until the release is ready.':'')));
      if(toDecide(row).length)list.push(act('T','Types · '+toDecide(row).length,chooseTypes,paused));
      if(row.working)list.push(act('s','Stop',()=>question('Stop',{label:'Stop',text:'Stop the release that is running? Nothing was changed on GitHub yet.',run:()=>Promise.resolve(app.stop()).then(reload)}),app.canStop()?'':'It is already changing GitHub.'));
    }
    if(row.current?row.body:saved().history?.[row.version]?.run)list.push(act('n',showsNotes(row)?'Steps':'Notes',()=>{s.notes=!showsNotes(row);s.scroll=0;}));
    const link=row.url?[act('o',row.current?'Open PR #'+row.pr:'Open on GitHub',()=>open(row.url))]:[];
    return [[...list,act('f',s.full?'Show list':'Full screen',()=>{s.full=!s.full;s.scroll=0;}),...link],[act('r','Refresh',()=>void refresh(true)),act('q','Quit',quit)]];
  }
  const buttons=()=>groups().flat();
  const press=item=>{if(item.disabled)return say(item.reason);s.message='';const result=item.run();paint();return result;};
  function move(step){s.index=Math.max(0,Math.min(rows().length-1,s.index+step));s.scroll=0;s.notes=null;s.message='';paint();}
  function key(k){
    if(/^(?:\x1b\[[AB]){2,}$/.test(k)){for(const arrow of k.match(/\x1b\[[AB]/g))key(arrow);return;}
    if(k==='\x03')return quit();
    const list=buttons();
    if(s.picker){
      s.message='';
      const item={'\r':list[0],'\x1b':list.at(-1)}[k]||list.find(item=>item.shortcut===k);
      if(item)return press(item);
      s.picker.key(k);return paint();
    }
    if(s.menu?.panel&&!s.reader&&agentsKey(s.menu.panel,k,agents.list(),{open:agents.open,close:closeMenu})){s.message='';if(k==='a')s.scroll=0;return paint();}
    if(k==='\x1b'){
      if(s.reader){s.reader=null;s.column=s.scroll=0;}
      else if(s.menu)closeMenu();
      else if(s.reading)s.reading=false;
      else if(s.full)s.full=false;
      else return leave();
      return paint();
    }
    if(k==='\x1b[D'||k==='\x1b[C'){s.column=(Math.min(s.column,list.length-1)+(k==='\x1b[D'?list.length-1:1))%list.length;return paint();}
    if(k==='\t'||k==='\x1b[Z'){s.column=nextRow(groups(),s.column,k==='\t'?1:-1);return paint();}
    const pressed=k==='\r'?list[Math.min(s.column,list.length-1)]:list.find(item=>item.shortcut===k);
    if(pressed)return press(pressed);
    if(s.menu&&!s.reader)return;
    if(k==='v'&&!s.reader)return say(selected().current?'There is no open release whose version could change.':'v'+selected().version+' is already released. Only the open release can change its version.');
    if(!s.reader&&/^[1234]$/.test(k))return go(k);
    if(!s.reader&&k==='g')return jump();
    if(!s.reader&&k==='z'){s.reading=!s.reading;return paint();}
    const pane=s.reading||s.full||s.reader,page={'\x1b[5~':-s.page,'\x1b[6~':s.page,...(pane?{' ':s.page,'\x1b[H':-Infinity,'\x1b[F':Infinity}:{})}[k];
    const step={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[k];
    if(page===undefined&&step&&!pane)return move(step);
    if(page??step){s.scroll=Math.max(0,s.scroll===Infinity?Infinity:s.scroll+(page??step));if(page===-Infinity)s.scroll=0;paint();}
  }
  function wheel(lines,row){
    if(s.picker)return;
    if(!s.full&&!s.reader&&!s.menu&&row<=s.paneTop)return move(wheelRows(lines));
    s.scroll=Math.max(0,s.scroll+lines);paint();
  }

  const wrap=(text,width)=>wrapAnsi(clean(text),Math.max(8,width),{hard:true}).split('\n');
  // Containers that work for the running release, and what waits in line.
  function containers(){
    const count=new Map();
    for(const job of jobs()){const text=job.running?job.container:job.container+' · waiting for '+(job.reason||'a free slot');count.set(text,(count.get(text)||0)+1);}
    return [...count].map(([text,n])=>'container '+text+(n>1?' · '+n+' turns':''));
  }
  function stepsPane(steps,row,width){
    const state=saved(),{run,notes={},last,held}=state,none=held?[]:untyped(row),wanted=held?[]:asked(row),out=[];
    // Above the steps, because it is for you to decide and the steps fill a normal screen.
    for(const item of wanted)out.push(...wrap('PR #'+item.number+' needs the label type:'+typeOfPull(item)+' from you',width).map(line=>color(line,'1;35')),
      ...wrap('A review asks for it, but '+one(item.why)+' decides, and no agent changes that. T changes it to type:'+typeOfPull(item)+'. In the menu, type '+item.now+' leaves it as it is.',width),fitWidth(one(item.title),width),'');
    if(none.length)out.push(color('No type: '+none.map(pr=>'#'+pr.number+' ('+typeOfPull(pr)+'?)').join(', '),'1;33'),...wrap('The changelog has '+(none.length===1?'it':'them')+' where '+providerName(state.writer||state.agent||providers[0])+' proposes. T confirms or changes that.',width),
      ...none.map(pr=>fitWidth('#'+String(pr.number).padEnd(6)+typeOfPull(pr).padEnd(9)+[one(pr.title),one(pr.reason)].filter(Boolean).join(' · '),width)),'');
    out.push(...flowLines(steps,{width}));
    // Who took over, and why.
    if(state.instead&&!held)out.push('',...wrap(state.instead.text,width).map(line=>color(line,'33')));
    if(held)out.push('',...wrap('v'+held.version+' is merged but not tagged. '+held.prs.map(n=>'PR #'+n).join(', ')+' came in before it and the changelog does not have '+(held.prs.length===1?'it':'them')+'. t tags it and adds '+(held.prs.length===1?'it':'them')+' to the notes on GitHub.',width));
    if(row.failed&&last&&!last.ok)out.push('',color('Why it stopped','1;31'),...last.text.split('\n').flatMap(line=>wrap(line,width)));
    else if(row.failed)out.push('',color('It ended without saying why. w tries again.','1;31'));
    else if(!row.working&&!row.pr&&last)out.push('',...wrap(last.text,width));
    const {id,provider,body}=review();
    if(id==='changes'&&body&&!row.working&&!held)out.push('',color('What the review of '+providerName(provider)+' says','1;35'),...markdown(clean(body),width));
    if(row.working&&run?.steps?.notes){
      const lines=new Map(Object.entries(notes).map(([id,note])=>[Number(id.split('@')[0]),note])),written=(run.prs||[]).filter(pr=>lines.has(pr.number)).reverse();
      out.push('',color('Notes written: '+written.length+' of '+(run.prs||[]).length,'1;36'),...written.map(pr=>fitWidth('#'+String(pr.number).padEnd(6)+(pr.type||lines.get(pr.number).type||pr.level||lines.get(pr.number).level||'').padEnd(9)+one(lines.get(pr.number).line),width)));
    }
    return out;
  }
  function pane(row,steps,width){
    if(row.current){
      if(showsNotes(row)&&row.body)return markdown(notesIn(row.body),width);
      if(!row.working&&!row.pr&&!row.failed&&!saved().last)return ['No release is open. w prepares the next one: an agent describes what was merged, and a pull',
        'request opens with the version and the changelog. Nothing is merged or deployed.'].flatMap(line=>wrap(line,width));
      return stepsPane(steps,row,width);
    }
    const made=saved().history?.[row.version],run=made?.run;
    if(run&&!showsNotes(row))return flowLines(RELEASE_STEPS.concat([['review','Code review'],['fixes','Fixes after review'],['tag','Tag and release']]).filter(([id])=>run.steps[id]).map(([id,name])=>({...run.steps[id],...counted(name,(run.steps[id].times||[]).map(at=>({at}))),detail:[run.steps[id].agent&&providerName(run.steps[id].agent),one(run.steps[id].detail)].filter(Boolean).join(' · ')||undefined})),{width});
    return [...wrap([(row.only?'Tagged':'Released')+(row.date?' '+day(row.date):''),row.commit&&'commit '+row.commit.slice(0,7),row.pr&&'PR #'+row.pr].filter(Boolean).join(' · '),width),
      ...(run?[...wrap('Notes by '+providerName(run.agent)+' · prepared in '+duration((run.steps.pull?.ended||run.ended||run.started)-run.started)+(run.steps.tests?.detail?' · tests: '+one(run.steps.tests.detail):''),width)]:[]),
      '',...(row.notes?markdown(clean(row.notes),width):[row.only?'This version only has a tag on GitHub, without notes.':'This release has no notes.'])];
  }
  const path=menu=>[...(menu.parent?path(menu.parent):[]),menu.title];
  // The last line while there is no message, never empty.
  function hint(row,item){
    if(s.reader)return 'Esc returns to the previous menu.';
    if(s.picker)return s.picker.text()!==row.version&&s.picker.problem()||'Enter uses this version for the release.';
    if(item.reason)return item.reason;
    if(s.menu?.panel)return AGENTS_HINT;
    if(s.menu)return s.menu.ask||(s.menu.agent?s.menu.agent+' · '+containerLabel(agents.state(s.menu.agent))+' · Esc back':s.menu.title);
    if(s.error)return 'Could not read the releases · '+s.error;
    if(!row.current)return 'This version is already released. Press o to open it on GitHub.';
    if(saved().held)return 'Press t to tag the version that is merged.';
    if(row.working)return 'The release is running. Its steps are above.';
    if(row.failed)return 'Press w to try again.';
    if(row.pr&&untyped(row).length&&!['changes','running'].includes(review().id))return 'Press T to confirm the types of '+untyped(row).length+(untyped(row).length===1?' pull request':' pull requests')+', or merge pull request #'+row.pr+' as it is.';
    if(row.pr&&review().id==='changes')return 'Press e to write the texts again with the review, or merge pull request #'+row.pr+' as it is.';
    if(row.pr&&review().id==='running')return providerName(review().provider)+' is reviewing it. You can also merge pull request #'+row.pr+' now.';
    return row.pr?'Merge pull request #'+row.pr+' on GitHub to release it. Press o to open it.':'Press w to prepare the next release.';
  }
  function render(width,height){
    width=Math.max(1,width);
    const measure=line=>stripVTControlCharacters(line).length,list=rows(),row=selected(),parts=groups(),items=parts.flat();
    s.column=Math.min(s.column,items.length-1);
    const known=agents?.list()||[],inPanel=!s.reader&&!s.picker&&panel(),full=inPanel?inPanel.full:s.full;
    const help=s.picker?'←→ Major, Minor or Patch   ↑↓ raise or lower   0-9 type the number':s.reader?scrollHelp('Esc back'):s.menu?.panel?agentsHelp(known,s.menu.panel):inPanel?AGENT_HELP:s.menu?listHelp('release',{submenu:true}):s.reading||s.full?scrollHelp(s.full?'f/Esc show list':'z/Esc choose release'):listHelp('release',{views:header().tabs?.items.length});
    let before=0;
    const button=parts.at(-1)[0]?.run===openAgents;
    const drawn=actionLines((button?parts.slice(0,-1):parts).map(part=>{
      const at=(s.picker?0:s.column)-before;before+=part.length;
      return {index:part[at]?at:0,buttons:part.map((item,i)=>menuButton({...item,label:item.label+(item.disabled&&!s.menu&&!s.picker?' · not now':'')},i===at))};
    }),width,height,measure);
    if(known.length)drawn.push(agentsLine(known,{width,button:button?{shortcut:'a'}:undefined,selected:button&&s.column===items.length-1,blender:agents.blender()}));
    const footer=[menuDivider(width,s.reader?[s.reader.title]:s.menu?path(s.menu):s.picker?['Version of the open release']:[]),...drawn,help,s.message||hint(row,items[s.column])]
      .map((line,i,all)=>footerRow(fitWidth(line,width),width,i===all.length-1));
    const out=headerLines({update:updateNotice(),...header(),title:'Releases  '+repo,running:running(),wait:waiting(),system:system(),updated:s.updated,polling:s.loading,frame:loadingFrame(),limit:height<24?1:3},width);
    if(!full){
      const room=height-out.length-footer.length,count=Math.max(1,Math.min(list.length,Math.floor(room/3))),from=Math.max(0,Math.min(s.index-Math.floor(count/2),list.length-count));
      const cells=(version,text,date,agent,changes)=>version.padEnd(13)+text.padEnd(31)+(width>=60?date.padEnd(12):'')+(width>=80?agent.padEnd(9)+changes:'');
      out.push(color('─'.repeat(width),'90'),color(fitWidth('   '+cells('VERSION','STATE','DATE','AGENT','CHANGES'),width),'1;36'));
      list.slice(from,from+count).forEach((item,i)=>{
        const on=from+i===s.index,history=saved().history?.[item.version]?.run,agent=item.current?item.agent:history?.agent;
        const line=(on?'>':' ')+(item.working?loadingFrame():' ')+' '+cells(item.version?'v'+item.version:'Next',item.current?item.text:item.only?'✓ Tagged':'✓ Released',day(item.date),agent&&(!item.current||item.pr||item.working)?providerName(agent):'—',String((item.current?item.count:changesIn(item.notes))||'—'));
        out.push(color(fitWidth(line,width).padEnd(width),on?'30;103':item.current?item.tone:'32'));
      });
      if(!s.remote)out.push(color(s.error?'   The earlier releases could not be read. r tries again.':'   Reading the earlier releases…','90'));
      else if(!s.remote.past.length)out.push(color('   There are no earlier releases or version tags on GitHub.','90'));
    }
    const steps=row.current?releaseSteps(saved(),row,review()):[],name=row.version?'v'+row.version:'Next release',active=!inPanel&&row.working&&nowLine(steps,{frame:loadingFrame()});
    const captionAt=out.length;out.push('');
    if(active){
      out.push(color(fitWidth(active.before+active.phase+active.after,width),'1;33'));
      for(const line of containers())out.push(color(fitWidth('       '+line,width),'33'));
      out.push('');
    }
    const room=Math.max(1,height-out.length-footer.length),lines=s.reader?wrap(s.reader.text,Math.max(8,width-2)):s.picker?s.picker.lines():inPanel?agentsLines(known,inPanel.at,Math.max(8,width-2)):pane(row,steps,Math.max(8,width-2)),end=Math.max(0,lines.length-room);
    s.scroll=Math.min(s.scroll,end);s.paneTop=captionAt;s.page=Math.max(1,room-1);
    const caption=(s.reader?' '+s.reader.title:inPanel?' Agents':' Release '+name+' · ')+(s.reader||inPanel?'':s.picker?'version':showsNotes(row)&&(!row.current||row.body)?'notes':'steps')+(end?' · '+(s.scroll+1)+'–'+Math.min(lines.length,s.scroll+room)+' of '+lines.length:'')+' ',left=Math.max(0,Math.floor((width-caption.length)/2));
    out[captionAt]=color(fitWidth('─'.repeat(left)+caption+'─'.repeat(Math.max(0,width-left-caption.length)),width),s.reading?'30;103':'90');
    out.push(...lines.slice(s.scroll,s.scroll+room).map(line=>'  '+line));
    while(out.length<height-footer.length)out.push('');
    return [...out.slice(0,height-footer.length),...footer].join('\n');
  }
  const running=()=>Boolean(app.working()||s.loading||header().jobs.length);
  app.onEnd?.(()=>{reload();void refresh(true);});
  return {s,key,wheel,render,running,refresh,rows,count,say,buttons,openAgent,askAgent,showText};
}

import {handoffContext,prNoteSources} from './handoff.mjs';
import {approved,pendingLabel,pendingText,status as approvalStatus} from './approvals.mjs';
import {decisionView} from './divergence-view.mjs';
import {outbox} from './outbox.mjs';
import {imageSource,isImage} from './clean-image.mjs';
import {viewImages} from './image-viewer.mjs';
import {capturesOf,removeCaptures} from './captures.mjs';
import {openPage} from './usage-page.mjs';
import {openInSublime,reviewTools as defaultReviewTools} from './review-tools.mjs';
import {reviewMarkdown} from './pr-review.mjs';
import {startLiveTest} from './live-test.mjs';
import {workflow,graph} from './workflow.mjs';
import {markdown,literalLines,textLines} from './markdown.mjs';
import {stripVTControlCharacters} from 'node:util';
import {duration,flowIcons,flowLines,flowSummary,nowLine} from './flow.mjs';
import {diffText,prettyDiff} from './diff-view.mjs';
import {awaitingUpdate,compactSteps,prSteps,prTimeline,timelineLines,testRun} from './pr-flow.mjs';
import {loadingFrame,agentMenu,containerLabel,color,fillWidth,fitWidth,actionLines,listHelp,powerQuestion,scrollHelp,menuButton,menuDivider,footerRow} from './dashboard.mjs';
import {githubAgents} from './agent-adapters.mjs';
import {AGENT_HELP,AGENTS_HINT,agentsHelp,agentsKey,agentsLine,agentsLines,agentsMenu,readingOf} from './agents-view.mjs';
import {usesAgent} from './settings.mjs';
import {listsModels} from './account-models.mjs';
import {modelLines,modelNames} from './agent-models.mjs';
import {chosen as local,providerName,copilotRequested,login,offered as assignments,roleKey,block,ci,clean,names,privacyPassed,reviewState,needsAuthor,needsChanges,requested,reviewerOf,route,sameRevision,testResult,REQUEST,TEST,OUTSIDE_PR} from './pr-model.mjs';
import {reviewVerdict} from './task-output.mjs';
import {claimReport,hasReport,hasRequest,releaseReport,testRecord} from './test-labels.mjs';
import {resetRounds} from './review-rounds.mjs';
import {diagnostic} from './pr-log.mjs';
import {resourceStats} from './resource-stats.mjs';
import {issueOf} from './bridge-state.mjs';
import {issuesOf,roundsText} from './issue-prs.mjs';
import {container,proposalAction,withoutStages} from './pr-runtime.mjs';
import {decisions,offer} from './duet-actions.mjs';
import {bucketOf,busyText,freeSlots} from './agent-capacity.mjs';
import {CHECKS,STEPS,SYNC,runSteps} from './push-pipeline.mjs';
import {jobFor,longStatus,turnText} from './turn-view.mjs';
import {updateNotice} from './updates.mjs';
import {headerLines,holding,nextJob,pullJobs,pullStatus,quitNotice,rowStart,stateLines} from './running-work.mjs';
import {wheelRows} from './wheel.mjs';
import {systemLine,systemText} from './system-failure.mjs';
import {reviewNote} from './test-guard.mjs';
import {isReleasePr} from './release-plan.mjs';
import {pullType} from './change-types.mjs';
import {createTypes} from './type-agent.mjs';
import {releaseReview} from './release-review.mjs';

const revision=pr=>[pr.number,pr.headRefOid,pr.baseRefOid].join('/');
const shorten=(text,width)=>text.length<=width?text:text.slice(0,width-1)+'…';
const field=(value,width)=>shorten(clean(value).replaceAll('\n',' '),width).padEnd(width);
const pick=(key,title,action)=>({key,title,action});
// waiting returns the line about what waits for you. notice shows while there is no message.
// embed runs this console inside the Issues console: {close(), pushed(pr), busy(pr):
// why nothing can start on the PR, reviewRequest(pr): {title, provider, reason, action}|null}.
// For one PR its review is the home view, under embed.heading. With embed.list it shows
// all open PRs, plus {jump(): goes to the next running job, header(): {auto, paused, seconds, jobs, error}
// for the top lines, agentJobs(provider): its work on issues, which takes the same slots, agent(provider): what that
// console knows of the agent, as {state, auth, changing, working, output}, agents(): all of
// them for the list, see agents-view.mjs, paused(pr), pause(pr): what Space does, as {label, title, reason, run}, issueWork(pr): {kind, text}|null, decision(pr): {title, action}|null}.
// work is what consoles of one process share, so that none starts what another runs.
// Its leaving is set when quitting had to wait for that work.
export const consoleWork=()=>({busy:new Map(),reports:new Map(),pending:new Set(),pipelines:new Map(),live:null,leaving:false});
// background runs updates and fixes so that they outlive the console, see
// background-work.mjs. Without it they run in this process.
export function createConsole({repo,background,talk,inTerminal,showImages=viewImages,cleanMerged,log,git,analyze,runTests,rework,paint,quit,open,status,ready,manage,usage,blender=()=>'',runProposal=proposalAction,reviewTools=defaultReviewTools,liveTest=startLiveTest,openText=openInSublime,embed,posts=outbox({repo}),work=consoleWork(),waiting=()=>'',saveOutput=()=>{},releases=()=>releaseReview(repo),correction=()=>null,notice='Manual dispatch · labels alone do not start jobs',askTypes}) {
  const s={prs:[],index:0,details:null,overlay:null,scroll:0,menus:[],row:0,column:0,
    reading:false,reports:work.reports,busy:work.busy,pending:work.pending,message:'Loading open PRs…',loading:false,updated:'—',
    get live(){return work.live;},set live(value){work.live=value;}};
  const single=Boolean(embed&&!embed.list);
  let wanted=null;
  const activeJobs=()=>[...s.busy].map(([key,job])=>[job.provider??key,job]);
  const inUse=provider=>activeJobs().some(([owner])=>owner===provider);
  // An agent has separate slots for reviews and for development, see agent-capacity.mjs.
  const agentJobs=provider=>[...(embed?.agentJobs?.(provider)||[]),
    ...activeJobs().filter(([owner])=>owner===provider).map(([,job])=>({on:'pr',number:job.number,work:job.role,bucket:job.bucket}))];
  const occupied=(provider,bucket='development')=>!freeSlots(agentJobs(provider),bucket);
  // Jobs of one agent side by side, so the agent alone does not name one.
  function begin(provider,job){
    const key=provider+' '+job.role+' '+(job.number||'');
    job.provider=provider;s.busy.set(key,job);
    return ()=>s.busy.delete(key);
  }
  const jobs=pr=>activeJobs().filter(([,job])=>job.number===pr.number);
  const hasJob=(pr,role)=>jobs(pr).some(([,job])=>job.role===role);
  const pending=pr=>pr.legacyPending||copilotRequested(pr)||s.pending.has(revision(pr));
  const locked=(pr,role)=>hasJob(pr,role)||(role==='review'&&pending(pr));
  const selected=()=>s.prs[s.index];
  const show=text=>{s.message=clean(text).replaceAll('\n',' ');paint();};
  // The list of the agents, which is about no PR: a change in the selected one leaves it open.
  const panel=()=>s.menus.find(menu=>menu.panel)?.panel;
  const closeMenu=()=>{if(panel())return;s.menus=[];s.column=s.row=0;};
  // z moves the arrows from the list into the details below, and back.
  // The flow opens below the list, and f gives it the place of the list. Every
  // other view takes that place at once.
  const listed=()=>!panel()?.full&&(!s.overlay||Boolean(s.overlay.flow&&!s.overlay.full));
  // The flow and the shared jobs only change what is above the menu, as in the issues.
  const kept=overlay=>Boolean(overlay?.flow||overlay?.jobs);
  const covered=()=>Boolean(s.overlay&&!kept(s.overlay));
  const under=()=>kept(s.overlay)?s.overlay:s.overlay?.from||null;
  const reading=()=>s.reading&&listed()&&!s.menus.length;
  let invoking,commands=0;
  const running=()=>Boolean(commands||s.busy.size||embed?.header?.().jobs.length||s.prs.some(pr=>embed?.issueWork?.(pr))||s.loading||s.approval?.running?.()||s.live?.starting);
  const push=(title,items,extra)=>{if(s.overlay?.review)s.overlay=null;s.menus.push({title,items,parent:invoking?.title||title,...extra});s.column=s.row=0;paint();};
  // A question that Enter answers with Back.
  const ask=(title,label,run,parent=label)=>{s.message='';push(title,[pick('Esc','Back',back),pick('y',label,run)],{ask:title,parent});};
  const back=()=>{
    if(s.overlay?.live&&s.live){stopLive();return;}
    if(single&&s.overlay?.review)return embed.close();
    if(fileView()?.reading)return readDiff(false);
    if(reading()&&!s.overlay){s.reading=false;s.message='';paint();return;}
    if(s.overlay&&!(kept(s.overlay)&&s.menus.length)){s.reading=false;s.overlay=s.overlay.from||null;s.column=s.row=s.scroll=0;}
    else if(s.menus.length){if(fileView())s.scroll=0;s.menus.pop();s.column=s.row=0;}
    else if(embed?.list)return embed.close();
    s.message='';paint();
  };
  const modal=(title,text,task,actions=[])=>{s.overlay={title,text,task,actions,from:under()};s.column=s.row=s.scroll=0;paint();};
  const fail=err=>show('Error · '+diagnostic(err.message));
  const logErrors=new Map(),history=new Map();
  function record(pr,provider,role,message){
    history.delete(pr.number);
    try{log?.record(pr,provider,role,message);}
    catch(err){logErrors.set(pr.number,'Log write failed · '+diagnostic(err.message));}
  }
  // Log and linked issue records, reread after each refresh or new event.
  function historyOf(pr){
    if(!history.has(pr.number)){
      let events=[];
      try{events=log?.read?.(pr.number)||[];}catch{}
      const issues=(pr.closingIssuesReferences||[]).flatMap(ref=>{
        try{return [{...workflow(repo,ref.number).read(),number:ref.number}];}catch{return [];}
      });
      history.set(pr.number,{log:events,issues});
    }
    return history.get(pr.number);
  }
  // The Issues console runs the independent reviews of its issues itself.
  const working=pr=>{
    const review=embed?.issueWork?.(pr);
    return review?.kind==='review'&&review.pull===pr.number?[...jobs(pr),[review.provider,{role:'review',phase:'Independent review',started:review.started}]]:jobs(pr);
  };
  const stepsFor=(pr,state=workflow(repo,pr.number,true).read())=>prSteps({pr,state,...historyOf(pr),
    reports:s.reports.get(revision(pr)),jobs:working(pr),pipeline:pipelines.get(pr.number),release:isReleasePr(pr)?correction(pr):null});
  const flowTitle=pr=>'Flow #'+pr.number+' · '+clean(pr.title).replaceAll('\n',' ');
  function showFlow(pr){
    if(s.overlay?.flow)return key('f');
    s.reading=false;s.overlay=null;
    modal(flowTitle(pr),'');
    s.overlay.flow=pr;
    paint();
  }
  // The PR's next steps, available without leaving its review.
  function reviewSteps(overlay,keys){
    const pr=s.prs.find(item=>item.number===overlay.review.number);
    if(!pr)return [];
    return prActions(pr).filter(item=>keys.includes(item.key)).map(item=>({...item,action:()=>{
      s.overlay=null;
      const result=item.action();
      if(!s.overlay&&!s.menus.length&&!s.approval)s.overlay=overlay;
      const link=()=>{if(s.overlay&&s.overlay!==overlay&&['d','L','V'].includes(item.key))s.overlay.from=overlay;};
      link();
      return result?.then?result.then(link):result;
    }}));
  }
  // Reviews and comments of a PR, with everything that can follow from them.
  const feedback=new Map();
  async function loadFeedback(pr){
    let entry;
    try{entry=await git.discussion(pr,{outside:true});}catch(err){entry={error:diagnostic(err.message)};}
    feedback.set(pr.number,entry);paint();
  }
  const reviewText=pr=>reviewMarkdown(pr,feedback.get(pr.number)||null);
  function openReview(pr){
    s.overlay={title:'Review · #'+pr.number+' '+clean(pr.title).replaceAll('\n',' '),review:pr};
    if(!feedback.has(pr.number)){feedback.set(pr.number,null);void loadFeedback(pr);}
  }
  function showReview(pr){
    feedback.delete(pr.number);openReview(pr);
    s.column=s.row=s.scroll=0;paint();
  }
  // Inside the Issues console the review is what remains when nothing else is open.
  function home(){
    if(s.approval?.over?.())s.approval=null;
    if(single&&!s.overlay&&!s.menus.length&&!s.approval&&selected())openReview(selected());
    // Below the list, the flow is the one of the selected PR.
    if(s.overlay?.flow&&listed()&&selected()&&selected().number!==s.overlay.flow.number)
      Object.assign(s.overlay,{flow:selected(),title:flowTitle(selected())});
  }
  // Finished checks take one line while requested changes are addressed.
  function stepsButton(overlay){
    const pr=s.prs.find(item=>item.number===overlay.flow.number)||overlay.flow,steps=stepsFor(pr);
    return compactSteps(steps)===steps?[]:[{...pick('E',s.allSteps?'Fewer steps':'All steps',()=>{s.allSteps=!s.allSteps;s.scroll=0;paint();}),active:Boolean(s.allSteps)}];
  }
  function reviewActions(overlay){
    const pr=s.prs.find(item=>item.number===overlay.review.number)||overlay.review;
    return [...reviewSteps(overlay,single?'UuDxvdL':'UuDRxvdL'),
      pick('o','Sublime',async()=>show(await openText('pr-'+pr.number+'-review',reviewText(pr),'.md'))),
      pick('g','Open on GitHub',()=>open(pr))];
  }
  function reviewLines(pr,columns){
    const lines=['',flowSummary(stepsFor(pr),{frame:'▶'})];
    for(const [provider,job] of jobs(pr))lines.push(color(loadingFrame()+' '+providerName(provider)+' '+job.role+' · '+(job.phase||'Starting')+' · '+elapsed(job),'1;33'));
    const p=workflow(repo,pr.number,true).read().proposal;
    if(awaitingUpdate(pr,p)&&(!p.expected||p.expected===pr.headRefOid)&&!jobs(pr).length)
      lines.push(color('Local update '+p.sha.slice(0,8)+' is not pushed yet · u Review update to test and push it','1;36'));
    return [...lines,'',...markdown(reviewText(pr),columns)];
  }
  function journeyLines(pr,columns){
    const state=workflow(repo,pr.number,true).read(),next=nextStep(pr,usable(prActions(pr)));
    const steps=stepsFor(pr,state),lines=['',...flowLines(s.allSteps?steps:compactSteps(steps),{width:columns}),''];
    if(next)lines.push(...literalLines(next,columns).map(line=>color(line,'1;36')),'');
    lines.push(color('History · newest first','1;36'));
    const events=prTimeline({pr,state,...historyOf(pr)});
    lines.push(...timelineLines(events,columns));
    if(state.stage)lines.push('',color('Latest agent run','1;36'),...literalLines(graph(state,{timeline:false,head:pr.headRefOid}),columns));
    return lines;
  }
  function logs(pr){
    const events=log.read(pr.number);
    if(logErrors.has(pr.number))events.unshift(logErrors.get(pr.number));
    const from=under();
    modal('Logs #'+pr.number+' · newest first',events.join('\n\n')||'No recorded events for this PR.');
    Object.assign(s.overlay,{from,reload:()=>logs(pr)});
  }
  const states={},requests={};
  async function check(provider){
    const id=requests[provider]=Symbol();
    let state;
    try{state=await status(provider);}
    catch{state={agent:'unknown',proxy:'unknown'};}
    if(id===requests[provider])states[provider]=state;
    paint();
  }
  const stats=resourceStats(usage?['Agents']:[],usage,paint);
  const metrics=stats.metrics;
  function sample(){
    const extra=[];
    if(s.overlay?.task)for(const [provider,job] of jobs(s.overlay.task)){
      if(local.includes(provider))extra.push(job.worker||container(provider));
    }
    return stats.sample(extra);
  }
  const poll=async()=>{await Promise.all(local.map(check));await sample();};
  function statsOptions(){
    return stats.options().map(item=>pick(item.key,item.title,()=>{
      item.toggle();
      s.menus.at(-1).items=statsOptions();
      paint();return sample();
    }));
  }
  const elapsed=job=>duration(Date.now()-(job.started||Date.now()));
  function activity(pr){
    const lines=[];
    for(const [provider,job] of jobs(pr)){
      const scope=job.worker?'Test worker':'Shared '+providerName(provider)+' container';
      lines.push(providerName(provider)+' · '+job.role+' · '+elapsed(job),job.phase||'Starting');
      if(local.includes(provider))lines.push(scope+' · '+metrics(job.worker||container(provider)));
      if(job.head)lines.push('Commit '+job.head);
      lines.push('');
    }
    if(pr.legacyPending)lines.push('Issue review pending. '+(embed?'Its issue shows the progress.':'Check the Issues console for its progress.'));
    if(copilotRequested(pr)||s.pending.has(revision(pr)))lines.push('Copilot review requested on GitHub. Cloud resource usage is unavailable.');
    if(!lines.length)lines.push('No active tasks. Press Esc to return to the PR.');
    return lines.join('\n');
  }
  function reconcile(pr){
    if(!s.pending.has(revision(pr)))return;
    if(copilotRequested(pr)||pr.reviews.some(x=>x.commit?.oid===pr.headRefOid&&
       ['copilot','copilot-pull-request-reviewer'].includes(login(x.author))))s.pending.delete(revision(pr));
  }
  const changes={start:'starting','force-start':'starting',stop:'stopping','force-stop':'stopping',restart:'restarting','force-restart':'restarting'};
  // The state of an agent, with what this console or the Issues console is doing to it.
  function stateOf(provider){
    const role=activeJobs().find(([owner,job])=>owner===provider&&changes[job.role])?.[1].role,state=embed?.agent?.(provider).state||states[provider];
    return role&&!state?.operation?{...state,operation:changes[role]}:state;
  }
  // The agents as the line and the list show them, see agents-view.mjs. The Issues console
  // knows more of them than this one.
  function agentList(){
    if(!manage)return [];
    if(embed?.agents)return embed.agents().map(agent=>agent.github?agent:{...agent,state:stateOf(agent.id),working:agent.working||inUse(agent.id)});
    const reviews=s.prs.filter(copilotRequested).map(pr=>'PR #'+pr.number+' · review');
    return [...local.map(id=>{
      const {state,auth,working}=agentFacts(id);
      return {id,name:providerName(id),state,auth,working,usage:readingOf(id),models:modelLines(id),lists:listsModels(id),
        tasks:activeJobs().filter(([owner,job])=>owner===id&&job.number).map(([,job])=>'PR #'+job.number+' · '+(job.phase||job.role)+' · '+elapsed(job))};
    }),...githubAgents.filter(id=>usesAgent(id)).map(id=>({id,name:providerName(id),github:true,working:reviews.length>0,tasks:reviews,usage:readingOf(id)}))];
  }
  let agentAt=0;
  function openAgents(){
    const view={at:agentAt,full:false};
    s.reading=false;s.message='';s.scroll=0;
    push('Agents',[],{parent:'Agents',panel:view,rows:()=>{const list=agentsMenu(agentList(),view,{open:controls,full:()=>key('a')});agentAt=view.at;return [list,[]];}});
  }
  async function operate(provider,action){
    if(action==='details'||action==='activity'){
      return modal(providerName(provider)+' '+action,await manage(provider,action));
    }
    if(inUse(provider))throw Error(provider+' is busy.');
    const end=begin(provider,{role:action});
    show(provider+' · '+action+'…');
    try{
      await manage(provider,action);
      show(action==='models'?providerName(provider)+' works with '+modelNames(provider)+'.':provider+' · '+action+' finished');
    }catch(error){
      // Only leftover processes are in the way, not a task.
      // Or the container of another repository has work that is nowhere else.
      if(error.code===4)return ask(clean(withoutStages(error.stderr))+'. Destroy it anyway?','Destroy it and start clean',()=>{back();return operate(provider,'force-start');});
      if(!['stop','restart'].includes(action)||error.code!==3)throw error;
      ask(clean(error.stderr).trim()+'. '+providerName(action)+' anyway?','Force '+action,()=>{back();return operate(provider,'force-'+action);});
    }finally{
      await check(provider);
      end();paint();
    }
  }
  function agentFacts(provider){
    const more=embed?.agent?.(provider),state=stateOf(provider);
    return {state,auth:more?more.auth:state?.auth,changing:Boolean(state?.operation||more?.changing),working:inUse(provider)||Boolean(more?.working),output:more?more.output:state?.agent==='running'};
  }
  function controls(provider){
    const name=providerName(provider),title=name+' containers';
    // One menu of an agent at a time, over whatever was open.
    const before=s.menus.findIndex(menu=>menu.agent);
    if(before>=0)s.menus.length=before;
    push(title,[],{parent:title,agent:provider,rows:()=>agentMenu(name,agentFacts(provider),action=>
      ['stop','restart'].includes(action)?ask(powerQuestion(name,action),providerName(action)+' containers',()=>{back();return operate(provider,action);}):operate(provider,action))});
    return check(provider);
  }
  let seq=0;
  // Polling keeps the current details on screen and repaints only real changes.
  async function details(){
    const request=++seq,pr=selected();
    if(s.details?.number!==pr?.number)s.details=null;
    if(!pr)return;
    const fresh=await git.view(pr.number);
    if(request!==seq||selected()?.number!==pr.number)return;
    if(!sameRevision(pr,fresh)||pending(pr)!==pending(fresh))closeMenu();
    reconcile(fresh);
    const changed=JSON.stringify(s.details)!==JSON.stringify(fresh);
    s.prs[s.index]=fresh;
    if(changed){s.details=fresh;paint();}
  }
  async function refresh(){
    if(s.loading)return;
    s.loading=true;paint();
    try{
      const prs=await git.list(),old=selected();
      // A PR that left the list may be merged. Also runs once at startup.
      const left=!s.updated||s.prs.some(pr=>!prs.some(now=>now.number===pr.number));
      prs.forEach(reconcile);s.prs=prs;history.clear();
      if (!prs.length || !old) s.column=s.row=0;
      if(!prs.some(x=>x.number===old?.number))s.reading=false;
      s.index=Math.max(0,prs.findIndex(x=>x.number===(wanted??old?.number)));wanted=null;
      if(old&&(!selected()||!sameRevision(old,selected())||pending(old)!==pending(selected()))){closeMenu();s.scroll=0;}
      s.updated=new Date().toLocaleTimeString();
      if(s.message==='Loading open PRs…')s.message='';
      if(left)void cleanMerged?.().then(text=>{if(text)show(text);}).catch(()=>{});
      await details();
      if(s.overlay?.review)void loadFeedback(selected()||s.overlay.review);
    }catch(err){fail(err);}
    finally{s.loading=false;paint();}
  }
  let settled;
  // settle: the wheel passes over many PRs, so only the one it stops on is read.
  function move(delta,settle=false){
    const view=fileView();
    if(!listed()||view?.reading||reading()&&!settle){s.scroll=Math.max(0,s.scroll+delta);paint();return;}
    if(view){
      const index=Math.min(view.paths.length-1,Math.max(0,view.index+delta));
      if(index>=0&&index!==view.index)return selectFile(view,index);
      return;
    }
    if(s.menus.length)return;
    const before=s.index;
    s.index=Math.max(0,Math.min(s.prs.length-1,s.index+delta));
    if(settle&&s.index===before)return;
    s.row=s.column=s.scroll=0;s.reading=false;s.message='';clearTimeout(settled);
    if(settle){seq++;s.details=null;settled=setTimeout(()=>details().catch(fail),150);}
    else details().catch(fail);
    paint();
  }
  async function checkedDiff(pr,format=clean){
    const diff=await git.diff(pr);
    const fresh=await git.view(pr.number);
    if(!sameRevision(pr,fresh))throw Error('PR changed while fetching the diff. Refresh first.');
    return format(diff);
  }
  function save(pr,role,entry){
    const id=revision(pr);
    s.reports.set(id,{...s.reports.get(id),[role]:entry});
  }
  // failed: Auto Send starts it, and gets why it stopped.
  async function dispatch(pr,role,provider,failed){
    const id=revision(pr),key=roleKey(role);
    const reason=embed?.busy?.(pr)||block(pr,role,provider);
    if(reason)throw Error(reason);
    // Copilot reads the release on GitHub, without what was merged.
    const release=role==='review'&&provider!=='copilot'&&isReleasePr(pr);
    if(release&&releases().blocked(pr))throw Error(releases().blocked(pr));
    if(hasJob(pr,'fix')||hasJob(pr,role))throw Error('Already running.');
    if(occupied(provider,bucketOf({role})))throw Error(busyText(provider,bucketOf({role}),agentJobs(provider))+'.');
    if(role==='review'&&s.pending.has(id))throw Error('Copilot already requested for this revision.');
    const job={number:pr.number,issues:issuesOf(pr),role,started:Date.now(),head:pr.headRefOid,phase:'Checking assignment'};
    if(role==='review'&&!failed)resetRounds(repo,pr);
    record(pr,provider,role,job.phase);
    let output='',exit=1;
    const keep=text=>{output+=(output?'\n\n':'')+text;};
    const stage=(phase,worker)=>{record(pr,provider,role,phase);job.phase=phase;job.worker=worker;paint();void sample();};
    const end=begin(provider,job);closeMenu();void sample();
    show('Preparing '+provider+' '+role+' for #'+pr.number);
    try {
      if(ready&&local.includes(provider)){stage('Starting '+providerName(provider)+' agent');await ready(provider);}
      stage('Checking assignment');
      const fresh=await git.verify(pr,role,provider);
      const previous=route(pr,key),current=route(fresh,key);
      if(previous.length!==current.length||previous.some((value,i)=>value!==current[i]))
        throw Error('Assignment changed. Refresh and check the labels.');
      if(current.length!==1||current[0]!==provider)await git.assign(fresh,key,provider);
      if(provider==='copilot'){
        stage('Requesting review on GitHub');
        await git.requestCopilot(fresh);
        record(pr,provider,role,'Review requested on GitHub');
        s.pending.add(id);
        show('Copilot review requested for #'+pr.number+'.');
      }else{
        stage('Reading diff');
        const diff=await checkedDiff(fresh);
        let tests;
        if(role==='test'){
          show('Running isolated npm tests for #'+pr.number);
          stage('Preparing test environment');
          tests=await runTests(repo,fresh,stage);
          keep(tests.log);
          record(pr,provider,role,'Tests exited '+tests.code+(tests.ok?'':'\n'+tests.log.slice(-1500)));
          save(pr,role,{provider,tests,text:'Test output only. Provider report pending.'});
        }
        let discussion;
        if(role==='review'&&!release){
          stage('Loading discussion findings');
          const conversation=await git.discussion?.(fresh);
          discussion={
            handoff:handoffContext(repo,prNoteSources(repo,fresh.number,fresh.closingIssuesReferences)),
            comments:conversation?.comments||[],inline:conversation?.inline||[],reviews:conversation?.reviews||[]
          };
        }
        stage(role==='review'?'Reviewing diff':'Analyzing test results');
        show('Waiting for '+provider+' on #'+pr.number);
        const text=release?await releases().ask(provider,fresh,diff,stage):await analyze(provider,fresh,role,diff,tests?'Exit status '+tests.code+'\n'+tests.log:'',discussion,stage,
          role==='review'?reviewNote(repo,fresh.headRefOid,fresh.number,/^agent\/issue-(\d+)$/.exec(fresh.headRefName)?.[1]):'');
        const entry={provider,tests,text,complete:true};
        keep(text);exit=tests?.code||0;
        save(pr,role,entry);
        if(role==='review'){
          const verdict=reviewVerdict(text);
          if(!verdict){
            entry.complete=false;
            throw Error('Missing or invalid review decision. Inspect Reports and re-review.');
          }
          entry.decision=verdict.decision;
          entry.text=verdict.body;
          stage('Posting '+entry.decision+' to GitHub');
          return await publish(pr,role,entry,undefined,true);
        }
        const after=await git.view(pr.number);
        if(!sameRevision(pr,after))throw Error('PR changed. The old report cannot be posted.');
        record(pr,provider,role,'Local report ready');
        show('Report ready for #'+pr.number+' · e to inspect');
      }
    }catch(err){
      failed?.(err);
      const cause=err.system?.system?systemText(err.system):'';
      record(pr,provider,role,'Failed during '+job.phase+' · '+(cause&&cause+' · ')+err.message);
      keep('Failed during '+job.phase+'\n'+(cause&&cause+'\n')+err.message);exit=exit||1;
      show('#'+pr.number+' · '+(cause||diagnostic(err.message)));
      if(selected()?.number===pr.number)modal('Dispatch error',(cause&&cause+'\n\n')+diagnostic(err.message));
    }finally{
      if(output)try{saveOutput(repo,'pr'+pr.number,role,provider,output,exit);}catch{}
      end();paint();await refresh();
    }
  }
  // A report with private data waits in posts until you decide on each value.
  const postId=(pr,role)=>revision(pr)+' '+role;
  const heldRole=pr=>['review','test'].find(role=>posts.has(postId(pr,role)));
  function openHeld(pr){
    const role=heldRole(pr);
    if(!role||s.approval)return false;
    const entry=s.reports.get(revision(pr))[role];
    s.overlay=null;s.menus=[];
    s.approval=posts.view(postId(pr,role));
    s.approval.over=()=>!posts.has(postId(pr,role));
    s.approval.saved=()=>publish(pr,role,entry,()=>posts.resume(postId(pr,role)));
    paint();
    return true;
  }
  // send: posts a held report after your decision, instead of the whole entry.
  async function publish(pr,role,entry,send,automatic=false){
    if(entry.published||entry.posting||!entry.complete)return;
    if(!automatic&&locked(pr,role))throw Error('Wait for the current task to finish.');
    entry.posting=true;
    if(!automatic)record(pr,entry.provider,role,'Posting '+(entry.decision||'comment')+' to GitHub');
    try{
      const held=await postReport(pr,role,entry,send);
      record(pr,entry.provider,role,held?'Not posted yet · '+held.length+' privacy finding'+(held.length===1?'':'s')+' waiting for you':'Posted '+(entry.decision||'comment')+' on GitHub');
      if(!held&&role==='review'&&isReleasePr(pr))releases().save(pr,entry);
      if(held){
        show('#'+pr.number+' '+role+' has private data and was not posted. Press U to decide.');
        if(selected()?.number===pr.number&&!s.overlay&&!s.menus.length)openHeld(pr);
      }
    }catch(err){
      if(!automatic)record(pr,entry.provider,role,'Publication failed · '+err.message);
      throw err;
    }
    finally{entry.posting=false;}
    if(!automatic)await refresh();
  }
  // Returns the findings when the report has to wait for a decision.
  async function postReport(pr,role,entry,send){
    const fresh=await git.verify(pr,role,entry.provider);
    const key=roleKey(role);
    if(route(fresh,key).join()!==entry.provider)throw Error('Assignment changed. Review it first.');
    const body='**'+providerName(entry.provider)+' '+role+(entry.decision?' · '+entry.decision:'')+'** · '+pr.headRefOid+
      (entry.tests?'\n\nTest command '+(entry.tests.ok?'passed':'did not pass')+'.':'')+'\n\n'+entry.text;
    if(body.length>60000)throw Error('Report too long to post.');
    const {held,result:event}=await (send?send():posts.send(postId(pr,role),{text:body,place:role==='review'?'Review':'Test report',scope:'github:reviews',
      branch:fresh.baseRefName,pull:pr.number,provider:entry.provider,target:'PR #'+pr.number+' '+role,
      post:text=>git.review(fresh,text,role,entry.provider,entry.decision)}));
    if(held)return held;
    entry.advisory=!!entry.decision&&event==='COMMENT';
    entry.published=true;
    show('Posted '+(entry.advisory?'advisory comment':entry.decision||'comment')+' on #'+pr.number);
  }
  function evidence(pr){
    const items=Object.entries(s.reports.get(revision(pr))||{});
    if(!items.length)return show('No local report for this revision in this session.');
    push('Local reports',items.map(([role,entry],i)=>pick(String(i+1),role+' · '+entry.provider,()=>{
      const title='#'+pr.number+' · '+role+' · '+pr.headRefOid.slice(0,10);
      const body=(entry.decision?entry.decision+(entry.published?(entry.advisory?' · advisory comment':' · posted'):' · unpublished')+'\n\n':'')+entry.text+(entry.tests?'\n\nLocal test log (excluded from comment)\n'+entry.tests.log:'');
      modal(title,body);s.overlay.decision=entry.decision;
      s.overlay.report=entry;
      if(!entry.published&&entry.complete&&!locked(pr,role))s.overlay.publish=()=>publish(pr,role,entry);
    })));
  }
  const canAskCopilot=pr=>!embed?.busy?.(pr)&&!locked(pr,'review')&&!hasJob(pr,'fix')&&route(pr,'reviewer').length<=1&&!block(pr,'review','copilot');
  const reviewBusyMessage='Review already running or requested. Press O for activity.';
  function reviewButton(pr,title,action){
    // Reviews of an issue's PR belong to the Issues console, which also moves its labels.
    const request=embed?.reviewRequest(pr);
    // Copilot reviews on GitHub, without the issue's agents and labels.
    if(!single&&request&&canAskCopilot(pr)){
      const ask=()=>{const now=embed.reviewRequest(pr);return !now||now.reason?show(now?.reason||'The issue is not in review.'):now.action();};
      const choice=(provider,run)=>pick(String(assignments.reviewer.indexOf(provider)+1),providerName(provider),()=>{closeMenu();return run();});
      return pick('v',request.title.split(' · ')[0],()=>{
        s.overlay=under();
        push('Start review on #'+pr.number,[...(request.reason?[]:[choice(request.provider,ask)]),choice('copilot',()=>dispatch(pr,'review','copilot'))]);
      });
    }
    if(single||request){
      return {...pick('v',request?.title||title,()=>request.action()),disabled:()=>Boolean(!request||request.reason),
        reason:request?.reason||'The issue is not in review.'};
    }
    return {...pick('v',title,action),disabled:()=>locked(pr,'review'),reason:route(pr,'reviewer').length>1?'Resolve duplicate reviewer labels with Labels first.':reviewBusyMessage};
  }
  // Why v cannot start a review now, or null. note is the short form for the menu.
  function reviewBlocked(pr){
    if(hasJob(pr,'discussion')||hasJob(pr,'fix'))return {note:'busy',reason:'Wait for the work on this PR to end. Press O for activity.'};
    const assigned=route(pr,'reviewer');
    if(assigned.length>1)return {note:'two reviewers',reason:'Resolve duplicate reviewer labels with Labels first.'};
    if(needsAuthor(pr))return null;
    const reasons=(assigned.length?assigned:assignments.reviewer).map(provider=>block(pr,'review',provider));
    if(reasons.every(Boolean))return {note:pr.isDraft?'draft':'not possible',reason:assigned.length&&pr.owners.includes(assigned[0])?'The reviewer cannot be the author. Change it with Labels.':reasons[0]};
    return canStart(pr,'review')?null:{note:'busy',reason:'The agents that can review it are busy.'};
  }
  // A reviewer must not be the author, so a PR without a known author asks for it first.
  function askAuthor(pr){
    push('Who wrote #'+pr.number+'?',assignments.agent.map((provider,i)=>pick(String(i+1),provider==='human'?'A person, not an agent':providerName(provider),async()=>{
      closeMenu();
      const fresh=await git.view(pr.number);
      if(!sameRevision(pr,fresh))throw Error('Revision changed. Refresh.');
      if(!fresh.owners.length)await git.assign(fresh,'agent',provider);
      await refresh();
      const now=await git.view(pr.number);
      if(!now.owners.length)throw Error('GitHub does not show the author yet. Refresh, then press v again.');
      const blocked=reviewBlocked(now);
      return blocked?show(blocked.reason):choose(now,'review');
    })));
    // The line above the menu asks, instead of repeating the name of the button.
    s.menus.at(-1).parent='Who wrote #'+pr.number+'?';
  }
  function choose(pr,role){
    const key=roleKey(role),choices=assignments[key];
    if(role==='review'){
      if(locked(pr,'review'))return show(reviewBusyMessage);
      if(needsAuthor(pr))return askAuthor(pr);
      const assigned=route(pr,key);
      if(assigned.length>1)return show('Resolve duplicate reviewer labels with Labels first.');
      if(assigned.length)return dispatch(pr,role,assigned[0]);
    }
    push('Start '+role+' on #'+pr.number,choices.map((provider,i)=>{
      const why=block(pr,role,provider);
      if(why||occupied(provider,bucketOf({role})))return null;
      return pick(String(i+1),providerName(provider),()=>dispatch(pr,role,provider));
    }).filter(Boolean));
  }
  function labels(pr){
    push('Assign PR label',Object.entries(assignments).map(([key,providers],i)=>pick(String(i+1),{agent:'Author',test:'Test result',review:'Review result'}[key]||providerName(key),()=>{
      push('Set '+key,providers.map((provider,j)=>pick(String(j+1),(key==='review'&&requested(pr)?'Remove ':'')+key+':'+provider,async()=>{
        closeMenu();
        const fresh=await git.view(pr.number);
        if(!sameRevision(pr,fresh))throw Error('Revision changed. Refresh.');
        if(!['agent','test','review'].includes(key)){
          const reason=block(fresh,key==='reviewer'?'review':'test',provider);
          // A PR without a known author can get a reviewer, see block().
          if(reason&&!(key==='reviewer'&&needsAuthor(fresh)))throw Error(reason);
        }
        if(jobs(pr).length||pending(fresh))throw Error('Assignment is locked during active work.');
        const previous=route(pr,key),current=route(fresh,key);
        if(previous.length!==current.length||previous.some((value,i)=>value!==current[i]))
          throw Error('Assignment changed. Refresh and check the labels.');
        if(key==='review'&&current.includes(provider)){await git.takeLabel(pr.number,REQUEST);show('Removed '+REQUEST);return void await refresh();}
        if(current.length!==1||current[0]!==provider)await git.assign(fresh,key,provider);
        show('Assigned '+key+':'+provider);await refresh();
      })));
    })));
  }
  // A release has no type of its own, and the changelog leaves it out.
  const untyped=pr=>pr.state==='OPEN'&&!isReleasePr(pr)&&!pullType(pr.title,names(pr),pr.issueLabels);
  const inList=number=>s.prs.find(pr=>pr.number===number);
  const types=createTypes({repo,kind:'PR',agents:()=>embed?.typeAgents?.()||local.map(name=>({name,reason:''})),asking:askTypes,changed:paint,
    say:text=>{s.message=text;paint();},labels:number=>{const pr=inList(number);return pr?names(pr):null;},
    missing:()=>s.prs.filter(pr=>untyped(pr)&&!pr.outside&&!pr.other).map(pr=>pr.number),
    async read(number){const pr=await git.view(number);return untyped(pr)&&!pr.outside&&!pr.other?{title:pr.title,body:pr.body,files:(pr.files||[]).map(file=>file.path)}:null;},
    async apply(number,change,quiet){
      await git.setType(number,change);
      const pr=inList(number);
      if(pr)pr.labels=[...(pr.labels||[]).filter(label=>!change.remove.includes(label.name)&&!change.add.includes(label.name)),...change.add.map(name=>({name}))];
      if(!quiet)await refresh();
    },done:()=>refresh()});
  function openTypes(pr){
    push('Type of #'+pr.number+' · it decides the section of the changelog',types.menu(pr.number,numbers=>ask(types.question(numbers),'Ask for '+numbers.length,()=>{closeMenu();return types.ask(numbers);})).map(({key,title,active,reason,action})=>
      ({...pick(key,title,()=>{if(key!=='7')closeMenu();return action();}),active,disabled:()=>Boolean(reason),reason,note:'not now'})));
  }
  function assigned(pr){
    const choices=runnableAssignments(pr).map(({role,provider},i)=>
      pick(String(i+1),role+' · '+provider,()=>dispatch(pr,role,provider)));
    if(!choices.length)return show('No assigned work is available.');
    push('Start assigned work',choices);
  }
  function canStart(pr,role){
    if(hasJob(pr,'discussion')||hasJob(pr,'fix')||locked(pr,role))return false;
    const key=roleKey(role),assigned=route(pr,key);
    const options=role==='review'&&assigned.length?assigned:assignments[key];
    return assigned.length<=1&&options.some(p=>!occupied(p,bucketOf({role}))&&!block(pr,role,p));
  }
  function runnableAssignments(pr){
    return ['review','test'].filter(role=>canStart(pr,role)&&!(role==='review'&&embed?.reviewRequest(pr)))
      .map(role=>({role,provider:route(pr,roleKey(role))[0]}))
      .filter(({role,provider})=>provider&&!occupied(provider,bucketOf({role}))&&!block(pr,role,provider));
  }
  function openRequest(pr){
    const store=workflow(repo,pr.number,true);
    const state=store.read();
    if(!state.pending||state.decision||s.approval)return false;
    s.overlay=null;
    s.approval=decisionView(store,{...reviewTools({repo,number:pr.number,pr:true,store,paint,inTerminal}),discuss:Boolean(talk)});
    s.approval.pr=pr;
    // Another view of this process may have decided meanwhile.
    s.approval.over=()=>{const now=store.read();return now.pending?.id!==state.pending.id||Boolean(now.decision);};
    paint();
    return true;
  }
  function resumeDecision(pr){
    const state=workflow(repo,pr.number,true).read();
    if(state.pending?.origin==='proposal'&&approved(state)){
      const flow=state.proposal&&pipelineFor(pr,state.proposal);
      proposalMenu(pr);
      return runPipeline(pr,state.proposal,flow?.actions||['privacy','security']);
    }
    if(state.pending?.origin==='sync'&&state.decision?.choice!=='discuss'){
      return runPipeline(pr,{provider:state.provider,branch:pr.headRefName,expected:pr.headRefOid,base:pr.baseRefOid},pipelines.get(pr.number)?.actions||['sync',...CHECKS]);
    }
    if(['edit','proposal','sync'].includes(state.pending?.origin))
      return startDiscussion(pr,state.provider,'edit');
    return fix(pr,state.provider);
  }
  // Reviews, or a label with the problems in a comment, are what an agent can address.
  // An update of a release replaces what an agent commits to it, so it is written again instead.
  const canSendBack=pr=>!pr.other&&!isReleasePr(pr)&&(pr.reviews.length>0||needsChanges(pr));
  // automatic: Auto Send starts it for a label, and only for a label.
  // resumed is the background job of a console that closed.
  async function fix(pr,provider,{automatic=false,resumed}={}){
    if(isReleasePr(pr))throw Error('Agents do not edit a release. Press 3 and then e to write its texts again.');
    if(!resumed&&awaitingUpdate(pr,workflow(repo,pr.number,true).read().proposal)){
      proposalMenu(pr);
      return show('Review the saved edit before starting more fixes.');
    }
    if(!resumed){
      if(embed?.busy?.(pr))throw Error(embed.busy(pr));
      if(jobs(pr).length||pending(pr))throw Error('Work is already active.');
      if(occupied(provider))throw Error(busyText(provider,'development',agentJobs(provider))+'.');
      closeMenu();
    }
    const job={number:pr.number,issues:issuesOf(pr),role:'fix',started:resumed?.started||Date.now(),head:pr.headRefOid,phase:'Checking PR'};
    let claimed=resumed?.claimed||false,after,run;
    const started=job_=>{run=job_;job.background=true;};
    if(!resumed&&!automatic)resetRounds(repo,pr);
    if(!resumed)record(pr,provider,'fix',job.phase);
    const end=begin(provider,job);paint();
    async function start(){
      if(ready)await ready(provider);
      const fresh=await git.view(pr.number);
      if(!sameRevision(pr,fresh)||fresh.headRefName!==pr.headRefName||fresh.state!=='OPEN'||fresh.isDraft||
         fresh.isCrossRepository||pending(fresh)||!canSendBack(fresh)||automatic&&!needsChanges(fresh))throw Error('PR changed or unavailable. Refresh first.');
      if(needsChanges(fresh)){
        // Your own R also takes a request without a new comment, for another try.
        if(!(requested(fresh)&&await hasRequest(repo,fresh,git)||(!automatic||testResult(fresh)==='changes-needed')&&await hasReport(fresh,git)))throw Error('Write what to fix in a comment on the PR first.');
        // A label that you put starts the count again.
        if(requested(fresh)&&!testRecord(repo,fresh.number).read().ours)resetRounds(repo,fresh);
        claimed=await claimReport(repo,fresh,git,{automatic});
        if(!claimed)throw Error('Another console has just taken this request.');
      }
      job.phase='Addressing reviews and comments';record(pr,provider,'fix',job.phase);paint();
      return background?background.rework(provider,fresh,{claimed,started}):rework(provider,fresh,...(claimed?[{claimed}]:[]));
    }
    try{
      if(resumed)job.phase='Addressing reviews and comments';
      const output=await (resumed?background.rework(provider,pr,{resumed,claimed,started}):start());
      after=await git.view(pr.number);
      if(after.headRefOid!==pr.headRefOid)await embed?.pushed(pr);
      record(pr,provider,'fix',after.headRefOid===pr.headRefOid?'Finished without new commits':'New head '+after.headRefOid);
      if(after.headRefOid===pr.headRefOid&&selected()?.number===pr.number){
        modal('Nothing to fix · #'+pr.number,providerName(provider)+' made no new commits. '+(claimed?claimed!==true&&claimed.includes(REQUEST)?'The request still stands. If it is solved, take the label '+REQUEST+' off.':'Your test report still stands. If it is solved, change the label to '+TEST.passed+'.':'The review status stays as it is until a new review runs.')+'\n\n'+(output?diagnostic(output):''),null,[newReview(pr)]);
      }
      show('#'+pr.number+(after.headRefOid===pr.headRefOid?' · no new commits · v Re-review to update the review status':' · new commits, review again'));
    }catch(err){
      record(pr,provider,'fix','Failed during '+job.phase+' · '+err.message);
      show('#'+pr.number+' · '+diagnostic(err.message));
      if(selected()?.number===pr.number&&!openRequest(pr)){
        modal('Fix error',diagnostic(err.message),null,fixAction(pr,provider,{step:'Send back fixes',reason:diagnostic(err.message)}));
      }
    }finally{
      if(claimed)await releaseReport(repo,pr,git,after);
      end();run?.close();await refresh();
    }
  }
  // Follows the background jobs of a console that closed.
  const resume=job=>job.kind==='pipeline'?runPipeline(job.pr,job.flow.p,job.flow.actions,job):fix(job.pr,job.provider,{resumed:job});
  // Why an agent cannot edit this PR now, as {note,reason} for its button, or nothing.
  function editBlock(pr){
    const no=(note,reason)=>({note,reason:'PR #'+pr.number+' cannot be edited: '+reason});
    if(pr.state!=='OPEN')return no('PR closed','it is not open.');
    if(pr.outside)return no('not a collaborator','its author is not a collaborator.');
    if(pr.other)return no('@'+pr.other,'it belongs to @'+pr.other+'. Change its assignee on GitHub to take it over.');
    if(pr.isDraft)return no('draft','it is a draft. Mark it ready on GitHub first.');
    if(pr.isCrossRepository!==false||!pr.headRefName)return no('fork','its branch is not in this repository.');
    if(pr.legacyPending)return no('review pending','a review of its issue is pending. Wait for it to end.');
    if(pending(pr))return no('review pending','a Copilot review is requested. Wait for it, or remove the request on GitHub.');
  }
  const editable=pr=>!editBlock(pr);
  // Opens a discussion with the original provider about the problem that halted the
  // work, which edit mode can fix in place. halt reaches the agent in review.json.
  function fixInDiscussion(pr,provider,halt){
    const fresh=s.prs.find(item=>item.number===pr.number)||pr;
    if(!talk)return show('Discussions are not available here.');
    const start=mode=>startDiscussion(fresh,provider,mode,halt?{halt}:{});
    push('Fix #'+pr.number+' in a discussion with '+providerName(provider)+' · choose the mode. Read-only changes nothing',[
      pick('1','Read-only',()=>start('read-only')),
      {...pick('e','Edit mode',()=>start('edit')),editLaunch:true,...blockedBy(editBlock(fresh))}
    ]);
  }
  const blockedBy=block=>block?{disabled:()=>true,...block}:{};
  const fixAction=(pr,provider,halt)=>talk?[pick('D','Fix in discussion',()=>{s.overlay=null;return fixInDiscussion(pr,provider,halt);})]:[];
  async function startDiscussion(pr,provider,mode='read-only',extra={}){
    if(embed?.busy?.(pr))throw Error(embed.busy(pr));
    // Reading takes a review slot, because it changes no code.
    const role='discussion',bucket=mode==='edit'?'development':'review';
    if(jobs(pr).length)throw Error('Work is already active.');
    if(occupied(provider,bucket))throw Error(busyText(provider,bucket,agentJobs(provider))+'.');
    closeMenu();
    const job={bucket,number:pr.number,issues:issuesOf(pr),role,started:Date.now(),head:pr.headRefOid,phase:''};
    let update=null;
    const end=begin(provider,job);
    const progress=phase=>{
      job.phase=phase;
      record(pr,provider,role,phase);
      show('#'+pr.number+' · '+provider+' '+mode+' discussion · '+phase+'…');
    };
    try{
      if(ready){
        progress('Checking provider readiness');
        await ready(provider);
      }
      progress('Loading reviews, comments and diff');
      const [comments,diff,issues]=await Promise.all([git.discussion(pr),git.diff(pr),git.linkedIssues(pr)]);
      progress('Verifying PR revision');
      const fresh=await git.view(pr.number);
      if(!sameRevision(pr,fresh)||fresh.state!=='OPEN')throw Error('PR changed. Refresh before discussing it.');
      if(fresh.outside)throw Error(OUTSIDE_PR);
      if(mode==='edit'&&(!editable(fresh)||fresh.headRefName!==pr.headRefName))throw Error('PR unavailable for editing. Refresh first.');
      const reports=Object.entries(s.reports.get(revision(pr))||{}).map(([role,entry])=>({
        role,provider:entry.provider,decision:entry.decision,published:!!entry.published,text:entry.text
      }));
      job.phase='Interactive discussion · '+mode;
      record(pr,provider,role,job.phase);
      await talk(provider,fresh,{...comments,issues,diff,reports,...extra},mode);
      record(pr,provider,role,'Discussion ended');
      update=mode==='edit'?workflow(repo,pr.number,true).read().proposal:null;
      if(!update)show('Returned from '+provider+' discussion on #'+pr.number);
    }catch(err){
      record(pr,provider,role,'Failed during '+job.phase+' · '+err.message);
      if(!openRequest(pr))modal('Discussion error #'+pr.number,diagnostic(err.message));
    }finally{end();await refresh();}
    if(!update)return;
    // New commits open in Review update. When the agent marked them ready, the
    // pipeline checks, pushes and comments right away, with every step on screen.
    const current=s.prs.find(item=>item.number===pr.number)||pr;
    proposalMenu(current);
    if(update.requested)return runPipeline(current,update,STEPS.map(step=>step.id));
    show(providerName(provider)+' left unpushed commits on #'+pr.number+' · s Security · t Tests · P Run checks and push');
  }
  // The mode comes first, then the agent. Both modes are always there, so that one you
  // cannot use now says why.
  function chooseDiscussion(pr){
    const [reviewer]=route(pr,'reviewer');
    const mode=(key,title,name,bucket,block)=>{
      const free=local.filter(provider=>!occupied(provider,bucket)).sort((a,b)=>Number(b===reviewer)-Number(a===reviewer));
      const blocked=block||(free.length?null:{note:'busy',reason:local.map(provider=>busyText(provider,bucket,agentJobs(provider))).join('. ')+'.'});
      const edit=name==='edit';
      return {...pick(key,title,()=>push((edit?'Edit':'Discuss')+' PR #'+pr.number+' · '+(edit?'the agent can change files and commit':'read-only'),free.map(provider=>({
        ...pick(String(local.indexOf(provider)+1),providerName(provider)+(provider===reviewer?' · reviewer':''),()=>startDiscussion(pr,provider,name)),editLaunch:edit
      })))),editLaunch:edit,...blockedBy(blocked)};
    };
    push('Discuss #'+pr.number+' · choose the mode. Read-only changes nothing',[
      mode('1','Read-only','read-only','review'),
      mode('e','Edit mode','edit','development',editBlock(pr))]);
  }
  function fileView(){
    return !covered() && s.menus.at(-1)?.files;
  }
  // Arrow keys choose a file, or scroll its diff while reading.
  function readDiff(reading){
    fileView().reading=reading;s.column=s.row=0;s.message='';paint();
  }
  async function selectFile(view,index){
    const request=++view.request;
    view.index=index;
    view.diff='Loading diff…';
    s.scroll=0;
    paint();
    let diff;
    try{diff=diffText(await view.load(view.paths[index]))||'No textual diff.';}
    catch(err){diff=diagnostic(err.stderr||err.message);}
    if(view===fileView()&&request===view.request){view.diff=diff;paint();}
  }
  // A changed image, before and after. One of the two can be missing.
  async function openImage(pr,p,path){
    try{
      const {before,after}=await runProposal(pr,p,'image',path);
      const images=[[before,'before'],[after,'after']].filter(([bytes])=>bytes).map(([bytes,name])=>({name:name+' · '+path,load:()=>bytes}));
      await inTerminal(()=>showImages({source:imageSource('Changed image',images,{start:images.length-1})}));
    }catch(error){show('Could not open the image. '+clean(error.stderr||error.message));}
    paint();
  }
  // Push pipeline for a reviewed local update: privacy and security checks, isolated
  // tests, then push and comment. Each step shows its status and current
  // activity. A problem halts the flow at that step with the reason.
  // The latest pipeline per PR. A new update replaces the previous run and its log.
  const pipelines=work.pipelines;
  const pipelineFor=(pr,p)=>{const flow=pipelines.get(pr.number);return flow?.p.sha===p.sha?flow:null;};
  const passedBefore=(p,step)=>step.id==='sync'?Boolean(p.onto):p.pushed||(step.id==='privacy'?privacyPassed(p):p[step.id]);
  function pipelineSteps(pr,p){
    const flow=pipelineFor(pr,p);
    if(flow&&!flow.done)return flow.steps;
    return STEPS.map(step=>({...step,status:passedBefore(p,step)?'passed':'pending'}));
  }
  const pipelineTitle=flow=>(flow.actions.includes('sync')?'Fix conflicts':'Push pipeline')+' · #'+flow.pr.number+' · '+(flow.p.sha||flow.pr.headRefOid).slice(0,8);
  function showPipeline(flow){
    s.overlay={title:pipelineTitle(flow),pipeline:flow,from:under()};
    s.column=s.row=s.scroll=0;paint();
  }
  // resumed is the background job of a console that closed. stay keeps the view.
  async function runPipeline(pr,p,actions,resumed,stay=false){
    if(!resumed){
      if(embed?.busy?.(pr))return show(embed.busy(pr));
      if(jobs(pr).length)return show('Wait for active work to finish.');
      if(occupied(p.provider))return show(busyText(p.provider,'development',agentJobs(p.provider))+'.');
    }
    const steps=(actions.includes('sync')?[SYNC,...STEPS]:STEPS).map(step=>{
      // A multi-step run skips checks that already passed for this commit.
      const passed=p.pushed||(step.id!=='push'&&(actions.length>1||!actions.includes(step.id))&&passedBefore(p,step));
      return {...step,status:passed?'passed':actions.includes(step.id)?'pending':'skipped',detail:passed?(step.id==='sync'?step.done:'Already passed for '+p.sha.slice(0,8)):undefined};
    });
    const flow={pr,p,steps,actions,log:'',halt:null,done:false};
    pipelines.set(pr.number,flow);
    const job={number:pr.number,issues:issuesOf(pr),role:'pipeline',phase:'Starting',started:resumed?.started||Date.now(),head:pr.headRefOid};
    const end=begin(p.provider,job);
    if(!resumed&&!stay)showPipeline(flow);
    const changed=()=>{
      history.delete(pr.number);
      job.phase=flow.phase||job.phase;
      if(flow.step&&job.step!==flow.step){job.step=flow.step;show('Push pipeline · '+steps.find(step=>step.id===flow.step).name+' running for #'+pr.number+'…');}
      if(s.overlay?.pipeline===flow)s.overlay.title=pipelineTitle(flow);
      paint();
    };
    let run;
    try{
      if(background)await background.pipeline(flow,{resumed,changed,started:job_=>{run=job_;job.background=true;}});
      else await runSteps(flow,{repo,ready,runProposal,record,changed});
      p=flow.p;
    }finally{end();paint();}
    try{await afterPipeline(pr,p,actions,flow);}finally{run?.close();}
  }
  // Security needs a passed privacy check of the same commit.
  const checkSecurity=(pr,p)=>runPipeline(pr,p,privacyPassed(p)?['security']:['privacy','security']);
  async function afterPipeline(pr,p,actions,flow){
    const {steps}=flow;
    if(flow.done&&actions.includes('push'))await embed?.pushed(pr);
    await refresh();
    if(flow.done&&!actions.includes('push')&&s.overlay?.pipeline===flow){
      // A single check returns to the update menu so the next one can start.
      s.overlay=null;
      proposalMenu(selected()?.number===pr.number?selected():pr);
      const next=STEPS.find(step=>!passedBefore(workflow(repo,pr.number,true).read().proposal||{},step));
      show('✓ '+steps.filter(step=>actions.includes(step.id)).map(step=>step.name).join(' and ')+' passed for '+p.sha.slice(0,8)+
        (next?' · next: '+next.hint:'')+(actions.includes('tests')?' · b Live test':''));
    }else if(flow.done&&!actions.includes('push'))show('✓ Checks passed for '+p.sha.slice(0,8)+' · u to review the update');
    else if(flow.done)show('Pushed '+p.sha.slice(0,8)+' to '+p.branch+' · press v for a fresh review');
    else show('#'+pr.number+' · Pipeline halted at '+flow.halt.step+' · '+flow.halt.reason.split('\n')[0]);
  }
  // Merges the base branch, with an agent resolving any conflicts, then runs
  // the same checks and push as any other local update.
  const conflicted=pr=>pr.mergeable==='CONFLICTING';
  // Why the conflicts cannot be fixed now, or nothing.
  function conflictBlock(pr,state){
    if(jobs(pr).length)return 'PR #'+pr.number+' is being worked on. 2 shows it.';
    if(state.pending)return 'PR #'+pr.number+' waits for your decision · p, then U';
    if(awaitingUpdate(pr,state.proposal)&&state.proposal.onto)return 'The conflicts of #'+pr.number+' are fixed in a local update · p, then u to check and push it';
    return pr.other?editBlock(pr).reason:editable(pr)?'':'PR #'+pr.number+' cannot be edited here. Check that it is open, not a draft and from this repository.';
  }
  const canFixConflicts=(pr,state)=>conflicted(pr)&&!conflictBlock(pr,state);
  // Who can fix them. Unpushed commits live in one provider's checkout, so the
  // merge starts there.
  function conflictAgents(pr){
    const saved=workflow(repo,pr.number,true).read().proposal,own=awaitingUpdate(pr,saved)?saved.provider:null;
    const preferred=own||(pr.owners.length===1?pr.owners[0]:null);
    const available=local.filter(provider=>!occupied(provider)&&(!own||provider===own)).sort((a,b)=>Number(b===preferred)-Number(a===preferred));
    return {own,preferred,available};
  }
  const conflictTitle=pr=>'Fix conflicts of #'+pr.number+' with '+clean(pr.baseRefName||'the base branch');
  const agentTitle=(provider,{own,preferred})=>providerName(provider)+(provider===own?' · has the unpushed update':provider===preferred?' · author':'');
  // The last question before the work. The view you are in stays: the PR shows the
  // progress in its row and its flow, and u opens the steps.
  function pushChoice(pr,provider,start){
    const checks=['sync',...CHECKS];
    return {title:providerName(provider)+' merges '+clean(pr.baseRefName||'the base branch')+' into #'+pr.number+', then the privacy and security checks and the tests run',items:[
      pick('P','Push when all pass',()=>start(provider,[...checks,'push'])),
      pick('h','Hold for my review before pushing',()=>start(provider,checks))
    ]};
  }
  const syncPipeline=(pr,provider,actions)=>runPipeline(pr,{provider,branch:pr.headRefName,expected:pr.headRefOid,base:pr.baseRefOid},actions,undefined,true);
  // For the Issues console, which asks in its own menu. choose asks for the agent
  // like x here. Without it, provider or else the PR's own agent does the work.
  // Returns {reason}, or {title,items}, where the items of an agent have a menu.
  function conflictMenu(pr,{provider,choose=false}={}){
    const reason=embed?.busy?.(pr)||conflictBlock(pr,workflow(repo,pr.number,true).read());
    if(reason)return {reason};
    const agents=conflictAgents(pr),{own,preferred,available}=agents,chosen=choose?null:provider||preferred;
    if(!available.length)return {reason:(own?providerName(own)+' is busy.':local.length?'Every agent is busy.':'You chose no agent that works on this computer. Add one with branch-valet setup.')};
    if(chosen&&own&&chosen!==own)return {reason:providerName(own)+' has an unpushed update of #'+pr.number+', so it has to fix the conflicts.'};
    if(local.includes(chosen)&&!available.includes(chosen))return {reason:busyText(chosen,'development',agentJobs(chosen))+'. x lets you choose another agent.'};
    const start=async(provider,actions)=>{
      // The list of the Issues console can be a minute old.
      show('Reading #'+pr.number+'…');
      const fresh=await git.view(pr.number);
      if(fresh.mergeable==='MERGEABLE')return show('#'+pr.number+' has no conflicts now.');
      const reason=embed?.busy?.(fresh)||conflictBlock(fresh,workflow(repo,pr.number,true).read());
      if(reason)return show(reason);
      show('Fixing the conflicts of #'+pr.number+'…');
      return apart(()=>syncPipeline(fresh,provider,actions));
    };
    // An author such as Copilot or a person cannot do it here, so you choose.
    if(available.includes(chosen))return pushChoice(pr,chosen,start);
    return {title:conflictTitle(pr),items:available.map(provider=>({...pick(String(local.indexOf(provider)+1),agentTitle(provider,agents)),menu:pushChoice(pr,provider,start)}))};
  }
  function fixConflicts(pr){
    const agents=conflictAgents(pr),{own,available}=agents;
    if(!available.length)return show((own?providerName(own)+' is busy.':local.length?'Every agent is busy.':'You chose no agent that works on this computer. Add one with branch-valet setup.'));
    const start=(provider,actions)=>{
      closeMenu();
      return syncPipeline(pr,provider,actions);
    };
    push(conflictTitle(pr),available.map(provider=>pick(String(local.indexOf(provider)+1),agentTitle(provider,agents),()=>{
      const {title,items}=pushChoice(pr,provider,start);
      push(title,items);
    })));
  }
  function pipelineActions(flow){
    if(!flow||hasJob(flow.pr,'pipeline'))return [];
    const {p}=flow,pr=s.prs.find(item=>item.number===flow.pr.number)||flow.pr;
    if(flow.halt){
      const state=workflow(repo,pr.number,true).read();
      if(state.pending&&!state.decision)return [pick('U',pendingLabel(state.pending),()=>openRequest(pr))];
      return [pick('r','Retry from '+flow.halt.step,()=>{s.overlay=null;return runPipeline(pr,p,flow.actions);}),
        ...fixAction(pr,p.provider,{step:flow.halt.step,reason:flow.halt.reason,output:flow.log.slice(-6000)})];
    }
    if(flow.done&&flow.actions.includes('push'))return [newReview(pr)];
    return [];
  }
  // Requests a fresh review of the PR's current head.
  const newReview=pr=>reviewButton(pr,'New review',async()=>{
    s.overlay=null;await refresh();
    const fresh=selected();
    if(fresh?.number!==pr.number)return;
    closeMenu();return choose(fresh,'review');
  });
  // Manual live test of a checked commit: one session at a time. Esc stops it.
  function showLive(){
    s.overlay={title:'Live test · #'+s.live.pr.number+' · '+s.live.sha.slice(0,8),live:s.live};
    s.column=s.row=s.scroll=0;paint();
  }
  async function startLive(pr,source,proposal){
    if(s.live){showLive();return show('A live test is already running for #'+s.live.pr.number+'. Esc in its view stops it.');}
    closeMenu();
    s.live={pr,sha:source.sha,proposal,starting:true,phase:'Starting',started:Date.now()};
    const live=s.live;
    showLive();
    record(pr,'host','live test','Started for '+source.sha);
    try{
      const session=await liveTest(source,{onStage:phase=>{live.phase=phase;paint();}});
      if(s.live!==live)return session.stop();
      Object.assign(live,{session,starting:false,url:session.url,browser:session.browser});
      record(pr,'host','live test','Serving '+source.sha+' at '+session.url);
      if(live.log===undefined)live.log=await session.log();
    }catch(error){
      if(s.live!==live)return;
      s.live=null;
      record(pr,'host','live test','Failed · '+error.message);
      modal('Live test failed · #'+pr.number,diagnostic(error.stderr||error.message),null,proposal?fixAction(pr,proposal.provider,{step:'Live test',reason:diagnostic(error.message)}):[]);
    }
    paint();
  }
  async function stopLive(after){
    const live=s.live;
    if(!live)return;
    s.live=null;s.overlay=null;s.column=s.row=s.scroll=0;
    show('Stopping the live test for #'+live.pr.number+'…');
    await live.session?.stop();
    record(live.pr,'host','live test','Stopped');
    show('Live test for #'+live.pr.number+' stopped.');
    return after?.();
  }
  function liveLines(columns){
    const live=s.live;
    if(!live)return [];
    const lines=[''];
    if(live.starting)lines.push(color(loadingFrame()+' '+live.phase+' · '+elapsed(live),'33'));
    else{
      lines.push(color('Serving '+live.sha.slice(0,8)+' at '+live.url,'1;32'),
        live.browser?'Opened in a throwaway '+live.browser+' profile: no cookies, extensions or sign-ins.':
          'No Chromium-family browser found. Open the URL in a private window, or set DISPATCH_LIVE_BROWSER.');
    }
    lines.push('',...literalLines('The app runs in a sandboxed container with no internet access, from the commit that passed the checks. Esc stops the app and the relay.',columns));
    if(live.log)lines.push('',color('Dev server log','1;36'),...literalLines(clean(live.log).slice(-6000),columns));
    return lines;
  }
  function liveActions(){
    const live=s.live;
    if(!live||live.starting)return [];
    const {pr,proposal}=live;
    return [
      pick('o','Open browser',async()=>{live.browser=await live.session.reopen();paint();}),
      pick('l','Refresh log',async()=>{live.log=await live.session.log();paint();}),
      ...(proposal&&!proposal.pushed?[pick('P','Stop and push',()=>stopLive(()=>runPipeline(selected()?.number===pr.number?selected():pr,proposal,STEPS.map(step=>step.id))))]:[]),
      ...(proposal?fixAction(pr,proposal.provider,{step:'Live test',reason:'The user found a problem while testing the app manually. Ask what they saw.'}).map(item=>({...item,action:()=>stopLive(item.action)})):[])
    ];
  }
  function pipelineLines(flow,columns){
    const lines=['',...flowLines(flow.steps,{width:columns}),''];
    if(flow.halt){
      lines.push(color('Halted at '+flow.halt.step,'1;31'),...literalLines(flow.halt.reason,columns));
    }else if(flow.done){
      lines.push(color(flow.actions.includes('push')?'✓ Pushed '+flow.p.sha.slice(0,8)+' to '+flow.p.branch+' and posted the summary comment.':'✓ Checks complete.','1;32'));
    }else{
      const step=flow.steps.find(item=>item.status==='running');
      lines.push(color(loadingFrame()+' '+(step?step.name+' · '+(step.detail||'Starting'):'Starting'),'33'),
        color('Esc hides this view. The pipeline keeps running and u reopens it.','90'));
    }
    if(flow.log)lines.push('',color('Output','1;36'),...literalLines(flow.log.slice(-20000),columns));
    return lines;
  }
  function proposalMenu(pr){
    const p=workflow(repo,pr.number,true).read().proposal;
    if(!p)return;
    closeMenu();if(kept(s.overlay))s.overlay=null;
    const title='Review update · #'+pr.number+' '+clean(pr.title)+' · '+p.sha.slice(0,8)+' · '+flowSummary(pipelineSteps(pr,p),{frame:'▶'});
    const act=async action=>{
      if(action==='security')return checkSecurity(pr,p);
      if(['privacy','tests'].includes(action))return runPipeline(pr,p,[action]);
      if(action==='all')return runPipeline(pr,p,STEPS.map(step=>step.id));
      if(jobs(pr).length)return show('Wait for active work.');
      if(occupied(p.provider))return show(busyText(p.provider,'development',agentJobs(p.provider))+'.');
      const end=begin(p.provider,{number:pr.number,issues:issuesOf(pr),role:'proposal',phase:action,started:Date.now()});
      show('Running '+action+' for #'+pr.number);
      try{
        const parent=s.menus.at(-1);
        const result=await runProposal(pr,p,action);
        if(action==='files'){
          if(parent!==s.menus.at(-1))return;
          const files={paths:result,index:0,request:0,diff:'',load:path=>runProposal(pr,p,'diff',path),
            ...(inTerminal?{image:path=>openImage(pr,p,path)}:{})};
          s.menus.push({title:'Changed files · #'+pr.number,parent:'Files',files});
          s.column=s.row=s.scroll=0;s.message='';
          if(result.length)await selectFile(files,0);
        }
        else if(action==='sublime')show(clean(result));
        else{
          modal(title+' · '+action,action==='diff'?diffText(result):clean(result));
          s.overlay.diff=action==='diff';
        }
      }catch(e){if(!openRequest(pr))modal(title,diagnostic(e.stderr||e.message));}
      finally{end();paint();}
    };
    const flow=pipelineFor(pr,p);
    const items=[pick('d','Diff',()=>act('diff')),pick('o','Sublime',()=>act('sublime')),pick('f','Files',()=>act('files'))];
    if(flow)items.push(pick('p','Pipeline',()=>showPipeline(flow)));
    // A pushed update stays testable here while it is still the PR head.
    if(!p.pushed||pr.headRefOid===p.sha)items.push(pick('b','Live test',()=>startLive(pr,{kind:'checkout',repo,container:container(p.provider),dir:p.dir,sha:p.sha},p)));
    if(pr.headRefOid===p.sha||p.pushed)items.push(newReview(pr));
    else items.push(pick('y','Privacy'+(privacyPassed(p)?' ✓':''),()=>act('privacy')),pick('s','Security'+(p.security?' ✓':''),()=>act('security')),pick('t','Tests'+(p.tests?' ✓':''),()=>act('tests')),
      pick('P','Run checks and push',()=>act('all')));
    push(title,items);
  }
  function prActions(pr){
    const running=jobs(pr).length>0||pending(pr);
    const report=s.reports.get(revision(pr));
    const actions=[];
    const state=workflow(repo,pr.number,true).read();
    const proposal=state.proposal;
    if(heldRole(pr))actions.push(pick('U','Review private data',()=>openHeld(pr)));
    else if(state.pending)actions.push(pick('U',state.decision?'Resume decision':pendingLabel(state.pending),()=>state.decision?resumeDecision(pr):openRequest(pr)));
    else if(embed?.decision?.(pr)){const {title,action}=embed.decision(pr);actions.push(pick('U',title,action));}
    // A conflict fix has no update to review until its merge is done.
    const fixing=pipelines.get(pr.number);
    if(fixing?.actions.includes('sync')&&!fixing.done&&(!fixing.halt||fixing.p.expected===pr.headRefOid&&(!proposal||proposal.sha!==fixing.p.sha)))actions.push(pick('u','Conflict fix',()=>showPipeline(fixing)));
    else if(proposal)actions.push(pick('u','Review update',()=>{
      proposalMenu(pr);
      const flow=pipelineFor(pr,proposal);
      if(flow&&!flow.done&&!flow.halt)showPipeline(flow);
    }));
    if(canFixConflicts(pr,state))actions.push(pick('x','Fix conflicts',()=>fixConflicts(pr)));
    if(rework&&!awaitingUpdate(pr,proposal)&&!running&&pr.state==='OPEN'&&!pr.isDraft&&!pr.isCrossRepository&&canSendBack(pr))
      actions.push(pick('R','Send back',()=>{
        const original=pr.owners.length===1?pr.owners[0]:null;
        const choices=local.map((provider,i)=>pick(String(i+1),
          providerName(provider)+(provider===original?' · original':''),
          ()=>ask('Allow '+provider+' to push fixes to #'+pr.number+'?','Start fixes',()=>fix(pr,provider),providerName(provider))));
        const index=local.indexOf(original);
        if(index>0)choices.unshift(...choices.splice(index,1));
        push('Address GitHub feedback on #'+pr.number,choices);
      }));
    if(running)actions.push(pick('O','Activity',()=>{
      modal('Activity #'+pr.number,'',pr);void sample();
    }));
    if(report)actions.push(pick('e','Reports',()=>evidence(pr)));
    const startable=['review','test'].filter(role=>canStart(pr,role));
    if(runnableAssignments(pr).length)actions.push(pick('w','Assigned',()=>assigned(pr)));
    if(pr.reviews.length)actions.push(pick('V','Read review',()=>showReview(pr)));
    if(single||embed?.reviewRequest(pr)){
      if(embed.reviewRequest(pr))actions.push(reviewButton(pr));
    }else if(pr.state==='OPEN'){
      const [reviewer]=route(pr,'reviewer');
      const again=report?.review||['new commits','reviewed','approved','changes','comment','advisory OK','advisory fixes'].includes(reviewState(pr));
      const title=(again?'Re-review':'Review')+(reviewer?' · '+reviewer:'');
      const button=reviewButton(pr,title,()=>choose(pr,'review')),blocked=!locked(pr,'review')&&reviewBlocked(pr);
      actions.push(blocked?{...button,...blocked,disabled:()=>true}:button);
    }
    if(talk&&!jobs(pr).length)actions.push(pick('D','Discuss',()=>chooseDiscussion(pr)));
    const shots=capturesOf(repo,{pr:pr.number,head:pr.headRefOid});
    if(shots)actions.push(pick('S','Captures',()=>push(shots.text,[
      pick('o','Open folder',()=>{closeMenu();openPage(shots.dir);}),
      pick('d','Delete',()=>ask('Delete the '+shots.text+'?','Delete',()=>{closeMenu();removeCaptures(shots.dir);s.message='Captures deleted.';paint();}))
    ])));
    if(startable.includes('test'))actions.push(pick('t',report?.test?'Retest':'Test',()=>choose(pr,'test')));
    if(embed?.pause)actions.push(pauseButton(pr));
    if(pr.state==='OPEN'&&!isReleasePr(pr))actions.push(pick('T','Type',()=>openTypes(pr)));
    if(!running&&pr.state==='OPEN')actions.push(pick('l','Labels',()=>labels(pr)));
    if(log)actions.push(pick('L','Logs',()=>logs(pr)));
    if(pr.state==='OPEN'&&!pr.isCrossRepository)actions.push(pick('b','Live test',()=>startLive(pr,{kind:'pr',repo,sha:pr.headRefOid,base:pr.baseRefOid})));
    actions.push({...pick('f','Flow',()=>showFlow(pr)),active:Boolean(s.overlay?.flow)},...(s.overlay?.flow?stepsButton(s.overlay):[]),pick('d','Diff',async()=>{
      modal('Diff #'+pr.number,await checkedDiff(pr,diffText));s.overlay.diff=true;paint();
    }),pick('o','Open on GitHub',()=>open(pr)));
    return actions;
  }
  const usable=items=>new Set(items.filter(item=>!off(item)).map(item=>item.key));
  // Says where the newest commits are and which keys act on them.
  function nextStep(pr,keys){
    const p=workflow(repo,pr.number,true).read().proposal;
    if(awaitingUpdate(pr,p)&&(!p.expected||p.expected===pr.headRefOid))
      return 'Local update '+p.sha.slice(0,8)+' is not pushed yet · u Review update to test and push it';
    if(isReleasePr(pr)){
      const fix=stepsFor(pr).find(step=>step.short==='Changes');
      if(fix?.status==='held')return /then e$/.test(fix.detail)?'A review asks for changes · '+fix.detail+' writes the texts again':'This release waits for you · '+fix.detail;
      if(fix&&fix.status!=='passed')return 'A review asks for changes · '+fix.detail;
      if(reviewState(pr)==='comment')return 'V Read the review comment, then merge';
    }
    if(pr.rounds?.done&&reviewState(pr)==='new commits'&&!requested(pr)&&!conflicted(pr))return 'Your turn after '+roundsText(pr.rounds)+' · '+(keys.has('v')?'v reviews the last changes, or ':'')+'merge on GitHub';
    if(pr.rounds?.blocked&&pr.rounds.used)return 'Your turn after '+roundsText(pr.rounds)+(keys.has('R')?' · R Send back starts another one':'');
    if(requested(pr))return (keys.has('R')?'R Send back · ':'')+'a review asks for changes'+(keys.has('V')?' · V reads it':'');
    if(needsChanges(pr))return (keys.has('R')?'R Send back · ':'')+'your test found problems, and its comments say what to fix';
    if(conflicted(pr))return (keys.has('x')?'x Fix conflicts · ':'')+'conflicts with '+clean(pr.baseRefName||'the base branch')+(reviewState(pr)==='new commits'?' · re-review after they are fixed':'');
    if(pr.mergeable==='UNKNOWN'&&reviewState(pr)!=='new commits')return pr.mergeCheck==='late'?'o Open on GitHub · GitHub has not said whether it has conflicts':'GitHub is checking for conflicts';
    if(reviewState(pr)==='comment')return 'V Read the review comment, then merge or send it back';
    if(reviewState(pr)!=='new commits')return testResult(pr)==='passed'?'Your test of this version passed':'';
    const reviewed=pr.reviews.findLast(x=>x.commit?.oid)?.commit.oid.slice(0,8);
    return [...(keys.has('v')?['v Re-review']:[]),...(keys.has('b')?['b Live test']:[]),
      'head '+pr.headRefOid.slice(0,8)+' is on GitHub, nothing to push',...(reviewed?['last reviewed '+reviewed]:[])].join(' · ');
  }
  // Asks with y. The paused item is the PR together with its issue.
  function pauseButton(pr){
    const {label,title,reason,run}=embed.pause(pr);
    return {...pick(' ',label,()=>ask(title,label,()=>{closeMenu();return run();})),active:Boolean(embed.paused?.(pr)),disabled:()=>Boolean(reason),reason};
  }
  // The header of the Issues console already says that J shows them.
  function showJobs(){
    if(s.overlay?.jobs)return back();
    s.reading=false;s.overlay=null;modal('Shared jobs','');s.overlay.jobs=true;paint();void sample();
  }
  const off=item=>typeof item.disabled==='function'?item.disabled():Boolean(item.disabled);
  // The last line while there is no message, never empty: why an option is off, what a menu
  // asks, or what to do next.
  function hint(item){
    const open=covered()?null:s.menus.at(-1),pr=selected();
    if(item&&off(item)&&item.reason)return item.reason;
    if(open?.panel)return AGENTS_HINT;
    if(open?.agent)return open.agent+' · '+containerLabel(stateOf(open.agent))+' · Esc back';
    if(open)return clean(open.ask||open.title);
    if(covered())return s.overlay.live?'Esc stops the live test.':single&&s.overlay.review?'Esc returns to the issues.':'Esc returns to the previous view.';
    if(s.overlay?.flow)return s.overlay.full?'f or Esc closes the flow.':'f full screen   Esc close flow';
    if(s.overlay?.jobs)return 'J or Esc closes the shared jobs.';
    if(!embed&&notice)return notice;
    if(!pr)return s.loading?'Reading the open pull requests.':'There are no open pull requests. Press r to look again.';
    if(jobs(pr).length)return 'Work on this pull request is running. Press O to follow it.';
    const keys=usable(prActions(pr));
    return nextStep(pr,keys)||(keys.has('v')?'Press v to review this pull request.':'Press f to see where this pull request is.');
  }
  const refreshButton=()=>pick('r','Refresh',()=>Promise.all([refresh(),status&&poll()]));
  // The rows of the menu, with the agents last. What covers the menu shows them without keys.
  function menu(){
    const rows=options();
    return manage&&!covered()&&!s.menus.length&&!fileView()?[...rows,[pick('a','Agents',openAgents)]]:rows;
  }
  function options(){
    home();
    const pr=selected();
    if(covered())return [[...(s.overlay.live?liveActions():s.overlay.review?reviewActions(s.overlay):s.overlay.pipeline?pipelineActions(s.overlay.pipeline):s.overlay.actions||[]),...(s.overlay.review?[refreshButton()]:[]),...(s.overlay.reload?[pick('r','Reload',s.overlay.reload)]:[]),...(s.overlay.publish?[pick('P',s.overlay.decision||'Post comment',()=>{
      const {publish:send,decision}=s.overlay;s.overlay=null;s.scroll=0;
      ask('Post to GitHub?',decision||'Post public comment',()=>{closeMenu();return send();});
    })]:[]),pick('Esc','Back',back)]];
    const view=fileView();
    if(view){
      const step=(key,title,delta)=>view.paths[view.index+delta]?[pick(key,title,()=>selectFile(view,view.index+delta))]:[];
      return [[...(view.paths.length?[pick('Tab',view.reading?'Choose file':'Read diff',()=>readDiff(!view.reading))]:[]),
        ...(view.image&&isImage(view.paths[view.index]||'')?[pick('v','View image',()=>view.image(view.paths[view.index]))]:[]),
        ...step('n','Next file',1),...step('p','Previous file',-1),pick('Esc','Back',back)]];
    }
    const open=s.menus.at(-1);
    if(open?.ask)return [open.items];
    if(open?.rows){const [power,rest]=open.rows();return [power,[...rest,pick('Esc','Back',back)]];}
    if(open)return [open.items,[pick('Esc','Back',back)]];
    return [
      pr?prActions(pr):[],
      [...(embed?.header?[]:[pick('J','Jobs',showJobs)]),pick('m','Stats',()=>push('Stats',statsOptions())),refreshButton(),pick('q','Quit',quit)]
    ].filter(row=>row.length);
  }
  function key(k){
    // Fast key repeat can deliver several arrows at once.
    if(/^(?:\x1b\[[AB]){2,}$/.test(k)){for(const arrow of k.match(/\x1b\[[AB]/g))key(arrow);return;}
    if(k==='\x03')return quit();
    if(!holding(s.busy).size)work.leaving=false;
    home();
    if(s.approval){
      try{
        const result=s.approval.key(k);
        if(result){
          const {provider,pr,saved}=s.approval;s.approval=null;
          if(saved){if(result==='saved')return Promise.resolve(saved()).catch(fail);paint();return;}
          if(result==='saved'){s.overlay=null;return Promise.resolve(resumeDecision(pr)).catch(fail);}
          if(result==='discuss'){s.overlay=null;return Promise.resolve(fixInDiscussion(pr,workflow(repo,pr.number,true).read().provider)).catch(fail);}
        }
      }catch(e){s.approval=null;show(e.message);}
      paint();return;
    }
    if(k==='U'&&selected()){
      if(openHeld(selected()))return;
      try{if(workflow(repo,selected().number,true).read().decision)return Promise.resolve(resumeDecision(selected())).catch(fail);if(!openRequest(selected())){const waits=embed?.decision?.(selected());if(waits)return waits.action();show('No undecided request.');}}catch(e){show(e.message);}
      return;
    }
    if(panel()&&!covered()){
      const top=s.menus.at(-1);
      if(top.panel&&agentsKey(top.panel,k,agentList(),{open:controls,close:back})){s.message='';if(k==='a')s.scroll=0;return paint();}
      if(['\x1b[A','\x1b[B','j','k'].includes(k))return;
    }
    if(k==='f'&&s.overlay?.flow&&listed()&&!s.menus.length){s.overlay.full=true;s.reading=false;paint();return;}
    if(k==='\x1b'||k==='f'&&s.overlay?.flow&&!s.menus.length)return back();
    if(k==='\x1b[5~'||k==='\x1b[6~'||(k===' '&&(!listed()||fileView()||reading()))){s.scroll=Math.max(0,s.scroll+(k==='\x1b[5~'?-1:1)*Math.max(1,(s.page||7)-1));paint();return;}
    if((s.overlay||fileView()||reading())&&['\x1b[H','\x1b[F'].includes(k)){s.scroll=k==='\x1b[H'?0:Infinity;paint();return;}
    if(k==='z'&&listed()&&!s.menus.length&&selected()){s.reading=!s.reading;s.message='';paint();return;}
    if(k==='\x1b[A'||k==='k')return move(-1);
    if(k==='\x1b[B'||k==='j')return move(1);
    if(k==='\t'&&fileView()&&fileView().paths.length)return readDiff(!fileView().reading);
    const rows=menu();
    if(!covered()&&!s.menus.length&&k==='v'&&selected()&&!rows.flat().some(x=>x.key==='v')){
      const pr=selected(),assigned=route(pr,'reviewer');
      return show(assigned.length>1?'Resolve duplicate reviewer labels with Labels first.':
        locked(pr,'review')?'Review already running or requested. Press O for activity.':
        block(pr,'review',assigned[0]||local[0])||'Reviewer unavailable.');
    }
    if(k==='\t'||k==='\x1b[Z'){s.row=(s.row+(k==='\t'?1:rows.length-1))%rows.length;s.column=0;paint();return;}
    if(/^[1234]$/.test(k)&&embed?.move&&!covered()&&!s.menus.length)return embed.move(k);
    if(k==='J'&&embed?.header&&!covered()&&!s.menus.length&&!fileView())return showJobs();
    if(k==='g'&&!single&&!rows.flat().some(item=>item.key==='g'))return embed?.jump?embed.jump():jump();
    const row=rows[s.row]||rows[0];
    if(k==='\x1b[D'||k==='\x1b[C'){s.column=(s.column+(k==='\x1b[D'?row.length-1:1))%row.length;paint();return;}
    const item=k==='\r'?row[s.column]:rows.flat().find(item=>(item.key??item.shortcut)===k);
    if(item)try{
      if(off(item))return show(item.reason);
      invoking=item;
      const result=item.action();
      if(!result?.then)return Promise.resolve(result);
      commands++;paint();
      return Promise.resolve(result).catch(fail).finally(()=>{commands--;paint();});
    }catch(err){fail(err);}
    finally{invoking=null;}
  }
  // The wheel moves along the PR list when the pointer is on it. Elsewhere it
  // scrolls the open view, also while the arrows choose a file.
  function wheel(lines,row){
    if(s.approval)s.approval.wheel(lines);
    else if(listed()&&!s.menus.length&&row<=s.paneTop)return move(wheelRows(lines),true);
    else s.scroll=Math.max(0,s.scroll+lines);
    paint();
  }
  function render(width,height){
    home();
    if(s.approval)return s.approval.render(Math.max(1,width),height);
    const pr=selected(),d=s.details;
    width=Math.max(1,width);
    const measure=line=>stripVTControlCharacters(line).length;
    const rule=color('─'.repeat(width),'90');
    const rows=menu();
    s.row=Math.min(s.row,rows.length-1);
    s.column=Math.min(s.column,rows[s.row].length-1);
    const known=agentList(),button=rows.at(-1)[0]?.action===openAgents&&rows.at(-1)[0],inPanel=!covered()&&panel();
    const buttonRows=(button?rows.slice(0,-1):rows).map((row,i)=>{
      const index=i===s.row?s.column:0;
      const buttons=row.map((item,j)=>menuButton({
        shortcut:item.key??item.shortcut,active:item.active,disabled:off(item),editLaunch:item.editLaunch,label:shorten((item.title??item.label)+(off(item)&&item.title?' · '+(item.note||'busy'):''),Math.max(1,width-(item.key??item.shortcut).length-7))
      },i===s.row&&j===index));
      return {buttons,index};
    });
    const actions=actionLines(buttonRows,width,height,measure);
    const files=fileView();
    const footer=[menuDivider(width,s.menus.map(m=>m.parent)),...actions,...(known.length?[agentsLine(known,{width,button:button?{shortcut:'a'}:undefined,selected:Boolean(button)&&s.row===rows.length-1,blender:blender()})]:[]),shorten(files?(files.reading?'↑↓ scroll   Space/PgDn PgUp page   Home/End   Tab or Esc choose file':'↑↓ file   Tab read diff   Wheel scroll   Space/PgDn PgUp page   Esc back'):!covered()&&s.menus.at(-1)?.panel?agentsHelp(known,panel()):!covered()&&panel()?AGENT_HELP:s.menus.length&&!covered()?listHelp('PR',{submenu:true}):!listed()?scrollHelp(s.overlay.flow?'f/Esc close flow':s.overlay.jobs?'J/Esc back':'Esc back'):reading()?scrollHelp(s.overlay?'z choose PR   Esc close flow':'z/Esc choose PR'):listHelp('PR',{views:embed?.move&&(embed.header?.().tabs?.items.length||true),submenu:Boolean(s.menus.length)}),width),
      ...(work.leaving?[shorten(quitNotice(pullJobs(holding(s.busy)),width,rows.flat().some(item=>item.key==='g')?'Press Esc, then g,':'Press g'),width)]:[]),
      field(s.message||hint(rows[s.row]?.[s.column]),width).trimEnd()].map((line,i,lines)=>footerRow(line,width,i===lines.length-1));
    const compact=width<85;
    const top=embed?.header?.(),name=(embed?'Pull requests  ':'PR Dispatcher  ')+repo+'  |  '+s.prs.length+' open';
    // The Issues console shows the same header over both lists.
    const out=top?headerLines({update:updateNotice(),...top,title:name,running:running(),wait:waiting(),system:systemLine(repo),updated:s.updated,polling:s.loading,frame:loadingFrame(),limit:height<24?1:3},width):
      [color(field((running()?loadingFrame()+' ':'')+(single?embed.heading:name)+'  |  '+s.busy.size+' active  |  '+(s.loading?'loading':s.updated),width),'1;36')];
    const line=!top&&waiting();
    if(line)out.push(color(shorten(line,width),'1;93'));
    if(listed()){
      if(!top)for(const [provider,job] of activeJobs()){
        if(!local.includes(provider))continue;
        if(!job?.number)continue;
        const line=loadingFrame()+' '+providerName(provider)+' #'+job.number+' '+job.role+'  '+elapsed(job)+'  '+(job.phase||'Starting');
        out.push(color(shorten(line,width),'33'));
      }
      const lines=stats.lines(height-footer.length-out.length-5).map(line=>color(shorten(line,width),'36'));
      if(top)out.splice(top.tabs?2:1,0,...lines);else out.push(...lines);
    }
    const room=height-footer.length-out.length-2;
    const count=!listed()?0:Math.max(0,Math.min(s.prs.length,Math.ceil(room/3),room-2));
    const start=Math.max(0,Math.min(s.index-Math.floor(count/2),s.prs.length-count));
    const list=s.prs.slice(start,start+count).map(item=>{
      const active=jobs(item),running=active[0];
      const reports=s.reports.get(revision(item));
      const both=active.length>1||(pending(item)&&running?.[1].role==='test');
      const state=reviewState(item),review=reports?.review;
      const saved=workflow(repo,item.number,true).read(),held=approvalStatus(saved);
      const elsewhere=embed?.issueWork?.(item);
      const long=running&&longStatus(jobFor(repo,'pr',item.number))||elsewhere&&longStatus(jobFor(repo,'issue',elsewhere.issue));
      const status=held|| (long&&!heldRole(item)?long.short+' · '+(running?running[0]:'issue '+elsewhere.kind):heldRole(item)?'Privacy [U]':both?'review + test':
        running?(['pipeline','proposal'].includes(running[1].role)?pullStatus(running[1]).short:running[1].role+' · '+running[0]):
        elsewhere?'issue '+elsewhere.kind:
        pending(item)?(item.legacyPending?'issue review':'Copilot queued'):
        embed?.paused?.(item)?'paused':
        item.rounds?.used&&(item.rounds.blocked||item.rounds.done&&state==='new commits')?'your turn '+item.rounds.used+'/'+item.rounds.limit:
        requested(item)?(embed?.returns?.(item)?'changes queued':'changes asked'):
        needsChanges(item)?'test: fix':
        review&&!review.published?'not posted [L]':
        state!=='unattended'?state:
        review?.published?(review.decision==='APPROVE'?'advisory OK':'advisory fixes'):
        reports?.test?(reports.test.tests.ok?'tests passed':'tests failed'):state);
      const steps=stepsFor(item,saved),tests=steps.find(step=>step.short==='Tests').status;
      const reviewing=active.find(([,job])=>job.role==='review')?.[0]||(elsewhere?.kind==='review'?elsewhere.provider:'');
      return {item,steps,reviewer:reviewing||reviewerOf(item)||'—',tests:{pending:'waiting',skipped:'—'}[tests]||tests,status:status==='changes'?'changes needed':status==='comment'?'read comment':status==='new commits'?'needs re-review':status,working:Boolean(running||elsewhere),
        wide:!held&&!long&&!heldRole(item)&&!both&&running&&pullStatus(running[1]).wide};
    });
    // The Review column only grows for a text that asks for it. The titles give way.
    const statusWidth=Math.max(16,...list.map(row=>row.wide?row.status.length+1:0));
    if(listed())out.push(rule,color(shorten((compact?'   #    REVIEWER    Y S T P R  ':
      '   #    AUTHOR    REVIEWER     TESTS     CI       Y S T P R  ')+'REVIEW'.padEnd(statusWidth)+'TITLE',width),'1;36'));
    for(const {item,steps,reviewer,tests,status,working} of list){
      const columns=compact?field(shorten(reviewer,11),12):field(item.owners.join('/')||'?',10)+
        field(shorten(reviewer,12),13)+field(tests,10)+field(ci(item)==='none'?'no CI':ci(item),9);
      const row=rowStart(item.number,item===pr,working&&loadingFrame(),{width:8})+columns+field(flowIcons(steps.slice(0,5)),11)+field(status,statusWidth)+(untyped(item)?'? ':'')+item.title;
      const tone=working?'1;33':status==='paused'?'35':ci(item)==='failed'||status.startsWith('your turn')||['changes needed','advisory fixes','not posted [L]','test: fix','changes asked'].includes(status)?'31':
        status==='draft'?'90':status==='approved'?'32':'36';
      out.push(color(fillWidth(clean(row).replaceAll('\n',' '),width),item===pr?'30;103':tone));
    }
    const caption=field(' '+(inPanel?'Agents':s.overlay?.title||s.menus.at(-1)?.title||'PR details')+' ',width).trimEnd()+' ';
    const left=Math.max(0,Math.floor((width-caption.length)/2));
    const captionAt=out.length;
    out.push(color(('─'.repeat(left)+caption+'─'.repeat(width)).slice(0,width),'90'));
    // Keep active work for the selected PR visible above its details.
    if(s.overlay?.flow&&!inPanel){
      const shown=s.prs.find(item=>item.number===s.overlay.flow.number)||s.overlay.flow,elsewhere=embed?.issueWork?.(shown),rows=height-out.length-footer.length-4;
      const now=nowLine(stepsFor(shown))||(elsewhere?{before:loadingFrame()+' Now  ',phase:elsewhere.text,after:''}:null);
      if(now)out.push(...stateLines(now,width-2,textLines,rows).map(line=>color('  '+line,'1;33')));
    }
    if(pr&&!s.overlay&&!fileView()&&!inPanel){
      if(!s.menus.length)out.push(shorten('  '+flowSummary(stepsFor(pr),{frame:'▶'})+'   f Flow',width));
      // Whole, on more rows when one is too short, but the details keep some rows.
      for(const [provider,job] of jobs(pr))out.push(...stateLines({before:loadingFrame()+' '+providerName(provider)+' '+job.role+' · ',phase:clean(job.phase||'Starting').replace(/\s+/g,' '),after:' · '+elapsed(job)+'   O Activity'},
        width-2,textLines,height-out.length-footer.length-4).map(line=>color('  '+line,'1;33')));
      const turn=(on,number)=>{const text=turnText(jobFor(repo,on,number));if(text)out.push(...stateLines({before:'  ',phase:text,after:''},width-2,textLines,height-out.length-footer.length-4).map(line=>color('  '+line,'33')));};
      if(jobs(pr).length)turn('pr',pr.number);
      if(pending(pr)&&!jobs(pr).length)out.push(color(shorten('  '+loadingFrame()+' '+(pr.legacyPending?'Issue review pending':'Copilot review requested · waiting for GitHub'),width),'1;33'));
      const elsewhere=embed?.issueWork?.(pr);
      if(elsewhere){out.push(color(shorten('  '+loadingFrame()+' '+elsewhere.text,width),'1;33'));turn('issue',elsewhere.issue);}
      const paused=!elsewhere&&embed?.paused?.(pr);
      if(paused)out.push(color(shorten('  Paused · Space resumes it',width),'1;35'));
      const next=!paused&&!s.menus.length&&!jobs(pr).length&&!pending(pr)&&nextStep(pr,usable(rows.flat()));
      if(next)out.push(color(shorten('  '+next,width),'1;36'));
      if(untyped(pr))out.push(color(shorten('  '+types.hint(pr.number),width),'33'));
    }
    const report=pr&&s.reports.get(revision(pr));
    const task=s.overlay?.task;
    const columns=Math.max(1,width-2);
    const plain=value=>literalLines(value,columns);
    const rich=value=>markdown(value,columns);
    const entry=s.overlay?.report;
    const space=Math.max(0,height-out.length-footer.length);
    if(files && space){
      // Short lists take only the rows they need. The diff gets the rest.
      const listHeight=Math.max(1,Math.min(files.paths.length,Math.floor(space/2)));
      const first=Math.max(0,Math.min(files.index-Math.floor(listHeight/2),files.paths.length-listHeight));
      const list=files.paths.slice(first,first+listHeight).map((path,i)=>{
        const active=first+i===files.index;
        const line=field((active?'> ':'  ')+path,width);
        return active?color(line,files.reading?'1;36':'30;103'):line;
      });
      if(!list.length)list.push('No changed files.');
      out.push(...list);
      if(files.paths.length && space>listHeight)
        out.push('');
    }
    const fileDiff=files&&prettyDiff(files.diff,columns,{header:false});
    const details=inPanel?agentsLines(known,inPanel.at,columns):files?fileDiff.lines:s.overlay?.flow?journeyLines(s.prs.find(x=>x.number===s.overlay.flow.number)||s.overlay.flow,columns):s.overlay?.review?reviewLines(s.prs.find(x=>x.number===s.overlay.review.number)||s.overlay.review,columns):s.overlay?.diff?prettyDiff(s.overlay.text||'No textual diff.',columns).lines:s.overlay?.live?liveLines(columns):s.overlay?.pipeline?pipelineLines(s.overlay.pipeline,columns):task?plain(activity(s.prs.find(x=>x.number===task.number)||task)):
      entry?[
        ...(entry.decision?[...plain(s.overlay.text.split('\n')[0]),'']:[]),
        ...rich(entry.text),
        ...(entry.tests?['',...plain('Local test log (excluded from comment)\n'+entry.tests.log)]:[])
      ]:s.overlay?plain(s.overlay.jobs?stats.queue():s.overlay.text):d?[
      ...plain([
      '#'+d.number+' · '+d.title,
      d.url+' · @'+d.author?.login+' · '+d.headRefName+' → '+d.baseRefName,
      d.headRefOid+' · '+d.mergeable+' · '+(d.reviewDecision||'no approval decision'),
      'Issues '+(d.closingIssuesReferences.map(x=>'#'+x.number).join(', ')||'—')+' · Labels '+names(d).join(', '),
      'Local review '+(report?.review?'ready':'—')+' · Local tests '+(report?.test?.tests?.ok===true?'passed':report?.test?'not passed':'—'),
      'Requests '+(d.reviewRequests.map(x=>x.login||x.name).join(', ')||'—'),
      ].join('\n')),
      ...d.reviews.toReversed().flatMap(x=>[
        ...plain('Review · '+x.author?.login+' · '+x.state+' · '+(x.commit?.oid?.slice(0,8)||'?')),
        ...rich(x.body||''),''
      ]),
      ...(d.statusCheckRollup.length?[]:plain('CI · GitHub reports no checks for this commit. BranchValet runs its own tests: f Flow')),
      ...d.statusCheckRollup.flatMap(x=>plain('CI · '+(x.name||x.context)+' · '+(x.conclusion||x.state||x.status))),
      ...rich(d.body||'(No description)'),
      ...plain([d.changedFiles+' files · +'+d.additions+' −'+d.deletions,...d.files.map(x=>x.path)].join('\n'))
    ]:plain(pr?'Loading details…':'No open pull requests');
    const remaining=Math.max(0,height-out.length-footer.length);
    s.scroll=Math.min(s.scroll,Math.max(0,details.length-remaining));
    s.page=remaining;
    // Say how much there is to read and where this page sits in it.
    const position=details.length>remaining?(s.scroll+1)+'–'+Math.min(details.length,s.scroll+remaining)+' of '+details.length:'';
    if(files&&files.paths.length&&space>1){
      const suffix=(fileDiff.added||fileDiff.removed?' · +'+fileDiff.added+' −'+fileDiff.removed:'')+(position?' · '+position:'')+' ';
      const path=shorten('─ Diff · '+clean(files.paths[files.index]).replaceAll('\n',' '),Math.max(1,width-suffix.length));
      out[out.length-1]=color(fitWidth((path+suffix).padEnd(width,'─'),width),files.reading?'30;103':'1;36');
    }else if(!files&&(position||reading())){
      const title=shorten(' '+clean(inPanel?'Agents':s.overlay?.title||s.menus.at(-1)?.title||'PR details').replaceAll('\n',' '),Math.max(1,width-position.length-4))+(position?' · '+position:'')+' ';
      const start=Math.max(0,Math.floor((width-title.length)/2));
      out[captionAt]=color(('─'.repeat(start)+title+'─'.repeat(width)).slice(0,width),reading()?'30;103':'90');
    }
    out.push(...details.slice(s.scroll,s.scroll+remaining).map(line=>'  '+line));
    while(out.length<height-footer.length)out.push('');
    s.paneTop=captionAt-Math.max(0,out.length+footer.length-height);
    return [...out,...footer].slice(-height).map(line=>fitWidth(line,width)).join('\n');
  }
  // What the status file needs to know about each PR, with what only this process has.
  const about=pr=>{
    const role=heldRole(pr);
    return {running:jobs(pr).length>0,heldReview:role&&postId(pr,role),reports:s.reports.get(revision(pr)),tested:testRun({pr,log:historyOf(pr).log,reports:s.reports.get(revision(pr))})};
  };
  const progress=()=>s.prs.map(pr=>{
    const state=workflow(repo,pr.number,true).read();
    return {pr,state,steps:stepsFor(pr,state),issue:issueOf(pr),...about(pr)};
  });
  // Runs an action of Duet and leaves on screen what you were looking at.
  function apart(run){
    const {overlay,menus,row,column,scroll}=s,result=run();
    Object.assign(s,{overlay,menus,row,column,scroll});paint();
    return result;
  }
  // What each agent does on pull requests, for the status and for refusals.
  const agents=()=>local.map(agent=>({agent,jobs:agentJobs(agent)}));
  const heldBy=(provider,role)=>occupied(provider,bucketOf({role}))&&busyText(provider,bucketOf({role}),agentJobs(provider));
  // What Duet can ask for on this PR: the same work and conditions as the keys.
  function remote(pr){
    if(embed?.busy?.(pr)||pr.state!=='OPEN')return [];
    const give=item=>offer(repo,{on:'pr',number:pr.number,state:revision(pr),said:()=>s.message,...item,run:()=>apart(item.run)});
    const state=workflow(repo,pr.number,true).read(),{pending:request,proposal:p}=state,idle=!jobs(pr).length;
    const asked=list=>list.map(item=>({...item,run:item.run&&(()=>apart(item.run)),said:()=>s.message}));
    const role=heldRole(pr);
    if(!idle)return [];
    if(role)return asked(decisions(repo,{on:'pr',number:pr.number,store:posts.store(postId(pr,role)),posts:true,
      saved:()=>publish(pr,role,s.reports.get(revision(pr))[role],()=>posts.resume(postId(pr,role)))}));
    // Work of an edit discussion continues in the terminal.
    if(request?.origin==='edit')return [];
    const talks=['proposal','sync'].includes(request?.origin),wait=request&&state.provider&&heldBy(state.provider);
    const stay=list=>wait?list.map(({run,...item})=>item.line?{...item,blocked:wait}:item):list;
    if(request&&!state.decision)return stay(asked(decisions(repo,{on:'pr',number:pr.number,store:workflow(repo,pr.number,true),reject:!talks,
      // Part of a request can be rejected. The rest of that work needs a discussion.
      saved:()=>talks&&request.kind!=='diverged'&&!approved(workflow(repo,pr.number,true).read())?show('Decision saved for #'+pr.number+'. Continue in the console with U.'):resumeDecision(pr)})));
    if(request)return !talks||approved(state)||state.decision?.choice&&state.decision.choice!=='discuss'?stay([give({action:'continue',run:()=>resumeDecision(pr)})]):[];
    const list=[],waits=awaitingUpdate(pr,p)&&(!p.expected||p.expected===pr.headRefOid);
    if(waits)for(const [action,run] of [['push',()=>runPipeline(pr,p,STEPS.map(step=>step.id))],['check-privacy',()=>runPipeline(pr,p,['privacy'])],['check-security',()=>checkSecurity(pr,p)]])
      list.push(give({action,state:p.sha,blocked:heldBy(p.provider),run}));
    if(canFixConflicts(pr,state))for(const provider of local.filter(provider=>!awaitingUpdate(pr,p)||provider===p.provider))
      for(const push of [true,false])list.push(give({action:'conflicts',agent:provider,push,blocked:heldBy(provider),run:()=>runPipeline(pr,{provider,branch:pr.headRefName,expected:pr.headRefOid,base:pr.baseRefOid},['sync',...CHECKS,...(push?['push']:[])])}));
    if(rework&&!awaitingUpdate(pr,p)&&!pending(pr)&&!pr.isDraft&&!pr.isCrossRepository&&canSendBack(pr))
      for(const provider of local)list.push(give({action:'send-back',agent:provider,blocked:heldBy(provider),run:()=>fix(pr,provider)}));
    for(const role of ['review','test']){
      const chosen=route(pr,roleKey(role));
      if(locked(pr,role)||chosen.length>1||role==='review'&&single)continue;
      const elsewhere=role==='review'&&embed?.reviewRequest(pr)&&'Ask for this review on issue '+issueOf(pr)+', not on the PR';
      // Copilot reviews the PR on GitHub, so its issue has no part in it.
      for(const provider of role==='review'&&chosen.length?chosen:assignments[roleKey(role)])
        if(!block(pr,role,provider))list.push(give({action:role,agent:provider,blocked:provider!=='copilot'&&elsewhere||heldBy(provider,role),run:()=>dispatch(pr,role,provider)}));
    }
    const report=s.reports.get(revision(pr))?.test;
    if(report?.complete&&!report.published&&!report.posting)list.push(give({action:'post-report',role:'test',state:[revision(pr),report.text],run:()=>publish(pr,'test',report)}));
    return list;
  }
  // The shared containers, from the state that the console polls.
  function remoteContainers(){
    return local.filter(provider=>manage&&states[provider]&&!inUse(provider)&&!states[provider].operation).flatMap(provider=>{
      const {agent,proxy}=states[provider],up=agent==='running',some=up||proxy==='running';
      return [...(up&&proxy==='running'?[]:['start']),...(some?['stop','restart']:[])]
        .map(action=>offer(repo,{action:'containers-'+action,agent:provider,said:()=>s.message,run:()=>apart(()=>operate(provider,action))}));
    });
  }
  const remoteAll=()=>[offer(repo,{action:'refresh',said:()=>s.message,run:()=>Promise.all([refresh(),status&&poll()])}),
    offer(repo,{action:'test-button',said:()=>s.message,run:()=>show('The confirmation button works.')}),...remoteContainers(),...s.prs.flatMap(remote)];
  // Selects a PR, now or once the list has it.
  function focus(number){
    const index=s.prs.findIndex(pr=>pr.number===number);
    if(index<0){wanted=number;return;}
    if(index!==s.index){s.index=index;s.reading=false;s.row=s.column=s.scroll=0;details().catch(fail);}
  }
  // Shows a PR in the list, without the views open over it.
  function reveal(number){
    s.overlay=null;closeMenu();s.scroll=0;s.message='';
    focus(number);paint();
  }
  function jump(){
    const job=nextJob(pullJobs(s.busy),{on:'pr',number:selected()?.number});
    return job?reveal(job.number):show('No PR work is running.');
  }
  // For Auto Send: your test report or a request goes back, and the screen stays as it is.
  const sendTested=(pr,provider)=>apart(()=>fix(pr,provider,{automatic:true}));
  // For Auto Send: the review that a reviewer label asks for. failed gets why it stopped.
  const reviewLabeled=(pr,provider,failed)=>apart(()=>dispatch(pr,'review',provider,failed));
  return {resume,sendTested,reviewLabeled,conflictMenu,remote,remoteAll,agents,reveal,s,key,wheel,render,refresh,dispatch,poll,sample,running,progress,about,focus};
}

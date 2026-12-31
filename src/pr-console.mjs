import {approved} from './approvals.mjs';
import {outbox} from './outbox.mjs';
import {viewImages} from './image-viewer.mjs';
import {openInSublime, reviewTools as defaultReviewTools} from './review-tools.mjs';
import {startLiveTest} from './live-test.mjs';
import {workflow} from './workflow.mjs';
import {awaitingUpdate, prSteps, testRun} from './pr-flow.mjs';
import {agentsKey} from './agents-view.mjs';
import {chosen as local, copilotRequested, login, offered as assignments, roleKey, block, clean, requested, route, sameRevision} from './pr-model.mjs';
import {diagnostic} from './pr-log.mjs';
import {resourceStats} from './resource-stats.mjs';
import {issueOf} from './bridge-state.mjs';
import {container, proposalAction} from './pr-runtime.mjs';
import {decisions, offer} from './duet-actions.mjs';
import {bucketOf, busyText, freeSlots} from './agent-capacity.mjs';
import {CHECKS, STEPS} from './push-pipeline.mjs';
import {holding, nextJob, pullJobs} from './running-work.mjs';
import {wheelRows} from './wheel.mjs';
import {isReleasePr} from './release-plan.mjs';
import {releaseReview} from './release-review.mjs';
import {attachView} from './pr-view.mjs';
import {attachActions} from './pr-actions.mjs';
import {attachWork} from './pr-work.mjs';
import {attachTalk} from './pr-talk.mjs';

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
  const ctx={repo,background,talk,inTerminal,showImages,cleanMerged,log,git,analyze,runTests,rework,paint,quit,open,status,ready,manage,usage,blender,runProposal,reviewTools,liveTest,openText,embed,posts,work,waiting,saveOutput,releases,correction,notice,askTypes,revision,shorten,field,pick};
  const s={prs:[],index:0,details:null,overlay:null,scroll:0,menus:[],row:0,column:0,
    reading:false,reports:ctx.work.reports,busy:ctx.work.busy,pending:ctx.work.pending,message:'Loading open PRs…',loading:false,updated:'—',
    get live(){return ctx.work.live;},set live(value){ctx.work.live=value;}};
  ctx.s=s;
  const single=Boolean(ctx.embed&&!ctx.embed.list);
  ctx.single=single;
  ctx.wanted=null;
  const activeJobs=()=>[...ctx.s.busy].map(([key,job])=>[job.provider??key,job]);
  ctx.activeJobs=activeJobs;
  const inUse=provider=>ctx.activeJobs().some(([owner])=>owner===provider);
  ctx.inUse=inUse;
  // An agent has separate slots for reviews and for development, see agent-capacity.mjs.
  const agentJobs=provider=>[...(ctx.embed?.agentJobs?.(provider)||[]),
    ...ctx.activeJobs().filter(([owner])=>owner===provider).map(([,job])=>({on:'pr',number:job.number,work:job.role,bucket:job.bucket}))];
  ctx.agentJobs=agentJobs;
  const occupied=(provider,bucket='development')=>!freeSlots(ctx.agentJobs(provider),bucket);
  ctx.occupied=occupied;
  // Jobs of one agent side by side, so the agent alone does not name one.
  function begin(provider,job){
    const key=provider+' '+job.role+' '+(job.number||'');
    job.provider=provider;ctx.s.busy.set(key,job);
    return ()=>ctx.s.busy.delete(key);
  }
  ctx.begin=begin;
  const jobs=pr=>ctx.activeJobs().filter(([,job])=>job.number===pr.number);
  ctx.jobs=jobs;
  const hasJob=(pr,role)=>ctx.jobs(pr).some(([,job])=>job.role===role);
  ctx.hasJob=hasJob;
  const pending=pr=>pr.legacyPending||copilotRequested(pr)||ctx.s.pending.has(ctx.revision(pr));
  ctx.pending=pending;
  const locked=(pr,role)=>ctx.hasJob(pr,role)||(role==='review'&&ctx.pending(pr));
  ctx.locked=locked;
  const selected=()=>ctx.s.prs[ctx.s.index];
  ctx.selected=selected;
  const show=text=>{ctx.s.message=clean(text).replaceAll('\n',' ');ctx.paint();};
  ctx.show=show;
  // The list of the agents, which is about no PR: a change in the selected one leaves it open.
  const panel=()=>ctx.s.menus.find(menu=>menu.panel)?.panel;
  ctx.panel=panel;
  const closeMenu=()=>{if(ctx.panel())return;ctx.s.menus=[];ctx.s.column=ctx.s.row=0;};
  ctx.closeMenu=closeMenu;
  // z moves the arrows from the list into the details below, and back.
  // The flow opens below the list, and f gives it the place of the list. Every
  // other view takes that place at once.
  const listed=()=>!ctx.panel()?.full&&(!ctx.s.overlay||Boolean(ctx.s.overlay.flow&&!ctx.s.overlay.full));
  ctx.listed=listed;
  // The flow and the shared jobs only change what is above the menu, as in the issues.
  const kept=overlay=>Boolean(overlay?.flow||overlay?.jobs);
  ctx.kept=kept;
  const covered=()=>Boolean(ctx.s.overlay&&!ctx.kept(ctx.s.overlay));
  ctx.covered=covered;
  const under=()=>ctx.kept(ctx.s.overlay)?ctx.s.overlay:ctx.s.overlay?.from||null;
  ctx.under=under;
  const reading=()=>ctx.s.reading&&ctx.listed()&&!ctx.s.menus.length;
  ctx.reading=reading;
  ctx.invoking=undefined;ctx.commands=0;
  const running=()=>Boolean(ctx.commands||ctx.s.busy.size||ctx.embed?.header?.().jobs.length||ctx.s.prs.some(pr=>ctx.embed?.issueWork?.(pr))||ctx.s.loading||ctx.s.approval?.running?.()||ctx.s.live?.starting);
  ctx.running=running;
  const push=(title,items,extra)=>{if(ctx.s.overlay?.review)ctx.s.overlay=null;ctx.s.menus.push({title,items,parent:ctx.invoking?.title||title,...extra});ctx.s.column=ctx.s.row=0;ctx.paint();};
  ctx.push=push;
  // A question that Enter answers with Back.
  const ask=(title,label,run,parent=label)=>{ctx.s.message='';ctx.push(title,[ctx.pick('Esc','Back',ctx.back),ctx.pick('y',label,run)],{ask:title,parent});};
  ctx.ask=ask;
  const back=()=>{
    if(ctx.s.overlay?.live&&ctx.s.live){ctx.stopLive();return;}
    if(ctx.single&&ctx.s.overlay?.review)return ctx.embed.close();
    if(ctx.fileView()?.reading)return ctx.readDiff(false);
    if(ctx.reading()&&!ctx.s.overlay){ctx.s.reading=false;ctx.s.message='';ctx.paint();return;}
    if(ctx.s.overlay&&!(ctx.kept(ctx.s.overlay)&&ctx.s.menus.length)){ctx.s.reading=false;ctx.s.overlay=ctx.s.overlay.from||null;ctx.s.column=ctx.s.row=ctx.s.scroll=0;}
    else if(ctx.s.menus.length){if(ctx.fileView())ctx.s.scroll=0;ctx.s.menus.pop();ctx.s.column=ctx.s.row=0;}
    else if(ctx.embed?.list)return ctx.embed.close();
    ctx.s.message='';ctx.paint();
  };
  ctx.back=back;
  const modal=(title,text,task,actions=[])=>{ctx.s.overlay={title,text,task,actions,from:ctx.under()};ctx.s.column=ctx.s.row=ctx.s.scroll=0;ctx.paint();};
  ctx.modal=modal;
  const fail=err=>ctx.show('Error · '+diagnostic(err.message));
  ctx.fail=fail;
  const logErrors=new Map(),history=new Map();
  ctx.logErrors=logErrors;ctx.history=history;
  function record(pr,provider,role,message){
    ctx.history.delete(pr.number);
    try{ctx.log?.record(pr,provider,role,message);}
    catch(err){ctx.logErrors.set(pr.number,'Log write failed · '+diagnostic(err.message));}
  }
  ctx.record=record;
  // Log and linked issue records, reread after each refresh or new event.
  function historyOf(pr){
    if(!ctx.history.has(pr.number)){
      let events=[];
      try{events=ctx.log?.read?.(pr.number)||[];}catch{}
      const issues=(pr.closingIssuesReferences||[]).flatMap(ref=>{
        try{return [{...workflow(ctx.repo,ref.number).read(),number:ref.number}];}catch{return [];}
      });
      ctx.history.set(pr.number,{log:events,issues});
    }
    return ctx.history.get(pr.number);
  }
  ctx.historyOf=historyOf;
  // The Issues console runs the independent reviews of its issues itself.
  const working=pr=>{
    const review=ctx.embed?.issueWork?.(pr);
    return review?.kind==='review'&&review.pull===pr.number?[...ctx.jobs(pr),[review.provider,{role:'review',phase:'Independent review',started:review.started}]]:ctx.jobs(pr);
  };
  ctx.working=working;
  const stepsFor=(pr,state=workflow(repo,pr.number,true).read())=>prSteps({pr,state,...ctx.historyOf(pr),
    reports:ctx.s.reports.get(ctx.revision(pr)),jobs:ctx.working(pr),pipeline:ctx.pipelines.get(pr.number),release:isReleasePr(pr)?ctx.correction(pr):null});
  ctx.stepsFor=stepsFor;
  const flowTitle=pr=>'Flow #'+pr.number+' · '+clean(pr.title).replaceAll('\n',' ');
  ctx.flowTitle=flowTitle;
  const states={},requests={};
  ctx.states=states;ctx.requests=requests;
  async function check(provider){
    const id=ctx.requests[provider]=Symbol();
    let state;
    try{state=await ctx.status(provider);}
    catch{state={agent:'unknown',proxy:'unknown'};}
    if(id===ctx.requests[provider])ctx.states[provider]=state;
    ctx.paint();
  }
  ctx.check=check;
  const stats=resourceStats([],ctx.usage,ctx.paint);
  ctx.stats=stats;
  const metrics=ctx.stats.metrics;
  ctx.metrics=metrics;
  function sample(){
    const extra=[];
    if(ctx.s.overlay?.task)for(const [provider,job] of ctx.jobs(ctx.s.overlay.task)){
      if(local.includes(provider))extra.push(job.worker||container(provider));
    }
    return ctx.stats.sample(extra);
  }
  ctx.sample=sample;
  const poll=async()=>{await Promise.all(local.map(ctx.check));await ctx.sample();};
  ctx.poll=poll;
  function reconcile(pr){
    if(!ctx.s.pending.has(ctx.revision(pr)))return;
    if(copilotRequested(pr)||pr.reviews.some(x=>x.commit?.oid===pr.headRefOid&&
       ['copilot','copilot-pull-request-reviewer'].includes(login(x.author))))ctx.s.pending.delete(ctx.revision(pr));
  }
  ctx.reconcile=reconcile;
  ctx.seq=0;
  // Polling keeps the current details on screen and repaints only real changes.
  async function details(){
    const request=++ctx.seq,pr=ctx.selected();
    if(ctx.s.details?.number!==pr?.number)ctx.s.details=null;
    if(!pr)return;
    const fresh=await ctx.git.view(pr.number);
    if(request!==ctx.seq||ctx.selected()?.number!==pr.number)return;
    if(!sameRevision(pr,fresh)||ctx.pending(pr)!==ctx.pending(fresh))ctx.closeMenu();
    ctx.reconcile(fresh);
    const changed=JSON.stringify(ctx.s.details)!==JSON.stringify(fresh);
    ctx.s.prs[ctx.s.index]=fresh;
    if(changed){ctx.s.details=fresh;ctx.paint();}
  }
  ctx.details=details;
  async function refresh(){
    if(ctx.s.loading)return;
    ctx.s.loading=true;ctx.paint();
    try{
      const prs=await ctx.git.list(),old=ctx.selected();
      // A PR that left the list may be merged. Also runs once at startup.
      const left=!ctx.s.updated||ctx.s.prs.some(pr=>!prs.some(now=>now.number===pr.number));
      prs.forEach(ctx.reconcile);ctx.s.prs=prs;ctx.history.clear();
      if (!prs.length || !old) ctx.s.column=ctx.s.row=0;
      if(!prs.some(x=>x.number===old?.number))ctx.s.reading=false;
      ctx.s.index=Math.max(0,prs.findIndex(x=>x.number===(ctx.wanted??old?.number)));ctx.wanted=null;
      if(old&&(!ctx.selected()||!sameRevision(old,ctx.selected())||ctx.pending(old)!==ctx.pending(ctx.selected()))){ctx.closeMenu();ctx.s.scroll=0;}
      ctx.s.updated=new Date().toLocaleTimeString();
      if(ctx.s.message==='Loading open PRs…')ctx.s.message='';
      if(left)void ctx.cleanMerged?.().then(text=>{if(text)ctx.show(text);}).catch(()=>{});
      await ctx.details();
      if(ctx.s.overlay?.review)void ctx.loadFeedback(ctx.selected()||ctx.s.overlay.review);
    }catch(err){ctx.fail(err);}
    finally{ctx.s.loading=false;ctx.paint();}
  }
  ctx.refresh=refresh;
  ctx.settled=undefined;
  // settle: the wheel passes over many PRs, so only the one it stops on is read.
  function move(delta,settle=false){
    const view=ctx.fileView();
    if(!ctx.listed()||view?.reading||ctx.reading()&&!settle){ctx.s.scroll=Math.max(0,ctx.s.scroll+delta);ctx.paint();return;}
    if(view){
      const index=Math.min(view.paths.length-1,Math.max(0,view.index+delta));
      if(index>=0&&index!==view.index)return ctx.selectFile(view,index);
      return;
    }
    if(ctx.s.menus.length)return;
    const before=ctx.s.index;
    ctx.s.index=Math.max(0,Math.min(ctx.s.prs.length-1,ctx.s.index+delta));
    if(settle&&ctx.s.index===before)return;
    ctx.s.row=ctx.s.column=ctx.s.scroll=0;ctx.s.reading=false;ctx.s.message='';clearTimeout(ctx.settled);
    if(settle){ctx.seq++;ctx.s.details=null;ctx.settled=setTimeout(()=>ctx.details().catch(ctx.fail),150);}
    else ctx.details().catch(ctx.fail);
    ctx.paint();
  }
  ctx.move=move;
  async function checkedDiff(pr,format=clean){
    const diff=await ctx.git.diff(pr);
    const fresh=await ctx.git.view(pr.number);
    if(!sameRevision(pr,fresh))throw Error('PR changed while fetching the diff. Refresh first.');
    return format(diff);
  }
  ctx.checkedDiff=checkedDiff;
  function save(pr,role,entry){
    const id=ctx.revision(pr);
    ctx.s.reports.set(id,{...ctx.s.reports.get(id),[role]:entry});
  }
  ctx.save=save;
  // Push pipeline for a reviewed local update: privacy and security checks, isolated
  // tests, then push and comment. Each step shows its status and current
  // activity. A problem halts the flow at that step with the reason.
  // The latest pipeline per PR. A new update replaces the previous run and its log.
  const pipelines=ctx.work.pipelines;
  ctx.pipelines=pipelines;
  function key(k){
    // Fast key repeat can deliver several arrows at once.
    if(/^(?:\x1b\[[AB]){2,}$/.test(k)){for(const arrow of k.match(/\x1b\[[AB]/g))key(arrow);return;}
    if(k==='\x03')return ctx.quit();
    if(!holding(ctx.s.busy).size)ctx.work.leaving=false;
    ctx.home();
    if(ctx.s.approval){
      try{
        const result=ctx.s.approval.key(k);
        if(result){
          const {provider,pr,saved}=ctx.s.approval;ctx.s.approval=null;
          if(saved){if(result==='saved')return Promise.resolve(saved()).catch(ctx.fail);ctx.paint();return;}
          if(result==='saved'){ctx.s.overlay=null;return Promise.resolve(ctx.resumeDecision(pr)).catch(ctx.fail);}
          if(result==='discuss'){ctx.s.overlay=null;return Promise.resolve(ctx.fixInDiscussion(pr,workflow(ctx.repo,pr.number,true).read().provider)).catch(ctx.fail);}
        }
      }catch(e){ctx.s.approval=null;ctx.show(e.message);}
      ctx.paint();return;
    }
    if(k==='U'&&ctx.selected()){
      if(ctx.openHeld(ctx.selected()))return;
      try{if(workflow(ctx.repo,ctx.selected().number,true).read().decision)return Promise.resolve(ctx.resumeDecision(ctx.selected())).catch(ctx.fail);if(!ctx.openRequest(ctx.selected())){const waits=ctx.embed?.decision?.(ctx.selected());if(waits)return waits.action();ctx.show('No undecided request.');}}catch(e){ctx.show(e.message);}
      return;
    }
    if(ctx.panel()&&!ctx.covered()){
      const top=ctx.s.menus.at(-1);
      if(top.panel&&agentsKey(top.panel,k,ctx.agentList(),{open:ctx.controls,close:ctx.back})){ctx.s.message='';if(k==='a')ctx.s.scroll=0;return ctx.paint();}
      if(['\x1b[A','\x1b[B','j','k'].includes(k))return;
    }
    if(k==='f'&&ctx.s.overlay?.flow&&ctx.listed()&&!ctx.s.menus.length){ctx.s.overlay.full=true;ctx.s.reading=false;ctx.paint();return;}
    if(k==='\x1b'||k==='f'&&ctx.s.overlay?.flow&&!ctx.s.menus.length)return ctx.back();
    if(k==='\x1b[5~'||k==='\x1b[6~'||(k===' '&&(!ctx.listed()||ctx.fileView()||ctx.reading()))){ctx.s.scroll=Math.max(0,ctx.s.scroll+(k==='\x1b[5~'?-1:1)*Math.max(1,(ctx.s.page||7)-1));ctx.paint();return;}
    if((ctx.s.overlay||ctx.fileView()||ctx.reading())&&['\x1b[H','\x1b[F'].includes(k)){ctx.s.scroll=k==='\x1b[H'?0:Infinity;ctx.paint();return;}
    if(k==='z'&&ctx.listed()&&!ctx.s.menus.length&&ctx.selected()){ctx.s.reading=!ctx.s.reading;ctx.s.message='';ctx.paint();return;}
    if(k==='\x1b[A'||k==='k')return ctx.move(-1);
    if(k==='\x1b[B'||k==='j')return ctx.move(1);
    if(k==='\t'&&ctx.fileView()&&ctx.fileView().paths.length)return ctx.readDiff(!ctx.fileView().reading);
    const rows=ctx.menu();
    if(!ctx.covered()&&!ctx.s.menus.length&&k==='v'&&ctx.selected()&&!rows.flat().some(x=>x.key==='v')){
      const pr=ctx.selected(),assigned=route(pr,'reviewer');
      return ctx.show(assigned.length>1?'Resolve duplicate reviewer labels with Labels first.':
        ctx.locked(pr,'review')?'Review already running or requested. Press O for activity.':
        block(pr,'review',assigned[0]||local[0])||'Reviewer unavailable.');
    }
    if(k==='\t'||k==='\x1b[Z'){ctx.s.row=(ctx.s.row+(k==='\t'?1:rows.length-1))%rows.length;ctx.s.column=0;ctx.paint();return;}
    if(/^[1234]$/.test(k)&&ctx.embed?.move&&!ctx.covered()&&!ctx.s.menus.length)return ctx.embed.move(k);
    if(k==='J'&&ctx.embed?.header&&!ctx.covered()&&!ctx.s.menus.length&&!ctx.fileView())return ctx.showJobs();
    if(k==='g'&&!ctx.single&&!rows.flat().some(item=>item.key==='g'))return ctx.embed?.jump?ctx.embed.jump():ctx.jump();
    const row=rows[ctx.s.row]||rows[0];
    if(k==='\x1b[D'||k==='\x1b[C'){ctx.s.column=(ctx.s.column+(k==='\x1b[D'?row.length-1:1))%row.length;ctx.paint();return;}
    const item=k==='\r'?row[ctx.s.column]:rows.flat().find(item=>(item.key??item.shortcut)===k);
    if(item)try{
      if(ctx.off(item))return ctx.show(item.reason);
      ctx.invoking=item;
      const result=item.action();
      if(!result?.then)return Promise.resolve(result);
      ctx.commands++;ctx.paint();
      return Promise.resolve(result).catch(ctx.fail).finally(()=>{ctx.commands--;ctx.paint();});
    }catch(err){ctx.fail(err);}
    finally{ctx.invoking=null;}
  }
  ctx.key=key;
  // The wheel moves along the PR list when the pointer is on it. Elsewhere it
  // scrolls the open view, also while the arrows choose a file.
  function wheel(lines,row){
    if(ctx.s.approval)ctx.s.approval.wheel(lines);
    else if(ctx.listed()&&!ctx.s.menus.length&&row<=ctx.s.paneTop)return ctx.move(wheelRows(lines),true);
    else ctx.s.scroll=Math.max(0,ctx.s.scroll+lines);
    ctx.paint();
  }
  ctx.wheel=wheel;
  // What the status file needs to know about each PR, with what only this process has.
  const about=pr=>{
    const role=ctx.heldRole(pr);
    return {running:ctx.jobs(pr).length>0,heldReview:role&&ctx.postId(pr,role),reports:ctx.s.reports.get(ctx.revision(pr)),tested:testRun({pr,log:ctx.historyOf(pr).log,reports:ctx.s.reports.get(ctx.revision(pr))})};
  };
  ctx.about=about;
  const progress=()=>ctx.s.prs.map(pr=>{
    const state=workflow(ctx.repo,pr.number,true).read();
    return {pr,state,steps:ctx.stepsFor(pr,state),issue:issueOf(pr),...ctx.about(pr)};
  });
  ctx.progress=progress;
  // Runs an action of Duet and leaves on screen what you were looking at.
  function apart(run){
    const {overlay,menus,row,column,scroll}=ctx.s,result=run();
    Object.assign(ctx.s,{overlay,menus,row,column,scroll});ctx.paint();
    return result;
  }
  ctx.apart=apart;
  // What each agent does on pull requests, for the status and for refusals.
  const agents=()=>local.map(agent=>({agent,jobs:ctx.agentJobs(agent)}));
  ctx.agents=agents;
  const heldBy=(provider,role)=>ctx.occupied(provider,bucketOf({role}))&&busyText(provider,bucketOf({role}),ctx.agentJobs(provider));
  ctx.heldBy=heldBy;
  // What Duet can ask for on this PR: the same work and conditions as the keys.
  function remote(pr){
    if(ctx.embed?.busy?.(pr)||pr.state!=='OPEN')return [];
    const give=item=>offer(ctx.repo,{on:'pr',number:pr.number,state:ctx.revision(pr),said:()=>ctx.s.message,...item,run:()=>ctx.apart(item.run)});
    const state=workflow(ctx.repo,pr.number,true).read(),{pending:request,proposal:p}=state,idle=!ctx.jobs(pr).length;
    const asked=list=>list.map(item=>({...item,run:item.run&&(()=>ctx.apart(item.run)),said:()=>ctx.s.message}));
    const role=ctx.heldRole(pr);
    if(!idle)return [];
    if(role)return asked(decisions(ctx.repo,{on:'pr',number:pr.number,store:ctx.posts.store(ctx.postId(pr,role)),posts:true,
      saved:()=>ctx.publish(pr,role,ctx.s.reports.get(ctx.revision(pr))[role],()=>ctx.posts.resume(ctx.postId(pr,role)))}));
    // Work of an edit discussion continues in the terminal.
    if(request?.origin==='edit')return [];
    const talks=['proposal','sync'].includes(request?.origin),wait=request&&state.provider&&ctx.heldBy(state.provider);
    const stay=list=>wait?list.map(({run,...item})=>item.line?{...item,blocked:wait}:item):list;
    if(request&&!state.decision)return stay(asked(decisions(ctx.repo,{on:'pr',number:pr.number,store:workflow(ctx.repo,pr.number,true),reject:!talks,
      // Part of a request can be rejected. The rest of that work needs a discussion.
      saved:()=>talks&&request.kind!=='diverged'&&!approved(workflow(ctx.repo,pr.number,true).read())?ctx.show('Decision saved for #'+pr.number+'. Continue in the console with U.'):ctx.resumeDecision(pr)})));
    if(request)return !talks||approved(state)||state.decision?.choice&&state.decision.choice!=='discuss'?stay([give({action:'continue',run:()=>ctx.resumeDecision(pr)})]):[];
    const list=[],waits=awaitingUpdate(pr,p)&&(!p.expected||p.expected===pr.headRefOid);
    if(waits)for(const [action,run] of [['push',()=>ctx.runPipeline(pr,p,STEPS.map(step=>step.id))],['check-privacy',()=>ctx.runPipeline(pr,p,['privacy'])],['check-security',()=>ctx.checkSecurity(pr,p)]])
      list.push(give({action,state:p.sha,blocked:ctx.heldBy(p.provider),run}));
    if(ctx.canFixConflicts(pr,state))for(const provider of local.filter(provider=>!awaitingUpdate(pr,p)||provider===p.provider))
      for(const push of [true,false])list.push(give({action:'conflicts',agent:provider,push,blocked:ctx.heldBy(provider),run:()=>ctx.runPipeline(pr,{provider,branch:pr.headRefName,expected:pr.headRefOid,base:pr.baseRefOid},['sync',...CHECKS,...(push?['push']:[])])}));
    if(ctx.rework&&!awaitingUpdate(pr,p)&&!ctx.pending(pr)&&!pr.isDraft&&!pr.isCrossRepository&&ctx.canSendBack(pr))
      for(const provider of local)list.push(give({action:'send-back',agent:provider,blocked:ctx.heldBy(provider),run:()=>ctx.fix(pr,provider)}));
    for(const role of ['review','test']){
      const chosen=route(pr,roleKey(role));
      if(ctx.locked(pr,role)||chosen.length>1||role==='review'&&ctx.single)continue;
      const elsewhere=role==='review'&&ctx.embed?.reviewRequest(pr)&&'Ask for this review on issue '+issueOf(pr)+', not on the PR';
      // Copilot reviews the PR on GitHub, so its issue has no part in it.
      for(const provider of role==='review'&&chosen.length?chosen:assignments[roleKey(role)])
        if(!block(pr,role,provider))list.push(give({action:role,agent:provider,blocked:provider!=='copilot'&&elsewhere||ctx.heldBy(provider,role),run:()=>ctx.dispatch(pr,role,provider)}));
    }
    const report=ctx.s.reports.get(ctx.revision(pr))?.test;
    if(report?.complete&&!report.published&&!report.posting)list.push(give({action:'post-report',role:'test',state:[ctx.revision(pr),report.text],run:()=>ctx.publish(pr,'test',report)}));
    return list;
  }
  ctx.remote=remote;
  // The shared containers, from the state that the console polls.
  function remoteContainers(){
    return local.filter(provider=>ctx.manage&&ctx.states[provider]&&!ctx.inUse(provider)&&!ctx.states[provider].operation).flatMap(provider=>{
      const {agent,proxy}=ctx.states[provider],up=agent==='running',some=up||proxy==='running';
      return [...(up&&proxy==='running'?[]:['start']),...(some?['stop','restart']:[])]
        .map(action=>offer(ctx.repo,{action:'containers-'+action,agent:provider,said:()=>ctx.s.message,run:()=>ctx.apart(()=>ctx.operate(provider,action))}));
    });
  }
  ctx.remoteContainers=remoteContainers;
  const remoteAll=()=>[offer(ctx.repo,{action:'refresh',said:()=>ctx.s.message,run:()=>Promise.all([ctx.refresh(),ctx.status&&ctx.poll()])}),
    offer(ctx.repo,{action:'test-button',said:()=>ctx.s.message,run:()=>ctx.show('The confirmation button works.')}),...ctx.remoteContainers(),...ctx.s.prs.flatMap(ctx.remote)];
  ctx.remoteAll=remoteAll;
  // Selects a PR, now or once the list has it.
  function focus(number){
    const index=ctx.s.prs.findIndex(pr=>pr.number===number);
    if(index<0){ctx.wanted=number;return;}
    if(index!==ctx.s.index){ctx.s.index=index;ctx.s.reading=false;ctx.s.row=ctx.s.column=ctx.s.scroll=0;ctx.details().catch(ctx.fail);}
  }
  ctx.focus=focus;
  // Shows a PR in the list, without the views open over it.
  function reveal(number){
    ctx.s.overlay=null;ctx.closeMenu();ctx.s.scroll=0;ctx.s.message='';
    ctx.focus(number);ctx.paint();
  }
  ctx.reveal=reveal;
  function jump(){
    const job=nextJob(pullJobs(ctx.s.busy),{on:'pr',number:ctx.selected()?.number});
    return job?ctx.reveal(job.number):ctx.show('No PR work is running.');
  }
  ctx.jump=jump;
  attachView(ctx);
  attachActions(ctx);
  attachWork(ctx);
  attachTalk(ctx);
  return {resume: ctx.resume,sendTested: ctx.sendTested,reviewLabeled: ctx.reviewLabeled,conflictMenu: ctx.conflictMenu,remote: ctx.remote,remoteAll: ctx.remoteAll,agents: ctx.agents,reveal: ctx.reveal,s: ctx.s,key: ctx.key,wheel: ctx.wheel,render: ctx.render,refresh: ctx.refresh,dispatch: ctx.dispatch,poll: ctx.poll,sample: ctx.sample,running: ctx.running,progress: ctx.progress,about: ctx.about,focus: ctx.focus};
}

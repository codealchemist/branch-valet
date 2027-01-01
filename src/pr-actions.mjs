// Menus and choices of the PR console.
import {approved, pendingLabel} from './approvals.mjs';
import {imageSource, isImage} from './clean-image.mjs';
import {capturesOf, removeCaptures} from './captures.mjs';
import {openPage} from './usage-page.mjs';
import {reviewMarkdown} from './pr-review.mjs';
import {workflow} from './workflow.mjs';
import {flowSummary} from './flow.mjs';
import {diffText} from './diff-view.mjs';
import {awaitingUpdate, compactSteps} from './pr-flow.mjs';
import {agentMenu, powerQuestion} from './dashboard.mjs';
import {chooseStandardModel} from './local-models.mjs';
import {adapters,githubAgents} from './agent-adapters.mjs';
import {agentsMenu, readingOf} from './agents-view.mjs';
import {usesAgent} from './settings.mjs';
import {listsModels} from './account-models.mjs';
import {modelLines} from './agent-models.mjs';
import {chosen as local, providerName, copilotRequested, offered as assignments, roleKey, block, clean, names, privacyPassed, reviewState, needsAuthor, needsChanges, requested, route, sameRevision, testResult, REQUEST} from './pr-model.mjs';
import {diagnostic} from './pr-log.mjs';
import {issuesOf, roundsText} from './issue-prs.mjs';
import {container, withoutStages} from './pr-runtime.mjs';
import {bucketOf, busyText} from './agent-capacity.mjs';
import {STEPS} from './push-pipeline.mjs';
import {isReleasePr} from './release-plan.mjs';
import {pullType} from './change-types.mjs';
import {createTypes} from './type-agent.mjs';

export function attachActions(ctx){
  function showFlow(pr){
    if(ctx.s.overlay?.flow)return ctx.key('f');
    ctx.s.reading=false;ctx.s.overlay=null;
    ctx.modal(ctx.flowTitle(pr),'');
    ctx.s.overlay.flow=pr;
    ctx.paint();
  }
  ctx.showFlow=showFlow;
  // The PR's next steps, available without leaving its review.
  function reviewSteps(overlay,keys){
    const pr=ctx.s.prs.find(item=>item.number===overlay.review.number);
    if(!pr)return [];
    return ctx.prActions(pr).filter(item=>keys.includes(item.key)).map(item=>({...item,action:()=>{
      ctx.s.overlay=null;
      const result=item.action();
      if(!ctx.s.overlay&&!ctx.s.menus.length&&!ctx.s.approval)ctx.s.overlay=overlay;
      const link=()=>{if(ctx.s.overlay&&ctx.s.overlay!==overlay&&['d','L','V'].includes(item.key))ctx.s.overlay.from=overlay;};
      link();
      return result?.then?result.then(link):result;
    }}));
  }
  ctx.reviewSteps=reviewSteps;
  // Reviews and comments of a PR, with everything that can follow from them.
  const feedback=new Map();
  ctx.feedback=feedback;
  async function loadFeedback(pr){
    let entry;
    try{entry=await ctx.git.discussion(pr,{outside:true});}catch(err){entry={error:diagnostic(err.message)};}
    ctx.feedback.set(pr.number,entry);ctx.paint();
  }
  ctx.loadFeedback=loadFeedback;
  const reviewText=pr=>reviewMarkdown(pr,ctx.feedback.get(pr.number)||null);
  ctx.reviewText=reviewText;
  function openReview(pr){
    ctx.s.overlay={title:'Review · #'+pr.number+' '+clean(pr.title).replaceAll('\n',' '),review:pr};
    if(!ctx.feedback.has(pr.number)){ctx.feedback.set(pr.number,null);void ctx.loadFeedback(pr);}
  }
  ctx.openReview=openReview;
  function showReview(pr){
    ctx.feedback.delete(pr.number);ctx.openReview(pr);
    ctx.s.column=ctx.s.row=ctx.s.scroll=0;ctx.paint();
  }
  ctx.showReview=showReview;
  // Inside the Issues console the review is what remains when nothing else is open.
  function home(){
    if(ctx.s.approval?.over?.())ctx.s.approval=null;
    if(ctx.single&&!ctx.s.overlay&&!ctx.s.menus.length&&!ctx.s.approval&&ctx.selected())ctx.openReview(ctx.selected());
    // Below the list, the flow is the one of the selected PR.
    if(ctx.s.overlay?.flow&&ctx.listed()&&ctx.selected()&&ctx.selected().number!==ctx.s.overlay.flow.number)
      Object.assign(ctx.s.overlay,{flow:ctx.selected(),title:ctx.flowTitle(ctx.selected())});
  }
  ctx.home=home;
  // Finished checks take one line while requested changes are addressed.
  function stepsButton(overlay){
    const pr=ctx.s.prs.find(item=>item.number===overlay.flow.number)||overlay.flow,steps=ctx.stepsFor(pr);
    return compactSteps(steps)===steps?[]:[{...ctx.pick('E',ctx.s.allSteps?'Fewer steps':'All steps',()=>{ctx.s.allSteps=!ctx.s.allSteps;ctx.s.scroll=0;ctx.paint();}),active:Boolean(ctx.s.allSteps)}];
  }
  ctx.stepsButton=stepsButton;
  function reviewActions(overlay){
    const pr=ctx.s.prs.find(item=>item.number===overlay.review.number)||overlay.review;
    return [...ctx.reviewSteps(overlay,ctx.single?'UuDxvdL':'UuDRxvdL'),
      ctx.pick('o','Sublime',async()=>ctx.show(await ctx.openText('pr-'+pr.number+'-review',ctx.reviewText(pr),'.md'))),
      ctx.pick('g','Open on GitHub',()=>ctx.open(pr))];
  }
  ctx.reviewActions=reviewActions;
  function logs(pr){
    const events=ctx.log.read(pr.number);
    if(ctx.logErrors.has(pr.number))events.unshift(ctx.logErrors.get(pr.number));
    const from=ctx.under();
    ctx.modal('Logs #'+pr.number+' · newest first',events.join('\n\n')||'No recorded events for this PR.');
    Object.assign(ctx.s.overlay,{from,reload:()=>logs(pr)});
  }
  ctx.logs=logs;
  function statsOptions(){
    return ctx.stats.options().map(item=>ctx.pick(item.key,item.title,()=>{
      item.toggle();
      ctx.s.menus.at(-1).items=statsOptions();
      ctx.paint();return ctx.sample();
    }));
  }
  ctx.statsOptions=statsOptions;
  const changes={start:'starting','force-start':'starting',stop:'stopping','force-stop':'stopping',restart:'restarting','force-restart':'restarting'};
  ctx.changes=changes;
  // The state of an agent, with what this console or the Issues console is doing to it.
  function stateOf(provider){
    const role=ctx.activeJobs().find(([owner,job])=>owner===provider&&ctx.changes[job.role])?.[1].role,state=ctx.embed?.agent?.(provider).state||ctx.states[provider];
    return role&&!state?.operation?{...state,operation:ctx.changes[role]}:state;
  }
  ctx.stateOf=stateOf;
  // The agents as the line and the list show them, see agents-view.mjs. The Issues console
  // knows more of them than this one.
  function agentList(){
    if(!ctx.manage)return [];
    if(ctx.embed?.agents)return ctx.embed.agents().map(agent=>agent.github?agent:{...agent,state:ctx.stateOf(agent.id),working:agent.working||ctx.inUse(agent.id)});
    const reviews=ctx.s.prs.filter(copilotRequested).map(pr=>'PR #'+pr.number+' · review');
    return [...local.map(id=>{
      const {state,auth,working}=ctx.agentFacts(id);
      return {id,name:providerName(id),state,auth,working,usage:readingOf(id),models:modelLines(id),lists:listsModels(id),
        tasks:ctx.activeJobs().filter(([owner,job])=>owner===id&&job.number).map(([,job])=>'PR #'+job.number+' · '+(job.model?job.model+' · ':'')+(job.phase||job.role)+' · '+ctx.elapsed(job))};
    }),...githubAgents.filter(id=>usesAgent(id)).map(id=>({id,name:providerName(id),github:true,working:reviews.length>0,tasks:reviews,usage:readingOf(id)}))];
  }
  ctx.agentList=agentList;
  ctx.agentAt=0;
  function openAgents(){
    const view={at:ctx.agentAt,full:false};
    ctx.s.reading=false;ctx.s.message='';ctx.s.scroll=0;
    ctx.push('Agents',[],{parent:'Agents',panel:view,rows:()=>{const list=agentsMenu(ctx.agentList(),view,{open:ctx.controls,full:()=>ctx.key('a')});ctx.agentAt=view.at;return [list,[]];}});
  }
  ctx.openAgents=openAgents;
  async function operate(provider,action){
    if(action==='model')return ctx.inTerminal(async()=>ctx.show(await chooseStandardModel(provider)));
    if(action==='details'||action==='activity'){
      const choices=action==='details'&&adapters.get(provider)?.localModels?[ctx.pick('m','Default model',()=>operate(provider,'model'))]:[];
      return ctx.modal(providerName(provider)+' '+action,await ctx.manage(provider,action),null,choices);
    }
    if(ctx.inUse(provider))throw Error(provider+' is busy.');
    const end=ctx.begin(provider,{role:action});
    ctx.show(provider+' · '+action+'…');
    try{
      const said=await ctx.manage(provider,action);
      ctx.show(action==='account'?said:provider+' · '+action+' finished');
    }catch(error){
      // Only leftover processes are in the way, not a task.
      // Or the container of another repository has work that is nowhere else.
      if(error.code===4)return ctx.ask(clean(withoutStages(error.stderr))+'. Destroy it anyway?','Destroy it and start clean',()=>{ctx.back();return operate(provider,'force-start');});
      if(!['stop','restart'].includes(action)||error.code!==3)throw error;
      ctx.ask(clean(error.stderr).trim()+'. '+providerName(action)+' anyway?','Force '+action,()=>{ctx.back();return operate(provider,'force-'+action);});
    }finally{
      await ctx.check(provider);
      end();ctx.paint();
    }
  }
  ctx.operate=operate;
  function agentFacts(provider){
    const more=ctx.embed?.agent?.(provider),state=ctx.stateOf(provider);
    return {localModels:Boolean(adapters.get(provider)?.localModels),state,auth:more?more.auth:state?.auth,changing:Boolean(state?.operation||more?.changing),working:ctx.inUse(provider)||Boolean(more?.working),output:more?more.output:state?.agent==='running'};
  }
  ctx.agentFacts=agentFacts;
  function controls(provider){
    const name=providerName(provider),title=name+' containers';
    // One menu of an agent at a time, over whatever was open.
    const before=ctx.s.menus.findIndex(menu=>menu.agent);
    if(before>=0)ctx.s.menus.length=before;
    ctx.push(title,[],{parent:title,agent:provider,rows:()=>agentMenu(name,ctx.agentFacts(provider),action=>
      ['stop','restart','signout'].includes(action)?ctx.ask(powerQuestion(name,action),action==='signout'?'Sign out':providerName(action)+' containers',()=>{ctx.back();return ctx.operate(provider,action);}):ctx.operate(provider,action))});
    return ctx.check(provider);
  }
  ctx.controls=controls;
  const canAskCopilot=pr=>!ctx.embed?.busy?.(pr)&&!ctx.locked(pr,'review')&&!ctx.hasJob(pr,'fix')&&route(pr,'reviewer').length<=1&&!block(pr,'review','copilot');
  ctx.canAskCopilot=canAskCopilot;
  const reviewBusyMessage='Review already running or requested. Press O for activity.';
  ctx.reviewBusyMessage=reviewBusyMessage;
  function reviewButton(pr,title,action){
    // Reviews of an issue's PR belong to the Issues console, which also moves its labels.
    const request=ctx.embed?.reviewRequest(pr);
    // Copilot reviews on GitHub, without the issue's agents and labels.
    if(!ctx.single&&request&&ctx.canAskCopilot(pr)){
      const ask=()=>{const now=ctx.embed.reviewRequest(pr);return !now||now.reason?ctx.show(now?.reason||'The issue is not in review.'):now.action();};
      const choice=(provider,run)=>ctx.pick(String(assignments.reviewer.indexOf(provider)+1),providerName(provider),()=>{ctx.closeMenu();return run();});
      return ctx.pick('v',request.title.split(' · ')[0],()=>{
        ctx.s.overlay=ctx.under();
        ctx.push('Start review on #'+pr.number,[...(request.reason?[]:[choice(request.provider,ask)]),choice('copilot',()=>ctx.dispatch(pr,'review','copilot'))]);
      });
    }
    if(ctx.single||request){
      return {...ctx.pick('v',request?.title||title,()=>request.action()),disabled:()=>Boolean(!request||request.reason),
        reason:request?.reason||'The issue is not in review.'};
    }
    return {...ctx.pick('v',title,action),disabled:()=>ctx.locked(pr,'review'),reason:route(pr,'reviewer').length>1?'Resolve duplicate reviewer labels with Labels first.':ctx.reviewBusyMessage};
  }
  ctx.reviewButton=reviewButton;
  // Why v cannot start a review now, or null. note is the short form for the menu.
  function reviewBlocked(pr){
    if(ctx.hasJob(pr,'discussion')||ctx.hasJob(pr,'fix'))return {note:'busy',reason:'Wait for the work on this PR to end. Press O for activity.'};
    const assigned=route(pr,'reviewer');
    if(assigned.length>1)return {note:'two reviewers',reason:'Resolve duplicate reviewer labels with Labels first.'};
    if(needsAuthor(pr))return null;
    const reasons=(assigned.length?assigned:assignments.reviewer).map(provider=>block(pr,'review',provider));
    if(reasons.every(Boolean))return {note:pr.isDraft?'draft':'not possible',reason:assigned.length&&pr.owners.includes(assigned[0])?'The reviewer cannot be the author. Change it with Labels.':reasons[0]};
    return ctx.canStart(pr,'review')?null:{note:'busy',reason:'The agents that can review it are busy.'};
  }
  ctx.reviewBlocked=reviewBlocked;
  // A reviewer must not be the author, so a PR without a known author asks for it first.
  function askAuthor(pr){
    ctx.push('Who wrote #'+pr.number+'?',assignments.agent.map((provider,i)=>ctx.pick(String(i+1),provider==='human'?'A person, not an agent':providerName(provider),async()=>{
      ctx.closeMenu();
      const fresh=await ctx.git.view(pr.number);
      if(!sameRevision(pr,fresh))throw Error('Revision changed. Refresh.');
      if(!fresh.owners.length)await ctx.git.assign(fresh,'agent',provider);
      await ctx.refresh();
      const now=await ctx.git.view(pr.number);
      if(!now.owners.length)throw Error('GitHub does not show the author yet. Refresh, then press v again.');
      const blocked=ctx.reviewBlocked(now);
      return blocked?ctx.show(blocked.reason):ctx.choose(now,'review');
    })));
    // The line above the menu asks, instead of repeating the name of the button.
    ctx.s.menus.at(-1).parent='Who wrote #'+pr.number+'?';
  }
  ctx.askAuthor=askAuthor;
  function choose(pr,role){
    const key=roleKey(role),choices=assignments[key];
    if(role==='review'){
      if(ctx.locked(pr,'review'))return ctx.show(ctx.reviewBusyMessage);
      if(needsAuthor(pr))return ctx.askAuthor(pr);
      const assigned=route(pr,key);
      if(assigned.length>1)return ctx.show('Resolve duplicate reviewer labels with Labels first.');
      if(assigned.length)return ctx.dispatch(pr,role,assigned[0]);
    }
    ctx.push('Start '+role+' on #'+pr.number,choices.map((provider,i)=>{
      const why=block(pr,role,provider);
      if(why||ctx.occupied(provider,bucketOf({role})))return null;
      return ctx.pick(String(i+1),providerName(provider),()=>ctx.dispatch(pr,role,provider));
    }).filter(Boolean));
  }
  ctx.choose=choose;
  function labels(pr){
    ctx.push('Assign PR label',Object.entries(assignments).map(([key,providers],i)=>ctx.pick(String(i+1),{agent:'Author',test:'Test result',review:'Review result'}[key]||providerName(key),()=>{
      ctx.push('Set '+key,providers.map((provider,j)=>ctx.pick(String(j+1),(key==='review'&&requested(pr)?'Remove ':'')+key+':'+provider,async()=>{
        ctx.closeMenu();
        const fresh=await ctx.git.view(pr.number);
        if(!sameRevision(pr,fresh))throw Error('Revision changed. Refresh.');
        if(!['agent','test','review'].includes(key)){
          const reason=block(fresh,key==='reviewer'?'review':'test',provider);
          // A PR without a known author can get a reviewer, see block().
          if(reason&&!(key==='reviewer'&&needsAuthor(fresh)))throw Error(reason);
        }
        if(ctx.jobs(pr).length||ctx.pending(fresh))throw Error('Assignment is locked during active work.');
        const previous=route(pr,key),current=route(fresh,key);
        if(previous.length!==current.length||previous.some((value,i)=>value!==current[i]))
          throw Error('Assignment changed. Refresh and check the labels.');
        if(key==='review'&&current.includes(provider)){await ctx.git.takeLabel(pr.number,REQUEST);ctx.show('Removed '+REQUEST);return void await ctx.refresh();}
        if(current.length!==1||current[0]!==provider)await ctx.git.assign(fresh,key,provider);
        ctx.show('Assigned '+key+':'+provider);await ctx.refresh();
      })));
    })));
  }
  ctx.labels=labels;
  // A release has no type of its own, and the changelog leaves it out.
  const untyped=pr=>pr.state==='OPEN'&&!isReleasePr(pr)&&!pullType(pr.title,names(pr),pr.issueLabels);
  ctx.untyped=untyped;
  const inList=number=>ctx.s.prs.find(pr=>pr.number===number);
  ctx.inList=inList;
  const types=createTypes({repo: ctx.repo,kind:'PR',agents:()=>ctx.embed?.typeAgents?.()||local.map(name=>({name,reason:''})),asking:ctx.askTypes,changed:ctx.paint,
    say:text=>{ctx.s.message=text;ctx.paint();},labels:number=>{const pr=ctx.inList(number);return pr?names(pr):null;},
    missing:()=>ctx.s.prs.filter(pr=>ctx.untyped(pr)&&!pr.outside&&!pr.other).map(pr=>pr.number),
    async read(number){const pr=await ctx.git.view(number);return ctx.untyped(pr)&&!pr.outside&&!pr.other?{title:pr.title,body:pr.body,files:(pr.files||[]).map(file=>file.path)}:null;},
    async apply(number,change,quiet){
      await ctx.git.setType(number,change);
      const pr=ctx.inList(number);
      if(pr)pr.labels=[...(pr.labels||[]).filter(label=>!change.remove.includes(label.name)&&!change.add.includes(label.name)),...change.add.map(name=>({name}))];
      if(!quiet)await ctx.refresh();
    },done:()=>ctx.refresh()});
  ctx.types=types;
  function openTypes(pr){
    ctx.push('Type of #'+pr.number+' · it decides the section of the changelog',ctx.types.menu(pr.number,numbers=>ctx.ask(ctx.types.question(numbers),'Ask for '+numbers.length,()=>{ctx.closeMenu();return ctx.types.ask(numbers);})).map(({key,title,active,reason,action})=>
      ({...ctx.pick(key,title,()=>{if(key!=='7')ctx.closeMenu();return action();}),active,disabled:()=>Boolean(reason),reason,note:'not now'})));
  }
  ctx.openTypes=openTypes;
  function assigned(pr){
    const choices=ctx.runnableAssignments(pr).map(({role,provider},i)=>
      ctx.pick(String(i+1),role+' · '+provider,()=>ctx.dispatch(pr,role,provider)));
    if(!choices.length)return ctx.show('No assigned work is available.');
    ctx.push('Start assigned work',choices);
  }
  ctx.assigned=assigned;
  function canStart(pr,role){
    if(ctx.hasJob(pr,'discussion')||ctx.hasJob(pr,'fix')||ctx.locked(pr,role))return false;
    const key=roleKey(role),assigned=route(pr,key);
    const options=role==='review'&&assigned.length?assigned:assignments[key];
    return assigned.length<=1&&options.some(p=>!ctx.occupied(p,bucketOf({role}))&&!block(pr,role,p));
  }
  ctx.canStart=canStart;
  function runnableAssignments(pr){
    return ['review','test'].filter(role=>ctx.canStart(pr,role)&&!(role==='review'&&ctx.embed?.reviewRequest(pr)))
      .map(role=>({role,provider:route(pr,roleKey(role))[0]}))
      .filter(({role,provider})=>provider&&!ctx.occupied(provider,bucketOf({role}))&&!block(pr,role,provider));
  }
  ctx.runnableAssignments=runnableAssignments;
  function fileView(){
    return !ctx.covered() && ctx.s.menus.at(-1)?.files;
  }
  ctx.fileView=fileView;
  // Arrow keys choose a file, or scroll its diff while reading.
  function readDiff(reading){
    ctx.fileView().reading=reading;ctx.s.column=ctx.s.row=0;ctx.s.message='';ctx.paint();
  }
  ctx.readDiff=readDiff;
  async function selectFile(view,index){
    const request=++view.request;
    view.index=index;
    view.diff='Loading diff…';
    ctx.s.scroll=0;
    ctx.paint();
    let diff;
    try{diff=diffText(await view.load(view.paths[index]))||'No textual diff.';}
    catch(err){diff=diagnostic(err.stderr||err.message);}
    if(view===ctx.fileView()&&request===view.request){view.diff=diff;ctx.paint();}
  }
  ctx.selectFile=selectFile;
  // A changed image, before and after. One of the two can be missing.
  async function openImage(pr,p,path){
    try{
      const {before,after}=await ctx.runProposal(pr,p,'image',path);
      const images=[[before,'before'],[after,'after']].filter(([bytes])=>bytes).map(([bytes,name])=>({name:name+' · '+path,load:()=>bytes}));
      await ctx.inTerminal(()=>ctx.showImages({source:imageSource('Changed image',images,{start:images.length-1})}));
    }catch(error){ctx.show('Could not open the image. '+clean(error.stderr||error.message));}
    ctx.paint();
  }
  ctx.openImage=openImage;
  function proposalMenu(pr){
    const p=workflow(ctx.repo,pr.number,true).read().proposal;
    if(!p)return;
    ctx.closeMenu();if(ctx.kept(ctx.s.overlay))ctx.s.overlay=null;
    const title='Review update · #'+pr.number+' '+clean(pr.title)+' · '+p.sha.slice(0,8)+' · '+flowSummary(ctx.pipelineSteps(pr,p),{frame:'▶'});
    const act=async action=>{
      if(action==='security')return ctx.checkSecurity(pr,p);
      if(['privacy','tests'].includes(action))return ctx.runPipeline(pr,p,[action]);
      if(action==='all')return ctx.runPipeline(pr,p,STEPS.map(step=>step.id));
      if(ctx.jobs(pr).length)return ctx.show('Wait for active work.');
      if(ctx.occupied(p.provider))return ctx.show(busyText(p.provider,'development',ctx.agentJobs(p.provider))+'.');
      const end=ctx.begin(p.provider,{number:pr.number,issues:issuesOf(pr),role:'proposal',phase:action,started:Date.now()});
      ctx.show('Running '+action+' for #'+pr.number);
      try{
        const parent=ctx.s.menus.at(-1);
        const result=await ctx.runProposal(pr,p,action);
        if(action==='files'){
          if(parent!==ctx.s.menus.at(-1))return;
          const files={paths:result,index:0,request:0,diff:'',load:path=>ctx.runProposal(pr,p,'diff',path),
            ...(ctx.inTerminal?{image:path=>ctx.openImage(pr,p,path)}:{})};
          ctx.s.menus.push({title:'Changed files · #'+pr.number,parent:'Files',files});
          ctx.s.column=ctx.s.row=ctx.s.scroll=0;ctx.s.message='';
          if(result.length)await ctx.selectFile(files,0);
        }
        else if(action==='sublime')ctx.show(clean(result));
        else{
          ctx.modal(title+' · '+action,action==='diff'?diffText(result):clean(result));
          ctx.s.overlay.diff=action==='diff';
        }
      }catch(e){if(!ctx.openRequest(pr))ctx.modal(title,diagnostic(e.stderr||e.message));}
      finally{end();ctx.paint();}
    };
    const flow=ctx.pipelineFor(pr,p);
    const items=[ctx.pick('d','Diff',()=>act('diff')),ctx.pick('o','Sublime',()=>act('sublime')),ctx.pick('f','Files',()=>act('files'))];
    if(flow)items.push(ctx.pick('p','Pipeline',()=>ctx.showPipeline(flow)));
    // A pushed update stays testable here while it is still the PR head.
    if(!p.pushed||pr.headRefOid===p.sha)items.push(ctx.pick('b','Live test',()=>ctx.startLive(pr,{kind:'checkout',repo: ctx.repo,container:container(p.provider),dir:p.dir,sha:p.sha},p)));
    if(pr.headRefOid===p.sha||p.pushed)items.push(ctx.newReview(pr));
    else items.push(ctx.pick('y','Privacy'+(privacyPassed(p)?' ✓':''),()=>act('privacy')),ctx.pick('s','Security'+(p.security?' ✓':''),()=>act('security')),ctx.pick('t','Tests'+(p.tests?' ✓':''),()=>act('tests')),
      ctx.pick('P','Run checks and push',()=>act('all')));
    ctx.push(title,items);
  }
  ctx.proposalMenu=proposalMenu;
  function prActions(pr){
    const running=ctx.jobs(pr).length>0||ctx.pending(pr);
    const report=ctx.s.reports.get(ctx.revision(pr));
    const actions=[];
    const state=workflow(ctx.repo,pr.number,true).read();
    const proposal=state.proposal;
    if(ctx.heldRole(pr))actions.push(ctx.pick('U','Review private data',()=>ctx.openHeld(pr)));
    else if(state.pending)actions.push(ctx.pick('U',state.decision?'Resume decision':pendingLabel(state.pending),()=>state.decision?ctx.resumeDecision(pr):ctx.openRequest(pr)));
    else if(ctx.embed?.decision?.(pr)){const {title,action}=ctx.embed.decision(pr);actions.push(ctx.pick('U',title,action));}
    // A conflict fix has no update to review until its merge is done.
    const fixing=ctx.pipelines.get(pr.number);
    if(fixing?.actions.includes('sync')&&!fixing.done&&(!fixing.halt||fixing.p.expected===pr.headRefOid&&(!proposal||proposal.sha!==fixing.p.sha)))actions.push(ctx.pick('u','Conflict fix',()=>ctx.showPipeline(fixing)));
    else if(proposal)actions.push(ctx.pick('u','Review update',()=>{
      ctx.proposalMenu(pr);
      const flow=ctx.pipelineFor(pr,proposal);
      if(flow&&!flow.done&&!flow.halt)ctx.showPipeline(flow);
    }));
    if(ctx.canFixConflicts(pr,state))actions.push(ctx.pick('x','Fix conflicts',()=>ctx.fixConflicts(pr)));
    if(ctx.rework&&!awaitingUpdate(pr,proposal)&&!running&&pr.state==='OPEN'&&!pr.isDraft&&!pr.isCrossRepository&&ctx.canSendBack(pr))
      actions.push(ctx.pick('R','Send back',()=>{
        const original=pr.owners.length===1?pr.owners[0]:null;
        const choices=local.map((provider,i)=>ctx.pick(String(i+1),
          providerName(provider)+(provider===original?' · original':''),
          ()=>ctx.ask('Allow '+provider+' to push fixes to #'+pr.number+'?','Start fixes',()=>ctx.fix(pr,provider),providerName(provider))));
        const index=local.indexOf(original);
        if(index>0)choices.unshift(...choices.splice(index,1));
        ctx.push('Address GitHub feedback on #'+pr.number,choices);
      }));
    if(running)actions.push(ctx.pick('O','Activity',()=>{
      ctx.modal('Activity #'+pr.number,'',pr);void ctx.sample();
    }));
    if(report)actions.push(ctx.pick('e','Reports',()=>ctx.evidence(pr)));
    const startable=['review','test'].filter(role=>ctx.canStart(pr,role));
    if(ctx.runnableAssignments(pr).length)actions.push(ctx.pick('w','Assigned',()=>ctx.assigned(pr)));
    if(pr.reviews.length)actions.push(ctx.pick('V','Read review',()=>ctx.showReview(pr)));
    if(ctx.single||ctx.embed?.reviewRequest(pr)){
      if(ctx.embed.reviewRequest(pr))actions.push(ctx.reviewButton(pr));
    }else if(pr.state==='OPEN'){
      const [reviewer]=route(pr,'reviewer');
      const again=report?.review||['new commits','reviewed','approved','changes','comment','advisory OK','advisory fixes'].includes(reviewState(pr));
      const title=(again?'Re-review':'Review')+(reviewer?' · '+reviewer:'');
      const button=ctx.reviewButton(pr,title,()=>ctx.choose(pr,'review')),blocked=!ctx.locked(pr,'review')&&ctx.reviewBlocked(pr);
      actions.push(blocked?{...button,...blocked,disabled:()=>true}:button);
    }
    if(ctx.talk&&!ctx.jobs(pr).length)actions.push(ctx.pick('D','Discuss',()=>ctx.chooseDiscussion(pr)));
    const shots=capturesOf(ctx.repo,{pr:pr.number,head:pr.headRefOid});
    if(shots)actions.push(ctx.pick('S','Captures',()=>ctx.push(shots.text,[
      ctx.pick('o','Open folder',()=>{ctx.closeMenu();openPage(shots.dir);}),
      ctx.pick('d','Delete',()=>ctx.ask('Delete the '+shots.text+'?','Delete',()=>{ctx.closeMenu();removeCaptures(shots.dir);ctx.s.message='Captures deleted.';ctx.paint();}))
    ])));
    if(startable.includes('test'))actions.push(ctx.pick('t',report?.test?'Retest':'Test',()=>ctx.choose(pr,'test')));
    if(ctx.embed?.pause)actions.push(ctx.pauseButton(pr));
    if(pr.state==='OPEN'&&!isReleasePr(pr))actions.push(ctx.pick('T','Type',()=>ctx.openTypes(pr)));
    if(!running&&pr.state==='OPEN')actions.push(ctx.pick('l','Labels',()=>ctx.labels(pr)));
    if(ctx.log)actions.push(ctx.pick('L','Logs',()=>ctx.logs(pr)));
    if(pr.state==='OPEN'&&!pr.isCrossRepository)actions.push(ctx.pick('b','Live test',()=>ctx.startLive(pr,{kind:'pr',repo: ctx.repo,sha:pr.headRefOid,base:pr.baseRefOid})));
    actions.push({...ctx.pick('f','Flow',()=>ctx.showFlow(pr)),active:Boolean(ctx.s.overlay?.flow)},...(ctx.s.overlay?.flow?ctx.stepsButton(ctx.s.overlay):[]),ctx.pick('d','Diff',async()=>{
      ctx.modal('Diff #'+pr.number,await ctx.checkedDiff(pr,diffText));ctx.s.overlay.diff=true;ctx.paint();
    }),ctx.pick('o','Open on GitHub',()=>ctx.open(pr)));
    return actions;
  }
  ctx.prActions=prActions;
  const usable=items=>new Set(items.filter(item=>!ctx.off(item)).map(item=>item.key));
  ctx.usable=usable;
  // Says where the newest commits are and which keys act on them.
  function nextStep(pr,keys){
    const p=workflow(ctx.repo,pr.number,true).read().proposal;
    if(awaitingUpdate(pr,p)&&(!p.expected||p.expected===pr.headRefOid))
      return 'Local update '+p.sha.slice(0,8)+' is not pushed yet · u Review update to test and push it';
    if(isReleasePr(pr)){
      const fix=ctx.stepsFor(pr).find(step=>step.short==='Changes');
      if(fix?.status==='held')return /then e$/.test(fix.detail)?'A review asks for changes · '+fix.detail+' writes the texts again':'This release waits for you · '+fix.detail;
      if(fix&&fix.status!=='passed')return 'A review asks for changes · '+fix.detail;
      if(reviewState(pr)==='comment')return 'V Read the review comment, then merge';
    }
    if(pr.rounds?.done&&reviewState(pr)==='new commits'&&!requested(pr)&&!ctx.conflicted(pr))return 'Your turn after '+roundsText(pr.rounds)+' · '+(keys.has('v')?'v reviews the last changes, or ':'')+'merge on GitHub';
    if(pr.rounds?.blocked&&pr.rounds.used)return 'Your turn after '+roundsText(pr.rounds)+(keys.has('R')?' · R Send back starts another one':'');
    if(requested(pr))return (keys.has('R')?'R Send back · ':'')+'a review asks for changes'+(keys.has('V')?' · V reads it':'');
    if(needsChanges(pr))return (keys.has('R')?'R Send back · ':'')+'your test found problems, and its comments say what to fix';
    if(ctx.conflicted(pr))return (keys.has('x')?'x Fix conflicts · ':'')+'conflicts with '+clean(pr.baseRefName||'the base branch')+(reviewState(pr)==='new commits'?' · re-review after they are fixed':'');
    if(pr.mergeable==='UNKNOWN'&&reviewState(pr)!=='new commits')return pr.mergeCheck==='late'?'o Open on GitHub · GitHub has not said whether it has conflicts':'GitHub is checking for conflicts';
    if(reviewState(pr)==='comment')return 'V Read the review comment, then merge or send it back';
    if(reviewState(pr)!=='new commits')return testResult(pr)==='passed'?'Your test of this version passed':'';
    const reviewed=pr.reviews.findLast(x=>x.commit?.oid)?.commit.oid.slice(0,8);
    return [...(keys.has('v')?['v Re-review']:[]),...(keys.has('b')?['b Live test']:[]),
      'head '+pr.headRefOid.slice(0,8)+' is on GitHub, nothing to push',...(reviewed?['last reviewed '+reviewed]:[])].join(' · ');
  }
  ctx.nextStep=nextStep;
  // Asks with y. The paused item is the PR together with its issue.
  function pauseButton(pr){
    const {label,title,reason,run}=ctx.embed.pause(pr);
    return {...ctx.pick(' ',label,()=>ctx.ask(title,label,()=>{ctx.closeMenu();return run();})),active:Boolean(ctx.embed.paused?.(pr)),disabled:()=>Boolean(reason),reason};
  }
  ctx.pauseButton=pauseButton;
  // The header of the Issues console already says that J shows them.
  function showJobs(){
    if(ctx.s.overlay?.jobs)return ctx.back();
    ctx.s.reading=false;ctx.s.overlay=null;ctx.modal('Shared jobs','');ctx.s.overlay.jobs=true;ctx.paint();void ctx.sample();
  }
  ctx.showJobs=showJobs;
  const off=item=>typeof item.disabled==='function'?item.disabled():Boolean(item.disabled);
  ctx.off=off;
  const refreshButton=()=>ctx.pick('r','Refresh',()=>Promise.all([ctx.refresh(),ctx.status&&ctx.poll()]));
  ctx.refreshButton=refreshButton;
  // The rows of the menu, with the agents last. What covers the menu shows them without keys.
  function menu(){
    const rows=ctx.options();
    return ctx.manage&&!ctx.covered()&&!ctx.s.menus.length&&!ctx.fileView()?[...rows,[ctx.pick('a','Agents',ctx.openAgents)]]:rows;
  }
  ctx.menu=menu;
  function options(){
    ctx.home();
    const pr=ctx.selected();
    if(ctx.covered())return [[...(ctx.s.overlay.live?ctx.liveActions():ctx.s.overlay.review?ctx.reviewActions(ctx.s.overlay):ctx.s.overlay.pipeline?ctx.pipelineActions(ctx.s.overlay.pipeline):ctx.s.overlay.actions||[]),...(ctx.s.overlay.review?[ctx.refreshButton()]:[]),...(ctx.s.overlay.reload?[ctx.pick('r','Reload',ctx.s.overlay.reload)]:[]),...(ctx.s.overlay.publish?[ctx.pick('P',ctx.s.overlay.decision||'Post comment',()=>{
      const {publish:send,decision}=ctx.s.overlay;ctx.s.overlay=null;ctx.s.scroll=0;
      ctx.ask('Post to GitHub?',decision||'Post public comment',()=>{ctx.closeMenu();return send();});
    })]:[]),ctx.pick('Esc','Back',ctx.back)]];
    const view=ctx.fileView();
    if(view){
      const step=(key,title,delta)=>view.paths[view.index+delta]?[ctx.pick(key,title,()=>ctx.selectFile(view,view.index+delta))]:[];
      return [[...(view.paths.length?[ctx.pick('Tab',view.reading?'Choose file':'Read diff',()=>ctx.readDiff(!view.reading))]:[]),
        ...(view.image&&isImage(view.paths[view.index]||'')?[ctx.pick('v','View image',()=>view.image(view.paths[view.index]))]:[]),
        ...step('n','Next file',1),...step('p','Previous file',-1),ctx.pick('Esc','Back',ctx.back)]];
    }
    const open=ctx.s.menus.at(-1);
    if(open?.ask)return [open.items];
    if(open?.rows){const [power,rest]=open.rows();return [power,[...rest,ctx.pick('Esc','Back',ctx.back)]];}
    if(open)return [open.items,[ctx.pick('Esc','Back',ctx.back)]];
    return [
      pr?ctx.prActions(pr):[],
      [...(ctx.embed?.header?[]:[ctx.pick('J','Jobs',ctx.showJobs)]),ctx.pick('m','Stats',()=>ctx.push('Stats',ctx.statsOptions())),ctx.refreshButton(),ctx.pick('q','Quit',ctx.quit)]
    ].filter(row=>row.length);
  }
  ctx.options=options;
}

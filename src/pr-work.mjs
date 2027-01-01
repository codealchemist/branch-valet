// Reviews, tests, fixes, pipelines, and live tests of the PR console.
import {handoffContext, prNoteSources} from './handoff.mjs';
import {approved, pendingLabel} from './approvals.mjs';
import {decisionView} from './divergence-view.mjs';
import {workflow} from './workflow.mjs';
import {awaitingUpdate} from './pr-flow.mjs';
import {chosen as local, providerName, roleKey, block, clean, privacyPassed, needsChanges, requested, route, sameRevision, testResult, REQUEST, TEST} from './pr-model.mjs';
import {reviewVerdict} from './task-output.mjs';
import {claimReport, hasReport, hasRequest, releaseReport, testRecord} from './test-labels.mjs';
import {resetRounds} from './review-rounds.mjs';
import {diagnostic} from './pr-log.mjs';
import {workModelName} from './agent-models.mjs';
import {issuesOf} from './issue-prs.mjs';
import {bucketOf, busyText} from './agent-capacity.mjs';
import {CHECKS, STEPS, SYNC, runSteps} from './push-pipeline.mjs';
import {systemText} from './system-failure.mjs';
import {reviewNote} from './test-guard.mjs';
import {isReleasePr} from './release-plan.mjs';

export function attachWork(ctx){
  // failed: Auto Send starts it, and gets why it stopped.
  async function dispatch(pr,role,provider,failed){
    const id=ctx.revision(pr),key=roleKey(role);
    const reason=ctx.embed?.busy?.(pr)||block(pr,role,provider);
    if(reason)throw Error(reason);
    // Copilot reads the release on GitHub, without what was merged.
    const release=role==='review'&&provider!=='copilot'&&isReleasePr(pr);
    if(release&&ctx.releases().blocked(pr))throw Error(ctx.releases().blocked(pr));
    if(ctx.hasJob(pr,'fix')||ctx.hasJob(pr,role))throw Error('Already running.');
    if(ctx.occupied(provider,bucketOf({role})))throw Error(busyText(provider,bucketOf({role}),ctx.agentJobs(provider))+'.');
    if(role==='review'&&ctx.s.pending.has(id))throw Error('Copilot already requested for this revision.');
    const job={number:pr.number,issues:issuesOf(pr),role,provider,model:workModelName(provider,pr.level),started:Date.now(),head:pr.headRefOid,phase:'Checking assignment'};
    if(role==='review'&&!failed)resetRounds(ctx.repo,pr);
    ctx.record(pr,provider,role,job.phase);
    let output='',exit=1;
    const keep=text=>{output+=(output?'\n\n':'')+text;};
    const stage=(phase,worker)=>{ctx.record(pr,provider,role,phase);job.phase=phase;job.worker=worker;ctx.paint();void ctx.sample();};
    const end=ctx.begin(provider,job);ctx.closeMenu();void ctx.sample();
    ctx.show('Preparing '+provider+' '+role+' for #'+pr.number);
    try {
      if(ctx.ready&&local.includes(provider)){stage('Starting '+providerName(provider)+' agent');await ctx.ready(provider);}
      stage('Checking assignment');
      const fresh=await ctx.git.verify(pr,role,provider);
      const previous=route(pr,key),current=route(fresh,key);
      if(previous.length!==current.length||previous.some((value,i)=>value!==current[i]))
        throw Error('Assignment changed. Refresh and check the labels.');
      if(current.length!==1||current[0]!==provider)await ctx.git.assign(fresh,key,provider);
      if(provider==='copilot'){
        stage('Requesting review on GitHub');
        await ctx.git.requestCopilot(fresh);
        ctx.record(pr,provider,role,'Review requested on GitHub');
        ctx.s.pending.add(id);
        ctx.show('Copilot review requested for #'+pr.number+'.');
      }else{
        stage('Reading diff');
        const diff=await ctx.checkedDiff(fresh);
        let tests;
        if(role==='test'){
          ctx.show('Running isolated npm tests for #'+pr.number);
          stage('Preparing test environment');
          tests=await ctx.runTests(ctx.repo,fresh,stage);
          keep(tests.log);
          ctx.record(pr,provider,role,'Tests exited '+tests.code+(tests.ok?'':'\n'+tests.log.slice(-1500)));
          ctx.save(pr,role,{provider,tests,text:'Test output only. Provider report pending.'});
        }
        let discussion;
        if(role==='review'&&!release){
          stage('Loading discussion findings');
          const conversation=await ctx.git.discussion?.(fresh);
          discussion={
            handoff:handoffContext(ctx.repo,prNoteSources(ctx.repo,fresh.number,fresh.closingIssuesReferences)),
            comments:conversation?.comments||[],inline:conversation?.inline||[],reviews:conversation?.reviews||[]
          };
        }
        stage(role==='review'?'Reviewing diff':'Analyzing test results');
        ctx.show('Waiting for '+provider+' on #'+pr.number);
        const text=release?await ctx.releases().ask(provider,fresh,diff,stage):await ctx.analyze(provider,fresh,role,diff,tests?'Exit status '+tests.code+'\n'+tests.log:'',discussion,stage,
          role==='review'?reviewNote(ctx.repo,fresh.headRefOid,fresh.number,/^agent\/issue-(\d+)$/.exec(fresh.headRefName)?.[1]):'');
        const entry={provider,tests,text,complete:true};
        keep(text);exit=tests?.code||0;
        ctx.save(pr,role,entry);
        if(role==='review'){
          const verdict=reviewVerdict(text);
          if(!verdict){
            entry.complete=false;
            throw Error('Missing or invalid review decision. Inspect Reports and re-review.');
          }
          entry.decision=verdict.decision;
          entry.text=verdict.body;
          stage('Posting '+entry.decision+' to GitHub');
          return await ctx.publish(pr,role,entry,undefined,true);
        }
        const after=await ctx.git.view(pr.number);
        if(!sameRevision(pr,after))throw Error('PR changed. The old report cannot be posted.');
        ctx.record(pr,provider,role,'Local report ready');
        ctx.show('Report ready for #'+pr.number+' · e to inspect');
      }
    }catch(err){
      failed?.(err);
      const cause=err.system?.system?systemText(err.system):'';
      ctx.record(pr,provider,role,'Failed during '+job.phase+' · '+(cause&&cause+' · ')+err.message);
      keep('Failed during '+job.phase+'\n'+(cause&&cause+'\n')+err.message);exit=exit||1;
      ctx.show('#'+pr.number+' · '+(cause||diagnostic(err.message)));
      if(ctx.selected()?.number===pr.number)ctx.modal('Dispatch error',(cause&&cause+'\n\n')+diagnostic(err.message));
    }finally{
      if(output)try{ctx.saveOutput(ctx.repo,'pr'+pr.number,role,provider,output,exit);}catch{}
      end();ctx.paint();await ctx.refresh();
    }
  }
  ctx.dispatch=dispatch;
  // A report with private data waits in posts until you decide on each value.
  const postId=(pr,role)=>ctx.revision(pr)+' '+role;
  ctx.postId=postId;
  const heldRole=pr=>['review','test'].find(role=>ctx.posts.has(ctx.postId(pr,role)));
  ctx.heldRole=heldRole;
  function openHeld(pr){
    const role=ctx.heldRole(pr);
    if(!role||ctx.s.approval)return false;
    const entry=ctx.s.reports.get(ctx.revision(pr))[role];
    ctx.s.overlay=null;ctx.s.menus=[];
    ctx.s.approval=ctx.posts.view(ctx.postId(pr,role));
    ctx.s.approval.over=()=>!ctx.posts.has(ctx.postId(pr,role));
    ctx.s.approval.saved=()=>ctx.publish(pr,role,entry,()=>ctx.posts.resume(ctx.postId(pr,role)));
    ctx.paint();
    return true;
  }
  ctx.openHeld=openHeld;
  // send: posts a held report after your decision, instead of the whole entry.
  async function publish(pr,role,entry,send,automatic=false){
    if(entry.published||entry.posting||!entry.complete)return;
    if(!automatic&&ctx.locked(pr,role))throw Error('Wait for the current task to finish.');
    entry.posting=true;
    if(!automatic)ctx.record(pr,entry.provider,role,'Posting '+(entry.decision||'comment')+' to GitHub');
    try{
      const held=await ctx.postReport(pr,role,entry,send);
      ctx.record(pr,entry.provider,role,held?'Not posted yet · '+held.length+' privacy finding'+(held.length===1?'':'s')+' waiting for you':'Posted '+(entry.decision||'comment')+' on GitHub');
      if(!held&&role==='review'&&isReleasePr(pr))ctx.releases().save(pr,entry);
      if(held){
        ctx.show('#'+pr.number+' '+role+' has private data and was not posted. Press U to decide.');
        if(ctx.selected()?.number===pr.number&&!ctx.s.overlay&&!ctx.s.menus.length)ctx.openHeld(pr);
      }
    }catch(err){
      if(!automatic)ctx.record(pr,entry.provider,role,'Publication failed · '+err.message);
      throw err;
    }
    finally{entry.posting=false;}
    if(!automatic)await ctx.refresh();
  }
  ctx.publish=publish;
  // Returns the findings when the report has to wait for a decision.
  async function postReport(pr,role,entry,send){
    const fresh=await ctx.git.verify(pr,role,entry.provider);
    const key=roleKey(role);
    if(route(fresh,key).join()!==entry.provider)throw Error('Assignment changed. Review it first.');
    const body='**'+providerName(entry.provider)+' '+role+(entry.decision?' · '+entry.decision:'')+'** · '+pr.headRefOid+
      (entry.tests?'\n\nTest command '+(entry.tests.ok?'passed':'did not pass')+'.':'')+'\n\n'+entry.text;
    if(body.length>60000)throw Error('Report too long to post.');
    const {held,result:event}=await (send?send():ctx.posts.send(ctx.postId(pr,role),{text:body,place:role==='review'?'Review':'Test report',scope:'github:reviews',
      branch:fresh.baseRefName,pull:pr.number,provider:entry.provider,target:'PR #'+pr.number+' '+role,
      post:text=>ctx.git.review(fresh,text,role,entry.provider,entry.decision)}));
    if(held)return held;
    entry.advisory=!!entry.decision&&event==='COMMENT';
    entry.published=true;
    ctx.show('Posted '+(entry.advisory?'advisory comment':entry.decision||'comment')+' on #'+pr.number);
  }
  ctx.postReport=postReport;
  function evidence(pr){
    const items=Object.entries(ctx.s.reports.get(ctx.revision(pr))||{});
    if(!items.length)return ctx.show('No local report for this revision in this session.');
    ctx.push('Local reports',items.map(([role,entry],i)=>ctx.pick(String(i+1),role+' · '+entry.provider,()=>{
      const title='#'+pr.number+' · '+role+' · '+pr.headRefOid.slice(0,10);
      const body=(entry.decision?entry.decision+(entry.published?(entry.advisory?' · advisory comment':' · posted'):' · unpublished')+'\n\n':'')+entry.text+(entry.tests?'\n\nLocal test log (excluded from comment)\n'+entry.tests.log:'');
      ctx.modal(title,body);ctx.s.overlay.decision=entry.decision;
      ctx.s.overlay.report=entry;
      if(!entry.published&&entry.complete&&!ctx.locked(pr,role))ctx.s.overlay.publish=()=>ctx.publish(pr,role,entry);
    })));
  }
  ctx.evidence=evidence;
  function openRequest(pr){
    const store=workflow(ctx.repo,pr.number,true);
    const state=store.read();
    if(!state.pending||state.decision||ctx.s.approval)return false;
    ctx.s.overlay=null;
    ctx.s.approval=decisionView(store,{...ctx.reviewTools({repo: ctx.repo,number:pr.number,pr:true,store,paint: ctx.paint,inTerminal: ctx.inTerminal}),discuss:Boolean(ctx.talk)});
    ctx.s.approval.pr=pr;
    // Another view of this process may have decided meanwhile.
    ctx.s.approval.over=()=>{const now=store.read();return now.pending?.id!==state.pending.id||Boolean(now.decision);};
    ctx.paint();
    return true;
  }
  ctx.openRequest=openRequest;
  function resumeDecision(pr){
    const state=workflow(ctx.repo,pr.number,true).read();
    if(state.pending?.origin==='proposal'&&approved(state)){
      const flow=state.proposal&&ctx.pipelineFor(pr,state.proposal);
      ctx.proposalMenu(pr);
      return ctx.runPipeline(pr,state.proposal,flow?.actions||['privacy','security']);
    }
    if(state.pending?.origin==='sync'&&state.decision?.choice!=='discuss'){
      return ctx.runPipeline(pr,{provider:state.provider,branch:pr.headRefName,expected:pr.headRefOid,base:pr.baseRefOid},ctx.pipelines.get(pr.number)?.actions||['sync',...CHECKS]);
    }
    if(['edit','proposal','sync'].includes(state.pending?.origin))
      return ctx.startDiscussion(pr,state.provider,'edit');
    return ctx.fix(pr,state.provider);
  }
  ctx.resumeDecision=resumeDecision;
  // Reviews, or a label with the problems in a comment, are what an agent can address.
  // An update of a release replaces what an agent commits to it, so it is written again instead.
  const canSendBack=pr=>!pr.other&&!isReleasePr(pr)&&(pr.reviews.length>0||needsChanges(pr));
  ctx.canSendBack=canSendBack;
  // automatic: Auto Send starts it for a label, and only for a label.
  // resumed is the background job of a console that closed.
  async function fix(pr,provider,{automatic=false,resumed}={}){
    if(isReleasePr(pr))throw Error('Agents do not edit a release. Press 3 and then e to write its texts again.');
    if(!resumed&&awaitingUpdate(pr,workflow(ctx.repo,pr.number,true).read().proposal)){
      ctx.proposalMenu(pr);
      return ctx.show('Review the saved edit before starting more fixes.');
    }
    if(!resumed){
      if(ctx.embed?.busy?.(pr))throw Error(ctx.embed.busy(pr));
      if(ctx.jobs(pr).length||ctx.pending(pr))throw Error('Work is already active.');
      if(ctx.occupied(provider))throw Error(busyText(provider,'development',ctx.agentJobs(provider))+'.');
      ctx.closeMenu();
    }
    const job={number:pr.number,issues:issuesOf(pr),role:'fix',provider,model:resumed?resumed.model:workModelName(provider,pr.level),started:resumed?.started||Date.now(),head:pr.headRefOid,phase:'Checking PR'};
    let claimed=resumed?.claimed||false,after,run;
    const started=job_=>{run=job_;job.background=true;};
    if(!resumed&&!automatic)resetRounds(ctx.repo,pr);
    if(!resumed)ctx.record(pr,provider,'fix',job.phase);
    const end=ctx.begin(provider,job);ctx.paint();
    async function start(){
      if(ctx.ready)await ctx.ready(provider);
      const fresh=await ctx.git.view(pr.number);
      if(!sameRevision(pr,fresh)||fresh.headRefName!==pr.headRefName||fresh.state!=='OPEN'||fresh.isDraft||
         fresh.isCrossRepository||ctx.pending(fresh)||!ctx.canSendBack(fresh)||automatic&&!needsChanges(fresh))throw Error('PR changed or unavailable. Refresh first.');
      if(needsChanges(fresh)){
        // Your own R also takes a request without a new comment, for another try.
        if(!(requested(fresh)&&await hasRequest(ctx.repo,fresh,ctx.git)||(!automatic||testResult(fresh)==='changes-needed')&&await hasReport(fresh,ctx.git)))throw Error('Write what to fix in a comment on the PR first.');
        // A label that you put starts the count again.
        if(requested(fresh)&&!testRecord(ctx.repo,fresh.number).read().ours)resetRounds(ctx.repo,fresh);
        claimed=await claimReport(ctx.repo,fresh,ctx.git,{automatic});
        if(!claimed)throw Error('Another console has just taken this request.');
      }
      job.phase='Addressing reviews and comments';ctx.record(pr,provider,'fix',job.phase);ctx.paint();
      return ctx.background?ctx.background.rework(provider,fresh,{claimed,started,model:job.model}):ctx.rework(provider,fresh,...(claimed?[{claimed}]:[]));
    }
    try{
      if(resumed)job.phase='Addressing reviews and comments';
      const output=await (resumed?ctx.background.rework(provider,pr,{resumed,claimed,started}):start());
      after=await ctx.git.view(pr.number);
      if(after.headRefOid!==pr.headRefOid)await ctx.embed?.pushed(pr);
      ctx.record(pr,provider,'fix',after.headRefOid===pr.headRefOid?'Finished without new commits':'New head '+after.headRefOid);
      if(after.headRefOid===pr.headRefOid&&ctx.selected()?.number===pr.number){
        ctx.modal('Nothing to fix · #'+pr.number,providerName(provider)+' made no new commits. '+(claimed?claimed!==true&&claimed.includes(REQUEST)?'The request still stands. If it is solved, take the label '+REQUEST+' off.':'Your test report still stands. If it is solved, change the label to '+TEST.passed+'.':'The review status stays as it is until a new review runs.')+'\n\n'+(output?diagnostic(output):''),null,[ctx.newReview(pr)]);
      }
      ctx.show('#'+pr.number+(after.headRefOid===pr.headRefOid?' · no new commits · v Re-review to update the review status':' · new commits, review again'));
    }catch(err){
      ctx.record(pr,provider,'fix','Failed during '+job.phase+' · '+err.message);
      ctx.show('#'+pr.number+' · '+diagnostic(err.message));
      if(ctx.selected()?.number===pr.number&&!ctx.openRequest(pr)){
        ctx.modal('Fix error',diagnostic(err.message),null,ctx.fixAction(pr,provider,{step:'Send back fixes',reason:diagnostic(err.message)}));
      }
    }finally{
      if(claimed)await releaseReport(ctx.repo,pr,ctx.git,after);
      end();run?.close();await ctx.refresh();
    }
  }
  ctx.fix=fix;
  // Follows the background jobs of a console that closed.
  const resume=job=>job.kind==='pipeline'?ctx.runPipeline(job.pr,job.flow.p,job.flow.actions,job):ctx.fix(job.pr,job.provider,{resumed:job});
  ctx.resume=resume;
  // Why an agent cannot edit this PR now, as {note,reason} for its button, or nothing.
  function editBlock(pr){
    const no=(note,reason)=>({note,reason:'PR #'+pr.number+' cannot be edited: '+reason});
    if(pr.state!=='OPEN')return no('PR closed','it is not open.');
    if(pr.outside)return no('not a collaborator','its author is not a collaborator.');
    if(pr.other)return no('@'+pr.other,'it belongs to @'+pr.other+'. Change its assignee on GitHub to take it over.');
    if(pr.isDraft)return no('draft','it is a draft. Mark it ready on GitHub first.');
    if(pr.isCrossRepository!==false||!pr.headRefName)return no('fork','its branch is not in this repository.');
    if(pr.legacyPending)return no('review pending','a review of its issue is pending. Wait for it to end.');
    if(ctx.pending(pr))return no('review pending','a Copilot review is requested. Wait for it, or remove the request on GitHub.');
  }
  ctx.editBlock=editBlock;
  const editable=pr=>!ctx.editBlock(pr);
  ctx.editable=editable;
  const pipelineFor=(pr,p)=>{const flow=ctx.pipelines.get(pr.number);return flow?.p.sha===p.sha?flow:null;};
  ctx.pipelineFor=pipelineFor;
  const passedBefore=(p,step)=>step.id==='sync'?Boolean(p.onto):p.pushed||(step.id==='privacy'?privacyPassed(p):p[step.id]);
  ctx.passedBefore=passedBefore;
  function pipelineSteps(pr,p){
    const flow=ctx.pipelineFor(pr,p);
    if(flow&&!flow.done)return flow.steps;
    return STEPS.map(step=>({...step,status:ctx.passedBefore(p,step)?'passed':'pending'}));
  }
  ctx.pipelineSteps=pipelineSteps;
  const pipelineTitle=flow=>(flow.actions.includes('sync')?'Fix conflicts':'Push pipeline')+' · #'+flow.pr.number+' · '+(flow.p.sha||flow.pr.headRefOid).slice(0,8);
  ctx.pipelineTitle=pipelineTitle;
  function showPipeline(flow){
    ctx.s.overlay={title:ctx.pipelineTitle(flow),pipeline:flow,from:ctx.under()};
    ctx.s.column=ctx.s.row=ctx.s.scroll=0;ctx.paint();
  }
  ctx.showPipeline=showPipeline;
  // resumed is the background job of a console that closed. stay keeps the view.
  async function runPipeline(pr,p,actions,resumed,stay=false){
    if(!resumed){
      if(ctx.embed?.busy?.(pr))return ctx.show(ctx.embed.busy(pr));
      if(ctx.jobs(pr).length)return ctx.show('Wait for active work to finish.');
      if(ctx.occupied(p.provider))return ctx.show(busyText(p.provider,'development',ctx.agentJobs(p.provider))+'.');
    }
    const steps=(actions.includes('sync')?[SYNC,...STEPS]:STEPS).map(step=>{
      // A multi-step run skips checks that already passed for this commit.
      const passed=p.pushed||(step.id!=='push'&&(actions.length>1||!actions.includes(step.id))&&ctx.passedBefore(p,step));
      return {...step,status:passed?'passed':actions.includes(step.id)?'pending':'skipped',detail:passed?(step.id==='sync'?step.done:'Already passed for '+p.sha.slice(0,8)):undefined};
    });
    const flow={pr,p,steps,actions,log:'',halt:null,done:false};
    ctx.pipelines.set(pr.number,flow);
    const job={number:pr.number,issues:issuesOf(pr),role:'pipeline',phase:'Starting',started:resumed?.started||Date.now(),head:pr.headRefOid};
    const end=ctx.begin(p.provider,job);
    if(!resumed&&!stay)ctx.showPipeline(flow);
    const changed=()=>{
      ctx.history.delete(pr.number);
      job.phase=flow.phase||job.phase;
      if(flow.step&&job.step!==flow.step){job.step=flow.step;ctx.show('Push pipeline · '+steps.find(step=>step.id===flow.step).name+' running for #'+pr.number+'…');}
      if(ctx.s.overlay?.pipeline===flow)ctx.s.overlay.title=ctx.pipelineTitle(flow);
      ctx.paint();
    };
    let run;
    try{
      if(ctx.background)await ctx.background.pipeline(flow,{resumed,changed,started:job_=>{run=job_;job.background=true;}});
      else await runSteps(flow,{repo: ctx.repo,ready: ctx.ready,runProposal: ctx.runProposal,record: ctx.record,changed});
      p=flow.p;
    }finally{end();ctx.paint();}
    try{await ctx.afterPipeline(pr,p,actions,flow);}finally{run?.close();}
  }
  ctx.runPipeline=runPipeline;
  // Security needs a passed privacy check of the same commit.
  const checkSecurity=(pr,p)=>ctx.runPipeline(pr,p,privacyPassed(p)?['security']:['privacy','security']);
  ctx.checkSecurity=checkSecurity;
  async function afterPipeline(pr,p,actions,flow){
    const {steps}=flow;
    if(flow.done&&actions.includes('push'))await ctx.embed?.pushed(pr);
    await ctx.refresh();
    if(flow.done&&!actions.includes('push')&&ctx.s.overlay?.pipeline===flow){
      // A single check returns to the update menu so the next one can start.
      ctx.s.overlay=null;
      ctx.proposalMenu(ctx.selected()?.number===pr.number?ctx.selected():pr);
      const next=STEPS.find(step=>!ctx.passedBefore(workflow(ctx.repo,pr.number,true).read().proposal||{},step));
      ctx.show('✓ '+steps.filter(step=>actions.includes(step.id)).map(step=>step.name).join(' and ')+' passed for '+p.sha.slice(0,8)+
        (next?' · next: '+next.hint:'')+(actions.includes('tests')?' · b Live test':''));
    }else if(flow.done&&!actions.includes('push'))ctx.show('✓ Checks passed for '+p.sha.slice(0,8)+' · u to review the update');
    else if(flow.done)ctx.show('Pushed '+p.sha.slice(0,8)+' to '+p.branch+' · press v for a fresh review');
    else ctx.show('#'+pr.number+' · Pipeline halted at '+flow.halt.step+' · '+flow.halt.reason.split('\n')[0]);
  }
  ctx.afterPipeline=afterPipeline;
  // Merges the base branch, with an agent resolving any conflicts, then runs
  // the same checks and push as any other local update.
  const conflicted=pr=>pr.mergeable==='CONFLICTING';
  ctx.conflicted=conflicted;
  // Why the conflicts cannot be fixed now, or nothing.
  function conflictBlock(pr,state){
    if(ctx.jobs(pr).length)return 'PR #'+pr.number+' is being worked on. 2 shows it.';
    if(state.pending)return 'PR #'+pr.number+' waits for your decision · p, then U';
    if(awaitingUpdate(pr,state.proposal)&&state.proposal.onto)return 'The conflicts of #'+pr.number+' are fixed in a local update · p, then u to check and push it';
    return pr.other?ctx.editBlock(pr).reason:ctx.editable(pr)?'':'PR #'+pr.number+' cannot be edited here. Check that it is open, not a draft and from this repository.';
  }
  ctx.conflictBlock=conflictBlock;
  const canFixConflicts=(pr,state)=>ctx.conflicted(pr)&&!ctx.conflictBlock(pr,state);
  ctx.canFixConflicts=canFixConflicts;
  // Who can fix them. Unpushed commits live in one provider's checkout, so the
  // merge starts there.
  function conflictAgents(pr){
    const saved=workflow(ctx.repo,pr.number,true).read().proposal,own=awaitingUpdate(pr,saved)?saved.provider:null;
    const preferred=own||(pr.owners.length===1?pr.owners[0]:null);
    const available=local.filter(provider=>!ctx.occupied(provider)&&(!own||provider===own)).sort((a,b)=>Number(b===preferred)-Number(a===preferred));
    return {own,preferred,available};
  }
  ctx.conflictAgents=conflictAgents;
  const conflictTitle=pr=>'Fix conflicts of #'+pr.number+' with '+clean(pr.baseRefName||'the base branch');
  ctx.conflictTitle=conflictTitle;
  const agentTitle=(provider,{own,preferred})=>providerName(provider)+(provider===own?' · has the unpushed update':provider===preferred?' · author':'');
  ctx.agentTitle=agentTitle;
  // The last question before the work. The view you are in stays: the PR shows the
  // progress in its row and its flow, and u opens the steps.
  function pushChoice(pr,provider,start){
    const checks=['sync',...CHECKS];
    return {title:providerName(provider)+' merges '+clean(pr.baseRefName||'the base branch')+' into #'+pr.number+', then the privacy and security checks and the tests run',items:[
      ctx.pick('P','Push when all pass',()=>start(provider,[...checks,'push'])),
      ctx.pick('h','Hold for my review before pushing',()=>start(provider,checks))
    ]};
  }
  ctx.pushChoice=pushChoice;
  const syncPipeline=(pr,provider,actions)=>ctx.runPipeline(pr,{provider,branch:pr.headRefName,expected:pr.headRefOid,base:pr.baseRefOid},actions,undefined,true);
  ctx.syncPipeline=syncPipeline;
  // For the Issues console, which asks in its own menu. choose asks for the agent
  // like x here. Without it, provider or else the PR's own agent does the work.
  // Returns {reason}, or {title,items}, where the items of an agent have a menu.
  function conflictMenu(pr,{provider,choose=false}={}){
    const reason=ctx.embed?.busy?.(pr)||ctx.conflictBlock(pr,workflow(ctx.repo,pr.number,true).read());
    if(reason)return {reason};
    const agents=ctx.conflictAgents(pr),{own,preferred,available}=agents,chosen=choose?null:provider||preferred;
    if(!available.length)return {reason:(own?providerName(own)+' is busy.':local.length?'Every agent is busy.':'You chose no agent that works on this computer. Add one with branch-valet setup.')};
    if(chosen&&own&&chosen!==own)return {reason:providerName(own)+' has an unpushed update of #'+pr.number+', so it has to fix the conflicts.'};
    if(local.includes(chosen)&&!available.includes(chosen))return {reason:busyText(chosen,'development',ctx.agentJobs(chosen))+'. x lets you choose another agent.'};
    const start=async(provider,actions)=>{
      // The list of the Issues console can be a minute old.
      ctx.show('Reading #'+pr.number+'…');
      const fresh=await ctx.git.view(pr.number);
      if(fresh.mergeable==='MERGEABLE')return ctx.show('#'+pr.number+' has no conflicts now.');
      const reason=ctx.embed?.busy?.(fresh)||ctx.conflictBlock(fresh,workflow(ctx.repo,pr.number,true).read());
      if(reason)return ctx.show(reason);
      ctx.show('Fixing the conflicts of #'+pr.number+'…');
      return ctx.apart(()=>ctx.syncPipeline(fresh,provider,actions));
    };
    // An author such as Copilot or a person cannot do it here, so you choose.
    if(available.includes(chosen))return ctx.pushChoice(pr,chosen,start);
    return {title:ctx.conflictTitle(pr),items:available.map(provider=>({...ctx.pick(String(local.indexOf(provider)+1),ctx.agentTitle(provider,agents)),menu:ctx.pushChoice(pr,provider,start)}))};
  }
  ctx.conflictMenu=conflictMenu;
  function fixConflicts(pr){
    const agents=ctx.conflictAgents(pr),{own,available}=agents;
    if(!available.length)return ctx.show((own?providerName(own)+' is busy.':local.length?'Every agent is busy.':'You chose no agent that works on this computer. Add one with branch-valet setup.'));
    const start=(provider,actions)=>{
      ctx.closeMenu();
      return ctx.syncPipeline(pr,provider,actions);
    };
    ctx.push(ctx.conflictTitle(pr),available.map(provider=>ctx.pick(String(local.indexOf(provider)+1),ctx.agentTitle(provider,agents),()=>{
      const {title,items}=ctx.pushChoice(pr,provider,start);
      ctx.push(title,items);
    })));
  }
  ctx.fixConflicts=fixConflicts;
  function pipelineActions(flow){
    if(!flow||ctx.hasJob(flow.pr,'pipeline'))return [];
    const {p}=flow,pr=ctx.s.prs.find(item=>item.number===flow.pr.number)||flow.pr;
    if(flow.halt){
      const state=workflow(ctx.repo,pr.number,true).read();
      if(state.pending&&!state.decision)return [ctx.pick('U',pendingLabel(state.pending),()=>ctx.openRequest(pr))];
      return [ctx.pick('r','Retry from '+flow.halt.step,()=>{ctx.s.overlay=null;return ctx.runPipeline(pr,p,flow.actions);}),
        ...ctx.fixAction(pr,p.provider,{step:flow.halt.step,reason:flow.halt.reason,output:flow.log.slice(-6000)})];
    }
    if(flow.done&&flow.actions.includes('push'))return [ctx.newReview(pr)];
    return [];
  }
  ctx.pipelineActions=pipelineActions;
  // Requests a fresh review of the PR's current head.
  const newReview=pr=>ctx.reviewButton(pr,'New review',async()=>{
    ctx.s.overlay=null;await ctx.refresh();
    const fresh=ctx.selected();
    if(fresh?.number!==pr.number)return;
    ctx.closeMenu();return ctx.choose(fresh,'review');
  });
  ctx.newReview=newReview;
  // Manual live test of a checked commit: one session at a time. Esc stops it.
  function showLive(){
    ctx.s.overlay={title:'Live test · #'+ctx.s.live.pr.number+' · '+ctx.s.live.sha.slice(0,8),live:ctx.s.live};
    ctx.s.column=ctx.s.row=ctx.s.scroll=0;ctx.paint();
  }
  ctx.showLive=showLive;
  async function startLive(pr,source,proposal){
    if(ctx.s.live){ctx.showLive();return ctx.show('A live test is already running for #'+ctx.s.live.pr.number+'. Esc in its view stops it.');}
    ctx.closeMenu();
    ctx.s.live={pr,sha:source.sha,proposal,starting:true,phase:'Starting',started:Date.now()};
    const live=ctx.s.live;
    ctx.showLive();
    ctx.record(pr,'host','live test','Started for '+source.sha);
    try{
      const session=await ctx.liveTest(source,{onStage:phase=>{live.phase=phase;ctx.paint();}});
      if(ctx.s.live!==live)return session.stop();
      Object.assign(live,{session,starting:false,url:session.url,browser:session.browser});
      ctx.record(pr,'host','live test','Serving '+source.sha+' at '+session.url);
      if(live.log===undefined)live.log=await session.log();
    }catch(error){
      if(ctx.s.live!==live)return;
      ctx.s.live=null;
      ctx.record(pr,'host','live test','Failed · '+error.message);
      ctx.modal('Live test failed · #'+pr.number,diagnostic(error.stderr||error.message),null,proposal?ctx.fixAction(pr,proposal.provider,{step:'Live test',reason:diagnostic(error.message)}):[]);
    }
    ctx.paint();
  }
  ctx.startLive=startLive;
  async function stopLive(after){
    const live=ctx.s.live;
    if(!live)return;
    ctx.s.live=null;ctx.s.overlay=null;ctx.s.column=ctx.s.row=ctx.s.scroll=0;
    ctx.show('Stopping the live test for #'+live.pr.number+'…');
    await live.session?.stop();
    ctx.record(live.pr,'host','live test','Stopped');
    ctx.show('Live test for #'+live.pr.number+' stopped.');
    return after?.();
  }
  ctx.stopLive=stopLive;
  function liveActions(){
    const live=ctx.s.live;
    if(!live||live.starting)return [];
    const {pr,proposal}=live;
    return [
      ctx.pick('o','Open browser',async()=>{live.browser=await live.session.reopen();ctx.paint();}),
      ctx.pick('l','Refresh log',async()=>{live.log=await live.session.log();ctx.paint();}),
      ...(proposal&&!proposal.pushed?[ctx.pick('P','Stop and push',()=>ctx.stopLive(()=>ctx.runPipeline(ctx.selected()?.number===pr.number?ctx.selected():pr,proposal,STEPS.map(step=>step.id))))]:[]),
      ...(proposal?ctx.fixAction(pr,proposal.provider,{step:'Live test',reason:'The user found a problem while testing the app manually. Ask what they saw.'}).map(item=>({...item,action:()=>ctx.stopLive(item.action)})):[])
    ];
  }
  ctx.liveActions=liveActions;
  // For Auto Send: your test report or a request goes back, and the screen stays as it is.
  const sendTested=(pr,provider)=>ctx.apart(()=>ctx.fix(pr,provider,{automatic:true}));
  ctx.sendTested=sendTested;
  // For Auto Send: the review that a reviewer label asks for. failed gets why it stopped.
  const reviewLabeled=(pr,provider,failed)=>ctx.apart(()=>ctx.dispatch(pr,'review',provider,failed));
  ctx.reviewLabeled=reviewLabeled;
}

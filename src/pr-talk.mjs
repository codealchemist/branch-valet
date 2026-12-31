// Discussions of the PR console.
import {workflow} from './workflow.mjs';
import {chosen as local, providerName, block, requested, route, sameRevision, OUTSIDE_PR} from './pr-model.mjs';
import {diagnostic} from './pr-log.mjs';
import {issuesOf} from './issue-prs.mjs';
import {busyText} from './agent-capacity.mjs';
import {STEPS} from './push-pipeline.mjs';

export function attachTalk(ctx){
  // Opens a discussion with the original provider about the problem that halted the
  // work, which edit mode can fix in place. halt reaches the agent in review.json.
  function fixInDiscussion(pr,provider,halt){
    const fresh=ctx.s.prs.find(item=>item.number===pr.number)||pr;
    if(!ctx.talk)return ctx.show('Discussions are not available here.');
    const start=mode=>ctx.startDiscussion(fresh,provider,mode,halt?{halt}:{});
    ctx.push('Fix #'+pr.number+' in a discussion with '+providerName(provider)+' · choose the mode. Read-only changes nothing',[
      ctx.pick('1','Read-only',()=>start('read-only')),
      {...ctx.pick('e','Edit mode',()=>start('edit')),editLaunch:true,...ctx.blockedBy(ctx.editBlock(fresh))}
    ]);
  }
  ctx.fixInDiscussion=fixInDiscussion;
  const blockedBy=block=>block?{disabled:()=>true,...block}:{};
  ctx.blockedBy=blockedBy;
  const fixAction=(pr,provider,halt)=>ctx.talk?[ctx.pick('D','Fix in discussion',()=>{ctx.s.overlay=null;return ctx.fixInDiscussion(pr,provider,halt);})]:[];
  ctx.fixAction=fixAction;
  async function startDiscussion(pr,provider,mode='read-only',extra={}){
    if(ctx.embed?.busy?.(pr))throw Error(ctx.embed.busy(pr));
    // Reading takes a review slot, because it changes no code.
    const role='discussion',bucket=mode==='edit'?'development':'review';
    if(ctx.jobs(pr).length)throw Error('Work is already active.');
    if(ctx.occupied(provider,bucket))throw Error(busyText(provider,bucket,ctx.agentJobs(provider))+'.');
    ctx.closeMenu();
    const job={bucket,number:pr.number,issues:issuesOf(pr),role,started:Date.now(),head:pr.headRefOid,phase:''};
    let update=null;
    const end=ctx.begin(provider,job);
    const progress=phase=>{
      job.phase=phase;
      ctx.record(pr,provider,role,phase);
      ctx.show('#'+pr.number+' · '+provider+' '+mode+' discussion · '+phase+'…');
    };
    try{
      if(ctx.ready){
        progress('Checking provider readiness');
        await ctx.ready(provider);
      }
      progress('Loading reviews, comments and diff');
      const [comments,diff,issues]=await Promise.all([ctx.git.discussion(pr),ctx.git.diff(pr),ctx.git.linkedIssues(pr)]);
      progress('Verifying PR revision');
      const fresh=await ctx.git.view(pr.number);
      if(!sameRevision(pr,fresh)||fresh.state!=='OPEN')throw Error('PR changed. Refresh before discussing it.');
      if(fresh.outside)throw Error(OUTSIDE_PR);
      if(mode==='edit'&&(!ctx.editable(fresh)||fresh.headRefName!==pr.headRefName))throw Error('PR unavailable for editing. Refresh first.');
      const reports=Object.entries(ctx.s.reports.get(ctx.revision(pr))||{}).map(([role,entry])=>({
        role,provider:entry.provider,decision:entry.decision,published:!!entry.published,text:entry.text
      }));
      job.phase='Interactive discussion · '+mode;
      ctx.record(pr,provider,role,job.phase);
      await ctx.talk(provider,fresh,{...comments,issues,diff,reports,...extra},mode);
      ctx.record(pr,provider,role,'Discussion ended');
      update=mode==='edit'?workflow(ctx.repo,pr.number,true).read().proposal:null;
      if(!update)ctx.show('Returned from '+provider+' discussion on #'+pr.number);
    }catch(err){
      ctx.record(pr,provider,role,'Failed during '+job.phase+' · '+err.message);
      if(!ctx.openRequest(pr))ctx.modal('Discussion error #'+pr.number,diagnostic(err.message));
    }finally{end();await ctx.refresh();}
    if(!update)return;
    // New commits open in Review update. When the agent marked them ready, the
    // pipeline checks, pushes and comments right away, with every step on screen.
    const current=ctx.s.prs.find(item=>item.number===pr.number)||pr;
    ctx.proposalMenu(current);
    if(update.requested)return ctx.runPipeline(current,update,STEPS.map(step=>step.id));
    ctx.show(providerName(provider)+' left unpushed commits on #'+pr.number+' · s Security · t Tests · P Run checks and push');
  }
  ctx.startDiscussion=startDiscussion;
  // The mode comes first, then the agent. Both modes are always there, so that one you
  // cannot use now says why.
  function chooseDiscussion(pr){
    const [reviewer]=route(pr,'reviewer');
    const mode=(key,title,name,bucket,block)=>{
      const free=local.filter(provider=>!ctx.occupied(provider,bucket)).sort((a,b)=>Number(b===reviewer)-Number(a===reviewer));
      const blocked=block||(free.length?null:{note:'busy',reason:local.map(provider=>busyText(provider,bucket,ctx.agentJobs(provider))).join('. ')+'.'});
      const edit=name==='edit';
      return {...ctx.pick(key,title,()=>ctx.push((edit?'Edit':'Discuss')+' PR #'+pr.number+' · '+(edit?'the agent can change files and commit':'read-only'),free.map(provider=>({
        ...ctx.pick(String(local.indexOf(provider)+1),providerName(provider)+(provider===reviewer?' · reviewer':''),()=>ctx.startDiscussion(pr,provider,name)),editLaunch:edit
      })))),editLaunch:edit,...ctx.blockedBy(blocked)};
    };
    ctx.push('Discuss #'+pr.number+' · choose the mode. Read-only changes nothing',[
      mode('1','Read-only','read-only','review'),
      mode('e','Edit mode','edit','development',ctx.editBlock(pr))]);
  }
  ctx.chooseDiscussion=chooseDiscussion;
}

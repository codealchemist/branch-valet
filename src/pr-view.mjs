// Screens of the PR console: header, rows, details, and the text of each view.
import {approved, status as approvalStatus} from './approvals.mjs';
import {workflow, graph} from './workflow.mjs';
import {markdown, literalLines, textLines} from './markdown.mjs';
import {stripVTControlCharacters} from 'node:util';
import {duration, flowIcons, flowLines, flowSummary, nowLine} from './flow.mjs';
import {prettyDiff} from './diff-view.mjs';
import {awaitingUpdate, compactSteps, prTimeline, timelineLines} from './pr-flow.mjs';
import {loadingFrame, containerLabel, color, fillWidth, fitWidth, actionLines, listHelp, scrollHelp, menuButton, menuDivider, footerRow} from './dashboard.mjs';
import {AGENT_HELP, AGENTS_HINT, agentsHelp, agentsLine, agentsLines} from './agents-view.mjs';
import {chosen as local, providerName, copilotRequested, login, ci, clean, names, reviewState, needsChanges, requested, reviewerOf} from './pr-model.mjs';
import {container} from './pr-runtime.mjs';
import {jobFor, longStatus, turnText} from './turn-view.mjs';
import {updateNotice} from './updates.mjs';
import {headerLines, holding, pullJobs, pullStatus, quitNotice, rowStart, stateLines} from './running-work.mjs';
import {systemLine} from './system-failure.mjs';

export function attachView(ctx){
  function reviewLines(pr,columns){
    const lines=['',flowSummary(ctx.stepsFor(pr),{frame:'▶'})];
    for(const [provider,job] of ctx.jobs(pr))lines.push(color(loadingFrame()+' '+providerName(provider)+' '+job.role+' · '+(job.phase||'Starting')+' · '+ctx.elapsed(job),'1;33'));
    const p=workflow(ctx.repo,pr.number,true).read().proposal;
    if(awaitingUpdate(pr,p)&&(!p.expected||p.expected===pr.headRefOid)&&!ctx.jobs(pr).length)
      lines.push(color('Local update '+p.sha.slice(0,8)+' is not pushed yet · u Review update to test and push it','1;36'));
    return [...lines,'',...markdown(ctx.reviewText(pr),columns)];
  }
  ctx.reviewLines=reviewLines;
  function journeyLines(pr,columns){
    const state=workflow(ctx.repo,pr.number,true).read(),next=ctx.nextStep(pr,ctx.usable(ctx.prActions(pr)));
    const steps=ctx.stepsFor(pr,state),lines=['',...flowLines(ctx.s.allSteps?steps:compactSteps(steps),{width:columns}),''];
    if(next)lines.push(...literalLines(next,columns).map(line=>color(line,'1;36')),'');
    lines.push(color('History · newest first','1;36'));
    const events=prTimeline({pr,state,...ctx.historyOf(pr)});
    lines.push(...timelineLines(events,columns));
    if(state.stage)lines.push('',color('Latest agent run','1;36'),...literalLines(graph(state,{timeline:false,head:pr.headRefOid}),columns));
    return lines;
  }
  ctx.journeyLines=journeyLines;
  const elapsed=job=>duration(Date.now()-(job.started||Date.now()));
  ctx.elapsed=elapsed;
  function activity(pr){
    const lines=[];
    for(const [provider,job] of ctx.jobs(pr)){
      const scope=job.worker?'Test worker':'Shared '+providerName(provider)+' container';
      lines.push(providerName(provider)+' · '+job.role+' · '+ctx.elapsed(job),job.phase||'Starting');
      if(local.includes(provider))lines.push(scope+' · '+ctx.metrics(job.worker||container(provider)));
      if(job.head)lines.push('Commit '+job.head);
      lines.push('');
    }
    if(pr.legacyPending)lines.push('Issue review pending. '+(ctx.embed?'Its issue shows the progress.':'Check the Issues console for its progress.'));
    if(copilotRequested(pr)||ctx.s.pending.has(ctx.revision(pr)))lines.push('Copilot review requested on GitHub. Cloud resource usage is unavailable.');
    if(!lines.length)lines.push('No active tasks. Press Esc to return to the PR.');
    return lines.join('\n');
  }
  ctx.activity=activity;
  function liveLines(columns){
    const live=ctx.s.live;
    if(!live)return [];
    const lines=[''];
    if(live.starting)lines.push(color(loadingFrame()+' '+live.phase+' · '+ctx.elapsed(live),'33'));
    else{
      lines.push(color('Serving '+live.sha.slice(0,8)+' at '+live.url,'1;32'),
        live.browser?'Opened in a throwaway '+live.browser+' profile: no cookies, extensions or sign-ins.':
          'No Chromium-family browser found. Open the URL in a private window, or set DISPATCH_LIVE_BROWSER.');
    }
    lines.push('',...literalLines('The app runs in a sandboxed container with no internet access, from the commit that passed the checks. Esc stops the app and the relay.',columns));
    if(live.log)lines.push('',color('Dev server log','1;36'),...literalLines(clean(live.log).slice(-6000),columns));
    return lines;
  }
  ctx.liveLines=liveLines;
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
  ctx.pipelineLines=pipelineLines;
  // The last line while there is no message, never empty: why an option is off, what a menu
  // asks, or what to do next.
  function hint(item){
    const open=ctx.covered()?null:ctx.s.menus.at(-1),pr=ctx.selected();
    if(item&&ctx.off(item)&&item.reason)return item.reason;
    if(open?.panel)return AGENTS_HINT;
    if(open?.agent)return open.agent+' · '+containerLabel(ctx.stateOf(open.agent))+' · Esc back';
    if(open)return clean(open.ask||open.title);
    if(ctx.covered())return ctx.s.overlay.live?'Esc stops the live test.':ctx.single&&ctx.s.overlay.review?'Esc returns to the issues.':'Esc returns to the previous view.';
    if(ctx.s.overlay?.flow)return ctx.s.overlay.full?'f or Esc closes the flow.':'f full screen   Esc close flow';
    if(ctx.s.overlay?.jobs)return 'J or Esc closes the shared jobs.';
    if(!ctx.embed&&ctx.notice)return ctx.notice;
    if(!pr)return ctx.s.loading?'Reading the open pull requests.':'There are no open pull requests. Press r to look again.';
    if(ctx.jobs(pr).length)return 'Work on this pull request is running. Press O to follow it.';
    const keys=ctx.usable(ctx.prActions(pr));
    return ctx.nextStep(pr,keys)||(keys.has('v')?'Press v to review this pull request.':'Press f to see where this pull request is.');
  }
  ctx.hint=hint;
  function footerHelp(files,known){
    if(files)return files.reading?'↑↓ scroll   Space/PgDn PgUp page   Home/End   Tab or Esc choose file':'↑↓ file   Tab read diff   Wheel scroll   Space/PgDn PgUp page   Esc back';
    if(!ctx.covered()&&ctx.s.menus.at(-1)?.panel)return agentsHelp(known,ctx.panel());
    if(!ctx.covered()&&ctx.panel())return AGENT_HELP;
    if(ctx.s.menus.length&&!ctx.covered())return listHelp('PR',{submenu:true});
    if(!ctx.listed())return scrollHelp(ctx.s.overlay.flow?'f/Esc close flow':ctx.s.overlay.jobs?'J/Esc back':'Esc back');
    if(ctx.reading())return scrollHelp(ctx.s.overlay?'z choose PR   Esc close flow':'z/Esc choose PR');
    return listHelp('PR',{views:ctx.embed?.move&&(ctx.embed.header?.().tabs?.items.length||true),submenu:Boolean(ctx.s.menus.length)});
  }
  function header(width,height){
    const top=ctx.embed?.header?.(),name=(ctx.embed?'Pull requests  ':'PR Dispatcher  ')+ctx.repo+'  |  '+ctx.s.prs.length+' open';
    // The Issues console keeps Auto Send and the number of agents. The jobs stay on J.
    const out=top?headerLines({update:updateNotice(),...top,title:name,running:ctx.running(),wait:ctx.waiting(),system:systemLine(ctx.repo),updated:ctx.s.updated,polling:ctx.s.loading,frame:loadingFrame(),limit:height<24?1:3,list:false},width):
      [color(ctx.field((ctx.running()?loadingFrame()+' ':'')+(ctx.single?ctx.embed.heading:name)+'  |  '+ctx.s.busy.size+' active  |  '+(ctx.s.loading?'loading':ctx.s.updated),width),'1;36')];
    const line=!top&&ctx.waiting();
    if(line)out.push(color(ctx.shorten(line,width),'1;93'));
    return {out,top};
  }
  function rowStatus(item){
    const active=ctx.jobs(item),running=active[0];
    const reports=ctx.s.reports.get(ctx.revision(item));
    const both=active.length>1||(ctx.pending(item)&&running?.[1].role==='test');
    const state=reviewState(item),review=reports?.review;
    const saved=workflow(ctx.repo,item.number,true).read(),held=approvalStatus(saved);
    const elsewhere=ctx.embed?.issueWork?.(item);
    const long=running&&longStatus(jobFor(ctx.repo,'pr',item.number))||elsewhere&&longStatus(jobFor(ctx.repo,'issue',elsewhere.issue));
    if(held)return held;
    if(long&&!ctx.heldRole(item))return long.short+' · '+(running?running[0]:'issue '+elsewhere.kind);
    if(ctx.heldRole(item))return 'Privacy [U]';
    if(both)return 'review + test';
    if(running)return ['pipeline','proposal'].includes(running[1].role)?pullStatus(running[1]).short:running[1].role+' · '+running[0];
    if(elsewhere)return 'issue '+elsewhere.kind;
    if(ctx.pending(item))return item.legacyPending?'issue review':'Copilot queued';
    if(ctx.embed?.paused?.(item))return 'paused';
    if(item.rounds?.used&&(item.rounds.blocked||item.rounds.done&&state==='new commits'))return 'your turn '+item.rounds.used+'/'+item.rounds.limit;
    if(requested(item))return ctx.embed?.returns?.(item)?'changes queued':'changes asked';
    if(needsChanges(item))return 'test: fix';
    if(review&&!review.published)return 'not posted [L]';
    if(state!=='unattended')return state;
    if(review?.published)return review.decision==='APPROVE'?'advisory OK':'advisory fixes';
    if(reports?.test)return reports.test.tests.ok?'tests passed':'tests failed';
    return state;
  }
  function prRow(item,pr,compact,statusWidth,width){
    const active=ctx.jobs(item),running=active[0];
    const reports=ctx.s.reports.get(ctx.revision(item));
    const both=active.length>1||(ctx.pending(item)&&running?.[1].role==='test');
    const saved=workflow(ctx.repo,item.number,true).read(),held=approvalStatus(saved);
    const elsewhere=ctx.embed?.issueWork?.(item);
    const long=running&&longStatus(jobFor(ctx.repo,'pr',item.number))||elsewhere&&longStatus(jobFor(ctx.repo,'issue',elsewhere.issue));
    const raw=rowStatus(item);
    const status=raw==='changes'?'changes needed':raw==='comment'?'read comment':raw==='new commits'?'needs re-review':raw;
    const steps=ctx.stepsFor(item,saved),tests=steps.find(step=>step.short==='Tests').status;
    const reviewing=active.find(([,job])=>job.role==='review')?.[0]||(elsewhere?.kind==='review'?elsewhere.provider:'');
    const reviewer=reviewing||reviewerOf(item)||'—';
    const testsText={pending:'waiting',skipped:'—'}[tests]||tests;
    const working=Boolean(running||elsewhere);
    const wide=!held&&!long&&!ctx.heldRole(item)&&!both&&running&&pullStatus(running[1]).wide;
    const columns=compact?ctx.field(ctx.shorten(reviewer,11),12):ctx.field(item.owners.join('/')||'?',10)+
      ctx.field(ctx.shorten(reviewer,12),13)+ctx.field(testsText,10)+ctx.field(ci(item)==='none'?'no CI':ci(item),9);
    const row=rowStart(item.number,item===pr,working&&loadingFrame(),{width:8})+columns+ctx.field(flowIcons(steps.slice(0,5)),11)+ctx.field(status,statusWidth)+(ctx.untyped(item)?'? ':'')+item.title;
    const tone=working?'1;33':status==='paused'?'35':ci(item)==='failed'||status.startsWith('your turn')||['changes needed','advisory fixes','not posted [L]','test: fix','changes asked'].includes(status)?'31':
      status==='draft'?'90':status==='approved'?'32':'36';
    return {status,wide,line:color(fillWidth(clean(row).replaceAll('\n',' '),width),item===pr?'30;103':tone)};
  }
  function detailsPane(pr,d,files,inPanel,known,columns,plain,rich,report){
    const fileDiff=files&&prettyDiff(files.diff,columns,{header:false});
    const task=ctx.s.overlay?.task;
    const entry=ctx.s.overlay?.report;
    const details=inPanel?agentsLines(known,inPanel.at,columns):files?fileDiff.lines:ctx.s.overlay?.flow?ctx.journeyLines(ctx.s.prs.find(x=>x.number===ctx.s.overlay.flow.number)||ctx.s.overlay.flow,columns):ctx.s.overlay?.review?ctx.reviewLines(ctx.s.prs.find(x=>x.number===ctx.s.overlay.review.number)||ctx.s.overlay.review,columns):ctx.s.overlay?.diff?prettyDiff(ctx.s.overlay.text||'No textual diff.',columns).lines:ctx.s.overlay?.live?ctx.liveLines(columns):ctx.s.overlay?.pipeline?ctx.pipelineLines(ctx.s.overlay.pipeline,columns):task?plain(ctx.activity(ctx.s.prs.find(x=>x.number===task.number)||task)):
      entry?[
        ...(entry.decision?[...plain(ctx.s.overlay.text.split('\n')[0]),'']:[]),
        ...rich(entry.text),
        ...(entry.tests?['',...plain('Local test log (excluded from comment)\n'+entry.tests.log)]:[])
      ]:ctx.s.overlay?plain(ctx.s.overlay.jobs?ctx.stats.queue():ctx.s.overlay.text):d?[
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
    return {details,fileDiff};
  }
  function render(width,height){
    ctx.home();
    if(ctx.s.approval)return ctx.s.approval.render(Math.max(1,width),height);
    const pr=ctx.selected(),d=ctx.s.details;
    width=Math.max(1,width);
    const measure=line=>stripVTControlCharacters(line).length;
    const rule=color('─'.repeat(width),'90');
    const rows=ctx.menu();
    ctx.s.row=Math.min(ctx.s.row,rows.length-1);
    ctx.s.column=Math.min(ctx.s.column,rows[ctx.s.row].length-1);
    const known=ctx.agentList(),button=rows.at(-1)[0]?.action===ctx.openAgents&&rows.at(-1)[0],inPanel=!ctx.covered()&&ctx.panel();
    const buttonRows=(button?rows.slice(0,-1):rows).map((row,i)=>{
      const index=i===ctx.s.row?ctx.s.column:0;
      const buttons=row.map((item,j)=>menuButton({
        shortcut:item.key??item.shortcut,active:item.active,disabled:ctx.off(item),editLaunch:item.editLaunch,label:ctx.shorten((item.title??item.label)+(ctx.off(item)&&item.title?' · '+(item.note||'busy'):''),Math.max(1,width-(item.key??item.shortcut).length-7))
      },i===ctx.s.row&&j===index));
      return {buttons,index};
    });
    const actions=actionLines(buttonRows,width,height,measure);
    const files=ctx.fileView();
    const footer=[menuDivider(width,ctx.s.menus.map(m=>m.parent)),...actions,...(known.length?[agentsLine(known,{width,button:button?{shortcut:'a'}:undefined,selected:Boolean(button)&&ctx.s.row===rows.length-1,blender:ctx.blender()})]:[]),ctx.shorten(footerHelp(files,known),width),
      ...(ctx.work.leaving?[ctx.shorten(quitNotice(pullJobs(holding(ctx.s.busy)),width,rows.flat().some(item=>item.key==='g')?'Press Esc, then g,':'Press g'),width)]:[]),
      ctx.field(ctx.s.message||ctx.hint(rows[ctx.s.row]?.[ctx.s.column]),width).trimEnd()].map((line,i,lines)=>footerRow(line,width,i===lines.length-1));
    const compact=width<85;
    const {out,top}=header(width,height);
    if(ctx.listed()){
      const lines=ctx.stats.lines(height-footer.length-out.length-5).map(line=>color(ctx.shorten(line,width),'36'));
      if(top)out.splice(top.tabs?2:1,0,...lines);else out.push(...lines);
    }
    const room=height-footer.length-out.length-2;
    const count=!ctx.listed()?0:Math.max(0,Math.min(ctx.s.prs.length,Math.ceil(room/3),room-2));
    const start=Math.max(0,Math.min(ctx.s.index-Math.floor(count/2),ctx.s.prs.length-count));
    const visible=ctx.s.prs.slice(start,start+count);
    const list=visible.map(item=>{
      const active=ctx.jobs(item),running=active[0];
      const reports=ctx.s.reports.get(ctx.revision(item));
      const both=active.length>1||(ctx.pending(item)&&running?.[1].role==='test');
      const saved=workflow(ctx.repo,item.number,true).read(),held=approvalStatus(saved);
      const elsewhere=ctx.embed?.issueWork?.(item);
      const long=running&&longStatus(jobFor(ctx.repo,'pr',item.number))||elsewhere&&longStatus(jobFor(ctx.repo,'issue',elsewhere.issue));
      const raw=rowStatus(item);
      const status=raw==='changes'?'changes needed':raw==='comment'?'read comment':raw==='new commits'?'needs re-review':raw;
      return {item,status,wide:!held&&!long&&!ctx.heldRole(item)&&!both&&running&&pullStatus(running[1]).wide};
    });
    // The Review column only grows for a text that asks for it. The titles give way.
    const statusWidth=Math.max(16,...list.map(row=>row.wide?row.status.length+1:0));
    if(ctx.listed())out.push(rule,color(ctx.shorten((compact?'   #    REVIEWER    Y S T P R  ':
      '   #    AUTHOR    REVIEWER     TESTS     CI       Y S T P R  ')+'REVIEW'.padEnd(statusWidth)+'TITLE',width),'1;36'));
    for(const {item} of list)out.push(prRow(item,pr,compact,statusWidth,width).line);
    const caption=ctx.field(' '+(inPanel?'Agents':ctx.s.overlay?.title||ctx.s.menus.at(-1)?.title||'PR details')+' ',width).trimEnd()+' ';
    const left=Math.max(0,Math.floor((width-caption.length)/2));
    const captionAt=out.length;
    out.push(color(('─'.repeat(left)+caption+'─'.repeat(width)).slice(0,width),'90'));
    // Keep active work for the selected PR visible above its details.
    if(ctx.s.overlay?.flow&&!inPanel){
      const shown=ctx.s.prs.find(item=>item.number===ctx.s.overlay.flow.number)||ctx.s.overlay.flow,elsewhere=ctx.embed?.issueWork?.(shown),rows=height-out.length-footer.length-4;
      const now=nowLine(ctx.stepsFor(shown))||(elsewhere?{before:loadingFrame()+' Now  ',phase:elsewhere.text,after:''}:null);
      if(now)out.push(...stateLines(now,width-2,textLines,rows).map(line=>color('  '+line,'1;33')));
    }
    if(pr&&!ctx.s.overlay&&!ctx.fileView()&&!inPanel){
      if(!ctx.s.menus.length)out.push(ctx.shorten('  '+flowSummary(ctx.stepsFor(pr),{frame:'▶'})+'   f Flow',width));
      // Whole, on more rows when one is too short, but the details keep some rows.
      for(const [provider,job] of ctx.jobs(pr))out.push(...stateLines({before:loadingFrame()+' '+providerName(provider)+' '+job.role+' · ',phase:clean(job.phase||'Starting').replace(/\s+/g,' '),after:' · '+ctx.elapsed(job)+'   O Activity'},
        width-2,textLines,height-out.length-footer.length-4).map(line=>color('  '+line,'1;33')));
      const turn=(on,number)=>{const text=turnText(jobFor(ctx.repo,on,number));if(text)out.push(...stateLines({before:'  ',phase:text,after:''},width-2,textLines,height-out.length-footer.length-4).map(line=>color('  '+line,'33')));};
      if(ctx.jobs(pr).length)turn('pr',pr.number);
      if(ctx.pending(pr)&&!ctx.jobs(pr).length)out.push(color(ctx.shorten('  '+loadingFrame()+' '+(pr.legacyPending?'Issue review pending':'Copilot review requested · waiting for GitHub'),width),'1;33'));
      const elsewhere=ctx.embed?.issueWork?.(pr);
      if(elsewhere){out.push(color(ctx.shorten('  '+loadingFrame()+' '+elsewhere.text,width),'1;33'));turn('issue',elsewhere.issue);}
      const paused=!elsewhere&&ctx.embed?.paused?.(pr);
      if(paused)out.push(color(ctx.shorten('  Paused · Space resumes it',width),'1;35'));
      const next=!paused&&!ctx.s.menus.length&&!ctx.jobs(pr).length&&!ctx.pending(pr)&&ctx.nextStep(pr,ctx.usable(rows.flat()));
      if(next)out.push(color(ctx.shorten('  '+next,width),'1;36'));
      if(ctx.untyped(pr))out.push(color(ctx.shorten('  '+ctx.types.hint(pr.number),width),'33'));
    }
    const report=pr&&ctx.s.reports.get(ctx.revision(pr));
    const columns=Math.max(1,width-2);
    const plain=value=>literalLines(value,columns);
    const rich=value=>markdown(value,columns);
    const space=Math.max(0,height-out.length-footer.length);
    if(files && space){
      // Short lists take only the rows they need. The diff gets the rest.
      const listHeight=Math.max(1,Math.min(files.paths.length,Math.floor(space/2)));
      const first=Math.max(0,Math.min(files.index-Math.floor(listHeight/2),files.paths.length-listHeight));
      const list=files.paths.slice(first,first+listHeight).map((path,i)=>{
        const active=first+i===files.index;
        const line=ctx.field((active?'> ':'  ')+path,width);
        return active?color(line,files.reading?'1;36':'30;103'):line;
      });
      if(!list.length)list.push('No changed files.');
      out.push(...list);
      if(files.paths.length && space>listHeight)
        out.push('');
    }
    const {details,fileDiff}=detailsPane(pr,d,files,inPanel,known,columns,plain,rich,report);
    const remaining=Math.max(0,height-out.length-footer.length);
    ctx.s.scroll=Math.min(ctx.s.scroll,Math.max(0,details.length-remaining));
    ctx.s.page=remaining;
    // Say how much there is to read and where this page sits in it.
    const position=details.length>remaining?(ctx.s.scroll+1)+'–'+Math.min(details.length,ctx.s.scroll+remaining)+' of '+details.length:'';
    if(files&&files.paths.length&&space>1){
      const suffix=(fileDiff.added||fileDiff.removed?' · +'+fileDiff.added+' −'+fileDiff.removed:'')+(position?' · '+position:'')+' ';
      const path=ctx.shorten('─ Diff · '+clean(files.paths[files.index]).replaceAll('\n',' '),Math.max(1,width-suffix.length));
      out[out.length-1]=color(fitWidth((path+suffix).padEnd(width,'─'),width),files.reading?'30;103':'1;36');
    }else if(!files&&(position||ctx.reading())){
      const title=ctx.shorten(' '+clean(inPanel?'Agents':ctx.s.overlay?.title||ctx.s.menus.at(-1)?.title||'PR details').replaceAll('\n',' '),Math.max(1,width-position.length-4))+(position?' · '+position:'')+' ';
      const start=Math.max(0,Math.floor((width-title.length)/2));
      out[captionAt]=color(('─'.repeat(start)+title+'─'.repeat(width)).slice(0,width),ctx.reading()?'30;103':'90');
    }
    out.push(...details.slice(ctx.s.scroll,ctx.s.scroll+remaining).map(line=>'  '+line));
    while(out.length<height-footer.length)out.push('');
    ctx.s.paneTop=captionAt-Math.max(0,out.length+footer.length-height);
    return [...out,...footer].slice(-height).map(line=>fitWidth(line,width)).join('\n');
  }
  ctx.render=render;
}

import {handoffContext,prNoteSources} from './handoff.mjs';
import {approvalView,status as approvalStatus} from './approvals.mjs';
import {workflow,graph} from './workflow.mjs';
import {markdown,literalLines} from './markdown.mjs';
import {stripVTControlCharacters} from 'node:util';
import {securityScreen} from './security-screen.mjs';
import {loadingFrame,containerLabel,color,fitButtons,menuButton,menuDivider,footerRow} from './dashboard.mjs';
import {local,copilotRequested,login,assignments,roleKey,block,ci,clean,names,reviewState,route,sameRevision} from './pr-model.mjs';
import {diagnostic} from './pr-log.mjs';
import {resourceStats} from './resource-stats.mjs';
import {container,proposalAction} from './pr-runtime.mjs';

const revision=pr=>[pr.number,pr.headRefOid,pr.baseRefOid].join('/');
const shorten=(text,width)=>text.length<=width?text:text.slice(0,width-1)+'…';
const field=(value,width)=>shorten(clean(value).replaceAll('\n',' '),width).padEnd(width);
const pick=(key,title,action)=>({key,title,action});
const providerName=name=>name.charAt(0).toUpperCase()+name.slice(1);
export function createConsole({repo,talk,log,git,analyze,runTests,rework,paint,quit,open,status,ready,manage,usage,runProposal=proposalAction}) {
  const s={prs:[],index:0,details:null,overlay:null,scroll:0,menus:[],row:0,column:0,
    reports:new Map(),busy:new Map(),pending:new Set(),message:'Loading open PRs…',loading:false,updated:'—'};
  const activeJobs=()=>[...s.busy].map(([key,job])=>[job.provider??key,job]);
  const occupied=(provider,role,pr)=>activeJobs().some(([owner,job])=>owner===provider&&
    !(local.includes(provider)&&role==='review'&&job.role==='review'&&job.number!==pr?.number));
  const jobs=pr=>activeJobs().filter(([,job])=>job.number===pr.number);
  const hasJob=(pr,role)=>jobs(pr).some(([,job])=>job.role===role);
  const pending=pr=>pr.legacyPending||copilotRequested(pr)||s.pending.has(revision(pr));
  const locked=(pr,role)=>hasJob(pr,role)||(role==='review'&&pending(pr));
  const selected=()=>s.prs[s.index];
  const show=text=>{s.message=clean(text).replaceAll('\n',' ');paint();};
  const closeMenu=()=>{s.menus=[];s.column=s.row=0;};
  let invoking,commands=0;
  const running=()=>Boolean(commands||s.busy.size||s.loading);
  const push=(title,items)=>{s.menus.push({title,items,parent:invoking?.title||title});s.column=s.row=0;paint();};
  const back=()=>{
    if(s.overlay){s.overlay=null;s.column=s.row=s.scroll=0;}
    else if(s.menus.length){if(fileView())s.scroll=0;s.menus.pop();s.column=s.row=0;}
    s.message='';paint();
  };
  const modal=(title,text,task,actions=[])=>{s.overlay={title,text,task,actions};s.column=s.row=s.scroll=0;paint();};
  const fail=err=>show('Error · '+diagnostic(err.message));
  const logErrors=new Map();
  function record(pr,provider,role,message){
    try{log?.record(pr,provider,role,message);}
    catch(err){logErrors.set(pr.number,'Log write failed · '+diagnostic(err.message));}
  }
  function logs(pr){
    const events=log.read(pr.number);
    if(logErrors.has(pr.number))events.unshift(logErrors.get(pr.number));
    modal('Logs #'+pr.number+' · newest first',events.join('\n\n')||'No recorded events for this PR.');
    s.overlay.reload=()=>logs(pr);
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
  function elapsed(job){
    const seconds=Math.max(0,Math.floor((Date.now()-(job.started||Date.now()))/1000));
    return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  }
  function activity(pr){
    const lines=[];
    for(const [provider,job] of jobs(pr)){
      const scope=job.worker?'Test worker':'Shared '+providerName(provider)+' container';
      lines.push(providerName(provider)+' · '+job.role+' · '+elapsed(job),job.phase||'Starting');
      if(local.includes(provider))lines.push(scope+' · '+metrics(job.worker||container(provider)));
      if(job.head)lines.push('Commit '+job.head);
      lines.push('');
    }
    if(pr.legacyPending)lines.push('Issue Dispatcher review pending. Check the Issues console for its progress.');
    if(copilotRequested(pr)||s.pending.has(revision(pr)))lines.push('Copilot review requested on GitHub. Cloud resource usage is unavailable.');
    if(!lines.length)lines.push('No active tasks. Press Esc to return to the PR.');
    return lines.join('\n');
  }
  function reconcile(pr){
    if(!s.pending.has(revision(pr)))return;
    if(copilotRequested(pr)||pr.reviews.some(x=>x.commit?.oid===pr.headRefOid&&
       ['copilot','copilot-pull-request-reviewer'].includes(login(x.author))))s.pending.delete(revision(pr));
  }
  function summary(provider){
    const state=states[provider];
    return providerName(provider)+' '+containerLabel(state)+(state?.auth===false?' · Setup needed':state?.auth?' · Signed in':'');
  }
  async function operate(provider,action){
    if(action==='details'||action==='activity'){
      return modal(providerName(provider)+' '+action,await manage(provider,action));
    }
    if(occupied(provider))throw Error(provider+' is busy.');
    s.busy.set(provider,{role:action});
    show(provider+' · '+action+'…');
    try{
      await manage(provider,action);
      show(provider+' · '+action+' finished');
    }finally{
      await check(provider);
      s.busy.delete(provider);paint();
    }
  }
  function controls(provider){
    const actions=['start','stop','details','shell','setup','activity'];
    push('Shared '+provider+' containers',actions.map((action,i)=>pick(String(i+1),providerName(action),()=>{
      if(action==='stop')return push('Stop shared '+provider+' agent and proxy?',[
        pick('y','Confirm stop',()=>{back();return operate(provider,action);})]);
      return operate(provider,action);
    })).filter(item=>!occupied(provider)||['3','6'].includes(item.key)));
    return check(provider);
  }
  let seq=0;
  async function details(){
    const request=++seq,pr=selected();
    s.details=null;
    if(!pr)return;
    const fresh=await git.view(pr.number);
    if(request!==seq||selected()?.number!==pr.number)return;
    if(!sameRevision(pr,fresh)||pending(pr)!==pending(fresh))closeMenu();
    reconcile(fresh);s.details=fresh;s.prs[s.index]=fresh;paint();
  }
  async function refresh(){
    if(s.loading)return;
    s.loading=true;paint();
    try{
      const prs=await git.list(),old=selected();
      prs.forEach(reconcile);s.prs=prs;
      if (!prs.length || !old) s.column=s.row=0;
      s.index=Math.max(0,prs.findIndex(x=>x.number===old?.number));
      if(old&&(!selected()||!sameRevision(old,selected())||pending(old)!==pending(selected()))){closeMenu();s.scroll=0;}
      s.updated=new Date().toLocaleTimeString();
      if(s.message==='Loading open PRs…')s.message='';
      await details();
    }catch(err){fail(err);}
    finally{s.loading=false;paint();}
  }
  function move(delta){
    const view=fileView();
    if(view){
      const index=Math.min(view.paths.length-1,Math.max(0,view.index+delta));
      if(index>=0&&index!==view.index)return selectFile(view,index);
      return;
    }
    if(s.menus.length||s.overlay)return;
    s.index=Math.max(0,Math.min(s.prs.length-1,s.index+delta));
    s.row=s.column=s.scroll=0;s.message='';details().catch(fail);paint();
  }
  async function checkedDiff(pr){
    const diff=await git.diff(pr);
    const fresh=await git.view(pr.number);
    if(!sameRevision(pr,fresh))throw Error('PR changed while fetching the diff. Refresh first.');
    return clean(diff);
  }
  function save(pr,role,entry){
    const id=revision(pr);
    s.reports.set(id,{...s.reports.get(id),[role]:entry});
  }
  async function dispatch(pr,role,provider){
    const id=revision(pr),key=roleKey(role);
    const reason=block(pr,role,provider);
    if(reason)throw Error(reason);
    if(occupied(provider,role,pr))throw Error(provider+' already has a PR job.');
    if(hasJob(pr,'fix')||hasJob(pr,role))throw Error('Already running.');
    if(role==='review'&&s.pending.has(id))throw Error('Copilot already requested for this revision.');
    const job={number:pr.number,role,started:Date.now(),head:pr.headRefOid,phase:'Checking assignment'};
    record(pr,provider,role,job.phase);
    const stage=(phase,worker)=>{record(pr,provider,role,phase);job.phase=phase;job.worker=worker;paint();void sample();};
    const jobKey=local.includes(provider)&&role==='review'?provider+'-review-'+pr.number:provider;
    job.provider=provider;
    s.busy.set(jobKey,job);closeMenu();void sample();
    show('Preparing '+provider+' '+role+' for #'+pr.number);
    try {
      if(ready&&local.includes(provider))await ready(provider);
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
          record(pr,provider,role,'Tests exited '+tests.code+(tests.ok?'':'\n'+tests.log.slice(-1500)));
          save(pr,role,{provider,tests,text:'Test output only. Provider report pending.'});
        }
        let discussion;
        if(role==='review'){
          stage('Loading discussion findings');
          const conversation=await git.discussion?.(fresh);
          discussion={
            handoff:handoffContext(repo,prNoteSources(repo,fresh.number,fresh.closingIssuesReferences)),
            comments:conversation?.comments||[],inline:conversation?.inline||[],reviews:fresh.reviews||[]
          };
        }
        stage(role==='review'?'Reviewing diff':'Analyzing test results');
        show('Waiting for '+provider+' on #'+pr.number);
        const text=await analyze(provider,fresh,role,diff,tests?'Exit status '+tests.code+'\n'+tests.log:'',discussion);
        const entry={provider,tests,text,complete:true};
        save(pr,role,entry);
        if(role==='review'){
          const match=/^(APPROVE|REQUEST_CHANGES)\r?\n([\s\S]+)$/.exec(text.trim());
          if(!match||!match[2].trim()){
            entry.complete=false;
            throw Error('Missing or invalid review decision. Inspect Reports and re-review.');
          }
          entry.decision=match[1];
          entry.text=match[2].trim();
          stage('Posting '+entry.decision+' to GitHub');
          return await publish(pr,role,entry,true);
        }
        const after=await git.view(pr.number);
        if(!sameRevision(pr,after))throw Error('PR changed. The old report cannot be posted.');
        record(pr,provider,role,'Local report ready');
        show('Report ready for #'+pr.number+' · e to inspect');
      }
    }catch(err){
      record(pr,provider,role,'Failed during '+job.phase+' · '+err.message);
      show('#'+pr.number+' · '+diagnostic(err.message));
      if(selected()?.number===pr.number)modal('Dispatch error',diagnostic(err.message));
    }finally{
      s.busy.delete(jobKey);paint();await refresh();
    }
  }
  async function publish(pr,role,entry,automatic=false){
    if(entry.published||entry.posting||!entry.complete)return;
    if(!automatic&&locked(pr,role))throw Error('Wait for the current task to finish.');
    entry.posting=true;
    if(!automatic)record(pr,entry.provider,role,'Posting '+(entry.decision||'comment')+' to GitHub');
    try{
      await postReport(pr,role,entry);
      record(pr,entry.provider,role,'Posted '+(entry.decision||'comment')+' on GitHub');
    }catch(err){
      if(!automatic)record(pr,entry.provider,role,'Publication failed · '+err.message);
      throw err;
    }
    finally{entry.posting=false;}
    if(!automatic)await refresh();
  }
  async function postReport(pr,role,entry){
    const fresh=await git.verify(pr,role,entry.provider);
    const key=roleKey(role);
    if(route(fresh,key).join()!==entry.provider)throw Error('Assignment changed. Review it first.');
    const body='**'+providerName(entry.provider)+' '+role+(entry.decision?' · '+entry.decision:'')+'** · '+pr.headRefOid+
      (entry.tests?'\n\nTest command '+(entry.tests.ok?'passed':'did not pass')+'.':'')+'\n\n'+entry.text;
    if(body.length>60000)throw Error('Report too long to post.');
    const event=await git.review(fresh,body,role,entry.provider,entry.decision);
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
  const reviewBusyMessage='Review already running or requested. Press a for activity.';
  function reviewButton(pr,title,action){
    return {...pick('r',title,action),disabled:()=>locked(pr,'review'),reason:route(pr,'reviewer').length>1?'Resolve duplicate reviewer labels with Labels first.':reviewBusyMessage};
  }
  function choose(pr,role){
    const key=roleKey(role),choices=assignments[key];
    if(role==='review'){
      if(locked(pr,'review'))return show(reviewBusyMessage);
      const assigned=route(pr,key);
      if(assigned.length>1)return show('Resolve duplicate reviewer labels with Labels first.');
      if(assigned.length)return dispatch(pr,role,assigned[0]);
    }
    push('Start '+role+' on #'+pr.number,choices.map((provider,i)=>{
      const why=block(pr,role,provider);
      if(why||occupied(provider,role,pr))return null;
      return pick(String(i+1),providerName(provider),()=>dispatch(pr,role,provider));
    }).filter(Boolean));
  }
  function labels(pr){
    push('Assign PR label',Object.entries(assignments).map(([key,providers],i)=>pick(String(i+1),key==='agent'?'Author':providerName(key),()=>{
      push('Set '+key,providers.map((provider,j)=>pick(String(j+1),key+':'+provider,async()=>{
        closeMenu();
        const fresh=await git.view(pr.number);
        if(!sameRevision(pr,fresh))throw Error('Revision changed. Refresh.');
        if(key!=='agent'){
          const reason=block(fresh,key==='reviewer'?'review':'test',provider);
          if(reason)throw Error(reason);
        }
        if(jobs(pr).length||pending(fresh))throw Error('Assignment is locked during active work.');
        const previous=route(pr,key),current=route(fresh,key);
        if(previous.length!==current.length||previous.some((value,i)=>value!==current[i]))
          throw Error('Assignment changed. Refresh and check the labels.');
        if(current.length!==1||current[0]!==provider)await git.assign(fresh,key,provider);
        show('Assigned '+key+':'+provider);await refresh();
      })));
    })));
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
    return assigned.length<=1&&options.some(p=>!occupied(p,role,pr)&&!block(pr,role,p));
  }
  function runnableAssignments(pr){
    return ['review','test'].filter(role=>canStart(pr,role))
      .map(role=>({role,provider:route(pr,roleKey(role))[0]}))
      .filter(({role,provider})=>provider&&!occupied(provider,role,pr)&&!block(pr,role,provider));
  }
  function openRequest(pr){
    const store=workflow(repo,pr.number,true);
    const state=store.read();
    if(!state.pending||state.decision||s.approval)return false;
    s.overlay=null;
    s.approval=approvalView(store);
    s.approval.pr=pr;
    paint();
    return true;
  }
  function resumeDecision(pr){
    const state=workflow(repo,pr.number,true).read();
    if(state.pending?.origin==='proposal'&&state.decision?.allowed.length)
      return proposalMenu(pr)('security');
    if(['edit','proposal'].includes(state.pending?.origin))
      return startDiscussion(pr,state.provider,'edit');
    return fix(pr,state.provider);
  }
  const awaitingUpdate=(pr,proposal)=>proposal&&!proposal.pushed&&proposal.sha!==pr.headRefOid;
  async function fix(pr,provider){
    if(awaitingUpdate(pr,workflow(repo,pr.number,true).read().proposal)){
      proposalMenu(pr);
      return show('Review the saved edit before starting more fixes.');
    }
    if(occupied(provider)||jobs(pr).length||pending(pr))throw Error('Work is already active.');
    closeMenu();
    const job={number:pr.number,role:'fix',started:Date.now(),head:pr.headRefOid,phase:'Checking PR'};
    record(pr,provider,'fix',job.phase);
    s.busy.set(provider,job);paint();
    try{
      if(ready)await ready(provider);
      const fresh=await git.view(pr.number);
      if(!sameRevision(pr,fresh)||fresh.headRefName!==pr.headRefName||fresh.state!=='OPEN'||fresh.isDraft||
         fresh.isCrossRepository||pending(fresh)||!fresh.reviews.length)throw Error('PR changed or unavailable. Refresh first.');
      job.phase='Addressing reviews and comments';record(pr,provider,'fix',job.phase);paint();
      await rework(provider,fresh);
      const after=await git.view(pr.number);
      record(pr,provider,'fix',after.headRefOid===pr.headRefOid?'Finished without new commits':'New head '+after.headRefOid);
      show('#'+pr.number+(after.headRefOid===pr.headRefOid?' · no new commits, check discussion':' · new commits, review again'));
    }catch(err){
      record(pr,provider,'fix','Failed during '+job.phase+' · '+err.message);
      show('#'+pr.number+' · '+diagnostic(err.message));
      if(selected()?.number===pr.number&&!openRequest(pr))modal('Fix error',diagnostic(err.message));
    }finally{s.busy.delete(provider);await refresh();}
  }
  const editable=pr=>pr.state==='OPEN'&&!pr.isDraft&&pr.isCrossRepository===false&&pr.headRefName&&!pending(pr);
  async function startDiscussion(pr,provider,mode='read-only'){
    if(occupied(provider)||jobs(pr).length)throw Error('Work is already active.');
    closeMenu();
    const role='discussion';
    const job={number:pr.number,role,started:Date.now(),head:pr.headRefOid,phase:''};
    s.busy.set(provider,job);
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
      const [comments,diff]=await Promise.all([git.discussion(pr),git.diff(pr)]);
      progress('Verifying PR revision');
      const fresh=await git.view(pr.number);
      if(!sameRevision(pr,fresh)||fresh.state!=='OPEN')throw Error('PR changed. Refresh before discussing it.');
      if(mode==='edit'&&(!editable(fresh)||fresh.headRefName!==pr.headRefName))throw Error('PR unavailable for editing. Refresh first.');
      const reports=Object.entries(s.reports.get(revision(pr))||{}).map(([role,entry])=>({
        role,provider:entry.provider,decision:entry.decision,published:!!entry.published,text:entry.text
      }));
      job.phase='Interactive discussion · '+mode;
      record(pr,provider,role,job.phase);
      await talk(provider,fresh,{...comments,diff,reports},mode);
      if(mode==='edit'&&workflow(repo,pr.number,true).read().proposal)proposalMenu(pr);
      record(pr,provider,role,'Discussion ended');
      show('Returned from '+provider+' discussion on #'+pr.number);
    }catch(err){
      record(pr,provider,role,'Failed during '+job.phase+' · '+err.message);
      if(!openRequest(pr))modal('Discussion error #'+pr.number,diagnostic(err.message));
    }finally{s.busy.delete(provider);await refresh();}
  }
  function chooseDiscussion(pr){
    const [reviewer]=route(pr,'reviewer');
    const available=local.filter(provider=>!occupied(provider));
    if(!available.length)return show('Both providers are busy.');
    if(available.includes(reviewer))available.sort((a,b)=>Number(b===reviewer)-Number(a===reviewer));
    const options=available.map(provider=>pick(String(local.indexOf(provider)+1),
      providerName(provider)+(provider===reviewer?' · reviewer':''),()=>startDiscussion(pr,provider)));
    if(editable(pr))options.push(pick('e','Edit mode',()=>push('Edit PR #'+pr.number,available.map(provider=>({
      ...pick(String(local.indexOf(provider)+1),providerName(provider),()=>startDiscussion(pr,provider,'edit')),editLaunch:true
    })))));
    push('Discuss #'+pr.number+' · read-only by default',options);
  }
  function fileView(){
    return !s.overlay && s.menus.at(-1)?.files;
  }
  async function selectFile(view,index){
    const request=++view.request;
    view.index=index;
    view.diff='Loading diff…';
    s.scroll=0;
    paint();
    let diff;
    try{diff=clean(await view.load(view.paths[index]))||'No textual diff.';}
    catch(err){diff=diagnostic(err.stderr||err.message);}
    if(view===fileView()&&request===view.request){view.diff=diff;paint();}
  }
  function proposalMenu(pr){
    const p=workflow(repo,pr.number,true).read().proposal;
    if(!p)return;
    closeMenu();
    const title='Review update · #'+pr.number+' '+clean(pr.title)+' · '+p.sha.slice(0,8);
    const act=async(action,file)=>{
      if(jobs(pr).length||occupied(p.provider))return show('Wait for active work.');
      if(action==='push'){
        const state=workflow(repo,pr.number,true).read();
        const current=state.proposal;
        if(current?.sha===p.sha && (!current.security||!current.tests)){
          if(openRequest(pr))return;
          const actions=[];
          if(!current.security)actions.push(pick('s','Run security checks',()=>{s.overlay=null;return act('security');}));
          if(!current.tests)actions.push(pick('t','Run tests',()=>{s.overlay=null;return act('tests');}));
          modal(title,'Push paused. Complete the remaining checks for '+p.sha.slice(0,8)+'.',null,actions);
          return;
        }
      }
      s.busy.set(p.provider,{number:pr.number,role:'proposal',phase:action,started:Date.now()});
      show('Running '+action+' for #'+pr.number);
      try{
        const parent=s.menus.at(-1);
        let onStage;
        if(action==='security'){
          const job=s.busy.get(p.provider);
          job.phase='Starting security checks';
          s.overlay={security:job};
          onStage=line=>{job.phase=clean(line).replace(/\s+/g,' ').slice(0,300);paint();};
          paint();
        }
        const result=await runProposal(pr,p,action,file,onStage);
        if(action==='files'){
          if(parent!==s.menus.at(-1))return;
          const files={paths:result,index:0,request:0,diff:'',load:path=>runProposal(pr,p,'diff',path)};
          s.menus.push({title:'Changed files · #'+pr.number,parent:'Files',files});
          s.column=s.row=s.scroll=0;s.message='';
          if(result.length)await selectFile(files,0);
        }
        else {if(['security','tests','push'].includes(action)){await refresh();proposalMenu(pr);}modal(file?clean(file):title+' · '+action,clean(result));}
      }catch(e){if(!openRequest(pr))modal(title,diagnostic(e.stderr||e.message));}
      finally{s.busy.delete(p.provider);paint();}
    };
    const items=[pick('d','Diff',()=>act('diff')),pick('o','Sublime',()=>act('sublime')),pick('f','Files',()=>act('files'))];
    if(pr.headRefOid===p.sha||p.pushed)items.push(reviewButton(pr,'New review',async()=>{
      await refresh();
      const fresh=selected();
      if(fresh?.number!==pr.number)return;
      closeMenu();return choose(fresh,'review');
    }));
    else items.push(pick('s','Security'+(p.security?' ✓':''),()=>act('security')),pick('t','Tests'+(p.tests?' ✓':''),()=>act('tests')),pick('P','Push',()=>act('push')));
    push(title,items);
    return act;
  }
  function prActions(pr){
    const running=jobs(pr).length>0||pending(pr);
    const report=s.reports.get(revision(pr));
    const actions=[];
    const state=workflow(repo,pr.number,true).read();
    const proposal=state.proposal;
    if(state.pending)actions.push(pick('U',state.decision?'Resume decision':'Review findings',()=>state.decision?resumeDecision(pr):openRequest(pr)));
    if(proposal)actions.push(pick('u','Review update',()=>proposalMenu(pr)));
    if(rework&&!awaitingUpdate(pr,proposal)&&!running&&pr.state==='OPEN'&&!pr.isDraft&&!pr.isCrossRepository&&pr.reviews.length)
      actions.push(pick('f','Send back',()=>{
        const original=pr.owners.length===1?pr.owners[0]:null;
        const choices=local.map((provider,i)=>pick(String(i+1),
          providerName(provider)+(provider===original?' · original':''),
          ()=>push('Allow '+provider+' to push fixes to #'+pr.number+'?',[
            pick('y','Start fixes',()=>fix(pr,provider))])));
        const index=local.indexOf(original);
        if(index>0)choices.unshift(...choices.splice(index,1));
        push('Address GitHub feedback on #'+pr.number,choices);
      }));
    if(running)actions.push(pick('a','Activity',()=>{
      modal('Activity #'+pr.number,'',pr);void sample();
    }));
    if(report)actions.push(pick('e','Reports',()=>evidence(pr)));
    const startable=['review','test'].filter(role=>canStart(pr,role));
    if(runnableAssignments(pr).length)actions.push(pick('w','Assigned',()=>assigned(pr)));
    if(startable.includes('review')||locked(pr,'review')){
      const [reviewer]=route(pr,'reviewer');
      const again=report?.review||['reviewed','approved','changes','advisory OK','advisory fixes'].includes(reviewState(pr));
      const title=(again?'Re-review':'Review')+(reviewer?' · '+reviewer:'');
      actions.push(reviewButton(pr,title,()=>choose(pr,'review')));
    }
    if(talk&&!jobs(pr).length)actions.push(pick('D','Discuss',()=>chooseDiscussion(pr)));
    if(startable.includes('test'))actions.push(pick('t',report?.test?'Retest':'Test',()=>choose(pr,'test')));
    if(!running&&pr.state==='OPEN')actions.push(pick('l','Labels',()=>labels(pr)));
    if(log)actions.push(pick('L','Logs',()=>logs(pr)));
    actions.push(pick('G','Workflow',()=>{
      modal('Workflow #'+pr.number,'');
      s.overlay.workflow=workflow(repo,pr.number,true);
      paint();
    }),pick('d','Diff',async()=>modal('Diff #'+pr.number,await checkedDiff(pr))),pick('o','Open GitHub',()=>open(pr)));
    return actions;
  }
  function menu(){
    const pr=selected();
    if(s.overlay)return [[...(s.overlay.actions||[]),...(s.overlay.reload?[pick('r','Reload',s.overlay.reload)]:[]),...(s.overlay.publish?[pick('P',s.overlay.decision||'Post comment',()=>{
      const {publish:send,decision}=s.overlay;s.overlay=null;s.scroll=0;
      push('Post to GitHub?', [pick('y',decision||'Post public comment',()=>{closeMenu();return send();})]);
    })]:[]),pick('Esc','Back',back)]];
    if(fileView())return [[pick('Esc','Back',back)]];
    if(s.menus.length)return [s.menus.at(-1).items,[pick('Esc','Back',back)]];
    return [
      pr?prActions(pr):[],
      [...(manage?[pick('c','Claude',()=>controls('claude')),pick('C','Codex',()=>controls('codex'))]:[]),pick('J','Jobs',()=>{modal('Shared jobs','');s.overlay.jobs=true;paint();void sample();}),pick('m','Stats',()=>push('Stats',statsOptions())),pick('g','Refresh',()=>Promise.all([refresh(),status&&poll()])),pick('q','Quit',quit)]
    ].filter(row=>row.length);
  }
  function key(k){
    if(k==='\x03')return quit();
    if(s.approval){
      try{
        const result=s.approval.key(k);
        if(result){
          const {provider,pr}=s.approval;s.approval=null;
          if(result==='saved'){s.overlay=null;return Promise.resolve(resumeDecision(pr)).catch(fail);}
        }
      }catch(e){s.approval=null;show(e.message);}
      paint();return;
    }
    if(s.overlay?.security){if(k==='\x1b')back();return;}
    if(k==='U'&&selected()){
      try{if(workflow(repo,selected().number,true).read().decision)return Promise.resolve(resumeDecision(selected())).catch(fail);if(!openRequest(selected()))show('No undecided request.');}catch(e){show(e.message);}
      return;
    }
    if(k==='\x1b')return back();
    if(k==='\x1b[5~'||k==='\x1b[6~'){s.scroll=Math.max(0,s.scroll+(k==='\x1b[5~'?-6:6));paint();return;}
    if(k==='\x1b[A'||k==='k')return move(-1);
    if(k==='\x1b[B'||k==='j')return move(1);
    const rows=menu();
    if(!s.overlay&&!s.menus.length&&k==='r'&&selected()&&!rows.flat().some(x=>x.key==='r')){
      const pr=selected(),assigned=route(pr,'reviewer');
      return show(assigned.length>1?'Resolve duplicate reviewer labels with Labels first.':
        locked(pr,'review')?'Review already running or requested. Press a for activity.':
        block(pr,'review',assigned[0]||'claude')||'Reviewer unavailable.');
    }
    if(k==='\t'||k==='\x1b[Z'){s.row=(s.row+(k==='\t'?1:rows.length-1))%rows.length;s.column=0;paint();return;}
    const row=rows[s.row]||rows[0];
    if(k==='\x1b[D'||k==='\x1b[C'){s.column=(s.column+(k==='\x1b[D'?row.length-1:1))%row.length;paint();return;}
    const item=k==='\r'?row[s.column]:rows.flat().find(item=>item.key===k);
    if(item)try{
      if(item.disabled?.())return show(item.reason);
      invoking=item;
      const result=item.action();
      if(!result?.then)return Promise.resolve(result);
      commands++;paint();
      return Promise.resolve(result).catch(fail).finally(()=>{commands--;paint();});
    }catch(err){fail(err);}
    finally{invoking=null;}
  }
  function render(width,height){
    if(s.approval)return s.approval.render(Math.max(1,width),height);
    if(s.overlay?.security){
      const job=s.overlay.security;
      return securityScreen(job.number,job.phase,width,height);
    }
    const pr=selected(),d=s.details;
    width=Math.max(1,width);
    const measure=line=>stripVTControlCharacters(line).length;
    const rule=color('─'.repeat(width),'90');
    const rows=menu();
    s.row=Math.min(s.row,rows.length-1);
    s.column=Math.min(s.column,rows[s.row].length-1);
    const actions=rows.map((row,i)=>{
      const index=i===s.row?s.column:0;
      const buttons=row.map((item,j)=>menuButton({
        shortcut:item.key,disabled:item.disabled?.(),editLaunch:item.editLaunch,label:shorten(item.title+(item.disabled?.()?' · busy':''),Math.max(1,width-item.key.length-7))
      },i===s.row&&j===index));
      return fitButtons(buttons,index,width,measure);
    });
    const files=fileView();
    const footer=[menuDivider(width,s.menus.map(m=>m.parent)),...(status?[shorten(local.map(summary).join('   |   '),width)]:[]),...actions,shorten(files?'↑↓ file   PgUp/PgDn diff   Esc back':'↑↓ PR   Tab/Shift+Tab rows   ←→ move   Enter select   Esc back   PgUp/PgDn details',width),
      field(s.message||'Manual dispatch · labels alone do not start jobs',width).trimEnd()].map((line,i,lines)=>footerRow(line,width,i===lines.length-1));
    const compact=width<85;
    const out=[color(field((running()?loadingFrame()+' ':'')+'PR Dispatcher  '+repo+'  |  '+s.prs.length+' open  |  '+s.busy.size+' active  |  '+(s.loading?'loading':s.updated),width),'1;36')];
    if(!s.overlay){
      for(const [provider,job] of activeJobs()){
        if(!local.includes(provider))continue;
        if(!job?.number)continue;
        const line=providerName(provider)+' #'+job.number+' '+job.role+'  '+elapsed(job)+'  '+(job.phase||'Starting');
        out.push(color(shorten(line,width),'33'));
      }
      for(const line of stats.lines(height-footer.length-out.length-5))out.push(color(shorten(line,width),'36'));
    }
    if(!s.overlay)out.push(rule,color(shorten(compact?'  #     REVIEWER    REVIEW          TITLE':
      '  #     AUTHOR    REVIEWER     TESTER    CI       REVIEW          TITLE',width),'1;36'));
    const count=s.overlay?0:Math.max(0,Math.min(s.prs.length,Math.ceil((height-footer.length-out.length)/3),height-footer.length-out.length-2));
    const start=Math.max(0,Math.min(s.index-Math.floor(count/2),s.prs.length-count));
    for(const item of s.prs.slice(start,start+count)){
      const active=jobs(item),running=active[0];
      const reports=s.reports.get(revision(item));
      const both=active.length>1||(pending(item)&&running?.[1].role==='test');
      const state=reviewState(item),review=reports?.review;
      const held=approvalStatus(workflow(repo,item.number,true).read());
      const status=held|| (both?'review + test':running?running[1].role+' · '+running[0]:
        pending(item)?(item.legacyPending?'issue review':'Copilot queued'):
        review&&!review.published?'not posted [L]':
        state!=='unattended'?state:
        review?.published?(review.advisory?'advisory':review.decision==='APPROVE'?'approved':'changes'):
        reports?.test?(reports.test.tests.ok?'tests passed':'tests failed'):state);
      const reviewer=route(item,'reviewer').join()||'—';
      const columns=compact?field(reviewer,12):field(item.owners.join('/')||'?',10)+
        field(reviewer,13)+field(route(item,'tester').join()||'—',10)+field(ci(item),9);
      const row=(item===pr?'> ':'  ')+field(item.number,6)+columns+field(status==='changes'?'changes needed':status,16)+item.title;
      const tone=running?'33':ci(item)==='failed'||['changes','advisory fixes','not posted [L]'].includes(status)?'31':
        status==='draft'?'90':status==='approved'?'32':'36';
      out.push(color(field(row,width),item===pr?'30;103':tone));
    }
    const caption=field(' '+(s.overlay?.title||s.menus.at(-1)?.title||'PR details')+' ',width).trimEnd()+' ';
    const left=Math.max(0,Math.floor((width-caption.length)/2));
    out.push(color(('─'.repeat(left)+caption+'─'.repeat(width)).slice(0,width),'90'));
    const report=pr&&s.reports.get(revision(pr));
    const task=s.overlay?.task;
    const columns=Math.max(1,width-2);
    const plain=value=>literalLines(value,columns);
    const rich=value=>markdown(value,columns);
    const entry=s.overlay?.report;
    const space=Math.max(0,height-out.length-footer.length);
    if(files && space){
      const listHeight=Math.max(1,Math.floor(space/2));
      const first=Math.max(0,Math.min(files.index-Math.floor(listHeight/2),files.paths.length-listHeight));
      const list=files.paths.slice(first,first+listHeight).map((path,i)=>{
        const active=first+i===files.index;
        const line=field((active?'> ':'  ')+path,width);
        return active?color(line,'30;103'):line;
      });
      if(!list.length)list.push('No changed files.');
      while(list.length<listHeight)list.push('');
      out.push(...list);
      if(files.paths.length && space>listHeight)
        out.push(color(field('Diff · '+files.paths[files.index],width),'1;36'));
    }
    const details=files?plain(files.diff):task?plain(activity(s.prs.find(x=>x.number===task.number)||task)):
      entry?[
        ...(entry.decision?[...plain(s.overlay.text.split('\n')[0]),'']:[]),
        ...rich(entry.text),
        ...(entry.tests?['',...plain('Local test log (excluded from comment)\n'+entry.tests.log)]:[])
      ]:s.overlay?plain(s.overlay.jobs?stats.queue():s.overlay.workflow?graph(s.overlay.workflow.read()):s.overlay.text):d?[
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
      ...d.statusCheckRollup.flatMap(x=>plain('CI · '+(x.name||x.context)+' · '+(x.conclusion||x.state||x.status))),
      ...rich(d.body||'(No description)'),
      ...plain([d.changedFiles+' files · +'+d.additions+' −'+d.deletions,...d.files.map(x=>x.path)].join('\n'))
    ]:plain(pr?'Loading details…':'No open pull requests');
    const remaining=Math.max(0,height-out.length-footer.length);
    s.scroll=Math.min(s.scroll,Math.max(0,details.length-remaining));
    out.push(...details.slice(s.scroll,s.scroll+remaining).map(line=>'  '+line));
    while(out.length<height-footer.length)out.push('');
    return [...out,...footer].slice(-height).map(line=>measure(line)>width?shorten(stripVTControlCharacters(line),width):line).join('\n');
  }
  return {s,key,render,refresh,dispatch,poll,sample,running};
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {fakePosts} from './fake-check.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {github} from '../src/pr-github.mjs';
import {discuss} from '../src/pr-workers.mjs';

const pr={number:30,state:'OPEN',repo:'org/project',labels:[{name:'reviewer:codex'}],owners:['claude'],
  headRefOid:'head',baseRefOid:'base',reviews:[{authorAssociation:'OWNER',state:'COMMENTED',body:'review'}],
  reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[]};

test('discussion selects reviewer by default, permits override and returns to the PR',async()=>{
  const calls=[];
  let head='head';
  const git={list:async()=>[pr],view:async()=>({...pr,headRefOid:head}),diff:async()=>'+change',
    discussion:async()=>({inline:[{body:'question'}],comments:[]}),linkedIssues:async()=>[]};
  const app=createConsole({repo:pr.repo,posts:fakePosts(pr.repo),git,paint(){},talk:async(...args)=>calls.push(args)});
  await app.refresh();
  app.s.reports.set('30/head/base',{review:{provider:'codex',text:'draft report'}});
  for(const key of ['\r','1']){
    app.key('D');app.key('1');await app.key(key);
    assert.equal(app.s.busy.size,0);
    assert.equal(app.s.menus.length,0);
  }
  assert.deepEqual(calls.map(x=>x[0]),['codex','claude']);
  assert.equal(calls[0][1].reviews[0].body,'review');
  assert.equal(calls[0][2].reports[0].text,'draft report');
  assert.equal(calls[0][2].inline[0].body,'question');
  assert.equal(calls[0][2].diff,'+change');
  app.key('D');app.key('1');head='moved';await app.key('2');
  assert.equal(calls.length,2);
  assert.match(app.s.overlay.text,/changed/);
});

test('discussion fetches conversation and inline pages without writing',async()=>{
  const git=github(pr.repo,async args=>{
    assert.ok(args.includes('--paginate')&&args.includes('--slurp'));
    assert.ok(!args.includes('POST'));
    return JSON.stringify([[{author_association:'OWNER',body:'one'}],[{author_association:'MEMBER',body:'two',path:'a.js',line:2}]]);
  });
  const result=await git.discussion(pr);
  assert.equal(result.comments.length,2);
  assert.equal(result.inline[1].line,2);
});

test('both interactive sessions use a TTY and clean up even on failure',async()=>{
  for(const provider of ['claude','codex']){
    const calls=[];
    const run=async(...args)=>calls.push(args);
    const launch=async(file,args)=>{
      assert.equal(file,'docker');
      assert.ok(args.includes('-it'));
      assert.ok(args.includes(provider==='claude'?'Read':'read-only'));
      assert.doesNotMatch(args.join(' '),/private feedback|GH_TOKEN|private patch/);
      throw Error('aborted');
    };
    await assert.rejects(discuss(provider,pr,{comments:['private feedback'],diff:'private patch'},'read-only',run,launch,async(kind,options,execute)=>{
      assert.equal(kind,'agent');
      assert.equal(options.container,'branch-valet-agent-'+provider);
      await execute({id:'discussion'});
    }),/aborted/);
    assert.match(calls[1][1],/private feedback/);
    assert.equal(calls[2][1],'private patch');
    assert.equal(calls.at(-1)[0].at(-1),calls[0][0].at(-1));
    assert.ok(calls.at(-1)[0].includes('rm'));
  }
});

test('edit mode selects a provider and rechecks the branch before launch',async()=>{
  const current={...pr,isCrossRepository:false,headRefName:'feature'};
  let fresh=current;
  const calls=[];
  const git={list:async()=>[current],view:async()=>fresh,diff:async()=>'+change',discussion:async()=>({}),linkedIssues:async()=>[]};
  const app=createConsole({repo:pr.repo,posts:fakePosts(pr.repo),git,paint(){},talk:async(...args)=>calls.push(args)});
  await app.refresh();
  app.key('D');app.key('e');await app.key('2');
  assert.equal(calls[0][0],'codex');
  assert.equal(calls[0][3],'edit');
  fresh={...current,headRefName:'other'};
  app.key('D');app.key('e');await app.key('1');
  assert.equal(calls.length,1);
  assert.match(app.s.overlay.text,/unavailable/);
});

test('Edit mode is always offered, and says why it cannot be used',async()=>{
  const open={...pr,isCrossRepository:false,headRefName:'feature'};
  const talks=[];
  const menu=async(change,jobs=[])=>{
    const item={...open,...change};
    const app=createConsole({repo:pr.repo,posts:fakePosts(pr.repo),paint(){},talk:async(...args)=>talks.push(args),
      git:{list:async()=>[item],view:async()=>item,diff:async()=>'',discussion:async()=>({}),linkedIssues:async()=>[]},
      embed:{list:true,busy:()=>'',reviewRequest:()=>null,agentJobs:()=>jobs,pushed(){}}});
    await app.refresh();app.key('D');
    const shown=text(app.render(140,40));await app.key('e');
    return [shown,app.s.message];
  };
  assert.match((await menu({}))[0],/Edit mode(?! ·)/);
  for(const [change,note,reason] of [[{legacyPending:true},'review pending',/a review of its issue is pending/],[{reviewRequests:[{login:'Copilot'}]},'review pending',/Copilot review is requested/],
    [{isDraft:true},'draft',/Mark it ready on GitHub/],[{isCrossRepository:true},'fork',/not in this repository/]]){
    const [shown,message]=await menu(change);
    assert.ok(shown.includes('Edit mode · '+note),note);assert.match(message,reason);
  }
  const [shown,message]=await menu({},[{on:'issue',number:1,work:'work'},{on:'issue',number:2,work:'work'}]);
  assert.match(shown,/Edit mode · busy/);assert.match(message,/Claude is busy with issue 1 and issue 2.*Codex is busy/);
  assert.equal(talks.length,0);
});

test('edit discussion keeps the snapshot until PR work finishes and cleans up on failure',async()=>{
  const calls=[];
  const run=async(...args)=>calls.push(args);
  await assert.rejects(discuss('claude',pr,{diff:'patch'},'edit',run,assert.fail,assert.fail,
    async(provider,target,dir)=>{
      assert.equal(provider,'claude');
      assert.equal(target,pr);
      assert.equal(dir,calls[0][0].at(-1));
      assert.equal(calls.at(-1)[1],'patch');
      throw Error('cancelled');
    }),/cancelled/);
  assert.ok(calls.at(-1)[0].includes('rm'));
});

test('security pause opens the decision screen, defers, and resumes the original edit session',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {workflow}=await import('../src/workflow.mjs');
  const dir=mkdtempSync(join(tmpdir(),'pr-security-'));
  const previous=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(previous===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=previous;rmSync(dir,{recursive:true,force:true});});
  const item={...pr,isCrossRepository:false,headRefName:'topic'};
  const store=workflow(item.repo,item.number,true);
  const calls=[];
  const app=createConsole({repo:item.repo,posts:fakePosts(item.repo),paint(){},reviewTools:()=>({target:'PR #30',paint(){}}),git:{
    list:async()=>[item],view:async()=>item,diff:async()=>'',discussion:async()=>({}),linkedIssues:async()=>[]
  },talk:async(provider,_pr,_context,mode)=>{
    calls.push([provider,mode]);
    if(calls.length===1){
      store.save({provider,held:true,pending:{id:'request',kind:'security',origin:'edit',sha:'commit',items:['Review changed script']}});
      throw Error('Workflow stopped: Security review required');
    }
  }});
  await app.refresh();await app.key('D');await app.key('e');await app.key('2');
  assert.match(app.render(100,25),/Review changed script/);
  await app.key('\x1b');assert.equal(store.read().decision,undefined);
  await app.key('U');await app.key('A');await app.key('y');
  assert.deepEqual(calls,[['codex','edit'],['codex','edit']]);
  assert.deepEqual(store.read().decision.allowed,['Review changed script']);
});

test('review update browses long file lists with an inline diff and ignores stale previews',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {workflow}=await import('../src/workflow.mjs');
  const dir=mkdtempSync(join(tmpdir(),'pr-files-'));
  const previous=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{
    if(previous===undefined)delete process.env.DISPATCH_STATE_DIR;
    else process.env.DISPATCH_STATE_DIR=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  const paths=Array.from({length:40},(_,i)=>'src/file-'+i);
  workflow(pr.repo,pr.number,true).save({proposal:{sha:'proposal',provider:'codex'}});
  let finish;
  const app=createConsole({repo:pr.repo,posts:fakePosts(pr.repo),paint(){},git:{list:async()=>[pr],view:async()=>pr},
    runProposal:async(_pr,_proposal,action,file)=>{
      if(action==='files')return paths;
      if(file===paths[1])return new Promise(resolve=>{finish=resolve;});
      return 'patch for '+file;
    }});
  await app.refresh();await app.key('u');await app.key('f');
  assert.match(app.render(100,24),/patch for src\/file-0/);
  const stale=app.key('\x1b[B');
  for(let i=2;i<paths.length;i++)await app.key('\x1b[B');
  finish('stale patch');await stale;
  const screen=app.render(100,24);
  assert.match(screen,/> src\/file-39/);
  assert.match(screen,/patch for src\/file-39/);
  assert.doesNotMatch(screen,/stale patch|src\/file-0/);
  await app.key('\x1b[A');
  assert.match(app.render(80,24),/patch for src\/file-38/);
  app.key('\x1b');
  assert.match(app.render(100,24),/Review update/);
});

test('v in the changed files shows an image before and after',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {workflow}=await import('../src/workflow.mjs');
  const dir=mkdtempSync(join(tmpdir(),'pr-images-'));
  const previous=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(previous===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=previous;rmSync(dir,{recursive:true,force:true});});
  workflow(pr.repo,pr.number,true).save({proposal:{sha:'proposal',provider:'codex'}});
  const shown=[],terminal=[];
  const app=createConsole({repo:pr.repo,posts:fakePosts(pr.repo),paint(){},git:{list:async()=>[pr],view:async()=>pr},
    inTerminal:async run=>{terminal.push('in');await run();terminal.push('out');},
    showImages:async({source})=>shown.push([await source.list(),source.start]),
    runProposal:async(_pr,_proposal,action,file)=>action==='files'?['a.js','art.png']:action==='image'?{before:Buffer.from('1'),after:file==='art.png'&&Buffer.from('2')}:'patch'});
  await app.refresh();await app.key('u');await app.key('f');
  assert.doesNotMatch(app.render(100,24),/View image/);
  await app.key('n');
  assert.match(app.render(100,24),/View image/);
  await app.key('v');
  assert.deepEqual(shown,[[['before · art.png','after · art.png'],1]]);
  assert.deepEqual(terminal,['in','out']);
});
test('both versions of an image come from the commits, not from what the checkout pretends',async()=>{
  const {proposalAction}=await import('../src/pr-runtime.mjs'),id='b'.repeat(40);
  const run=async(file,args,options)=>{
    assert.ok(args.includes('--no-replace-objects'));
    if(args.includes('cat-file'))return {stdout:Buffer.from(options.encoding)};
    return {stdout:args.includes('old')?'':'100644 blob '+id+'\tart.png\0'};
  };
  const result=await proposalAction({number:5},{provider:'codex',dir:'/w',expected:'old',sha:'new'},'image','art.png',undefined,run);
  assert.equal(result.before,null);assert.equal(String(result.after),'buffer');
});

function pipelineFixture(t,proposal,runProposal,options={}){
  return (async()=>{
    const {mkdtempSync,rmSync}=await import('node:fs');
    const {tmpdir}=await import('node:os');
    const {join}=await import('node:path');
    const {workflow}=await import('../src/workflow.mjs');
    const dir=mkdtempSync(join(tmpdir(),'pr-checks-'));
    const previous=process.env.DISPATCH_STATE_DIR;
    process.env.DISPATCH_STATE_DIR=dir;
    t.after(()=>{
      if(previous===undefined)delete process.env.DISPATCH_STATE_DIR;
      else process.env.DISPATCH_STATE_DIR=previous;
      rmSync(dir,{recursive:true,force:true});
    });
    const store=workflow(pr.repo,pr.number,true);
    store.save({proposal:{sha:'proposal1',provider:'codex',branch:'topic',...proposal}});
    const app=createConsole({repo:pr.repo,posts:fakePosts(pr.repo),paint(){},git:{list:async()=>[pr],view:async()=>pr},runProposal:(...args)=>runProposal(app,store,...args),...options});
    await app.refresh();
    return {app,store};
  })();
}
const text=frame=>frame.replace(/\x1b\[[0-9;]*m/g,'');

test('run checks and push flows through every step and skips checks that already passed',async t=>{
  const calls=[];
  const {app}=await pipelineFixture(t,{tests:true},async(app,store,_pr,_proposal,action,_file,onStage)=>{
    calls.push(action);
    onStage(action==='privacy'?'Privacy scan · checking':action==='security'?'OSV offline scan · candidate':'Pushing proposal to topic');
    const frame=text(app.render(100,30));
    assert.match(frame,action==='privacy'?/Privacy scan · checking/:action==='security'?/OSV offline scan · candidate/:/Pushing proposal to topic/);
    assert.match(frame,/Privacy[\s\S]*Security/);assert.match(frame,/Isolated tests\s+Already passed/);
    if(action==='push'){const state=store.read();state.proposal.pushed=true;store.save(state);}
    return action==='push'?'Pushed proposal1':'No blocking security findings';
  });
  await app.key('u');
  assert.match(text(app.render(100,24)),/○ Privacy ─ ○ Security ─ ✓ Tests ─ ○ Push/);
  await app.key('P');
  assert.deepEqual(calls,['privacy','security','push']);
  const frame=text(app.render(100,30));
  assert.match(frame,/✓ Pushed proposal to topic and posted the summary comment/);
  assert.match(frame,/✓\s+Push and comment\s+Pushed and summary posted/);
});

test('a failing step halts the pipeline with its reason and can be retried',async t=>{
  let failures=1;
  const calls=[];
  const {app}=await pipelineFixture(t,{},async(_app,_store,_pr,_proposal,action)=>{
    calls.push(action);
    if(action==='tests'&&failures-->0){const error=Error('Tests failed');error.stdout='not ok 3 - renders the board';throw error;}
    return 'ok';
  });
  await app.key('u');await app.key('P');
  let frame=text(app.render(100,30));
  assert.match(frame,/✗\s+Isolated tests\s+Stopped/);
  assert.match(frame,/○\s+Push and comment\s+waiting/);
  assert.match(frame,/Halted at Isolated tests/);
  assert.match(frame,/not ok 3 - renders the board/);
  assert.match(frame,/Retry from Isolated tests/);
  assert.deepEqual(calls,['privacy','security','tests']);
  await app.key('r');
  assert.deepEqual(calls,['privacy','security','tests','privacy','security','tests','push']);
});

test('a single check returns to the update menu with a completion message',async t=>{
  const {app,store}=await pipelineFixture(t,{},async(_app,store,_pr,_proposal,action)=>{
    const state=store.read();state.proposal[action]=true;store.save(state);
    return 'No blocking security findings';
  });
  await app.key('u');await app.key('s');
  const frame=text(app.render(100,24));
  // Security needs the privacy check of the same commit, so it ran first.
  assert.match(frame,/✓ Privacy and Security passed for proposal · next: t Tests/);
  assert.match(frame,/\[y\] Privacy ✓[\s\S]*\[s\] Security ✓/);
  assert.equal(store.read().proposal.security,true);
});

test('each check runs alone, and only what is missing',async t=>{
  const calls=[];
  const {app,store}=await pipelineFixture(t,{},async(_app,store,_pr,_proposal,action)=>{
    calls.push(action);
    if(action==='security'&&calls.length<3)throw Error('OSV database unavailable');
    const state=store.read();state.proposal[action]=true;store.save(state);
    return 'ok';
  });
  await app.key('u');await app.key('y');
  assert.deepEqual(calls,['privacy']);assert.match(text(app.render(120,24)),/✓ Privacy passed for proposal · next: s Security/);
  await app.key('s');
  assert.match(text(app.render(120,30)),/✓\s+Privacy\s+Already passed[\s\S]*✗\s+Security\s+Stopped/);
  await app.key('r');
  assert.deepEqual(calls,['privacy','security','security'],'a retry does not repeat Privacy');
  assert.equal(store.read().proposal.security,true);
});

test('a halted pipeline opens an edit discussion with the halt details',async t=>{
  const talks=[],own={...pr,isCrossRepository:false,headRefName:'topic'};
  const {app}=await pipelineFixture(t,{},async(_app,_store,_pr,_proposal,action)=>{
    if(action==='tests'){const error=Error('Tests failed');error.stdout='not ok 3 - renders the board';throw error;}
    return 'ok';
  },{talk:async(provider,_pr,context,mode)=>talks.push({provider,mode,halt:context.halt}),
    git:{list:async()=>[own],view:async()=>own,diff:async()=>'+change',discussion:async()=>({}),linkedIssues:async()=>[]}});
  await app.key('u');await app.key('P');
  assert.match(text(app.render(100,30)),/Fix in discussion/);
  await app.key('D');
  assert.match(text(app.render(100,30)),/choose the mode[\s\S]*\[1\] Read-only[\s\S]*\[e\] Edit mode/);
  assert.equal(talks.length,0,'nothing starts before you choose');
  await app.key('e');
  for(let i=0;i<20&&!talks.length;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(talks.length,1);
  assert.equal(talks[0].provider,'codex');
  assert.equal(talks[0].mode,'edit');
  assert.equal(talks[0].halt.step,'Isolated tests');
  assert.match(talks[0].halt.output,/not ok 3 - renders the board/);
  await app.key('u');await app.key('p');await app.key('D');await app.key('1');
  assert.deepEqual([talks[1].mode,talks[1].halt.step],['read-only','Isolated tests']);
});

test('live test serves the checked commit and Esc stops it',async t=>{
  const events=[];
  const {app}=await pipelineFixture(t,{dir:'/workspace/x',container:'branch-valet-agent-codex'},async()=>'ok',{
    liveTest:async(source,{onStage})=>{
      events.push(['start',source]);onStage('Starting npm run dev');
      return {url:'http://127.0.0.1:5123/',browser:'Chromium',reopen:async()=>'Chromium',log:async()=>'VITE ready',stop:async()=>events.push(['stop'])};
    }});
  await app.key('u');
  assert.match(text(app.render(100,24)),/\[b\] Live test/);
  await app.key('b');
  for(let i=0;i<20&&!/Serving/.test(text(app.render(100,30)));i++)await new Promise(resolve=>setTimeout(resolve,5));
  const frame=text(app.render(100,30));
  assert.match(frame,/Live test · #30 · proposal/);
  assert.match(frame,/Serving proposal at http:\/\/127\.0\.0\.1:5123\//);
  assert.match(frame,/throwaway Chromium profile/);
  assert.match(frame,/VITE ready/);
  assert.match(frame,/Stop and push/);
  assert.deepEqual(events[0],['start',{kind:'checkout',repo:events[0][1].repo,container:'branch-valet-agent-codex',dir:'/workspace/x',sha:'proposal1'}]);
  await app.key('\x1b');
  for(let i=0;i<20&&events.length<2;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(events[1],['stop']);
  assert.doesNotMatch(text(app.render(100,24)),/Serving/);
});

const reviewed=[{authorAssociation:'OWNER',state:'CHANGES_REQUESTED',body:'fix',commit:{oid:'0ldreview'}}];
const consoleFor=current=>({git:{list:async()=>[current],view:async()=>current},talk(){},rework(){},log:{read:()=>[],record(){}},liveTest:async()=>assert.fail()});

test('commits pushed after the last review explain the next step and show every action',async t=>{
  const current={...pr,title:'Topic',isCrossRepository:false,headRefName:'topic',headRefOid:'proposal1',reviews:reviewed};
  const {app}=await pipelineFixture(t,{pushed:true},async()=>'ok',consoleFor(current));
  const frame=text(app.render(100,40));
  assert.match(frame,/needs re-review/);
  assert.match(frame,/v Re-review · b Live test · head proposal is on GitHub, nothing to push · last reviewed 0ldrevie/);
  for(const label of ['[u] Review update','[v] Re-review','[b] Live test','[o] Open on GitHub'])assert.ok(frame.includes(label),label);
  assert.equal(frame.split('\n').length,40);
  await app.key('u');
  const update=text(app.render(100,40));
  assert.match(update,/\[b\] Live test/);
  assert.doesNotMatch(update,/Run checks and push/);
});

test('an unpushed local update points to Review update',async t=>{
  const {app}=await pipelineFixture(t,{expected:'head'},async()=>'ok');
  assert.match(text(app.render(100,40)),/Local update proposal is not pushed yet · u Review update/);
});

test('a short file list ends at a divider and the diff fills the remaining rows',async t=>{
  const diff=Array.from({length:80},(_,i)=>'+line '+i).join('\n');
  const {app}=await pipelineFixture(t,{},async(_app,_store,_pr,_p,action)=>action==='files'?['a.js','b.js']:diff);
  await app.key('u');await app.key('f');
  const lines=text(app.render(100,40)).split('\n');
  const last=lines.findIndex(line=>line.trim()==='b.js');
  assert.match(lines[last+1],/^─ Diff · a\.js · 1–\d+ of 80 ─+$/);
  assert.match(lines[last+2],/\+line 0/);
  const footer=lines.findIndex((line,i)=>i>last+1&&line.startsWith('─'));
  assert.equal(lines.slice(last+2,footer).filter(line=>/\+line \d+/.test(line)).length,footer-last-2);
  assert.equal(lines.length,40);
});

test('Tab moves the arrows into the diff so all of it can be read',async t=>{
  const diff='diff --git a/a.js b/a.js\n@@ -0,0 +1,80 @@\n'+Array.from({length:80},(_,i)=>'+line '+(i+1)).join('\n');
  const {app}=await pipelineFixture(t,{},async(_app,_store,_pr,_p,action)=>action==='files'?['a.js','b.js']:diff);
  await app.key('u');await app.key('f');
  assert.match(text(app.render(100,30)),/Diff · a\.js · \+80 −0 · 1–/);
  await app.key('\t');app.render(100,30);
  app.key('\x1b[B\x1b[B\x1b[B');
  let frame=text(app.render(100,30));
  assert.match(frame,/> a\.js/);
  assert.doesNotMatch(frame,/\+ line 1 /);
  assert.match(frame,/ 3 \+ line 3/);
  app.key('\x1b[F');
  assert.match(text(app.render(100,30)),/80 \+ line 80/);
  await app.key('n');
  assert.match(text(app.render(100,30)),/> b\.js/);
  app.key('\x1b');
  assert.match(text(app.render(100,30)),/\[Tab\] Read diff/);
  app.key('\x1b');
  assert.match(text(app.render(100,30)),/Review update/);
});

test('the PR list and flow view show completed steps and history',async t=>{
  const current={...pr,title:'Topic',isCrossRepository:false,headRefName:'topic',headRefOid:'proposal1',
    reviews:[{...reviewed[0],submittedAt:'2026-12-21T02:00:00Z',author:{login:'bert'}}]};
  const {app}=await pipelineFixture(t,{pushed:true,security:true,tests:true},async()=>'ok',{...consoleFor(current),
    log:{read:()=>['2026-12-22T02:00:00.000Z · claude · pipeline · head · Isolated tests passed'],record(){}}});
  let frame=text(app.render(120,40));
  assert.match(frame,/Y S T P R/);
  assert.match(frame,/> +30 .*✓ ✓ ✓ ○/);
  assert.match(frame,/✓ Privacy ─ ✓ Security ─ ✓ Tests ─ ✓ Push ─ ○ Review ─ ○ Merge/);
  await app.key('f');
  frame=text(app.render(120,40));
  assert.match(frame,/Needs re-review · last review covered 0ldrevie/);
  assert.ok(frame.indexOf('Isolated tests passed')<frame.indexOf('GitHub review · CHANGES_REQUESTED'));
});
test('E shows the finished checks that requested changes put in one line',async t=>{
  const current={...pr,title:'Topic',isCrossRepository:false,headRefName:'topic',headRefOid:'proposal1',
    reviews:[{authorAssociation:'OWNER',state:'CHANGES_REQUESTED',commit:{oid:'proposal1'},submittedAt:'2026-12-21T02:00:00Z',author:{login:'bert'}}]};
  const {app}=await pipelineFixture(t,{pushed:true,security:true,tests:true},async()=>'ok',consoleFor(current)),frame=()=>text(app.render(140,40));
  await app.key('f');
  assert.match(frame(),/✓ +Checks +[^\n]*passed[^\n]* · E shows them/);assert.match(frame(),/\[E\] All steps/);
  await app.key('E');
  assert.doesNotMatch(frame(),/✓ +Checks/);assert.match(frame(),/✓ +Security +No blocking findings/);assert.match(frame(),/\[E\] Fewer steps/);
  await app.key('E');assert.match(frame(),/✓ +Checks/);
  assert.doesNotMatch(frame(),/Now  /);
  app.s.busy.set('claude',{number:30,role:'fix',started:Date.now()-65000,phase:'Addressing reviews and comments'});
  assert.match(frame(),/Now  Claude · Prepare · Starting the agent · 1:05/);
  // It stays when you scroll.
  await app.key('f');for(let i=0;i<30;i++)await app.key('\x1b[6~');
  assert.match(text(app.render(140,14)),/Now  Claude · Prepare/);assert.doesNotMatch(text(app.render(140,14)),/✓ +Checks/);
  app.s.busy.clear();
});

const conflicting={...pr,title:'Topic',isCrossRepository:false,headRefName:'topic',baseRefName:'master',mergeable:'CONFLICTING',reviews:reviewed};
function mergingPipeline(calls){
  return async(app,store,_pr,proposal,action,_file,onStage)=>{
    calls.push([action,proposal.provider,proposal.sha]);
    onStage?.('working');
    const state=store.read();
    if(action==='sync')state.proposal={sha:'merged12',onto:'tip',expected:'head',provider:proposal.provider,branch:'topic'};
    else state.proposal[action==='push'?'pushed':action]=true;
    store.save(state);
    return 'ok';
  };
}

test('the flow view fixes conflicts, reruns the checks and pushes the merged commit',async t=>{
  const calls=[];
  const {app}=await pipelineFixture(t,{sha:'head',pushed:true,security:true,tests:true},mergingPipeline(calls),consoleFor(conflicting));
  await app.key('f');
  let frame=text(app.render(120,40));
  assert.match(frame,/✗\s+Merge\s+Conflicts with master · x Fix conflicts/);
  for(const label of ['[x] Fix conflicts','[v] Re-review','[b] Live test','[o] Open on GitHub'])assert.ok(frame.includes(label),label);
  await app.key('x');
  assert.match(text(app.render(120,40)),/\[1\] Claude · author/);
  await app.key('1');
  assert.equal(calls.length,0);
  await app.key('P');
  assert.deepEqual(calls,[['sync','claude',undefined],['privacy','claude','merged12'],['security','claude','merged12'],['tests','claude','merged12'],['push','claude','merged12']]);
  assert.ok(app.s.overlay.flow,'the flow stays open');
  assert.match(app.s.message,/^Pushed merged12/);
});

test('Start work asks for P or h outside this view, and keeps every check',async t=>{
  const calls=[];
  const {app}=await pipelineFixture(t,{sha:'head',pushed:true},mergingPipeline(calls),consoleFor(conflicting));
  const menu=app.conflictMenu(conflicting);
  assert.match(menu.title,/Claude merges master into #30/);assert.deepEqual(menu.items.map(item=>item.key),['P','h']);
  assert.equal(app.s.menus.length,0);assert.equal(calls.length,0);
  await menu.items[0].action();
  assert.deepEqual(calls.map(call=>call[0]),['sync','privacy','security','tests','push']);
  assert.equal(app.s.overlay,null);
});

test('Start work leaves conflicts that are already fixed in a local update',async t=>{
  const {app}=await pipelineFixture(t,{sha:'merged12',onto:'tip',expected:'head',provider:'claude'},async()=>'ok',consoleFor(conflicting));
  assert.match(app.conflictMenu(conflicting).reason,/fixed in a local update · p, then u/);
});

test('a held conflict fix waits in Review update with its checks passed',async t=>{
  const calls=[];
  const {app}=await pipelineFixture(t,{sha:'head',pushed:true},mergingPipeline(calls),consoleFor(conflicting));
  await app.key('x');await app.key('2');await app.key('h');
  assert.deepEqual(calls.map(call=>call[0]),['sync','privacy','security','tests']);
  assert.deepEqual([app.s.overlay,app.s.menus.length],[null,0],'the list stays');
  await app.key('u');
  const frame=text(app.render(120,40));
  assert.match(frame,/\[P\] Run checks and push/);
  assert.match(frame,/✓ Privacy ─ ✓ Security ─ ✓ Tests ─ ○ Push/);
  app.key('\x1b');
  assert.doesNotMatch(text(app.render(120,40)),/\[x\] Fix conflicts/);
});

test('a merge that needs a decision halts, and retry starts with the merge',async t=>{
  const calls=[];let ask=true;
  const merge=mergingPipeline(calls);
  const {app}=await pipelineFixture(t,{sha:'head',pushed:true},async(...args)=>{
    if(args[4]==='sync'&&ask){ask=false;throw Error('The merge is not finished. Which tier wins?');}
    return merge(...args);
  },consoleFor(conflicting));
  await app.key('x');await app.key('1');await app.key('P');
  assert.equal(app.s.overlay,null,'the list stays');
  assert.match(app.s.message,/#30 · Pipeline halted at Merge base branch/);
  await app.key('u');
  assert.match(text(app.render(120,40)),/Fix conflicts · #30[\s\S]*Halted at Merge base branch\s+The merge is not finished\. Which tier wins\?/);
  assert.match(text(app.render(120,40)),/Fix in discussion/);
  await app.key('r');
  assert.deepEqual(calls.map(call=>call[0]),['sync','privacy','security','tests','push']);
});

test('diff and logs opened from the flow return to it',async t=>{
  const {app}=await pipelineFixture(t,{pushed:true},async()=>'ok',{...consoleFor(conflicting),git:{list:async()=>[conflicting],view:async()=>conflicting,diff:async()=>'+x'}});
  await app.key('f');
  for(const key of ['d','L']){
    await app.key(key);
    assert.doesNotMatch(text(app.render(120,40)),/History · newest first/);
    app.key('\x1b');
    assert.match(text(app.render(120,40)),/History · newest first/);
  }
});

test('the shortcuts match the Issues console, also inside the flow',async t=>{
  const current={...conflicting,mergeable:'MERGEABLE'};
  let lists=0;
  const {app}=await pipelineFixture(t,{pushed:true},async()=>'ok',{...consoleFor(current),git:{list:async()=>{lists++;return [current];},view:async()=>current}});
  const frame=()=>text(app.render(160,40));
  const labels=['[r] Refresh','[f] Flow','[v] Re-review'];
  for(const label of labels)assert.ok(frame().includes(label),label);
  const before=lists;
  await app.key('r');
  assert.equal(lists,before+1,'r refreshes and never starts a review');
  assert.equal(app.running(),false);
  app.key('f');assert.ok(app.s.overlay.flow);
  await app.key('r');assert.equal(lists,before+2);assert.ok(app.s.overlay.flow,'the flow stays open');
  app.key('f');assert.ok(app.s.overlay.full);
  app.key('f');assert.equal(app.s.overlay,null);
  for(const old of ['g','G']){app.key(old);assert.equal(app.s.overlay,null);}
  assert.equal(lists,before+2);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createConsole} from '../src/pr-console.mjs';
import {github} from '../src/pr-github.mjs';
import {discuss} from '../src/pr-workers.mjs';

const pr={number:30,state:'OPEN',repo:'org/project',labels:[{name:'reviewer:codex'}],owners:['claude'],
  headRefOid:'head',baseRefOid:'base',reviews:[{state:'COMMENTED',body:'review'}],
  reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[]};

test('discussion selects reviewer by default, permits override and returns to the PR',async()=>{
  const calls=[];
  let head='head';
  const git={list:async()=>[pr],view:async()=>({...pr,headRefOid:head}),diff:async()=>'+change',
    discussion:async()=>({inline:[{body:'question'}],comments:[]})};
  const app=createConsole({repo:pr.repo,git,paint(){},talk:async(...args)=>calls.push(args)});
  await app.refresh();
  app.s.reports.set('30/head/base',{review:{provider:'codex',text:'draft report'}});
  for(const key of ['\r','1']){
    app.key('D');await app.key(key);
    assert.equal(app.s.busy.size,0);
    assert.equal(app.s.menus.length,0);
  }
  assert.deepEqual(calls.map(x=>x[0]),['codex','claude']);
  assert.equal(calls[0][1].reviews[0].body,'review');
  assert.equal(calls[0][2].reports[0].text,'draft report');
  assert.equal(calls[0][2].inline[0].body,'question');
  assert.equal(calls[0][2].diff,'+change');
  app.key('D');head='moved';await app.key('2');
  assert.equal(calls.length,2);
  assert.match(app.s.overlay.text,/changed/);
});

test('discussion fetches conversation and inline pages without writing',async()=>{
  const git=github(pr.repo,async args=>{
    assert.ok(args.includes('--paginate')&&args.includes('--slurp'));
    assert.ok(!args.includes('POST'));
    return JSON.stringify([[{body:'one'}],[{body:'two',path:'a.js',line:2}]]);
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
      assert.equal(options.container,'issue-dispatcher-agent-'+provider);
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
  const git={list:async()=>[current],view:async()=>fresh,diff:async()=>'+change',discussion:async()=>({})};
  const app=createConsole({repo:pr.repo,git,paint(){},talk:async(...args)=>calls.push(args)});
  await app.refresh();
  app.key('D');app.key('e');await app.key('2');
  assert.equal(calls[0][0],'codex');
  assert.equal(calls[0][3],'edit');
  fresh={...current,headRefName:'other'};
  app.key('D');app.key('e');await app.key('1');
  assert.equal(calls.length,1);
  assert.match(app.s.overlay.text,/unavailable/);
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
  const app=createConsole({repo:item.repo,paint(){},git:{
    list:async()=>[item],view:async()=>item,diff:async()=>'',discussion:async()=>({})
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
  const app=createConsole({repo:pr.repo,paint(){},git:{list:async()=>[pr],view:async()=>pr},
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
    const app=createConsole({repo:pr.repo,paint(){},git:{list:async()=>[pr],view:async()=>pr},runProposal:(...args)=>runProposal(app,store,...args),...options});
    await app.refresh();
    return {app,store};
  })();
}
const text=frame=>frame.replace(/\x1b\[[0-9;]*m/g,'');

test('run checks and push flows through every step and skips checks that already passed',async t=>{
  const calls=[];
  const {app}=await pipelineFixture(t,{tests:true},async(app,store,_pr,_proposal,action,_file,onStage)=>{
    calls.push(action);
    onStage(action==='security'?'OSV offline scan · candidate':'Pushing proposal to topic');
    const frame=text(app.render(100,30));
    assert.match(frame,action==='security'?/OSV offline scan · candidate/:/Pushing proposal to topic/);
    assert.match(frame,/Security checks/);assert.match(frame,/Isolated tests\s+Already passed/);
    if(action==='push'){const state=store.read();state.proposal.pushed=true;store.save(state);}
    return action==='push'?'Pushed proposal1':'No blocking security findings';
  });
  await app.key('u');
  assert.match(text(app.render(100,24)),/○ Security ─ ✓ Tests ─ ○ Push/);
  await app.key('P');
  assert.deepEqual(calls,['security','push']);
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
  assert.deepEqual(calls,['security','tests']);
  await app.key('r');
  assert.deepEqual(calls,['security','tests','security','tests','push']);
});

test('a single check returns to the update menu with a completion message',async t=>{
  const {app,store}=await pipelineFixture(t,{},async(_app,store,_pr,_proposal,action)=>{
    const state=store.read();state.proposal[action]=true;store.save(state);
    return 'No blocking security findings';
  });
  await app.key('u');await app.key('s');
  const frame=text(app.render(100,24));
  assert.match(frame,/✓ Security checks passed for proposal · next: t Tests/);
  assert.match(frame,/\[s\] Security ✓/);
  assert.equal(store.read().proposal.security,true);
});

test('a halted pipeline opens an edit discussion with the halt details',async t=>{
  const talks=[],own={...pr,isCrossRepository:false,headRefName:'topic'};
  const {app}=await pipelineFixture(t,{},async(_app,_store,_pr,_proposal,action)=>{
    if(action==='tests'){const error=Error('Tests failed');error.stdout='not ok 3 - renders the board';throw error;}
    return 'ok';
  },{talk:async(provider,_pr,context,mode)=>talks.push({provider,mode,halt:context.halt}),
    git:{list:async()=>[own],view:async()=>own,diff:async()=>'+change',discussion:async()=>({})}});
  await app.key('u');await app.key('P');
  assert.match(text(app.render(100,30)),/Fix in discussion/);
  await app.key('D');
  for(let i=0;i<20&&!talks.length;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(talks.length,1);
  assert.equal(talks[0].provider,'codex');
  assert.equal(talks[0].mode,'edit');
  assert.equal(talks[0].halt.step,'Isolated tests');
  assert.match(talks[0].halt.output,/not ok 3 - renders the board/);
});

test('live test serves the checked commit and Esc stops it',async t=>{
  const events=[];
  const {app}=await pipelineFixture(t,{dir:'/workspace/x',container:'issue-dispatcher-agent-codex'},async()=>'ok',{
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
  assert.deepEqual(events[0],['start',{kind:'checkout',container:'issue-dispatcher-agent-codex',dir:'/workspace/x',sha:'proposal1'}]);
  await app.key('\x1b');
  for(let i=0;i<20&&events.length<2;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(events[1],['stop']);
  assert.doesNotMatch(text(app.render(100,24)),/Serving/);
});

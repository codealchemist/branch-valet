import {stripVTControlCharacters} from 'node:util';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fakePosts} from './fake-check.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {authors,block,ci,reviewState,bot,clean} from '../src/pr-model.mjs';
import {github} from '../src/pr-github.mjs';
import {providerArgs,testArgs} from '../src/pr-workers.mjs';

const repo='org/project';
const make=(changes={})=>({number:28,repo,title:'Fix review screen',author:{login:'dev'},isDraft:false,
 state:'OPEN',headRefOid:'a'.repeat(40),baseRefOid:'b'.repeat(40),owners:['codex'],labels:[],
 closingIssuesReferences:[{number:26}],reviews:[],reviewRequests:[],statusCheckRollup:[],files:[],body:'details',...changes});
function setup(overrides={}){
 const pr=make(),calls=[];
 const git={list:async()=>[pr,make({number:32})],view:async n=>({...pr,number:n}),
   verify:async p=>p,assign:async(p,key,value)=>{calls.push(key+':'+value);pr.labels=[{name:key+':'+value}];},
   requestCopilot:async()=>calls.push('copilot'),diff:async()=>'+change',
   review:async(_,body)=>calls.push(body),...overrides};
 const app=createConsole({repo,posts:fakePosts(repo),git,analyze:async(_,pr,role)=>role==='review'?'<<<DISPATCHER REVIEW\nAPPROVE\nreport\nDISPATCHER REVIEW>>>':'report',runTests:async()=>({ok:true,log:'private log'}),
  paint(){},open(){},quit(){}});
 return {app,pr,calls};
}
test('author sources, self-review, ambiguous and missing provenance',()=>{
 const pr=make();
 assert.deepEqual(authors(pr,new Map([[26,{labels:[{name:'agent:codex'}]}]])),['codex']);
 assert.match(block(pr,'review','codex'),/other/);
 for(const owners of [[],['codex','claude']])assert.match(block({...pr,owners},'review','copilot'),/authorship/);
 assert.match(block({...pr,isDraft:true},'review','claude'),/draft/);
 assert.match(block({...pr,legacyPending:true},'review','claude'),/pending/);
 assert.deepEqual(authors(make({author:{login:'copilot-swe-agent[bot]'}}),new Map()),['copilot']);
});
test('review, CI and approval remain distinct',()=>{
 const pr=make();
 assert.equal(reviewState(pr),'unattended');
 assert.equal(ci(pr),'none');
 pr.reviews=[{commit:{oid:pr.headRefOid},authorAssociation:'OWNER',state:'COMMENTED'}];
 assert.equal(reviewState(pr),'reviewed');
 pr.headRefOid='changed';
 assert.equal(reviewState(pr),'new commits');
 assert.equal(ci(make({statusCheckRollup:[{conclusion:'FAILURE'}]})),'failed');
 assert.equal(ci(make({statusCheckRollup:[{state:'SUCCESS'}]})),'passed');
 assert.equal(ci(make({statusCheckRollup:[{conclusion:'SKIPPED'}]})),'mixed');
});
test('GitHub API requests Copilot review only for fresh independent PRs',async()=>{
 let pr=make(),calls=[];
 const api=github(repo,async args=>{
  calls.push(args);
  if(args[0]==='pr')return JSON.stringify(pr);
  if(args[0]==='issue')return JSON.stringify({labels:[{name:'agent:codex'}]});
  return '{}';
 });
 const selected=await api.view(28);
 await api.requestCopilot(selected);
 assert.deepEqual(calls.at(-1),['api','repos/org/project/pulls/28/requested_reviewers','-X','POST','-f','reviewers[]='+bot]);
 pr.reviewRequests=[{login:bot}];
 await assert.rejects(api.requestCopilot(selected),/already/);
 pr=make({headRefOid:'new'});
 await assert.rejects(api.requestCopilot(selected),/changed/);
 assert.equal(calls.filter(args=>args[0]==='api').length,1);
});
test('keyboard routes, nested back, review request deduplication',async()=>{
 const {app,calls}=setup();
 await app.refresh();app.key('j');assert.equal(app.s.index,1);app.key('k');
 app.key('l');app.key('1');app.key('\x1b');assert.equal(app.s.menus.length,1);app.key('\x1b');
 app.key('v');await app.key('3');assert.deepEqual(calls,['reviewer:copilot','copilot']);
 app.key('v');await app.key('3');assert.match(app.s.message,/already/);
 assert.equal(calls.length,2);
 assert.ok(app.render(90,24).includes('Fix review screen'));
 assert.equal(clean('hi\x1b[31m').includes('\x1b'),false);
});
test('report preview and explicit publication do not include raw logs',async()=>{
 const {app,calls}=setup();await app.refresh();
 app.key('t');await app.key('1');
 assert.deepEqual(calls,['tester:claude']);
 app.key('e');app.key('1');
 assert.match(app.s.overlay.text,/private log/);
 app.key('P');assert.equal(calls.length,1);await app.key('y');
 assert.equal(calls.length,2);assert.doesNotMatch(calls[1],/private log/);
});
test('branch moves while reviewing invalidate reports',async()=>{
 const {app}=setup({view:async()=>make({headRefOid:'new'})});
 await app.dispatch(make(),'review','claude');
 assert.equal(app.s.reports.size,0);
 assert.match(app.s.message,/changed/);
});
test('PR sessions reuse authenticated agents and offline tests receive no agent credentials',()=>{
 for(const provider of ['claude','codex']){
   const args=providerArgs(provider);
   assert.deepEqual(args.slice(0,5),['exec','-i','--workdir','/tmp','branch-valet-agent-'+provider]);
   assert.match(args.join(' '),/mktemp -d/);
   assert.ok(args.includes(provider==='claude'?'--no-session-persistence':'--ephemeral'));
   assert.doesNotMatch(args.join(' '),/GH_TOKEN|--resume|--mount/);
 }
 assert.throws(()=>providerArgs('copilot'));
 const test=testArgs('job');
 assert.equal(test[test.indexOf('--network')+1],'none');
 assert.match(test[test.indexOf('--tmpfs')+1],/\bexec\b/);
 assert.match(test.at(-1),/cp -R .*node_modules/);
 assert.match(test.at(-1),/npm run check/);
 assert.doesNotMatch(test.join(' '),/GH_TOKEN|docker.sock|agent-claude|agent-codex/);
});
test('linked issues in other repositories cannot establish the author',()=>{
  const issue={labels:[{name:'agent:codex'}]},issues=new Map([[26,issue]]);
  const ref={number:26,repository:{owner:{login:'org'},name:'other'}};
  const pr=make({closingIssuesReferences:[ref]});
  assert.deepEqual(authors(pr,issues),[]);
  ref.repository.name='project';
  assert.deepEqual(authors(pr,issues),['codex']);
});

test('manual assignment changes only the requested PR label family',async()=>{
 const calls=[];
 const git=github(repo,async args=>{
   calls.push(args);
   return args[0]==='label'?'[{"name":"reviewer:claude"}]':'';
 });
 await git.assign(make({labels:[{name:'agent:codex'},{name:'reviewer:copilot'},{name:'tester:claude'}]}),'reviewer','claude');
 assert.deepEqual(calls.at(-1),['pr','edit','28','-R',repo,'--add-label','reviewer:claude','--remove-label','reviewer:copilot']);
});

test('Labels assigns without launching, then Enter on Review starts that reviewer once',async()=>{
 const {app,calls}=setup();
 await app.refresh();
 app.key('l');app.key('1');
 assert.match(app.render(80,24),/reviewer:claude/);
 await app.key('1');
 assert.deepEqual(calls,['reviewer:claude']);
 assert.equal(app.s.reports.size,0);
 app.key('\x1b[C');
 const screen=stripVTControlCharacters(app.render(42,16));
 assert.match(screen,/‹ \[v\] Review · claude ›/);
 assert.equal(screen.split('\n').length,16);
 assert.ok(screen.split('\n').every(line=>line.length<=42));
 await app.key('\r');
 assert.equal(app.s.menus.length,0);
 assert.equal(calls.length,2);
 assert.match(calls[1],/Claude review · APPROVE/);
 const {review}=Array.from(app.s.reports.values())[0];
 assert.equal(review.provider,'claude');
 assert.equal(review.text,'report');
});

test('Review shortcut uses the assigned reviewer only and guards against stale labels',async()=>{
 const {app,pr,calls}=setup();
 pr.labels=[{name:'tester:claude'},{name:'reviewer:copilot'}];
 await app.refresh();
 await app.key('v');
 assert.deepEqual(calls,['copilot']);
 await app.key('v');
 assert.match(app.s.message,/already/);
 pr.labels.push({name:'reviewer:claude'});
 await app.key('v');
 assert.match(app.s.message,/duplicate/);
 assert.deepEqual(calls,['copilot']);

 const stale=setup({verify:async p=>({...p,labels:[{name:'reviewer:copilot'}]})});
 stale.pr.labels=[{name:'reviewer:claude'}];
 await stale.app.refresh();
 await stale.app.key('v');
 assert.match(stale.app.s.message,/Assignment changed/);
 assert.deepEqual(stale.calls,[]);
 assert.equal(stale.app.s.reports.size,0);
});
test('standalone container controls work without PRs and require stop confirmation',async()=>{
 const calls=[];
 const app=createConsole({repo,posts:fakePosts(repo),git:{list:async()=>[]},paint(){},
   status:async provider=>({agent:'running',proxy:'running',auth:provider==='claude'}),
   manage:async(provider,action)=>calls.push([provider,action])});
 await app.refresh();
 await app.poll();
 const screen=stripVTControlCharacters(app.render(100,25));
 assert.match(screen,/\[a\] Agents +● Claude +▲ Codex/);
 for(const key of ['a','2','6','1'])await app.key(key);
 assert.deepEqual(calls,[['codex','setup']]);
 assert.match(app.s.message,/already running/);
 await app.key('2');
 // The names and keys of the issues, and Enter answers the question with Back.
 const buttons=()=>[...stripVTControlCharacters(app.render(400,25)).matchAll(/\[(Esc|.)\] (.+?)(?= {2}|$)/gm)].map(([,k,label])=>k+' '+label.replace(/ ›$/,''));
 assert.deepEqual(buttons().slice(0,2),['Esc Back','y Stop containers']);
 await app.key('\r');assert.equal(calls.length,1);
 assert.deepEqual(buttons(),['1 Start containers','2 Stop containers','r Restart containers','3 Details','4 Open shell','5 Agent activity','6 Sign in required','7 Update account','8 Sign out','Esc Back']);
 assert.match(stripVTControlCharacters(app.render(400,25)),/‹ \[1\] Start containers ›[\s\S]*already running\.\s*$/,'the first option is chosen, and the last line says why it is off');
 await app.key('2');
 await app.key('y');
 assert.deepEqual(calls.at(-1),['codex','stop']);
 await app.key('\x1b');
 await app.key('1');
 app.s.busy.set('claude',{role:'review',number:2});
 await app.key('2');
 await app.key('y');
 assert.equal(calls.length,2);
});
test('failed shared login check blocks assignment before dispatch',async()=>{
 const pr=make();
 const app=createConsole({repo,posts:fakePosts(repo),paint(){},git:{list:async()=>[pr],view:async()=>pr},
   ready:async()=>{throw Error('Setup required');}});
 await app.refresh();
 await app.dispatch(pr,'review','claude');
 assert.equal(app.s.overlay.text,'Setup required');
 assert.equal(app.s.busy.size,0);
});

test('reviews are posted as advisory comments and never approve',async()=>{
 const pr=make({labels:[{name:'agent:codex'},{name:'reviewer:claude'},{name:'tester:claude'}],closingIssuesReferences:[]});
 const posts=[];
 let failure=false;
 const api=github(repo,async args=>{
   if(args[0]==='pr')return JSON.stringify(pr);
   if(failure)throw Error('Forbidden');
   posts.push(args);
 });
 for(const event of ['APPROVE','REQUEST_CHANGES']){
   assert.equal(await api.review(pr,'body','review','claude',event),event);
   assert.ok(posts.at(-1).includes('event=COMMENT')&&posts.at(-1).includes('commit_id='+pr.headRefOid));
   assert.ok(posts.at(-1).includes('body=body\n\n_Advisory review. The owner approves and merges._'));
 }
 await api.review(pr,'results','test','claude');
 assert.ok(posts.at(-1).includes('body=results'));
 assert.doesNotMatch(posts.flat().join(' '),/event=(APPROVE|REQUEST_CHANGES)/);
 failure=true;
 await assert.rejects(api.review(pr,'body','review','claude','APPROVE'),/Forbidden/);
});

test('current decisions survive comments, never new commits',()=>{
 const pr=make({reviewDecision:'APPROVED'});
 const add=(state,body)=>pr.reviews.push({authorAssociation:'OWNER',commit:{oid:pr.headRefOid},state,body});
 add('APPROVED');
 assert.equal(reviewState(pr),'approved');
 add('CHANGES_REQUESTED');add('COMMENTED','question');
 assert.equal(reviewState(pr),'changes');
 add('COMMENTED','**Codex review · APPROVE** · sha');
 assert.equal(reviewState(pr),'advisory OK');
 pr.headRefOid='other';
 assert.equal(reviewState(pr),'new commits');
});

test('send back confirms the provider and checks the revision again',async()=>{
 const pr=make({headRefName:'feature',reviews:[{authorAssociation:'OWNER',state:'COMMENTED'}]});
 const calls=[];
 let head=pr.headRefOid;
 const app=createConsole({repo,posts:fakePosts(repo),paint(){},git:{list:async()=>[pr],view:async()=>({...pr,headRefOid:head})},
   rework:async(provider,fresh)=>calls.push([provider,fresh.headRefName])});
 await app.refresh();
 app.key('R');app.key('2');assert.equal(calls.length,0);
 await app.key('y');assert.deepEqual(calls,[['codex','feature']]);
 assert.match(app.render(120,30),/Nothing to fix/);
 app.key('\x1b');
 app.key('R');app.key('1');head='changed';await app.key('y');
 assert.equal(calls.length,1);
 assert.match(app.s.message,/changed/);
});

test('invalid decision cannot post and failed publication can be retried',async()=>{
 const pr=make({labels:[{name:'reviewer:claude'}]});
 let output='no decision',posts=0;
 const app=createConsole({repo,posts:fakePosts(repo),paint(){},analyze:async()=>output,git:{
   list:async()=>[pr],view:async()=>pr,verify:async()=>pr,diff:async()=>'+change',
   review:async(_,body,role,provider,event)=>{
     assert.equal(event,'REQUEST_CHANGES');
     if(++posts===1)throw Error('Forbidden');
     return event;
   }
 }});
 await app.refresh();await app.key('v');
 assert.equal(posts,0);
 app.key('\x1b');output='<<<DISPATCHER REVIEW\nREQUEST_CHANGES\nFix line 5\nDISPATCHER REVIEW>>>';await app.key('v');
 assert.equal(posts,1);
 app.key('\x1b');assert.match(app.render(120,30),/not posted/);
 app.key('e');app.key('1');app.key('P');await app.key('y');
 assert.equal(posts,2);assert.match(app.render(120,30),/advisory fixes/);
});

test('send back defaults to the implementation agent and overrides last one run',async()=>{
 const pr=make({headRefName:'feature',reviews:[{authorAssociation:'OWNER',state:'COMMENTED'}],labels:[{name:'reviewer:claude'}]});
 const calls=[];
 const app=createConsole({repo,posts:fakePosts(repo),paint(){},git:{list:async()=>[pr],view:async()=>pr},
   rework:async provider=>calls.push(provider)});
 await app.refresh();
 for(const key of ['\r','1','\r']){
   app.key('R');
   assert.match(app.render(120,30),/Codex · original/);
   app.key(key);await app.key('y');app.key('\x1b');
 }
 pr.owners=['claude'];
 app.key('R');app.key('\r');await app.key('y');
 assert.deepEqual(calls,['codex','claude','codex','claude']);
});

test('menu divider identifies the selected provider and nested action until Esc',async()=>{
 const app=createConsole({repo,posts:fakePosts(repo),git:{list:async()=>[]},paint(){},manage(){},status:async()=>({agent:'running',proxy:'running'})});
 await app.poll();
 const screen=()=>stripVTControlCharacters(app.render(42,16));
 await app.key('a');
 for(const [key,name] of [['1','Claude'],['2','Codex']]){
   await app.key(key);
   assert.ok(screen().includes('Agents › '+name+' containers ─'));
   app.key('2');
   assert.ok(screen().includes(name+' containers › Stop containers'));
   app.key('\x1b');
   assert.ok(screen().includes('Agents › '+name+' containers ─'));
   app.key('\x1b');
   assert.ok(!screen().includes('Agents › '+name+' containers ─'));
 }
});

test('header spinner advances during a refresh and disappears on completion',async t=>{
 let finish,now=0;
 t.mock.method(Date,'now',()=>now);
 const app=createConsole({repo:'org/project',posts:fakePosts('org/project'),paint(){},git:{list:()=>new Promise(resolve=>{finish=resolve;})}});
 const refresh=app.refresh();
 const header=()=>app.render(90,24).split('\n')[0];
 const first=header();
 now+=150;
 assert.notEqual(header(),first);
 finish([]);await refresh;
 assert.match(header(),/^PR Dispatcher/);
});

test('re-review reloads private discussion notes and current GitHub feedback at the same head',async t=>{
 const {collectNote}=await import('../src/handoff.mjs');
 const {mkdtempSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const root=mkdtempSync(join(tmpdir(),'re-review-'));
 const previous=process.env.DISPATCH_STATE_DIR;
 process.env.DISPATCH_STATE_DIR=root;
 t.after(()=>{
   if(previous===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=previous;
   rmSync(root,{recursive:true,force:true});
 });
 const pr=make({labels:[{name:'reviewer:claude'}],closingIssuesReferences:[{number:26},
   {number:19,repository:{nameWithOwner:'other/repo'}}]});
 const inputs=[],posts=[];
 let comment='First observation';
 const git={list:async()=>[pr],view:async()=>pr,verify:async()=>pr,diff:async()=>'+change',
   linkedIssues:async()=>[],discussion:async()=>({comments:[{body:comment}],inline:[{body:'Check this line'}]}),
   review:async(_pr,body)=>posts.push(body)};
 const app=createConsole({repo,posts:fakePosts(repo),git,paint(){},analyze:async(...args)=>{
   inputs.push(args[5]);return '<<<DISPATCHER REVIEW\nAPPROVE\nVerified current change\nDISPATCHER REVIEW>>>';
 }});
 await app.refresh();
 await app.dispatch(pr,'review','claude');
 for(const [number,isPR,finding] of [[28,true,'Inspect far zoom'],[26,false,'docs/roof.png'],[19,false,'Unrelated issue']]){
   const note={version:1,revision:pr.headRefOid,findings:[finding],evidence:[],nextSteps:[]};
   await collectNote('container','lease',repo,number,isPR,'codex',async()=>({stdout:JSON.stringify(note)}));
 }
 comment='New capture reference';
 await app.dispatch(pr,'review','claude');
 assert.equal(inputs[0].handoff,'');
 assert.match(inputs[1].handoff,/Inspect far zoom/);
 assert.match(inputs[1].handoff,/docs\/roof.png/);
 assert.doesNotMatch(inputs[1].handoff,/Unrelated issue/);
 assert.equal(inputs[1].comments[0].body,comment);
 assert.equal(inputs[1].inline[0].body,'Check this line');
 assert.equal(posts.length,2);
 assert.doesNotMatch(posts.join(' '),/Inspect far zoom|roof.png/);
});
test('polling keeps the selected PR details on screen and skips repaints when nothing changed',async()=>{
 let release,paints=0,body='details';
 const pr=make();
 const git={list:async()=>[pr],view:async()=>{await new Promise(resolve=>{release=resolve;});return {...pr,body};}};
 const app=createConsole({repo,posts:fakePosts(repo),git,paint(){paints++;},open(){},quit(){}});
 const first=app.refresh();await new Promise(resolve=>setImmediate(resolve));release();await first;
 const shown=app.s.details;
 const second=app.refresh();await new Promise(resolve=>setImmediate(resolve));
 assert.match(stripVTControlCharacters(app.render(100,30)),/#28 · Fix review screen/);
 assert.doesNotMatch(app.render(100,30),/Loading details/);
 const before=paints;release();await second;
 assert.equal(app.s.details,shown);
 assert.equal(paints-before,1);
 body='edited description';
 const third=app.refresh();await new Promise(resolve=>setImmediate(resolve));release();await third;
 assert.notEqual(app.s.details,shown);
 assert.match(stripVTControlCharacters(app.render(100,40)),/edited description/);
});

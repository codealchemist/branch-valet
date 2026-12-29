import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fakePosts} from './fake-check.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {releaseConsole} from '../src/release-console.mjs';
import {ownerLabels,waitForOwner,releaseReview,releaseReviewPrompt,reviewStatus,rewriteDue,roundsOf,roundsOver} from '../src/release-review.mjs';
import {flowLines,moments} from '../src/flow.mjs';
import {prSteps} from '../src/pr-flow.mjs';
import {correctionStep,createReleaseView,releaseSteps} from '../src/release-view.mjs';
import {releaseStore} from '../src/release.mjs';
import {parsePersonal,settings} from '../src/settings.mjs';
import {reviewBlock} from '../src/task-output.mjs';

const label=name=>({name}),brief={pr:9,version:'1.1.0',previous:'1.0.0',level:'minor',why:'1 pull request at this level',breaking:'a saved game no longer loads',
  prs:[10,11].map(number=>({key:'k'+number,number,title:'Change '+number,body:'Body '+number,labels:['bug'],kind:'fix',level:'patch',why:'label bug',patch:'+patch of '+number}))};
const pull=(change={})=>({number:9,repo:'o/r',title:'Release v1.1.0',url:'u',state:'OPEN',isDraft:false,isCrossRepository:false,headRefName:'release/v1.1.0',headRefOid:'h1',baseRefOid:'b',baseRefName:'main',owners:['claude'],
  labels:[label('agent:claude'),label('reviewer:codex')],reviews:[],reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[],...change});
function store(t,state={}){
  const root=mkdtempSync(join(tmpdir(),'release-review-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const made=releaseStore('o/r',root);made.saveBrief(brief);made.save({pr:9,head:'h1',text:'t1',version:'1.1.0',level:'minor',...state});return made;
}

test('the reviewer gets what was merged, and later only what is new',()=>{
  const first=releaseReviewPrompt('o/r',brief,'+## v1.1.0');
  assert.match(first,/from 1\.0\.0 to 1\.1\.0 \(minor\)[^]*a saved game no longer loads[^]*\+## v1\.1\.0[^]*Number: 10[^]*patch of 10[^]*patch of 11/);
  assert.doesNotMatch(first,/browser|earlier review/i);
  const later=releaseReviewPrompt('o/r',{...brief,chosen:true},'x',{known:['k10'],earlier:'PR 10 is vague'});
  assert.match(later,/owner chose this version[^]*PR 10 is vague[^]*Number: 10[^]*patch of 11/);assert.doesNotMatch(later,/patch of 10/);
  const large={...brief,prs:Array.from({length:200},(_,i)=>({...brief.prs[0],key:String(i),number:i,body:'x'.repeat(9000),patch:'y'.repeat(9000)}))};
  assert.ok(Buffer.byteLength(releaseReviewPrompt('o/r',large,'z'.repeat(200000)))<350000);
});

test('a release is reviewed with its own question, and once for each text',async t=>{
  const saved=store(t),questions=[],posted=[];
  let head='h1',diff='+entry';
  const releases=releaseReview('o/r',{store:saved,asking:async(provider,prompt,name,options)=>{questions.push({provider,prompt,options});return reviewBlock.start+'\nREQUEST_CHANGES\nPR 10 is vague.\n'+reviewBlock.end;}});
  const git={list:async()=>[pull({headRefOid:head})],view:async()=>pull({headRefOid:head}),verify:async()=>pull({headRefOid:head}),diff:async()=>diff,review:async(pr,text)=>{posted.push(text);return 'COMMENT';}};
  const app=createConsole({repo:'o/r',posts:fakePosts('o/r'),paint(){},git,releases:()=>releases,analyze:async()=>{throw Error('the usual review');}});
  await app.refresh();await app.dispatch(pull(),'review','codex');
  assert.equal(posted.length,1);assert.match(posted[0],/^\*\*Codex review · REQUEST_CHANGES\*\*/);
  assert.deepEqual([questions[0].provider,questions[0].options.bucket,questions[0].options.reviewTarget],['codex','review','o/r#9']);
  assert.deepEqual([releases.done(pull(),'codex'),releases.done(pull(),'claude')],[true,false]);
  saved.save({head:'h2'});assert.equal(releases.done(pull({headRefOid:'h2'}),'codex'),true,'only the number changed');
  assert.equal(releases.done(pull({headRefOid:'mine'}),'codex'),false,'your own commit');
  head='h3';saved.save({head:'h3',text:'t2'});assert.equal(releases.done(pull({headRefOid:'h3'}),'codex'),false);
  await app.refresh();await app.dispatch(pull({headRefOid:'h3'}),'review','codex');
  assert.match(questions[1].prompt,/PR 10 is vague/);assert.doesNotMatch(questions[1].prompt,/patch of 10/);
  saved.saveBrief({...brief,pr:8});await assert.rejects(app.dispatch(pull({headRefOid:'h3'}),'review','codex'),/Press 3 and then w/);
});

test('agents are not sent to edit a release',async()=>{
  const app=createConsole({repo:'o/r',posts:fakePosts('o/r'),paint(){},rework:async()=>assert.fail(),git:{list:async()=>[pull({reviews:[{state:'COMMENTED',body:'x',authorAssociation:'OWNER'}]})]}});
  await app.refresh();
  assert.ok(!app.remote(app.s.prs[0]).some(item=>item.action==='send-back'));
  await assert.rejects(app.sendTested(pull(),'claude'),/Agents do not edit a release/);
});

test('the state of the review, and when the writer starts by itself',()=>{
  const state={pr:9,text:'t1',reviewer:'codex'},id=(change,now)=>reviewStatus({...state,...change},now).id,reviewed={pr:9,text:'t1',provider:'codex',decision:'APPROVE'};
  assert.deepEqual([id({},{auto:true}),id({}),id({},{failed:true}),id({},{running:{provider:'codex'}}),id({reviewer:null}),id({unlabeled:true}),id({text:undefined})],['next','waiting','failed','running','nobody','unlabeled','old']);
  assert.deepEqual([id({reviewed}),id({reviewed:{...reviewed,text:'t0'}}),id({reviewed:{...reviewed,decision:'REQUEST_CHANGES'}})],['passed','waiting','changes']);
  assert.deepEqual([id({text:undefined},{asks:true}),id({reviewed},{asks:true}),id({},{approved:true})],['changes','changes','passed'],'what GitHub says counts too');
  const now={auto:true,asks:true,request:'5'},due=(change,other)=>rewriteDue({...state,...change},{...now,...other},2);
  assert.deepEqual(due(),{pr:9,count:1,request:'5'});
  assert.equal(due({},{auto:false}),null);assert.equal(due({},{request:''}),null,'the list does not have the review yet');assert.equal(due({},{running:{provider:'codex'}}),null);
  assert.equal(due({rounds:{pr:9,count:1,request:'5'}}),null,'each request once');
  assert.equal(due({rounds:{pr:9,count:1,request:'4'}}).count,2);assert.equal(due({rounds:{pr:9,count:2,request:'4'}}),null);
  assert.equal(due({rounds:{pr:8,count:2,request:'4'}}).count,1,'another release');
  const over=(change,limit=2)=>roundsOver({...state,rounds:{pr:9,count:2},rewritten:{pr:9,text:'t1'},...change},limit);
  assert.deepEqual([over(),over({text:'t2'}),over({rounds:{pr:9,count:1}}),over({},3),over({},0)],[true,false,false,false,false],'texts of a later merge are reviewed');
});

test('how many rounds is a setting',()=>{
  assert.equal(settings.reviewRounds,2);
  assert.equal(parsePersonal('{"reviewRounds":0}').settings.reviewRounds,0);
  for(const wrong of ['-1','1.5','11','"2"'])assert.throws(()=>parsePersonal('{"reviewRounds":'+wrong+'}'),/reviewRounds/);
});

test('the agent: label says who corrects and updates a release',async()=>{
  let state,labels,reasons,child,tip='b',until={};
  const started=[],now={auto:true,asks:true,request:'1'},console=(change={},names=['claude','codex'])=>{
    state={pr:9,base:'b',text:'t1',agent:'claude',forced:null,...change};started.length=0;child=null;
    return releaseConsole({repo:'o/r',folder:'/p',now:()=>at,store:{read:()=>state,save:item=>{state={...state,...item};}},running:async({job})=>Boolean(job),agents:()=>names.map(name=>({name,reason:reasons[name]||'',until:until[name]})),review:()=>({...now,agent:labels.find(name=>name.startsWith('agent:'))?.slice(6)}),
      ask:async path=>path.includes('/commits/')?{sha:tip}:{state:'open',base:{ref:'main'},labels:labels.map(label)},start:args=>{started.push(args.join(' '));return child={on(){}};}});
  };
  let at=1;reasons={};
  // Claude prepared it, and you gave it to Codex. Both labels name Codex.
  labels=['agent:codex','reviewer:codex','review:changes-requested'];await console().tick();assert.deepEqual(started,['--prepare --agent codex --rewrite']);
  console().prepare({rewrite:true});assert.deepEqual(started,['--prepare --agent codex --rewrite'],'also with the key e');
  reasons={codex:'Start the containers of Codex first.'};await console().tick();assert.deepEqual(started,[],'only you can solve that, so it waits');
  // At its usage limit another agent does it. Without one, it waits.
  until={codex:Date.now()+3600000};reasons={codex:'Codex is at its limit.'};await console().tick();assert.deepEqual(started,['--prepare --agent claude --instead-of codex --rewrite']);
  console().prepare({rewrite:true});assert.deepEqual(started,['--prepare --agent claude --instead-of codex --rewrite']);
  console().prepare({agent:'codex'});assert.deepEqual(started,[],'an agent that you pick is not replaced');
  reasons.claude='Claude is not signed in.';await console().tick();assert.deepEqual(started,[]);until={};
  reasons={};labels=['agent:codex'];await console({},['claude']).tick();assert.match(started[0],/--agent claude/,'an agent that you do not use');
  labels=['agent:codex','agent:claude'];await console({agent:'codex'}).tick();assert.match(started[0],/--agent codex/,'two labels say nothing');
  // An update after a merge, too.
  now.asks=false;tip='c';labels=['agent:codex'];const app=console();await app.tick();at+=6*60000;await app.tick();assert.deepEqual(started,['--prepare --agent codex']);
  const shown=(labels,change)=>releaseSteps({...state,reviewer:'codex',...change},{pr:9},{id:'changes',due:true,agent:labels}).find(step=>/Fixes/.test(step.name)).detail;
  assert.deepEqual([shown('codex'),shown('')],['Codex starts by itself','Claude starts by itself']);
  assert.equal(correctionStep(state,9,{...now,asks:true,agent:'codex'}).detail,'Codex starts by itself');
  assert.equal(reviewStatus({pr:9,text:'t',reviewer:'codex'},{auto:true,agent:'codex',same:true}).id,'same');
});

test('the console starts the rewrite with Auto Send on, for some rounds, and e starts them again',async()=>{
  let state={pr:9,base:'b',text:'t1',agent:'codex',forced:null},now={auto:false,asks:true,request:'1'},reason='',child;
  const started=[],app=releaseConsole({repo:'o/r',folder:'/p',store:{read:()=>state,save:change=>{state={...state,...change};}},running:async({job})=>Boolean(job),agents:()=>[{name:'codex',reason}],review:()=>now,
    ask:async path=>path.includes('/commits/')?{sha:'b'}:{state:'open',base:{ref:'main'},labels:[]},start:args=>{started.push(args.join(' '));return child={on(name,run){if(name==='exit')this.exit=run;}};}});
  const round=async()=>{const before=started.length;await app.tick();if(child){child.exit();child=null;}await app.watch();return started.length-before;};
  assert.equal(await round(),0);
  now={...now,auto:true};reason='Codex is not signed in.';assert.equal(await round(),0,'it waits for its agent');assert.equal(state.rounds,undefined);
  reason='';assert.equal(await round(),1);assert.equal(started[0],'--prepare --agent codex --rewrite');assert.equal(await round(),0);
  now={...now,request:'2'};assert.equal(await round(),1);
  now={...now,request:'4'};assert.equal(await round(),0,'your turn');
  app.prepare({rewrite:true});child.exit();child=null;await app.watch();assert.equal(state.rounds.count,0);assert.equal(await round(),0);
  now={...now,request:'5'};assert.equal(await round(),1);
});

test('the release view shows the review and offers the rewrite',async()=>{
  let state={pr:9,url:'u',version:'1.1.0',agent:'claude',text:'t1',reviewer:'codex',last:{ok:true,at:1,text:'Ready.'},run:{agent:'claude',from:'1.0.0',pr:9,started:1,steps:{}}},now={};
  const asked=[],app={saved:()=>state,reload(){},busy:()=>'',working:()=>false,step:()=>'',outdated:()=>false,canStop:()=>true,agent:()=>'claude',agents:()=>[],prepare:options=>asked.push(options),tag(){},stop(){},job:()=>null,review:()=>now};
  const view=createReleaseView({repo:'o/r',app,read:async()=>({open:{number:9,version:'1.1.0',url:'u',body:''},past:[]})});await view.refresh();
  const frame=()=>view.render(120,50).replace(/\x1b\[[0-9;]*[A-Za-z]/g,'');
  assert.match(frame(),/Open · waits for your review[^]*Code review +Codex starts with Auto Send on[^]*Fixes after review +only if a review asks for changes/);assert.doesNotMatch(frame(),/\[e\]/);
  now={running:{provider:'codex',started:Date.now()}};assert.match(frame(),/v1\.1\.0 +Codex is reviewing/);
  const reviewed={pr:9,text:'t1',provider:'codex',decision:'REQUEST_CHANGES',body:'PR 10 is vague.',at:1};
  now={auto:true,asks:true,request:'1'};state={...state,reviewed};
  assert.match(frame(),/Open · review asks for changes[^]*Fixes after review +Claude starts by itself[^]*What the review of Codex says[^]*PR 10 is vague/);
  state={...state,rounds:{pr:9,count:2,request:'0'}};assert.match(frame(),/Fixes after review +your turn after 2 rounds/);
  assert.match(frame(),/\[e\] Rewrite with the review/);view.key('e');assert.deepEqual(asked,[{rewrite:true}]);
  now={};state={...state,reviewed:{...reviewed,decision:'APPROVE'}};assert.match(frame(),/Open · review passed[^]*Code review +Codex · nothing to change[^]*Fixes after review +nothing to fix/);
  state={...state,text:'t3',rounds:{pr:9,count:2,request:'0'},rewritten:{pr:9,text:'t3'}};assert.match(frame(),/Code review +your turn after 2 rounds/);
});

test('the flow has one line for all reviews and one for all fixes, with their times',()=>{
  const at=(...time)=>new Date(2030,0,...time).getTime(),reviews=[{at:at(2,17,5),who:'codex'},{at:at(2,17,20),who:'codex'}],fixes=[{pr:9,at:at(2,17,12),who:'claude'}];
  const state={pr:9,agent:'claude',fixes,run:{steps:{pull:{status:'passed',detail:'PR #9'}}}},lines=(change,row,review,width=100)=>flowLines(releaseSteps({...state,...change},{pr:9,...row},review),{width,styled:false,frame:'>'}).filter(line=>/Code review|Fixes/.test(line)).map(line=>line.trim());
  const [review,fix]=lines({},{},{id:'passed',provider:'codex',listed:reviews});
  assert.match(review,/^✓ +Code review ×2 +Codex · nothing to change · Jan 2 17:05, 17:20$/);assert.match(fix,/^✓ +Fixes after review +Claude · Jan 2 17:12$/);
  // The second correction runs, and the review keeps its line.
  const running=lines({run:{rewrite:true,steps:{}}},{working:true},{id:'waiting',listed:reviews});
  assert.match(running[0],/^! +Code review ×2 +asks for changes · Jan 2 17:05, 17:20$/);assert.match(running[1],/^> +Fixes after review ×2 +running · writes the texts again · Jan 2 17:12$/);
  assert.match(lines({},{working:true},{id:'passed',listed:reviews})[0],/^○ +Code review ×2 +waiting/,'the update brings other texts');
  // With less room the oldest times go first, and the count stays.
  assert.match(lines({},{},{id:'passed',provider:'codex',listed:reviews},70)[0],/×2 +Codex · nothing to change · …, Jan 2 17:20$/);
  assert.match(lines({},{},{id:'passed',provider:'codex',listed:reviews},55)[0],/×2 +Codex · nothing to change$/);
  assert.equal(moments([at(2,17,5),at(3,9,0)]),'Jan 2 17:05, Jan 3 09:00');
});

test('reviews of GitHub and of this computer are counted once',()=>{
  const own=[{pr:9,at:1000000,who:'codex'},{pr:9,at:9000000,who:'codex'},{pr:8,at:1,who:'codex'}];
  assert.deepEqual(roundsOf({pr:9,reviews:own},[{at:500000,who:'@dana'},{at:990000,who:'codex'}]).reviews.map(item=>item.at),[500000,990000,9000000]);
  assert.deepEqual(roundsOf({pr:9,reviews:own}).reviews.map(item=>item.at),[1000000,9000000]);
});

test('the list of pull requests shows the corrections of a release, not an old attempt to send it back',async()=>{
  const at=(...time)=>new Date(2030,0,...time).getTime(),asked=pull({labels:[label('review:changes-requested')],reviews:[{state:'COMMENTED',body:'**Codex review · REQUEST_CHANGES** · h1\n\nPR 10 is vague.',submittedAt:new Date(2030,0,2,17,5).toISOString(),authorAssociation:'OWNER',author:{login:'dana'},commit:{oid:'h1'}}]});
  const log=['Failed during fix: Unexpected manifest or lockfile edits','Checking PR'].map((text,i)=>new Date(2030,0,2,17,20-i).toISOString()+' · claude · fix · h1 · '+text);
  const changes=(release,change)=>prSteps({pr:{...asked,...change},state:{stage:'Checking package manifests',held:true,updated:at(2,17,20),reason:'Unexpected manifest or lockfile edits',events:[]},log,release}).find(step=>step.short==='Changes');
  const state={pr:9,agent:'claude',text:'t1',reviewer:'codex'},now={auto:true,asks:true,request:'1'},step=(change,other,options)=>correctionStep({...state,...change},9,{...now,...other},options);
  assert.match(changes(null,{headRefName:'agent/issue-9'}).detail,/Claude · stopped at Prepare/,'another pull request');
  assert.deepEqual([changes().status,changes().detail,changes().children],['held','3 Releases, then e',undefined],'without the record of the release');
  assert.deepEqual([changes(step()).status,changes(step()).detail],['pending','Claude starts by itself']);
  assert.equal(changes(step({},{auto:false})).detail,'3 Releases, then e');
  assert.equal(changes(step({rounds:{pr:9,count:2,request:'0'}})).detail,'your turn after 2 rounds · 3 Releases, then e');
  const fixes=[{pr:9,at:at(2,17,12),who:'claude'}],running=changes(step({fixes,run:{rewrite:true}},{},{working:true}));
  assert.deepEqual([running.status,running.detail,running.count,running.times],['running','Claude · writes the texts again',2,[at(2,17,12)]]);
  assert.deepEqual([step({fixes},{asks:false}).status,step({fixes},{asks:false}).detail],['passed','Claude']);
  assert.equal(correctionStep(state,8,now),null);assert.equal(step({},{asks:false}),null);
  // The last line of the view says the same, without R.
  for(const [correction,wanted] of [[()=>null,/A review asks for changes · 3 Releases, then e writes the texts again/],[()=>step(),/A review asks for changes · Claude starts by itself/]]){
    let screen='';
    const app=createConsole({repo:'o/r',posts:fakePosts('o/r'),paint(){},rework:async()=>{},correction,git:{list:async()=>[asked]},notice:''});
    await app.refresh();screen=app.render(150,40).replace(/\x1b\[[0-9;]*[A-Za-z]/g,'');
    assert.match(screen,wanted);assert.doesNotMatch(screen,/R Send back|\[R\]/);
  }
});

test('the reviewer leaves what a label decides to the owner',t=>{
  const prs=[{...brief.prs[0],type:'feature',kind:'feature',why:'type:feature on its issue'},{...brief.prs[1],type:'fix',guessed:true},{...brief.prs[1],number:12,type:'docs',kind:'maintenance',why:'type:docs on the pull request',settled:true}];
  const prompt=releaseReviewPrompt('o/r',{...brief,prs},'x');
  assert.match(prompt,/never request changes for that[^]*For the owner: PR 12 needs the label type:refactor[^]*type feature, set by type:feature on its issue[^]*type fix, proposed by the writer[^]*type docs, chosen by the owner/);
  assert.deepEqual(ownerLabels('Fine.\n- **For the owner:** PR 10 needs the label `type:refactor`, because.\nFor the owner: PR 11 needs the label type:nothing\nPR 12 has type:docs'),[{number:10,type:'refactor'}]);
  const saved=store(t);saved.saveBrief({...brief,prs});
  releaseReview('o/r',{store:saved}).save(pull(),{provider:'codex',decision:'APPROVE',text:'For the owner: PR 10 needs the label type:refactor, because x.\nFor the owner: PR 11 needs the label type:docs, because x.'});
  assert.deepEqual(saved.read().owner.map(item=>[item.number,item.type,item.now]),[[10,'refactor','feature']],'the writer can still change a proposed one');
  assert.deepEqual(waitForOwner(saved.read().owner,[],prs,[10]),[]);
  assert.deepEqual(waitForOwner(saved.read().owner,[],[{...prs[0],why:'type:feature on the pull request'}]),[],'its label changed since then');
});

test('the console shows what waits for you, and T changes the label',async()=>{
  const owner=[{number:10,title:'Move the menu',type:'refactor',now:'feature',why:'type:feature on its issue'}],wrote=[];
  let state={pr:9,url:'u',version:'1.1.0',agent:'claude',text:'t1',reviewer:'codex',owner,reviewed:{pr:9,text:'t1',provider:'codex',decision:'APPROVE',body:'Fine.',at:1},last:{ok:true,at:1,text:'Ready.'},run:{agent:'claude',from:'1.0.0',pr:9,started:1,steps:{},prs:[]}},now={};
  const app={saved:()=>state,reload(){},busy:()=>'',working:()=>false,step:()=>'',outdated:()=>false,canStop:()=>true,agent:()=>'claude',agents:()=>[],prepare(){},setTypes:async list=>wrote.push(list),tag(){},stop(){},job:()=>null,review:()=>now};
  const view=createReleaseView({repo:'o/r',app,read:async()=>({open:{number:9,version:'1.1.0',url:'u',body:''},past:[]})});await view.refresh();
  const frame=()=>view.render(130,50).replace(/\x1b\[[0-9;]*[A-Za-z]/g,'');
  assert.match(frame(),/Open · needs a label from you[^]*PR #10 needs the label type:refactor from you[^]*type:feature on its issue decides[^]*Fixes after review +PR #10 needs type:refactor · T changes it/);
  view.key('T');view.key('y');await new Promise(setImmediate);assert.deepEqual(wrote,[[{number:10,type:'refactor',now:'feature'}]]);
  assert.deepEqual([correctionStep(state,9,now).status,correctionStep(state,9,now).detail],['held','PR #10 needs type:refactor · 3 Releases, then T']);
  // The last round is over, with and without a review of the last texts.
  state={...state,owner:[],rounds:{pr:9,count:2,request:'1'},rewritten:{pr:9,text:'t1'},reviewed:undefined,instead:{text:'Codex is at its usage limit until 14:00, so Claude did this.'}};
  assert.match(frame(),/Open · your turn, 2 rounds[^]*Codex is at its usage limit until 14:00/);assert.equal(correctionStep({...state,fixes:[{pr:9,at:1,who:'claude'}]},9,now).status,'held');
  state={...state,reviewed:{pr:9,text:'t1',provider:'codex',decision:'REQUEST_CHANGES',body:'x',at:1}};now={auto:true,asks:true,request:'2'};
  assert.match(frame(),/Open · your turn, changes asked/);
  // Agents at their limit.
  const until=Date.now()+3600000;state={...state,rounds:undefined,rewritten:undefined};now={...now,writer:'claude',away:until};
  assert.match(frame(),/Fixes after review +Claude is at its usage limit until .* · it starts by itself then/);
  state={...state,reviewed:undefined};now={auto:true,reviewerAway:until};
  assert.match(frame(),/Code review +Codex is at its usage limit until .* · you can merge without it/);
});

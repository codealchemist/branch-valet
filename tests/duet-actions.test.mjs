import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bridgeFiles,startBridge} from '../src/bridge.mjs';
import {FITS,actionFiles,contract,decisions,labelActions,masked,offer,outbound,parseRequest,requestLine} from '../src/duet-actions.mjs';
import {answer,hook} from '../src/duet-tools.mjs';
import {issueRecord} from '../src/bridge-state.mjs';
import {busyText,capacity,turns} from '../src/agent-capacity.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {workflow} from '../src/workflow.mjs';

const repo='o/r',head='a'.repeat(40);
function folder(t){const dir=mkdtempSync(join(tmpdir(),'actions-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;}
const held=(kind,items,extra={})=>{let state={held:true,provider:'codex',pending:{kind,id:kind+'-1',sha:head,items,...extra}};return {read:()=>structuredClone(state),save:next=>{state=structuredClone(next);}};};
const list=(store,extra)=>decisions(repo,{on:'issue',number:12,store,saved:()=>'resumed',...extra});
const named=(items,action)=>items.filter(item=>item.action===action);
const mail={type:'email',title:'Email address',path:'src/a.js',line:3,key:'k1',preview:'j…@….com',count:1},token={type:'credential',title:'Token or password (github pat)',path:'src/b.js',line:9,key:'k2',preview:'40 characters',count:1};

test('a line says what happens, and any change gives it another code',()=>{
  const first=offer(repo,{action:'resume',on:'issue',number:12,agent:'codex',state:1}),again=offer(repo,{action:'resume',on:'issue',number:12,agent:'codex',state:1});
  assert.match(first.line,/^Do [0-9A-F]{6}: Resume Codex on issue 12 of o\/r\. If the checks pass, it pushes and opens or updates the pull request\.$/);
  assert.equal(first.line,again.line);assert.ok(!first.button);
  assert.notEqual(first.code,offer(repo,{action:'resume',on:'issue',number:12,agent:'codex',state:2}).code);
  assert.notEqual(first.code,offer('o/other',{action:'resume',on:'issue',number:12,agent:'codex',state:1}).code);
});

test('every approval shows a button with the finding, never a key',()=>{
  const items=list(held('privacy',[mail,token]));
  const accept=named(items,'accept'),reject=named(items,'reject');
  assert.equal(accept.length,2,'with a credential, one by one');
  assert.ok(accept.every(item=>item.button)&&reject.every(item=>!item.button));
  assert.match(accept[1].details,/2\. Credential · Token or password \(github pat\) · src\/b\.js, line 9 · value not shown/);
  assert.doesNotMatch(accept[1].details,/40 characters/);assert.match(accept[1].details,/Anyone who can read the repository/);
  assert.match(accept[0].line,/Accept email address 1 of 2 in issue 12 of o\/r\. Other findings still wait/);
  assert.equal(named(list(held('privacy',[mail,{...mail,key:'k3'}])),'accept').length,3,'personal data also together');
  const secret='ghp_'+'a1B2c3D4e5'.repeat(4).slice(0,36);
  const [scan]=list(held('security',['CI file a/.github/workflows/x.yml b/.github/workflows/x.yml','a/x.sh b/x.sh  +curl -H '+secret+' jane.doe@corp-mail.com']));
  assert.ok(scan.button);assert.match(scan.details,/CI file a\/\.github\/workflows\/x\.yml/);
  assert.doesNotMatch(scan.details,new RegExp(secret+'|jane'));
  const packages=list(held('dependencies',[{name:'left-pad',version:'1.3.0',reason:'Pads'}]));
  assert.match(packages[0].details,/left-pad@1\.3\.0 · Pads/);assert.equal(packages.length,2);
  const versions=list(held('diverged',['x'],{ours:'b'.repeat(40),theirs:'c'.repeat(40)}));
  assert.deepEqual(versions.map(item=>[item.action,Boolean(item.button)]),[['merge',false],['theirs',true],['ours',true]]);
});

test('findings are decided one by one, and the last one resumes the work',async()=>{
  const store=held('privacy',[mail,token]);
  assert.equal(await named(list(store),'accept')[1].run(),undefined);
  assert.equal(store.read().decision,undefined);
  const rest=list(store),old=named(list(held('privacy',[mail,token])),'reject')[0];
  assert.notEqual(old.code,named(rest,'reject')[0].code);
  assert.match(named(rest,'reject')[0].line,/Codex then resumes to fix it/);
  assert.equal(await named(rest,'reject')[0].run(),'resumed');
  assert.deepEqual(store.read().decision.allowed.map(item=>item.key),['k2']);
  assert.deepEqual(list(store),[]);
  const packages=held('dependencies',[{name:'a',version:'1.0.0',reason:'x'},{name:'b',version:'1.0.0',reason:'x'}]);
  await named(list(packages),'accept').at(-1).run();await named(list(packages),'reject')[0].run();
  assert.deepEqual(packages.read().decision.allowed.map(item=>item.name),['b']);
});

test('nothing is accepted that the button cannot show',()=>{
  const items=list(held('security',Array.from({length:40},(_,i)=>'File '+i+' '+'x'.repeat(290))));
  assert.equal(items[0].line,undefined);assert.match(items[0].console,/Decide in the console/);
  assert.match(items[1].line,/Reject 40 security findings/);
  assert.match(list(held('security',['x'.repeat(900)]))[0].details,/… \(cut\)/);
  assert.equal(masked('see jane.doe@corp-mail.com'),'see [email address]');
});

test('labels change as in the console',()=>{
  const lines=(record,apply)=>labelActions(repo,{number:12,...record},apply);
  const found=lines({labels:['agent:codex','priority:low']}).map(item=>item.line.slice(11));
  assert.ok(found.some(line=>line.startsWith('Put agent:claude on issue 12 of o/r, instead of agent:codex')));
  assert.ok(found.some(line=>line.startsWith('Take priority:low off issue 12')));
  assert.ok(found.some(line=>/Put status:ready on issue 12 of o\/r\. With Auto Send on, its agent starts\.$/.test(line)));
  assert.ok(!lines({status:'in-review',labels:[]}).some(item=>/status:/.test(item.line)));
  assert.deepEqual(lines({labels:[]}).map(item=>item.line),lines({labels:[]},()=>{}).map(item=>item.line),'the session works out the same lines');
});

// A console with one normal and one sensitive action, and the session beside it.
async function pair(t){
  const root=folder(t),session=join(root,'session'),files=bridgeFiles(root),did=[];
  mkdirSync(session);
  const store=held('security',['CI file a/x b/x']),offers=()=>[offer(repo,{action:'pause',run:()=>did.push('pause'),said:()=>'Dispatch paused.'}),
    ...decisions(repo,{on:'issue',number:12,store,saved:()=>did.push('resumed')})];
  const bridge=startBridge({files,every:0,alert(){},actions:offers,read:()=>({console:'issues',repo,issues:[{number:12,labels:[],state:store.read()}]})});
  await bridge.tick();
  const timer=setInterval(()=>void bridge.tick(),50);t.after(()=>clearInterval(timer));
  const transcript=join(root,'transcript.jsonl');
  let id=0;
  const say=(text,origin={kind:'human'})=>{appendFileSync(transcript,JSON.stringify({type:'user',origin,promptId:'p'+(++id),message:{content:text}})+'\n');return hook('prompt',session,{prompt:text,prompt_id:'p'+id},root);};
  const guard=(tool,line,mode='default')=>hook('tool',session,{tool_name:'mcp__branchvalet__'+tool,tool_input:{line},permission_mode:mode,transcript_path:transcript,prompt_id:'p'+id},root);
  const use=async(tool,args)=>(await answer({id:1,method:'tools/call',params:{name:tool,arguments:args}},files,session)).result.content[0].text;
  return {did,files,session,root,say,guard,use,store,lines:offers().map(item=>item.line)};
}

test('an action runs once, and only from a message that has its line',async t=>{
  const {did,files,say,guard,use,lines:[pause]}=await pair(t);
  assert.match(await use('get_actions',{}),/"line":"Do [0-9A-F]{6}: Pause/);
  assert.match(guard('run_action',pause).refused,/exact line/,'no message yet');
  say('The BranchValet status changed at 10:00');assert.match(guard('run_action',pause).refused,/does not contain/);
  say('Try "'+pause+'" please');assert.match(guard('run_action',pause).refused,/does not contain/,'only quoted');
  say(pause,{kind:'peer',verifiedPeerPid:7});assert.match(guard('run_action',pause).refused,/another program/);
  say(pause,null);assert.match(guard('run_action',pause).refused,/another program/,'without a known sender');
  say('Hola\n> `'+pause+'`\nGracias');
  assert.equal(guard('run_action',pause).refused,'');
  assert.equal(await use('run_action',{line:pause}),'BranchValet did it. The console says: "Dispatch paused."');
  assert.deepEqual(did,['pause']);
  assert.match(guard('run_action',pause).refused,/already ran/);
  assert.match(await use('run_action',{line:'Do 000000: Push everything.'}),/does not offer/);
  await new Promise(done=>setTimeout(done,100));
  assert.deepEqual(files.readEvents().filter(item=>item.event==='duet-action').map(item=>[item.action,item.result]),[['pause','started'],['pause','done']]);
});

test('a sensitive action needs the button that shows its own text',async t=>{
  const {did,files,session,root,say,guard,use,store,lines:[,accept]}=await pair(t),press=details=>hook('button',session,{tool_name:'mcp__branchvalet__confirm_action',tool_input:{line:accept,details}},root);
  say(accept);
  assert.match(await use('run_action',{line:accept}),/needs the confirmation button/);
  assert.match(await use('confirm_action',{line:accept}),/button was not shown/);
  for(const mode of ['auto','dontAsk','bypassPermissions',null])assert.match(guard('confirm_action',accept,mode).refused,/manual permission mode/);
  const {refused,button}=guard('confirm_action',accept);
  assert.equal(refused,'');assert.match(button,/1\. CI file a\/x b\/x/);
  press('Something harmless');assert.match(await use('confirm_action',{line:accept}),/button was not shown/,'another text');
  press(button);assert.match(await use('confirm_action',{line:accept}),/BranchValet did it/);
  assert.deepEqual(did,['resumed']);assert.equal(store.read().decision.allowed.length,1);
  // A request without the button is refused by the console too.
  const queue=actionFiles(files.root),next=await pair(t),other=actionFiles(next.files.root),id=other.ask({console:'issues',repo,line:next.lines[1]});
  await new Promise(done=>setTimeout(done,200));
  assert.deepEqual(other.answer(id),{state:'refused'});assert.deepEqual(next.did,[]);
  assert.equal(queue.withdraw(id),false);
});

test('a new message takes away what an earlier button allowed',async t=>{
  const {session,root,say,guard,use,lines:[,accept]}=await pair(t);
  say(accept);
  hook('button',session,{tool_name:'mcp__branchvalet__confirm_action',tool_input:{line:accept,details:guard('confirm_action',accept).button}},root);
  say('Otra cosa');assert.match(await use('confirm_action',{line:accept}),/button was not shown/);
  assert.match(readFileSync(join(session,'activity.jsonl'),'utf8'),/"event":"button"/);
});

test('a request runs without the list, only for the state that was seen',async t=>{
  const {did,say,guard,use}=await pair(t),send=async(line,tool='run_action')=>{say(line);const {refused}=guard(tool,line);return refused||use(tool,{line});};
  assert.match(await use('get_status',{}).then(()=>use('get_actions',{number:12})),/"action":"accept"/);
  assert.equal(await send('Do pause on o/r.'),'BranchValet did it. Pause, so that no new work starts. The console says: "Dispatch paused."');
  assert.match(guard('run_action','Do pause on o/r.').refused,/already ran/);
  say('Please pause');assert.match(guard('run_action','Do pause on o/r').refused,/does not contain/);
  say('Do pause on o/r',{kind:'peer',verifiedPeerPid:7});assert.match(guard('run_action','Do pause on o/r').refused,/another program/);
  assert.match(await send('Do pause on o/other'),/No open console works on o\/other/);
  assert.match(await send('Do pause everything'),/Blocked: an action needs its exact line, or a request/);
  const wrong=await send('Do reject on issue 12 of o/r, seen failed.');
  assert.match(wrong,/^Not done\. It is now "security", not "failed"\. What fits now:\nDo accept on issue 12 of o\/r, seen security\.\nDo reject on/);
  assert.match(await send('Do reject on issue 12 of o/r'),/must say the state, which is "security"/);
  assert.match(await send('Do resume on issue 12 of o/r, seen security'),/does not offer that now/);
  assert.match(await send('Do resume on issue 99 of o/r, seen failed'),/no state for issue 99/);
  assert.match(await send('Do accept on issue 12 of o/r, seen security'),/needs the confirmation button/);
  assert.deepEqual(did,['pause']);
  assert.match(await send('Do reject on issue 12 of o/r, seen security'),/did it\. Reject 1 security finding/);assert.deepEqual(did,['pause','resumed']);
});

test('the button of a request stands for the exact line that it showed',async t=>{
  const {did,session,root,say,guard,use,store,lines:[,accept]}=await pair(t),request='Do accept on issue 12 of o/r, seen security.';
  say(request);
  assert.match(guard('confirm_action','Do accept on issue 12 of o/r, seen failed.').refused,/does not contain/);
  const {button,line}=guard('confirm_action',request);
  assert.equal(line,accept);assert.match(button,/1\. CI file a\/x b\/x/);
  assert.match(await use('confirm_action',{line}),/button was not shown/);
  hook('button',session,{tool_name:'mcp__branchvalet__confirm_action',tool_input:{line,details:button}},root);
  // Another finding while the button is on screen.
  const before=store.read();store.save({...before,pending:{...before.pending,id:'new',items:['CI file a/y b/y']}});
  await new Promise(done=>setTimeout(done,1200));
  assert.match(await use('confirm_action',{line}),/^Not done/);assert.deepEqual(did,[]);
  assert.equal(guard('confirm_action',request).refused,'Blocked: this message already ran this line. It needs a new message.');
  say('Do pause on o/r');assert.match(guard('confirm_action','Do pause on o/r').refused,/needs no button/);
  say('Do accept on issue 12 of o/r, seen failed');assert.match(guard('confirm_action','Do accept on issue 12 of o/r, seen failed').refused,/It is now "security"/);
});

test('an issue has one state word, and the contract knows it',()=>{
  const now=(labels,state={},extra={})=>issueRecord(repo,{number:12,labels:labels.map(name=>'status:'+name),state,...extra}).record.state;
  const work={held:true,stage:'Implementation',updated:1};
  const found=[now([]),now(['ready']),now(['in-progress'],{...work,reason:'npm test failed'}),now(['in-progress'],{...work,interrupted:{by:'you'}}),now(['in-progress'],{...work,reason:'Agent stopped without submitting'}),
    now(['in-progress'],{stage:'Published'}),now(['in-progress'],{...work,pending:{kind:'privacy',id:'p'},decision:{}}),now(['in-progress'],{},{running:'work'}),now(['in-review'],{},{heldReview:[1,2]}),
    ...['privacy','security','secrets','dependencies','diverged'].map(kind=>now(['in-progress'],{...work,pending:{kind,id:'p',items:[]}}))];
  assert.deepEqual(found,['new','ready','failed','interrupted','needs-you','in-progress','decided','working','held-review','privacy','security','security','packages','diverged']);
  assert.ok(found.every(word=>Array.isArray(FITS.issue[word])));
});

test('a busy agent is the reason, also for a line that Duet already had',async t=>{
  const root=folder(t),files=bridgeFiles(root);let busy=[];
  const line=(agent,blocked)=>offer(repo,{action:'conflicts',push:true,on:'pr',number:57,agent,state:1,blocked,run(){}});
  const pr={number:57,headRefOid:head,baseRefOid:'b'.repeat(40),mergeable:'CONFLICTING',closingIssuesReferences:[],reviews:[],statusCheckRollup:[]};
  const steps=['Privacy','Security','Tests','Push','Review','Merge'].map(name=>({name,status:name==='Merge'?'failed':'passed'}));
  const items=()=>['claude','codex'].map(agent=>line(agent,busy.includes(agent)&&busyText(agent,'development',[{on:'issue',number:52,work:'work'},{on:'pr',number:agent==='codex'?62:58,work:'fix'}])));
  const bridge=startBridge({files,every:0,alert(){},actions:items,read:()=>({console:'prs',repo,pulls:[{pr,steps}],
    capacity:capacity([{agent:'codex',jobs:[{on:'pr',number:62,work:'pipeline'},{on:'pr',number:63,work:'review'}]},{agent:'claude',jobs:[{on:'issue',number:52,work:'work'},{on:'issue',number:53,work:'work'}]}],[])})});
  const use=async(name,args)=>(await answer({id:1,method:'tools/call',params:{name,arguments:args}},files)).result.content.map(item=>item.text).join('\n');
  await bridge.tick();
  const {line:early}=items()[1],request='Do conflicts-push on PR 57 of o/r, seen conflicts';
  busy=['codex'];await bridge.tick();
  assert.equal(await use('run_action',{line:early}),'Not done. Codex is busy with issue 52 and PR 62, and it takes 2 development jobs at a time.');
  assert.match(await use('run_action',{line:request}),/^Not done\. Codex is busy with .*PR 62.*\. What fits now:\nDo conflicts-push with claude on PR 57/,'another agent only by name');
  busy=['codex','claude'];await bridge.tick();
  assert.match(await use('run_action',{line:request}),/Claude is busy with .*PR 58.*Codex is busy with .*PR 62/);
  assert.match(await use('get_actions',{number:57}),/"blocked":"Codex is busy/);assert.doesNotMatch(await use('get_actions',{}),/blocked":/);
  const seen=JSON.parse((await use('get_status',{})).split('\n').slice(1).join('\n')).consoles[0].capacity;
  assert.deepEqual(seen.agents,[{agent:'codex',development:{limit:2,free:1,jobs:[{on:'pr',number:62,work:'update'}]},reviews:{limit:2,free:1,jobs:[{on:'pr',number:63,work:'review'}]}},
    {agent:'claude',development:{limit:2,free:0,jobs:[{on:'issue',number:52,work:'work'},{on:'issue',number:53,work:'work'}]},reviews:{limit:2,free:2,jobs:[]}}]);
});

test('the turns of all consoles, without their free text',()=>{
  const box=name=>'branch-valet-agent-'+name,found=turns([{kind:'agent',running:true,label:'o/r #52 work',container:box('claude'),mib:1},
    {kind:'agent',bucket:'review',label:'o/r PR #58',container:box('claude'),reason:'review limit'},{kind:'agent',label:'o/r issue #9',container:box('codex'),reason:'Earlier agent waiting'},
    {kind:'agent',label:'my private words',container:'other',reason:'else'},{kind:'test',running:true,label:'x'}]);
  assert.deepEqual(found,{limitPerAgent:{review:2,development:2},running:[{agent:'claude',kind:'development',on:'issue',number:52,repo}],waiting:[{agent:'claude',kind:'review',on:'pr',number:58,repo,reason:'its agent has all turns of this kind taken'},
    {agent:'codex',kind:'development',on:'issue',number:9,repo,reason:'not enough memory for Docker'},{agent:undefined,kind:'development',reason:undefined}]});
  assert.match(contract(),/up to 2 development jobs and 2 reviews at a time/);
});

test('keys of the Security step are accepted one at a time, with the button and without their value',()=>{
  const key={...token,path:'src/a.js'},other={...token,key:'k-other',path:'src/b.js'},items=list(held('secrets',[key,other]));
  assert.deepEqual(items.map(item=>item.action),['accept','accept','reject','reject','reject']);
  assert.ok(items.slice(0,2).every(item=>item.button&&/value not shown[\s\S]*also in its history/.test(item.details)));
});

test('several findings need the exact line of each choice',async t=>{
  const root=folder(t),files=bridgeFiles(root),store=held('privacy',[mail,token]);
  const bridge=startBridge({files,every:0,alert(){},actions:()=>list(store),read:()=>({console:'issues',repo,issues:[{number:12,labels:[],state:store.read()}]})});
  await bridge.tick();
  const reply=(await answer({id:1,method:'tools/call',params:{name:'run_action',arguments:{line:'Do accept on issue 12 of o/r, seen privacy'}}},files)).result.content[0].text;
  assert.match(reply,/needs an exact choice\.\nDo [0-9A-F]{6}: Accept email address 1 of 2/);
});

test('the contract covers every action, and text from others cannot be one',()=>{
  const named=[...Object.values(FITS.repo),...Object.values(FITS.issue).flat(),...Object.values(FITS.pr).flat(),...Object.values(FITS.story).flat()];
  for(const name of named)for(const agent of [undefined,'codex']){
    const line=requestLine({name,agent,...(FITS.repo.includes(name)?{}:{on:'pr',number:7}),repo:'some.owner/my-repo.js'},'open');
    const {seen,...parsed}=parseRequest(line);
    assert.deepEqual([parsed.name,parsed.agent,parsed.repo],[name,agent,'some.owner/my-repo.js'],line);
    assert.doesNotMatch(outbound('note: '+line),/\bDo /);
  }
  const text=contract(),docs=readFileSync(new URL('../docs/duet-connection.md',import.meta.url),'utf8');
  for(const name of named)assert.ok(text.includes(name)&&docs.includes('`'+name+'`'),name);
  for(const state of [...Object.keys(FITS.issue),...Object.keys(FITS.pr),...Object.keys(FITS.story)])assert.ok(docs.includes('`'+state+'`'),state);
  assert.ok(text.split('\n').every(line=>!parseRequest(line)),'reading it runs nothing');
});

test('the pull request list offers what its keys do, and keeps the screen',async t=>{
  const dir=folder(t),before=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;});
  const pr={number:31,title:'Secret title',state:'OPEN',isDraft:false,isCrossRepository:false,headRefOid:head,baseRefOid:'b'.repeat(40),headRefName:'agent/issue-12',baseRefName:'main',mergeable:'CONFLICTING',owners:['codex'],labels:[{name:'agent:codex'}],
    reviews:[{authorAssociation:'OWNER',state:'COMMENTED',commit:{oid:head},body:'x'}],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[]};
  const steps=[],app=createConsole({repo,git:{list:async()=>[pr],view:async()=>pr},paint(){},rework:async()=>'',manage:async()=>{},status:async()=>({agent:'running',proxy:'running',auth:true}),runProposal:async(_,p,step)=>{steps.push(step);throw Error('stop here');}});
  await app.refresh();await app.poll();
  const kinds=()=>app.remoteAll().filter(item=>item.number===31).map(item=>[item.action,item.agent].filter(Boolean).join(' '));
  assert.deepEqual(kinds(),['conflicts claude','conflicts claude','conflicts codex','conflicts codex','send-back claude','send-back codex','review claude','review copilot','test claude']);
  assert.ok(app.remoteAll().every(item=>!/Secret/.test(item.line)));
  for(const item of app.remoteAll().filter(item=>item.number===31))assert.ok(FITS.pr.conflicts.includes(item.name),item.name);
  assert.ok(app.remoteAll().some(item=>item.action==='containers-restart'&&item.agent==='codex'));
  const store=workflow(repo,31,true);
  app.s.busy.set('codex',{number:62,role:'pipeline'});
  assert.ok(app.remote(pr).every(item=>item.run),'one of two');
  app.s.busy.set('codex fix',{provider:'codex',number:63,role:'fix'});
  const waits=app.remote(pr).filter(item=>item.blocked);
  assert.deepEqual([...new Set(waits.map(item=>item.agent+' '+item.blocked))],['codex Codex is busy with PR 62 and PR 63, and it takes 2 development jobs at a time']);
  assert.ok(waits.every(item=>!item.run)&&app.remote(pr).some(item=>item.agent==='claude'&&item.run));
  assert.deepEqual(app.agents().map(item=>[item.agent,item.jobs.length]),[['claude',0],['codex',2]]);app.s.busy.clear();
  store.save({provider:'codex',proposal:{provider:'codex',sha:'c'.repeat(40),expected:head,branch:'agent/issue-12'}});
  assert.deepEqual(kinds().slice(0,3),['push','check-privacy','check-security']);
  assert.ok(app.remote(pr).filter(item=>/^check-/.test(item.action)).every(item=>!item.button&&FITS.pr['update-ready'].includes(item.name)));
  const push=app.remote(pr).find(item=>item.action==='push');
  await app.key('m');const {menus}=app.s;
  await push.run();
  assert.deepEqual(steps,['privacy']);assert.equal(app.s.overlay,null);assert.equal(app.s.menus,menus,'your menu stays');
  store.save({...store.read(),held:true,pending:{kind:'security',id:'s',origin:'proposal',sha:head,items:['CI file a/x b/x']}});
  assert.deepEqual(kinds(),['accept'],'a rejection continues in a discussion');
  store.save({...store.read(),pending:{...store.read().pending,origin:'edit'}});assert.deepEqual(kinds(),[]);
});

test('the answer to a publish waits for the numbers of the new issues',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const root=folder(t),files=bridgeFiles(root),line='Do publish-stories on o/r.';mkdirSync(join(root,'session'));
  let finish;const item=offer(repo,{action:'publish-stories',stories:1,details:'Story 1.2',run:()=>new Promise(done=>finish=done),said:()=>'Created #21 (story 1.2).'});
  const bridge=startBridge({files,every:0,alert(){},actions:()=>[item],read:()=>({console:'issues',repo,issues:[]})});await bridge.tick();
  hook('prompt',join(root,'session'),{prompt:line,prompt_id:'p1'});hook('button',join(root,'session'),{tool_name:'mcp__branchvalet__confirm_action',tool_input:{line:item.line,details:item.details}});
  let said='';const asked=answer({id:1,method:'tools/call',params:{name:'confirm_action',arguments:{line:item.line}}},files,join(root,'session')).then(found=>said=found.result.content[0].text);
  for(let i=0;i<50&&!finish;i++){await bridge.tick();await new Promise(done=>setTimeout(done,20));}
  await new Promise(done=>setTimeout(done,300));t.mock.timers.tick(60000);await new Promise(done=>setTimeout(done,500));
  assert.equal(said,'','a minute later it still waits');
  finish();await asked;assert.match(said,/BranchValet did it\. The console says: "Created #21 \(story 1\.2\)\."/);
});

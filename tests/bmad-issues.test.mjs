import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

// The tools read BMAD when they are loaded, so this file is a repository with BMAD 7.
const found={skill:'.claude/skills/bmad-agent-dev',store:'repo',review:'',problems:[],names:{types:{epic:'epic',story:'story',spike:'spike',bug:'bug'},milestones:true,status:{backlog:'backlog','in-progress':'in-progress',review:'review'}}};
const saved=join(fs.mkdtempSync(join(tmpdir(),'bmad-issues-')),'bmad.json');
fs.writeFileSync(saved,JSON.stringify({...found,old:[]}));process.env.BRANCH_VALET_BMAD=saved;
test.after(()=>fs.rmSync(join(saved,'..'),{recursive:true,force:true}));
const {describe}=await import('../src/bmad-repo.mjs'),{blockers}=await import('../src/bmad-links.mjs'),{applySwitch,planText,switchPlan}=await import('../src/label-switch.mjs'),{statusLabels}=await import('../src/status-labels.mjs'),{planOf}=await import('../src/stories.mjs');
const {storyConsole,storyLabels,rowText}=await import('../src/story-issues.mjs');
const {dashboard:s,duetActions,key,linkedPrs,rowStatus,statusFor,queuedWork,poll}=await import('../src/dispatcher.mjs');

const I='_bmad-output/initiative-shop',C=I+'/tickets/epic-cart/',P=I+'/tickets/epic-pay/';
const spec=(title,more='')=>`---\ntype: epic\ntitle: ${title}\nrefined: true\n${more}---\n# ${title}\n\nWhy ${title}.\n`;
const story=(id,more='')=>`---\nid: ${id}\ntype: story\ntitle: Story ${id}\nrefined: true\nchange: feature\n${more}---\n# Story\n\nDo it.\n`;
const entries=(...ids)=>ids.map(id=>`[[entry]]\nid = ${id}\ntitle = "Story ${id}"\n`).join('');
const FILES=()=>({[I+'/initiative-shop.md']:'---\ntype: initiative\ntitle: Shop\nrefined: true\n---\n',
  [I+'/tickets/tickets.toml']:'[[epic]]\nid = 1\nslug = "epic-cart"\n[[epic]]\nid = 2\nslug = "epic-pay"\n',
  [C+'epic-cart.md']:spec('Cart'),[C+'tickets/tickets.toml']:entries(1,2,3),[C+'tickets/a.md']:story(1,'risk: high\n'),[C+'tickets/b.md']:story(2,'after: [1]\n'),[C+'tickets/c.md']:story(3,'hitl: true\n').replace('type: story','type: spike')+"\n- **Person's step (after):** read the report\n",
  [P+'epic-pay.md']:spec('Pay','after: [epic-cart]\n'),[P+'tickets/tickets.toml']:entries(1),[P+'tickets/d.md']:story(1)});
// The parts of GitHub that these relations use.
function world({files=FILES(),names=found.names,store='repo',fail=()=>{}}={}){
  const github={issues:[],milestones:[],calls:[],files};
  const ids=id=>github.issues.find(item=>item.id===id),get=number=>github.issues.find(item=>item.number===Number(number));
  const add=({title,body,labels=[],...more})=>{const number=github.issues.length+10,item={number,id:number*1000,html_url:'https://github.com/o/r/issues/'+number,state:'open',author_association:'OWNER',title,body,labels:labels.map(name=>({name})),blocked:[],milestone:null,...more};github.issues.push(item);return item;};
  const ask=async(path,{method='GET',body}={})=>{
    const [where,query='']=path.replace('repos/o/r/','').split('?'),parts=where.split('/'),item=parts[0]==='issues'&&parts[1]?get(parts[1]):null;
    if(method!=='GET')github.calls.push(method+' '+where);fail(method,where);
    const first=!/page=([2-9]|\d\d)/.test(query.replace('per_page=100',''));
    if(where==='issues')return first?structuredClone(github.issues):[];
    if(where==='milestones'){if(method==='POST'){github.milestones.push({number:github.milestones.length+1,...body});return github.milestones.at(-1);}return first?github.milestones:[];}
    if(parts[2]==='parent'){if(!item.parent)throw Object.assign(Error('HTTP 404'),{missing:true});return get(item.parent);}
    if(parts[2]==='sub_issues'){ids(body.sub_issue_id).parent=item.number;return {};}
    if(parts[2]==='dependencies'){if(method==='POST')item.blocked.push(ids(body.issue_id).number);return item.blocked.map(get);}
    if(parts[2]==='labels'){if(method==='DELETE')item.labels=item.labels.filter(({name})=>name!==decodeURIComponent(parts[3]));else item.labels.push(...body.labels.filter(name=>!item.labels.some(label=>label.name===name)).map(name=>({name})));return [];}
    if(method==='PATCH'){item.milestone=body.milestone;return item;}
    return item;
  };
  const plan=async()=>({commit:'a'.repeat(40),...await planOf({paths:Object.keys(github.files),read:async list=>list.map(path=>({path,text:github.files[path]}))},{method:'bmad'})});
  const create=async post=>{fail('CREATE',post.title);const item=add(post);return {number:item.number,url:item.html_url};};
  const open=()=>storyConsole({repo:'o/r',ask,plan,create,by:statusLabels(names),store,check:async()=>({items:[],problems:[]})});
  return {github,add,open,app:open(),ask};
}
const labels=item=>item.labels.map(label=>label.name).sort().join();
const at=(github,title)=>github.issues.find(item=>item.title===title&&!labels(item).includes('epic'));

test('stories are published as Sofia does: epic, milestone, order and labels',async()=>{
  const {github,app}=world();await app.refresh();
  await assert.rejects(app.publish(['1.2']),/1\.2 cannot be published yet\. Story 1\.1 comes first/);
  await assert.rejects(app.publish(['2.1']),/Epic 1 comes first and has no issue yet/);
  assert.deepEqual(app.next().map(row=>row.number),['1.1'],'one for a person is only published when you ask');
  const chosen=app.rows();assert.deepEqual(app.also(chosen.slice(0,2)),['The issue of epic 1: Cart. No agent works on it.','The milestone Shop, if it is not there yet.']);
  await app.publish(['1.1','1.2','1.3','2.1']);assert.equal(app.also(chosen).length,1,'the epics are there now');
  assert.deepEqual(github.issues.map(item=>[item.title,labels(item)]),[['Story 1','risk:high,type:feature,story,backlog,status:ready'.split(',').sort().join()],['Cart','backlog,epic'],['Story 2','backlog,status:ready,story,type:feature'],['Story 3','backlog,hitl,spike,type:feature'],['Story 1','backlog,status:ready,story,type:feature'],['Pay','backlog,epic']]);
  const [one,cart,two,three,pay1,pay]=github.issues;
  assert.deepEqual([one,two,three,pay1].map(item=>item.parent),[cart.number,cart.number,cart.number,pay.number]);
  assert.deepEqual([one,two,three,pay1].map(item=>item.blocked),[[],[one.number],[],[cart.number]]);
  assert.deepEqual(github.milestones.map(item=>item.title),['Shop']);assert.ok(github.issues.every(item=>item.milestone===1));
  assert.match(cart.body,/^<!-- branch-valet:epic v1 epic=1 [^\n]+-->\n> Generated from \[epic 1\][\s\S]*Why Cart\.\n$/);
  assert.deepEqual(app.rows().map(rowText),['Issue: ready','Issue: waits for 1.1','Issue for a person','Issue: waits for 1.3']);
  await app.refresh();assert.deepEqual(app.rows().map(row=>[row.state,row.can,Boolean(row.unfinished)]),Array(4).fill(['published',false,false]));
  await app.started(one.number);assert.equal(labels(cart),'epic,in-progress');
  github.calls.length=0;await app.started(two.number);assert.deepEqual(github.calls,[],'only the first story moves the epic');
});

test('an interrupted run leaves an issue that nothing starts, and another run completes it',async()=>{
  let cut=true;const {github,open,app}=world({fail:(method,where)=>{if(cut&&method==='POST'&&/sub_issues/.test(where))throw Error('connection lost');}});
  await assert.rejects(app.publish(['1.1']),/Created #10 \(story 1\.1\), then stopped: connection lost/);
  assert.equal(labels(github.issues[0]),'risk:high,story,type:feature','without a status no agent takes it');
  cut=false;const again=open();await again.refresh();
  const row=again.rows()[0];assert.deepEqual([rowText(row),row.can],['Issue not finished',true]);
  await again.publish(['1.1']);
  assert.equal(github.issues.length,2,'neither the story nor the epic is there twice');assert.equal(github.issues[0].parent,11);
  assert.match(labels(github.issues[0]),/backlog.*status:ready/);
});

test('a project with other names, or whose tickets are elsewhere, is respected',async()=>{
  const names=describe(['_bmad/scripts/render_skill.py','_bmad/method/scripts/tickets.py','.claude/skills/bmad-agent-dev/SKILL.md'],{'_bmad/custom/ticketing-store-config.toml':'[tickets.types]\nepic = ""\nstory = "user story"\ninitiative = ""\n[tickets.status]\nbacklog = "todo"\nin-progress = "doing"\nreview = "checking"\n'}).names;
  const {github,app}=world({names});await app.publish(['1.1','1.2','1.3','2.1']);
  assert.deepEqual(github.issues.map(item=>item.title),['Story 1','Story 2','Story 3','Story 1']);assert.equal(github.milestones.length,0);
  assert.deepEqual(github.issues[3].blocked,[10,11,12],'without an epic, all its stories come first');assert.match(labels(github.issues[0]),/todo,.*user story/);
  const sofia=world({store:'github',files:{...FILES(),[C+'tickets/a.md']:story(1,'tracker_id: "10"\n')}});
  sofia.add({title:'Story 1',body:'By Sofia',labels:['story','review']});await sofia.app.refresh();
  assert.deepEqual(sofia.app.rows().slice(0,2).map(row=>[row.issue?.number,row.can,rowText(row)]),[[10,false,'Issue: review'],[undefined,false,'Ready, waits for 1.1']]);
  assert.match(sofia.app.rows()[2].why,/Sofia \(bmad-agent-po\) creates the issues/);await assert.rejects(sofia.app.publish(['1.3']),/cannot be published/);
  const jira=world({store:'jira'});await jira.app.refresh();assert.match(jira.app.rows()[0].why,/keeps the tickets of this project in jira/);
});

test('closed work counts as done, and dropped work does not',async()=>{
  const {github,app}=world();await app.publish(['1.1','1.3']);
  github.files[C+'tickets/a-result.md']='---\nticket: 1\nstatus: built\n---\n';
  Object.assign(at(github,'Story 1'),{state:'closed',state_reason:'completed'});Object.assign(at(github,'Story 3'),{state:'closed',state_reason:'not_planned'});
  await app.refresh();assert.deepEqual(app.rows().slice(0,3).map(rowText),['✓ Done','Ready','Issue dropped']);
});

test('the labels of a story without BMAD 7 stay as they were',()=>{
  const row={state:'waiting',type:'fix',kind:'bug',hitl:false};
  assert.deepEqual(storyLabels(row,'',null),['type:fix']);assert.deepEqual(storyLabels({...row,state:'ready',hitl:true},'',null),['status:ready','type:fix']);
  assert.deepEqual(storyLabels(row),['status:ready','bug','backlog','type:fix']);
});

test('what comes first is asked with a limit, and unknown is not free',async()=>{
  let asked=0,time=0,wrong=false;const app=blockers({repo:'o/r',now:()=>time,ask:async()=>{asked++;if(wrong)throw Error('offline');return [{number:3,state:'closed'},{number:4,state:'open'}];}});
  assert.equal(app.of(9),null);await app.refresh([9],1000);assert.deepEqual(app.of(9),[4]);
  await app.refresh([9],1000);assert.equal(asked,1);time=2000;wrong=true;assert.equal(await app.refresh([9],1000),'offline');assert.deepEqual(app.of(9),[4]);
});

test('open issues move to the labels of BMAD, new one first',async()=>{
  const calls=[],open=[[5,'status:in-progress','agent:codex'],[4,'status:in-review','story'],[3,'status:ready'],[2,'question'],[1,'status:in-review','review'],[6,'status:ready','backlog']].map(([number,...names])=>({number,title:'T'+number,labels:names.map(name=>({name}))}));
  const run=async args=>{if(args[1]!=='list')calls.push(args.join(' '));return args[0]==='label'?JSON.stringify([{name:'story'}]):JSON.stringify(open);};
  const target={repo:'o/r',names:found.names,run},plan=await switchPlan(target);
  assert.deepEqual(plan.issues.map(({number,add,remove})=>[number,add,remove]),[[1,[],['status:in-review']],[3,['backlog'],[]],[4,['review'],['status:in-review']],[5,['in-progress'],['status:in-progress']]]);
  assert.match(planText('o/r',plan),/Created: .*backlog[\s\S]*4 open issues to change:[\s\S]*#5  T5\n +\+ in-progress  − status:in-progress/);assert.equal(calls.length,0,'the preview changes nothing');
  await applySwitch(target,plan);
  assert.deepEqual(calls.filter(call=>/edit 5/.test(call)),['issue edit 5 --repo o/r --add-label in-progress','issue edit 5 --repo o/r --remove-label status:in-progress']);
});

test('the console starts nothing on epics, for a person, or before its turn',async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'bmad-console-')),{PATH,DISPATCH_STATE_DIR:state}=process.env,codex='agent:codex';
  const list=[[20,'epic','in-progress'],[21,codex,'status:ready','backlog','model:light','story'],[22,codex,'status:ready','backlog','model:light'],[23,codex,'status:ready','hitl','model:light'],[24,codex,'review']].map(([number,...names])=>({number,title:'T'+number,url:'u',updatedAt:'1',assignees:[],labels:names.map(name=>({name}))}));
  fs.writeFileSync(join(dir,'list.json'),JSON.stringify(list));
  fs.writeFileSync(join(dir,'gh'),'#!/bin/sh\ncase "$*" in "issue list"*) cat "'+dir+'/list.json";; *issues/22/dependencies*) echo \'[{"number":21,"state":"open"}]\';; "api repos/o/r/issues/"*" --jq "*) echo \'{"number":20,"author_association":"OWNER","user":{"login":"me","type":"User"}}\';; *) echo "[]";; esac\n',{mode:0o755});
  fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexit 1\n',{mode:0o755});
  process.env.PATH=dir+':'+PATH;process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{process.env.PATH=PATH;if(state===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=state;Object.assign(s,{issues:[],autoDispatch:false});fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});});
  Object.assign(s,{repo:'o/r',issues:[],sel:0,paused:false,launching:false,autoDispatch:false,containerStates:{}});linkedPrs().set([]);
  await poll();
  const q=number=>s.issues.find(item=>item.number===number);
  assert.equal(rowStatus(q(20),{}).short,'Epic');assert.match(statusFor(q(20),codex).reason,/is an epic/);
  assert.match(rowStatus(q(22),{}).text,/Waits for #21, which comes first/);assert.match(statusFor(q(22),codex).reason,/waits for #21\./);
  assert.equal(rowStatus(q(23),{}).short,'For a person');assert.equal(statusFor(q(21),codex).reason,undefined);
  assert.match(statusFor(q(24),codex).reason,/In review/);
  s.autoDispatch=true;assert.deepEqual(queuedWork().map(item=>item.id).filter(id=>/^(work|choose) /.test(id)),['work 21 '+codex]);s.autoDispatch=false;
  assert.match(duetActions().find(item=>item.action==='start'&&item.number===23).blocked,/for a person/);
  const copilot=duetActions().find(item=>item.number===21&&/agent:copilot/.test(item.line));await copilot.run();assert.match(s.msg,/comes from BMAD, and GitHub Copilot does not work with it/);
  s.sel=3;key('w');assert.equal(s.menuMode,'confirm');assert.match(s.confirm.title,/marked #23 for a person/);key('\x1b');
  // Without the planning setting too, because the default branch has BMAD 7.
  key('4');assert.match(s.review?.app.render(100,30)||'',/Stories  o\/r/);key('1');assert.ok(!s.review);
});

test('a story has no issue while it still needs its owner',async()=>{
  const at=C+'tickets/c.md',open=async(text,more='')=>{const {github,app}=world({files:{...FILES(),[at]:story(3,more)+text}});await app.refresh();return {github,app,row:app.rows().find(row=>row.number==='1.3')};};
  const step="\n- **Person's step (before):** approve the assets:\n  - Kit, CC0\n  - Font, OFL\n- Other note.\n",{github,app,row}=await open(step,'hitl: true\n');
  assert.deepEqual([row.state,row.can,rowText(row)],['decide',false,'Decide first']);
  assert.match(row.why,/^It still needs you before an agent builds it: approve the assets:\n- Kit, CC0\n- Font, OFL$/m);
  await assert.rejects(app.publish(['1.3']),/1\.3 cannot be published: It still needs you/);assert.equal(github.issues.length,0);
  assert.match((await open("\nPerson's step: read it\n")).row.why,/before an agent builds it: read it \(the story does not say whether this comes before or after the build\)/);
  assert.match((await open('','hitl: true\n')).row.why,/does not say for what/);
  const later=(await open("\nPerson's step (after the build): read the report\n",'hitl: true\n')).row;assert.deepEqual([later.state,later.can,later.later],['ready',true,['read the report']]);
  const decided=(await open('\n- Decision: 2026-12-30, Bert approved the kit before the build.\n')).row;assert.deepEqual([decided.state,decided.asks],['ready',[]]);
  // The checkpoints are only in the list of stories.
  const list=C+'tickets/tickets.toml',listed=async(flags,text='')=>{const files={...FILES(),[at]:story(3)+text};files[list]+=flags;const {app}=world({files});await app.refresh();return app.rows().find(row=>row.number==='1.3');};
  const plan=await listed('plan_checkpoint = true\n');assert.deepEqual([plan.state,plan.can],['decide',false]);assert.match(plan.why,/approve its plan \(plan_checkpoint/);
  assert.match((await listed('plan_checkpoint = true\n',"\nPerson's step: read it\n")).why,/\n1\. approve its plan[^\n]*\n2\. read it/,'all of it at once');
  assert.equal((await listed('plan_checkpoint = true\n','\n- Decision: 2026-12-30, plan checkpoint approved.\n')).state,'ready');
  assert.match((await listed('done_checkpoint = true\n')).later[0],/approve the result/);
  // Only a warning, because an ordinary requirement can sound like that too.
  const prose=(await open('\n- **Checkpoint:** Bert approves the mock before Amelia starts.\n')).row;assert.deepEqual([prose.can,prose.asks],[true,['Checkpoint: Bert approves the mock before Amelia starts.']]);
});

test('an issue that exists stays as it is when its story names no step',async()=>{
  const files=FILES(),{github,app}=world({files});await app.refresh();await app.publish(['1.3']);
  github.files[C+'tickets/c.md']=files[C+'tickets/c.md'].replace(' (after)','');await app.refresh();
  assert.equal(app.rows().find(row=>row.number==='1.3').state,'published');
});

test('Duet gets every open point of a story with a refused publish, when it asks, and as something that waits',async()=>{
  const {bridgeFiles,startBridge}=await import('../src/bridge.mjs'),{answer}=await import('../src/duet-tools.mjs');
  const files={...FILES(),[C+'tickets/c.md']:story(3,'hitl: true\nafter: [1]\n')+"\n- **Person's step (before):** approve the assets:\n  - Kit, CC0, by jane.doe@gmail.com\n- Unknown: which font?\n",[C+'tickets/b.md']:story(2,'after: [1]\n')+"\nPerson's step (before): open the account\n"};
  const {app}=world({files}),root=fs.mkdtempSync(join(tmpdir(),'bmad-duet-')),bridge=bridgeFiles(root),alerts=[];test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let at=Date.now();const started=startBridge({files:bridge,every:0,now:()=>at,alert:text=>alerts.push(text),labels:()=>async()=>{},read:()=>({console:'issues',repo:'o/r',readAt:at,auto:false,paused:false,issues:[],pulls:[],stories:app.rows(),signIn:[]})});
  const call=async(name,args={})=>(await answer({id:1,method:'tools/call',params:{name,arguments:args}},bridge)).result.content.map(item=>item.text).join('\n');
  await app.refresh();await started.tick();
  assert.deepEqual(started.waiting(),[],'their turn has not come, because story 1.1 has no issue');
  assert.match(await call('get_decisions',{story:'1.3'}),/"itsTurn":false/);
  await app.publish(['1.1']);await app.refresh();await started.tick();
  assert.deepEqual(started.waiting().map(item=>[item.kind,item.on,item.number,item.url]),[['decisions','story','1.2',undefined],['decisions','story','1.3',undefined]]);
  at+=31000;await started.tick();assert.match(alerts[0],/answer what story 1\.2 needs from you before it gets an issue in the Issues console/);
  assert.match(await call('get_status'),/story 1\.3 needs from you/);assert.doesNotMatch(await call('get_status'),/which font/,'the normal status has no texts');
  const refused=await call('confirm_action',{line:'Do publish on story 1.3 of o/r, seen decide.'});
  assert.match(refused,/^Not done\./);for(const part of [/approve the assets/,/Kit, CC0/,/answer this question: which font\?/,/tickets\/c\.md/,/Decision: lines/])assert.match(refused,part);
  assert.doesNotMatch(refused,/jane\.doe@gmail|open the account/,'no personal data, and only this story');
  assert.match(await call('run_action',{line:'Do publish-stories on o/r.'}),/open the account[^]*which font/);
  assert.match(await call('get_decisions',{story:'2.1'}),/No story/);
  // The answers are merged, so the story no longer waits.
  files[C+'tickets/c.md']=story(3,'after: [1]\n')+'\n- Decision: 2026-12-30, the kit and Nunito.\n';await app.refresh();await started.tick();assert.deepEqual(started.waiting().map(item=>item.number),['1.2']);
});

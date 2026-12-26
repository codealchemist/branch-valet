import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {exportFile,knownRepos,project,refresh,startExport,write} from '../src/export.mjs';
import {collect,fromStages,historyDir,readRuns,saveGithub,saveRuns} from '../src/history.mjs';
import {repoKey} from '../src/task-output.mjs';
import {workflow} from '../src/workflow.mjs';
import {routingRecords} from '../src/issue-routing.mjs';

const repo='o/r',MINUTE=60000,T0=Date.parse('2026-12-24T10:00:00Z'),at=minutes=>new Date(T0+minutes*MINUTE).toISOString();
function state(t){
  const dir=mkdtempSync(join(tmpdir(),'export-')),old=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(old===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=old;rmSync(dir,{recursive:true,force:true});});
  return dir;
}
let id=0;
function log(dir,item,kind,agent,start,end,result='exit 0'){
  const file=join(dir,'job-logs',['branch-valet',repoKey(repo),item,T0+start*MINUTE,kind,agent,'0000000'+id++].join('-')+'.log');
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,'private output of /Users/jane\n'+(result?'\n[Process ended · '+result+' · '+at(end)+']\n':''));
  utimesSync(file,new Date(at(end)),new Date(at(end)));
  return file;
}
const stages=(...list)=>list.map(([minutes,name])=>({time:T0+minutes*MINUTE,name}));
const idle={active:[],now:T0+600*MINUTE};

const issue=(number,extra={})=>({number,title:'Add a lamp',state:'OPEN',createdAt:at(-60),closedAt:null,labels:[{name:'agent:codex'},{name:'bug'}],...extra});
const pull=(number,extra={})=>({number,state:'OPEN',isDraft:false,isCrossRepository:false,headRefName:'agent/issue-7',author:{login:'jane'},createdAt:at(30),mergedAt:null,closedAt:null,
  additions:5,deletions:1,changedFiles:2,closingIssuesReferences:[{number:7}],reviews:[],...extra});
function github(t,{issues=[],pulls=[],labels=''}={}){
  const calls=[];
  const run=async args=>{calls.push(args);return args[0]==='api'?labels:JSON.stringify(args[0]==='issue'?issues:pulls);};
  return {calls,save:(name,options)=>saveGithub(name,{...options,run,now:()=>T0+(calls.length+100)*MINUTE})};
}

// The keywords that docs/dashboard.schema.json uses. strict also refuses fields that it does not name.
const schema=JSON.parse(readFileSync(new URL('../docs/dashboard.schema.json',import.meta.url),'utf8'));
function problems(value,rule=schema,path='',strict=true){
  if(rule.$ref)return problems(value,schema.$defs[rule.$ref.split('/').at(-1)],path,strict);
  const type=value===null?'null':Array.isArray(value)?'array':Number.isInteger(value)?'integer':typeof value,wrong=[];
  if(rule.type&&![rule.type].flat().includes(type))return [path+' is '+type];
  if('const' in rule&&value!==rule.const||rule.enum&&!rule.enum.includes(value))wrong.push(path+' has '+value);
  if(rule.pattern&&typeof value==='string'&&!new RegExp(rule.pattern).test(value))wrong.push(path+' has '+value);
  if(rule.minimum>value)wrong.push(path+' has '+value);
  for(const part of rule.allOf||[])wrong.push(...problems(value,part,path,strict&&Boolean(part.$ref)));
  for(const name of rule.required||[])if(!Object.hasOwn(value,name))wrong.push(path+'.'+name+' is missing');
  if(rule.properties)for(const [name,item] of Object.entries(value))wrong.push(...rule.properties[name]?problems(item,rule.properties[name],path+'.'+name,strict):strict?[path+'.'+name+' is not in the schema']:[]);
  if(rule.items)value.forEach((item,i)=>wrong.push(...problems(item,rule.items,path+'['+i+']',strict)));
  return wrong;
}
const saved=()=>JSON.parse(readFileSync(exportFile(),'utf8'));

test('the logs of jobs become runs, without their text',t=>{
  const dir=state(t);
  log(dir,7,'work','codex',0,20);log(dir,7,'review','claude',25,30,'exit 1');log(dir,'pr9','fix','claude',40,50,'signal SIGTERM');log(dir,7,'work','codex',60,70,'');
  log(dir,'pr9','tests','claude',51,52);
  assert.deepEqual(collect(repo,idle).map(({on,number,kind,agent,started,result})=>[on,number,kind,agent,(started-T0)/MINUTE,result]).sort((a,b)=>a[4]-b[4]),
    [['issue',7,'work','codex',0,'finished'],['issue',7,'review','claude',25,'failed'],['pr',9,'fix','claude',40,'stopped'],['issue',7,'work','codex',60,'interrupted']]);
  assert.equal(collect(repo,{...idle,active:[{on:'issue',number:7}]}).length,3,'the one that still runs is not a run yet');
});

test('the saved stages say how work ended, also from before the logs',t=>{
  const dir=state(t);
  const record={provider:'codex',stage:'Published',updated:T0+90*MINUTE,events:stages([-30,'Verification 1/3'],[0,'Dependencies'],[5,'Security review'],[60.05,'Dependencies'],[90,'Published'])};
  assert.deepEqual(fromStages('issue',7,record,()=>false).map(({kind,agent,result})=>[kind,agent,result]),[['work',null,'needs-decision'],['work','codex','published']]);
  assert.equal(fromStages('issue',7,record,()=>true).length,1);
  const held=extra=>fromStages('issue',7,{provider:'claude',stage:'Awaiting user review',held:true,events:stages([0,'Dependencies'],[5,'Awaiting user review']),...extra},()=>false)[0].result;
  assert.equal(held({reason:'boom'}),'failed');
  assert.equal(held({limit:{provider:'claude'}}),'usage-limit');
  assert.equal(held({held:false,interrupted:{by:'you'}}),'stopped');
  assert.equal(fromStages('pr',9,{stage:'Discussion ended without publication',events:stages([0,'Dependencies'],[1,'Discussion ended without publication'])},()=>false)[0].kind,'discussion');
  workflow(repo,7).save(record);
  log(dir,7,'work','codex',60,91);log(dir,8,'work','claude',0,10,'exit 1');
  routingRecords(repo,dir).update(8,()=>({ends:[{at:T0+10*MINUTE+500,result:'limit'}]}));
  assert.deepEqual(collect(repo,idle).map(({number,started,result})=>[number,(started-T0)/MINUTE,result]).sort(),
    [[7,0,'needs-decision'],[7,60,'published'],[8,0,'usage-limit']]);
});

test('the history keeps a run once, after its log is gone, and only learns more',async t=>{
  const dir=state(t),file=log(dir,7,'work','codex',0,20,'exit 1');
  assert.equal((await saveRuns(repo,idle)).runs[0].result,null);
  workflow(repo,7).save({provider:'codex',stage:'Security review',events:stages([.05,'Dependencies'],[20,'Security review'])});
  assert.equal((await saveRuns(repo,idle)).runs[0].result,'needs-decision');
  rmSync(file);
  const {runs,since}=await saveRuns(repo,idle);
  assert.equal(runs.length,1);assert.equal(runs[0].agent,'codex');assert.equal(since,at(600));
  const store=join(historyDir(repo),'runs.jsonl'),lines=readFileSync(store,'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length,3,'nothing is added when nothing is new');
  assert.doesNotMatch(lines.join(),/jane|private/);
  assert.equal(statSync(store).mode&0o777,0o600);
  // A line that was cut does not take the next one with it.
  appendFileSync(store,'{"on":"iss');
  log(dir,7,'review','claude',30,40);
  assert.equal((await saveRuns(repo,idle)).runs.length,2);
});

test('GitHub is read whole once, then only what changed',async t=>{
  state(t);
  const first=github(t,{issues:[issue(7),issue(8)],pulls:[pull(9)],labels:'7\t'+at(5)+'\n7\t'+at(2)+'\n'});
  const facts=await first.save(repo);
  assert.equal(facts.started[7],at(2));assert.equal(facts.complete,true);
  assert.deepEqual(facts.issues[7].labels,['agent:codex']);
  const later=github(t,{issues:[issue(8,{state:'CLOSED',closedAt:at(90)})]}),next=await later.save(repo);
  assert.equal(later.calls.length,2);
  assert.ok(later.calls.every(args=>args.some(arg=>arg.startsWith('updated:>=2026-12-24T'))));
  assert.deepEqual([next.issues[7].state,next.issues[8].state,next.pulls[9].number,next.started[7]],['OPEN','CLOSED',9,at(2)]);
  const reviews=[{authorAssociation:'OWNER',state:'COMMENTED',body:'**Codex review · REQUEST_CHANGES** · x'},{authorAssociation:'OWNER',state:'APPROVED',body:''},
    {authorAssociation:'NONE',state:'CHANGES_REQUESTED',body:''},{authorAssociation:'OWNER',state:'COMMENTED',body:'a note'}];
  assert.deepEqual((await github(t,{pulls:[pull(9,{reviews})]}).save(repo)).pulls[9].reviews,{total:2,changesRequested:1});
  // Another console read GitHub later than this one.
  const {readAt}=await github(t).save(repo);
  assert.equal((await saveGithub(repo,{run:async()=>'[]',now:()=>T0})).readAt,readAt);
});

const build=(input={})=>{
  const issues=input.issues||[issue(7)],pulls=input.pulls||[];
  const facts=item=>({...item,labels:item.labels.map(label=>label.name)});
  return project({repo,history:{since:at(0),runs:[]},...input,github:{readAt:at(100),complete:true,started:{},
    issues:Object.fromEntries(issues.map(item=>[item.number,facts(item)])),
    pulls:Object.fromEntries(pulls.map(item=>[item.number,{draft:false,branchIssue:null,copilot:false,issues:[7],createdAt:at(30),mergedAt:null,closedAt:null,additions:1,deletions:0,changedFiles:1,reviews:{total:0,changesRequested:0},...item}])),...input.github}});
};
const work=(result,extra={})=>({on:'issue',number:7,kind:'work',agent:'codex',started:T0,ended:T0+MINUTE,result,...extra});

test('only issues with work of an agent are exported',()=>{
  const numbers=input=>build(input).issues.map(item=>item.number);
  assert.deepEqual(numbers(),[],'an agent label is not work');
  assert.deepEqual(numbers({history:{since:at(0),runs:[work('failed')]}}),[7]);
  assert.deepEqual(numbers({github:{started:{7:at(1)}}}),[7]);
  assert.deepEqual(numbers({pulls:[{number:9,state:'OPEN',branchIssue:7}]}),[7]);
  assert.deepEqual(numbers({pulls:[{number:9,state:'OPEN',copilot:true}]}),[7]);
  assert.deepEqual(numbers({pulls:[{number:9,state:'OPEN'}]}),[],'a PR of a person');
  const other=build({pulls:[{number:9,state:'OPEN',issues:[]}],history:{since:at(0),runs:[work('finished',{on:'pr',number:9,kind:'fix'})]}});
  assert.deepEqual(other.otherPullRequests.map(pr=>[pr.number,pr.runs.length]),[[9,1]]);
});

test('each issue has one state',()=>{
  const state=(labels,input={},extra={})=>build({github:{started:{7:at(1)}},...input,issues:[issue(7,{labels:labels.map(name=>({name:'status:'+name})),...extra})]}).issues[0];
  const open=[{number:9,state:'OPEN',branchIssue:7}],merged=[{number:9,state:'MERGED',branchIssue:7,mergedAt:at(40)}],saved=state=>[{on:'issue',number:7,state}];
  assert.equal(state(['in-review'],{pulls:open}).state,'in-review');
  assert.equal(state(['in-review'],{pulls:open,active:[{on:'pr',number:9}]}).state,'working');
  const waits=state(['in-review'],{pulls:open,waiting:[{on:'pr',number:9,kind:'merge'}]});
  assert.deepEqual([waits.state,waits.waitingFor],['waiting-for-you','merge']);
  assert.equal(state(['done'],{pulls:merged,waiting:[{on:'pr',number:9,kind:'merge'}]},{state:'CLOSED'}).state,'merged','what waited before the merge no longer counts');
  assert.equal(state([],{},{state:'CLOSED'}).state,'closed');
  assert.equal(state(['in-progress'],{records:saved({stage:'Awaiting user review',held:true,reason:'boom'})}).state,'failed');
  assert.equal(state(['in-progress'],{records:saved({stage:'Implementation'})}).state,'interrupted');
  const decide=state(['in-progress'],{records:saved({stage:'Privacy review',held:true,pending:{kind:'privacy',items:[]}})});
  assert.deepEqual([decide.state,decide.waitingFor],['waiting-for-you','privacy']);
  assert.equal(state(['ready']).state,'queued');
  assert.equal(state([]).state,'open');
  assert.equal(state([],{pulls:merged}).state,'merged');
});

test('a title that looks like private data is left out',()=>{
  const title=text=>build({github:{started:{7:at(1)}},issues:[issue(7,{title:text})]}).issues[0];
  for(const text of ['Use ghp_'+'a1B2'.repeat(9),'Ask jane.doe@company.com'])assert.deepEqual([title(text).title,title(text).titleWithheld],[null,true]);
  assert.equal(title('Add \x1b[31ma lamp').title.includes('\x1b'),false);
});

test('the file follows its schema and keeps the other projects',async t=>{
  const dir=state(t);
  log(dir,7,'work','codex',0,20);log(dir,'pr9','fix','codex',40,50);
  const {save}=github(t,{issues:[issue(7,{title:'Secret-free title'})],pulls:[pull(9,{state:'MERGED',mergedAt:at(80)}),pull(10,{headRefName:'topic',closingIssuesReferences:[]})]});
  log(dir,'pr10','discussion','claude',60,61);
  await write([await refresh(repo,{save})]);
  await write([{...saved().projects[0],repo:'o/another'}]);
  const data=saved();
  assert.deepEqual(problems(data),[]);
  assert.deepEqual(data.projects.map(item=>item.repo),['o/another','o/r']);
  const [item]=data.projects[1].issues;
  assert.deepEqual([item.state,item.agents,item.times.started,item.runs.length,data.projects[1].otherPullRequests[0].number],['merged',['codex'],at(0),2,10]);
  assert.doesNotMatch(readFileSync(exportFile(),'utf8'),/jane|private output|topic|agent\/issue/);
  assert.equal(statSync(exportFile()).mode&0o777,0o600);
  assert.deepEqual(knownRepos(),['o/r']);
  assert.deepEqual(problems(JSON.parse(readFileSync(new URL('../docs/dashboard.sample.json',import.meta.url),'utf8'))),[]);
  assert.notDeepEqual(problems({...data,schemaVersion:2}),[]);
  writeFileSync(exportFile(),'{"cut');
  await write([data.projects[1]]);
  assert.equal(saved().projects.length,1);
});

test('an open console asks GitHub every five minutes or after a job, and reports a problem once',async t=>{
  const dir=state(t),asked=[],said=[];let clock=0,broken='';
  const loop=startExport({repo,every:0,now:()=>clock,say:text=>said.push(text),run:async(_,{ask})=>{asked.push(ask);if(broken)throw Error(broken);return {};},put:async()=>{}});
  await loop.tick();clock=MINUTE;await loop.tick();
  log(dir,7,'work','codex',0,20);await saveRuns(repo,idle);clock=2*MINUTE;await loop.tick();
  clock=3*MINUTE;await loop.tick();clock=8*MINUTE;await loop.tick();
  assert.deepEqual(asked,[true,false,true,false,true]);
  broken='no network';clock=9*MINUTE;await loop.tick();await loop.tick();
  assert.equal(said.length,1);
  assert.equal(readRuns(repo).runs.length,1);
});

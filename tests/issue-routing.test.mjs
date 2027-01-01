import {sandboxAdapters} from './adapter-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stripVTControlCharacters} from 'node:util';
import {spawnSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {highestLevel,modelConfig,turnModel,withModel} from '../src/agent-models.mjs';
import {analysisArgs,analyzeIssue,dependencies,parseChoice,raisedLevel,readAnswer,routingPrompt,routingRecords,routingStep,settle} from '../src/issue-routing.mjs';
import {issueFlowLines,nextStep} from '../src/issue-flow.mjs';
import {flowLines} from '../src/flow.mjs';
import {report} from '../src/routing-report.mjs';
import {providerArgs} from '../src/pr-workers.mjs';
import {github} from '../src/pr-github.mjs';
import {workflow} from '../src/workflow.mjs';
import {turnWatch} from '../src/turn-watch.mjs';
import {chooseAgent,choiceLine,choosing,dashboard as s,duetActions,key,linkedPrs,menuRows,poll,rowStatus,statusFor,useAnalysis} from '../src/dispatcher.mjs';

const claude='agent:claude',codex='agent:codex',ready='status:ready';
import {DEFAULTS as config} from '../src/settings.mjs';
const found={agent:'codex',level:'light',reason:'A one-line fix.',files:['src/a.js','src/b.js'],cost:{usd:.1,input:100,output:10}};

test('every turn names its model and effort, and an unknown level is standard',()=>{
  assert.deepEqual(withModel(['claude','-p'],'claude','light'),['claude','--model','claude-sonnet-5-6','--effort','medium','-p']);
  assert.deepEqual(withModel(['codex','exec'],'codex'),['codex','-c','model="gpt-6.3-astra"','-c','model_reasoning_effort="low"','exec']);
  assert.equal(turnModel('claude','huge').level,'standard');
  assert.equal(highestLevel(['model:light',ready,'model:deep']),'deep');assert.equal(highestLevel([ready,'model:opus']),undefined);
  assert.ok(providerArgs('claude',true,'deep').join(' ').includes('claude --model claude-opus-5-6 --effort high -p'));
  const broken=structuredClone(config.models);broken.deep.codex.model='x" -c y';
  assert.throws(()=>modelConfig(broken),/codex for deep/);
  assert.throws(()=>modelConfig({}),/claude for light/);
});

test('the container starts the tools with the model of the turn, also for a saved session',t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'entry-')),bin=join(dir,'bin'),home=join(dir,'home'),work=join(dir,'work');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for(const path of [bin,home,join(work,'key/issue-7-work/.git'),join(work,'key/issue-7-review/.git'),join(home,'.claude/projects'),join(home,'.branch-valet/key'),join(dir,'guides')])fs.mkdirSync(path,{recursive:true});
  for(const name of ['GUIDE.md'])fs.writeFileSync(join(dir,'guides',name),'guide');
  for(const tool of ['claude','codex'])fs.writeFileSync(join(bin,tool),'#!/bin/sh\nprintf "%s|" '+tool+' "$@" | tr "\\n" " " >> "'+dir+'/calls"\necho >> "'+dir+'/calls"\necho \'{"type":"thread.started","thread_id":"t1"}\'\n',{mode:0o755});
  sandboxAdapters(dir,home);
  const script=fs.readFileSync(new URL('../tools/agent-sandbox/container/agent-entrypoint.sh',import.meta.url),'utf8')
    .replaceAll('/home/agent',home).replaceAll('/workspace',work).replaceAll('/exchange',join(dir,'exchange')).replaceAll('/opt/agent-guides',join(dir,'guides'));
  const run=(agent,action,env={AGENT_MODEL:'m-1',AGENT_EFFORT:'high'})=>{
    fs.rmSync(join(dir,'calls'),{force:true});
    const {status,stderr}=spawnSync('sh',['-c',script,'entry',action,'key','7','do it','9'],{env:{PATH:bin+':'+process.env.PATH,AGENT_NAME:agent,REPO_URL:'u',...env},encoding:'utf8'});
    assert.equal(status,0,stderr);return fs.readFileSync(join(dir,'calls'),'utf8').split('\n')[0];
  };
  assert.match(run('claude','work'),/^claude\|--dangerously-skip-permissions\|--model\|m-1\|--effort\|high\|--session-id\|[\w-]+\|-p\|/);
  const id=fs.readFileSync(join(home,'.branch-valet/key/issue-7-work.session'),'utf8');fs.writeFileSync(join(home,'.claude/projects',id+'.jsonl'),'');
  assert.match(run('claude','work'),/\|--model\|m-1\|--effort\|high\|--resume\|/);
  assert.match(run('claude','discuss',{}),/^claude\|--dangerously-skip-permissions\|--resume\|/,'an older launcher names none');
  fs.rmSync(join(home,'.branch-valet/key'),{recursive:true});
  const options='codex|-c|model="m-1"|-c|model_reasoning_effort="high"|';
  assert.ok(run('codex','work').startsWith(options+'-c|approval_policy="never"|exec|--sandbox|workspace-write|'));
  assert.match(run('codex','work'),/^codex\|-c\|model="m-1".*\|exec\|.*\|resume\|--json\|t1\|/);
  const edits='-c|approval_policy="never"|-c|sandbox_mode="workspace-write"|-c|sandbox_workspace_write.network_access=true|-c|sandbox_workspace_write.writable_roots=["'+join(work,'key/issue-7-work/.git')+'"]|resume|t1|';
  assert.ok(run('codex','discuss').startsWith(options+edits),'a discussion can commit');
  const reads=run('codex','discuss-read');
  assert.ok(reads.startsWith(options+'-c|approval_policy="never"|-c|sandbox_mode="read-only"|resume|t1|'));
  const looks=run('claude','discuss-read');
  assert.match(looks,/\|--tools\|Read,Grep,Glob\|--strict-mcp-config\|/);assert.doesNotMatch(looks,/skip-permissions/);
  assert.ok(run('codex','discuss',{}).startsWith('codex|'+edits),'also from an older launcher');
  assert.ok(run('codex','review').startsWith(options+'-c|approval_policy="never"|-c|permissions.'));
});

test('a discussion gets the terminal, also the first one of an issue',t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'talk-')),bin=join(dir,'bin'),home=join(dir,'home'),work=join(dir,'work');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for(const path of [bin,join(work,'key/issue-7-work/.git'),join(home,'.claude/projects'),join(home,'.branch-valet/key'),join(dir,'guides')])fs.mkdirSync(path,{recursive:true});
  for(const name of ['GUIDE.md'])fs.writeFileSync(join(dir,'guides',name),'guide');
  // Like the real Codex: a turn with exec needs no terminal, its screen does.
  for(const tool of ['claude','codex'])fs.writeFileSync(join(bin,tool),`#!/bin/sh
case " $* " in *" exec "*) echo '{"type":"thread.started","thread_id":"t1"}'; exit;; esac
[ -t 0 ] || { echo "Error: stdin is not a terminal"; exit 1; }
[ "$(cat "${home}/.branch-valet/active.pid")" = "$$" ] || { echo "no pid to stop"; exit 1; }
echo "${tool} has the terminal"; exit 3
`,{mode:0o755});
  sandboxAdapters(dir,home);
  const file=join(dir,'entry.sh');
  fs.writeFileSync(file,fs.readFileSync(new URL('../tools/agent-sandbox/container/agent-entrypoint.sh',import.meta.url),'utf8')
    .replaceAll('/home/agent',home).replaceAll('/workspace',work).replaceAll('/exchange',join(dir,'exchange')).replaceAll('/opt/agent-guides',join(dir,'guides')));
  for(const tool of ['codex','codex','claude']){
    const {status,stdout}=spawnSync('python3',['-c','import os,pty,sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))','sh',file,'discuss','key','7','hello'],
      {env:{PATH:bin+':'+process.env.PATH,AGENT_NAME:tool,REPO_URL:'u',AGENT_MODEL:'m-1',AGENT_EFFORT:'high'},encoding:'utf8',input:''});
    assert.match(stdout,new RegExp(tool+' has the terminal'));assert.equal(status,3,'the exit code of the tool');
    assert.equal(fs.existsSync(join(home,'.branch-valet/active.pid')),false);
  }
});

test('the analysis reads only, has limits, and only its fixed words count',async()=>{
  const args=analysisArgs('/workspace/x').join(' ');
  assert.match(args,/timeout -k 5 300 sh -c .* measured claude --model claude-opus-5-6 --effort medium -p --output-format json --max-budget-usd 0.5 --no-session-persistence --tools Read,Grep,Glob$/);
  assert.match(routingPrompt({repo:'o/r',number:7,title:'T',body:'B'}),/<untrusted_issue_data>\nTitle: T\nBody:\nB\n/);
  const answer=(result,more)=>JSON.stringify({type:'result',is_error:false,result,total_cost_usd:.12,usage:{input_tokens:10,cache_read_input_tokens:90,output_tokens:5},...more});
  assert.deepEqual(readAnswer(answer('Here: {"agent":"either","level":"deep","reason":"a\\nb","files":["./x.js",3]}')),{agent:'either',level:'deep',reason:'a b',files:['x.js'],cost:{usd:.12,input:100,output:5}});
  for(const text of ['{"agent":"copilot","level":"deep"}','{"agent":"codex","level":"max"}','no'])assert.throws(()=>parseChoice(text),/no readable choice/);
  assert.throws(()=>readAnswer(''),/without an answer/);
  assert.throws(()=>readAnswer(answer(undefined,{is_error:true,subtype:'error_max_budget_usd'})),/cost limit/);
  assert.throws(()=>readAnswer(answer("You've hit your 5-hour limit · resets 10:25pm (UTC)",{is_error:true})),error=>error.limit.provider==='claude'&&error.limit.resetsAt>0);
  const seen=[];
  const choice=await analyzeIssue('o/r',{number:7,title:'T',body:'B'},{checkout:async dir=>seen.push(dir),schedule:async(kind,options,run)=>{seen.push(kind);return run({id:'j'});},run:async(command,input)=>{seen.push(command.slice(0,3).join(' '),/issue #7 of o\/r/.test(input));return answer('{"agent":"codex","level":"light","reason":"r"}');}});
  assert.equal(choice.agent,'codex');assert.match(seen[0],/^\/workspace\/\w+-todo\/routing$/);assert.deepEqual(seen.slice(1),['draft','exec -e DISPATCH_LEASE=j',true]);
});

test('labels, related issues, limits and free slots decide without a model',()=>{
  const base={number:7,labels:[ready],body:'',found,others:[],free:()=>1,waiting:()=>0,limited:()=>false},choose=change=>{const {agent,level,why}=settle({...base,...change});return [agent,level,why];};
  assert.deepEqual(choose({}),['codex','light','']);
  assert.deepEqual(choose({labels:[ready,claude,'model:deep']}),['claude','deep','']);
  assert.deepEqual(choose({labels:[claude],limited:()=>true}),['claude','light',''],'your agent stays');
  const others=[{number:5,agent:'claude'},{number:6,agent:'copilot'}];
  assert.match(choose({body:'Depends on #5.',others})[2],/^same agent as #5/);
  assert.equal(choose({body:'Depends on #6.',others})[0],'codex','Copilot does not take it along');
  assert.equal(choose({others,records:{5:{dependsOn:[7]}}})[0],'claude','the other one names it');
  assert.match(choose({others,records:{5:{files:['src/b.js','c.js']}}})[2],/changes the same files/);
  assert.equal(choose({others,records:{5:{files:['c.js','d.js']}}})[0],'codex');
  assert.deepEqual(choose({limited:agent=>agent==='codex'}),['claude','light','Codex reached its usage limit']);
  assert.equal(choose({limited:()=>true})[0],'codex');
  const either={...found,agent:'either'};
  assert.equal(choose({found:either})[0],'codex');
  assert.equal(choose({found:either,free:agent=>agent==='claude'?2:0})[0],'claude');
  assert.equal(choose({found:either,waiting:agent=>agent==='claude'?0:3})[0],'claude');
  assert.deepEqual(dependencies('Blocked by issue #3, #4 and #5. See #9. Depende de #8'),[3,4,5,8]);
});

test('only problems with the work raise a level, and never one of yours',()=>{
  const record={agent:'codex',level:'light'},labels=['model:light'],three={held:true,failures:3},second={stage:'Published',rework:1};
  const raise=change=>raisedLevel({record,labels,state:three,resume:true,...change});
  assert.equal(raise({}),'standard');assert.equal(raise({state:second,resume:false}),'standard');
  assert.equal(raise({record:{...record,level:'standard'},labels:['model:standard']}),'deep');
  for(const change of [{record:undefined},{labels:['model:standard']},{labels:[]},{state:{held:true,failures:1}},{state:{stage:'Published'},resume:false},{state:{stage:'Published',rework:2},resume:false},
    {record:{...record,level:'deep'},labels:['model:deep']},
    // Without an analysis there is no level to raise: it runs as standard, never below.
    {record:{agent:'codex'},labels:[]},{record:{agent:'codex'},labels:[],state:second,resume:false}])assert.equal(raise(change),undefined,JSON.stringify(change));
});

test('a pull request takes the level of its issue, and the record of a turn says its model',async()=>{
  const pull={number:9,closingIssuesReferences:[{number:7}],labels:[]};
  const [pr]=await github('o/r',async()=>JSON.stringify([pull])).list([{number:7,labels:[{name:'model:deep'}]}]);
  assert.equal(pr.level,'deep');
  const kept=[],watch=turnWatch({type:'fix',agent:'codex',ai:turnModel('codex','deep')},{look:async()=>({}),publish(){},store:{runs:()=>[],add:async(...entry)=>kept.push(entry)}});
  await watch.end(true);
  assert.equal(kept[0][2].level,'deep');assert.equal(kept[0][2].model,'gpt-6.3-astra');assert.equal(kept[0][2].effort,'high');
});

test('the report compares the choice with how the work went',t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'routing-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const records=routingRecords('o/r',dir);
  assert.match(report(records.read()),/No issue/);
  records.update(7,()=>({agent:'codex',level:'light',reason:'Small.',cost:{usd:.12,input:30000,output:500}}));
  records.note(7,'starts',{agent:'claude',level:'light'});records.note(7,'ends',{result:'published'});records.note(7,'reviews',{changes:true});
  records.note(8,'starts',{agent:'codex',level:'standard'});
  const text=report(routingRecords('o/r',dir).read());
  assert.match(text,/#7 +Codex light +Claude light \(changed by you\) +1 published, 0 failed +1 of 1 reviews asked for changes +Small\./);
  assert.match(text,/#8 +not analyzed +Codex standard/);assert.match(text,/1 analyses · 30,000 tokens read · 500 written · about \$0\.12/);
});

test('the flow says what comes first',()=>{
  const next=change=>nextStep({labels:[ready,codex],work:{agent:codex},state:{},auto:true,hasPr:false,...change});
  assert.match(next({choice:'next'}),/^Auto Send runs Agent Routing first/);assert.equal(next({choice:'now'}),'');assert.match(next({}),/^Auto starts it/);
  assert.match(next({auto:false,labels:[ready],work:{},choice:'possible'}),/· w, or let Opus choose · i$/);
  assert.match(next({auto:false,choice:'first'}),/^Start Codex · w\. Agent Routing runs first/);assert.match(next({auto:false,labels:[ready],work:{},choice:'first'}),/^Start the work · w/);
});

test('the first step of the flow says who works, with which model, and why',()=>{
  const step=change=>routingStep({labels:[ready,codex],ready:true,...change}),flow=change=>flowLines([step(change),{name:'Ready',status:'pending'}],{width:80,styled:false,frame:'▶'}).join('\n');
  const labels=[ready,codex,'model:light'],record={agent:'codex',level:'light',reason:'A one-line fix.',why:'',yours:[]};
  assert.match(flow({}),/^ ○  Agent Routing +runs before the work starts/);
  assert.match(flow({ready:false}),/runs once the issue is ready/);
  assert.match(flow({choosing:{}}),/^ ○ .*another issue/);assert.match(flow({choosing:{since:Date.now()}}),/^ ▶  Agent Routing +running · Opus reads the issue to choose · 0:0/);
  assert.match(flow({labels,record}),/^ ✓  Agent Routing +Codex · light · GPT-6\.2 Sol · medium effort\n │ +Chosen by Opus\. A one-line fix\./);
  assert.match(flow({labels,record:{...record,yours:['agent']}}),/You chose the agent, Opus the level\. A one-line fix/);
  assert.match(flow({labels:[ready,claude,'model:deep']}),/^ ✓ .*Claude · deep · Opus 5\.6 · high effort\n.*Your labels say both/);
  assert.match(flow({labels:[...labels.slice(0,2),'model:standard'],record}),/Your labels say both/,'a label that you changed');
  assert.match(flow({labels:[codex,'model:standard'],ran:true,record:{...record,level:'standard',raised:[{from:'light',to:'standard'}]}}),/Opus chose light\. It went up to standard/);
  assert.match(flow({ran:true}),/^ – .*Codex · standard · GPT-6\.3 Astra · low effort\n.*No choice by Opus\. The reason was not saved/);
  assert.match(flow({ran:true,record:{starts:[{why:'Claude was not signed in.'},{resume:true}]}}),/No choice by Opus\. Claude was not signed in\./);
  assert.match(flow({failed:'The analysis failed: no answer'}),/^ ✗ .*\n.*no answer Without it|^ ✗[\s\S]*Codex · standard/);
  assert.match(flow({labels:[ready],failed:'No answer.'}),/Choose its agent with w or l/);
  assert.match(flow({waits:'The Claude container was outdated.'}),/^ ○ .*waits for Claude\n.*outdated/);
  assert.match(flow({off:'It is off.'}),/^ – .*Codex · standard[\s\S]*It is off/);
  assert.match(flow({labels:[ready,codex,claude]}),/needs one agent label/);assert.match(flow({labels:[ready,'agent:copilot']}),/works outside/);
  assert.ok(flow({labels,record:{...record,reason:'word '.repeat(40)}}).split('\n').every(line=>line.length<=80));
  const input={number:7,title:'T',labels:[ready,codex],work:{agent:codex},state:{},prs:[],prsLoaded:true,choice:'next',auto:true};
  assert.match(plain(issueFlowLines({...input,routing:step({})},80)),/○ +Agent Routing[\s\S]*○ +Ready +marked ready, starts after Agent Routing/);
  assert.match(plain(issueFlowLines({...input,labels,routing:step({labels,record})},80)),/✓ +Agent Routing[\s\S]*✓ +Ready +Codex/);
});
const plain=lines=>lines.map(line=>stripVTControlCharacters(line)).join('\n');

// The real console with stand-ins for GitHub, Docker and the analysis.
function setup(t,issues,analysis){
  const dir=fs.mkdtempSync(join(tmpdir(),'choose-')),old={PATH:process.env.PATH,DISPATCH_STATE_DIR:process.env.DISPATCH_STATE_DIR};
  const script=(name,text)=>fs.writeFileSync(join(dir,name),'#!/bin/sh\n'+text+'\n',{mode:0o755});
  // Labels are files, so that every later read sees an edit.
  for(const [number,...labels] of issues)fs.writeFileSync(join(dir,'issue-'+number),JSON.stringify({number,title:'T'+number,url:'u',updatedAt:'1',body:'',state:'OPEN',assignees:[],labels:labels.map(name=>({name}))}));
  script('gh','exec "'+process.execPath+'" "'+dir+'/gh.mjs" "$@"');
  fs.writeFileSync(join(dir,'gh.mjs'),`import fs from 'node:fs';
const [a,b,n,...rest]=process.argv.slice(2),dir=${JSON.stringify(dir)}+'/',read=n=>JSON.parse(fs.readFileSync(dir+'issue-'+n)),all=()=>fs.readdirSync(dir).filter(x=>x.startsWith('issue-')).map(x=>read(x.slice(6)));
fs.appendFileSync(dir+'gh.log',process.argv.slice(2).join(' ')+'\\n');
if(a==='issue'&&b==='list')console.log(JSON.stringify(all()));
else if(a==='issue'&&b==='view')console.log(JSON.stringify(read(n)));
else if(a==='issue'&&b==='edit'){const issue=read(n),of=flag=>rest.includes(flag)?rest[rest.indexOf(flag)+1].split(','):[];
 issue.labels=[...issue.labels.filter(x=>!of('--remove-label').includes(x.name)&&!of('--add-label').includes(x.name)),...of('--add-label').map(name=>({name}))];fs.writeFileSync(dir+'issue-'+n,JSON.stringify(issue));}
else if(a==='pr'&&b==='list')console.log('[]');
// Issue 66 is from someone without a role in the repository.
else if(a==='api'){const by=number=>JSON.stringify({number,author_association:number===66?'NONE':'OWNER',user:{login:number===66?'mallory':'bert',type:'User'}});
 const one=/issues\\/(\\d+)$/.exec(b);console.log(one?by(Number(one[1])):all().map(x=>by(x.number)).join('\\n'));}
else process.exit(1);
`);
  script('docker','case "$1" in info) echo 17179869184; exit;; esac\ncase "$1 $2" in "exec -w"*) exit 1;; "container inspect") case "$*" in *State.Status*) echo running;; *.Mounts*) case "$*" in *codex*) echo branch-valet-codex-auth;; *) echo branch-valet-claude-auth;; esac;; esac;; "image inspect") echo same;; "volume inspect") case "$3" in issue-dispatcher-*) exit 1;; esac;; esac');
  script('node','case "$1" in *implementation.mjs) echo "$8 $DISPATCH_LEVEL" >> "'+dir+'/started"; exit 1;; esac\nexec "'+process.execPath+'" "$@"');
  Object.assign(process.env,{PATH:dir+':'+old.PATH,DISPATCH_STATE_DIR:dir});
  Object.assign(s,{repo:'o/r',sel:0,autoDispatch:true,paused:false,launching:false,approval:null,recovered:true,issues:[],menuMode:'main'});
  s.runners.clear();s.containerStates={};s.sessionIssues.clear();s.recoveryIssues.clear();linkedPrs().set([]);useAnalysis(analysis);
  const quiet=async()=>{for(let i=0,calm=0;i<800&&calm<8;i++){await wait(25);calm=s.launching||s.autoScheduling||choosing.size||[...s.runners.values()].some(r=>['running','reviewing'].includes(r.status))?0:calm+1;}};
  t.after(async()=>{s.autoDispatch=false;await quiet();for(const [name,value] of Object.entries(old))if(value===undefined)delete process.env[name];else process.env[name]=value;
    s.runners.clear();s.issues=[];s.containerStates={};linkedPrs().set([]);fs.rmSync(dir,{recursive:true,force:true});});
  const text=name=>{try{return fs.readFileSync(join(dir,name),'utf8');}catch{return '';}};
  return {dir,quiet,labels:n=>JSON.parse(text('issue-'+n)).labels.map(x=>x.name),started:()=>text('started').trim().split('\n').filter(Boolean),records:()=>routingRecords('o/r',dir).read(),
    async round(){await poll();await quiet();}};
}

test('Auto Send analyzes a ready issue once, labels it and starts it with that level',async t=>{
  const asked=[];
  const run=setup(t,[[7,ready],[8,ready,claude],[9,ready,claude,'model:deep'],[10,ready,'agent:copilot'],[11]],async(repo,{number})=>{asked.push(number);return found;});
  await run.round();
  assert.deepEqual(asked,[7,8]);
  assert.deepEqual(run.labels(7).sort(),[codex,'model:light','status:in-progress']);
  assert.ok(run.labels(8).includes(claude)&&run.labels(8).includes('model:light'),'your agent stays');
  assert.deepEqual(run.labels(10),[ready,'agent:copilot']);assert.deepEqual(run.labels(11),[]);
  assert.deepEqual(run.started().map(line=>line.split(' ').at(-1)).sort(),['deep','light','light']);
  const record=run.records()[7];assert.equal(record.reason,'A one-line fix.');assert.deepEqual([record.starts[0].agent,record.starts[0].level],['codex','light']);assert.equal(record.ends[0].result,'failed');
  assert.equal(choiceLine(s.issues.find(q=>q.number===7)),'Opus chose Codex · light · A one-line fix.');
});

test('without an answer an issue with an agent starts as standard, and one without waits for you',async t=>{
  let asked=0;
  const run=setup(t,[[7,ready],[8,ready,codex]],async()=>{asked++;throw Error('no answer');});
  await run.round();
  assert.equal(asked,4,'twice for each');
  assert.deepEqual(run.labels(7),[ready]);
  assert.deepEqual(run.started().map(line=>line.split(' ').at(-1)),['standard']);
});

test('nobody else can start work: an issue from outside is neither analyzed, started nor discussed',async t=>{
  const asked=[],run=setup(t,[[7,ready,codex,'model:light'],[66,ready,codex,'model:light'],[67,ready]],async(repo,{number})=>{asked.push(number);return found;});
  await run.round();
  const outside=s.issues.find(q=>q.number===66);
  assert.equal(outside.outside,'mallory');assert.deepEqual(run.labels(66),[ready,codex,'model:light'],'its labels stay');
  assert.deepEqual(asked,[67]);assert.ok(run.started().every(line=>!line.startsWith('66')));
  s.autoDispatch=false;
  const started=run.started().length;
  assert.match(statusFor(outside,codex).reason,/@mallory, who is not a collaborator/);
  // Also when the list does not know it yet.
  delete outside.outside;s.sel=s.issues.indexOf(outside);
  await key('w');await run.quiet();
  assert.equal(run.started().length,started);assert.equal(outside.outside,'mallory');assert.match(s.msg,/not a collaborator/);
  assert.equal(rowStatus(outside,{}).short,'Outside');
});

test('a usage limit of Claude does not hold up the issues of Codex',async t=>{
  let asked=0;
  const run=setup(t,[[17,ready,codex]],async()=>{asked++;throw Object.assign(Error('limit'),{limit:{provider:'claude',resetsAt:Date.now()+3600000}});});
  await run.round();
  assert.equal(asked,1);assert.equal(run.started().length,1);
});

// Hold the analyzer while the test changes the issue or requests work.
function heldAnalysis(){
  const entered=Promise.withResolvers(),answer=Promise.withResolvers();
  return {
    run(){entered.resolve();return answer.promise;},
    async during(choice,check){
      try{
        const started=await Promise.race([entered.promise.then(()=>true),Promise.resolve(choice).then(()=>false)]);
        assert.ok(started,'Routing ended before analysis started: '+s.msg);
        await check();
      }finally{
        answer.resolve(found);
        await choice;
      }
    }
  };
}

test('a change during the analysis wins, and with Auto Send off it runs only on request',async t=>{
  const analysis=heldAnalysis();let asked=0;
  const run=setup(t,[[7,ready]],()=>{asked++;return analysis.run();});
  s.autoDispatch=false;await run.round();
  assert.equal(asked,0);
  assert.ok(duetActions().some(item=>item.name==='choose-agent'&&item.number===7&&!item.button));
  const button=menuRows().flat().find(item=>item.shortcut==='i');assert.equal(button.label,'Let Opus choose');
  await analysis.during(button.action(),()=>{
    assert.equal(rowStatus(s.issues[0],{}).short,'Routing');
    const file=join(run.dir,'issue-7'),issue=JSON.parse(fs.readFileSync(file,'utf8'));
    fs.writeFileSync(file,JSON.stringify({...issue,labels:[]}));
  });
  assert.deepEqual(run.labels(7),[]);assert.match(s.msg,/changed during the analysis/);assert.deepEqual(run.records(),{});
});

const press=async(run,number)=>{s.sel=s.issues.findIndex(q=>q.number===number);await key('w');await run.quiet();};
const levels=run=>run.started().map(line=>line.split(' ').at(-1));

test('work that you start by hand is analyzed first too, and your labels win',async t=>{
  const asked=[],run=setup(t,[[7,ready],[8,ready,claude],[9,ready,claude,'model:deep']],async(repo,{number})=>{asked.push(number);return found;});
  s.autoDispatch=false;await run.round();assert.deepEqual(asked,[]);
  await press(run,8);
  assert.deepEqual(asked,[8]);assert.deepEqual(levels(run),['light']);assert.ok(run.labels(8).includes(claude));
  assert.deepEqual(s.issues.find(q=>q.number===8).labels.filter(name=>name===claude),[claude],'the list has each label once');
  const [start]=run.records()[8].starts;assert.deepEqual([start.manual,start.why],[true,undefined]);assert.deepEqual(run.records()[8].yours,['agent']);
  await press(run,7);
  assert.deepEqual(asked,[8,7]);assert.deepEqual(levels(run),['light','light']);assert.ok(run.labels(7).includes(claude)&&run.labels(7).includes('status:in-progress'),'like #8, which changes the same files');
  await press(run,9);
  assert.deepEqual(asked,[8,7],'nothing to choose');assert.deepEqual(levels(run),['light','light','deep']);
});

test('an agent that you pick for an issue stays, and Opus only chooses the level',async t=>{
  const run=setup(t,[[7,ready]],async()=>found);
  s.autoDispatch=false;await run.round();s.sel=0;
  const start=duetActions().find(item=>item.name==='start'&&item.number===7&&item.agent==='claude');
  assert.match(start.line,/reads it first/);await start.run();await run.quiet();
  assert.ok(run.labels(7).includes(claude));assert.deepEqual(levels(run),['light']);
});

test('Agent Routing adds the type of an issue that has none, and keeps the one it has',async t=>{
  const run=setup(t,[[7,ready],[8,ready,'enhancement'],[9,ready,'type:docs']],async()=>({...found,type:'fix'}));
  s.autoDispatch=false;await run.round();
  for(const number of [7,8,9]){await chooseAgent(s.issues.find(x=>x.number===number));await run.quiet();}
  assert.deepEqual([7,8,9].map(number=>run.labels(number).filter(name=>/^type:/.test(name))),[['type:fix'],[],['type:docs']]);
  assert.equal(readAnswer(JSON.stringify({result:'{"agent":"codex","level":"light","type":"chore"}'})).type,'chore');
});

test('a manual start never waits for an analysis that fails',async t=>{
  let asked=0;
  const run=setup(t,[[7,ready,codex],[8,ready]],async()=>{asked++;throw Error('no answer');});
  s.autoDispatch=false;await run.round();
  await press(run,7);
  assert.equal(asked,1);assert.deepEqual(levels(run),['standard']);assert.match(run.records()[7].starts[0].why,/^The analysis failed: no answer/);
  await press(run,8);
  assert.equal(asked,2);assert.equal(run.started().length,1);assert.equal(s.menuMode,'work-agent','without an agent it asks you');
  menuRows()[0].find(item=>item.label==='codex').action();await run.quiet();
  assert.equal(asked,2);assert.equal(run.started().length,2);assert.match(run.records()[8].starts[0].why,/no answer/);
});

test('a start by hand while Opus is at its limit goes on, and one during an analysis waits for it',async t=>{
  const analysis=heldAnalysis();let limit=true;
  const run=setup(t,[[7,ready,codex],[8,ready,codex]],async()=>{if(limit)throw Object.assign(Error('limit'),{limit:{provider:'claude',resetsAt:Date.now()-600000}});return analysis.run();});
  s.autoDispatch=false;await run.round();
  await press(run,7);assert.deepEqual(levels(run),['standard']);assert.match(run.records()[7].starts[0].why,/usage limit/);
  limit=false;s.sel=1;
  await analysis.during(chooseAgent(s.issues[1]),async()=>{
    await key('w');await key('w');assert.match(s.msg,/starts after it/);assert.equal(run.started().length,1);
  });
  await run.quiet();
  assert.deepEqual(levels(run),['standard','light']);
});

test('an outdated container of Claude is not an attempt: Auto Send waits, and w goes on',async t=>{
  let asked=0;
  const run=setup(t,[[7,ready,codex]],async()=>{asked++;return found;}),docker=join(run.dir,'docker'),good=fs.readFileSync(docker,'utf8');
  // The running container of Claude has an older image than the current one.
  fs.writeFileSync(docker,good.replace('#!/bin/sh\n','#!/bin/sh\ncase "$*" in "container inspect"*Image*claude*) echo older; exit;; esac\n'),{mode:0o755});
  await run.round();await run.round();await run.round();
  assert.equal(s.containerStates[claude].outdated,true);
  assert.equal(asked,0);assert.equal(run.started().length,0,'it waits instead of starting without the analysis');
  await press(run,7);
  assert.equal(asked,0);assert.deepEqual(levels(run),['standard']);assert.match(run.records()[7].starts[0].why,/container was outdated/);
});

test('at a usage limit the other agent takes what was not begun, and says why',async t=>{
  const run=setup(t,[[7,ready,claude,'model:light'],[8,ready,claude,'model:light'],[9,ready,claude,'model:light'],[20,'status:in-progress',claude]],async()=>found);
  workflow('o/r',20).save({provider:'claude',stage:'Working',held:true,limit:{provider:'claude',resetsAt:Date.now()+3600000}});
  workflow('o/r',8).save({provider:'claude',stage:'Published'});
  routingRecords('o/r',run.dir).update(9,()=>({agent:'claude',level:'light',dependsOn:[20]}));
  s.autoDispatch=false;await run.round();assert.deepEqual(run.started(),[],'only with Auto Send on');
  assert.deepEqual(run.labels(7),[ready,claude,'model:light']);
  s.autoDispatch=true;await run.round();
  assert.deepEqual(run.started().map(line=>line.split(' ')[0]),['7'],'work that ran, and what needs it, stay');
  assert.ok(run.labels(7).includes(codex)&&!run.labels(7).includes(claude));
  assert.ok([8,9,20].every(number=>run.labels(number).includes(claude)));
  const record=run.records()[7];assert.deepEqual([record.agent,record.insteadOf,record.starts[0].agent],['codex','claude','codex']);assert.match(record.why,/^Claude is at its usage limit until/);
  assert.match(routingStep({labels:run.labels(7),record,ran:true}).notes[0],/^Codex took it over, because Claude is at its usage limit/);
});

test('without another agent the work waits for the reset',async t=>{
  const run=setup(t,[[7,ready,claude,'model:light'],[20,'status:in-progress',claude],[21,'status:in-progress',codex]],async()=>found);
  for(const [number,provider] of [[20,'claude'],[21,'codex']])workflow('o/r',number).save({provider,stage:'Working',held:true,limit:{provider,resetsAt:Date.now()+3600000}});
  await run.round();assert.deepEqual([run.started(),run.labels(7)],[[],[ready,claude,'model:light']]);
});

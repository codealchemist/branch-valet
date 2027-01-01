import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,execFileSync,spawnSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {adapters,agentIds,checkAdapter,defaultAgents,describe,githubAgents,providers} from '../src/agent-adapters.mjs';
import {facts} from '../src/agent-facts.mjs';
import {setup} from './work-runner.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const read=name=>readFileSync(join(root,name),'utf8');

test('the bundled agents, in order, and what each one is',()=>{
  assert.deepEqual([providers,githubAgents,defaultAgents],[['claude','codex','grok','ollama'],['copilot'],['claude','codex','copilot']]);
  assert.deepEqual(agentIds.map(id=>[describe(id).name,describe(id).color]),[['Claude','6F42C1'],['Codex','1F6FEB'],['Grok','57606A'],['Ollama','D97706'],['Copilot','8250DF']]);
  assert.ok(!adapters.has('copilot'),'it has no container');
});

test('an adapter cannot reach GitHub, ask for options of Docker or leave out a part',()=>{
  const {id,dir,type,...claude}=adapters.get('claude'),names=['default','name','tool','color','about','guide','bin','skills','network','signIn','models'];
  const manifest=Object.fromEntries(names.map(name=>[name,claude[name]])),ok=(change={},commands={},has)=>checkAdapter('claude',{...manifest,...change},{...claude,...commands},has);
  ok();
  for(const host of ['github.com','api.github.com','raw.githubusercontent.com'])assert.throws(()=>ok({network:{model:[host]}}),/cannot reach/);
  for(const host of ['.example.com','*.example.com','example.com evil.com','example.com;x','10.0.0.1',''])assert.throws(()=>ok({network:{model:[host]}}),/not the exact name of a host/,host);
  for(const name of ['key','mounts','ports','dockerArgs','env'])assert.throws(()=>ok({[name]:['x']}),/is not part of an adapter/);
  for(const word of ["x'; rm","$(x)",'a b'])assert.throws(()=>ok({signIn:{...manifest.signIn,check:['claude',word]}}),/signIn/);
  assert.throws(()=>ok({signIn:{...manifest.signIn,volume:{path:'/etc',env:'X_AUTH_VOLUME'}}},{cleanAuth:''}),/signIn.volume/);
  assert.throws(()=>ok({name:'Codex'}),/name of its folder/);assert.throws(()=>ok({bin:['other']}),/is called claude/);
  assert.throws(()=>ok({models:{...manifest.models,deep:undefined}}),/models.deep/);
  for(const name of ['edit','discussion','report','finalMessage','errorMessage'])assert.throws(()=>ok({},{[name]:undefined}),new RegExp('no '+name));
  assert.throws(()=>ok({},{keepAuth:undefined}),/sign-in stay/);assert.throws(()=>ok({},{},name=>name!=='turn.sh'),/turn\.sh is missing/);
  for(const name of ['either','human','sandbox','Claude','../x','a b'])assert.throws(()=>checkAdapter(name,manifest,claude),/lowercase|its folder/);
});

test('Grok cannot upload the repository, whatever its server or a repository asks',()=>{
  const folder='tools/agent-sandbox/agents/adapters/grok/',pins=read(folder+'etc/requirements.toml');
  const set={};let table='';
  for(const line of pins.split('\n')){const [,name]=/^\[(\w+)\]$/.exec(line)||[],[,key,value]=/^(\w+) = (true|false)$/.exec(line)||[];if(name)table=name;else if(key)set[table+'.'+key]=value==='true';}
  assert.deepEqual(set,{'telemetry.trace_upload':false,'telemetry.mixpanel_enabled':false,'harness.disable_workspace_teleport':true,'features.telemetry':false,'features.feedback':false,
    'features.writeback':false,'features.codebase_indexing':false,'memory.enabled':false,'folder_trust.enabled':true,'cli.auto_update':false});
  // The image gives the folder to root, where the agent cannot write.
  assert.match(read('tools/agent-sandbox/agent.Dockerfile'),/USER root[^]*cp -R "\/opt\/agent-guides\/adapters\/\$\{AGENT\}\/etc" "\/etc\/\$\{AGENT\}"[^]*USER agent/);
  assert.deepEqual(adapters.get('grok').network,{model:['cli-chat-proxy.grok.com'],auth:['auth.x.ai']},'its other hosts receive sessions');
  // An empty list of tools means all of them.
  for(const live of [false,true]){const args=adapters.get('grok').report(live);assert.equal(args[args.indexOf('--tools')+1],'list_dir');assert.match(args[args.indexOf('--disallowed-tools')+1],/^list_dir/);}
});

test('Ollama stays on this computer, and a review cannot edit files',()=>{
  assert.deepEqual(adapters.get('ollama').network,{model:['host.docker.internal']});
  assert.equal(adapters.get('ollama').tool,'Pi');
  for(const live of [false,true]){
    const args=adapters.get('ollama').report(live);
    assert.ok(args.includes('--no-approve')&&args.includes('--offline'));
    assert.match(args[args.indexOf('--exclude-tools')+1],/edit,write/);
    if(!live)assert.ok(args.includes('--no-mcp'));
  }
  assert.deepEqual([facts('ollama').local_host,facts('ollama').local_port,facts('claude').local_host,facts('claude').local_port],['host.docker.internal','11434','invalid.invalid','1']);
  const squid=read('tools/agent-sandbox/proxy/squid.conf');
  assert.match(squid,/http_access deny CONNECT local_host/);
  assert.match(squid,/http_access allow local_host local_port local_path/);
  const folder='tools/agent-sandbox/agents/adapters/ollama/';
  assert.match(read(folder+'refresh-models.mjs'),/http:\/\/127\.0\.0\.1:11434\/v1/);
  assert.match(read(folder+'bin/ollama'),/forward\.mjs/);
  const forward=read(folder+'forward.mjs');
  assert.match(forward,/127\.0\.0\.1/);
  const routes=read(folder+'forward-routes.mjs');
  assert.match(routes,/GET \/api\/tags/);
  assert.match(routes,/\/v1\//);
  assert.doesNotMatch(read(folder+'etc/settings.json'),/httpProxy/);
});

// Files that are about one tool by their nature. Everything else asks the adapter.
const EXCEPTIONS=[
  [/^src\/duet[\w-]*\.mjs$/,'the connector is a Claude Code session of yours, not an agent that takes work'],
  [/^src\/plan-guide\.mjs$/,'you talk to BMAD in the tools that BMAD supports'],
  [/^src\/bmad-(?:repo|stage)\.mjs$/,'folders where BMAD installs its skills'],
  [/^src\/migrate\.mjs$/,'data of the versions that only had two agents']
];
const PHRASES=/claude duet|prepare-codex-npm\.mjs|codex-seccomp\.json|Claude Code, Codex or Claude Duet|needs Claude Code with Remote Control|Opens a Claude Code session/gi;
test('no file of the core names an agent',()=>{
  const sandbox='tools/agent-sandbox/',files=[...readdirSync(join(root,'src')).map(name=>'src/'+name),...readdirSync(join(root,'web'),{recursive:true}).filter(name=>name.endsWith('.js')).map(name=>'web/'+name),
    ...['Dockerfile','agent.Dockerfile','proxy.Dockerfile','bin/agent-runtime.sh','bin/sign-in.sh','container/agent-entrypoint.sh','container/agent-usage'].map(name=>sandbox+name)];
  const name=new RegExp('claude|codex|\\bgrok|\\bollama|gpt-|\\bopus\\b','i'),found=[];
  for(const file of files){
    if(EXCEPTIONS.some(([pattern])=>pattern.test(file)))continue;
    for(const [i,line] of read(file).split('\n').entries()){
      const code=line.replace(/^\s*(?:\/\/|#(?!!)).*$/,'').replace(/(?:^|\s)\/\/ .*$/,'').replace(PHRASES,'');
      if(name.test(code))found.push(file+':'+(i+1)+' '+line.trim().slice(0,120));
    }
  }
  assert.deepEqual(found,[],'This belongs in tools/agent-sandbox/agents/adapters. See docs/adding-an-agent.md.');
});

// The /bin/sh of a Mac takes the first byte of a character like … as part of the name before it.
test('no shell script has a special character directly after a variable',()=>{
  const folder='tools/agent-sandbox/',scripts=readdirSync(join(root,folder),{recursive:true}).map(String).filter(name=>name.endsWith('.sh')&&!name.includes('node_modules')),found=[];
  assert.ok(scripts.includes(join('bin','sign-in.sh'))&&scripts.includes(join('agents','adapters','grok','turn.sh')));
  for(const name of scripts)for(const [i,line] of read(folder+name).split('\n').entries())if(/\$\w+[^\x00-\x7f]/.test(line))found.push(name+':'+(i+1)+' '+line.trim());
  assert.deepEqual(found,[],'Write ${name} there.');
});

// A copy of the program with one more folder. Nothing else in it changes.
function withTestAgent(t){
  const program=mkdtempSync(join(tmpdir(),'test-agent-')),folder=join(program,'tools/agent-sandbox/agents/adapters/test-agent');
  t.after(()=>rmSync(program,{recursive:true,force:true}));
  for(const name of ['src','web','tools','assets','package.json'])cpSync(join(root,name),join(program,name),{recursive:true});
  symlinkSync(join(root,'node_modules'),join(program,'node_modules'));
  cpSync(join(root,'tests/fixtures/test-agent'),folder,{recursive:true});
  return program;
}
const inside=(program,state,code,env={})=>JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{cwd:program,encoding:'utf8',env:{...process.env,DISPATCH_STATE_DIR:state,...env}}));

test('a new agent appears everywhere, and stays off until you choose it',t=>{
  const program=withTestAgent(t),state=join(program,'state');mkdirSync(state);
  const look=`
    import {agentIds} from './src/agent-adapters.mjs';
    import {agentsFor,settings} from './src/settings.mjs';
    import {chosen,writer} from './src/pr-model.mjs';
    import {labelDefinitions} from './src/labels.mjs';
    import {ANALYZER,analysisArgs,readAnswer,routingPrompt,settle} from './src/issue-routing.mjs';
    import {providerArgs} from './src/pr-workers.mjs';
    import {turnName} from './src/agent-models.mjs';
    import {agentEnd,limitText} from './src/agent-end.mjs';
    import {consequence} from './src/setup.mjs';
    import {stepsFor} from './src/setup-checks.mjs';
    import {facts} from './src/agent-facts.mjs';
    import {probe} from './src/turn-probe.mjs';
    import {status} from './src/usage-report.mjs';
    const pick=(busy=[])=>settle({labels:[],found:{agent:'either',level:'light'},others:[],free:()=>1,waiting:()=>0,limited:id=>busy.includes(id)}).agent;
    const answer=(()=>{try{return readAnswer('{"agent":"test-agent","level":"deep","reason":"r"}');}catch(error){return error.message;}})();
    new Function(probe('test-agent'));
    console.log(JSON.stringify({agentIds,agents:agentsFor('o/r'),chosen,prompt:routingPrompt({}),tie:pick(),limits:pick([...chosen].filter(id=>id!=='test-agent')),
      label:labelDefinitions.find(item=>item.name==='agent:test-agent'),work:settings.agentCommands['agent:test-agent'].args.slice(0,2),report:providerArgs('test-agent'),
      name:turnName('test-agent','deep'),limit:limitText(agentEnd('test-agent','LIMIT').limit),writer:writer({body:'**Test-Agent review · APPROVE** · abc'}),
      all:consequence(['claude','codex','test-agent']),alone:consequence(['test-agent']),steps:stepsFor(['test-agent']).map(step=>step.name),facts:facts('test-agent'),
      analyst:[ANALYZER,analysisArgs('/dir').at(-1),answer],usage:status('test-agent')}));`;
  const first=inside(program,state,look);
  assert.deepEqual(first.agentIds,['claude','codex','grok','ollama','test-agent','copilot']);
  assert.deepEqual(first.agents,['claude','codex','copilot'],'an update does not turn it on');assert.deepEqual(first.chosen,['claude','codex']);
  assert.doesNotMatch(first.prompt,/test-agent/);
  assert.deepEqual([first.label.color,first.label.description],['0F766E','Route work to the local Test-Agent agent.']);
  assert.match(first.name,/^Test-Agent · deep · test-large · high effort$/);
  assert.equal(first.limit,'Test-Agent reached its usage limit');assert.equal(first.writer,'test-agent');
  assert.match(first.all,/review the work of each other/);assert.match(first.alone,/Test-Agent works on issues.*which Claude does otherwise/);
  assert.ok(first.steps.includes('Test-Agent sign-in'));
  assert.deepEqual([first.facts.programs,first.facts.model_domain,first.facts.sign_in_check,first.facts.seccomp_file],['test-agent','api.example.com','test-agent status','']);
  assert.match(first.usage,/not reported/);

  writeFileSync(join(state,'config.json'),JSON.stringify({agents:['claude','codex','test-agent'],analyzer:{agent:'test-agent',model:'test-large'}}));
  const all=inside(program,state,look);
  assert.deepEqual(all.chosen,['claude','codex','test-agent']);assert.match(all.prompt,/- test-agent: small demos\.\n[^]*claude\|codex\|test-agent\|either/);
  assert.equal(all.tie,'claude','the one that reads the issues goes last');assert.equal(all.limits,'test-agent','it takes over when the others reached their limit');
  assert.deepEqual(all.analyst.slice(0,2),['test-agent','analysis']);assert.deepEqual([all.analyst[2].agent,all.analyst[2].level],['test-agent','deep']);

  writeFileSync(join(state,'config.json'),JSON.stringify({analyzer:{agent:'codex'}}));
  const refused=spawnSync(process.execPath,['src/network.mjs'],{cwd:program,encoding:'utf8',env:{...process.env,DISPATCH_STATE_DIR:state}});
  assert.equal(refused.status,2);assert.match(refused.stderr,/"analyzer\.agent" must be an agent that can do the analysis: claude, test-agent/);
});

test('a new agent takes an issue to its branch and reviews a pull request, without a change in the core',{timeout:120000},async t=>{
  const program=withTestAgent(t),provider='test-agent';
  // The real start script of the container runs, with local folders, and starts the tool.
  const work=await setup(t,{provider,program,agent:'shift; exec sh "$ROOT/entry.sh" "$@"\n'}),{root:temp}=work,home=join(temp,'home'),guides=join(temp,'guides');
  const local=text=>text.replaceAll('/home/agent',home).replaceAll('/workspace',join(temp,'workspace')).replaceAll('/exchange',join(temp,'exchange')).replaceAll('/opt/agent-guides',guides);
  mkdirSync(join(guides,'adapters',provider),{recursive:true});writeFileSync(join(guides,'GUIDE.md'),'GUIDE');
  for(const name of ['turn.sh','forget.sh'])writeFileSync(join(guides,'adapters',provider,name),local(readFileSync(join(program,'tools/agent-sandbox/agents/adapters',provider,name),'utf8')));
  writeFileSync(join(temp,'entry.sh'),local(readFileSync(join(program,'tools/agent-sandbox/container/agent-entrypoint.sh'),'utf8')));
  mkdirSync(join(temp,'workspace/key'),{recursive:true});
  for(const kind of ['work','review'])symlinkSync(work.dir,join(temp,'workspace/key/issue-7-'+kind));
  writeFileSync(join(temp,'bin',provider),`#!/bin/sh
printf '%s\\n' "$*" >> '${temp}/tool.log'
case "$*" in
  *"--read-only"*) printf '%s\\n' '<<<DISPATCHER REVIEW' APPROVE 'It adds the file.' 'DISPATCHER REVIEW>>>';;
  *) echo two > b.txt; git add -A; git $ID commit -qm 'Add b'; echo Done > .git/dispatcher-ready;;
esac
`,{mode:0o755});
  Object.assign(work.env,{AGENT_NAME:provider,REPO_URL:'unused'});
  await work.run();
  assert.match(await work.published(),/^[0-9a-f]{40}$/);
  const [first]=work.read('tool.log').split('\n');
  assert.match(first,/^--model test-small --effort medium --session [0-9a-f-]{36} GUIDE/);
  assert.ok(existsSync(join(home,'.branch-valet/key/issue-7-work.session')));

  execFileSync('git',['-C',work.remote,'update-ref','refs/pull/9/head',await work.published()]);
  // agent-runtime.sh starts a review like this.
  const {stdout}=await promisify(execFile)(process.execPath,[join(program,'src/scheduled-agent.mjs'),provider,'o/r','7','exec','-i','--env','AGENT_NAME='+provider,'--env','REPO_URL=unused',
    'branch-valet-agent-'+provider,'/usr/local/bin/agent-entrypoint','review','key','7','Review it','9'],{env:{...work.env,DISPATCH_LEVEL:'deep'},timeout:60000});
  const {finalMessage,reviewVerdict}=await import(pathToFileURL(join(program,'src/task-output.mjs')));
  assert.deepEqual(reviewVerdict(stdout),{decision:'APPROVE',body:'It adds the file.'});assert.match(finalMessage(provider,stdout),/It adds the file/);
  assert.match(work.read('tool.log'),/\n--read-only --model test-large --effort high --session/);
});

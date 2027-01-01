// Prints the exact commands that each agent gets for every kind of turn, as JSON. The test
// agent-commands.test.mjs compares them with tests/fixtures/agent-commands.json. When a
// change of a command is wanted, write the new ones with:
//   node tests/record-commands.mjs > tests/fixtures/agent-commands.json
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// The first argument is the folder of another copy of BranchValet, to compare two versions.
const tree=resolve(process.argv[2]||'.');
const load=name=>import(pathToFileURL(join(tree,'src',name)));
const temp=mkdtempSync(join(tmpdir(),'commands-'));
process.env.HOME=process.env.DISPATCH_STATE_DIR=temp;
// A Docker that is there and has nothing to say.
writeFileSync(join(temp,'docker'),'#!/bin/sh\ncase "$*" in *MemTotal*|info*) echo 17179869184;; esac\n',{mode:0o755});
process.env.PATH=temp+':'+process.env.PATH;
const {settings}=await load('settings.mjs'),{withModel}=await load('agent-models.mjs'),{analysisArgs:draft}=await load('draft-agent.mjs');
const {analysisArgs:routing}=await load('issue-routing.mjs'),workers=await load('pr-workers.mjs'),{signInCommand}=await load('sign-in.mjs');

const sandbox=join(tree,'tools/agent-sandbox');
// Runs the real start script of the container with a tool that only notes its arguments.
function inContainer(agent){
  const root=join(temp,agent),home=join(root,'home'),bin=join(root,'bin'),guides=join(root,'guides'),log=join(root,'log'),out={};
  const local=text=>text.replaceAll('/home/agent',home).replaceAll('/workspace',join(root,'work')).replaceAll('/exchange',join(root,'exchange')).replaceAll('/opt/agent-guides',guides);
  const copy=(from,to)=>{mkdirSync(to,{recursive:true});for(const name of readdirSync(from)){const file=join(from,name);if(statSync(file).isDirectory())copy(file,join(to,name));else writeFileSync(join(to,name),local(readFileSync(file,'utf8')));}};
  copy(join(sandbox,'agents'),guides);writeFileSync(join(guides,'GUIDE.md'),'GUIDE');
  mkdirSync(bin,{recursive:true});
  // NUL separates arguments, including empty ones and prompts containing newlines.
  writeFileSync(join(bin,agent),`#!/bin/sh
set -eu
printf '%s\\0' "$#" "$@" >> "$COMMAND_LOG"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --session-id)
      shift
      mkdir -p "$HOME/.claude/projects/x" "$HOME/.grok/sessions/x/$1"
      echo '{}' > "$HOME/.claude/projects/x/$1.jsonl";;
    --json) echo '{"type":"thread.started","thread_id":"00000000-0000-4000-8000-000000000001"}';;
  esac
  shift
done
`,{mode:0o755});
  const script=local(readFileSync(join(sandbox,'container/agent-entrypoint.sh'),'utf8'));
  const run=(name,issue,action,env={})=>{
    for(const kind of ['work','review'])mkdirSync(join(root,'work/key/issue-'+issue+'-'+kind+'/.git'),{recursive:true});
    rmSync(log,{force:true});
    const result=spawnSync('sh',['-c',script,'entry',action,'key',issue,'PROMPT','7'],{encoding:'utf8',env:{PATH:bin+':'+process.env.PATH,HOME:home,COMMAND_LOG:log,AGENT_NAME:agent,REPO_URL:'unused',...env}});
    if(result.status)throw Error(agent+' '+name+': '+result.stderr);
    const fields=(existsSync(log)?readFileSync(log,'utf8'):'').replaceAll(root,'ROOT').replace(/(?!0{8})[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g,'SESSION').split('\0');
    out[name]=[];
    for(let i=0;i<fields.length-1;){
      const count=Number(fields[i++]);
      out[name].push(fields.slice(i,i+count));
      i+=count;
    }
  };
  const model={AGENT_MODEL:'MODEL',AGENT_EFFORT:'high'};
  run('work','1','work',model);run('work again','1','work',model);run('discussion of that work','1','discuss',model);run('cleanup','1','cleanup');
  run('work without a model','2','work');run('work on a pull request','3','pr-work',model);
  run('review','4','review',model);run('review again','4','review',model);
  run('discussion','5','discuss',model);run('discussion again','5','discuss',model);
  run('read-only discussion','6','discuss-read',model);run('read-only discussion again','6','discuss-read',model);
  // The first turn was cut off before the tool said which session it had.
  mkdirSync(join(home,'.branch-valet/key'),{recursive:true});writeFileSync(join(home,'.branch-valet/key/issue-8-work.active'),'');run('work after an interruption','8','work',model);
  return out;
}

const found={};
for(const agent of ['claude','codex','grok','ollama']){
  const levels=make=>Object.fromEntries(['light','standard','deep'].map(level=>[level,make(level)]));
  const discussion=async mode=>{
    const calls=[];
    await workers.discuss(agent,{repo:'o/r',number:7,title:'T',body:'B',headRefOid:'a'.repeat(40),baseRefOid:'b'.repeat(40),reviews:[],labels:[]},{diff:'D'},mode,async()=>'',async(...args)=>void calls.push(args),(_kind,_options,run)=>run({id:'X'})).catch(error=>calls.push('Error '+error.message));
    return calls;
  };
  found[agent]={models:levels(level=>settings.models[level][agent]),command:settings.agentCommands['agent:'+agent],signedIn:signInCommand(agent),
    report:levels(level=>workers.providerArgs(agent,false,level)),test:workers.providerArgs(agent,true),
    draft:draft(agent,'/dir',{id:'ID'}),'next draft':draft(agent,'/dir',{id:'ID',resume:true}),
    withModel:withModel([agent,'ARGS'],agent,'deep'),'pull request discussion':await discussion('read-only'),container:inContainer(agent)};
}
found.routing=routing('/dir');
rmSync(temp,{recursive:true,force:true});
process.stdout.write(JSON.stringify(found,null,1).replace(/pr-session\.\w{8}(?=[/"])/g,'pr-session.X').replaceAll(temp,'TEMP').replace(/DISPATCH_LEASE=[\w-]+/g,'DISPATCH_LEASE=X').replace(/pr-talk-[0-9a-f-]{36}/g,'pr-talk-X')+'\n');

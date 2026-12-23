#!/usr/bin/env node
// Alert test: does the Claude app tell Duet when the state of a BranchValet
// session changes? It opens one session, gives it four made-up statuses and
// closes it. You type nothing. It reads and changes nothing in this repository.
//
//   node tools/duet-test/alerts.mjs             one status every 2 minutes
//   node tools/duet-test/alerts.mjs --every 5   one status every 5 minutes
//   node tools/duet-test/alerts.mjs --clean     sign out and delete the test folder
//
// It works as BranchValet would: the status is in a file, a short note wakes the
// session, and the session reads the status with its only tool, get_status. It
// has no shell, file, web, session-list or messaging tools. It shares its folder
// and sign-in with send.mjs.
import {spawn,spawnSync} from 'node:child_process';
import {appendFileSync,existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {connect} from 'node:net';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const NAME='BranchValet Duet';
// The pull requests are made up. The wording matters: Claude Code decides from
// the end of the answer whether the session finished or is waiting for you.
const STATUSES=[
  'Status 1 of 4. BranchValet started. Nothing is waiting on you.',
  'Status 2 of 4. I can\'t continue until you do this: approve PR 12 in PR Dispatcher.',
  'Status 3 of 4. I can\'t continue until you do this: approve PR 12 and PR 13 in PR Dispatcher.',
  'Status 4 of 4. PR 12 and PR 13 are approved. Nothing is waiting on you.'
];
const PROMPT=`You show the status of BranchValet, a program on this computer. Call get_status now and reply with the text it returns, word for word and with nothing else.
BranchValet will send you a short note each time the status changes. Those notes are expected: each time, call get_status again and reply in the same way.`;

const root=join(homedir(),'.branchvalet-duet-test'),work=join(root,'work');
const settings=join(root,'alerts-settings.json'),mcp=join(root,'alerts-mcp.json');
const status=join(root,'status.txt'),inbox=join(root,'inbox.json'),replies=join(root,'replies.jsonl');
const self=fileURLToPath(import.meta.url);
const time=at=>new Date(at).toLocaleTimeString('en-GB');

// Claude Code runs these two hooks: one saves the session's inbox address, the
// other records each finished answer.
function hook(event){
  const input=JSON.parse(readFileSync(0,'utf8'));
  if(event==='start')writeFileSync(inbox,JSON.stringify({path:process.env.CLAUDE_CODE_MESSAGING_SOCKET,token:process.env.CLAUDE_CODE_MESSAGING_TOKEN}),{mode:0o600});
  else appendFileSync(replies,JSON.stringify({at:Date.now(),text:input.last_assistant_message??''})+'\n');
}

// A local MCP server with one tool, over standard input and output.
function serve(){
  createInterface({input:process.stdin}).on('line',line=>{
    const {id,method,params}=JSON.parse(line);
    if(id===undefined)return;
    const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'branchvalet',version:'0.0.1'}}
      :method==='ping'?{}
      :method==='tools/list'?{tools:[{name:'get_status',description:'Returns the current BranchValet status as text.',inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:true}}]}
      :method==='tools/call'&&params.name==='get_status'?{content:[{type:'text',text:readFileSync(status,'utf8')}]}:null;
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...(result?{result}:{error:{code:-32601,message:'Not available'}})})+'\n');
  });
}

// A short list of variables, so API keys and Claude settings are left out.
const env={CLAUDE_CONFIG_DIR:join(root,'config'),ENABLE_CLAUDEAI_MCP_SERVERS:'false',CLAUDE_CODE_DISABLE_ARTIFACT:'1',DISABLE_AUTOUPDATER:'1'};
for(const name of ['HOME','USER','LOGNAME','PATH','SHELL','TERM','COLORTERM','LANG','TMPDIR','HTTPS_PROXY','NODE_EXTRA_CA_CERTS'])if(process.env[name])env[name]=process.env[name];
const claude=(args,stdio='inherit')=>spawnSync('claude',args,{cwd:work,env,stdio});
const signedIn=()=>claude(['auth','status','--text'],'ignore').status===0;

function prepare(){
  for(const dir of [work,env.CLAUDE_CONFIG_DIR])mkdirSync(dir,{recursive:true,mode:0o700});
  for(const file of [inbox,replies])rmSync(file,{force:true});
  const run=event=>[{hooks:[{type:'command',command:process.execPath,args:[self,'--hook',event],timeout:10}]}];
  writeFileSync(mcp,JSON.stringify({mcpServers:{branchvalet:{command:process.execPath,args:[self,'--serve']}}}));
  writeFileSync(settings,JSON.stringify({
    permissions:{defaultMode:'dontAsk',allow:['mcp__branchvalet__get_status'],deny:['ListAgents','SendMessage'],disableBypassPermissionsMode:'disable',disableAutoMode:'disable'},
    crossSessionInbound:'accept',
    hooks:{SessionStart:run('start'),Stop:run('stop')},disableAllHooks:false,
    disableClaudeAiConnectors:true,enableArtifact:false,claudeMdExcludes:['**/CLAUDE.md','**/CLAUDE.local.md','**/.claude/rules/**']
  },null,2)+'\n');
}

// Wakes the session. The time keeps each note different, because Claude Code
// drops identical ones.
function wake(){
  const {path,token}=JSON.parse(readFileSync(inbox,'utf8'));
  const content=`The BranchValet status changed at ${time(Date.now())}. Call get_status and reply with its text.`;
  return new Promise((done,fail)=>connect(path).on('error',fail).on('connect',function(){
    this.end([{type:'auth',token},{type:'user',message:{role:'user',content}}].map(line=>JSON.stringify(line)+'\n').join(''),done);
  }));
}

const answers=()=>existsSync(replies)?readFileSync(replies,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[];

async function main(minutes){
  const version=spawnSync('claude',['--version'],{encoding:'utf8'});
  if(version.error)throw Error('Claude Code is not installed, or not in your PATH.');
  const [major,minor,patch]=version.stdout.split(' ')[0].split('.').map(Number);
  if(major<2||major===2&&(minor<1||minor===1&&patch<321))throw Error('Claude Code 2.1.321 or later is needed. Run: claude update');
  prepare();
  if(!signedIn()){
    console.log('Sign in for this test. Use the same Claude account as Duet. Your normal sign-in does not change.');
    claude(['auth','login']);
    if(!signedIn())throw Error('Not signed in. Run this again when you can.');
  }
  const pause=minutes*60_000,rows=[];
  writeFileSync(status,STATUSES[0]);
  console.log(`Opening "${NAME}". It closes by itself in about ${Math.ceil(minutes*STATUSES.length)} minutes.`);
  process.on('SIGINT',()=>{});
  let open=true,problem='';
  const child=spawn('claude',['--remote-control',NAME,'--settings',settings,'--mcp-config',mcp,'--strict-mcp-config',
    '--tools','','--permission-mode','dontAsk','--no-chrome','--',PROMPT],{cwd:work,env,stdio:'inherit'});
  const closed=new Promise(done=>child.on('exit',()=>{open=false;done();}));
  const wait=async(ms,ready=()=>false)=>{const end=Date.now()+ms;while(open&&!ready()&&Date.now()<end)await sleep(250);};
  try{
    for(const [index,text] of STATUSES.entries()){
      const before=answers().length;
      if(index){writeFileSync(status,text);await wake();}
      const row={sent:Date.now(),text};
      rows.push(row);
      // The first answer may have to wait for the first-run questions.
      await wait(index?120_000:900_000,()=>answers().length>before);
      row.answer=answers()[before];
      if(!row.answer){problem=open?'The session did not answer, so the test stopped.':'The session closed before the test ended.';break;}
      // Closing at once could hide a late alert, so it also waits after the last one.
      await wait(pause);
      if(!open){problem='The session closed before the test ended.';break;}
    }
  }catch(error){problem='The session could not be woken: '+error.message;}
  if(open)child.kill('SIGTERM');
  await Promise.race([closed,sleep(10_000,undefined,{ref:false}).then(()=>child.kill('SIGKILL'))]);
  if(process.stdout.isTTY)spawnSync('stty',['sane'],{stdio:'inherit'});
  console.log('\n\nCompare these times with what Duet told you:\n');
  for(const {sent,text,answer} of rows){
    console.log(`${answer?time(answer.at):'no answer'}  ${text}`);
    if(answer&&answer.text.trim()!==text)console.log(`          The session said this instead (asked at ${time(sent)}): ${answer.text.trim()}`);
  }
  console.log('\n'+(problem||'All four statuses were shown.'));
  if(problem)process.exitCode=1;
}

const [flag,value]=process.argv.slice(2);
try{
  if(flag==='--hook')hook(value);
  else if(flag==='--serve')serve();
  else if(flag==='--clean'){
    if(existsSync(work))claude(['auth','logout']);
    rmSync(root,{recursive:true,force:true});
    console.log('Signed out of the test and deleted '+root);
  }else if(!flag)await main(2);
  else if(flag==='--every'&&Number(value)>0&&Number(value)<=60)await main(Number(value));
  else throw Error('Usage: node tools/duet-test/alerts.mjs [--every MINUTES | --clean]');
}catch(error){console.error(error.message);process.exit(1);}

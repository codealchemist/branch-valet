#!/usr/bin/env node
// Connection test: sends one fixed, harmless message from this computer to your
// Claude Duet chat. It reads and changes nothing in this repository.
//
//   node tools/duet-test/send.mjs           send the message
//   node tools/duet-test/send.mjs --clean   sign out and delete the test folder
//
// Claude Code finds chats beyond this computer only while it is connected to
// Remote Control, so this opens one small session with it turned on. The session
// can list your Claude sessions and send the text below, and nothing else. It
// runs in its own folder with its own sign-in, so no settings, instructions,
// plugins or MCP servers of yours or of this repository are loaded.
import {spawn,spawnSync} from 'node:child_process';
import {appendFileSync,existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const TEXT='Test from BranchValet: the connection works. No action needed.';
const NAME='branchvalet-duet-test';
const root=join(homedir(),'.branchvalet-duet-test');
const work=join(root,'work'),settings=join(root,'settings.json'),results=join(root,'results.log');
const self=fileURLToPath(import.meta.url);

// Runs before and after every tool call. Exit code 2 blocks the call.
function hook(when){
  const {tool_name:tool,tool_input:input={},tool_response:response}=JSON.parse(readFileSync(0,'utf8'));
  if(when==='after'){
    if(tool==='SendMessage')appendFileSync(results,JSON.stringify(response)+'\n');
    return;
  }
  // Claude Code itself adds the last four, for display.
  const known=['to','message','summary','type','recipient','recipient_kind','content'];
  const allowed=tool==='ListAgents'||tool==='SendMessage'&&String(input.message).trim()===TEXT&&Object.keys(input).every(key=>known.includes(key));
  if(allowed)return;
  process.stderr.write('Blocked: this test can only list sessions and send its fixed text.');
  process.exit(2);
}

// A short list of variables, so API keys and Claude settings are left out.
const env={CLAUDE_CONFIG_DIR:join(root,'config'),ENABLE_CLAUDEAI_MCP_SERVERS:'false',CLAUDE_CODE_DISABLE_ARTIFACT:'1',DISABLE_AUTOUPDATER:'1'};
for(const name of ['HOME','USER','LOGNAME','PATH','SHELL','TERM','COLORTERM','LANG','TMPDIR','HTTPS_PROXY','NODE_EXTRA_CA_CERTS'])if(process.env[name])env[name]=process.env[name];
const claude=(args,stdio='inherit')=>spawnSync('claude',args,{cwd:work,env,stdio});

function prepare(){
  for(const dir of [work,env.CLAUDE_CONFIG_DIR])mkdirSync(dir,{recursive:true,mode:0o700});
  const run=when=>[{matcher:'*',hooks:[{type:'command',command:process.execPath,args:[self,'--hook',when],timeout:10,...(when==='before'?{onFailure:'block'}:{})}]}];
  writeFileSync(settings,JSON.stringify({
    permissions:{defaultMode:'default',allow:['ListAgents'],ask:['SendMessage'],disableBypassPermissionsMode:'disable',disableAutoMode:'disable'},
    // Claude Code also asks before a message leaves this computer.
    isolatePeerMachines:true,
    hooks:{PreToolUse:run('before'),PostToolUse:run('after')},disableAllHooks:false,
    disableClaudeAiConnectors:true,enableArtifact:false,claudeMdExcludes:['**/CLAUDE.md','**/CLAUDE.local.md','**/.claude/rules/**']
  },null,2)+'\n');
  rmSync(results,{force:true});
}

const PROMPT=`This is a connection test. Call ListAgents and show me every row, with its name and where it runs.
Then find my Claude Duet chat in the list. If exactly one row is clearly that chat, send it this message with SendMessage, word for word and with no other text:
${TEXT}
If you are not sure which row it is, ask me. If no session beyond this computer is listed, Remote Control may still be connecting: tell me to type "again", and then list once more. Never send to any other session.`;

async function main(){
  const version=spawnSync('claude',['--version'],{encoding:'utf8'});
  if(version.error)throw Error('Claude Code is not installed, or not in your PATH.');
  const [major,minor,patch]=version.stdout.split(' ')[0].split('.').map(Number);
  if(major<2||major===2&&(minor<1||minor===1&&patch<321))throw Error('Claude Code 2.1.321 or later is needed. Run: claude update');
  prepare();
  if(claude(['auth','status','--text'],'ignore').status!==0){
    console.log('Sign in for this test. Use the same Claude account as Duet. Your normal sign-in does not change.');
    claude(['auth','login']);
    if(claude(['auth','status','--text'],'ignore').status!==0)throw Error('Not signed in. Run this again when you can.');
  }
  console.log('Opening the test session. Check the recipient before you approve the message. Type /exit when you finish.');
  process.on('SIGINT',()=>{});
  await new Promise(done=>spawn('claude',['--remote-control',NAME,'--settings',settings,'--tools','ListAgents,SendMessage',
    '--strict-mcp-config','--no-chrome','--permission-mode','default','--',PROMPT],{cwd:work,env,stdio:'inherit'}).on('exit',done));
  console.log(existsSync(results)?'\nClaude Code answered this when it sent the message:\n'+readFileSync(results,'utf8').trim():'\nNo message was sent.');
}

const [flag,when]=process.argv.slice(2);
try{
  if(flag==='--hook')hook(when);
  else if(flag==='--clean'){
    if(existsSync(work))claude(['auth','logout']);
    rmSync(root,{recursive:true,force:true});
    console.log('Signed out of the test and deleted '+root);
  }else if(flag)throw Error('Usage: node tools/duet-test/send.mjs [--clean]');
  else await main();
}catch(error){console.error(error.message);process.exit(flag==='--hook'?2:1);}

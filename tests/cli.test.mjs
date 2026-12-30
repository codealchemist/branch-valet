import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import {COMMANDS,helpText,parse} from '../src/commands.mjs';
import {githubProblem,locate} from '../src/project.mjs';
import {readProject} from '../src/start.mjs';
import {VERSION} from '../src/updates.mjs';
import {agentIds,agentName} from '../src/agent-adapters.mjs';

const cli=fileURLToPath(new URL('../src/cli.mjs',import.meta.url));
function setup(t,gh){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'cli-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root=join(dir,'game'),bin=join(dir,'bin');
  mkdirSync(join(root,'src/deep'),{recursive:true});mkdirSync(bin);
  const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'});
  git('init','-q');git('-c','user.name=x','-c','user.email=x@example.com','commit','-q','--allow-empty','-m','x');git('worktree','add','-q',join(dir,'tree'));
  writeFileSync(join(bin,'gh'),'#!/bin/sh\n'+gh,{mode:0o755});
  const run=(args,cwd=root)=>spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',env:{...process.env,HOME:join(dir,'home'),DISPATCH_STATE_DIR:join(dir,'state'),PATH:bin+':'+process.env.PATH}});
  return {dir,root,bin,run};
}
const answers=`pwd >> "$HOME.calls"\ncase "$*" in *--jq*) echo o/game;; *) echo '{"nameWithOwner":"o/game","defaultBranchRef":{"name":"main"},"viewerPermission":"WRITE"}';; esac\n`;

test('a command, its folder and what follows are read',()=>{
  assert.deepEqual(parse([]),{command:'',folder:undefined,args:[],dev:false});
  assert.deepEqual(parse(['-C','../x','logs','12']),{command:'logs',folder:'../x',args:['12'],dev:false});
  assert.match(parse(['../x']).error,/no command "\.\.\/x"/);assert.match(parse(['-C']).error,/needs a folder/);assert.match(parse(['--fast']).error,/no option --fast/);
  assert.equal(parse(['release','--help']).command,'release');assert.ok(parse(['--version']).version);
  // npm start -- folder and npm run logs -- folder 12
  assert.deepEqual(parse(['--dev','../x']),{command:'',folder:'../x',args:[],dev:true});
  assert.deepEqual(parse(['--dev','logs','../x','12']),{command:'logs',folder:'../x',args:['12'],dev:true});
  assert.deepEqual(parse(['--dev','usage','7']),{command:'usage',folder:undefined,args:['7'],dev:true});
});

test('the help names every command, and each one has its program',()=>{
  for(const {name,script} of COMMANDS){assert.ok(helpText().includes('\n  '+name),name);if(script)assert.ok(existsSync(new URL('../src/'+script,import.meta.url)),script);}
  assert.match(helpText('logs'),/^Usage: branch-valet logs <PR>/);
});

test('the repository is found from a subfolder and from a worktree',async t=>{
  const {dir,root}=setup(t,'exit 1');
  assert.equal((await locate(join(root,'src/deep'))).root,root);
  assert.equal((await locate(join(dir,'tree'))).root,join(dir,'tree'));
  assert.equal((await locate(dir)).root,'');
  await assert.rejects(locate(join(dir,'none')),/There is no folder/);
  assert.match((await readProject(dir)).problem.text,/not inside a Git repository/);
});

test('it says what is missing for GitHub',()=>{
  const kind=error=>githubProblem(error,'/x/game').kind;
  assert.deepEqual([kind({code:'ENOENT'}),kind({stderr:'To get started with GitHub CLI, please run:  gh auth login'}),kind({stderr:'no git remotes found'}),
    kind({stderr:'none of the git remotes configured for this repository point to a known GitHub host.'}),kind({stderr:"GraphQL: Could not resolve to a Repository with the name 'o/x'."}),kind({stderr:'error connecting to api.github.com'}),kind({stderr:'odd'})],
  ['gh','sign-in','remote','remote','access','offline','other']);
});

test('a command works from a subfolder and with -C, without a path',t=>{
  const {dir,root,run}=setup(t,answers);
  for(const result of [run(['logs','12'],join(root,'src/deep')),run(['-C','game','logs','12'],dir),run(['--dev','logs','game','12'],dir)]){
    assert.equal(result.stdout.trim(),'No recorded events for PR #12 of o/game.',result.stderr);assert.equal(result.status,0);
  }
  assert.match(run(['logs','12'],dir).stderr,/not inside a Git repository/);
  assert.equal(run(['logs','x']).status,2);
  assert.equal(run(['--version']).stdout.trim(),VERSION);
});

test('without access it stops and names the reason',t=>{
  const {run}=setup(t,'echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4');
  const {status,stderr}=run(['logs','12']);
  assert.equal(status,1);assert.match(stderr,/not signed in\. Run: gh auth login/);
});

// The real command in a terminal of 110 by 40.
const terminal=`
import fcntl,os,pty,select,struct,sys,termios
pid,master=pty.fork()
if pid==0:
    fcntl.ioctl(0,termios.TIOCSWINSZ,struct.pack('HHHH',40,110,0,0))
    os.execvp(sys.argv[1],sys.argv[1:])
while True:
    ready,_,_=select.select([0,master],[],[])
    if master in ready:
        try: data=os.read(master,65536)
        except OSError: break
        if not data: break
        os.write(1,data)
    if 0 in ready:
        data=os.read(0,1024)
        if not data: break
        os.write(master,data)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid,0)[1]))
`;
test('the first time it asks, then it creates the labels and opens the menu, and later only the menu',{timeout:60000},async t=>{
  const {dir,root,bin}=setup(t,`case "$*" in
  *"label list"*) echo '[]';; *"label create"*) echo "$3" >> "$HOME.labels";; *--help*) echo --slurp;; "api user"*) echo someone;;
  *) ${answers.split('\n')[1]} ;; esac\n`);
  writeFileSync(join(bin,'docker'),'#!/bin/sh\necho "29.9.0|Docker Desktop 4.99.0 (1)"\n',{mode:0o755});
  mkdirSync(join(dir,'state/osv'),{recursive:true});
  const open=()=>{
    const child=spawn('python3',['-c',terminal,process.execPath,cli],{cwd:join(root,'src/deep'),stdio:['pipe','pipe','inherit'],
      env:{...process.env,HOME:join(dir,'home'),DISPATCH_STATE_DIR:join(dir,'state'),DISPATCH_OSV_DIR:join(dir,'state/osv'),PATH:bin+':'+process.env.PATH,TERM:'xterm'}});
    let text='';child.stdout.setEncoding('utf8').on('data',part=>{text+=part;});
    const exit=new Promise(resolve=>child.on('close',resolve));t.after(()=>child.kill('SIGKILL'));
    return {exit,text:()=>text,type:keys=>child.stdin.write(keys),async seen(wanted){for(let i=0;i<300;i++){if(wanted.test(text))return;await wait(50);}assert.fail('Not shown: '+wanted+'\n'+text.slice(-3000));}};
  };
  const first=open();
  await first.seen(/First time in o\/game[\s\S]*Which agents/);first.type('\r');
  await first.seen(/Continue/);
  assert.ok(!existsSync(join(dir,'home.labels')),'nothing before the answer');
  first.type('\r');
  // The npm database is not there, and it can wait.
  await first.seen(/Download them/);first.type('\x1b[B\r');
  await first.seen(/BranchValet v\d+\.\d+\.\d+ · o\/game[\s\S]*Issues console/);first.type('q');
  assert.equal(await first.exit,0);
  assert.match(readFileSync(join(dir,'home.labels'),'utf8'),/status:ready/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'state/config.json'),'utf8')).agents,agentIds,'this Docker says that every sign-in exists');
  const second=open();
  await second.seen(/BranchValet v\d+\.\d+\.\d+ · o\/game[\s\S]*Issues console/);assert.doesNotMatch(second.text(),/First time/);
  // Setup, from the menu and back. The menu then names only the agent that is left.
  second.type('s');await second.seen(/· Setup[\s\S]*Back to the menu/);
  second.type('a');await second.seen(/Which agents/);
  const [keep,...others]=agentIds;second.type(others.map(()=>'\x1b[B ').join('')+'\r');
  await second.seen(RegExp('Which agents[\\s\\S]*Checking[\\s\\S]*Back to the menu'));second.type('q');
  // Setup is the last option, and the plan guide the first one, above the Issues console.
  await second.seen(/Back to the menu[\s\S]*Choose which agents you use/);second.type('\x1b[B\x1b[B');
  await second.seen(RegExp('hand issues to '+agentName(keep)+','));
  second.type('q');assert.equal(await second.exit,0);
});

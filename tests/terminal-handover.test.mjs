import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cpSync,mkdtempSync,mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {workflow} from '../src/workflow.mjs';

// The real console in a terminal, with simulated gh, docker and agent runtime.
const terminal=`
import fcntl,os,pty,struct,sys,termios
pid,master=pty.fork()
if pid==0:
    fcntl.ioctl(0,termios.TIOCSWINSZ,struct.pack('HHHH',30,120,0,0))
    os.execvp(sys.argv[1],sys.argv[1:])
import select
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
`;
const gh=status=>`#!/usr/bin/env node
const list=process.argv.slice(2),args=list.join(' ');
const issue={number:7,title:'Broken door',body:'',url:'https://github.com/o/r/issues/7',updatedAt:'2026-01-01T00:00:00Z',state:'OPEN',createdAt:'2026-01-01T00:00:00Z',
  labels:[{name:'agent:codex'},{name:'${status}'}],comments:[]};
const edits=process.env.HOME+'/labels',fs=require('fs');
if(fs.existsSync(edits))issue.labels[1].name='status:in-progress';
if(args.startsWith('repo view'))console.log(args.includes('--jq')||args.includes('-q')?'o/r':JSON.stringify({nameWithOwner:'o/r'}));
else if(args.startsWith('issue edit')){if(args.includes('status:in-progress'))fs.appendFileSync(edits,args+'\\n');}
else if(args.startsWith('issue view'))console.log(JSON.stringify(issue));
else if(args.startsWith('issue list'))console.log(JSON.stringify([issue]));
else if(args.includes("issues/7 "))console.log(JSON.stringify({author_association:"OWNER"}));
else if(args.startsWith('api user')||args.includes('/collaborators'))console.log('someone');
else console.log('[]');
`;
const failing=`#!/bin/sh
case "$1" in
  status) echo 'running|running|false' ;;
  discuss) echo 'cat: /opt/agent-guides/GUIDE.md: Permission denied' >&2; exit 1 ;;
esac
`;
// The agent commits, and asks to publish when "publish" says so.
const talking=publish=>`#!/bin/sh
echo "$1 $DISPATCH_DISCUSSION submitted=$DISPATCH_SUBMITTED" >> "$HOME/calls"
case "$1" in
  status) echo 'running|running|false' ;;
  submission) cat "$HOME/ready" 2>/dev/null || true ;;
  discuss) printf '%s' "$5" > "$HOME/prompt"; ${publish?'echo new > "$HOME/ready"':':'} ;;
esac
`;

async function open(t,{runtime,status='status:in-progress',before}){
  const dir=mkdtempSync(join(tmpdir(),'terminal-handover-')),home=join(dir,'home'),bin=join(dir,'bin'),app=join(dir,'app'),tool=join(app,'tools/agent-sandbox');
  mkdirSync(bin);mkdirSync(home);if(before)writeFileSync(join(home,'ready'),before);
  cpSync('src',join(app,'src'),{recursive:true});
  cpSync('tools',join(app,'tools'),{recursive:true});
  cpSync('package.json',join(app,'package.json'));
  symlinkSync(join(process.cwd(),'node_modules'),join(app,'node_modules'));
  const script=(path,text)=>writeFileSync(path,text,{mode:0o755});
  script(join(bin,'gh'),gh(status));script(join(bin,'docker'),'#!/bin/sh\nexit 0\n');script(join(dir,'runtime'),runtime);
  const config=JSON.parse(readFileSync('tools/agent-sandbox/dispatcher.config.json','utf8'));
  config.agentCommands={'agent:codex':{...config.agentCommands['agent:codex'],command:join(dir,'runtime')}};
  writeFileSync(join(tool,'dispatcher.config.json'),JSON.stringify(config));
  workflow('o/r',7,false,join(dir,'state')).save({history:[],failures:0,held:true,stage:'Awaiting user review',reason:'Agent exited 1',provider:'codex',updated:Date.now()});
  const child=spawn('python3',['-c',terminal,process.execPath,join(app,'src/dispatcher.mjs'),dir],{stdio:['pipe','pipe','inherit'],
    env:{...process.env,PATH:bin+':'+process.env.PATH,HOME:join(dir,'home'),DISPATCH_STATE_DIR:join(dir,'state'),TERM:'xterm-256color'}});
  let output='';
  child.stdout.setEncoding('utf8').on('data',text=>output+=text);
  const seen=async(text,from=0)=>{
    for(let i=0;i<200;i++){const at=output.indexOf(text,from);if(at>=0)return at;await wait(50);}
    assert.fail('Not shown: '+text+'\n'+JSON.stringify(output.slice(-2000)));
  };
  t.after(async()=>{
    child.kill('SIGKILL');
    await new Promise(resolve=>child.exitCode!==null||child.signalCode?resolve():child.once('close',resolve));
    rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  await seen('Broken door');
  return {child,seen,output:()=>output,file:name=>{try{return readFileSync(join(home,name),'utf8');}catch{return '';}}};
}

test('Fix in discussion starts on a clear screen and returns to a full console',{timeout:30000},async t=>{
  const {child,seen,output}=await open(t,{runtime:failing});
  await seen('Fix in discussion');
  child.stdin.write('D');await seen('choose the mode');child.stdin.write('e');
  const title=await seen('--- Discuss issue #7 with agent:codex');
  assert.ok(output().slice(0,title).endsWith('\x1b[2J\x1b[H'),'the screen is cleared right before the title');
  const end=await seen('press any key to return',title);
  const session=output().slice(title,end);
  assert.match(session,/Permission denied/);
  assert.doesNotMatch(session,/Issues console|Broken door/);
  child.stdin.write(' ');
  const back=await seen('\x1b[H\x1b[2J',end);
  await seen('Issues console',back);
  await seen('Broken door',back);
});

test('what you agree in a discussion of an issue goes on to the checks and the push',{timeout:30000},async t=>{
  // An earlier request to publish is still in the checkout.
  const {child,seen,file}=await open(t,{runtime:talking(true),before:'old'});
  await seen('Fix in discussion');
  child.stdin.write('D');await seen('choose the mode');
  assert.doesNotMatch(file('calls'),/^discuss/m,'nothing starts before you choose');
  child.stdin.write('e');
  await seen('Edit mode: the agent can change files and commit.');
  await seen('Resumed agent:codex on issue #7');
  for(let i=0;i<100&&!/^work .*=1/m.test(file('calls'));i++)await wait(50);
  assert.match(file('calls'),/^discuss edit submitted=\n[\s\S]*^work .*submitted=1$/m);
  assert.match(file('prompt'),/merge origin\/HEAD[\s\S]*\.git\/dispatcher-ready[\s\S]*Never push/);
});

test('an issue in review goes back to work for the commits of its discussion',{timeout:30000},async t=>{
  const {child,seen,file}=await open(t,{runtime:talking(true),status:'status:in-review'});
  child.stdin.write('D');await seen('choose the mode');child.stdin.write('e');
  await seen('Resumed agent:codex on issue #7');
  assert.match(file('labels'),/--add-label status:in-progress --remove-label status:in-review/);
});

test('a discussion that does not ask to publish starts nothing',{timeout:30000},async t=>{
  const {child,seen,file}=await open(t,{runtime:talking(false),before:'old'});
  await seen('Fix in discussion');
  child.stdin.write('D');await seen('choose the mode');child.stdin.write('e');
  await seen('Discussion ended.');await wait(300);
  assert.doesNotMatch(file('calls'),/^work /m);
});

test('a read-only discussion of an issue publishes nothing, also when the agent asks for it',{timeout:30000},async t=>{
  const {child,seen,file}=await open(t,{runtime:talking(true),before:'old'});
  await seen('Fix in discussion');
  child.stdin.write('D');await seen('choose the mode');
  // Read-only is the one that Enter takes.
  child.stdin.write('\r');
  await seen('Read-only: the agent cannot change files, commit or publish.');
  await seen('Discussion ended.');await wait(300);
  assert.match(file('calls'),/^discuss read-only /m);assert.doesNotMatch(file('calls'),/^work /m);
  assert.match(file('prompt'),/read-only[\s\S]*how you would fix it/);assert.doesNotMatch(file('prompt'),/dispatcher-ready/);
});

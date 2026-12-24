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
const gh=`#!/usr/bin/env node
const args=process.argv.slice(2).join(' ');
const issue={number:7,title:'Broken door',body:'',url:'https://github.com/o/r/issues/7',updatedAt:'2026-01-01T00:00:00Z',state:'OPEN',createdAt:'2026-01-01T00:00:00Z',
  labels:[{name:'agent:codex'},{name:'status:in-progress'}],comments:[]};
if(args.startsWith('repo view'))console.log(args.includes('--jq')||args.includes('-q')?'o/r':JSON.stringify({nameWithOwner:'o/r'}));
else if(args.startsWith('issue view'))console.log(JSON.stringify(issue));
else if(args.startsWith('issue list'))console.log(JSON.stringify([issue]));
else console.log('[]');
`;
const runtime=`#!/bin/sh
case "$1" in
  status) echo 'running|running|false' ;;
  discuss) echo 'cat: /opt/agent-guides/CODEX.md: Permission denied' >&2; exit 1 ;;
esac
`;

test('Fix in discussion starts on a clear screen and returns to a full console',{timeout:30000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'terminal-handover-')),bin=join(dir,'bin'),app=join(dir,'app'),tool=join(app,'tools/agent-sandbox');
  mkdirSync(bin);mkdirSync(join(dir,'home'));
  cpSync('src',join(app,'src'),{recursive:true});
  cpSync('tools',join(app,'tools'),{recursive:true});
  cpSync('package.json',join(app,'package.json'));
  symlinkSync(join(process.cwd(),'node_modules'),join(app,'node_modules'));
  const script=(path,text)=>writeFileSync(path,text,{mode:0o755});
  script(join(bin,'gh'),gh);script(join(bin,'docker'),'#!/bin/sh\nexit 0\n');script(join(dir,'runtime'),runtime);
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
  try{
    await seen('Broken door');
    await seen('Fix in discussion');
    child.stdin.write('D');
    const title=await seen('--- Discuss issue #7 with agent:codex');
    assert.ok(output.slice(0,title).endsWith('\x1b[2J\x1b[H'),'the screen is cleared right before the title');
    const end=await seen('press any key to return',title);
    const session=output.slice(title,end);
    assert.match(session,/Permission denied/);
    assert.doesNotMatch(session,/Issues console|Broken door/);
    child.stdin.write(' ');
    const back=await seen('\x1b[H\x1b[2J',end);
    await seen('Issues console',back);
    await seen('Broken door',back);
  }finally{
    child.kill('SIGKILL');
    await new Promise(resolve=>child.exitCode!==null||child.signalCode?resolve():child.once('close',resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});

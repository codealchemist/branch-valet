#!/usr/bin/env node
import {execFile,spawn} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {readFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {loadingAnimation,screen} from './dashboard.mjs';
import {labelDefinitions} from './labels.mjs';
import {gh} from './pr-github.mjs';
import {clean} from './pr-model.mjs';
import {interactive} from './pr-runtime.mjs';
import {cancelAgent} from './resource-scheduler.mjs';
import {todoAgent} from './todo-agent.mjs';
import {createTodoConsole} from './todo-console.mjs';
import {draftStore,findTodo,markTodo,parseTodo} from './todo.mjs';

const exec=promisify(execFile);
// Sends the text on stdin, so it never appears in the process list.
async function createIssue(repo,{title,body,labels}){
  if(labels.length){
    const known=JSON.parse(await gh(['label','list','-R',repo,'--limit','1000','--json','name'])).map(label=>label.name);
    for(const {name,color,description} of labelDefinitions)
      if(labels.includes(name)&&!known.includes(name))await gh(['label','create',name,'-R',repo,'--color',color,'--description',description]);
  }
  const task=exec('gh',['issue','create','-R',repo,'--title='+title,'--body-file','-',...labels.flatMap(name=>['--label',name])],{timeout:45000});
  task.child.stdin.end(body);
  const url=(await task).stdout.trim().split('\n').at(-1),number=Number(/\/issues\/(\d+)$/.exec(url)?.[1]);
  if(!number)throw Error('GitHub did not return the issue number. Check the repository before trying again.');
  return {number,url};
}

async function main(){
  const [folder]=process.argv.slice(2);
  if(!folder||folder.startsWith('-')){console.log('npm run todos -- <project-folder>');return;}
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Interactive terminal required.');
  const project=realpathSync(resolve(folder)),file=findTodo(project);
  let repo;
  try{repo=(await exec('gh',['repo','view','--json','nameWithOwner','--jq','.nameWithOwner'],{cwd:project,timeout:15000})).stdout.trim();}
  catch(error){throw Error('No GitHub repository for '+project+'. Issues need one: push the project first.\n'+(error.stderr||error.message));}
  if(!/^[\w.-]+\/[\w.-]+$/.test(repo))throw Error('Expected a GitHub owner/repository.');

  let ended=false,suspended=false;
  const terminal=screen(),animate=loadingAnimation(paint);
  function paint(){
    if(ended||suspended||!app)return;
    animate(app.running());
    const width=process.stdout.columns||100,height=process.stdout.rows||28;
    terminal.paint(app.render(width,height),width,height);
  }
  function leave(){
    if(ended)return;
    ended=true;animate(false);
    process.stdin.setRawMode(false);process.stdin.pause();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  }
  // Hands the terminal to another program and takes it back afterwards.
  async function inTerminal(run){
    suspended=true;animate(false);
    process.stdin.off('data',onKey);process.stdin.setRawMode(false);process.stdin.pause();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
    try{return await run();}
    finally{
      process.stdout.write('\x1b[?1049h\x1b[?25l');
      process.stdin.setRawMode(true);process.stdin.on('data',onKey);process.stdin.resume();
      suspended=false;terminal.reset();
    }
  }
  async function editText(text){
    const dir=await mkdtemp(join(tmpdir(),'branch-valete-')),path=join(dir,'issue.md');
    try{
      await writeFile(path,text,{mode:0o600});
      const editor=process.env.VISUAL||process.env.EDITOR||'vi';
      await inTerminal(()=>interactive('sh',['-c',editor+' "$1"','edit',path]));
      return await readFile(path,'utf8');
    }finally{await rm(dir,{recursive:true,force:true});}
  }
  const agent=todoAgent(repo);
  const app=createTodoConsole({repo,store:draftStore(repo,file),paint,editText,
    load:()=>parseTodo(readFileSync(file,'utf8')),mark:(id,numbers)=>markTodo(file,id,numbers),
    agent:{...agent,discuss:(...args)=>inTerminal(()=>agent.discuss(...args))},
    issues:async()=>JSON.parse(await gh(['issue','list','-R',repo,'--state','all','--limit','200','--json','number,title,state'])),
    create:issue=>createIssue(repo,issue),
    open:url=>{spawn('gh',['issue','view',url,'--web'],{stdio:'ignore'}).on('error',()=>{});},
    stop:provider=>cancelAgent(process.pid,provider)});
  app.onQuit=()=>{leave();process.exit(0);};
  function onKey(key){if(app.key(key)==='quit')app.onQuit();paint();}
  process.once('exit',leave);
  process.once('SIGTERM',()=>process.exit(0));
  process.stdout.on('resize',paint);
  process.stdin.setRawMode(true);process.stdin.setEncoding('utf8');
  process.stdin.on('data',onKey);process.stdin.resume();
  process.stdout.write('\x1b[?1049h\x1b[?25l');
  paint();
}
main().catch(error=>{console.error(clean(error.message));process.exitCode=1;});

#!/usr/bin/env node
// npm start: chooses what to open in this terminal. Nothing starts before that, not even
// Auto Send. Each tool can also be opened directly, see package.json.
import {spawn} from 'node:child_process';
import {readFileSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {color,fitWidth} from './dashboard.mjs';
import {requireMigrated} from './migrate.mjs';
import {openFor} from './open-consoles.mjs';
import {isOpen} from './open-tools.mjs';

export const TOOLS=[
  {key:'i',name:'Issues console',about:'plan, assign, review and push',script:'dispatcher.mjs'},
  {key:'d',name:'Dashboard',about:'what is happening now, read-only',script:'live-dashboard.mjs',single:'dashboard'},
  {key:'c',name:'Duet connector',about:'follow and direct from Claude Duet',script:'duet.mjs',single:'duet'},
  {key:'r',name:'Release check',about:'add it to a project on GitHub',script:'install-check.mjs'}
];
// The Issues console works on one project. The release check offers that one first.
export const argsFor=(tool,args)=>tool.key==='i'?args:tool.key==='r'?args.slice(0,1):[];
// The dashboard and the connector open once. A second Issues console asks first, because the
// one that is open can belong to other work.
export const usable=(tool,folder,open=[])=>tool.single?!open.includes(tool.key):tool.key!=='i'||Boolean(folder);

// Returns the new selection, and open or quit when the key asks for that.
export function press(key,selected,folder,open=[]){
  if(['q','\x03'].includes(key))return {selected,quit:true};
  if(['\x1b[A','k'].includes(key))return {selected:(selected+TOOLS.length-1)%TOOLS.length};
  if(['\x1b[B','j'].includes(key))return {selected:(selected+1)%TOOLS.length};
  const direct=TOOLS.findIndex(tool=>tool.key===key.toLowerCase()),at=direct<0?selected:direct;
  return {selected:at,open:(direct>=0||['\r','\n','\x1b[C'].includes(key))&&usable(TOOLS[at],folder,open)};
}

export function menuLines({folder,selected,open=[],width=80,art=''}){
  const lines=[...(art?[...art.split('\n').map(line=>color(line,'36')),'']:[]),'BranchValet'+(folder?' · '+basename(folder):''),''];
  TOOLS.forEach((tool,i)=>{
    const note=open.includes(tool.key)?'already open':!usable(tool,folder)?'needs a project folder':'';
    const row=fitWidth((i===selected?'> ':'  ')+tool.key.toUpperCase()+'  '+tool.name.padEnd(17)+tool.about+(note?' · '+note:''),width);
    lines.push(i===selected?color(row,'30;103'):usable(tool,folder,open)?row:color(row,'90'));
  });
  lines.push('',...(folder?[]:['For the Issues console: npm start -- <project-folder>','']),fitWidth('↑/↓ move   Enter open   I/D/C/R open directly   q quit',width));
  return lines;
}

async function openNow(folder){
  const found=await Promise.all(TOOLS.map(tool=>Promise.resolve(tool.single?isOpen(tool.single):tool.key==='i'&&folder&&openFor(folder)).catch(()=>false)));
  return TOOLS.filter((_,i)=>found[i]).map(tool=>tool.key);
}

function main(){
  const {stdin,stdout}=process,args=process.argv.slice(2),folder=args[0]&&resolve(args[0].replace(/^~(?=$|\/)/,homedir()));
  if(!stdin.isTTY||!stdout.isTTY){console.error('Interactive terminal required.');process.exit(2);}
  requireMigrated();
  const art=readFileSync(new URL('../assets/branch-valet.txt',import.meta.url),'utf8').trimEnd();
  let selected=folder?0:1,open=[],done=false,timer;
  const clear=()=>stdout.write('\x1b[2J\x1b[H');
  function draw(){
    if(done)return;
    const width=stdout.columns||80;
    clear();stdout.write(menuLines({folder,selected,open,width,art:(stdout.rows||24)>=18&&width>=60?art:''}).join('\n'));
  }
  function leave(){done=true;clearTimeout(timer);stdin.off('data',onKey);stdout.off('resize',draw);stdin.setRawMode(false);stdin.pause();clear();}
  function launch(tool){
    leave();
    const child=spawn(process.execPath,[fileURLToPath(new URL(tool.script,import.meta.url)),...argsFor(tool,args)],{stdio:'inherit'});
    // Ctrl+C reaches the tool by itself, and it decides what to do with it.
    process.on('SIGINT',()=>{});
    for(const signal of ['SIGTERM','SIGHUP'])process.on(signal,()=>child.kill(signal));
    child.on('error',error=>{console.error(error.message);process.exitCode=1;});
    child.on('exit',(code,signal)=>process.exit(signal?1:code??1));
  }
  // Keys pressed fast can arrive together.
  function onKey(text){
    for(const key of text.match(/\x1b\[[A-Z]|./gs)||[]){
      const next=press(key,selected,folder,open);
      selected=next.selected;
      if(next.quit){leave();process.exit(0);}
      if(next.open)return launch(TOOLS[selected]);
    }
    draw();
  }
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.on('data',onKey);stdout.on('resize',draw);
  draw();
  // Again and again, because a tool can open or close in another terminal.
  async function look(){
    const found=await openNow(folder);
    if(done)return;
    if(found.join()!==open.join()){open=found;draw();}
    timer=setTimeout(look,2000);
  }
  void look();
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main();

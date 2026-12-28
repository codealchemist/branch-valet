// The start menu of branch-valet: chooses what to open in this terminal. Nothing starts
// before that, not even Auto Send. Each tool can also be opened directly, see commands.mjs.
import {readFileSync} from 'node:fs';
import wrapAnsi from 'wrap-ansi';
import {color,fitWidth} from './dashboard.mjs';
import {openFor} from './open-consoles.mjs';
import {isOpen} from './open-tools.mjs';
import {VERSION} from './updates.mjs';

export const TOOLS=[
  {key:'i',name:'Issues console',about:'plan, assign, review and push',script:'dispatcher.mjs',project:true},
  {key:'d',name:'Dashboard',about:'what is happening now, read-only',script:'live-dashboard.mjs',single:'dashboard'},
  {key:'c',name:'Duet connector',about:'follow and direct from Claude Duet',script:'duet.mjs',single:'duet'},
  {key:'r',name:'Release check',about:'add it to a project on GitHub',script:'install-check.mjs',project:true}
];
// The dashboard and the connector open once. A second Issues console asks first, because the
// one that is open can belong to other work.
// repo is the GitHub repository of the current folder, or '' without one.
export const usable=(tool,repo,open=[])=>tool.single?!open.includes(tool.key):tool.key!=='i'||Boolean(repo);

// Returns the new selection, and open or quit when the key asks for that.
export function press(key,selected,repo,open=[]){
  if(['q','\x03'].includes(key))return {selected,quit:true};
  if(['\x1b[A','k'].includes(key))return {selected:(selected+TOOLS.length-1)%TOOLS.length};
  if(['\x1b[B','j'].includes(key))return {selected:(selected+1)%TOOLS.length};
  const direct=TOOLS.findIndex(tool=>tool.key===key.toLowerCase()),at=direct<0?selected:direct;
  return {selected:at,open:(direct>=0||['\r','\n','\x1b[C'].includes(key))&&usable(TOOLS[at],repo,open)};
}

export function menuLines({repo='',problem='',selected,open=[],width=80,art=''}){
  const lines=[...(art?[...art.split('\n').map(line=>color(line,'36')),'']:[]),'BranchValet'+(repo?' · '+repo:''),''];
  TOOLS.forEach((tool,i)=>{
    const note=open.includes(tool.key)?'already open':!usable(tool,repo)?'needs a GitHub repository':'';
    const row=fitWidth((i===selected?'> ':'  ')+tool.key.toUpperCase()+'  '+tool.name.padEnd(17)+tool.about+(note?' · '+note:''),width);
    lines.push(i===selected?color(row,'30;103'):usable(tool,repo,open)?row:color(row,'90'));
  });
  lines.push('',...(problem?[...wrapAnsi(problem,Math.max(20,width-1),{hard:true}).split('\n'),'']:[]),fitWidth('↑/↓ move   Enter open   I/D/C/R open directly   q quit',width));
  return lines;
}

async function openNow(folder){
  const found=await Promise.all(TOOLS.map(tool=>Promise.resolve(tool.single?isOpen(tool.single):tool.key==='i'&&folder&&openFor(folder)).catch(()=>false)));
  return TOOLS.filter((_,i)=>found[i]).map(tool=>tool.key);
}

// Resolves to the chosen tool, or to nothing after q.
export function chooseTool({root,repo='',problem}){
  const {stdin,stdout}=process;
  const art=readFileSync(new URL('../assets/branch-valet.txt',import.meta.url),'utf8').trimEnd();
  let selected=repo?0:1,open=[],done=false,timer;
  const clear=()=>stdout.write('\x1b[2J\x1b[H');
  function draw(){
    if(done)return;
    const width=stdout.columns||80;
    clear();stdout.write(menuLines({repo,problem:problem?.text,selected,open,width,art:(stdout.rows||24)>=18&&width>=60?art:''}).join('\n'));
  }
  return new Promise(resolve=>{
    function leave(tool){done=true;clearTimeout(timer);stdin.off('data',onKey);stdout.off('resize',draw);stdin.setRawMode(false);stdin.pause();clear();resolve(tool);}
    // Keys pressed fast can arrive together.
    function onKey(text){
      for(const key of text.match(/\x1b\[[A-Z]|./gs)||[]){
        const next=press(key,selected,repo,open);
        selected=next.selected;
        if(next.quit)return leave();
        if(next.open)return leave(TOOLS[selected]);
      }
      draw();
    }
    // Again and again, because a tool can open or close in another terminal.
    async function look(){
      const found=await openNow(root);
      if(done)return;
      if(found.join()!==open.join()){open=found;draw();}
      timer=setTimeout(look,2000);
    }
    stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',onKey);stdout.on('resize',draw);
    draw();void look();
  });
}

// A new version, before the menu. Resolves to update, later or quit.
export function updateLines({version,summary,url,current},selected,width=80){
  const row=(text,on)=>on?color(fitWidth('> '+text,width),'30;103'):fitWidth('  '+text,width);
  return ['BranchValet','',fitWidth('  New version available: '+version+' (you have '+current+')',width),...(summary?wrapAnsi(summary,Math.max(20,width-3)).split('\n').map(line=>'  '+line):[]),fitWidth('  Changelog: '+url,width),'',
    row('Update now',selected===0),row('Later',selected===1),'',fitWidth('↑/↓ move   Enter choose   q quit',width)];
}
export function offerUpdate(found){
  const {stdin,stdout}=process;let selected=0;
  const draw=()=>stdout.write('\x1b[2J\x1b[H'+updateLines({...found,current:VERSION},selected,stdout.columns||80).join('\n'));
  return new Promise(resolve=>{
    const leave=answer=>{stdin.off('data',onKey);stdout.off('resize',draw);stdin.setRawMode(false);stdin.pause();stdout.write('\x1b[2J\x1b[H');resolve(answer);};
    function onKey(text){
      for(const key of text.match(/\x1b\[[A-Z]|./gs)||[]){
        if(['q','\x03'].includes(key))return leave('quit');
        if(key==='\x1b')return leave('later');
        if(['\x1b[A','\x1b[B','j','k'].includes(key))selected=1-selected;
        else if(['\r','\n'].includes(key))return leave(selected?'later':'update');
      }
      draw();
    }
    stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',onKey);stdout.on('resize',draw);
    draw();
  });
}

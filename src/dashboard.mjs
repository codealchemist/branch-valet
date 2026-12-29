import stringWidth from 'string-width';
import {stripVTControlCharacters} from 'node:util';
import {wheelMode} from './wheel.mjs';
const spinnerFrames='⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const frameMs=150;
export const loadingFrame=()=>spinnerFrames[Math.floor(Date.now()/frameMs)%spinnerFrames.length];

// Share one pending frame across input, progress, and timer-driven repaints.
export function loadingAnimation(repaint){
 let timer;
 return running=>{
  if(!running){clearTimeout(timer);timer=undefined;return;}
  if(!timer)timer=setTimeout(()=>{timer=undefined;repaint();},frameMs);
 };
}

export function containerLabel(state) {
  if (!state) return 'CHECKING';
  if (state.operation) return state.operation.toUpperCase();
  const parts = [state.agent, state.proxy];
  let result = 'STOPPED';
  if (parts.includes('unknown')) result = 'UNKNOWN';
  else if (parts.every(x => x === 'running')) result = 'RUNNING';
  else if (parts.includes('running')) result = 'PARTIAL';
  else if (parts.every(x => x === 'missing')) result = 'MISSING';
  return result + (state.outdated ? ' · OUTDATED' : '');
}

export function workState(labels, providers, requested) {
  const routes = labels.filter(x => x.startsWith('agent:'));
  const agent = requested || routes[0];
  const statuses = labels.filter(x => x.startsWith('status:'));
  const resume = statuses.includes('status:in-progress');
  const blocked = (state, reason) => ({state, reason, agent, resume});
  if (statuses.length > 1) return blocked('conflict','Resolve conflicting status labels first.');
  if (statuses.includes('status:in-review')) return blocked('review',labels.includes('review:complete') ? 'Reviewed. Merge it on GitHub, or press v to review again.' : 'In review. Press v for an independent review.');
  if (statuses.includes('status:done')) return blocked('done','Issue is marked done.');
  if (!resume && !statuses.includes('status:ready')) return blocked('not ready','Add status:ready to enable work.');
  if (routes.length > 1) return blocked('conflict','Choose exactly one agent label.');
  if (routes.length && !providers.includes(routes[0])) return blocked('external','Handled externally by '+routes[0]+'.');
  if (resume && (!routes.length || routes[0] !== agent)) return blocked('unassigned','Resume requires the original assigned provider.');
  if (agent && !providers.includes(agent)) return blocked('unavailable','Provider is not configured.');
  return {state:resume?'interrupted':agent?'queued':'unassigned',agent,resume};
}

// Preserve whole ANSI-styled buttons and keep the selected button in view.
export function fitButtons(buttons, index, width, measure) {
  let first = Math.min(index, buttons.length - 1), last = first + 1;
  if (first < 0) return '';
  const line = (a,b) => buttons.slice(a,b).join(' ');
  while (first > 0 && measure(line(first-1,last)) <= width) first--;
  while (last < buttons.length && measure(line(first,last+1)) <= width) last++;
  return line(first,last);
}

// Wrap whole buttons onto extra rows so no action is hidden.
export function wrapButtons(buttons,width,measure){
  const lines=[];
  for(const button of buttons){
    if(lines.length&&measure(lines.at(-1)+' '+button)<=width)lines[lines.length-1]+=' '+button;
    else lines.push(button);
  }
  return lines;
}

const useColor=process.stdout.isTTY&&process.env.NO_COLOR===undefined&&process.env.TERM!=="dumb";


export function color(text,code){return useColor?"\x1b["+code+"m"+text+"\x1b[0m":text;}

// Terminal cells of a text. string-width counts ▶, the mark of a running step, as an emoji
// two cells wide, but terminals draw it in one.
export const cellWidth=text=>stringWidth(text.replaceAll("▶",">"));

// Cuts a line to width terminal cells, counting wide characters. A cut line
// loses its styling and ends with the marker.
export function fitWidth(line,width,marker="…"){
 if(cellWidth(line)<=width)return line;
 const room=width-cellWidth(marker);
 let clipped="",cells=0;
 for(const char of stripVTControlCharacters(line)){
  const size=cellWidth(char);
  if(cells+size>room)break;
  clipped+=char;cells+=size;
 }
 return clipped+marker;
}

// A row of exactly width cells, so its color reaches the edge and nothing cuts it later.
export function fillWidth(line,width){
 const text=fitWidth(line,width);
 return text+" ".repeat(Math.max(0,width-cellWidth(text)));
}

// Every action when the terminal is tall enough, else one scrolling row for each group.
// groups: {buttons, index}, where index is the button that has to stay in view.
export function actionLines(groups,width,height,measure){
  const wrapped=groups.flatMap(({buttons})=>wrapButtons(buttons,width,measure));
  return wrapped.length<=Math.max(groups.length,Math.floor(height/4))?wrapped:groups.map(({buttons,index})=>fitButtons(buttons,index,width,measure));
}

// The keys under the menu of a list, the same in every view. views: how many there are. The first line of the
// screen has the numbers of the views, so the menus never repeat them as buttons.
export const listHelp=(item,{views=true,submenu=false}={})=>'↑↓ '+item+'   Tab rows   ←→ move   Enter select   '+(submenu?'':'z read   ')+'PgUp/PgDn scroll'+(views&&!submenu?'   '+(views===4?'1 2 3 4':'1 2 3')+' views':'')+(submenu?'   Esc back':'');

// The keys while the arrows scroll a pane. close says how to leave it.
export const scrollHelp=close=>'↑↓ scroll   Space/PgDn PgUp page   Home/End   ←→ move   Enter select   '+close;

// The row of the agents, the same in every view that has one: the name, the state of its
// containers and whether it still has to sign in.
export const agentLabel=(name,state,auth)=>name+' · '+containerLabel(state)+(auth===false?' · sign in':'');
export function agentRow(items,{index=-1,width,measure,blender='',plain=false}){
  const labels=[...items.map((item,i)=>plain?item.label:menuButton(item,i===index,true)),...(blender?[plain?'Blender · '+blender:color('Blender · '+blender,'97;45')]:[])];
  if(!plain&&measure(labels.join(' '))<=width)return [labels.join(' ')];
  return wrapButtons(plain?labels:labels.map(text=>stripVTControlCharacters(text).trim().replaceAll(' · ',' ')),width,measure);
}

// What the menu of an agent offers, in two rows and the same in every view. name is the
// agent as people read it, state its containers, auth true, false or null while nobody knows,
// changing: they are starting or stopping, working: it has work, output: there is something to
// read. run(action) does it: start, stop, restart, details, shell, activity or setup.
export function agentMenu(name,{state,auth=null,changing=false,working=false,output=false},run){
  const up=state?.agent==='running',some=up||state?.proxy==='running',all=up&&state.proxy==='running';
  const moves=name+"'s containers are changing.",off='The containers of '+name+' are not running.';
  const item=(shortcut,label,action,reason='')=>({shortcut,label,disabled:Boolean(reason),reason,action:()=>run(action)});
  const stops=changing?moves:!some?off:working?name+' is working. Stop its work or wait until it ends.':'';
  return [
    [item('1','Start containers','start',changing?moves:all?'The containers of '+name+' are already running.':''),
      item('2','Stop containers','stop',stops),item('r','Restart containers','restart',stops),item('3','Details','details')],
    [item('4','Open shell','shell',up?'':off),item('5','Agent activity','activity',output?'':name+' has no output to show yet.'),
      item('6',!up||auth===null||auth===undefined?'Sign in':auth?'Signed in':'Sign in required','setup',changing?moves:!up?off:auth?name+' is already signed in.':'')]
  ];
}
// The first button of the next row, or of the previous one, for menus with one index over all rows.
export function nextRow(rows,index,step){
  const starts=[];let from=0;
  for(const row of rows){starts.push(from);from+=row.length;}
  return starts[(starts.findLastIndex(start=>start<=index)+step+rows.length)%rows.length];
}
// The question before the containers of an agent stop.
export const powerQuestion=(name,action)=>action[0].toUpperCase()+action.slice(1)+' the containers of '+name+'? All projects on this computer share them.';

// Restore the footer palette after each individually styled button.
export function footerRow(line,width,bottom=false){
 if(!useColor)return line;
 const palette=bottom?"\x1b[38;5;214;48;5;233m":"\x1b[38;5;255;48;5;236m";
 line=fitWidth(line,width,"");
 return palette+line.replaceAll("\x1b[0m","\x1b[0m"+palette)+" ".repeat(width-cellWidth(line))+"\x1b[0m";
}

export function menuButton(item,selected,rowIsSetup=false){
 const text=(item.shortcut?"["+(item.shortcut===" "?"Space":item.shortcut)+"] ":"")+item.label;
 if(rowIsSetup)return color((selected?"‹ ":"  ")+text+(selected?" ›":"  "),item.ready?"35;107":"97;45");
 if(item.disabled)return color(selected?"‹ "+text+" ›":"  "+text+"  ",selected?"30;47":"38;5;250");
 if(item.editLaunch)return selected?color("‹ "+text+" ›","30;105"):color("  "+text+"  ","97;45");
 if(selected&&item.active)return color("‹ "+text+" ›","1;97;105");
 if(selected)return color("‹ "+text+" ›","30;103");
 if(item.active)return color("  "+text+"  ","30;105");
 return "  "+text+"  ";
}


export function menuDivider(width,parents){
 const path=parents.join(" › ");
 if(!path)return color("─".repeat(width),"38;5;250");
 const label=path.length<=width?path:("…"+path.slice(1-width)).slice(0,width);
 const caption=("─ "+label+" ").length<=width?"─ "+label+" ":label;
 return color(caption.padEnd(width,"─"),"1;36");
}

// Repaint only the terminal rows that changed since the previous frame, so
// polling and animation never clear the whole screen. Call reset() after
// another program used the terminal.
export function screen(write=text=>process.stdout.write(text)){
 let last=[],size="",wheel=false;
 return {
  // Turn it off before another program uses the terminal and on exit.
  wheel(on){if(Boolean(on)!==wheel){wheel=Boolean(on);write(wheelMode(wheel));}},
  paint(frame,width,height){
   const lines=frame.split("\n"),key=width+"x"+height;
   let out="";
   if(key!==size){size=key;last=[];out="\x1b[?25l\x1b[H\x1b[2J";}
   for(let i=0;i<Math.max(lines.length,last.length);i++){
    const line=lines[i]??"";
    // Clearing only a row that gets shorter keeps animated rows from flickering.
    if(line!==last[i])out+="\x1b["+(i+1)+";1H"+(cellWidth(line)<cellWidth(last[i]??"")?"\x1b[2K":"")+line+"\x1b[0m";
   }
   last=lines;
   if(out)write(out);
   return out.length;
  },
  reset(){last=[];size="";}
 };
}

// The agents as every view shows them: one line in the menu, and the list that a opens.
// An agent here is {id, name, github, state, auth, held, working, tasks, until, usage}. state
// is that of its containers, auth true, false or null while nobody knows, held whether its
// container keeps unsaved work of another repository, tasks what it works on, until the end
// of its usage limit and usage its last reading. models says which ones it works with, see
// modelLines(), and lists whether its tool can say which ones the account offers.
import {stripVTControlCharacters} from 'node:util';
import {cellWidth,color,fillWidth,fitWidth,loadingFrame,menuButton} from './dashboard.mjs';
import {windowName} from './usage-estimates.mjs';
import {lastReading} from './usage.mjs';

const RED='31',YELLOW='33',GREEN='32',GRAY='90';
const clock=(time,now)=>new Date(time).toLocaleString([],{...(time-now<864e5?{}:{weekday:'short'}),hour:'2-digit',minute:'2-digit',hour12:false});

// The first that applies wins. Each state has its own symbol, so that it can be read without
// color. The dashboard uses the same ones. help says what to do about it.
export function agentMark({name,github,state,auth,held,working,until},now=Date.now()){
  const is=(symbol,tone,text,help='')=>({symbol,tone,text,help,urgent:symbol==='▲'});
  if(state?.operation)return is(loadingFrame(),GREEN,state.operation);
  const up=state?.agent==='running',part=up!==(state?.proxy==='running');
  if(!github&&state){
    if(state.agent==='unknown')return is('▲',RED,'no answer','Docker does not answer. Start Docker, then press r in the list.');
    if(held&&state.other)return is('▲',RED,'not yours','Its container has unsaved work of '+state.other+'. Open it, then 1 to decide.');
    if(part)return is('▲',RED,'half running','Only a part of its containers runs. Open it, then r to restart them.');
    if(up&&auth===false)return is('▲',RED,'sign in','It is not signed in. Open it, then 6.');
    if(up&&state.outdated)return is('▲',RED,'outdated','Its container has an old image. Open it, then r to restart it.');
  }
  if(until>now)return is('◔',YELLOW,'limit','It reached its usage limit and can go on at '+clock(until,now)+'.');
  if(working)return is(loadingFrame(),GREEN,'working');
  if(github)return is('●',GREEN,'on GitHub',name+' works on GitHub and has no containers here.');
  if(!state)return is('○',GRAY,'checking');
  return up?is('●',GREEN,'free'):is('○',GRAY,'stopped','Work starts its containers by itself.');
}

// What is left in each window, without those that started again after the reading.
export const windowsLeft=(usage,now=Date.now())=>(usage?.windows||[]).filter(item=>Date.parse(item.resetsAt)>now&&Number.isFinite(item.availablePercent));
export const percentLeft=(usage,now)=>{const all=windowsLeft(usage,now).map(item=>item.availablePercent);return all.length?Math.min(...all):undefined;};
const percent=value=>(value>0&&value<1?'<1':Math.round(value))+'%';
const level=value=>value<=5?RED:value<=20?YELLOW:'';

// A frame asks for it several times, and it only changes every few minutes.
const readings=new Map();
export function readingOf(id,now=Date.now()){
  const old=readings.get(id);
  if(old&&Math.abs(now-old.at)<5000)return old.usage;
  let usage;try{usage=lastReading(id);}catch{}
  readings.set(id,{at:now,usage});return usage;
}

const tint=(text,tone)=>tone?color(text,tone):text;
// The agents in one line of the menu. button opens the list, and is left out while another
// menu is open. Without room, the percentages go first, all of them. Then Blender, and
// then the agents that need nothing, and the line says how many there are.
export function agentsLine(agents,{width,button,selected=false,blender='',now=Date.now()}){
  const all=agents.map(agent=>({...agent,mark:agentMark(agent,now),left:percentLeft(agent.usage,now)}));
  const line=(list,percents,end=blender?'   Blender · '+blender:'')=>{
    const label=button?'Agents'+(percents?' (% left)':''):'';
    return (button?menuButton({...button,label},selected):'  Agents'+(percents?' (% left)':'')+'  ')+
      list.map(({name,mark,left})=>' '+tint(mark.symbol,mark.tone)+' '+name+(percents&&left!==undefined?' '+tint(percent(left),level(left)):'')).join('  ')+
      (list.length<all.length?'  +'+(all.length-list.length)+' more':'')+end;
  };
  const fits=text=>cellWidth(stripVTControlCharacters(text))<=width;
  if(all.some(item=>item.left!==undefined)&&fits(line(all,true)))return line(all,true);
  if(fits(line(all,false)))return line(all,false);
  const ranked=[...all].sort((a,b)=>b.mark.urgent-a.mark.urgent);
  for(let most=all.length;most>0;most--){const text=line(most===all.length?all:ranked.slice(0,most),false,'');if(fits(text))return text;}
  return fitWidth(line(ranked.slice(0,1),false,''),width);
}

// The list, one row for each agent, and more about the one under the cursor.
export function agentsLines(agents,at,width,now=Date.now()){
  if(!agents.length)return ['No agents are chosen. Run branch-valet setup.'];
  const wide=Math.max(9,...agents.map(({name})=>cellWidth(name)+2)),lines=[];
  agents.forEach((agent,i)=>{
    const mark=agentMark(agent,now),left=percentLeft(agent.usage,now),on=i===at;
    const head=(on?'>':' ')+(i<9?String(i+1):' ')+' ',name=' '+agent.name.padEnd(wide),state=mark.text.padEnd(14),usage=(left===undefined?'not reported':percent(left)+' left').padStart(13);
    const room=width-cellWidth(head+mark.symbol+name+state+usage)-1;
    const task=room>=8?fitWidth(agent.tasks?.length?agent.tasks[0]+(agent.tasks.length>1?' +'+(agent.tasks.length-1):''):'',room):'';
    const rest=task+' '.repeat(Math.max(0,room-cellWidth(task)))+usage;
    lines.push(on?color(fillWidth(head+mark.symbol+name+state+rest,width),'30;103'):fitWidth(head+mark.symbol+name+state+rest,width)===head+mark.symbol+name+state+rest?
      head+tint(mark.symbol,mark.tone)+name+tint(state,mark.urgent?mark.tone:'')+tint(rest,left===undefined?GRAY:level(left)):fitWidth(head+mark.symbol+name+state+rest,width));
  });
  const agent=agents[Math.min(at,agents.length-1)],mark=agentMark(agent,now);
  lines.push('',color(agent.name,'1;36'));
  if(mark.help)lines.push(tint(mark.help,mark.urgent||mark.symbol==='◔'?mark.tone:''));
  for(const task of agent.tasks||[])lines.push('Works on '+task);
  const windows=windowsLeft(agent.usage,now);
  if(agent.usage?.plan)lines.push('Plan    '+agent.usage.plan);
  for(const item of windows)lines.push(windowName(item.period||item.minutes).replace(/ hours$/,' h').padEnd(8)+(percent(item.availablePercent)+' left').padEnd(11)+'until '+clock(Date.parse(item.resetsAt),now));
  if(windows.length)lines.push(color('Read at '+clock(Date.parse(agent.usage.readAt),now),GRAY));
  else lines.push(color(agent.usage?'Its usage started again and was not read yet.':'It did not report its usage.',GRAY));
  if(agent.models){
    lines.push('');
    const {levels,notes,offer,readAt}=agent.models;
    for(const text of notes)lines.push(tint(text,YELLOW));
    lines.push(...levels);
    lines.push(color(offer.length?'Your account offers, read at '+clock(Date.parse(readAt),now)+':':agent.lists?'The models of your account were not read yet. Open it, then 7.':'Its tool cannot list the models of your account.',GRAY),...offer.map(text=>'  '+text));
  }
  return lines;
}

// The menu under the list. view is {at, full}.
export const agentsHelp=(agents,view)=>'↑↓ agent   1-'+Math.min(9,Math.max(1,agents.length))+' or Enter open   a '+(view.full?'close':'full screen')+'   Esc back';
// The same line while the menu of one agent is open over the list, where the arrows do nothing.
export const AGENT_HELP='Tab rows   ←→ move   Enter select   PgUp/PgDn scroll   Esc back';
export const AGENTS_HINT='branch-valet setup changes which agents you use.';
export function agentsMenu(agents,view,{open,full}){
  const agent=agents[view.at=Math.max(0,Math.min(view.at,agents.length-1))];
  return [{shortcut:'Enter',label:agent?'Open '+agent.name:'Open',disabled:!agent||Boolean(agent.github),reason:agent?.github?agent.name+' works on GitHub and has no containers here.':'',action:()=>open(agent.id)},
    {shortcut:'a',label:view.full?'Close':'Full screen',action:full}];
}
// The keys that only the list has. a opens it, gives it the whole screen, then closes it.
// Returns true when it used the key.
export function agentsKey(view,k,agents,{open,close}){
  const step={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[k];
  if(k==='a'){if(view.full)close();else view.full=true;return true;}
  if(step){view.at=Math.max(0,Math.min(agents.length-1,view.at+step));return true;}
  if(!/^[1-9]$/.test(k))return false;
  const agent=agents[k-1];
  if(agent){view.at=k-1;if(!agent.github)open(agent.id);}
  return true;
}

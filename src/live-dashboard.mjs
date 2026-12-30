#!/usr/bin/env node
// branch-valet dashboard: what happens now in every project on this computer, on one screen
// that keeps itself up to date. It shows and never acts, so it can stay open beside the
// Issues console. dashboard-data.mjs reads what it shows.
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {screen} from './dashboard.mjs';
import {gather,readComputer} from './dashboard-data.mjs';
import {requireMigrated} from './migrate.mjs';
import {clean,providerName} from './pr-model.mjs';
import {openOnce} from './open-tools.mjs';
import {bar,box,cell,cells,choose,rule,wrap} from './panels.mjs';
import {agentMark} from './agents-view.mjs';
import {windowName} from './usage-estimates.mjs';

const SECOND=1000,MINUTE=60*SECOND,DAY=24*60*MINUTE;
const RED='1;31',YELLOW='33',BRIGHT='1;93',TITLE='1;36',DIM='90',GREEN='32',CYAN='36',BOLD='1';
const clock=(at,seconds)=>new Date(at).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',...(seconds?{second:'2-digit'}:{}),hourCycle:'h23'});
// "14:02" today, "Mon 09:00" this week and "Dec 20 09:00" otherwise.
function when(at,now){
  if(new Date(at).toDateString()===new Date(now).toDateString())return clock(at);
  const near=Math.abs(at-now)<6*DAY;
  return new Date(at).toLocaleDateString('en-US',near?{weekday:'short'}:{month:'short',day:'numeric'})+' '+clock(at);
}
// The same without the time, for a day that is not today.
const day=(at,now)=>when(at,now).replace(/ \d\d:\d\d$/,'');
const minutes=ms=>{const all=Math.max(0,Math.floor(ms/MINUTE));return all<120?all+' min':Math.floor(all/60)+' h '+all%60+' min';};
const plural=(n,word)=>n+' '+word+(n===1?'':'s');
const oneLine=text=>clean(String(text??'')).replace(/\s+/g,' ').trim();
const shortName=repo=>repo?.split('/')[1]||'';

const shown=repo=>shortName(repo)+' ';
const GAP='   ',ALERT='▲ ',WORKS='● ',WAITS='○ ',YOURS='▸ ';
const bad=text=>[[[ALERT+text,RED]]];

// What the consoles are doing, as pieces of one row.
function consoleState(data,many){
  const {now,consoles}=data,[first]=consoles;
  const name=item=>item.console==='prs'?'PR Dispatcher':'Issues console';
  const lost=item=>item.open&&item.githubReadAt&&now-item.githubReadAt>5*MINUTE;
  if(data.errors.includes('status'))return [[ALERT+'The state of the consoles could not be read',RED]];
  if(!first)return [[WAITS+'No Issues console has been opened yet',YELLOW]];
  if(!many){
    if(!first.open)return [[WAITS+name(first)+' closed',YELLOW],[' · PRs and waiting items as of '+when(first.heard,now),YELLOW]];
    return [...(lost(first)?[[ALERT+'GitHub not read since '+when(first.githubReadAt,now)+GAP,RED]]:[]),[WORKS,GREEN],[name(first)+' open'],
      ...(first.console!=='issues'?[]:first.paused?[[GAP+ALERT+'PAUSED',YELLOW]]:[[GAP+(first.autoSend?WORKS:WAITS),first.autoSend?GREEN:DIM],['Auto Send '+(first.autoSend?'on':'off')]]),
      ...(first.githubReadAt&&!lost(first)?[[GAP+'GitHub read '+when(first.githubReadAt,now),DIM]]:[])];
  }
  const open=consoles.filter(item=>item.open),old=open.filter(lost);
  if(old.length)return [[ALERT+'GitHub not read since '+when(old[0].githubReadAt,now)+' in '+old.map(item=>shortName(item.repo)).join(', '),RED]];
  if(!open.length)return [[WAITS+'No Issues console is open · PRs and waiting items as of '+when(Math.max(...consoles.map(item=>item.heard)),now),YELLOW]];
  return [[WORKS,GREEN],['Issues console open: '+open.map(item=>shortName(item.repo)+' ('+(item.paused?'PAUSED':'Auto Send '+(item.autoSend?'on':'off'))+')').join(', ')],
    ...(open.length<consoles.length?[[' · '+(consoles.length-open.length)+' closed',DIM]]:[])];
}

// Each part of the screen is {id, title, tone, edge, right, items}. An item is a list of
// rows that stay together, made for this width. What you need to act on comes first in a
// row, and a title or another detail is what gets cut.
function waitingBlock(data,many,width){
  const {waiting,titleOf}=data,block={id:'waiting',title:'WAITING ON YOU',tone:TITLE};
  if(data.errors.includes('status'))return {...block,items:[bad('could not be read')]};
  if(!waiting.length)return {...block,items:[[[[!data.consoles.length||data.consoles.some(item=>item.open)?'Nothing is waiting on you':'Nothing was waiting on you',GREEN]]]]};
  return {...block,tone:BRIGHT,edge:YELLOW,count:true,items:waiting.map(item=>{
    const title=oneLine(titleOf(item)),tone=item.old?DIM:'';
    const text=(many&&item.repo&&item.number?shortName(item.repo)+': ':'')+item.text[0].toUpperCase()+item.text.slice(1);
    const lines=wrap(text,width-2),rows=lines.map((line,i)=>[[i?'  ':YOURS,item.old?DIM:BRIGHT],[line,tone]]);
    // Less than a word or two of a title says nothing.
    if(title&&width-cells(rows.at(-1))>=12)rows.at(-1).push([' · '+title,tone]);
    return rows;
  })};
}

// detail: 2 for everything, 1 without what is only good to know, 0 for problems alone.
function systemBlock({system,now,errors},width,panel,detail=2){
  const block={id:'system',title:'SYSTEM',tone:TITLE};
  if(!system||errors.includes('system'))return {...block,items:[bad('could not be read')]};
  const {computer,docker,causes,dockerCauses,failure,lastHour}=system;
  const share=docker?.containers&&docker.docker?.memoryMiB?Math.round(docker.containers.usedMiB/docker.docker.memoryMiB*100):undefined;
  const found=[...causes,...dockerCauses.map(text=>text+' ('+when(docker.at,now)+')')];
  const pressure={2:'high',4:'critical'}[computer?.pressure];
  const status=found.length?found.flatMap(text=>wrap(text,width-2).map((line,i)=>[[(i?'  ':ALERT)+line,RED]])):[computer?[[WORKS,GREEN],['no problem found']]:[[WAITS+'checking',DIM]]];
  const recent=failure&&now-failure.at<60*MINUTE,late=recent?RED:DIM;
  const what=failure?.number?' · '+(failure.on==='pr'?'PR ':'issue ')+failure.number:'',failed=failure&&when(failure.at,now)+what,often=lastHour>1?' · '+lastHour+' in an hour':'';
  // One that just happened is read whole, or almost.
  const reason=failure&&(recent&&detail>1?wrap(oneLine(failure.text),width-2).slice(0,3):[oneLine(failure.text)]).map(line=>[['  '+line,late]]);
  if(panel){
    const row=(name,value,tone)=>[['  '+name.padEnd(15),tone],[value,tone]];
    return {...block,edge:found.length?RED:undefined,items:[[...status,
      ...(computer?.diskFreeGB===undefined||!detail?[]:[row('Disk',computer.diskFreeGB+' GB free')]),
      ...(pressure?[row('Mac memory',pressure==='high'?'short':'critical',YELLOW)]:[]),
      ...(share===undefined||!detail?[]:[choose(width,...[when,day].map(say=>row('Docker memory',share+'% used ('+say(docker.at,now)+')')))]),
      ...(computer?.load&&computer.cores&&detail>1?[row('Load',computer.load[1]+' for '+computer.cores+' cores')]:[]),
      ...(failure?[choose(width,...[failed+often,failed,day(failure.at,now)+what].map(text=>[[(recent?ALERT:'  ')+'Last failure   '+text,late]])),...(detail?reason:[])]:[])]]};
  }
  const facts=[...(pressure?['memory pressure '+pressure]:[]),...(computer?.diskFreeGB===undefined?[]:['disk '+computer.diskFreeGB+' GB free']),
    ...(share===undefined?[]:['Docker memory '+share+'% used ('+when(docker.at,now)+')']),...(computer?.load&&computer.cores?['load '+computer.load[1]+' for '+computer.cores+' cores']:[])];
  // From the end, whole facts go before one is cut.
  const some=start=>choose(width,...facts.map((_,i)=>[...start,[(start.length?' · ':'  ')+facts.slice(0,facts.length-i).join(' · ')]]),...(start.length?[start]:[]));
  return {...block,items:[[...(found.length?[...status,...(facts.length?[some([])]:[])]:[some(status[0])]),
    ...(!failure?[]:recent&&detail>1?[[[ALERT+'Last failure '+failed+often,late]],...reason]:[[[(recent?ALERT:'  ')+'Last failure '+failed+often+' · '+oneLine(failure.text),late]]])]]};
}

function runningBlock({running,now,titleOf,errors},many,width,panel){
  const block={id:'running',title:'RUNNING',tone:TITLE};
  if(errors.includes('jobs'))return {...block,items:[bad('could not be read')]};
  if(!running.length)return {...block,items:[[[['No agent is working',DIM]]]]};
  const alerted=({turn})=>turn?.activity==='stuck'||['long','overdue'].includes(turn?.stage);
  const nameOf=item=>(many&&item.repo?shown(item.repo):'')+(item.number?(item.on==='pr'?'PR ':'issue ')+item.number:'');
  const wide=Math.max(...running.map(item=>nameOf(item).length));
  // Work that needs a look first, so that it stays when there is no room for all.
  return {...block,count:true,items:[...running].sort((a,b)=>alerted(b)-alerted(a)).map(item=>{
    const {turn}=item,alert=alerted(item),tone=alert?YELLOW:item.inLine?DIM:'';
    const start=[[alert?ALERT:item.inLine?WAITS:WORKS,tone||GREEN],[(item.agent?providerName(item.agent):'Host').padEnd(8)+nameOf(item).padEnd(wide)+(wide?'  ':''),tone]];
    const title=oneLine(titleOf(item)),step=oneLine(item.step);
    if(item.inLine)return [choose(width,...['In line: '+item.inLine+(title?' · '+title:''),'In line: '+item.inLine,'Waits: '+item.inLine].map(text=>[...start,[text,tone]]))];
    const active=turn?.activeMinutes,age=active!==undefined?active+' min':item.started?minutes(now-item.started):'',normal=active!==undefined?', normal '+turn.normalMinutes:'';
    const warning=!alert?'':turn.activity==='stuck'?'no progress for '+turn.minutesSinceActivity+' min':'longer than normal';
    const say=(...parts)=>[...start,[parts.filter(Boolean).join(' · '),tone]];
    const withBar=panel&&active!==undefined&&turn.normalMinutes>0;
    // The title takes what is left. Without room, the warning goes before the step.
    const versions=withBar?[say(step,warning),say(warning,step)]:[say(step,age+normal,warning),say(step,age,warning),say(warning,step)];
    const row=choose(width,...versions);
    if(title&&width-cells(row)>=12)row.push([' · '+title,tone]);
    return withBar?[row,[['  '],...bar(active/turn.normalMinutes,20,alert?YELLOW:CYAN),[' '+age+normal,alert?YELLOW:DIM]]]:[row];
  })};
}

// Whole percents, as the apps of the agents show them.
const left=percent=>(percent>0&&percent<1?'<1':Math.round(percent))+'% left';
const level=percent=>percent<=5?RED:percent<=20?YELLOW:'';
// The state of an agent, with the same symbols as in the consoles. Work is read from this
// computer. The containers are known only from a console, so they are dim after it closed.
function agentState({agent,github,seen,limitUntil},{running,now}){
  const working=running.some(job=>job.agent===agent&&!job.inLine);
  const mark=agentMark({name:providerName(agent),github,state:seen?.state,auth:seen?.auth,held:Boolean(seen?.state.other),working,until:limitUntil},now);
  if(!seen&&!github&&!working&&mark.symbol!=='◔')return {symbol:'○',tone:DIM,text:'',urgent:false};
  if(mark.symbol==='◔')return {...mark,text:'limit until '+when(limitUntil,now)};
  return seen&&!seen.open&&!working?{...mark,tone:DIM,text:mark.text+' at '+when(seen.at,now),urgent:false}:mark;
}
function agentsBlock(data,width,panel){
  const {agents,now,errors}=data,block={id:'agents',title:'AGENTS',tone:TITLE};
  if(errors.includes('usage'))return {...block,items:[bad('could not be read')]};
  const read=agents.filter(item=>item.windows?.length).map(({agent,readAt})=>({name:providerName(agent),at:when(Date.parse(readAt),now)}));
  const right=panel||!read.length?'':read.every(({at})=>at===read[0].at)?'read '+read[0].at:'read '+read.map(({name,at})=>name+' '+at).join(', ');
  const items=agents.map(item=>{
    const {agent,windows,readAt}=item,state=agentState(item,data),say=state.text?[[state.text,state.tone]]:[];
    const head=[[state.symbol+' ',state.tone],[providerName(agent).padEnd(8),BOLD]],join=pieces=>pieces.flatMap((piece,i)=>[...(i?[[' · ',DIM]]:[]),piece]);
    if(!windows?.length)return [choose(width,[...head,...join([...say,['no usage read yet',DIM]])],[...head,...say])];
    const all=windows.map(({minutes:length,period,availablePercent,resetsAt})=>{
      const reset=Date.parse(resetsAt);
      return {label:windowName(period||length).replace(/ hours$/,' h'),percent:availablePercent,until:when(reset,now),passed:reset<=now};
    });
    const amount=(item,size,until=' until ')=>item.passed?choose(width-8,[['reset at '+item.until+', not read yet',DIM]],[['reset, not read yet',DIM]]):
      [...(size?[...bar(item.percent/100,size,level(item.percent)||GREEN),[' ']]:[]),[left(item.percent),level(item.percent)],...(until?[[until+item.until,DIM]]:[])];
    const rowsOf=(size,until)=>all.map(item=>[['  '+(item.label+' ').padEnd(6)],...amount(item,size,until)]);
    if(panel)return [choose(width,[...head,...join([...say,['read '+when(Date.parse(readAt),now),DIM]])],[...head,...say]),
      // The same length for all the bars, so that they can be compared.
      ...([...[12,10,8,6,4,0].map(size=>rowsOf(size)),rowsOf(0,' to ')].find(rows=>rows.every(row=>cells(row)<=width))||rowsOf(0,''))];
    const line=(size,until,text=state.urgent||state.symbol==='◔')=>[...head,...(text?say:[]),...all.flatMap((item,i)=>[[(i||text&&say.length?'  ':'')+item.label+' '],...amount(item,size,until)])];
    return [choose(width,line(10,undefined,true),line(10),line(5),line(0),line(0,' to '),line(0,''))];
  });
  return {...block,right,items};
}

function pullsBlock({pulls,consoles},many,width){
  if(!pulls||!consoles.length)return;
  const tone=consoles.some(item=>item.open)?undefined:DIM;
  // With many, each kind keeps its first numbers and says how many more there are.
  const group=(name,list,color,most)=>list.length?[[' · '],[name+' '+list.slice(0,most).map(pr=>(many?shown(pr.repo):'')+pr.number).join(', ')+(list.length>most?' +'+(list.length-most):''),color]]:[];
  const others=pulls.others&&pulls.others<pulls.total?[[' · '+plural(pulls.others,'other'),DIM]]:[];
  const line=most=>[[pulls.total+' open'],...group('ready',pulls.ready,GREEN,most),...group('conflicts',pulls.conflicts,YELLOW,most),...group('working',pulls.working,CYAN,most),...others].map(([text,own])=>[text,tone||own]);
  const count=(name,list)=>list.length?' · '+name+' '+list.length:'';
  const totals=[[pulls.total+' open'+count('ready:',pulls.ready)+count('conflicts:',pulls.conflicts)+count('working:',pulls.working),tone]];
  return {id:'pulls',title:'PRs',tone:TITLE,items:[[choose(width,line(Infinity),...[12,8,5,3,2,1].map(line),totals)]]};
}
function todayBlock({today,now}){
  if(!today?.updatedAt)return;
  const old=now-today.updatedAt>15*MINUTE;
  return {id:'today',title:'TODAY',tone:TITLE,right:old?'as of '+when(today.updatedAt,now):'',items:[[[[plural(today.merged,'PR')+' merged · '+plural(today.runs,'run')+' finished',old?DIM:'']]]]};
}

const size=(items,most=items.length)=>items.slice(0,most).reduce((sum,rows)=>sum+rows.length,0);
// How many items fit whole in this many rows. At least one, even if it is cut.
function fitting(items,room){
  let most=items.length;
  while(most>1&&size(items,most)>room)most--;
  return most;
}
const headed=(block,most)=>({...block,right:block.count?block.items.length+(most<block.items.length?' · '+(block.items.length-most)+' more':''):block.right});

// The same rows in one box. at: its column in a real terminal, or 0.
function boxed(block,rows,width,at){
  const most=fitting(block.items,rows);
  return box(headed(block,most),block.items.slice(0,most).flat(),width,rows,at);
}

// Two columns of boxes, or nothing when the terminal is too small for them.
function panels(data,many,width,height,place){
  if(width<120)return;
  const right=Math.min(60,Math.floor(width*.375)),wide=width-right-1;
  const agents=agentsBlock(data,right-4,true),waiting=waitingBlock(data,many,wide-4);
  const none=title=>({title,tone:TITLE,items:[[[['no data yet',DIM]]]]}),last=[pullsBlock(data,many,wide-4)||none('PRs'),todayBlock(data)||none('TODAY')];
  let middle=size(agents.items),foot=true,running,system,top;
  for(const detail of [2,1,0]){system=systemBlock(data,right-4,true,detail);top=size(system.items);if(top+middle+7<=height)break;}
  const room=()=>height-4-(foot?3:0)-top-middle;
  const missing=()=>Math.max(0,size(waiting.items)-top)+Math.max(0,size(running.items)-middle);
  // Without room for all: first one row for each job, then no boxes at the bottom.
  for(const step of [()=>{running=runningBlock(data,many,wide-4,true);},()=>{running=runningBlock(data,many,wide-4,false);},()=>{foot=false;}]){step();if(missing()<=room())break;}
  if(room()<0)return;
  for(let spare=Math.min(room(),missing());spare>0;spare--){
    const waits=size(waiting.items)-top,runs=size(running.items)-middle;
    if(waits>0&&(waits>=runs||runs<=0))top++;else middle++;
  }
  const pair=(a,b,rows)=>{
    const sides=[boxed(a,rows,wide,place?1:0),boxed(b,rows,right,place?wide+2:0)];
    return sides[0].map((line,i)=>line+' '+sides[1][i]);
  };
  return [...pair(waiting,system,top),...pair(running,agents,middle),...(foot?pair(...last,1):[])];
}

// For a narrower terminal: what waits for you and the running jobs in the whole width, and
// the system and the usage side by side between them. Under 74 columns those two cannot be
// read side by side.
function stacked(data,many,width,height,place){
  if(width<74||width>=120)return;
  const first=Math.max(37,Math.floor((width-1)*.46)),second=width-1-first,at=place?1:0,inner=width-4;
  const waiting=waitingBlock(data,many,inner),agents=agentsBlock(data,second-4,true),today=todayBlock(data);
  const found=pullsBlock(data,many,inner),note=today&&(today.right?today.right+': ':'today: ')+today.items[0][0].map(([text])=>text).join('');
  const pulls=found?{...found,right:note}:today;
  const middle=size(agents.items),system=[2,1,0].map(detail=>systemBlock(data,first-4,true,detail)).find(({items},i)=>i===2||size(items)<=Math.max(6,middle));
  const both=Math.max(middle,size(system.items));
  // First without the bars, then with three items in each list, then without empty rows and
  // last without the PRs.
  for(const [gap,bars,foot,least] of [[1,true,true],[1,false,true],[1,false,true,3],[0,false,true],[0,false,true,3],[0,false,false,1]]){
    const running=runningBlock(data,many,inner,bars),last=foot&&pulls,lists=[waiting,running];
    const room=height-gap-(both+2)-gap-2-gap-2-(last?gap+3:0),keep=lists.map(({items})=>size(items,least));
    if(keep[0]+keep[1]>room)continue;
    // The rest of the rows goes to the list that lacks more.
    for(let spare=room-keep[0]-keep[1];spare>0;spare--){
      const [a,b]=lists.map(({items},i)=>size(items)-keep[i]);
      if(a<=0&&b<=0)break;
      keep[a>=b?0:1]++;
    }
    const sides=[boxed(system,both,first,at),boxed(agents,both,second,place?first+2:0)];
    const groups=[boxed(waiting,keep[0],width,at),sides[0].map((line,i)=>line+' '+sides[1][i]),boxed(running,keep[1],width,at),...(last?[boxed(last,1,width,at)]:[])];
    return groups.flatMap(lines=>[...(gap?[' '.repeat(width)]:[]),...lines]);
  }
}

// One column with a rule over each part, and an empty row before it. Those rows stay while
// what waits for you and the running jobs keep three items each and the system and usage are
// whole. Without them at least one item of each stays.
function column(data,many,width,height){
  const inner=Math.max(1,width-1);
  const all=[waitingBlock(data,many,inner),systemBlock(data,inner,false,height<20?1:2),runningBlock(data,many,inner),agentsBlock(data,inner),pullsBlock(data,many,inner),todayBlock(data)].filter(Boolean);
  let blocks,gap;
  const cost=()=>blocks.reduce((sum,{items,most})=>sum+gap+1+size(items,most),0),fits=()=>cost()<=height;
  const drop=id=>()=>{blocks=blocks.filter(block=>block.id!==id);};
  const shrink=least=>()=>{
    while(!fits()){
      const [block]=blocks.filter(({id,most})=>['waiting','running'].includes(id)&&most>least).sort((a,b)=>b.most-a.most);
      if(!block)return;
      block.most--;
    }
  };
  const roomy=[drop('today'),shrink(3),drop('pulls')];
  for(const [rows,steps] of [[1,roomy],[0,[...roomy,shrink(1),drop('agents')]]]){
    gap=rows;blocks=all.map(block=>({...block,most:block.items.length}));
    for(const step of steps)if(!fits())step();
    if(fits())break;
  }
  return blocks.flatMap(block=>[...(gap?[' '.repeat(width)]:[]),rule(headed(block,block.most),width),...block.items.slice(0,block.most).flat().map(row=>' '.repeat(width-inner)+cell(row,inner))]);
}

// place: put the borders of the boxes by column, for a real terminal.
export function frame(data,width,height,{place=false}={}){
  const many=new Set(data.consoles.map(item=>item.repo)).size>1,[first]=data.consoles;
  const title=[['BranchValet',TITLE],...(many?[[' · '+data.consoles.length+' projects']]:first?[[' · '+shortName(first.repo)]]:[])],state=consoleState(data,many);
  const end=[['q quit  ',DIM],[clock(data.now,true),BOLD]],room=width-cells(end)-2;
  const top=row=>room>12?cell(row,room)+'  '+cell(end,cells(end)):cell(row,width);
  const one=[...title,[GAP],...state],together=width>=120&&cells(one)<=room;
  const head=together?[top(one)]:[top(title),cell(state,width)];
  const body=panels(data,many,width,height-head.length,place)||stacked(data,many,width,height-head.length,place)||column(data,many,width,height-head.length);
  return [...head,...body].slice(0,height);
}

async function main(){
  if(!process.stdin.isTTY||!process.stdout.isTTY){console.error('Interactive terminal required.');process.exit(2);}
  requireMigrated();
  try{await openOnce('dashboard');}catch(error){console.error(error.message);process.exit(1);}
  const {stdin,stdout}=process,terminal=screen();
  let computer,asked=false;
  const draw=()=>{const width=stdout.columns||80,height=stdout.rows||24;terminal.paint(frame(gather({computer}),width,height,{place:true}).join('\n'),width,height);};
  async function look(){
    if(asked)return;
    asked=true;
    try{computer=await readComputer();}catch{}finally{asked=false;}
  }
  const close=()=>{stdout.write('\x1b[?7h\x1b[?25h\x1b[?1049l');if(stdin.isTTY)stdin.setRawMode(false);process.exit(0);};
  for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,close);
  // Its own page of the terminal, so that closing it brings back what was there.
  // Without line wrap, because a wrapped line would push the ones below.
  stdout.write('\x1b[?1049h\x1b[?7l');
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();
  stdin.on('data',key=>{if(['q','Q','\x03'].includes(key))close();});
  stdout.on('resize',draw);
  void look();draw();
  setInterval(draw,SECOND);setInterval(()=>void look(),MINUTE);
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))await main();

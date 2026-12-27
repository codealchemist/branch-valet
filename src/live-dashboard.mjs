#!/usr/bin/env node
// npm run dashboard: what happens now in every project on this computer, on one screen
// that keeps itself up to date. It shows and never acts, so it can stay open beside the
// Issues console. dashboard-data.mjs reads what it shows.
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {color,fitWidth,screen} from './dashboard.mjs';
import {gather,readComputer} from './dashboard-data.mjs';
import {requireMigrated} from './migrate.mjs';
import {clean,providerName} from './pr-model.mjs';
import {openOnce} from './open-tools.mjs';
import {windowName} from './usage-estimates.mjs';

const SECOND=1000,MINUTE=60*SECOND,DAY=24*60*MINUTE;
const RED='1;31',YELLOW='33',BRIGHT='1;93',TITLE='1;36',DIM='90',GREEN='32';
const clock=(at,seconds)=>new Date(at).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',...(seconds?{second:'2-digit'}:{}),hourCycle:'h23'});
// "14:02" today, "Mon 09:00" this week and "Dec 20 09:00" otherwise.
function when(at,now){
  if(new Date(at).toDateString()===new Date(now).toDateString())return clock(at);
  const near=Math.abs(at-now)<6*DAY;
  return new Date(at).toLocaleDateString('en-US',near?{weekday:'short'}:{month:'short',day:'numeric'})+' '+clock(at);
}
const minutes=ms=>{const all=Math.max(0,Math.floor(ms/MINUTE));return all<120?all+' min':Math.floor(all/60)+' h '+all%60+' min';};
const plural=(n,word)=>n+' '+word+(n===1?'':'s');
const oneLine=text=>clean(String(text??'')).replace(/\s+/g,' ').trim();
const shortName=repo=>repo?.split('/')[1]||'';

// A line is [text, tone]. It is cut before it gets its color, so no color is cut, and
// nothing from a file can move the cursor.
const paint=([text,tone],width)=>{const line=fitWidth(clean(text).replaceAll('\n',' '),width);return tone?color(line,tone):line;};

function header(data,many){
  const {now,consoles}=data,[first]=consoles;
  const title='BranchValet dashboard'+(many?' · '+consoles.length+' projects':first?' · '+shortName(first.repo):'');
  const state=item=>(item.paused?'PAUSED':'Auto Send '+(item.autoSend?'on':'off'));
  const name=item=>item.console==='prs'?'PR Dispatcher':'Issues console';
  if(data.errors.includes('status'))return [title,['! The state of the consoles could not be read',RED]];
  if(!first)return [title,['No Issues console has been opened yet',YELLOW]];
  const one=item=>{
    if(!item.open)return [name(item)+' closed · PRs and waiting items as of '+when(item.heard,now),YELLOW];
    // The console is alive, but it can have lost GitHub.
    const old=item.githubReadAt&&now-item.githubReadAt>5*MINUTE;
    return [(old?'! ':'')+name(item)+' open'+(item.console==='issues'?' · '+state(item):'')+(item.githubReadAt?' · GitHub '+(old?'not read since ':'read ')+when(item.githubReadAt,now):''),old?RED:item.paused?YELLOW:''];
  };
  if(!many)return [title,one(first)];
  const open=consoles.filter(item=>item.open),old=open.filter(item=>item.githubReadAt&&now-item.githubReadAt>5*MINUTE);
  return [title,old.length?['! GitHub not read since '+when(old[0].githubReadAt,now)+' in '+old.map(item=>shortName(item.repo)).join(', '),RED]:
    open.length?['Issues console open: '+open.map(item=>shortName(item.repo)+' ('+state(item)+')').join(', ')+(open.length<consoles.length?' · closed: '+(consoles.length-open.length):''),'']:
    ['No Issues console is open · PRs and waiting items as of '+when(Math.max(...consoles.map(item=>item.heard)),now),YELLOW]];
}

function waitingBlock(data,many){
  const {waiting,titleOf}=data;
  if(data.errors.includes('status'))return {id:'waiting',head:['WAITING ON YOU  could not be read',RED],rows:[]};
  if(!waiting.length)return {id:'waiting',head:[!data.consoles.length||data.consoles.some(item=>item.open)?'Nothing is waiting on you':'Nothing was waiting on you',GREEN],rows:[]};
  return {id:'waiting',title:'WAITING ON YOU',tone:BRIGHT,rows:waiting.map(item=>{
    const title=titleOf(item),text=item.text[0].toUpperCase()+item.text.slice(1);
    return ['  '+(many&&item.repo&&item.text&&item.number?shortName(item.repo)+': ':'')+text+(title?' · '+title:''),item.old?DIM:''];
  })};
}

function systemBlock({system,now,errors}){
  if(!system||errors.includes('system'))return {id:'system',head:['SYSTEM  could not be read',RED],rows:[]};
  const {computer,docker,causes,dockerCauses,failure,lastHour}=system;
  const share=docker?.containers&&docker.docker?.memoryMiB?Math.round(docker.containers.usedMiB/docker.docker.memoryMiB*100):undefined;
  const facts=[...(computer?.diskFreeGB===undefined?[]:['disk '+computer.diskFreeGB+' GB free']),
    ...({2:['memory pressure high'],4:['memory pressure critical']}[computer?.pressure]||[]),
    ...(share===undefined?[]:['Docker memory '+share+'% used ('+when(docker.at,now)+')']),
    ...(computer?.load&&computer.cores?['load '+computer.load[1]+' for '+computer.cores+' cores']:[])];
  const bad=[...causes,...dockerCauses.map(text=>text+' ('+when(docker.at,now)+')')];
  const recent=failure&&now-failure.at<60*MINUTE;
  return {id:'system',head:['SYSTEM  '+(computer?bad.length?'! '+bad.join('. '):'no problem found':'checking')+(facts.length?' · '+facts.join(' · '):''),bad.length?RED:''],
    rows:failure?[['  '+(recent?'! ':'')+'Last failure '+when(failure.at,now)+(lastHour>1?' ('+lastHour+' in an hour)':'')+(failure.number?' · '+(failure.on==='pr'?'PR ':'issue ')+failure.number:'')+' · '+oneLine(failure.text),recent?RED:DIM]]:[]};
}

function runningBlock({running,now,titleOf,errors},many){
  if(errors.includes('jobs'))return {id:'running',head:['RUNNING  could not be read',RED],rows:[]};
  if(!running.length)return {id:'running',head:['No agent is working',''],rows:[]};
  const names=running.map(item=>(many&&item.repo?shortName(item.repo)+' ':'')+(item.number?(item.on==='pr'?'PR ':'issue ')+item.number:'')),wide=Math.max(...names.map(name=>name.length));
  return {id:'running',title:'RUNNING',tone:YELLOW,rows:running.map((item,i)=>{
    const {turn}=item,stuck=turn?.activity==='stuck',long=['long','overdue'].includes(turn?.stage);
    const age=turn?.activeMinutes!==undefined?turn.activeMinutes+' min, normal '+turn.normalMinutes:item.started?minutes(now-item.started):'';
    const text=item.inLine?'In line: '+item.inLine:[oneLine(item.step),age,...(stuck?['no progress for '+turn.minutesSinceActivity+' min']:long?['longer than normal']:[])].filter(Boolean).join(' · ');
    const title=titleOf(item);
    return ['  '+(item.agent?providerName(item.agent):'Host').padEnd(8)+names[i].padEnd(wide)+(wide?'  ':'')+(stuck||long?'! ':'')+text+(title?' · '+title:''),stuck||long?YELLOW:item.inLine?DIM:''];
  })};
}

// Whole percents, as the apps of the agents show them.
const left=percent=>(percent>0&&percent<1?'<1':Math.round(percent))+'% left';
function usageBlock({usage,now,errors}){
  if(errors.includes('usage'))return {id:'usage',head:['USAGE  could not be read',RED],rows:[]};
  return {id:'usage',title:'USAGE     READ',plain:true,tone:TITLE,rows:usage.map(({agent,windows,readAt,limitUntil})=>{
    const name='  '+providerName(agent).padEnd(8)+(windows?.length?when(Date.parse(readAt),now)+'  ':''),stop=limitUntil>now?'! limit reached until '+when(limitUntil,now)+' · ':'';
    if(!windows?.length)return [name+stop+'no reading yet',stop?RED:DIM];
    const parts=windows.map(({minutes:length,period,availablePercent,resetsAt})=>{
      const reset=Date.parse(resetsAt);
      return (windowName(period||length).replace(/ hours$/,' h')+' '+(reset<=now?'reset at '+when(reset,now)+', not read yet':left(availablePercent)+', resets '+when(reset,now))).padEnd(26);
    });
    const least=Math.min(...windows.filter(item=>Date.parse(item.resetsAt)>now).map(item=>item.availablePercent));
    return [name+stop+parts.join('  ').trimEnd(),stop||least<=5?RED:least<=20?YELLOW:''];
  })};
}

function pullsBlock({pulls,consoles},many){
  if(!pulls||!consoles.length)return;
  const group=(name,list)=>list.length?[name+' '+list.map(pr=>(many?shortName(pr.repo)+' ':'')+pr.number).join(', ')]:[];
  return {id:'pulls',head:['PRs  '+pulls.total+' open'+[...group('ready',pulls.ready),...group('conflicts',pulls.conflicts),...group('working',pulls.working),...(pulls.others&&pulls.others<pulls.total?[plural(pulls.others,'other')]:[])].map(text=>' · '+text).join(''),
    consoles.some(item=>item.open)?'':DIM],rows:[]};
}
function todayBlock({today,now}){
  if(!today?.updatedAt)return;
  const old=now-today.updatedAt>15*MINUTE;
  return {id:'today',head:['TODAY  '+plural(today.merged,'PR')+' merged · '+plural(today.runs,'run')+' finished'+(old?' (as of '+when(today.updatedAt,now)+')':''),old?DIM:''],rows:[]};
}

// Makes the blocks fit: first without blank lines, then with fewer of the less important
// ones. What waits for you, the system and the running jobs keep at least one line.
function fit(blocks,room){
  let gaps=true;
  const cost=()=>blocks.reduce((sum,{title,head,rows,shown=rows.length})=>sum+(title||head?1:0)+shown,0)+(gaps?blocks.length:0);
  const drop=id=>{blocks=blocks.filter(block=>block.id!==id);};
  const shrink=least=>{
    while(cost()>room){
      const list=blocks.filter(({id,rows,shown=rows.length})=>['waiting','running'].includes(id)&&shown>least).sort((a,b)=>(b.shown??b.rows.length)-(a.shown??a.rows.length));
      if(!list.length)return;
      list[0].shown=(list[0].shown??list[0].rows.length)-1;
    }
  };
  for(const step of [()=>{gaps=false;},()=>drop('today'),()=>shrink(3),()=>drop('pulls'),()=>shrink(1),()=>drop('usage')])if(cost()>room)step();
  return {blocks,gaps};
}

export function frame(data,width,height){
  const repos=new Set(data.consoles.map(item=>item.repo)),many=repos.size>1;
  const [title,state]=header(data,many),right='q quit  '+clock(data.now,true),room=width-right.length-2;
  const top=room>12?fitWidth(title,room).padEnd(room+2)+right:title;
  const all=[waitingBlock(data,many),systemBlock(data),runningBlock(data,many),usageBlock(data),pullsBlock(data,many),todayBlock(data)].filter(Boolean);
  const {blocks,gaps}=fit(all,height-2),lines=[[top,TITLE],state];
  for(const {title:name,plain,head,tone,rows,shown=rows.length} of blocks){
    if(gaps)lines.push(['','']);
    lines.push(head||[name+(plain?'':' ('+rows.length+')'+(shown<rows.length?' · '+(rows.length-shown)+' more':'')),tone]);
    lines.push(...rows.slice(0,shown));
  }
  return lines.slice(0,height).map(line=>paint(line,width));
}

async function main(){
  if(!process.stdin.isTTY||!process.stdout.isTTY){console.error('Interactive terminal required.');process.exit(2);}
  requireMigrated();
  try{await openOnce('dashboard');}catch(error){console.error(error.message);process.exit(1);}
  const {stdin,stdout}=process,terminal=screen();
  let computer,asked=false;
  const draw=()=>{const width=stdout.columns||80,height=stdout.rows||24;terminal.paint(frame(gather({computer}),width,height).join('\n'),width,height);};
  async function look(){
    if(asked)return;
    asked=true;
    try{computer=await readComputer();}catch{}finally{asked=false;}
  }
  const close=()=>{stdout.write('\x1b[?25h\x1b[?1049l');if(stdin.isTTY)stdin.setRawMode(false);process.exit(0);};
  for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,close);
  // Its own page of the terminal, so that closing it brings back what was there.
  stdout.write('\x1b[?1049h');
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();
  stdin.on('data',key=>{if(['q','Q','\x03'].includes(key))close();});
  stdout.on('resize',draw);
  void look();draw();
  setInterval(draw,SECOND);setInterval(()=>void look(),MINUTE);
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))await main();

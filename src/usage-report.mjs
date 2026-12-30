#!/usr/bin/env node
// Prints what is left in the usage windows of each agent and what the last runs used, and
// keeps the page with the charts live until you press q.
import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';
import {requireMigrated} from './migrate.mjs';
import {clean,providerName} from './pr-model.mjs';
import {AGENTS,amount,estimate,load,windowName} from './usage-estimates.mjs';
import {openPage} from './usage-page.mjs';
import {serve} from './usage-server.mjs';
import {providers} from './agent-adapters.mjs';
import {usesAgent} from './settings.mjs';
import {lastReading,reportsUsage} from './usage.mjs';

const DAY=86400000;
const when=(at,now=Date.now())=>new Date(at).toLocaleString('en-US',{weekday:'short',...(Math.abs(new Date(at)-now)<20*3600000?{}:{month:'short',day:'numeric'}),hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const count=value=>value.toLocaleString('en-US');
export function status(agent,reading,now=Date.now()){
  if(!reading)return providerName(agent)+(reportsUsage(agent)?': not read yet':': not reported');
  // After a reset the last reading says nothing about the new window.
  return providerName(agent)+(reading.plan?' ('+reading.plan+')':'')+', read '+when(reading.readAt,now)+'\n'+reading.windows.map(item=>'  '+windowName(item.period||item.minutes).padEnd(8)+
    (Date.parse(item.resetsAt)<=now?'was reset '+when(item.resetsAt,now)+', not read since':item.availablePercent+'% left'+(item.credits?' ('+count(item.credits.used)+' of '+count(item.credits.included)+' credits used)':'')+', resets '+when(item.resetsAt,now))).join('\n');
}
export function runsReport(runs,readings,shares=estimate(runs,readings),since=0){
  if(!runs.length)return 'No run was recorded in this time.';
  const all=[...new Set(AGENTS.flatMap(agent=>Object.keys(shares[agent])))].sort((a,b)=>a-b||0).map(name=>name==='month'?name:Number(name));
  const table=[['ENDED','AGENT','WORK','FOR','MINUTES','NEW','CACHED','WRITTEN',...all.map(minutes=>'USED OF '+windowName(minutes).toUpperCase())],
    ...[...runs].sort((a,b)=>a.ended-b.ended).map(run=>[when(run.ended),providerName(run.agent)+(run.level?' '+run.level:''),run.work+(run.ok?'':' (failed)'),
      run.number?(run.on==='pr'?'PR ':'')+'#'+run.number:'',String(Math.max(1,Math.round((run.ended-run.started)/60000))),
      ...(run.tokens?[count(run.tokens.input+run.tokens.cacheWrite),count(run.tokens.cacheRead),(run.complete?'':'≥')+count(run.tokens.output)]:['?','?','?']),
      ...all.map(minutes=>{const found=shares[run.agent][minutes]?.runs.get(run.id);return found===undefined?'-':amount(found,minutes);})])];
  const width=table[0].map((_,i)=>Math.max(...table.map(row=>row[i].length)));
  const others=AGENTS.flatMap(agent=>Object.entries(shares[agent]).flatMap(([name,{pieces}])=>{
    const window=name==='month'?name:Number(name),sum=kind=>pieces.filter(piece=>piece.to>=since).reduce((total,piece)=>total+(piece[kind]||0),0),outside=sum('outside'),unknown=sum('unknown');
    return outside+unknown>0?['  '+providerName(agent)+', '+windowName(window)+': '+amount(outside,window)+' used outside BranchValet'+(unknown>0?', '+amount(unknown,window)+' while a discussion or an unmeasured run was open':'')]:[];
  }));
  return [...table.map(row=>row.map((cell,i)=>i>3?cell.padStart(width[i]):cell.padEnd(width[i])).join('  ').trimEnd()),'',
    'Tokens are what the tools reported. Percentages and credits are estimates from the rise between two readings.',
    ...(others.length?['Use that belongs to no run:',...others]:[])].join('\n');
}
async function showPage(){
  const {stdin}=process,{url,close}=await serve();
  console.log('\nCharts, live until you press q: '+url);
  openPage(url);
  await new Promise(done=>{
    for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.once(signal,done);
    stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();
    stdin.on('data',key=>{if(/[qQ\x03]/.test(key))done();});
  });
  stdin.setRawMode(false);stdin.pause();
  await close();
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2),text=args.includes('--text'),[given]=args.filter(arg=>arg!=='--text'),days=Number(given??1);
  if(!(days>0&&days<=366)){console.error('Usage: branch-valet usage [days] [--text]');process.exit(2);}
  requireMigrated();
  try{
    const since=Date.now()-days*DAY,{runs,readings,shares}=load(since);
    console.log([...AGENTS.map(agent=>[agent,lastReading(agent)]).filter(([agent,reading])=>usesAgent(agent)&&providers.includes(agent)||reading).map(([agent,reading])=>status(agent,reading)),'',runsReport(runs,readings,shares,since)].join('\n').split('\n').map(clean).join('\n'));
    // Without a terminal nobody could close it, for example in a pipe.
    if(!text&&process.stdin.isTTY&&process.stdout.isTTY)await showPage();
  }catch(error){console.error(clean(error.message));process.exitCode=1;}
}

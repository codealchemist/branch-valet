#!/usr/bin/env node
// Prints what is left in the usage windows of each agent and what the last runs used.
import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';
import {requireMigrated} from './migrate.mjs';
import {clean,providerName} from './pr-model.mjs';
import {lastReading,records,share} from './usage.mjs';

const DAY=86400000,AGENTS=['claude','codex'];
export const windowName=minutes=>minutes===300?'5 hours':minutes===10080?'week':minutes%1440?minutes/60+' hours':minutes/1440+' days';
const when=at=>new Date(at).toLocaleString('en-US',{weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const count=value=>value.toLocaleString('en-US');
const percent=value=>value<.05?'<0.1%':'~'+value.toFixed(1)+'%';
export function status(agent,reading,now=Date.now()){
  if(!reading)return providerName(agent)+': not read yet';
  // After a reset the last reading says nothing about the new window.
  return providerName(agent)+(reading.plan?' ('+reading.plan+')':'')+', read '+when(reading.readAt)+'\n'+reading.windows.map(item=>'  '+windowName(item.minutes).padEnd(8)+
    (Date.parse(item.resetsAt)<=now?'was reset '+when(item.resetsAt)+', not read since':item.availablePercent+'% available, resets '+when(item.resetsAt))).join('\n');
}
export function runsReport(runs,readings){
  if(!runs.length)return 'No run was recorded in this time.';
  const shares={},windows={};
  for(const agent of AGENTS){
    const mine=readings.filter(item=>item.agent===agent);
    windows[agent]=[...new Set(mine.flatMap(item=>item.windows.map(({minutes})=>minutes)))].sort((a,b)=>a-b);
    shares[agent]=Object.fromEntries(windows[agent].map(minutes=>[minutes,share(mine,runs.filter(run=>run.agent===agent),minutes)]));
  }
  const all=[...new Set(Object.values(windows).flat())].sort((a,b)=>a-b);
  const table=[['ENDED','AGENT','WORK','FOR','MINUTES','NEW','CACHED','WRITTEN',...all.map(minutes=>windowName(minutes).toUpperCase())],
    ...[...runs].sort((a,b)=>a.ended-b.ended).map(run=>[when(run.ended),providerName(run.agent)+(run.level?' '+run.level:''),run.work+(run.ok?'':' (failed)'),
      run.number?(run.on==='pr'?'PR ':'')+'#'+run.number:'',String(Math.max(1,Math.round((run.ended-run.started)/60000))),
      ...(run.tokens?[count(run.tokens.input+run.tokens.cacheWrite),count(run.tokens.cacheRead),(run.complete?'':'≥')+count(run.tokens.output)]:['?','?','?']),
      ...all.map(minutes=>{const found=shares[run.agent][minutes]?.runs.get(run.id);return found===undefined?'-':percent(found);})])];
  const width=table[0].map((_,i)=>Math.max(...table.map(row=>row[i].length)));
  const others=AGENTS.flatMap(agent=>windows[agent].flatMap(minutes=>{
    const {outside,unknown}=shares[agent][minutes];
    return outside+unknown>0?['  '+providerName(agent)+', '+windowName(minutes)+': '+percent(outside)+' outside BranchValet, '+percent(unknown)+' while a discussion or an unmeasured run was open']:[];
  }));
  return [...table.map(row=>row.map((cell,i)=>i>3?cell.padStart(width[i]):cell.padEnd(width[i])).join('  ').trimEnd()),'',
    'Tokens are what the tools reported. Percentages are estimates: the rise between two readings, shared by tokens.',
    ...(others.length?['Use that belongs to no run:',...others]:[])].join('\n');
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const days=Number(process.argv[2]??1);
  if(!(days>0&&days<=366)){console.error('Usage: npm run usage -- [days]');process.exit(2);}
  requireMigrated();
  try{
    const since=Date.now()-days*DAY;
    console.log([...AGENTS.map(agent=>status(agent,lastReading(agent))),'',runsReport(records('runs',since),records('readings',since))].join('\n').split('\n').map(clean).join('\n'));
  }catch(error){console.error(clean(error.message));process.exitCode=1;}
}

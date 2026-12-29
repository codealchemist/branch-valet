#!/usr/bin/env node
// Prints what the analysis chose for each issue and how the work went, to see whether
// its choices are right.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';
import {requireMigrated} from './migrate.mjs';
import {clean,providerName} from './pr-model.mjs';
import {routingRecords} from './issue-routing.mjs';

const times=(list,test)=>(list||[]).filter(test).length;
export function report(records){
  const rows=Object.entries(records).map(([number,record])=>{
    const start=record.starts?.at(-1),mine=record.agent&&start&&(start.agent!==record.agent||start.level!==(record.raised?.at(-1)?.to||record.level));
    return ['#'+number,record.agent?providerName(record.agent)+' '+(record.raised?.[0]?.from||record.level):'not analyzed',
      start?providerName(start.agent)+' '+start.level+(mine?' (changed by you)':record.raised?.length?' (raised)':''):'not started',
      times(record.ends,item=>item.result==='published')+' published, '+times(record.ends,item=>item.result==='failed')+' failed',
      times(record.reviews,item=>item.changes)+' of '+(record.reviews||[]).length+' reviews asked for changes',record.reason||(start?.why?'Not analyzed: '+start.why:'')];
  });
  if(!rows.length)return 'No issue was analyzed or started yet.';
  const table=[['ISSUE','CHOSEN','LAST START','RUNS','REVIEWS','REASON'],...rows],width=table[0].map((_,i)=>Math.max(...table.map(row=>row[i].length)));
  const costs=Object.values(records).map(record=>record.cost).filter(Boolean),sum=key=>costs.reduce((total,cost)=>total+(cost[key]||0),0);
  return [...table.map(row=>row.map((cell,i)=>i===row.length-1?cell:cell.padEnd(width[i])).join('  ').trimEnd()),'',
    costs.length+' analyses · '+sum('input').toLocaleString('en-US')+' tokens read · '+sum('output').toLocaleString('en-US')+' written · about $'+sum('usd').toFixed(2)+' at API prices'].join('\n');
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const [folder]=process.argv.slice(2);
  if(!folder){console.error('Usage: branch-valet routing');process.exit(2);}
  requireMigrated();
  try{
    const repo=execFileSync('gh',['repo','view','--json','nameWithOwner','--jq','.nameWithOwner'],{cwd:folder,encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']}).trim();
    console.log(report(routingRecords(repo).read()).split('\n').map(clean).join('\n'));
  }catch(error){console.error(clean(error.stderr||error.message).trim());process.exitCode=1;}
}

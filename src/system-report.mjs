#!/usr/bin/env node
// Prints how this computer and Docker are now, and the last failures. It changes nothing.
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {requireMigrated} from './migrate.mjs';
import {clean} from './pr-model.mjs';
import {diagnose,failures,limits,takeReadings} from './system-failure.mjs';

const when=at=>new Date(at).toLocaleString('en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const heaviest=list=>list.map(item=>item.name+' '+item.mib+' MiB').join(', ');
export function readingLines(r){
  const {docker,containers,inside,load,cores,connection,cleanup,programs}=r,row=(name,value,limit)=>name.padEnd(23)+value+(limit?'   ('+limit+')':'');
  return [
    ...(r.diskFreeGB===undefined?[]:[row('Mac disk',r.diskFreeGB+' GB free','problem under '+limits.macDiskGB)]),
    ...(inside?[row('Docker disk',inside.diskFreeGB+' GB free','problem under '+limits.dockerDiskGB)]:[]),
    ...(r.swapMiBPerMinute===undefined?[]:[row('Written to swap',r.swapMiBPerMinute+' MiB per minute','problem over '+limits.swapMiBPerMinute)]),
    ...(r.pressure===undefined?[]:[row('Memory pressure',{1:'normal',2:'warning',4:'critical'}[r.pressure]||String(r.pressure))]),
    ...(containers&&docker?.memoryMiB?[row('Docker memory',containers.usedMiB+' of '+docker.memoryMiB+' MiB, '+Math.round(containers.usedMiB/docker.memoryMiB*100)+'% used','problem over '+limits.dockerMemoryPercent+'%')]:[]),
    ...(load&&cores?[row('Processor',load[1]+' tasks for '+cores+' cores in 5 minutes','problem over '+cores*limits.loadPerCore)]:[]),
    ...(docker?[row('Docker',{ok:'answered in '+docker.ms+' ms',silent:'does not answer',down:'is not running'}[docker.state])]:[]),
    ...(r.dockerMachine?[row('Docker machine',r.dockerMachine)]:[]),
    ...(connection?[row('Connection',Object.entries(connection).map(([name,ok])=>name+(ok?' ok':' FAILED')).join(', '))]:[]),
    ...(cleanup?[row('A cleanup could free',Object.entries(cleanup).map(([type,item])=>type+' '+item.reclaimable+' of '+item.size).join(', '))]:[]),
    ...(containers?.heaviest.length?[row('Largest containers',heaviest(containers.heaviest))]:[]),
    ...(programs?.length?[row('Largest programs',heaviest(programs))]:[]),
    ...(r.missing.length?[row('No answer from',r.missing.join(', '))]:[])
  ].map(clean);
}
export function failureLine(item){
  const what=item.number?(item.on==='pr'?'PR #':'#')+item.number:item.work;
  return clean(when(item.at)+'  '+what+'  '+(item.system?item.text+(item.skipped?' · not counted: '+item.skipped:''):'Not from the system, or not proven · '+item.text));
}
async function main(){
  requireMigrated();
  const readings=await takeReadings({full:true,space:true}),causes=diagnose(readings),list=failures().slice(-10).reverse();
  console.log(['Now',...readingLines(readings).map(line=>'  '+line),'',...(causes.length?causes.map(cause=>'! '+cause.text):['No problem found.']),'',
    list.length?'Last failures of our own commands, newest first':'No failure was recorded.',...list.map(line=>'  '+failureLine(line))].join('\n'));
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(clean(error.message));process.exitCode=1;});

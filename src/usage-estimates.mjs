// What each run used of the windows of its account, worked out from the saved records.
import {agentIds} from './agent-adapters.mjs';
import {records,share,windowKey} from './usage.mjs';

const DAY=86400000,LATE=5*60000;
export const AGENTS=agentIds;
// window: its minutes, or month.
export const windowName=window=>window==='month'?'month':window===300?'5 hours':window===10080?'week':window%1440?Math.round(window/60)+' hours':window===1440?'day':window/1440+' days';
// "~2.5%", or "~120 credits" for Copilot.
export const amount=(value,window)=>window==='month'?'~'+Math.round(value)+' credits':value<.05?'<0.1%':'~'+value.toFixed(1)+'%';

// Copilot reports no tokens, so its reviews share the credits equally. The use of a review
// can show some minutes after it arrived.
const byCredits=(readings,runs)=>share(readings.map(({at,windows})=>({at,windows:windows.filter(item=>item.credits).map(item=>({...item,usedPercent:item.credits.used}))})),
  runs.map(run=>({...run,ended:run.ended+LATE,weight:1})),'month',()=>undefined);

// Returns {agent:{window:the result of share()}}. In the month of Copilot it is in credits.
export function estimate(runs,readings){
  return Object.fromEntries(AGENTS.map(agent=>{
    const mine=readings.filter(item=>item.agent===agent),own=runs.filter(run=>run.agent===agent);
    const windows=[...new Set(mine.flatMap(item=>item.windows.map(windowKey)))].sort((a,b)=>a-b);
    return [agent,Object.fromEntries(windows.map(window=>[window,window==='month'?byCredits(mine,own):share(mine,own,window)]))];
  }));
}
// The records since a time. The estimates also use the week before, which tells how much
// of a window the tokens of each account use.
export function load(since,root){
  const early=since-7*DAY,runs=records('runs',early,root),readings=records('readings',early,root);
  return {runs:runs.filter(run=>run.ended>=since),readings,shares:estimate(runs,readings)};
}

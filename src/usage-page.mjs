// The data of the usage page, from the records of the agents and the export. The page
// itself is in web/ and usage-server.mjs serves it.
import {spawn} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {exportFile} from './export.mjs';
import {AGENTS,load} from './usage-estimates.mjs';
import {lastReading,windowKey} from './usage.mjs';

const DAY=86400000;
export const DAYS=90;
const round=value=>Math.round(value*1000)/1000;
const states=state=>({merged:'merged',closed:'closed'})[state]||'open';

// The issue or PR of each run, with the PRs of an issue counted as work on that issue.
function subjects(projects){
  const found={},owner={};
  for(const {repo,issues,otherPullRequests} of projects){
    for(const issue of issues){
      const key=repo+'#'+issue.number;
      found[key]={repo,on:'issue',number:issue.number,title:issue.title,url:issue.url,state:states(issue.state),pulls:issue.pullRequests.map(pr=>pr.number)};
      owner[key]=key;
      for(const pr of issue.pullRequests)owner[repo+'#'+pr.number]??=key;
    }
    for(const pr of otherPullRequests)found[repo+'#'+pr.number]={repo,on:'pr',number:pr.number,title:null,url:pr.url,state:states(pr.state),pulls:[]};
  }
  return {found,owner};
}

export function pageData({projects,accounts,runs,readings,shares},now=Date.now()){
  const {found,owner}=subjects(projects),tasks={},since=now-DAYS*DAY;
  const taskOf=({repo,on,number})=>{
    if(!number)return null;
    // An issue and a PR never share a number in one repository.
    const own=repo+'#'+number,key=owner[own]||own;
    tasks[key]??=found[key]||{repo,on,number,title:null,url:'https://github.com/'+repo+'/'+(on==='pr'?'pull':'issues')+'/'+number,state:null,pulls:[]};
    return key;
  };
  const windows=Object.fromEntries(AGENTS.map(agent=>[agent,Object.entries(shares[agent]).map(([name,share])=>{
    const window=name==='month'?name:Number(name);
    return {window,
      points:readings.filter(item=>item.agent===agent&&item.at>=since).flatMap(({at,windows})=>{
        const item=windows.find(item=>windowKey(item)===window);
        return item?[[at,item.credits?.used??item.usedPercent,item.resetsAt]]:[];
      }),
      pieces:share.pieces.filter(piece=>piece.to>=since).map(({from,to,runs,outside=0,unknown=0,read})=>
        ({from,to,runs:Object.fromEntries(Object.entries(runs).map(([id,value])=>[id,round(value)])),outside:round(outside),unknown:round(unknown),...(read===false?{read}:{})}))};
  })]));
  return {accounts,windows,
    // A reading can still give a share to a run that ended before the page begins.
    runs:runs.map(({id,agent,repo,on,number,work,level,started,ended,ok,complete,tokens,models})=>({id,agent,task:taskOf({repo,on,number}),on,number,work,level,started,ended,ok,complete,tokens,
      models:Object.keys(models||{}),used:Object.fromEntries(Object.entries(shares[agent]||{}).flatMap(([name,share])=>share.runs.has(id)?[[name,round(share.runs.get(id))]]:[]))})),tasks};
}

export function readPage(now=Date.now()){
  // Without the export the page still shows the numbers of the issues and PRs.
  let projects=[];
  try{if(existsSync(exportFile()))projects=JSON.parse(readFileSync(exportFile(),'utf8')).projects||[];}catch{}
  const accounts=AGENTS.map(agent=>lastReading(agent)).filter(Boolean).map(({agent,plan,readAt,windows})=>({agent,plan,readAt,windows}));
  return pageData({projects,accounts,...load(now-DAYS*DAY)},now);
}
export function openPage(url,start=spawn){
  const command={darwin:'open',linux:'xdg-open'}[process.platform];
  if(!command)return;
  start(command,[url],{stdio:'ignore',detached:true}).on('error',()=>{}).unref();
}

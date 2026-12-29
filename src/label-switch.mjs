#!/usr/bin/env node
// Moves the open issues of a repository with BMAD 7 from the status labels of BranchValet to
// the ones of BMAD: shows every change, asks, and changes them. See docs/labels.md.
import {createInterface} from 'node:readline/promises';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {OWN,bmad} from './bmad-repo.mjs';
import {applyLabels,labelPlan} from './labels.mjs';
import {gh as runGh} from './pr-github.mjs';
import {clean} from './pr-model.mjs';
import {settings} from './settings.mjs';

const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
// What changes in one open issue, or null: {number, title, add, remove}. BranchValet reads
// both sets of labels, so an issue in the middle of its work goes on.
export function switchOf(item,{status}){
  const labels=item.labels.map(label=>label.name),has=name=>labels.some(label=>same(label,name));
  const remove=labels.filter(name=>Object.entries(OWN).some(([state,own])=>same(own,name)&&!same(status[state],own)));
  // The furthest one wins, in case an issue has two.
  const to=['review','in-progress'].find(state=>has(OWN[state])),any=Object.values(status).some(has);
  const wanted=to?status[to]:has('status:ready')&&!any?status.backlog:'';
  // A label of BMAD that is there already says something newer.
  const add=wanted&&!any?[wanted]:[];
  return add.length||remove.length?{number:item.number,title:item.title,add,remove}:null;
}
export async function switchPlan({repo,names,own=[],run=runGh}){
  const [{create},text]=await Promise.all([labelPlan(repo,run,own,names),run(['issue','list','--repo',repo,'--state','open','--limit','1000','--json','number,title,labels'])]);
  return {create:create.map(label=>label.name),issues:JSON.parse(text).map(item=>switchOf(item,names)).filter(Boolean).sort((a,b)=>a.number-b.number)};
}
export async function applySwitch({repo,names,own=[],run=runGh},{issues},say=()=>{}){
  await applyLabels(repo,run,own,names);
  for(const {number,add,remove} of issues){
    // The new one first, so that an interrupted run never leaves an issue without a status.
    if(add.length)await run(['issue','edit',String(number),'--repo',repo,'--add-label',add.join(',')]);
    if(remove.length)await run(['issue','edit',String(number),'--repo',repo,'--remove-label',remove.join(',')]);
    say('✓ #'+number);
  }
}
const several=(n,one)=>n+' '+one+(n===1?'':'s');
export const planText=(repo,{create,issues})=>[
  'Labels of '+repo+' in the words of BMAD 7','',
  create.length?'Created: '+create.join(', '):'All the labels are there.','',
  ...(issues.length?[several(issues.length,'open issue')+' to change:',...issues.map(({number,title,add,remove})=>'  #'+number+'  '+clean(title).replace(/\s+/g,' ').slice(0,60)+'\n      '+[...add.map(name=>'+ '+name),...remove.map(name=>'− '+name)].join('  '))]:['No open issue has to change.']),'',
  'Closed issues and the old labels of the repository stay as they are.'].join('\n');

async function main(){
  const repo=process.env.BRANCH_VALET_REPO,names=bmad?.names,target={repo,names,own:settings.labels};
  if(!names){console.log(bmad?.problems?.length?bmad.problems.join('\n'):repo+' does not have BMAD 7 on its default branch, so it keeps the labels of BranchValet.');return;}
  const plan=await switchPlan(target);
  console.log(planText(repo,plan));
  if(!plan.create.length&&!plan.issues.length)return;
  if(!process.stdin.isTTY||!process.stdout.isTTY){console.log('\nNothing was changed. Run it in a terminal to confirm.');return;}
  const asking=createInterface({input:process.stdin,output:process.stdout}),answer=await asking.question('\nChange this on GitHub? [y/N] ').finally(()=>asking.close());
  if(!/^y(es)?$/i.test(answer.trim()))return console.log('Nothing was changed.');
  await applySwitch(target,plan,text=>console.log(text));
  console.log('Done.');
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(clean(error.stderr||error.message).trim());process.exitCode=1;});

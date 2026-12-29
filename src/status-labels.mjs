// The only place that knows how the status of an issue is written on GitHub. BranchValet works
// with its own names, status:in-progress and status:in-review. In a repository with BMAD 7 the
// labels on GitHub are the ones of BMAD: backlog, in-progress and review, or the names that the
// project gave them. An issue has one of them while it is open, and none when it is closed.
// status:ready stays in both: BMAD has no label that says that an agent may start.
import {OWN,bmad} from './bmad-repo.mjs';

const READY='status:ready',DONE='status:done';
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
// names: the ones of BMAD, or null. old: labels of BranchValet that the repository still has.
export function statusLabels(names,old=[]){
  if(!names)return {bmad:false,read:labels=>labels,edit:change=>change,args:args=>args,shown:name=>name};
  const {status}=names,all=Object.values(status),pairs=Object.entries(OWN).map(([state,own])=>[own,status[state]]);
  // Labels of GitHub in the words of BranchValet. Those from before the change still count.
  function read(labels){
    const out=[...new Set(labels.filter(name=>!same(name,status.backlog)).map(name=>pairs.find(([,label])=>same(label,name))?.[0]||name))];
    // The start signal wins over the status that stays below it while an agent corrects its work.
    return out.includes(READY)?out.filter(name=>name!==OWN['in-progress']):out;
  }
  // The same change in the labels of GitHub, so that the issue always ends with one status.
  function edit({add=[],remove=[]}){
    const own=[...Object.values(OWN),DONE],to=pairs.find(([name])=>add.includes(name))?.[1]
      ||(add.includes(READY)&&remove.includes(OWN.review)?status['in-progress']:add.includes(READY)&&remove.includes(OWN['in-progress'])?status.backlog:'');
    const closed=add.includes(DONE),gone=closed||to?all.filter(name=>name!==to):pairs.filter(([name])=>remove.includes(name)).map(([,label])=>label);
    const before=closed||to||remove.some(name=>own.includes(name))?old.filter(name=>name!==to&&(closed||to||remove.some(other=>same(other,name)))):[];
    return {add:[...add.filter(name=>!own.includes(name)),...(to?[to]:[])],remove:[...new Set([...remove.filter(name=>!own.includes(name)),...gone,...before])]};
  }
  // The arguments of "gh issue edit" or "gh issue create".
  function args(list){
    const rest=[],change={add:[],remove:[]};
    for(let i=0;i<list.length;i++){
      const where={'--add-label':'add','--label':'add','--remove-label':'remove'}[list[i]];
      if(where)change[where].push(...list[++i].split(',').filter(Boolean));else rest.push(list[i]);
    }
    const {add,remove}=edit(change),create=list[1]==='create';
    return [...rest,...(add.length?[create?'--label':'--add-label',add.join(',')]:[]),...(remove.length&&!create?['--remove-label',remove.join(',')]:[])];
  }
  return {bmad:true,names,read,edit,args,shown:name=>pairs.find(([own])=>own===name)?.[1]||name};
}
export const statuses=statusLabels(bmad?.names,bmad?.old);
// The same for the answer of gh, which has labels as objects.
export const readIssueLabels=(item,by=statuses)=>by.bmad?{...item,labels:by.read((item.labels||[]).map(label=>label.name||label)).map(name=>({name}))}:item;

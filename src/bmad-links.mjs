// Puts the issues of BMAD 7 in the same order on GitHub as Sofia (bmad-agent-po) does: the
// epic is the parent issue, the initiative is a milestone, and what comes before is a
// "blocked by" relation. Everything is looked up first, so an interrupted run can be repeated.
import {hasRole} from './trust.mjs';

const EPIC=/^<!-- branch-valet:epic v1 epic=(\d+) path=(\S+) commit=[0-9a-f]{7,64} -->\r?\n/;
export const epicMark=item=>!item.pull_request&&hasRole(item)&&EPIC.exec(item.body||'');
const names=item=>(item.labels||[]).map(label=>label.name||label);
export const has=(item,label)=>names(item).some(name=>name.toLowerCase()===label.toLowerCase());

export function bmadLinks({repo,names:{types,status,milestones},ask,create}){
  const path='repos/'+repo+'/',ids=new Map();
  const issue=async number=>{if(!ids.has(number))ids.set(number,(await ask(path+'issues/'+number)).id);return ids.get(number);};
  const pages=async where=>{const out=[];for(let page=1;;page++){const list=await ask(where+(where.includes('?')?'&':'?')+'per_page=100&page='+page);out.push(...list);if(list.length<100)return out;}};
  // The number of the milestone, or undefined when the project does not use them.
  async function milestone(title){
    if(!milestones||!title)return undefined;
    const known=(await pages(path+'milestones?state=all')).find(item=>item.title===title);
    return (known||await ask(path+'milestones',{method:'POST',body:{title}})).number;
  }
  // The issue of the epic, or undefined when the project does not publish epics.
  async function epic(post,known,stone){
    if(!types.epic)return undefined;
    const number=known?.number||(await create({...post,labels:[types.epic,status.backlog]})).number;
    if(stone&&!known?.milestone)await ask(path+'issues/'+number,{method:'PATCH',body:{milestone:stone}});
    return number;
  }
  // Everything around the issue of a story. Its status comes last: an issue without one is not
  // finished yet, and no agent starts on it.
  async function finish({number,parent,blockers=[],stone,labels}){
    if(stone)await ask(path+'issues/'+number,{method:'PATCH',body:{milestone:stone}});
    if(parent){
      const now=await ask(path+'issues/'+number+'/parent').catch(error=>{if(error.missing)return null;throw error;});
      if(now&&now.number!==parent)throw Error('Issue #'+number+' already has another parent, #'+now.number+'.');
      if(!now)await ask(path+'issues/'+parent+'/sub_issues',{method:'POST',body:{sub_issue_id:await issue(number)}});
    }
    if(blockers.length){
      const now=(await pages(path+'issues/'+number+'/dependencies/blocked_by')).map(item=>item.number);
      for(const other of blockers)if(!now.includes(other))await ask(path+'issues/'+number+'/dependencies/blocked_by',{method:'POST',body:{issue_id:await issue(other)}});
    }
    await ask(path+'issues/'+number+'/labels',{method:'POST',body:{labels}});
  }
  // An epic is in progress from the first story that starts. Closing it is up to you.
  async function started(item){
    if(!item||!has(item,status.backlog))return;
    await ask(path+'issues/'+item.number+'/labels',{method:'POST',body:{labels:[status['in-progress']]}});
    await ask(path+'issues/'+item.number+'/labels/'+encodeURIComponent(status.backlog),{method:'DELETE'}).catch(error=>{if(!error.missing)throw error;});
  }
  return {milestone,epic,finish,started};
}

// Which open issues block others, for the ones that could start. of(number) is a list of
// numbers, or null while GitHub has not said it.
export function blockers({repo,ask,now=Date.now}){
  const known=new Map();
  async function read(number){
    const list=await ask('repos/'+repo+'/issues/'+number+'/dependencies/blocked_by?per_page=100');
    known.set(number,{at:now(),open:list.filter(item=>item.state==='open').map(item=>item.number)});
    return known.get(number).open;
  }
  return {read,of:number=>known.get(number)?.open??null,
    // A few at a time. One that fails keeps what was known. Returns the first problem.
    async refresh(numbers,age=0){
      const wanted=numbers.filter(number=>!known.has(number)||now()-known.get(number).at>=age);let problem='';
      await Promise.all(Array.from({length:Math.min(4,wanted.length)},async()=>{while(wanted.length){try{await read(wanted.shift());}catch(error){problem||=error.message;}}}));
      return problem;
    }};
}

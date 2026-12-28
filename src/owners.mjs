// Who works on what when several people use BranchValet in one repository: the assignees on
// GitHub say it. Each person's BranchValet takes the issues of its GitHub user and the ones
// without anybody, and assigns those to itself before any agent works. With one person in
// the repository nothing is assigned and everything is theirs. See docs/several-people.md.
import {login} from './pr-model.mjs';

// Agents of GitHub can be assigned too, and they are nobody's computer.
const APPS=['copilot','copilot-swe-agent','app/copilot-swe-agent'];
const human=name=>Boolean(name)&&!APPS.includes(name)&&!/\[bot\]$/.test(name);
export const NAME=/^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/i;
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();

// me is your GitHub user. several says that more people can push here. Until GitHub answers,
// several stays true for a repository that was never read, because assigning too much is
// better than two agents on one issue.
export const people={me:'',several:false,read:0};
export async function readPeople(repo,run,now=Date.now()){
  try{
    const [me,all]=await Promise.all([run(['api','user','--jq','.login']),
      run(['api','--paginate','repos/'+repo+'/collaborators?per_page=100','--jq','.[]|select(.permissions.push)|select(.type=="User")|.login'])]);
    if(!NAME.test(me.trim()))throw Error('GitHub did not say who you are.');
    const names=all.split('\n').filter(Boolean);
    Object.assign(people,{me:me.trim(),several:names.some(name=>!same(name,me.trim())),read:now});
  }catch(error){if(!people.read)people.several=true;throw error;}
  return people;
}

export const assignees=item=>(item?.assignees||[]).map(person=>typeof person==='string'?person:person.login).filter(name=>human(login({login:name})));
// The name of the person who has it, or '' when you can take it.
export function otherOwner(item,{me,several}=people){
  if(!several)return '';
  const names=assignees(item);
  return names.length&&!names.some(name=>same(name,me))?names[0]:'';
}
export const mine=(item,{me}=people)=>Boolean(me)&&assignees(item).some(name=>same(name,me));
// A pull request belongs to its assignee, or to the owner of its issue. Without both, to the
// person who opened it: agents open theirs with that person's account.
export function otherPullOwner(pr,issues=[],who=people){
  if(!who.several)return '';
  const named=[pr,...issues].find(item=>assignees(item).length);
  return otherOwner(named||{assignees:[pr.author].filter(author=>author&&!author.is_bot)},who);
}

// Takes an issue before an agent starts. Returns '' when it is yours, or the name of the
// person who has it. When two take it at the same time, the first assignment that GitHub
// recorded wins, and the other one removes itself.
export async function claim(repo,number,run,who=people){
  if(!who.several)return '';
  if(!who.me)throw Error('GitHub did not say who you are, so the issue cannot be assigned to you.');
  const path='repos/'+repo+'/issues/'+number,read=async()=>assignees({assignees:JSON.parse(await run(['api',path,'--jq','[.assignees[].login]']))});
  const before=await read(),had=before.some(name=>same(name,who.me));
  if(before.length&&!had)return before[0];
  if(!had)await run(['api','-X','POST',path+'/assignees','-f','assignees[]='+who.me]);
  const now=await read();
  if(!now.some(name=>same(name,who.me)))return now[0]||fail('GitHub did not assign the issue to you.');
  if(now.length===1)return '';
  const events=JSON.parse(await run(['api','--paginate','--slurp',path+'/events?per_page=100'])).flat(),since=new Map();
  for(const {event,assignee,id} of events.sort((a,b)=>a.id-b.id)){
    const name=assignee?.login?.toLowerCase();
    if(event==='assigned')since.set(name,id);else if(event==='unassigned')since.delete(name);
  }
  const [first]=now.sort((a,b)=>(since.get(a.toLowerCase())??Infinity)-(since.get(b.toLowerCase())??Infinity));
  if(same(first,who.me))return '';
  if(!had)await run(['api','-X','DELETE',path+'/assignees','-f','assignees[]='+who.me]);
  return first;
}
const fail=text=>{throw Error(text);};

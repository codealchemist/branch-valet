// Two versions of one branch: "ours" is the agent's checkout, "theirs" is what
// GitHub has. Compares them and applies the owner's choice. Every choice keeps
// GitHub's commits in the history, so a push never needs force.
import {mergeBase} from './base-merge.mjs';

export const choices=['theirs','ours','merge'];
const zero=text=>String(text).split('\0').filter(Boolean);
const count=(n,word)=>n+' '+word+(n===1?'':'s');

// git(...args) runs read-only commands in the checkout.
export async function compareVersions(git,{ours,theirs}){
  const base=(await git('merge-base',ours,theirs)).trim();
  const log=async range=>zero(await git('log','-z','--max-count=100','--format=%h%x09%an%x09%ar%x09%s',range)).map(line=>{
    const [sha,author,when,...subject]=line.trim().split('\t');
    return {sha,author,when,subject:subject.join(' ')};
  });
  const changes=async to=>{
    const parts=zero(await git('diff','--name-status','--no-renames','--no-ext-diff','-z',base,to)),files=new Map();
    for(let i=0;i+1<parts.length;i+=2)files.set(parts[i+1],parts[i][0]);
    return files;
  };
  // Exit 1 means conflicts. The output lists the tree, then the files.
  const trial=git('merge-tree','--write-tree','--name-only','--no-messages','-z',ours,theirs).catch(error=>{
    if(error.code===1&&error.stdout)return error.stdout;throw error;});
  const [mine,remote,own,other,merged]=await Promise.all([log(theirs+'..'+ours),log(ours+'..'+theirs),changes(ours),changes(theirs),trial]);
  const conflicts=new Set(zero(merged).slice(1));
  const files=[...new Set([...own.keys(),...other.keys(),...conflicts])].map(path=>({path,ours:own.get(path)||'',theirs:other.get(path)||'',conflict:conflicts.has(path)}));
  const rank=file=>file.conflict?0:file.ours&&file.theirs?1:2;
  files.sort((a,b)=>rank(a)-rank(b)||a.path.localeCompare(b.path));
  return {base,mine,remote,files,conflicts:[...conflicts]};
}
export const comparisons=[
  {id:'both',name:'Ours against theirs',range:p=>[p.theirs,p.ours]},
  {id:'ours',name:'What ours changed',range:(p,base)=>[base,p.ours]},
  {id:'theirs',name:'What theirs changed',range:(p,base)=>[base,p.theirs]}
];

// Runs in the agent's checkout. Returns a sentence for the agent and the log.
export async function reconcile({git,choice,ours,theirs,branch,step=()=>{},resolve}){
  if(!choices.includes(choice))throw Error('Unknown choice.');
  const merging=await git('rev-parse','-q','--verify','MERGE_HEAD').catch(()=>'');
  if(merging&&merging!==theirs)throw Error('Another merge is unfinished in this checkout. Finish it in a discussion first.');
  await git('update-ref','refs/dispatcher/backup/'+ours.slice(0,12),ours);
  if(choice==='merge'){
    const {files}=await mergeBase({git,onto:theirs,expected:ours,branch,baseName:'the GitHub version',step,resolve});
    return 'Merged both versions of '+branch+(files.length?' and resolved '+files.join(', '):'')+'.';
  }
  step(choice==='theirs'?'Using the GitHub version':'Keeping the version of this checkout');
  await git('reset','-q','--hard',choice==='theirs'?theirs:ours);
  if(choice==='theirs')return 'Replaced the local version of '+branch+' with the GitHub version. The local commits are not part of it anymore.';
  await git('merge','-q','-s','ours','--no-ff','-m','Keep the local version of '+branch,theirs);
  return 'Kept the local version of '+branch+'. The changes GitHub had in addition were deliberately left out. Do not restore them.';
}

export function explain(choice,p,compared){
  const mine=compared?count(compared.mine.length,'commit'):'the commits',remote=compared?count(compared.remote.length,'commit'):'the commits';
  return {
    theirs:['Accept theirs: use the version on GitHub',mine+' of this checkout '+(compared?.mine.length===1?'leaves':'leave')+' the branch. A backup stays in the checkout as refs/dispatcher/backup/'+p.ours.slice(0,12)+' until its cleanup after the merge.'],
    ours:['Accept ours: keep the version of this checkout','The files stay exactly as they are here. What '+remote+' on GitHub changed is undone by the next push. The commits stay in the history, and nothing is force-pushed.'],
    merge:['Merge both versions',!compared?'Both sides are kept.':compared.conflicts.length?'The agent resolves '+count(compared.conflicts.length,'conflicted file')+'. If it needs a decision from you, the work stops here again.':'Both sides are kept. No conflicts expected.']
  }[choice];
}

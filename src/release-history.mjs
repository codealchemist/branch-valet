import {branchIssue} from './issue-prs.mjs';
import {RELEASE_BRANCH,commitSignal,signal} from './release-plan.mjs';
import {trusted} from './trust.mjs';

const REF=/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):? #(\d+)\b/gi;
export const forkOf=(pull,repo)=>pull.head?.repo?.full_name?.toLowerCase()!==repo.toLowerCase();
export const isRelease=(pull,repo)=>!forkOf(pull,repo)&&pull.head.ref.startsWith(RELEASE_BRANCH);

function linkedIssues(pull,repo,linked){
  const references=[...String(pull.body||'').matchAll(REF)].map(match=>Number(match[1]));
  const branchNumber=branchIssue({headRefName:pull.head.ref,isCrossRepository:forkOf(pull,repo)});
  return [...new Set([...references,...(linked.get(pull.number)||[]),branchNumber])].filter(Boolean);
}

// Every pull request merged into the base branch after a commit, with its issues and
// commits, and the commits that came without one.
export async function collect({repo,git,api:ask,links,from,to,base,config}){
  const list=await git.commits(from,to);
  const known=new Map(list.map(item=>[item.sha,item]));
  const pulls=new Map();
  const since=from?Date.parse(await git.text('show','-s','--format=%cI',from)):0;
  const add=pull=>{if(pull.merged_at&&pull.base.ref===base&&known.has(pull.merge_commit_sha)&&!isRelease(pull,repo))pulls.set(pull.number,pull);};
  for(let page=1;;page++){
    const part=await ask('repos/'+repo+'/pulls?state=closed&base='+encodeURIComponent(base)+'&sort=updated&direction=desc&per_page=100&page='+page);
    part.forEach(add);
    if(part.length<100||Date.parse(part.at(-1).updated_at)<since)break;
  }
  const covered=new Map();
  async function cover(pull){
    const {parents}=known.get(pull.merge_commit_sha),inside=parents.length>1?await git.commits(parents[0],parents[1]):[];
    for(const item of [pull.merge_commit_sha,...inside.map(item=>item.sha)])covered.set(item,pull.number);
  }
  for(const pull of pulls.values())await cover(pull);
  // A rebase merge leaves commits that only GitHub can match with their pull request.
  const rest=list.filter(item=>!covered.has(item.sha)&&item.parents.length<2);
  for(let i=0;i<rest.length;i+=8)await Promise.all(rest.slice(i,i+8).map(async item=>{
    const found=(await ask('repos/'+repo+'/commits/'+item.sha+'/pulls')).find(pull=>pull.merged_at&&pull.base.ref===base&&known.has(pull.merge_commit_sha));
    if(!found)return;
    add(found);covered.set(item.sha,found.number);
  }));
  // Issues that were linked on GitHub without a word in the text. Only an extra.
  const linked=await links(from?new Date(since).toISOString().slice(0,10):'').catch(()=>new Map());
  const issues=new Map(),labelsOf=item=>(item.labels||[]).map(label=>typeof label==='string'?label:label.name);
  async function issue(number){
    if(!issues.has(number))issues.set(number,ask('repos/'+repo+'/issues/'+number).then(item=>item.pull_request?null:{number,labels:labelsOf(item)},error=>{if(error.missing)return null;throw error;}));
    return issues.get(number);
  }
  const prs=[];
  for(const pull of [...pulls.values()].sort((a,b)=>a.number-b.number)){
    const own=trusted(pull);
    const numbers=own?linkedIssues(pull,repo,linked):[];
    const inside=list.filter(item=>covered.get(item.sha)===pull.number),work=inside.filter(item=>item.parents.length<2);
    const first=work.at(-1),merge=known.get(pull.merge_commit_sha);
    const pr={number:pull.number,title:pull.title,body:own?pull.body||'':'',outside:!own,merge:pull.merge_commit_sha,labels:labelsOf(pull),
      issues:(await Promise.all(numbers.map(issue))).filter(Boolean),messages:work.map(item=>item.message),
      range:[merge.parents.length>1?merge.parents[0]:first?.parents[0]||merge.parents[0],pull.merge_commit_sha]};
    prs.push({...pr,signal:signal(pr,config.labels)});
  }
  const others=list.filter(item=>!covered.has(item.sha)&&item.parents.length<2).map(item=>({sha:item.sha,subject:item.message.split('\n')[0],...commitSignal(item.message)}));
  return {prs,others};
}

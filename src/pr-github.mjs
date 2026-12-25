import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {labelDefinitions} from './labels.mjs';
import {highestLevel} from './agent-models.mjs';
import {assignments,roleKey,linkedHere,authors,bot,names,route,sameRevision,block} from './pr-model.mjs';

const execute=promisify(execFile);
const fields='number,title,url,author,state,isDraft,isCrossRepository,headRefOid,headRefName,baseRefOid,baseRefName,labels,closingIssuesReferences,reviewRequests,reviews,reviewDecision,mergeable,statusCheckRollup,changedFiles,additions,deletions,updatedAt';
export async function gh(args) {
  try {
    return (await execute('gh',args,{timeout:45000,maxBuffer:16<<20})).stdout;
  } catch(e) { throw Error([e.stderr,e.stdout].filter(Boolean).join(' ').trim() || 'GitHub CLI request failed.'); }
}

export async function issueTitle(gh,repo,issue){
  const {title}=JSON.parse(await gh(['issue','view',String(issue),'-R',repo,'--json','title']));
  if(!title?.trim())throw Error('Could not read the title of issue #'+issue+'.');
  return title;
}
// A PR of an issue always carries the issue's title. PRs from other branches
// have no title here and keep their own.
export async function publishPr(gh,{repo,existing,issue,title,branch,base,body}){
  if(!existing)return gh(['pr','create','-R',repo,'--head',branch,'--base',base,'--title',title,'--body',body+'\n\nFixes #'+issue]);
  if(title)await gh(['pr','edit',String(existing),'-R',repo,'--title',title]);
  await gh(['pr','comment',String(existing),'-R',repo,'--body',body]);
}

// Returns false when the label was not there, so that only one of two takes it.
export async function takeLabel(gh,repo,number,name){
  try{await gh(['api','-X','DELETE','repos/'+repo+'/issues/'+number+'/labels/'+encodeURIComponent(name)]);return true;}
  catch(error){if(/HTTP 404/.test(error.message))return false;throw error;}
}

export function github(repo, run=gh) {
  const json=async args=>JSON.parse(await run(args));
  const api=(path,...args)=>run(['api','repos/'+repo+'/'+path,...args]);
  const item=(pr,issues)=>{
    pr.repo=repo;
    pr.closingIssuesReferences=(pr.closingIssuesReferences||[]).filter(ref=>linkedHere(ref,repo));
    for(const key of ['reviews','reviewRequests','statusCheckRollup','files'])pr[key]??=[];
    pr.owners=authors(pr,issues);
    // Work on a PR uses the model of its issue.
    pr.level=highestLevel(pr.closingIssuesReferences.flatMap(ref=>names(issues.get(ref.number)||{})));
    pr.legacyPending=pr.closingIssuesReferences.some(ref=>names(issues.get(ref.number)||{}).includes('review:pending'));
    return pr;
  };
  // known: open issues with labels, when the caller has just read them.
  async function list(known){
    const [prs,issues]=await Promise.all([
      json(['pr','list','-R',repo,'--state','open','--limit','100','--json',fields]),
      known||json(['issue','list','-R',repo,'--state','open','--limit','200','--json','number,labels'])
    ]);
    const byId=new Map(issues.map(i=>[i.number,i]));
    return prs.map(pr=>item(pr,byId));
  }
  async function view(n){
    const pr=await json(['pr','view',String(n),'-R',repo,'--json',fields+',body,files']);
    const issues=new Map();
    await Promise.all(pr.closingIssuesReferences.map(async ref=>{
      if (!linkedHere(ref,repo)) return;
      issues.set(ref.number,await json(['issue','view',String(ref.number),'-R',repo,'--json','labels']));
    }));
    return item(pr,issues);
  }
  async function verify(selected,role,provider){
    const fresh=await view(selected.number);
    if (!sameRevision(selected,fresh)) throw Error('PR head or base changed. Refresh and inspect the new revision.');
    const reason=block(fresh,role,provider);
    if(reason) throw Error(reason);
    return fresh;
  }
  async function assign(pr,key,value){
    if (!assignments[key]?.includes(value)) throw Error('Invalid PR assignment.');
    const existing=route(pr,key);
    if (existing.length===1 && existing[0]===value) return;
    const label=key+':'+value;
    const known=await json(['label','list','-R',repo,'--limit','1000','--json','name']);
    const {color='4665A7',description}=labelDefinitions.find(x=>x.name===label)||{};
    if (!known.some(x=>x.name===label)) await run(['label','create',label,'-R',repo,'--color',color,...(description?['--description',description]:[])]);
    const args=['pr','edit',String(pr.number),'-R',repo,'--add-label',label];
    for (const old of existing) {
      if(!assignments[key].includes(old))throw Error('Unexpected routing label. Resolve it on GitHub first.');
      if(old!==value)args.push('--remove-label',key+':'+old);
    }
    await run(args);
  }
  async function requestCopilot(pr){
    await verify(pr,'review','copilot');
    await api('pulls/'+pr.number+'/requested_reviewers','-X','POST','-f','reviewers[]='+bot);
  }
  async function discussion(pr){
    const read=async path=>JSON.parse(await api(path+'?per_page=100','--paginate','--slurp')).flat();
    const [comments,inline]=await Promise.all([
      read('issues/'+pr.number+'/comments'),read('pulls/'+pr.number+'/comments')
    ]);
    const comment=x=>({author:x.user?.login,body:x.body,date:x.created_at,url:x.html_url});
    return {comments:comments.map(comment),inline:inline.map(x=>({...comment(x),path:x.path,
      line:x.line??x.original_line,commit:x.commit_id,replyTo:x.in_reply_to_id,id:x.id}))};
  }
  // Linked issues for a discussion, whose agent cannot read GitHub itself.
  const linkedIssues=pr=>Promise.all((pr.closingIssuesReferences||[]).slice(0,5).map(ref=>
    json(['issue','view',String(ref.number),'-R',repo,'--json','number,title,body,state,comments'])));
  // When each label was last put on the PR.
  async function labelTimes(number){
    const events=JSON.parse(await api('issues/'+number+'/events?per_page=100','--paginate','--slurp')).flat();
    return Object.fromEntries(events.filter(x=>x.event==='labeled').map(x=>[x.label.name,Date.parse(x.created_at)]));
  }
  return {linkedIssues,list,view,assign,verify,requestCopilot,discussion,labelTimes,
    takeLabel:(number,name)=>takeLabel(run,repo,number,name),
    putLabel:(number,name)=>api('issues/'+number+'/labels','-X','POST','-f','labels[]='+name),
    commitTime:async sha=>Date.parse(JSON.parse(await api('commits/'+sha)).commit.committer.date),
    diff:pr=>run(['pr','diff',String(pr.number),'-R',repo,'--color','never']),
    review:async(pr,body,role,provider,event)=>{
      if(role==='test')event='COMMENT';
      else if(role!=='review'||!['APPROVE','REQUEST_CHANGES'].includes(event))throw Error('Invalid review decision.');
      const now=await verify(pr,role,provider);
      if(route(now,roleKey(role)).join()!==provider)throw Error('PR assignment changed.');
      // The owner approves and merges every PR. An agent's review is a comment;
      // its first line ("**Claude review · APPROVE**") carries the recommendation.
      if(role==='review')body+='\n\n_Advisory review. The owner approves and merges._';
      await api('pulls/'+pr.number+'/reviews','-X','POST','-f','event=COMMENT','-f','commit_id='+pr.headRefOid,'-f','body='+body);
      return event;
    }
  };
}

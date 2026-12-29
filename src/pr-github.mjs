import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {repositoryLabels} from './labels.mjs';
import {otherPullOwner} from './owners.mjs';
import {settings} from './settings.mjs';
import {highestLevel} from './agent-models.mjs';
import {shownReview,trusted} from './trust.mjs';
import {assignments,roleKey,linkedHere,authors,bot,names,route,sameRevision,block,keepMergeable} from './pr-model.mjs';

const execute=promisify(execFile);
const fields='number,title,url,author,assignees,state,isDraft,isCrossRepository,headRefOid,headRefName,baseRefOid,baseRefName,labels,closingIssuesReferences,reviewRequests,reviews,reviewDecision,mergeable,statusCheckRollup,changedFiles,additions,deletions,updatedAt';
export async function gh(args) {
  try {
    return (await execute('gh',args,{timeout:45000,maxBuffer:16<<20})).stdout;
  } catch(e) { throw Error([e.stderr,e.stdout].filter(Boolean).join(' ').trim() || 'GitHub CLI request failed.',{cause:e}); }
}

export async function issueTitle(gh,repo,issue){
  const {title}=JSON.parse(await gh(['issue','view',String(issue),'-R',repo,'--json','title']));
  if(!title?.trim())throw Error('Could not read the title of issue #'+issue+'.');
  return title;
}
// A PR of an issue always carries the issue's title. PRs from other branches
// have no title here and keep their own.
export async function publishPr(gh,{repo,existing,issue,title,branch,base,body}){
  // With several people in the repository, the pull request belongs to who has the issue.
  const owner=process.env.BRANCH_VALET_ASSIGN;
  if(!existing)return gh(['pr','create',...(owner?['--assignee',owner]:[]),'-R',repo,'--head',branch,'--base',base,'--title',title,'--body',body+'\n\nFixes #'+issue]);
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
  const pages=async path=>JSON.parse(await api(path+'?per_page=100','--paginate','--slurp')).flat();
  // Only a fork can bring a pull request from someone without a role here. One whose
  // author cannot be read counts as outside.
  const forks=new Map();
  async function fromOutside(pr){
    if(!pr.isCrossRepository)return false;
    if(!forks.has(pr.number))try{forks.set(pr.number,!trusted(JSON.parse(await api('pulls/'+pr.number))));}catch{return true;}
    return forks.get(pr.number);
  }
  // Reading one PR makes GitHub check it for conflicts, and may already have the answer.
  async function askMergeable(pr){
    if(pr.mergeable!=='UNKNOWN'||pr.state!=='OPEN')return;
    try{
      const {mergeable,head}=JSON.parse(await api('pulls/'+pr.number));
      if(typeof mergeable==='boolean'&&head?.sha===pr.headRefOid)pr.mergeable=mergeable?'MERGEABLE':'CONFLICTING';
    }catch{}
  }
  const item=async(pr,issues)=>{
    pr.repo=repo;
    await askMergeable(pr);keepMergeable(pr);
    pr.outside=await fromOutside(pr);
    // Someone from outside can write "Fixes #12". That does not make it the PR of issue 12.
    pr.closingIssuesReferences=pr.outside?[]:(pr.closingIssuesReferences||[]).filter(ref=>linkedHere(ref,repo));
    for(const key of ['reviews','reviewRequests','statusCheckRollup','files'])pr[key]??=[];
    // Anyone can post a review. These others are only for you to read.
    pr.outsideReviews=pr.reviews.filter(review=>!shownReview(review));
    pr.reviews=pr.reviews.filter(shownReview);
    pr.owners=authors(pr,issues);
    pr.other=otherPullOwner(pr,pr.closingIssuesReferences.map(ref=>issues.get(ref.number)).filter(Boolean));
    pr.issueLabels=pr.closingIssuesReferences.flatMap(ref=>names(issues.get(ref.number)||{}));
    // Work on a PR uses the model of its issue.
    pr.level=highestLevel(pr.issueLabels);
    pr.legacyPending=pr.closingIssuesReferences.some(ref=>names(issues.get(ref.number)||{}).includes('review:pending'));
    return pr;
  };
  // known: open issues with labels, when the caller has just read them.
  async function list(known){
    const [prs,issues]=await Promise.all([
      json(['pr','list','-R',repo,'--state','open','--limit','100','--json',fields]),
      known||json(['issue','list','-R',repo,'--state','open','--limit','200','--json','number,labels,assignees'])
    ]);
    const byId=new Map(issues.map(i=>[i.number,i]));
    return Promise.all(prs.map(pr=>item(pr,byId)));
  }
  async function view(n){
    const pr=await json(['pr','view',String(n),'-R',repo,'--json',fields+',body,files']);
    const issues=new Map();
    await Promise.all(pr.closingIssuesReferences.map(async ref=>{
      if (!linkedHere(ref,repo)) return;
      issues.set(ref.number,await json(['issue','view',String(ref.number),'-R',repo,'--json','labels,assignees']));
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
    const {color='4665A7',description}=repositoryLabels(settings.labels).find(x=>x.name===label)||{};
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
  // What agents get. outside: true adds what they do not get, for you to see.
  async function discussion(pr,{outside=false}={}){
    const [comments,inline,reviews]=await Promise.all([
      pages('issues/'+pr.number+'/comments'),pages('pulls/'+pr.number+'/comments'),pages('pulls/'+pr.number+'/reviews')
    ]);
    const comment=x=>({author:x.user?.login,body:x.body,date:x.created_at,url:x.html_url});
    const place=x=>({...comment(x),path:x.path,line:x.line??x.original_line,commit:x.commit_id,replyTo:x.in_reply_to_id,id:x.id});
    const part=own=>{
      const pick=(list,make)=>list.filter(x=>trusted(x)===own).map(make);
      return {comments:pick(comments,comment),inline:pick(inline,place),
        reviews:pick(reviews,x=>({author:x.user?.login,state:x.state,body:x.body,date:x.submitted_at,commit:x.commit_id}))};
    };
    return {...part(true),...(outside?{outside:part(false)}:{})};
  }
  // Linked issues for a discussion, whose agent cannot read GitHub itself.
  const linkedIssues=pr=>Promise.all((pr.closingIssuesReferences||[]).slice(0,5).map(async({number})=>{
    const [issue,comments]=await Promise.all([json(['api','repos/'+repo+'/issues/'+number]),pages('issues/'+number+'/comments')]);
    return {number,state:issue.state,...(trusted(issue)?{title:issue.title,body:issue.body}:{omitted:'Opened by someone who is not a collaborator.'}),
      comments:comments.filter(trusted).map(x=>({author:x.user?.login,body:x.body,date:x.created_at}))};
  }));
  // When each label was last put on the PR.
  async function labelTimes(number){
    const events=await pages('issues/'+number+'/events');
    return Object.fromEntries(events.filter(x=>x.event==='labeled').map(x=>[x.label.name,Date.parse(x.created_at)]));
  }
  return {linkedIssues,list,view,assign,verify,requestCopilot,discussion,labelTimes,
    takeLabel:(number,name)=>takeLabel(run,repo,number,name),
    // {add, remove}, see typeChange(). The Issues console creates the labels, but it may never have run here.
    async setType(number,{add,remove}){
      const known=add.length?await json(['label','list','-R',repo,'--limit','1000','--json','name']):[];
      for(const name of add)if(!known.some(x=>x.name===name)){
        const {color,description}=repositoryLabels(settings.labels).find(x=>x.name===name);
        await run(['label','create',name,'-R',repo,'--color',color,'--description',description]);
      }
      if(add.length||remove.length)await run(['pr','edit',String(number),'-R',repo,...(add.length?['--add-label',add.join(',')]:[]),...(remove.length?['--remove-label',remove.join(',')]:[])]);
    },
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

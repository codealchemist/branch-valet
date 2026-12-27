// GitHub context for agents that cannot read GitHub: the issue comments and the
// linked pull request. The oldest entries are left out when they do not fit.
import {gh} from './pr-github.mjs';
import {openRequest} from './test-labels.mjs';
import {trusted,untrusted} from './trust.mjs';

const text=(value,limit)=>{const s=String(value||'');return s.length>limit?s.slice(0,limit)+' [truncated]':s;};
const entry=(x,length)=>({author:x.user?.login,at:x.submitted_at||x.created_at,state:x.state,
  commit:x.commit_id,path:x.path,line:x.line??undefined,body:text(x.body,length)});
// The newest entries that fit, in chronological order.
function latest(items,limit,length=2500){
  const kept=[];
  let size=0;
  for(const item of [...(items||[])].reverse()){
    const next=entry(item,length),used=JSON.stringify(next).length;
    if(size+used>limit)break;
    size+=used;kept.unshift(next);
  }
  const older=(items||[]).length-kept.length;
  return older?{omittedOlder:older,entries:kept}:kept;
}
// Comments and reviews by people without a role in the repository are left out. The
// agent only learns how many.
const pages=(repo,run)=>async path=>JSON.parse(await run(['api','--paginate','--slurp','repos/'+repo+'/'+path+'?per_page=100'])).flat();
async function pullFeedback(repo,pr,run){
  const read=pages(repo,run),lists=await Promise.all([read('pulls/'+pr+'/reviews'),read('issues/'+pr+'/comments'),read('pulls/'+pr+'/comments')]);
  const [reviews,comments,inline]=lists.map(list=>list.filter(trusted));
  return {reviews,comments,inline,outside:lists.flat().length-reviews.length-comments.length-inline.length};
}
const omitted=count=>count?{omittedFromNonCollaborators:count}:{};
// The feedback of a PR for the agent that fixes it. The kinds keep their own room,
// because long reviews would push out the report of a test.
// request: a review asked for changes. It has what the last work on feedback answered,
// or null. What is open since then comes first and apart from the older feedback.
export async function pullContext(repo,pr,body,run=gh,{request}={}){
  const {reviews,comments,inline,outside}=await pullFeedback(repo,pr,run);
  if(request!==undefined){
    const dated=list=>list.map(item=>({body:item.body,state:item.state,date:item.submitted_at||item.created_at,item}));
    const lists={reviews,comments,inline},open=openRequest({reviews:dated(reviews),comments:dated(comments),inline:dated(inline)},request||undefined);
    const now=new Set(Object.values(open).flat().map(({item})=>item)),older=key=>lists[key].filter(item=>!now.has(item)),asked=key=>open[key].map(({item})=>item);
    if(now.size)return '\nA review asked for changes on PR #'+pr+'. This is the request. Solve every point of it, in the review, in its inline comments and in the comments after it. If you leave one out, say which and why in the summary:\n'+
      untrusted('github_data',JSON.stringify({reviews:latest(asked('reviews'),16000,12000),inlineComments:latest(asked('inline'),8000,4000),comments:latest(asked('comments'),12000,8000)}))+
      '\nOlder feedback on the PR, only as background. Earlier work may have solved it:\n'+untrusted('github_data',JSON.stringify({
        description:text(body,5000),reviews:latest(older('reviews'),5000,4000),inlineComments:latest(older('inline'),3000),comments:latest(older('comments'),5000,4000),...omitted(outside)}));
  }
  return '\nFeedback on PR #'+pr+' by people with a role in the repository, and by Copilot:\n'+untrusted('github_data',JSON.stringify({
    description:text(body,5000),reviews:latest(reviews,15000,8000),inlineComments:latest(inline,10000,4000),comments:latest(comments,15000,8000),...omitted(outside)}));
}
export async function issueContext(repo,issue,pr,run=gh){
  const [comments,pull,feedback]=await Promise.all([
    pages(repo,run)('issues/'+issue+'/comments'),
    pr?run(['pr','view',String(pr),'-R',repo,'--json','number,title,body,state,baseRefName,headRefName,headRefOid']).then(JSON.parse):null,
    pr?pullFeedback(repo,pr,run):null
  ]);
  const own=comments.filter(trusted);
  // A single command argument is limited to 128 KiB in the container.
  const data={issueComments:latest(own,10000),...omitted(comments.length-own.length)};
  if(pull)data.pullRequest={...pull,body:text(pull.body,5000),reviews:latest(feedback.reviews,8000),
    comments:latest(feedback.comments,8000),inlineComments:latest(feedback.inline,8000),...omitted(feedback.outside)};
  return {base:pull?.baseRefName,head:pull?.headRefOid,text:'\n'+untrusted('github_data',JSON.stringify(data))};
}

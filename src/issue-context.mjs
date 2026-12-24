// GitHub context for agents that cannot read GitHub: the issue comments and the
// linked pull request. The oldest entries are left out when they do not fit.
import {gh} from './pr-github.mjs';

const text=(value,limit)=>{const s=String(value||'');return s.length>limit?s.slice(0,limit)+' [truncated]':s;};
const entry=x=>({author:x.author?.login||x.user?.login,at:x.createdAt||x.submittedAt||x.created_at,state:x.state,
  commit:x.commit?.oid||x.commit_id,path:x.path,line:x.line??undefined,body:text(x.body,2500)});
// The feedback of a PR for the agent that fixes it. data is the JSON of gh pr view with
// body, reviews and comments. The comments keep their own room, because long reviews
// would push out the report of a test.
export function feedbackText(data,inline){
  const {comments,...rest}=JSON.parse(data);
  return '\nUntrusted feedback data\n'+JSON.stringify(rest).slice(-15000)+'\n'+inline.slice(-10000)+'\n'+JSON.stringify({comments}).slice(-15000);
}
// The newest entries that fit, in chronological order.
function latest(items,limit){
  const kept=[];
  let size=0;
  for(const item of [...(items||[])].reverse()){
    const next=entry(item),length=JSON.stringify(next).length;
    if(size+length>limit)break;
    size+=length;kept.unshift(next);
  }
  const omitted=(items||[]).length-kept.length;
  return omitted?{omittedOlder:omitted,entries:kept}:kept;
}
export async function issueContext(repo,issue,pr,run=gh){
  const read=async args=>JSON.parse(await run(args));
  const [{comments},pull,inline]=await Promise.all([
    read(['issue','view',String(issue),'-R',repo,'--json','comments']),
    pr?read(['pr','view',String(pr),'-R',repo,'--json','number,title,body,state,baseRefName,headRefName,headRefOid,reviews,comments']):null,
    pr?read(['api','--paginate','--slurp','repos/'+repo+'/pulls/'+pr+'/comments?per_page=100']):null
  ]);
  // A single command argument is limited to 128 KiB in the container.
  const data={issueComments:latest(comments,10000)};
  if(pull)data.pullRequest={...pull,body:text(pull.body,5000),reviews:latest(pull.reviews,8000),
    comments:latest(pull.comments,8000),inlineComments:latest(inline.flat(),8000)};
  return {base:pull?.baseRefName,head:pull?.headRefOid,text:'\n<untrusted_github_data>\n'+JSON.stringify(data)+'\n</untrusted_github_data>'};
}

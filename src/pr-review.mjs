// The reviews of a PR as one Markdown text, for the review view and for Sublime.
import {clean} from './pr-model.mjs';

const line=text=>clean(text).replace(/\s+/g,' ').trim();
const short=sha=>line(sha).slice(0,8);
const when=date=>Number.isFinite(Date.parse(date))?' · '+new Date(date).toLocaleString():'';
const verdicts={APPROVE:'recommends approval',REQUEST_CHANGES:'requests changes',APPROVED:'approved',
  CHANGES_REQUESTED:'requests changes',COMMENTED:'comment',DISMISSED:'dismissed'};

// comments: {inline, comments} from GitHub, null while loading, or {error}.
export function reviewMarkdown(pr,comments){
  const at=sha=>sha?(sha===pr.headRefOid?'newest commit ':'older commit ')+short(sha):'unknown commit';
  const out=['# PR #'+pr.number+' · '+line(pr.title),line(pr.url)];
  // A COMMENTED review without text only carries inline comments.
  const reviews=(pr.reviews||[]).filter(review=>review.state!=='PENDING'&&(review.body?.trim()||review.state!=='COMMENTED'));
  for(const review of reviews.toReversed()){
    // Reviews from either console start with "**Claude review · APPROVE** · commit".
    const own=/^\*\*([\w-]+) review · (\w+)\*\*[^\n]*\n*/.exec(review.body||'');
    out.push('## '+(own?own[1]:'@'+line(review.author?.login||'?'))+' · '+(verdicts[own?.[2]||review.state]||line(review.state)),
      at(review.commit?.oid)+when(review.submittedAt),
      clean(own?review.body.slice(own[0].length):review.body).trim());
  }
  if(!comments)out.push('Loading inline comments…');
  else if(comments.error)out.push('Could not load inline comments: '+line(comments.error));
  if(comments?.inline?.length){
    out.push('## Inline comments');
    for(const item of comments.inline)out.push('### '+line(item.path)+(item.line?':'+item.line:'')+' · @'+line(item.author||'?')+(item.replyTo?' · reply':''),
      at(item.commit)+when(item.date),clean(item.body).trim());
  }
  if(comments?.comments?.length){
    out.push('## Conversation');
    for(const item of comments.comments)out.push('### @'+line(item.author||'?')+when(item.date),clean(item.body).trim());
  }
  // Agents never get these, so you decide what to do with them.
  const outside=[...(pr.outsideReviews||[]).map(review=>({author:review.author?.login,date:review.submittedAt,body:review.body,what:' · review'})),
    ...(comments?.outside?.inline||[]).map(item=>({...item,what:' · '+line(item.path)+(item.line?':'+item.line:'')})),...(comments?.outside?.comments||[])].filter(item=>item.body?.trim());
  if(outside.length){
    out.push('## From people who are not collaborators','Agents do not get this. To act on something here, write it in a comment of your own.');
    for(const item of outside)out.push('### @'+line(item.author||'?')+(item.what||'')+when(item.date),clean(item.body).trim());
  }
  return out.filter(Boolean).join('\n\n')+'\n';
}

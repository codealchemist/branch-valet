// Who can take part in the work. On a public repository anyone can open issues and
// pull requests and write comments and reviews. Agents only get what comes from
// people with a role in the repository, and from the GitHub agents named here.
const ROLES=['OWNER','MEMBER','COLLABORATOR'];
// Only GitHub's own apps have these names together with the account type Bot.
const APPS=['copilot','copilot-swe-agent','copilot-pull-request-reviewer'];
const COPILOT_REVIEW='copilot-pull-request-reviewer';
const loginOf=person=>String(person?.login||'').toLowerCase().replace(/\[bot\]$/,'');

// GitHub sends the role with each issue, comment and review. A missing one never counts.
export const hasRole=item=>ROLES.includes(item?.authorAssociation??item?.author_association);
// For entries of the REST API, which also say whether the author is an app.
export const trusted=item=>hasRole(item)||(item?.user?.type==='Bot'&&APPS.includes(loginOf(item.user)));
// The coding agent of Copilot, as an assignee or as the author of a comment.
export const isCopilot=person=>person?.type==='Bot'&&APPS.slice(0,2).includes(loginOf(person));
// For reviews of gh pr view and gh pr list, which do not say it. A Copilot review
// only shows that it reviewed, and its text never comes from here.
export const shownReview=review=>hasRole(review)||loginOf(review?.author)===COPILOT_REVIEW;
export const authorOf=item=>item?.user?.login||item?.author?.login||'unknown';

// Text from GitHub for an agent, between tags that the text itself cannot close.
export function untrusted(name,text,limit=Infinity){
  const value=String(text??''),cut=value.length>limit?value.slice(0,limit)+'\n[truncated]':value;
  return '<untrusted_'+name+'>\n'+cut.replace(/<(?=\/?\s*untrusted_)/gi,'&lt;')+'\n</untrusted_'+name+'>';
}

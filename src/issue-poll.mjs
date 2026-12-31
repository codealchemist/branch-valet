import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {authorOf,trusted} from "./trust.mjs";
import {otherOwner} from "./owners.mjs";
import {readIssueLabels} from "./status-labels.mjs";

// The issue list and the author associations come from separate GitHub requests.
export function reconcileIssues(rows,authors,previous,relabeled,asked){
  const prior=new Map(previous.map(issue=>[issue.number,issue]));
  const list=rows.map(issue=>readIssueLabels(issue)).sort((a,b)=>a.number-b.number);
  for(const issue of list){
    const number=issue.number;
    if(authors?.has(number))issue.outside=authors.get(number);
    else if(!authors&&prior.get(number)?.outside!==undefined)issue.outside=prior.get(number).outside;
    else issue.outside="unknown";
    issue.other=otherOwner(issue);
    const change=relabeled.get(number);
    if(change?.at>=asked)issue.labels=change.names;
  }
  return list;
}

const authorFields="{number,author_association,user:{login:.user.login,type:.user.type}}";
const exec=promisify(execFile);
const outsideAuthor=author=>trusted(author)?null:authorOf(author);

export async function openIssues(repo,limit,cwd){
  const fields="number,title,url,updatedAt,assignees,labels";
  const {stdout}=await exec("gh",["issue","list","--repo",repo,"--state","open","--limit",String(limit),"--json",fields],{cwd,timeout:30000,maxBuffer:5e6});
  return JSON.parse(stdout);
}

export async function issueAuthors(repo,cwd){
  const query=".[]|select(.pull_request|not)|"+authorFields;
  const {stdout}=await exec("gh",["api","--paginate","repos/"+repo+"/issues?state=open&per_page=100","--jq",query],{cwd,timeout:30000,maxBuffer:5e6});
  const authors=new Map();
  for(const line of stdout.split("\n").filter(Boolean)){
    const item=JSON.parse(line);
    authors.set(item.number,outsideAuthor(item));
  }
  return authors;
}

// An issue can open after the paginated author read starts. Verify those missing
// from a successful read before making them available for dispatch.
export async function completeAuthors(repo,rows,authors,cwd){
  if(!authors)return;
  for(const {number} of rows){
    if(authors.has(number))continue;
    try{
      const {stdout}=await exec("gh",["api","repos/"+repo+"/issues/"+number,"--jq",authorFields],{cwd,timeout:20000});
      authors.set(number,outsideAuthor(JSON.parse(stdout)));
    }catch{
      // Reconciliation blocks this issue until a later poll verifies its author.
    }
  }
}

export async function issueDetails(repo,number,cwd){
  const options={cwd,timeout:20000};
  const fields="title,body,url,labels,updatedAt,state,assignees";
  const [details,author]=await Promise.all([
    exec("gh",["issue","view",String(number),"--repo",repo,"--json",fields],options),
    exec("gh",["api","repos/"+repo+"/issues/"+number,"--jq",authorFields],options)
  ]);
  const item=readIssueLabels(JSON.parse(details.stdout));
  item.outside=outsideAuthor(JSON.parse(author.stdout));
  return item;
}

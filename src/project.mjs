// Which repository BranchValet works on: the one that holds the current folder, also from a
// subfolder or a worktree. GitHub's own tool, gh, says its name there.
import {execFile} from 'node:child_process';
import {existsSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,resolve} from 'node:path';
import {promisify} from 'node:util';
import {clean} from './pr-model.mjs';

const exec=promisify(execFile);
export const expand=(folder,from=process.cwd())=>resolve(from,folder.trim().replace(/^~(?=$|\/)/,homedir()));
export const short=folder=>folder===homedir()||folder.startsWith(homedir()+'/')?'~'+folder.slice(homedir().length):folder;

// {folder, root}. root is '' outside a Git repository.
export async function locate(folder=process.cwd(),run=exec){
  const at=expand(folder);
  if(!existsSync(at)||!statSync(at).isDirectory())throw Error('There is no folder '+short(at)+'.');
  try{return {folder:at,root:(await run('git',['rev-parse','--show-toplevel'],{cwd:at,timeout:10000})).stdout.trim()};}
  catch(error){
    // A Mac without Apple's developer tools has a git that only offers to install them.
    if(error.code==='ENOENT'||/xcode-select|xcrun/i.test(error.stderr||''))return {folder:at,root:'',problem:{kind:'git',text:'Git is not installed. Install it, for example with: brew install git'}};
    if(/not a git repository/i.test(error.stderr||''))return {folder:at,root:''};
    throw Error('Git could not read '+short(at)+': '+(clean(error.stderr||error.message).trim()||'no reason given'));
  }
}

// What is missing to work with GitHub, and how to fix it. kind says which step of the
// first-time screen takes care of it.
export function githubProblem(error,root=''){
  const text=clean(String(error?.stderr||error?.message||error)).trim(),name=root?basename(root):'This repository';
  if(error?.code==='ENOENT')return {kind:'gh',text:'The GitHub CLI is not installed. Install it with: brew install gh'};
  if(/gh auth login|not logged in|authentication|HTTP 401|GH_TOKEN/i.test(text))return {kind:'sign-in',text:'The GitHub CLI is not signed in. Run: gh auth login'};
  if(/no git remotes|none of the git remotes|no known GitHub host/i.test(text))return {kind:'remote',text:name+' has no GitHub repository. Create one on GitHub and add it with: git remote add origin <address>'};
  if(/could not resolve to a repository|HTTP 404|not found|HTTP 403/i.test(text))return {kind:'access',text:'Your GitHub account cannot open the repository of '+name+'. Ask its owner for access, or sign in with another account: gh auth login'};
  if(/error connecting|could not resolve host|dial tcp|timeout|network|no such host/i.test(text)||error?.killed)return {kind:'offline',text:'GitHub did not answer. Check the internet connection and try again.'};
  return {kind:'other',text:'GitHub could not open the repository of '+name+': '+(text||'no reason given')};
}
// {repo, base, permission} of a folder.
export async function identify(root,run=exec){
  try{
    const data=JSON.parse((await run('gh',['repo','view','--json','nameWithOwner,defaultBranchRef,viewerPermission'],{cwd:root,timeout:20000})).stdout);
    return {repo:data.nameWithOwner,base:data.defaultBranchRef?.name||'',permission:data.viewerPermission||''};
  }catch(error){throw Object.assign(Error(githubProblem(error,root).text),{problem:githubProblem(error,root)});}
}
export const canWrite=permission=>['ADMIN','MAINTAIN','WRITE'].includes(permission);

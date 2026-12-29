// What a repository with BMAD 7 says about its tickets on GitHub and about its developer
// agent. It is read from the default branch when a tool opens, like the shared settings, and
// the last answer is kept for when GitHub does not answer. A repository without BMAD 7 gives
// null, and nothing changes for it. See docs/bmad.md.
import {execFile} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {parseToml} from './bmad-tree.mjs';
import {repositoryFolder,saveText} from './repositories.mjs';
import {labelDefinitions} from './labels.mjs';

const exec=promisify(execFile);
export const STORE_FILE='_bmad/custom/ticketing-store-config.toml',DEV_FILE='_bmad/custom/bmad-agent-dev.toml';
// The scripts that the developer agent runs. BMAD 6 has neither.
const SCRIPTS=['_bmad/scripts/render_skill.py','_bmad/method/scripts/tickets.py'];
const SKILLS=['.claude/skills/bmad-agent-dev','.agents/skills/bmad-agent-dev'];
// BMAD's own names on GitHub, from bmad-agent-po/config/github-ticketing.toml.
const TYPES={epic:'epic',story:'story',spike:'spike',bug:'bug',initiative:'milestone'};
const STATUS={backlog:'backlog','in-progress':'in-progress',review:'review'};
// The label of BranchValet that means the same as a status of BMAD.
export const OWN={'in-progress':'status:in-progress',review:'status:in-review'};
const plainName=value=>typeof value==='string'&&value.length<=50&&!/[,\x00-\x1f\x7f]/.test(value);

// {types, status} with the names that the project changed, or problem when they do not fit
// with BranchValet's labels. Then those stay, because a wrong guess would mix two statuses.
export function ticketNames(tickets={}){
  const given=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  const types={...TYPES,...given(tickets.types)},own=given(tickets.status),status={};
  // A status that the project leaves out has the name of the one before it, as in BMAD.
  let last='';
  for(const state of Object.keys(STATUS))last=status[state]=Object.keys(own).length?own[state]??last:STATUS[state];
  const labels=[...Object.entries(status),...['epic','story','spike','bug'].map(name=>[name,types[name]]).filter(([,label])=>label!=='')];
  const wrong=labels.find(([,label])=>!plainName(label)||!label.trim());
  if(wrong)return {problem:'"'+wrong[0]+'" has no usable label.'};
  const lower=labels.map(([name,label])=>[name,label.trim().toLowerCase()]);
  const twice=lower.find(([,label],i)=>lower.findIndex(([,other])=>other===label)<i);
  if(twice)return {problem:'two of its names are the label "'+twice[1]+'".'};
  const taken=lower.find(([name,label])=>labelDefinitions.some(known=>known.name===label)&&OWN[name]!==label);
  if(taken)return {problem:'"'+taken[0]+'" is the label "'+taken[1]+'", which means something else in BranchValet.'};
  return {types:Object.fromEntries(['epic','story','spike','bug'].map(name=>[name,types[name].trim()])),milestones:types.initiative==='milestone',status:Object.fromEntries(Object.entries(status).map(([state,label])=>[state,label.trim()]))};
}

// paths: the files of BMAD in the repository. files: {path: text}. Returns null without BMAD 7.
export function describe(paths,files={}){
  const skill=SKILLS.find(folder=>paths.includes(folder+'/SKILL.md'));
  if(!skill||!SCRIPTS.every(path=>paths.includes(path)))return null;
  const problems=[],read=path=>{
    if(!files[path]?.trim())return {};
    try{return parseToml(files[path]);}catch(error){problems.push(path+' cannot be read: '+error.message+'.');return null;}
  };
  const store=read(STORE_FILE),tickets=store?.tickets||{},kind=typeof tickets.store==='string'&&tickets.store||'repo';
  // The names of another tracker, such as Jira, are not labels of GitHub.
  const names=store?ticketNames(['repo','github'].includes(kind)?tickets:{}):{problem:''};
  if(names.problem)problems.push(STORE_FILE+': '+names.problem);
  if(names.problem!==undefined)problems.push('BranchValet keeps its own status labels until that is corrected.');
  const review=read(DEV_FILE)?.workflow?.review;
  return {skill,store:kind,names:names.status?names:null,
    review:typeof review==='string'?review:'',problems};
}

// Returns {file, bmad, problems}. file is the copy on this computer, for the tools.
export async function readBmad({repo,base},{planning,run=exec,root}={}){
  const saved=join(repositoryFolder(repo,root),'bmad.json');
  // The project can have BMAD and not work with it here.
  if(!base||planning?.method==='none')return {file:saveText(repo,'bmad.json','null\n',root),bmad:null,problems:[]};
  const gh=async(...args)=>(await run('gh',args,{timeout:20000,maxBuffer:16<<20})).stdout;
  try{
    const wanted='^(_bmad/(scripts|method/scripts|custom)/[^/]+|[.](claude|agents)/skills/bmad-agent-dev/SKILL[.]md)$';
    const paths=JSON.parse(await gh('api','repos/'+repo+'/git/trees/'+encodeURIComponent(base)+'?recursive=1','--jq','[.tree[]|select(.type=="blob")|.path|select(test("'+wanted+'"))]')||'[]');
    let bmad=describe(paths);
    if(bmad){
      const files={};
      for(const path of [STORE_FILE,DEV_FILE])if(paths.includes(path))files[path]=await gh('api','repos/'+repo+'/contents/'+path+'?ref='+encodeURIComponent(base),'-H','Accept: application/vnd.github.raw+json');
      const labels=JSON.parse(await gh('label','list','--repo',repo,'--limit','1000','--json','name')).map(label=>label.name);
      // Labels from before. gh refuses to take off a label that the repository does not have.
      bmad={...describe(paths,files),old:labels.filter(name=>[...Object.values(OWN),'status:done'].includes(name.toLowerCase()))};
    }
    return {file:saveText(repo,'bmad.json',JSON.stringify(bmad)+'\n',root),bmad,problems:bmad?.problems||[]};
  }catch(error){
    // An empty repository has no files to list.
    if(/HTTP 40[49]/.test(String(error.stderr||error.message)))return {file:saveText(repo,'bmad.json','null\n',root),bmad:null,problems:[]};
    const last=savedBmad(saved);
    return {file:existsSync(saved)?saved:saveText(repo,'bmad.json','null\n',root),bmad:last,problems:['GitHub did not say whether '+repo+' uses BMAD 7. '+(last?'The last answer is used.':'BranchValet works as without it.')]};
  }
}
function savedBmad(file){try{return JSON.parse(readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}}
// The start passes the place on to every tool that it opens.
export const bmad=process.env.BRANCH_VALET_BMAD?savedBmad(process.env.BRANCH_VALET_BMAD):null;

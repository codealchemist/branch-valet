#!/usr/bin/env node
// Shows the BMAD stories of the project and the exact text that each one has as a GitHub
// issue. It only reads: no issue is created or changed. The text comes from the default
// branch on GitHub, or from an open pull request to see it before the merge.
import {execFile} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {apart,findPlan,parseEpics,readStories,storyIssue} from './bmad-stories.mjs';
import {chooseTree,readTree} from './bmad-tree.mjs';
import {bareRepository} from './git-transport.mjs';
import {requireMigrated} from './migrate.mjs';
import {clean} from './pr-model.mjs';
import {SHARED_FILE,settings} from './settings.mjs';
import {storyLabels} from './story-labels.mjs';
import {personOpen,personSteps} from './story-person.mjs';
import {statuses} from './status-labels.mjs';
import {stateRoot} from './state-root.mjs';

const exec=promisify(execFile);
const FILES=2000,BYTES=1<<20;
export function options(argv){
  const out={};
  for(let i=0;i<argv.length;i++){
    if(argv[i]==='--pr'){if(!/^[1-9]\d{0,9}$/.test(argv[++i]||''))throw Error('--pr needs the number of a pull request.');out.pull=Number(argv[i]);}
    else if(/^\d+\.\d+[a-z]?$/i.test(argv[i])&&!out.number)out.number=argv[i].toLowerCase();
    else throw Error('Usage: branch-valet stories [number] [--pr N], for example: branch-valet stories 2.1');
  }
  return out;
}

// The files of the default branch on GitHub, or of a pull request: {commit, paths, read,
// problems}. read(paths) gives [{path, text}].
export async function openFiles({repo,pull,run=exec,root=stateRoot()}){
  const {url,host,open}=bareRepository({repo,run,root});
  await open();
  const ref='refs/dispatch/stories/'+(pull?'pr-'+pull:'default');
  let source=pull&&'refs/pull/'+pull+'/head';
  if(!source){
    source=/^ref: (refs\/heads\/\S+)\tHEAD$/m.exec(await host('ls-remote','--symref',url,'HEAD'))?.[1];
    if(!source)throw Error(repo+' has no default branch with commits yet.');
  }
  await host('fetch','-q','--no-tags','--no-write-fetch-head',url,'+'+source+':'+ref);
  const commit=(await host('rev-parse','--verify',ref+'^{commit}')).trim(),problems=[];
  // Only regular files: a link could name another one.
  const sizes=new Map((await host('ls-tree','-r','-l','-z','--full-tree',commit)).split('\0').map(line=>/^100\d+ blob \S+ +(\d+)\t([\s\S]+)$/.exec(line)).filter(Boolean).map(([,size,path])=>[path,Number(size)]));
  async function read(paths){
    const out=[];
    if(paths.length>FILES)problems.push('Only the first '+FILES+' story files are read.');
    for(const path of paths.slice(0,FILES)){
      if(sizes.get(path)>BYTES){problems.push(path+' is larger than 1 MB, so it was left out.');continue;}
      out.push({path,text:await host('show',commit+':'+path)});
    }
    return out;
  }
  return {commit,paths:[...sizes.keys()],read,problems};
}
// {commit, plan, epics, problems} of the default branch, or of a pull request.
export async function readPlan({planning,...from}){
  const {commit,problems,...files}=await openFiles(from),found=await planOf(files,planning);
  return {commit,...found,problems:[...problems,...found.problems]};
}
// {plan, epics, problems} of any set of files.
export async function planOf({paths,read},planning){
  const plan=findPlan(paths,planning);
  // BMAD 7 keeps everything in one folder. With the epics of BMAD 6 in the setting, that wins.
  const tree=chooseTree(paths.filter(path=>!apart(path)),planning?.epics);
  if(tree.root||tree.problem){
    const found=tree.root?readTree(tree.root,await read(tree.files)):{epics:[],problems:[tree.problem]};
    return {plan:{...plan,tree:true,root:tree.root,roots:tree.roots},kind:found.kind,title:found.title,refined:found.refined,epics:found.epics,problems:found.problems};
  }
  let epics=await read(plan.epics);
  if(!planning?.epics){
    // Other documents can have "epics" in their name. The ones with stories count, or else with epics.
    const some=test=>epics.filter(({text})=>parseEpics(text).some(test)),written=some(epic=>epic.stories.length);
    epics=written.length?written:some(()=>true);plan.epics=epics.map(({path})=>path);
  }
  const files=await read(plan.files),[sprint]=await read(plan.sprint?[plan.sprint]:[]);
  const found=readStories({epics,files,sprint:sprint?.text});
  return {plan,epics:found.epics,problems:found.problems};
}

const count=(n,one,many=one+'s')=>n+' '+(n===1?one:many);
const undecided=story=>statuses.bmad&&['ready','waiting'].includes(story.state)?personOpen(personSteps(story),story.hitl):'';
export function stateText(story){
  if(undecided(story))return 'decide first';
  return (story.hitl&&['ready','waiting'].includes(story.state)?'for a person, ':'')+{detail:'needs detail: '+(story.tree?'without an approved file of its own':'only in the epics, without its own file'),ready:'ready',waiting:'ready, waits for story '+story.after,
    progress:'in progress',review:'in review',done:'done',check:'check it: '+story.problem}[story.state];
}
const where=(commit,pull)=>pull?'pull request #'+pull+' (not merged)':'the default branch, commit '+commit.slice(0,7);
// What the settings of the project still lack.
function advice({plan,planning}){
  if(planning?.method==='none')return ['This project chose not to plan with BMAD, in '+SHARED_FILE+'.'];
  if(planning)return [];
  if(plan.tree&&statuses.bmad)return [];
  if(plan.tree)return ['','To see the stories in the Issues console too, add this to '+SHARED_FILE+':',JSON.stringify({planning:{method:'bmad',...(plan.root?{epics:plan.root}:{})}})];
  const example={planning:{method:'bmad',...(plan.epics.length===1?{epics:plan.epics[0]}:{}),...(plan.stories?{stories:plan.stories}:{})}};
  return plan.epics.length||plan.files.length?['','The project does not say that it plans with BMAD, so these places were guessed. To set them, add this to '+SHARED_FILE+':',JSON.stringify(example)]:[];
}
export function listText({repo,commit,pull,plan,planning,epics,problems}){
  const lines=['BMAD stories of '+repo+', from '+where(commit,pull),''],stories=epics.flatMap(epic=>epic.stories);
  if(!stories.length){
    for(const problem of problems)lines.push('! '+problem);
    lines.push(plan.tree&&!plan.root?'So there is nothing to show yet.'
      :planning?.method==='bmad'?'No stories were found. Check the paths under "planning" in '+SHARED_FILE+'.'
      :epics.length?'No epic has written stories yet: '+epics.map(epic=>epic.epic).join(', ')+'.'
      :plan.installed?'BMAD is installed, but there are no stories yet.':'This project has no BMAD stories. BranchValet works without them.');
    return [...lines,...advice({plan,planning})].join('\n');
  }
  const width=Math.max(...stories.map(story=>story.title.length));
  for(const epic of epics.filter(epic=>epic.stories.length)){
    lines.push('Epic '+epic.epic+(epic.title?': '+epic.title:''));
    for(const story of epic.stories){
      const {problem}=storyIssue(story,{repo,commit,epic:epic.title});
      lines.push('  '+story.number.padEnd(5)+story.title.padEnd(Math.min(width,60))+'  '+(problem&&story.state!=='check'?'check it: '+problem:stateText(story)));
    }
    lines.push('');
  }
  const empty=epics.filter(epic=>!epic.stories.length).map(epic=>epic.epic);
  if(empty.length)lines.push('Without written stories: epic '+empty.join(', ')+'.');
  for(const problem of problems)lines.push('! '+problem);
  lines.push(count(stories.length,'story','stories')+', '+stories.filter(story=>story.state==='ready').length+' ready. Nothing was created on GitHub.',
    'To read the issue of one: branch-valet stories '+stories[0].number+(pull?' --pr '+pull:''));
  return [...lines,...advice({plan,planning})].join('\n');
}
export function issueText({repo,commit,pull,epics},number){
  const epic=epics.find(item=>item.stories.some(story=>story.number===number)),story=epic?.stories.find(item=>item.number===number);
  if(!story)throw Error('There is no story '+number+' in '+where(commit,pull)+'.');
  const {title,body,problem}=storyIssue(story,{repo,commit,epic:epic.title});
  const rule='-'.repeat(60),labels=storyLabels({...story,type:story.change,...(problem?{state:'check'}:{})}).join(', ')||'none for now';
  return ['Story '+number+' from '+where(commit,pull)+': '+stateText(story),...(problem?['! '+problem]:[]),...(undecided(story)?['! '+undecided(story)]:[]),
    'Title:  '+title,'Labels: '+labels,'Length: '+body.length.toLocaleString('en-US')+' characters',
    ...(story.change?[]:['It does not say its type of change, so you choose it when you create the issue.']),
    ...(story.after?['Once story '+story.after+' has an issue, the text ends with "Depends on #" and its number.']:[]),
    rule,body.trimEnd(),rule,'This is only a preview. Nothing was created on GitHub.'].join('\n');
}
// Terminal codes in a file of the repository must not reach the terminal.
const print=text=>console.log(text.replaceAll('\t','  ').split('\n').map(clean).join('\n'));

if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const [folder,...argv]=process.argv.slice(2);
  if(!folder){console.error('Usage: branch-valet stories [number] [--pr N]');process.exit(2);}
  let asked;
  try{asked=options(argv);}catch(error){console.error(error.message);process.exit(2);}
  requireMigrated();
  try{
    const repo=process.env.BRANCH_VALET_REPO||(await exec('gh',['repo','view','--json','nameWithOwner','--jq','.nameWithOwner'],{cwd:folder,timeout:15000})).stdout.trim();
    const {planning}=settings,found={repo,pull:asked.pull,planning,...await readPlan({repo,pull:asked.pull,planning})};
    if(process.env.BRANCH_VALET_NOTICE)console.error(clean(process.env.BRANCH_VALET_NOTICE));
    print(asked.number?issueText(found,asked.number):listText(found));
  }catch(error){console.error(clean(error.stderr||error.message).trim());process.exitCode=1;}
}

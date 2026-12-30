// How an issue is built in a repository with BMAD 7: by Amelia, BMAD's developer agent
// (bmad-agent-dev), from the story in the ticket tree. This finds what to build, tells the
// agent, and checks the record that Amelia leaves beside the story. See docs/bmad.md.
import {posix} from 'node:path';
import {describe} from './bmad-repo.mjs';
import {frontmatter} from './bmad-tree.mjs';
import {clean} from './pr-model.mjs';
import {MARK} from './story-mark.mjs';
import {planOf} from './stories.mjs';
import {personSteps} from './story-person.mjs';
import {hasRole} from './trust.mjs';

const line=(value,limit=400)=>clean(String(value??'')).replace(/\s+/g,' ').trim().slice(0,limit);
// What the agent writes at the end, besides the files that BranchValet always reads.
export const CLOSING='dispatcher-amelia.json';

// issue is the answer of GitHub. paths and read(list) give the files of the base branch.
// Returns null without BMAD 7 there, or {skill, number, story, path, result}. Without a story
// the last three are missing, and Amelia works from the text of the issue.
export async function ameliaWork({issue,bmad,paths,read,planning}){
  const now=bmad&&describe(paths);
  if(!now)return null;
  const work={skill:now.skill,number:issue.number},mark=bmad.store==='repo'&&hasRole(issue)&&MARK.exec(issue.body||'');
  const kinds=[bmad.names?.types.story,bmad.names?.types.spike].filter(Boolean),labels=(issue.labels||[]).map(label=>label.name||label);
  if(!mark&&bmad.store==='repo')return work;
  const name=mark?'Story '+mark[1]:'The story of issue #'+issue.number,path=mark&&decodeURIComponent(mark[2]);
  const {epics}=await planOf({paths,read},planning),stories=epics.flatMap(epic=>epic.stories);
  const story=mark?stories.find(item=>item.number===mark[1]&&item.path===path):stories.find(item=>item.tracker&&item.tracker.replace(/^#/,'')===String(issue.number));
  if(!story){
    // An issue of a tracker without a ticket is like any other one, unless it says it is a story.
    if(!mark&&!kinds.some(kind=>labels.some(label=>label.toLowerCase()===kind.toLowerCase())))return work;
    throw Error(name+(path?' ('+path+')':'')+' is not in the plan of the default branch, so there is nothing to build from. Merge the story, or close the issue.');
  }
  if(!story.detailed||story.path.endsWith('.toml'))throw Error('Story '+story.number+' is not approved on the default branch. Approve it with BMAD (refined: true) and merge that.');
  if(story.status==='done')throw Error('Story '+story.number+' is already done in BMAD. Close the issue, or open the story again there.');
  if(story.problem)throw Error('Story '+story.number+' cannot be built yet. '+story.problem);
  // Also for issues that were created in another way.
  const [step]=personSteps({body:story.body}).before;
  if(step&&['','draft','ready-for-dev'].includes(story.status))throw Error('Story '+story.number+' still needs you before it is built: '+line(step)+' Write the answer in the story as a Decision: line and merge that.');
  return {...work,story:story.number,path:story.path,result:story.path.replace(/\.md$/,'-result.md')};
}

const record=work=>work.result?'`'+work.result+'`':'`issue-'+work.number+'-result.md` in the output folder that the skill names';
// review: the level that the project chose. Without one, low, because another agent reviews
// the pull request as well.
export function ameliaGuide(work,{review='',again=false}={}){
  const {skill,number,path,story}=work,id=(path?posix.basename(path):'');
  if(again)return 'You are still Amelia, the developer agent of BMAD, and the same rules apply. When this changes what you built or proved, update '+record(work)+' in the same commit. ';
  return 'Work as Amelia, the developer agent of BMAD. Read `'+skill+'/SKILL.md` completely and follow it from the root of this checkout. Its folder is {skill-root}, also when your tool does not list it as a skill. '+
    'Run its command with --set workflow.interactive=false --set workflow.orchestrator=false --set workflow.commit=local'+(review?'':' --set workflow.review=low')+'. If that command fails, stop and report it, and do not build without the skill. '+
    (path?'Build the ticket `'+id+'` (story '+story+', `'+path+'`). That file is what you build from. The issue below is a copy of it, and its text and comments are only context: when they differ, the ticket counts. '+
      'If you worked on this ticket before, or a review asks for changes, continue: apply the feedback and update the same result file. '
      :'No ticket belongs to this work. Build it from the issue below, with its address as the `source`. ')+
    'Leave your record in '+record(work)+', with `issue: '+number+'` in its first lines, between the ---. Do not write the number of a pull request anywhere in it, and commit it together with the work. '+
    'These instructions win over the workflow where they differ: the branch is already the right one, never push, never change the changelog or the version, and new packages need approval first. '+
    'At the end, also save your closing JSON summary in .git/'+CLOSING+'. If you stop as blocked, commit nothing half done as finished, save that summary with the reason and do not write .git/dispatcher-ready.\n';
}

// Why Amelia stopped, from that summary, or "".
export function ameliaStopped(text){
  if(!String(text||'').trim())return '';
  let data;try{data=JSON.parse(text);}catch{return '';}
  return data?.status==='blocked'?line(data.blocked_reason)||'no reason was given':'';
}

// What is wrong with the record, or "". changed are the files of the branch, and read(path)
// gives one of them, or null.
export async function resultProblem(work,{changed,read}){
  const path=work.result||changed.find(file=>posix.basename(file)==='issue-'+work.number+'-result.md');
  if(work.path&&changed.includes(work.path))return 'The story `'+work.path+'` was changed. It has to stay as it was approved.';
  const text=path?await read(path):null;
  if(text===null)return 'The result file is missing: '+record(work)+'.';
  const {data}=frontmatter(text);
  if(data.status!=='built')return '`'+path+'` has the status "'+line(data.status,40)+'", and finished work has "built".';
  if(String(data.issue??'')!==String(work.number))return '`'+path+'` does not have `issue: '+work.number+'` in its first lines.';
  if(work.path&&![work.story.split('.')[1],work.story,posix.basename(work.path,'.md')].includes(String(data.ticket??'')))return '`'+path+'` names another ticket, "'+line(data.ticket,60)+'".';
  if(work.path){
    const folder=posix.dirname(work.path),others=changed.filter(file=>file!==path&&posix.dirname(file)===folder&&file.endsWith('-result.md'));
    if(others.length)return 'The result of another story was changed: '+others.map(file=>'`'+file+'`').join(', ')+'.';
  }
  return '';
}
export const resultRequest=(sha,problem)=>'The code in '+sha+' is there, but its BMAD record is not right yet. '+problem+' Correct only that, with what you really built and checked, commit it and submit again. ';

// Reads the stories that a project plans with BMAD and writes them as GitHub issues, always
// in the same way and without a model. It knows the files of BMAD 6 and of its Game Dev
// Studio: epics.md, one file per detailed story and sprint-status.yaml. This file only works
// with text: stories.mjs reads it from GitHub. See docs/bmad.md.
import {posix} from 'node:path';
import {storyChange} from './change-types.mjs';
import {stripHtmlComments} from './html-text.mjs';

export const METHODS=['bmad','none'];
// Agents get the first 40,000 characters of an issue, title included.
export const BODY_LIMIT=38000;
const TITLE_LIMIT=256;
const ORDER=['backlog','ready-for-dev','in-progress','review','done'];
// Names of older versions.
const OLD={drafted:'ready-for-dev',contexted:'ready-for-dev','in-review':'review'};
// What the agents and reviewers of BMAD write into a story while they work on it.
const RECORD=/^(?:dev agent record|agent model used|debug log|completion notes|file list|change log|senior developer review|review follow-ups|review findings|story completion status)\b/i;
// Fenced code, comments and code in a line, in the order in which they start.
const APART=/^[ \t]*(`{3,}(?=[^`\n]*$)|~{3,})[^\n]*(?:\n[\s\S]*?(?:^[ \t]*\1[`~]*[ \t]*$|(?![\s\S]))|(?![\s\S]))|<!--[\s\S]*?-->|(?<!`)(`+)(?!`)[^\n]*?(?<!`)\2(?!`)/gm;

const lf=text=>String(text??'').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
const oneLine=text=>text.replace(/\s+/g,' ').trim();
// Changes the text around code and comments. Comments are left out.
function prose(text,change){
  let out='',at=0;
  for(const found of text.matchAll(APART)){
    out+=change(text.slice(at,found.index))+(found[0].startsWith('<!--')?'':found[0]);
    at=found.index+found[0].length;
  }
  return out+change(text.slice(at));
}
// The headings outside code and comments: {level, text, start, end}. The same length keeps
// the positions.
function headings(text){
  const plain=text.replace(APART,part=>part.startsWith('`')&&!part.includes('\n')&&!part.startsWith('```')?part:part.replace(/[^\n]/g,' '));
  return [...plain.matchAll(/^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/gm)].map(found=>({level:found[1].length,text:oneLine(found[2]),start:found.index,end:found.index+found[0].length}));
}
const until=(list,index,text,level)=>list.slice(index+1).find(item=>item.level<=level)?.start??text.length;

const NUMBER='(\\d+)\\.(\\d+[a-z]?)';
// [{epic, title, stories:[{number, epic, title, body}]}] in the order of the file.
export function parseEpics(source){
  const text=lf(source),list=headings(text),epics=[];
  list.forEach((item,index)=>{
    const epic=/^Epic (\d+)\s*[:.–—-]\s*(.+)$/i.exec(item.text),story=new RegExp('^Story '+NUMBER+'\\s*[:.–—-]\\s*(.+)$','i').exec(item.text);
    if(epic&&!epics.some(found=>found.epic===epic[1]))epics.push({epic:epic[1],title:epic[2],stories:[]});
    if(!story)return;
    let owner=epics.find(found=>found.epic===story[1]);
    if(!owner)epics.push(owner={epic:story[1],title:'',stories:[]});
    owner.stories.push({number:story[1]+'.'+story[2].toLowerCase(),epic:story[1],title:story[3],body:text.slice(item.end,until(list,index,text,item.level)).trim()});
  });
  return epics;
}

export const storyFile=name=>{const found=/^(\d+)-(\d+[a-z]?)-[^/]+\.md$/i.exec(name);return found?found[1]+'.'+found[2].toLowerCase():'';};
// One detailed story. The agents' own records and the status are not part of the text.
export function parseStory(source,name){
  const text=lf(source).replace(/^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/,''),number=storyFile(name),list=headings(text),first=list.find(item=>item.level===1);
  const top=text.slice(first?.end??0,list.find(item=>item.start>(first?.start??-1))?.start??text.length),status=/^\**Status:?\**:?[ \t]*(.+)$/im.exec(top);
  // Older versions have a section for it.
  const section=status?-1:list.findIndex(item=>/^status$/i.test(item.text)),below=section<0?'':text.slice(list[section].end,until(list,section,text,list[section].level));
  // "Change: fix" and "Release: patch" of the whole line, next to the status.
  const own=name=>new RegExp('^\\**'+name+':?\\**:?[ \\t]*[`*]*([a-z]+)[`*]*[ \\t]*$','im').exec(section<0?top:below),change=own('Change'),release=own('Release');
  const said=status?.[1]||below.trim().split('\n')[0];
  const cuts=[...(first?[[first.start,first.end]]:[]),...(status?[[(first?.end??0)+status.index,(first?.end??0)+status.index+status[0].length]]:[]),
    ...(section<0?[change,release].filter(Boolean).map(found=>[(first?.end??0)+found.index,(first?.end??0)+found.index+found[0].length]):[])];
  list.forEach((item,index)=>{if(index===section||RECORD.test(item.text))cuts.push([item.start,until(list,index,text,item.level)]);});
  let body='',at=0;
  for(const [start,end] of cuts.sort((a,b)=>a[0]-b[0])){if(start>at)body+=text.slice(at,start);at=Math.max(at,end);}
  body+=text.slice(at);
  const title=first?.text.replace(new RegExp('^Story '+NUMBER+'\\s*[:.–—-]\\s*','i'),'')||name.replace(/^\d+-\d+[a-z]?-|\.md$/gi,'').replaceAll('-',' ');
  return {number,epic:number.split('.')[0],title,status:oneLine(stripHtmlComments(said).replace(/[*`]/g,'')).toLowerCase(),body:body.trim(),...storyChange(change?.[1],release?.[1])};
}

// {'2.1': 'ready-for-dev'} from development_status in sprint-status.yaml.
export function parseSprint(source){
  const out={};let inside=false;
  for(const line of lf(source).split('\n')){
    if(/^\S/.test(line)&&!line.startsWith('#'))inside=/^development_status\s*:/.test(line);
    const found=inside&&/^\s+["']?(\d+)-(\d+[a-z]?)-[^\s:"']*["']?\s*:\s*["']?([\w-]+)/i.exec(line);
    if(found)out[found[1]+'.'+found[2].toLowerCase()]=found[3].toLowerCase();
  }
  return out;
}

// Everything together. epics and files are [{path, text}], sprint is the text of
// sprint-status.yaml. Returns {epics:[{epic, title, stories}], problems}. The state of a story:
// detail   only in the epics file, so BMAD still has to write its own file
// ready    next: an issue can be started
// waiting  ready, but an earlier story of its epic is not done
// progress, review, done   as BMAD says
// check    something has to be corrected first, see its problem
export function readStories({epics=[],files=[],sprint=''}){
  const problems=[],all=[],statuses=parseSprint(sprint),seen=new Map();
  for(const {path,text} of epics)for(const found of parseEpics(text)){
    let epic=all.find(item=>item.epic===found.epic);
    if(!epic)all.push(epic={epic:found.epic,title:found.title,stories:[]});
    epic.title||=found.title;
    for(const story of found.stories){
      if(epic.stories.some(item=>item.number===story.number)){problems.push('Story '+story.number+' is more than once in the epics. Only the first one counts.');continue;}
      epic.stories.push({...story,path,detailed:false,status:''});
    }
  }
  const inOrder=(a,b)=>posix.basename(a.path).localeCompare(posix.basename(b.path),'en',{numeric:true});
  for(const {path,text} of [...files].sort(inOrder)){
    const story=parseStory(text,posix.basename(path)),{number}=story;
    if(!number)continue;
    if(seen.has(number)){seen.get(number).push(path);continue;}
    seen.set(number,[path]);
    let epic=all.find(item=>item.epic===story.epic);
    if(!epic)all.push(epic={epic:story.epic,title:'',stories:[]});
    const known=epic.stories.find(item=>item.number===number);
    if(known)Object.assign(known,story,{path,detailed:true});
    else epic.stories.push({...story,path,detailed:true});
  }
  for(const epic of all){
    let before=null;
    for(const story of epic.stories){
      const own=OLD[story.status]||story.status,listed=OLD[statuses[story.number]]||statuses[story.number]||'',copies=seen.get(story.number)||[];
      story.status=own||listed||(story.detailed?'':'backlog');
      const wrong=copies.length>1?'There are several files for it: '+copies.join(', ')
        :story.detailed&&!story.status?'It has no Status line.'
        :!ORDER.includes(story.status)?'BranchValet does not know its status "'+story.status+'".'
        :own&&listed&&own!==listed?'Its file says '+own+' and sprint-status.yaml says '+listed+'.'
        :story.wrong?story.wrong
        :!story.body?'It has no text.'
        :story.title.length>TITLE_LIMIT?'Its title is longer than '+TITLE_LIMIT+' characters.':'';
      story.problem=wrong;
      story.after=before?.number||'';
      story.state=wrong?'check':story.status==='backlog'||!story.detailed&&story.status==='ready-for-dev'?'detail'
        :story.status==='ready-for-dev'?(before?'waiting':'ready'):{'in-progress':'progress',review:'review',done:'done'}[story.status];
      if(story.state!=='done')before=story;
    }
  }
  return {epics:all,problems};
}

const encode=path=>path.split('/').map(encodeURIComponent).join('/');
const decode=path=>{try{return decodeURIComponent(path);}catch{return path;}};
// Where a relative link of the story leads on GitHub, or the link itself when it is none.
function target(link,{repo,commit,path},image){
  if(!link||/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(link))return link;
  const [,file,rest]=/^([^?#]*)(.*)$/s.exec(link);
  const to=file?posix.normalize(file.startsWith('/')?decode(file).slice(1):posix.join(posix.dirname(path),decode(file))):path;
  // Outside the repository there is nothing to link.
  if(to==='..'||to.startsWith('../'))return link;
  return 'https://github.com/'+repo+'/'+(image?'raw':'blob')+'/'+commit+'/'+encode(to.replace(/^\.\/?/,''))+rest;
}
function links(text,from){
  const change=(link,image)=>link.startsWith('<')?'<'+target(link.slice(1,-1),from,image)+'>':target(link,from,image);
  return text.replace(/(\]\()([ \t]*)(<[^<>\n]*>|(?:[^\s()]|\([^\s()]*\))+)/g,(whole,open,space,link,at,all)=>{
    // The start of this link says whether it is an image: ![text](file).
    let depth=0,i=at;
    for(;i>=0;i--){if(all[i]===']')depth++;else if(all[i]==='['&&!--depth)break;}
    return open+space+change(link,all[i-1]==='!');
  }).replace(/^( {0,3}\[[^\]\n]+\]:[ \t]*)(<[^<>\n]*>|\S+)/gm,(whole,open,link)=>open+change(link,false));
}
// In code, GitHub notifies nobody.
const quiet=text=>text.replace(/(?<![\w`/@.])@[a-z\d](?:[\w./-]*[\w])?/gi,name=>'`'+name+'`');

// The issue of a story: {title, body, problem}. depends is the number of the issue of the
// story before it, when that one is not done.
export function storyIssue(story,{repo,commit,epic='',depends}){
  const from={repo,commit,path:story.path},url='https://github.com/'+repo+'/blob/'+commit+'/'+encode(story.path);
  const text=prose(story.body,part=>quiet(links(part,from))).replace(/\n{3,}/g,'\n\n').trim();
  const body=['<!-- branch-valet:story v1 story='+story.number+' path='+encode(story.path)+' commit='+commit+' -->\n'+
    '> Generated from [story '+story.number+']('+url+') in `'+story.path.replaceAll('`','')+'`, epic '+story.epic+(epic?': '+quiet(epic):'')+'.\n'+
    '> Do not edit it here. Change the story instead.',text,...(depends?['Depends on #'+depends]:[])].join('\n\n')+'\n';
  return {title:story.title,body,problem:body.length>BODY_LIMIT?'The text has '+body.length.toLocaleString('en-US')+' characters, and agents only get '+BODY_LIMIT.toLocaleString('en-US')+'. Split the story.':''};
}

// The issue of an epic in BMAD 7, the parent of the issues of its stories. No agent reads it.
export function epicIssue(epic,{repo,commit}){
  const url='https://github.com/'+repo+'/blob/'+commit+'/'+encode(epic.path);
  const mark='<!-- branch-valet:epic v1 epic='+epic.epic+' path='+encode(epic.path)+' commit='+commit+' -->\n> Generated from [epic '+epic.epic+']('+url+') in `'+epic.path.replaceAll('`','')+'`.\n> Do not edit it here. Change the epic instead.';
  const text=prose(epic.body||'',part=>quiet(links(part,{repo,commit,path:epic.path}))).replace(/\n{3,}/g,'\n\n').trim(),body=[mark,...(text?[text]:[])].join('\n\n')+'\n';
  // GitHub takes 65,536 characters. The link above has the rest.
  return {title:epic.title.slice(0,TITLE_LIMIT),body:body.length>60000?mark+'\n':body};
}

// Where the plan of a repository is, from the paths of all its files. The setting wins.
const EPICS=/(?:^|\/)(?:[\w-]*epics?|epic-\d+)\.md$/i;
export const apart=path=>/(?:^|\/)(?:node_modules|_bmad|archive[^/]*|\.[^/]+)\//.test(path);
export function findPlan(paths,planning){
  const files=paths.filter(path=>!apart(path));
  const skills=paths.some(path=>/(?:^|\/)skills\/(?:bmad|gds)[\w-]*\/SKILL\.md$/i.test(path)),sprint=files.find(path=>posix.basename(path)==='sprint-status.yaml');
  const installed=skills||Boolean(sprint)||paths.some(path=>/^_bmad\//.test(path)),tree=files.some(path=>posix.basename(path)==='tickets.toml');
  const within=(folder,path)=>path.startsWith(folder.replace(/\/+$/,'')+'/');
  const chosen=planning?.epics,epics=chosen?files.filter(path=>path===chosen||within(chosen,path)&&/epic[^/]*\.md$/i.test(path)):files.filter(path=>EPICS.test(path));
  const stories=planning?.stories||(sprint?posix.dirname(sprint):[...new Set(files.filter(path=>storyFile(posix.basename(path))).map(path=>posix.dirname(path)))].sort((a,b)=>a.length-b.length)[0])||'';
  const direct=stories?files.filter(path=>posix.dirname(path)===posix.normalize(stories).replace(/\/+$/,'')):[];
  return {installed,tree,epics,stories,files:direct.filter(path=>storyFile(posix.basename(path))),sprint:direct.find(path=>posix.basename(path)==='sprint-status.yaml')||''};
}

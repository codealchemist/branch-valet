// What a release contains: the level of each merged pull request, the next version and
// the texts. It only works on data. release.mjs reads GitHub and Git, and asks the agent.
import {commitType,isType,labelledType,mainType,olderType,severalTypes,typeKind,typeLevel} from './change-types.mjs';
import {clean} from './pr-model.mjs';
import {compareVersions,heading,plainVersion} from './release-guard.mjs';

export const RELEASE_LEVELS=['major','minor','patch'];
export const RELEASE_BRANCH='release/v';
// A pull request as gh lists it. One from a fork is never a release.
export const isReleasePr=pr=>!pr.isCrossRepository&&String(pr.headRefName||'').startsWith(RELEASE_BRANCH);
export const RELEASE_CONFIG='.branch-valet/release.json';
export const CHANGELOG='CHANGELOG.md';
const SECTIONS=[['breaking','Breaking changes'],['feature','Features'],['fix','Fixes'],['maintenance','Maintenance']];
const count=(n,word)=>n+' '+word+(n===1?'':'s');
const highest=levels=>RELEASE_LEVELS.find(level=>levels.includes(level));

// The project's own settings, from its base branch. All of them are optional.
export function parseConfig(text){
  if(!text)return {labels:{},breaking:'an incompatible change for the people who use it',deploy:'',start:''};
  let data;
  try{data=JSON.parse(text);}catch{throw Error(RELEASE_CONFIG+' is not valid JSON.');}
  const {labels={},breaking,deploy,start}=data||{};
  for(const [name,level] of Object.entries(labels))if(!RELEASE_LEVELS.includes(level))throw Error(RELEASE_CONFIG+': the level of the label "'+name+'" must be major, minor or patch.');
  for(const [name,value] of Object.entries({breaking,deploy,start}))if(value!==undefined&&(typeof value!=='string'||value.length>300||/[\r\n]/.test(value)))throw Error(RELEASE_CONFIG+': "'+name+'" must be one line of text.');
  if(start&&!/^[a-f0-9]{7,40}$/.test(start))throw Error(RELEASE_CONFIG+': "start" must be a commit.');
  return {labels,breaking:breaking||'an incompatible change for the people who use it',deploy:deploy||'',start:start||''};
}

// "feat(map)!: text" gives its type of change and whether it breaks something.
function conventional(message){
  const [subject]=String(message).split('\n'),[,word,bang]=/^([a-z]+)(?:\([^)]*\))?(!)?: \S/.exec(subject)||[],type=commitType(word);
  const breaking=/^BREAKING[ -]CHANGE: \S/m.test(message);
  return type?{type,word,breaking:Boolean(bang)||breaking}:breaking?{breaking}:null;
}

// The type of a pull request and what says it, or undefined. The first of these decides: its
// own type: label, the one of its issues, the commit types, then older labels such as bug.
function typeFrom(pr,commits,issues){
  for(const [place,names] of [['the pull request',pr.labels],[pr.issues.length>1?'its issues':'its issue',issues]]){
    const type=labelledType(names);
    if(type)return {type,why:(severalTypes(names)?'several types, so ':'')+'type:'+type+' on '+place};
  }
  // One commit of many with a type says nothing about the others.
  const [title,...found]=commits,typed=title?.type?[title]:found.length&&found.every(item=>item?.type)?found:[];
  if(typed.length){const type=mainType(typed.map(item=>item.type));return {type,commit:true,why:'commit type '+typed.find(item=>item.type===type).word};}
  const old=olderType([...pr.labels,...issues]);
  return old&&{type:old.type,why:'label '+old.label};
}
// pr: {title, labels, issues: [{labels}], messages: [of its commits]}. labels: the levels that
// the project gives to its own labels. Returns {type, level, kind, why}, where type and kind
// are missing if only the level is known, or null when nothing says either. The type gives
// the section, and a release: label only the level, unless the change breaks something.
export function signal(pr,labels={}){
  const issues=pr.issues.flatMap(issue=>issue.labels),commits=[pr.title,...pr.messages].map(conventional),found=typeFrom(pr,commits,issues);
  const result=(level,why)=>({type:found?.type,level,kind:level==='major'?'breaking':found&&typeKind(found.type),why});
  for(const [place,names] of [['the pull request',pr.labels],['its issue',issues]]){
    const set=[...RELEASE_LEVELS,'none'].find(level=>names.includes('release:'+level));
    if(set)return result(set,'release:'+set+' on '+place+(found?', '+found.why:''));
  }
  if(commits.some(item=>item?.breaking))return result('major','a commit marked as breaking');
  const known=[...new Set([...pr.labels,...issues])].filter(name=>Object.hasOwn(labels,name)),level=highest(known.map(name=>labels[name]));
  if(level&&!found?.commit)return result(level,'label '+known.find(name=>labels[name]===level)+(found&&!found.why.startsWith('label ')?', '+found.why:''));
  return found?result(typeLevel(found.type),found.why):null;
}
// A commit that no pull request brought.
export function commitSignal(message){
  const item=conventional(message);
  return item?.breaking?{level:'major',why:'a commit marked as breaking'}:item?{level:typeLevel(item.type),why:'commit type '+item.word}:{level:'patch',why:'no type'};
}

const VERSION=/^(\d+)\.(\d+)\.(\d+)$/;
export {compareVersions,plainVersion};
export function nextVersion(version,level){
  const [major,minor,patch]=VERSION.exec(version).slice(1).map(Number);
  return level==='major'?major+1+'.0.0':level==='minor'?major+'.'+(minor+1)+'.0':major+'.'+minor+'.'+(patch+1);
}
// The level of the whole release. forced is the release: label of the release PR.
// Before 1.0.0 anything may change, so a breaking change only raises the minor number.
export function chooseLevel({version,prs,others=[],forced}){
  const levels=[...prs.map(pr=>pr.level),...others.map(item=>item.level)],found=highest(levels);
  if(forced)return {level:forced,why:'the label release:'+forced+' on this pull request'};
  if(!found)return {level:undefined,why:'nothing in it changes the version'};
  const from=prs.filter(pr=>pr.level===found),why=from.length?count(from.length,'pull request')+' at this level':'commits without a pull request';
  return found==='major'&&version.startsWith('0.')?{level:'minor',why:why.replace('at this level','with a breaking change')+'. Before 1.0.0 that raises the minor number. release:major on this pull request makes it 1.0.0'}:{level:found,why};
}

// Text that an agent or a title brings into Markdown on GitHub. A mention would notify
// someone, and "fixes #12" in a pull request would close that issue.
export function plainText(value,limit){
  const text=clean(value).replace(/\s+/g,' ').replace(/\S+@[\w-]+\.\w[\w.-]*/g,'[address]').replace(/https?:\/\/\S+/g,'').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/[`*~|\\]|\[(?!address\])|(?<!\[address)\]/g,'').replace(/#(?=\d)/g,'').replace(/\bGH-(?=\d)/gi,'').replace(/@(?=\w)/g,'').replace(/ {2,}/g,' ').trim();
  return text.length>limit?text.slice(0,limit-1).trimEnd()+'…':text;
}

// The entry of the changelog. The facts come from GitHub. The agent only wrote the
// summary and the line of each pull request.
export function changelogEntry({repo,version,date,summary,prs,others=[]}){
  const url='https://github.com/'+repo,link=(path,name)=>'['+name+']('+url+'/'+path+')';
  const row=pr=>'- **'+plainText(pr.title,200)+'** (PR '+link('pull/'+pr.number,'#'+pr.number)+
    (pr.issues.length?', issue'+(pr.issues.length===1?' ':'s ')+pr.issues.map(issue=>link('issues/'+issue.number,'#'+issue.number)).join(', '):'')+'): '+pr.line;
  const parts=['## v'+version+' ('+date+')',summary];
  for(const [kind,title] of SECTIONS){
    const rows=prs.filter(pr=>pr.kind===kind).sort((a,b)=>b.number-a.number).map(row);
    if(rows.length)parts.push('### '+title+'\n\n'+rows.join('\n'));
  }
  if(others.length)parts.push('### Other commits\n\n'+others.map(item=>'- '+plainText(item.subject,200)+' ('+link('commit/'+item.sha,item.sha.slice(0,7))+')').join('\n'));
  return parts.filter(Boolean).join('\n\n')+'\n';
}
// Puts the entry above the ones of earlier versions.
export function addEntry(changelog,entry,version){
  if(!changelog?.trim())return '# Changelog\n\nEvery release of this project, the newest first.\n\n'+entry;
  const lines=changelog.replace(/\r\n/g,'\n').split('\n');
  if(lines.some(line=>heading(line)===version))throw Error(CHANGELOG+' already has an entry for '+version+'.');
  const at=lines.findIndex(heading);
  if(at<0)return changelog.replace(/\r\n/g,'\n').trimEnd()+'\n\n'+entry;
  return [...lines.slice(0,at),...entry.trimEnd().split('\n'),'',...lines.slice(at)].join('\n');
}
// The same changelog with another version in the heading of one entry. The date and
// every edit stay.
export function renameEntry(changelog,from,to){
  const lines=String(changelog||'').replace(/\r\n/g,'\n').split('\n'),at=lines.findIndex(line=>heading(line)===from);
  if(at<0)return '';
  if(lines.some(line=>heading(line)===to))throw Error(CHANGELOG+' already has an entry for '+to+'.');
  lines[at]=lines[at].replace(from,()=>to);
  return lines.join('\n');
}
export const headingOf=(changelog,version)=>String(changelog||'').split('\n').find(line=>heading(line)===version)?.trim();
// The text of one version, without its heading. Edits that you made in the pull request count.
export function entryOf(changelog,version){
  const lines=String(changelog||'').replace(/\r\n/g,'\n').split('\n'),at=lines.findIndex(line=>heading(line)===version);
  if(at<0)return '';
  const end=lines.findIndex((line,i)=>i>at&&/^## /.test(line));
  return lines.slice(at+1,end<0?undefined:end).join('\n').trim();
}

const BODY=60000;
const CHOSEN=/<!-- branch-valet-version: (\d+\.\d+\.\d+) -->/;
// The version that the owner chose for this release, kept in its description.
export const chosenIn=body=>CHOSEN.exec(body||'')?.[1];
const MARK=/<!-- branch-valet-release: ([\d,]*) -->/;
export const listedIn=body=>(MARK.exec(body||'')?.[1]||'').split(',').filter(Boolean).map(Number);
// The description of the release pull request. It says nothing about how single levels
// were found: the owner does not want that there.
// chosen: the owner set the exact version, whatever the changes say.
export function releaseBody({entry,previous,version,level,why,prs,checks,chosen}){
  const top=[
    'Merging this pull request approves the release. BranchValet then tags the merge commit and creates the GitHub release. It does not deploy anything.',
    chosen?'**'+previous+' → '+version+'**, the version that you chose. '+(level?'The changes alone would make it '+nextVersion(previous,level)+' ('+level+').':'The changes alone would not need a new version.'):'**'+previous+' → '+version+' ('+level+')**, because of '+why+'. To change it, press **R** in the Issues console and then **v**, or put `release:major`, `release:minor` or `release:patch` on this pull request.',
    '**Checks:** '+checks
  ].join('\n\n')+'\n\n';
  const mark='\n<!-- branch-valet-release: '+prs.map(pr=>pr.number).join(',')+' -->'+(chosen?'\n<!-- branch-valet-version: '+version+' -->':''),room=BODY-top.length-mark.length;
  return top+(entry.length>room?entry.slice(0,entry.lastIndexOf('\n',room))+'\n\nThe rest is in `'+CHANGELOG+'`.\n':entry)+mark;
}

// What the agent answers for some pull requests: each one once and no others.
export function parseNotes(text,numbers){
  const source=String(text);let data;
  try{data=JSON.parse(source.slice(source.indexOf('{'),source.lastIndexOf('}')+1));}catch{throw Error('The agent did not answer with readable notes.');}
  const list=Array.isArray(data?.prs)?data.prs:[],notes=new Map();
  for(const item of list){
    const line=plainText(typeof item?.line==='string'?item.line:'',300);
    if(!numbers.includes(item?.number)||notes.has(item.number)||!line||!isType(item.type)||typeof item.breaking!=='boolean')throw Error('The agent answered with a wrong or repeated pull request, or without its text or type.');
    notes.set(item.number,{line,type:item.type,breaking:item.breaking,reason:plainText(typeof item.reason==='string'?item.reason:'',250)});
  }
  const missing=numbers.filter(number=>!notes.has(number));
  if(missing.length)throw Error('The agent left out '+missing.map(number=>'PR '+number).join(', ')+'.');
  return notes;
}
export function parseSummary(text){
  const source=String(text);let data;
  try{data=JSON.parse(source.slice(source.indexOf('{'),source.lastIndexOf('}')+1));}catch{throw Error('The agent did not answer with a readable summary.');}
  const summary=(Array.isArray(data?.summary)?data.summary:[data?.summary]).filter(part=>typeof part==='string').map(part=>plainText(part,900)).filter(Boolean).slice(0,3).join('\n\n');
  if(!summary)throw Error('The agent did not write a summary.');
  return summary;
}

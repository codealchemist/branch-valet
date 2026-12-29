// The type of a change: what kind of work an issue, a story or a pull request is. It decides
// the section of the changelog and, unless a release: label says otherwise, how much the
// next version goes up. It is a label, so everyone sees it and can change it.
export const CHANGE_TYPES=['feature','fix','refactor','docs','chore'];
const TYPES={
  feature:{name:'Feature',kind:'feature',level:'minor',means:'something new that people can do or see'},
  fix:{name:'Fix',kind:'fix',level:'patch',means:'something that worked wrong and now works, or works faster'},
  refactor:{name:'Refactor',kind:'maintenance',level:'none',means:'code reorganized, moved or removed without a change that people notice'},
  docs:{name:'Docs',kind:'maintenance',level:'none',means:'only documentation, plans, specifications or stories'},
  chore:{name:'Chore',kind:'maintenance',level:'none',means:'tools, tests, dependencies, builds, CI or settings of the project'}
};
export const typeName=type=>TYPES[type].name;
export const typeLevel=type=>TYPES[type].level;
export const typeKind=type=>TYPES[type].kind;
export const isType=type=>CHANGE_TYPES.includes(type);
export const typeLabel=type=>'type:'+type;
// One line for each type, for the prompts of agents.
export const typeGuide=()=>CHANGE_TYPES.map(type=>type+' is '+TYPES[type].means).join('. ')+'.';

// With several, the one that says most about a change for the people who use it.
const FIRST=['feature','fix','refactor','chore','docs'];
export const mainType=types=>FIRST.find(type=>types.includes(type));
// Labels that said this before there were type: labels. enhancement comes last, because
// GitHub offers it for any kind of work.
const OLD=[['fix',['bug','fix']],['refactor',['cleanup','refactor']],['docs',['documentation','docs']],['chore',['chore']],['feature',['feature','enhancement']]];

const own=labels=>CHANGE_TYPES.filter(type=>labels.includes(typeLabel(type)));
export const labelledType=labels=>mainType(own(labels));
export const severalTypes=labels=>own(labels).length>1;
// {type, label}, or undefined.
export function olderType(labels){
  const lower=labels.map(name=>name.toLowerCase());
  for(const [type,names] of OLD){const label=names.find(name=>lower.includes(name));if(label)return {type,label};}
}
// The type that the labels of an issue or a pull request say, or undefined.
export const typeOf=labels=>labelledType(labels)||olderType(labels)?.type;

// What a BMAD story says about its change: {change, release, wrong}. "change" is the type and
// "release" the level, which few stories need. wrong says what BranchValet does not know.
const LEVELS=['major','minor','patch','none'];
export function storyChange(change='',release=''){
  const type=String(change).trim().toLowerCase(),level=String(release).trim().toLowerCase();
  const wrong=type&&!isType(type)?'BranchValet does not know its change "'+type.slice(0,40)+'". It can be '+CHANGE_TYPES.join(', ')+'.'
    :level&&!LEVELS.includes(level)?'BranchValet does not know its release "'+level.slice(0,40)+'". It can be '+LEVELS.join(', ')+'.':'';
  return {change:isType(type)?type:'',release:LEVELS.includes(level)?level:'',wrong};
}

// Commit types that say it too, as in "fix(map): text".
const COMMITS={feat:'feature',fix:'fix',perf:'fix',refactor:'refactor',docs:'docs',style:'chore',test:'chore',build:'chore',ci:'chore',chore:'chore',revert:'chore'};
export const commitType=word=>Object.hasOwn(COMMITS,word)?COMMITS[word]:undefined;
// The type of a pull request, from its own labels, its issues and its title. Its commits are
// not read here, so the release can still find one where this finds none.
export const pullType=(title,labels,issues=[])=>labelledType(labels)||labelledType(issues)||commitType(/^([a-z]+)(?:\([^)]*\))?!?: \S/.exec(title||'')?.[1])||olderType([...labels,...issues])?.type;

// The labels to change so that an item has this type and no other type: label. Older labels
// such as enhancement stay: they are yours.
export const typeChange=(labels,type)=>({add:labels.includes(typeLabel(type))?[]:[typeLabel(type)],remove:own(labels).filter(other=>other!==type).map(typeLabel)});

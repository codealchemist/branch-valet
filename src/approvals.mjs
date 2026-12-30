import {isDeepStrictEqual as same} from 'node:util';
import {instructions} from './agent-adapters.mjs';
import {randomUUID} from 'node:crypto';
import {clean} from './pr-model.mjs';

export function requests(value){
  if(!Array.isArray(value)||!value.length||value.length>30)throw Error('Request 1–30 packages.');
  const names=new Set();
  return value.map(item=>{
    const {name,version,reason,dev=false}=item;
    if(typeof name!=='string'||name.length>214||!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)||
      typeof version!=='string'||version.length>80||!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version)||
      typeof dev!=='boolean'||typeof reason!=='string'||!reason.trim()||reason.length>600||names.has(name))
      throw Error('Each dependency needs a unique registry name, exact version, dev boolean and short reason.');
    names.add(name);
    return {name,version,dev,reason:clean(reason).replace(/\s+/g,' ').trim()};
  });
}

// "overrides" of package.json replace versions that other packages bring. One entry for
// each replaced version, for your approval: {name: 'parent > child', version, override}.
export function overrideItems(value={}){
  const items=[],wrong=()=>{throw Error('"overrides" in package.json needs package names with exact versions, such as {"parent":{"child":"1.2.3"}}, at most 30. Aliases, ranges, addresses and files are refused.');};
  const walk=(entry,path)=>{
    if(!entry||typeof entry!=='object'||Array.isArray(entry)||path.length>5)wrong();
    for(const [key,to] of Object.entries(entry)){
      const own=key==='.'&&path.length;
      if(!own&&(key.length>214||!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[\w.^~<>=|* -]+)?$/.test(key)))wrong();
      const at=own?path:[...path,key];
      if(typeof to!=='string'){walk(to,at);continue;}
      if(to.length>80||!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(to)||items.length===30)wrong();
      items.push({name:at.join(' > '),version:to,dev:false,override:true,
        reason:'Override in package.json. '+at.at(-1)+(at.length>1?' gets this version inside '+at.slice(0,-1).join(' > '):' gets this version everywhere')+', whatever its package asks for.'});
    }
  };
  walk(value,[]);
  return items;
}
export const sameOverrides=(a,b)=>same(JSON.parse(a[0]).overrides||{},JSON.parse(b[0]).overrides||{});
// The pair with the overrides of another one.
export function withOverrides(pair,from){
  if(sameOverrides(pair,from))return pair;
  const {overrides,...pkg}=JSON.parse(pair[0]),old=JSON.parse(from[0]).overrides;
  return [JSON.stringify({...pkg,...(old?{overrides:old}:{})},null,2)+'\n',pair[1]];
}
// The manifests of a project that has none yet.
export const noManifests=repo=>{
  const name=repo.split('/').at(-1).toLowerCase().replace(/[^a-z0-9._-]/g,'-').replace(/^[._-]+/,'')||'project';
  return [JSON.stringify({name,private:true},null,2)+'\n',JSON.stringify({name,lockfileVersion:3,requires:true,packages:{'':{name}}},null,2)+'\n'];
};
// Allow a subset of trusted direct requirements and unchanged lock entries.
// Scripts are reviewed separately and never used by the dependency installer.
// The version of the project has a rule of its own, in release-guard.mjs.
// fresh: the base has no package.json yet, so the agent writes its other fields.
// asking: the work is not finished, so its overrides can still wait for your approval.
export function validateChange(before,after,{fresh=false,asking=false}={}){
  if(!asking&&!sameOverrides(before,after)){
    overrideItems(JSON.parse(after[0]).overrides);
    throw Error('The "overrides" of package.json were not approved. Request them through the dispatcher, together with the packages.');
  }
  const [pkg,lock]=before.map(JSON.parse),[next,newLock]=after.map(JSON.parse);
  for(const data of [pkg,next,lock,newLock,lock.packages[''],newLock.packages['']])delete data.version;
  delete pkg.overrides;delete next.overrides;
  const subset=(old={},now={})=>Object.entries(now).every(([key,v])=>Object.hasOwn(old,key)&&same(old[key],v));
  function strip(old,now){
    for(const key of ['dependencies','devDependencies','optionalDependencies','peerDependencies']){
      if(!subset(old[key],now[key]))throw Error('Request dependency additions or upgrades through the dispatcher.');
      delete old[key];delete now[key];
    }
    delete old.scripts;delete now.scripts;
  }
  const roots=[pkg,next,lock.packages[''],newLock.packages['']];
  strip(...roots.slice(0,2));strip(...roots.slice(2));
  if(fresh){
    // These would change what the approved packages bring along.
    if(next.workspaces)throw Error('BranchValet does not support projects with several packages (npm workspaces) yet.');
    const bad=['bundleDependencies','bundledDependencies'].filter(key=>Object.hasOwn(next,key));
    if(bad.length)throw Error('A new package.json cannot have '+bad.join(' or ')+'.');
    for(const root of roots)for(const key of Object.keys(root))delete root[key];
    delete lock.name;delete newLock.name;
  }
  if(!same(pkg,next)||!subset(lock.packages,newLock.packages)||!subset(lock.dependencies,newLock.dependencies))
    throw Error('Unexpected manifest or lockfile edits. Only removals and reviewed scripts are supported.');
  for(const obj of [lock,newLock]){delete obj.packages;delete obj.dependencies;}
  if(!same(lock,newLock))throw Error('Lockfile metadata changed.');
}

const COMMAND=/child_process|\b(?:exec(?:File)?|spawn|fork)(?:Sync)?\s*\(|\b(?:eval|Function)\s*\(|shell\s*:\s*true|os\.(system|popen)|subprocess\.|Deno\.Command|Bun\.\$|\b(?:curl|wget|powershell|bash|sh)\s+|core\.hooksPath|\b(?:preinstall|postinstall)\b/i;
// A regular expression has an exec() of its own, which runs nothing. It only counts as
// one when the pattern is right there, or in the single declaration of a constant.
const PATTERN=String.raw`\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+\/[dgimsuvy]*`;
const LITERAL=new RegExp(String.raw`((?:[=(,:;!&|?{}\[>]|\breturn)\s*)`+PATTERN+String.raw`\.exec\s*\(`,'g');
const CONSTANT=new RegExp(String.raw`(?:^|[;\s])const\s+([\w$]+)\s*=\s*`+PATTERN+String.raw`\s*(?:;|$|\/\/)`,'g');
export function patternNames(lines){
  const text=lines.join('\n'),names=new Set(lines.flatMap(line=>[...line.matchAll(CONSTANT)].map(match=>match[1])));
  // A name that is declared, received or assigned anywhere else could be something else there.
  return new Set([...names].filter(name=>{
    const word=name.replaceAll('$','\\$');
    return [...text.matchAll(new RegExp(String.raw`(?<![\w$.])`+word+String.raw`(?![\w$])(?!\s*\.(?!exec\s*=))`,'g'))].length===1;
  }));
}
export const withoutPatterns=(line,names=new Set())=>line.replace(LITERAL,'$1 ')
  .replace(/(?<![\w$.])([\w$]+)\.exec\s*\(/g,(all,name)=>names.has(name)?' ':all);
// The diff has every file as text, also images and models, where random bytes can look
// like a short command. In such a line only a longer run of text counts.
const readableParts=line=>/[\0\ufffd]/.test(line)?line.match(/[^\x00-\x08\x0e-\x1f\x7f\ufffd]{8,}/g)||[]:[line];
export function alerts(diff,before,after){
  const found=new Set();
  const scripts=pair=>JSON.parse(pair[0]).scripts||{};
  const old=scripts(before),next=scripts(after);
  for(const name of new Set([...Object.keys(old),...Object.keys(next)])){
    if(old[name]!==next[name])found.add('npm script '+name+'  '+(old[name]??'(absent)')+' → '+(next[name]??'(removed)'));
  }
  let path='',sensitive=false,names=new Set();
  const lines=diff.split('\n');
  for(const [at,line] of lines.entries()){
    if(line.startsWith('diff --git ')){
      path=line.slice(11);
      const next=lines.findIndex((other,i)=>i>at&&other.startsWith('diff --git '));
      names=patternNames(lines.slice(at+1,next<0?undefined:next).filter(other=>other.startsWith('+')).map(other=>other.slice(1)));
      sensitive=/(?:\/)(?:\.git\/hooks|\.githooks|\.husky|\.github\/workflows|\.github\/actions|scripts|hooks)\/|(?:\/)(?:Dockerfile|Makefile|\.npmrc|\.gitmodules|\.gitattributes|\.gitconfig|\.envrc|\.yarnrc|binding\.gyp|(?:vite|webpack|rollup|eslint|jest|vitest)\.config\.)|\.(?:sh|bash|ps1|cmd|bat|zsh)\b/i.test(path);
      // What later agents read as instructions, or run without asking.
      if(sensitive||instructions.test(path))found.add('Execution-sensitive file  '+path);
    }else if(/^(?:new file mode|new mode) (100755|120000)/.test(line))found.add('Executable or symlink  '+path);
    else if(sensitive&&/^[+-]/.test(line)&&!/^([+]{3}|---) /.test(line)&&readableParts(line).length)found.add(path+'  '+line);
    else if(line.startsWith('+')&&readableParts(line).some(part=>COMMAND.test(withoutPatterns(part,names))))
      found.add(path+'  '+line.slice(1).trim());
  }
  const texts=[...found].map(x=>clean(x).replace(/\s+/g,' '));
  if(texts.join('\n').length>60000)throw Error('Security findings exceed the display limit. Inspect and split this change.');
  return texts;
}

// Privacy findings, and the keys and credentials of the Security step. Both are
// decided one by one, and a rejection has to take them out of every commit.
export const oneByOne=kind=>['privacy','secrets'].includes(kind);
export function pause(kind,context,items){
  const error=Error({privacy:'Privacy review required',security:'Security review required',secrets:'Security review required',diverged:'This checkout and GitHub both have new commits'}[kind]||'Dependency approval required');
  error.pending={kind,id:randomUUID(),...context,items};
  throw error;
}
// rejected: the findings to fix, when the rest of a security change was accepted.
export function decide(store,id,selected,message,rejected){
  const state=store.read(),p=state.pending;
  if(!state.held||!p||p.id!==id||state.decision)throw Error('Request changed. Reopen the workflow.');
  const allowed=p.items.filter((_,i)=>selected.has(i));
  if(allowed.length!==p.items.length&&!message.trim())throw Error('Provide instructions for declined items.');
  if(p.kind==='security'&&allowed.length&&allowed.length!==p.items.length)throw Error('Review the entire security change.');
  state.decision={id,allowed,message:clean(message).slice(0,2000),...(rejected?.length?{rejected}:{})};
  state.decisions=[...(state.decisions||[]),{kind:p.kind,sha:p.sha,at:Date.now(),items:p.items,...state.decision}].slice(-30);
  state.reason='Decision saved. Resume with the original provider.';
  store.save(state);
}
// Saves how to continue when the checkout and GitHub have diverged.
export function choose(store,id,choice){
  const state=store.read(),p=state.pending;
  if(!p||p.kind!=='diverged'||p.id!==id||state.decision)throw Error('Request changed. Reopen the workflow.');
  state.decision={id,choice,allowed:p.items,message:''};
  state.decisions=[...(state.decisions||[]),{kind:'versions · '+choice,sha:p.ours,at:Date.now(),items:p.items,...state.decision}].slice(-30);
  state.reason='Decision saved. Resume with the original provider.';
  store.save(state);
}
// Whether the owner let the whole request through. Findings that are decided one
// by one can be split, so some can be accepted while others go back to the agent.
export const approved=({pending,decision})=>Boolean(decision?.allowed.length)&&(!oneByOne(pending?.kind)||decision.allowed.length===pending.items.length);
// What a paused request is about, for menus and messages.
export const pendingLabel=p=>p.kind==='diverged'?'Compare versions':['privacy','secrets','security'].includes(p.kind)?'Review findings':'Review packages';
export const pendingText=p=>{
  const n=p.items.length;
  if(p.kind==='privacy')return n+' privacy finding'+(n===1?'':'s')+' waiting for you';
  if(p.kind==='secrets')return n+(n===1?' key or credential':' keys or credentials')+' waiting for you';
  return p.kind==='diverged'?'Versions diverged: choose which to keep':n+' '+(p.kind==='security'?'finding':'package request')+(n===1?'':'s')+' waiting for you';
};
export function status(state){
  if(state.decision)return 'Resume';
  if(state.pending)return ({privacy:'Privacy [U]',secrets:'Keys [U]',security:'Risk [U]',diverged:'Sync [U]'}[state.pending.kind]||'Deps [U]');
  return state.held?'User review':'';
}

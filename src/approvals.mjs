import {isDeepStrictEqual as same} from 'node:util';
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

// Allow a subset of trusted direct requirements and unchanged lock entries.
// Scripts are reviewed separately and never used by the dependency installer.
export function validateChange(before,after){
  const [pkg,lock]=before.map(JSON.parse),[next,newLock]=after.map(JSON.parse);
  const subset=(old={},now={})=>Object.entries(now).every(([key,v])=>Object.hasOwn(old,key)&&same(old[key],v));
  function strip(old,now){
    for(const key of ['dependencies','devDependencies','optionalDependencies','peerDependencies']){
      if(!subset(old[key],now[key]))throw Error('Request dependency additions or upgrades through the dispatcher.');
      delete old[key];delete now[key];
    }
    delete old.scripts;delete now.scripts;
  }
  strip(pkg,next);
  strip(lock.packages[''],newLock.packages['']);
  if(!same(pkg,next)||!subset(lock.packages,newLock.packages)||!subset(lock.dependencies,newLock.dependencies))
    throw Error('Unexpected manifest or lockfile edits. Only removals and reviewed scripts are supported.');
  for(const obj of [lock,newLock]){delete obj.packages;delete obj.dependencies;}
  if(!same(lock,newLock))throw Error('Lockfile metadata changed.');
}

export function alerts(diff,before,after){
  const found=new Set();
  const scripts=pair=>JSON.parse(pair[0]).scripts||{};
  const old=scripts(before),next=scripts(after);
  for(const name of new Set([...Object.keys(old),...Object.keys(next)])){
    if(old[name]!==next[name])found.add('npm script '+name+'  '+(old[name]??'(absent)')+' → '+(next[name]??'(removed)'));
  }
  let path='',sensitive=false;
  for(const line of diff.split('\n')){
    if(line.startsWith('diff --git ')){
      path=line.slice(11);
      sensitive=/(?:\/)(?:\.git\/hooks|\.githooks|\.husky|\.github\/workflows|\.github\/actions|scripts|hooks)\/|(?:\/)(?:Dockerfile|Makefile|\.npmrc|\.gitmodules|\.gitattributes|\.gitconfig|\.envrc|\.yarnrc|binding\.gyp|(?:vite|webpack|rollup|eslint|jest|vitest)\.config\.)|\.(?:sh|bash|ps1|cmd|bat|zsh)\b/i.test(path);
      if(sensitive)found.add('Execution-sensitive file  '+path);
    }else if(/^(?:new file mode|new mode) (100755|120000)/.test(line))found.add('Executable or symlink  '+path);
    else if(sensitive&&/^[+-]/.test(line)&&!/^([+]{3}|---) /.test(line))found.add(path+'  '+line);
    else if(line.startsWith('+')&&/child_process|\b(?:exec(?:File)?|spawn|fork)(?:Sync)?\s*\(|\b(?:eval|Function)\s*\(|shell\s*:\s*true|os\.(system|popen)|subprocess\.|Deno\.Command|Bun\.\$|\b(?:curl|wget|powershell|bash|sh)\s+|core\.hooksPath|\b(?:preinstall|postinstall)\b/i.test(line))
      found.add(path+'  '+line.slice(1).trim());
  }
  const lines=[...found].map(x=>clean(x).replace(/\s+/g,' '));
  if(lines.join('\n').length>60000)throw Error('Security findings exceed the display limit. Inspect and split this change.');
  return lines;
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
  // A rejected capture is only left out of the text, so the rest does not wait for it.
  const allowed=p.items.flatMap((item,i)=>selected.has(i)?[item]:item.capture?[{...item,leftOut:true}]:[]);
  if(allowed.length!==p.items.length&&!message.trim())throw Error('Provide instructions for declined items.');
  if(p.kind==='security'&&allowed.length&&allowed.length!==p.items.length)throw Error('Review the entire security change.');
  state.decision={id,allowed,message:clean(message).slice(0,2000),...(rejected?.length?{rejected}:{})};
  const captures=allowed.filter(item=>item.capture);
  if(captures.length)state.captureChoices=Object.fromEntries([...Object.entries(state.captureChoices||{}),...captures.map(item=>[item.key,item.leftOut?'left out':'accepted'])].slice(-40));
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

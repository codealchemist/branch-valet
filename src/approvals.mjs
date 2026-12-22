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

export function pause(kind,context,items){
  const error=Error(kind==='security'?'Security review required':'Dependency approval required');
  error.pending={kind,id:randomUUID(),...context,items};
  throw error;
}
export function decide(store,id,selected,message){
  const state=store.read(),p=state.pending;
  if(!state.held||!p||p.id!==id||state.decision)throw Error('Request changed. Reopen the workflow.');
  const allowed=p.items.filter((_,i)=>selected.has(i));
  if(allowed.length!==p.items.length&&!message.trim())throw Error('Provide instructions for declined items.');
  if(p.kind==='security'&&allowed.length&&allowed.length!==p.items.length)throw Error('Review the entire security change.');
  state.decision={id,allowed,message:clean(message).slice(0,2000)};
  state.decisions=[...(state.decisions||[]),{kind:p.kind,sha:p.sha,at:Date.now(),items:p.items,...state.decision}].slice(-30);
  state.reason='Decision saved. Resume with the original provider.';
  store.save(state);
}
export function status(state){
  if(state.decision)return 'Resume';
  if(state.pending)return state.pending.kind==='security'?'Risk [U]':'Deps [U]';
  return state.held?'User review':'';
}

// Raw terminal input is handled only while the user is in this view.
export function approvalView(store){
  const {pending:p,decision,provider}=store.read();
  if(!p||decision)throw Error('No undecided request.');
  const security=p.kind==='security',selected=new Set();
  let index=0,mode='select',message='',scroll=0,starts=[];
  return {
    provider,
    render(width,height){
      const lines=[];
      const push=text=>{
        const str=clean(text).replace(/\s+/g,' ');
        for(let i=0;i<str.length;i+=width)lines.push(str.slice(i,i+width));
      };
      starts=[];
      if(p.comparison){
        push('Compared with base '+p.base.slice(0,10));
        push(p.comparison);
        lines.push('');
      }
      p.items.forEach((item,i)=>{
        starts.push(lines.length);
        if(security){
          if(i)lines.push('');
          const [title,...details]=item.split('\n');
          push((i+1)+'. '+title);
          details.forEach(push);
        }else{
          push((index===i?'> ':'  ')+(selected.has(i)?'[x] ':'[ ] ')+item.name+'@'+item.version+(item.dev?' (dev)':' (runtime)'));
          push('Reason — '+item.reason);
        }
      });
      const size=Math.max(1,height-5);
      scroll=Math.min(scroll,Math.max(0,lines.length-size));
      const header=p.comparison?'Dependency risks':security?'Security review':'Dependency approval';
      const help=mode==='note'?'Enter instructions then press Enter':mode==='confirm'?'y Confirm and resume '+provider+' · Esc Back':
        security?'A Accept findings · N Request changes · PgUp/PgDn Scroll · Esc Decide later':'↑↓ Move · Space Toggle · A All · Enter Continue · Esc Back';
      return [header+' · '+p.sha.slice(0,10),help,'Selected '+selected.size+'/'+p.items.length+' · '+mode,
        ...lines.slice(scroll,scroll+size),'Message  '+message.slice(-Math.max(1,width-10))].map(x=>x.slice(0,width)).join('\n');
    },
    key(k){
      if(k==='\x1b'){if(mode==='select')return 'cancel';mode='select';message='';return;}
      if(k==='\x1b[5~'||k==='\x1b[6~'){scroll=Math.max(0,scroll+(k.endsWith('5~')?-5:5));return;}
      if(mode==='confirm'){
        if(k==='y'){decide(store,p.id,selected,message);return 'saved';}
        return;
      }
      if(mode==='note'){
        if(k==='\r'){if(message.trim())mode='confirm';}
        else if(k==='\x7f'||k==='\b')message=message.slice(0,-1);
        else if(!/[\x00-\x1f]/.test(k))message=(message+clean(k)).slice(0,2000);
        return;
      }
      if(k==='A'){p.items.forEach((_,i)=>selected.add(i));mode='confirm';}
      else if(security){
        if(k==='N'){selected.clear();mode='note';}
        if(k==='\x1b[A'||k==='\x1b[B')scroll=Math.max(0,scroll+(k.endsWith('A')?-1:1));
      }
      else if(k===' '){if(selected.has(index))selected.delete(index);else selected.add(index);}
      else if(k==='\r')mode=selected.size===p.items.length?'confirm':'note';
      else if(k==='\x1b[A'||k==='\x1b[B'){
        index=Math.max(0,Math.min(p.items.length-1,index+(k.endsWith('A')?-1:1)));
        scroll=starts[index]||0;
      }
    }
  };
}

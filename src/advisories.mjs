import {createHash} from 'node:crypto';
import {clean} from './pr-model.mjs';

const fingerprint=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const unique=values=>[...new Set(values.filter(Boolean))].sort();
const normalize=id=>id.toUpperCase().replace(/^GHSA-(.+)$/,(_,suffix)=>'GHSA-'+suffix.toLowerCase());
const rank=['low','medium','unknown','high','critical','malicious'];
const related=(a,b)=>a.name===b.name&&a.ids.some(id=>b.ids.includes(id));
const samePackage=(a,b)=>a.version===b.version&&related(a,b);
const identity=(path,entry)=>entry.name||path.split('node_modules/').at(-1);

// npm reports a package once even when different advisories affect different
// installed versions. The isolated helper attaches the matching nodes per range.
export function npmAdvisories(report,lock){
  const issues=[];
  for(const [name,v] of Object.entries(report.vulnerabilities)){
    for(const via of v.via){
      // A string points to a child advisory. Count the underlying package once.
      if(typeof via==='string'){
        if(!Object.hasOwn(report.vulnerabilities,via))throw Error('Missing npm advisory for '+via);
        continue;
      }
      const ids=unique([...(via.url||'').toUpperCase().match(/(?:GHSA-[\w-]+|CVE-\d+-\d+|MAL-\d+-\d+)/g)||[],
        via.source!=null?'NPM-'+via.source:null]);
      if(!ids.length||!via.nodes?.length)throw Error('Incomplete npm advisory for '+name);
      for(const path of via.nodes){
        const entry=lock.packages[path];
        if(!entry?.version)throw Error('Unmapped npm dependency '+path);
        const severity=via.severity||v.severity;
        issues.push({name:identity(path,entry),version:entry.version,ids,
          severity:severity==='moderate'?'medium':severity,score:via.cvss?.score||'',
          summary:via.title,source:'npm audit',fixes:v.fixAvailable?.name===name?[v.fixAvailable.version]:[],
          // Another package that brings this one, in a version that npm suggests.
          ...(v.fixAvailable?.name&&v.fixAvailable.name!==name?{through:[v.fixAvailable.name+'@'+v.fixAvailable.version]}:{})});
      }
    }
  }
  return issues;
}

// Resolve hoisted and nested dependencies from the lock, without loading code.
function describe(pair){
  const [pkg,{packages}]=pair.map(JSON.parse);
  const index=new Map();
  const requirements=obj=>Object.keys({...obj.dependencies,...obj.optionalDependencies,...obj.peerDependencies});
  for(const [path,entry] of Object.entries(packages)){
    if(!path)continue;
    const key=identity(path,entry)+'@'+entry.version;
    const item=index.get(key)||{integrities:[],parents:[],direct:false,dev:true};
    item.integrities.push(entry.integrity||entry.resolved||'');
    if(!entry.dev)item.dev=false;
    index.set(key,item);
  }
  for(const [path,entry] of Object.entries(packages)){
    const names=path?requirements(entry):unique([...requirements(pkg),...Object.keys(pkg.devDependencies||{}),
      ...requirements(entry),...Object.keys(entry.devDependencies||{})]);
    for(const name of names){
      let from=path;
      for(;;){
        const target=(from?from+'/':'')+'node_modules/'+name;
        const child=packages[target];
        if(child){
          const item=index.get(identity(target,child)+'@'+child.version);
          if(path)item.parents.push(identity(path,entry)+'@'+entry.version);
          else item.direct=true;
          break;
        }
        if(!from)break;
        from=from.slice(0,Math.max(0,from.lastIndexOf('/node_modules/')));
      }
    }
  }
  return index;
}

export function combine(pair,issues){
  const packages=describe(pair),merged=[];
  for(const finding of issues){
    const ids=unique(finding.ids.map(normalize));
    if(!ids.length)throw Error('Advisory has no identifier');
    const item={...finding,ids};
    // A third report can bridge two previously disjoint sets of aliases.
    const group=[item,...merged.filter(v=>samePackage(v,item))];
    for(const previous of group.slice(1))merged.splice(merged.indexOf(previous),1);
    const {name,version}=item;
    const details=packages.get(name+'@'+version);
    if(!details)throw Error('Advisory does not match the lockfile');
    const aliases=unique(group.flatMap(v=>v.ids));
    const score=Math.max(...group.map(v=>Number(v.score)||0));
    const severity=aliases.some(id=>id.startsWith('MAL-'))?'malicious':
      rank[Math.max(...group.map(v=>rank.includes(v.severity)?rank.indexOf(v.severity):2),
        score>=9?4:score>=7?3:0)];
    const sources=unique(group.flatMap(v=>v.sources||[v.source||'OSV']));
    const fixes=unique(group.flatMap(v=>v.fixes||[]));
    const through=unique(group.flatMap(v=>v.through||[]));
    const summary=group.find(v=>v.summary&&v.source!=='npm audit')?.summary||item.summary||'';
    const integrity=fingerprint(unique(details.integrities));
    merged.push({name,version,ids:aliases,severity,score,sources,fixes,summary:clean(summary).slice(0,300),
      parents:unique(details.parents),direct:details.direct,dev:details.dev,integrity,...(through.length?{through}:{})});
  }
  return merged.sort((a,b)=>rank.indexOf(b.severity)-rank.indexOf(a.severity)||
    (a.name+a.version+a.ids[0]).localeCompare(b.name+b.version+b.ids[0]));
}

export function compare(base,candidate,{incomplete=false}={}){
  const results=[];
  for(const v of candidate){
    const old=base.find(b=>samePackage(b,v));
    let status='new';
    if(old){
      if(old.integrity!==v.integrity)status='integrity changed';
      else if(rank.indexOf(v.severity)>rank.indexOf(old.severity)||v.score>old.score)status='worsened';
      else if(old.dev&&!v.dev)status='now runtime';
      else status='existing';
    }else if(base.some(b=>related(b,v)))status='version changed';
    const blocking=v.severity==='malicious'||(status!=='existing'&&['high','critical','unknown'].includes(v.severity));
    const risk=fingerprint([v.name,v.version,v.integrity,v.dev,v.ids,v.severity,v.score]);
    const previous=old||base.find(b=>related(b,v));
    const prior=previous&&status!=='existing'?previous.version+' · '+previous.severity+
      (previous.score?' · CVSS '+previous.score:''):'';
    results.push({...v,status,blocking,risk,prior});
  }
  for(const v of base){
    if(candidate.some(c=>samePackage(v,c)))continue;
    if(results.some(c=>c.status==='version changed'&&related(v,c)))continue;
    results.push({...v,status:incomplete&&v.sources.includes('npm audit')?'unconfirmed':'resolved',blocking:false});
  }
  return results;
}

export function describeFinding(v){
  const scope=[v.direct?'direct':'transitive',v.dev?'development':'runtime'].join(' · ');
  return clean([
    v.status.toUpperCase()+' · '+v.severity+' · '+v.name+'@'+v.version+(v.score?' · CVSS '+v.score:''),
    v.prior?'Base '+v.prior:'',v.ids.join(', '),v.summary,scope,
    v.parents.length?'Required by '+v.parents.slice(0,6).join(', ')+(v.parents.length>6?' and '+(v.parents.length-6)+' more':''):'',
    v.fixes.length?'Reported fixes for '+v.name+' · '+v.fixes.join(', '):'No fix version reported',
    v.through?.length?'npm suggests '+v.through.join(', '):'',
    'Detected by '+v.sources.join(' + ')
  ].filter(Boolean).join('\n'));
}

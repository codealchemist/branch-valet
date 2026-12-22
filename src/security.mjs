import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {combine,compare,describeFinding} from './advisories.mjs';
import {audit} from './dependency-tool.mjs';
import {database} from './osv-database.mjs';
import {parseScan,scanLock,scannerImage,validateDatabase} from './osv-scanner.mjs';
import {clean} from './pr-model.mjs';

const exec=promisify(execFile);
const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const {security}=JSON.parse(readFileSync(new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url)));
if(!Number.isFinite(security.databaseRefreshHours)||security.databaseRefreshHours<=0||
   !Number.isFinite(security.cacheHours)||security.cacheHours<=0||
   typeof security.npmAudit.enabled!=='boolean'||typeof security.npmAudit.required!=='boolean'||
   (security.npmAudit.required&&!security.npmAudit.enabled))throw Error('Invalid dispatcher security settings');
export const advisories=database({refreshHours:security.databaseRefreshHours,validate:validateDatabase});
const rules=fingerprint(['security.mjs','advisories.mjs','osv-scanner.mjs','dependency-tool.mjs','approvals.mjs']
  .map(file=>readFileSync(new URL(file,import.meta.url),'utf8')));

async function imageId(image){
  return (await exec('docker',['image','inspect','--format','{{.Id}}',image],{timeout:10000})).stdout.trim();
}
export function scheduleUpdates(notify){
  let busy=false;
  async function tick(){
    if(busy)return;
    busy=true;
    try{
      // Browsing PRs without local worker images must not trigger a download.
      if(advisories.current()&&!advisories.fresh())await advisories.ensure();
    }catch(e){notify('OSV refresh failed · '+clean(e.message).slice(-160));}
    finally{busy=false;}
  }
  void tick();
  const timer=setInterval(tick,Math.min(3600000,security.databaseRefreshHours*3600000));
  timer.unref();
  return timer;
}

export function securityChecks({db=advisories,config=security,scan=scanLock,npm=audit,
  resolveImage=imageId,now=Date.now,scanner=scannerImage,policy=rules}={}){
  return async function check(pair,{baseline,image,cache,label,stage=()=>{},onWait}){
    function hasPackages(files){
      if(!files)return false;
      const [manifest,lock]=files.map(JSON.parse);
      if(![2,3].includes(lock.lockfileVersion)||!lock.packages)throw Error('Expected npm lockfile v2 or v3');
      if(Object.keys(lock.packages).some(Boolean))return true;
      if(['dependencies','devDependencies','optionalDependencies'].some(k=>Object.keys(manifest[k]||{}).length))
        throw Error('Declared dependencies missing from lockfile');
      return false;
    }
    const hasCandidate=hasPackages(pair),hasBase=hasPackages(baseline);
    if(!hasCandidate&&!hasBase)return {findings:[],records:[],summary:'No dependencies in lockfile'};
    if(!db.fresh())stage('Refreshing OSV database');
    // Pin one snapshot for the entire comparison even if another console refreshes it.
    const snapshot=await db.ensure(onWait);
    let npmImage=null;
    if(config.npmAudit.enabled){
      try{npmImage=await resolveImage(image);}
      catch(e){if(config.npmAudit.required)throw e;}
    }
    const candidateKey=fingerprint(pair.map(JSON.parse));
    const baseKey=baseline&&fingerprint(baseline.map(JSON.parse));
    const key=fingerprint([candidateKey,baseKey,snapshot.revision,scanner,npmImage,policy,config]);
    if(cache?.key===key&&cache.checked<=now()&&cache.expires>now())return cache;

    const warnings=[];
    let npmStatus=config.npmAudit.enabled?'completed':'disabled';
    async function inspect(files,side){
      stage('OSV offline scan · '+side);
      const issues=parseScan(await scan(files[1],snapshot.path,{label:label+' OSV '+side,onWait}),files[1]);
      if(config.npmAudit.enabled){
        stage('npm audit · '+side);
        try{
          if(!npmImage)throw Error('npm audit image unavailable');
          issues.push(...await npm(npmImage,files,{label:label+' npm audit '+side,onWait}));
        }catch(e){
          if(config.npmAudit.required)throw e;
          npmStatus='unavailable';
          warnings.push('Optional npm audit unavailable for '+side+'. OSV scan completed.');
        }
      }
      return combine(files,issues);
    }
    const identical=candidateKey===baseKey;
    const before=hasBase?await inspect(baseline,identical?'both revisions':'base'):[];
    const after=identical?before:hasCandidate?await inspect(pair,'candidate'):[];
    const records=compare(before,after,{incomplete:npmStatus==='unavailable'});
    const blocking=records.filter(v=>v.blocking);
    const findings=blocking.map(describeFinding);
    warnings.push(...records.filter(v=>!v.blocking).map(describeFinding));
    const counts={new:0,changed:0,existing:0,resolved:0,unconfirmed:0};
    for(const {status} of records)counts[Object.hasOwn(counts,status)?status:'changed']++;
    const summary=Object.entries(counts).filter(([k,n])=>k!=='unconfirmed'||n)
      .map(([k,n])=>n+' '+k).join(' · ');
    const checked=now();
    const ttl=Math.min(config.cacheHours*3600000,npmStatus==='unavailable'?300000:Infinity);
    return {key,checked,expires:checked+ttl,revision:snapshot.revision,records,findings,warnings,counts,
      summary:summary+' · OSV '+snapshot.revision.slice(0,10)+' · npm audit '+npmStatus,
      risk:fingerprint(blocking.map(v=>v.risk).sort())};
  };
}
export const checkSecurity=securityChecks();

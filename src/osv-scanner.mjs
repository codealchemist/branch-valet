import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {finish,hold,release} from './docker-cleanup.mjs';
import {scannerImage} from './tool-images.mjs';
import {resources} from './resource-scheduler.mjs';

const exec=promisify(execFile);
export {scannerImage};
export const canary=JSON.stringify({name:'fixture',version:'1.0.0',lockfileVersion:3,packages:{
  '':{dependencies:{lodash:'4.17.11'}},'node_modules/lodash':{version:'4.17.11',resolved:'https://registry.npmjs.org/lodash/-/lodash-4.17.11.tgz'}
}});
export function scanArgs(name,path,lock,labels=[]){
  return ['run',...labels,'--name',name,'--rm','--pull=never','--network','none','--read-only','--cap-drop','ALL',
    '--security-opt','no-new-privileges','--pids-limit','128','--cpus','2','--memory','1536m',
    '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=32m','--user',process.getuid()+':'+process.getgid(),
    '--env','OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY=/db','--env','GOMEMLIMIT=950MiB',
    '--mount','type=bind,src='+path+',dst=/db/osv-scalibr/npm/all.zip,readonly',
    '--mount','type=bind,src='+lock+',dst=/input/package-lock.json,readonly',
    scannerImage,'scan','source','--offline','--format=json','--all-packages','--lockfile=/input/package-lock.json'];
}
export async function scanLock(lock,path,options={}){
  return resources.run('scanner',{label:'OSV offline',...options},async job=>{
    const dir=mkdtempSync(join(tmpdir(),'dispatcher-osv-'));
    const file=join(dir,'package-lock.json'),labels=hold(job.container);
    try{
      writeFileSync(file,lock,{mode:0o600});
      let output;
      try{
        output=await exec('docker',scanArgs(job.container,path,file,labels),{timeout:240000,maxBuffer:32<<20});
      }catch(e){
        if(e.killed)await finish(job.container,{containers:[job.container]});
        if(e.code===125)throw Error('OSV container unavailable. Check Docker and run branch-valet security-setup. '+String(e.stderr||'').slice(-300),{cause:e});
        if(e.code!==1)throw Error('OSV scanner failed ('+e.code+'). '+String(e.stderr||e.message).slice(-800),{cause:e});
        output=e;
      }
      let report;
      try{report=JSON.parse(output.stdout);}
      catch{throw Error('OSV scanner returned invalid JSON. '+output.stderr.slice(-500));}
      return {report,code:output.code||0,stderr:output.stderr};
    }finally{release(job.container);rmSync(dir,{recursive:true,force:true});}
  });
}

// --all-packages makes missing or partial extraction distinguishable from a
// clean report. Never interpret an operational failure as zero advisories.
export function parseScan({report,code,stderr},lock){
  if(![0,1].includes(code)||!Array.isArray(report?.results)||
    !stderr.includes('Loaded npm local db')||/failed to load|error loading/i.test(stderr))
    throw Error('OSV did not confirm use of the npm database.');
  const seen=new Set(),issues=[];
  for(const result of report.results){
    for(const record of result.packages){
      const {name,version,ecosystem}=record.package;
      if(ecosystem!=='npm'||!name||!version)throw Error('Unexpected OSV package record.');
      seen.add(name+'@'+version);
      const advisories=record.vulnerabilities||[];
      const groups=record.groups||[];
      if(advisories.some(a=>!groups.some(g=>g.ids.includes(a.id))))throw Error('Incomplete OSV advisory groups.');
      for(const group of groups){
        const related=advisories.filter(v=>group.ids.includes(v.id));
        if(!related.length)throw Error('Incomplete OSV advisory details.');
        const ids=[...new Set([...group.ids,...(group.aliases||[])])].sort();
        const rating=Number(group.max_severity);
        const labels=related.map(v=>v.database_specific?.severity?.toLowerCase());
        const severity=ids.some(id=>id.startsWith('MAL-'))?'malicious':
          rating>=9||labels.includes('critical')?'critical':
          rating>=7||labels.includes('high')?'high':
          rating>=4||labels.some(l=>['moderate','medium'].includes(l))?'medium':
          rating>0||labels.includes('low')?'low':'unknown';
        const fixes=related.flatMap(v=>v.affected||[])
          .filter(a=>a.package?.ecosystem==='npm'&&a.package.name===name)
          .flatMap(a=>a.ranges||[]).flatMap(r=>r.events||[]).map(e=>e.fixed).filter(Boolean);
        issues.push({name,version,ids,severity,fixes,score:group.max_severity||'',summary:related[0].summary||''});
      }
    }
  }
  for(const [path,entry] of Object.entries(JSON.parse(lock).packages)){
    if(!path)continue;
    const id=(entry.name||path.split('node_modules/').at(-1))+'@'+entry.version;
    if(!seen.has(id))throw Error('OSV did not inspect '+id);
  }
  if(code===1&&!issues.length)throw Error('OSV returned an unexplained failure.');
  return issues;
}

export async function validateDatabase(path){
  const result=parseScan(await scanLock(canary,path,{label:'Validate npm database'}),canary);
  if(!result.some(v=>v.ids.includes('CVE-2020-28500')))throw Error('OSV database failed the lodash advisory check.');
}

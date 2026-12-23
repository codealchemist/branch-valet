// Finds tokens and passwords with Gitleaks in an offline container. File names
// never reach the scanner: it sees numbered copies, so a repository cannot add
// a Gitleaks configuration, an ignore file or a path that is skipped by default.
import {execFile} from 'node:child_process';
import {randomInt} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {promisify} from 'node:util';
import {resources} from './resource-scheduler.mjs';

const exec=promisify(execFile);
// Official ghcr.io/gitleaks/gitleaks v8.30.1 multi-platform manifest.
export const secretImage='ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f';
const FOUND=9;
export function secretArgs(name,dir,image=secretImage){
  return ['run','--name',name,'--rm','--pull=never','--network','none','--read-only','--cap-drop','ALL',
    '--security-opt','no-new-privileges','--pids-limit','128','--cpus','2','--memory','1g',
    '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=32m','--user',process.getuid()+':'+process.getgid(),
    '--mount','type=bind,src='+dir+',dst=/input,readonly',
    image,'dir','/input','--report-format=json','--report-path=-','--no-banner','--no-color','--log-level=error',
    '--ignore-gitleaks-allow','--exit-code='+FOUND];
}
// Some rules only apply to these file types.
const extension=path=>/\.(?:ya?ml|tf|hcl|php)$/i.exec(path)?.[0].toLowerCase()||(/(?:^|\/)nuget\.config$/i.test(path)?'-nuget.config':'');
// A made-up token that every run has to find, so a scan that did nothing is
// never read as a clean result. It is random and exists only for the scan.
function canary(){
  const letters='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  // Shuffled without repetition, which keeps it above the entropy threshold.
  const pool=[...letters];
  return 'ghp_'+Array.from({length:36},()=>pool.splice(randomInt(pool.length),1)[0]).join('');
}

// files: [{path, text}]. Returns [{file, rule, value, line}], file is the index.
export async function scanSecrets(files,{image=secretImage,run=exec,schedule=resources.run,...options}={}){
  if(!files.length)return [];
  return schedule('scanner',{label:'Privacy scan',...options},async job=>{
    const dir=mkdtempSync(join(tmpdir(),'dispatcher-privacy-')),probe=canary();
    try{
      writeFileSync(join(dir,'canary'),'token = "'+probe+'"\n',{mode:0o600});
      files.forEach((file,i)=>writeFileSync(join(dir,i+extension(file.path)),file.text,{mode:0o600}));
      let output;
      try{output=await run('docker',secretArgs(job.container,dir,image),{timeout:240000,maxBuffer:64<<20});}
      catch(e){
        if(e.killed)await run('docker',['stop','--time','1',job.container],{timeout:10000}).catch(()=>{});
        if(e.code===125)throw Error('Privacy scanner unavailable. Check Docker and run npm run security:setup. '+String(e.stderr||'').slice(-300));
        // The output can hold secrets, so only the error stream is reported.
        if(e.code!==FOUND)throw Error('Privacy scanner failed ('+e.code+'). '+String(e.stderr||'').slice(-500));
        output=e;
      }
      let report;
      try{report=JSON.parse(output.stdout);}catch{throw Error('Privacy scanner returned invalid JSON.');}
      const found=[];
      let working=false;
      for(const item of Array.isArray(report)?report:[]){
        const name=basename(String(item.File)),value=String(item.Secret||item.Match||'');
        if(name==='canary'){working||=value===probe;continue;}
        const file=/^\d+/.exec(name)?.[0];
        if(file===undefined||!files[file]||!value)throw Error('Privacy scanner returned an unexpected result.');
        found.push({file:Number(file),rule:String(item.RuleID),value,line:Number(item.StartLine)||1});
      }
      if(!working)throw Error('Privacy scanner did not confirm that it works.');
      return found;
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
}

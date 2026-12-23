// Host-side helpers behind the decision screen: per-file diffs from the paused
// checkout, one-shot agent analysis and opening text in Sublime Text.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {consult} from './pr-workers.mjs';
import {container as providerContainer} from './pr-runtime.mjs';
import {acceptedHashes,redact} from './privacy.mjs';
import {repoKey} from './task-output.mjs';

const exec=promisify(execFile);
export const workspace=(repo,number,pr)=>'/workspace/'+repoKey(repo)+(pr?'-pr':'')+'/issue-'+Number(number)+'-work';

export async function openInSublime(name,text,type='.diff'){
  const file=join(await mkdtemp(join(tmpdir(),'branch-valet-')),String(name).replace(/[^A-Za-z0-9._-]+/g,'_').slice(-80)+type);
  await writeFile(file,text,{mode:0o600});
  try{await exec('subl',[file]);}
  catch(e){if(e.code!=='ENOENT'||process.platform!=='darwin')throw e;await exec('open',['-a','Sublime Text',file]);}
  return 'Opened '+file+' in Sublime Text.';
}

export function reviewTools({repo,number,pr=false,store,paint,run=exec,ask=consult}){
  const {pending,provider}=store.read();
  const container=providerContainer(provider),dir=workspace(repo,number,pr);
  return {
    target:(pr?'PR #':'Issue #')+number,
    paint,
    // Read-only comparisons in the paused checkout.
    git:async(...args)=>(await run('docker',['exec','-w',dir,container,'git','-c','core.hooksPath=/dev/null',...args],{maxBuffer:32<<20,timeout:30000})).stdout,
    async loadDiff(path){
      if(!pending?.base||!pending?.sha)throw Error('The paused request does not record its base commit.');
      const {stdout}=await run('docker',['exec','-w',dir,container,'git','-c','core.hooksPath=/dev/null','--literal-pathspecs',
        'diff','--no-ext-diff','--no-textconv',pending.base,pending.sha,'--',path],{maxBuffer:32<<20,timeout:30000});
      // Shown on screen and sent to the reviewing agent.
      return redact(stdout,acceptedHashes(store.read()));
    },
    analyze:(name,prompt)=>ask(name,prompt,repo+(pr?' PR #':' #')+number+' security analysis'),
    openText:openInSublime
  };
}

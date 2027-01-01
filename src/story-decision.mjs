// Bring only the selected story back from an isolated BMAD discussion.
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {promisify} from 'node:util';
import {saveText} from './repositories.mjs';

const exec=promisify(execFile);
export async function saveStoryDecision({repo,project,path,commit,number,before,after}){
  if(before===after)return 'The story file did not change.';
  if(!path.endsWith('.md')||path.split('/').some(part=>!part||part==='.'||part==='..'||part.toLowerCase()==='.git'))throw Error('Invalid story file path.');
  const dir=await mkdtemp(join(tmpdir(),'story-decision-'));
  try{
    for(const [side,text] of [['a',before],['b',after]]){
      const file=join(dir,side,path);
      await mkdir(dirname(file),{recursive:true});
      await writeFile(file,text,{mode:0o600});
    }
    let patch;
    try{await exec('git',['diff','--no-index','--no-ext-diff','--no-prefix','--','a/'+path,'b/'+path],{cwd:dir,maxBuffer:4<<20});}
    catch(error){if(error.code!==1||!error.stdout)throw error;patch=error.stdout;}
    const file=join(dir,'decision.patch');
    await writeFile(file,patch,{mode:0o600});
    try{
      const {stdout}=await exec('git',['rev-parse','--show-toplevel'],{cwd:project});
      const cwd=stdout.trimEnd();
      await exec('git',['cat-file','-e',commit+':'+path],{cwd});
      await exec('git',['apply','--',file],{cwd});
      return 'Updated '+path+' for story '+number+'. Review and merge it, then refresh Stories.';
    }catch{
      const saved=saveText(repo,'decision-'+randomUUID()+'.patch',patch);
      return 'Decision patch saved to '+saved+'. Apply it with git apply in the project, review and merge it, then refresh Stories.';
    }
  }finally{await rm(dir,{recursive:true,force:true});}
}

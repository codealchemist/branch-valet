// The settings that everyone who works on a repository shares: .branch-valet/config.json on
// its default branch. They are read from GitHub when a tool opens, never from the open
// folder or a pull request, so a change counts after its merge. The last answer is kept, for
// when GitHub does not answer. See docs/settings.md.
import {execFile} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {repositoryFolder,saveText} from './repositories.mjs';
import {SHARED_FILE,parseShared} from './settings.mjs';

const exec=promisify(execFile);
const LIMIT=100000;
// Returns {file, shared, problems}. file is the copy on this computer, for the tools.
export async function readShared({repo,base},{run=exec,root}={}){
  const saved=join(repositoryFolder(repo,root),'config.json');
  let text='',late='';
  try{
    // Without a default branch, the repository is empty and has no settings either.
    if(base)text=(await run('gh',['api','repos/'+repo+'/contents/'+SHARED_FILE+'?ref='+encodeURIComponent(base),'-H','Accept: application/vnd.github.raw+json'],{timeout:15000,maxBuffer:4<<20})).stdout;
    if(text.length>LIMIT){late=SHARED_FILE+' is too large, so it was left out.';text='';}
    saveText(repo,'config.json',text,root);
  }catch(error){
    if(/HTTP 404/.test(String(error.stderr||error.message)))saveText(repo,'config.json','',root);
    else{
      if(existsSync(saved))text=readFileSync(saved,'utf8');
      late='GitHub did not give the shared settings of '+repo+'. '+(text?'The last ones are used.':'The defaults are used.');
    }
  }
  const {shared,problems}=parseShared(text);
  return {file:saved,shared,problems:late?[late,...problems]:problems};
}

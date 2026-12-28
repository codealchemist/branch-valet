// What this computer remembers of each repository: that you accepted to use BranchValet
// there, and whether Auto Send is on. A new repository starts with Auto Send off.
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {stateRoot} from './state-root.mjs';

export const REPOSITORY=/^[-\w.]+\/[-\w.]+$/;
export function repositoryFolder(repo,root=stateRoot()){
  if(!REPOSITORY.test(repo))throw Error('Expected a GitHub owner/repository.');
  return join(root,'repositories',createHash('sha256').update(repo.toLowerCase()).digest('hex').slice(0,20));
}
// {repo, accepted: a time, autoSend: true or false}
export function readRepository(repo,root){
  try{
    const data=JSON.parse(readFileSync(join(repositoryFolder(repo,root),'state.json'),'utf8'));
    return {repo,accepted:Number(data.accepted)||0,autoSend:data.autoSend===true};
  }catch(error){if(error.code==='ENOENT')return {repo,accepted:0,autoSend:false};throw error;}
}
export function updateRepository(repo,change,root){
  const next={...readRepository(repo,root),...change};
  saveText(repo,'state.json',JSON.stringify(next,null,2)+'\n',root);
  return next;
}
export function saveText(repo,name,text,root){
  const folder=repositoryFolder(repo,root),file=join(folder,name),temp=file+'.'+randomUUID();
  mkdirSync(folder,{recursive:true,mode:0o700});
  writeFileSync(temp,text,{mode:0o600});renameSync(temp,file);
  return file;
}

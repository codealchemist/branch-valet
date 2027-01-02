import {lstat} from 'node:fs/promises';
import {join} from 'node:path';

const privateDirs=new Set(['.git','.branch-valet','.claude','.codex','.aws','.ssh','.kube','.docker','.config','.direnv','node_modules','__MACOSX']);
const privateNames=/^(?:\._|\.DS_Store$|\.env(?:\.|$)|\.envrc$|\.npmrc$|\.pypirc$|\.netrc$|credentials?(?:\.(?:json|ya?ml|toml|txt))?$|secrets?(?:\.(?:json|ya?ml|toml|txt))?$)|\.(?:pem|key|p12|pfx)$/i;

export async function projectFiles(folder,paths){
  const files=[];
  for(const path of paths){
    const parts=path.split('/'),name=parts.at(-1);
    if(parts.some(part=>privateDirs.has(part))||privateNames.test(name))continue;
    try{const info=await lstat(join(folder,path));if(info.isFile()||info.isSymbolicLink())files.push(path);}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  return files;
}

// Deletes the agents' checkouts of merged PRs. A checkout with anything that
// was never published is kept.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {gh} from './pr-github.mjs';
import {local,providerName} from './pr-model.mjs';
import {container} from './pr-runtime.mjs';
import {registry} from './resource-registry.mjs';
import {repoKey} from './task-output.mjs';

const exec=promisify(execFile);
// Prints "keep" for unsaved changes, stashes or commits on any local branch that
// neither the PR nor GitHub has. The arguments
// are all commits of the PR: this checkout may never have seen the newest one. Backups of versions you replaced do not count.
const check=`cd "$1" || exit 1
[ -z "$(git status --porcelain)" ] && [ -z "$(git stash list)" ] || { echo keep; exit 0; }
shift
published=
for sha; do if git cat-file -e "$sha^{commit}" 2>/dev/null; then published="$published $sha"; fi; done
[ -z "$(git rev-list -n 1 HEAD --branches --not --remotes=origin $published)" ] || echo keep`;

export {check as unpublishedCheck};
export async function cleanMergedPrs(repo,{run=exec,github=gh,jobs=()=>registry().read().jobs}={}){
  const key=repoKey(repo)+'-pr',found=new Map(),removed=[],kept=[];
  for(const provider of local){
    let text;
    try{text=(await run('docker',['exec',container(provider),'sh','-c','ls -d /workspace/"$1"/issue-*-work 2>/dev/null || true','list',key],{timeout:15000})).stdout;}
    catch{continue;} // Stopped container: its checkouts are cleaned another time.
    for(const dir of text.split('\n').filter(Boolean)){
      const number=Number(/\/issue-(\d+)-work$/.exec(dir)?.[1]);
      if(number)found.set(number,[...(found.get(number)||[]),{provider,dir}]);
    }
  }
  for(const [number,places] of found){
    const pr=JSON.parse(await github(['pr','view',String(number),'-R',repo,'--json','state,headRefOid,commits']));
    if(pr.state!=='MERGED')continue;
    for(const {provider,dir} of places){
      const name=container(provider);
      if(jobs().some(job=>job.container==='workspace:'+dir))continue;
      const {stdout}=await run('docker',['exec',name,'sh','-c',check,'check',dir,pr.headRefOid,...(pr.commits||[]).map(commit=>commit.oid)],{timeout:15000});
      if(stdout.trim()){kept.push({number,provider});continue;}
      await run('docker',['exec','-e','AGENT_NAME='+provider,'-e','REPO_URL=https://github.com/'+repo+'.git',name,'/usr/local/bin/agent-entrypoint','cleanup',key,String(number)],{timeout:30000});
      removed.push({number,provider});
    }
  }
  return {removed,kept};
}
const names=list=>list.map(item=>'#'+item.number+' ('+providerName(item.provider)+')').join(', ');
export const cleanupText=({removed,kept})=>[removed.length?'Removed checkouts of merged PRs: '+names(removed)+'.':'',
  kept.length?'Kept, with work that was never pushed: '+names(kept)+'.':''].filter(Boolean).join(' ');

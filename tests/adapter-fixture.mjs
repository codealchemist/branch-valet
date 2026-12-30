// Copies the shell parts of the adapters for a test that runs the start script of the
// container, with home instead of the folder of the agent.
import {mkdirSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {adapters} from '../src/agent-adapters.mjs';

export function sandboxAdapters(dir,home){
  for(const [id,{dir:source}] of adapters){
    const folder=join(dir,'guides/adapters',id);
    mkdirSync(folder,{recursive:true});
    for(const name of readdirSync(source).filter(name=>name.endsWith('.sh')))
      writeFileSync(join(folder,name),readFileSync(new URL(name,source),'utf8').replaceAll('/home/agent',home));
  }
}

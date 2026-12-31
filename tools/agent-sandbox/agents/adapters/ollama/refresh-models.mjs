// Writes the models that the local Ollama offers, without its cloud models.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

const dir=process.env.PI_CODING_AGENT_DIR||'/home/agent/.ollama';
const url='http://host.docker.internal:11434/api/tags';
const answer=await fetch(url,{signal:AbortSignal.timeout(8000)});
if(!answer.ok)throw Error('Ollama did not answer.');
const models=(await answer.json()).models?.map(item=>item.name).filter(name=>typeof name==='string'&&/^[\w.:[\]-]{1,100}$/.test(name)&&!name.endsWith(':cloud'))||[];
if(!models.length)throw Error('Ollama has no local model.');
mkdirSync(dir,{recursive:true,mode:0o700});
writeFileSync(join(dir,'models.json'),JSON.stringify({
  providers:{ollama:{baseUrl:'http://127.0.0.1:11434/v1',api:'openai-completions',apiKey:'ollama',models:models.map(id=>({id}))}}
},null,2)+'\n',{mode:0o600});

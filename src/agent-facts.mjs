// Prints what the adapter of an agent says as shell variables, for agent-runtime.sh and
// sign-in.sh. agent-adapters.mjs checked every value: hosts, words and folder names only,
// without spaces or quotes.
import {adapters,authVolume} from './agent-adapters.mjs';

const NESTED='codex-seccomp.json';
export function facts(id){
  const {bin,network,signIn,nestedSandbox}=adapters.get(id),{volume}=signIn;
  // Squid needs a name where there is none.
  const hosts=list=>list?.join(' ')||'invalid.invalid',name=volume?authVolume(id):'';
  if(name&&!/^[\w][\w.-]*$/.test(name))throw Error(volume.env+' is not the name of a Docker volume.');
  // A model on this computer is reached as host.docker.internal, on the port of that server.
  const local=network.model.includes('host.docker.internal');
  return {programs:bin.join(' '),model_domain:hosts(network.model),auth_domain:hosts(network.auth),service_domain:hosts(network.service),
    local_host:local?'host.docker.internal':'invalid.invalid',local_port:local?'11434':'1',
    sign_in:signIn.command.join(' '),sign_in_check:signIn.check.join(' '),auth_target:volume?.path||'',account_volume:name,seccomp_file:nestedSandbox?NESTED:''};
}
if(import.meta.main){
  const id=process.argv[2];
  if(!adapters.has(id)){console.error('Unknown agent: '+id);process.exit(2);}
  console.log(Object.entries(facts(id)).map(([name,value])=>name+"='"+value+"'").join('\n'));
}

// Whether an agent is signed in inside its container.
import {adapters} from './agent-adapters.mjs';
import {patient} from './resource-scheduler.mjs';

export const signInCommand=agent=>adapters.get(agent).signIn.check;
// The text for work that has to wait because there was no answer.
export const noAnswer=name=>'Docker did not answer, so the '+name+' sign-in could not be checked. Try again in a moment.';

// Docker reports its own problems with these codes or texts. Any other code comes from the agent.
const DOCKER=[125,126,127,137],PROBLEM=/^(?:error response from daemon|cannot connect to the docker|failed to connect to the docker|error during connect)/im;
const asked=new Map();
// true, false, or null when Docker gave no answer. Only the agent itself can say no.
// run(args) runs one Docker command.
export async function signedIn(agent,run){
  if(!run){
    // The consoles ask every few seconds, and a slow Docker gets a minute. One question is enough.
    if(!asked.has(agent))asked.set(agent,signedIn(agent,patient).finally(()=>asked.delete(agent)));
    return asked.get(agent);
  }
  try{await run(['exec','branch-valet-agent-'+agent,...signInCommand(agent)]);return true;}
  catch(error){
    const answered=Number.isInteger(error.code)&&!error.killed&&!DOCKER.includes(error.code)&&!PROBLEM.test(String(error.stderr||''));
    return answered?false:null;
  }
}

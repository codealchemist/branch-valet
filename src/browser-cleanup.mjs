// IPC closes even if the dispatcher is killed. Remove only this lease's workers.
import {discard,finish,held} from './docker-cleanup.mjs';
const id=process.argv[2];
if(!/^[0-9a-f-]{36}$/.test(id))throw Error('Invalid browser lease');
const name='live-'+id,resources={containers:[name+'-app',name+'-browser'],networks:[name]};
process.once('disconnect',async()=>{
  if(!held(name))return;
  await finish(name,resources);
  // A command that was under way when its process died can still create something.
  await new Promise(resolve=>setTimeout(resolve,5000));
  await discard(resources).catch(()=>{});
});

// IPC closes even if the dispatcher is killed. Remove only this lease's workers.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const id=process.argv[2];
if(!/^[0-9a-f-]{36}$/.test(id))throw Error('Invalid browser lease');
const prefix='live-'+id,exec=promisify(execFile);
process.once('disconnect',async()=>{
  await exec('docker',['rm','-f',prefix+'-app',prefix+'-browser'],{timeout:30000}).catch(()=>{});
  await exec('docker',['network','rm',prefix],{timeout:30000}).catch(()=>{});
});

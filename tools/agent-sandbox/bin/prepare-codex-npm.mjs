import {readFileSync} from 'node:fs';
import {INSTALL_SECONDS,install,npmCi} from './npm-install.mjs';
// Host orchestration only. No project scripts, package lifecycle hooks or agent
// credentials run in the temporary dependency builder.
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {pipeline} from 'node:stream/promises';
const exec=promisify(execFile);
const [repo,container,revision,image,worker]=process.argv.slice(2);
const read=async (command,args)=>(await exec(command,args,{timeout:30000,maxBuffer:8<<20})).stdout;

async function prepare(){
  const files=revision==="-"?JSON.parse(readFileSync(0,"utf8")):await Promise.all(['package.json','package-lock.json'].map(file=>
    read('gh',['api','repos/'+repo+'/contents/'+file+'?ref='+revision,'-H','Accept: application/vnd.github.raw+json'])));
  const source=JSON.stringify(files);
  const builder=spawn('docker',['run',...(worker?['--name',worker]:[]),'--rm','--pull=never','-i','--read-only','--cap-drop','ALL',
    '--security-opt','no-new-privileges','--memory','2g','--cpus','2','--pids-limit','128',
    '--tmpfs','/tmp:rw,nosuid,nodev,size=1g','--workdir','/tmp','--env','HOME=/tmp',
    '--entrypoint','/usr/bin/timeout',image,'-k','5',String(INSTALL_SECONDS),'sh','-ec',
    `node -e "$1"; ${npmCi} >&2; mkdir -p node_modules; tar -czf - package.json package-lock.json node_modules`,'sh',install],
    {stdio:['pipe','pipe','inherit']});
  const receiver=spawn('docker',['exec','-i',container,'sh','-ec',
    'dir=$(mktemp -d /tmp/tmp.XXXXXXXXXX); if tar -xzf - --no-same-owner -C "$dir"; then echo "$dir"; else rm -rf -- "$dir"; exit 1; fi'],
    {stdio:['pipe','pipe','inherit']});
  let dir='';
  receiver.stdout.on('data',data=>{dir+=data;});
  const done=child=>new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',code=>code===0?resolve():reject(Object.assign(Error(code===124?'Installing the dependencies took more than '+INSTALL_SECONDS/60+' minutes':'dependency transfer exited '+code),{code})));
  });
  builder.stdin.on('error',()=>{});
  builder.stdin.end(source);
  await Promise.all([done(builder),done(receiver),pipeline(builder.stdout,receiver.stdin)]);
  if(!/^\/tmp\/tmp\.[a-zA-Z0-9]+$/.test(dir.trim()))throw Error('Unexpected dependency directory');
  console.log(dir.trim());
}

prepare().catch(error=>{console.error('Failed npm preparation:',error.message.slice(0,220));
  // A timeout, and a container that did not start or was killed, are told apart by their code.
  process.exitCode=[124,125,137].includes(error.code)?error.code:1;});

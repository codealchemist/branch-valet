#!/usr/bin/env node
// Standalone disposable app runner installed into a project by BranchValet.
// This file intentionally uses only Node built-ins and the Docker CLI.
import {execFile,fork,spawn} from 'node:child_process';
import {createServer,request} from 'node:http';
import {connect} from 'node:net';
import {randomUUID} from 'node:crypto';
import {lstat,mkdtemp,rm} from 'node:fs/promises';
import {createServer as netServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {defaultLauncher,launchModes} from './launcher.mjs';
import {projectFiles} from './project-files.mjs';

const exec=promisify(execFile),here=dirname(fileURLToPath(import.meta.url));
const PORT=4173,IMAGE='project-docker-runner:local',LABEL='io.docker-runner.lease';
const limits=['--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','1g','--cpus','2','--pids-limit','256','--tmpfs','/tmp:rw,exec,nosuid,size=1g'];
const npmInstall=`
const fs=require('node:fs');
const [manifest,lockfile]=JSON.parse(fs.readFileSync(0,'utf8'));
const lock=JSON.parse(lockfile);
if(![2,3].includes(lock.lockfileVersion)||!lock.packages||JSON.parse(manifest).workspaces)
  throw Error('Expected a standalone npm project with a v2 or v3 lockfile');
for(const [name,entry] of Object.entries(lock.packages)){
  if(!name)continue;
  if(entry.link||!entry.integrity||!entry.resolved?.startsWith('https://registry.npmjs.org/'))
    throw Error('Only integrity-pinned public npm registry dependencies are supported');
}
fs.writeFileSync('package.json',manifest);fs.writeFileSync('package-lock.json',lockfile);
`;
const npmCi='npm ci --include=dev --ignore-scripts --no-audit --no-fund';
const bridge="const s=require('net').connect("+PORT+",'127.0.0.1');process.stdin.pipe(s);s.pipe(process.stdout);s.on('error',()=>process.exit(1));s.on('close',()=>process.exit(0));";
const publicAddress=address=>{
  if(address.includes(':')){const value=address.toLowerCase();return /^[23]/.test(value)&&!value.startsWith('2001:db8:');}
  const octets=address.split('.').map(Number),[a,b,c]=octets;
  if(octets.length!==4||octets.some(n=>!Number.isInteger(n)||n<0||n>255))return false;
  return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===0||b===168||b===2&&c===0||b===88&&c===99)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
};

function onlyProxy(target){
  const {host,hostname,port}=new URL(target),sockets=new Set();
  const refuse=response=>{response.writeHead(403,{'content-type':'text/plain','connection':'close'});response.end('Blocked by the Docker runner.\n');};
  const server=createServer((incoming,response)=>{
    let url;try{url=new URL(incoming.url);}catch{}
    if(url?.protocol!=='http:'||url.host!==host||url.username)return refuse(response);
    const {'proxy-connection':_,'proxy-authorization':__,...headers}=incoming.headers;
    const outgoing=request({host:hostname,port,method:incoming.method,path:url.pathname+url.search,headers:{...headers,host}},answer=>{response.writeHead(answer.statusCode,answer.headers);answer.pipe(response);});
    outgoing.on('error',()=>{if(response.headersSent)response.destroy();else{response.writeHead(502);response.end();}});
    response.once('close',()=>outgoing.destroy());incoming.pipe(outgoing);
  });
  server.on('connect',(incoming,socket,head)=>{
    socket.on('error',()=>{});if(incoming.url!==host)return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const peer=connect(Number(port),hostname,()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');peer.write(head);peer.pipe(socket);socket.pipe(peer);});
    sockets.add(peer);const end=()=>{sockets.delete(peer);peer.destroy();socket.destroy();};peer.once('error',end);peer.once('close',end);socket.once('close',end);
  });
  server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
  server.on('clientError',(_,socket)=>socket.destroy());
  return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve({url:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(done=>{for(const socket of sockets)socket.destroy();server.close(()=>done());})}));});
}
const proxyArgs=proxy=>['--proxy-server='+proxy,'--proxy-bypass-list=<-loopback>','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1','--disable-quic','--disable-extensions','--disable-sync','--disable-background-networking','--disable-component-update'];
async function openBrowser(url,profile,proxy){
  const args=['--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',...proxyArgs(proxy),'--new-window',url];
  const apps=process.platform==='darwin'?['Google Chrome','Chromium','Brave Browser','Microsoft Edge']:['google-chrome','chromium','chromium-browser','brave-browser','microsoft-edge'];
  for(const app of apps)try{
    if(process.platform==='darwin')await exec('open',['-na',app,'--args',...args],{timeout:15000});
    else{await exec('which',[app]);spawn(app,args,{detached:true,stdio:'ignore'}).once('error',()=>{}).unref();}
    return app;
  }catch{}
  return null;
}
async function closeBrowser(profile){
  let output;try{output=(await exec('ps',['-axo','pid=,command='],{timeout:15000})).stdout;}catch{return;}
  const flag='--user-data-dir='+profile;
  for(const line of output.split('\n')){
    const row=/^\s*(\d+)\s+(.*)$/.exec(line);if(!row||Number(row[1])===process.pid)continue;
    const at=row[2].indexOf(flag),after=at<0?undefined:row[2][at+flag.length];
    if(at>=0&&[undefined,' ','"',"'"].includes(after))try{process.kill(Number(row[1]),'SIGTERM');}catch{}
  }
}
async function waitForClose(){
  if(!process.stdin.isTTY)return new Promise(resolve=>process.once('SIGINT',resolve));
  process.stdin.setRawMode(true);process.stdin.setEncoding('utf8');process.stdin.resume();
  process.stdout.write('\nPress q to stop · r to reopen · l for app logs\n');
  return new Promise(resolve=>{
    const key=async text=>{for(const char of text){if(['q','\x1b','\x03'].includes(char)){process.stdin.off('data',key);process.stdin.setRawMode(false);process.stdin.pause();return resolve('stop');}if(char==='r'||char==='l'){process.stdin.off('data',key);return resolve(char==='r'?'reopen':'logs');}}};
    process.stdin.on('data',key);
  });
}
async function main(){
  if(Number(process.versions.node.split('.')[0])<26)throw Error('The Docker runner needs Node.js 26 or later.');
  let mode=process.argv[3]||'auto';
  if(!['auto','dev','prod'].includes(mode))throw Error('Mode must be dev or prod.');
  const folder=resolve(process.argv[2]||process.cwd()),id=randomUUID().replaceAll('-',''),prefix='docker-runner-'+id.slice(0,24),app=prefix+'-app',deps=prefix+'-deps',proxyName=prefix+'-npm-proxy',network=prefix+'-net';
  const labels=['--label',LABEL+'='+id];let server,browserProxy,profile,stopped=false;
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Interactive terminal required.');
  const watchdog=fork(fileURLToPath(import.meta.url),['--watchdog',prefix],{detached:true,stdio:['ignore','ignore','ignore','ipc']});
  watchdog.unref();watchdog.channel?.unref();
  const docker=args=>exec('docker',args,{timeout:180000,maxBuffer:8<<20}).then(result=>result.stdout);
  const startupKey=text=>{if([...text].some(char=>char==='q'||char==='\x1b'||char==='\x03'))process.kill(process.pid,'SIGINT');};
  const cleanup=async()=>{if(stopped)return;stopped=true;process.stdin.off('data',startupKey);if(process.stdin.isTTY)process.stdin.setRawMode(false);process.stdin.pause();if(profile)await closeBrowser(profile);await browserProxy?.close();await new Promise(done=>server?server.close(()=>done()):done());await docker(['rm','-f',app,deps,proxyName]).catch(()=>{});await docker(['network','rm',network]).catch(()=>{});if(profile)await rm(profile,{recursive:true,force:true}).catch(()=>{});watchdog.disconnect();};
  process.once('SIGINT',()=>void cleanup().finally(()=>process.exit(130)));process.once('SIGTERM',()=>void cleanup().finally(()=>process.exit(143)));
  process.stdin.setRawMode(true);process.stdin.setEncoding('utf8');process.stdin.resume();process.stdin.on('data',startupKey);
  try{
    await docker(['info']);
    await docker(['build','--pull','-f',join(here,'Dockerfile'),'-t',IMAGE,here]);
    await docker(['network','create','--internal',...labels,network]);
    await docker(['run','-d',...labels,...limits,'--network',network,'--name',app,'--entrypoint','sleep',IMAGE,'infinity']);
    await docker(['exec',app,'mkdir','/tmp/app']);
    const tracked=(await exec('git',['-C',folder,'ls-files','--cached','--others','--exclude-standard','-z'],{timeout:30000,maxBuffer:64<<20})).stdout;
    const paths=tracked.split('\0').filter(Boolean);
    for(const name of ['package.json','package-lock.json','docker-run.sh'])if(!paths.includes(name))paths.push(name);
    try{const info=await lstat(join(folder,'docker-run.sh'));if(!info.isFile()||info.isSymbolicLink())throw Error('docker-run.sh must be a regular file.');}catch(error){if(error.code!=='ENOENT')throw error;}
    const files=await projectFiles(folder,paths);
    if(!files.includes('package.json')||!files.includes('package-lock.json'))throw Error('This runner needs package.json and package-lock.json in the repository.');
    // macOS bsdtar otherwise synthesizes ._ AppleDouble entries from extended attributes.
    const source=spawn('tar',['-cf','-','-C',folder,'--null','-T','-'],{stdio:['pipe','pipe','ignore'],env:{...process.env,COPYFILE_DISABLE:'1'}});
    const receiver=spawn('docker',['exec','-i','-w','/tmp/app',app,'tar','--no-same-owner','-xf','-'],{stdio:['pipe','ignore','ignore']});
    source.stdin.on('error',()=>{});receiver.stdin.on('error',()=>{});source.stdin.end(files.join('\0')+'\0');source.stdout.pipe(receiver.stdin);
    await Promise.all([new Promise((resolve,reject)=>{source.once('error',reject);source.once('close',code=>code===0?resolve():reject(Error('Project copy failed')));}),new Promise((resolve,reject)=>{receiver.once('error',reject);receiver.once('close',code=>code===0?resolve():reject(Error('Project copy failed')));})]);
    const pair=JSON.parse((await docker(['exec','-w','/tmp/app',app,'node','-e',"process.stdout.write(JSON.stringify(['package.json','package-lock.json'].map(f=>require('fs').readFileSync(f,'utf8'))))"])).trim());
    const manifest=JSON.parse(pair[0]);
    if(mode==='auto')mode=launchModes(manifest)[0]||'dev';
    if(!files.includes('docker-run.sh')){
      const launcher=defaultLauncher(manifest);
      if(!launcher)throw Error('Could not infer this app’s launch command. Create docker-run.sh in the project root and try again.');
      const writer=spawn('docker',['exec','-i','-w','/tmp/app',app,'sh','-c','cat > docker-run.sh && chmod 755 docker-run.sh'],{stdio:['pipe','ignore','inherit']});
      writer.stdin.end(launcher);
      await new Promise((resolve,reject)=>{writer.once('error',reject);writer.once('close',code=>code===0?resolve():reject(Error('Could not prepare docker-run.sh.')));});
    }
    await docker(['run','-d',...labels,'--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','256m','--cpus','1','--pids-limit','64','--tmpfs','/tmp:rw,nosuid,nodev,size=32m','--network',network,'--network-alias','npm-proxy','--name',proxyName,'--entrypoint','node',IMAGE,'/opt/docker-runner/npm-proxy.mjs']);
    await docker(['network','connect','bridge',proxyName]);
    const builder=spawn('docker',['run','-i',...labels,'--name',deps,'--pull=never','--network',network,'--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','2g','--cpus','2','--pids-limit','128','--tmpfs','/tmp:rw,nosuid,nodev,size=1g','--workdir','/tmp','--env','HOME=/tmp','--env','HTTPS_PROXY=http://npm-proxy:3128','--env','https_proxy=http://npm-proxy:3128','--entrypoint','/usr/bin/timeout',IMAGE,'-k','5','360','sh','-ec',`mkdir /tmp/app; cd /tmp/app; node -e "$1"; ${npmCi} >&2; tar -cf - node_modules`,'sh',npmInstall],{stdio:['pipe','pipe','inherit']});
    const depReceiver=spawn('docker',['exec','-i','-w','/tmp/app',app,'sh','-ec','mkdir -p /tmp/deps; tar --no-same-owner -xf - -C /tmp/deps; mv /tmp/deps/node_modules .; rmdir /tmp/deps'],{stdio:['pipe','ignore','ignore']});
    builder.stdin.on('error',()=>{});depReceiver.stdin.on('error',()=>{});builder.stdin.end(JSON.stringify(pair));builder.stdout.pipe(depReceiver.stdin);
    const waitChild=child=>new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Dependency installation failed with exit '+code)));});
    try{await Promise.all([waitChild(builder),waitChild(depReceiver)]);}finally{await docker(['rm','-f',proxyName]).catch(()=>{});}
    await docker(['exec','-d','-w','/tmp/app',app,'sh','-c','sh ./docker-run.sh '+mode+' >/tmp/server.log 2>&1 & pid=$!; echo "$pid" >/tmp/server.pid; wait "$pid"']);
    let ready=false;for(let i=0;i<120&&!ready;i++){
      try{await docker(['exec',app,'node','-e',"fetch('http://127.0.0.1:"+PORT+"').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]);ready=true;}
      catch{const running=await docker(['exec',app,'sh','-c','kill -0 "$(cat /tmp/server.pid)"']).then(()=>true,()=>false);if(!running)break;await new Promise(resolve=>setTimeout(resolve,500));}
    }
    if(!ready)throw Error('The app did not answer on port '+PORT+'. '+await docker(['exec',app,'tail','-c','1500','/tmp/server.log']).catch(()=>''));
    server=netServer(socket=>{const relay=spawn('docker',['exec','-i',app,'node','-e',bridge],{stdio:['pipe','pipe','ignore']});relay.stdin.on('error',()=>{});socket.on('error',()=>{});socket.pipe(relay.stdin);relay.stdout.pipe(socket);const end=()=>{socket.destroy();relay.kill();};socket.once('close',end);relay.once('close',end);relay.once('error',end);});
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const url='http://127.0.0.1:'+server.address().port+'/';browserProxy=await onlyProxy(url);profile=await mkdtemp(join(tmpdir(),'docker-runner-browser-'));watchdog.send({profile});
    let browser=await openBrowser(url,profile,browserProxy.url);
    console.log('App: '+url+'\nBrowser: '+(browser||'No supported browser found; press r to retry.'));
    process.stdin.off('data',startupKey);
    for(;;){const action=await waitForClose();if(action==='stop')break;if(action==='reopen'){browser=await openBrowser(url,profile,browserProxy.url);console.log('Browser: '+(browser||'No supported browser found.'));}if(action==='logs')console.log(await docker(['exec',app,'tail','-c','6000','/tmp/server.log']).catch(error=>'Log unavailable: '+error.message));}
  }finally{await cleanup();}
}
if(process.argv[2]==='--watchdog'){
  const prefix=process.argv[3];
  if(!/^docker-runner-[a-f0-9]{24}$/.test(prefix))process.exit(2);
  let profile;process.on('message',message=>{if(typeof message?.profile==='string')profile=message.profile;});
  process.once('disconnect',()=>void (async()=>{
    await new Promise(resolve=>setTimeout(resolve,5000));
    if(profile){await closeBrowser(profile);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
    const docker=args=>exec('docker',args,{timeout:30000}).then(result=>result.stdout);
    await docker(['rm','-f',prefix+'-app',prefix+'-deps',prefix+'-npm-proxy']).catch(()=>{});
    await docker(['network','rm',prefix+'-net']).catch(()=>{});
  })().finally(()=>process.exit()));
}else main().catch(error=>{console.error(error.stderr||error.message);process.exitCode=1;});

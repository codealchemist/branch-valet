// Manual live test: runs a checked commit in a sandboxed app container and
// opens it in a throwaway browser profile on this machine.
//
// The app container is on its own internal Docker network with no internet
// access. A relay on 127.0.0.1 forwards one random local port to the dev server,
// one `docker exec` stream per connection, so nothing is published by Docker
// and the network stays internal. Only the web page reaches the local browser,
// in a fresh profile without cookies, extensions or sign-ins. That browser has a proxy
// that only lets it reach this address, so the page cannot call out through it.
import {finish,hold} from './docker-cleanup.mjs';
import {onlyProxy,proxyArgs} from './live-proxy.mjs';
import {gitTransport} from './git-transport.mjs';
import {INSTALL_SECONDS,install as manifestCheck,npmCi} from '../tools/agent-sandbox/bin/npm-install.mjs';
import {projectFiles} from './docker-runner/project-files.mjs';
import {defaultLauncher,launchModes} from './docker-runner/launcher.mjs';
import {execFile,fork,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const PORT=4173;
const LOCAL_IMAGE='branch-valet-live-test:local';
const IMAGE_SOURCE='io.branch-valet.live-test-source';
const image=()=>process.env.AGENT_SANDBOX_IMAGE||'branch-valet-agent-sandbox:local';
const limits=['--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','1g','--cpus','2','--pids-limit','256','--tmpfs','/tmp:rw,exec,nosuid,size=1g'];
const bridge="const s=require('net').connect("+PORT+",'127.0.0.1');process.stdin.pipe(s);s.pipe(process.stdout);s.on('error',()=>process.exit(1));s.on('close',()=>process.exit(0));";
const closed=child=>new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Transfer failed with exit '+code)));});

// Streams stdout of one command into stdin of another.
async function pipe(from,to){
  const source=spawn(from[0],from.slice(1),{stdio:['ignore','pipe','ignore']});
  const target=spawn(to[0],to.slice(1),{stdio:['pipe','ignore','ignore']});
  target.stdin.on('error',()=>{});source.stdout.pipe(target.stdin);
  await Promise.all([closed(source),closed(target)]);
}
async function copyLocalProject(folder,app){
  const {stdout}=await exec('git',['-C',folder,'ls-files','--cached','--others','--exclude-standard','-z'],{timeout:30000,maxBuffer:64<<20});
  const paths=stdout.split('\0').filter(Boolean);
  for(const name of ['package.json','package-lock.json','docker-run.sh'])if(!paths.includes(name))paths.push(name);
  const files=await projectFiles(folder,paths);
  // macOS bsdtar otherwise synthesizes ._ AppleDouble entries from extended attributes.
  const source=spawn('tar',['-cf','-','-C',folder,'--null','-T','-'],{stdio:['pipe','pipe','ignore'],env:{...process.env,COPYFILE_DISABLE:'1'}});
  const target=spawn('docker',['exec','-i','-w','/tmp/app',app,'tar','--no-same-owner','-xf','-'],{stdio:['pipe','ignore','ignore']});
  source.stdin.on('error',()=>{});target.stdin.on('error',()=>{});
  source.stdin.end(files.join('\0')+(files.length?'\0':''));source.stdout.pipe(target.stdin);
  await Promise.all([closed(source),closed(target)]);
  return files;
}
async function localImage(docker){
  const context=fileURLToPath(new URL('../tools/live-test/',import.meta.url));
  const source=createHash('sha256').update(await readFile(join(context,'Dockerfile'))).update(await readFile(join(context,'npm-proxy.mjs'))).digest('hex');
  try{
    const label=(await docker(['image','inspect','--format','{{ index .Config.Labels "'+IMAGE_SOURCE+'" }}',LOCAL_IMAGE])).trim();
    if(label===source)return LOCAL_IMAGE;
  }catch{}
  await docker(['build','--pull=false','--label',IMAGE_SOURCE+'='+source,'-f',join(context,'Dockerfile'),'-t',LOCAL_IMAGE,context]);
  return LOCAL_IMAGE;
}

// Chromium-family browsers accept a separate profile folder. Returns a
// description of what was opened, or null when no supported browser exists.
export async function closeIsolated(profile,{run=exec,kill=process.kill}={}){
  let output;
  try{output=(await run('ps',['-axo','pid=,command='],{timeout:15000})).stdout;}
  catch{return 0;}
  const flag='--user-data-dir='+profile,pids=output.split('\n').flatMap(line=>{
    const row=/^\s*(\d+)\s+(.*)$/.exec(line);
    if(!row)return [];
    const at=row[2].indexOf(flag),after=at<0?undefined:row[2][at+flag.length];
    return row&&at>=0&&[undefined,' ','"',"'"].includes(after)?[Number(row[1])]:[];
  }).filter(pid=>pid!==process.pid);
  let closed=0;
  for(const pid of pids)try{kill(pid,'SIGTERM');closed++;}catch{}
  return closed;
}

export async function openIsolated(url,profile,proxy,{platform=process.platform,run=exec,env=process.env,onClose=()=>{}}={}){
  const args=['--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',...proxyArgs(proxy),'--new-window',url];
  onClose(()=>closeIsolated(profile,{run}));
  if(env.DISPATCH_LIVE_BROWSER){
    spawn(env.DISPATCH_LIVE_BROWSER,args,{detached:true,stdio:'ignore'}).unref();
    return env.DISPATCH_LIVE_BROWSER;
  }
  const apps=platform==='darwin'?['Google Chrome','Chromium','Brave Browser','Microsoft Edge']:['google-chrome','chromium','chromium-browser','brave-browser','microsoft-edge'];
  for(const app of apps){
    try{
      if(platform==='darwin')await run('open',['-na',app,'--args',...args],{timeout:15000});
      else{await run('which',[app]);spawn(app,args,{detached:true,stdio:'ignore'}).once('error',()=>{}).unref();}
      return app;
    }catch{}
  }
  return null;
}

// source: {kind:'local',folder} copies the working tree and installs its locked
// public npm dependencies without lifecycle scripts. {kind:'checkout', repo,
// container, dir, sha} copies that commit and its installed dependencies. {kind:'pr', repo, sha,
// base} downloads the PR head and installs the base dependencies, so it refuses
// heads that change package manifests.
export async function startLiveTest(source,{mode='dev',onStage=()=>{},open=openIsolated,commit=({repo,container,dir,sha})=>gitTransport({repo,container,dir}).archive(sha),docker=args=>exec('docker',args,{timeout:180000,maxBuffer:8<<20}).then(r=>r.stdout)}={}){
  if(source.kind==='local'&&!['auto','dev','prod'].includes(mode))throw Error('Mode must be dev or prod.');
  const id=randomUUID(),prefix='live-'+id,app=prefix+'-app',deps=prefix+'-deps',npmProxy=prefix+'-npm-proxy';
  let runMode=mode;
  const watchdog=fork(fileURLToPath(new URL('./browser-cleanup.mjs',import.meta.url)),[id],{detached:true,stdio:['ignore','ignore','ignore','ipc']});
  let server,proxy,profile,stopped=false;
  const browserClosers=new Set();
  const sockets=new Set();
  async function stop(){
    if(stopped)return;stopped=true;
    for(const close of browserClosers)await close().catch(()=>{});
    browserClosers.clear();
    for(const socket of sockets)socket.destroy();
    await proxy?.close();
    await new Promise(resolve=>server?server.close(()=>resolve()):resolve());
    await finish(prefix,{containers:[app,deps,npmProxy],networks:[prefix]},{run:docker});
    watchdog.disconnect();
    if(profile)await rm(profile,{recursive:true,force:true}).catch(()=>{});
  }
  try{
    onStage('Creating the sandboxed app container');
    const labels=hold(prefix);
    await docker(['network','create',...labels,'--internal',prefix]);
    const appImage=source.kind==='local'?await localImage(docker):image();
    await docker(['run','-d',...labels,...limits,'--network',prefix,'--name',app,'--entrypoint','sleep',appImage,'infinity']);
    await docker(['exec',app,'mkdir','/tmp/app']);
    const into=['docker','exec','-i','-w','/tmp/app',app];
    if(source.kind==='local'){
      onStage('Copying Git files and non-ignored changes, leaving local secrets out');
      const files=await copyLocalProject(source.folder,app);
      onStage('Checking the npm lock file');
      const raw=(await docker(['exec','-w','/tmp/app',app,'node','-e',"process.stdout.write(JSON.stringify(['package.json','package-lock.json'].map(f=>require('fs').readFileSync(f,'utf8'))))"])).trim();
      const pair=JSON.parse(raw);
      const manifest=JSON.parse(pair[0]);
      runMode=mode==='auto'?launchModes(manifest)[0]||'dev':mode;
      if(!files.includes('docker-run.sh')){
        const launcher=defaultLauncher(manifest);
        if(!launcher||!launchModes(manifest).includes(runMode))throw Error('Could not infer the '+runMode+' launch command. Create docker-run.sh in the project root and try again.');
        const writer=spawn('docker',['exec','-i','-w','/tmp/app',app,'sh','-c','cat > docker-run.sh && chmod 755 docker-run.sh'],{stdio:['pipe','ignore','inherit']});
        writer.stdin.end(launcher);
        await closed(writer);
      }
      onStage('Installing locked npm dependencies without lifecycle scripts or open internet access');
      await docker(['run','-d',...labels,'--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
        '--memory','256m','--cpus','1','--pids-limit','64','--tmpfs','/tmp:rw,nosuid,nodev,size=32m',
        '--network',prefix,'--network-alias','npm-proxy','--name',npmProxy,'--entrypoint','node',appImage,'/opt/branch-valet/npm-proxy.mjs']);
      await docker(['network','connect','bridge',npmProxy]);
      const builder=spawn('docker',['run','-i',...labels,'--name',deps,'--pull=never','--network',prefix,'--read-only','--cap-drop','ALL',
        '--security-opt','no-new-privileges','--memory','2g','--cpus','2','--pids-limit','128',
        '--tmpfs','/tmp:rw,nosuid,nodev,size=1g','--workdir','/tmp','--env','HOME=/tmp',
        '--env','HTTPS_PROXY=http://npm-proxy:3128','--env','https_proxy=http://npm-proxy:3128',
        '--entrypoint','/usr/bin/timeout',appImage,'-k','5',String(INSTALL_SECONDS),'sh','-ec',
        `mkdir /tmp/app; cd /tmp/app; node -e "$1"; ${npmCi} >&2; tar -cf - node_modules`,'sh',manifestCheck],{stdio:['pipe','pipe','inherit']});
      const receiver=spawn('docker',['exec','-i','-w','/tmp/app',app,'sh','-ec','mkdir -p /tmp/deps; tar --no-same-owner -xf - -C /tmp/deps; mv /tmp/deps/node_modules .; rmdir /tmp/deps'],{stdio:['pipe','ignore','ignore']});
      builder.stdin.on('error',()=>{});receiver.stdin.on('error',()=>{});
      builder.stdin.end(JSON.stringify(pair));builder.stdout.pipe(receiver.stdin);
      try{await Promise.all([closed(builder),closed(receiver)]);}
      finally{await docker(['rm','-f',npmProxy]).catch(()=>{});}
    }else if(source.kind==='checkout'){
      if(!/^[0-9a-f]{40}$/.test(source.sha))throw Error('Invalid commit');
      onStage('Copying '+source.sha.slice(0,8)+' from the private repository');
      const [command,args]=await commit(source);
      await pipe([command,...args],[...into,'tar','--strip-components=1','-xzf','-']);
      const deps=(await docker(['exec','-w',source.dir,source.container,'sh','-c','test ! -d node_modules || echo yes'])).trim();
      if(deps){onStage('Copying the approved dependencies');await pipe(['docker','exec','-w',source.dir,source.container,'tar','-cf','-','node_modules'],[...into,'tar','-xf','-']);}
    }else{
      onStage('Downloading PR head '+source.sha.slice(0,8));
      await pipe(['gh','api','repos/'+source.repo+'/tarball/'+source.sha],[...into,'tar','--strip-components=1','-xzf','-']);
      onStage('Installing base dependencies without lifecycle scripts');
      const builder=fileURLToPath(new URL('../tools/agent-sandbox/bin/prepare-codex-npm.mjs',import.meta.url));
      const {stdout}=await exec(process.execPath,[builder,source.repo,app,source.base,image()],{timeout:(INSTALL_SECONDS+20)*1000});
      const deps=stdout.trim();
      if(!/^\/tmp\/tmp\.[a-zA-Z0-9]+$/.test(deps))throw Error('Unexpected dependency directory');
      try{await docker(['exec','-w','/tmp/app',app,'sh','-ec','cmp -s package.json "$1/package.json"; cmp -s package-lock.json "$1/package-lock.json"; mv "$1/node_modules" .','sh',deps]);}
      catch{throw Error('This PR changes package manifests. Test it from Review update, where new packages go through approval.');}
    }
    onStage(source.kind==='local'?'Starting docker-run.sh in '+runMode+' mode':'Starting npm run dev');
    const command=source.kind==='local'?'sh ./docker-run.sh '+runMode:'npm run dev -- --host 0.0.0.0 --port '+PORT;
    const launch=command+' >/tmp/server.log 2>&1 & pid=$!; echo "$pid" >/tmp/server.pid; wait "$pid"';
    await docker(['exec','-d','-w','/tmp/app',app,'sh','-c',launch]);
    let ready=false;
    for(let i=0;i<120&&!ready;i++){
      try{await docker(['exec',app,'node','-e',"fetch('http://127.0.0.1:"+PORT+"').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]);ready=true;}
      catch{
        const running=await docker(['exec',app,'sh','-c','kill -0 "$(cat /tmp/server.pid)"']).then(()=>true,()=>false);
        if(!running)break;
        await new Promise(resolve=>setTimeout(resolve,500));
      }
    }
    if(!ready)throw Error('The app did not answer on port '+PORT+'. '+await docker(['exec',app,'tail','-c','1500','/tmp/server.log']).catch(()=>''));
    server=createServer(socket=>{
      sockets.add(socket);
      const relay=spawn('docker',['exec','-i',app,'node','-e',bridge],{stdio:['pipe','pipe','ignore']});
      relay.stdin.on('error',()=>{});socket.on('error',()=>{});
      socket.pipe(relay.stdin);relay.stdout.pipe(socket);
      const end=()=>{sockets.delete(socket);socket.destroy();relay.kill();};
      socket.once('close',end);relay.once('close',end);relay.once('error',end);
    });
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const url='http://127.0.0.1:'+server.address().port+'/';
    proxy=await onlyProxy(url);
    profile=await mkdtemp(join(tmpdir(),'branch-valet-live-'));
    onStage('Opening a fresh host browser profile; the browser itself is not containerized');
    const opened=close=>browserClosers.add(close);
    const browser=await open(url,profile,proxy.url,{onClose:opened}).catch(()=>null);
    return {url,browser,
      reopen:()=>open(url,profile,proxy.url,{onClose:opened}).catch(()=>null),
      log:()=>docker(['exec',app,'tail','-c','6000','/tmp/server.log']).catch(error=>'Log unavailable · '+error.message),
      stop};
  }catch(error){await stop();throw error;}
}

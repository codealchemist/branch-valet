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
import {INSTALL_SECONDS} from '../tools/agent-sandbox/bin/npm-install.mjs';
import {execFile,fork,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const PORT=4173;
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

// Chromium-family browsers accept a separate profile folder. Returns a
// description of what was opened, or null when no supported browser exists.
export async function openIsolated(url,profile,proxy,{platform=process.platform,run=exec,env=process.env}={}){
  const args=['--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',...proxyArgs(proxy),'--new-window',url];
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

// source: {kind:'checkout', repo, container, dir, sha} copies that commit and the
// installed dependencies from the provider checkout. {kind:'pr', repo, sha,
// base} downloads the PR head and installs the base dependencies, so it refuses
// heads that change package manifests.
export async function startLiveTest(source,{onStage=()=>{},open=openIsolated,commit=({repo,container,dir,sha})=>gitTransport({repo,container,dir}).archive(sha),docker=args=>exec('docker',args,{timeout:180000,maxBuffer:8<<20}).then(r=>r.stdout)}={}){
  const id=randomUUID(),prefix='live-'+id,app=prefix+'-app';
  const watchdog=fork(fileURLToPath(new URL('./browser-cleanup.mjs',import.meta.url)),[id],{detached:true,stdio:['ignore','ignore','ignore','ipc']});
  let server,proxy,profile,stopped=false;
  const sockets=new Set();
  async function stop(){
    if(stopped)return;stopped=true;
    for(const socket of sockets)socket.destroy();
    await proxy?.close();
    await new Promise(resolve=>server?server.close(()=>resolve()):resolve());
    await finish(prefix,{containers:[app],networks:[prefix]},{run:docker});
    watchdog.disconnect();
    if(profile)await rm(profile,{recursive:true,force:true}).catch(()=>{});
  }
  try{
    onStage('Creating the sandboxed app container');
    const labels=hold(prefix);
    await docker(['network','create',...labels,'--internal',prefix]);
    await docker(['run','-d',...labels,...limits,'--network',prefix,'--name',app,'--entrypoint','sleep',image(),'infinity']);
    await docker(['exec',app,'mkdir','/tmp/app']);
    const into=['docker','exec','-i','-w','/tmp/app',app];
    if(source.kind==='checkout'){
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
    onStage('Starting npm run dev');
    await docker(['exec','-d','-w','/tmp/app',app,'sh','-c','npm run dev -- --host 0.0.0.0 --port '+PORT+' >/tmp/server.log 2>&1']);
    let ready=false;
    for(let i=0;i<120&&!ready;i++){
      try{await docker(['exec',app,'curl','-fsS','-o','/dev/null','http://localhost:'+PORT]);ready=true;}
      catch{await new Promise(resolve=>setTimeout(resolve,500));}
    }
    if(!ready)throw Error('The dev server did not answer on port '+PORT+'. '+await docker(['exec',app,'tail','-c','1500','/tmp/server.log']).catch(()=>''));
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
    const browser=await open(url,profile,proxy.url).catch(()=>null);
    return {url,browser,
      reopen:()=>open(url,profile,proxy.url).catch(()=>null),
      log:()=>docker(['exec',app,'tail','-c','6000','/tmp/server.log']).catch(error=>'Log unavailable · '+error.message),
      stop};
  }catch(error){await stop();throw error;}
}

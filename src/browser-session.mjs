import {execFile,fork,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {BROWSER_IMAGE,finish,hold} from './docker-cleanup.mjs';
import {resources} from './resource-scheduler.mjs';
import {INSTALL_SECONDS} from '../tools/agent-sandbox/bin/npm-install.mjs';
import {validateChange} from './approvals.mjs';
import {workflow} from './workflow.mjs';
import {SIZES} from './captures.mjs';
const exec=promisify(execFile);
const docker=async args=>(await exec('docker',args,{timeout:180000,maxBuffer:32<<20})).stdout;
const commands=['open','reload','sync','click','point','key','text','logs','screenshot','webgl','wait','fill','size','eval','run','capture'];
const RUN_SECONDS=300;
// How long an agent waits for one of the test browsers, less than its own tool allows,
// and how long one stays open without use.
const WAIT_MS=90000,IDLE_MS=600000;
const limits=['--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','1g','--cpus','2','--pids-limit','256','--tmpfs','/tmp:rw,exec,nosuid,size=1g'];
const client="const s=require('net').connect('/tmp/browser.sock',()=>s.write(process.argv[1]+'\\n'));s.pipe(process.stdout)";
const closed=p=>new Promise((resolve,reject)=>{p.once('error',reject);p.once('close',c=>c===0?resolve():reject(Error('Snapshot transfer failed')));});

// The manifests the reviewed revision may install: those of the base branch now,
// those of the commit the PR started from, or the pair the owner approved for
// this issue or PR. A lockfile that only the PR contains is never installed.
export async function trustedManifests(found,{repo,pr,base,head,branch},{api,state=(number,isPr)=>workflow(repo,number,isPr).read()}){
  // The agent may take packages out and change scripts.
  let fresh=false;
  const same=pair=>pair?.length===2&&(pair.every((text,i)=>text===found[i])||(()=>{try{validateChange(pair,found,{fresh});return true;}catch{return false;}})());
  const at=sha=>Promise.all(['package.json','package-lock.json'].map(file=>api('repos/'+repo+'/contents/'+file+'?ref='+sha,'raw')));
  const issue=/^agent\/issue-(\d+)$/.exec(branch)?.[1];
  const sources=[()=>at(base),
    async()=>at(JSON.parse(await api('repos/'+repo+'/compare/'+base+'...'+head)).merge_base_commit.sha),
    ()=>state(pr,true).authorized?.pair,...(issue?[()=>state(issue,false).authorized?.pair]:[])];
  let problem;
  for(const source of sources){
    try{if(same(await source()))return found;}catch(error){problem??=error;if(source===sources[0]&&/HTTP 404/.test(String(error.stderr||error.message)))fresh=true;}
  }
  throw Error('The dependencies of this revision are not the ones of the base branch and were not approved, so the app cannot start here.'+
    (problem?' '+String(problem.stderr||problem.message).slice(0,300):''));
}
const github=async(path,raw)=>(await exec('gh',['api',path,...(raw?['-H','Accept: application/vnd.github.raw+json']:[])],{timeout:30000,maxBuffer:8<<20})).stdout;

// The files of the checkout as one Git tree, also those that are not committed yet. It
// uses a copy of the index, so the agent's own index does not change. The copy keeps its
// time, which tells Git about files that changed right after it was written.
const treeOf=`index=$(mktemp); trap 'rm -f "$index"' EXIT
cp -p "$(git rev-parse --git-path index)" "$index"; export GIT_INDEX_FILE="$index"
git add -A; git write-tree`;

// Each agent turn has its own lease, app and browser. Workers are created on first use.
export function browserSession(container,dir,id,options={},{schedule=resources.run,idleMs=IDLE_MS}={}){
  const prefix='live-'+id,app=prefix+'-app',browser=prefix+'-browser';
  const relay=spawn('docker',['exec','-i','-e','DISPATCH_LEASE='+id,container,'browser-tool','--relay'],{stdio:['pipe','pipe','ignore']});
  relay.stdin.on('error',()=>{});
  let active=false,stopped=false,idled=false,watchdog,slot,idle,closing;
  const abort=new AbortController();
  let previous=new Map(),tree='';
  async function snapshot(includeDependencies){
    const inventory=`
import os, stat, subprocess, json
paths=subprocess.check_output(['git','ls-files','-co','--exclude-standard','-z']).split(b'\\0')
rows=[]
for raw in paths:
    if not raw: continue
    name=os.fsdecode(raw)
    if name.split('/')[0] in ('.git','node_modules'): continue
    if os.path.realpath(os.path.dirname(name))!=os.path.abspath(os.path.dirname(name)): continue
    try: info=os.lstat(name)
    except FileNotFoundError: continue
    if stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
        rows.append([name,str((info.st_mode,info.st_size,info.st_mtime_ns,info.st_ctime_ns))])
print(json.dumps(rows))
`;
    const files=new Map(JSON.parse(await docker(['exec','-w',dir,container,'python3','-c',inventory])));
    const removed=[...previous.keys()].filter(path=>!files.has(path));
    for(let i=0;i<removed.length;i+=100)
      await docker(['exec','-w','/tmp/app',app,'rm','-f','--',...removed.slice(i,i+100)]);
    const changed=[...files].filter(([path,version])=>previous.get(path)!==version).map(([path])=>path);
    if(includeDependencies){
      const found=await docker(['exec','-w',dir,container,'sh','-c','test ! -d node_modules || echo yes']);
      if(found.trim())changed.push('node_modules');
    }
    if(changed.length){
      const source=spawn('docker',['exec','-i','-w',dir,container,'tar','-cf','-','--null','-T','-'],{stdio:['pipe','pipe','ignore']});
      source.stdin.on('error',()=>{});source.stdin.end(changed.join('\0')+'\0');
      const target=spawn('docker',['exec','-i','-w','/tmp/app',app,'tar','-xf','-'],{stdio:['pipe','ignore','ignore']});
      target.stdin.on('error',()=>{});source.stdout.pipe(target.stdin);
      await Promise.all([closed(source),closed(target)]);
    }
    previous=files;
    // Tells later whether the work changed after a capture. Empty when unknown.
    if(options.captures)tree=(await docker(['exec','-w',dir,container,'sh','-ec',treeOf]).catch(()=>'')).trim();
  }
  // A place among the test browsers of all consoles, kept until the browser closes.
  async function reserve(){
    let leave;
    const left=new Promise(resolve=>{leave=resolve;});
    await new Promise((resolve,reject)=>{
      const place=schedule('browser',{label:container.replace(/^branch-valet-agent-/,'')+' test browser',container:browser,timeoutMs:WAIT_MS,signal:abort.signal},()=>{resolve();return left;});
      slot={leave:()=>{leave();return place.catch(()=>{});}};
      place.catch(reject);
    }).catch(error=>{
      slot=undefined;
      throw /^Resource wait expired/.test(error.message)?Error('No test browser is free now. Other agents are using them. Go on with other work and try again in a few minutes.'):error;
    });
  }
  async function cleanup(){
    clearTimeout(idle);active=false;
    if(!slot)return;
    await finish(prefix,{containers:[app,browser],networks:[prefix]});
    await slot.leave();slot=undefined;
  }
  async function start(){
    await reserve();
    const labels=hold(prefix);
    previous=new Map();
    // Its own session: stopping an agent signals the whole group of its process.
    watchdog??=fork(fileURLToPath(new URL('./browser-cleanup.mjs',import.meta.url)),[id],{detached:true,stdio:['ignore','ignore','ignore','ipc']});
    const context=fileURLToPath(new URL('../tools/agent-sandbox/',import.meta.url));
    await docker(['build','-q','-f',context+'browser.Dockerfile','-t','dispatcher-live-browser','--label',BROWSER_IMAGE+'=1',context]);
    await docker(['network','create',...labels,'--internal',prefix]);
    await docker(['run','-d',...labels,...limits,'--network',prefix,'--network-alias','app','--name',app,
      '--entrypoint','sleep',process.env.AGENT_SANDBOX_IMAGE||'branch-valet-agent-sandbox:local','infinity']);
    await docker(['exec',app,'mkdir','/tmp/app']);
    if(options.sha){
      const archive=spawn('gh',['api','repos/'+options.repo+'/tarball/'+options.sha],{stdio:['ignore','pipe','ignore']});
      const target=spawn('docker',['exec','-i','-w','/tmp/app',app,'tar','--strip-components=1','-xzf','-'],{stdio:['pipe','ignore','ignore']});
      target.stdin.on('error',()=>{});archive.stdout.pipe(target.stdin);
      await Promise.all([closed(archive),closed(target)]);
    }else await snapshot(!options.review);
    if(options.review){
      const info=JSON.parse((await exec('gh',['pr','view',String(options.pr),'-R',options.repo,'--json','headRefOid,baseRefOid,headRefName'])).stdout);
      const head=options.sha||(await docker(['exec','-w',dir,container,'git','rev-parse','HEAD'])).trim();
      if(head!==info.headRefOid)throw Error('Review checkout differs from current PR head');
      const builder=context+'bin/prepare-codex-npm.mjs';
      const found=JSON.parse(await docker(['exec','-w','/tmp/app',app,'node','-e',"process.stdout.write(JSON.stringify(['package.json','package-lock.json'].map(f=>require('fs').readFileSync(f,'utf8'))))"]));
      const pair=await trustedManifests(found,{repo:options.repo,pr:options.pr,base:info.baseRefOid,head,branch:info.headRefName},{api:github});
      const task=exec(process.execPath,[builder,options.repo,app,'-',process.env.AGENT_SANDBOX_IMAGE||'branch-valet-agent-sandbox:local'],{timeout:(INSTALL_SECONDS+20)*1000});
      task.child.stdin.on('error',()=>{});task.child.stdin.end(JSON.stringify(pair));
      const deps=(await task).stdout.trim();
      if(!/^\/tmp\/tmp\.[a-zA-Z0-9]+$/.test(deps))throw Error('Unexpected dependency directory');
      await docker(['exec','-w','/tmp/app',app,'sh','-ec','cmp package.json "$1/package.json"; cmp package-lock.json "$1/package-lock.json"; mv "$1/node_modules" .','sh',deps]);
    }
    await docker(['exec','-d','-w','/tmp/app',app,'sh','-c','npm run dev -- --host 0.0.0.0 --port 4173 >/tmp/server.log 2>&1']);
    const ip=(await docker(['inspect','--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',app])).trim();
    if(!/^\d+\.\d+\.\d+\.\d+$/.test(ip))throw Error('Missing session app address');
    await docker(['run','-d',...labels,...limits,'-e','APP_ORIGIN=http://'+ip+':4173','--security-opt','seccomp='+context+'browser-seccomp.json','--network',prefix,'--name',browser,'-e','HOME=/tmp','dispatcher-live-browser']);
    for(let i=0;i<120;i++){
      try{await docker(['exec',browser,'test','-S','/tmp/browser.sock']);await docker(['exec',app,'curl','-fsS','-o','/dev/null','http://localhost:4173']);return;}catch{}
      await new Promise(r=>setTimeout(r,500));
    }
    const log=await exec('docker',['logs','--tail','15',browser]);
    throw Error('Browser or app failed to start. '+(log.stderr+log.stdout).slice(-1200)+(await docker(['exec',app,'tail','-c','1200','/tmp/server.log'])));
  }
  // The project's own checks, where its code already runs: offline, with its
  // dependencies, a writable /tmp and no credentials.
  async function script([name,...args]){
    if(!/^[\w][\w:.-]*$/.test(name||''))throw Error('Name a script from package.json, for example run check');
    if(!options.review)await snapshot(false);
    const command=['exec','-w','/tmp/app','-e','HOME=/tmp','-e','CI=1',app,'timeout','-k','5',String(RUN_SECONDS),'sh','-c','npm run "$@" 2>&1','sh',name,...(args.length?['--',...args]:[])];
    const {code,stdout,stderr}=await exec('docker',command,{timeout:(RUN_SECONDS+20)*1000,maxBuffer:32<<20})
      .then(done=>({code:0,...done}),error=>error);
    if(typeof code!=='number')throw Error('The script could not run or printed too much');
    return {exit:code,output:(stdout+stderr).slice(-12000)+(code===124?'\nStopped after '+RUN_SECONDS+' seconds.':'')};
  }
  const ask=async args=>JSON.parse(await docker(['exec',browser,'node','-e',client,JSON.stringify(args)]));
  // Screenshots for the owner in every size. The agent only gets their names.
  async function capture(state){
    const frames=[];
    try{
      for(const {name,width,height,touch} of SIZES){
        const {frame,error}=await ask(['frame',width,height,Boolean(touch)]);
        if(error)throw Error(error);
        frames.push({name,width,height,rgb:Buffer.from(String(frame),'base64')});
      }
    }finally{await ask(['restore']).catch(()=>{});}
    return {captured:options.captures.save(state,frames,/^[0-9a-f]{40,64}$/.test(tree)?tree:'')};
  }
  const requests=(async()=>{
    for await(const line of createInterface({input:relay.stdout})){
      if(stopped)break;
      let result;
      clearTimeout(idle); // Also before a command that is refused, which sets it again.
      try{
        const args=JSON.parse(line);
        if(!Array.isArray(args)||!commands.includes(args[0]))throw Error('Unknown browser command');
        if(args[0]==='capture'){
          if(!options.captures)throw Error('Captures are for the turns that change the work. Use screenshot.');
          options.captures.check(args[1]);
        }
        await closing;
        if(idled&&!['open','run','sync'].includes(args[0]))throw Error('The browser was closed after '+idleMs/60000+' minutes without use. Run open first.');
        if(!active){await start();active=true;idled=false;}
        if(args[0]==='sync'){if(options.review)throw Error('Review session uses the selected commit');await snapshot(false);result={synced:true};}
        else if(args[0]==='run')result=await script(args.slice(1));
        else if(args[0]==='capture')result=await capture(args[1]);
        else result=await ask(args);
      }catch(e){result={error:e.message.slice(-2400)};if(!active)await cleanup();}
      if(active&&!stopped)idle=setTimeout(()=>{idled=true;closing=cleanup();},idleMs);
      if(!stopped)relay.stdin.write(JSON.stringify(result)+'\n');
    }
  })();
  return async()=>{stopped=true;abort.abort();relay.stdin.end();relay.kill();await requests;await closing;await cleanup();watchdog?.disconnect();};
}

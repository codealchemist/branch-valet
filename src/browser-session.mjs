import {execFile,fork,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile);
const docker=async args=>(await exec('docker',args,{timeout:180000,maxBuffer:8<<20})).stdout;
const limits=['--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','1g','--cpus','2','--pids-limit','256','--tmpfs','/tmp:rw,exec,nosuid,size=1g'];
const client="const s=require('net').connect('/tmp/browser.sock',()=>s.write(process.argv[1]+'\\n'));s.pipe(process.stdout)";
const closed=p=>new Promise((resolve,reject)=>{p.once('error',reject);p.once('close',c=>c===0?resolve():reject(Error('Snapshot transfer failed')));});

// Each provider already has one exclusive agent lease. Workers are created on first use.
export function browserSession(container,dir,id,options={}){
  const prefix='live-'+id,app=prefix+'-app',browser=prefix+'-browser';
  const relay=spawn('docker',['exec','-i','-e','DISPATCH_LEASE='+id,container,'browser-tool','--relay'],{stdio:['pipe','pipe','ignore']});
  relay.stdin.on('error',()=>{});
  let active=false,starting=false,stopped=false,watchdog;
  let previous=new Map();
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
  }
  async function cleanup(){
    await docker(['rm','-f',app,browser]).catch(()=>{});
    await docker(['network','rm',prefix]).catch(()=>{});
  }
  async function start(){
    previous=new Map();
    watchdog??=fork(fileURLToPath(new URL('./browser-cleanup.mjs',import.meta.url)),[id],{stdio:['ignore','ignore','ignore','ipc']});
    const context=fileURLToPath(new URL('../tools/agent-sandbox/',import.meta.url));
    await docker(['build','-q','-f',context+'browser.Dockerfile','-t','dispatcher-live-browser',context]);
    await docker(['network','create','--internal',prefix]);
    await docker(['run','-d',...limits,'--network',prefix,'--network-alias','app','--name',app,
      '--entrypoint','sleep',process.env.AGENT_SANDBOX_IMAGE||'issue-dispatcher-agent-sandbox:local','infinity']);
    await docker(['exec',app,'mkdir','/tmp/app']);
    if(options.sha){
      const archive=spawn('gh',['api','repos/'+options.repo+'/tarball/'+options.sha],{stdio:['ignore','pipe','ignore']});
      const target=spawn('docker',['exec','-i','-w','/tmp/app',app,'tar','--strip-components=1','-xzf','-'],{stdio:['pipe','ignore','ignore']});
      target.stdin.on('error',()=>{});archive.stdout.pipe(target.stdin);
      await Promise.all([closed(archive),closed(target)]);
    }else await snapshot(!options.review);
    if(options.review){
      const info=JSON.parse((await exec('gh',['pr','view',String(options.pr),'-R',options.repo,'--json','headRefOid,baseRefOid'])).stdout);
      const head=options.sha||(await docker(['exec','-w',dir,container,'git','rev-parse','HEAD'])).trim();
      if(head!==info.headRefOid)throw Error('Review checkout differs from current PR head');
      const builder=context+'bin/prepare-codex-npm.mjs';
      const {stdout}=await exec(process.execPath,[builder,options.repo,app,info.baseRefOid,process.env.AGENT_SANDBOX_IMAGE||'issue-dispatcher-agent-sandbox:local'],{timeout:200000});
      const deps=stdout.trim();
      if(!/^\/tmp\/tmp\.[a-zA-Z0-9]+$/.test(deps))throw Error('Unexpected dependency directory');
      await docker(['exec','-w','/tmp/app',app,'sh','-ec','cmp package.json "$1/package.json"; cmp package-lock.json "$1/package-lock.json"; mv "$1/node_modules" .','sh',deps]);
    }
    await docker(['exec','-d','-w','/tmp/app',app,'sh','-c','npm run dev -- --host 0.0.0.0 --port 4173 >/tmp/server.log 2>&1']);
    const ip=(await docker(['inspect','--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',app])).trim();
    if(!/^\d+\.\d+\.\d+\.\d+$/.test(ip))throw Error('Missing session app address');
    await docker(['run','-d',...limits,'-e','APP_ORIGIN=http://'+ip+':4173','--security-opt','seccomp='+context+'browser-seccomp.json','--network',prefix,'--name',browser,'-e','HOME=/tmp','dispatcher-live-browser']);
    for(let i=0;i<50;i++){
      try{await docker(['exec',browser,'test','-S','/tmp/browser.sock']);await docker(['exec',app,'curl','-fsS','-o','/dev/null','http://localhost:4173']);return;}catch{}
      await new Promise(r=>setTimeout(r,200));
    }
    const log=await exec('docker',['logs','--tail','15',browser]);
    throw Error('Browser or app failed to start. '+(log.stderr+log.stdout).slice(-1200)+(await docker(['exec',app,'tail','-c','1200','/tmp/server.log'])));
  }
  const requests=(async()=>{
    for await(const line of createInterface({input:relay.stdout})){
      if(stopped)break;
      let result;
      try{
        const args=JSON.parse(line);
        if(!Array.isArray(args)||!['open','reload','sync','click','point','key','text','logs','screenshot','webgl'].includes(args[0]))throw Error('Unknown browser command');
        if(!active){starting=true;await start();active=true;}
        if(args[0]==='sync'){if(options.review)throw Error('Review session uses the selected commit');await snapshot(false);result={synced:true};}
        else result=JSON.parse(await docker(['exec',browser,'node','-e',client,JSON.stringify(args)]));
      }catch(e){result={error:e.message.slice(-2400)};if(starting&&!active)await cleanup();}
      if(!stopped)relay.stdin.write(JSON.stringify(result)+'\n');
    }
  })();
  return async()=>{stopped=true;relay.stdin.end();relay.kill();await requests;if(starting)await cleanup();watchdog?.disconnect();};
}

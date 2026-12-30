import {npmAdvisories} from './advisories.mjs';
import {resources} from './resource-scheduler.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {INSTALL_SECONDS,install} from '../tools/agent-sandbox/bin/npm-install.mjs';
import {requests} from './approvals.mjs';
const exec=promisify(execFile);

// No agent process, credentials, source tree, npmrc or writable host mount.
// Only fixed commands and manifest JSON enter the networked container.
async function isolated(image,pair,command,kind,options){
  return resources.run(kind,options,job=>execute(image,pair,command,job.container));
}
async function execute(image,pair,command,worker){
  const task=exec('docker',['run','--name',worker,'--rm','--pull=never','-i','--read-only','--cap-drop','ALL',
    '--security-opt','no-new-privileges','--memory','2g','--cpus','2','--pids-limit','128',
    '--tmpfs','/tmp:rw,nosuid,nodev,size=1g','--workdir','/tmp','--env','HOME=/tmp',
    '--entrypoint','/usr/bin/timeout',image,'-k','5',String(INSTALL_SECONDS),'sh','-ec','node -e "$1"; '+command,'sh',install],
    {timeout:(INSTALL_SECONDS+20)*1000,maxBuffer:16<<20});
  task.child.stdin.on('error',()=>{});
  task.child.stdin.end(JSON.stringify(pair));
  return (await task).stdout;
}
// What npm said when these versions cannot be installed, or "" when something else failed.
export function unresolved(error){
  const text=String(error.stderr||'');
  if(!/^npm (?:error|ERR!) code (?:ERESOLVE|ETARGET|E404)\s*$/m.test(text))return '';
  return text.split('\n').filter(line=>/^npm (?:error|ERR!)/.test(line)&&!/complete log|full report|_logs/.test(line))
    .map(line=>line.replace(/^npm (?:error|ERR!) ?/,'')).filter(line=>line.trim()).join('\n').slice(0,2000);
}
export async function resolvePackages(image,pair,allowed,options={label:'Resolve packages'}){
  const pkg=JSON.parse(pair[0]);
  for(const {name,version,dev} of requests(allowed)){
    const field=dev?'devDependencies':'dependencies';
    for(const key of ['dependencies','devDependencies','optionalDependencies','peerDependencies']){
      if(key!==field&&Object.hasOwn(pkg[key]||{},name))throw Error('Cannot move dependency across groups: '+name);
    }
    pkg[field]={...pkg[field],[name]:version};
  }
  const next=JSON.stringify(pkg,null,2)+'\n';
  const lock=await isolated(image,[next,pair[1]],'npm install --package-lock-only --ignore-scripts --no-audit --no-fund >&2; cat package-lock.json','installer',options);
  const packages=JSON.parse(lock).packages;
  for(const {name,version} of allowed){
    if(packages['node_modules/'+name]?.version!==version)throw Error('Unexpected resolved version for '+name);
  }
  return [next,lock];
}
// Match each via range against the actual installed versions using npm's
// bundled semver library. Only fixed code runs in the manifest-only worker.
const auditCommand=`
npm audit --package-lock-only --ignore-scripts --json > audit.json || test "$?" = 1
node - "$(npm root -g)" <<'NODE'
const semver=require(require.resolve('semver',{paths:[process.argv[2]+'/npm']}));
const report=require('./audit.json');
const lock=require('./package-lock.json');
for(const v of Object.values(report.vulnerabilities||{})){
  for(const a of v.via){
    if(typeof a==='string')continue;
    a.nodes=v.nodes.filter(path=>!a.range||semver.satisfies(lock.packages[path].version,a.range,{includePrerelease:true}));
  }
}
process.stdout.write(JSON.stringify(report));
NODE
`;
export async function audit(image,pair,options={label:'npm audit'}){
  if(Object.keys(JSON.parse(pair[1]).packages).length<=1)return [];
  const raw=await isolated(image,pair,auditCommand,'scanner',options);
  const report=JSON.parse(raw);
  if(!report.vulnerabilities||!report.metadata?.vulnerabilities)throw Error('Registry audit unavailable.');
  return npmAdvisories(report,JSON.parse(pair[1]));
}

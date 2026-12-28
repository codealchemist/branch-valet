// Containers only hold an agent when Docker has no known way out of them. The minimum
// versions fix the escapes through docker cp, which BranchValet uses on agent containers:
// CVE-2026-41567, CVE-2026-41568, CVE-2026-42306 (29.5.1) and CVE-2026-17106 (29.7.0,
// Docker Desktop 4.86.0). See https://docs.docker.com/engine/release-notes/29/ and
// https://docs.docker.com/security/security-announcements/.
import {execFile} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

export const MINIMUM={engine:'29.7.0',desktop:'4.86.0'};
const older=(version,minimum)=>{
  const [a,b]=[version,minimum].map(text=>text.split('.').map(Number));
  for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]<b[i];
  return false;
};
// platform is the server's own name, such as "Docker Desktop 4.97.0 (198765)".
export function versionProblem(engine,platform=''){
  const desktop=/Docker Desktop (\d+\.\d+\.\d+)/.exec(platform)?.[1],server=/^\d+\.\d+\.\d+/.exec(engine)?.[0];
  if(desktop&&older(desktop,MINIMUM.desktop))return 'Docker Desktop '+desktop+' is too old to isolate agents. Update it to '+MINIMUM.desktop+' or later.';
  if(!desktop&&server&&older(server,MINIMUM.engine))return 'Docker Engine '+server+' is too old to isolate agents. Update it to '+MINIMUM.engine+' or later.';
  return '';
}
// '' also when Docker does not answer, which the container status already shows.
export async function dockerProblem(run=promisify(execFile)){
  try{return versionProblem(...(await run('docker',['version','--format','{{.Server.Version}}|{{.Server.Platform.Name}}'],{timeout:10000})).stdout.trim().split('|'));}
  catch{return '';}
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const problem=await dockerProblem();
  if(problem){console.error(problem);process.exitCode=1;}
}

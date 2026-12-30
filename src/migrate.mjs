// Moves saved data from the project's old name, Issue Dispatcher, to BranchValet.
// Everything is copied. The old Docker volumes and folder stay as a backup.
import {execFile} from 'node:child_process';
import {copyFileSync,constants,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {alive} from './resource-registry.mjs';

const exec=promisify(execFile);
const OLD='issue-dispatcher',NEW='branch-valet';
// Marks a volume whose copy has not finished, so the next run redoes it.
const MARKER='.branch-valet-migrating';
// resources lists live jobs and git is a cache of GitHub. Both are rebuilt.
const SKIP=new Set(['resources','git']);
// The home volume goes last: agent-runtime.sh takes it as proof of a finished copy.
const volumes=[...['claude','codex'].flatMap(agent=>['workspace','exchange','home'].map(kind=>'agent-'+agent+'-'+kind)),'codex-auth'];

export const oldFolder=(home=homedir())=>join(home,'.'+OLD);
export const needsMigration=(home=homedir())=>existsSync(oldFolder(home))&&!existsSync(join(home,'.'+NEW));
// Starting without the old data would look like a lost sign-in, so the consoles stop here.
export function requireMigrated(){
  if(!needsMigration())return;
  console.error('Saved data from Issue Dispatcher, the old name of BranchValet, was found. Run: branch-valet migrate');
  process.exit(2);
}

const run=async(...args)=>(await exec('docker',args,{timeout:3600000,maxBuffer:8<<20})).stdout.trim();
const lines=text=>text.split('\n').filter(Boolean);

export async function plan({docker=run,home=homedir(),temp=tmpdir()}={}){
  const found=lines(await docker('volume','ls','--format','{{.Name}}'));
  const pending=[],kept=[];
  let image;
  for(const name of volumes){
    if(!found.includes(OLD+'-'+name))continue;
    if(!found.includes(NEW+'-'+name)){pending.push(name);continue;}
    image??=await helperImage(docker);
    (await unfinished(docker,image,name)?pending:kept).push(name);
  }
  const from=oldFolder(home),to=join(home,'.'+NEW);
  return {volumes:pending,existing:kept,
    folder:existsSync(from)?readdirSync(from).filter(name=>!SKIP.has(name)&&!existsSync(join(to,name))):[],
    logs:readdirSync(temp).filter(name=>name.startsWith(OLD+'-')&&name.endsWith('.log')&&!existsSync(join(temp,NEW+name.slice(OLD.length))))};
}

// Copying a workspace or sign-in while something writes to it could damage the copy.
export async function assertIdle({home=homedir(),live=alive,
  processes=async()=>(await exec('ps',['-axo','args'],{maxBuffer:8<<20})).stdout}={}){
  if(/^\S*node .*src\/(?:pr-)?dispatcher\.mjs/m.test(await processes()))throw Error('Close every BranchValet and Issue Dispatcher console first.');
  let jobs=[];
  const root=process.env.DISPATCH_STATE_DIR||oldFolder(home);
  try{jobs=JSON.parse(readFileSync(join(root,'resources','jobs.json'),'utf8')).jobs||[];}catch(error){if(error.code!=='ENOENT')throw error;}
  const job=jobs.find(item=>live(item.pid));
  if(job)throw Error('Still running: '+(job.label||'a task')+'. Stop or finish it first.');
}

async function helperImage(docker){
  const names=[process.env.AGENT_SANDBOX_IMAGE,OLD+'-agent-sandbox:local',NEW+'-agent-sandbox:local'].filter(Boolean);
  for(const name of names)try{return await docker('image','inspect','--format','{{.Id}}',name);}catch{}
  for(const agent of ['claude','codex'])try{return await docker('container','inspect','--format','{{.Image}}',OLD+'-agent-'+agent);}catch{}
  throw Error('The agent image is missing, and copying volumes needs it. Restore the image '+OLD+'-agent-sandbox:local and try again.');
}

const copyScript=`
cd /to
if [ -n "$(ls -A)" ] && [ ! -e ${MARKER} ]; then echo "Target volume is not empty." >&2; exit 1; fi
touch ${MARKER}
find /to -mindepth 1 -maxdepth 1 ! -name ${MARKER} -exec rm -rf {} +
cp -a /from/. /to/
count(){ find "$1" -mindepth 1 ! -path "/to/${MARKER}" | wc -l; }
[ "$(count /from)" = "$(count /to)" ] || { echo "The copy is incomplete." >&2; exit 1; }
if [ -d /to/.${OLD} ]; then mv /to/.${OLD} /to/.${NEW}; fi
rm ${MARKER}
`;
// Prints the name when this volume is empty or an earlier copy into it was cut off.
const unfinished=(docker,image,name)=>docker('run','--rm','--pull=never','--network','none','--user','0','--entrypoint','sh',
  '--mount','type=volume,source='+NEW+'-'+name+',target=/to,readonly',image,'-c','if [ -e /to/'+MARKER+' ] || [ -z "$(ls -A /to)" ]; then echo '+name+'; fi');

export async function migrate({docker=run,home=homedir(),temp=tmpdir(),say=console.log}={}){
  const todo=await plan({docker,home,temp});
  for(const name of todo.existing)say('Kept volume '+NEW+'-'+name+', which already exists');
  if(todo.volumes.length){
    const image=await helperImage(docker);
    const running=lines(await docker('ps','--format','{{.Names}}')).filter(name=>new RegExp('^'+OLD+'-(agent|proxy)-(claude|codex)$').test(name));
    if(running.length){say('Stopping the old containers');await docker('stop','--time','10',...running);}
    for(const name of todo.volumes){
      say('Copying volume '+OLD+'-'+name);
      const target=NEW+'-'+name;
      await docker('volume','create',target);
      try{
        await docker('run','--rm','--pull=never','--network','none','--user','0','--entrypoint','sh',
          '--mount','type=volume,source='+OLD+'-'+name+',target=/from,readonly','--mount','type=volume,source='+target+',target=/to',
          image,'-ec',copyScript);
      }catch(error){
        // Only this unfinished copy goes. The old volume was mounted read-only.
        await docker('volume','rm',target).catch(()=>{});
        throw Error('Could not copy '+OLD+'-'+name+'. '+String(error.stderr||error.message).trim());
      }
    }
  }
  for(const name of todo.logs){
    // Logs stay in the shared temporary folder, so only plain files of this user count.
    const source=join(temp,name),info=lstatSync(source);
    if(info.isFile()&&info.uid===process.getuid())copyFileSync(source,join(temp,NEW+name.slice(OLD.length)),constants.COPYFILE_EXCL);
  }
  // The new folder tells the consoles that the migration is done, so it appears last and at once.
  const from=oldFolder(home),to=join(home,'.'+NEW),partial=to+'.migrating';
  if(existsSync(from)){
    say('Copying '+from);
    rmSync(partial,{recursive:true,force:true});
    mkdirSync(partial,{mode:0o700});
    for(const name of todo.folder)await exec('cp',['-pR',join(from,name),partial],{timeout:3600000});
    if(!existsSync(to))renameSync(partial,to);
    else{
      for(const name of todo.folder)renameSync(join(partial,name),join(to,name));
      rmSync(partial,{recursive:true,force:true});
    }
  }
  return todo;
}

async function main(){
  await assertIdle();
  const todo=await plan();
  if(!todo.volumes.length&&!todo.folder.length&&!todo.logs.length&&!needsMigration())return console.log('Nothing to migrate.');
  console.log(['This copies the data saved under the old name, Issue Dispatcher, to BranchValet:',
    ...todo.volumes.map(name=>'  volume '+OLD+'-'+name+' → '+NEW+'-'+name),
    ...(todo.folder.length?['  ~/.'+OLD+' → ~/.'+NEW+' ('+todo.folder.join(', ')+')']:[]),
    ...(todo.logs.length?['  '+todo.logs.length+' task logs']:[]),
    'It stops the old containers. The old volumes and folder are kept. The copy needs as much free disk space as they use.'].join('\n'));
  if(!process.stdin.isTTY)throw Error('Run this from an interactive terminal to confirm.');
  const input=createInterface({input:process.stdin,output:process.stdout});
  const answer=await input.question('Continue? [y/N] ');
  input.close();
  if(answer.trim().toLowerCase()!=='y')return console.log('Nothing changed.');
  // Ctrl+C also reaches docker. Its error removes the unfinished copy.
  process.on('SIGINT',()=>{});
  await migrate();
  console.log('Done. Start a console and press a, the number of an agent, then 1, to build the renamed containers.');
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(error=>{console.error(error.message);process.exitCode=1;});

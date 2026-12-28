// One agent container per provider, and one repository at a time in it. When a console of
// another repository needs the container, it and its volumes are destroyed and a clean
// one starts, so nothing that an agent of one repository wrote can reach the next one.
// Only the sign-in stays, in a volume of its own. See docs/container-reset.md.
//
// Finished commits are safe: the private repository on this computer has them, and the
// branches come back with the repository. Work that only exists in the container needs
// your confirmation first.
//
// agent-runtime.sh runs this file. Exit codes: 1 the container is in use, 4 it has work
// that is not on this computer.
import {execFile} from 'node:child_process';
import {mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {gitTransport} from './git-transport.mjs';
import {isConsole} from './open-consoles.mjs';
import {blocker} from './runtime-idle.mjs';
import {repoKey} from './task-output.mjs';

const exec=promisify(execFile);
const SHA=/^[a-f0-9]{40}$/,CHECKOUT=/^\/workspace\/([a-f0-9]{20}(?:-pr)?)\/issue-(\d{1,9})-work$/;
const root=()=>process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet');
const same=(a,b)=>a?.toLowerCase()===b?.toLowerCase();
const container=provider=>'branch-valet-agent-'+provider;
const volume=(provider,name)=>container(provider)+'-'+name;
const authVolume=provider=>provider==='codex'&&process.env.CODEX_AUTH_VOLUME||'branch-valet-'+provider+'-auth';

// The repository a container works for. It is saved on this computer, where no agent can
// change it.
const record=(provider,dir)=>join(dir,'agent-repos',provider+'.json');
export function owner(provider,dir=root()){
  try{return JSON.parse(readFileSync(record(provider,dir),'utf8')).repo||'';}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return '';throw error;}
}
export function own(provider,repo,dir=root()){
  const file=record(provider,dir);
  mkdirSync(join(dir,'agent-repos'),{recursive:true,mode:0o700});
  writeFileSync(file+'.new',JSON.stringify({repo,since:Date.now()}),{mode:0o600});renameSync(file+'.new',file);
}

const run=async(args,options={})=>(await exec('docker',args,{timeout:300000,maxBuffer:32<<20,...options})).stdout;
const missing=error=>/no such (?:volume|container|object)/i.test(String(error.stderr||error.message));
const exists=(docker,...args)=>docker([...args]).then(()=>true,error=>{if(missing(error))return false;throw error;});
const mounted=(from,to,readonly)=>['--mount','type=volume,source='+from+',target='+to+(readonly?',readonly':'')];
const helper=(image,mounts,...command)=>['run','--rm','--pull=never','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',...mounts,'--entrypoint',command[0],image,...command.slice(1)];

// The folders of a container from before the owner was saved.
const folders=text=>text.split('\n').filter(name=>/^[a-f0-9]{20}(?:-pr|-todo)?$/.test(name));
const foreign=(names,repo)=>names.some(name=>!name.startsWith(repoKey(repo)));
// '' when the container is free or already belongs to repo, or the name of the other one.
export async function otherRepo(provider,repo,{docker=run,dir=root()}={}){
  const saved=owner(provider,dir);
  if(saved)return same(saved,repo)?'':saved;
  let names;
  try{names=folders(await docker(['exec',container(provider),'ls','-1','/workspace'],{timeout:10000}));}
  catch{return '';} // Not running. start() looks into the volume.
  return foreign(names,repo)?'another repository':'';
}

// Runs over the checkouts in a container without a network that can only read them.
const inspect=String.raw`
export GIT_OPTIONAL_LOCKS=0
for git in /workspace/*/issue-*-work/.git; do
  [ -e "$git" ] || continue
  dir=\${git%/.git}
  cd "$dir" || continue
  head=$(git rev-parse -q --verify HEAD) || head=none
  if status=$(git status --porcelain -- . ':(exclude)node_modules'); then
    if [ -n "$status" ]; then changed=yes; else changed=no; fi
  else changed=unknown; fi
  stash=no; git rev-parse -q --verify refs/stash >/dev/null && stash=yes
  printf 'D\t%s\t%s\t%s\t%s\t%s\n' "$dir" "$head" "$changed" "$stash" "$(git branch --show-current)"
  git for-each-ref --format='%(objectname)' refs/heads | while read -r sha; do printf 'B\t%s\t%s\n' "$dir" "$sha"; done
done`.replaceAll('\\$','$');
export function readCheckouts(text){
  const found=new Map();
  for(const line of text.split('\n')){
    const [kind,dir,...rest]=line.split('\t'),match=CHECKOUT.exec(dir||'');
    if(!match)continue;
    if(kind==='D')found.set(dir,{dir,key:match[1],number:Number(match[2]),pr:match[1].endsWith('-pr'),head:rest[0],changed:rest[1],stash:rest[2]==='yes',branch:rest[3]||'',tips:new Set(SHA.test(rest[0])?[rest[0]]:[])});
    else if(kind==='B'&&SHA.test(rest[0]))found.get(dir)?.tips.add(rest[0]);
  }
  return [...found.values()];
}

// The private repositories on this computer, by the key in the folder names.
function bareFor(key,dir){
  let names=[];
  try{names=readdirSync(join(dir,'git'));}catch(error){if(error.code!=='ENOENT')throw error;}
  const name=names.find(name=>name.startsWith(key.slice(0,20))&&/^[a-f0-9]{64}\.git$/.test(name));
  return name&&join(dir,'git',name);
}
const git=(bare,...args)=>exec('git',['--git-dir='+bare,'--no-replace-objects',...args],{timeout:60000,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).then(({stdout})=>stdout.trim());
const savedSpace=(provider,key)=>'refs/saved/'+provider+'/'+key+'/';

// What would be lost, and the branches that this computer has and GitHub does not.
export async function review(checkouts,dir=root()){
  const lost=[],kept=[];
  for(const item of checkouts){
    const bare=bareFor(item.key,dir),has=sha=>bare?git(bare,'cat-file','-e',sha+'^{commit}').then(()=>true,()=>false):false,why=[];
    let gone=0;
    for(const sha of item.tips)if(!await has(sha))gone++;
    if(item.changed!=='no')why.push(item.changed==='yes'?'uncommitted changes':'a checkout that Git cannot read');
    if(item.stash)why.push('stashed changes');
    if(gone)why.push('commits');
    if(why.length)lost.push({...item,why});
    if(item.branch&&SHA.test(item.head)&&await has(item.head)&&!await git(bare,'for-each-ref','--count=1','--contains',item.head,'refs/dispatch').catch(()=>''))kept.push({...item,bare});
  }
  return {lost,kept};
}
export const lostText=(provider,name,lost)=>'The '+provider+' container has work of '+name+' that is not on this computer: '+
  lost.slice(0,4).map(item=>(item.pr?'PR #':'issue #')+item.number+' ('+item.why.join(', ')+')').join(', ')+(lost.length>4?' and '+(lost.length-4)+' more':'');

// Only the sign-in leaves the old container. Claude Code keeps it next to its other
// files, so it is copied. Codex has a volume of its own, where everything else goes.
const reader=`const fs=require('node:fs'),c=fs.constants;
function read(file){
  let fd;try{fd=fs.openSync(file,c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK);}catch{return null;}
  try{
    const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>1<<24)return null;
    const data=JSON.parse(fs.readFileSync(fd,'utf8'));return data&&typeof data==='object'&&!Array.isArray(data)?data:null;
  }catch{return null;}finally{fs.closeSync(fd);}
}
const write=(file,data)=>{fs.writeFileSync(file+'.new',JSON.stringify(data),{mode:0o600});fs.renameSync(file+'.new',file);};
`;
const keep={
  claude:reader+`const login=read('/from/.claude/.credentials.json'),config=read('/from/.claude.json')||{};
if(login?.claudeAiOauth){
  write('/to/credentials.json',{claudeAiOauth:login.claudeAiOauth,...(login.organizationUuid?{organizationUuid:login.organizationUuid}:{})});
  write('/to/config.json',Object.fromEntries(['oauthAccount','hasCompletedOnboarding','lastOnboardingVersion'].filter(name=>name in config).map(name=>[name,config[name]])));
}`,
  codex:reader+`const login=read('/to/auth.json');
for(const name of fs.readdirSync('/to'))fs.rmSync('/to/'+name,{recursive:true,force:true});
if(login)write('/to/auth.json',login);`
};
const signIn=reader+`const login=read('/from/credentials.json'),config=read('/from/config.json');
if(login){const home='/home/agent/';fs.mkdirSync(home+'.claude',{recursive:true,mode:0o700});write(home+'.claude/.credentials.json',login);if(config)write(home+'.claude.json',config);}`;
async function keepSignIn(provider,image,docker){
  const auth=authVolume(provider),home=volume(provider,'home');
  if(provider==='codex'){
    if(await exists(docker,'volume','inspect',auth))await docker(helper(image,mounted(auth,'/to'),'node','-e',keep.codex));
    return;
  }
  // After an interrupted reset the home volume is gone, and the copy is already there.
  if(!await exists(docker,'volume','inspect',home))return;
  await docker(['volume','create',auth]);
  await docker(['run','--rm','--pull=never','--network','none','--user','0','--entrypoint','chown',...mounted(auth,'/to'),image,'10001:10001','/to']);
  await docker(helper(image,[...mounted(home,'/from',true),...mounted(auth,'/to')],'node','-e',keep.claude));
}
// Puts the saved Claude sign-in into a new home volume. Docker fills the volume with the
// folder of the image, and its owner, only if it is first mounted at that place.
export async function restoreSignIn(provider,image,{docker=run}={}){
  if(provider==='claude'&&await exists(docker,'volume','inspect',authVolume(provider)))
    await docker(helper(image,[...mounted(authVolume(provider),'/from',true),...mounted(volume(provider,'home'),'/home/agent')],'node','-e',signIn));
}

async function openElsewhere(repo,name,dir,running){
  let files=[];
  try{files=readdirSync(join(dir,'consoles'));}catch(error){if(error.code!=='ENOENT')throw error;}
  for(const file of files){
    const pid=Number(/^(\d+)\.json$/.exec(file)?.[1]);
    let saved;
    try{saved=JSON.parse(readFileSync(join(dir,'consoles',file),'utf8')).repo;}catch{continue;}
    if(pid&&saved&&!same(saved,repo)&&(same(saved,name)||name==='another repository')&&await running(pid))return saved;
  }
}
const stop=(code,text)=>Object.assign(Error(text),{exit:code});

// Makes sure that the container is for repo, and destroys the one of another repository.
// confirmed: you accepted to lose the work that is only there. Returns whether it did.
export async function prepare({provider,repo,image,confirmed=false,docker=run,dir=root(),say=()=>{},busy=blocker,running=isConsole}){
  const saved=owner(provider,dir);
  if(same(saved,repo))return false;
  const workspace=volume(provider,'workspace'),used=await exists(docker,'volume','inspect',workspace);
  const home=used||await exists(docker,'volume','inspect',volume(provider,'home'));
  if(!home){own(provider,repo,dir);return false;}
  if(!saved&&used&&!foreign(folders(await docker(helper(image,mounted(workspace,'/workspace',true),'ls','-1','/workspace'))),repo)){own(provider,repo,dir);return false;}
  const name=saved||'another repository';
  const idle=async()=>{
    const job=busy(provider,{force:true});
    if(job)throw stop(1,job.text);
    const open=await openElsewhere(repo,name,dir,running);
    if(open)throw stop(1,'The console of '+open+' is open and uses the '+provider+' container. Close it first.');
  };
  await idle();
  if(used){
    say('Checking the work of '+name+' in the '+provider+' container');
    const {lost,kept}=await review(readCheckouts(await docker(helper(image,mounted(workspace,'/workspace',true),'sh','-c',inspect))),dir);
    if(lost.length&&!confirmed)throw stop(4,lostText(provider,name,lost));
    for(const {bare,key,number,branch,head} of kept)await git(bare,'update-ref',savedSpace(provider,key)+'issue-'+number+'-work/heads/'+branch,head);
    await idle();
    say('Destroying the '+provider+' container of '+name+(kept.length?'. '+(kept.length===1?'1 unpublished branch stays':kept.length+' unpublished branches stay')+' on this computer':''));
  }
  // The container goes first, so that the last sign-in it saved is the one that is kept.
  await docker(['rm','--force',container(provider)]).catch(error=>{if(!missing(error))throw error;});
  await keepSignIn(provider,image,docker);
  // The workspace goes last. A reset that was cut off continues with what is left.
  for(const part of ['home','exchange','workspace'])if(await exists(docker,'volume','inspect',volume(provider,part)))await docker(['volume','rm',volume(provider,part)]);
  own(provider,repo,dir);
  say('Creating a clean '+provider+' container for '+repo);
  return true;
}

// Brings back the branches that were not on GitHub when the container was destroyed.
export async function restore({provider,repo,dir=root(),say=()=>{},transport=gitTransport}){
  const bare=bareFor(repoKey(repo),dir),failed=[];
  if(!bare)return {restored:0,failed};
  const refs=(await Promise.all([repoKey(repo),repoKey(repo)+'-pr'].map(key=>git(bare,'for-each-ref','--format=%(refname)',savedSpace(provider,key))))).join('\n').split('\n').filter(Boolean);
  let restored=0;
  for(const ref of refs){
    const [,key,folder,branch]=/^refs\/saved\/\w+\/([a-f0-9]{20}(?:-pr)?)\/(issue-\d+-work)\/heads\/(.+)$/.exec(ref)||[];
    if(!branch)continue;
    say('Restoring unpublished work, '+(restored+failed.length+1)+' of '+refs.length);
    try{await transport({repo,container:container(provider),dir:'/workspace/'+key+'/'+folder,root:dir}).restore(ref,branch);await git(bare,'update-ref','-d',ref);restored++;}
    catch(error){failed.push(folder+': '+String(error.stderr||error.message).trim().split('\n')[0]);}
  }
  return {restored,failed};
}

if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const [action,provider,repo,image,confirmed]=process.argv.slice(2),say=text=>console.error('::stage '+text);
  try{
    if(!['claude','codex'].includes(provider)||!/^[-\w.]+\/[-\w.]+$/.test(repo))throw Error('Invalid agent or repository.');
    if(action==='other')process.stdout.write(await otherRepo(provider,repo));
    else if(action==='prepare')process.stdout.write(await prepare({provider,repo,image,confirmed:confirmed==='confirmed',say})?'reset':'');
    else if(action==='sign-in')await restoreSignIn(provider,image);
    else if(action==='restore')for(const text of (await restore({provider,repo,say})).failed)console.error('Not restored, it stays on this computer: '+text);
    else throw Error('Unknown action.');
  }catch(error){console.error(error.exit?error.message:String(error.stderr||error.message).trim());process.exitCode=error.exit||2;}
}

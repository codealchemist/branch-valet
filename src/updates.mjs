// New versions of BranchValet. The start looks for one in the background, when it opens and
// then every few hours, and saves the answer for the header and for the next menu. Only an
// installed copy updates itself: a checkout has Git. See docs/updates.md.
import {execFile,spawn} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify,stripVTControlCharacters} from 'node:util';
import {clean} from './pr-model.mjs';
import {compareVersions} from './release-guard.mjs';
import {personal} from './settings.mjs';
import {stateRoot} from './state-root.mjs';

const exec=promisify(execFile);
export const NAME='branch-valet',REPOSITORY='codealchemist/branch-valet';
export const home=realpathSync(fileURLToPath(new URL('..',import.meta.url))).replace(/[/\\]$/,'');
export const VERSION=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
// The name with the version, for the title of the start menu and the first-time screen.
export const TITLE='BranchValet v'+VERSION;
export const installed=(folder=home)=>folder.endsWith(sep+join('node_modules',NAME));
const PLAIN=/^\d{1,6}\.\d{1,6}\.\d{1,6}$/,HOUR=3600000,MINUTE=60000;
const file=()=>join(stateRoot(),'update.json');

// The first sentence for people in the notes of a release, without its Markdown.
export function summaryOf(notes){
  const line=String(notes||'').split('\n').map(text=>text.trim()).find(text=>text&&!/^(?:#|<|!\[|\||---)/.test(text))||'';
  const text=clean(stripVTControlCharacters(line)).replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/^[-*]\s+|[*_`]/g,'').replace(/\s+/g,' ').trim();
  return text.length>100?text.slice(0,99).trimEnd()+'…':text;
}
// Asks npm for the newest version, and GitHub what is in it. Only the address of this public
// package is sent. Returns {version, summary, url, checked}.
export async function latest({ask=fetch,signal,now=Date.now}={}){
  const get=async url=>{
    const answer=await ask(url,{headers:{'user-agent':NAME,accept:'application/json'},signal:AbortSignal.any([AbortSignal.timeout(10000),...(signal?[signal]:[])])});
    if(!answer.ok)throw Error(new URL(url).host+' answered '+answer.status+'.');
    return answer.json();
  };
  const {version}=await get('https://registry.npmjs.org/'+NAME+'/latest');
  if(!PLAIN.test(version||''))throw Error('npm did not give a version.');
  // Without its notes the version can still be offered.
  const summary=compareVersions(version,VERSION)>0?await get('https://api.github.com/repos/'+REPOSITORY+'/releases/tags/v'+version).then(release=>summaryOf(release.body),()=>''):'';
  return {version,summary,url:'https://github.com/'+REPOSITORY+'/releases/tag/v'+version,checked:now()};
}
function save(found){
  mkdirSync(stateRoot(),{recursive:true,mode:0o700});
  writeFileSync(file()+'.new',JSON.stringify(found),{mode:0o600});renameSync(file()+'.new',file());
}
// The newer version that was found, or null.
export function newer({current=VERSION,ours=installed()}={}){
  if(!ours||!personal.updates.checkHours)return null;
  try{
    const found=JSON.parse(readFileSync(file(),'utf8'));
    return PLAIN.test(found.version)&&compareVersions(found.version,current)>0?{...found,summary:summaryOf(found.summary)}:null;
  }catch{return null;}
}
// For the header, which draws many times a second.
let seen={at:-MINUTE,text:''};
export function updateNotice(now=Date.now()){
  if(now-seen.at>=MINUTE)seen={at:now,text:newer()?'⬆️ update available':''};
  return seen.text;
}

// Looks now and then every few hours, and returns how to stop. A failed look says nothing,
// and the next one tries again. The computer may sleep, so a short timer reads the clock.
export function watchUpdates({ours=installed(),hours=personal.updates.checkHours,find=latest,keep=save,now=Date.now,every=5*MINUTE}={}){
  if(!ours||!hours)return ()=>{};
  const stop=new AbortController();let last=-Infinity,busy=false;
  const look=async()=>{
    if(busy||now()-last<hours*HOUR)return;
    busy=true;last=now();
    try{keep(await find({signal:stop.signal}));}catch{}finally{busy=false;}
  };
  void look();
  const timer=setInterval(look,every);timer.unref();
  return ()=>{clearInterval(timer);stop.abort();};
}

// What runs from this copy of the program, by its own name. The update replaces its files.
const TOOLS={'dispatcher.mjs':'an Issues console','pr-dispatcher.mjs':'PR Dispatcher','live-dashboard.mjs':'the dashboard','duet.mjs':'the Duet connector','install-check.mjs':'Release check','plan-guide.mjs':'Plan with BMAD','release.mjs':'a release'};
export async function inUse({run=exec,folder=home,own=process.pid}={}){
  const {stdout}=await run('ps',['-axo','pid=,args='],{maxBuffer:16<<20,timeout:10000}),found=new Set();
  for(const line of stdout.split('\n')){
    const [,pid,args]=/^\s*(\d+)\s+(.*)$/.exec(line)||[],at=args?.indexOf(folder+sep);
    if(!pid||Number(pid)===own||at<0)continue;
    const program=/^(?:src|tools\/agent-sandbox\/bin)\/([\w.-]+)/.exec(args.slice(at+folder.length+1))?.[1];
    // A start menu only waits for a key, and each open tool also has one.
    if(program&&program!=='cli.mjs')found.add(TOOLS[program]||'work of an agent');
  }
  return [...found];
}

// The npm that came with this Node.js.
export const npmOf=(node=process.execPath)=>{const beside=join(dirname(node),'npm');return existsSync(beside)?beside:'npm';};
// The npm that installed this copy, so that the update goes to the same place.
export async function updateCommand(version,{folder=home,run=exec,node=process.execPath}={}){
  if(!PLAIN.test(version))throw Error('This is not a version: '+version);
  const npm=npmOf(node),shown='npm install -g '+NAME+'@'+version;
  const root=await run(npm,['root','-g'],{timeout:20000}).then(({stdout})=>realpathSync(stdout.trim()),()=>'');
  if(root!==dirname(folder))throw Error('This copy was not installed by the npm of this terminal. Update it the way you installed it, for example with: '+shown);
  return {file:npm,args:['install','-g',NAME+'@'+version],shown};
}
export const install=({file:program,args})=>new Promise((resolve,reject)=>{
  // Ctrl+C is for npm, which leaves the installed version in place.
  const ignore=()=>{};process.on('SIGINT',ignore);
  const end=done=>value=>{process.off('SIGINT',ignore);done(value);};
  const child=spawn(program,args,{stdio:'inherit'});
  child.on('error',end(reject));child.on('close',end(code=>resolve(code??1)));
});

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Waits until nothing uses this copy, then installs. Returns true when it is done.
export async function update(version,{say=console.log,use=inUse,command=updateCommand,go=install,pause=()=>wait(3000)}={}){
  const next=await command(version);let told='';
  for(;;){
    const open=(await use()).join(', ');
    if(!open)break;
    if(open!==told)say('Waiting for '+open+'. Close it or let it finish. Ctrl+C stops waiting.');
    told=open;await pause();
  }
  say('$ '+next.shown);
  if(await go(next)!==0){say('The update did not finish. The version that you had stays: '+VERSION+'.');return false;}
  say('BranchValet '+version+' is installed.');return true;
}

// branch-valet update
export async function updateNow({find=latest,ours=installed(),say=console.log,...options}={}){
  if(!ours)throw Error('This is a checkout of BranchValet. Update it with Git.');
  const found=await find().catch(error=>{throw Error('Could not look for a new version: '+error.message);});
  if(compareVersions(found.version,VERSION)<=0){say('BranchValet '+VERSION+' is the newest version.');return true;}
  save(found);
  say('New version: '+found.version+' (you have '+VERSION+')'+(found.summary?'\n'+found.summary:'')+'\nChangelog: '+found.url+'\n');
  return update(found.version,{say,...options});
}

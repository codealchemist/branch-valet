#!/usr/bin/env node
// Adds the release check to a project: choose the project, read what would happen, confirm.
// It does the same as branch-valet release --install-check, which is in release.mjs.
import {execFile} from 'node:child_process';
import {existsSync,readdirSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import wrapAnsi from 'wrap-ansi';
import {color,fitWidth} from './dashboard.mjs';
import {requireMigrated} from './migrate.mjs';
import {clean} from './pr-model.mjs';
import {installed} from './updates.mjs';
import {release,repositoryOf,rootOf,writeCheck} from './release.mjs';

const exec=promisify(execFile);
const home=fileURLToPath(new URL('..',import.meta.url));
export const expand=text=>resolve(text.trim().replace(/^~(?=$|\/)/,homedir()));
const short=folder=>folder.startsWith(homedir()+'/')?'~'+folder.slice(homedir().length):folder;

// The projects to offer: the repository of the current folder, then the folders next to it
// that come from GitHub. In a checkout also the ones next to BranchValet, because next to an
// installed copy there are only npm packages. Returns [{folder, repo}].
export async function findProjects(given,beside=installed()?undefined:home){
  const first=given&&resolve(given),folders=new Set(first?[first]:[]);
  for(const parent of new Set([...(first?[dirname(first)]:[]),...(beside?[dirname(resolve(beside))]:[])])){
    let names=[];
    try{names=readdirSync(parent,{withFileTypes:true}).filter(item=>item.isDirectory()).map(item=>item.name).sort();}catch{}
    for(const name of names)folders.add(join(parent,name));
  }
  const found=[],all=[...folders].filter(folder=>existsSync(join(folder,'.git','config')));
  for(let i=0;i<all.length;i+=16)found.push(...await Promise.all(all.slice(i,i+16).map(async folder=>{
    const url=await exec('git',['config','--file',join(folder,'.git','config'),'--get','remote.origin.url'],{timeout:10000}).then(({stdout})=>stdout.trim(),()=>'');
    return {folder,repo:/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1]};
  })));
  return found.filter(item=>item.repo||item.folder===first);
}

// inspect(folder) only reads: {folder, repo, branch, base, installed, outdated, pr, url}.
// install(target, say) opens the pull request. write(target) writes into the folder.
export function createInstaller({projects=[],inspect,install,write,paint=()=>{},quit=()=>{}}){
  const s={stage:'pick',at:0,option:0,typed:'',target:null,text:'',error:false,url:'',step:'',offerFiles:false};
  const go=(stage,change={})=>{Object.assign(s,{stage,option:0,text:'',error:false,url:'',step:'',offerFiles:false},change);paint();};
  const reason=error=>clean(error.stderr||error.message).trim()||'It failed without a reason.';
  const working=()=>['reading','working'].includes(s.stage);
  async function choose(folder){
    go('reading',{step:'Reading '+short(folder)+' and GitHub'});
    try{s.target=await inspect(folder);go('plan');}
    catch(error){go('done',{error:true,text:reason(error)});}
  }
  async function run(work,step){
    go('working',{step});
    try{const {text,url=''}=await work(s.target,text=>{s.step=text;paint();});go('done',{text,url});}
    catch(error){go('done',{error:true,text:reason(error),offerFiles:Boolean(error.workflows)});}
  }
  const files=()=>({label:'Write the two files into '+short(s.target.folder)+' instead',run:()=>run(write,'Writing the files')});
  const back={label:'Choose another project',run:()=>go('pick')};
  function options(){
    if(s.stage==='plan'&&!s.target.installed)return [{label:s.target.pr?'Bring pull request #'+s.target.pr+' up to date':'Open the pull request',run:()=>run(install,'Reading GitHub')},files(),back];
    if(s.stage==='done')return [...(s.offerFiles?[files()]:[]),back,{label:'Quit',run:quit}];
    return s.stage==='plan'?[back,{label:'Quit',run:quit}]:[];
  }
  function key(k){
    if(k==='\x03')return quit();
    if(working())return;
    if(s.stage==='typing'){
      if(k==='\x1b')return go('pick');
      if(k==='\r'||k==='\n'){if(s.typed.trim())void choose(expand(s.typed));return;}
      if(k==='\x7f'||k==='\b')s.typed=s.typed.slice(0,-1);else if(!/[\x00-\x1f\x7f]/.test(k))s.typed+=k;
      return paint();
    }
    const pick=s.stage==='pick',list=pick?projects.length+1:options().length,name=pick?'at':'option';
    if(k==='q'||k==='\x1b'&&pick)return quit();
    if(k==='\x1b')return go('pick');
    const step={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[k];
    if(step){s[name]=(s[name]+step+list)%list;return paint();}
    if(k!=='\r'&&k!=='\n')return;
    if(!pick)return options()[s.option].run();
    if(s.at<projects.length)return void choose(projects[s.at].folder);
    go('typing',{typed:''});
  }
  function lines(width=80,height=24){
    const wrap=text=>wrapAnsi(text,Math.max(20,width-2),{hard:true}).split('\n'),row=(text,on)=>on?color(fitWidth('> '+text,width),'30;103'):fitWidth('  '+text,width);
    const out=[color(fitWidth('BranchValet · Release check',width),'1;36'),''];
    if(s.stage==='pick'||s.stage==='typing'){
      out.push(...wrap('A GitHub check for one project. It fails when a release pull request changes more than the version and the changelog. Preparing releases needs no installation: open the project in the Issues console and press R.'),'');
      if(s.stage==='typing')return [...out,'Project folder: '+s.typed+'█','',fitWidth('Enter read it   Esc back',width)];
      out.push('Which project?');
      const room=Math.max(3,height-out.length-3),rows=[...projects.map(item=>basename(item.folder).padEnd(24)+' '+(item.repo||short(item.folder))),'Another folder…'],from=Math.max(0,Math.min(s.at-Math.floor(room/2),rows.length-room));
      return [...out,...rows.slice(from,from+room).map((text,i)=>row(text,from+i===s.at)),'',fitWidth('↑/↓ move   Enter choose   q quit. Nothing changes yet',width)];
    }
    if(working())return [...out,...wrap(s.step+'…')];
    if(s.stage==='plan'){
      const {repo,folder,branch,base,installed,outdated,pr}=s.target;
      out.push(repo+' · '+short(folder),'');
      if(installed)out.push(...wrap('The check is installed: '+base+' has its current version. If GitHub does not require it yet, add "Release check" as a required status check in the rules of the repository.'));
      else out.push(...wrap(outdated?'An older version of the check is in '+base+'. This updates it.':'The check is not in '+base+' yet.'),'',
        ...wrap((pr?'Pull request #'+pr+' already offers it. Bringing it up to date':'Opening the pull request')+' pushes the branch branch-valet/release-check to GitHub, with two files: .github/workflows/release-guard.mjs and release-guard.yml. You review and merge it. Your folder does not change.'),'',
        ...wrap('Writing the files instead changes only your folder, on '+(branch?'the branch '+branch:'the commit that is checked out')+'. You commit and push them. Use it if your GitHub token has no Workflows permission.'));
    }else out.push(...wrap((s.error?'✗ ':'✓ ')+s.text).map(line=>color(line,s.error?'31':'32')),...(s.url?['',s.url]:[]),
      ...(s.offerFiles?['',...wrap('The files can go into your folder instead, on '+(s.target.branch?'the branch '+s.target.branch:'the commit that is checked out')+'. The token needs no new permission.')]:[]));
    return [...out,'',...options().map((item,i)=>row(item.label,i===s.option)),'',fitWidth('↑/↓ move   Enter choose   Esc back   q quit',width)];
  }
  return {s,key,lines};
}

async function main(){
  const {stdin,stdout}=process,given=process.argv[2]&&expand(process.argv[2]);
  if(!stdin.isTTY||!stdout.isTTY){console.error('Interactive terminal required.');process.exitCode=2;return;}
  requireMigrated();
  const work=target=>release({repo:target.repo,say:text=>target.say?.(text)});
  let app;
  const draw=()=>{if(app)stdout.write('\x1b[2J\x1b[H'+app.lines(stdout.columns||80,stdout.rows||24).join('\n'));};
  function quit(){stdin.setRawMode(false);stdout.write('\x1b[2J\x1b[H');process.exit(0);}
  app=createInstaller({projects:await findProjects(given),paint:draw,quit,
    async inspect(folder){
      const root=await rootOf(folder).catch(()=>{throw Error(short(folder)+' is not a folder of a Git project.');}),repo=await repositoryOf(root);
      const branch=(await exec('git',['branch','--show-current'],{cwd:root,timeout:20000})).stdout.trim();
      return {folder:root,repo,branch,...await work({repo}).checkStatus()};
    },
    install:(target,say)=>work({...target,say}).installCheck(),
    write:async target=>({text:writeCheck(target.folder)})});
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdout.on('resize',draw);
  stdin.on('data',text=>{for(const key of text.match(/\x1b\[[A-Z]|./gsu)||[])app.key(key);});
  draw();
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(error=>{console.error(error.message);process.exitCode=1;});

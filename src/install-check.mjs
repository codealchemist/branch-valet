#!/usr/bin/env node
// Adds the release check to the project of the current folder: read what would happen, then
// confirm. It does the same as branch-valet release --install-check, which is in release.mjs.
import {execFile} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import wrapAnsi from 'wrap-ansi';
import {color,fitWidth} from './dashboard.mjs';
import {docsLink,moreLine} from './docs-link.mjs';
import {requireMigrated} from './migrate.mjs';
import {clean} from './pr-model.mjs';
import {short} from './project.mjs';
import {openPage} from './usage-page.mjs';
import {CHECK_GUIDE,release,repositoryOf,rootOf,writeCheck} from './release.mjs';

const exec=promisify(execFile);
// inspect() only reads: {folder, repo, branch, base, installed, outdated, pr, url, same, behind}.
// same: the open pull request has the current files. behind: the base branch moved on since.
// install(target, say) opens the pull request. write(target) writes into the folder.
// open(url) shows a page in the browser.
// menu says that leaving goes back to the start menu. quit(true) leaves BranchValet at once.
export function createInstaller({inspect,install,write,open=()=>{},menu=false,paint=()=>{},quit=()=>{}}){
  const s={stage:'reading',option:0,target:null,text:'',error:false,url:'',step:'Reading the project and GitHub',offerFiles:false,opened:false};
  const go=(stage,change={})=>{Object.assign(s,{stage,option:0,text:'',error:false,url:'',step:'',offerFiles:false,opened:false},change);paint();};
  const reason=error=>clean(error.stderr||error.message).trim()||'It failed without a reason.';
  const working=()=>['reading','working'].includes(s.stage);
  async function read(){
    go('reading',{step:'Reading the project and GitHub'});
    try{s.target=await inspect();go('plan');}
    catch(error){go('done',{error:true,text:reason(error)});}
  }
  async function run(work,step){
    go('working',{step});
    try{const {text,url=''}=await work(s.target,text=>{s.step=text;paint();});go('done',{text,url});}
    catch(error){go('done',{error:true,text:reason(error),offerFiles:Boolean(error.workflows)});}
  }
  const files=()=>({label:'Write the two files into '+short(s.target.folder)+' instead',run:()=>run(write,'Writing the files')});
  const see=url=>({label:'View the pull request on GitHub',run(){open(url);s.opened=true;paint();}});
  const close={label:menu?'Back to the menu':'Quit',run:()=>quit()};
  function options(){
    if(s.stage==='plan'){
      const {installed,pr,url,same,behind}=s.target,change=()=>run(install,'Reading GitHub');
      if(installed)return [close];
      if(!pr)return [{label:'Create the pull request',run:change},files(),close];
      return [see(url),...(same&&!behind?[]:[{label:'Bring pull request #'+pr+' up to date',run:change},files()]),close];
    }
    return s.stage==='done'?[...(s.url?[see(s.url)]:[]),...(s.offerFiles?[files()]:[]),...(s.error?[{label:'Try again',run:read}]:[]),close]:[];
  }
  function key(k){
    if(k==='\x03')return quit(true);
    if(working())return;
    if(k==='q'||k==='\x1b')return quit();
    if(k==='m')return open(docsLink(CHECK_GUIDE));
    const list=options(),step={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[k];
    if(step){s.option=(s.option+step+list.length)%list.length;return paint();}
    if(k==='\r'||k==='\n')return list[s.option].run();
  }
  function lines(width=80){
    const wrap=text=>wrapAnsi(text,Math.max(20,width-2),{hard:true}).split('\n'),row=(text,on)=>on?color(fitWidth('> '+text,width),'30;103'):fitWidth('  '+text,width);
    const out=[color(fitWidth('BranchValet · Release check',width),'1;36'),''];
    if(working())return [...out,...wrap(s.step+'…')];
    // BranchValet cannot change these settings, so this comes before the choice.
    const guide=[...wrap(s.target?.installed?'If GitHub does not require this check yet, these are the steps:':'You will have to change the GitHub settings of this repository. The steps:'),moreLine(CHECK_GUIDE,width,''),''];
    if(s.stage==='plan'){
      const {repo,folder,branch,base,installed,outdated,pr,url,same,behind}=s.target;
      out.push(repo+' · '+short(folder),'',...(installed?[]:guide));
      if(installed)out.push(...wrap('The check is installed: '+base+' has its current version.'),'',...guide.slice(0,-1));
      else if(pr&&same&&!behind)out.push(...wrap('Pull request #'+pr+' is already open, with the current version of the check. There is nothing to update.'),'',url);
      else out.push(...wrap(outdated?'An older version of the check is in '+base+'. This updates it.':'The check is not in '+base+' yet.'),'',
        ...(pr?[...wrap('Pull request #'+pr+' is already open, but '+(same?base+' moved on since. You can merge it like that, unless your rules ask for an up-to-date branch.':'it has an older version of the check.')),'',url,'']:[]),
        ...wrap((pr?'Bringing it up to date':'Creating the pull request')+' pushes the branch branch-valet/release-check to GitHub, with two files: .github/workflows/release-guard.mjs and release-guard.yml. You review and merge it. Your folder does not change.'),'',
        ...wrap('Writing the files instead changes only your folder, on '+(branch?'the branch '+branch:'the commit that is checked out')+'. You commit and push them. Use it if your GitHub token has no Workflows permission.'));
    }else out.push(...wrap((s.error?'✗ ':'✓ ')+s.text).map(line=>color(line,s.error?'31':'32')),...(s.url?['',s.url]:[]),
      ...(s.offerFiles?['',...wrap('The files can go into your folder instead, on '+(s.target.branch?'the branch '+s.target.branch:'the commit that is checked out')+'. The token needs no new permission.')]:[]),...(s.error?[]:['',...guide.slice(0,-1)]));
    if(s.opened)out.push('',...wrap('Opened in the browser. If it did not open, use the link above.'));
    return [...out,'',...options().map((item,i)=>row(item.label,i===s.option)),'',fitWidth('↑/↓ move   Enter choose   m steps   '+(menu?'Esc back to the menu':'q quit'),width)];
  }
  return {key,lines,read};
}

async function main(){
  const {stdin,stdout}=process,folder=process.argv[2]||process.cwd();
  if(!stdin.isTTY||!stdout.isTTY){console.error('Interactive terminal required.');process.exitCode=2;return;}
  requireMigrated();
  const work=target=>release({repo:target.repo,say:text=>target.say?.(text)});
  let app;
  const draw=()=>{if(app)stdout.write('\x1b[2J\x1b[H'+app.lines(stdout.columns||80).join('\n'));};
  function quit(now){stdin.setRawMode(false);stdout.write('\x1b[2J\x1b[H');process.exit(now?130:0);}
  app=createInstaller({open:openPage,menu:process.env.BRANCH_VALET_MENU==='1',paint:draw,quit,
    async inspect(){
      const root=await rootOf(folder).catch(()=>{throw Error(short(folder)+' is not a folder of a Git project.');}),repo=await repositoryOf(root);
      const branch=(await exec('git',['branch','--show-current'],{cwd:root,timeout:20000})).stdout.trim();
      return {folder:root,repo,branch,...await work({repo}).checkStatus()};
    },
    install:(target,say)=>work({...target,say}).installCheck(),
    write:async target=>({text:writeCheck(target.folder)})});
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdout.on('resize',draw);
  stdin.on('data',text=>{for(const key of text.match(/\x1b\[[A-Z]|./gsu)||[])app.key(key);});
  await app.read();
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(error=>{console.error(error.message);process.exitCode=1;});

#!/usr/bin/env node
// Guides a project that starts from nothing until it has stories: where it is, and the one
// next step, with the text to give to BMAD or an in-menu install. It starts no agent. BMAD
// itself decides the step. See docs/plan-guide.md.
import {execFile,spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import wrapAnsi from 'wrap-ansi';
import {folderStages,nextStage,planPulls,readStages} from './bmad-stage.mjs';
import {color,fitWidth} from './dashboard.mjs';
import {docsLink,openLink} from './docs-link.mjs';
import {flowLines} from './flow.mjs';
import {requireMigrated} from './migrate.mjs';
import {clean} from './pr-model.mjs';
import {short} from './project.mjs';
import {SHARED_FILE,settings} from './settings.mjs';
import {completePath,which} from './setup-checks.mjs';
import {stateRoot} from './state-root.mjs';
import {openFiles} from './stories.mjs';

const exec=promisify(execFile);
export const GUIDE='plan-guide.md';
export const QUESTIONS=[
  {key:'what',text:'What are you going to build?',options:[['app','An app, a website or a service'],['game','A game']]},
  {key:'have',text:'What do you have so far?',options:[['idea','Only an idea'],['notes','Notes or a document'],['code','Code that already works']]},
  {key:'size',text:'How big is it?',options:[['small','One small thing'],['some','A few features'],['whole','A whole product or game']]}
];
const SAYS={what:{app:'It is an app or a service.',game:'It is a game.'},have:{idea:'I only have an idea.',notes:'I already have notes, which I will give you.',code:'There is already code in this repository, so read it first.'},
  size:{some:'It is a few features, so keep the planning short.',whole:'It is a whole product, so plan it in full.'}};

// The answers of a folder. Nothing in the project says them, so they stay on this computer.
const answersFile=folder=>join(stateRoot(),'plans',createHash('sha256').update(folder).digest('hex').slice(0,16)+'.json');
export function readAnswers(folder){
  try{
    const data=JSON.parse(readFileSync(answersFile(folder),'utf8')),out={skipped:data.skipped?.includes?.('design')?['design']:[]};
    for(const {key,options} of QUESTIONS)if(options.some(([value])=>value===data[key]))out[key]=data[key];
    return out;
  }catch{return {skipped:[]};}
}
export function saveAnswers(folder,answers){
  mkdirSync(join(stateRoot(),'plans'),{recursive:true,mode:0o700});
  writeFileSync(answersFile(folder),JSON.stringify({folder,...answers})+'\n',{mode:0o600});
}

export const settingFor=plan=>({planning:{method:'bmad',...(plan?.tree?plan.root?{epics:plan.root}:{}:{...(plan?.epics?.length===1?{epics:plan.epics[0]}:{}),...(plan?.stories?{stories:plan.stories}:{})})}});
const ahead=({local,remote})=>Boolean(remote?.started||remote?.planned&&!local.planned);
export const bmadInstallArgs=version=>version===6?['--yes','bmad-method@6','install','--modules','bmm,gds','--tools','claude-code,codex']:
  ['--yes','bmad-method','install','-m','method,creative','-t','claude-code,codex','-y'];
export async function switchToBmadSetup(folder){
  const git=args=>exec('git',args,{cwd:folder,timeout:10000}),current=(await git(['branch','--show-current'])).stdout.trim();
  if(current==='bmad-setup')return;
  if((await git(['status','--porcelain'])).stdout.trim())throw Error('Commit or stash the current changes before switching to bmad-setup.');
  const local=await git(['show-ref','--verify','--quiet','refs/heads/bmad-setup']).then(()=>true,()=>false);
  if(local)return git(['switch','bmad-setup']);
  const remotes=(await git(['branch','--remotes','--list','*/bmad-setup'])).stdout.trim().split('\n').filter(Boolean);
  if(remotes.length>1)throw Error('More than one remote has a bmad-setup branch. Choose one before installing.');
  return remotes.length?git(['switch','--track','-c','bmad-setup',remotes[0].trim()]):git(['switch','-c','bmad-setup']);
}
// The one next step: {title, text, command} to run in a terminal, {title, text, install} for
// an in-menu install, {title, text, ask} to say to an agent, or only {title, text}. local are
// the stages of the folder. remote are the ones of the default branch on GitHub, or null
// when nobody could read them.
export function nextStep({local,remote,repo='',pulls=[],answers={}}){
  const next=nextStage(local.stages),game=local.game||!local.installed&&!local.planned&&answers.what==='game',old=local.version?local.version===6:game;
  const about=local.planned?[]:Object.entries(SAYS).map(([key,words])=>words[answers[key]]).filter(Boolean);
  const ask=text=>({skill:local.helper,text:[local.helper?'':'Read the BMAD skills of this project.',...about,text].filter(Boolean).join(' ')});
  // Somebody planned it in another place, and this folder is behind.
  if(next&&ahead({local,remote}))return {title:'Bring the plan to this folder',command:'git pull',text:'The default branch on GitHub already has '+(remote.started?'the stories':'a plan')+', and this folder does not. Run this in the folder, on that branch. Then choose Refresh.'};
  if(answers.size==='small'&&!local.planned)return {title:'You do not need a plan',text:'One small thing fits in one issue. Leave this guide and open the Issues console'+(repo?'':', which needs a repository on GitHub')+'. There you can draft it from your idea. Press a here if it grows.'};
  if(next?.key==='setup'&&!(local.version===7&&local.seven))return {title:'Install BMAD in this project',install:old?6:7,
    text:(old?'Games use Game Dev Studio, which is made for BMAD 6.':'This installs BMAD skills for Claude Code and Codex.')+' BranchValet will refresh this view when the installer finishes.'};
  if(next?.key==='setup')return {title:'Set up BMAD',ask:{skill:'bmad',text:'setup'},text:'Say this to Claude Code in this folder. BMAD asks for your language and a few preferences.'};
  if(local.unknown)return {title:'Ask BMAD how to go on',ask:ask('What should I do next?'),text:'There are files of BMAD here, but BranchValet does not know their stage.'};
  const talk='Say this to Claude Code or Codex in this folder, or to Claude Duet. BMAD looks at the project and chooses the skill. When a document is finished, this screen moves on.';
  if(next)return {idea:{title:'Work out the idea',ask:ask('What should I do first?'),text:talk},
    needs:{title:next.status==='draft'?'Finish the requirements':'Write the requirements',ask:ask(next.status==='draft'?'The requirements are still a draft. Help me finish and approve them.':'What should I do next to have the requirements?'),text:talk},
    design:{title:next.status==='draft'?'Finish the design':'Decide on the design',ask:ask(next.status==='draft'?'The design is still a draft. Help me finish it.':'Does this project need an architecture or a design of its screens before the epics? If it does, start with what comes first.'),text:'Small projects can go without this. Press s to skip it. '+talk},
    epics:{title:'Divide the work into epics',ask:ask('What should I do next to have the epics and their stories?'),text:talk},
    stories:{title:'Detail the first story',ask:ask('Help me detail and approve the next story, so that an agent can develop it.'),text:'An agent needs a file for each story, with all the detail. '+talk}}[next.key];
  // The stories exist. What is left is that GitHub has them, because agents work from there.
  if(!repo)return {title:'Put the project on GitHub',text:'The stories are ready. The agents work from issues, so the project needs a repository on GitHub. Create one, add it with git remote add origin <address>, push, and open branch-valet again.'};
  if(!remote)return {title:'Look at GitHub again',text:'The stories are ready in this folder. GitHub did not answer, so choose Refresh to see whether they are there too.'};
  const pull=pulls[0];
  if(!remote.started)return pull?{title:'Merge pull request #'+pull.number,url:pull.url,text:'It has files of the plan: '+pull.title+'. Read the stories there and merge it. Then choose Refresh.'}
    :{title:'Bring the plan to GitHub',ask:{text:'Commit the plan of BMAD and its skills to a new branch, and open a pull request with them. Do not include anything else.'},text:'The stories are ready in this folder, but they are not on the default branch yet. Say this to Claude Code, or do it yourself, and merge the pull request.'};
  if(remote.planning?.method!=='bmad')return {title:'Turn on the Stories view',setting:JSON.stringify(settingFor(remote.plan),null,2),text:'Add this to '+SHARED_FILE+' and merge it. The Issues console then shows the stories on 4.'};
  return {title:'The plan is ready',finished:true,text:'From here on, create the issues of the stories from Claude Duet, or in the Issues console on 4. The agents work on them from there.'};
}
// What each place needs to understand the same request.
export function messageFor(ask,place,folder){
  if(!ask.skill)return ask.text;
  if(place==='duet')return 'In the project '+folder+', use its skill "'+ask.skill+'" with this request: '+ask.text;
  return (place==='codex'?'$':'/')+ask.skill+' '+ask.text;
}

// read(again) gives {local, remote, pulls, problem}. again also looks at GitHub.
export function createGuide({folder,repo='',branch='current branch',read,answers={skipped:[]},save=()=>{},copy=()=>true,open=()=>{},install=async()=>0,missing=()=>[],menu=false,paint=()=>{},quit=()=>{}}){
  const s={found:null,question:-1,option:0,error:'',message:'',busy:false,installing:false,confirmInstall:false};
  let last=0;
  // A plan that is there answers the questions better than anybody.
  const settle=()=>{if(s.question<0&&s.found&&!s.found.local.planned&&!ahead(s.found)&&!answers.size)s.question=0;else if(s.question>=0&&s.found&&(s.found.local.planned||ahead(s.found)))s.question=-1;};
  async function look(again=true){
    if(s.busy)return;
    s.busy=true;const mine=++last;if(again)paint();
    try{const found=await read(again);if(mine===last){s.found=again||!s.found?found:{...s.found,local:found.local};s.error='';if(again)s.option=0;settle();}}
    catch(error){s.error=clean(error.stderr||error.message).trim()||'The project could not be read.';}
    finally{s.busy=false;paint();}
  }
  const step=()=>nextStep({...s.found,local:{...s.found.local,folder:short(folder)},repo,answers});
  const put=(text,what)=>{s.message=copy(text)?what+' is copied.':'It could not be copied. Select it with the mouse.';};
  const document=()=>s.found?.local.stages.findLast(item=>item.path&&['passed','draft'].includes(item.status));
  const canSkip=()=>nextStage(s.found.local.stages)?.key==='design'&&nextStage(s.found.local.stages).status==='pending';
  function actions(now){
    if(s.confirmInstall)return [
      {label:'Continue on current branch ('+branch+')',run:()=>installBmad('current')},
      ...(branch==='bmad-setup'?[]:[{label:'Install on bmad-setup (for a PR)',run:()=>installBmad('bmad-setup')}]),
      {label:'Go back',run:()=>{s.confirmInstall=false;s.option=0;paint();}}
    ];
    const list=[];
    if(now.install)list.push({label:'Install BMAD',run:()=>{s.confirmInstall=true;s.option=0;paint();}});
    if(now.command||now.setting||now.ask)list.push({label:now.command?'Copy command':now.setting?'Copy setting':'Copy for Claude Code',run:()=>put(now.command||now.setting||messageFor(now.ask,'claude'),now.command?'The command':now.setting?'The setting':'The message for Claude Code')});
    if(now.ask?.skill)list.push({label:'Copy for Codex',run:()=>put(messageFor(now.ask,'codex'),'The message for Codex')});
    if(now.ask)list.push({label:'Copy for Claude Duet',run:()=>put(messageFor(now.ask,'duet',short(folder)),'The message for Claude Duet')});
    if(now.url)list.push({label:'Open pull request',run:()=>open(now.url)});
    else if(document())list.push({label:'Open last document',run:()=>open(join(folder,document().path))});
    if(canSkip())list.push({label:'Skip the design',run:()=>{answers={...answers,skipped:['design']};save(answers);void look(false);}});
    if(!now.install&&!s.found.local.planned)list.push({label:'Answer the questions again',run:()=>{s.question=0;s.option=0;}});
    list.push({label:'Refresh',run:()=>void look()},{label:'Help',run:()=>open(docsLink(GUIDE))},{label:menu?'Back to the menu':'Quit',run:()=>quit()});
    if(s.option>=list.length)s.option=0;
    return list;
  }
  async function installBmad(target){
    const version=step().install;s.confirmInstall=false;s.installing=true;s.message='Installing BMAD…';paint();
    try{
      const code=await install(version,target);
      if(code===0){s.busy=false;s.option=0;await look(false);const pullBranch=target==='bmad-setup'||branch==='bmad-setup';s.message='BMAD installer finished on '+(pullBranch?'bmad-setup':branch)+'. The project view has been refreshed.'+(pullBranch?' Commit and push the files to open a pull request.':'');}
      else s.error='BMAD installer exited with code '+code+'.';
    }catch(error){s.error=clean(error.stderr||error.message).trim()||'BMAD could not be installed.';}
    finally{s.installing=false;paint();}
  }
  function answer(){
    const {key,options}=QUESTIONS[s.question];
    answers={...answers,[key]:options[s.option][0]};s.option=0;s.question++;
    if(s.question>=QUESTIONS.length){s.question=-1;save(answers);}
  }
  function key(k){
    if(k==='\x03')return quit(true);
    if(k==='q')return quit();
    if(s.installing)return;
    if(k==='\x1b'&&s.confirmInstall){s.confirmInstall=false;s.option=0;return paint();}
    s.message='';
    if(s.question>=0){
      const {options}=QUESTIONS[s.question],move={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[k],number=/^[1-9]$/.test(k)?Number(k)-1:-1;
      if(k==='\x1b'){if(!s.question)return quit();s.question--;s.option=0;}
      else if(move)s.option=(s.option+move+options.length)%options.length;
      else if(number>=0&&number<options.length){s.option=number;answer();}
      else if(k==='\r'||k==='\n')answer();
      return paint();
    }
    if(k==='\x1b')return quit();
    if(!s.found)return;
    const list=actions(step()),move={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[k];
    if(move){s.option=(s.option+move+list.length)%list.length;return paint();}
    if(k==='\r'||k==='\n')return list[s.option]?.run();
  }
  function lines(width=80,height=40){
    const wide=Math.max(20,Math.min(width-2,100)),wrap=text=>wrapAnsi(clean(text),wide,{hard:true}).split('\n');
    const head=[color(fitWidth('BranchValet · Plan with BMAD',width),'1;36'),fitWidth(clean((repo?repo+' · ':'')+short(folder)),width),''],leave=menu?'Esc back to the menu':'q quit';
    if(s.question>=0){
      const {text,options}=QUESTIONS[s.question];
      return [...head,'Question '+(s.question+1)+' of '+QUESTIONS.length,'',...wrap(text),'',...options.map(([,label],i)=>{const row=fitWidth((i===s.option?'> ':'  ')+(i+1)+'  '+label,width);return i===s.option?color(row,'30;103'):row;}),'',
        fitWidth('↑/↓ move   Enter choose   '+(s.question?'Esc previous question   q quit':leave),width)];
    }
    if(!s.found)return [...head,...wrap(s.error?'✗ '+s.error:'Reading the project…'),'',fitWidth((s.error?'r try again   ':'')+leave,width)];
    const {local,remote,pulls=[],problem}=s.found,now=step(),next=nextStage(local.stages),small=answers.size==='small'&&!local.planned;
    if(s.installing)return [...head,...wrap(s.message||'Working…')];
    const flow=[...local.stages.map(item=>({name:item.name+(item.key==='design'?' (optional)':''),status:item===next?'held':item.status==='draft'?'held':item.status,detail:clean(item===next?item.detail&&item.status==='draft'?item.detail+' · you are here':(item.detail?item.detail+' · ':'')+'you are here':item.detail||'')||undefined})),
      {name:'On GitHub',status:remote?.started?'passed':!next?'held':'pending',detail:remote?.started?'the default branch has the stories':!next?'you are here':undefined}];
    const notes=[];
    if(problem)notes.push(problem);
    // What GitHub has and this folder does not, so that nobody writes it twice.
    if(remote&&!ahead(s.found)&&remote.stages.some((item,i)=>item.status==='passed'&&item.key!=='setup'&&['pending','draft'].includes(local.stages[i].status)))notes.push('GitHub already has more of the plan than this folder. Bring it here first with: git pull');
    if(next)for(const pull of pulls.slice(0,2))notes.push('Pull request #'+pull.number+' has files of the plan: '+pull.title);
    if(local.ignored)notes.push('Git ignores _bmad-output in this project, so the plan would not reach GitHub. Take it out of .gitignore.');
    for(const text of local.problems)notes.push(text);
    if(now.command||now.install||now.ask)notes.push(...missing(now,local));
    const said=now.command||now.setting||now.ask&&messageFor(now.ask,'claude'),list=actions(now);
    const body=['',color(fitWidth((now.finished?'✓ ':'Next: ')+now.title,width),now.finished?'1;32':'1;33'),...wrap(now.text),
      ...(said?['',...(now.setting?now.setting.split('\n'):wrap(said)).map(line=>'  '+color(line,'36'))]:[]),
      ...(s.confirmInstall?['','Choose where to install BMAD in '+(local.folder||short(folder))+'.','The bmad-setup option creates or switches to that branch; commit and push its files to open a pull request.']:[]),
      '',...list.map((item,i)=>i===s.option?color(fitWidth('> '+item.label,width),'30;103'):fitWidth('  '+item.label,width)),
      ...notes.flatMap(text=>['',...wrap('! '+text).map(line=>color(line,'33'))])];
    const foot=['',...(s.error||s.message?[color(fitWidth(s.error?'✗ '+clean(s.error):s.message,width),s.error?'31':'32')]:[]),fitWidth('↑/↓ move   Enter choose   '+leave,width)];
    // A low terminal keeps the next step whole, and gets the flow in one line for each stage.
    const drawn=small?[]:flowLines(flow,{width}),tight=drawn.filter((_,i)=>i%2===0);
    const fit=[drawn,tight,[]].find(part=>head.length+part.length+body.length+foot.length<=height)||[];
    return [...head,...fit,...body.slice(0,Math.max(1,height-head.length-fit.length-foot.length)),...foot];
  }
  return {key,lines,look,state:s};
}

async function main(){
  const {stdin,stdout}=process;
  if(!stdin.isTTY||!stdout.isTTY){console.error('Interactive terminal required.');process.exitCode=2;return;}
  requireMigrated();completePath();
  const repo=process.env.BRANCH_VALET_REPO||'';
  let root;
  try{root=realpathSync((await exec('git',['rev-parse','--show-toplevel'],{cwd:process.argv[2]||process.cwd(),timeout:10000})).stdout.trim());}
  catch{console.error('This is not a Git repository. In the folder of a new project, run git init first.');process.exitCode=1;return;}
  let app,timer,onKeys;
  const saved=readAnswers(root);let {skipped}=saved;
  const branch=(await exec('git',['branch','--show-current'],{cwd:root,timeout:10000})).stdout.trim()||'detached HEAD';
  async function read(again){
    const local=await folderStages(root,{skipped});
    local.ignored=await exec('git',['check-ignore','-q','_bmad-output/plan.md'],{cwd:root}).then(()=>true,()=>false);
    if(!again||!repo)return {local,remote:null,pulls:[]};
    const problems=[],failed=what=>error=>{problems.push(what+': '+(text=>text.split('\n').find(line=>/^(?:fatal|error)/i.test(line))||text.split('\n').at(-1)||'no reason given')(clean(error.stderr||error.message).trim()));return null;};
    const [remote,pulls]=await Promise.all([
      openFiles({repo}).then(async files=>({...await readStages(files,{planning:settings.planning}),planning:settings.planning}))
        // A new repository has no branch yet, so it has nothing of the plan either.
        .catch(error=>/no default branch/.test(error.message)?{stages:[],started:false}:failed('GitHub could not be read')(error)),
      planPulls(repo).catch(failed('The pull requests could not be read'))]);
    return {local,remote,pulls:pulls||[],problem:problems.join(' ')};
  }
  const draw=()=>{if(app)stdout.write('\x1b[H'+app.lines(stdout.columns||80,stdout.rows||24).map(line=>'\x1b[K'+line).join('\n')+'\x1b[J');};
  function quit(now){clearInterval(timer);stdin.setRawMode(false);stdout.write('\x1b[?25h\x1b[2J\x1b[H');process.exit(now?130:0);}
  async function installBmad(version,target){
    clearInterval(timer);stdin.off('data',onKeys);stdout.off('resize',draw);stdin.setRawMode(false);stdin.pause();stdout.write('\x1b[?25h\x1b[2J\x1b[H');
    const args=bmadInstallArgs(version);
    const ignore=()=>{};process.on('SIGINT',ignore);
    let code=1,problem;
    try{
      if(target==='bmad-setup'){
        await switchToBmadSetup(root);
      }
      code=await new Promise(resolve=>{
        const child=spawn('npx',args,{cwd:root,stdio:'inherit'});
        child.once('error',error=>{stdout.write(error.message+'\n');resolve(1);});
        child.once('close',status=>resolve(status??1));
      });
    }catch(error){problem=error;}
    finally{process.off('SIGINT',ignore);}
    if(problem||code!==0){
      stdout.write('\n'+(problem?.message||'BMAD installer exited with code '+code)+'. Press any key to return to BranchValet.');
      stdin.setRawMode(true);stdin.resume();await new Promise(resolve=>stdin.once('data',resolve));
    }
    stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',onKeys);stdout.on('resize',draw);stdout.write('\x1b[?25l\x1b[2J\x1b[H');
    timer=setInterval(()=>void app.look(false),5000);
    if(problem)throw problem;
    return code;
  }
  app=createGuide({folder:root,repo,branch,read,answers:saved,save(answers){({skipped}=answers);saveAnswers(root,answers);},open:openLink,menu:process.env.BRANCH_VALET_MENU==='1',paint:draw,quit,
    install:installBmad,
    copy:text=>spawnSync('pbcopy',[],{input:text}).status===0,
    missing:now=>now.install&&!which('npx')?['npx was not found. It comes with Node.js.']:[]});
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();
  onKeys=text=>{for(const key of text.match(/\x1b\[[A-Z]|./gsu)||[])app.key(key);};stdin.on('data',onKeys);
  stdout.on('resize',draw);stdout.write('\x1b[2J\x1b[H\x1b[?25l');
  void app.look();
  // Documents appear while you talk to BMAD in another window. GitHub waits for r.
  timer=setInterval(()=>void app.look(false),5000);
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))await main();

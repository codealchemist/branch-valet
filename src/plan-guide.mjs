#!/usr/bin/env node
// Guides a project that starts from nothing until it has stories: where it is, and the one
// next step, with the text to give to BMAD. It starts no agent and writes nothing in the
// project. BMAD itself decides the step. See docs/plan-guide.md.
import {execFile,spawnSync} from 'node:child_process';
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
const SEVEN='npx bmad-method install -m method -t claude-code,codex -y',SIX='npx bmad-method@6 install --modules bmm,gds --tools claude-code,codex';

const ahead=({local,remote})=>Boolean(remote?.started||remote?.planned&&!local.planned);
// The one next step: {title, text, command} to run in a terminal, {title, text, ask} to say to
// an agent, or only {title, text}. local are the stages of the folder. remote are the ones of
// the default branch on GitHub, or null when nobody could read them.
export function nextStep({local,remote,repo='',pulls=[],answers={}}){
  const next=nextStage(local.stages),game=local.game||!local.installed&&!local.planned&&answers.what==='game',old=local.version?local.version===6:game;
  const about=local.planned?[]:Object.entries(SAYS).map(([key,words])=>words[answers[key]]).filter(Boolean);
  const ask=text=>({skill:local.helper,text:[local.helper?'':'Read the BMAD skills of this project.',...about,text].filter(Boolean).join(' ')});
  // Somebody planned it in another place, and this folder is behind.
  if(next&&ahead({local,remote}))return {title:'Bring the plan to this folder',command:'git pull',text:'The default branch on GitHub already has '+(remote.started?'the stories':'a plan')+', and this folder does not. Run this in the folder, on that branch. Then press r.'};
  if(answers.size==='small'&&!local.planned)return {title:'You do not need a plan',text:'One small thing fits in one issue. Leave this guide and open the Issues console'+(repo?'':', which needs a repository on GitHub')+'. There you can draft it from your idea. Press a here if it grows.'};
  if(next?.key==='setup'&&!(local.version===7&&local.seven))return {title:'Install BMAD in this project',command:old?SIX:SEVEN,
    text:(old?'Games use Game Dev Studio, which is made for BMAD 6. The installer asks a few questions.':'It adds the skills of BMAD for Claude Code and Codex.')+' Run this in another terminal, in '+(local.folder||'the folder of the project')+'. It adds files to the project, which you commit with the plan.'};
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
  if(!remote)return {title:'Look at GitHub again',text:'The stories are ready in this folder. GitHub did not answer, so press r to see whether they are there too.'};
  const pull=pulls[0];
  if(!remote.started)return pull?{title:'Merge pull request #'+pull.number,url:pull.url,text:'It has files of the plan: '+pull.title+'. Read the stories there and merge it. Then press r.'}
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
export function createGuide({folder,repo='',read,answers={skipped:[]},save=()=>{},copy=()=>true,open=()=>{},missing=()=>[],menu=false,paint=()=>{},quit=()=>{}}){
  const s={found:null,question:-1,option:0,error:'',message:'',busy:false};
  let last=0;
  // A plan that is there answers the questions better than anybody.
  const settle=()=>{if(s.question<0&&s.found&&!s.found.local.planned&&!ahead(s.found)&&!answers.size)s.question=0;else if(s.question>=0&&s.found&&(s.found.local.planned||ahead(s.found)))s.question=-1;};
  async function look(again=true){
    if(s.busy)return;
    s.busy=true;const mine=++last;if(again)paint();
    try{const found=await read(again);if(mine===last){s.found=again||!s.found?found:{...s.found,local:found.local};s.error='';settle();}}
    catch(error){s.error=clean(error.stderr||error.message).trim()||'The project could not be read.';}
    finally{s.busy=false;paint();}
  }
  const step=()=>nextStep({...s.found,local:{...s.found.local,folder:short(folder)},repo,answers});
  const put=(text,what)=>{s.message=copy(text)?what+' is copied.':'It could not be copied. Select it with the mouse.';};
  const document=()=>s.found?.local.stages.findLast(item=>item.path&&['passed','draft'].includes(item.status));
  const canSkip=()=>nextStage(s.found.local.stages)?.key==='design'&&nextStage(s.found.local.stages).status==='pending';
  function answer(){
    const {key,options}=QUESTIONS[s.question];
    answers={...answers,[key]:options[s.option][0]};s.option=0;s.question++;
    if(s.question>=QUESTIONS.length){s.question=-1;save(answers);}
  }
  function key(k){
    if(k==='\x03')return quit(true);
    if(k==='q')return quit();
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
    if(k==='m')return open(docsLink(GUIDE));
    if(k==='r')return void look();
    if(!s.found)return;
    const now=step(),{ask}=now;
    if(k==='c'){const text=now.command||now.setting||ask&&messageFor(ask,'claude');if(text)put(text,now.command?'The command':now.setting?'The setting':'The message for Claude Code');}
    else if(k==='x'&&ask?.skill)put(messageFor(ask,'codex'),'The message for Codex');
    else if(k==='d'&&ask)put(messageFor(ask,'duet',short(folder)),'The message for Claude Duet');
    else if(k==='o'){if(now.url)open(now.url);else if(document())open(join(folder,document().path));}
    else if(k==='s'&&canSkip()){answers={...answers,skipped:['design']};save(answers);return void look(false);}
    else if(k==='a'&&!s.found.local.planned){s.question=0;s.option=0;}
    paint();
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
    const flow=[...local.stages.map(item=>({name:item.name+(item.key==='design'?' (optional)':''),status:item===next?'held':item.status==='draft'?'held':item.status,detail:clean(item===next?item.detail&&item.status==='draft'?item.detail+' · you are here':(item.detail?item.detail+' · ':'')+'you are here':item.detail||'')||undefined})),
      {name:'On GitHub',status:remote?.started?'passed':!next?'held':'pending',detail:remote?.started?'the default branch has the stories':!next?'you are here':undefined}];
    const notes=[];
    if(problem)notes.push(problem);
    // What GitHub has and this folder does not, so that nobody writes it twice.
    if(remote&&!ahead(s.found)&&remote.stages.some((item,i)=>item.status==='passed'&&item.key!=='setup'&&['pending','draft'].includes(local.stages[i].status)))notes.push('GitHub already has more of the plan than this folder. Bring it here first with: git pull');
    if(next)for(const pull of pulls.slice(0,2))notes.push('Pull request #'+pull.number+' has files of the plan: '+pull.title);
    if(local.ignored)notes.push('Git ignores _bmad-output in this project, so the plan would not reach GitHub. Take it out of .gitignore.');
    for(const text of local.problems)notes.push(text);
    if(now.command||now.ask)notes.push(...missing(now,local));
    const said=now.command||now.setting||now.ask&&messageFor(now.ask,'claude');
    const body=['',color(fitWidth((now.finished?'✓ ':'Next: ')+now.title,width),now.finished?'1;32':'1;33'),...wrap(now.text),
      ...(said?['',...(now.setting?now.setting.split('\n'):wrap(said)).map(line=>'  '+color(line,'36'))]:[]),
      ...notes.flatMap(text=>['',...wrap('! '+text).map(line=>color(line,'33'))])];
    const keys=[said&&(now.ask?.skill?'c copy for Claude Code':'c copy'),now.ask?.skill&&'x for Codex',now.ask&&'d for Duet',now.url?'o open it':document()&&'o open the last document',canSkip()&&'s skip the design',!local.planned&&'a answer again','r refresh','m help',leave].filter(Boolean);
    const foot=['',...(s.error||s.message?[color(fitWidth(s.error?'✗ '+clean(s.error):s.message,width),s.error?'31':'32')]:[]),...wrapAnsi(keys.map(item=>item.replaceAll(' ','\u00a0')).join('   '),Math.max(20,width-1)).replaceAll('\u00a0',' ').split('\n').map(line=>line.trim())];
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
  let app,timer;
  const saved=readAnswers(root);let {skipped}=saved;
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
  app=createGuide({folder:root,repo,read,answers:saved,save(answers){({skipped}=answers);saveAnswers(root,answers);},open:openLink,menu:process.env.BRANCH_VALET_MENU==='1',paint:draw,quit,
    copy:text=>spawnSync('pbcopy',[],{input:text}).status===0,
    missing:now=>[...(now.command&&!which('npx')?['npx was not found. It comes with Node.js.']:[]),
      ...(now.ask?.skill==='bmad'&&!which('uv')?['BMAD 7 needs uv, which is not installed. Install it, for example with: brew install uv']:[])]});
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();
  stdin.on('data',text=>{for(const key of text.match(/\x1b\[[A-Z]|./gsu)||[])app.key(key);});
  stdout.on('resize',draw);stdout.write('\x1b[2J\x1b[H\x1b[?25l');
  void app.look();
  // Documents appear while you talk to BMAD in another window. GitHub waits for r.
  timer=setInterval(()=>void app.look(false),5000);
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))await main();

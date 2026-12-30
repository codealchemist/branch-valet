// The first-time screen, also opened by branch-valet setup: which agents to use, what is
// missing on this computer, and a question before each change. It never installs without a
// yes to the exact command, never as administrator, and never accepts a license for you.
// setup-checks.mjs reads what is there. See docs/first-run.md.
import {execFile,spawn} from 'node:child_process';
import {createWriteStream,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {promisify,stripVTControlCharacters} from 'node:util';
import {fileURLToPath} from 'node:url';
import wrapAnsi from 'wrap-ansi';
import {banner} from './banner.mjs';
import {color,fitWidth,loadingFrame} from './dashboard.mjs';
import {docsLink,moreLine,openLink} from './docs-link.mjs';
import {readBmad} from './bmad-repo.mjs';
import {applyLabels} from './labels.mjs';
import {clean,providerName} from './pr-model.mjs';
import {readRepository,updateRepository} from './repositories.mjs';
import {readShared} from './shared-settings.mjs';
import {defaultAgents,describe,githubAgents,providers} from './agent-adapters.mjs';
import {analyzer} from './agent-models.mjs';
import {AGENTS,personal,saveAgents} from './settings.mjs';
import {stateRoot} from './state-root.mjs';
import {short} from './project.mjs';
import {TITLE} from './updates.mjs';
import {PROGRAMS,checks,completePath,runtime,savedSignIn,signInScript,stepsFor,which} from './setup-checks.mjs';

const exec=promisify(execFile);
const MARK={ok:'✓',warning:'!',missing:'✗',failed:'✗',blocked:'✗',waits:'○',checking:'⋯',later:'○'};
const TONE={ok:'32',warning:'33',missing:'31',failed:'31',blocked:'31'};
export const consequence=agents=>{
  const local=agents.filter(agent=>providers.includes(agent)),[onGithub]=agents.filter(agent=>githubAgents.includes(agent));
  if(!agents.length)return 'Choose at least one.';
  if(local.length===2)return 'Everything works: each agent reviews the work of the other.';
  if(local.length>2)return 'Everything works: the agents review the work of each other.';
  if(!local.length)return providerName(onGithub)+' reviews pull requests. Nobody works on issues from BranchValet.';
  return providerName(local[0])+' works on issues. Its work is reviewed by '+(onGithub?providerName(onGithub)+' or you.':'you, because an agent does not review its own work.')+
    (local[0]!==analyzer.agent?' You choose the level of each issue, which '+providerName(analyzer.agent)+' does otherwise.':'');
};
const elapsed=ms=>Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
const PASSWORD=/sudo: (?:a terminal is required|a password is required|no tty present)/;
// What is left of each line after the progress marks that overwrite it.
export const outputLines=text=>stripVTControlCharacters(text).split('\n').map(line=>clean(line.replace(/\r+$/,'').split('\r').at(-1)).trimEnd()).filter(Boolean);

// deps does everything outside this screen, so tests can replace it:
// check(agents, project) returns a function that checks one step. run(id, command, output)
// runs in the background and returns {done, cancel}. terminal(command, title) lends the
// terminal. labels(project), accept(repo), save(agents, repo), read() the project again.
// menu says that leaving goes back to the start menu. finish(value, true) leaves at once.
export function createSetup({project,agents,choose=false,always=false,menu=false,brew=()=>'',deps,paint=()=>{},finish=()=>{},now=Date.now}){
  const s={stage:choose?'agents':'checking',project,agents:[...agents],marks:new Set(agents),scope:'',results:{},later:new Set(),step:'',option:0,at:0,output:'',error:'',job:null,started:0,agreed:'',ended:false};
  let round=0;
  const leave=menu?'q back to the menu':'q quit',quit={label:menu?'Back to the menu':'Quit',run:()=>end(null)};
  const steps=()=>stepsFor(s.agents,s.project.repo),result=id=>s.results[id]||{state:'checking',detail:''};
  const fine=id=>['ok','warning'].includes(result(id).state);
  const open=step=>!fine(step.id)&&result(step.id).state!=='waits'&&!s.later.has(step.id);
  const go=(stage,change={})=>{Object.assign(s,{stage,option:0},change);paint();};
  // A screen that only waits must not hide a mistake of the program.
  const task=promise=>void promise.catch(error=>{if(!s.ended)go('step',{error:clean(error.message)});});
  const starts=(...args)=>task(work(...args)),lends=(...args)=>task(lend(...args));
  function end(value,now=false){if(s.ended)return;s.ended=true;s.job?.cancel();finish(value,now);}

  async function checkAll(only){
    const mine=++round,check=deps.check(s.agents,s.project),list=steps(),pending=new Map();
    for(const {id} of list)if(!only||only.includes(id))delete s.results[id];
    paint();
    const one=step=>{
      if(!pending.has(step.id))pending.set(step.id,(async()=>{
        const before=list.find(item=>item.id===step.needs);
        if(before)await one(before);
        if(s.results[step.id])return;
        const found=before&&!fine(before.id)?{state:'waits',detail:'needs '+before.name}:await check(step.id);
        if(mine===round){s.results[step.id]=found;paint();}
      })());
      return pending.get(step.id);
    };
    await Promise.all(list.map(one));
    return mine===round;
  }
  // The first step that is still missing. Without one, everything that you wanted is there.
  function next(){
    if(s.ended)return;
    const step=steps().find(open);
    if(!step)return task(complete());
    if(step.id==='labels'&&result('labels').state==='missing'&&s.agreed===s.project.repo)return task(labels());
    go('step',{step:step.id,error:'',output:''});
  }
  async function complete(){
    const {repo}=s.project;
    if(repo&&fine('labels'))deps.accept(repo);
    else if(repo)return go('overview');
    if(always)return go('done');
    end({project:s.project});
  }
  async function begin(){
    go('checking');
    if(!await checkAll())return;
    go('overview');
  }
  // After a change: what it made possible is checked again.
  async function again(id){
    if(['git','gh'].includes(id)&&!s.project.repo){
      go('checking');
      s.project=await deps.read();
    }
    const after=steps().filter(step=>step.id===id||result(step.id).state!=='ok').map(step=>step.id);
    go('checking',{step:id});
    if(await checkAll(after)){if(fine(id)||result(id).state==='waits')next();else go('step',{step:id});}
  }
  async function work(id,commands,title){
    go('running',{step:id,title,started:now(),output:'',error:''});
    try{
      for(const command of commands){
        s.job=deps.run(id,command,text=>{s.output=(s.output+text).slice(-200000);paint();});
        const {code,canceled}=await s.job.done;
        s.job=null;
        if(s.ended)return;
        if(canceled)return go('step',{step:id,error:'Canceled. Nothing else was started.'});
        if(code!==0)return go('step',{step:id,error:PASSWORD.test(s.output)?'It needs the password of this Mac.':'It ended with an error.',password:PASSWORD.test(s.output)&&command});
      }
    }catch(error){s.job=null;return go('step',{step:id,error:clean(error.message)});}
    await again(id);
  }
  async function lend(id,commands,title){
    go('running',{step:id,title,started:now(),output:'',error:''});
    let code=0;
    for(const command of commands){code=await deps.terminal(command,title);if(code)break;}
    await again(id);
    if(code&&!s.ended&&s.stage==='step'&&s.step===id){s.error='The terminal step ended without finishing.';paint();}
  }
  async function wait(){
    go('running',{step:'docker',title:'Waiting for Docker Desktop. Accept its terms in the app if it asks',started:now(),output:'',error:''});
    let stop=false;s.job={cancel:()=>{stop=true;}};
    const found=await deps.openDocker(()=>stop);
    s.job=null;
    if(s.ended)return;
    if(!found)return go('step',{step:'docker',error:stop?'Canceled.':'Docker Desktop did not answer in time.'});
    await again('docker');
  }
  async function labels(){
    go('running',{step:'labels',title:'Creating the labels in '+s.project.repo,started:now(),output:'',error:''});
    try{await deps.labels(s.project);}
    catch(error){return go('step',{step:'labels',error:'GitHub did not create the labels: '+clean(String(error.stderr||error.message)).trim()});}
    s.results.labels={state:'ok',detail:'all there'};
    next();
  }
  const cancel={label:'Cancel',run:()=>go('overview')};
  const later=(id,label='Leave it for later')=>({label,run:()=>{s.later.add(id);next();}});
  const local=()=>s.agents.filter(agent=>providers.includes(agent));
  // What the current step can do. command is what the first option runs, word by word.
  function choices(id=s.step){
    const found=result(id),program=PROGRAMS[id],retry={label:'Try again',run:()=>task(again(id))};
    if(s.password)return {command:s.password.shown,options:[{label:'Continue in the terminal, where you type the password',run:()=>{const command=s.password;s.password=null;lends(id,[command],'Installing '+program.name);}},cancel]};
    if(program){
      const hand={label:'Close and '+(found.old?'update':'install')+' it by hand: '+program.page.replace(/^https:\/\/|\/$/g,''),run:()=>{deps.open(program.page);end(null);}},skip=program.optional?[later(id,'Continue without it')]:[];
      if(found.state==='failed')return {options:[retry,hand,...skip,cancel]};
      if(found.signIn)return {command:'gh auth login',text:'GitHub asks in this terminal and in the browser. BranchValet does not see your password.',options:[{label:'Sign in to GitHub',run:()=>lends(id,[{file:'gh',args:['auth','login'],shown:'gh auth login'}],'GitHub sign-in')},cancel]};
      if(found.stopped)return {command:found.app?'open -a Docker':'',text:found.app?'':'Start Docker, then try again.',options:[found.app?{label:'Open Docker Desktop',run:()=>task(wait())}:retry,...skip,cancel]};
      const args=found.old?program.upgrade:program.brew,shown='brew '+args.join(' '),file=brew();
      return {command:file?shown:'',text:[!file&&'Homebrew is not installed, so BranchValet cannot install this program.',program.note,program.optional].filter(Boolean).join(' '),
        options:[...(file?[{label:(found.old?'Update':'Install')+' with Homebrew',run:()=>starts(id,[{file,args,shown}],(found.old?'Updating ':'Installing ')+program.name)}]:[]),hand,...skip,cancel]};
    }
    if(id==='images'){
      const names=local().length?local():providers.slice(0,1);
      return {command:names.map(agent=>'agent-runtime.sh build '+agent).join(', '),text:'Builds the images in which the agents, the checks and the tests run. The first time it downloads several hundred megabytes and takes some minutes.',
        options:[{label:'Build the images',run:()=>starts(id,names.map(agent=>({file:runtime,args:['build',agent],shown:'agent-runtime.sh build '+agent})),'Building the Docker images')},later(id),cancel]};
    }
    if(id==='security')return {command:'branch-valet security-setup',text:'Downloads the scanners for passwords and vulnerable packages, and the npm database. Nothing is pushed without them.',
      options:[{label:'Download them',run:()=>starts(id,[{file:process.execPath,args:[fileURLToPath(new URL('update-osv.mjs',import.meta.url)),'--setup'],shown:'branch-valet security-setup'}],'Downloading the security tools')},later(id),cancel]};
    if(providers.includes(id))return {text:'Starts the container of '+providerName(id)+' and opens its sign-in in this terminal and the browser. The sign-in stays in a Docker volume on this computer. A '+(describe(id).tool||providerName(id))+' that is already installed here is not used.',
      options:[{label:'Sign in to '+providerName(id),run:()=>lends(id,[{file:signInScript,args:[id],shown:'sign-in.sh '+id}],providerName(id)+' sign-in')},later(id),cancel]};
    if(id==='labels'){
      if(found.state==='blocked')return {text:'Ask the owner of '+s.project.repo+' for write access, or sign in to GitHub with another account.',options:[retry,{label:'Close',run:()=>end(null)}]};
      return {text:'Changes '+s.project.repo+' on GitHub: '+found.detail+'.',options:[{label:s.error?'Try again':'Create the labels',run:()=>{s.agreed=s.project.repo;task(labels());}},cancel]};
    }
    return {options:[retry,cancel]};
  }
  const start={label:'Continue',run:()=>{s.agreed=s.project.repo||'';s.later.clear();next();}};
  function options(){
    if(s.stage==='overview')return result('labels').state==='blocked'&&!always?choices('labels').options:[start,{label:'Change the agents',run:pickAgents},quit];
    if(s.stage==='step')return choices().options;
    return s.stage==='done'?[{label:menu?quit.label:'Close',run:()=>end({project:s.project})},{label:'Change the agents',run:pickAgents}]:[];
  }
  function pickAgents(){go('agents',{marks:new Set(s.agents),at:0,error:''});}
  function agentKey(k){
    if(k===' '){const name=AGENTS[s.at];if(!s.marks.delete(name))s.marks.add(name);}
    else if(k==='r'&&s.project.repo)s.scope=s.scope?'':s.project.repo;
    else if({'\x1b[A':1,k:1,'\x1b[B':1,j:1}[k])s.at=(s.at+(['\x1b[A','k'].includes(k)?AGENTS.length-1:1))%AGENTS.length;
    else if(k==='\r'||k==='\n'){
      if(!s.marks.size)return;
      s.agents=AGENTS.filter(name=>s.marks.has(name));
      try{deps.save(s.agents,s.scope);}catch(error){s.error=clean(error.message);return paint();}
      s.results={};return task(begin());
    }else return;
    paint();
  }
  function key(k){
    if(s.ended)return;
    if(k==='\x03')return end(null,true);
    if(s.stage==='output'){if(['\x1b','l','q'].includes(k))go(s.back);return;}
    if(k==='l'&&s.output&&['running','step'].includes(s.stage)){s.back=s.stage;s.stage='output';return paint();}
    if(s.stage==='running'){if(k==='x')s.job?.cancel();return;}
    if(k==='q')return end(null);
    if(k==='m')return deps.open(docsLink('first-run.md'));
    if(s.stage==='agents')return agentKey(k);
    if(s.stage==='checking')return;
    if(k==='\x1b')return s.stage==='step'?go('overview'):end(null);
    if(k==='a')return pickAgents();
    const list=options(),move={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[k];
    if(move){s.option=(s.option+move+list.length)%list.length;return paint();}
    if(k==='\r'||k==='\n')list[s.option]?.run();
  }

  function rows(width){
    const list=steps(),same=['overview','checking'].includes(s.stage)&&s.project.repo&&list.every(step=>step.id==='labels'||result(step.id).state==='ok');
    const shown=same?list.filter(step=>step.id==='labels'):list;
    const lines=same?[]:[fitWidth('  '+color('✓','32')+' '+'Agents'.padEnd(18)+s.agents.map(providerName).join(', ')+(personal.repositories[s.project.repo?.toLowerCase()]?.agents?' · only in this repository':''),width)];
    for(const step of shown){
      const current=['step','running'].includes(s.stage)&&s.step===step.id,found=result(step.id),runs=current&&s.stage==='running',state=runs?'checking':s.later.has(step.id)&&!fine(step.id)?'later':found.state;
      const detail=runs?elapsed(now()-s.started)+' · '+(outputLines(s.output).at(-1)||s.title):state==='later'?'left for later':found.detail+(state==='missing'&&PROGRAMS[step.id]?' · '+PROGRAMS[step.id].why:'');
      const todo=state==='missing'&&!PROGRAMS[step.id];
      const mark=todo?MARK.later:state==='checking'?(runs?loadingFrame():MARK.checking):MARK[state];
      lines.push(fitWidth((current?'> ':'  ')+(TONE[state]&&!todo?color(mark,TONE[state]):mark)+' '+step.name.padEnd(18)+detail,width));
    }
    return lines;
  }
  function lines(width=80,height=24){
    const wrap=text=>text?wrapAnsi(text,Math.max(20,width-4),{hard:true}).split('\n').map(line=>'  '+line):[],pick=(text,on)=>on?color(fitWidth('> '+text,width),'30;103'):fitWidth('  '+text,width);
    const {repo,root}=s.project,out=[color(fitWidth(TITLE+' · '+(always?'Setup':repo?'First time in '+repo:'First time on this computer'),width),'1;36'),...(root?[fitWidth(short(root),width)]:[]),''];
    if(s.stage==='output')return [color(fitWidth('BranchValet · '+(s.title||'Output'),width),'1;36'),'',...outputLines(s.output).slice(-Math.max(3,height-4)).map(line=>fitWidth(line,width)),'',fitWidth('Esc back'+(s.back==='running'?', it goes on':''),width)];
    if(s.stage==='agents'){
      out.push('  Which agents do you want to use?','');
      AGENTS.forEach((name,i)=>out.push(pick('['+(s.marks.has(name)?'x':' ')+'] '+providerName(name).padEnd(9)+describe(name).about,i===s.at)));
      out.push('',...wrap(consequence(AGENTS.filter(name=>s.marks.has(name)))),...wrap(s.scope?'Only for '+s.scope+'.':repo?'For all your repositories. r changes it only for '+repo+'.':''),...(s.error?wrap(s.error).map(line=>color(line,'31')):[]),'',
        fitWidth('↑/↓ move   Space mark   Enter continue   '+leave+'   m more',width));
      return [...banner(width,height-out.length),...out];
    }
    const about=[...wrap((s.stage==='done'?'Everything that you chose is ready.':'Continuing helps to install what is missing, builds the Docker images where the agents work, opens their sign-ins'+(repo?' and creates the missing labels in '+repo:'')+'. It asks before each install. No agent starts working on issues.')),'  '+moreLine('first-run.md',width-3),''];
    const table=rows(width),tail=[];
    if(s.stage==='step'){
      const {command,text,options:list}=choices();
      tail.push('',...(s.error?wrap(s.error).map(line=>color(line,'31')):[]),...(s.error?outputLines(s.output).slice(-4).map(line=>fitWidth('  │ '+line,width)):[]),...(command?[fitWidth('  '+command,width)]:[]),...wrap(text),'',...list.map((item,i)=>pick('  '+item.label,i===s.option)));
    }else if(['overview','done'].includes(s.stage))tail.push('',...(s.project.problem?[...wrap(s.project.problem.text),'']:[]),...options().map((item,i)=>pick('  '+item.label,i===s.option)));
    const hint=s.stage==='running'?(s.output?'l full output   ':'')+(s.job?'x cancel':''):s.stage==='checking'?'Checking. Nothing changes':'↑/↓ move   Enter choose   a change agents   '+(s.output?'l output   ':'')+leave+'   m more';
    tail.push('',fitWidth('  '+hint,width));
    // A low window keeps the steps and the question. The drawing goes first, then the text.
    const room=height-out.length-table.length-tail.length,text=about.length<=room?about:[];
    return [...(text.length?banner(width,room-text.length):[]),...out,...text,...table,...tail].slice(-Math.max(height,10));
  }
  return {s,key,lines,begin,stopped:()=>s.ended};
}

// Runs a command without a terminal of its own, so that it cannot ask for a password behind
// this screen. Its output also goes to a file.
export function background(id,{file,args,shown},output,{env=process.env,folder=join(stateRoot(),'setup')}={}){
  mkdirSync(folder,{recursive:true,mode:0o700});
  const log=createWriteStream(join(folder,id+'.log'),{flags:'a',mode:0o600});
  log.on('error',()=>{});log.write('\n$ '+shown+'  '+new Date().toISOString()+'\n');
  const child=spawn(file,args,{detached:true,stdio:['ignore','pipe','pipe'],env});
  let canceled=false;
  for(const stream of [child.stdout,child.stderr])stream.setEncoding('utf8').on('data',text=>{log.write(text);output(text);});
  const stop=signal=>{try{process.kill(-child.pid,signal);}catch{}};
  const done=new Promise((resolve,reject)=>{child.on('error',error=>{log.end();reject(error);});child.on('close',code=>log.end(()=>resolve({code:code??1,canceled})));});
  return {done,cancel(){canceled=true;stop('SIGTERM');setTimeout(()=>stop('SIGKILL'),5000).unref();}};
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Whether the screen has to open before the menu or the Issues console.
export const needsSetup=project=>['git','gh','sign-in'].includes(project.problem?.kind)||Boolean(project.repo)&&!readRepository(project.repo).accepted;

// Opens the screen in this terminal. Returns the project, ready to use, or null after q.
// With menu, q returns the project as it is known now, and only Ctrl+C gives null.
export async function setup(project,{read,always=false,menu=false}){
  const {stdin,stdout}=process;
  completePath();
  const saved=personal.repositories[project.repo?.toLowerCase()]?.agents||personal.agents;
  let marked=saved;
  if(!marked){
    // Sign-ins from before this screen existed. Without any, the agents that everyone has.
    const before=(await Promise.all(providers.map(async agent=>which('docker')&&await savedSignIn(agent)&&agent))).filter(Boolean);
    marked=before.length?[...before,...defaultAgents.filter(id=>githubAgents.includes(id))]:defaultAgents.filter(id=>providers.includes(id));
  }
  let app,timer;
  const draw=()=>{if(app&&!lent)stdout.write('\x1b[H'+app.lines(stdout.columns||80,stdout.rows||24).map(line=>line+'\x1b[K').join('\n')+'\x1b[J');};
  let lent=false;
  const onKeys=text=>{for(const key of text.match(/\x1b\[[A-Z]|./gsu)||[])app.key(key);};
  const take=()=>{stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',onKeys);stdout.write('\x1b[?1049h\x1b[?25l');lent=false;};
  const give=()=>{lent=true;stdin.off('data',onKeys);stdin.setRawMode(false);stdin.pause();stdout.write('\x1b[?25h\x1b[?1049l');};
  // The labels that the repository adds, from its shared settings, and the names of BMAD.
  let own;
  const labelsOf=current=>current.repo?(own??=readShared(current).then(async({shared})=>[shared.labels,(await readBmad(current,{planning:shared.planning})).bmad?.names||null])):Promise.resolve([[],null]);
  const env=current=>({...process.env,...(current.repo?{BRANCH_VALET_REPO:current.repo}:{})});
  const gh=async args=>(await exec('gh',args,{timeout:30000,maxBuffer:16<<20})).stdout;
  const deps={
    check:(agents,current)=>checks({project:current,agents,shared:()=>labelsOf(current)}),
    run:(id,command,output)=>background(id,command,output,{env:env(app.s.project)}),
    async terminal({file,args,shown},title){
      give();stdout.write('\n'+title+'\n$ '+shown+'\n\n');
      // Ctrl+C is for the program that has the terminal.
      const ignore=()=>{};process.on('SIGINT',ignore);
      const code=await new Promise(resolve=>{
        const child=spawn(file,args,{stdio:'inherit',env:env(app.s.project)});
        child.on('error',error=>{stdout.write(error.message+'\n');resolve(1);});child.on('close',value=>resolve(value??1));
      });
      process.off('SIGINT',ignore);
      if(code){
        stdout.write('\nIt ended with code '+code+'. Press any key to go back to BranchValet.');
        stdin.setRawMode(true);stdin.resume();await new Promise(resolve=>stdin.once('data',resolve));
      }
      take();return code;
    },
    async openDocker(stopped){
      spawn('open',['-a','Docker'],{stdio:'ignore'}).on('error',()=>{});
      const check=checks({});
      for(let i=0;i<200&&!stopped();i++){if(!(await check('docker')).stopped)return true;await wait(3000);}
      return false;
    },
    open:openLink,
    labels:current=>labelsOf(current).then(own=>applyLabels(current.repo,gh,...own)),
    accept:repo=>updateRepository(repo,{accepted:readRepository(repo).accepted||Date.now()}),
    save:saveAgents,read
  };
  return new Promise((resolve,reject)=>{
    const leave=value=>{clearInterval(timer);stdout.off('resize',draw);give();resolve(value);};
    try{
      app=createSetup({project,agents:marked,choose:!saved,always,menu,brew:()=>which('brew'),deps,paint:draw,finish:(value,now)=>leave(value?.project||(menu&&!now?app.s.project:null))});
      take();stdout.on('resize',draw);
      // Moves the clock of what runs.
      timer=setInterval(()=>{if(app.s.stage==='running')draw();},500);
      draw();
      if(saved)app.begin().catch(reject);
    }catch(error){clearInterval(timer);if(!lent)give();reject(error);}
  });
}

// The start menu of branch-valet: chooses what to open in this terminal. Nothing starts
// before that, not even Auto Send. Each tool can also be opened directly, see commands.mjs.
import wrapAnsi from 'wrap-ansi';
import {agentName,providers} from './agent-adapters.mjs';
import {banner} from './banner.mjs';
import {folderStages,nextStage} from './bmad-stage.mjs';
import {color,fitWidth} from './dashboard.mjs';
import {docsLink,moreLine,openLink} from './docs-link.mjs';
import {openFor} from './open-consoles.mjs';
import {isOpen} from './open-tools.mjs';
import {agentsFor} from './settings.mjs';
import {TITLE,VERSION} from './updates.mjs';

// detail says what the selected tool does and what it is for. Its first paragraph has to be
// enough by itself, because a low terminal shows only that one. more is the page of docs/
// that explains the rest, only for a tool that needs it. A part can be a function of the
// repository, because Setup can change the agents while the menu is open.
const workers=repo=>{const chosen=providers.filter(agent=>agentsFor(repo).includes(agent));return chosen.length?chosen:providers;};
export const TOOLS=[
  {key:'i',name:'Issues console',about:'plan, assign, review and push',script:'dispatcher.mjs',project:true,detail:[
    repo=>'The place to work on this repository: hand issues to '+workers(repo).map(agentName).join(' or ')+', follow their work, answer what waits for you and push what passed the checks.',
    'Navigate between its three views with the number keys:\n1 Issues: plan, assign and discuss the work.\n2 Pull requests: review them, test them and send them back for fixes.\n3 Releases: prepare the next version and see the earlier ones.',
    'Agents start by themselves only if you left Auto Send on in this repository.']},
  {key:'d',name:'Dashboard',about:'what is happening now, read-only',script:'live-dashboard.mjs',single:'dashboard',detail:[
    'Brings together every repository that you use with BranchValet on this computer, not only this one: what waits for you, the running jobs and the pull requests.',
    'It also shows what they share: the usage that is left of each agent and the state of this computer.',
    'It only reads, so it can stay open in a second terminal while you work in the Issues console, which is only for this repository.']},
  {key:'c',name:'Duet connector',about:'follow and direct from Claude Duet',script:'duet.mjs',single:'duet',more:'duet-connection.md',detail:[
    'Opens a Claude Code session on this computer that Claude Duet can talk to. In Duet you can then ask what waits for you, or ask for an action such as resuming an issue.',
    'It is optional and needs Claude Code with Remote Control. Keep it open together with an Issues console. Sensitive actions also need a button that you press.']},
  {key:'r',name:'Release check',about:'add it to this project',script:'install-check.mjs',project:true,back:true,more:'release-check.md',detail:[
    'Adds a check on GitHub that protects the releases of this project. A release pull request has to change the version and the changelog, and nothing else. Any other pull request must not touch them.',
    'BranchValet already checks this before it pushes. The check on GitHub also covers what somebody pushes later. You add it once.',
    'Opening it only looks. Then it offers a pull request with two files for .github/workflows. You merge it and change the settings of the repository on GitHub. To prepare a release, open the Issues console and press 3.']},
  {key:'t',name:'Docker runner',about:'run or install a disposable app runner',script:'install-live-test.mjs',project:true,back:true,detail:[
    'Open its view to run this app in development or production mode, or install a standalone runner into the repository. The installed runner keeps working if you stop using BranchValet.',
    'It copies docker-run.sh into the disposable app container and opens a fresh browser profile. You can customize that project-root script; the generated Node defaults cover common dev, build and start commands. The app container has no internet access or host folders mounted. Git ignored files and common secret files stay out. The browser stays on this computer, with no saved sign-ins or extensions. Press q to stop and remove the temporary containers.',
    'For Node projects, the installer can also add npm run docker:run to package.json.']},
  {key:'s',name:'Setup',about:'choose agents, sign in, install',setup:true,local:true,back:true,more:'first-run.md',detail:[
    'Choose which agents you use, for all your repositories or only for this one. It also shows what is ready on this computer and what is missing.',
    'It can install programs, build the Docker images, open the sign-in of each agent and create the labels on GitHub. It only looks until you continue, and it asks before each install.',
    'An Issues console that is already open keeps the earlier agents until you open it again.']}
];
// Only while a project has something left to plan, see menuTools(). It works without GitHub.
export const PLAN={key:'b',name:'Plan with BMAD',about:'from an idea to the first stories',script:'plan-guide.mjs',project:true,local:true,back:true,more:'plan-guide.md',detail:[
  'A guide for a project that starts from nothing. It shows which documents of the plan are there, installs BMAD when needed and gives you an interactive menu for the next step.',
  'You talk to BMAD in Claude Code, Codex or Claude Duet. The guide only writes when you choose to install BMAD. Once the stories are there, they become issues for the agents.']};
// plan is what folderStages() in bmad-stage.mjs gives, or null. The guide comes first in a
// project without a plan or code, and last where it would only be in the way.
export function menuTools(plan){
  if(!plan||plan.planning?.method==='none'||plan.started&&plan.planning?.method==='bmad')return TOOLS;
  const stage=nextStage(plan.stages),guide=plan.planned?{...PLAN,about:stage?'next: '+(stage.key==='setup'?'install or set up BMAD':stage.name.toLowerCase()):'next: bring the plan to GitHub'}:PLAN;
  return plan.fresh?[guide,...TOOLS]:[...TOOLS,guide];
}
// The dashboard and the connector open once. A second Issues console asks first, because the
// one that is open can belong to other work.
// repo is the GitHub repository of the current folder, or '' without one.
export const usable=(tool,repo,open=[])=>tool.local||(tool.single?!open.includes(tool.key):Boolean(repo));

// Returns the new selection, and open or quit when the key asks for that.
export function press(key,selected,repo,open=[],tools=TOOLS){
  if(['q','\x03'].includes(key))return {selected,quit:true};
  if(['\x1b[A','k'].includes(key))return {selected:(selected+tools.length-1)%tools.length};
  if(['\x1b[B','j'].includes(key))return {selected:(selected+1)%tools.length};
  if(key.toLowerCase()==='m')return {selected,more:tools[selected].more};
  const direct=tools.findIndex(tool=>tool.key===key.toLowerCase()),at=direct<0?selected:direct;
  return {selected:at,open:(direct>=0||['\r','\n','\x1b[C'].includes(key))&&usable(tools[at],repo,open)};
}

export function menuLines({repo='',problem='',selected,open=[],tools=TOOLS,width=80,height=24}){
  const lines=[fitWidth(TITLE+(repo?' · '+repo:''),width),''];
  tools.forEach((tool,i)=>{
    const note=open.includes(tool.key)?'already open':!usable(tool,repo)?'needs a GitHub repository':'';
    const row=fitWidth((i===selected?'> ':'  ')+tool.key.toUpperCase()+'  '+tool.name.padEnd(17)+tool.about+(note?' · '+note:''),width);
    lines.push(i===selected?color(row,'30;103'):usable(tool,repo,open)?row:color(row,'90'));
  });
  lines.push('',...(problem?[...wrapAnsi(problem,Math.max(20,width-1),{hard:true}).split('\n'),'']:[]),fitWidth('↑/↓ move   Enter open   '+tools.map(tool=>tool.key.toUpperCase()).join('/')+' open directly   q quit'+(tools[selected].more?'   m more':''),width));
  // The space of the longest detail, so that nothing moves with the selection. A terminal
  // without room for all of it gets the first paragraph, or none.
  const wide=Math.min(92,Math.max(20,width-6)),detail=(tool,parts)=>[...tool.detail.slice(0,parts).flatMap(text=>wrapAnsi(typeof text==='function'?text(repo):text,wide,{hard:true}).split('\n')),
    ...(tool.more&&parts>1?[moreLine(tool.more,width-5)]:[])];
  const longest=parts=>Math.max(...tools.map(tool=>detail(tool,parts).length)),parts=[3,1].find(parts=>lines.length+longest(parts)<height);
  if(parts){
    const text=detail(tools[selected],parts).map(line=>'  '+color('│','36')+' '+line);
    lines.splice(3+tools.length,0,...text,...Array(longest(parts)-text.length).fill(''),'');
  }
  // In a very low terminal the empty rows go first, so that the title stays.
  while(lines.length>height&&lines.includes(''))lines.splice(lines.lastIndexOf(''),1);
  return [...banner(width,height-lines.length),...lines];
}

async function openNow(folder){
  const found=await Promise.all(TOOLS.map(tool=>Promise.resolve(tool.single?isOpen(tool.single):tool.key==='i'&&folder&&openFor(folder)).catch(()=>false)));
  return TOOLS.filter((_,i)=>found[i]).map(tool=>tool.key);
}

// Resolves to the chosen tool, or to nothing after q. last is the tool that was open before.
export async function chooseTool({root,repo='',problem},last){
  const {stdin,stdout}=process;
  // A folder that cannot be read has no guide. The rest of the menu works as always.
  const plan=root?await folderStages(root).catch(()=>null):null,tools=menuTools(plan),at=key=>Math.max(0,tools.findIndex(tool=>tool.key===key));
  let selected=last&&tools.some(tool=>tool.key===last.key)?at(last.key):tools!==TOOLS&&(plan.fresh||!repo&&plan.planned)?at('b'):at(repo?'i':'d'),open=[],done=false,timer;
  const clear=()=>stdout.write('\x1b[2J\x1b[H');
  function draw(){
    if(done)return;
    const width=stdout.columns||80;
    stdout.write('\x1b[H'+menuLines({repo,problem:problem?.text,selected,open,tools,width,height:stdout.rows||24}).map(line=>'\x1b[K'+line).join('\n')+'\x1b[J');
  }
  return new Promise(resolve=>{
    function leave(tool){done=true;clearTimeout(timer);stdin.off('data',onKey);stdout.off('resize',draw);stdin.setRawMode(false);stdin.pause();clear();resolve(tool);}
    // Keys pressed fast can arrive together.
    function onKey(text){
      for(const key of text.match(/\x1b\[[A-Z]|./gs)||[]){
        const next=press(key,selected,repo,open,tools);
        selected=next.selected;
        if(next.quit)return leave();
        if(next.more)openLink(docsLink(next.more));
        if(next.open)return leave(tools[selected]);
      }
      draw();
    }
    // Again and again, because a tool can open or close in another terminal.
    async function look(){
      const found=await openNow(root);
      if(done)return;
      if(found.join()!==open.join()){open=found;draw();}
      timer=setTimeout(look,2000);
    }
    stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',onKey);stdout.on('resize',draw);
    clear();draw();void look();
  });
}

// A new version, before the menu. Resolves to update, later or quit.
export function updateLines({version,summary,url,current},selected,width=80){
  const row=(text,on)=>on?color(fitWidth('> '+text,width),'30;103'):fitWidth('  '+text,width);
  return ['BranchValet','',fitWidth('  New version available: '+version+' (you have '+current+')',width),...(summary?wrapAnsi(summary,Math.max(20,width-3)).split('\n').map(line=>'  '+line):[]),fitWidth('  Changelog: '+url,width),'',
    row('Update now',selected===0),row('Later',selected===1),'',fitWidth('↑/↓ move   Enter choose   q quit',width)];
}
export function offerUpdate(found){
  const {stdin,stdout}=process;let selected=0;
  const draw=()=>stdout.write('\x1b[2J\x1b[H'+updateLines({...found,current:VERSION},selected,stdout.columns||80).join('\n'));
  return new Promise(resolve=>{
    const leave=answer=>{stdin.off('data',onKey);stdout.off('resize',draw);stdin.setRawMode(false);stdin.pause();stdout.write('\x1b[2J\x1b[H');resolve(answer);};
    function onKey(text){
      for(const key of text.match(/\x1b\[[A-Z]|./gs)||[]){
        if(['q','\x03'].includes(key))return leave('quit');
        if(key==='\x1b')return leave('later');
        if(['\x1b[A','\x1b[B','j','k'].includes(key))selected=1-selected;
        else if(['\r','\n'].includes(key))return leave(selected?'later':'update');
      }
      draw();
    }
    stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',onKey);stdout.on('resize',draw);
    draw();
  });
}

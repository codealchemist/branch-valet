// What the branch-valet command does: finds the repository, reads its settings and opens
// the menu or one tool. The menu and the tools never look for the repository again in
// another way, so all of them work on the same one.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {COMMANDS,helpText,parse} from './commands.mjs';
import {chooseTool,offerUpdate} from './menu.mjs';
import {requireMigrated} from './migrate.mjs';
import {identify,locate,short} from './project.mjs';
import {readBmad} from './bmad-repo.mjs';
import {readShared} from './shared-settings.mjs';
import {requireSettings} from './settings.mjs';
import {needsSetup,setup} from './setup.mjs';
import {VERSION,newer,update,updateNow,watchUpdates} from './updates.mjs';

export const systemProblem=(platform=process.platform)=>platform==='darwin'?'':'BranchValet only supports macOS for now. Here some parts can fail.';

// Runs a tool in this terminal and ends with its result.
export function launch(script,args,env={}){
  const child=spawn(process.execPath,[fileURLToPath(new URL(script,import.meta.url)),...args],{stdio:'inherit',env:{...process.env,...env}});
  // Ctrl+C reaches the tool by itself, and it decides what to do with it.
  const handlers={SIGINT(){},SIGTERM:()=>child.kill('SIGTERM'),SIGHUP:()=>child.kill('SIGHUP')};
  for(const [signal,handler] of Object.entries(handlers))process.on(signal,handler);
  return new Promise((resolve,reject)=>{
    child.on('error',reject);
    child.on('exit',(code,signal)=>resolve(signal?1:code??1));
  }).finally(()=>{for(const [signal,handler] of Object.entries(handlers))process.off(signal,handler);});
}

// The repository of a folder: {root, repo, base, permission}, or with problem {kind, text}.
export async function readProject(folder){
  const {root,folder:at,problem}=await locate(folder);
  if(problem)return {root,folder:at,problem};
  if(!root)return {root:'',folder:at,problem:{kind:'folder',text:short(at)+' is not inside a Git repository. Go into one with cd, or name it: branch-valet -C <folder>'}};
  try{return {root,folder:at,...await identify(root)};}
  catch(error){if(!error.problem)throw error;return {root,folder:at,problem:error.problem};}
}
// What the tools get: the repository, the copy of its shared settings and what BMAD says.
export async function environment(project){
  if(!project.repo)return {};
  const {file,shared,problems}=await readShared(project),plan=await readBmad(project,{planning:shared.planning});
  return {BRANCH_VALET_REPO:project.repo,BRANCH_VALET_SHARED:file,BRANCH_VALET_BMAD:plan.file,BRANCH_VALET_NOTICE:[...problems,...plan.problems].join('\n')};
}

export async function start(argv){
  const asked=parse(argv);
  if(asked.help)return console.log(helpText(asked.command));
  if(asked.version)return console.log(VERSION);
  if(asked.error){console.error(asked.error+' See: branch-valet --help');process.exitCode=2;return;}
  requireSettings();
  const stop=asked.command==='update'?()=>{}:watchUpdates();
  try{await open(asked,argv);}finally{stop();}
}
async function open(asked,argv){
  const command=COMMANDS.find(item=>item.name===asked.command),system=systemProblem();
  if(system)console.error(system);
  if(command?.name!=='migrate')requireMigrated();
  if(command?.name==='update'){if(!await updateNow())process.exitCode=1;return;}
  if(command&&!command.project){process.exitCode=await launch(command.script,[...(command.first||[]),...asked.args]);return;}
  if(!command&&(!process.stdin.isTTY||!process.stdout.isTTY)){console.error('Interactive terminal required.');process.exitCode=2;return;}
  const found=!command&&newer();
  if(found){
    const answer=await offerUpdate(found);
    if(answer==='quit')return;
    if(answer==='update'){
      if(!await update(found.version)){process.exitCode=1;return;}
      // The files are the ones of the new version now, so it starts from the beginning.
      process.exitCode=await launch('cli.mjs',argv);return;
    }
  }
  // In a checkout without a folder, the current one is BranchValet itself.
  const read=async()=>asked.dev&&asked.folder===undefined?{root:'',folder:process.cwd(),problem:{kind:'folder',text:'Name the folder of a repository: npm start -- <project-folder>'}}:readProject(asked.folder);
  let project=await read();
  // The first time in a repository, or with something missing that every tool needs.
  const screen=command?.name==='setup'||(!command||command.name==='issues')&&needsSetup(project);
  if(screen){
    if(!process.stdin.isTTY||!process.stdout.isTTY){console.error((project.problem?.text||'BranchValet has not been set up for '+project.repo+' yet.')+' Open it in an interactive terminal: branch-valet setup');process.exitCode=2;return;}
    project=await setup(project,{read,always:command?.name==='setup'});
    if(!project||command?.name==='setup')return;
  }
  if(command){
    if(command.project===true&&project.problem){console.error(project.problem.text);process.exitCode=1;return;}
    process.exitCode=await launch(command.script,[...(project.root?[project.root]:[]),...asked.args],await environment(project));return;
  }
  // A tool with back returns here. The others close to the shell.
  for(let tool;tool=await chooseTool(project,tool);){
    if(tool.setup){
      const found=await setup(project,{read,always:true,menu:true});
      if(!found){process.exitCode=130;return;}
      // A repository that was found but not accepted yet cannot be used from the menu.
      if(!needsSetup(found))project=found;
      continue;
    }
    process.exitCode=await launch(tool.script,tool.project&&project.root?[project.root]:[],{...await environment(project),...(tool.back?{BRANCH_VALET_MENU:'1'}:{})});
    if(!tool.back||process.exitCode)return;
  }
}

#!/usr/bin/env node
// Installs a repo-local launcher for BranchValet's disposable manual app test.
import {chmod,lstat,mkdir,readFile,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import wrapAnsi from 'wrap-ansi';
import {color,fitWidth} from './dashboard.mjs';
import {defaultLauncher,launchModes,templateLauncher} from './docker-runner/launcher.mjs';

const SCRIPT='.branch-valet/run-in-docker.sh';
const RUNNER_DIR='.branch-valet/docker-runner';
const NPM_SCRIPT='docker:run';
const NPM_COMMAND='./.branch-valet/run-in-docker.sh';
export const contents=`#!/bin/sh
set -eu
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
exec node "$(dirname -- "$0")/docker-runner/runner.mjs" "$repo" "$@"
`;
const runnerFiles=['runner.mjs','Dockerfile','npm-proxy.mjs','launcher.mjs','project-files.mjs','interactive-menu.mjs'];
const isPreviousLauncher=prior=>{
  if(typeof prior!=='string')return false;
  const lines=prior.split('\n'),path=lines[3]?.slice("if [ -f ".length,-" ]; then".length);
  return lines.length===12&&lines[0]==='#!/bin/sh'&&lines[1]==='set -eu'&&
    lines[2]==='repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)'&&
    path?.startsWith("'")&&path.endsWith("/src/cli.mjs'")&&
    lines[4]===`  exec node ${path} -C "$repo" live-test "$@"`&&
    lines[5]==='fi'&&lines[6]==='if command -v branch-valet >/dev/null 2>&1; then'&&
    lines[7]==='  exec branch-valet -C "$repo" live-test "$@"'&&lines[8]==='fi'&&
    lines[9]==="echo 'BranchValet is no longer at its installed path and its command is not in PATH.' >&2"&&
    lines[10]==='exit 127'&&lines[11]==='';
};

async function ensureDirectory(path,fs){
  try{const info=await fs.lstat(path);if(!info.isDirectory()||info.isSymbolicLink())throw Error(path+' must be a real directory.');}
  catch(error){if(error.code!=='ENOENT')throw error;await fs.mkdir(path,{recursive:true});}
}

export async function install(folder,{npmScript=false,fs={chmod,lstat,mkdir,readFile,writeFile}}={}){
  const valetDir=resolve(folder,'.branch-valet');
  await ensureDirectory(valetDir,fs);
  const launchPath=resolve(folder,'docker-run.sh');
  let launchExists=false;
  try{
    const info=await fs.lstat(launchPath);
    if(!info.isFile()||info.isSymbolicLink())throw Error('docker-run.sh must be a regular file.');
    launchExists=true;
  }catch(error){if(error.code!=='ENOENT')throw error;}
  if(!launchExists){
    let manifest=null;
    try{manifest=JSON.parse(await fs.readFile(resolve(folder,'package.json'),'utf8'));}catch{}
    await fs.writeFile(launchPath,defaultLauncher(manifest)||templateLauncher,{mode:0o755,flag:'wx'});
  }
  const target=resolve(folder,SCRIPT);
  let prior;
  try{
    const info=await fs.lstat(target);if(!info.isFile()||info.isSymbolicLink())throw Error(SCRIPT+' must be a regular file.');
    prior=await fs.readFile(target,'utf8');
  }catch(error){if(error.code!=='ENOENT')throw error;}
  if(prior!==contents){
    if(prior!==undefined&&!isPreviousLauncher(prior))throw Error(SCRIPT+' already exists with different contents. Move it aside before installing.');
    if(prior===undefined){
      await fs.mkdir(resolve(folder,'.branch-valet'),{recursive:true});
      await fs.writeFile(target,contents,{mode:0o755,flag:'wx'});
    }else{
      await fs.writeFile(target,contents,{mode:0o755});
    }
  }
  await fs.chmod(target,0o755);
  const runnerTarget=resolve(folder,RUNNER_DIR);
  await ensureDirectory(runnerTarget,fs);
  let runnerAlready=true;
  for(const name of runnerFiles){
    const bundled=await readFile(fileURLToPath(new URL('./docker-runner/'+name,import.meta.url)));
    const path=resolve(runnerTarget,name);
    let existing;
    try{const info=await fs.lstat(path);if(!info.isFile()||info.isSymbolicLink())throw Error(RUNNER_DIR+'/'+name+' must be a regular file.');existing=await fs.readFile(path);}
    catch(error){if(error.code!=='ENOENT')throw error;}
    if(existing!==undefined&&!Buffer.from(existing).equals(bundled))runnerAlready=false;
    if(existing===undefined||!Buffer.from(existing).equals(bundled))
      await fs.writeFile(path,bundled,{mode:name==='runner.mjs'?0o755:0o644,...(existing===undefined?{flag:'wx'}:{})});
  }
  await fs.chmod(resolve(runnerTarget,'runner.mjs'),0o755);
  let npmAlready=false;
  if(npmScript){
    const manifestPath=resolve(folder,'package.json'),info=await fs.lstat(manifestPath);
    if(!info.isFile()||info.isSymbolicLink())throw Error('package.json must be a regular file.');
    const manifest=JSON.parse(await fs.readFile(manifestPath,'utf8'));
    if(!manifest||typeof manifest!=='object'||Array.isArray(manifest))throw Error('package.json must contain a JSON object.');
    manifest.scripts??={};
    if(typeof manifest.scripts!=='object'||Array.isArray(manifest.scripts))throw Error('package.json scripts must be an object.');
    const existing=manifest.scripts[NPM_SCRIPT];
    if(existing&&existing!==NPM_COMMAND)throw Error('package.json already has a different scripts.'+NPM_SCRIPT+' command.');
    npmAlready=existing===NPM_COMMAND;
    if(!npmAlready){manifest.scripts[NPM_SCRIPT]=NPM_COMMAND;await fs.writeFile(manifestPath,JSON.stringify(manifest,null,2)+'\n');}
  }
  return {target,already:prior===contents&&runnerAlready,npmAlready};
}

export function createRunnerInstaller({folder,nodeProject=false,runModes=nodeProject?['dev','prod']:[],write=install,runApp=async()=>{},paint=()=>{},quit=()=>{}}){
  const state={stage:'plan',selected:0,choice:0,message:'',npmScript:false,action:'install',mode:'dev'};
  const runOptions=()=>runModes.map(mode=>'Run in '+(mode==='prod'?'production':'development')+' mode');
  const options=()=>state.stage==='plan'?[...(runModes.length?['Run the app in Docker']:[]),'Install the Docker runner',...(nodeProject?['Install it and add npm run '+NPM_SCRIPT]:[]),'Back to the menu']:
    state.stage==='mode'?[...runOptions(),'Back to the runner menu']:
    state.stage==='confirm'?['Confirm install','Go back']:
      state.stage==='error'?state.action==='run'?['Press any key to return to the Docker runner menu']:['Try again','Back to the menu']:['Back to the menu'];
  async function run(){
    state.stage='working';state.message=state.npmScript?'Installing the standalone runner and npm script…':'Installing the standalone runner…';state.action='install';paint();
    try{
      const result=await write(folder,{npmScript:state.npmScript});
      state.stage='done';state.message=(result.already?'Already installed: ':'Installed: ')+SCRIPT+'\n'+(state.npmScript?'Run it with: npm run '+NPM_SCRIPT:'From the repository root, run: '+NPM_COMMAND)+'\nCustomize the app command in docker-run.sh. This runner works without BranchValet.';
    }catch(error){state.stage='error';state.message=error.message;}
    state.selected=0;paint();
  }
  function key(k){
    if(k==='\x03')return quit(true);
    if(state.stage==='working')return;
    if(k==='q'||k==='\x1b')return quit();
    if(state.stage==='error'&&state.action==='run'){state.stage='plan';state.selected=0;state.message='';paint();return;}
    const list=options(),step={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[k];
    if(step){state.selected=(state.selected+step+list.length)%list.length;paint();return;}
    if(k!=='\r'&&k!=='\n')return;
    if(state.stage==='plan'){
      if(state.selected===options().length-1)return quit();
      if(runModes.length&&state.selected===0){state.stage='mode';state.selected=0;paint();return;}
      state.choice=state.selected-(runModes.length?1:0);state.npmScript=nodeProject&&state.choice===1;
      state.stage='confirm';state.selected=0;paint();return;
    }
    if(state.stage==='mode'){
      if(state.selected===runModes.length){state.stage='plan';state.selected=0;paint();return;}
      state.mode=runModes[state.selected];return runAppNow();
    }
    if(state.stage==='confirm'){
      if(state.selected===0)return run();
      state.stage='plan';state.selected=state.choice+(runModes.length?1:0);paint();return;
    }
    if(state.stage==='error'){
      return state.selected===0?run():quit();
    }
    quit();
  }
  async function runAppNow(){
    state.stage='working';state.message='Starting the app in Docker…';state.action='run';paint();
    try{await runApp(state.mode);state.stage='plan';state.selected=0;state.message='';}
    catch(error){state.stage='error';state.message=error.message;state.selected=0;}
    paint();
  }
  function lines(width=80){
    const wrap=text=>wrapAnsi(text,Math.max(20,width-2),{hard:true}).split('\n');
    const row=(text,on)=>on?color(fitWidth('> '+text,width),'30;103'):fitWidth('  '+text,width);
    const out=[color(fitWidth('BranchValet · Docker runner',width),'1;36'),''];
    if(state.stage==='working')out.push(...wrap(state.message));
    else{
      out.push(...wrap((runModes.length?'Run this app in '+runModes.map(mode=>mode==='prod'?'production':'development').join(' or ')+' mode, or ':'')+'install a standalone runner at '+SCRIPT+'. The project-owned docker-run.sh receives dev or prod and can be customized. The installed runner works without BranchValet. Run it from the repository root with '+NPM_COMMAND+'.'+(nodeProject?' You can also add npm run '+NPM_SCRIPT+' to package.json.':'')),'',
        ...wrap('Git-ignored files and common secret files are left out. Dependency install scripts are disabled; the temporary dependency proxy only allows the public npm registry. The app container has no internet access or host mounts.'),'',
        ...wrap('The browser still runs on this computer. Its profile and proxy reduce exposure, but it is not a separate OS sandbox.'),'',
        ...(state.stage==='confirm'?['Confirm this change:',...wrap((state.npmScript?'Install the runner, keep or create docker-run.sh, and add scripts.'+NPM_SCRIPT+' to package.json.':'Install the runner and keep or create docker-run.sh.')),'']:[]),
        ...(state.message?wrap(state.message):[]),'',...options().map((item,i)=>row(item,i===state.selected)),'',
        fitWidth('↑/↓ move   Enter choose   q back',width));
    }
    return out;
  }
  return {key,lines};
}

async function main(){
  const folder=resolve(process.argv[2]||process.cwd());
  const {stdin,stdout}=process;
  if(!stdin.isTTY||!stdout.isTTY){console.error('Interactive terminal required.');process.exitCode=2;return;}
  let manifest;
  try{manifest=JSON.parse(await readFile(resolve(folder,'package.json'),'utf8'));}catch{}
  const nodeProject=Boolean(manifest&&typeof manifest==='object'&&!Array.isArray(manifest));
  let hasCustomLauncher=false;
  try{const info=await lstat(resolve(folder,'docker-run.sh'));hasCustomLauncher=info.isFile()&&!info.isSymbolicLink();}catch(error){if(error.code!=='ENOENT')throw error;}
  const runModes=hasCustomLauncher?['dev','prod']:launchModes(manifest);
  let app,onKey;
  const draw=()=>stdout.write('\x1b[2J\x1b[H'+app.lines(stdout.columns||80).join('\n'));
  function quit(now=false){stdin.off('data',onKey);stdout.off('resize',draw);stdin.setRawMode(false);stdin.pause();stdout.write('\x1b[2J\x1b[H');process.exit(now?130:0);}
  const runApp=async mode=>{
    stdin.off('data',onKey);stdout.off('resize',draw);stdin.setRawMode(false);stdin.pause();stdout.write('\x1b[2J\x1b[H');
    const cli=fileURLToPath(new URL('./live-test-cli.mjs',import.meta.url));
    let code,errors='';
    try{code=await new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[cli,folder,mode],{cwd:folder,stdio:['inherit','inherit','pipe']});
      child.stderr.setEncoding('utf8');child.stderr.on('data',text=>{process.stderr.write(text);errors=(errors+text).slice(-6000);});
      child.once('error',reject);child.once('close',(status,signal)=>signal?reject(Error('Docker runner stopped by '+signal+'.')):resolve(status));
    });}
    finally{stdin.setRawMode(true);stdin.resume();stdin.on('data',onKey);stdout.on('resize',draw);}
    if(code!==0)throw Error('The Docker runner exited with code '+code+'.'+(errors?'\n\nRecent error output:\n'+errors:'')+'\n\nPress any key to return to the Docker runner menu.');
  };
  app=createRunnerInstaller({folder,nodeProject,runModes,runApp:mode=>runApp(mode),paint:draw,quit});
  onKey=text=>{for(const key of text.match(/\x1b\[[A-Z]|./gsu)||[])app.key(key);};
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',onKey);stdout.on('resize',draw);draw();
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});
